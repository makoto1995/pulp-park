## 中文

### 新增与改进
- 新增 EhViewer `.db` 数据库权威元数据同步：在「导入本地内容」的补全区块及扫描导入流程中可直接读取 EhViewer 导出的 SQLite `.db` 文件，优先提取真实的画廊 Token、标题、上传者、下载分类与本地标签，一次性修复旧 `.ehviewer` 启发式解析错误导致的 `Key missing, or incorrect key provided.` 补全失败问题。
- 重构作品详情页「游戏资源」与冷门特殊页面排版：将游戏资源调整为独立通栏区块并统一设计系统卡片样式、去除多余说明文案与嵌套按钮行，解析后的网盘外链统一支持 Android / 桌面端系统浏览器拉起。

### 修复
- 修复移动端作品详情页中「游戏资源」及演员行等模块因 CSS Grid 白名单遗漏而跌入左侧 108px 封面窄列的问题，并从根因改为默认通栏、仅保留顶部标题栏在封面右侧，同时隔离主操作区按钮网格，避免污染嵌套子面板。
- 修复移动端资料页（`.detail-metadata`）未纳入单列全宽封面布局、酒馆角色卡内嵌世界书条目意外居中对齐、角色卡资源库（`/tavern`）窄屏按钮无法换行溢出，以及游戏下载恢复页裸链接触发硬刷新的问题。

## English

### Added & Improved
- Authoritative EhViewer `.db` metadata sync: directly read exported EhViewer SQLite `.db` databases during local scan/import or via the new "Sync from .db" action in the Local Import sheet to extract exact gallery tokens, titles, uploaders, download labels, and tags—resolving `Key missing, or incorrect key provided.` errors caused by heuristic `.ehviewer` token parsing.
- Redesigned the Work Detail "Game Resources" section as a full-width section matching the unified design system, removing boilerplate prose and nested action rows, and routing resolved external mirror links through native browser opening on Android and desktop.

### Fixes
- Fixed mobile Work Detail sections such as "Game Resources" and actor rows collapsing into the 108px left cover column by inverting the fragile CSS Grid whitelist into a default full-width layout (placing only the heading beside the cover) and scoping the 2-column action grid strictly to the primary overview bar.
- Fixed mobile metadata-only detail layouts (`.detail-metadata`) falling back to legacy float rules, tavern lorebook entries centering unexpectedly, `/tavern` saved-asset rows overflowing narrow screens without wrapping, and raw links on the game download recovery page triggering full page reloads.
