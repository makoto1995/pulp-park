## 中文

### 修复

- 修复首页发现页与站点推荐流中 Pixiv 经常只能加载出 1 张卡片的问题（`pixiv.js` 升级至 `0.0.18`）：Pixiv 默认作品类型为漫画，而 `/ajax/illust/discovery` 每次仅返回约 10 条且绝大多数为插画，按漫画筛选后常只剩 0～2 条。现漫画推荐首屏优先调用漫画首页接口 `/ajax/top/manga`（按个性化推荐、编辑精选与热门排序），并在翻页、插画及 R-18 模式下自动衔接 `/ajax/illust/discovery` 与对应分类排行榜补齐，确保首屏与后续分页稳定展示 20+ 张不重复作品卡片。

## English

### Fixes

- Fixed Pixiv frequently loading only a single card on the Home discovery shelf and Recommended feed (`pixiv.js` `0.0.18`): Pixiv defaults to manga works, while `/ajax/illust/discovery` returns ~10 items per call that are predominantly illustrations, leaving only 0–2 items after filtering. Manga recommendations now prioritize `/ajax/top/manga` on the initial page (ordered by personalized recommendations, editor picks, and popular works) and seamlessly continue with `/ajax/illust/discovery` plus category rankings on subsequent pages, illust, and R-18 feeds.
