/* 第一版主网：纯文本中文小说源，支持排行榜、分页书库、GET 搜索、多页目录与自定义镜像域名。 */
(function () {
  'use strict';

  const DEFAULT_ORIGIN = 'https://www.diyibanzhu.quest';
  const DECLARED_DOMAINS = [
    'diyibanzhu.quest',
    'diyibanzhu.me',
    'diyibanzhu.bz',
    'diyibanzhu.in',
    'diyibanzhu.top',
  ];
  const FEED_PATHS = {
    popular: '/book/rate_1.html',
    latest: '/book/index.html',
    new: '/book/rate_3.html',
    words: '/book/rate_4.html',
  };
  const RANK_BOARDS = [
    { value: 'click', label: '小说点击榜', tabIndex: 0 },
    { value: 'recommend', label: '小说推荐榜', tabIndex: 1 },
    { value: 'words', label: '小说字数榜', tabIndex: 2 },
  ];
  const AD_LINE_RE =
    /拉[倒到]底部可以下载安卓\s*APP|最新章节请访问\s*https?:\/\/|请记住本站域名|第一版主[网網].*(?:发布页|地址|APP|客户端)/i;

  function parseMirrorOrigin(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return DEFAULT_ORIGIN;
    const candidate = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : 'https://' + trimmed.replace(/^\/+/, '');
    let u;
    try {
      u = new URL(candidate);
    } catch (_) {
      throw Park.error('CONFIG', '镜像域名格式无效');
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      (u.pathname && u.pathname !== '/') ||
      u.search ||
      u.hash ||
      !Park.url.parse(u.origin + '/', u.origin + '/', [u.hostname])
    ) {
      throw Park.error('CONFIG', '镜像域名格式无效');
    }
    return u.origin;
  }

  function validNumericId(value, label) {
    const id = String(value || '').trim();
    if (!/^[1-9]\d{0,10}$/.test(id)) {
      throw Park.error('NOT_FOUND', label);
    }
    return id;
  }

  function sameOriginRelativePath(href, origin) {
    if (!href) return '';
    try {
      const u = new URL(href, origin);
      if (u.origin !== origin || u.username || u.password) return '';
      return u.pathname + u.search;
    } catch (_) {
      return '';
    }
  }

  function cleanText(node) {
    return node ? Park.html.text(node).replace(/\s+/g, ' ').trim() : '';
  }

  function extractChapterParagraphs(doc) {
    const root = doc.querySelector('#nr1') || doc.querySelector('.page-content .bd');
    if (!root) return [];
    const copy = root.cloneNode(true);
    for (const junk of copy.querySelectorAll('script, style, center.chapterPages, .chapterPages, .ad, ins')) {
      junk.remove();
    }
    const rawHtml = copy.innerHTML || '';
    const pieces = rawHtml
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

  Park.register({
    i18n: {
      'zh-Hant': {
        '第一版主网': '第一版主網',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': '中文成人小說站，支援人氣榜、排行榜、書庫分頁、搜尋、完整目錄與自訂鏡像網域',
        '人气榜': '人氣榜',
        '最新更新': '最新更新',
        '新书榜': '新書榜',
        '字数榜': '字數榜',
        '榜单': '榜單',
        '小说点击榜': '小說點擊榜',
        '小说推荐榜': '小說推薦榜',
        '小说字数榜': '小說字數榜',
        '镜像域名（留空使用默认域名）': '鏡像網域（留空使用預設網域）',
        '镜像域名格式无效': '鏡像網域格式無效',
        '搜索书名、作者或粘贴作品链接': '搜尋書名、作者或貼上作品連結',
        '小说目录为空或受限': '小說目錄為空或受限',
        '小说正文为空或受限': '小說正文為空或受限',
        '请选择章节': '請選擇章節',
        '第一版主网返回 HTTP {status}': '第一版主網傳回 HTTP {status}',
      },
      ja: {
        '第一版主网': '第一版主網',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': '中国語成人向け小説サイト。人気順、ランキング、検索、全章目次、カスタムミラーに対応',
        '人气榜': '人気順',
        '最新更新': '最新更新',
        '新书榜': '新着',
        '字数榜': '文字数順',
        '榜单': 'ランキング',
        '小说点击榜': '閲覧数ランキング',
        '小说推荐榜': 'おすすめランキング',
        '小说字数榜': '文字数ランキング',
        '镜像域名（留空使用默认域名）': 'ミラードメイン（空欄で既定を使用）',
        '镜像域名格式无效': 'ミラードメインの形式が無効です',
        '搜索书名、作者或粘贴作品链接': 'タイトル・作者で検索、またはURLを貼り付け',
        '小说目录为空或受限': '目次が空または制限されています',
        '小说正文为空或受限': '本文が空または制限されています',
        '请选择章节': '章を選択してください',
        '第一版主网返回 HTTP {status}': '第一版主網が HTTP {status} を返しました',
      },
      ko: {
        '第一版主网': 'Diyibanzhu',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': '중국어 성인 소설 사이트. 인기순, 랭킹, 검색, 전체 목차 및 사용자 지정 미러 도메인 지원',
        '人气榜': '인기순',
        '最新更新': '최신 업데이트',
        '新书榜': '신작',
        '字数榜': '글자 수 순',
        '榜单': '랭킹',
        '小说点击榜': '조회수 랭킹',
        '小说推荐榜': '추천 랭킹',
        '小说字数榜': '글자 수 랭킹',
        '镜像域名（留空使用默认域名）': '미러 도메인 (비우면 기본값 사용)',
        '镜像域名格式无效': '미러 도메인 형식이 올바르지 않습니다',
        '搜索书名、作者或粘贴作品链接': '제목, 작가 검색 또는 작품 링크 붙여넣기',
        '小说目录为空或受限': '소설 목차가 비어 있거나 제한됩니다',
        '小说正文为空或受限': '소설 본문이 비어 있거나 제한됩니다',
        '请选择章节': '장을 선택하세요',
        '第一版主网返回 HTTP {status}': 'Diyibanzhu가 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        '第一版主网': 'Diyibanzhu',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': 'Chinese adult novel site with popularity lists, rankings, search, full chapters and custom mirror domain support',
        '人气榜': 'Popular',
        '最新更新': 'Latest',
        '新书榜': 'New books',
        '字数榜': 'Word count',
        '榜单': 'Board',
        '小说点击榜': 'Most clicked',
        '小说推荐榜': 'Recommended',
        '小说字数榜': 'Longest',
        '镜像域名（留空使用默认域名）': 'Mirror domain (leave empty for default)',
        '镜像域名格式无效': 'Invalid mirror domain',
        '搜索书名、作者或粘贴作品链接': 'Search titles, authors or paste a book link',
        '小说目录为空或受限': 'Novel contents list is empty or restricted',
        '小说正文为空或受限': 'Chapter text is empty or restricted',
        '请选择章节': 'Select a chapter',
        '第一版主网返回 HTTP {status}': 'Diyibanzhu returned HTTP {status}',
      },
      es: {
        '第一版主网': 'Diyibanzhu',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': 'Sitio de novelas para adultos en chino con listas populares, rankings, búsqueda, índice completo y dominio espejo personalizado',
        '人气榜': 'Populares',
        '最新更新': 'Últimas',
        '新书榜': 'Novedades',
        '字数榜': 'Más largas',
        '榜单': 'Ranking',
        '小说点击榜': 'Más vistas',
        '小说推荐榜': 'Recomendadas',
        '小说字数榜': 'Por longitud',
        '镜像域名（留空使用默认域名）': 'Dominio espejo (vacío = predeterminado)',
        '镜像域名格式无效': 'Formato de dominio espejo no válido',
        '搜索书名、作者或粘贴作品链接': 'Busca títulos, autores o pega un enlace',
        '小说目录为空或受限': 'Índice vacío o restringido',
        '小说正文为空或受限': 'Texto del capítulo vacío o restringido',
        '请选择章节': 'Selecciona un capítulo',
        '第一版主网返回 HTTP {status}': 'Diyibanzhu devolvió HTTP {status}',
      },
      ru: {
        '第一版主网': 'Diyibanzhu',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': 'Китайский сайт романов для взрослых: рейтинги, поиск, полное оглавление и настройка зеркала',
        '人气榜': 'Популярные',
        '最新更新': 'Новые главы',
        '新书榜': 'Новинки',
        '字数榜': 'По объёму',
        '榜单': 'Рейтинг',
        '小说点击榜': 'По просмотрам',
        '小说推荐榜': 'Рекомендуемые',
        '小说字数榜': 'Самые длинные',
        '镜像域名（留空使用默认域名）': 'Зеркало (пусто — по умолчанию)',
        '镜像域名格式无效': 'Неверный формат домена зеркала',
        '搜索书名、作者或粘贴作品链接': 'Поиск по названию, автору или ссылке',
        '小说目录为空或受限': 'Оглавление пусто или доступ ограничен',
        '小说正文为空或受限': 'Текст главы пуст или доступ ограничен',
        '请选择章节': 'Выберите главу',
        '第一版主网返回 HTTP {status}': 'Diyibanzhu вернул HTTP {status}',
      },
      ar: {
        '第一版主网': 'Diyibanzhu',
        '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名': 'موقع روايات صينية للبالغين يدعم القوائم الشائعة والتصنيفات والبحث والفهرس الكامل ونطاقات المرآة المخصصة',
        '人气榜': 'الأكثر شعبية',
        '最新更新': 'أحدث التحديثات',
        '新书榜': 'كتب جديدة',
        '字数榜': 'حسب عدد الكلمات',
        '榜单': 'التصنيف',
        '小说点击榜': 'الأكثر قراءة',
        '小说推荐榜': 'موصى به',
        '小说字数榜': 'الأطول',
        '镜像域名（留空使用默认域名）': 'نطاق المرآة (اتركه فارغًا للافتراضي)',
        '镜像域名格式无效': 'صيغة نطاق المرآة غير صالحة',
        '搜索书名、作者或粘贴作品链接': 'ابحث بالعنوان أو المؤلف أو الصق رابط الكتاب',
        '小说目录为空或受限': 'فهرس الرواية فارغ أو مقيد',
        '小说正文为空或受限': 'نص الفصل فارغ أو مقيد',
        '请选择章节': 'اختر فصلاً',
        '第一版主网返回 HTTP {status}': 'أعاد Diyibanzhu حالة HTTP {status}',
      },
    },
    key: 'diyibanzhu',
    name: '第一版主网',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#C25B47',
    description: '中文成人小说站，支持人气榜、排行榜、书库分页、搜索、完整目录与自定义镜像域名',
    homepage: DEFAULT_ORIGIN,
    domains: DECLARED_DOMAINS,
    linkPatterns: ['diyibanzhu\\.[a-z0-9-]+/list/([1-9]\\d*)\\.html'],
    idPattern: '^[1-9]\\d{0,10}$',
    idExample: '26709',
    network: { mode: 'native', vpnHint: true },
    settings: [
      {
        key: 'mirrorDomain',
        type: 'text',
        label: '镜像域名（留空使用默认域名）',
        default: '',
      },
    ],
    rankings: [
      {
        key: 'popular',
        label: '人气榜',
        category: 'novel',
        section: 'site',
        metric: '站内人气',
        feed: 'popular',
      },
    ],
    defaultFeed: 'popular',
    feeds: [
      { key: 'popular', label: '人气榜' },
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'board',
            label: '榜单',
            type: 'select',
            default: 'click',
            values: RANK_BOARDS.map(({ value, label }) => ({ value, label })),
          },
        ],
      },
      { key: 'latest', label: '最新更新' },
      { key: 'new', label: '新书榜' },
      { key: 'words', label: '字数榜' },
    ],
    searchHint: '搜索书名、作者或粘贴作品链接',

    activeOrigin() {
      return parseMirrorOrigin(this.config?.mirrorDomain);
    },

    async getDoc(path, params) {
      if (!path.startsWith('/') || path.startsWith('//')) {
        throw Park.error('CONFIG', '页面路径无效');
      }
      const origin = this.activeOrigin();
      const res = await this.http.get(origin + path, {
        params,
        timeout: 20000,
        mode: 'native',
      });
      if (res.status === 404) throw Park.error('NOT_FOUND', '内容不存在');
      if (!res.ok) {
        throw Park.error('HTTP', '第一版主网返回 HTTP {status}', {
          status: res.status,
          params: { status: res.status },
        });
      }
      if (res.body.length > 4 * 1024 * 1024) {
        throw Park.error('PARSE', '站点返回了无效结果');
      }
      return { html: res.body, doc: Park.html.parse(res.body), origin };
    },

    parseBookList(doc) {
      const items = [];
      const seen = new Set();
      for (const li of doc.querySelectorAll('.book-all-list li, li.column-2')) {
        const a = li.querySelector('a.name[href*="/list/"]') || li.querySelector('a[href^="/list/"]');
        if (!a) continue;
        const m = /^\/list\/([1-9]\d*)\.html(?:[?#]|$)/.exec(a.getAttribute('href') || '');
        if (!m || seen.has(m[1])) continue;
        const title = cleanText(a);
        if (!title) continue;
        seen.add(m[1]);

        const infoEl = li.querySelector('p.info');
        const authorEl = infoEl?.querySelector('a.author');
        let author = cleanText(authorEl);
        if (!author && infoEl) {
          const infoTxt = cleanText(infoEl);
          const am = /作者[：:]\s*([^\s字]+(?:\s+[^\s字]+)*?)(?:\s+字数|$)/.exec(infoTxt);
          if (am) author = am[1].trim();
        }
        const words = cleanText(li.querySelector('.words'));
        const updateTitle = cleanText(li.querySelector('p.update a'));
        const dateSpan = li.querySelector('.right > span');
        const dateOrStatus = cleanText(dateSpan);
        const uploaded = /^\d{4}-\d{2}-\d{2}$/.test(dateOrStatus) ? dateOrStatus : '';
        const subtitleParts = [
          updateTitle,
          words,
          !uploaded && dateOrStatus ? dateOrStatus : '',
        ].filter(Boolean);

        items.push({
          id: m[1],
          title,
          authors: author ? [author] : [],
          subtitle: subtitleParts.join(' · '),
          uploaded,
          cover: '',
          language: 'zh',
          mediaKind: 'novel',
          tags: [],
        });
      }
      return items;
    },

    parsePager(doc, origin, page, allowedPrefix) {
      const box = doc.querySelector('.pagelistbox');
      if (!box) return { totalPages: page, hasNext: false, cursor: null };
      const boxText = cleanText(box);
      let totalPages = page;
      const tm = /共\s*(\d+)\s*页/.exec(boxText);
      if (tm) totalPages = Math.max(totalPages, Number(tm[1]));

      let nextCursor = '';
      const nextA = box.querySelector('a.nextPage[href]');
      if (nextA) {
        nextCursor = sameOriginRelativePath(nextA.getAttribute('href'), origin);
      }
      if (!nextCursor) {
        for (const a of box.querySelectorAll('a[href]')) {
          if (cleanText(a) === String(page + 1)) {
            nextCursor = sameOriginRelativePath(a.getAttribute('href'), origin);
            break;
          }
        }
      }
      if (!nextCursor) {
        for (const a of box.querySelectorAll('a[href]')) {
          const rel = sameOriginRelativePath(a.getAttribute('href'), origin);
          if (rel.endsWith(`_${page + 1}.html`)) {
            nextCursor = rel;
            break;
          }
        }
      }
      if (nextCursor && allowedPrefix && !nextCursor.startsWith(allowedPrefix)) {
        nextCursor = '';
      }
      for (const a of box.querySelectorAll('a[href]')) {
        const em = /_(\d+)\.html$/.exec(a.getAttribute('href') || '');
        if (em) totalPages = Math.max(totalPages, Number(em[1]));
      }
      return {
        totalPages,
        hasNext: !!nextCursor,
        cursor: nextCursor || null,
      };
    },

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (key === 'ranking') {
        const boardKey = String(req.options?.board || 'click');
        const board = RANK_BOARDS.find((b) => b.value === boardKey);
        if (!board) throw Park.error('CONFIG', '未知榜单');
        if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
        const { doc } = await this.getDoc('/rank.html');
        const switcher = doc.querySelector('.rank-switch');
        const lists = switcher ? [...switcher.querySelectorAll('.bd > ul.list')] : [];
        const ul = lists[board.tabIndex];
        if (!ul) throw Park.error('PARSE', '站点返回了无效结果');
        const items = [];
        const seen = new Set();
        for (const li of ul.querySelectorAll('li')) {
          const a = li.querySelector('a[href^="/list/"]');
          const m = a && /^\/list\/([1-9]\d*)\.html(?:[?#]|$)/.exec(a.getAttribute('href') || '');
          const title = cleanText(a);
          if (!m || !title || seen.has(m[1])) continue;
          seen.add(m[1]);
          const author = cleanText(li.querySelector('dt')).replace(/^\[|\]$/g, '').trim();
          items.push({
            id: m[1],
            title,
            authors: author ? [author] : [],
            subtitle: '',
            cover: '',
            language: 'zh',
            mediaKind: 'novel',
            tags: [],
          });
        }
        return { items, page: 1, totalPages: 1, hasNext: false };
      }

      const initialPath = FEED_PATHS[key];
      if (!initialPath) throw Park.error('CONFIG', '未知列表');
      const path =
        page > 1 && typeof req.cursor === 'string' && /^\/book\/[a-z0-9_]+\.html$/i.test(req.cursor)
          ? req.cursor
          : initialPath;
      const { doc, origin } = await this.getDoc(path);
      const items = this.parseBookList(doc);
      const pager = this.parsePager(doc, origin, page, '/book/');
      return { items, page, ...pager };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      let result;
      if (
        page > 1 &&
        typeof req.cursor === 'string' &&
        /^\/search_top_[^?#\s]+\.html$/i.test(req.cursor)
      ) {
        result = await this.getDoc(req.cursor);
      } else {
        result = await this.getDoc('/wap.php', {
          action: 'search',
          objectType: '2',
          wd: keyword,
        });
      }
      const { doc, origin } = result;
      const items = this.parseBookList(doc);
      const pager = this.parsePager(doc, origin, page, '/search_top_');
      return { items, page, ...pager };
    },

    parseChapterItems(doc) {
      const blocks = [...doc.querySelectorAll('.chapter-list')];
      let target =
        blocks.find((b) => /章节列表|章節列表/.test(cleanText(b.querySelector('.hd')))) ||
        (blocks.length > 1 ? blocks[blocks.length - 1] : blocks[0]);
      if (!target) return [];
      const out = [];
      for (const a of target.querySelectorAll('ul.list li a[href^="/view/"]')) {
        const m = /^\/view\/([1-9]\d*)\.html(?:[?#]|$)/.exec(a.getAttribute('href') || '');
        const title = cleanText(a);
        if (!m || !title) continue;
        out.push({ id: m[1], title });
      }
      return out;
    },

    async detail(rawId) {
      const id = validNumericId(rawId, '作品编号无效');
      const { doc, origin } = await this.getDoc(`/list/${id}.html`);
      const title = cleanText(doc.querySelector('.detail h1') || doc.querySelector('h1'));
      if (!title) throw Park.error('NOT_FOUND', '内容不存在');

      const infoText = cleanText(doc.querySelector('.detail p.info'));
      const author = (/作者[：:]\s*([^\s类型字人气]+)/.exec(infoText)?.[1] || '').trim();
      const genre = (/类型[：:]\s*([^\s字人气]+)/.exec(infoText)?.[1] || '').trim();
      const words = (/字数[：:]\s*(\d+)/.exec(infoText)?.[1] || '').trim();
      const status = cleanText(doc.querySelector('.detail .status')).replace(/[•·]+$/g, '').trim();
      const intro = cleanText(doc.querySelector('.book-intro .bd'));
      const descParts = [
        intro,
        words ? `字数：${words}` : '',
        status ? `状态：${status}` : '',
      ].filter(Boolean);

      const imgSrc = doc.querySelector('.detail .left img')?.getAttribute('src') || '';
      let cover = '';
      if (imgSrc && !/jipin-default\.jpg/i.test(imgSrc)) {
        try {
          const u = new URL(imgSrc, origin);
          if (Park.url.parse(u.href, origin, [u.hostname])) cover = u.href;
        } catch (_) {
          cover = '';
        }
      }

      // Collect complete chapter list across paginated /list/<id>_<total>_<page>.html pages.
      const chapters = [];
      const seenChap = new Set();
      const pushChapters = (rows) => {
        for (const ch of rows) {
          if (seenChap.has(ch.id)) continue;
          seenChap.add(ch.id);
          chapters.push(ch);
        }
      };
      pushChapters(this.parseChapterItems(doc));

      const extraPages = [];
      const seenPages = new Set([`/list/${id}.html`]);
      const pagePrefixRe = new RegExp(`^/list/${id}_\\d+_(\\d+)\\.html$`);
      for (const opt of doc.querySelectorAll('.mod.page select[name="pagelist"] option[value]')) {
        const rel = sameOriginRelativePath(opt.getAttribute('value'), origin);
        const pm = pagePrefixRe.exec(rel);
        if (!pm || Number(pm[1]) <= 1 || seenPages.has(rel)) continue;
        seenPages.add(rel);
        extraPages.push({ page: Number(pm[1]), path: rel });
      }
      extraPages.sort((a, b) => a.page - b.page);
      const cappedPages = extraPages.slice(0, 59);
      if (cappedPages.length) {
        const fetched = await Park.utils.mapLimit(cappedPages, 4, async (entry) => {
          const { doc: pageDoc } = await this.getDoc(entry.path);
          return this.parseChapterItems(pageDoc);
        });
        for (const rows of fetched) pushChapters(rows);
      }

      if (!chapters.length) {
        throw Park.error('PARSE', '小说目录为空或受限');
      }

      const related = [];
      const seenRel = new Set([id]);
      for (const a of doc.querySelectorAll('.column-list p.name a[href^="/list/"]')) {
        const m = /^\/list\/([1-9]\d*)\.html(?:[?#]|$)/.exec(a.getAttribute('href') || '');
        const rTitle = cleanText(a);
        if (!m || !rTitle || seenRel.has(m[1])) continue;
        seenRel.add(m[1]);
        related.push({
          id: m[1],
          title: rTitle,
          authors: [],
          cover: '',
          language: 'zh',
          mediaKind: 'novel',
        });
      }

      return {
        id,
        title,
        cover,
        url: `${origin}/list/${id}.html`,
        description: descParts.join('\n'),
        authors: author ? [author] : [],
        category: genre,
        language: 'zh',
        mediaKind: 'novel',
        chapters,
        singleChapterId: null,
        tags: [],
        related,
      };
    },

    async textChapter(rawId, rawChapterId) {
      validNumericId(rawId, '作品编号无效');
      if (!rawChapterId) throw Park.error('CONFIG', '请选择章节');
      const cid = validNumericId(rawChapterId, '章节编号无效');
      const { doc, origin } = await this.getDoc(`/view/${cid}.html`);
      const title = cleanText(doc.querySelector('.page-title, h1'));
      const paragraphs = extractChapterParagraphs(doc);

      // Follow intra-chapter pagination (<center class="chapterPages">) if present.
      const subPages = [];
      const seenSub = new Set([`/view/${cid}.html`]);
      const subRe = new RegExp(`^/view/${cid}_(\\d+)\\.html$`);
      for (const a of doc.querySelectorAll('.chapterPages a[href]')) {
        const rel = sameOriginRelativePath(a.getAttribute('href'), origin);
        const sm = subRe.exec(rel);
        if (!sm || seenSub.has(rel)) continue;
        seenSub.add(rel);
        subPages.push({ idx: Number(sm[1]), path: rel });
      }
      subPages.sort((a, b) => a.idx - b.idx);
      for (const sub of subPages.slice(0, 20)) {
        const { doc: subDoc } = await this.getDoc(sub.path);
        paragraphs.push(...extractChapterParagraphs(subDoc));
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
    { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
    { key: 'work', label: '作品连载', hint: '作品编号或详情链接' },
  ],
});
