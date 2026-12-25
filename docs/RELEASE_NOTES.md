## 中文

### 修复
- 打通桌面端与安卓端应用内插件热更新与回滚能力，支持在站点设置页直接检查、审阅权限变更并更新或回滚插件，以及在来源管理页检查官方三频道更新与预览安装。
- 修复查看单帖详情时误命中频道列表残缺预览缓存导致无法重新拉取完整正文与原图的问题。

### 插件更新
- pixivFANBOX 0.0.14：改用不依赖帖子类型的全量正文、图片、外链与附件提取，降低详情拉取并发并增加限流自动重试，修正需赞助但未返回正文时的锁定状态判定。

## English

### Fixes
- Completed in-app plugin hot-update and rollback support on desktop and Android, enabling per-site update checks, permission diff review, rollback to bundled scripts, and official 3-channel update checks in Sources management.
- Fixed single-post detail views serving stale preview-only summaries from channel cache instead of reloading full post content and original images via plugin detail.

### Plugin updates
- pixivFANBOX 0.0.14: Switched to type-agnostic extraction of full text, images, embeds, and attachments, reduced post detail concurrency with rate-limit retry, and fixed lock detection when paid posts return no body.
