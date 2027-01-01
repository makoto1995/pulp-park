## 中文

### 新增与改进
- 重新设计「下载、本地导入与下载分类管理」整套前端交互与视觉层级：下载分类栏改为单行横向滚动并固定右侧管理入口，搜索/筛选/视图切换合并为单行，已完成卡片去除冗余绿标并将低频导出/移动/删除收纳进统一的「更多」抽屉，单部作品也可直接调整下载分类。
- 下载分类管理改为清爽单行列表：以行内图标切换默认分类、原地重命名与删除确认，排序收纳进按需触发的「调整顺序」模式；移动下载分类升级为全行可点击单选列表。
- 本地导入（`Tachiyomi / EhViewer`、`TXT / EPUB`、`CBZ 漫画`）统一为「选源 → 确认与导入」两阶段渐进体验，选源前隐藏二级归类表单，扫描后给作品列表充足展示空间。
- 优化移动端底部抽屉（`AdaptiveSheet`）：打开时不再自动聚焦输入框唤起软键盘遮挡屏幕，且高度贴合实际内容。

### 修复
- 修复导入超过 500 页的 EhViewer 本子时，因二进制 `.ehviewer` 或新版 `SpiderInfo` 行格式误解析导致作品标题乱码，以及 Android 端超长中文目录名写入异常的问题。
- 修复导入本地目录（含 Android 原生文件夹选择）时未自动创建并同步下载分类的问题：现按 EhViewer 数据库分类、子分类目录、所选目录名与格式兜底逐级自动归类，并在导入后自动刷新下载分类列表。

## English

### Added & Improved
- Redesigned the Downloads page, Local Import flows, and Download Label Management for cleaner hierarchy and breathing room: single-line scrollable label bar with a pinned manage button, single-row search/filter/view toolbar, cleaner cards without redundant completed badges, and a unified More Actions sheet (enabling direct label moves on single works).
- Rebuilt Download Label Management into a crisp single-row list with inline default toggle, rename, and delete confirmation, plus an on-demand Reorder mode; upgraded Move Download Label to a full-row clickable picker.
- Unified local import tabs (`Tachiyomi / EhViewer`, `TXT / EPUB`, `CBZ`) into a progressive two-stage flow that keeps source selection uncluttered before showing scanned items and classification options.
- Improved mobile bottom sheets (`AdaptiveSheet`) so opening a sheet no longer auto-focuses inputs to summon the soft keyboard, and sheet height fits actual content instead of stretching blank space.

### Fixes
- Fixed corrupted titles when importing 500+ page EhViewer galleries caused by misparsing binary `.ehviewer` / `VERSION2` `SpiderInfo` files, and fixed UTF-8 byte-length truncation for long Android staging filenames.
- Fixed automatic download label creation during local directory imports (including Android SAF folder imports): labels are now resolved from EhViewer SQLite databases, subfolder hierarchy, selected folder name, or format fallback and refreshed immediately after import.
