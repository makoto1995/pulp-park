## 中文

### 修复

- 修复安卓端 X（Twitter）使用 Google 账号登录授权回跳后白屏的问题：将登录窗口 `onCreateWindow` 从覆盖主 WebView 重构为真实叠加的 `FrameLayout` 多窗口弹窗栈，完整保留 `window.opener`、`postMessage` 与表单提交语义，实现 `onCloseWindow` 自动关窗与空白中转页兜底自愈，并对弹窗同步开启第三方 Cookie、清洗 `; wv` 与 `Version/x.y` 标志及处理 `intent://` 回退地址。
- 修复 MissAV 及同类声明 `fields: []` 的纯 Cookie 站点登录成功后仍误报「未检测到已登录状态」的问题：修正登录同步与手动 Cookie 登录对空字段数组的校验，登录完成时同步保存 WebView Cookie 与对应 User-Agent 以保持 Cloudflare `cf_clearance` 一致性，并升级 MissAV 插件（`0.0.16`）增强会话识别与 Cloudflare 挑战容错。

### 改进

- 优化「站点账号」页与「来源管理」页的登录状态展示：后端纯本地毫秒级汇总各渠道登录状态与账号昵称（不触发任何额外外网请求），「站点账号」页按「已登录」与「未登录」清晰分区展示并附带状态统计与实时联动刷新。

## English

### Fixes

- Fixed X (Twitter) Sign in with Google returning to a blank white screen on Android: replaced the destructive single-WebView `onCreateWindow` redirect with a real stacked `FrameLayout` popup WebView stack preserving `window.opener`, `postMessage`, and POST form targets, added `onCloseWindow` cleanup with blank-relay fallback recovery, enabled third-party cookies per popup, stripped `; wv` and `Version/x.y` WebView UA markers, and handled `intent://` `browser_fallback_url` links.
- Fixed MissAV and other cookie-only sources with `fields: []` reporting "not signed in" even after successful sign-in: stopped treating empty `account.fields` arrays as unsatisfied required fields in both browser-login completion and manual cookie sign-in, persisted the login WebView User-Agent alongside cookies to keep Cloudflare `cf_clearance` valid, and upgraded the MissAV plugin (`0.0.16`) with resilient session detection.

### Improvements

- Separated signed-in and signed-out channels on the Site Accounts page with live summary counts, account display names, and zero-network local status inspection (plus signed-in indicators in Sources management and automatic refresh after sign-in/sign-out).
