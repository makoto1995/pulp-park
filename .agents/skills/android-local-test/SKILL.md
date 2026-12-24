---
name: android-local-test
description: 在 Windows 本地增量构建 PulpPark Android arm64 Debug APK 并通过 ADB 定向安装、截图与 logcat 验收。需要真机复现或验证 Android UI、播放器与桥接改动时使用。
---

# Android 本地快速构建与真机验收（Windows）

## 1. 设备边界（强制）

- 先执行 `adb devices` 列出在线设备，确认目标物理测试机序列号；**严禁**对用户挂机中的模拟器（如 MuMu `127.0.0.1:16384`）执行安装、重启、点击或卸载操作。
- 所有 `adb` 命令必须显式携带 `-s <device_serial>`。
- 若遇到 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`（Release 与 Debug 签名不一致），先征得用户同意再卸载重装。

## 2. Windows 本地增量编译与打包（~20s 增量）

在 PowerShell 中按以下要点设置 NDK 环境变量后分步构建（不要让 Gradle 内部触发 `rustBuildArm64Debug`，其在 Windows 下调 `pnpm.bat` 易失败）：

1. 定位本机 `ANDROID_HOME`、NDK `toolchains/llvm/prebuilt/windows-x86_64` 与 JDK 21；
2. 将 `$llvm\bin` 置于 `$env:PATH` 最前，并设置 `$env:LIBCLANG_PATH = "$llvm\bin"`（避免 `rquickjs-sys` 加载 `libclang` 失败）；
3. `BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android` 中的 `--sysroot` 与 `-I` 路径**必须使用正斜杠 `/`**（否则反斜杠会被转义吞掉导致 `stdio.h not found`）；
4. 依次执行：
   ```powershell
   pnpm --dir clients/web run typecheck
   pnpm --dir clients/web run build:frontend
   cargo build --manifest-path clients/web/src-tauri/Cargo.toml -p pulp-park-tauri --target aarch64-linux-android --features tauri/custom-protocol --lib
   Push-Location clients/web/src-tauri/gen/android
   .\gradlew.bat assembleArm64Debug -x rustBuildArm64Debug
   Pop-Location
   adb -s <serial> install -r clients/web/src-tauri/gen/android/app/build/outputs/apk/arm64/debug/app-arm64-debug.apk
   ```

## 3. 真机截图与播放验收

- 截图统一保存到被 Git 忽略的 `test/android-e2e/` 下；验证列表、详情或视频播放时，必须等真实内容加载完成后再截图，不以加载态或骨架屏下结论。
- 验证自动播放/循环或切页手势时，至少抓取间隔 2–3 秒的两帧截图（并可辅以 `adb -s <serial> logcat -d` 查看 `MediaCodec` 渲染帧统计）确认画面与进度确实在推进。
