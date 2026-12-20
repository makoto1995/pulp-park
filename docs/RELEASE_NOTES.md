## 中文

### 修复

- 为安卓端补齐内置 WebView `SourceBrowser` 引擎（[AndroidSourceBrowser.kt](../clients/web/src-tauri/gen/android/app/src/main/java/io/pulppark/app/AndroidSourceBrowser.kt) + [android_browser_bridge.rs](../clients/web/src-tauri/src/android_browser_bridge.rs)）：彻底修复 **Hanime1、MissAV、Tik.porn** 及其他 20 余个 `network.mode = "browser"` / `imageNetwork.mode = "browser"` 站点在安卓端加载不出卡片或封面失败的问题；使用 `androidx.webkit` 多 Profile 实现源隔离与 Cookie 分区，清洗 `; wv` / `Version/x.y` UA 标记并与人工验证窗口保持一致，保留完整 TLS 校验与域名白名单，并在触发 Cloudflare 挑战时及时提示人工验证。
- 升级 Hanime1 插件至 `0.0.13`：适配站点最新改版的 `div[class^="horizontal-card"]` / `div[class^="video-item-container"]` 卡片结构、搜索页 `input#skip-page-input` 分页总页数、观看页 `#playlist-scroll .playlist-hover-wrap` 系列列表与 `const source =` 视频源脚本兜底，同时保持对旧版里番竖版封面的兼容。
- 修复桌面端 `CdpSourceBrowser` 将 `Attention Required! | Cloudflare` 403 挑战页误判为永久防火墙拦截（`BLOCKED`）的问题，仅在存在真实 WAF 封禁特征（`cf-error-details` 与封禁码）时标记为 `BLOCKED`，其余正常提示「站点人工验证」。

## English

### Fixes

- Implemented the native Android WebView `SourceBrowser` engine (`AndroidSourceBrowser.kt` + loopback token-authenticated `android_browser_bridge.rs`): fixes **Hanime1, MissAV, Tik.porn**, and 20+ other `network.mode = "browser"` / `imageNetwork.mode = "browser"` sources failing to load cards or browser-fetched covers on Android; uses `androidx.webkit` `MULTI_PROFILE` for per-source cookie isolation, aligns clean Chrome User-Agent with the manual verification window, preserves TLS validation and domain boundaries, and surfaces interactive Cloudflare challenges promptly as `VERIFICATION_REQUIRED`.
- Upgraded the Hanime1 plugin to `0.0.13` to support the redesigned `horizontal-card` / `video-item-container` cards, `input#skip-page-input` search pagination, `.playlist-hover-wrap` watch-page playlists, and `const source =` video URL fallback while retaining legacy simplified portrait card parsing.
- Fixed desktop `CdpSourceBrowser` misclassifying `Attention Required! | Cloudflare` 403 challenge pages as hard WAF blocks (`BLOCKED`) instead of `VERIFICATION_REQUIRED`.
