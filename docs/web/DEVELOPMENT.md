# Web 与 Tauri 工程说明

[开发说明入口](../DEVELOPMENT.md) · [平台说明](../PLATFORMS.md) · [部署](../../clients/web/DEPLOYMENT.md) · [Web 设计](../design/WEB.md) · [插件协议](../SOURCE_API.md)

## 工程定位与目录

`clients/web/` 是 PulpPark 唯一的客户端工程，统一承载：

- **前端应用（`apps/web`）**：React + Vite 单页应用，供 Windows / Linux / Android 桌面与移动 Tauri v2 外壳以及自托管 Web 共用。
- **三端统一 Tauri v2 外壳（`src-tauri`，crate 名 `pulp-park-tauri`，应用标识 `io.pulppark.app`）**：内嵌 `apps/web/dist`、`assets/sources/*.js` 与运行时脚本，在本地回环地址启动纯 Rust Axum + `park-ffi` 引擎，覆盖 **Windows（x64）**、**Linux（x86_64 AppImage）** 与 **Android（7.0+ APK）**。
- **自托管 Web 服务（`apps/api`、`apps/browser-worker`、`packages/*`）**：独立单用户 Web 实例与 Docker 镜像。

## 环境准备与前端构建

从仓库根目录构建需要 Node.js 24.22.3+、pnpm 10.33.2、Rust stable 与对应平台 C 编译工具链。

```sh
pnpm --dir clients/web install --frozen-lockfile
pnpm --dir clients/web verify:structure
pnpm --dir clients/web typecheck
pnpm --dir clients/web build:frontend
```

- `pnpm --dir clients/web build:frontend`（即 `node scripts/build.mjs --external-daemon`）：按拓扑编译内部 TypeScript 包（`source-contract` / `domain-model` / `design-system` 等）、准备 `clients/web/assets/` 共享副本与 `polyfills.js`、并产出 `apps/web/dist`，**不编译独立 `park-daemon`**，供 Tauri v2（`beforeBuildCommand`）和 CI 快速构建使用。
- `pnpm --dir clients/web build`：在 `build:frontend` 基础上额外编译 `park-daemon`，用于自托管 Web Node 服务（`pnpm --dir clients/web start` / `dev`）。
- 仅运行浏览器自动化自托管模式时需要 Playwright Chromium：`pnpm --dir clients/web --filter @hentai-park/browser-worker exec playwright install chromium`（Linux 使用 `--with-deps`）。

`assets/sources/*.js` 与 `assets/runtime/park_runtime.js` 是唯一人工维护来源；`clients/web/assets/` 与 `apps/web/dist/` 均由构建脚本生成并被 Git 忽略。所有测试、复现脚本和发行产物仅放在被 Git 忽略的根目录 `test/`。

## Windows Tauri v2 单体可执行文件

构建前先执行一次 `pnpm --dir clients/web build:frontend`，再编译桌面端发布包：

```powershell
cargo build --locked --manifest-path clients/web/src-tauri/Cargo.toml --profile desktop -p pulp-park-tauri
```

产物位于 `target/desktop/PulpPark.exe`，内置 WebView2 承载以及独立站点登录 / 视频 / 游戏窗口。

- **数据目录**：默认使用 `%LOCALAPPDATA%\PulpPark`（若旧版 `%LOCALAPPDATA%\HentaiPark` 已存在且新目录未创建，则自动无损沿用旧目录）；支持同目录放置 `portable.flag` 启用便携模式，或设置 `PULPPARK_DATA_DIR`（兼容 `HENTAIPARK_DATA_DIR`）。
- **无头冒烟验证**：`PulpPark.exe --smoke-port 18895` 会启动本地回环服务并打印 `READY http://127.0.0.1:18895/`，可用于自动化校验前端页面与 `/api/v1/sources` 等接口。

## Linux Tauri AppImage 打包

在安装了 WebKitGTK 4.1（`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf`、`desktop-file-utils`、`squashfs-tools`）、Rust 工具链与 `appimagetool` 的 Linux 环境下执行：

```sh
pnpm --dir clients/web build:frontend
bash clients/web/scripts/build-tauri-appimage.sh
```

