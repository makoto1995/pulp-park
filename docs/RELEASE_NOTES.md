## 中文

### 新增功能

- 新增 **ASMR Online**（`asmr200.js` `0.0.1`）同人音声源：支持热门、好评、最新发售、最新收录、带字幕与随机分区，支持按社团/声优/标签筛选与镜像线路切换，支持嵌套音频目录、自动匹配 `.lrc` 字幕与断点续传音频流播放，并支持账号密码直登与网页登录。
- 新增**订阅统一屏蔽词系统**：在偏好设置中统一管理屏蔽词规则（支持普通关键词、正则匹配与一键开启预设规则，并可单独控制订阅更新过滤开关），桌面、Android 与自托管 Web 三端订阅更新流与订阅源更新自动生效，支持随设置导入导出备份。
- 全面补齐全站 **55 个**可登录插件源的账号登录支持（总计 71 个源支持登录）：涵盖禁漫天堂、绅士漫画、Danbooru、e621、ASMR Online、Chub AI 等直连账密 / API Key 与网页双模登录站点，以及 nHentai、Yande.re、Gelbooru、Hanime1、Hanime.tv、Jable、123AV、JavDB、DLsite、FANZA、虎穴、MGStage、myfans、Pornhub、XVideos、xHamster、91porn、SpankBang、EPORNER、九色、Tik.Porn、RedGifs、SWAG、SOOP、PopkonTV、Stripchat、CAM4、XLoveCam、SinParty、AI 短剧三源、Literotica、LushStories、RisuRealm、Character Tavern、itch.io、Gamcore、KUN Visual Novel 等网页 Cookie 登录与第三方 SSO 域支持。

### 改进与修复

- 修复 myfans.jp 插件请求硬编码空 `Cookie` 导致登录后会话无法生效的问题，并在 Danbooru、e621、ASMR Online、Chub AI、RedGifs、SWAG 等插件请求中自动注入已登录的认证凭据。
- 仅在已验证确切存储键的站点保留 `localStorageKeys` 同步规则，并自动剥离 ASMR Online（Quasar）本地令牌的 `__q_strn|` 前缀，避免部分 Cookie 登录站点在完成登录时被误判为未登录。

## English

### New Features

- Added **ASMR Online** (`asmr200.js` `0.0.1`) doujin voice source: supports Popular, Top Rated, Latest Release, Newly Added, Subtitled, and Random feeds, mirror selection, nested audio directories, automatic `.lrc` subtitle pairing, byte-range audio streaming, and dual password/web login.
- Added a unified **Blocked-Word Filter System** for subscriptions: manage custom keyword/regex block rules and one-click presets in Preferences with an independent subscription filter toggle across Desktop, Android, and self-hosted Web, persisted in backups.
- Added account login support across **55** login-capable sources (71 total login-enabled sources): includes dual credential/API-key + web login for JMComic, Wnacg, Danbooru, e621, ASMR Online, and Chub AI, plus web Cookie login (and third-party SSO domains where required) for nHentai, Yande.re, Gelbooru, Hanime1, Hanime.tv, Jable, 123AV, JavDB, DLsite, FANZA, Toranoana, MGStage, myfans, Pornhub, XVideos, xHamster, 91porn, SpankBang, EPORNER, Jiuse, Tik.Porn, RedGifs, SWAG, SOOP, PopkonTV, Stripchat, CAM4, XLoveCam, SinParty, AI Drama sources, Literotica, LushStories, RisuRealm, Character Tavern, itch.io, Gamcore, and KUN Visual Novel.

### Improvements & Fixes

- Removed the hardcoded empty `Cookie` header in `myfans.js` that prevented authenticated sessions from taking effect, and injected authenticated credentials into API requests for Danbooru, e621, ASMR Online, Chub AI, RedGifs, and SWAG.
- Restricted `localStorageKeys` extraction to verified storage keys and automatically stripped the Quasar `__q_strn|` prefix from ASMR Online web login tokens so cookie-based sites complete browser login reliably.
