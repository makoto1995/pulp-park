/* XXTHOTS：OnlyFans 热门视频站（KVS），支持最多观看、好评、最新、分类、搜索与 MP4 播放。 */
(function () {
  'use strict';

  const ORIGIN = 'https://xxthots.com';
  const VIDEO_PATH_RE = /^\/video\/([1-9]\d{0,9})\/([a-z0-9-]+)\/?$/i;

  const PERIOD_FILTER = {
    key: 'period',
    label: '周期',
    type: 'select',
    default: 'all',
    values: [
      { value: 'all', label: '全部' },
      { value: 'today', label: '今日' },
      { value: 'week', label: '本周' },
      { value: 'month', label: '本月' },
    ],
  };

  const SORT_FILTER = {
    key: 'sort',
    label: '排序',
    type: 'select',
    default: 'post_date',
    values: [
      { value: 'post_date', label: '最新' },
      { value: 'video_viewed', label: '最多观看' },
      { value: 'rating', label: '评分' },
      { value: 'duration', label: '时长' },
    ],
  };

  const CATEGORY_OPTION = {
    key: 'category',
    label: '分类',
    type: 'select',
    default: '',
    dynamic: true,
    values: [],
  };

  let catCache = null;

  function cleanText(node) {
    return node ? Park.html.unescape(Park.html.text(node)).replace(/\s+/g, ' ').trim() : '';
  }

  function publicUrl(raw) {
    const val = String(raw || '').trim();
    if (!val || /^data:/i.test(val)) return '';
    try {
      const u = new URL(val, ORIGIN);
      return Park.url.parse(u.href, ORIGIN, [u.hostname]) ? u.href : '';
    } catch (_) {
      return '';
    }
  }

  function validVideoId(raw) {
    const id = String(raw || '').trim();
    if (!/^[1-9]\d{0,9}\/[a-z0-9-]+$/i.test(id)) {
      throw Park.error('NOT_FOUND', '视频不存在');
    }
    return id;
  }

  function parseCard(a) {
    if (!a) return null;
    let url;
    try {
      url = new URL(a.getAttribute('href') || '', ORIGIN);
    } catch (_) {
      return null;
    }
    if (url.origin !== ORIGIN) return null;
    const m = VIDEO_PATH_RE.exec(url.pathname);
    if (!m) return null;
    const id = `${m[1]}/${m[2]}`;
    const img = a.querySelector('img');
    const rawCover =
      img?.getAttribute('data-original') ||
      img?.getAttribute('data-webp') ||
      img?.getAttribute('data-src') ||
      img?.getAttribute('src') ||
      '';
    const card = a.closest('.item, .thumb') || a.parentElement;
    const title = Park.html
      .unescape(
        String(
          a.getAttribute('title') ||
            cleanText(a.querySelector('.title, strong.title')) ||
            cleanText(card?.querySelector('.title')) ||
            img?.getAttribute('alt') ||
            ''
        )
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (!title) return null;
    const duration = cleanText(a.querySelector('.duration') || card?.querySelector('.duration'));
    return {
      id,
      title,
      cover: publicUrl(rawCover),
      coverAspect: 16 / 9,
      subtitle: duration,
      url: url.href,
      language: 'en',
      mediaKind: 'video',
    };
  }

  function parseCards(doc, blockId) {
    const root =
      (blockId && (doc.querySelector(`#${blockId}_items`) || doc.querySelector(`#${blockId}`))) ||
      doc.querySelector('.thumbs[id*="_items"]') ||
      doc.querySelector('.list-videos') ||
      doc;
    const items = [];
    const seen = new Set();
    for (const a of root.querySelectorAll('a[href*="/video/"]')) {
      const card = parseCard(a);
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      items.push(card);
    }
    return items;
  }

  function parseHasNext(doc, page, blockId) {
    const scope = (blockId && doc.querySelector(`#${blockId}_pagination`)) || doc;
    if (scope.querySelector('li.next a, .next a[href], a.next[href]')) return true;
    const nextPage = page + 1;
    for (const a of scope.querySelectorAll('a[data-parameters], .pagination a[href]')) {
      const params = a.getAttribute('data-parameters') || '';
      const m = /(?:^|;)from(?:_videos(?:\+from_albums)?)?:(\d+)/.exec(params);
      if (m && Number(m[1]) > page) return true;
      const num = Number(cleanText(a));
      if (Number.isInteger(num) && num === nextPage) return true;
    }
    return false;
  }

  function extractFlashvar(html, key) {
    const re = new RegExp(`\\b${key}\\s*:\\s*'([^']*)'`);
    const m = re.exec(html);
    return m ? m[1].trim() : '';
  }

  function extractMediaStreams(html) {
    const slots = [
      { urlKey: 'video_url', textKey: 'video_url_text', redirectKey: 'video_url_redirect' },
      { urlKey: 'video_alt_url', textKey: 'video_alt_url_text', redirectKey: 'video_alt_url_redirect' },
      { urlKey: 'video_alt_url2', textKey: 'video_alt_url2_text', redirectKey: 'video_alt_url2_redirect' },
    ];
    const streams = [];
    const seen = new Set();
    for (const slot of slots) {
      if (extractFlashvar(html, slot.redirectKey) === '1') continue;
      const rawUrl = extractFlashvar(html, slot.urlKey);
      if (!rawUrl || /^function\/0\//i.test(rawUrl)) continue;
      const safe = publicUrl(rawUrl);
      if (!safe || seen.has(safe)) continue;
      let pathname = '';
      try {
        pathname = new URL(safe).pathname;
      } catch (_) {
        continue;
      }
      if (!/\/get_file\/.+\.mp4\/?$/i.test(pathname)) continue;
      seen.add(safe);
      const labelRaw = extractFlashvar(html, slot.textKey);
      const qMatch = /(\d{3,4})p/i.exec(labelRaw) || /_(\d{3,4})p\.mp4/i.exec(pathname);
      const quality = qMatch ? Number(qMatch[1]) : 720;
      streams.push({
        url: safe,
        format: 'mp4',
        label: labelRaw || (qMatch ? `${qMatch[1]}p` : '原画'),
        quality,
        headers: { Referer: `${ORIGIN}/` },
      });
    }
    streams.sort((a, b) => b.quality - a.quality);
    if (streams.length) streams[0].preferred = true;
    return streams.map(({ quality: _q, ...rest }) => rest);
  }

  Park.register({
    i18n: {
      'zh-Hant': {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'OnlyFans 熱門影片站，支援熱門、好評、最新、分類、搜尋與 MP4 播放',
        '最多观看': '最多觀看',
        '好评': '好評',
        '最新': '最新',
        '分类': '分類',
        '周期': '週期',
        '排序': '排序',
        '全部': '全部',
        '今日': '今日',
        '本周': '本週',
        '本月': '本月',
        '评分': '評分',
        '时长': '時長',
        '搜索创作者、标题或粘贴视频链接': '搜尋創作者、標題或貼上影片連結',
        '视频不存在': '影片不存在',
        '视频暂不可用': '影片暫不可用',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS 傳回 HTTP {status}',
      },
      ja: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'OnlyFans 人気動画サイト。人気、高評価、新着、カテゴリ、検索、MP4 再生に対応',
        '最多观看': '人気',
        '好评': '高評価',
        '最新': '新着',
        '分类': 'カテゴリ',
        '周期': '期間',
        '排序': '並び替え',
        '全部': 'すべて',
        '今日': '今日',
        '本周': '今週',
        '本月': '今月',
        '评分': '評価',
        '时长': '再生時間',
        '搜索创作者、标题或粘贴视频链接': 'クリエイター・タイトルで検索、またはURLを貼り付け',
        '视频不存在': '動画が見つかりません',
        '视频暂不可用': '動画は現在利用できません',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS が HTTP {status} を返しました',
      },
      ko: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'OnlyFans 인기 영상 사이트. 인기, 평점순, 최신, 카테고리, 검색 및 MP4 재생 지원',
        '最多观看': '인기',
        '好评': '평점순',
        '最新': '최신',
        '分类': '카테고리',
        '周期': '기간',
        '排序': '정렬',
        '全部': '전체',
        '今日': '오늘',
        '本周': '이번 주',
        '本月': '이번 달',
        '评分': '평점',
        '时长': '길이',
        '搜索创作者、标题或粘贴视频链接': '크리에이터, 제목 검색 또는 링크 붙여넣기',
        '视频不存在': '동영상을 찾을 수 없습니다',
        '视频暂不可用': '현재 동영상을 재생할 수 없습니다',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS가 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'OnlyFans popular videos with most viewed, top rated, latest, categories, search, and MP4 playback',
        '最多观看': 'Most Viewed',
        '好评': 'Top Rated',
        '最新': 'Latest',
        '分类': 'Categories',
        '周期': 'Period',
        '排序': 'Sort',
        '全部': 'All Time',
        '今日': 'Today',
        '本周': 'This Week',
        '本月': 'This Month',
        '评分': 'Rating',
        '时长': 'Duration',
        '搜索创作者、标题或粘贴视频链接': 'Search creators, titles, or paste a video URL',
        '视频不存在': 'Video not found',
        '视频暂不可用': 'Video is currently unavailable',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS returned HTTP {status}',
      },
      es: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'Videos populares de OnlyFans con más vistos, mejor valorados, recientes, categorías, búsqueda y MP4',
        '最多观看': 'Más vistos',
        '好评': 'Mejor valorados',
        '最新': 'Recientes',
        '分类': 'Categorías',
        '周期': 'Periodo',
        '排序': 'Ordenar',
        '全部': 'Todo',
        '今日': 'Hoy',
        '本周': 'Esta semana',
        '本月': 'Este mes',
        '评分': 'Valoración',
        '时长': 'Duración',
        '搜索创作者、标题或粘贴视频链接': 'Buscar creadores, títulos o pegar enlace',
        '视频不存在': 'Video no encontrado',
        '视频暂不可用': 'Video no disponible actualmente',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS devolvió HTTP {status}',
      },
      ru: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'Популярные видео OnlyFans: просмотры, рейтинг, новинки, категории, поиск и MP4',
        '最多观看': 'Популярные',
        '好评': 'По рейтингу',
        '最新': 'Новые',
        '分类': 'Категории',
        '周期': 'Период',
        '排序': 'Сортировка',
        '全部': 'За всё время',
        '今日': 'Сегодня',
        '本周': 'За неделю',
        '本月': 'За месяц',
        '评分': 'Рейтинг',
        '时长': 'Длительность',
        '搜索创作者、标题或粘贴视频链接': 'Поиск по авторам, названию или ссылке',
        '视频不存在': 'Видео не найдено',
        '视频暂不可用': 'Видео временно недоступно',
        'XXTHOTS 返回 HTTP {status}': 'XXTHOTS вернул HTTP {status}',
      },
      ar: {
        'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放': 'فيديوهات OnlyFans الرائجة مع الأكثر مشاهدة والأعلى تقييمًا والأحدث والفئات والبحث وتشغيل MP4',
        '最多观看': 'الأكثر مشاهدة',
        '好评': 'الأعلى تقييمًا',
        '最新': 'الأحدث',
        '分类': 'الفئات',
        '周期': 'الفترة',
        '排序': 'الترتيب',
        '全部': 'الكل',
        '今日': 'اليوم',
        '本周': 'هذا الأسبوع',
        '本月': 'هذا الشهر',
        '评分': 'التقييم',
        '时长': 'المدة',
        '搜索创作者、标题或粘贴视频链接': 'ابحث عن المبدعين أو العناوين أو الصق رابط الفيديو',
        '视频不存在': 'الفيديو غير موجود',
        '视频暂不可用': 'الفيديو غير متاح حاليًا',
        'XXTHOTS 返回 HTTP {status}': 'أعاد XXTHOTS رمز HTTP {status}',
      },
    },

    key: 'xxthots',
    name: 'XXTHOTS',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#E6007A',
    homepage: ORIGIN,
    domains: ['xxthots.com'],
    description: 'OnlyFans 热门视频站，支持热门、好评、最新、分类、搜索与 MP4 播放',
    network: {
      mode: 'auto',
      origin: ORIGIN,
      vpnHint: true,
    },
    imageHeaders: { Referer: `${ORIGIN}/` },
    media: {
      mode: 'native',
      scope: 'session',
      origin: ORIGIN,
    },
    idPattern: '^[1-9]\\d{0,9}/[a-z0-9-]+$',
    linkPatterns: ['xxthots\\.com/video/(([1-9]\\d{0,9})/[a-z0-9-]+)/?'],
    searchPlaceholder: '搜索创作者、标题或粘贴视频链接',
    defaultFeed: 'popular',
    feeds: [
      { key: 'popular', label: '最多观看', options: [PERIOD_FILTER] },
      { key: 'rating', label: '好评', options: [PERIOD_FILTER] },
      { key: 'latest', label: '最新' },
      { key: 'categories', label: '分类', options: [CATEGORY_OPTION, SORT_FILTER] },
    ],

    async getHtml(path) {
      const url = new URL(path, ORIGIN).href;
      const res = await this.http.get(url, {
        headers: {
          Referer: `${ORIGIN}/`,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      if (res.status === 404) throw Park.error('NOT_FOUND', '视频不存在');
      if (res.status < 200 || res.status >= 300) {
        throw Park.error('HTTP', 'XXTHOTS 返回 HTTP {status}', { params: { status: res.status } });
      }
      return { url, html: res.body, doc: Park.html.parse(res.body) };
    },

    async loadCategories() {
      if (catCache && Date.now() - catCache.time < 300000) return catCache.rows;
      const { doc } = await this.getHtml('/categories/');
      const map = new Map();
      for (const a of doc.querySelectorAll('a[href*="/categories/"]')) {
        let u;
        try {
          u = new URL(a.getAttribute('href') || '', ORIGIN);
        } catch (_) {
          continue;
        }
        if (u.origin !== ORIGIN) continue;
        const m = /^\/categories\/([a-z0-9-]+)\/?$/i.exec(u.pathname);
        if (!m || map.has(m[1])) continue;
        const label = Park.html
          .unescape(String(a.getAttribute('title') || cleanText(a.querySelector('.title')) || cleanText(a) || m[1]))
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        if (label) map.set(m[1], { value: m[1], label });
      }
      const rows = [...map.values()];
      if (!rows.length) throw Park.error('PARSE', '站点返回了无效结果');
      catCache = { time: Date.now(), rows };
      return rows;
    },

    async filterOptions(req = {}) {
      if (req.scope === 'feed' && req.feed === 'categories' && req.filter === 'category') {
        return this.loadCategories();
      }
      return [];
    },

    async listKvs(basePath, block, page, sortBy) {
      const from = String(page).padStart(2, '0');
      const plain = page === 1 && ['post_date', 'video_viewed', 'rating'].includes(sortBy) && !basePath.startsWith('/categories/');
      const path = plain
        ? basePath
        : `${basePath}?${new URLSearchParams({
            mode: 'async',
            function: 'get_block',
            block_id: block,
            sort_by: sortBy,
            from,
          }).toString()}`;
      const { doc } = await this.getHtml(path);
      const items = parseCards(doc, block);
      return { items, page, hasNext: parseHasNext(doc, page, block) };
    },

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const options = req.options || {};

      if (key === 'popular' || key === 'rating') {
        const span = String(options.period || 'all');
        if (!PERIOD_FILTER.values.some((v) => v.value === span)) {
          throw Park.error('CONFIG', '筛选参数无效');
        }
        const sortBy = (key === 'popular' ? 'video_viewed' : 'rating') + (span === 'all' ? '' : `_${span}`);
        const basePath = key === 'popular' ? '/most-popular/' : '/top-rated/';
        return this.listKvs(basePath, 'list_videos_common_videos_list', page, sortBy);
      }

      if (key === 'latest') {
        return this.listKvs('/latest-updates/', 'list_videos_latest_videos_list', page, 'post_date');
      }

      if (key === 'categories') {
        const cats = await this.loadCategories();
        const slug = String(options.category || cats[0]?.value || '');
        if (!/^[a-z0-9-]+$/i.test(slug)) throw Park.error('CONFIG', '筛选参数无效');
        const sortBy = String(options.sort || 'post_date');
        if (!SORT_FILTER.values.some((v) => v.value === sortBy)) {
          throw Park.error('CONFIG', '筛选参数无效');
        }
        return this.listKvs(`/categories/${slug}/`, 'list_videos_common_videos_list', page, sortBy);
      }

      throw Park.error('CONFIG', '未知列表');
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim().slice(0, 80);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const encoded = encodeURIComponent(keyword).replace(/%20/g, '+');
      const block = 'list_videos_videos_list_search_result';
      const path =
        page === 1
          ? `/search/${encoded}/`
          : `/search/${encoded}/?${new URLSearchParams({
              mode: 'async',
              function: 'get_block',
              block_id: block,
              q: keyword,
              category_ids: '',
              sort_by: 'post_date',
              from_videos: String(page),
              from_albums: String(page),
            }).toString()}`;
      const { doc } = await this.getHtml(path);
      const items = parseCards(doc, block);
      return { items, page, hasNext: parseHasNext(doc, page, block) };
    },

    async detail(rawId) {
      const id = validVideoId(rawId);
      const { url, html, doc } = await this.getHtml(`/video/${id}/`);
      const title = cleanText(doc.querySelector('h1'));
      if (!title) throw Park.error('NOT_FOUND', '视频不存在');

      const poster =
        doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
        extractFlashvar(html, 'preview_url');
      const modelsRaw = extractFlashvar(html, 'video_models');
      const authors = modelsRaw
        ? [...new Set(modelsRaw.split(',').map((s) => s.trim()).filter(Boolean))]
        : [];
      const cat = extractFlashvar(html, 'video_categories').split(',')[0]?.trim() || '';
      const rawTags = extractFlashvar(html, 'video_tags');
      const tags = [];
      const seen = new Set();
      if (rawTags) {
        for (const piece of rawTags.split(',')) {
          const name = piece.trim();
          if (!name || seen.has(name.toLowerCase())) continue;
          seen.add(name.toLowerCase());
          tags.push({ name, keyword: name });
        }
      }
      for (const a of doc.querySelectorAll('a[href*="/tags/"]')) {
        const name = cleanText(a);
        if (!name || name.length > 48 || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        tags.push({ name, keyword: name });
        if (tags.length >= 24) break;
      }

      return {
        id,
        title,
        cover: publicUrl(poster),
        coverAspect: 16 / 9,
        url,
        authors: authors.slice(0, 6),
        category: cat,
        language: 'en',
        mediaKind: 'video',
        chapters: null,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
      };
    },

    async videos(rawId) {
      const id = validVideoId(rawId);
      const { html } = await this.getHtml(`/video/${id}/`);
      const streams = extractMediaStreams(html);
      if (!streams.length) throw Park.error('UNSUPPORTED', '视频暂不可用');
      return streams;
    },
  });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {
  dimensions: [
    { key: 'search', label: '搜索关键词', hint: '输入创作者或视频关键词' },
  ],
});
