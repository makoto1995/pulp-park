## 中文

### 抖音式全屏短视频沉浸播放与移动端全端视觉排版重制

- **短视频重制为抖音式全屏上下跟手滑动流**：短视频页全面改为纯黑全视口竖滑体验，支持实时跟手阻尼拖拽与防误触换页，进入及切换下一条时自动播放并循环（滑走即自动暂停归零）；移除传统大体积播放器控制栏，替换为贴底极简细进度条（拖拽时自动加粗并居中显示时间戳），支持单击画面即时暂停/继续、长按 2× 加速，右侧悬浮毛玻璃圆按钮列（收藏 / 下载 / 详情 / 上下切换），并在 Android 端自动将顶部状态栏与底部手势栏切换为沉浸纯黑、退出时自动还原。
- **移动端作品详情与导航栏彻底清爽化**：修复移动端非视频/音声作品详情页封面缩成小邮票及大面积留白问题，改为左侧封面 + 右侧标题来源、下方对称双列操作按钮与属性栏的杂志化布局，隐藏冗余原站长 URL 编号胶囊；将移动端返回按钮收进单行顶栏左侧，移除根页面多余返回键与搜索页重复放大镜图标。
- **移动端小说阅读器沉浸画布与交互整合**：进入小说正文时自动切换无顶栏满幅阅读画布，修复首章打开跳过标题的定位偏差；把「设置」整合进底部四栏章节条并消除重叠悬浮触发球与重复标题，同步扁平化底部面板卡片嵌套并静默无意义的 404 章节批注报错。
- **移动端窄屏卡片、书架、站点页、帖子与搜索页统一打磨**：修复历史/章节横向卡片内按钮在窄屏被挤成竖排换行的问题，优化书架搜索工具栏与站点页快捷操作单行横滑排布，修正搜索页移动端标题列挤占空间、帖子顶栏换行与重复来源名、发现域页「继续看」跨分类串台以及设置根目录误高亮等细节。

## English

### Douyin/TikTok-Style Full-Viewport Short-Video Feed & Comprehensive Mobile UI Polish

- **Douyin/TikTok-Style Full-Viewport Short-Video Experience**: Rebuilt the short-video feed into a pure-black full-viewport vertical swipe stream with real-time finger-tracking drag resistance and accidental-scroll protection. Videos now auto-play and loop immediately on entry and swipe transitions (pausing and rewinding as you leave). Stripped bulky traditional player chrome in favor of a minimal bottom hairline progress bar (expanding with a centered timestamp while scrubbing), instant single-tap play/pause, long-press 2× speed, and a floating frosted right-hand action rail (Favorite, Download, Details, Up/Down). On Android, system status and gesture bars automatically switch to immersive dark mode inside the feed and restore on exit.
- **Mobile Magazine-Style Work Detail & Streamlined Navigation**: Fixed the collapsed thumbnail cover and massive whitespace bug on mobile work detail pages with a clean cover-plus-heading header and full-width symmetric 2-column action buttons and metadata grid, suppressing raw long URLs from code pills. Integrated the back action cleanly into the single-row mobile top bar and removed redundant root-tab back buttons and duplicate search icons.
- **Immersive Mobile Novel Reader**: Switched the mobile novel reader to an edge-to-edge canvas without topbar clutter, fixed initial chapter positioning so titles stay visible, unified Settings into the 4-item bottom chapter bar without floating-button collisions or nested card boxes, and silenced benign 404 chapter-note errors.
- **Narrow-Screen Layout & Polish Across Shelf, Sources, Posts, Search, Discover & Settings**: Prevented horizontal card and history-row action buttons from wrapping vertically on narrow screens, refined Shelf toolbars and horizontally scrollable Source quick actions, fixed Search header width, Post topbar wrapping and duplicate source labels, category-scoped Discover "Continue Watching" items, and cleared stale desktop active highlights on the mobile Settings root index.
