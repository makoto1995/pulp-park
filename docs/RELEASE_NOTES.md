## 中文

### 新增与优化
- 帖子正文中的站外链接在 Android 与 Windows 端改由独立隔离的内置浏览页打开，自动携带原帖所属站点的 HTTPS 来源（`Referer`），避免依赖来源校验的画师外链图包页被重定向离开，同时不与主应用及站点账号共享 Cookie，并保留一键切系统浏览器与附件下载能力。

### 修复
- 修复 Android 端进入登录/站点验证页时，主界面切后台导致离屏浏览器被卸载挂起，点击「完成并同步」等待超时报错的问题；验证窗口现会接力保持离屏浏览器在线，同步校验可即时完成。
- 修复「打开站点人工验证」未读取插件 `homepage` 导致误开登录页的问题，并在验证页加载前预热本机已有站点 Cookie，同时防止游客态会话 Cookie 在验证同步时降级覆写原有已登录凭据。
- 更新 `pixivFANBOX` 插件至 `0.0.19`，统一登录校验走浏览器会话通道并保留验证 Cookie，避免 Cloudflare 拦截误报或污染会话。

## English

### Improvements
- Post body external links on Android and Windows now open in an isolated in-app browser window carrying the originating site's HTTPS origin `Referer`, preventing referer-checked creator gallery pages from redirecting away while keeping site login cookies isolated and offering one-tap handoff to the system browser and downloads.

### Fixes
- Fixed Android site login/verification timing out when clicking "Complete & Sync" because pausing `MainActivity` detached the offscreen `AndroidSourceBrowser`; `SiteAuthActivity` now keeps the offscreen browser attached while in the foreground.
- Fixed "Open Manual Site Verification" falling back to `loginUrl` instead of `homepage`, added one-shot local loopback cookie seeding for verification windows, and prevented anonymous guest cookies from overwriting existing authenticated session cookies on sync.
- Updated the `pixivFANBOX` plugin to `0.0.19` so `account.login()` uses the browser-first API path and preserves Cloudflare verification cookies.
