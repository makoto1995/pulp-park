# 平台说明

安装前先确认目标平台与包型；下载入口见[项目首页](../README.md)与 [GitHub Releases](https://github.com/makoto1995/pulp-park/releases)。

**PulpPark** 基于并受启发于 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**，本分支已将 **Windows、Linux 与 Android** 统一收敛至同一套纯 Rust + Tauri v2 内核（`clients/web/src-tauri`）与现代响应式界面，三端共享一致的「订阅 / 书架 / 来源 / 设置」工作流与全站条件订阅能力。

<a id="windows"></a>

## Windows（x64）

- **安装包**：单体便携 `PulpPark-<version>-windows-x64.exe`（内置 WebView2 承载与独立站点登录 / 游戏窗口），下载后直接双击运行，无需额外安装 Node.js 或独立服务端。系统需已安装 **Microsoft Edge WebView2 运行时**；若缺少组件或启动失败，应用会弹出提示说明原因并提供微软官方下载入口，安装后重新启动即可。
- **数据目录**：默认存于 `%LOCALAPPDATA%\PulpPark`；若本机已有旧版 `%LOCALAPPDATA%\HentaiPark` 数据目录会自动无损沿用。在 `.exe` 同目录新建空文件 `portable.flag` 可切换为便携模式（数据存于同级 `data/` 目录），亦可通过环境变量 `PULPPARK_DATA_DIR` 指定目录。
- **备份与迁移**：支持加密 `.parkbak` 与 JSON 导出/恢复；跨端与旧版 `.parkbak` 格式 100% 互通。

<a id="linux"></a>

## Linux（x86_64）

- **安装包**：便携 `PulpPark-<version>-linux-x86_64.AppImage`（基于宿主机 WebKitGTK 4.1 / GTK3），赋权即可运行：
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **数据目录**：默认遵循 XDG 规范（`$XDG_DATA_HOME/pulp-park` 与 `$XDG_CACHE_HOME/pulp-park`），存在旧版 `hentai-park` 数据目录时自动无损沿用；同目录放置 `portable.flag` 或设置 `PULPPARK_DATA_DIR` 可启用便携数据目录。
- **本地构建**：见 [Web 与 Tauri 工程说明](web/DEVELOPMENT.md#linux-tauri-appimage-打包)。

<a id="android"></a>

## Android（7.0+）

- **包名与独立签名**：使用独立应用标识 **`io.pulppark.app`** 与独立自签名发布证书（`CN=Kann`），可与原版 HentaiPark 并行安装互不冲突；后续同证书版本可直接覆盖升级保留全部本地数据。
- **包型选择**：
  - `PulpPark-<version>-android-arm64-v8a.apk`：**绝大多数真机推荐**（体积更小，约 62 MB）；
  - `PulpPark-<version>-android-universal.apk`：包含 `arm64-v8a` + `x86_64`，适合模拟器或不确定架构的设备。
- **站点登录与网络**：通过内置原生全屏 `SiteAuthActivity` 完成 Pixiv / E-Hentai / X / Telegram / FANBOX 等站点登录，点右上角「完成并同步」会在登录页内直接验证并同步 Cookie / `localStorage`；如手机未开全局代理，请先在「设置 → 网络」填写本地代理地址。
- **安全边界**：Android 网络安全策略仅放行本机回环 `127.0.0.1` / `localhost` 供内置 Rust 引擎通信，所有公网站点请求均强制 TLS 校验与源隔离。

<a id="web"></a>

## Web 自托管

每个实例供个人通过桌面或手机浏览器使用，可在本机运行或通过 Docker 部署。远程访问需要实例凭据，建议配合 HTTPS；可信私网可直连 HTTP。详细部署与环境变量见 [Web 部署说明](../clients/web/DEPLOYMENT.md)。

各端之间不自动云同步，可通过「设置 → 备份」导出加密 `.parkbak` 在不同设备间迁移收藏、进度、历史、订阅与站点会话（下载的离线文件需单独保存）。

## 关于 iOS / macOS 与上游原生端

本分支已移除历史遗留的独立原生客户端（旧 Compose Android / WinUI3 / SwiftUI / GTK4），专注维护三端统一 Tauri v2 与自托管 Web。如果你需要使用原版 iOS / macOS 或上游原生端，请访问原始仓库：**[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**。
