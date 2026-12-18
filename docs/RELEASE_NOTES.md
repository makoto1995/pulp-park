## 中文

### 改进

- 全面重构站点配置页面（账号与站点设置）：移除正常状态下的冗余技术提示横幅，顶部整合为紧凑状态卡片（语义状态胶囊、站点标识与版本标签、一键启停开关及带图标快捷工具栏）。
- 统一站点账号状态与手动凭据登录区域：状态胶囊直显登录态与账号名，按主操作、辅助操作与危险操作（退出并清理会话）分层呈现，并将剪贴板/Cookie 手动登录面板无缝收纳至账号卡片底部折叠区。
- 升级全局控件与设置中心设计体系：统一浅色与深色模式的 1px 发丝边框、清晰输入与下拉框描边及柔和聚焦光环，取消次按钮粉底色块改用克制中性描边样式，全面升级开关、折叠面板、站点账号快捷入口与移动端来源管理卡片排版。

### 修复

- 修复站点设置及移动端表单中字段标签与提示说明异常居中对齐的问题，改为严格左对齐、带清晰描边及技术字段等宽字体的表单排版。
- 修复移动端设置首页底部露出子页面内容、设置子页顶部出现重复返回按钮，以及移动端站点账号快捷入口头部按钮换行挤压和长站点名被过度截断的问题。

## English

### Improvements

- Redesigned the Site Configuration screen (Account & Site Settings): removed the noisy manifest banner on healthy sources and introduced a compact hero card with a semantic status pill, source key/version metadata, one-tap enable toggle, and icon-aligned quick action toolbar.
- Unified Site Account status and manual credential sign-in into a single cohesive card with clear action hierarchy (primary web login, neutral secondary utilities, danger-tinted logout) and an integrated collapsible clipboard/Cookie login disclosure.
- Elevated the app-wide settings and form design language across both Light and Dark themes with crisp 1px hairline borders, clearly framed inputs/selects with refined focus rings, neutral outlined secondary buttons, modern smooth switches/accordions, and polished Site Accounts and Sources list cards.

### Fixes

- Fixed site settings and mobile form labels and helper captions being erroneously centered; fields now use left-aligned stacked typography, clear input framing, and monospace styling for technical inputs.
- Fixed mobile Settings leaking the detail section beneath the index list, duplicate back buttons on Settings sub-pages, cramped header actions in Site Accounts, and narrow mobile source names getting truncated in Sources management.
