## 中文

### 修复
- 修复 Android 端站点人工验证同步丢失 Cookie 有效期属性且重复带入旧 `__cf_bm` 导致 `pixivFANBOX` 持续提示「请完成站点验证后重试」的问题：验证窗口预置登录态时不再带入短期 `__cf_bm` / `_cfuvid`，并在同步时保留完整到期时间与安全属性。
- 修复浏览器请求携带过期或被风控标记的短期 `__cf_bm` 触发 403 或跨域拦截时无法自愈的问题：重试时自动仅剥离短期风控票据并重建干净上下文，完整保留原登录态与 `cf_clearance`。
- 修复 Android 端离屏浏览器每次重建 WebView 生成新 Profile 导致 `SandboxedProcessService` 渲染进程持续泄漏、内存暴涨卡顿及崩溃的问题，改为固定 4 槽位隔离复用池并自动清理旧版残留 Profile。
- 修复设置文件递归嵌套 `settings` 字段导致配置体积异常膨胀的问题，启动与保存时自动瘦身清理。
- 更新 `pixivFANBOX` 插件至 `0.0.20`，避免已登录状态下因瞬态异常永久退化回原生请求通道。

## English

### Fixes
- Fixed Android manual site verification stripping cookie expiry attributes and re-seeding stale `__cf_bm` tokens, which caused `pixivFANBOX` to remain stuck in a verification-required loop: verification seeding now skips ephemeral `__cf_bm` / `_cfuvid` cookies and sync preserves full cookie expiry and security attributes.
- Fixed browser-mode requests getting stuck on stale or bot-scored `__cf_bm` cookies during 403 or CORS failures by automatically stripping only ephemeral bot-management cookies on fresh-context retry while preserving login sessions and `cf_clearance`.
- Fixed an Android offscreen WebView `SandboxedProcessService` renderer process leak caused by allocating a new random profile per entry; switched to a bounded 4-slot isolated profile pool with strict cross-source wiping and startup cleanup of legacy profiles.
- Fixed recursive `settings` key nesting in `settings.json` with automatic cleanup on load and save.
- Updated the `pixivFANBOX` plugin to `0.0.20` so transient browser-bridge errors while signed in do not permanently latch native HTTP fallback.
