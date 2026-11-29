import type { APIRoute } from "astro";

// 访客地理位置 + 天气数据
// 优先用 Cloudflare 内置地理数据（request.cf）——不依赖外部定位接口，稳定且零延迟；
// 只有 cf 数据缺失时才回退到 ipwho.is。天气走 open-meteo（免费公开接口）。
export const prerender = false;

interface GeoData {
    success?: boolean;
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

// 响应随访客 IP 变化，绝不能让 CDN 公共缓存（否则所有访客看到同一个人的位置）
const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "private, no-store, must-revalidate",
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

// Cloudflare 返回的英文名 → 中文（覆盖常见中国城市，未命中时保留原名）
const CITY_ZH: Record<string, string> = {
    Beijing: "北京", Shanghai: "上海", Tianjin: "天津", Chongqing: "重庆",
    "Hong Kong": "中国香港", "Taipei": "中国台湾", Macao: "中国澳门",
    Guangzhou: "广州", Shenzhen: "深圳", Dongguan: "东莞", Foshan: "佛山",
    Hangzhou: "杭州", Ningbo: "宁波", Wenzhou: "温州", Nanjing: "南京",
    Suzhou: "苏州", Wuxi: "无锡", Changzhou: "常州", Xuzhou: "徐州",
    Chengdu: "成都", Wuhan: "武汉", "Xi'an": "西安", Xian: "西安",
    Zhengzhou: "郑州", Jinan: "济南", Qingdao: "青岛", Hefei: "合肥",
    Changsha: "长沙", Kunming: "昆明", Guiyang: "贵阳", Nanning: "南宁",
    Fuzhou: "福州", Xiamen: "厦门", Quanzhou: "泉州", Nanchang: "南昌",
    Taiyuan: "太原", Shijiazhuang: "石家庄", Tangshan: "唐山",
    Shenyang: "沈阳", Dalian: "大连", Harbin: "哈尔滨", Changchun: "长春",
    Hohhot: "呼和浩特", Baotou: "包头", Lanzhou: "兰州", Xining: "西宁",
    Yinchuan: "银川", Shizuishan: "石嘴山", Wuzhong: "吴忠", Guyuan: "固原",
    Urumqi: "乌鲁木齐", Lhasa: "拉萨", Haikou: "海口", Sanya: "三亚",
    Zhuhai: "珠海", Zhongshan: "中山", Huizhou: "惠州", Shantou: "汕头",
    Yangzhou: "扬州", Zhenjiang: "镇江", Nantong: "南通", Yancheng: "盐城",
    Jinhua: "金华", Jiaxing: "嘉兴", Shaoxing: "绍兴", Taizhou: "台州",
    Luoyang: "洛阳", Kaifeng: "开封", Xiangyang: "襄阳", Yichang: "宜昌",
    Mianyang: "绵阳", Deyang: "德阳", Zunyi: "遵义", Liuzhou: "柳州",
    Guilin: "桂林", Zhangzhou: "漳州", Putian: "莆田", Jiujiang: "九江",
    Handan: "邯郸", Baoding: "保定", Cangzhou: "沧州", Qinhuangdao: "秦皇岛",
    Weifang: "潍坊", Yantai: "烟台", Zibo: "淄博", Linyi: "临沂",
    "Anshan": "鞍山", Jilin: "吉林", Mudanjiang: "牡丹江", Daqing: "大庆",
    "Tokyo": "东京", "Osaka": "大阪", "Seoul": "首尔", "Singapore": "新加坡",
    "New York": "纽约", "Los Angeles": "洛杉矶", "London": "伦敦", "Paris": "巴黎",
};

function toChineseCity(city: string): string {
    if (/[\u4e00-\u9fa5]/.test(city)) return city;
    return CITY_ZH[city] || city;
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
        return json({ error: "无法获取访客位置" }, 502);
    }

    const location = {
        city: toChineseCity(city.replace(/市$/, "")) || "远方",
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
        );
    } catch {
        return json({ ...location, error: "天气数据暂时不可用" }, 200);
    }
};
