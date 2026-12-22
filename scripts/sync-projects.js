/**
 * 把 GitHub 上两个自有项目的更新同步成「项目动态」文章，发布到两个站：
 *   1) BK-CJ-NEW（Astro 静态站）：写 src/content/posts/projects/<id>.md，
 *      提交后 Cloudflare Pages 自动部署；
 *   2) dbybk-blog（Cloudflare 动态主站）：用 Admin API Key 幂等创建/更新并发布。
 *
 * 每个项目只维护一篇「常青文章」，有更新就覆盖重写，不堆积新文章。
 * 判断更新的依据是该仓库默认分支的最新 commit SHA（含 release 变化）。
 *
 * 用法：
 *   node scripts/sync-projects.js                # 正常同步
 *   node scripts/sync-projects.js --force        # 忽略 SHA 对比强制重写
 *   node scripts/sync-projects.js --dry-run      # 只预览，不写文件、不调主站 API
 *
 * 环境变量：
 *   BLOG_API_KEY   dbybk-blog 的 Admin API Key（x-api-key）
 *   GITHUB_TOKEN   GitHub Actions 自带，用于提高 API 配额（公开仓库匿名也可）
 *   BLOG_BASE_URL  主站地址，默认 https://dbybk.cc.cd
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STATE_FILE = path.join(ROOT, "scripts", ".sync-projects-state.json");
const POSTS_DIR = path.join(ROOT, "src", "content", "posts", "projects");

const args = process.argv.slice(2);
const force = args.includes("--force");
const dryRun = args.includes("--dry-run");

const GH_TOKEN = process.env.GITHUB_TOKEN || "";
const BLOG_KEY = process.env.BLOG_API_KEY || "";
const BLOG_BASE = (process.env.BLOG_BASE_URL || "https://dbybk.cc.cd").replace(/\/$/, "");
// 本地测试可走加速镜像；GitHub Actions 内直连 api.github.com 即可。
const GH_API = (process.env.GH_API_BASE || "https://api.github.com").replace(/\/$/, "");

const PROJECTS = [
  {
    id: "fonteditor",
    repo: "FontEditor",
    name: "FontEditor · 字体编辑器",
    shortName: "FontEditor",
    slug: "fonteditor-update",
    home: "https://github.com/dby-cc/FontEditor",
    category: "项目动态",
    description: "纯本机的 Android 字体编辑器：导入 ttf/otf/ttc/mtz，按字号粗细重烘焙轮廓、替换字形，导出 TTF，全程不联网。",
  },
  {
    id: "lujian",
    repo: "lujian",
    name: "路见 · 出门前看一眼",
    shortName: "路见",
    slug: "lujian-update",
    home: "https://github.com/dby-cc/lujian",
    category: "项目动态",
    description: "出门前那一屏：定位所在城市，一屏看油价、充电价、天气与路况，单文件纯前端，无后端、不收集数据。",
  },
];

const UA = "Mozilla/5.0 (compatible; ProjectUpdateSync/1.0)";

async function ghJson(urlPath) {
  const headers = { "User-Agent": UA, Accept: "application/vnd.github+json" };
  if (GH_TOKEN) headers.Authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(`${GH_API}${urlPath}`, {
    headers,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`GitHub ${urlPath} -> HTTP ${res.status}`);
  return res.json();
}

/** 读取 README 原始文本（API 返回 base64） */
async function ghReadme(urlPath) {
  const data = await ghJson(urlPath);
  if (!data || !data.content) return "";
  return Buffer.from(data.content, "base64").toString("utf-8");
}

/** 从 README 提取第一段纯文本简介（去掉标题、图片、徽章、引用块） */
function readmeIntro(md) {
  const lines = (md || "").split(/\r?\n/);
  const kept = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      if (kept.length) break;
      continue;
    }
    if (/^#/.test(t) || /^!\[/.test(t) || /^\[!\[/.test(t) || /^<div/.test(t) || /^---+$/.test(t)) continue;
    if (/^>/.test(t)) continue;
    if (kept.length === 0 && /^##/.test(t)) continue;
    kept.push(t.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, ""));
    if (kept.join("").length > 220) break;
  }
  return kept.join(" ").replace(/\s+/g, " ").trim().slice(0, 240);
}

/** 从提交信息里推断版本号 */
function versionFromCommits(commits, releaseTag) {
  if (releaseTag) return releaseTag;
  for (const c of commits) {
    const m = (c.commit?.message || "").match(/\bv?\d+\.\d+(?:\.\d+)?\b/);
    if (m) return m[0].startsWith("v") ? m[0] : `v${m[0]}`;
  }
  return "";
}

/** 取最近提交的分类更新要点 */
function changeItems(commits, release) {
  const out = [];
  const seen = new Set();
  const push = (text) => {
    const t = String(text || "").split("\n")[0].trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  if (release?.name || release?.tag_name) {
    push(`发布 ${release.tag_name || release.name}`);
    if (release.body) {
      for (const line of release.body.split(/\r?\n/)) {
        const m = line.match(/^\s*[-*]\s+(.+)$/);
        if (m) push(m[1]);
      }
    }
  }
  for (const c of commits) {
    push(c.commit?.message || "");
    if (out.length >= 15) break;
  }
  return out.slice(0, 15);
}

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}

