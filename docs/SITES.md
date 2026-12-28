[简体中文](SITES.md) · [繁體中文](i18n/zh-Hant/SITES.md) · [English](i18n/en/SITES.md) · [日本語](i18n/ja/SITES.md) · [한국어](i18n/ko/SITES.md) · [Español](i18n/es/SITES.md) · [Русский](i18n/ru/SITES.md) · [العربية](i18n/ar/SITES.md)

# 支持的站点与服务

[返回项目首页](../README.md)

> **18+** 仅限成年人在当地法律允许的范围内使用。内容来自第三方站点；PulpPark 不托管原站内容。

不同站点提供的阅读、播放、评论、订阅和下载能力各不相同，以应用内实际显示为准。站点更新可能要求先升级应用。

官方撤回的插件会在检查更新时提示确认删除，清理其设置、登录状态和持久化文件，保留已下载内容；个人插件不受影响。

站内搜索和目录筛选可以分别记住。打开「记住筛选项」并应用后，再次进入同一站点搜索或栏目会恢复这些条件。日期范围包含首尾两天，仅显示有可识别日期的作品。itch.io 搜索支持按作者和游戏类型筛选；鲲 Galgame 支持按资源平台、语言筛选搜索结果。E-Hentai 支持按最低评分筛选（0–5 星）。

在 E-Hentai、nhentai、禁漫天堂和绅士漫画的作品详情中，点「多选标签」，选中至少两个标签再搜索，即可查找同时带有这些标签的作品。禁漫天堂仅支持组合普通标签。

禁漫天堂的「类别」页支持多选标签和排序。只选普通标签时按标签搜索，加入热门关键词或特殊类别时会同时匹配标题、作者等字段。


在站点设置中，可以为插件发往该站点的 HTTPS 请求指定 User-Agent 和请求头。请求头使用 JSON 对象，例如 `{"Accept-Language":"zh-CN"}`。手动导入 Cookie 时输入 `name=value; theme=dark`，保存后会合并到本站首页主机（若首页是外部导航页，则使用插件声明的原站主机）的 Cookie 中，同名且路径为 `/` 的条目会更新。含站点账号或 Cookie 的备份必须加密。

手动登录哔咔漫画时，应用保存登录令牌，不保存密码。令牌过期后请重新登录。只有主动启用的专用账号会加密保存自动登录所需的凭据。

## 支持的站点

| 分类 | 站点 / 服务 |
| --- | --- |
| 音声 | Hentai ASMR · ASMRHoney · Literotica Audio · ASMR Gay · ASMR Moon · EroASMR · JASMR · ASMR Online |
| 吃瓜 | 每日大赛 · 黑料网 · 51吃瓜网 |
| 三次元美图 | PixiBB · 秀人网 · PornPics · CosplayTele · NudeCosplay |
| 二次元美图 | Danbooru · yande.re · Gelbooru · e621 |
| 本子 / 漫画 | E-Hentai · 禁漫天堂 · nhentai · 绅士漫画 · 哔咔漫画 |
| 里番 | Hanime1 · Hanime.tv · Rule34Video · Iwara · HentaiHaven |
| JAV | MissAV · JableTV · 123AV · SupJav |
| 成人视频 | Pornhub · XVideos · xHamster · 91视频 · SpankBang · Eporner · Thumbzilla · iXXX · TubeSafari · 肉视频 · 九色 · 糖心Vlog · Porn4Fans · NotFans · XXTHOTS |
| 短视频 | Tik.porn · Fyptt · SOOP 短视频 · Pornhub Shorties · SWAG 短视频 · PopkonTV 短视频 · RedGifs · Fansly · 糖心Vlog |
| AI 短剧 | 黄豆短剧 · 91短剧 · 黄果短剧 · 肉视频短剧 · 2048AI短剧 |
| 录播 | KoreanBJ.club 录播 · SOOP 录播 · PopkonTV 录播 · CamwhoresBay 亚洲录播 |
| 直播 | Stripchat 亚洲直播 · CAM4 · SOOP · XloveCam · SinParty |
| 创作社区 | Pixiv · 红迪 · 推特（X） · myfans.jp · pixivFANBOX · 电报 · contentnetwork |
| 小说 | 禁忌书屋 · 色文网 · CA情色小说 · 69成人小说网 · Literotica · Lush Stories · StoriesOnline · 第一版主网 · 笔趣小说 |
| 酒馆 | Chub AI · Character Tavern · RisuRealm |
| 游戏资源 | 鲲 Galgame · GalgameX · 次元茶馆 · 睡时游戏站 |
| 在线游戏 | itch.io · Gamcore · H-Flash · 2 Adult Flash Games |

