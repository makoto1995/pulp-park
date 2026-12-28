/* Porn4Fans：OnlyFans 热门与精选视频站（KVS），支持最多观看、好评、最新、分类、搜索与多画质 MP4 播放。 */
(function () {
  'use strict';

  const ORIGIN = 'https://www.porn4fans.com';
  const VIDEO_PATH_RE = /^\/video\/([1-9]\d{0,9})\/([a-z0-9-]+)\/?$/i;

  const PERIOD_FILTER = {
    key: 'period',
    label: '周期',
    type: 'select',
    default: '',
    values: [
      { value: '', label: '全部' },
      { value: '1', label: '今日' },
      { value: '7', label: '本周' },
      { value: '30', label: '本月' },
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
    const source = a.querySelector('picture source[srcset]');
    const rawCover =
      img?.getAttribute('data-original') ||
      img?.getAttribute('data-src') ||
      img?.getAttribute('src') ||
      (source?.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0] ||
      '';
    const card = a.closest('.item') || a.parentElement;
    const title = Park.html
      .unescape(
        String(
          a.getAttribute('title') ||
            cleanText(card?.querySelector('.title, .item-title, h2, h3')) ||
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
      doc.querySelector('main') ||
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

  function parseHasNext(doc, page) {
    const nextPage = page + 1;
    if (doc.querySelector('.pagination li.next a, li.next a[href]')) return true;
    for (const a of doc.querySelectorAll('a[data-parameters], a[aria-label="pagination"]')) {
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
      { urlKey: 'video_url', textKey: 'video_url_text', redirectKey: 'video_url_redirect', sizeKey: 'video_url_size' },
      { urlKey: 'video_alt_url', textKey: 'video_alt_url_text', redirectKey: 'video_alt_url_redirect', sizeKey: 'video_alt_url_size' },
      { urlKey: 'video_alt_url2', textKey: 'video_alt_url2_text', redirectKey: 'video_alt_url2_redirect', sizeKey: 'video_alt_url2_size' },
      { urlKey: 'video_alt_url3', textKey: 'video_alt_url3_text', redirectKey: 'video_alt_url3_redirect', sizeKey: 'video_alt_url3_size' },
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
      const sizeRaw = extractFlashvar(html, slot.sizeKey);
      const qMatch = /(\d{3,4})p/i.exec(labelRaw) || /_(\d{3,4})p\.mp4/i.exec(pathname) || /x(\d{3,4})$/.exec(sizeRaw);
      const quality = qMatch ? Number(qMatch[1]) : 480;
      const label = labelRaw || (qMatch ? `${qMatch[1]}p` : '原画');
      streams.push({
        url: safe,
        format: 'mp4',
        label,
        quality,
        headers: { Referer: `${ORIGIN}/` },
      });
    }
    streams.sort((a, b) => b.quality - a.quality);
    if (streams.length) {
      streams[0].preferred = true;
    }
    return streams.map(({ quality: _q, ...rest }) => rest);
  }

  Park.register({
    i18n: {
      'zh-Hant': {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'OnlyFans 精選與熱門影片，支援分類、搜尋與多畫質 MP4 播放',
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
        '搜索模型、标题或粘贴视频链接': '搜尋模特、標題或貼上影片連結',
        '视频不存在': '影片不存在',
        '视频暂不可用': '影片暫不可用',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans 傳回 HTTP {status}',
      },
      ja: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'OnlyFans 向け人気・注目動画サイト。カテゴリ、検索、複数画質 MP4 再生に対応',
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
        '搜索模型、标题或粘贴视频链接': 'モデル・タイトルで検索、またはURLを貼り付け',
        '视频不存在': '動画が見つかりません',
        '视频暂不可用': '動画は現在利用できません',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans が HTTP {status} を返しました',
      },
      ko: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'OnlyFans 인기 및 추천 영상 사이트. 카테고리, 검색, 다중 화질 MP4 재생 지원',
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
        '搜索模型、标题或粘贴视频链接': '모델, 제목 검색 또는 링크 붙여넣기',
        '视频不存在': '동영상을 찾을 수 없습니다',
        '视频暂不可用': '현재 동영상을 재생할 수 없습니다',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans가 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'OnlyFans featured and popular videos with categories, search, and multi-quality MP4 playback',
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
        '搜索模型、标题或粘贴视频链接': 'Search models, titles, or paste a video URL',
        '视频不存在': 'Video not found',
        '视频暂不可用': 'Video is currently unavailable',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans returned HTTP {status}',
      },
      es: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'Videos populares y destacados de OnlyFans con categorías, búsqueda y reproducción MP4 multicalidad',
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
        '搜索模型、标题或粘贴视频链接': 'Buscar modelos, títulos o pegar enlace',
        '视频不存在': 'Video no encontrado',
        '视频暂不可用': 'Video no disponible actualmente',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans devolvió HTTP {status}',
      },
      ru: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'Популярные и избранные видео OnlyFans: категории, поиск и воспроизведение MP4 в разном качестве',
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
        '搜索模型、标题或粘贴视频链接': 'Поиск по моделям, названию или ссылке',
        '视频不存在': 'Видео не найдено',
        '视频暂不可用': 'Видео временно недоступно',
        'Porn4Fans 返回 HTTP {status}': 'Porn4Fans вернул HTTP {status}',
      },
      ar: {
        'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放': 'فيديوهات OnlyFans الرائجة والمختارة مع الفئات والبحث وتشغيل MP4 بجودات متعددة',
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
        '搜索模型、标题或粘贴视频链接': 'ابحث عن العارضات أو العناوين أو الصق رابط الفيديو',
        '视频不存在': 'الفيديو غير موجود',
        '视频暂不可用': 'الفيديو غير متاح حاليًا',
        'Porn4Fans 返回 HTTP {status}': 'أعاد Porn4Fans رمز HTTP {status}',
      },
    },

    key: 'porn4fans',
    name: 'Porn4Fans',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#E11D48',
    homepage: ORIGIN,
    domains: ['porn4fans.com'],
    description: 'OnlyFans 精选与热门视频，支持分类、搜索和多画质 MP4 播放',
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
    linkPatterns: ['porn4fans\\.com/video/(([1-9]\\d{0,9})/[a-z0-9-]+)/?'],
    searchPlaceholder: '搜索模型、标题或粘贴视频链接',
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
        throw Park.error('HTTP', 'Porn4Fans 返回 HTTP {status}', { params: { status: res.status } });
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

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const options = req.options || {};

      if (key === 'popular' || key === 'rating' || key === 'latest') {
        const sortBy = key === 'popular' ? 'video_viewed' : key === 'rating' ? 'rating' : 'post_date';
        const period = key === 'latest' ? '' : String(options.period || '');
        if (!PERIOD_FILTER.values.some((v) => v.value === period)) {
          throw Park.error('CONFIG', '筛选参数无效');
        }
        const block = 'custom_list_videos_latest_videos_list';
        let path;
        if (page === 1 && !period && sortBy === 'post_date') {
          path = '/onlyfans-videos/';
        } else {
          const params = new URLSearchParams({
            mode: 'async',
            function: 'get_block',
            block_id: block,
            sort_by: sortBy,
            post_date_from: period,
            duration_from: '',
            duration_to: '',
            from: String(page),
          });
          path = `/onlyfans-videos/?${params.toString()}`;
        }
        const { doc } = await this.getHtml(path);
        const items = parseCards(doc, block);
        return { items, page, hasNext: parseHasNext(doc, page) };
      }

      if (key === 'categories') {
        const cats = await this.loadCategories();
        const slug = String(options.category || cats[0]?.value || '');
        if (!/^[a-z0-9-]+$/i.test(slug)) throw Park.error('CONFIG', '筛选参数无效');
        const sortBy = String(options.sort || 'post_date');
        if (!SORT_FILTER.values.some((v) => v.value === sortBy)) {
          throw Park.error('CONFIG', '筛选参数无效');
        }
        const basePath = `/categories/${slug}/`;
        const query = new URLSearchParams();
        if (sortBy !== 'post_date') query.set('p', sortBy);
        const pagePath = page > 1 ? `/categories/${slug}/${page}/` : basePath;
        const fullPath = query.toString() ? `${pagePath}?${query.toString()}` : pagePath;
        const { doc } = await this.getHtml(fullPath);
        const items = parseCards(doc);
        return { items, page, hasNext: parseHasNext(doc, page) };
      }

      throw Park.error('CONFIG', '未知列表');
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim().slice(0, 80);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const encoded = encodeURIComponent(keyword).replace(/%20/g, '+');
      const block = 'custom_list_videos_videos_list_search_result';
      const path =
        page === 1
          ? `/search/${encoded}/`
          : `/search/${encoded}/?${new URLSearchParams({
              mode: 'async',
              function: 'get_block',
              block_id: block,
              q: keyword,
              category_ids: '',
              sort_by: '',
              from_videos: String(page),
              from_albums: String(page),
            }).toString()}`;
      const { doc } = await this.getHtml(path);
      const items = parseCards(doc, block);
      return { items, page, hasNext: parseHasNext(doc, page) };
    },

    async detail(rawId) {
      const id = validVideoId(rawId);
      const { url, html, doc } = await this.getHtml(`/video/${id}/`);
      const title = cleanText(doc.querySelector('h1'));
      if (!title) throw Park.error('NOT_FOUND', '视频不存在');

      const poster =
        doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
        extractFlashvar(html, 'preview_url');
      const models = [];
      const seenModel = new Set();
      const rawModels = extractFlashvar(html, 'video_models');
      if (rawModels) {
        for (const piece of rawModels.split(',')) {
          const name = Park.html.unescape(piece).trim();
          if (!name || seenModel.has(name.toLowerCase())) continue;
          seenModel.add(name.toLowerCase());
          models.push(name);
        }
      }
      if (!models.length) {
        for (const a of doc.querySelectorAll('a[href*="/models/"]')) {
          const name = Park.html.unescape(String(a.getAttribute('title') || cleanText(a.querySelector('.name, .title')) || '')).trim();
          if (!name || name.length > 60 || /VISIT PROFILE/i.test(name) || seenModel.has(name.toLowerCase())) continue;
          seenModel.add(name.toLowerCase());
          models.push(name);
        }
      }
      const tags = [];
      const seenTag = new Set();
      for (const field of ['video_categories', 'video_tags']) {
        const raw = extractFlashvar(html, field);
        if (!raw) continue;
        for (const piece of raw.split(',')) {
          const name = Park.html.unescape(piece).trim();
          if (!name || name.length > 48 || seenTag.has(name.toLowerCase())) continue;
          seenTag.add(name.toLowerCase());
          tags.push({ name, keyword: name });
        }
      }
      if (!tags.length) {
        for (const a of doc.querySelectorAll('a[href*="/tags/"], a[href*="/categories/"]')) {
          const name = cleanText(a);
          if (!name || name.length > 48 || seenTag.has(name.toLowerCase())) continue;
          seenTag.add(name.toLowerCase());
          tags.push({ name, keyword: name });
          if (tags.length >= 24) break;
        }
      }

      return {
        id,
        title,
        cover: publicUrl(poster),
        coverAspect: 16 / 9,
        url,
        authors: models.slice(0, 6),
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
