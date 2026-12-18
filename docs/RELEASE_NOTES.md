## 中文

### 改进

- 下载管理支持按多章节展开查看进度与状态，任务状态变更后自动实时刷新列表。
- 漫画导出 PDF 与 CBZ 改为流式传输，多卷导出自动打包保存；Android 端导出文件直接调用系统分享与保存面板。
- 离线阅读与播放支持边下边读，并完整支持本地漫画、小说、视频（含分段流）以及音声与图文包的直接打开与进度拖动。

### 修复

- 修复下载或导入漫画后点击离线阅读提示内容不存在或已被移除的问题。
- 修复在 Android 端点击下载、导出文件或在离线页点击顶部下载入口时出现应用闪退的问题。
- 修复视频作品在未提前播放的情况下无法直接创建下载任务的问题，并补齐视频下载失败或暂停后的线路与清晰度切换能力。
- 修复本地 CBZ 漫画导入后无法离线打开与再次导出的问题。

## English

### Improvements

- Expanded multi-chapter downloads into per-chapter rows with live status updates in the Downloads view.
- Switched PDF, CBZ, and media exports to low-memory streaming with automatic archive packaging for multi-volume exports, and integrated native Android system share and save sheets for exported files.
- Enabled full offline reading and playback for comics (including read-while-downloading), novels, videos (including segmented streams), audio works, and post bundles with smooth seek support.

### Fixes

- Fixed offline reading displaying a content-not-found error after downloading or importing works.
- Fixed Android crashes triggered when starting downloads, exporting PDF or CBZ files, or tapping the Downloads action from the offline reader.
- Fixed video works failing to enqueue downloads without playing them first, and added video line and quality switching for paused or failed downloads.
- Fixed locally imported CBZ comics failing to open offline or re-export.
