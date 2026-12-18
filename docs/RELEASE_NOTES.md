## 中文

### 新功能

- 推出全新品牌 PulpPark，采用独立包名 io.pulppark.app 与独立自签名发布证书，支持与原版并行安装。
- Windows、Linux AppImage 与 Android 全面统一至纯 Rust + Tauri v2 架构，三端共享一致的订阅、书架、来源与设置体验。
- 新增全站通用条件订阅与可视化条件构建器，支持保存前实时匹配预览及带封面的卡片信息流与网格视图。
- 新增 e621、H-Flash、2 Adult Flash Games 等站点支持，免下载游玩 HTML5 与 Flash 网页游戏。

### 改进

- Android 原生网页登录页右上角按钮改为「完成并同步」，点击后就地校验账号并提示明确结果；网络或登录未完成时停留在页面内提示具体原因，不再静默闪退。
- 优化站点设置页布局，将账号状态与原站一键网页登录置顶，支持网页登录的站点默认折叠手动粘贴 Cookie 面板。
- 翻译服务接入多端点自动降级与限流恢复，优先命中当前语言词包。
- 全面清理已废弃的旧原生客户端代码并接入三端自动构建与发布 CI/CD 工作流。

### 修复

- 修复 Android 登录采集同名 Cookie 时匿名会话可能覆盖认证态 PHPSESSID 的问题，并补全登录子域采集。
- 修复 Pixiv 关注新作缺失小说、X 关注流与帖子详情异常、Telegram 登录态同步、Rule34Video 高画质线路、每日大赛、吃瓜网视频裁切、JavBus 与短剧站点加载失败等问题。

## English

### New

- Introduced PulpPark with independent package ID io.pulppark.app and independent release signing certificate for side-by-side installation.
- Unified Windows x64, Linux x86_64 AppImage, and Android onto a single Pure-Rust + Tauri v2 shell sharing Subscriptions, Library, Sources, and Settings.
- Added universal conditional subscriptions with a visual builder, live match preview, and cover-backed feed/grid updates.
- Added e621, H-Flash, and 2 Adult Flash Games with browser-based HTML5 and Flash playback.

### Improvements

- Android native site sign-in now verifies and persists sessions inside the auth view before closing, showing clear success toasts or inline error messages instead of silently backing out.
- Reordered source settings to place account status and one-tap web sign-in first, collapsing manual cookie paste for web-login sources.
- Added multi-endpoint translation fallback and cooldown handling while prioritizing local tag dictionaries.
- Removed retired legacy native clients and added automated three-platform CI/CD workflows.

### Fixes

- Fixed Android cookie collection potentially overwriting authenticated session cookies (such as Pixiv PHPSESSID) with anonymous cookies.
- Fixed Pixiv followed novels, X following feed and post details, Telegram session sync, Rule34Video playback, feed video sizing, JavBus, and short-drama sources.
