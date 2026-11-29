# 全站「今日访客」KV 绑定说明

站点已经写好 Cloudflare KV 统计代码（`src/pages/api/stats.ts`），前端也已完成对接。
总访客继续用不蒜子（真实历史累计，不丢数据），**今日访客**改为 KV 全站精确统计。

现在只差一步：**在 Cloudflare 后台创建一个 KV 命名空间并绑定到项目**。绑定后无需改代码、重新部署即自动生效。

## 操作步骤（约 2 分钟）

1. 打开 Cloudflare Dashboard → **Workers 和 Pages** → **KV**。
   （或直接访问 https://dash.cloudflare.com → 左上角账号 → 存储与数据库 → Workers KV）

2. 点 **创建命名空间**（Create namespace），名称填：
   ```
   blog-stats
   ```
   创建完成后会看到一串 **命名空间 ID**，先复制备用。

3. 回到 **Workers 和 Pages** → 你的项目 `bk-cj-new` → **设置**（Settings）
   → 点右侧的 **绑定**（Bindings）（新版界面没有"函数"这一项，KV 绑定已移到"绑定"里）
   → 找到 **KV 命名空间** 栏 → 点 **添加**（Add）。

4. 填写：
   - **变量名称**（Variable name）：`BLOG_STATS`  ← 必须完全一致，大小写敏感
   - **KV 命名空间**（KV namespace）：选择第 2 步创建的 `blog-stats`

5. 点 **保存**。**关键：必须重新部署一次才会生效**——当前线上运行的是加绑定之前那版 worker，
   读不到新绑定的 KV。到项目顶部 **部署**（Deployments）标签 → 点 **重新部署**（Redeploy）；
   或者推送任意一次代码触发自动部署亦可。

6. 验证：浏览器打开 `https://grbk.de5.net/api/stats/`，返回应为：
   ```json
   {"total":1,"today":1,"source":"kv"}
   ```
   看到 `"source":"kv"` 就说明 KV 已接通。首页侧栏「今日访客」会显示全站当天的真实去重人数。

## 说明

- 未绑定 KV 时，接口返回 `"source":"unavailable"`，前端自动回退到旧的本机去重方案，站点不会报错。
- 「今日访客」按访客 IP + 北京时间当天去重；IP 经 SHA-256 哈希后存储，不保存明文。
- 计数 key 设有过期时间（当天计数 60 天、单 IP 当天记录 26 小时），不会无限膨胀。
- KV 免费额度：每天 1000 次写、10 万次读、1GB 存储，个人博客完全够用。
