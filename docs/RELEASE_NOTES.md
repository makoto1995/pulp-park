## 中文

### 角色卡发现与一键导入 TauriTavern、扩展 AVScan.ai 查番号引擎

- **移除内置酒馆对话工作台，专注角色卡发现与原格式下载**：去掉冗余的内置 AI 聊天、模型连接配置、角色/世界书编辑器与世界书词包，书架回归清爽的「收藏 / 历史 / 下载」三栏，发现页分类名统一为「角色卡」（完整保留 Chub AI、Character Tavern、RisuRealm 找卡源），备份页同步清理旧酒馆选项（底层历史数据与老备份导入仍完整兼容，旧版已保存卡片仍可在 `/tavern` 兼容页导出）。
- **角色卡原格式下载与 Android 一键直发 TauriTavern**：补齐 Tauri 与 Web 双端角色卡原图（带内嵌元数据 `.png`）、纯 `.json` 及内嵌世界书（`character_book`）的预览与直接下载能力；Android 端可自动检测本机是否安装 TauriTavern（`com.tauritavern.client`），并在角色卡详情页直接提供「一键导入 TauriTavern」主按钮（PNG 角色卡直发 `.png`，Chub 世界书 / Chub & RisuRealm 卡片支持直发原站链接，免去中转手动导入）。
- **扩展 `www.avscan.ai` 以图搜番号体验**：升级 `AVScan` 反搜插件至 `v0.0.5`，支持官方主域 `avscan.ai` 与镜像 `avscan.cc` 自动主备容错，补齐缩略图回退与匹配帧时间点标签；图片反搜页新增专属 **「JAV / 番号」** 引擎分组，搜出番号后一键点击「在 JAV 站点搜番号」即可直达站内片源搜索。

## English

### Streamlined Character Card Finder & One-Tap TauriTavern Import, and AVScan.ai Reverse Search Upgrade

- **Removed Built-In Tavern Chat Workbench; Focused on Character Card Discovery & Download**: Removed the bundled AI chat workbench, LLM connection settings, character/lorebook editors, and worldbook term packs. The Shelf returns to a clean Favorites / History / Downloads layout, Discover renames the section to "Character Cards" (keeping Chub AI, Character Tavern, and RisuRealm), and Backup settings drop obsolete Tavern options while keeping legacy data and `/tavern` export compatibility intact.
- **Original-Format Character Card Downloads & Android One-Tap TauriTavern Handoff**: Fixed and unified original `.png` (with embedded card metadata), `.json`, and embedded lorebook (`character_book`) preview and binary download endpoints across both Tauri and self-hosted Web backends. On Android, PulpPark detects installed TauriTavern (`com.tauritavern.client`) and offers a direct "Import to TauriTavern" action (sending `.png` cards directly or forwarding Chub/RisuRealm URLs without manual re-import).
- **Upgraded `www.avscan.ai` JAV Reverse Image Search**: Updated the `AVScan` plugin to `v0.0.5` with primary `avscan.ai` and automatic `avscan.cc` mirror fallback, thumbnail URL fallback, and parsed frame timestamp labels. Added a dedicated **JAV / Codes** reverse-search engine group and a one-click "Search JAV sites for: <code>" action directly on matched results.
