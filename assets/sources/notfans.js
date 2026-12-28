/* NotFans：OnlyFans 热门泄露视频站（KVS），支持日/周/月/年榜、最新更新、搜索与 MP4 播放。 */
(function () {
  'use strict';

  const ORIGIN = 'https://notfans.com';
  const VIDEO_PATH_RE = /^\/videos\/([1-9]\d{0,9})\/([a-z0-9-]+)\/?$/i;

  const RANK_PERIODS = [
    { value: 'week', label: '本周', path: '/week/' },
    { value: 'day', label: '今日', path: '/day/' },
    { value: 'month', label: '本月', path: '/month/' },
    { value: 'year', label: '今年', path: '/year/' },
  ];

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
      img?.getAttribute('data-src') ||
      img?.getAttribute('src') ||
      '';
    const card = a.closest('.item') || a.parentElement;
    const title = Park.html
      .unescape(
        String(
          a.getAttribute('title') ||
            cleanText(a.querySelector('strong.title, .title')) ||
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
      doc.querySelector('.list-videos') ||
      doc;
    const items = [];
    const seen = new Set();
    for (const a of root.querySelectorAll('a[href*="/videos/"]')) {
      const card = parseCard(a);
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      items.push(card);
    }
    return items;
  }

  function parseHasNext(doc, page) {
    if (doc.querySelector('.pagination li.next a, li.next a[href]')) return true;
    const nextPage = page + 1;
    for (const a of doc.querySelectorAll('a[data-parameters], .pagination a[href]')) {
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
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'OnlyFans 熱門外流影片，支援榜單、最新更新、搜尋與 MP4 播放',
        '排行榜': '排行榜',
        '周期': '週期',
        '今日': '今日',
        '本周': '本週',
        '本月': '本月',
        '今年': '今年',
        '最新更新': '最新更新',
        '搜索创作者、关键词或粘贴视频链接': '搜尋創作者、關鍵字或貼上影片連結',
        '视频不存在': '影片不存在',
        '视频暂不可用': '影片暫不可用',
        'NotFans 返回 HTTP {status}': 'NotFans 傳回 HTTP {status}',
      },
      ja: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'OnlyFans 人気動画サイト。ランキング、新着、検索、MP4 再生に対応',
        '排行榜': 'ランキング',
        '周期': '期間',
        '今日': '今日',
        '本周': '今週',
        '本月': '今月',
        '今年': '今年',
        '最新更新': '新着',
        '搜索创作者、关键词或粘贴视频链接': 'クリエイター・キーワードで検索、またはURLを貼り付け',
        '视频不存在': '動画が見つかりません',
        '视频暂不可用': '動画は現在利用できません',
        'NotFans 返回 HTTP {status}': 'NotFans が HTTP {status} を返しました',
      },
      ko: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'OnlyFans 인기 영상 사이트. 랭킹, 최신 업데이트, 검색 및 MP4 재생 지원',
        '排行榜': '랭킹',
        '周期': '기간',
        '今日': '오늘',
        '本周': '이번 주',
        '本月': '이번 달',
        '今年': '올해',
        '最新更新': '최신 업데이트',
        '搜索创作者、关键词或粘贴视频链接': '크리에이터, 키워드 검색 또는 링크 붙여넣기',
        '视频不存在': '동영상을 찾을 수 없습니다',
        '视频暂不可用': '현재 동영상을 재생할 수 없습니다',
        'NotFans 返回 HTTP {status}': 'NotFans가 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'Popular OnlyFans videos with top charts, latest updates, search, and MP4 playback',
        '排行榜': 'Top Charts',
        '周期': 'Period',
        '今日': 'Today',
        '本周': 'This Week',
        '本月': 'This Month',
        '今年': 'This Year',
        '最新更新': 'Latest',
        '搜索创作者、关键词或粘贴视频链接': 'Search creators, keywords, or paste a video URL',
        '视频不存在': 'Video not found',
        '视频暂不可用': 'Video is currently unavailable',
        'NotFans 返回 HTTP {status}': 'NotFans returned HTTP {status}',
      },
      es: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'Videos populares de OnlyFans con rankings, novedades, búsqueda y reproducción MP4',
        '排行榜': 'Rankings',
        '周期': 'Periodo',
        '今日': 'Hoy',
        '本周': 'Esta semana',
        '本月': 'Este mes',
        '今年': 'Este año',
        '最新更新': 'Recientes',
        '搜索创作者、关键词或粘贴视频链接': 'Buscar creadores, palabras clave o pegar enlace',
        '视频不存在': 'Video no encontrado',
        '视频暂不可用': 'Video no disponible actualmente',
        'NotFans 返回 HTTP {status}': 'NotFans devolvió HTTP {status}',
      },
      ru: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'Популярные видео OnlyFans: топы, новинки, поиск и воспроизведение MP4',
        '排行榜': 'Топ',
        '周期': 'Период',
        '今日': 'Сегодня',
        '本周': 'За неделю',
        '本月': 'За месяц',
        '今年': 'За год',
        '最新更新': 'Новые',
        '搜索创作者、关键词或粘贴视频链接': 'Поиск по авторам, тегам или ссылке',
        '视频不存在': 'Видео не найдено',
        '视频暂不可用': 'Видео временно недоступно',
        'NotFans 返回 HTTP {status}': 'NotFans вернул HTTP {status}',
      },
      ar: {
        'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放': 'فيديوهات OnlyFans الرائجة مع القوائم والأحدث والبحث وتشغيل MP4',
        '排行榜': 'التصنيفات',
        '周期': 'الفترة',
        '今日': 'اليوم',
        '本周': 'هذا الأسبوع',
        '本月': 'هذا الشهر',
        '今年': 'هذا العام',
        '最新更新': 'الأحدث',
        '搜索创作者、关键词或粘贴视频链接': 'ابحث عن المبدعين أو الكلمات المفتاحية أو الصق رابط الفيديو',
        '视频不存在': 'الفيديو غير موجود',
        '视频暂不可用': 'الفيديو غير متاح حاليًا',
        'NotFans 返回 HTTP {status}': 'أعاد NotFans رمز HTTP {status}',
      },
    },

    key: 'notfans',
    name: 'NotFans',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#FF4F79',
    homepage: ORIGIN,
    domains: ['notfans.com'],
    description: 'OnlyFans 热门泄露视频，支持榜单、最新更新、搜索与 MP4 播放',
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
    linkPatterns: ['notfans\\.com/videos/(([1-9]\\d{0,9})/[a-z0-9-]+)/?'],
    searchPlaceholder: '搜索创作者、关键词或粘贴视频链接',
    defaultFeed: 'ranking',
    feeds: [
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'period',
            label: '周期',
            type: 'select',
            default: 'week',
            values: RANK_PERIODS.map(({ value, label }) => ({ value, label })),
          },
        ],
      },
      { key: 'latest', label: '最新更新' },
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
        throw Park.error('HTTP', 'NotFans 返回 HTTP {status}', { params: { status: res.status } });
      }
      return { url, html: res.body, doc: Park.html.parse(res.body) };
    },

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const options = req.options || {};

      if (key === 'ranking') {
        const periodKey = String(options.period || 'week');
        const entry = RANK_PERIODS.find((p) => p.value === periodKey);
        if (!entry) throw Park.error('CONFIG', '筛选参数无效');
        const { doc } = await this.getHtml(entry.path);
        const items = parseCards(doc);
        return { items, page: 1, hasNext: parseHasNext(doc, page) };
      }

      if (key === 'latest') {
        const path = page > 1 ? `/latest-updates/${page}/` : '/latest-updates/';
        const { doc } = await this.getHtml(path);
        const items = parseCards(doc, 'list_videos_latest_videos_list');
        return { items, page, hasNext: parseHasNext(doc, page) };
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
      const { url, html, doc } = await this.getHtml(`/videos/${id}/`);
      const title = cleanText(doc.querySelector('h1'));
      if (!title) throw Park.error('NOT_FOUND', '视频不存在');

      const poster =
        doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
        extractFlashvar(html, 'preview_url');
      const modelsRaw = extractFlashvar(html, 'video_models');
      const authors = modelsRaw
        ? [...new Set(modelsRaw.split(',').map((s) => Park.html.unescape(s).trim()).filter(Boolean))]
        : [];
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
        language: 'en',
        mediaKind: 'video',
        chapters: null,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
      };
    },

    async videos(rawId) {
      const id = validVideoId(rawId);
      const { html } = await this.getHtml(`/videos/${id}/`);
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
