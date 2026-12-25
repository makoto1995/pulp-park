## 中文

### 新增
- 帖子正文自动识别 `http(s)://` 链接并渲染为可点击外链，在安卓、Windows、Linux 与 Web 端点击均可直接拉起系统浏览器打开。

### 修复
- 安卓端浏览器网络层改用本地拦截的真实 HTTPS 空文档路径（`/.park-read`）替代 `loadDataWithBaseURL`，确保同站 CORS 与带 Cookie 的同源资源请求正确携带 `Origin`、`SiteForCookies` 与站点会话。
- 为浏览器图片桥接显式禁用主文档导航，避免拉取图片域名时误请求站点首页。
- 覆盖升级安装包时，同步升级此前经应用内热更新过的旧版官方插件到安装包内置的更高版本；并修正含摘要文本但仅有预览图的帖子缓存判定，确保进入详情页时重新拉取完整正文与原图。

### 插件更新
- pixivFANBOX 0.0.17：为 `downloads.fanbox.cc` 启用带凭证的同源浏览器图片通道以加载已赞助纯图片帖原图，并在解析正文超链接时优先使用真实目标地址替换防爬展示文本。

## English

### Added
- Automatically linkifies `http(s)://` URLs inside post text so clicking any link opens cleanly in the system browser across Android, Windows, Linux, and Web.

### Fixes
- Switched Android browser blank-document setup from `loadDataWithBaseURL` to a locally intercepted HTTPS virtual path (`/.park-read`) so same-site CORS and credentialed same-origin fetches preserve first-party `Origin`, `SiteForCookies`, and site cookies.
- Explicitly disabled document navigation in the browser image bridge so image-host fetches do not attempt to load an HTML homepage.
- Upgraded older in-app hot-updated official plugins automatically when a newer bundled version ships in an app update, and fixed partial-cache detection for unlocked posts that only have preview-only media.

### Plugin updates
- pixivFANBOX 0.0.17: Added credentialed same-origin browser image fetching for `downloads.fanbox.cc` to load supporter-only image posts, and replaced decoy link display text with real target URLs from `block.links`.
