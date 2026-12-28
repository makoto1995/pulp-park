## 中文

### 新增与改进
- 站点插件安装与更新前的权限审阅改为独立居中弹窗，不再内嵌挤占站点设置页面。
- 重构多章节下载体验：作品详情页支持查看已下载徽章、仅选未下载、反选、Shift 区间连选与悬浮提交栏；下载列表改为父作品汇总 + 树形缩进子章节层级，并支持按状态筛选与排序。
- 重构离线漫画阅读画布与阅读器控制面板，统一沉浸式顶栏、分段按钮、步进器与开关交互，消除嵌套卡片墙。
- 升级 GitHub Actions 工作流至原生 Node 24 运行时、升级 Android 工程编译目标至 Java 17，消除构建期弃用告警。

### 修复
- 修复多章节下载中操作单个章节（暂停、恢复、重试、删除或单章失败）会影响同作品所有章节状态的问题，以及单章下载完成后其余章节全部停留在「等待下载」的队列卡死问题。
- 修复离线打开包含长外链的帖子时页面布局撑爆、链接无法点击以及缺少原站 Referer 触发目标站重定向的问题，并加固 Android 内置隔离外链页的重定向 Referer 保持与子域回退处理。

### 插件更新
- 绅士漫画（WNACG）0.0.12：解码加密幻灯片图页列表并修复单页回退解析，解决部分漫画仅能加载前 3 页及下载失败的问题。

## English

### Added & Improved
- Moved source plugin install/update permission review into a standalone modal sheet instead of embedding it inside the source settings page.
- Redesigned multi-chapter download UX across work details (downloaded badges, select undownloaded, invert, Shift-range selection, floating submit bar) and the downloads queue (parent work summary with indented tree-lined chapter rows, status filters, and sorting).
- Overhauled the offline comic reader and comic reader controls with a frameless immersive layout, segmented controls, steppers, and switches.
- Upgraded GitHub Actions workflows to native Node 24 actions and Android Gradle compilation targets to Java 17.

### Fixes
- Fixed per-chapter download actions (pause, resume, retry, delete, or single-chapter failure) affecting sibling chapters of the same work, and fixed remaining chapters stalling permanently in the queued state after one chapter completes.
- Fixed offline posts with long external URLs overflowing layout, rendered links as clickable with originating site Referer fallback, and hardened Android isolated external link handling for redirect Referer preservation and subdomain fallback.

### Plugin updates
- WNACG 0.0.12: Decoded encrypted slide image lists and fixed single-page fallback parsing so comics load beyond the first 3 pages and download reliably.
