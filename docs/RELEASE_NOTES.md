## 中文

### 新增与改进
- 下载列表改为整行点击直接离线打开：移除已完成作品下方重复的深色「离线打开」按钮，单章节、多章节及展开后的子章节行均可整行点击直达离线阅读；多章节作品改为在行首左侧提供独立的次级展开箭头按钮，大幅提升列表呼吸感与单屏信息量。
- 下载标题自动清理漫展名前缀并新增三维度排序：自动剥离本子开头半角/全角圆括号内的发售漫展名（如 `(C102)`、`(FF41)`、`（ＣＯＭＩＣ１☆２３）`、`（例大祭20）` 等，完整保留 `[社团]` 等方括号内容及原标题检索）；在「筛选与排序」弹窗新增按「下载时间」「原上传时间」「书库名（清理后）」及升序/降序排序，并打通 EhViewer `.db`、E-Hentai `gdata` 与站内缓存作品的 `uploadedAt` 时间字段。
- 新增多分类网格选择器：针对 20+ 下载分类场景，在顶部分类条右侧新增「全部分类」网格弹窗，支持多列平铺一览、快速筛选分类及点选后顶部条自动居中滚动，同时保留一键进入管理分类入口。
- 完善批量多选操作栏：下载清单与作品详情页批量选择章节下载的底部浮动栏均同时提供清晰的「选中全部」与「取消全部」按钮。

## English

### Added & Improved
- Full-row offline opening & left secondary chapter toggle: removed repetitive dark "Open offline" CTA buttons on completed downloads so single-chapter items, multi-chapter groups, and expanded chapter rows all open offline directly on row click; multi-chapter groups now use a compact left-side expand button to toggle their chapter tree without navigating.
- Automatic convention-prefix cleanup & 3-way download sorting: strips leading half-width/full-width parenthesized convention prefixes (such as `(C102)`, `(FF41)`, `（ＣＯＭＩＣ１☆２３）`, and `（例大祭20）`) while preserving `[Circle]` brackets and full original-title search; added Download Time, Original Upload Time, and Cleaned Title sorting (ascending/descending) in the Filter & Sort sheet, backed by normalized `uploadedAt` metadata from EhViewer `.db`, E-Hentai `gdata`, and cached work metadata.
- Grid category picker for large label collections: added an "All categories" multi-column grid sheet with instant keyword filtering and active-pill auto-scroll for libraries with 20+ download categories, plus quick access to category management.
- Explicit Select All & Deselect All controls: both the Downloads batch-selection toolbar and the Work Detail chapter-download floating bar now display dedicated "Select all" and "Deselect all" actions side by side.
