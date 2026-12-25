## 中文

### 修复
- 修复站点人工验证（含免登录站点与首页/子域验证页）因使用只读文档窗口或校验目标等于登录页地址，导致验证完成后的 Cookie 与 User-Agent 无法持久化的问题。
- 修正人工验证窗口的域名范围与同站重放判定，允许 `www.*` 验证页正常写入同站根域 Cookie（如 `cf_clearance`、`__cf_bm` 与登录会话）并在 `api.*` 子域生效，同时继续严格拦截跨站域。
- 安卓端本机回环桥接与同步请求显式绕过系统 HTTP 代理（`Proxy.NO_PROXY`），并扩大握手文件探测路径，同时在验证保存失败时直接在验证页内给出提示。

## English

### Fixes
- Fixed manual site verification failing to persist synced cookies and User-Agent when triggered on non-login verification URLs or read-only document windows.
- Updated manual verification windows and same-site replay checks to honor declared root domains so verification on `www.*` cleanly persists root-domain cookies (`cf_clearance`, `__cf_bm`, session cookies) for `api.*` subdomains while strictly blocking cross-site origins.
- Forced Android loopback browser bridge and verification sync requests to use `Proxy.NO_PROXY`, broadened bridge handshake discovery, and surfaced inline failure notices inside the verification window if persistence fails.
