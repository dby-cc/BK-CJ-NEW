import type { APIRoute } from "astro";

// 访客地理位置 + 天气数据
// 优先用 Cloudflare 内置地理数据（request.cf）——不依赖外部定位接口，稳定且零延迟；
// 只有 cf 数据缺失时才回退到 ipwho.is。天气走 open-meteo（免费公开接口）。
export const prerender = false;

interface GeoData {
    city?: string;
    region?: string;
    country?: string;
    latitude?: number;
    longitude?: number;
}

interface CfGeo {
    city?: string;
    region?: string;
    country?: string;
    latitude?: string;
    longitude?: string;
    timezone?: string;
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

function cleanRegion(region: string): string {
    return region.replace(
        /省$|自治区$|回族自治区$|壮族自治区$|维吾尔自治区$|特别行政区$/g,
        "",
    );
}

export const GET: APIRoute = async ({ request }) => {
    let city = "";
    let region = "";
    let lat = Number.NaN;
    let lon = Number.NaN;
    let timezone = "";

    // 1) Cloudflare 内置 IP 地理数据（最可靠）
    const cf = (request as Request & { cf?: CfGeo }).cf;
    if (cf) {
        city = cf.city || "";
        const rawRegion = cf.region || cf.country || "";
        // Cloudflare 对中国省份可能返回英文，英文时不用，改由 country 兜底
        region = /[\u4e00-\u9fa5]/.test(rawRegion)
            ? cleanRegion(rawRegion)
            : cf.country === "CN"
              ? "中国"
              : "";
        lat = Number.parseFloat(cf.latitude || "");
        lon = Number.parseFloat(cf.longitude || "");
        timezone = cf.timezone || "";
    }

    // 2) cf 数据缺失时回退到 ipwho.is
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        try {
            const clientIp =
                request.headers.get("CF-Connecting-IP") ||
                request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
                "";
            const geoUrl = clientIp
                ? `https://ipwho.is/${encodeURIComponent(clientIp)}?lang=zh-CN`
                : "https://ipwho.is/?lang=zh-CN";
            const geoRes = await fetch(geoUrl, {
                headers: { "user-agent": "Mozilla/5.0 (compatible; visitor-widget/1.0)" },
            });
            if (geoRes.ok) {
                const geo = (await geoRes.json()) as GeoData;
                if (geo.success !== false && typeof geo.latitude === "number" && typeof geo.longitude === "number") {
                    city = geo.city || "";
                    region = cleanRegion(geo.region || geo.country || "");
                    lat = geo.latitude;
                    lon = geo.longitude;
                }
            }
        } catch {
            // 静默降级到下方错误返回
        }
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return json({ error: "无法获取访客位置" }, 502, 60);
    }

    // 3) Cloudflare 的城市名多为英文，尝试用 ipwho.is 中文包补全（失败不影响主流程）
    if (city && !/[\u4e00-\u9fa5]/.test(city)) {
        try {
            const clientIp =
                request.headers.get("CF-Connecting-IP") ||
                request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
                "";
            if (clientIp) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 3000);
                try {
                    const res = await fetch(
                        `https://ipwho.is/${encodeURIComponent(clientIp)}?lang=zh-CN`,
                        { signal: controller.signal },
                    );
                    if (res.ok) {
                        const geo = (await res.json()) as GeoData;
                        if (geo.success !== false && geo.city && /[\u4e00-\u9fa5]/.test(geo.city)) {
                            city = geo.city;
                            if (geo.region && /[\u4e00-\u9fa5]/.test(geo.region)) {
                                region = cleanRegion(geo.region);
                            }
                        }
                    }
                } finally {
                    clearTimeout(timer);
                }
            }
        } catch {
            // 保留 Cloudflare 的英文城市名
        }
    }

    const location = {
        city: city.replace(/市$/, "") || "远方",
        region,
    };

    // 3) 天气数据（失败时仍返回位置，前端至少能显示欢迎语）
    try {
        const weatherUrl =
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
            `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,is_day` +
            `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max` +
            `&timezone=auto&forecast_days=1`;
        const weatherRes = await fetch(weatherUrl);
        if (!weatherRes.ok) throw new Error(`weather ${weatherRes.status}`);
        const w = (await weatherRes.json()) as any;
        const current = w.current || {};
        const daily = w.daily || {};
        return json(
            {
                ...location,
                weatherCode: current.weather_code ?? 0,
                isDay: current.is_day !== 0,
                temperature: Math.round(current.temperature_2m ?? 0),
                apparent: Math.round(current.apparent_temperature ?? 0),
                max: Math.round(daily.temperature_2m_max?.[0] ?? 0),
                min: Math.round(daily.temperature_2m_min?.[0] ?? 0),
                humidity: Math.round(current.relative_humidity_2m ?? 0),
                windSpeed: Math.round(current.wind_speed_10m ?? 0),
                windDirection: windDirection(current.wind_direction_10m ?? 0),
                precipitationProbability: Math.round(daily.precipitation_probability_max?.[0] ?? 0),
                precipitation: current.precipitation ?? 0,
                uvIndex: Math.round(daily.uv_index_max?.[0] ?? 0),
                sunrise: (daily.sunrise?.[0] || "").slice(11, 16),
                sunset: (daily.sunset?.[0] || "").slice(11, 16),
                timezone: w.timezone || timezone || "Asia/Shanghai",
            },
            200,
            600,
        );
    } catch {
        return json({ ...location, error: "天气数据暂时不可用" }, 200, 120);
    }
};
