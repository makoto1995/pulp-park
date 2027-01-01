---
name: deslop-ui-audit
description: 对 PulpPark Web/Tauri 统一前端执行系统性 Deslop UI 走查、结构与交互重构，并通过 Playwright 双视口截图目检验收。当用户要求优化界面、去 AI 廉价感、重构交互流程或排查页面拥挤与折行问题时使用。
---

# 前端 Deslop 走查与视觉验收流程

修改界面前必须先阅读 `docs/DESIGN.md` 与 `docs/design/WEB.md`。严禁通过替换字样、微调文案措辞规避结构与交互问题——必须从信息层级、交互路径、组件结构与布局根源重构。

## 1. 全量覆盖清单（不遗漏二级/三级与隐藏态）

做全站或模块级走查时，按以下维度逐文件梳理，不得等用户追问再补：
1. **一级主视图**：订阅、书架（收藏 / 历史 / 下载）、发现/来源、设置根页；
2. **二级详情与列表**：作品详情、站点页、搜索结果页、作者/标签页、设置各子页（站点管理、登录管理、隐私、网络、存储、诊断）；
3. **沉浸消费态与覆盖层**：漫画/小说/离线阅读器、视频/短视频/音声播放器及其工具栏、目录抽屉、设置浮层；
4. **所有弹层、抽屉与折叠区**：`AdaptiveSheet`、操作菜单、筛选抽屉、本地导入、分类管理、长按/批量悬浮栏、`<details>` 展开态。

## 2. 结构与交互重构铁律

- **让核心内容呼吸**：削减页头与工具栏堆叠；多分类筛选栏统一采用单行横向滚动 + 固定右侧管理入口，避免多行灰胶囊墙。
- **渐进披露（Progressive Disclosure）**：多步骤流程（如本地导入）拆分为「选源 → 确认与配置」两阶段，选源前隐藏二级表单；低频操作（排序、导出、移动分类、删除）收入按需模式或统一的 `⋯` 更多操作抽屉。
- **消除按钮墙与折行**：列表行单行布局固定右侧紧凑图标动作（`flex-wrap: nowrap`），禁止每行堆 3–4 个文字胶囊导致 390px 窄屏折行塌陷。
- **Badges are for exceptions**：常态（如“已完成”）不挂常驻高亮徽标，仅异常、进行中或默认标记使用克制提示。
- **统一弹窗与抽屉体验**：
  - `AdaptiveSheet` 打开时默认聚焦 `<dialog>` 本身（除非内部显式带 `autofocus`），避免移动端弹出软键盘遮挡半屏；
  - 移动端底部抽屉使用 `inset: auto 0 0 0; height: fit-content; max-height: 88dvh;`，贴合内容高度；
  - 禁止弹窗套弹窗（重命名、删除确认优先行内原地完成）；菜单内 `<a>` 必须显式 `text-decoration: none`。
- **严禁用 Emoji 当图标**：统一使用等描边 inline SVG 与 `tabular-nums` 等宽数字。

## 3. Playwright 双视口自动化与目检（强制）

构建通过不等于界面合格。改动后必须执行：

1. 编译校验：
   ```powershell
   pnpm --dir clients/web run typecheck
   pnpm --dir clients/web run verify:structure
   pnpm --dir clients/web run build:frontend
   .\tools\check.ps1
   ```
2. 在被 Git 忽略的 `test/` 下编写/运行 Playwright 验收脚本（复用 `clients/web/apps/browser-worker/node_modules/playwright` 与 `channel: 'msedge'`），覆盖 **手机 `390×844`** 与 **桌面 `1280×800`**，至少断言：
   - `document.documentElement.scrollWidth <= window.innerWidth + 1`（零横向溢出）；
   - 关键工具栏、分类条与列表行高度在单行阈值内（无意外折行）；
   - 含输入框的 `AdaptiveSheet` 打开瞬间 `document.activeElement.tagName !== 'INPUT'`；
   - 交互态（展开、排序、抽屉、Tab 切换）零 `pageerror`。
3. **逐张目检截图**：使用文件读取工具亲自查看生成的每张 PNG，发现折行、孤字、下划线、留白失衡或对齐偏差立即返工修复，确认全部达标后再向用户汇报。
