[简体中文](README.md) · [繁體中文](docs/i18n/zh-Hant/README.md) · [日本語](docs/i18n/ja/README.md) · [한국어](docs/i18n/ko/README.md) · [English](docs/i18n/en/README.md) · [Español](docs/i18n/es/README.md) · [Русский](docs/i18n/ru/README.md) · [العربية](docs/i18n/ar/README.md)

<p align="center"><img src="docs/images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>成人内容聚合客户端。订阅、书架、来源管理与阅读观看，一站完成。</strong></p>

<p align="center">汇聚本子、里番、JAV、写真、视频、小说与游戏，覆盖 Windows、Linux 与 Android 三端统一界面。</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">下载</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">原始仓库</a> · <a href="#features">功能</a> · <a href="#faq">常见问题</a> · <a href="https://github.com/makoto1995/pulp-park/issues">反馈</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> **PulpPark** 是基于并受到原始项目 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** 启发而独立维护与重塑的衍生分支。在此向原作者与社区贡献者致以诚挚感谢，原项目 AGPL-3.0-only 协议与第三方许可声明完整保留。

> **18+** 仅限成年人在当地法律允许的范围内使用。内容来自第三方站点；客户端不托管原站内容。

## 下载与平台

- **当前版本**：[v1.0.20](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.20)

本分支已将 **Windows、Linux 与 Android** 统一至同一套纯 Rust + Tauri v2 内核与现代响应式界面，三端共享一致的「订阅 / 书架 / 来源 / 设置」体验：

- **Windows（x64）**：单体便携 `.exe`（内置 WebView2 承载与独立站点登录/游戏窗口），下载即用，放 `portable.flag` 可切便携数据目录。
- **Linux（x86_64）**：便携 `.AppImage`（基于 WebKitGTK 4.1），赋权即可运行，支持 XDG 目录与 `portable.flag` 便携模式。
- **Android（7.0+）**：统一 Tauri v2 自签名 `.apk`（提供真机 `arm64-v8a` 与通用包），内置原生全屏网页登录与 Cookie / `localStorage` 同步，采用独立包名 `io.pulppark.app` 与独立签名，可与原版并行安装。
- **iOS（15.0+，实验性・需自行测试）**：统一 Tauri v2 未签名侧载 `.ipa`（`arm64`），仅验证 CI 打包通过、暂无真机实测，需使用 AltStore / SideStore / TrollStore / Sideloadly 等工具自行签名安装并测试。
- **Web 自托管**：可[自行部署](clients/web/DEPLOYMENT.md)供个人使用，远程访问需实例凭据，建议配合 HTTPS。各端之间暂不自动云同步，可通过加密备份迁徙。

[平台说明与安装方法](docs/PLATFORMS.md) · [Web 与 Tauri 工程说明](docs/web/DEVELOPMENT.md)

## 快速上手

1. **发现（默认首页）**：打开即可按领域浏览免登录精选站点的缩略图推荐墙，顶部一键切换「推荐 / 站点目录 / 排行榜」或全局搜索，第一眼就能找到想看的内容。
2. **订阅**：集中管理画师、频道、标签或关键词追更；在任意站点栏目或筛选结果页点「订阅当前条件」，或批量导入原站关注列表，有更新后以封面卡片流与网格视图集中浏览。
3. **书架**：统一收纳收藏、下载与阅读历史，支持导入本地 TXT / EPUB 书籍与 Tachiyomi / EhViewer 下载目录，随时续看或离线阅读。
4. **设置**：首屏「账号与站点」集中配置 Pixiv / E-Hentai / X / Telegram / FANBOX 等站点登录、插件管理与代理网络；支持在「外观」自定义默认启动页（发现 / 订阅），并可在「关于」一键导出脱敏诊断报告。

<a id="features"></a>

## 功能概览

