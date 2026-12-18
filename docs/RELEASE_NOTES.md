## 中文

### 新功能

- 重构主导航为精简 4 格布局（发现、订阅、书架、设置），并将带缩略图货架的「发现」门户设为默认首页，打开即可按领域直接浏览作品，顶部一键切换推荐、站点目录、排行榜与全局搜索。
- 在「设置 → 账号与站点」新增独立的「站点账号」集中登录专区，集中管理 Pixiv、E-Hentai、X、Telegram、FANBOX 等站点账号，配置账号时零内容抓取、不卡顿。
- 在「设置 → 外观」新增「默认启动页」设置，支持在发现（推荐缩略图）与订阅（关注更新）之间自由切换。
- 新增跨平台脱敏诊断日志落盘与导出功能，支持导出纯文本或 JSON 报告及严格脱敏模式；Android 端导出时直接调用系统分享面板，方便一键发送反馈。

### 改进

- 优化「发现」页默认排序，优先展示免登录即可直出缩略图的站点，减少首次打开时的登录报错干扰，并提升下方货架预加载流畅度。
- 运行诊断日志改为白名单自动记录全链路接口错误、耗时与登录同步状态，并滚动持久化至本地，重启或异常退出后仍可完整导出排查。
- 全面同步项目文档与多语言说明，移除已退役的旧原生客户端遗留内容。

## English

### New

- Streamlined primary navigation into a clean 4-tab layout (Discover, Subscriptions, Library, Settings) and made the thumbnail-first Discover portal the default home page with quick switching across Recommended, Site Directory, Rankings, and global search.
- Moved site sign-in management into a dedicated Settings → Site Accounts section for Pixiv, E-Hentai, X, Telegram, FANBOX, and more, avoiding feed-loading stalls when configuring logins.
- Added a Default Start Page option under Settings → Appearance to choose between Discover (recommended thumbnails) and Subscriptions (following updates).
- Added cross-platform rolling diagnostic log persistence and sanitized report export (TXT and JSON, with optional strict redaction), plus native Android system share sheet integration for one-tap sharing.

### Improvements

- Prioritized login-free sources by default on Discover shelves so new users immediately see thumbnails without hitting login walls, and smoothed shelf preloading while scrolling.
- Expanded whitelist-only diagnostic logging to capture API error codes, status codes, durations, and auth sync outcomes across restarts while redacting credentials, cookies, titles, and local paths.
- Updated repository documentation and multilingual guides to match the unified PulpPark Tauri v2 architecture.
