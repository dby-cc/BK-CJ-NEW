import type { APIRoute } from "astro";

// 全站访客统计（Cloudflare KV 驱动）
// - 今日访客：按「访客 IP + 北京时间当天」去重，全站精确统计
// - 总访客：一并返回，作为不蒜子的备用/校验值
// 需在 Cloudflare Pages 项目绑定 KV namespace，变量名 BLOG_STATS。
// 未绑定时安全降级：source=unavailable，前端回退到本机去重。
export const prerender = false;

// 最小 KV 接口声明，避免依赖 @cloudflare/workers-types（Cloudflare 运行时自动提供）
interface MiniKV {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

interface Env {
    BLOG_STATS?: MiniKV;
}

const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "private, no-store, must-revalidate",
        },
    });

// 北京时间(UTC+8)当天日期 YYYY-MM-DD
function beijingDate(): string {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 用 Web Crypto 对 IP 做 SHA-256，避免明文落库
async function hashIp(ip: string): Promise<string> {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 24);
}

export const GET: APIRoute = async (context) => {
    const env = (context.locals as { runtime?: { env?: Env } })?.runtime?.env;
    const kv = env?.BLOG_STATS;

    const clientIp =
        context.request.headers.get("CF-Connecting-IP") ||
        context.request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
        context.request.headers.get("X-Real-IP") ||
        "unknown";
    const today = beijingDate();

    // KV 未绑定 —— 让前端降级
    if (!kv) {
        return json({ total: null, today: null, source: "unavailable" });
    }

    try {
        const ipHash = await hashIp(clientIp);

        // 今日访客：同一 IP 当天只计一次
        const dayHitKey = `day:${today}:${ipHash}`;
        const dayCountKey = `count:day:${today}`;
        const alreadyToday = await kv.get(dayHitKey);
        if (!alreadyToday) {
            await kv.put(dayHitKey, "1", { expirationTtl: 60 * 60 * 26 }); // 26 小时后自动清理
            const curDay = Number((await kv.get(dayCountKey)) || "0");
            await kv.put(dayCountKey, String(curDay + 1), { expirationTtl: 60 * 60 * 24 * 60 });
        }
        const todayCount = Number((await kv.get(dayCountKey)) || "0");

        // 总访客：同一 IP 全站只计一次（作为不蒜子备用值）
        const totalHitKey = `total:${ipHash}`;
        let total = Number((await kv.get("count:total")) || "0");
        const seenTotal = await kv.get(totalHitKey);
        if (!seenTotal) {
            await kv.put(totalHitKey, today);
            total += 1;
            await kv.put("count:total", String(total));
        }

        return json({ total, today: todayCount, source: "kv" });
    } catch (e) {
        return json({
            total: null,
            today: null,
            source: "error",
            error: e instanceof Error ? e.message : String(e),
        });
    }
};
