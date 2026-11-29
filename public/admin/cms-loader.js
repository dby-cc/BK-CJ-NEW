/* 滨海站后台加载器：先注入天青液态玻璃主题，再加载 Decap CMS 本体 */
(function () {
    // 注入主题样式表（带版本号，绕过 CDN 缓存，确保后台立即用上新主题）
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/admin/theme.css?v=v3-glass2";
    document.head.appendChild(link);

    // 加载真正的 Decap CMS
    var script = document.createElement("script");
    script.src = "https://unpkg.com/decap-cms@3.9.0/dist/decap-cms.js";
    document.body.appendChild(script);
})();
