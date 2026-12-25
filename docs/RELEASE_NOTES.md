## 中文

### 新功能
- 新增官方站点糖心Vlog（成人视频）与 2048AI短剧（AI 短剧），支持分类筛选、全站搜索、封面解密与在线播放。
- 聚合搜索新增按站点语言自动翻译搜索词选项，搜索结果自动将无结果与失败站点沉底显示。
- 发现页新增优先展示最新内容开关，可一键在默认推荐与最新排序之间切换。
- 站点管理页新增关键词搜索、按分类筛选及一键批量启用或停用站点。
- 视频播放器新增外挂与内嵌字幕轨道自动识别与切换，并支持鼠标移出后快速隐藏控制栏。
- 小说卡片内置六款书封样式，无封面小说作品展示更清晰。

### 改进
- 内置翻译在 Google 翻译不可用时自动回退至微软必应翻译，独立冷却并提升跨区翻译成功率。
- 作品详情页优化长标题折叠与完整查看弹窗、分组相关推荐书架、预览缩略图列数切换、视频与音声封面一键播放及长资讯页一键跳转底部。
- 站点域名解析在任意网络错误时支持自动切换可用镜像域名，提升弱网与换域恢复速度。
- 标签翻译查表与本地备份导出性能优化，导出备份不再阻塞正常读写。

### 修复
- 支持原始二进制前缀 XOR 图片解密，并修复部分 HLS 媒体流因服务器误报 MIME 类型导致无法播放的问题。

### 插件更新
- 推特（X）0.0.32：适配 X 网页端新版架构并保留浏览器会话与最新关注流。
- 黑料网 0.0.15、每日大赛 0.0.15、51吃瓜网 0.0.15：每日大赛新增标签、标签订阅与嵌套评论浏览，黑料网保留多域名镜像自动回退。
- Hanime1 0.0.15：补全 7 组共 247 个精细标签与日期、时长筛选。
- 黄果短剧 0.0.19、黄豆短剧 0.0.16、91短剧 0.0.16、肉视频短剧 0.0.5：修复搜索与镜像解析并同步最新剧集提取。
- CamwhoresBay 亚洲录播 0.0.9：补全精选流、排行榜、分类、标签与播放列表浏览并保留账号登录。
- Pornhub 0.0.16、XVideos 0.0.15、Rule34Video 0.0.15、Eporner 0.0.14、PornPics 0.0.14、色文网 0.0.13、itch.io 0.0.7、Gamcore 0.0.5、EroASMR 0.0.5：同步站点解析与浏览规则更新。

## English

### New
- Added official sources TangxinVlog (Adult Video) and 2048AI Drama (AI Drama) with filters, search, cover decryption, and playback.
- Added automatic search query translation by source language in aggregate search, sinking empty and failed sources to the bottom.
- Added a Prefer Latest toggle on the Discover page to switch between default feeds and latest releases.
- Added keyword search, category filtering, and batch enable/disable controls to the Sources management page.
- Added automatic subtitle/CC track detection and switching in the video player, plus faster controls auto-hide on mouse leave.
- Added six built-in book jacket designs for coverless novel cards.

### Improvements
- Added automatic fallback from Google Translate to Microsoft Bing Translator with independent cooldowns for more reliable built-in translation.
- Enhanced work detail pages with collapsible long titles and full-title dialog, grouped related shelves, preview column selector, one-click play overlay for video/audio covers, and jump-to-bottom button for long feed posts.
- Allowed the runtime domain resolver to fall back across mirror domains on any network error.
- Optimized tag translation lookups and switched backup export to a dedicated read-only database reader so exports do not block normal usage.

### Fixes
- Added raw prefix XOR image decryption support and fixed HLS playback failures caused by misreported media MIME types.

### Plugin updates
- X (Twitter) 0.0.32: Adapted to the updated X web frontend while preserving browser sessions and latest following timeline.
- Heiliao 0.0.15, MRDS 0.0.15, 51CG 0.0.15: Added MRDS tags, tag subscriptions, and nested comments while preserving Heiliao mirror fallbacks.
- Hanime1 0.0.15: Added 247 structured tags across 7 groups along with date and duration filters.
- Huangguo 0.0.19, Huangdou 0.0.16, 91Drama 0.0.16, Rouvideo Drama 0.0.5: Fixed search and mirror resolution and refreshed episode parsing.
- CamwhoresBay Asian Recordings 0.0.9: Added feeds, rankings, categories, tags, and playlists while preserving account login.
- Pornhub 0.0.16, XVideos 0.0.15, Rule34Video 0.0.15, Eporner 0.0.14, PornPics 0.0.14, Book18 0.0.13, itch.io 0.0.7, Gamcore 0.0.5, EroASMR 0.0.5: Updated site parsers and browsing rules.
