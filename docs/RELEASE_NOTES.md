## 中文

### 新增
- 帖子详情页与频道页在触发站点验证或登录失效时原地提供站点人工验证与登录快捷入口，无需退回站点设置页面操作。

### 修复
- 修复人工验证同步 Cookie 时因缺少 `Secure` 标记、`__Host-`/`__Secure-` 前缀校验或并发快照冲突导致整批会话静默丢弃的问题，并同步采集 `api.*` 子域 Cookie。
- 同站点 HTTPS 子域间共享已验证的站点 User-Agent（同时保持跨站严格隔离），避免验证页与接口子域之间的 UA 失配。
- 安卓端浏览器网络层为已登录隔离会话启用同站/分区 Cookie 共享，并避免单条 Cookie 写入失败中断整批会话注入。

### 插件更新
- pixivFANBOX 0.0.18：登录后接口请求优先走真实浏览器会话，避免原生请求先触发风控并回写低信任度防护 Cookie 导致帖子详情持续 403。

## English

### Added
- Added inline site verification and login recovery actions directly on post detail and channel pages when verification or sign-in is required.

### Fixes
- Fixed manual site verification silently dropping synced cookies when `Secure` attributes, `__Host-`/`__Secure-` prefixes, or concurrent cookie snapshot updates occurred, and included `api.*` subdomain cookie collection on Android.
- Shared verified site User-Agent across same-site HTTPS subdomains (while preserving strict cross-site isolation) so API and media subdomains stay aligned with the verified browser session.
- Enabled third-party/partitioned cookie handling for non-anonymous isolated Android browser profiles and prevented a single rejected cookie from aborting the whole cookie seed batch.

### Plugin updates
- pixivFANBOX 0.0.18: Routes authenticated API requests through the real browser session first so native requests do not trip WAF and overwrite bot-protection cookies before browser fallback.
