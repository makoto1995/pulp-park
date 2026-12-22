## 中文

### 新增功能

- 同步上游核心能力与图片解密协议：原生与 Web 端新增 `XOR` 与 `base-envelope` 图片解密支持；HLS 离线视频支持按时间轴分段播放并生成 `sidx` 索引，提升离线拖动定位体验。
- 简体中文内容翻译结果自动执行繁转简（原生端与自托管 Web 端同步生效），并适配新版 Google 翻译接口与多端点回退。
- 同步上游 **禁漫天堂**（`jm.js` `0.0.23`）与 **哔咔漫画**（`pica.js` `0.0.17`）原站收藏夹功能：禁漫天堂支持原站登录、自动续登录、收藏夹与移动核对、原站「最新」接口与首屏线路缓存；哔咔新增原站收藏列表。

### 改进与修复

- **E-Hentai**（`ehentai.js` `0.0.28`）：融合上游 E-Hentai / ExHentai 多站点域名隔离修复与 PulpPark 防封 IP 方案（扩展列表 HTML 直解、fail-fast 冷却保护、MPV / pToken 持久化缓存），切换表里站不再打开错误画廊。
- 同步上游 10 个站点的搜索、分页与性能修复，同时完整保留 PulpPark 账号登录支持：**PixiBB**（`0.0.10` 并行加载标签与作品）、**秀人网**（`0.0.10` 修复榜单分页）、**123AV**（`0.0.17` 大分类分组展示）、**91视频**（`0.0.18` 修复搜索与翻页丢失条件）、**KoreanBJ 录播**（`0.0.12` 修复空搜索误命中）、**Danbooru**（`0.0.11`）/ **yande.re**（`0.0.13`）/ **Gelbooru**（`0.0.14` 英文短语搜索回退）、**Google Lens**（`0.0.14` 整图反搜）与 **百度识图**（`0.0.9` 识别验证码）。
- 同步上游原生与运行时稳定性修复：修复插件并发调用时驱逐活跃热实例的问题、区分图片加载访问受限（401/403/404/410/509）与限流（429）错误、防止 QuickJS 传递文本/二进制时被空字符截断，以及兼容 HLS 省略前导零的 IV。

## English

### New Features

- Synced core upstream capabilities: added `XOR` and `base-envelope` image decryption in both native and Web runtimes, plus timeline-segmented HLS playback and offline `sidx` index generation for smooth seeking.
- Automatically converts Traditional Chinese to Simplified Chinese in Simplified Chinese (`zh-Hans` / `zh-CN`) translation results across native and self-hosted Web backends, alongside updated translation endpoint support.
- Synced upstream **JMComic** (`jm.js` `0.0.23`) and **PicACG** (`pica.js` `0.0.17`) enhancements: JMComic gains full account login, auto re-login, remote favorite folders, native Latest feed, and fast route caching; PicACG gains remote favorites listing.

### Improvements & Fixes

- **E-Hentai** (`ehentai.js` `0.0.28`): combined upstream's multi-origin E-Hentai / ExHentai domain isolation fixes with PulpPark's anti-ban HTML parsing, fail-fast cooldown, and MPV / pToken caching.
- Synced upstream search, pagination, and performance fixes across 10 additional sources while preserving PulpPark account login support: **PixiBB** (`0.0.10`), **XiuRen** (`0.0.10`), **123AV** (`0.0.17`), **91Porn** (`0.0.18`), **KoreanBJ** (`0.0.12`), **Danbooru** (`0.0.11`), **yande.re** (`0.0.13`), **Gelbooru** (`0.0.14`), **Google Lens** (`0.0.14`), and **Baidu Reverse Search** (`0.0.9`).
- Synced upstream runtime stability fixes: prevented warm plugin instance eviction during concurrent invocations, distinguished image access-denied vs rate-limit errors, prevented NUL-byte truncation in QuickJS bridges, and accepted short hex IVs during HLS downloads.
