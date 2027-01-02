## 中文

### 新增与改进
- 下载清单与离线阅读无缝衔接：下载页纳入 `KeepAliveView` 保活，从离线阅读器点击「返回下载」或手势返回时瞬间切回原页面，完整保留分类/搜索筛选条件与滚动位置，不再重新加载。
- 优化大批量删除体验：后端新增聚合批量删除接口并抑制中间刷屏刷新，前端改为每批 15 项递增删除，确认弹窗自动折叠长列表，底部实时显示「正在删除 X / Y…」进度条并即时移除已删条目。
- 优化 EhViewer 本地导入标签补全流程：改为每批 50 部增量拉取并即时保存进度，支持实时显示处理进度、随时停止、断点续传、限流自动早停及明确展示失败原因；0 标签画廊补全完成后不再重复排队，缺失 Token 的作品不再长期占用待补全提示。
- 打通离线下载内容的站内原始页跳转：离线阅读器顶栏与下载页「更多操作」菜单均新增框架内「作品详情」入口；本地导入的 EhViewer 作品自动映射到站内 E-Hentai 详情页，帖子/文章类离线下载自动跳转至站内帖子页。
- 显著提升离线漫画阅读流畅度：离线单页图片改用内存缓存零数据库锁快路径与本地原图直读，并为离线漫画阅读器补齐视口窗口化渲染、宽高比占位与异步解码，消除多页漫画开屏并发风暴与滚动卡顿。

### 修复
- 修复 EhViewer 标签在线补全因请求域名白名单为空导致全部请求被拦截失败的问题。
- 修复书架等页面原生弹窗「更多」菜单在移动端与桌面端错误居中悬浮的问题，统一锚定在触发按钮下方。
- 修复书架收藏页中本地导入作品封面无法加载，以及封面加载失败占位文字溢出并遮挡选择框和按钮的问题。
- 修复作品详情页「打开原站」在 Android WebView 下无法正常拉起外部浏览器的问题。

## English

### Added & Improved
- Seamless Downloads-to-Offline navigation: kept the Downloads view alive via `KeepAliveView` and restored native back navigation from the offline reader, preserving active filters, DOM state, and exact scroll position without reloading.
- Smooth large-batch deletion: added an aggregated batch-delete endpoint without intermediate refresh storms, compacted long confirmation dialogs, and added a floating live progress bar ("Deleting X / Y…") with immediate optimistic item removal.
- Reworked EhViewer local metadata enrichment into incremental 50-item batches with immediate SQLite persistence, live progress, instant stop, automatic rate-limit pause, and visible failure details; enriched zero-tag galleries and tokenless works no longer linger in the pending queue.
- Added in-app origin navigation for offline downloads: both the offline reader header and the Downloads "More actions" sheet now jump directly to the in-app work or post detail page (automatically mapping imported EhViewer works to E-Hentai and article downloads to post routes).
- Greatly improved offline comic reader responsiveness: added a zero-SQLite, zero-queue fast path for unmodified local comic pages with immutable browser caching, plus viewport windowing, aspect-ratio placeholders, and async decoding to prevent multi-hundred-page fetch storms and scroll jank.

### Fixes
- Fixed EhViewer tag enrichment failing on every gallery because the outbound `api.e-hentai.org` POST request passed an empty domain allowlist.
- Fixed native `[popover]` overflow menus ("More") centering on screen instead of anchoring beneath their trigger button on mobile and desktop.
- Fixed local imported covers failing to render in Shelf → Favorites, and contained cover-error placeholders cleanly inside the cover frame without overlapping controls.
- Fixed the Work Detail "Open original site" action not launching an external browser inside Android WebView.
