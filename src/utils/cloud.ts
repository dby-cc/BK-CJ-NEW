// 云盘链接数据：由 Decap CMS 在后台维护，文件存放在 src/content/cloud/*.json
const cloudModules = import.meta.glob("../content/cloud/**/*.json", { eager: true });

export interface CloudLink {
    id: string;
    title: string;
    url: string;
    description?: string;
    platform: string;
    code: string;
}

export const cloudLinks: CloudLink[] = Object.entries(cloudModules)
    .map(([path, mod]: [string, any]) => {
        const data = mod.default || {};
        return {
            id: path.split("/").pop()?.replace(/\.json$/, "") || path,
            title: String(data.title || "未命名云盘"),
            url: String(data.url || ""),
            description: data.description ? String(data.description) : "",
            platform: data.platform ? String(data.platform) : "other",
            code: data.code ? String(data.code) : "",
        };
    })
    .filter((item) => item.url.startsWith("http://") || item.url.startsWith("https://"))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
