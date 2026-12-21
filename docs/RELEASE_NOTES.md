## 中文

### 改进与修复

- 修复阅读较长漫画或本子后返回列表页，卡片封面批量失效并提示「内容不存在或已被移除」且点击「重试封面」无法恢复的问题。
- 优化封面与图片授权缓存：同一封面改为稳定去重并直链加载、延长图片授权有效期并支持访问续期，淘汰缓存时改用温和 LRU 并优先保留封面，不再整表清空；遇到极端失效时可自动重新签发恢复。
- 优化阅读翻页时的后台同步与历史分页：保存阅读进度不再触发全量书架、下载、设置与站点列表重拉，历史记录接口改为先分页再加载封面元数据，显著降低长时间阅读时的耗电与卡顿。
- 同步修复自托管 Web 端图片授权在访问后有效期缩短及超限误淘汰封面的问题。

## English

### Improvements & Fixes

- Fixed an issue where returning to the gallery or source list after reading a long comic caused all cover cards to fail with "Content does not exist or has been removed" even after tapping "Retry cover".
- Improved cover and image authorization caching with deterministic deduplication, 1-RTT direct image URLs, 24-hour sliding TTLs, gentle LRU eviction that prioritizes covers instead of clearing the whole cache, and automatic recovery for stale cover tokens.
- Reduced background request churn while turning comic pages by scoping progress updates away from full library/downloads/settings/sources reloads and paginating history records before authorizing covers.
- Aligned self-hosted Web API image authorization TTLs and LRU eviction so active gallery covers remain valid during extended reading sessions.
