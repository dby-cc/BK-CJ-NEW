/**
 * 多源 RSS 同步脚本：从若干 RSS 源各取最新 N 篇，转成博客 Markdown 源文件。
 *
 * 说明：多数 RSS 只给摘要（部分带全文 HTML），本脚本统一生成
 * "摘要 + 原文链接"的转载卡片，并尽量把封面图下载到本地转 webp，
 * 避免外链防盗链/失效。明确标注来源、作者与版权，尊重原作者。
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// 配置区
// ---------------------------------------------------------------------------
const SOURCES = [
    { id: "zhihu", name: "知乎日报", url: "https://plink.anyfeeder.com/zhihu/daily", home: "https://daily.zhihu.com" },
    { id: "sspai", name: "少数派 Matrix", url: "https://plink.anyfeeder.com/ssapi/matrix", home: "https://sspai.com/matrix" },
    { id: "woshipm", name: "人人都是产品经理", url: "https://plink.anyfeeder.com/woshipm/popular", home: "https://www.woshipm.com" },
];
const POSTS_DIR = path.join(ROOT, "src", "content", "posts", "rss");
const COVER_DIR = path.join(ROOT, "public", "assets", "images", "rss");
const COVER_PUBLIC = "/assets/images/rss";
const CATEGORY = "外部精选";
const STATE_FILE = path.join(ROOT, "scripts", ".sync-rss-state.json");
const UA = "Mozilla/5.0 (compatible; TwilightRssSync/1.0)";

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
// 工具函数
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

/** 从RSS条目里找封面图URL：优先 enclosure，其次 description 里第一张 img */
function findCoverUrl(itemBlock) {
    const enc = itemBlock.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
    if (enc) return decodeEntities(enc[1]);
    const desc = extractTag(itemBlock, "description");
    const raw = decodeEntities(desc);
    const img = raw.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (img) return img[1];
    const content = decodeEntities(extractTag(itemBlock, "content:encoded"));
    const img2 = content.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (img2) return img2[1];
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
        const summary = stripHtml(rawDesc).slice(0, 300);
        const author = stripHtml(extractTag(block, "dc:creator") || extractTag(block, "author")) || source.name;
        const pubDate = extractTag(block, "pubDate");
        const coverUrl = findCoverUrl(block);
        if (!title || !link) continue;
        items.push({ title, link, summary, author, pubDate, coverUrl, source });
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

/** 下载封面并转 webp 到本地，返回可写入 frontmatter 的路径；失败返回空串 */
async function saveCover(url, slug) {
    if (!url) return "";
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": UA, Referer: new URL(url).origin + "/" },
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return "";
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 2_000 || buf.length > 12_000_000) return "";
        const file = `${slug}.webp`;
        // 已存在则不重复下载，避免无谓的文件变动
        if (!fs.existsSync(path.join(COVER_DIR, file))) {
            await sharp(buf).resize({ width: 1200, withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(COVER_DIR, file));
        }
        return `${COVER_PUBLIC}/${file}`;
    } catch {
        return "";
    }
}

/** 清掉某个源之前同步的旧文章和封面（按 slug 前缀识别），实现"每源只保留最新N篇" */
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
            const slug = file.replace(/\.webp$/, "");
            if (!keepSlugs.has(slug)) fs.unlinkSync(path.join(COVER_DIR, file));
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
function existingLinks() {
    const links = new Set();
    if (!fs.existsSync(POSTS_DIR)) return links;
    for (const file of fs.readdirSync(POSTS_DIR)) {
        if (!file.endsWith(".md")) continue;
        const c = fs.readFileSync(path.join(POSTS_DIR, file), "utf-8");
        const m = c.match(/^sourceLink:\s*"([^"]+)"/m);
        if (m) links.add(m[1]);
    }
    return links;
}

function buildMarkdown(item, coverPath) {
    const date = toDateStr(item.pubDate);
    const slug = slugOf(item);
    const summary = item.summary || "暂无摘要，请点击下方链接阅读原文。";
    const tags = [...new Set([item.source.name, "RSS 精选"])].map((t) => `"${escapeYaml(t)}"`).join(", ");
    const frontmatter = [
        "---",
        `title: "${escapeYaml(item.title)}"`,
        `published: ${date}`,
        "draft: false",
        `description: "${escapeYaml(summary.slice(0, 160))}"`,
        `cover: "${coverPath}"`,
        `tags: [${tags}]`,
        `category: "${CATEGORY}"`,
        'lang: "zh-CN"',
        `author: "${escapeYaml(item.author)}"`,
        `sourceLink: "${escapeYaml(item.link)}"`,
        `licenseName: "${escapeYaml(item.source.name + "（原文版权归原作者所有）")}"`,
        `licenseUrl: "${item.source.home}"`,
        "---",
        "",
    ].join("\n");
    const body = [
        `> 本文由 RSS 自动同步自 [${item.source.name}](${item.source.home})，作者：${item.author}。仅展示摘要，版权归原作者所有。`,
        "> 点击下方「阅读原文」查看完整内容。",
        "",
        "## 摘要",
        "",
        summary,
        "",
        "---",
        "",
        `**[阅读原文 →](${item.link})**`,
        "",
    ].join("\n");
    return { file: `${slug}.md`, content: frontmatter + body };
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
                    coverPath = await saveCover(item.coverUrl, slug);
                    console.log(`[sync-rss] 封面 ${coverPath ? "OK" : "失败(留空)"}: ${slug}`);
                } else if (dryRun && item.coverUrl) {
                    coverPath = "(预览:会下载封面)";
                }
                const { file, content } = buildMarkdown(item, coverPath);
                if (dryRun) {
                    console.log(`[dry-run] 将生成 ${file}`);
                } else {
                    fs.writeFileSync(path.join(POSTS_DIR, file), content, "utf-8");
                    console.log(`[sync-rss] 已生成 ${file}`);
                }
                total++;
            }
        } catch (err) {
            console.error(`[sync-rss] ${source.name} 失败: ${err.message}`);
        }
    }
    console.log(`[sync-rss] 完成，共 ${total} 篇${dryRun ? "（dry-run，未写入）" : ""}（每源最多 ${perSource} 篇，覆盖式更新）`);
}

main().catch((err) => { console.error("[sync-rss] 致命错误:", err.message); process.exit(1); });
