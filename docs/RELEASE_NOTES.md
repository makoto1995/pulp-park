## 中文

### 改进
- 优化下载管理页面（尤其是手机端窄屏）卡片与操作栏布局：单篇内容合并重复的子行与双进度条，清晰展示状态标签与失败原因，需要站点验证或登录时提供一键直达入口；区分「下载分类」与「收藏分类」，避免窄屏文字被挤压断行。
- 优化「清除某个站点的 Cookie」响应速度：站点选择列表改为轻量加载并复用缓存，清除单站点 Cookie 不再被其他站点的后台刷新或下载阻塞，并同步清理 Android 离屏浏览器对应站点的残留会话。

### 修复
- 修复下载任务失败时未保存具体错误码导致界面只显示「下载失败」的问题。
- 修复浏览器会话与图片下载链路持续回写、反灌短期 Cloudflare `__cf_bm` / `_cfuvid` Cookie 及子域槽位互相干扰导致 `pixivFANBOX` 下载与后续浏览反复报错需要验证的问题。
- 修复需要站点凭据的浏览器模式图源首次加载仍先发无 Cookie 原生请求触发 403 的问题，并补齐附件包图片下载的浏览器会话并发控制。

## English

### Improvements
- Refined the Downloads page layout (especially on narrow mobile screens): single-item downloads no longer duplicate progress bars or squeeze titles vertically, failure reasons are surfaced inline with a quick jump for login/verification errors, and download labels vs. library categories are clearly labeled.
- Sped up clearing per-site cookies: the site picker uses a lightweight minimal query with caching, single-site cookie clearing no longer blocks behind unrelated background refreshes or downloads, and Android offscreen WebView entries for the cleared source are wiped immediately.

### Fixes
- Fixed failed download tasks discarding their specific failure code instead of persisting it for display in the Downloads list.
- Fixed browser verification sync and seeding persisting or re-injecting ephemeral Cloudflare `__cf_bm` / `_cfuvid` cookies (including from 403 responses) and subdomain profile slot interference that caused `pixivFANBOX` downloads and subsequent browsing to repeatedly fail with verification prompts.
- Fixed credentialed `imageNetwork: { mode: 'browser' }` image hosts probing with unauthenticated native HTTP first, and aligned attachment-bundle image downloads with per-source browser session concurrency limits.
