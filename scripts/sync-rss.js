/**
 * 多源 RSS 同步脚本：从若干 RSS 源各取最新 N 篇，转成博客 Markdown 源文件。
 *
 * 说明：多数 RSS 的 description 里其实带了完整正文 HTML（含图片、小标题），
 * 本脚本把全文 HTML 转成 Markdown 写入正文，并把正文图片下载到本地转 webp，
 * 尽量让站上看到的内容与「阅读原文」一致；明确标注来源、作者与版权。
 *
 * 用法：
 *   node scripts/sync-rss.js
 *   node scripts/sync-rss.js --per-source 3   # 每源取 3 篇（默认 2）
 *   node scripts/sync-rss.js --dry-run        # 只预览，不写文件
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { parse as parseHtml } from "node-html-parser";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// 配置区
// ---------------------------------------------------------------------------
const SOURCES = [
    { id: "zhihu", name: "知乎日报", url: "https://plink.anyfeeder.com/zhihu/daily", home: "https://daily.zhihu.com" },
    { id: "sspai", name: "少数派", url: "https://plink.anyfeeder.com/ssapi/matrix", home: "https://sspai.com/matrix" },
    { id: "woshipm", name: "人人都是产品经理", url: "https://plink.anyfeeder.com/woshipm/popular", home: "https://www.woshipm.com" },
];
const POSTS_DIR = path.join(ROOT, "src", "content", "posts", "rss");
const COVER_DIR = path.join(ROOT, "public", "assets", "images", "rss");
const COVER_PUBLIC = "/assets/images/rss";
const STATE_FILE = path.join(ROOT, "scripts", ".sync-rss-state.json");
const UA = "Mozilla/5.0 (compatible; TwilightRssSync/1.0)";
const MAX_BODY_IMAGES = 15; // 单篇正文最多本地化图片数，避免个别源图片过多

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const dryRun = args.includes("--dry-run");
const perSource = Number.parseInt(getArg("--per-source", "2"), 10) || 2;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------
function decodeEntities(str = "") {
    return str
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&#0*39;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
        .replace(/&amp;/g, "&");
}

function escapeYaml(str = "") {
    return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

function extractTag(block, tag) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = block.match(re);
    if (!m) return "";
    let v = m[1];
    const cdata = v.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
    if (cdata) v = cdata[1];
    return v.trim();
}

function stripHtml(html = "") {
    let text = decodeEntities(html);
    text = text.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
    text = text.replace(/<[^>]+>/g, " ");
    return text.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// HTML -> Markdown（正文转换）
// ---------------------------------------------------------------------------
function inlineToMd(node) {
    if (!node) return "";
    const tag = (node.rawTagName || "").toLowerCase();
    if (node.nodeType === 3) {
        // 文本节点：保留实体已被解析后的文本，压缩空白
        return (node.rawText || "").replace(/\s+/g, " ");
    }
    let inner = (node.childNodes || []).map(inlineToMd).join("");
    switch (tag) {
        case "br": return "\n";
        case "strong": case "b": return inner.trim() ? `**${inner.trim()}**` : "";
        case "em": case "i": return inner.trim() ? `*${inner.trim()}*` : "";
        case "del": case "s": return inner.trim() ? `~~${inner.trim()}~~` : "";
        case "code": return inner.trim() ? `\`${inner.trim()}\`` : "";
        case "a": {
            const href = node.getAttribute("href") || "";
            const label = inner.trim() || href;
            if (!href || /^javascript:/i.test(href)) return label;
            return `[${label}](${href})`;
        }
        case "img": {
            const src = node.getAttribute("src") || node.getAttribute("data-original") || "";
            const alt = node.getAttribute("alt") || "";
            return src ? ` !IMG(${src}|${alt}) ` : "";
        }
        default: return inner;
    }
}

function htmlToMarkdown(html) {
    if (!html) return "";
    const root = parseHtml(html);
    const out = [];

    const walk = (node) => {
        for (const child of node.childNodes || []) {
            if (child.nodeType !== 1) continue;
            const tag = (child.rawTagName || "").toLowerCase();
            if (["script", "style", "noscript", "iframe"].includes(tag)) continue;
            if (/^h[1-6]$/.test(tag)) {
                const text = inlineToMd(child).trim();
                if (text) out.push(`${"#".repeat(Number(tag[1]))} ${text}`, "");
            } else if (tag === "p") {
                const text = inlineToMd(child).trim();
                if (text) out.push(text, "");
            } else if (tag === "blockquote") {
                const text = inlineToMd(child).trim();
                if (text) out.push(...text.split("\n").filter(Boolean).map((l) => `> ${l}`), "");
            } else if (tag === "ul" || tag === "ol") {
                const items = (child.childNodes || []).filter((n) => (n.rawTagName || "").toLowerCase() === "li");
                items.forEach((li, i) => {
                    const text = inlineToMd(li).trim().replace(/\n/g, " ");
                    if (text) out.push(`${tag === "ul" ? "-" : `${i + 1}.`} ${text}`);
                });
                out.push("");
            } else if (tag === "pre") {
                const code = inlineToMd(child).trim();
                if (code) out.push("```", code, "```", "");
            } else if (tag === "figure") {
                const img = child.querySelector("img");
                if (img) {
                    const src = img.getAttribute("src") || img.getAttribute("data-original") || "";
                    const alt = img.getAttribute("alt") || "";
                    if (src) out.push(`!IMG(${src}|${alt})`, "");
                } else {
                    walk(child);
                }
            } else if (tag === "img") {
                const src = child.getAttribute("src") || child.getAttribute("data-original") || "";
                const alt = child.getAttribute("alt") || "";
                if (src) out.push(`!IMG(${src}|${alt})`, "");
            } else if (tag === "div" || tag === "section" || tag === "article" || tag === "span") {
                // 容器：内联文本可能直接挂在 div 上，先收集直接文本
                const direct = (child.childNodes || [])
                    .filter((n) => n.nodeType === 3)
                    .map((n) => (n.rawText || "").replace(/\s+/g, " "))
                    .join("").trim();
                if (direct) out.push(direct, "");
                walk(child);
            } else {
                const text = inlineToMd(child).trim();
                if (text && !/([\s\S]*<)/.test(text)) out.push(text, "");
                else walk(child);
            }
        }
    };
    walk(root);

    return out.join("\n")
        .replace(/&nbsp;|&#160;|\u00a0/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/** 从 RSS 条目里找封面图 URL：优先取正文第一张图（跳过标题图），再退到 enclosure */
