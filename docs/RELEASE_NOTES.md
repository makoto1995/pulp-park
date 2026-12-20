## 中文

### 改进与修复

- 将 X（Twitter）插件（`x.js` `0.0.31`）主页面与只读 GraphQL 查询统一切换至 `network.mode = "browser"`，在桌面端（CDP Chromium）与安卓端（System WebView）均使用真实浏览器 TLS/HTTP2 指纹发请求，大幅降低裸 HTTP 客户端触发 X 账号风控的风险；静态 CDN 脚本与匿名 FxTwitter 公开接口显式保持原生传输且不附带 X Cookie。
- 打通框架层同源只读浏览器请求对 `Authorization` 请求头的安全透传（[native_host.rs](../native/park-runtime/src/native_host.rs)、[browser_engine.rs](../clients/web/src-tauri/src/browser_engine.rs)、[AndroidSourceBrowser.kt](../clients/web/src-tauri/gen/android/app/src/main/java/io/pulppark/app/AndroidSourceBrowser.kt)），同时继续严格剥离 `Cookie` 与 `Proxy-Authorization`；安卓端对带 API 头的请求自动采用同源空白文档发起 `fetch()`，避免误导航至 `api.x.com` 根路径并与匿名请求隔离在不同 WebView Profile 中。
- 降低 X 插件风控行为：添加 `@用户名` 订阅时不再暗中调用 `FriendshipsCreate` 自动关注，未登录状态下可通过 `api.fxtwitter.com` 直接添加公开博主订阅并浏览公开图片/视频；同步关注与社群列表增加 `700ms` 翻页节流与 10 页上限，防止零延时连刷触发限流。

## English

### Improvements & Fixes

- Switched the X (Twitter) plugin (`x.js` `0.0.31`) home bootstrap and read-only GraphQL queries to `network.mode = "browser"`, routing requests through real Chromium/WebView TLS & HTTP/2 fingerprints on both desktop and Android to reduce automated-client risk; static CDN scripts and public FxTwitter endpoints explicitly stay on native transport without X cookies.
- Enabled safe same-origin `Authorization` header passthrough in browser-mode read requests across `park-runtime`, desktop `CdpSourceBrowser`, and `AndroidSourceBrowser.kt` (while continuing to strip `Cookie` and `Proxy-Authorization`), and added blank same-origin document fetching on Android for API-header requests (e.g. `api.x.com`) with separate WebView profiles for anonymous vs. credentialed fetches.
- Reduced X anti-bot triggers: resolving `@handle` subscriptions no longer issues background `FriendshipsCreate` mutations and works anonymously for public creators (including public image/video viewing via FxTwitter), and full following/community list fetches now apply `700ms` pacing with a 10-page cap.
