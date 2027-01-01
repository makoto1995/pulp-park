---
name: sync-upstream
description: 从上游仓库（twobirdsfly/Hentai-Park）拉取最新提交与已合并 PR，按 PulpPark 架构边界选择性吸纳底层核心、前端体验与站点插件修复。在用户要求同步/查看/吸纳上游更新，或常规迭代前排查上游高价值变更时使用。
---

# 吸纳上游更新流程

PulpPark 将 Windows / Linux / Android 与自托管 Web 统一收敛在 `clients/web/`（React 前端 + 纯 Rust Tauri v2 壳子 `src-tauri`），共享 `native/` Rust 核心与 `assets/sources/` 站点插件。吸纳上游更新时必须保持 PulpPark 的独立演进与本地定制，严禁盲目覆盖文件。

## 1. 拉取上游与排查变更

1. 确认工作区干净或明确知晓已有本地未提交改动（`git status --short`）。
2. 检查并拉取 `upstream`（Windows 开启本机代理时同步设置 `HTTP_PROXY` / `HTTPS_PROXY`）：
   ```powershell
   git remote -v
   git fetch upstream
   ```
   若尚未配置 `upstream`，按 `https://github.com/twobirdsfly/Hentai-Park.git` 添加。
3. 查看上次同步点以来上游新增的提交与已合并 PR：
   ```powershell
   git log --oneline --no-merges HEAD..upstream/main -n 40
   gh pr list --repo twobirdsfly/Hentai-Park --state merged --limit 20
   ```
4. 将变更按受影响目录分流：
   - **优先直接吸纳**：`native/`（下载调度/删档恢复、图片磁盘缓存、书库迁移、跨端备份、网络与 TLS/Cookie 分区加固）、`assets/runtime/`、`assets/sources/` 站点解析修复。
   - **适配吸纳**：`clients/web/apps/web/` 与 `clients/web/apps/api/` 的改进（如缓存寿命、交互优化、下载选线等），须对照 `clients/web/src-tauri/` 原生接口补齐等价后端路由，不破坏现有统一客户端逻辑。
   - **仅作参考（不直接照搬）**：上游独立原生壳目录（`clients/android/`、`clients/apple/`、`clients/linux/`、`clients/windows/`），仅提炼通用行为（如更新检查退避、WebView2 提示、断点续传等）并适配到 `clients/web/src-tauri/`。

## 2. 保护清单（严禁整文件覆盖）

以下 PulpPark 专有增强在任何上游同步中都必须保留，合并冲突时以本地设计为底、仅吸收上游增量修复：

- **定制站点插件**：`assets/sources/fanbox.js`、`assets/sources/pixiv.js`、`assets/sources/contentnetwork.js` 等深度定制源。
- **全站登录与订阅增强**：本地为 55+ 站点补充的 `account` 登录配置与 `Park.enableUpdateSubscriptions` 等能力。**操作插件前必须先跑 `git log --oneline upstream/main..HEAD -- assets/sources/<file>`**：
  - 仅当本地提交数为 `0` 时允许直接 `git checkout upstream/main -- <file>`；
  - 凡存在本地提交的插件，必须用 `git format-patch -1 --stdout <commit> -- <file> | git apply --3way` 或手工比对 diff 合并，绝不整文件覆盖。
- **PulpPark 独有界面与后端能力**：
  - `clients/web/apps/web/src/pages/downloads-page.tsx`（去冗余精简卡片 + 长按多选底部悬浮批量栏）
  - `clients/web/apps/web/src/external-import-controls.tsx`（两阶段渐进式本地导入、单行图标化下载分类管理与全行单选移动列表）
  - `clients/web/apps/web/src/pages/search-page.tsx`（流式多站搜索按批次增量缓存、详情返回不重搜与按需继续搜索剩余站点）
  - `clients/web/packages/design-system/src/index.tsx`（`AdaptiveSheet` 打开防自动聚焦输入框弹软键盘）
  - `clients/web/apps/web/src/shared/media-download-button.tsx`（画质/线路选择器、帖子粒度下载、音声字幕打包）
  - `clients/web/src-tauri/` 中的仓库标识与发布检查地址（始终指向 `makoto1995/pulp-park`，不误改回上游仓库）、轻量 `download_entries()` 查询、可取消的 `active_downloads` 队列、Android 原生 SAF 目录导入（`AndroidSafImporter.kt`）与 Windows 原生 Win32 代理读取。
  - `native/park-net/` / `native/park-media/` 中针对 Cloudflare 短期 Cookie 过滤（`__cf_bm` / `_cfuvid`）与浏览器模式凭证图源的修复。

## 3. 版本、清单与文案同步

- **插件版本严格递增**：每个实际改动的站点插件，其脚本 `version` 与 `assets/sources/index.json` 必须同步且**严格大于当前本地版本**（若上游补丁中的版本号与本地撞平或更低，在本地当前版本号上补丁位 `+1`），同时校验 `sha256`（若存在）与脚本语法无冲突标记。
- **八语言文案对齐**：若吸纳的前端改动引入新 `t('...')` 键，同步从上游或按八语言补齐 `clients/web/apps/web/src/locales/*.json`（`zh-Hans` / `zh-Hant` / `en` / `ja` / `ko` / `es` / `ru` / `ar`）。
- **清理临时索引状态**：使用 `git apply --3way` 解决冲突后执行 `git reset -q HEAD -- <paths>`，避免残留 `UU` 未合并标记；未经用户授权不提交、不打标签、不推送。
  - 若需对同一批已有未暂存改动的文件连续执行多次 `git apply --3way`，在每两个补丁之间先临时 `git add <paths>` 同步索引以避免 `does not match index` 报错，全部合入后再统一 `git reset -q HEAD` 恢复工作区。

## 4. 本地验证

按顺序执行并全部通过（前端先构建，保证 `embedded_assets.rs` 同步刷新）：

```powershell
pnpm --dir clients/web run typecheck
pnpm --dir clients/web run build:frontend
.\tools\check.ps1
cargo test --manifest-path native/park-domain/Cargo.toml --lib
cargo test --manifest-path native/park-media/Cargo.toml --lib
cargo test --manifest-path native/park-storage/Cargo.toml --lib
cargo test --manifest-path native/park-ffi/Cargo.toml --lib
cargo test --manifest-path clients/web/src-tauri/Cargo.toml --lib
git diff --check
```

确认 `git ls-files test` 为空。最后向用户简明汇报：已吸纳的变更分组、刻意跳过或保留本地定制的部分、验证命令与结果，以及未覆盖范围（如真机实测与站点在线回归）。
