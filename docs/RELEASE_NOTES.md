## 中文

### 站点浏览与分页稳定性修复

- **MissAV 补齐推荐流、常用分区与详情页相关推荐**：新增默认「推荐」首页精选流（向下滚动自动续接本月热门无重复翻页），补齐「本月热门」「中文字幕」「无码流出」分区与「本月热门」榜单；补齐 Recombee 域名白名单并增加页内兜底，修复详情页「相关作品」始终被拦截报错的问题。
- **全站分类行内直选栏**：点击站点主页的「分类」分区后，直接在分区栏下方渲染扁平行内分类选择条（支持一键切换、展开/收起、分段目录、缓存与原地验证重试），无需再去抽屉中翻找下拉框，同时惠及 MissAV、JableTV、SupJav、91Porn、PornPics、SpankBang 等带分类目录的站点。
- **修复滚动翻页触发站点验证与整屏清空**：恢复 MissAV、JableTV、SpankBang 的文档导航标记并补齐 Android 原生 WebView 同源文档导航分支，避免翻页退化为 XHR `fetch()` 触发 Cloudflare 拦截；翻页遇到站点验证或 `403` 时保留已加载作品并在列表底部就地显示验证与重试入口，不再整屏清空退回报错页；同步打通人工验证 User-Agent 至后续浏览器请求并修正 host-only Cookie 同步属性。

## English

### Site Browsing & Pagination Stability Fixes

- **MissAV Recommendations, Feeds & Related Videos**: Added a default "Recommended" feed backed by the localized homepage with seamless monthly-hot pagination, plus "Monthly Hot", "Chinese Subtitles", and "Uncensored Leak" feeds and the Monthly Hot ranking; whitelisted `recombee.com` with an in-page card fallback so detail-page related recommendations no longer fail with `403 BLOCKED`.
- **Inline Category Bar on Source Pages**: Selecting a site's "Categories" tab now renders a clean flat inline category chip bar directly under the feed tabs (one-tap switching, expand/collapse, ranged catalogs, short-lived caching, and in-place verification retry) instead of hiding categories inside the filter drawer—benefiting MissAV, JableTV, SupJav, 91Porn, PornPics, SpankBang, and other catalog sources.
- **Fixed Scroll Pagination Verification Loops & Screen Wipe**: Restored `document: true` for MissAV, JableTV, and SpankBang and added the matching same-origin document navigation branch in Android's `AndroidSourceBrowser` so page 2+ requests navigate as real documents instead of falling back to XHR `fetch()`; pagination verification/`403` errors now keep already loaded items intact with an inline footer verification bar instead of wiping the page; propagated verified User-Agents from manual verification to subsequent browser-mode requests and fixed host-only cookie serialization.