async function collectProject(p) {
  const [commits, releases, readme] = await Promise.all([
    ghJson(`/repos/dby-cc/${p.repo}/commits?per_page=30`),
    ghJson(`/repos/dby-cc/${p.repo}/releases?per_page=5`),
    ghReadme(`/repos/dby-cc/${p.repo}/readme`).catch(() => ""),
  ]);
  if (!Array.isArray(commits) || !commits.length) {
    throw new Error(`${p.repo}: 没有拿到提交记录`);
  }
  const release = Array.isArray(releases) ? releases[0] : null;
  const headSha = commits[0].sha;
  const latestCommitDate = commits[0].commit?.author?.date || new Date().toISOString();
  const intro = readmeIntro(readme) || p.description;
  const version = versionFromCommits(commits, release?.tag_name);
  const changes = changeItems(commits, release);

  // 正文（两站共用，不含任何图片，避免主站图片校验）
  const title = `${p.shortName} 项目更新`;
  const lines = [
    `> 本文由项目更新自动同步生成，来源：[github.com/dby-cc/${p.repo}](${p.home})。`,
    "",
    `## ${p.name}`,
    "",
    intro,
    "",
    `- 当前版本：${version || "持续开发中"}`,
    `- 最近更新：${fmtDate(latestCommitDate)}`,
    `- 仓库地址：${p.home}`,
    "",
    "## 最近更新要点",
    "",
    ...changes.map((c) => `- ${c}`),
    "",
    `**[前往 GitHub 查看 →](${p.home})**`,
    "",
  ];
  const body = lines.join("\n").trim();

  return {
    title,
    body,
    headSha,
    releaseTag: release?.tag_name || "",
    updated: fmtDate(latestCommitDate),
    version,
    summary: `${p.shortName}${version ? ` ${version}` : ""}：${intro.slice(0, 110)}`,
  };
}

function writeStaticPost(p, info) {
  const frontmatter = [
    "---",
    `title: "${info.title.replace(/"/g, '\\"')}"`,
    `published: ${info.updated}`,
    `updated: ${info.updated}`,
    "draft: false",
    `description: "${info.summary.replace(/"/g, '\\"')}"`,
    'cover: ""',
    `category: "${p.category}"`,
    `tags: ["${p.shortName}"]`,
    'lang: "zh-CN"',
    `author: "dby-cc"`,
    `sourceLink: "${p.home}"`,
    "---",
    "",
  ].join("\n");
  fs.mkdirSync(POSTS_DIR, { recursive: true });
  const file = path.join(POSTS_DIR, `${p.id}.md`);
  fs.writeFileSync(file, frontmatter + info.body + "\n", "utf-8");
  return file;
}

async function blogApi(method, urlPath, body) {
  if (!BLOG_KEY) throw new Error("BLOG_API_KEY 未设置");
  const headers = { "x-api-key": BLOG_KEY, Accept: "application/json" };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BLOG_BASE}/api${urlPath}`, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(45000),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    throw new Error(`主站 API ${method} ${urlPath} -> ${res.status}: ${text.slice(0, 400)}`);
  }
  return data;
}

/** 幂等创建/更新主站文章并发布，返回 postId */
async function publishToBlog(p, info, state) {
  const data = {
    title: info.title,
    summary: info.summary,
    contentMarkdown: info.body,
  };
  let postId = state?.postId;
  if (postId) {
    // 已有文章：更新内容并固定 slug
    await blogApi("PATCH", `/admin/posts/${postId}`, { data: { ...data, slug: p.slug } });
  } else {
    // 首次：创建草稿并固定 slug
    const created = await blogApi("POST", "/admin/posts", { data });
    postId = created.id;
    await blogApi("PATCH", `/admin/posts/${postId}`, { data: { slug: p.slug } });
  }
  await blogApi("POST", `/admin/posts/${postId}/publish`, {});
  return postId;
}

async function main() {
  const state = fs.existsSync(STATE_FILE)
    ? JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"))
    : {};
  let changed = 0;

  for (const p of PROJECTS) {
    console.log(`[sync-projects] 检查 ${p.repo} ...`);
    const info = await collectProject(p);
    const prev = state[p.id];
    const same = prev && prev.headSha === info.headSha && prev.releaseTag === info.releaseTag;
    if (same && !force) {
      console.log(`[sync-projects] ${p.repo} 无更新 (${info.headSha.slice(0, 7)})，跳过`);
      continue;
    }
    console.log(`[sync-projects] ${p.repo} 有更新 ${prev ? `${prev.headSha.slice(0, 7)} -> ` : ""}${info.headSha.slice(0, 7)} ${info.version}`);

    if (dryRun) {
      console.log(`[dry-run] 标题: ${info.title}\n${info.body}\n---`);
      continue;
    }

    const file = writeStaticPost(p, info);
    console.log(`[sync-projects] 静态站已写 ${path.relative(ROOT, file)}`);
    const postId = await publishToBlog(p, info, prev);
    console.log(`[sync-projects] 主站已发布 postId=${postId} slug=${p.slug}`);

    state[p.id] = {
      headSha: info.headSha,
      releaseTag: info.releaseTag,
      version: info.version,
      postId,
      updatedAt: new Date().toISOString(),
    };
    changed += 1;
  }

  if (!dryRun && changed) {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf-8");
  }
  console.log(`[sync-projects] 完成，更新 ${changed} 个项目${dryRun ? "（dry-run）" : ""}`);
}

main().catch((err) => {
  console.error("[sync-projects] 致命错误:", err.message);
  process.exit(1);
});
