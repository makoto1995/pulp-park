## 中文

### Windows 客户端杀毒误报治理与原生 Win32 API 替换

- **移除 Windows 端外部工具子进程调用（大幅降低安全软件误报）**：将启动期检测系统代理的方式从隐藏窗口调用 `reg.exe` 替换为原生 Win32 `RegGetValueW` API，零子进程读取代理配置；将打开外部链接的方式从 `rundll32 url.dll,FileProtocolHandler` 替换为原生 Win32 `ShellExecuteW` API，彻底移除可执行文件中的 `rundll32` 与 `reg` 敏感特征。
- **补全 Windows 可执行文件版本元数据与常规发布构建配置**：为桌面端补齐 PE `VERSIONINFO` 出版商（`CompanyName`）、版权（`LegalCopyright`）与描述信息，并将 `[profile.desktop]` 调整为标准 `opt-level = 2` 构建配置，移除易触发启发式误报的 `strip = "debuginfo"` 设置。

## English

### Windows Antivirus False-Positive Reduction & Native Win32 API Migration

- **Replaced Subprocess LOLBin Calls with Native Win32 APIs**: Replaced hidden `reg.exe` subprocesses used for Windows system proxy detection with native Win32 `RegGetValueW` calls, and replaced `rundll32 url.dll,FileProtocolHandler` used for opening external URLs with native Win32 `ShellExecuteW`, removing high-risk heuristic signatures from the Windows binary.
- **Complete Windows PE Version Metadata & Standard Release Profile**: Added publisher (`CompanyName`), copyright (`LegalCopyright`), and description metadata to the Windows PE `VERSIONINFO`, and updated `[profile.desktop]` to standard `opt-level = 2` without `strip = "debuginfo"` to reduce antivirus heuristic false positives.
