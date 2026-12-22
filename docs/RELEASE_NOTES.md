## 中文

### 界面与阅读体验焕新

- **全站 Editorial 纸墨视觉重塑**：统一采用暖象牙纸面（`#faf9f5` / 暗色暖炭墨 `#141413`）、燕麦控件面与 1px 细线分组，移除满屏套娃白框卡片、多余装饰阴影与高饱和品牌色干扰，将色彩归还给作品封面与媒体内容；引入衬线体阅读排印，支持在外观设置中保留默认墨色或切换低饱和主题色。
- **全站操作布局精简与去冗余文案**：重构作品详情页三层纸墨排印层级（顶部主舞台、衬线简介/作者/一体化标签与全宽选集列表、文末无框细线折叠区；移动端横版视频/音声采用全宽大封面）、订阅空状态引导、站点主页顶部工具栏（合并网格/列表图标切换与按需展开站内搜索）、书架收藏网格（移除每卡冗余分类按钮与角标冲突）、下载管理单行筛选栏、搜索页工具栏与站点账号双列细线列表，清理各页头重复入口与冗长说明文案，显著提升首屏内容占比。

### 视频、音声、帖子与离线下载升级

- **视频影院与自定义播放器**：全新双层缓冲/已播进度条、双击 `±10s` 快进退、长按 `2×` 倍速、画中画（PiP）、全局键盘快捷键、多集右侧选集栏与 3 秒自动连播倒计时；同步升级短视频流沉浸剧场。
- **音声专辑工坊**：全新双栏专辑控制台（上一首 / `±15s` / 顺序与单曲循环 / 睡眠定时器倒计时），重构为透明主题自适应的同步滚动台本与歌词（手滑暂停跟随与一键定位当前句）及曲目队列抽屉；音声文件树新增语义图标与面包屑。
- **帖子流、长文排版与统一灯箱**：频道帖子改为细线时间流与自适应多图网格，并在频道流和独立帖子页全面启用混合媒体灯箱；灯箱新增一键保存原图/视频到本地；长文新增顶部阅读进度条与连续图片自动画廊排版。
- **设置中心扁平化与独立站点登录抽屉**：全面移除设置页嵌套白框与卡片套卡片，并将「站点管理」内嵌至设置页内（与「站点账号」平级）；彻底剥离站点登录流程至原地抽屉，点击「站点账号」列表或站点主页工具栏中的「站点登录」即可就地完成网页登录、手动凭据/Cookie 填写或退出，不再跳离当前页面，单站点「站点设置」仅保留精简账号状态行与插件/网络配置。
- **全场景收藏与离线下载闭环（支持断网本地浏览）**：视频支持按清晰度下载、音声支持单轨（含字幕）或整部专辑下载、吃瓜长文与频道帖子均支持一键「下载全部内容」（包含正文、全部解码图片与内嵌 MP4/HLS 视频）并支持打包导出完整本地 ZIP，同时清理独立文章阅读页冗余章节导航栏并补充顶栏收藏/下载入口；全面打通断网离线本地浏览（阅读器优先命中本地离线文件、作品详情/章节目录/导航与离线封面在断网下无缝回退本地数据，E-Hentai 等已下载漫画断网可直接翻阅）；同步修复频道帖子收藏与下载的 `post_cache` / `downloadScope` 回退、书架 `presentation` 路由持久化与离线 `mediaKind` 归类问题。

## English

### Global Editorial Redesign

- **Warm Ivory Paper & Ink Visual System**: Unified all pages around a warm ivory paper canvas (`#faf9f5` / `#141413` dark ink), oat controls, and crisp 1px hairline dividers. Removed nested card-box clutter, decorative shadows, and loud accent chrome so artwork carries the color; introduced serif reading typography and a default monochrome Ink accent (with optional muted presets in Appearance settings).
- **Streamlined Layouts & Cleaner Copy**: Rebuilt work detail pages with a clear three-tier typographic hierarchy on flat paper (hero overview, serif synopsis/authors/unified tag pills and full-width episode rows, and frameless hairline disclosure rows below, with full-width landscape covers on mobile), cleaned up Library cards (removed per-card category buttons and badge overlaps), replaced multi-card onboarding with clean hairline rows, collapsed stacked source-page toolbars into a single bar with icon grid/list toggles and on-demand inline search, unified download and search filter bars, simplified Site Accounts into a clean two-column list, and removed verbose placeholder descriptions across pages.

### Video, Voice, Posts & Offline Downloads

- **Video Cinema & Custom Player**: Rebuilt `MediaSurface` with buffered/played dual-layer scrubbing, double-tap `±10s`, long-press `2×`, native Picture-in-Picture, global keyboard shortcuts, desktop multi-episode sidebar, cancelable 3-second auto-next countdown, and an upgraded short-video theater.
- **Voice Album Studio**: New two-column audio console with prev/next transport, `±15s` skip, loop modes, sleep timer countdown, theme-native transparent synced lyrics/script scrolling (with manual scroll pause and jump-to-current button), in-place track queue, and semantic file-tree icons.
- **Editorial Posts, Magazine Articles & Unified Lightbox**: Hairline post timelines with smart adaptive multi-image grids, unified mixed-media lightbox enabled in both channel feeds and standalone post views, direct save-to-device button inside the lightbox, and article reading progress bar with automatic consecutive-image galleries.
- **Flat Settings Center & Dedicated Site Login Drawer**: Eliminated nested card boxes across all Settings panels and embedded Site Management directly inside Settings alongside Site Accounts. Decoupled site login into an in-place drawer (`SourceAccountSheet`) accessible from Settings → Site Accounts and source headers without navigating away, leaving per-site Settings focused on plugin and network configuration with a concise account status row.
- **End-to-End Favorites, Offline Downloads & Offline Browsing**: Added unified status-aware favorite and download controls across video (quality picker), voice (current track with subtitles or full album), posts, and standalone/embedded articles ("Download All" including prose, all decoded images, and embedded MP4/HLS videos, with full local ZIP export and cleaned-up article reader header without redundant chapter navigation). Enabled true offline local browsing for downloaded works (including E-Hentai galleries): reader honors `preferOffline` with zero network requests, work details/chapters/navigation fall back cleanly to local storage when offline, and offline covers fall back to downloaded artwork. Also fixed post caching, `downloadScope` propagation, library `presentation` persistence, and accurate offline `mediaKind` classification.