| 功能 | 使用体验 |
| --- | --- |
| 全站条件订阅 | 支持按栏目+筛选、关键词+筛选、标签、连载章节、原站关注与频道追踪更新，可视化条件构建器支持保存前实时匹配预览。 |
| 订阅信息流 | 带真实封面、来源图标、作者摘要、来源筛选胶囊与信息流/网格切换的现代化订阅动态页，内置「继续看」快捷条。 |
| 三端统一架构 | Windows、Linux AppImage 与 Android 共用一套 Rust 核心与响应式界面，支持原生窗口/全屏网页登录与验证。 |
| 跨站检索与来源中心 | 按二次元、三次元和媒体类型跨站搜索，粘贴链接或番号直达；来源页提供账号登录快捷区与清晰的双按钮操作。 |
| 阅读与观看 | 吃瓜图文与视频；漫画滚动、翻页与双页阅读；视频选集、倍速与续播；小说书签、标注与朗读。 |
| 在线游戏与离线导出 | 免下载游玩 HTML5 与 Flash（Ruffle）网页游戏；下载漫画、视频、音声、小说与游戏资源，支持 CBZ / PDF 导出。 |
| 榜单、资料与反搜 | 浏览本子、里番与 JAV 榜单及作品资料，支持以图反搜查找作品线索。 |
| 翻译与屏蔽 | 标题、标签、简介、正文、字幕与评论多端点自动降级翻译，当前语言词包优先，支持按标签与作者精细屏蔽。 |
| 隐私与加密备份 | 应用锁、无痕模式、封面模糊，以及 AES-256-GCM 加密的书库/订阅/会话备份恢复。 |

## 支持的站点与服务

[查看完整站点清单、排行榜与图片反搜服务](docs/SITES.md)

本分支已新增 `e621`、`H-Flash`、`2AdultFlashGames` 等站点并持续修复维护现有源（如 Pixiv 关注小说与插画、X 关注流与帖子详情、Telegram 登录态同步、Rule34Video 高画质线路等）。

**第三方插件**由各自作者独立发布和维护，安装或更新前请自行评估安全性。

<a id="faq"></a>

## 必要限制与常见问题

角色卡与世界书页面仅提供发现、预览与原格式（PNG / JSON）下载，内置酒馆聊天工作台已移除，下载后的文件可直接导入 TauriTavern / SillyTavern 等客户端使用。参见[角色卡与世界书](docs/SITES.md)。

在线搜索联想默认关闭。开启后，站点可能在你提交搜索前收到输入内容。无痕模式会关闭在线联想，暂停自动检查订阅、书库、应用和插件更新。

不同站点提供的阅读、播放、评论、订阅和下载能力各不相同，以应用内实际显示为准。

图片反搜会将图片发送至所选服务；本机反搜历史未加密。手动粘贴 Cookie 时凭据可见，请留意屏幕分享。

**站点打不开或内容不可用？**

先检查网络与代理设置，再按提示登录、完成年龄确认或站点验证。部分地区可能需要 VPN 或代理；内容与权限由原站决定。可自动处理的生日验证只在本机已确认成年后填写固定日期 1999-12-31，不读取真实生日。

**如何保留和迁移收藏、订阅与进度？**

在「设置 → 备份」导出或恢复备份文件。恢复时会合并数据；含站点账号或 Cookie 的备份强制加密。

**如何反馈问题？**

通过 [Issues](https://github.com/makoto1995/pulp-park/issues) 提供应用版本、运行平台、站点名称与复现步骤。请勿附带真实账号、Cookie、Token、备份文件或签名链接。

[日志说明](docs/DIAGNOSTICS.md)

## 致谢与项目起源（Inspired by）

本项目衍生并受启发于 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**，在原项目优秀的 Rust 源运行时与丰富站点生态基础上，进一步聚焦于：

- 桌面与移动三端（Windows / Linux / Android）统一至纯 Rust + Tauri v2 架构；
- 面向日常追更重塑「订阅 / 书架 / 来源 / 设置」工作流与全站通用条件订阅体验；
- 持续修缮各站点登录、播放、翻译与跨平台细节问题。

如果你更偏好原版原生客户端或想关注上游最新动态，欢迎访问原始仓库：👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · 许可证](LICENSE) · [第三方声明](docs/licenses/README.md) · [平台说明](docs/PLATFORMS.md) · [原始仓库](https://github.com/twobirdsfly/Hentai-Park)
