## 中文

### 新增与改进
- 新增通用「原站收藏夹 / 播放列表同步与在线浏览」：在「书架 → 收藏 → 更多 → 同步原站收藏夹」支持将已登录账号的原站收藏夹（如 E-Hentai 0~9 官方收藏夹、Pixiv 书签、Hanime1 / Rule34Video / Iwara 播放列表、禁漫天堂、哔咔漫画、绅士漫画、nhentai、MissAV、Danbooru、e621）增量同步至本地书架，默认按原站夹名自动归类并保留原有分类与阅读进度，同步过程支持实时进度与随时停止；同时在支持原站收藏的站点页内直接提供「原站收藏」分区按夹翻看。
- 发现页与搜索页体验重构：从发现页进入搜索或全局快捷搜索时自动继承或记住用户自定义搜索范围（无痕模式仅在当前会话生效），无需每次重选来源；搜索页与以图搜图重构为单行搜索栏 + 范围抽屉的清爽呼吸布局，并支持结果列表、书架、站点、榜单、频道、相册、日志与全部设置子页的系统性 Deslop 减负与移动端单行化排版。
- 升级下载页检索与 EhViewer 本地导入：所有站点在线下载与本地导入的作品均自动持久化标签与作者元数据，下载列表支持按标签（含中文标签翻译）、作者与标题综合搜索；EhViewer 平铺下载目录导入不再强行塞入「EhViewer」分类，支持导入时加载 EhViewer `.db` 备份恢复原下载标签，并支持一键通过 E-Hentai `gdata` 接口在线补全旧导入本子的标签与分类信息。

### 修复
- 修复站点主页与发现页在窄屏下顶栏层级过多、搜索框截断，以及站点管理页移动端操作按钮折行的问题。
- 修复备份与内容过滤设置中多组折叠面板堆积及短数字输入框过宽的问题，统一改为细线设置行与抽屉式交互。
- 修复作品详情页在预览图/磁链数据缺省、评论块结构异常或标签词包缺少 `tags` 字段时可能触发前端运行时异常的问题。

## English

### Added & Improved
- Added universal remote favorites & playlist sync and browsing: open **Shelf → Favorites → More → Sync site favorites** to incrementally import folders/playlists from signed-in sources (E-Hentai 0–9 official folders, Pixiv bookmarks, Hanime1 / Rule34Video / Iwara playlists, JMComic, Picacg, WNACG, nhentai, MissAV, Danbooru, e621) with automatic folder-to-category mapping, deduplication, live progress, and instant stop; supported sites also expose a dedicated **Site favorites** tab for direct browsing.
- Redesigned Discover-to-Search continuity and full-site UI clarity: entering Search from Discover or global search now preserves custom or domain search scope without re-selecting sources; rebuilt Search, Reverse Search, Source Home, Library, Rankings, Albums, Channels, Logs, and Settings sub-pages for cleaner hierarchy, single-row mobile layouts, and breathing room.
- Enhanced Downloads search and EhViewer local imports: online downloads from all sources now persist tags and authors automatically so downloaded items across every site can be searched by tags (including translated tags), authors, and titles; flat EhViewer download folders are no longer forced into an `EhViewer` label, with support for restoring labels from EhViewer `.db` backups and enriching imported works online via the E-Hentai `gdata` API.

### Fixes
- Fixed mobile header crowding on Discover and Source pages, truncated search placeholders, and wrapped action buttons on the mobile Source Management list.
- Replaced stacked `<details>` accordions and oversized numeric inputs in Backup, Storage, and Content Filter settings with hairline action rows and bottom sheets.
- Fixed potential runtime crashes on Work Detail pages when preview/magnet payloads omit arrays, comment blocks are malformed, or tag-pack responses lack a `tags` object.
