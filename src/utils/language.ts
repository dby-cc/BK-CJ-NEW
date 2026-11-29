import {
    type SupportedLanguage,
    SUPPORTED_LANGUAGES,
    LANGUAGE_REGION_MAP,
} from "@i18n/language";
import { siteConfig } from "@/config";

// 重新导出以保持向后兼容
export { SUPPORTED_LANGUAGES, type SupportedLanguage };

/**
 * 获取默认语言配置（来自站点 config 或页面的 config-carrier）
 */
export function getDefaultLanguage(): string {
    const fallback = siteConfig.lang;
    if (typeof document !== "undefined") {
        const configCarrier = document.getElementById("config-carrier");
        return configCarrier?.dataset.lang || fallback;
    }
    return fallback;
}

/**
 * 解析语言代码为 SupportedLanguage。
 * 如果 code 不在 SUPPORTED_LANGUAGES 中，尝试在 LANGUAGE_REGION_MAP 中查找。
 */
function resolveSupportedLang(code: string): SupportedLanguage | undefined {
    // 统一规范化：小写 + 连字符转下划线（兼容 zh_CN / zh-CN / ZH_HANS 等写法）
    const normalized = code.toLowerCase().replace(/-/g, "_");
    if (SUPPORTED_LANGUAGES.includes(normalized as SupportedLanguage)) {
        return normalized as SupportedLanguage;
    }
    if (normalized in LANGUAGE_REGION_MAP) {
        return LANGUAGE_REGION_MAP[normalized];
    }
    return undefined;
}

/**
 * 获取解析后的站点语言代码
 */
export function getResolvedSiteLang(): SupportedLanguage {
    const configLang = getDefaultLanguage();
    const resolved = resolveSupportedLang(configLang);
    if (resolved) return resolved;
    // 如果 siteConfig.lang 不合规，则使用浏览器检测到的语言
    return detectBrowserLanguage();
}

/**
 * 检测浏览器语言并返回支持的语言代码
 */
export function detectBrowserLanguage(fallbackLang: SupportedLanguage = "en"): SupportedLanguage {
    // 服务端渲染时返回备用语言
    if (typeof window === "undefined" || typeof navigator === "undefined") {
        return fallbackLang;
    }
    // 获取浏览器语言列表
    const browserLangs = navigator.languages || [navigator.language];
    // 遍历浏览器语言列表，找到第一个支持的语言
    for (const browserLang of browserLangs) {
        // 尝试完整 BCP 47 标签匹配（例如 zh-CN → zh_cn → LANGUAGE_REGION_MAP）
        const normalized = browserLang.toLowerCase().replace("-", "_");
        const resolved = resolveSupportedLang(normalized);
        if (resolved) return resolved;
        // 尝试主语言代码匹配（例如 zh-CN → zh → LANGUAGE_REGION_MAP）
        const langCode = normalized.split("_")[0];
        if (!langCode) continue;
        const resolvedPrimary = resolveSupportedLang(langCode);
        if (resolvedPrimary) return resolvedPrimary;
    }
    // 如果没有找到支持的语言，返回备用语言
    return fallbackLang;
}
