## 中文

### 修复

- 修复 E-Hentai / ExHentai 插件容易触发上游拦截与临时封禁 IP 的问题：将排行榜、发现、最新、热门、搜索、收藏夹与画廊详情全面切换为纯 HTML 解析（附带 `sl=dm_2` 与 `nw=1`），彻底移除高频 `api.php`（`gdata`）调用；补齐 509 配额耗尽与 IP 封禁的零重试熔断链路（含封禁倒计时识别、Sad Panda、`kokomade.jpg` 与 `igneous=mystery` 检测），避免上游告警时后台并发重试放大封禁。

### 改进

- 优化 E-Hentai / ExHentai 漫画加载与节流架构：采用带随机抖动的分级限流与懒解析单源 3 并发上限保护，持久化画廊 `pToken` 映射（跨热池淘汰与重启复用），并在已登录且具备权限时优先走 Multi-Page Viewer（`/mpv/`）单次拉取全本页码令牌；同时修正 `nl` 换节点去重与单页精确 `Referer`。
- 优化画廊详情页雪碧图缩略图加载：Tauri 后端与前端 `useMediaGrant` 对同一雪碧图 URL 复用媒体授权与令牌，避免单张雪碧图被拆成 20 次重复请求，大幅降低页面预览的并发开销并提升首屏速度。

## English

### Fixes

- Fixed E-Hentai / ExHentai triggering upstream rate limits and temporary IP bans: migrated rankings, discovery, latest, popular, search, favorites, and gallery details to direct HTML parsing (`sl=dm_2` + `nw=1`), eliminating unnecessary `api.php` (`gdata`) bursts; fixed error mapping and added fail-fast cooldown circuit breaking for 509 quota exhaustion, temporary IP bans (with expiry parsing), Sad Panda, `kokomade.jpg`, and `igneous=mystery` so blocked requests are never retried 3x in the background.

### Improvements

- Upgraded E-Hentai / ExHentai loading and throttling: added jittered tiered rate limiting, capped lazy-resolved comic source concurrency to 3 in `park-media`, persisted gallery `pToken` maps across warm-pool evictions and restarts, added Multi-Page Viewer (`/mpv/`) support for eligible signed-in accounts, and improved non-repeating `nl` node switching with per-page `Referer` headers.
- Deduplicated sprite-sheet thumbnail authorization and media token issuance across the Tauri backend and web `useMediaGrant`, turning 20 redundant sprite-sheet requests on gallery detail pages into a single shared fetch cached by the browser.
