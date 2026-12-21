## 中文

### 新增功能

- 新增 **九色（91PORNY）** 成人视频插件（`jiuse.js` `0.0.1`）：支持当前最热、本月最热、最近更新、高清视频、91原创及 9 个扩展榜单、关键词/作者/标签搜索与多线路原生 HLS 播放，同时兼容新版与经典镜像模板，并在站点设置中提供自定义镜像域名选项。
- 新增 **第一版主网** 小说插件（`diyibanzhu.js` `0.0.1`）：支持人气榜、排行榜（点击/推荐/字数）、书库游标分页、纯 GET 搜索、长篇多页目录自动合集、章内分页拼接与纯文本阅读，并在站点设置中提供自定义镜像域名选项。

### 改进与修复

- 修复 Windows 桌面端从浏览器下载栏（如 Microsoft Edge）直接启动应用时，内置无头浏览器因继承父进程环境或 Job 限制而秒退，导致 MissAV 等浏览器模式站点持续提示「连接失败」的问题；现会在启动无头浏览器前清洗环境、脱离父进程 Job、支持多浏览器候选回退并自动清理过期临时目录。
- 修复 Windows 桌面端内置无头 Microsoft Edge 访问 MissAV 等站点详情页时被 SmartScreen 警告页拦截导致标题异常或无法解析播放线路的问题（保持完整 TLS 证书校验不变）。
- 修复 Windows 桌面端完成网页登录/站点验证时回退保存移动端 User-Agent 的问题，改为直接读取登录窗口真实 WebView2 User-Agent，保持 Cookie 与 UA 一致。

## English

### New Features

- Added the **Jiuse (91PORNY)** adult video plugin (`jiuse.js` `0.0.1`) with hot/monthly/latest/HD/original feeds, 9 extra boards, keyword/creator/tag search, multi-CDN native HLS playback, dual-template support across mirrors, and a custom mirror domain setting.
- Added the **Diyibanzhu** Chinese novel plugin (`diyibanzhu.js` `0.0.1`) with popularity/ranking/latest/word-count feeds, cursor pagination, GET-based search, automatic multi-page chapter aggregation, intra-chapter sub-page concatenation, and a custom mirror domain setting.

### Improvements & Fixes

- Fixed an issue on Windows desktop where launching PulpPark directly from a browser Downloads bar (e.g. Microsoft Edge) passed parent browser environment/Job state to the embedded headless browser, causing immediate exits and persistent connection errors on browser-mode sites such as MissAV; headless launches now sanitize environment variables, break away from parent jobs, fall back across installed Chromium browsers, and prune stale profile directories.
- Fixed Microsoft Edge SmartScreen interstitials hijacking headless fetches of MissAV detail pages on Windows desktop while preserving strict TLS certificate verification.
- Fixed Windows desktop web login/verification persisting a fallback mobile User-Agent instead of reading the real WebView2 `navigator.userAgent`, keeping verification cookies and User-Agent aligned.
