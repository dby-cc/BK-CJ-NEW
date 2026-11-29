/**
 * RSS 同步脚本：把外部 RSS 源的文章同步为博客 Markdown 源文件。
 *
 * 说明：少数派等 RSS 源通常只提供标题 + 摘要（无全文），因此这里生成的是
 * "摘要卡片 + 原文链接"形式的文章，明确标注来源、作者与版权，尊重原作者。
 *
 * 用法：
 *   node scripts/sync-rss.js
 *   node scripts/sync-rss.js --limit 5      # 最多同步 5 篇
 *   node scripts/sync-rss.js --dry-run      # 只预览，不写文件
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// 配置区（可按需修改）
// ---------------------------------------------------------------------------
const FEED_URL = "https://sspai.com/feed";
const POSTS_DIR = path.join(ROOT, "src", "content", "posts", "rss");
const CATEGORY = "外部精选";
const TAG_LIST = ["少数派", "RSS 精选"];
const LICENSE_NAME = "少数派（原文版权归原作者所有）";
const LICENSE_URL = "https://sspai.com";
const MAX_ARTICLES = 10; // 单次最多处理源里的文章数
const STATE_FILE = path.join(ROOT, "scripts", ".sync-rss-state.json"); // 去重记录

// ---------------------------------------------------------------------------
// 解析命令行参数
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const dryRun = args.includes("--dry-run");
const limit = Number.parseInt(getArg("--limit", String(MAX_ARTICLES)), 10) || MAX_ARTICLES;

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function decodeEntities(str = "") {
    return str
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#0*39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
        .replace(/&amp;/g, "&");
}

function stripHtml(html = "") {
    let text = decodeEntities(html);
    // 去掉"查看全文"这类链接的整个 <a> 标签
    text = text.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, "");
    // 去掉所有剩余标签
    text = text.replace(/<[^>]+>/g, "");
    // 折叠空白
    return text.replace(/\s+/g, " ").trim();
}

function escapeYaml(str = "") {
    return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

function extractTag(block, tag) {
    // 支持 <title>...</title> 与 <title><![CDATA[...]]></title>
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = block.match(re);
    if (!m) return "";
    let value = m[1];
    const cdata = value.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
    if (cdata) value = cdata[1];
    return value.trim();
}

function parseRss(xml) {
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null) {
        const block = match[1];
        const title = stripHtml(extractTag(block, "title"));
        const link = decodeEntities(extractTag(block, "link"));
        const description = stripHtml(extractTag(block, "description"));
        const author = stripHtml(extractTag(block, "author") || extractTag(block, "dc:creator"));
        const pubDate = extractTag(block, "pubDate");
        if (!title || !link) continue;
        items.push({ title, link, description, author, pubDate });
    }
    return items;
}

function toDateStr(pubDate) {
    const d = pubDate ? new Date(pubDate) : new Date();
    if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    // 按北京时间（UTC+8）记录日期
    const bj = new Date(d.getTime() + 8 * 60 * 60 * 1000);
    return bj.toISOString().slice(0, 10);
}

function slugFromLink(link) {
    // https://sspai.com/post/119133 -> sspai-119133
    const id = link.match(/\/post\/(\d+)/)?.[1];
    return id ? `sspai-${id}` : `rss-${Date.now()}`;
}

function loadState() {
    try {
        if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
    } catch {
        /* 状态文件损坏则忽略，用文章扫描兜底 */
    }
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
        const content = fs.readFileSync(path.join(POSTS_DIR, file), "utf-8");
        const m = content.match(/^sourceLink:\s*"([^"]+)"/m);
        if (m) links.add(m[1]);
    }
    return links;
}

function buildMarkdown(item) {
    const date = toDateStr(item.pubDate);
    const slug = slugFromLink(item.link);
    const author = item.author || "少数派";
    const summary = item.description || "暂无摘要，请点击下方链接阅读原文。";
    const tags = [...new Set([...TAG_LIST, author])].map((t) => `"${escapeYaml(t)}"`).join(", ");

    const frontmatter = [
        "---",
        `title: "${escapeYaml(item.title)}"`,
        `published: ${date}`,
        "draft: false",
        `description: "${escapeYaml(summary.slice(0, 160))}"`,
        "cover: \"\"",
        `tags: [${tags}]`,
        `category: "${CATEGORY}"`,
        "lang: \"zh-CN\"",
        `author: "${escapeYaml(author)}"`,
        `sourceLink: "${escapeYaml(item.link)}"`,
        `licenseName: "${escapeYaml(LICENSE_NAME)}"`,
        `licenseUrl: "${LICENSE_URL}"`,
        "---",
        "",
    ].join("\n");

    const body = [
        `> 本文由 RSS 自动同步自 [${author}](https://sspai.com)，仅展示摘要。`,
        "> 版权归原作者所有，点击下方「阅读原文」查看完整内容。",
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
    console.log(`[sync-rss] 抓取 RSS: ${FEED_URL}`);
    const res = await fetch(FEED_URL, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; TwilightRssSync/1.0)" },
    });
    if (!res.ok) throw new Error(`RSS 请求失败: HTTP ${res.status}`);
    const xml = await res.text();

    const items = parseRss(xml);
    console.log(`[sync-rss] 解析到 ${items.length} 篇文章`);
    if (items.length === 0) throw new Error("RSS 中没有解析到文章，请检查源格式");

    const state = loadState();
    const known = new Set([...(state.syncedLinks || []), ...existingLinks()]);
    const fresh = items.filter((item) => !known.has(item.link)).slice(0, limit);

    if (fresh.length === 0) {
        console.log("[sync-rss] 没有新文章，跳过");
        return;
    }

    if (!dryRun) fs.mkdirSync(POSTS_DIR, { recursive: true });
    let count = 0;
    for (const item of fresh) {
        const { file, content } = buildMarkdown(item);
        const target = path.join(POSTS_DIR, file);
        if (dryRun) {
            console.log(`[dry-run] 将生成: ${file}`);
        } else {
            fs.writeFileSync(target, content, "utf-8");
            state.syncedLinks.push(item.link);
            console.log(`[sync-rss] 已生成: ${file}`);
        }
        count++;
    }
    saveState(state);
    console.log(`[sync-rss] 完成，共处理 ${count} 篇${dryRun ? "（dry-run，未写入）" : ""}`);
}

main().catch((err) => {
    console.error("[sync-rss] 失败:", err.message);
    process.exit(1);
});
