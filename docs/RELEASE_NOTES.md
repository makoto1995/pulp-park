## 中文

### 新功能
- 支持自定义 DoH（DNS over HTTPS）解析地址，并在连接失败时明确区分解析地址被拒与代理连接失败。
- 聚合搜索新增按站点语言自动翻译关键词选项与相关性排序，跨语种检索结果更贴合目标站。
- 底部/侧栏功能分区按钮支持双击平滑回到当前页面顶部。

### 改进
- 重做「订阅 → 更新内容」页面交互：收拢顶部控件为单行工具栏，多来源筛选改为横向滑动并支持三源及以上抽屉选择，精简卡片底部按钮并将屏蔽、删除与批量管理收纳至长按/更多浮层。

### 修复
- 修复 HLS 视频离线下载续传时因上游临时签名参数变化导致重选线路或中断的问题。
- 修复站点 Cookie 导入包含尾随或多余空分号时解析失败的问题。

### 插件更新
- 新增官方小说源：笔趣小说 0.0.1（支持排行榜、精品小说、分类书库、完本、搜索、完整目录与自动转码阅读）。
- 新增官方成人视频源：Porn4Fans 0.0.1、NotFans 0.0.1、XXTHOTS 0.0.1（支持热门/榜单、分类、搜索与 MP4 播放）。

## English

### New
- Added custom DoH (DNS over HTTPS) resolver configuration and distinct error reporting for rejected DNS addresses vs. proxy failures.
- Added optional site-language keyword translation and relevance ranking for aggregate search.
- Added double-tap on the active navigation section button to smoothly scroll back to the top of the page.

### Improvements
- Redesigned the Subscriptions → Updates view into a compact single-row toolbar with a horizontally scrollable source filter (plus a source picker drawer for 3+ sources), removed cramped card footer buttons, and moved block/delete/batch actions into a long-press / overflow floating menu.

### Fixes
- Fixed HLS download resumption failing when upstream playlist URLs rotate ephemeral signature query parameters.
- Fixed site cookie imports failing on trailing or empty semicolons.

### Plugin updates
- Added official novel source: Biqu100 0.0.1 (rankings, featured catalog, genre library, completed list, search, full TOC, and chapter transcoding).
- Added official adult video sources: Porn4Fans 0.0.1, NotFans 0.0.1, and XXTHOTS 0.0.1 (charts/popular feeds, categories, search, and MP4 playback).