CamwhoresBay 支持最新、观看榜、评分榜、分类、标签和播放列表。榜单可按今日、本周、本月或全部时间筛选。

xHamster 和 KoreanBJ.club 录播 优先使用原生线路。遇到仅原站播放器支持的编码时，应用会打开站内播放页。网页播放不支持应用内下载。

睡时游戏站支持站长推荐、资源更新、标签筛选和游戏搜索。资源入口会交给原站下载页，数学验证与 Turnstile（如启用）由用户自行完成；应用不解析或保存临时下载直链。

Android 上，从 Pornhub 视频详情点作者可浏览完整视频列表。「播放全部」收齐分页后按原站顺序播放。应用会在本机保存列表和进度，可从作者页或书架继续。

目录式音声在列表和搜索中使用作品卡片，无封面时显示耳机图标；打开目录后按层级浏览。多曲作品可选择拼接播放，跳转到曲目时才加载音频与字幕；各曲时长都已知后显示总时间轴，曲目之间可能短暂缓冲。

ASMRHoney 支持视频合集、嵌套合集及图片附件。在线游戏会复用未更新的大型资源，仍需联网核对版本；部分游戏每次启动仍会解压或初始化。

移动端获取游戏资源后，会弹窗显示链接、提取码和解压密码（如有），支持分别复制或复制全部，方便转到电脑下载；直链资源也可另行选择在本机下载。

音声支持整部作品、单个文件夹或文件下载，并保存相关字幕；短视频、订阅帖子和吃瓜文章可保存正文及来源允许访问的图片、音视频。下载内容从「下载」离线打开，文件缺失会提示，不会自动联网补取。只有公开预览的内容仍只保存预览。音画分离的 HLS 会完整保存两路媒体，导出时打包为 ZIP，需一并保留包内文件。 未完成的视频任务可在下载页重新选择线路，已完成分集会保留。

## 排行榜

| 分类 | 站点 / 服务 |
| --- | --- |
| 市场榜 | FANZA、MGStage、FC2、天然むすめ、パコパコママ、Caribbeancom、一本道、DLsite、Toranoana |
| 站点榜 | E-Hentai、JM、nhentai、WNACG、Hanime1、MissAV、JableTV、SupJav、JavMenu |

## 图片反搜

| 分类 | 站点 / 服务 |
| --- | --- |
| 图片反搜 | 谷歌智能镜头 · Yandex · 百度 · trace.moe · AnimeTrace · IQDB · E-Hentai · AVScan（avscan.ai / avscan.cc） |

点击搜索后，所选图片才会上传到对应反搜服务。识别结果为候选，需要自行核对。

## 作品资料与磁链

| 服务 | 能力 |
| --- | --- |
| JavBus · JavDB | 作品资料、预览图、磁链 |

打开相应分类页，选择「搜索作品资料」，即可搜索该分类的榜单来源及 JavBus、JavDB 等资料站点。市场资料站点提供站内搜索、筛选与详情。无码厂商按站点区分作品，公开目录搜索可能较慢。排行榜详情默认「源站优先」，也可单选其他资料站点；搜索站点可选全部、域首选项或单个站点。JAV 详情提供复制番号、复制磁链与打开磁链。 详情站点和搜索站点在排行榜右上角的配置中选择，与榜单内容筛选分开。 FC2 原站搜索与详情可能要求登录。

仅展示来源提供的信息，不保证每部作品都有预览图或磁链。磁链需要支持磁链的外部应用处理；本应用不直接下载种子内容。JavBus 可能需要 VPN 或代理，并可能要求在应用内完成地区年龄验证。

可在详情页切换 JavBus / JavDB；来源提供评分时一并显示。

## 角色卡与世界书

可从 Chub AI、Character Tavern 和 RisuRealm 浏览、预览并一键下载原格式（PNG / JSON）角色卡、世界书与内嵌世界书文件，直接导入 TauriTavern / SillyTavern 等专用酒馆客户端使用。内置 AI 酒馆聊天与编辑工作台已移除（此前保存的旧记录仍可通过 `/tavern` 兼容页导出）。Character Tavern 支持排序、包含或排除标签、令牌长度、世界书和原创内容筛选；RisuRealm 使用其公开搜索页和官方访客下载接口，站点没有公开独立 NSFW 筛选，结果保留原站成人标记。
