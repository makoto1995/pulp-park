## 中文

### 新增功能

- **Iwara**（`iwara.js` `0.0.8`）新增账号登录与分区支持：支持内置网页登录（自动同步令牌）与邮箱/用户名密码直登，自动刷新访问令牌，并新增最新、趋势、关注动态分区、内容分级（全部 / R-18 / 全年龄）与排序筛选。
- **Rule34Video**（`rule34video.js` `0.0.14`）新增账号登录与收藏支持：支持内置网页登录与用户名/邮箱密码直登，新增最新、热门与我的收藏分区，登录后可查看原站收藏并解锁 1080P/4K 高清清晰度。

### 改进与修复

- 打通桌面、Android 与自托管 Web 端对「账号密码 + 内置网页登录」双通道站点的登录校验逻辑，使网页登录后可正确同步会话 Cookie 或本地令牌并完成登录态验证。
- 修正 Iwara 视频缩略图按原站指定的封面帧号取图，避免部分视频封面显示黑帧，并补充关键词订阅支持。

## English

### New Features

- Added account login and expanded feeds to **Iwara** (`iwara.js` `0.0.8`): supports built-in web login (auto-syncing the refresh token) and direct email/username + password login with automatic access token refresh, plus Latest, Trending, Subscriptions feeds, rating filters (All / R-18 / General), and sorting.
- Added account login and favourites support to **Rule34Video** (`rule34video.js` `0.0.14`): supports built-in web login and direct username/email + password login, plus Latest, Most Popular, and Favourites feeds with unlocked 1080P/4K quality selection.

### Improvements & Fixes

- Enabled dual-channel web + password authentication handling across Desktop, Android, and self-hosted Web backends so browser logins on password-type sites properly sync session cookies or localStorage tokens and verify account status.
- Fixed Iwara video cover thumbnails to use the upstream `thumbnail` frame index instead of always requesting frame `00`, and enabled keyword update subscriptions.
