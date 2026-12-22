## 中文

### 改进与修复

- **肉视频**（`rouvideo.js` `0.0.4`）与 **肉视频短剧**（`rouvideo-drama.js` `0.0.4`）：适配 `rou.video` 迁移至 TanStack Router SSR 后的新页面结构，安全解析 `$_TSR.router` 结构化数据并保留旧 DOM 兜底，完整恢复推荐、最新、分类、搜索、详情、短剧分集与原生 PNG-HLS 播放。
- **站点网络拦截提示优化**：区分站点权限不足（`BLOCKED`）与 IP / 防火墙拦截（`FIREWALL_BLOCKED`），在遭遇站点封 IP 或 WAF 拦截时明确提示更换代理节点或稍后重试，不再误报「当前没有访问此内容的权限」（同步 8 语言）。
- **站点主页状态提示修复**：修复在站点设置页点击更新且已是最新时，提示串台到「站点主页」及显示「服务端未提供可信候选包」的问题，切换标签页时自动清理提示状态。

## English

### Improvements & Fixes

- **RouVideo** (`rouvideo.js` `0.0.4`) & **RouVideo Shorts** (`rouvideo-drama.js` `0.0.4`): adapted to `rou.video`'s migration to TanStack Router SSR by safely parsing embedded `$_TSR.router` payloads (with legacy DOM fallback), restoring recommendations, latest, categories, search, details, drama episodes, and native PNG-HLS playback.
- **Clearer Network/IP Block Errors**: separated site IP/firewall blocks (`FIREWALL_BLOCKED`) from access-denied errors (`BLOCKED`) across Tauri/Web backends and all 8 locales so IP bans clearly instruct switching proxy nodes instead of showing a misleading permission error.
- **Source Page Notice Cleanup**: prevented source update status notices from leaking into the Site Home tab, cleared notices when switching tabs/sources, and displayed an up-to-date message when no newer candidate package exists for an already-installed source.
