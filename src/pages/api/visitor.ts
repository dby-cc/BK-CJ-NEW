import type { APIRoute } from "astro";

// 访客地理位置 + 天气数据（免费公开接口，无需密钥）
// 从 Cloudflare 请求头读取真实访客 IP，服务端代理避免前端跨域与隐私暴露。
export const prerender = false;

interface GeoData {
    success?: boolean;
    city?: string;
    region?: string;
    country?: string;
    latitude?: number;
    longitude?: number;
}

const json = (data: unknown, status = 200, cacheSeconds = 600) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": `public, max-age=${cacheSeconds}`,
        },
    });

function windDirection(deg: number): string {
    const dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
    return dirs[Math.round(deg / 45) % 8] ?? "";
}

export const GET: APIRoute = async ({ request }) => {
    try {
        const clientIp =
            request.headers.get("CF-Connecting-IP") ||
            request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
            "";
        const geoUrl = clientIp
            ? `https://ipwho.is/${encodeURIComponent(clientIp)}?lang=zh-CN`
            : "https://ipwho.is/?lang=zh-CN";

        const geoRes = await fetch(geoUrl, {
            headers: { "user-agent": "visitor-widget/1.0" },
        });
        if (!geoRes.ok) return json({ error: "定位服务暂时不可用" }, 502, 60);
        const geo = (await geoRes.json()) as GeoData;
        if (
            geo.success === false ||
            typeof geo.latitude !== "number" ||
            typeof geo.longitude !== "number"
        ) {
            return json({ error: "无法获取访客位置" }, 502, 60);
        }

        const lat = geo.latitude;
        const lon = geo.longitude;
        const weatherUrl =
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
            `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,is_day` +
            `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max` +
            `&timezone=auto&forecast_days=1`;
        const weatherRes = await fetch(weatherUrl);
        if (!weatherRes.ok) return json({ error: "天气服务暂时不可用" }, 502, 60);
        const w = (await weatherRes.json()) as any;

        const current = w.current || {};
        const daily = w.daily || {};
        return json(
            {
                city: (geo.city || geo.region || "远方").replace(/市$/, ""),
                region: (geo.region || geo.country || "").replace(
                    /省$|自治区$|回族自治区$|壮族自治区$|维吾尔自治区$|特别行政区$/g,
                    "",
                ),
                weatherCode: current.weather_code ?? 0,
                isDay: current.is_day !== 0,
                temperature: Math.round(current.temperature_2m ?? 0),
                apparent: Math.round(current.apparent_temperature ?? 0),
                max: Math.round(daily.temperature_2m_max?.[0] ?? 0),
                min: Math.round(daily.temperature_2m_min?.[0] ?? 0),
                humidity: Math.round(current.relative_humidity_2m ?? 0),
                windSpeed: Math.round(current.wind_speed_10m ?? 0),
                windDirection: windDirection(current.wind_direction_10m ?? 0),
                precipitationProbability: Math.round(
                    daily.precipitation_probability_max?.[0] ?? 0,
                ),
                precipitation: current.precipitation ?? 0,
                uvIndex: Math.round(daily.uv_index_max?.[0] ?? 0),
                sunrise: (daily.sunrise?.[0] || "").slice(11, 16),
                sunset: (daily.sunset?.[0] || "").slice(11, 16),
                timezone: w.timezone || "Asia/Shanghai",
            },
            200,
            600,
        );
    } catch {
        return json({ error: "数据获取失败" }, 500, 60);
    }
};
