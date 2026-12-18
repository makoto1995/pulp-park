## 中文

### 修复

- 修复音声（ASMR）类站点无法打开与播放的问题：补齐 Tauri 后端对目录型音声源（`voiceRoot` / `VoiceDirectory`）的根目录与子目录解析、节点元数据缓存，以及 `audio` / `video` / `image` / `script` / `subtitle` 节点类型和 `videoOnly` 形态的正确分发，接入 WebVTT 音声字幕轨、目录曲目上下首导航与直传流媒体格式提示，全部 7 个官方音声源实测可用。
- 修复老旧 Android System WebView（Chrome 116 以下）打开「发现」页全部站点报错 `AbortSignal.any is not a function` 的运行时兼容问题：新增前端启动兜底补丁（覆盖 `AbortSignal.any`、`AbortSignal.timeout`、`throwIfAborted`、`Array.prototype.at`、`findLastIndex` 等）并将请求超时封装为可控释放的信号组合。

### 改进

- 全站视觉“去过度卡片化”升级：浅色与深色主画布改为纯净统一底色并搭配轻微分层侧栏，移除泛滥的圆角白盒与投影堆叠；将发现页站点异常占位瘦身为紧凑单行提示条，将站点目录、来源管理、订阅上手向导、设置中心、站点配置分区、作品章节与历史列表重构为克制的编辑级排版与 1px 发丝线结构，仅在封面、继续看、下载任务、站点状态锚点与浮层弹窗处保留精准面层。

## English

### Fixes

- Fixed ASMR / Voice sources failing to open or play in the Tauri Rust backend: implemented root and nested `voiceRoot` / `VoiceDirectory` resolution, voice node metadata caching, full node-type dispatch (`audio`, `video`, `image`, `script`, `subtitle`, and `voiceMediaForm: "videoOnly"`), WebVTT subtitle track delivery, in-directory track navigation, and stream format hints; verified across all 7 official ASMR sources.
- Fixed `AbortSignal.any is not a function` breaking all Discover shelves on older Android System WebView (< Chrome 116) by adding startup runtime polyfills (`AbortSignal.any`, `AbortSignal.timeout`, `throwIfAborted`, `Array.prototype.at`, `findLastIndex`, `Object.hasOwn`, `structuredClone`) and replacing direct `AbortSignal.any` calls with leak-free timeout signal combinators.

### Improvements

- De-carded the app-wide visual language to eliminate excessive boxed-card clutter: adopted a clean unified main canvas paired with a softly tinted sidebar in both Light and Dark themes, compacted Discover source error blocks into sleek single-line inline banners, and transformed Site Directory, Sources management, Subscription onboarding, Settings, Site Configuration sections, chapters, and history into crisp editorial layouts separated by 1px hairlines while reserving intentional surfaces for covers, Continue strips, download tasks, the site status anchor, and floating dialogs.
