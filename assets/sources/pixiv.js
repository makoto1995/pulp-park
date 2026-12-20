/* Pixiv — verified website JSON endpoints; illustrations, manga, novels, and followed users' latest works. */
(function () {
  'use strict';
  const HOME = 'https://www.pixiv.net';
  const LOGIN = '请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限';
  const PARSE = 'Pixiv 返回的数据无效，请稍后重试';
  const contentOption = {
    key: 'content', label: '作品类型', default: '@setting', values: [
      { value: '@setting', label: '跟随设置' },
      { value: 'manga', label: '漫画' },
      { value: 'illust', label: '插画' },
      { value: 'novel', label: '小说' },
    ],
  };
  const followContentOption = {
    key: 'content', label: '作品类型', default: 'all', values: [
      { value: 'all', label: '全部（插画·漫画·小说）' },
      { value: 'illust_manga', label: '插画与漫画' },
      { value: 'illust', label: '插画' },
      { value: 'manga', label: '漫画' },
      { value: 'novel', label: '小说' },
    ],
  };
  const ratingOption = {
    key: 'rating', label: '内容分级', default: 'all', values: [
      { value: 'all', label: '站点默认' }, { value: 'r18', label: 'R-18' },
    ],
  };

  function idValue(value) {
    const id = String(value || '').trim();
    if (!/^[1-9]\d{0,11}$/.test(id)) throw Park.error('NOT_FOUND', 'Pixiv 作品编号无效');
    return id;
  }

  function parseWorkId(value) {
    const raw = String(value || '').trim();
    const novelMatch = /^novel:([1-9]\d{0,11})$/i.exec(raw);
    if (novelMatch) return { kind: 'novel', numId: novelMatch[1], id: 'novel:' + novelMatch[1] };
    const numId = idValue(raw);
    return { kind: 'illust', numId, id: numId };
  }

  function pageNumber(value) {
    const page = Number(value === undefined ? 1 : value);
    if (!Number.isSafeInteger(page) || page < 1) throw Park.error('CONFIG', 'Pixiv 筛选参数无效');
    return page;
  }

  function choice(value, values, fallback) {
    const result = value === undefined || value === '' ? fallback : String(value);
    if (!values.includes(result)) throw Park.error('CONFIG', 'Pixiv 筛选参数无效');
    return result;
  }

  function imageUrl(value, optional = false) {
    if (!value) {
      if (optional) return '';
      throw Park.error('PARSE', PARSE);
    }
    try {
      const u = new URL(String(value));
      if (
        u.protocol === 'https:' && !u.username && !u.password && !u.hash &&
        (!u.port || u.port === '443') &&
        (u.hostname === 'pximg.net' || u.hostname.endsWith('.pximg.net'))
      ) return u.href;
    } catch (_) {}
    if (optional) return '';
    throw Park.error('PARSE', PARSE);
  }

  function workType(work) { return Number(work.illustType === undefined ? work.illust_type : work.illustType); }

  function ratingBadge(work) {
    const tags = Array.isArray(work.tags) ? work.tags : (Array.isArray(work.tag_a) ? work.tag_a : []);
    const rawRestrict = work.xRestrict !== undefined ? work.xRestrict : work.x_restrict;
    const rating = rawRestrict === undefined
      ? (tags.includes('R-18G') ? 2 : tags.includes('R-18') ? 1 : 0)
      : Number(rawRestrict);
    return rating === 2 ? 'R-18G' : rating === 1 ? 'R-18' : undefined;
  }

  function isVisible(work, content) {
    if (!work || work.isMasked || work.is_masked || work.isAdContainer) return false;
    if (!/^\d+$/.test(String(work.id || work.illust_id || ''))) return false;
    const t = workType(work);
    if (content === 'all' || content === 'illust_manga') return t === 0 || t === 1;
    return t === (content === 'manga' ? 1 : 0);
  }

  function isVisibleNovel(work) {
    return !!work && !work.isMasked && !work.is_masked && !work.isAdContainer &&
      /^[1-9]\d{0,11}$/.test(String(work.id || ''));
  }

  function toItem(work, ranking = false) {
    const square = !ranking;
    return {
      id: idValue(work.id || work.illust_id),
      title: String(work.title || ''),
      subtitle: String(work.userName || work.user_name || ''),
      cover: imageUrl(work.url),
      authors: [String(work.userName || work.user_name || '')].filter(Boolean),
      coverAspect: square ? 1 : (Number(work.width) && Number(work.height) ? Number(work.width) / Number(work.height) : null),
      pages: Number(work.pageCount || work.illust_page_count) || 0,
      views: ranking ? Number(work.view_count) || 0 : undefined,
      category: workType(work) === 1 ? '漫画' : '插画',
      mediaKind: 'comic',
      uploaded: String(work.createDate || work.create_date || work.updateDate || ''),
      badge: ratingBadge(work),
      tags: Array.isArray(work.tags) ? work.tags.map(String) : [],
    };
  }

  function toNovelItem(work) {
    const numId = idValue(work.id);
    const author = String(work.userName || work.user_name || '');
    const rawDesc = String(work.description || work.comment || '');
    const desc = Park.html.strip(rawDesc.replace(/<br\s*\/?\s*>/gi, ' ')).replace(/\s+/g, ' ').trim();
    const tags = Array.isArray(work.tags)
      ? work.tags.map(String)
      : (Array.isArray(work.tag_a) ? work.tag_a.map(String) : []);
    const langRaw = String(work.language || '').toLowerCase();
    const language = langRaw.startsWith('zh') ? 'zh' : (langRaw || 'ja');
    const rawCover = String(work.url || work.coverUrl || '').replace(
      /^(https:\/\/i\.pximg\.net\/c\/)100x100(\/novel-cover-master\/)/,
      '$1600x600$2',
    );
    return {
      id: 'novel:' + numId,
      title: String(work.title || ''),
      subtitle: desc || author,
      cover: imageUrl(rawCover, true),
      coverAspect: 0.72,
      authors: [author].filter(Boolean),
      category: '小说',
      mediaKind: 'novel',
      language,
      likes: Number(work.bookmarkCount ?? work.bookmark_count) || undefined,
      uploaded: String(work.createDate || work.create_date || work.updateDate || ''),
      badge: ratingBadge(work),
      tags,
    };
  }

  function thumbnailList(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') return Object.values(raw);
    return [];
  }

  function hasFollowNext(data, itemCount) {
    const pageInfo = data && data.page;
    if (!pageInfo || typeof pageInfo !== 'object') return itemCount >= 20;
    if (pageInfo.isLastPage === false || pageInfo.isLast === false) return true;
    if (pageInfo.isLastPage === true || pageInfo.isLast === true) return false;
    if (Array.isArray(pageInfo.ids)) return pageInfo.ids.length >= 20;
    return itemCount >= 20;
  }

  function mergeTimelineItems(illustItems, novelItems) {
    if (!illustItems.length) return novelItems;
    if (!novelItems.length) return illustItems;
    const tsOf = (item) => {
      const ms = Date.parse(String(item.uploaded || ''));
      return Number.isFinite(ms) ? ms : 0;
    };
    const hasDates = illustItems.some((it) => tsOf(it) > 0) && novelItems.some((it) => tsOf(it) > 0);
    if (!hasDates) {
      const out = [];
      const maxLen = Math.max(illustItems.length, novelItems.length);
      for (let i = 0; i < maxLen; i++) {
        if (i < illustItems.length) out.push(illustItems[i]);
        if (i < novelItems.length) out.push(novelItems[i]);
      }
      return out;
    }
    const tagged = [
      ...illustItems.map((item, idx) => ({ item, ts: tsOf(item), idx })),
      ...novelItems.map((item, idx) => ({ item, ts: tsOf(item), idx })),
    ];
    tagged.sort((a, b) => (b.ts - a.ts) || (a.idx - b.idx));
    return tagged.map((entry) => entry.item);
  }

  function orderByIds(list, ids) {
    if (!Array.isArray(ids) || !ids.length) return list;
    const byId = new Map();
    for (const item of list) {
      if (item && item.id !== undefined) byId.set(String(item.id), item);
    }
    const ordered = [];
    const used = new Set();
    for (const rawId of ids) {
      const k = String(rawId);
      const hit = byId.get(k);
      if (hit && !used.has(k)) {
        used.add(k);
        ordered.push(hit);
      }
    }
    for (const item of list) {
      const k = String(item?.id || '');
      if (k && !used.has(k)) {
        used.add(k);
        ordered.push(item);
      }
    }
    return ordered;
  }

  function formatNovelParagraphs(rawContent) {
    const text = String(rawContent || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\[\[rb:([^>\]]+?)\s*>\s*([^\]]+?)\]\]/g, '$1（$2）')
      .replace(/\[\[jumpuri:([^>\]]+?)\s*>\s*[^\]]+?\]\]/g, '$1')
      .replace(/\[chapter:([^\]]+?)\]/g, '\n【$1】\n')
      .replace(/\[newpage\]/gi, '\n────────────\n')
      .replace(/\[jump:(\d+)\]/gi, '（跳转至第 $1 页）')
      .replace(/\[pixivimage:([^\]]+)\]/gi, '（插图 #$1）')
      .replace(/\[uploadedimage:([^\]]+)\]/gi, '（配图 #$1）');
    const lines = text.split('\n').map((l) => l.trimEnd());
    const paragraphs = [];
    let emptyRun = 0;
    for (const line of lines) {
      if (!line.trim()) {
        emptyRun++;
        continue;
      }
      emptyRun = 0;
      paragraphs.push(line);
    }
    return paragraphs.length ? paragraphs : ['（正文为空）'];
  }

  Park.register({
    i18n: {
      "zh-Hant": {
        "Pixiv Cookie 格式无效":"Pixiv Cookie 格式無效","Pixiv 作品编号无效":"Pixiv 作品編號無效","Pixiv 动图暂不支持，请在站点查看":"Pixiv 動圖暫不支援，請在站點查看","Pixiv 筛选参数无效":"Pixiv 篩選參數無效","Pixiv 请求失败，请检查网络后重试":"Pixiv 請求失敗，請檢查網路後重試","Pixiv 账号":"Pixiv 帳號","Pixiv 返回的数据无效，请稍后重试":"Pixiv 傳回的資料無效，請稍後重試","作品类型":"作品類型","内容分级":"內容分級","匹配方式":"比對方式","插画":"插畫","小说":"小說","全部（插画·漫画·小说）":"全部（插畫·漫畫·小說）","插画与漫画":"插畫與漫畫","关注新作":"關注新作","关注小说":"關注小說","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"插畫、漫畫與小說社群，支援關注新作、個人化推薦、排行、搜尋與原圖／正文閱讀","标签完全匹配":"標籤完全比對","标签部分匹配":"標籤部分比對","标题与简介":"標題與簡介","每日":"每日","站点默认":"站點預設","粘贴 Pixiv 的 PHPSESSID 值":"貼上 Pixiv 的 PHPSESSID 值","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"請登入 Pixiv；Cookie 可能已過期，R-18 內容還需在站點開啟顯示權限","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"輸入關鍵字或標籤，可篩選漫畫、插畫、小說與 R-18 內容","默认作品类型":"預設作品類型","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"登入可查看關注新作、個人化推薦、按讚與收藏；R-18 內容需開啟顯示權限。Cookie 僅儲存在本機。","作者其他作品":"作者其他作品","原站不支持取消点赞":"原站不支援取消按讚"
      },
      "ja": {
        "Pixiv Cookie 格式无效":"Pixiv Cookie の形式が無効です","Pixiv 作品编号无效":"Pixiv の作品 ID が無効です","Pixiv 动图暂不支持，请在站点查看":"Pixiv のうごイラは未対応です。サイトでご覧ください","Pixiv 筛选参数无效":"Pixiv の絞り込み条件が無効です","Pixiv 请求失败，请检查网络后重试":"Pixiv へのリクエストに失敗しました。ネットワークを確認して再試行してください","Pixiv 账号":"Pixiv アカウント","Pixiv 返回的数据无效，请稍后重试":"Pixiv の応答データが無効です。後でもう一度お試しください","作品类型":"作品種別","内容分级":"対象年齢","匹配方式":"一致方式","插画":"イラスト","小说":"小説","全部（插画·漫画·小说）":"すべて（イラスト・マンガ・小説）","插画与漫画":"イラスト・マンガ","关注新作":"フォロー新着","关注小说":"フォロー小説","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"イラスト・マンガ・小説コミュニティ。フォロー新着、おすすめ、ランキング、検索、原寸閲覧・小説リーダーに対応","标签完全匹配":"タグの完全一致","标签部分匹配":"タグの部分一致","标题与简介":"タイトルと説明","每日":"毎日","站点默认":"サイトの既定値","粘贴 Pixiv 的 PHPSESSID 值":"Pixiv の PHPSESSID の値を貼り付け","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"Pixiv にログインしてください。Cookie の期限が切れた可能性があります。R-18 はサイト側でも表示を有効にしてください","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"キーワードやタグを入力。マンガ、イラスト、小説、R-18 で絞り込めます","默认作品类型":"既定の作品種別","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"ログインするとフォロー新着、おすすめ、いいね、ブックマークを利用できます。R-18 は表示設定が必要です。Cookie は端末のみに保存されます。","作者其他作品":"作者の他の作品","原站不支持取消点赞":"このサイトではいいねを取り消せません"
      },
      "ko": {
        "Pixiv Cookie 格式无效":"Pixiv Cookie 형식이 올바르지 않습니다","Pixiv 作品编号无效":"Pixiv 작품 번호가 올바르지 않습니다","Pixiv 动图暂不支持，请在站点查看":"Pixiv 움직이는 일러스트는 아직 지원하지 않습니다. 사이트에서 확인하세요","Pixiv 筛选参数无效":"Pixiv 필터 값이 올바르지 않습니다","Pixiv 请求失败，请检查网络后重试":"Pixiv 요청에 실패했습니다. 네트워크를 확인한 후 다시 시도하세요","Pixiv 账号":"Pixiv 계정","Pixiv 返回的数据无效，请稍后重试":"Pixiv 응답 데이터가 올바르지 않습니다. 나중에 다시 시도하세요","作品类型":"작품 유형","内容分级":"콘텐츠 등급","匹配方式":"검색 방식","插画":"일러스트","小说":"소설","全部（插画·漫画·小说）":"전체 (일러스트·만화·소설)","插画与漫画":"일러스트·만화","关注新作":"팔로우 신작","关注小说":"팔로우 소설","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"일러스트·만화·소설 커뮤니티. 팔로우 신작, 추천, 랭킹, 검색 및 원본·소설 감상 지원","标签完全匹配":"태그 완전 일치","标签部分匹配":"태그 부분 일치","标题与简介":"제목과 소개","每日":"매일","站点默认":"사이트 기본값","粘贴 Pixiv 的 PHPSESSID 值":"Pixiv의 PHPSESSID 값을 붙여넣으세요","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"Pixiv에 로그인하세요. Cookie가 만료되었을 수 있으며 R-18 콘텐츠는 사이트에서 표시 권한도 켜야 합니다","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"키워드나 태그를 입력하고 만화, 일러스트, 소설, R-18 콘텐츠를 선택하세요","默认作品类型":"기본 작품 유형","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"로그인하면 팔로우 신작, 맞춤 추천, 좋아요, 북마크를 이용할 수 있습니다. R-18 표시를 설정에서 켜세요. Cookie는 이 기기에만 저장됩니다.","作者其他作品":"작가의 다른 작품","原站不支持取消点赞":"사이트에서 좋아요 취소를 지원하지 않음"
      },
      "en": {
        "Pixiv Cookie 格式无效":"Invalid Pixiv cookie format","Pixiv 作品编号无效":"Invalid Pixiv artwork ID","Pixiv 动图暂不支持，请在站点查看":"Pixiv animations are not supported yet. View them on the site","Pixiv 筛选参数无效":"Invalid Pixiv filter parameters","Pixiv 请求失败，请检查网络后重试":"Pixiv request failed. Check your network and try again","Pixiv 账号":"Pixiv account","Pixiv 返回的数据无效，请稍后重试":"Invalid data returned by Pixiv. Try again later","作品类型":"Work type","内容分级":"Content rating","匹配方式":"Match mode","插画":"Illustration","小说":"Novel","全部（插画·漫画·小说）":"All (Illust, Manga & Novel)","插画与漫画":"Illustrations & Manga","关注新作":"Following","关注小说":"Following Novels","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"Illustration, manga, and novel community with following feed, recommendations, rankings, search, originals, and text reader","标签完全匹配":"Exact tag match","标签部分匹配":"Partial tag match","标题与简介":"Title and description","每日":"Daily","站点默认":"Site default","粘贴 Pixiv 的 PHPSESSID 值":"Paste the Pixiv PHPSESSID value","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"Sign in to Pixiv. The cookie may have expired; enable R-18 display on the site as well","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"Enter keywords or tags; filter by manga, illustrations, novels, and R-18 content","默认作品类型":"Default work type","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"Sign in for following latest works, recommendations, likes and bookmarks. Enable R-18 display in your account settings. Cookies stay on this device.","作者其他作品":"More by this creator","原站不支持取消点赞":"The site does not support undoing likes"
      },
      "es": {
        "Pixiv Cookie 格式无效":"Formato de cookie de Pixiv no válido","Pixiv 作品编号无效":"ID de obra de Pixiv no válido","Pixiv 动图暂不支持，请在站点查看":"Las animaciones de Pixiv aún no son compatibles. Ábrelas en el sitio","Pixiv 筛选参数无效":"Parámetros de filtro de Pixiv no válidos","Pixiv 请求失败，请检查网络后重试":"La solicitud a Pixiv falló. Comprueba la red e inténtalo de nuevo","Pixiv 账号":"Cuenta de Pixiv","Pixiv 返回的数据无效，请稍后重试":"Pixiv devolvió datos no válidos. Inténtalo más tarde","作品类型":"Tipo de obra","内容分级":"Clasificación de contenido","匹配方式":"Modo de coincidencia","插画":"Ilustración","小说":"Novela","全部（插画·漫画·小说）":"Todo (Ilustraciones, manga y novelas)","插画与漫画":"Ilustraciones y manga","关注新作":"Siguiendo","关注小说":"Novelas seguidas","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"Comunidad de ilustraciones, manga y novelas con novedades de seguidos, recomendaciones, rankings, búsqueda y lector","标签完全匹配":"Coincidencia exacta de etiqueta","标签部分匹配":"Coincidencia parcial de etiqueta","标题与简介":"Título y descripción","每日":"Diario","站点默认":"Predeterminado del sitio","粘贴 Pixiv 的 PHPSESSID 值":"Pega el valor PHPSESSID de Pixiv","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"Inicia sesión en Pixiv. La cookie puede haber caducado; activa también la visualización de R-18 en el sitio","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"Introduce palabras o etiquetas; filtra manga, ilustraciones, novelas y R-18","默认作品类型":"Tipo de obra predeterminado","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"Inicia sesión para novedades de seguidos, recomendaciones, Me gusta y favoritos. Activa R-18 en los ajustes. Las cookies se guardan solo en este dispositivo.","作者其他作品":"Más del autor","原站不支持取消点赞":"El sitio no permite deshacer Me gusta"
      },
      "ru": {
        "Pixiv Cookie 格式无效":"Некорректный формат Cookie Pixiv","Pixiv 作品编号无效":"Некорректный ID произведения Pixiv","Pixiv 动图暂不支持，请在站点查看":"Анимации Pixiv пока не поддерживаются. Смотрите их на сайте","Pixiv 筛选参数无效":"Некорректные параметры фильтра Pixiv","Pixiv 请求失败，请检查网络后重试":"Запрос Pixiv не удался. Проверьте сеть и повторите","Pixiv 账号":"Аккаунт Pixiv","Pixiv 返回的数据无效，请稍后重试":"Pixiv вернул некорректные данные. Повторите позже","作品类型":"Тип произведения","内容分级":"Возрастной рейтинг","匹配方式":"Режим совпадения","插画":"Иллюстрация","小说":"Новелла","全部（插画·漫画·小说）":"Все (иллюстрации, манга и новеллы)","插画与漫画":"Иллюстрации и манга","关注新作":"Новинки подписок","关注小说":"Новеллы подписок","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"Сообщество иллюстраций, манги и новелл: новинки подписок, рекомендации, рейтинги, поиск и чтение","标签完全匹配":"Точное совпадение тега","标签部分匹配":"Частичное совпадение тега","标题与简介":"Название и описание","每日":"Ежедневно","站点默认":"По умолчанию на сайте","粘贴 Pixiv 的 PHPSESSID 值":"Вставьте значение PHPSESSID Pixiv","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"Войдите в Pixiv. Возможно, Cookie истёк; для R-18 также разрешите показ на сайте","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"Введите слова или теги; фильтруйте мангу, иллюстрации, новеллы и R-18","默认作品类型":"Тип произведений по умолчанию","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"Войдите для новинок подписок, рекомендаций, отметок «Нравится» и закладок. Включите показ R-18 в настройках. Cookie хранятся только на устройстве.","作者其他作品":"Другие работы автора","原站不支持取消点赞":"Сайт не поддерживает отмену отметки «Нравится»"
      },
      "ar": {
        "Pixiv Cookie 格式无效":"تنسيق Cookie الخاص بـ Pixiv غير صالح","Pixiv 作品编号无效":"معرّف عمل Pixiv غير صالح","Pixiv 动图暂不支持，请在站点查看":"رسوم Pixiv المتحركة غير مدعومة حالياً. شاهدها في الموقع","Pixiv 筛选参数无效":"معلمات تصفية Pixiv غير صالحة","Pixiv 请求失败，请检查网络后重试":"فشل طلب Pixiv. تحقّق من الشبكة وحاول مجدداً","Pixiv 账号":"حساب Pixiv","Pixiv 返回的数据无效，请稍后重试":"أعاد Pixiv بيانات غير صالحة. حاول لاحقاً","作品类型":"نوع العمل","内容分级":"تصنيف المحتوى","匹配方式":"طريقة المطابقة","插画":"رسوم","小说":"رواية","全部（插画·漫画·小说）":"الكل (رسوم ومانغا وروايات)","插画与漫画":"رسوم ومانغا","关注新作":"أحدث المتابَعين","关注小说":"روايات المتابَعين","插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读":"مجتمع للرسوم والمانغا والروايات مع جديد المتابَعين والتوصيات والترتيب والبحث والقراءة","标签完全匹配":"مطابقة تامة للوسم","标签部分匹配":"مطابقة جزئية للوسم","标题与简介":"العنوان والوصف","每日":"يومي","站点默认":"الإعداد الافتراضي للموقع","粘贴 Pixiv 的 PHPSESSID 值":"الصق قيمة PHPSESSID من Pixiv","请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限":"سجّل الدخول إلى Pixiv. قد تكون صلاحية Cookie انتهت؛ يجب أيضاً تفعيل عرض R-18 في الموقع","输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容":"أدخل كلمات أو وسوماً؛ صفِّ النتائج حسب المانغا والرسوم والروايات وR-18","默认作品类型":"نوع العمل الافتراضي","登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。":"سجّل الدخول لمشاهدة جديد المتابَعين والتوصيات والإعجابات والمفضلة. فعّل عرض R-18 في الإعدادات. تُحفظ ملفات Cookie على الجهاز فقط.","作者其他作品":"أعمال أخرى للمبدع","原站不支持取消点赞":"لا يدعم الموقع إلغاء الإعجاب"
      },
    },
    key: 'pixiv', name: 'Pixiv', version: '0.0.18', minAppVersion: '0.9.2', type: 'comic', category: 'other',
    color: '#0096FA', icon: 'https://www.pixiv.net/favicon.ico',
    description: '插画、漫画与小说社区，支持关注新作、个性化推荐、排行、搜索与原图/正文阅读',
    homepage: HOME, domains: ['pixiv.net'], language: 'multi',
    linkPatterns: [
      'pixiv\\.net/(?:[a-z]{2}/)?artworks/(\\d+)',
      'pixiv\\.net/(?:member_illust|i)\\.php\\?[^#]*?illust_id=(\\d+)',
      'pixiv\\.net/i/(\\d+)',
      'pixiv\\.net/(?:[a-z]{2}/)?artworks\\?[^#]*?illust_id=(\\d+)',
      'pixiv\\.net/(novel/show\\.php\\?[^#]*?id=\\d+)',
    ],
    idPattern: '^(?:pixiv)?((?:novel:)?[1-9]\\d{0,11})$', idExample: '150687026',
    network: {
      vpnHint: true,
      headers: {
        Referer: HOME + '/',
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      },
    },
    imageHeaders: { Referer: HOME + '/' },
    settings: [{
      key: 'content', type: 'select', label: '默认作品类型', default: 'manga', options: [
        { value: 'manga', label: '漫画' },
        { value: 'illust', label: '插画' },
        { value: 'novel', label: '小说' },
      ],
    }],
    account: {
      type: 'cookies', title: 'Pixiv 账号', required: false,
      hint: '登录可查看关注新作、个性化推荐、点赞与收藏；R-18 内容需开启显示权限。Cookie 仅保存在本机。',
      loginUrl: 'https://accounts.pixiv.net/login?return_to=https%3A%2F%2Fwww.pixiv.net%2F',
      loginDomains: ['accounts.google.com', 'appleid.apple.com', 'account.apple.com', 'facebook.com', 'api.weibo.com', 'passport.weibo.com', 'passport.weibo.cn', 'login.sina.com.cn', 'x.com'],
      cookieUrl: HOME + '/', requiredCookies: ['PHPSESSID'],
      fields: [{ key: 'PHPSESSID', label: 'PHPSESSID', secret: true, hint: '粘贴 Pixiv 的 PHPSESSID 值' }],
      async login(values) {
        const session = String(values.PHPSESSID || '').trim();
        if (!session) throw Park.error('LOGIN_REQUIRED', LOGIN);
        if (!/^\d+_[A-Za-z0-9_-]+$/.test(session)) throw Park.error('CONFIG', 'Pixiv Cookie 格式无效');
        const headers = { Cookie: 'PHPSESSID=' + session };
        const extra = await this.request('/ajax/user/extra', { lang: 'zh' }, { auth: true, headers });
        if (!extra || typeof extra.following !== 'number' || !Number.isFinite(extra.following)) throw Park.error('LOGIN_REQUIRED', LOGIN);
        const userId = session.split('_')[0];
        const user = await this.request('/ajax/user/' + userId, { full: 0, lang: 'zh' }, { headers });
        if (!user || String(user.userId) !== userId) throw Park.error('LOGIN_REQUIRED', LOGIN);
        await this.cookies.set(HOME + '/', { PHPSESSID: session });
        this.store.set('account', { id: userId, name: String(user.name || 'Pixiv') });
        await this.store.flush();
        return { name: String(user.name || 'Pixiv') };
      },
      async logout() {
        await this.cookies.clear(HOME + '/');
        this.store.set('account', null);
        await this.store.flush();
      },
      async status() {
        const cookies = await this.cookies.get(HOME + '/');
        if (!/^\d+_[A-Za-z0-9_-]+$/.test(cookies.PHPSESSID || '')) return { loggedIn: false, configured: false, name: '' };
        const account = this.store.get('account') || {};
        try {
          const extra = await this.request('/ajax/user/extra', { lang: 'zh' }, { auth: true });
          if (!extra || typeof extra.following !== 'number' || !Number.isFinite(extra.following)) throw Park.error('LOGIN_REQUIRED', LOGIN);
          return { loggedIn: true, configured: true, name: account.name || 'Pixiv' };
        } catch (e) {
          if (e.code !== 'LOGIN_REQUIRED') throw e;
          return { loggedIn: false, configured: true, name: account.name || '' };
        }
      },
    },
    defaultFeed: 'recommended',
    rankings: [{ key: 'ranking', label: '排行榜', category: 'other', metric: '站内热度', feed: 'ranking' }],
    feeds: [
      { key: 'recommended', label: '推荐', options: [contentOption, ratingOption] },
      { key: 'following', label: '关注新作', options: [followContentOption, ratingOption] },
      { key: 'following_novel', label: '关注小说', options: [ratingOption] },
      {
        key: 'ranking', label: '排行榜', options: [
          contentOption,
          ratingOption,
          {
            key: 'period', label: '周期', default: 'daily', values: [
              { value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' },
            ],
          },
        ],
      },
    ],
    searchHint: '输入关键词或标签，可筛选漫画、插画、小说与 R-18 内容',
    searchFilters: [
      contentOption,
      ratingOption,
      {
        key: 'match', label: '匹配方式', default: 's_tag', values: [
          { value: 's_tag', label: '标签部分匹配' },
          { value: 's_tag_full', label: '标签完全匹配' },
          { value: 's_tc', label: '标题与简介' },
        ],
      },
      {
        key: 'sort', label: '排序', default: 'date_d', values: [
          { value: 'date_d', label: '新到旧' }, { value: 'date', label: '旧到新' },
        ],
      },
    ],

    contentOf(options) {
      const selected = options && options.content;
      return choice(!selected || selected === '@setting' ? this.config.content : selected, ['manga', 'illust', 'novel'], 'manga');
    },

    async resolveLink(value) {
      const raw = String(value || '').trim();
      const novelMatch = /(?:pixiv\.net\/)?novel\/show\.php\?[^#]*?id=([1-9]\d{0,11})/i.exec(raw);
      if (novelMatch) return 'novel:' + novelMatch[1];
      const illustMatch = /(?:pixiv\.net\/)?(?:(?:[a-z]{2}\/)?artworks\/|(?:member_illust|i)\.php\?[^#]*?illust_id=|i\/|(?:[a-z]{2}\/)?artworks\?[^#]*?illust_id=)([1-9]\d{0,11})/i.exec(raw);
      if (illustMatch) return illustMatch[1];
      return parseWorkId(raw).id;
    },

    async requireLogin() {
      const cookies = await this.cookies.get(HOME + '/');
      if (!/^\d+_[A-Za-z0-9_-]+$/.test(cookies.PHPSESSID || '')) throw Park.error('LOGIN_REQUIRED', LOGIN);
      const extra = await this.request('/ajax/user/extra', { lang: 'zh' }, { auth: true });
      if (!extra || typeof extra.following !== 'number' || !Number.isFinite(extra.following)) throw Park.error('LOGIN_REQUIRED', LOGIN);
    },

    async searchSuggestions(keyword) {
      keyword = String(keyword || '').trim();
      if (!keyword) return [];
      const response = await this.http.get(HOME + '/rpc/cps.php', { params: { keyword, lang: 'zh' } });
      if (!response.ok) throw Park.error('HTTP', 'Pixiv 请求失败，请检查网络后重试', { status: response.status });
      let data;
      try { data = JSON.parse(response.body); } catch (_) { throw Park.error('PARSE', PARSE); }
      if (!Array.isArray(data?.candidates)) throw Park.error('PARSE', PARSE);
      return data.candidates.filter((c) => typeof c.tag_name === 'string').slice(0, 10)
        .map((c) => ({ keyword: c.tag_name, label: c.tag_name, subtitle: c.tag_translation || '' }));
    },

    async request(path, params = {}, { auth = false, headers = {} } = {}) {
      const response = await this.http.get(HOME + path, { params, headers });
      if (response.status === 401 || (auth && [400, 403].includes(response.status))) throw Park.error('LOGIN_REQUIRED', LOGIN);
      if (response.status === 404) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
      if (!response.ok) throw Park.error('HTTP', 'Pixiv 请求失败，请检查网络后重试', { status: response.status });
      let data;
      try { data = JSON.parse(response.body); } catch (_) { throw Park.error('PARSE', PARSE); }
      if (!data || typeof data !== 'object') throw Park.error('PARSE', PARSE);
      if (data.error) {
        if (auth || /login|ログイン|登录|登入|age|年齢|年龄|閲覧|浏览|权限/i.test(String(data.message || ''))) throw Park.error('LOGIN_REQUIRED', LOGIN);
        if (/not found|見つか|不存在|已删除|削除/i.test(String(data.message || ''))) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
        throw Park.error('PARSE', PARSE);
      }
      return path === '/ranking.php' ? data : data.body;
    },

    async feed(key, req = {}) {
      const page = pageNumber(req.page), options = req.options || {};
      const rating = choice(options.rating, ['all', 'r18'], 'all');

      // 1. 关注用户的新作品（following 默认合并插画·漫画·小说按时间混排；following_novel 直达关注小说）
      if (key === 'following' || key === 'following_novel') {
        await this.requireLogin();
        const followContent = key === 'following_novel'
          ? 'novel'
          : choice(options.content, ['all', 'illust_manga', 'illust', 'manga', 'novel'], 'all');

        const fetchFollowNovels = async () => {
          const data = await this.request(
            '/ajax/follow_latest/novel',
            { p: page, mode: rating, lang: 'zh' },
            { auth: true, headers: { Referer: HOME + '/novel/bookmark_new.php' } },
          );
          const rawList = thumbnailList(data?.thumbnails?.novel);
          const ordered = orderByIds(rawList, data?.page?.ids);
          const items = ordered.filter(isVisibleNovel).map(toNovelItem);
          return { items, hasNext: hasFollowNext(data, items.length) };
        };

        const fetchFollowIllusts = async (kind) => {
          const data = await this.request(
            '/ajax/follow_latest/illust',
            { p: page, mode: rating, lang: 'zh' },
            { auth: true, headers: { Referer: HOME + '/bookmark_new_illust.php' } },
          );
          const rawList = thumbnailList(data?.thumbnails?.illust);
          const ordered = orderByIds(rawList, data?.page?.ids);
          const items = ordered.filter((w) => isVisible(w, kind)).map((w) => toItem(w));
          return { items, hasNext: hasFollowNext(data, items.length) };
        };

        if (followContent === 'novel') {
          const res = await fetchFollowNovels();
          return { items: res.items, page, hasNext: res.hasNext };
        }
        if (followContent !== 'all') {
          const res = await fetchFollowIllusts(followContent);
          return { items: res.items, page, hasNext: res.hasNext };
        }

        // followContent === 'all': 并行拉取关注画师与关注小说作者的新作，按发布时间倒序混排
        let state = { illust: true, novel: true };
        if (req.cursor) {
          try {
            const parsed = JSON.parse(String(req.cursor));
            if (parsed && typeof parsed === 'object') {
              state = { illust: parsed.illust !== false, novel: parsed.novel !== false };
            }
          } catch (_) {}
        }
        const [illustRes, novelRes] = await Promise.allSettled([
          state.illust ? fetchFollowIllusts('illust_manga') : Promise.resolve({ items: [], hasNext: false }),
          state.novel ? fetchFollowNovels() : Promise.resolve({ items: [], hasNext: false }),
        ]);
        if (illustRes.status === 'rejected' && novelRes.status === 'rejected') {
          throw illustRes.reason;
        }
        if (illustRes.status === 'rejected' && illustRes.reason?.code === 'LOGIN_REQUIRED') {
          throw illustRes.reason;
        }
        if (novelRes.status === 'rejected' && novelRes.reason?.code === 'LOGIN_REQUIRED') {
          throw novelRes.reason;
        }
        const illustItems = illustRes.status === 'fulfilled' ? illustRes.value.items : [];
        const novelItems = novelRes.status === 'fulfilled' ? novelRes.value.items : [];
        const illustNext = illustRes.status === 'fulfilled' && illustRes.value.hasNext;
        const novelNext = novelRes.status === 'fulfilled' && novelRes.value.hasNext;
        const items = mergeTimelineItems(illustItems, novelItems);
        const hasNext = illustNext || novelNext;
        return {
          items,
          page,
          hasNext,
          cursor: hasNext ? JSON.stringify({ illust: illustNext, novel: novelNext }) : null,
        };
      }

      const content = this.contentOf(options);

      // 2. 推荐（插画 / 漫画 / 小说）
      if (key === 'recommended') {
        if (rating === 'r18') await this.requireLogin();
        let previous = [];
        let rkPage = 1;
        let topMangaUsed = false;
        if (req.cursor) {
          let parsedCursor;
          try { parsedCursor = JSON.parse(String(req.cursor)); } catch (_) { throw Park.error('CONFIG', PARSE); }
          if (Array.isArray(parsedCursor)) {
            previous = parsedCursor;
          } else if (parsedCursor && typeof parsedCursor === 'object' && Array.isArray(parsedCursor.seen)) {
            previous = parsedCursor.seen;
            if (parsedCursor.rkPage !== undefined) {
              const p = Number(parsedCursor.rkPage);
              if (!Number.isSafeInteger(p) || p < 1 || p > 20) throw Park.error('CONFIG', PARSE);
              rkPage = p;
            }
            topMangaUsed = parsedCursor.topMangaUsed === true;
          } else {
            throw Park.error('CONFIG', PARSE);
          }
          if (previous.length > 2048 || previous.some((id) => !/^[1-9]\d{0,11}$/.test(String(id)))) throw Park.error('CONFIG', PARSE);
        } else if (page > 1) throw Park.error('CONFIG', PARSE);
        const seen = new Set(previous.map(String)), items = [];
        let hasNext = true;

        if (content === 'novel') {
          let emptyBatches = 0;
          for (let batch = 0; batch < 3 && items.length < 20; batch++) {
            const data = await this.request('/ajax/novel/discovery', { mode: rating, limit: 60, lang: 'zh' }, { auth: rating === 'r18' });
            if (!data || !Array.isArray(data.novels)) throw Park.error('PARSE', PARSE);
            let added = 0;
            for (const work of data.novels) {
              const id = String(work?.id || '');
              if (!/^[1-9]\d{0,11}$/.test(id) || seen.has(id)) continue;
              seen.add(id);
              added++;
              if (isVisibleNovel(work)) items.push(toNovelItem(work));
            }
            if (!added) {
              emptyBatches++;
              if (emptyBatches >= 2) { hasNext = false; break; }
            } else {
              emptyBatches = 0;
            }
            if (seen.size >= 2048) { hasNext = false; break; }
          }
          return { items, page, hasNext, cursor: hasNext ? JSON.stringify([...seen]) : null };
        }

        const pushWork = (work, ranking = false) => {
          const id = String(work?.id || work?.illust_id || '');
          if (!/^[1-9]\d{0,11}$/.test(id) || seen.has(id)) return false;
          if (!isVisible(work, content)) return false;
          seen.add(id);
          items.push(toItem(work, ranking));
          return true;
        };

        // 漫画推荐：/ajax/illust/discovery 每次仅返回约 10 条且 80%~100% 为插画，直接筛选漫画会只剩 0~2 张卡。
        // 优先使用漫画首页 /ajax/top/manga（一次返回 100+ 漫画，已登录含个性化推荐，未登录含编辑精选与热门），
        // 再衔接 discovery 与漫画排行补足分页，确保首屏与翻页都能稳定吐出充足卡片。
        if (content === 'manga' && rating === 'all' && !topMangaUsed) {
          topMangaUsed = true;
          try {
            const top = await this.request(
              '/ajax/top/manga',
              { mode: 'all', lang: 'zh' },
              { headers: { Referer: HOME + '/manga' } },
            );
            const rawThumbs = thumbnailList(top?.thumbnails?.illust);
            if (rawThumbs.length) {
              const recIds = Array.isArray(top?.page?.recommend?.ids)
                ? top.page.recommend.ids
                : (Array.isArray(top?.page?.recommend) ? top.page.recommend : []);
              const editorIds = Array.isArray(top?.page?.editorRecommend)
                ? top.page.editorRecommend.map((r) => r && r.illustId).filter(Boolean)
                : [];
              const rankIds = Array.isArray(top?.page?.ranking?.items)
                ? top.page.ranking.items.map((r) => r && r.id).filter(Boolean)
                : [];
              const ordered = orderByIds(rawThumbs, [...recIds, ...editorIds, ...rankIds]);
              for (const work of ordered) {
                pushWork(work, false);
                if (items.length >= 24) break;
              }
            }
          } catch (_) {
            // 降级到 discovery + ranking 兜底，不阻断推荐流
          }
        }

        // 插画推荐（或漫画 R-18 / 后续翻页）：拉取 /ajax/illust/discovery
        const maxDiscoveryBatches = content === 'illust' ? 4 : 2;
        if (items.length < 20) {
          let emptyBatches = 0;
          for (let batch = 0; batch < maxDiscoveryBatches && items.length < 24; batch++) {
            const data = await this.request('/ajax/illust/discovery', { mode: rating, limit: 60, lang: 'zh' }, { auth: rating === 'r18' });
            if (!data || !Array.isArray(data.illusts)) throw Park.error('PARSE', PARSE);
            let addedAny = 0;
            for (const work of data.illusts) {
              const id = String(work?.id || '');
              if (!/^[1-9]\d{0,11}$/.test(id) || seen.has(id)) continue;
              if (isVisible(work, content)) {
                seen.add(id);
                items.push(toItem(work));
                addedAny++;
              }
            }
            if (!addedAny) {
              emptyBatches++;
              if (emptyBatches >= 2) break;
            } else {
              emptyBatches = 0;
            }
            if (seen.size >= 2048) { hasNext = false; break; }
          }
        }

        // 若 discovery 过滤后仍不足（典型场景：漫画筛选、R-18 漫画或未登录小推荐池），按页衔接站内对应分类排行榜补齐
        if (items.length < 18 && rkPage <= 10 && seen.size < 2048) {
          try {
            const rkMode = 'daily' + (rating === 'r18' ? '_r18' : '');
            const rkData = await this.request(
              '/ranking.php',
              { mode: rkMode, content: content === 'manga' ? 'manga' : 'illust', format: 'json', p: rkPage },
              { auth: rating === 'r18' },
            );
            if (rkData && Array.isArray(rkData.contents)) {
              for (const work of rkData.contents) {
                pushWork(work, false);
                if (items.length >= 24) break;
              }
              if (Number(rkData.next) > rkPage) {
                rkPage += 1;
              } else {
                rkPage = 11;
              }
            }
          } catch (e) {
            if (items.length === 0) throw e;
          }
        }

        if (items.length === 0 || seen.size >= 2048) hasNext = false;
        return {
          items,
          page,
          hasNext,
          cursor: hasNext ? JSON.stringify({ seen: [...seen].slice(-2048), rkPage, topMangaUsed }) : null,
        };
      }

      // 3. 排行榜（插画 / 漫画 / 小说）
      if (key !== 'ranking') throw Park.error('CONFIG', 'Pixiv 筛选参数无效');
      if (rating === 'r18') await this.requireLogin();
      const period = choice(options.period, ['daily', 'weekly'], 'daily');

      if (content === 'novel') {
        const mode = period + (rating === 'r18' ? '_r18' : '');
        const data = await this.request(
          '/ajax/ranking/novel',
          { mode, p: page, lang: 'zh' },
          { auth: rating === 'r18', headers: { Referer: HOME + '/novel/ranking.php' } },
        );
        const display = data && data.display_a;
        const list = display && Array.isArray(display.rank_a) ? display.rank_a : null;
        if (!list) throw Park.error('PARSE', PARSE);
        const items = list.filter(isVisibleNovel).map(toNovelItem);
        const hasNext = Boolean(display.next) && Number(display.next) > page;
        return { items, page, hasNext };
      }

      const params = { mode: period + (rating === 'r18' ? '_r18' : ''), content: content === 'manga' ? 'manga' : 'illust', format: 'json', p: page };
      if (req.cursor) {
        const cursor = /^(\d{8}):([1-9]\d*)$/.exec(String(req.cursor));
        if (!cursor || Number(cursor[2]) !== page) throw Park.error('CONFIG', 'Pixiv 筛选参数无效');
        params.date = cursor[1];
      }
      const data = await this.request('/ranking.php', params, { auth: rating === 'r18' });
      if (!data || !Array.isArray(data.contents)) throw Park.error('PARSE', PARSE);
      const items = data.contents.filter((w) => isVisible(w, content)).map((w) => toItem(w, true));
      const hasNext = Number(data.next) > page;
      const date = String(data.date || '');
      if (!/^\d{8}$/.test(date)) throw Park.error('PARSE', PARSE);
      return { items, page, hasNext, cursor: hasNext ? date + ':' + (page + 1) : null };
    },

    async search(req = {}) {
      const page = pageNumber(req.page), filters = req.filters || {};
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page, hasNext: false };
      const content = this.contentOf(filters), rating = choice(filters.rating, ['all', 'r18'], 'all');
      if (rating === 'r18') await this.requireLogin();
      const order = choice(filters.sort, ['date_d', 'date'], 'date_d');
      const sMode = choice(filters.match, ['s_tag', 's_tag_full', 's_tc'], 's_tag');

      if (content === 'novel') {
        const params = { word: keyword, order, mode: rating, p: page, s_mode: sMode, lang: 'zh' };
        const data = await this.request(
          '/ajax/search/novels/' + encodeURIComponent(keyword),
          params,
          { auth: rating === 'r18', headers: { Referer: HOME + '/novel/' } },
        );
        const list = data && data.novel;
        if (!list || !Array.isArray(list.data) || !Number.isSafeInteger(Number(list.lastPage)) || Number(list.lastPage) < 0) throw Park.error('PARSE', PARSE);
        return {
          items: list.data.filter(isVisibleNovel).map(toNovelItem),
          page,
          total: Number(list.total) || 0,
          totalPages: Number(list.lastPage),
          hasNext: page < Number(list.lastPage),
        };
      }

      const params = { word: keyword, order, mode: rating, p: page, s_mode: sMode, type: content, lang: 'zh' };
      const data = await this.request('/ajax/search/' + (content === 'manga' ? 'manga' : 'illustrations') + '/' + encodeURIComponent(keyword), params, { auth: rating === 'r18' });
      const list = data && data[content === 'manga' ? 'manga' : 'illust'];
      if (!list || !Array.isArray(list.data) || !Number.isSafeInteger(Number(list.lastPage)) || Number(list.lastPage) < 0) throw Park.error('PARSE', PARSE);
      return {
        items: list.data.filter((w) => isVisible(w, content)).map((w) => toItem(w)),
        page,
        total: Number(list.total) || 0,
        totalPages: Number(list.lastPage),
        hasNext: page < Number(list.lastPage),
      };
    },

    async artwork(id) {
      const key = idValue(id);
      const data = await this.request('/ajax/illust/' + key, { lang: 'zh' });
      if (!data || String(data.id) !== key) throw Park.error('PARSE', PARSE);
      if (![0, 1].includes(Number(data.illustType))) throw Park.error('UNSUPPORTED', 'Pixiv 动图暂不支持，请在站点查看');
      if (data.isMasked || !data.urls || !data.urls.original) throw Park.error('LOGIN_REQUIRED', LOGIN);
      if (data.isLoginOnly || Number(data.xRestrict) > 0) await this.requireLogin();
      return data;
    },

    async novel(numId) {
      const key = idValue(numId);
      const data = await this.request('/ajax/novel/' + key, { lang: 'zh' }, { headers: { Referer: HOME + '/novel/show.php?id=' + key } });
      if (!data || String(data.id) !== key) throw Park.error('PARSE', PARSE);
      if (data.isMasked || data.content === undefined || data.content === null) throw Park.error('LOGIN_REQUIRED', LOGIN);
      if (data.isLoginOnly || Number(data.xRestrict) > 0) await this.requireLogin();
      return data;
    },

    async related(id, req = {}) {
      const parsed = parseWorkId(id);
      const page = pageNumber(req.page);
      if (parsed.kind === 'novel') {
        let data, remaining;
        if (page === 1) {
          data = await this.request('/ajax/novel/' + parsed.numId + '/recommend/init', { limit: 18, lang: 'zh' });
          if (!data || !Array.isArray(data.nextIds)) throw Park.error('PARSE', PARSE);
          remaining = [...new Set(data.nextIds.map(idValue))];
        } else {
          try { remaining = JSON.parse(String(req.cursor)); } catch (_) { throw Park.error('CONFIG', PARSE); }
          if (!Array.isArray(remaining) || !remaining.length || remaining.length > 10000) throw Park.error('CONFIG', PARSE);
          remaining = remaining.map(idValue);
          const ids = remaining.slice(0, 18);
          data = await this.request('/ajax/novel/recommend/novels?' + ids.map((v) => 'novelIds%5B%5D=' + v).join('&'), { lang: 'zh' });
          remaining = remaining.slice(ids.length);
        }
        if (!data || !Array.isArray(data.novels)) throw Park.error('PARSE', PARSE);
        const works = data.novels.filter((w) => isVisibleNovel(w) && String(w.id) !== parsed.numId);
        const seen = new Set([parsed.numId, ...works.map((w) => String(w.id))]);
        remaining = remaining.filter((v) => !seen.has(v));
        return { items: works.map(toNovelItem), page, hasNext: remaining.length > 0, cursor: remaining.length ? JSON.stringify(remaining) : null };
      }

      const numId = parsed.numId;
      let data, remaining;
      if (page === 1) {
        data = await this.request('/ajax/illust/' + numId + '/recommend/init', { limit: 18, lang: 'zh' });
        if (!data || !Array.isArray(data.nextIds)) throw Park.error('PARSE', PARSE);
        remaining = [...new Set(data.nextIds.map(idValue))];
      } else {
        try { remaining = JSON.parse(String(req.cursor)); } catch (_) { throw Park.error('CONFIG', PARSE); }
        if (!Array.isArray(remaining) || !remaining.length || remaining.length > 10000) throw Park.error('CONFIG', PARSE);
        remaining = remaining.map(idValue);
        const ids = remaining.slice(0, 18);
        data = await this.request('/ajax/illust/recommend/illusts?' + ids.map((value) => 'illust_ids%5B%5D=' + value).join('&'), { lang: 'zh' });
        remaining = remaining.slice(ids.length);
      }
      if (!data || !Array.isArray(data.illusts)) throw Park.error('PARSE', PARSE);
      const works = data.illusts.filter((w) => [0, 1].includes(workType(w)) && !w.isMasked && String(w.id) !== numId);
      const seen = new Set([numId, ...works.map((w) => String(w.id))]);
      remaining = remaining.filter((value) => !seen.has(value));
      return { items: works.map((w) => toItem(w)), page, hasNext: remaining.length > 0, cursor: remaining.length ? JSON.stringify(remaining) : null };
    },

    async interaction(id, req = {}) {
      const parsed = parseWorkId(id);
      await this.requireLogin();
      const isNovel = parsed.kind === 'novel';
      let data = isNovel ? await this.novel(parsed.numId) : await this.artwork(parsed.numId);
      if (req.value !== undefined) {
        if (!['like', 'favorite'].includes(req.type) || typeof req.value !== 'boolean') throw Park.error('CONFIG', '原站互动数据无效');
        if (req.type === 'like' && !req.value) throw Park.error('UNSUPPORTED', '原站不支持取消点赞');
        const current = req.type === 'like' ? data.likeData === true : !!data.bookmarkData;
        if (current !== req.value) {
          const pagePath = isNovel ? '/novel/show.php?id=' + parsed.numId : '/artworks/' + parsed.numId;
          const page = await this.http.get(HOME + pagePath);
          if (!page.ok) throw Park.error('LOGIN_REQUIRED', LOGIN);
          const node = Park.html.parse(page.body).querySelector('meta[name="global-data"], meta[id="meta-global-data"]');
          let token;
          try { token = JSON.parse(node && node.getAttribute('content')).token; } catch (_) {}
          if (typeof token !== 'string' || !token) throw Park.error('LOGIN_REQUIRED', LOGIN);
          const baseAjax = isNovel ? '/ajax/novels/' : '/ajax/illusts/';
          const path = req.type === 'like' ? baseAjax + 'like' : req.value ? baseAjax + 'bookmarks/add' : baseAjax + 'bookmarks/delete';
          const json = isNovel
            ? (req.type === 'like' ? { novel_id: parsed.numId } : req.value ? { novel_id: parsed.numId, restrict: 0, comment: '', tags: [] } : { del: 1, book_id: String(data.bookmarkData.id) })
            : (req.type === 'like' ? { illust_id: parsed.numId } : req.value ? { illust_id: parsed.numId, restrict: 0, comment: '', tags: [] } : { bookmarkIds: [String(data.bookmarkData.id)] });
          const res = await this.http.post(HOME + path, { json, headers: { 'x-csrf-token': token, Referer: HOME + pagePath } });
          if ([401, 403].includes(res.status)) throw Park.error('LOGIN_REQUIRED', LOGIN);
          let result; try { result = res.json(); } catch (_) { throw Park.error('PARSE', PARSE); }
          if (!res.ok || result.error) throw Park.error('AUTH', '原站操作未成功，请重试');
          data = isNovel ? await this.novel(parsed.numId) : await this.artwork(parsed.numId);
          if ((req.type === 'like' ? data.likeData === true : !!data.bookmarkData) !== req.value) throw Park.error('AUTH', '原站操作未成功，请重试');
        }
      }
      if (typeof data.likeData !== 'boolean') throw Park.error('PARSE', '原站互动数据无效');
      return [{ type: 'like', value: data.likeData, canUnset: false }, { type: 'favorite', value: !!data.bookmarkData }];
    },

    async comments(value, req = {}) {
      const parsed = parseWorkId(value), page = pageNumber(req.page);
      const parentId = req.parentId ? idValue(req.parentId) : null;
      const isNovel = parsed.kind === 'novel';
      const path = (isNovel ? '/ajax/novels/comments/' : '/ajax/illusts/comments/') + (parentId ? 'replies' : 'roots');
      const params = parentId
        ? { comment_id: parentId, page }
        : (isNovel ? { novel_id: parsed.numId, offset: (page - 1) * 10, limit: 10 } : { illust_id: parsed.numId, offset: (page - 1) * 10, limit: 10 });
      const data = await this.request(path, params);
      if (!Array.isArray(data.comments) || typeof data.hasNext !== 'boolean') throw Park.error('PARSE', '评论数据无效');
      const items = data.comments.map((c) => {
        if (!c.id) throw Park.error('PARSE', '评论数据无效');
        const body = Park.comments.text(c.comment || '');
        if (c.stampId) {
          const stamp = c.stampLink || (/^\d+$/.test(String(c.stampId)) ? 'https://s.pximg.net/common/images/stamp/generated-stamps/' + c.stampId + '_s.jpg' : '');
          if (stamp) body.push(...Park.comments.html('<img src="' + String(stamp).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '">', HOME));
        }
        return {
          id: String(c.id),
          author: {
            name: String(c.userName || ''),
            avatar: c.img,
            url: /^\d+$/.test(String(c.userId)) ? HOME + '/users/' + c.userId : undefined,
          },
          body,
          date: c.commentDate,
          parentId: parentId || c.commentParentId || undefined,
          replyCount: c.hasReplies ? 1 : 0,
          repliesAvailable: !!c.hasReplies,
        };
      }).filter((c) => c.body.length);
      return { items, hasNext: data.hasNext };
    },

    async detail(id) {
      const parsed = parseWorkId(id);
      if (parsed.kind === 'novel') {
        const data = await this.novel(parsed.numId);
        const tags = (data.tags && data.tags.tags || []).map((t) => ({
          name: String(t.tag),
          keyword: String(t.tag),
          filters: { content: 'novel', match: 's_tag_full' },
        }));
        const rawDesc = Park.html.strip(String(data.description || '').replace(/<br\s*\/?\s*>/gi, '\n')).trim();
        const seriesTitle = data.seriesNavData && data.seriesNavData.title ? '系列：' + String(data.seriesNavData.title) : '';
        const description = [seriesTitle, rawDesc].filter(Boolean).join('\n\n');
        const langRaw = String(data.language || '').toLowerCase();
        return {
          id: parsed.id,
          title: String(data.title || ''),
          cover: imageUrl(data.coverUrl, true),
          coverAspect: 0.72,
          url: HOME + '/novel/show.php?id=' + parsed.numId,
          authors: [String(data.userName || '')].filter(Boolean),
          description,
          category: '小说',
          mediaKind: 'novel',
          language: langRaw.startsWith('zh') ? 'zh' : (langRaw || 'ja'),
          likes: Number(data.bookmarkCount) || 0,
          views: Number(data.viewCount) || 0,
          uploaded: data.uploadDate || data.createDate || '',
          badge: ratingBadge(data),
          relatedSections: [{
            title: '作者其他作品',
            items: Object.values(data.userNovels || {})
              .filter((w) => isVisibleNovel(w) && String(w.id) !== parsed.numId)
              .map(toNovelItem),
          }],
          tags: [{ namespace: 'tag', label: '标签', tags }],
          chapters: null,
        };
      }

      const data = await this.artwork(parsed.numId);
      const tags = (data.tags && data.tags.tags || []).map((t) => ({ name: String(t.tag), keyword: String(t.tag), filters: { match: 's_tag_full' } }));
      return {
        id: String(data.id),
        title: String(data.title || data.illustTitle || ''),
        cover: imageUrl(data.urls.small || data.urls.regular || data.urls.original),
        coverAspect: Number(data.width) && Number(data.height) ? Number(data.width) / Number(data.height) : null,
        url: HOME + '/artworks/' + data.id,
        authors: [String(data.userName || '')].filter(Boolean),
        description: Park.html.strip(String(data.description || data.illustComment || '').replace(/<br\s*\/?\s*>/gi, '\n')),
        category: Number(data.illustType) === 1 ? '漫画' : '插画',
        mediaKind: 'comic',
        pages: Number(data.pageCount) || 0,
        likes: Number(data.bookmarkCount) || 0,
        views: Number(data.viewCount) || 0,
        uploaded: data.uploadDate || data.createDate || '',
        badge: ratingBadge(data),
        relatedSections: [{
          title: '作者其他作品',
          items: Object.values(data.userIllusts || {})
            .filter((w) => w && [0, 1].includes(workType(w)) && !w.isMasked && String(w.id) !== String(data.id))
            .map((w) => toItem(w)),
        }],
        tags: [{ namespace: 'tag', label: '标签', tags }],
        chapters: null,
      };
    },

    subscription: {
      async media(scope, options = {}) {
        let state = {};
        if (options.cursor) { try { state = JSON.parse(options.cursor); } catch (_) { throw Park.error('CONFIG', 'Pixiv 筛选参数无效'); } }
        const result = scope.search
          ? await this.search({ ...scope.search, page: options.page, cursor: state.token })
          : await this.feed(scope.feed, { page: options.page, cursor: state.token, options: scope.options });
        const illustItems = result.items.filter((item) => !String(item.id).startsWith('novel:'));
        const items = await Park.utils.mapLimit(illustItems, 3, async (item) => {
          const data = await this.artwork(item.id);
          const images = await this.request('/ajax/illust/' + idValue(item.id) + '/pages', { lang: 'zh' });
          if (!Array.isArray(images) || images.length !== Number(data.pageCount)) throw Park.error('PARSE', PARSE);
          return {
            ...item,
            presentation: 'work',
            date: data.uploadDate || data.createDate || '',
            media: images.map((p, i) => ({ id: String(i), type: 'image', url: imageUrl(p.urls?.original), preview: imageUrl(p.urls?.small || p.urls?.regular || p.urls?.original) })),
          };
        });
        const hasNext = result.hasNext;
        return { ...result, items, hasNext, cursor: hasNext ? JSON.stringify({ page: Number(options.page) || 1, token: result.cursor }) : null };
      },
    },

    async chapter(id) {
      const parsed = parseWorkId(id);
      if (parsed.kind === 'novel') throw Park.error('UNSUPPORTED', '小说请使用文本阅读器打开');
      const data = await this.artwork(parsed.numId);
      const images = await this.request('/ajax/illust/' + parsed.numId + '/pages', { lang: 'zh' });
      if (!Array.isArray(images) || !images.length || images.length !== Number(data.pageCount)) throw Park.error('PARSE', PARSE);
      return { pages: images.map((p) => ({ url: imageUrl(p.urls && p.urls.original), width: Number(p.width) || 0, height: Number(p.height) || 0 })) };
    },

    async textChapter(id) {
      const parsed = parseWorkId(id);
      if (parsed.kind !== 'novel') throw Park.error('UNSUPPORTED', '此作品不是小说');
      const data = await this.novel(parsed.numId);
      return {
        title: String(data.title || ''),
        paragraphs: formatNovelParagraphs(data.content),
      };
    },
  });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {"dimensions":[{"key":"search","label":"搜索关键词","hint":"输入作品、作者或话题关键词"},{"key":"filter","label":"标签或作者筛选","hint":"从详情页标签菜单添加"}]});