默认输出 `test/release/PulpPark-<version>-linux-<arch>.AppImage` 及对应 `.sha256`（桌面 ID `io.pulppark.app`）；运行时优先读取 `PULPPARK_DATA_DIR`（兼容 `HENTAIPARK_DATA_DIR`）或同目录 `portable.flag`，否则使用 `$XDG_DATA_HOME/pulp-park` 与 `$XDG_CACHE_HOME/pulp-park`（已有旧版 `hentai-park` 目录时自动无损沿用）。

## Android Tauri v2 APK 打包与签名

`clients/web/src-tauri` 同步作为 Android 移动端统一工程（包名 `io.pulppark.app`，库名 `libpulp_park_tauri_lib.so`），通过 `MainActivity.kt`（安全区 Inset、明暗状态栏联动、弹窗优先返回拦截）和 `SiteAuthActivity.kt`（原生全屏 WebView 站点登录、即时调用 `/android-sync` + `/complete` 校验并同步 Cookie / `localStorage`）桥接移动端原生能力；网络安全配置仅放行 `127.0.0.1` / `localhost` 回环明文通信，公网强制 HTTPS 与系统 CA 校验。

需要 Android SDK（API 36）、Android NDK、JDK 21、`clang`/`libclang`（供 `rquickjs-sys` 交叉编译 bindgen）以及 Rust Android 目标（`aarch64-linux-android`、`x86_64-linux-android`）：

```powershell
.\clients\web\scripts\build-tauri-android.ps1
```

- **独立发布签名**：`clients/web/src-tauri/gen/android/app/build.gradle.kts` 自动读取被 Git 忽略的 `clients/web/src-tauri/gen/android/key.properties`（`storeFile` / `storePassword` / `keyAlias` / `keyPassword`）；未提供时回退至 debug 签名，避免影响开源克隆构建。
- **切分真机轻量包**：在 `tauri android build` 生成 universal 包后，可复用已编译 `.so` 快速产出真机 `arm64-v8a` 单架构包：
  ```powershell
  .\clients\web\src-tauri\gen\android\gradlew.bat -p clients\web\src-tauri\gen\android assembleArm64Release -x rustBuildArm64Release
  ```

## 自托管 Web 与本地 Docker 构建

预构建镜像使用独立的 [compose.yaml](../../clients/web/compose.yaml)。从源码构建时在仓库根目录执行（先按[部署说明](../../clients/web/DEPLOYMENT.md)配置 `.env`，严禁提交凭据）：

```sh
docker compose -f clients/web/compose.yaml -f clients/web/compose.build.yaml build
docker compose -f clients/web/compose.yaml -f clients/web/compose.build.yaml up -d --pull never
```

## GitHub Actions CI/CD 流水线

- **日常门禁（[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)）**：每次推送或向 `main` 提交 PR 时自动并行执行：
  1. `Localization & Web Checks`：八语言文案校验（`tools/check_localizations.mjs`）、目录结构检查、TypeScript 类型检查与 `build:frontend`；
  2. `Rust Core & Tauri Check`：Linux 环境下构建前端 dist、`cargo check --locked -p pulp-park-tauri` 与 `park-ffi` 翻译单元测试。
- **三端发版（[`.github/workflows/release.yml`](../../.github/workflows/release.yml)）**：推送 `v*` 标签（需与 `clients/web/src-tauri/Cargo.toml` 版本一致）或手动触发 `workflow_dispatch` 时，云端并行构建 **Windows x64 `.exe`（含冒烟验证）**、**Linux x86_64 `.AppImage`**、**Android `arm64-v8a` & `universal` `.apk`（含 `apksigner` / `aapt2` 验证）** 及各自 `.sha256`，并自动创建/更新 GitHub Release。
  - 若在仓库 `Settings → Secrets and variables → Actions` 配置了 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`，云端自动使用正式发布证书签名并在构建结束后立即销毁临时密钥文件。
- **自托管镜像发布（[`.github/workflows/web-release.yml`](../../.github/workflows/web-release.yml)）**：按需手动触发构建多架构 Docker 镜像。

## 细分工程文档

[架构](WEB_ARCHITECTURE.md) · [API](WEB_API.md) · [数据](WEB_DATA.md) · [插件宿主](WEB_PLUGIN_HOST.md) · [浏览器行为](WEB_NATIVE_BEHAVIOR.md) · [功能](WEB_FEATURES.md) · [验证方法](ACCEPTANCE.md)
