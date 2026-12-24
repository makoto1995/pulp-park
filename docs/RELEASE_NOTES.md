## 中文

### 新增站点与 Windows 启动体验优化

- **新增官方应用源 `contentnetwork`**：接入 `media.contentnetwork.net`（归属「创作社区」），支持按创作者、系列、角色、年份动态筛选、全站搜索、多段视频与写真图集混合帖子浏览、帖子短视频连续流以及免登创作者订阅与相册；原生接入应用内 Cloudflare 浏览器会话。
- **Windows 缺少 WebView2 原生提示与下载入口**：启动桌面窗口前自动通过原生 Win32 API 检测 Microsoft Edge WebView2 运行时并在启动异常时兜底捕获；缺少组件或启动失败时，按应用/系统语言（完整支持八语）弹出原生提示说明原因，并提供微软官方常青版 WebView2 下载链接，避免无声闪退。
- **Windows 发布包支持 Authenticode 代码签名**：发布流水线支持在配置签名证书时自动附加 Authenticode SHA-256 数字签名与 RFC 3161 时间戳。

## English

### New Source & Windows Startup Experience

- **New Official Source `contentnetwork`**: Added `media.contentnetwork.net` under Creator Communities with dynamic filtering by creator, series, character, and year, site-wide search, mixed multi-video and photo-gallery posts, short-video playback mode, and login-free creator subscriptions/albums using the built-in Cloudflare browser session.
- **Native Windows WebView2 Missing/Failure Notice**: Added a native Win32 pre-flight check and startup fallback for Microsoft Edge WebView2 Runtime on Windows; when the runtime is missing or fails to initialize, PulpPark shows a localized native dialog (8 languages) explaining the cause with a direct link to the official Microsoft Evergreen WebView2 installer instead of exiting silently.
- **Windows Authenticode Code Signing Support**: Updated the release pipeline to attach Authenticode SHA-256 signatures with RFC 3161 timestamps to Windows builds when signing credentials are configured.
