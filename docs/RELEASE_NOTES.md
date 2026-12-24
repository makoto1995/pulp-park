## 中文

### 统一修复短视频、阅读器与各页面返回历史栈堆叠问题

- **短视频与全端阅读器/播放器切章不再堆叠返回栈**：短视频流内上下滑动、翻页与箭头切换改用原地替换历史记录（`replaceState`），刷再多条按一次返回即可直接退出短视频；同步修复小说阅读器、视频选集/自动连播、音声轨道切换以及漫画/帖子通用 `ReaderNavigation`（此前还会触发整页刷新），连看多章/多集后按返回直接回到作品详情。
- **书架、站点主页、搜索、发现与订阅页同级切换更符合原生直觉**：修复书架搜索框每输入一个字符就压入历史记录的问题；将根导航主 Tab 互切、书架「收藏 / 历史 / 下载」与筛选排序分页、站点主页分区与筛选、搜索范围/视图/分页、发现页分类与筛选、订阅页视图切换、频道目标/相册/榜单条件切换以及桌面设置双栏分组切换统一改为原地替换（跨页进入详情、站内搜索及手机端设置子页继续保留正常返回路径）。

## English

### Unified Back-Navigation & History Stack Fix Across Short Videos, Readers, and Browse Views

- **One-Tap Back Exit from Short-Video Feeds and All Readers/Players**: In-feed short-video swipes, pagination, and up/down steppers now use `replaceState` so pressing Back exits the feed immediately instead of stepping back through every watched clip. Applied the same fix to Novel chapter switching, Video episode switching / auto-next, Voice track switching, and the shared `ReaderNavigation` component for comics/posts (which also eliminated full-page reloads on chapter change).
- **Clean Native-Like History Across Tabs, Filters, and Pagination**: Fixed the Shelf search input pushing a history entry on every keystroke, and switched same-level transitions across root navigation tabs, Shelf tabs/filters/pagination, Source feed tabs/filters, Search scopes/views/pagination, Discover categories/filters, Subscriptions tabs/filters, Channel/Album/Rankings controls, and desktop split-pane Settings sections to `replaceState` while keeping normal back navigation for cross-page visits and mobile Settings subpages.
