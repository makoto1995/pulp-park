(function () {
  'use strict';
  const BASE = 'https://2adultflashgames.com';
  const feeds = {
    all: '/new_adult_games.htm',
    action: '/adult_action_games.htm',
    adventure: '/adult_adventure_games.htm',
    puzzle: '/adult_puzzle_games.htm',
    dress_up: '/dress_up_games.htm',
    hentai: '/2afg_hentai_games.htm',
    sports: '/adult_sports_games.htm',
  };
  const fail = () => Park.error('PARSE', '加载失败');

  function pageOf(value) {
    const page = Number(value || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw Park.error('CONFIG', '访问受限');
    return page;
  }

  function idOf(value) {
    const id = String(value || '').trim().replace(/^\/?f\//i, '').replace(/\.htm$/i, '');
    if (!/^[a-z0-9][a-z0-9._-]{0,160}$/i.test(id)) throw Park.error('NOT_FOUND', '内容不存在');
    return id;
  }

  function siteUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(String(value).trim(), BASE);
      const host = url.hostname.toLowerCase();
      return url.protocol === 'https:' && (host === '2adultflashgames.com' || host === 'www.2adultflashgames.com') &&
        !url.port && !url.username && !url.password
        ? 'https://2adultflashgames.com' + url.pathname + url.search
        : '';
    } catch (_) {
      return '';
    }
  }

  function playerUrl(value) {
    if (!value) return '';
    const cleaned = String(value).replace(/[\r\n\t]+/g, '').trim();
    try {
      const url = new URL(cleaned, BASE);
      const host = url.hostname.toLowerCase();
      if (
        url.protocol !== 'https:' ||
        url.port ||
        url.username ||
        url.password ||
        !(host === 'hentai-flash.com' || host.endsWith('.hentai-flash.com'))
      ) {
        return '';
      }
      url.pathname = url.pathname.replace(/\/{2,}/g, '/');
      return url.href;
    } catch (_) {
      return '';
    }
  }

  const text = (node) => (node?.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

  function idFromHref(href) {
    const raw = String(href || '').trim();
    const match = /(?:^|\/)f\/([a-z0-9][a-z0-9._-]{0,160})\.htm$/i.exec(raw);
    return match ? match[1] : '';
  }

  function parseList(doc, page) {
    const rows = [];
    const seen = new Set();
    for (const tr of doc.querySelectorAll('tr')) {
      const imgLink = tr.querySelector('td a[href*="f/"] img[src]');
      if (!imgLink) continue;
      const anchor = imgLink.closest('a[href]');
      const id = idFromHref(anchor?.getAttribute('href') || '');
      if (!id || seen.has(id)) continue;
      const tds = [...tr.querySelectorAll('td')];
      const infoTd = tds.find((td) => td !== anchor?.closest('td') && td.querySelector('a[href*="f/"]'));
      const titleLink = infoTd?.querySelector('a[href*="f/"]') || anchor;
      const title = text(titleLink);
      if (!title) continue;
      seen.add(id);
      const cover = siteUrl(imgLink.getAttribute('src') || '');
      const fullInfo = infoTd ? text(infoTd) : '';
      let subtitle = fullInfo.startsWith(title) ? fullInfo.slice(title.length).trim() : '';
      subtitle = subtitle.replace(/\\'/g, "'");
      const item = {
        id,
        title,
        cover,
        mediaKind: 'game',
        contentDomain: 'onlineGame',
      };
      if (subtitle) item.subtitle = subtitle;
      rows.push(item);
    }
    if (!rows.length) throw fail();
    const hasNext = [...doc.querySelectorAll('a[href]')].some((a) => {
      try {
        return new URL(a.getAttribute('href') || '', BASE).searchParams.get('page') === String(page + 1);
      } catch (_) {
        return false;
      }
    });
    return { items: rows, page, hasNext };
  }

  Park.register({
    key: 'adultflashgames2',
    name: '2 Adult Flash Games',
    version: '0.0.1',
    minAppVersion: '0.13.0',
    type: 'game',
    category: 'onlineGame',
    color: '#D63864',
    description: '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览',
    homepage: BASE,
    language: 'en',
    domains: ['2adultflashgames.com', 'www.2adultflashgames.com'],
    network: { mode: 'auto', vpnHint: true },
    linkPatterns: ['https?://(?:www\\.)?2adultflashgames\\.com/f/([a-z0-9][a-z0-9._-]+)\\.htm'],
    idPattern: '^([a-z0-9][a-z0-9._-]+)$',
    idExample: 'f-big-titted-milf-queen',
    defaultFeed: 'all',
    feeds: [
      { key: 'all', label: '全部' },
      { key: 'action', label: '动作' },
      { key: 'adventure', label: '冒险' },
      { key: 'puzzle', label: '益智' },
      { key: 'dress_up', label: '换装' },
      { key: 'hentai', label: 'Hentai' },
      { key: 'sports', label: '体育' },
    ],
    i18n: {
      'zh-Hant': {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': '復古成人 Flash 線上遊戲合集，內建 Ruffle 播放器與多分類瀏覽',
        '动作': '動作',
        '冒险': '冒險',
        '益智': '益智',
        '换装': '換裝',
        '体育': '體育',
      },
      ja: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': 'レトロな成人向け Flash オンラインゲーム集、Ruffle 再生とカテゴリ閲覧に対応',
        '动作': 'アクション',
        '冒险': 'アドベンチャー',
        '益智': 'パズル',
        '换装': '着せ替え',
        '体育': 'スポーツ',
      },
      ko: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': '레트로 성인 Flash 온라인 게임 모음, Ruffle 재생 및 카테고리 탐색 지원',
        '动作': '액션',
        '冒险': '어드벤처',
        '益智': '퍼즐',
        '换装': '옷입히기',
        '体育': '스포츠',
      },
      en: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': 'Classic adult Flash browser games with built-in Ruffle player and categories',
        '动作': 'Action',
        '冒险': 'Adventure',
        '益智': 'Puzzle',
        '换装': 'Dress Up',
        '体育': 'Sports',
      },
      es: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': 'Colección clásica de juegos Flash para adultos con reproductor Ruffle y categorías',
        '动作': 'Acción',
        '冒险': 'Aventura',
        '益智': 'Rompecabezas',
        '换装': 'Vestir',
        '体育': 'Deportes',
      },
      ru: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': 'Классическая коллекция браузерных Flash-игр для взрослых с Ruffle и категориями',
        '动作': 'Экшен',
        '冒险': 'Приключения',
        '益智': 'Головоломки',
        '换装': 'Одевалка',
        '体育': 'Спорт',
      },
      ar: {
        '复古成人 Flash 在线游戏合集，内置 Ruffle 播放器与多分类浏览': 'مجموعة ألعاب فلاش كلاسيكية للبالغين مع مشغل Ruffle وتصنيفات متعددة',
        '动作': 'أكشن',
        '冒险': 'مغامرة',
        '益智': 'ألغاز',
        '换装': 'تلبيس',
        '体育': 'رياضة',
      },
    },

    async document(url) {
      const response = this.http.ensureOk(await this.http.get(url));
      if (!siteUrl(response.url || url)) throw fail();
      return Park.html.parse(response.body);
    },

    async feed(key, { page = 1 } = {}) {
      page = pageOf(page);
      if (!Object.hasOwn(feeds, key)) throw Park.error('CONFIG', '访问受限');
      const url = new URL(feeds[key], BASE);
      if (page > 1) url.searchParams.set('page', String(page));
      return parseList(await this.document(url.href), page);
    },

    async detail(value, preview) {
      const id = idOf(value);
      const url = BASE + '/f/' + id + '.htm';
      const doc = await this.document(url);
      const title =
        text(doc.querySelector('font[size="6"]')) ||
        text(doc.querySelector('title'));
      if (!title) throw fail();
      const cover =
        (preview?.id === id && preview.cover ? siteUrl(preview.cover) : '') ||
        siteUrl('/images/' + id + '-th.jpg');
      const desc = (
        doc.querySelector('meta[name="description"]')?.getAttribute('content') || ''
      ).replace(/\\'/g, "'").trim();
      const tags = (doc.querySelector('meta[name="keywords"]')?.getAttribute('content') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const out = {
        id,
        title,
        url,
        cover,
        description: desc,
        mediaKind: 'game',
        contentDomain: 'onlineGame',
      };
      if (tags.length) out.tags = tags;
      return out;
    },

    async onlineGame(value) {
      const id = idOf(value);
      const doc = await this.document(BASE + '/f/' + id + '.htm');
      const iframe = doc.querySelector('iframe#AdultFlashGame[src]');
      const frame = playerUrl(iframe?.getAttribute('src') || '');
      if (!frame) throw Park.error('UNSUPPORTED', '该游戏暂不支持，请在原站打开');
      return { kind: 'html', url: frame, storageId: id };
    },
  });
})();
