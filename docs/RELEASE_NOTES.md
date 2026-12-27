## 中文

### 新功能
- 分集视频批量下载新增下载前选线面板，支持按集选择线路或保持自动选择，并在提交失败后保留失败项供直接重试。

### 改进
- 优化封面磁盘缓存与跨页面图片加载复用，减少频繁写入时的目录扫描并支持按单个站点清理封面缓存。
- 优化首页发现页滚动防抖与列表缓存有效期，避免快速滑动触发多余请求或手动刷新闪现过期内容。
- 自动更新检查加入缓存与失败退避策略，减少后台重复请求触发限流，手动检查更新仍即时获取最新结果。

### 修复
- 修复下载删除中断后可能残留未完成删档任务的问题，重启后自动续删并严格校验待删范围。
- 修复跨源收藏迁移的章节号匹配规则，减少卷标题干扰与多数字误配，并兼容旧版 Web 备份的进度单位与小说偏移恢复。

### 插件更新
- 绅士漫画 0.0.11：修复部分章节仅能读取前三页的问题，缺页时自动补全完整图片列表。
- 红迪 0.0.18：支持订阅时直接粘贴社区短路径。
- PixiBB 0.0.13：稳定推荐列表翻页边界，并容忍归档分页中单篇作品临时故障。
- Gamcore 0.0.6：搜索接口返回 403 时自动回退公开标题索引检索。
- SpankBang 0.0.17：调整默认栏目与分类入口，避开根首页 403 限制。
- 91视频 0.0.19、Pornhub 0.0.18、xHamster 0.0.6、每日大赛 0.0.17、Hentai ASMR 0.0.7、Lush Stories 0.0.11、FC2 0.0.15、Google Lens 0.0.15、PornPics 0.0.15、RisuRealm 0.0.8、推特（X）0.0.33：修复部分页面搜索、评论、媒体解析与默认筛选异常。

## English

### New
- Added a pre-download line selector for multi-episode video downloads, allowing per-episode line selection or automatic selection while retaining failed items for direct retry.

### Improvements
- Improved persistent cover disk caching and cross-screen image loader reuse, reducing full directory scans on write and supporting per-source cover cache invalidation.
- Added scroll debouncing for home shelves and tightened browse cache lifetimes so fast scrolling avoids redundant requests and manual refreshes do not flash stale previews.
- Added caching and failure backoff for automatic app update checks to avoid hitting rate limits, while keeping manual update checks immediate.

### Fixes
- Resumed interrupted download deletions automatically on startup with stricter pending-deletion scope validation.
- Improved library migration chapter matching against volume titles and ambiguous numbers, and added legacy Web backup compatibility for playback timestamps and novel offsets.

### Plugin updates
- WNACG 0.0.11: Fixed some chapters truncating after the first three pages by resolving remaining photo entries automatically.
- Reddit 0.0.18: Added support for pasting short subreddit paths when creating subscriptions.
- PixiBB 0.0.13: Stabilized recommendation pagination boundaries and tolerated single-item upstream errors during archive paging.
- Gamcore 0.0.6: Fell back to the public title index when search requests return 403.
- SpankBang 0.0.17: Switched default feed and category entry to avoid 403 responses on the root homepage.
- 91porn 0.0.19, Pornhub 0.0.18, xHamster 0.0.6, 51cg / FeedMRDS 0.0.17, Hentai ASMR 0.0.7, Lush Stories 0.0.11, FC2 0.0.15, Google Lens 0.0.15, PornPics 0.0.15, RisuRealm 0.0.8, X / Twitter 0.0.33: Fixed search, comments, media parsing, and default filter issues across these sources.
