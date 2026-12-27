## 中文

### 改进
- 优化下载管理页面与队列性能：新增仅扫描 `download_tasks` 表的专用轻量查询，替代原先进入下载页、统计下载分类和响应下载状态变更时反复全库扫描书库与历史的慢路径；下载页改为轻量站点名查询与列表骨架屏，进入更快。
- 精简下载卡片按钮布局：移除下载页中的「收藏分类」与每张卡片上常驻的「下载分类」按钮和复选框，已归类作品以低调只读标签展示；改为长按卡片（或点击顶栏「批量选择」）进入多选模式，通过底部悬浮操作栏批量移动下载分类、暂停/恢复或删除。

### 修复
- 修复连续添加下载任务时因入队阶段同步联网拉取详情与全库刷新抢锁导致的界面卡死问题，改为纯本地即时入队并在并发槽位释放后自动接力排队中的下载任务。
- 修复下载进行中暂停、取消或删除旧任务时未中止后台下载线程导致的锁竞争卡死问题：操作时立即取消对应运行中的任务请求并释放槽位。

## English

### Improvements
- Sped up loading the Downloads page and processing download updates: added a dedicated `download_tasks`-only query instead of repeatedly scanning the entire library and history on every download list, label count, or status event; switched the Downloads page to minimal source-name queries and a list skeleton.
- Decluttered Downloads cards: removed library category buttons and per-card download-label / checkbox clutter, showing assigned download labels as subtle read-only tags; long-pressing any card (or tapping "Select multiple") now opens a floating bottom action bar for batch label moves, pause/resume, and deletion.

### Fixes
- Fixed UI freezes when queueing multiple downloads in succession by removing synchronous network `detail()` lookups during enqueue, scoping download event refreshes to downloads only, and automatically starting queued tasks as worker slots free up.
- Fixed hangs when pausing, cancelling, or deleting an active download by tracking and immediately cancelling the in-flight worker request handle.
