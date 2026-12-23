## 中文

### 小说阅读体验升级、本地小说导入与外部下载目录/分类管理

- **小说阅读器上下章直达与硬件音量键翻页**：在正文顶部和滚动模式文末直接提供极简行内「上一章 / 章节目录 / 下一章」导航栏，手机端底部状态条升级为常驻可点底栏，无需再先点击屏幕弹出工具层即可切章或打开目录；新增硬件音量键翻页（Android 端通过原生 `dispatchKeyEvent` 动态拦截，音量减下一页、音量加上一页，不弹系统音量条；TTS 朗读、切后台或离开阅读页时自动释放回系统音量调节），翻至章节首尾再按一次自动跨章。
- **收藏书架导入外部 TXT / EPUB（支持 TXT 自动分章）**：书架顶栏与下载页新增外部小说导入入口，自动识别 `UTF-8` / `UTF-16` / `GB18030(GBK)` 编码；TXT 默认智能识别中/英/日章节标题并支持实时章节预览与自定义分章正则；EPUB 2/3 完整解析元数据、原版封面图与目录结构；导入后自动入库并可断网直进完整小说阅读器。
- **导入 Tachiyomi / Mihon 与 EhViewer 下载目录**：支持桌面端高速扫描本地目录并勾选导入（零 HTTP 上传开销，稳定去重），同时支持浏览器/移动端直接选择文件夹上传；自动解析 EhViewer `.ehviewer` 元数据、分类子目录及同目录 SQLite 数据库中的原始 `GID -> LABEL` 分类映射，兼容 Tachiyomi / Mihon 多章目录、`.cbz` 章节、`details.json`、`ComicInfo.xml` 与独立封面。
- **引入 EhViewer 风格下载分类能力（Download Labels）**：下载页顶部新增独立于收藏夹的横向下载分类标签栏（全部 / 未分类 / 自定义分类与计数），支持新建、重命名、上下排序、设置默认下载分类、删除分类（仅清归属不删本地文件）以及单个/批量作品一键移动下载分类。
- **实验性无签名 iOS IPA 打包流水线**：新增 `build-tauri-ios.sh` 与 GitHub Actions 无签名 arm64 `.ipa` 打包支持（若本次 CI 产出了 `.ipa`，请务必使用 AltStore / SideStore / TrollStore / Sideloadly 等工具自签安装并自行实机测试）。

## English

### Novel Reader Navigation & Volume-Key Paging, Local TXT/EPUB Import, and Tachiyomi/EhViewer Directory & Download Labels

- **Direct Top/Bottom Novel Chapter Navigation & Hardware Volume-Key Paging**: Added clean inline previous/TOC/next chapter controls directly at the top and bottom of the novel reader plus an interactive persistent mobile bottom dock—no more tapping the screen to pop up overlays just to switch chapters. Added hardware volume-key page turning (intercepted via Android `MainActivity.dispatchKeyEvent` without triggering the system volume HUD; Volume Down for next page, Volume Up for previous; automatically yields back to system volume during TTS narration, backgrounding, or leaving the reader), with seamless chapter transitions at chapter boundaries.
- **External TXT & EPUB Novel Import (with TXT Auto Chapter Splitting)**: Added an "Import novel" flow on both the favorites shelf and downloads page with automatic `UTF-8` / `UTF-16` / `GB18030(GBK)` detection, smart CJK/English/numeric chapter heading splitting with live preview and optional custom regex, and full EPUB 2/3 metadata, cover image, and TOC extraction. Imported novels open completely offline inside the full novel reader.
- **Tachiyomi / Mihon & EhViewer Download Directory Import**: Added fast local directory scanning with selective batch import (plus a `webkitdirectory` folder picker fallback for browser/mobile). Parses EhViewer `.ehviewer` metadata, label subfolders, and optional EhViewer SQLite database label mappings, as well as Tachiyomi/Mihon multi-chapter folders, `.cbz` chapters, `details.json`, `ComicInfo.xml`, and cover files.
- **EhViewer-Style Download Labels**: Added a dedicated download-label filter bar and manager on the Downloads page (create, rename, reorder, set default download label, delete label without deleting local files, and single/batch move works between download labels).
- **Experimental Unsigned iOS IPA Packaging Pipeline**: Added `build-tauri-ios.sh` and unsigned arm64 `.ipa` packaging in GitHub Actions (when an `.ipa` asset is attached, it is unsigned and requires self-signing via AltStore / SideStore / TrollStore / Sideloadly and user testing on device).
