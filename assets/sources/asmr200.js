/* ASMR Online (asmr-200 / Kikoeru): 同人音声与 ASMR 作品库，支持多层目录与外挂字幕。 */
(function () {
  'use strict';

  const MIRRORS = ['asmr-200.com', 'asmr-100.com', 'asmr-300.com', 'asmr.one'];
  const DEFAULT_MIRROR = 'asmr-200.com';
  const PAGE_SIZE = 20;
  const ORDER_VALUES = [
    'dl_count',
    'release',
    'create_date',
    'rate_average_2dp',
    'review_count',
    'price',
    'nsfw',
    'random',
  ];
  const AUDIO_EXTS = ['mp3', 'm4a', 'wav', 'flac', 'aac', 'ogg', 'opus'];
  const VIDEO_EXTS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'm3u8'];
  const SUBTITLE_EXTS = ['lrc', 'vtt', 'srt'];
  const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];
  const TEXT_EXTS = ['txt', 'md'];

  const ORDER_LABELS = [
    { value: 'dl_count', label: '热门' },
    { value: 'release', label: '最新发售' },
    { value: 'create_date', label: '最新收录' },
    { value: 'rate_average_2dp', label: '好评' },
    { value: 'review_count', label: '评论数' },
    { value: 'nsfw', label: 'R18 优先' },
    { value: 'random', label: '随机' },
  ];

  const feedOptions = (includeSubtitle = true) => [
    ...(includeSubtitle
      ? [{
          key: 'subtitle',
          label: '字幕',
          default: '0',
          values: [
            { value: '0', label: '全部' },
            { value: '1', label: '仅带字幕' },
          ],
        }]
      : []),
    {
      key: 'sort',
      label: '排序方向',
      default: 'desc',
      values: [
        { value: 'desc', label: '降序' },
        { value: 'asc', label: '升序' },
      ],
    },
  ];

  const subtitledFeedOptions = () => [
    {
      key: 'order',
      label: '排序',
      default: 'release',
      values: ORDER_LABELS,
    },
    {
      key: 'sort',
      label: '排序方向',
      default: 'desc',
      values: [
        { value: 'desc', label: '降序' },
        { value: 'asc', label: '升序' },
      ],
    },
  ];

  const searchFilters = [
    { key: 'order', label: '排序', default: 'dl_count', values: ORDER_LABELS },
    {
      key: 'sort',
      label: '排序方向',
      default: 'desc',
      values: [
        { value: 'desc', label: '降序' },
        { value: 'asc', label: '升序' },
      ],
    },
    {
      key: 'subtitle',
      label: '字幕',
      default: '0',
      values: [
        { value: '0', label: '全部' },
        { value: '1', label: '仅带字幕' },
      ],
    },
  ];

  const trackCache = Park.utils.lruMap(32);

  function normalizeId(raw) {
    const s = String(raw || '').trim();
    const m = /^(?:[RrBbVv][Jj])?0*(\d{4,12})$/.exec(s);
    if (!m) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
    return String(Number(m[1]));
  }

  function formatRjCode(id, sourceId) {
    const raw = String(sourceId || '').trim().toUpperCase();
    if (/^(?:RJ|BJ|VJ)\d{4,12}$/.test(raw)) return raw;
    const digits = String(id || '').replace(/\D+/g, '');
    if (!digits) return '';
    return 'RJ' + (digits.length >= 6 ? digits : digits.padStart(6, '0'));
  }

  function formatDuration(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return '';
    const total = Math.round(n);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (v) => String(v).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function fileExt(nameOrUrl) {
    const clean = String(nameOrUrl || '').split(/[?#]/)[0];
    const dot = clean.lastIndexOf('.');
    if (dot < 0 || dot === clean.length - 1) return '';
    return clean.slice(dot + 1).toLowerCase();
  }

  function stripMediaBaseName(name) {
    let base = String(name || '').trim().toLowerCase();
    base = base.replace(/\.(?:lrc|vtt|srt)$/i, '');
    base = base.replace(/\.(?:mp3|m4a|wav|flac|aac|ogg|opus|mp4|m4v|webm|mov|mkv)$/i, '');
    base = base.replace(/(?:[._-]?(?:chs|cht|zh|cn|jp|ja|en|sub|subs|字幕|简|繁|中文|日文))+$/i, '');
    return base.trim();
  }

  function detectSubtitleLang(name) {
    const s = String(name || '').toLowerCase();
    if (/(?:chs|cht|zh|cn|中文|简体|繁体|繁體|汉化|漢化|双语|雙語)/.test(s)) return 'zh';
    if (/(?:jpn|jp|ja|日文|日本語)/.test(s)) return 'ja';
    if (/(?:eng|en|英文|english)/.test(s)) return 'en';
    if (/(?:kor|ko|韩文|한국어)/.test(s)) return 'ko';
    return '';
  }

  function publicUrl(raw, base) {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    let u;
    try {
      u = new URL(raw.trim(), base);
    } catch (_) {
      return '';
    }
    return Park.url.parse(u.href, base, [u.hostname]) ? u.href : '';
  }

  function classifyNode(raw) {
    const rawType = String(raw?.type || '').toLowerCase();
    if (rawType === 'folder') return 'directory';
    const ext = fileExt(raw?.title) || fileExt(raw?.mediaStreamUrl) || fileExt(raw?.mediaDownloadUrl);
    if (SUBTITLE_EXTS.includes(ext)) return 'subtitle';
    if (VIDEO_EXTS.includes(ext)) return 'video';
    if (AUDIO_EXTS.includes(ext) || rawType === 'audio') return 'audio';
    if (IMAGE_EXTS.includes(ext) || rawType === 'image') return 'image';
    if (TEXT_EXTS.includes(ext) || rawType === 'text') return 'script';
    return 'other';
  }

  function buildTrackIndex(rawNodes, apiBase) {
    const dirs = new Map();
    const files = new Map();
    const allSubtitles = [];

    const firstPass = (nodes, dirId) => {
      if (!Array.isArray(nodes)) return;
      const entries = [];
      for (let idx = 0; idx < nodes.length; idx++) {
        const node = nodes[idx];
        if (!node || typeof node !== 'object') continue;
        const kind = classifyNode(node);
        const title = String(node.title || '').trim() || `Item ${idx + 1}`;
        if (kind === 'directory') {
          const childDirId = dirId === '/' ? `dir:${idx}` : `${dirId}/${idx}`;
          entries.push({
            id: childDirId,
            name: title,
            type: 'directory',
            childrenComplete: false,
          });
          firstPass(node.children || [], childDirId);
        } else {
          const id = String(node.hash || `${dirId}:${idx}`).trim();
          const streamUrl = publicUrl(node.mediaStreamUrl, apiBase);
          const downloadUrl = publicUrl(node.mediaDownloadUrl, apiBase);
          const lowUrl = publicUrl(node.streamLowQualityUrl, apiBase);
          const ext = fileExt(title) || fileExt(streamUrl) || fileExt(downloadUrl);
          const subLang = kind === 'subtitle' ? detectSubtitleLang(title) : '';
          const entry = {
            id,
            name: title,
            type: kind,
            ...(Number(node.duration) > 0 ? { duration: formatDuration(node.duration) } : {}),
            ...(subLang ? { subtitleLanguage: subLang } : {}),
          };
          entries.push(entry);
          files.set(id, {
            id,
            name: title,
            type: kind,
            ext,
            streamUrl,
            downloadUrl,
            lowUrl,
            duration: Number(node.duration) || 0,
            subtitleLanguage: subLang,
          });
          if (kind === 'subtitle') {
            allSubtitles.push({ id, dirId, base: stripMediaBaseName(title), name: title.toLowerCase() });
          }
        }
      }
      // Link sibling subtitles to audio/video tracks by normalized base name.
      const dirSubs = entries.filter((e) => e.type === 'subtitle');
      for (const item of entries) {
        if (item.type !== 'audio' && item.type !== 'video') continue;
        const base = stripMediaBaseName(item.name);
        if (!base) continue;
        const matched = [];
        for (const sub of dirSubs) {
          if (stripMediaBaseName(sub.name) === base) matched.push(sub.id);
        }
        if (!matched.length && allSubtitles.length) {
          for (const sub of allSubtitles) {
            if (sub.base === base) matched.push(sub.id);
          }
        }
        if (matched.length) item.subtitleIds = matched;
      }
      dirs.set(dirId, entries);
    };

    firstPass(rawNodes, '/');
    return { dirs, files };
  }

  Park.register({
    i18n: {
      'zh-Hant': {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': '同人音聲與 ASMR 作品庫，支援多層目錄與外掛字幕',
        '镜像线路': '鏡像線路',
        '选择可访问的 ASMR Online 镜像站点': '選擇可存取的 ASMR Online 鏡像站點',
        '最新发售': '最新發售',
        '最新收录': '最新收錄',
        '带字幕': '帶字幕',
        '仅带字幕': '僅帶字幕',
        '排序方向': '排序方向',
        '降序': '降冪',
        '升序': '升冪',
        '好评': '好評',
        '评论数': '評論數',
        'R18 优先': 'R18 優先',
        '随机': '隨機',
        '字幕': '字幕',
        '社团': '社團',
        '声优': '聲優',
        '原音质': '原音質',
        '流畅 (M4A)': '流暢 (M4A)',
        '输入作品、社团、声优或标签关键词': '輸入作品、社團、聲優或標籤關鍵詞',
      },
      ja: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': '同人音声・ASMR アーカイブ。階層フォルダと外部字幕に対応',
        '镜像线路': 'ミラーサーバー',
        '选择可访问的 ASMR Online 镜像站点': '接続可能な ASMR Online ミラーを選択',
        '最新发售': '発売日順',
        '最新收录': '追加日順',
        '带字幕': '字幕あり',
        '仅带字幕': '字幕ありのみ',
        '排序方向': '並び順',
        '降序': '降順',
        '升序': '昇順',
        '好评': '高評価',
        '评论数': 'レビュー数',
        'R18 优先': 'R18 優先',
        '随机': 'ランダム',
        '字幕': '字幕',
        '社团': 'サークル',
        '声优': '声優',
        '原音质': 'オリジナル音質',
        '流畅 (M4A)': '軽量 (M4A)',
        '输入作品、社团、声优或标签关键词': '作品名・サークル・声優・タグを入力',
      },
      ko: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': '동인 음성 및 ASMR 라이브러리. 다중 폴더와 외부 자막 지원',
        '镜像线路': '미러 서버',
        '选择可访问的 ASMR Online 镜像站点': '접속 가능한 ASMR Online 미러 선택',
        '最新发售': '최신 발매',
        '最新收录': '최신 등록',
        '带字幕': '자막 포함',
        '仅带字幕': '자막 포함만',
        '排序方向': '정렬 방향',
        '降序': '내림차순',
        '升序': '오름차순',
        '好评': '평점순',
        '评论数': '리뷰수',
        'R18 优先': 'R18 우선',
        '随机': '랜덤',
        '字幕': '자막',
        '社团': '서클',
        '声优': '성우',
        '原音质': '원본 음질',
        '流畅 (M4A)': '가벼운 음질 (M4A)',
        '输入作品、社团、声优或标签关键词': '작품, 서클, 성우 또는 태그 키워드 입력',
      },
      en: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': 'Doujin voice and ASMR library with nested folders and external subtitles',
        '镜像线路': 'Mirror host',
        '选择可访问的 ASMR Online 镜像站点': 'Choose an accessible ASMR Online mirror',
        '最新发售': 'Release date',
        '最新收录': 'Recently added',
        '带字幕': 'Subtitled',
        '仅带字幕': 'Subtitled only',
        '排序方向': 'Order',
        '降序': 'Descending',
        '升序': 'Ascending',
        '好评': 'Top rated',
        '评论数': 'Reviews',
        'R18 优先': 'NSFW first',
        '随机': 'Random',
        '字幕': 'Subtitles',
        '社团': 'Circle',
        '声优': 'Voice actor',
        '原音质': 'Original quality',
        '流畅 (M4A)': 'Low bandwidth (M4A)',
        '输入作品、社团、声优或标签关键词': 'Enter work, circle, VA, or tag keywords',
      },
      es: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': 'Biblioteca de audios doujin y ASMR con carpetas anidadas y subtítulos',
        '镜像线路': 'Servidor espejo',
        '选择可访问的 ASMR Online 镜像站点': 'Elige un espejo accesible de ASMR Online',
        '最新发售': 'Fecha de lanzamiento',
        '最新收录': 'Añadidos recientemente',
        '带字幕': 'Con subtítulos',
        '仅带字幕': 'Solo con subtítulos',
        '排序方向': 'Dirección',
        '降序': 'Descendente',
        '升序': 'Ascendente',
        '好评': 'Mejor valorados',
        '评论数': 'Reseñas',
        'R18 优先': 'R18 primero',
        '随机': 'Aleatorio',
        '字幕': 'Subtítulos',
        '社团': 'Círculo',
        '声优': 'Actor de voz',
        '原音质': 'Calidad original',
        '流畅 (M4A)': 'Fluido (M4A)',
        '输入作品、社团、声优或标签关键词': 'Introduce palabras clave de obra, círculo, voz o etiqueta',
      },
      ru: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': 'Библиотека додзин-аудио и ASMR с папками и внешними субтитрами',
        '镜像线路': 'Зеркало',
        '选择可访问的 ASMR Online 镜像站点': 'Выберите доступное зеркало ASMR Online',
        '最新发售': 'Дата выхода',
        '最新收录': 'Недавно добавленные',
        '带字幕': 'С субтитрами',
        '仅带字幕': 'Только с субтитрами',
        '排序方向': 'Порядок',
        '降序': 'По убыванию',
        '升序': 'По возрастанию',
        '好评': 'По рейтингу',
        '评论数': 'По отзывам',
        'R18 优先': 'Сначала R18',
        '随机': 'Случайно',
        '字幕': 'Субтитры',
        '社团': 'Кружок',
        '声优': 'Сэйю',
        '原音质': 'Оригинал',
        '流畅 (M4A)': 'Экономный (M4A)',
        '输入作品、社团、声优或标签关键词': 'Введите название, кружок, сэйю или тег',
      },
      ar: {
        '同人音声与 ASMR 作品库，支持多层目录与外挂字幕': 'مكتبة صوتيات ASMR مع مجلدات متعددة وترجمات خارجية',
        '镜像线路': 'خادم بديل',
        '选择可访问的 ASMR Online 镜像站点': 'اختر خادماً متاحاً لـ ASMR Online',
        '最新发售': 'تاريخ الإصدار',
        '最新收录': 'المضافة حديثاً',
        '带字幕': 'مترجم',
        '仅带字幕': 'المترجم فقط',
        '排序方向': 'اتجاه الفرز',
        '降序': 'تنازلي',
        '升序': 'تصاعدي',
        '好评': 'الأعلى تقييماً',
        '评论数': 'عدد المراجعات',
        'R18 优先': 'R18 أولاً',
        '随机': 'عشوائي',
        '字幕': 'الترجمة',
        '社团': 'الدائرة',
        '声优': 'مؤدي الصوت',
        '原音质': 'الجودة الأصلية',
        '流畅 (M4A)': 'خفيف (M4A)',
        '输入作品、社团、声优或标签关键词': 'أدخل اسم العمل أو الدائرة أو المؤدي أو الوسم',
      },
    },
    key: 'asmr200',
    name: 'ASMR Online',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'voice',
    category: 'asmr',
    color: '#6C5CE7',
    description: '同人音声与 ASMR 作品库，支持多层目录与外挂字幕',
    homepage: 'https://asmr-200.com/works',
    domains: MIRRORS,
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: 'https://asmr-200.com' },
    account: {
      type: 'password',
      title: '登录',
      hint: '登录后可使用原站账号功能',
      loginUrl: 'https://asmr-200.com/login',
      cookieUrl: 'https://asmr-200.com',
      localStorageKeys: ['jwt-token'],
      fields: [
        { key: 'username', label: '账号' },
        { key: 'password', label: '密码', secret: true },
      ],
      async login(values) {
        if (values && (values.username || values.password)) {
          const name = String(values.username || '').trim();
          const password = String(values.password || '');
          if (!name || !password) throw Park.error('LOGIN_REQUIRED', '需要登录');
          const res = await this.http.post(this.apiBase() + '/api/auth/me', {
            json: { name, password },
            headers: {
              Accept: 'application/json',
              Origin: this.siteBase(),
              Referer: this.siteBase() + '/',
            },
          });
          if (!res.ok) throw Park.error('LOGIN_REQUIRED', '需要登录');
          const data = res.json();
          const token = String(data?.token || '').trim();
          if (!token) throw Park.error('LOGIN_REQUIRED', '需要登录');
          const display = String(data?.user?.name || name);
          this.store.set('account', { name: display, token });
          return { name: display };
        }
        const token = String(values?.['jwt-token'] || '').replace(/^__q_strn\|/, '').trim();
        if (token) {
          this.store.set('account', { name: '', token });
          const st = await this.account.status.call(this);
          if (!st.loggedIn) {
            this.store.set('account', null);
            throw Park.error('LOGIN_REQUIRED', '需要登录');
          }
          return { name: st.name };
        }
        throw Park.error('LOGIN_REQUIRED', '需要登录');
      },
      async logout() {
        this.store.set('account', null);
        await this.cookies.clear(this.siteBase());
      },
      async status() {
        const saved = this.store.get('account');
        if (!saved || !saved.token) {
          return { loggedIn: false, configured: false, name: '' };
        }
        try {
          const res = await this.http.get(this.apiBase() + '/api/auth/me', {
            headers: {
              Accept: 'application/json',
              Authorization: 'Bearer ' + saved.token,
              Origin: this.siteBase(),
              Referer: this.siteBase() + '/',
            },
          });
          if (res.status === 401 || res.status === 403) {
            this.store.set('account', null);
            return { loggedIn: false, configured: false, name: '' };
          }
          if (res.ok) {
            const data = res.json();
            const user = data?.user;
            if (user && user.loggedIn === false) {
              this.store.set('account', null);
              return { loggedIn: false, configured: false, name: '' };
            }
            const name = String(user?.name || saved.name || '');
            this.store.set('account', { ...saved, name });
            return { loggedIn: true, configured: true, name };
          }
        } catch (_) {}
        return { loggedIn: true, configured: true, name: String(saved.name || '') };
      },
    },
    settings: [
      {
        key: 'mirror',
        label: '镜像线路',
        hint: '选择可访问的 ASMR Online 镜像站点',
        type: 'select',
        default: DEFAULT_MIRROR,
        options: MIRRORS.map((m) => ({ value: m, label: m })),
      },
    ],
    defaultFeed: 'popular',
    feeds: [
      { key: 'popular', label: '热门', options: feedOptions(true) },
      { key: 'topRated', label: '好评', options: feedOptions(true) },
      { key: 'latest', label: '最新发售', options: feedOptions(true) },
      { key: 'added', label: '最新收录', options: feedOptions(true) },
      { key: 'subtitled', label: '带字幕', options: subtitledFeedOptions() },
      { key: 'random', label: '随机', options: feedOptions(true) },
    ],
    searchFilters,
    linkPatterns: ['asmr(?:-\\d+)?\\.(?:com|one)/work/(?:RJ|BJ|VJ)?(\\d{4,12})(?:/|[?#]|$)'],
    idPattern: '^(?:[RrBbVv][Jj])?(\\d{4,12})$',
    idExample: 'RJ416816',

    mirrorHost() {
      const configured = String(this.config?.mirror || DEFAULT_MIRROR).trim().toLowerCase();
      return MIRRORS.includes(configured) ? configured : DEFAULT_MIRROR;
    },
    siteBase() {
      return 'https://' + this.mirrorHost();
    },
    apiBase() {
      return 'https://api.' + this.mirrorHost();
    },
    async apiJson(path, params) {
      const url = this.apiBase() + path;
      const saved = this.store.get('account');
      const headers = {
        Accept: 'application/json',
        Origin: this.siteBase(),
        Referer: this.siteBase() + '/',
      };
      if (saved && saved.token) {
        headers.Authorization = 'Bearer ' + saved.token;
      }
      const res = await this.http.get(url, {
        params,
        headers,
      });
      if (res.status === 404) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
      if (res.status === 401 || res.status === 403) throw Park.error('BLOCKED', '站点限制访问');
      if (!res.ok) throw Park.error('HTTP', 'HTTP {status}', { params: { status: res.status }, status: res.status });
      if (res.body.length > 8 * 1024 * 1024) throw Park.error('PARSE', '媒体数据无效');
      try {
        return res.json();
      } catch (_) {
        throw Park.error('PARSE', '媒体数据无效');
      }
    },

    mapTagName(tag) {
      if (!tag || typeof tag !== 'object') return '';
      const i18n = tag.i18n && typeof tag.i18n === 'object' ? tag.i18n : {};
      return String(i18n['zh-cn']?.name || tag.name || i18n['ja-jp']?.name || i18n['en-us']?.name || '').trim();
    },

    mapWorkItem(w, isDetail = false) {
      if (!w || typeof w !== 'object' || w.id == null) throw Park.error('PARSE', '媒体数据无效');
      const id = normalizeId(w.id);
      const workCode = formatRjCode(id, w.source_id);
      const title = String(w.title || '').trim() || workCode;
      const apiBase = this.apiBase();
      const rawCover = w.mainCoverUrl || w.thumbnailCoverUrl || w.samCoverUrl || `${apiBase}/api/cover/${id}.jpg?type=main`;
      const cover = publicUrl(rawCover, apiBase);
      const circleName = String(w.circle?.name || w.name || '').trim();
      const vaNames = Array.isArray(w.vas)
        ? w.vas.map((v) => String(v?.name || '').trim()).filter(Boolean)
        : [];
      const authors = [...new Set([circleName, ...vaNames].filter(Boolean))];
      const tagsList = Array.isArray(w.tags) ? w.tags : [];
      const flatTags = [...new Set(tagsList.map((t) => this.mapTagName(t)).filter(Boolean))];
      const subtitleFlag = w.has_subtitle === true;
      const rating = Number(w.rate_average_2dp);
      const dlCount = Number(w.dl_count);
      const release = typeof w.release === 'string' ? w.release.trim() : '';

      const langText = String(w.title || '') + ' ' + flatTags.join(' ');
      const isChineseSpoken = /中文音声|中文配音|国语|普通话|chinese spoken/i.test(langText);
      const voiceLanguageStatus = isChineseSpoken
        ? 'chineseSpoken'
        : subtitleFlag
          ? 'chineseSubtitled'
          : undefined;

      const base = {
        id,
        workCode,
        title,
        cover,
        coverAspect: 4 / 3,
        mediaKind: 'voice',
        url: `${this.siteBase()}/work/${workCode}`,
        authors,
        ...(release ? { uploaded: release } : {}),
        ...(Number(w.duration) > 0 ? { duration: formatDuration(w.duration) } : {}),
        ...(Number.isFinite(rating) && rating > 0 ? { rating: Number(rating.toFixed(2)) } : {}),
        ...(Number.isFinite(dlCount) && dlCount > 0 ? { views: dlCount } : {}),
        ...(voiceLanguageStatus ? { voiceLanguageStatus } : {}),
        ...(subtitleFlag ? { badge: '字幕' } : {}),
      };

      if (!isDetail) {
        return {
          ...base,
          ...(flatTags.length ? { tags: flatTags } : {}),
          ...(circleName ? { subtitle: circleName } : {}),
        };
      }

      const groupedTags = [];
      if (circleName) {
        groupedTags.push({
          namespace: 'circle',
          label: '社团',
          tags: [{ name: circleName, keyword: `$circle:${circleName}$` }],
        });
      }
      if (vaNames.length) {
        groupedTags.push({
          namespace: 'va',
          label: '声优',
          tags: vaNames.map((name) => ({ name, keyword: `$va:${name}$` })),
        });
      }
      if (tagsList.length) {
        const tagItems = [];
        const seen = new Set();
        for (const t of tagsList) {
          const display = this.mapTagName(t);
          const queryName = String(t?.name || display).trim();
          if (!display || !queryName || seen.has(display)) continue;
          seen.add(display);
          tagItems.push({ name: display, keyword: `$tag:${queryName}$` });
        }
        if (tagItems.length) {
          groupedTags.push({ namespace: 'tag', label: '标签', tags: tagItems });
        }
      }

      const variants = Array.isArray(w.other_language_editions_in_db)
        ? w.other_language_editions_in_db
            .filter((ed) => ed && ed.id != null && String(ed.id) !== id)
            .map((ed) => {
              const edId = normalizeId(ed.id);
              const edCode = formatRjCode(edId, ed.source_id);
              return {
                id: edId,
                workCode: edCode,
                title: String(ed.title || edCode).trim(),
                subtitle: String(ed.lang || '').trim(),
                cover: publicUrl(`${apiBase}/api/cover/${edId}.jpg?type=main`, apiBase),
                coverAspect: 4 / 3,
                mediaKind: 'voice',
              };
            })
        : [];

      const summaryParts = [];
      if (workCode) summaryParts.push(workCode);
      if (circleName) summaryParts.push(circleName);
      if (vaNames.length) summaryParts.push(vaNames.join(' / '));
      if (release) summaryParts.push(release);

      return {
        ...base,
        description: summaryParts.join(' · '),
        tags: groupedTags,
        ...(variants.length ? { variants } : {}),
        voiceRoot: {
          id: '/',
          name: title,
          type: 'directory',
          childrenComplete: false,
        },
      };
    },

    async queryWorks(path, request, defaults) {
      const page = Math.max(1, Math.floor(Number(request?.page) || 1));
      const opts = request?.filters || request?.options || {};
      const order = String(opts.order || defaults.order || 'dl_count');
      const sort = String(opts.sort || defaults.sort || 'desc');
      const subtitle = defaults.forceSubtitle
        ? '1'
        : String(opts.subtitle ?? defaults.subtitle ?? '0');

      if (!ORDER_VALUES.includes(order) || !['desc', 'asc'].includes(sort) || !['0', '1'].includes(subtitle)) {
        throw Park.error('CONFIG', '筛选参数无效');
      }

      const params = {
        order,
        sort,
        page,
        subtitle: Number(subtitle),
        pageSize: PAGE_SIZE,
      };
      if (order === 'random') {
        params.seed = Math.floor(Date.now() / 600000) % 100;
      }

      const data = await this.apiJson(path, params);
      if (!data || !Array.isArray(data.works)) throw Park.error('PARSE', '媒体数据无效');
      const total = Number(data.pagination?.totalCount || 0);
      const currentPage = Number(data.pagination?.currentPage || page);
      const pageSize = Number(data.pagination?.pageSize || PAGE_SIZE);
      const items = data.works.map((w) => this.mapWorkItem(w, false));
      const hasNext =
        order === 'random'
          ? items.length >= pageSize
          : total > 0
            ? currentPage * pageSize < total
            : items.length >= pageSize;
      return {
        items,
        page: currentPage,
        ...(total > 0 ? { total } : {}),
        hasNext,
      };
    },

    async feed(key, request) {
      switch (key) {
        case 'popular':
          return this.queryWorks('/api/works', request, { order: 'dl_count', sort: 'desc' });
        case 'topRated':
          return this.queryWorks('/api/works', request, { order: 'rate_average_2dp', sort: 'desc' });
        case 'latest':
          return this.queryWorks('/api/works', request, { order: 'release', sort: 'desc' });
        case 'added':
          return this.queryWorks('/api/works', request, { order: 'create_date', sort: 'desc' });
        case 'subtitled':
          return this.queryWorks('/api/works', request, { order: 'release', sort: 'desc', forceSubtitle: true });
        case 'random':
          return this.queryWorks('/api/works', request, { order: 'random', sort: 'desc' });
        default:
          throw Park.error('CONFIG', '筛选参数无效');
      }
    },

    async search(request) {
      const keyword = String(request?.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      if (/^(?:[RrBbVv][Jj])?\d{5,12}$/.test(keyword)) {
        try {
          const numId = normalizeId(keyword);
          const work = await this.apiJson('/api/work/' + numId);
          return { items: [this.mapWorkItem(work, false)], page: 1, total: 1, hasNext: false };
        } catch (err) {
          if (err?.code !== 'NOT_FOUND') throw err;
        }
      }
      return this.queryWorks('/api/search/' + encodeURIComponent(keyword), request, {
        order: 'dl_count',
        sort: 'desc',
      });
    },

    async detail(id) {
      const numId = normalizeId(id);
      const data = await this.apiJson('/api/work/' + numId);
      return this.mapWorkItem(data, true);
    },

    async loadTracks(id) {
      const numId = normalizeId(id);
      const cacheKey = this.mirrorHost() + ':' + numId;
      const cached = trackCache.get(cacheKey);
      if (cached) return cached;
      const raw = await this.apiJson('/api/tracks/' + numId, { v: 2 });
      if (!Array.isArray(raw)) throw Park.error('PARSE', '媒体数据无效');
      const index = buildTrackIndex(raw, this.apiBase());
      trackCache.set(cacheKey, index);
      return index;
    },

    async voiceDirectory(id, dirId) {
      const index = await this.loadTracks(id);
      const target = dirId && String(dirId).trim() ? String(dirId).trim() : '/';
      const items = index.dirs.get(target);
      if (!items) throw Park.error('NOT_FOUND', '目录不存在');
      return { items, page: 1, hasNext: false };
    },

    async voiceResource(id, nodeId) {
      const index = await this.loadTracks(id);
      const file = index.files.get(String(nodeId || '').trim());
      if (!file) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
      const url = file.streamUrl || file.downloadUrl;
      if (!url) throw Park.error('UNSUPPORTED', '此文件暂无可用地址');
      const format = file.ext || (file.type === 'subtitle' ? 'lrc' : file.type === 'script' ? 'txt' : 'jpg');
      return { url, format };
    },

    async videos(id, episodeId) {
      const index = await this.loadTracks(id);
      let file = null;
      const wanted = String(episodeId || '').trim();
      if (wanted && wanted !== '_') {
        file = index.files.get(wanted) || null;
      } else {
        for (const candidate of index.files.values()) {
          if (candidate.type === 'audio' || candidate.type === 'video') {
            file = candidate;
            break;
          }
        }
      }
      if (!file) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
      const primaryUrl = file.streamUrl || file.downloadUrl;
      if (!primaryUrl) throw Park.error('UNSUPPORTED', '此音频暂无可用播放地址');
      const ext = file.ext || 'mp3';
      const primaryFormat = ext === 'm3u8' ? 'hls' : ext;
      const lines = [
        {
          url: primaryUrl,
          format: primaryFormat,
          label: '原音质',
          preferred: true,
        },
      ];
      if (file.lowUrl && file.lowUrl !== primaryUrl) {
        const lowExt = fileExt(file.lowUrl) || 'm4a';
        lines.push({
          url: file.lowUrl,
          format: lowExt === 'm3u8' ? 'hls' : lowExt,
          label: '流畅 (M4A)',
          preferred: false,
        });
      }
      return lines;
    },
  });

  Park.enableUpdateSubscriptions(Park.__pending, {
    dimensions: [
      { key: 'search', label: '搜索关键词', hint: '输入作品、社团、声优或标签关键词' },
      { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
    ],
    searchFilters: { order: 'create_date', sort: 'desc' },
  });
})();
