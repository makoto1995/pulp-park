## 中文

### 新功能

- PulpPark 1.0.0 正式发布，Windows、Linux 与 Android 三端统一基于全新 Tauri v2 架构交付，完整保留书库、阅读进度、下载与备份兼容。
- 新增全平台应用本体检查更新能力：支持启动后静默检测新版本与在设置关于页手动检查，自动解析中英文更新说明并匹配当前平台与架构的安装包直链，支持不再提醒当前版本。
- 全新 4 格主导航（发现、订阅、书架、设置）与缩略图优先的发现门户，并在设置中提供独立的站点账号登录专区与默认启动页切换。
- 新增跨站点通用条件订阅构建器、封面卡片化订阅更新流，以及跨平台脱敏诊断日志持久化与一键导出。
- 完整接通离线阅读与播放（支持漫画边下边读、小说、直链与分段视频流、音声及图文包）、流式无损 PDF 与 CBZ 导出（Android 调用原生系统分享与保存面板），以及视频下载与清晰度线路切换。

### 改进

- 全面重构移动端发现页排版：消除 Android 顶部多余留白，顶部整合为单行胶囊搜索与筛选栏，手机端首屏以高密度 2×2 满铺缩略图呈现，默认优先展示漫画、二次元美图、里番、三次元美图与视频领域。
- 统一作品封面裁切铺满显示，去除横图灰边，精简封面角标与操作按钮减少画面遮挡。
- 全面修复此前多个热门站点（Pixiv 关注插画与小说、X 正在关注与帖子详情、FANBOX、Telegram、短剧与吃瓜源、Rule34Video 等）并新增 e621、H-Flash 与 2AdultFlashGames 等站点。

### 修复

- 修复下载或导入漫画后离线阅读提示内容不存在、Android 端点击下载或导出闪退，以及视频未提前播放时无法直接创建下载任务的问题。
- 修复桌面与移动端插件版本校验及诊断导出报错处理问题。

## English

### New

- Released PulpPark 1.0.0 stable across Windows, Linux, and Android on the unified Tauri v2 architecture while preserving full library, progress, download, and backup compatibility.
- Added cross-platform app update checking with silent startup notifications and manual checks under Settings → About, showing localized release notes, platform-matched installer links, and per-version dismissal.
- Introduced the streamlined 4-tab navigation (Discover, Subscriptions, Library, Settings), a thumbnail-first Discover portal, a dedicated Settings → Site Accounts sign-in section, and configurable default start page.
- Added the universal conditional subscription builder, cover-rich subscription update cards, and rolling sanitized diagnostics logs with one-tap report export.
- Delivered full offline reading and playback (comics with read-while-downloading, novels, direct and segmented videos, audio, and post bundles), low-memory streaming PDF and CBZ exports with native Android share sheets, and video downloads with line switching.

### Improvements

- Redesigned the mobile Discover home layout to eliminate excess Android top spacing, consolidate the header into a single-row search and filter bar, and present a high-density 2x2 full-bleed cover grid prioritizing manga, illustrations, anime, galleries, and videos.
- Switched work card covers to full-bleed framing without grey letterboxing and refined corner controls to keep artwork unobstructed.
- Added e621, H-Flash, and 2AdultFlashGames sources and fixed key sites including Pixiv followed illustrations and novels, X following feeds and posts, FANBOX, Telegram, short drama and feed sources, and Rule34Video.

### Fixes

- Fixed offline reading reporting missing content after downloads or imports, Android crashes when downloading or exporting files, and video downloads failing without playing first.
- Fixed plugin version validation and diagnostic export error handling.
