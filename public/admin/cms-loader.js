/* 滨海站后台加载器：先注入天青主题样式，再加载 Decap CMS 本体 */
(function () {
    // 注入主题样式表
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/admin/theme.css";
    document.head.appendChild(link);

    // 加载真正的 Decap CMS
    var script = document.createElement("script");
    script.src = "https://unpkg.com/decap-cms@3.9.0/dist/decap-cms.js";
    document.body.appendChild(script);
})();
