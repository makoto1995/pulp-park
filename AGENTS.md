# 仓库工作指引

## 按任务查阅

- 工程结构、数据迁移、备份契约、检查命令及发布格式见[开发说明](docs/DEVELOPMENT.md)；桌面与移动三端（Windows / Linux / Android）及自托管 Web 统一在 `clients/web/`（含 `src-tauri`），详见[Web 与 Tauri 工程说明](docs/web/DEVELOPMENT.md)。
- 修改界面时，先读[公共设计准则](docs/DESIGN.md)及[Web 界面准则](docs/design/WEB.md)，系统走查与重构使用[前端 Deslop 走查技能](.agents/skills/deslop-ui-audit/SKILL.md)。
- 插件字段、方法和权限见[插件协议](docs/SOURCE_API.md)。新增或大改插件使用[新增站点技能](.agents/skills/add-source/SKILL.md)，实测使用[验证技能](.agents/skills/verify-source/SKILL.md)，本地真机验收使用[Android 本地验收技能](.agents/skills/android-local-test/SKILL.md)，吸纳上游更新使用[吸纳上游技能](.agents/skills/sync-upstream/SKILL.md)，发布前使用[发布检查技能](.agents/skills/release-check/SKILL.md)。

## 修改边界

- 修改前检查工作区，保留已有改动。迁移应保全账号、站点会话、书库、进度、配置和下载；备份范围以开发说明为准。
- 站点业务规则放在 `assets/sources/`，通用网络、缓存、图片处理与隔离能力放在框架。保留 TLS 校验、源隔离、跨域重定向限制及 Cookie 分区。
- Windows 端（`clients/web/src-tauri/`）禁止通过 `Command::new` 调用 `rundll32`、`reg`、`cmd`、`powershell` 等系统 LOLBin 工具完成常规能力，优先使用 `windows-sys` 原生 Win32 API，并保持完整的 PE `VERSIONINFO` 元数据与标准优化配置，避免触发杀毒软件启发式误报。
- 前端 SPA 内同级 Tab 切换、筛选/排序/实时搜索输入、分页、短视频上下滑以及各类阅读器/播放器切章（上一章/下一章/选集/音轨/目录）统一使用 `navigate(href, true)`（`replaceState` 且保留 `window.history.state`），禁止裸 `<a href>` 触发硬刷新或 `pushState` 污染返回栈；仅跨层跳转（进入详情、列表、站点、手机端设置子页）使用 `pushState`。
- Android WebView 内的本地文件选择必须放宽为 `accept="*/*"`（避免系统文件选择器将 `.cbz`/`.epub`/`.txt` 灰掉），目录选择统一走原生 SAF 桥接（`window.HentaiParkAndroid.pickImportDirectory`），禁止在 Android 上依赖不可用的 `webkitdirectory`；移动端 `AdaptiveSheet` 打开默认不自动聚焦文本输入框。
- 界面优化须从交互路径、信息层级与布局根因重构，严禁仅靠改文案规避问题；改动前端 UI 后须经 `390×844` / `1280×800` 实景截图目检或真机验证，不得仅以构建通过交付。
- 自动诊断只记录诊断实现（[Web API](clients/web/apps/api/src/diagnostics-log.ts) 与 `clients/web/src-tauri/`）允许的字段和文案。仅使用演示数据编写示例。测试、复现脚本、抓包和验证产物使用被 Git 忽略的根目录 `test/`。凭据、会话、备份和原始日志不得进入仓库或发布附件。
- 修改插件时同步脚本和清单版本，核对共享模板影响的所有插件。界面文案使用目标端的本地化接口并同步八语言键和占位符。站点内容与用户输入保留原文。

## 文档与验证

- README 服务于下载、上手和了解风险；平台限制、部署和站点能力写入对应专题。契约和构建流程写入工程文档，agent 的操作顺序写入技能。已有译本同步受影响的事实和链接。
- 根据改动选择验证。报告复现条件、改动后的结果和未验证范围。文档变更检查相对链接、锚点、表格、代码块及 `git diff --check`。提交、打标签、推送和发布遵守当前任务的授权范围。
