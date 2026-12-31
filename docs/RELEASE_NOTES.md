## 中文

### 新增与改进
- Android 端接入原生系统文件夹选择器（SAF `ACTION_OPEN_DOCUMENT_TREE`）：支持直接选择 EhViewer、Tachiyomi / Mihon 及本地漫画文件夹，零拷贝扫描元数据预览并逐部流式导入，同时支持进度显示与中途取消。
- 吸纳上游共享核心加固与性能优化：支持备份预览与书库屏蔽撤销、SQLite 持久化译文与自定义内网/远程模型连接、预编译语句复用加速书库与阅读进度同步、漫画导出文件名长度限制与分卷防覆盖，以及离屏封面延迟申请媒体授权。
- 更新 14 个官方站点插件（`missav` 主备域名与播放会话绑定、`ehentai`、`feedmrds`、`hanime1`、`gamcore`、`gelbooru`、`metadata-javdb`、`myfans`、`cosplaytele`、`nudecosplay`、`pixibb`、`sinparty`、`tubesafari`、`xiuren`）与运行时分批加载支持。

### 修复
- 修复搜索结果页在流式多站查询中途或完成后点进详情再返回时重新发起搜索、丢失浏览位置的问题；返回后即刻原位恢复已加载结果，支持按需继续搜索剩余站点，且切换「站点分组 / 网格 / 列表」视图不再重复请求。
- 修复 Android 端本地导入无法选择文件夹、以及部分机型上选择 `.cbz` / `.epub` / `.txt` 文件时系统文件选择器将目标文件灰掉不可选的问题。
- 修复安装本地站点脚本后无法恢复备份、已删除章节重新下载后无法再次删除、无后缀 HLS 清单字节范围响应异常、以及订阅逐页查重与阅读进度分离保存边界问题。

## English

### Added & Improved
- Added a native Android Storage Access Framework (`ACTION_OPEN_DOCUMENT_TREE`) directory picker and streaming importer for EhViewer, Tachiyomi / Mihon, and local comic folders with metadata-only scanning, per-work staged import, progress reporting, and cancellation.
- Synced upstream shared core improvements: backup preview and library block undo, SQLite translation persistence with trusted local/LAN model support, cached SQLite statements for library and progress updates, comic export filename length limits and volume overwrite protection, and deferred media authorization for off-screen covers.
- Updated 14 official source plugins (`missav` dual-domain & session-bound playback, `ehentai`, `feedmrds`, `hanime1`, `gamcore`, `gelbooru`, `metadata-javdb`, `myfans`, `cosplaytele`, `nudecosplay`, `pixibb`, `sinparty`, `tubesafari`, `xiuren`) and runtime first-batch feed streaming support.

### Fixes
- Fixed returning from a work detail page to search results re-triggering the search and losing scroll position; partial and completed multi-source results are now cached incrementally and restored in place with an on-demand button to resume remaining sources, and switching between Grouped / Grid / List views reuses loaded results without refetching.
- Fixed Android local directory import falling back to an unsupported file-only picker, and relaxed Android `<input type="file">` MIME filtering so `.cbz`, `.epub`, and `.txt` files remain selectable across devices.
- Fixed backup restoration after installing local source scripts, re-deleting re-downloaded chapters, byte-range responses on extensionless HLS playlists, and separated comic resume position from finished state.