function findCoverUrl(itemBlock, fullHtml) {
    const enc = itemBlock.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
    const raw = fullHtml ? decodeEntities(fullHtml) : decodeEntities(extractTag(itemBlock, "description"));
    const imgs = [...raw.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
    // 跳过 alt 为 Article Cover Image 的首图其实也可作封面；这里直接取第一张有效图
    if (imgs.length) return imgs[0];
    if (enc) return decodeEntities(enc[1]);
    return "";
}

function parseRss(xml, source) {
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null) {
        const block = match[1];
        const title = stripHtml(extractTag(block, "title"));
        const link = decodeEntities(extractTag(block, "link")).trim();
        const rawDesc = decodeEntities(extractTag(block, "description"));
        const fullHtml = decodeEntities(extractTag(block, "content:encoded")) || rawDesc;
        const summary = stripHtml(rawDesc).slice(0, 300);
        const author = stripHtml(extractTag(block, "dc:creator") || extractTag(block, "author")) || source.name;
        const pubDate = extractTag(block, "pubDate");
        const coverUrl = findCoverUrl(block, fullHtml);
        if (!title || !link) continue;
        items.push({ title, link, summary, author, pubDate, coverUrl, source, fullHtml });
    }
    return items;
}

function toDateStr(pubDate) {
    const d = pubDate ? new Date(pubDate) : new Date();
    if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    const bj = new Date(d.getTime() + 8 * 60 * 60 * 1000);
    return bj.toISOString().slice(0, 10);
}

function slugOf(item) {
    let id = item.link.match(/\/(\d{4,})/)?.[1];
    if (!id) id = item.link.match(/([^/]+)\/?$/)?.[1]?.replace(/[^a-zA-Z0-9]/g, "") || "post";
    return `${item.source.id}-${id}`;
}

/** 下载图片并转 webp 到本地，返回可写入正文的路径；失败返回空串 */
async function saveImage(url, fileBase) {
    if (!url || !/^https?:\/\//i.test(url)) return "";
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": UA, Referer: new URL(url).origin + "/" },
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return "";
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 1_000 || buf.length > 15_000_000) return "";
        const file = `${fileBase}.webp`;
        if (!fs.existsSync(path.join(COVER_DIR, file))) {
            await sharp(buf, { limitInputPixels: false })
                .resize({ width: 1200, withoutEnlargement: true })
                .webp({ quality: 80 })
                .toFile(path.join(COVER_DIR, file));
        }
        return `${COVER_PUBLIC}/${file}`;
    } catch {
        return "";
    }
}

/** 把正文中的 !IMG(...) 占位替换为本地图片 Markdown；下载失败则移除，避免出现外链失效图 */
async function localizeBodyImages(markdown, slug) {
    const re = /!IMG\(([^)|]+)\|([^)]*)\)/g;
    const matches = [...markdown.matchAll(re)].slice(0, MAX_BODY_IMAGES);
    const used = new Set();
    let result = markdown;
    let idx = 0;
    for (const m of matches) {
        const [full, url, alt] = m;
        idx += 1;
        const local = await saveImage(url, `${slug}-img-${idx}`);
        if (local && !used.has(local)) {
            used.add(local);
            result = result.replace(full, `![${alt ? alt.replace(/[\]\n]/g, " ") : ""}](${local})`);
        } else {
            result = result.replace(full, "");
        }
    }
    // 清理残留占位（超出上限的图片）
    return result.replace(/!IMG\([^)]*\)/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** 清掉某个源之前同步的旧文章和图片（按 slug 前缀识别），实现"每源只保留最新N篇" */
