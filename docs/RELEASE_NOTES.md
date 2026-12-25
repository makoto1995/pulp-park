## 中文

### 修复
- 支持浏览器网络层在同站声明子域之间发起带凭证的 CORS 请求（例如 `www.fanbox.cc` → `api.fanbox.cc`），同时严格保留公网 HTTPS、声明域白名单与同站隔离边界，解决原生 TLS 指纹被 Cloudflare 拦截返回 403 时无法回退浏览器会话的问题。
- 同步修复安卓 WebView 与桌面端无头浏览器在跨子域请求时的空文档来源、Cookie 凭证模式及 CORS 预检处理。

### 插件更新
- pixivFANBOX 0.0.16：保留同域 Cookie Jar 与防护 Cookie，原生接口遇到 403/429 或 Cloudflare 拦截时自动切换至同站浏览器会话请求并沿用该模式，遇持续拦截时引导站点验证而非误报无权限。

## English

### Fixes
- Added same-site declared-subdomain support for browser-mode CORS requests (e.g. `www.fanbox.cc` → `api.fanbox.cc`) while strictly preserving public HTTPS, declared-domain allowlists, and same-site isolation, allowing authenticated API calls blocked by Cloudflare TLS checks to fall back seamlessly to the browser session.
- Updated Android WebView and desktop CDP fetch execution to use the declared origin document, include same-site credentials, sanitize forbidden fetch headers, and pass through CORS preflight responses cleanly.

### Plugin updates
- pixivFANBOX 0.0.16: Preserves the site cookie jar and protection cookies, automatically switches to same-site browser requests on 403/429 or Cloudflare interception, and prompts for site verification instead of reporting a misleading permission error.
