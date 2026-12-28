/* 笔趣小说：纯文本中文小说源，支持排行榜、精品小说、分页书库、题材分类、完本、搜索、完整目录与自动转码阅读。 */
(function () {
  'use strict';

  const ORIGIN = 'https://www.biqu100.cc';
  const NOCOVER_RE = /\/Public\/images\/nocover\.(?:jpg|jpeg|png|webp)(?:[?#]|$)/i;
  const AD_LINE_RE =
    /^(?:在笔趣小说查看|正在为您获取最新内容|转码失败，请重试|本章未完|加载下一页|请记住本站域名)/i;

  const RANK_BOARDS = [
    { value: 'week', label: '周榜', index: 0 },
    { value: 'month', label: '月榜', index: 1 },
    { value: 'total', label: '总榜', index: 2 },
  ];

  const GENRES = [
    { value: 'jingpin', label: '精品小说' },
    { value: 'xuanhuan', label: '玄幻魔法' },
    { value: 'xiuzhen', label: '武侠修真' },
    { value: 'lishi', label: '历史穿越' },
    { value: 'wangyou', label: '游戏竞技' },
    { value: 'dushi', label: '都市言情' },
    { value: 'kehuan', label: '科幻小说' },
    { value: 'nvpin', label: '女频小说' },
  ];
  const GENRE_SET = new Set(GENRES.map((g) => g.value));

  function cleanText(node) {
    return node ? Park.html.text(node).replace(/\s+/g, ' ').trim() : '';
  }

  function validBookId(raw) {
    const id = String(raw || '').trim();
    if (!/^\d{1,6}_[1-9]\d{0,9}$/.test(id)) {
      throw Park.error('NOT_FOUND', '作品编号无效');
    }
    return id;
  }

  function validChapterId(raw) {
    const cid = String(raw ?? '').trim();
    if (!/^\d{1,10}$/.test(cid)) {
      throw Park.error('NOT_FOUND', '章节编号无效');
    }
    return cid;
  }

  function parseBookHref(href) {
    if (!href) return '';
    try {
      const u = new URL(href, ORIGIN);
      if (u.origin !== ORIGIN) return '';
      const m = /^\/(\d{1,6}_[1-9]\d{0,9})\/?$/.exec(u.pathname);
      return m ? m[1] : '';
    } catch (_) {
      return '';
    }
  }

  function normalizeCover(src) {
    const raw = String(src || '').trim();
    if (!raw || NOCOVER_RE.test(raw)) return '';
    try {
      const u = new URL(raw, ORIGIN);
      if (u.origin !== ORIGIN || u.username || u.password) return '';
      if (!Park.url.parse(u.href, ORIGIN, ['biqu100.cc'])) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function sameOriginPath(href) {
    if (!href) return '';
    try {
      const u = new URL(href, ORIGIN);
      if (u.origin !== ORIGIN || u.username || u.password) return '';
      return u.pathname;
    } catch (_) {
      return '';
    }
  }

  function htmlToParagraphs(rawHtml) {
    const pieces = String(rawHtml || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<\/p\s*>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div\s*>/gi, '\n')
      .split(/\r?\n/);
    const out = [];
    for (const piece of pieces) {
      const line = Park.html
        .unescape(Park.html.strip(piece))
        .replace(/[\u00a0\u3000]+/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim();
      if (!line || AD_LINE_RE.test(line)) continue;
      out.push(line);
    }
    return out;
  }

  function extractContentParagraphs(doc) {
    const root = doc.querySelector('#content, .yd_text2, [itemprop="articleBody"]');
    if (!root) return { paragraphs: [], isPreload: false };
    const isPreload = Boolean(root.querySelector('.preload'));
    const copy = root.cloneNode(true);
    for (const junk of copy.querySelectorAll('script, style, .preload, .loadnextpage, .gcontent1, .chapter-source, ins')) {
      junk.remove();
    }
    const paragraphs = htmlToParagraphs(copy.innerHTML || '');
    return { paragraphs, isPreload };
  }

  function extractJsVar(html, name) {
    const re = new RegExp(`\\bvar\\s+${name}\\s*=\\s*["']([^"'\\\\]+)["']`);
    const m = re.exec(html);
    return m ? m[1].trim() : '';
  }

  function stripPageSuffix(title) {
    return String(title || '')
      .replace(/\s*[（(]\s*\d+\s*\/\s*\d+\s*[）)]\s*$/, '')
      .trim();
  }

  function parseDlCards(root) {
    if (!root) return [];
    const items = [];
    const seen = new Set();
    for (const dl of root.querySelectorAll('dl')) {
      const link = dl.querySelector('dd h3 a[href], dt a[href]');
      const id = parseBookHref(link?.getAttribute('href'));
      const title = cleanText(dl.querySelector('dd h3 a') || link);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      const author = cleanText(dl.querySelector('dd span[itemprop="author"], dd a[href^="/writter/"]'));
      const desc = cleanText(dl.querySelector('dd p[itemprop="description"], dd p'));
      const cover = normalizeCover(dl.querySelector('dt img')?.getAttribute('src'));
      items.push({
        id,
        title,
        authors: author ? [author] : [],
        subtitle: desc,
        cover,
        language: 'zh',
        mediaKind: 'novel',
        tags: [],
      });
    }
    return items;
  }

  function parseBookListRows(root, defaultCategory) {
    if (!root) return [];
    const items = [];
    const seen = new Set();
    for (const li of root.querySelectorAll('ul > li')) {
      if (li.classList.contains('t')) continue;
      const link = li.querySelector('.sm a[href]');
      const id = parseBookHref(link?.getAttribute('href'));
      const title = cleanText(link?.querySelector('b') || link);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      const author = cleanText(li.querySelector('.zz a, .zz'));
      const latest = cleanText(li.querySelector('.zj a, .zj'));
      const status = cleanText(li.querySelector('.zt'));
      const subtitleParts = [status, latest].filter(Boolean);
      items.push({
        id,
        title,
        authors: author ? [author] : [],
        subtitle: subtitleParts.join(' · '),
        category: defaultCategory || '',
        cover: '',
        language: 'zh',
        mediaKind: 'novel',
        tags: status ? [status] : [],
      });
    }
    return items;
  }

  function parsePagination(doc, page) {
    const hasNext = Boolean(
      doc.querySelector('link[rel="next"]') ||
      doc.querySelector('nav.pages a[title="下一页"], nav.pages a[aria-label="下一页"]')
    );
    let totalPages = page;
    for (const a of doc.querySelectorAll('nav.pages a[href]')) {
      const m = /\/page_(\d+)\.html(?:[?#]|$)/.exec(a.getAttribute('href') || '');
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > totalPages) totalPages = n;
      }
      const txt = Number(cleanText(a));
      if (Number.isFinite(txt) && txt > totalPages) totalPages = txt;
    }
    if (hasNext && totalPages <= page) totalPages = page + 1;
    return { hasNext, totalPages };
  }

  function feedPagePath(slug, page) {
    return page > 1 ? `/${slug}/page_${page}.html` : `/${slug}/`;
  }

  Park.register({
    i18n: {
      'zh-Hant': {
        '笔趣小说': '筆趣小說',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': '中文連載與精品小說站，支援排行榜、分類書庫、完本、搜尋、完整目錄與自動轉碼閱讀',
        '排行榜': '排行榜',
        '榜单': '榜單',
        '周榜': '週榜',
        '月榜': '月榜',
        '总榜': '總榜',
        '精品小说': '精品小說',
        '书库': '書庫',
        '分类': '分類',
        '题材': '題材',
        '完本': '完本',
        '玄幻魔法': '玄幻魔法',
        '武侠修真': '武俠修真',
        '历史穿越': '歷史穿越',
        '游戏竞技': '遊戲競技',
        '都市言情': '都市言情',
        '科幻小说': '科幻小說',
        '女频小说': '女頻小說',
        '搜索书名、作者或粘贴作品链接': '搜尋書名、作者或貼上作品連結',
        '小说目录为空或受限': '小說目錄為空或受限',
        '小说正文为空或受限': '小說正文為空或受限',
        '请选择章节': '請選擇章節',
        '搜索过于频繁，请 10 秒后再试': '搜尋過於頻繁，請 10 秒後再試',
        '笔趣小说返回 HTTP {status}': '筆趣小說傳回 HTTP {status}',
      },
      ja: {
        '笔趣小说': '筆趣小説',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': '中国語連載・厳選小説サイト。ランキング、ジャンル別一覧、完結作、検索、全章目次、自動本文取得に対応',
        '排行榜': 'ランキング',
        '榜单': '順位表',
        '周榜': '週間',
        '月榜': '月間',
        '总榜': '総合',
        '精品小说': '厳選小説',
        '书库': '書庫',
        '分类': 'ジャンル',
        '题材': 'カテゴリ',
        '完本': '完結',
        '玄幻魔法': 'ファンタジー',
        '武侠修真': '武侠・修真',
        '历史穿越': '歴史・転生',
        '游戏竞技': 'ゲーム・競技',
        '都市言情': '都市・恋愛',
        '科幻小说': 'SF',
        '女频小说': '女性向け',
        '搜索书名、作者或粘贴作品链接': '作品名・作者で検索、またはURLを貼り付け',
        '小说目录为空或受限': '目次が空または制限されています',
        '小说正文为空或受限': '本文が空または制限されています',
        '请选择章节': '章を選択してください',
        '搜索过于频繁，请 10 秒后再试': '検索が集中しています。10秒後にもう一度お試しください',
        '笔趣小说返回 HTTP {status}': '筆趣小説が HTTP {status} を返しました',
      },
      ko: {
        '笔趣小说': 'Biqu100 소설',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': '중국어 연재 및 엄선 소설 사이트. 랭킹, 장르별 서고, 완결작, 검색, 전체 목차 및 자동 본문 로딩 지원',
        '排行榜': '랭킹',
        '榜单': '순위',
        '周榜': '주간',
        '月榜': '월간',
        '总榜': '종합',
        '精品小说': '엄선 소설',
        '书库': '서고',
        '分类': '장르',
        '题材': '분류',
        '完本': '완결',
        '玄幻魔法': '판타지',
        '武侠修真': '무협·선협',
        '历史穿越': '역사·회귀',
        '游戏竞技': '게임·스포츠',
        '都市言情': '도시·로맨스',
        '科幻小说': 'SF',
        '女频小说': '여성향',
        '搜索书名、作者或粘贴作品链接': '제목, 작가 검색 또는 작품 링크 붙여넣기',
        '小说目录为空或受限': '소설 목차가 비어 있거나 제한됩니다',
        '小说正文为空或受限': '소설 본문이 비어 있거나 제한됩니다',
        '请选择章节': '장을 선택하세요',
        '搜索过于频繁，请 10 秒后再试': '검색 요청이 너무 잦습니다. 10초 후 다시 시도하세요',
        '笔趣小说返回 HTTP {status}': 'Biqu100이 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        '笔趣小说': 'Biqu100',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': 'Chinese serialized and curated novels with rankings, genres, completed books, search, full TOC, and chapter transcoding',
        '排行榜': 'Rankings',
        '榜单': 'Board',
        '周榜': 'Weekly',
        '月榜': 'Monthly',
        '总榜': 'All-time',
        '精品小说': 'Featured',
        '书库': 'Library',
        '分类': 'Genres',
        '题材': 'Genre',
        '完本': 'Completed',
        '玄幻魔法': 'Fantasy',
        '武侠修真': 'Wuxia & Xianxia',
        '历史穿越': 'Historical',
        '游戏竞技': 'Gaming',
        '都市言情': 'Urban & Romance',
        '科幻小说': 'Sci-Fi',
        '女频小说': 'Josei / Female Lead',
        '搜索书名、作者或粘贴作品链接': 'Search titles, authors, or paste a book URL',
        '小说目录为空或受限': 'Chapter list is empty or restricted',
        '小说正文为空或受限': 'Chapter text is empty or restricted',
        '请选择章节': 'Please choose a chapter',
        '搜索过于频繁，请 10 秒后再试': 'Searching too frequently; please try again in 10 seconds',
        '笔趣小说返回 HTTP {status}': 'Biqu100 returned HTTP {status}',
      },
      es: {
        '笔趣小说': 'Biqu100',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': 'Novelas serializadas y destacadas en chino con rankings, géneros, obras completas, búsqueda y lectura completa',
        '排行榜': 'Rankings',
        '榜单': 'Lista',
        '周榜': 'Semanal',
        '月榜': 'Mensual',
        '总榜': 'General',
        '精品小说': 'Destacadas',
        '书库': 'Biblioteca',
        '分类': 'Géneros',
        '题材': 'Género',
        '完本': 'Completas',
        '玄幻魔法': 'Fantasía',
        '武侠修真': 'Wuxia y Xianxia',
        '历史穿越': 'Histórica',
        '游戏竞技': 'Videojuegos',
        '都市言情': 'Urbana y romance',
        '科幻小说': 'Ciencia ficción',
        '女频小说': 'Público femenino',
        '搜索书名、作者或粘贴作品链接': 'Buscar título, autor o pegar enlace',
        '小说目录为空或受限': 'El índice está vacío o restringido',
        '小说正文为空或受限': 'El texto del capítulo está vacío o restringido',
        '请选择章节': 'Selecciona un capítulo',
        '搜索过于频繁，请 10 秒后再试': 'Demasiadas búsquedas seguidas; inténtalo de nuevo en 10 segundos',
        '笔趣小说返回 HTTP {status}': 'Biqu100 devolvió HTTP {status}',
      },
      ru: {
        '笔趣小说': 'Biqu100',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': 'Китайские новеллы: рейтинги, избранное, жанры, завершённые книги, поиск и чтение глав',
        '排行榜': 'Рейтинги',
        '榜单': 'Топ',
        '周榜': 'За неделю',
        '月榜': 'За месяц',
        '总榜': 'За всё время',
        '精品小说': 'Избранное',
        '书库': 'Библиотека',
        '分类': 'Жанры',
        '题材': 'Жанр',
        '完本': 'Завершённые',
        '玄幻魔法': 'Фэнтези',
        '武侠修真': 'Уся и Сянься',
        '历史穿越': 'История',
        '游戏竞技': 'Игры',
        '都市言情': 'Город и романтика',
        '科幻小说': 'Фантастика',
        '女频小说': 'Для женщин',
        '搜索书名、作者或粘贴作品链接': 'Поиск по названию, автору или ссылке',
        '小说目录为空或受限': 'Список глав пуст или недоступен',
        '小说正文为空或受限': 'Текст главы пуст или недоступен',
        '请选择章节': 'Выберите главу',
        '搜索过于频繁，请 10 秒后再试': 'Слишком частые запросы поиска; повторите через 10 секунд',
        '笔趣小说返回 HTTP {status}': 'Biqu100 вернул HTTP {status}',
      },
      ar: {
        '笔趣小说': 'Biqu100',
        '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读': 'روايات صينية متسلسلة ومختارة مع التصنيفات والقوائم والأعمال المكتملة والبحث وقراءة الفصول',
        '排行榜': 'التصنيفات',
        '榜单': 'القائمة',
        '周榜': 'أسبوعي',
        '月榜': 'شهري',
        '总榜': 'الإجمالي',
        '精品小说': 'المختارة',
        '书库': 'المكتبة',
        '分类': 'الأنواع',
        '题材': 'النوع',
        '完本': 'مكتملة',
        '玄幻魔法': 'خيال',
        '武侠修真': 'ووشيا وشيانشيا',
        '历史穿越': 'تاريخي',
        '游戏竞技': 'ألعاب',
        '都市言情': 'حضري ورومانسي',
        '科幻小说': 'خيال علمي',
        '女频小说': 'نسائي',
        '搜索书名、作者或粘贴作品链接': 'ابحث بالعنوان أو المؤلف أو الصق رابط الرواية',
        '小说目录为空或受限': 'قائمة الفصول فارغة أو مقيدة',
        '小说正文为空或受限': 'نص الفصل فارغ أو مقيد',
        '请选择章节': 'يرجى اختيار فصل',
        '搜索过于频繁，请 10 秒后再试': 'عمليات البحث متكررة جدًا؛ يرجى المحاولة مرة أخرى بعد 10 ثوانٍ',
        '笔趣小说返回 HTTP {status}': 'أعاد Biqu100 رمز HTTP {status}',
      },
    },

    key: 'biqu100',
    name: '笔趣小说',
    version: '0.0.2',
    minAppVersion: '0.13.6',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#0A7D3C',
    homepage: ORIGIN,
    domains: ['biqu100.cc'],
    description: '中文连载与精品小说站，支持排行榜、分类书库、完本、搜索、完整目录与自动转码阅读',
    network: {
      mode: 'auto',
      origin: ORIGIN,
      vpnHint: true,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    },
    idPattern: '^\\d{1,6}_[1-9]\\d{0,9}$',
    linkPatterns: ['(?:www\\.|m\\.)?biqu100\\.cc/(\\d{1,6}_[1-9]\\d{0,9})(?:/|$)'],
    searchPlaceholder: '搜索书名、作者或粘贴作品链接',
    defaultFeed: 'ranking',
    feeds: [
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'board',
            label: '榜单',
            type: 'select',
            default: 'week',
            values: RANK_BOARDS.map(({ value, label }) => ({ value, label })),
          },
        ],
      },
      { key: 'jingpin', label: '精品小说' },
      { key: 'library', label: '书库' },
      {
        key: 'categories',
        label: '分类',
        options: [
          {
            key: 'genre',
            label: '题材',
            type: 'select',
            default: 'xuanhuan',
            values: GENRES,
          },
        ],
      },
      { key: 'completed', label: '完本' },
    ],

    async getPage(path, options = {}) {
      const url = new URL(path, ORIGIN).href;
      const res = await this.http.get(url, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...(options.headers || {}),
        },
        ...options,
      });
      if (res.status === 404) {
        throw Park.error('NOT_FOUND', '内容不存在');
      }
      if (res.status < 200 || res.status >= 300) {
        throw Park.error('HTTP', '笔趣小说返回 HTTP {status}', { params: { status: res.status } });
      }
      return {
        url,
        html: res.body,
        doc: Park.html.parse(res.body),
      };
    },

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));

      if (key === 'ranking') {
        const boardKey = String(req.options?.board || 'week');
        const board = RANK_BOARDS.find((b) => b.value === boardKey) || RANK_BOARDS[0];
        const { doc } = await this.getPage('/paihangbang/');
        const sections = [...doc.querySelectorAll('section.fengtui_top')];
        const target = sections[board.index] || sections[0];
        if (!target) throw Park.error('PARSE', '站点返回了无效结果');
        return {
          items: parseDlCards(target),
          page: 1,
          totalPages: 1,
          hasNext: false,
        };
      }

      if (key === 'completed') {
        const { doc } = await this.getPage('/wanben/');
        const items = parseBookListRows(doc.querySelector('section.booklist'), '完本');
        const pager = parsePagination(doc, page);
        return { items, page: 1, ...pager };
      }

      if (key === 'library') {
        const { doc } = await this.getPage(feedPagePath('shuku', page));
        const items = parseBookListRows(doc.querySelector('section.booklist'), '');
        const pager = parsePagination(doc, page);
        return { items, page, ...pager };
      }

      let slug = '';
      let genreLabel = '';
      if (key === 'jingpin') {
        slug = 'jingpin';
        genreLabel = '精品小说';
      } else if (key === 'categories') {
        const requested = String(req.options?.genre || 'xuanhuan');
        if (!GENRE_SET.has(requested)) throw Park.error('CONFIG', '筛选参数无效');
        slug = requested;
        genreLabel = GENRES.find((g) => g.value === requested)?.label || '';
      } else {
        throw Park.error('CONFIG', '未知列表');
      }

      const { doc } = await this.getPage(feedPagePath(slug, page));
      const rows = parseBookListRows(doc.querySelector('section.booklist'), genreLabel);
      let items = rows;
      if (page === 1) {
        const featured = parseDlCards(doc.querySelector('section.fengtui'));
        if (featured.length) {
          const merged = [];
          const seen = new Set();
          for (const item of featured) {
            seen.add(item.id);
            merged.push({ ...item, category: genreLabel });
          }
          for (const item of rows) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            merged.push(item);
          }
          items = merged;
        }
      }
      const pager = parsePagination(doc, page);
      return { items, page, ...pager };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      let res = await this.http.post(`${ORIGIN}/home/search`, {
        readOnly: true,
        form: { action: 'search', q: keyword },
        headers: {
          Referer: `${ORIGIN}/`,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      // Single-hit searches redirect (302) directly to the book detail page.
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.location || res.headers?.Location || '';
        const redirectId = parseBookHref(loc);
        if (redirectId) {
          const page = await this.getPage(`/${redirectId}/`);
          res = { status: 200, body: page.html, url: page.url, headers: {} };
        }
      }
      if (res.status < 200 || res.status >= 300) {
        throw Park.error('HTTP', '笔趣小说返回 HTTP {status}', { params: { status: res.status } });
      }
      const body = String(res.body || '');
      if (/只能搜索一次|搜索过于频繁/.test(body)) {
        throw Park.error('RATE_LIMITED', '搜索过于频繁，请 10 秒后再试');
      }
      if (/没有搜到相关内容/.test(body)) {
        return { items: [], page: 1, totalPages: 1, hasNext: false };
      }
      const doc = Park.html.parse(body);
      const singleId = parseBookHref(res.url || doc.querySelector('link[rel="canonical"]')?.getAttribute('href'));
      const detailCard = doc.querySelector('article.jieshao');
      if (singleId && detailCard) {
        const title = cleanText(detailCard.querySelector('h1'));
        if (title) {
          const author = cleanText(
            detailCard.querySelector('.msg a[rel="author"], .msg a[href^="/writter/"], [itemprop="author"] [itemprop="name"]')
          );
          const desc = cleanText(detailCard.querySelector('.intro[itemprop="description"]') || detailCard.querySelector('.intro'));
          const cover = normalizeCover(detailCard.querySelector('.lf img')?.getAttribute('src'));
          const status = cleanText(detailCard.querySelector('.msg [itemprop="bookEdition"]'));
          return {
            items: [{
              id: singleId,
              title,
              authors: author ? [author] : [],
              subtitle: desc,
              cover,
              language: 'zh',
              mediaKind: 'novel',
              tags: status ? [status] : [],
            }],
            page: 1,
            totalPages: 1,
            hasNext: false,
          };
        }
      }
      const items = parseDlCards(doc.querySelector('main') || doc);
      return { items, page: 1, totalPages: 1, hasNext: false };
    },

    async detail(rawId) {
      const id = validBookId(rawId);
      const { doc, url } = await this.getPage(`/${id}/`);
      const article = doc.querySelector('article.jieshao');
      const title = cleanText(article?.querySelector('h1') || doc.querySelector('h1'));
      if (!title) throw Park.error('NOT_FOUND', '内容不存在');

      const cover = normalizeCover(article?.querySelector('.lf img')?.getAttribute('src'));
      const author = cleanText(
        article?.querySelector('.msg a[rel="author"], .msg a[href^="/writter/"], [itemprop="author"] [itemprop="name"]')
      );
      const status = cleanText(article?.querySelector('.msg [itemprop="bookEdition"]'));
      const uploaded =
        article?.querySelector('.msg time[itemprop="dateModified"]')?.getAttribute('datetime') ||
        cleanText(article?.querySelector('.msg time')) ||
        '';
      const latestChapter = cleanText(article?.querySelector('.msg a.latest-link'));

      let category = '';
      for (const a of doc.querySelectorAll('nav.place a[href]')) {
        const p = sameOriginPath(a.getAttribute('href'));
        const m = /^\/([a-z]+)\/$/.exec(p);
        if (m) {
          category = cleanText(a);
          break;
        }
      }

      const intro = cleanText(article?.querySelector('.intro[itemprop="description"]') || article?.querySelector('.intro'));
      const descParts = [
        intro,
        status ? `状态：${status}` : '',
        latestChapter ? `最新：${latestChapter}` : '',
      ].filter(Boolean);

      const muluSections = [...doc.querySelectorAll('section.mulu')];
      const fullToc =
        muluSections.find((s) => (s.getAttribute('aria-label') || '').includes('全部章节')) ||
        muluSections.find((s) => !s.querySelector('#newchapter') && /章节列表/.test(cleanText(s.querySelector('h2')))) ||
        muluSections.find((s) => !s.querySelector('#newchapter'));

      const chapters = [];
      const seenChap = new Set();
      const chapterRe = new RegExp(`^/${id}/(\\d+)\\.html$`);
      if (fullToc) {
        for (const a of fullToc.querySelectorAll('ul li a[href]')) {
          const p = sameOriginPath(a.getAttribute('href'));
          const cm = chapterRe.exec(p);
          const chTitle = cleanText(a);
          if (!cm || !chTitle || seenChap.has(cm[1])) continue;
          seenChap.add(cm[1]);
          chapters.push({ id: cm[1], title: chTitle });
        }
      }
      if (!chapters.length) {
        throw Park.error('PARSE', '小说目录为空或受限');
      }

      const related = [];
      const seenRel = new Set([id]);
      for (const a of doc.querySelectorAll('.tags a[href], section.mulu ul li a[href]')) {
        const relId = parseBookHref(a.getAttribute('href'));
        const relTitle = cleanText(a);
        if (!relId || !relTitle || seenRel.has(relId)) continue;
        seenRel.add(relId);
        related.push({
          id: relId,
          title: relTitle,
          authors: [],
          cover: '',
          language: 'zh',
          mediaKind: 'novel',
        });
        if (related.length >= 24) break;
      }

      const tagItems = [category, status].filter(Boolean).map((name) => ({ name, keyword: name }));

      return {
        id,
        title,
        cover,
        url,
        description: descParts.join('\n'),
        authors: author ? [author] : [],
        category,
        uploaded,
        language: 'zh',
        mediaKind: 'novel',
        chapters,
        singleChapterId: null,
        tags: tagItems.length ? [{ namespace: 'tag', label: '标签', tags: tagItems }] : [],
        related,
      };
    },

    async fetchAjaxChapter(articleId, chapterId, hash, referer) {
      const paragraphs = [];
      let nextpage = '';
      let pagehash = '';
      let title = '';
      const visited = new Set();

      for (let step = 0; step < 20; step++) {
        const key = `${nextpage}|${pagehash}`;
        if (visited.has(key)) break;
        visited.add(key);

        const form = {
          id: articleId,
          eKey: hash,
          cid: chapterId,
          basecid: chapterId,
        };
        if (nextpage) {
          form.nextpage = nextpage;
          if (pagehash) form.pagehash = pagehash;
        }

        const res = await this.http.post(`${ORIGIN}/home/index/ajaxchapter`, {
          readOnly: true,
          form,
          headers: {
            Referer: referer,
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
          },
        });
        if (res.status < 200 || res.status >= 300) {
          throw Park.error('HTTP', '笔趣小说返回 HTTP {status}', { params: { status: res.status } });
        }

        let payload;
        try {
          payload = JSON.parse(res.body);
        } catch (_) {
          throw Park.error('PARSE', '小说正文为空或受限');
        }
        if (!payload || payload.status !== 'success' || !payload.info) {
          break;
        }
        if (!title && payload.info.title) {
          title = stripPageSuffix(payload.info.title);
        }
        paragraphs.push(...htmlToParagraphs(payload.info.content || ''));

        const next = String(payload.nextpage || payload.info.nextpage || '').trim();
        const nextHash = String(payload.hash || payload.info.hash || '').trim();
        if (!next) break;
        nextpage = next;
        pagehash = nextHash;
      }

      return { title, paragraphs };
    },

    async textChapter(rawId, rawChapterId) {
      const id = validBookId(rawId);
      if (rawChapterId === undefined || rawChapterId === null || rawChapterId === '') {
        throw Park.error('CONFIG', '请选择章节');
      }
      const cid = validChapterId(rawChapterId);
      const firstPath = `/${id}/${cid}.html`;
      const { doc, html, url } = await this.getPage(firstPath);

      let title = stripPageSuffix(
        extractJsVar(html, 'chaptername') || cleanText(doc.querySelector('article.novel h1, h1'))
      );

      const first = extractContentParagraphs(doc);
      const paragraphs = [];

      if (first.isPreload || !first.paragraphs.length) {
        const articleId = extractJsVar(html, 'article_id') || id.split('_')[1];
        const chapterVar = extractJsVar(html, 'chapter_id') || cid;
        const hash = extractJsVar(html, 'hash');
        if (articleId && hash) {
          const ajax = await this.fetchAjaxChapter(articleId, chapterVar, hash, url);
          if (!title && ajax.title) title = ajax.title;
          paragraphs.push(...ajax.paragraphs);
        }
      } else {
        paragraphs.push(...first.paragraphs);

        // Follow intra-chapter static pagination (e.g. /41_41495/0_1.html).
        const seen = new Set([firstPath]);
        const subRe = new RegExp(`^/${id}/${cid}_(\\d+)\\.html$`);
        let curDoc = doc;
        for (let step = 0; step < 20; step++) {
          const nextLink = curDoc.querySelector('nav.pereview a[rel="next"]');
          const nextPath = sameOriginPath(nextLink?.getAttribute('href'));
          if (!nextPath || !subRe.test(nextPath) || seen.has(nextPath)) break;
          seen.add(nextPath);
          const { doc: subDoc } = await this.getPage(nextPath);
          const part = extractContentParagraphs(subDoc);
          if (part.paragraphs.length) {
            paragraphs.push(...part.paragraphs);
          }
          curDoc = subDoc;
        }
      }

      if (!paragraphs.length) {
        throw Park.error('PARSE', '小说正文为空或受限');
      }

      return {
        title: title || cid,
        paragraphs,
      };
    },
  });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {
  dimensions: [
    { key: 'search', label: '搜索关键词', hint: '输入书名或作者名' },
    { key: 'work', label: '作品连载', hint: '作品编号或详情链接' },
  ],
});
