## 中文

### 站点插件修复与体验优化

- **修复 pixivFANBOX（`0.0.12`）已赞助创作者无法在订阅列表显示的问题**：适配 FANBOX 新版 `plan.listSupporting` 的 `body.plans` 返回结构，优先展示已赞助创作者，并在与关注列表去重合并时保留创作者昵称；同时兼容帖子详情与分页接口的新旧结构。
- **优化 Pixiv（`0.0.19`）关注时间流拆分**：「关注新作」回归插画与漫画独立时间流，「关注小说」保持独立标签页，各自严格遵循原站发布时间顺序，不再按页硬拼接两类作品；兼容旧版已记住的筛选配置，无需手动重置。

## English

### Source Fixes & Timeline Improvements

- **Fixed pixivFANBOX (`0.0.12`) Missing Supported Creators in Subscriptions**: Added support for the current `body.plans` response shape of `plan.listSupporting` so supported creators appear first in subscription targets while deduplicating and preserving display names from followed creators, alongside legacy/current payload compatibility for creator posts and post details.
- **Separated Pixiv (`0.0.19`) Following Timelines**: Kept Following (`following`) focused on illustrations and manga and Following Novels (`following_novel`) as its own independent tab, each preserving the site's native chronological order without cross-endpoint splicing while gracefully falling back for legacy saved filters.
