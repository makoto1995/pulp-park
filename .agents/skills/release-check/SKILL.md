---
name: release-check
description: PulpPark 发布前的检查清单（Windows / Linux / Android 统一客户端或官方插件）。在用户准备发版、打 tag、生成发布说明，或问“可以发布了吗”时使用。只检查和报告，不提交、不推送、不发布。
---

# 发布前检查

输出可发布项、阻塞项和未验证范围。实际发布是独立操作。

## 1. 工作区

- `git status`：列出将要发布的改动；确认 `/test/` 仍在 `.gitignore` 中，`test/` 下没有被跟踪的文件（`git ls-files test` 应为空）。
- 不要提交与本次发布无关的本地修改（例如签名配置 `key.properties`、构建缓存或 IDE 机器相关文件）。
- 检查跟踪文件、暂存内容和待发布附件：不含真实凭据、签名私钥、用户备份、会话导出、抓包、原始日志和本机信息；确认 `.gitignore` 对这些本地产物有效。文档不附会话提取教程或逆向调试记录，截图使用演示数据。公开协议字段、功能所需的公开客户端常量与上游许可证不当作用户秘密删除；发现真实泄露凭据必须先撤销或轮换。

## 2. 自动检查

```powershell
.\tools\check.ps1
pnpm --dir clients/web run typecheck
pnpm --dir clients/web run verify:structure
pnpm --dir clients/web run build:frontend
cargo check --manifest-path clients/web/src-tauri/Cargo.toml
```

必须全部通过：八语言文案校验、官方插件离线校验、前端生产构建与 Tauri Rust 编译检查；涉及契约变更时先执行 `pnpm --dir clients/web run contract:generate`。
- 若改动涉及 Android Kotlin 代码（`clients/web/src-tauri/gen/android/`），发布前必须在本地跑通 `.\gradlew.bat :app:compileArm64DebugKotlin -x rustBuildArm64Debug`。
- 若改动涉及核心交互、导入或站点解析，发布前必须先通过本地单元测试 / Playwright 实景验证或真机冒烟，禁止仅凭编译通过直接发包。

## 3. 插件

- 每个改动过的插件：脚本 `version` 与 `assets/sources/index.json` 一致，且比上次发布更高（补丁位 +1 即可）。用 `git diff <上次发布> -- assets/sources` 找出改动过的插件。
- 每个改动过的插件都用 `verify-source` 技能做过真实请求验证，结果写进给用户的检查报告，不写进发布正文。
- 依据发布范围核对文档：协议变更见 `docs/SOURCE_API.md`，新增站点或能力变更见 `docs/SITES.md`。确认相应译文已同步。

## 4. 应用

- 版本号只在用户要求时修改；核对四处版本与发布标签同步：`pubspec.yaml`、`clients/web/package.json`、`clients/web/src-tauri/Cargo.toml`、`clients/web/src-tauri/tauri.conf.json`（含 `bundle.android.versionCode` 递增），并同步更新 `docs/RELEASE_NOTES.md` 与八语 `README.md` 的当前版本链接。
- 若改动涉及 Windows 原生代码，确认未引入 `rundll32`、`reg` 等子进程 LOLBin 调用，且 PE 元数据字段完整。
- 正式三端构建推荐通过 `.github/workflows/release.yml`（推送 `v*` 标签或手动 `workflow_dispatch`）由云端统一产出 Windows `.exe`、Linux `.AppImage`、Android `arm64-v8a` / `universal` 正式签名 APK 与 `.sha256` 校验文件；本地构建 Android APK 需配置被忽略的 `clients/web/src-tauri/gen/android/key.properties` 并运行 `.\clients\web\scripts\build-tauri-android.ps1`。
- 推送发布标签时必须显式单推目标标签（`git push origin vX.Y.Z`），**严禁使用 `git push --follow-tags`**，避免误推历史或无关标签触发冗余/错误 CI。
- Windows 本机开启代理执行 `git push` 或 `gh` 命令时，注意同步设置 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量，避免 `gh` 凭据刷新因直连超时失败。
- 在真机或桌面覆盖安装旧版本，确认书库、进度、Cookie 登录、下载、备份恢复都还在（旧数据完整可读）。
- 更新产品演示素材或横幅时，检查各语言 README 中的图片与下载链接。

## 5. 发布说明

按[开发说明的发布说明格式](../../../docs/DEVELOPMENT.md)核对标题（`PulpPark vX.Y.Z`）、中英两节、允许的小节和单行条目。发布正文描述用户能感受到的变化；测试结果、签名检查及设备限制写入检查报告，并同步检查 `.github/workflows/release.yml` 产出的各平台架构与校验和。
