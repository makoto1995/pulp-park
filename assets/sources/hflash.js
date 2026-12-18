(function () {
  'use strict';
  const BASE = 'https://h-flash.com';
  const RUFFLE = BASE + '/data/ruffle/0.7.1/ruffle.js';
  const feeds = {
    top: '/top/',
    hot: '/hot/',
    all: '/all/',
    simulation: '/tag/simulation/',
    dress_up: '/tag/dress-up/',
    game: '/tag/game/',
    futanari: '/tag/futanari/',
    furry: '/tag/furry/',
  };
  const fail = () => Park.error('PARSE', '加载失败');

  function pageOf(value) {
    const page = Number(value || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw Park.error('CONFIG', '访问受限');
    return page;
  }

  function idOf(value) {
    const id = String(value || '').trim().replace(/^\/+|\/+$/g, '');
    if (!/^[a-z0-9][a-z0-9_-]{0,160}$/i.test(id)) throw Park.error('NOT_FOUND', '内容不存在');
    return id;
  }

  function siteUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(String(value).trim(), BASE);
      return url.protocol === 'https:' && url.hostname === 'h-flash.com' && !url.port && !url.username && !url.password
        ? url.href
        : '';
    } catch (_) {
      return '';
    }
  }

  const text = (node) => (node?.textContent || '').replace(/\s+/g, ' ').trim();

  function slugFromHref(href) {
    const raw = String(href || '').trim();
    const match = /^\/([a-z0-9][a-z0-9_-]{0,160})\/?$/i.exec(raw);
    if (!match) return '';
    const slug = match[1].toLowerCase();
    if (['hot', 'top', 'all', 'tags', 'tag', 'author', 'search', 'random', 'fav', 'sp'].includes(slug)) return '';
    return match[1];
  }

  function parseGameboxes(doc) {
    const nodes = [
      ...doc.querySelectorAll('.pageleft a.gamebox.gameboxmain, .pagebody > a.gamebox.gameboxlite, a.gamebox.gameboxlite'),
    ];
    const seen = new Set();
    const rows = [];
    for (const box of nodes) {
      const id = slugFromHref(box.getAttribute('href'));
      if (!id || seen.has(id)) continue;
      const titleNode = box.querySelector('.title');
      const title = text(titleNode) || (box.getAttribute('title') || '').split(/\r?\n/)[0].trim();
      if (!title) continue;
      seen.add(id);
      const img = box.querySelector('img.thumb');
      const cover = siteUrl(img?.getAttribute('src') || '');
      const desc = text(box.querySelector('.desc'));
      const tags = [...box.querySelectorAll('.tags .tag')].map((el) => text(el)).filter(Boolean);
      const item = {
        id,
        title,
        cover,
        mediaKind: 'game',
        contentDomain: 'onlineGame',
      };
      if (desc) item.subtitle = desc;
      if (tags.length) item.tags = tags;
      rows.push(item);
    }
    return rows;
  }

  function parseSearchRows(doc) {
    const seen = new Set();
    const rows = [];
    for (const li of doc.querySelectorAll('li.row')) {
      const a = li.querySelector('a.title[href]') || li.querySelector('a[href]');
      const id = slugFromHref(a?.getAttribute('href'));
      const title = text(a);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      const img = li.querySelector('img.thumb');
      const cover = siteUrl(img?.getAttribute('src') || '');
      const subtitle = text(li.querySelector('.subtitle'));
      const authors = [...li.querySelectorAll('a.author')].map((el) => text(el)).filter(Boolean);
      const tags = [...li.querySelectorAll('.tags .tag')].map((el) => text(el)).filter(Boolean);
      const item = {
        id,
        title,
        cover,
        mediaKind: 'game',
        contentDomain: 'onlineGame',
      };
      if (subtitle) item.subtitle = subtitle;
      if (authors.length) item.authors = authors;
      if (tags.length) item.tags = tags;
      rows.push(item);
    }
    return rows;
  }

  function hasNextPage(doc, page) {
    const statText = text(doc.querySelector('.pagelink .stat'));
    const statMatch = /(\d+)\s*\/\s*(\d+)/.exec(statText);
    if (statMatch) {
      const current = Number(statMatch[1]);
      const total = Number(statMatch[2]);
      if (Number.isFinite(current) && Number.isFinite(total)) return current < total;
    }
    const nextEl = doc.querySelector('.pagelink #pagelink_next[href]');
    if (nextEl) {
      const href = nextEl.getAttribute('href') || '';
      if (href.endsWith('/' + (page + 1)) || href.includes('page=' + (page + 1))) return true;
    }
    return [...doc.querySelectorAll('.pagelink a[href]')].some((a) => {
      const href = a.getAttribute('href') || '';
      if (/\/(\d+)$/.test(href) && Number(RegExp.$1) === page + 1) return true;
      try {
        return new URL(href, BASE).searchParams.get('page') === String(page + 1);
      } catch (_) {
        return false;
      }
    });
  }

  Park.register({
    key: 'hflash',
    name: 'H-Flash',
    version: '0.0.1',
    minAppVersion: '0.13.0',
    type: 'game',
    category: 'onlineGame',
    color: '#E94E77',
    description: '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索',
    homepage: BASE,
    language: 'multi',
    domains: ['h-flash.com'],
    network: { mode: 'auto', vpnHint: true },
    linkPatterns: ['https?://(?:www\\.)?h-flash\\.com/([a-z0-9][a-z0-9_-]+)/?'],
    idPattern: '^([a-z0-9][a-z0-9_-]+)$',
    idExample: 'speedosausage-morrigan',
    defaultFeed: 'top',
    feeds: [
      { key: 'top', label: '排行' },
      { key: 'hot', label: '热门' },
      { key: 'all', label: '全部' },
      { key: 'simulation', label: '模拟' },
      { key: 'dress_up', label: '换装' },
      { key: 'game', label: '游戏' },
      { key: 'futanari', label: '扶她' },
      { key: 'furry', label: '兽人' },
    ],
    i18n: {
      'zh-Hant': {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': '經典 Hentai Flash 線上遊戲庫，支援排行、分類與搜尋',
        '模拟': '模擬',
        '换装': '換裝',
        '扶她': '扶她',
        '兽人': '獸人',
      },
      ja: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': '定番の Hentai Flash オンラインゲーム集、ランキング・カテゴリ・検索に対応',
        '模拟': 'シミュレーション',
        '换装': '着せ替え',
        '扶她': 'ふたなり',
        '兽人': 'ケモノ',
      },
      ko: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': '클래식 Hentai Flash 온라인 게임 모음, 랭킹·카테고리·검색 지원',
        '模拟': '시뮬레이션',
        '换装': '옷입히기',
        '扶她': '후타나리',
        '兽人': '퍼리',
      },
      en: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': 'Classic Hentai Flash browser game archive with rankings, tags, and search',
        '模拟': 'Simulation',
        '换装': 'Dress Up',
        '扶她': 'Futanari',
        '兽人': 'Furry',
      },
      es: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': 'Archivo clásico de juegos Flash Hentai en línea con rankings, categorías y búsqueda',
        '模拟': 'Simulación',
        '换装': 'Vestir',
        '扶她': 'Futanari',
        '兽人': 'Furry',
      },
      ru: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': 'Классический архив браузерных Hentai Flash-игр с рейтингами, тегами и поиском',
        '模拟': 'Симулятор',
        '换装': 'Одевалка',
        '扶她': 'Футанари',
        '兽人': 'Фурри',
      },
      ar: {
        '经典 Hentai Flash 在线游戏库，支持排行、分类与搜索': 'أرشيف ألعاب Hentai Flash عبر المتصفح مع التصنيفات والترتيب والبحث',
        '模拟': 'محاكاة',
        '换装': 'تلبيس',
        '扶她': 'فوتاناري',
        '兽人': 'فوري',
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
      const basePath = feeds[key];
      const url = page > 1 ? BASE + basePath + page : BASE + basePath;
      const doc = await this.document(url);
      const rows = parseGameboxes(doc);
      if (!rows.length) throw fail();
      return { items: rows, page, hasNext: hasNextPage(doc, page) };
    },

    async search({ keyword, page = 1 } = {}) {
      page = pageOf(page);
      const q = String(keyword || '').trim();
      if (!q || q.length > 200) throw Park.error('CONFIG', '访问受限');
      const url = new URL('/search/', BASE);
      url.searchParams.set('keyword', q);
      if (page > 1) url.searchParams.set('page', String(page));
      const doc = await this.document(url.href);
      const rows = parseSearchRows(doc);
      if (!rows.length) {
        const bodyText = text(doc.querySelector('.pagebody'));
        if (/no result/i.test(bodyText) || /0 games/i.test(text(doc.querySelector('.pagelink .stat')))) {
          return { items: [], page, hasNext: false };
        }
        throw fail();
      }
      return { items: rows, page, hasNext: hasNextPage(doc, page) };
    },

    async detail(value, preview) {
      const id = idOf(value);
      const url = BASE + '/' + id + '/';
      const doc = await this.document(url);
      const title = text(doc.querySelector('h1.dhead')) || text(doc.querySelector('h1'));
      if (!title || !doc.querySelector('#gamecontainer')) throw fail();
      const thumb = siteUrl(doc.querySelector('#gamecontainer img.thumbnail')?.getAttribute('src') || '');
      const cover = thumb || (preview?.id === id && preview.cover ? siteUrl(preview.cover) : '');
      const keywords = (doc.querySelector('meta[itemprop="keywords"]')?.getAttribute('content') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const authors = [...doc.querySelectorAll('.mtitle a[href^="/author/"]')]
        .map((el) => text(el))
        .filter(Boolean);
      const description =
        (doc.querySelector('meta[name="description"]')?.getAttribute('content') || '').trim() ||
        text(doc.querySelector('#flash_pageleft .desc'));
      const out = {
        id,
        title,
        url,
        cover,
        description,
        mediaKind: 'game',
        contentDomain: 'onlineGame',
      };
      if (authors.length) out.authors = authors;
      if (keywords.length) out.tags = keywords;
      return out;
    },

    async onlineGame(value) {
      const id = idOf(value);
      const response = this.http.ensureOk(await this.http.get(BASE + '/' + id + '/'));
      if (!siteUrl(response.url || BASE)) throw fail();
      const body = response.body || '';
      const swfMatch = /var\s+swfpath\s*=\s*["']([^"']+)["']/.exec(body);
      const rawPath = swfMatch?.[1]?.trim() || '';
      const resolved = siteUrl(rawPath);
      if (!resolved) throw Park.error('UNSUPPORTED', '该游戏暂不支持，请在原站打开');
      if (/\.swf(?:$|\?)/i.test(resolved)) {
        return { kind: 'flash', url: resolved, player: RUFFLE, storageId: id };
      }
      return { kind: 'html', url: resolved, storageId: id };
    },
  });
})();
