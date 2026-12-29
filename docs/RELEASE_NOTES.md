## 中文

### 新增与改进
- 全面重构桌面与移动端界面视觉与交互结构：统一 1px 细线分隔与留白层级，消除嵌套边框墙、冗余说明文字、装饰圆点与多主按钮冲突，全站数字进度与计数统一等宽对齐。
- 重构离线与在线小说阅读器、视频/音声播放器控制面板与全屏短视频模式：小说工具栏改为分段控件与自动保存语速、目录升级统一抽屉，音视频线路与倍速改为直观分段切换，桌面短视频自动收起侧栏避免遮挡。
- 重构设置页全部 14 个二级菜单、站点管理、单站配置与登录管理：外观与隐私开关即时生效，站点管理支持整行点击，单站配置扁平化为单列结构，登录弹窗改用内联确认避免二次弹窗。
- 统一全站二级/三级弹窗与折叠面板：长标题详情、订阅创建器、文件分享、Cookie 清理与分类编辑全部升级为一致的自适应抽屉（AdaptiveSheet）；消除卡片菜单触发子弹窗时的多层嵌套，以及屏蔽预设、评论剧透/回复、反搜历史、标签词包与搜索范围中的多层折叠嵌套。
- 完善相关作品封面整卡点击、搜索范围多站点滚动选择及中文媒体类型展示、播放列表与自动维护记录的站内无刷新跳转，并统一游戏资源与普通下载列表样式。

### 修复
- 修复长标题下抽屉顶部关闭按钮被挤压竖排折行、作品卡片菜单内嵌套打开分类或原站互动确认弹窗、以及搜索媒体类型默认显示英文原词的问题。
- 修复账号管理抽屉 React Hook 顺序异常、移动端离线小说顶底章节栏重复遮挡目录点击、以及备份与窄屏设置页横向溢出的问题。

## English

### Added & Improved
- Overhauled desktop and mobile UI structure across all views: unified 1px hairline divisions, removed nested card borders, redundant helper copy, decorative status dots, and competing primary buttons, and enforced tabular numerals for counts and timers.
- Redesigned offline and online novel readers, media player controls, and desktop short-video mode with segmented controls, instant speech-rate saving, unified chapter drawers, and distraction-free full-viewport playback.
- Refactored all 14 settings sub-pages, source management, per-source settings, and login sheets: instant-save appearance and privacy toggles, full-row clickable site management, flattened per-source sections, and inline confirmations inside account sheets.
- Unified remaining secondary/tertiary dialogs and disclosures on `AdaptiveSheet` (long titles, subscription builder, file export, cookie cleanup, category editing), eliminated nested modals when opening sub-sheets from work cards, and flattened nested `<details>` across block presets, comment spoilers/replies, reverse-search history, tag packs, and search scope.
- Made related-work covers directly clickable, added a scrollable multi-source grid with localized media kinds in search scope, switched playlists/maintenance/game-download links to SPA navigation, and aligned game downloads with the frameless download list.

### Fixes
- Fixed drawer close buttons wrapping vertically next to long titles, nested modals triggered from work-card menus, and the untranslated default media kind in search filters.
- Fixed a React hook ordering bug in the source account sheet, duplicate mobile chapter bars intercepting directory taps in the offline novel reader, and horizontal overflow on narrow mobile settings views.