function cleanOld(sourceId, keepSlugs) {
    if (fs.existsSync(POSTS_DIR)) {
        for (const file of fs.readdirSync(POSTS_DIR)) {
            if (!file.endsWith(".md") || !file.startsWith(`${sourceId}-`)) continue;
            const slug = file.replace(/\.md$/, "");
            if (!keepSlugs.has(slug)) {
                fs.unlinkSync(path.join(POSTS_DIR, file));
                console.log(`[sync-rss] 清理旧文章: ${file}`);
            }
        }
    }
    if (fs.existsSync(COVER_DIR)) {
        for (const file of fs.readdirSync(COVER_DIR)) {
            if (!file.endsWith(".webp") || !file.startsWith(`${sourceId}-`)) continue;
            const belongs = [...keepSlugs].some((s) => file === `${s}.webp` || file.startsWith(`${s}-img-`));
            if (!belongs) fs.unlinkSync(path.join(COVER_DIR, file));
        }
    }
}

function loadState() {
    try {
        if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
    } catch { /* ignore */ }
    return { syncedLinks: [] };
}
function saveState(state) {
    if (dryRun) return;
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf-8");
}

function buildMarkdown(item, coverPath, body) {
    const date = toDateStr(item.pubDate);
    const summary = item.summary || "暂无摘要，请点击下方链接阅读原文。";
    const tags = [item.source.name].map((t) => `"${escapeYaml(t)}"`).join(", ");
    const frontmatter = [
        "---",
        `title: "${escapeYaml(item.title)}"`,
        `published: ${date}`,
        "draft: false",
        `description: "${escapeYaml(summary.slice(0, 160))}"`,
        `cover: "${coverPath}"`,
        `tags: [${tags}]`,
        `category: "${escapeYaml(item.source.name)}"`,
        'lang: "zh-CN"',
        `author: "${escapeYaml(item.author)}"`,
        `sourceLink: "${escapeYaml(item.link)}"`,
        `licenseName: "${escapeYaml(item.source.name + "（原文版权归原作者所有）")}"`,
        `licenseUrl: "${item.source.home}"`,
        "---",
        "",
    ].join("\n");
    const bodyContent = body && body.length > 60
        ? body
        : summary;
    const bodyText = [
        `> 本文由 RSS 自动同步自 [${item.source.name}](${item.source.home})，作者：${item.author}。版权归原作者所有。`,
        "",
        bodyContent,
        "",
        "---",
        "",
        `**[阅读原文 →](${item.link})**`,
        "",
    ].join("\n");
    return { file: `${slugOf(item)}.md`, content: frontmatter + bodyText };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
    if (!dryRun) {
        fs.mkdirSync(POSTS_DIR, { recursive: true });
        fs.mkdirSync(COVER_DIR, { recursive: true });
    }

    let total = 0;
    for (const source of SOURCES) {
        console.log(`[sync-rss] 抓取 ${source.name}: ${source.url}`);
        try {
            const res = await fetch(source.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const items = parseRss(await res.text(), source);
            console.log(`[sync-rss] ${source.name} 解析到 ${items.length} 篇`);
            const picked = items.slice(0, perSource); // 只取最新 N 篇
            if (!picked.length) { console.log(`[sync-rss] ${source.name} 无文章`); continue; }

            const keepSlugs = new Set(picked.map((i) => slugOf(i)));
            if (!dryRun) cleanOld(source.id, keepSlugs); // 覆盖式：清掉该源旧的

            for (const item of picked) {
                const slug = slugOf(item);
                let coverPath = "";
                if (!dryRun && item.coverUrl) {
                    coverPath = await saveImage(item.coverUrl, slug);
                    console.log(`[sync-rss] 封面 ${coverPath ? "OK" : "失败(留空)"}: ${slug}`);
                }

                // 正文：全文 HTML -> Markdown -> 图片本地化
                let body = htmlToMarkdown(item.fullHtml);
                if (!dryRun) body = await localizeBodyImages(body, slug);
                else body = body.replace(/!IMG\([^)]*\)/g, (m) => `[图:${m.slice(5, 45)}]`);

                const { file, content } = buildMarkdown(item, coverPath, body);
                if (dryRun) {
                    console.log(`[dry-run] 将生成 ${file}（正文 ${body.length} 字）`);
                } else {
                    fs.writeFileSync(path.join(POSTS_DIR, file), content, "utf-8");
                    console.log(`[sync-rss] 已生成 ${file}（正文 ${body.length} 字）`);
                }
                total++;
            }
        } catch (err) {
            console.error(`[sync-rss] ${source.name} 失败: ${err.message}`);
        }
    }
    saveState(loadState());
    console.log(`[sync-rss] 完成，共 ${total} 篇${dryRun ? "（dry-run，未写入）" : ""}（每源最多 ${perSource} 篇，覆盖式更新，正文全文）`);
  // 三个源一个都没抓到时不能静默成功：否则 Actions 全绿，但一篇文章都没更新。
  if (total === 0) throw new Error("所有 RSS 源都没抓到文章（源站或 plink.anyfeeder.com 可能挂了）");
}

main().catch((err) => { console.error("[sync-rss] 致命错误:", err.message); process.exit(1); });
