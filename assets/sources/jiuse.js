/* 九色（91PORNY）：仅解析页面结构与公开播放元信息，不执行远端脚本。 */
(function () {
  'use strict';

  const DEFAULT_ORIGINS = [
    'https://jiuse.ai',
    'https://91porny.com',
    'https://jiuse.icu',
  ];
  const DECLARED_DOMAINS = ['jiuse.ai', '91porny.com', 'jiuse.icu'];
  const MORE_BOARDS = [
    { value: 'recent-favorite', label: '最近加精' },
    { value: 'top-favorite', label: '本月收藏' },
    { value: 'most-favorite', label: '收藏最多' },
    { value: 'top-last', label: '上月最热' },
    { value: 'long-list', label: '10分钟以上' },
    { value: 'longer-list', label: '20分钟以上' },
    { value: 'month-discuss', label: '本月讨论' },
    { value: 'nonpaid', label: '非付费' },
    { value: 'recent-rating', label: '最近得分' },
  ];
  const FEED_PATHS = {
    hot: '/video/category/hot-list',
    top: '/video/category/top-list',
    latest: '/video/category/latest',
    hd: '/video/category/hd',
    ori: '/video/category/ori',
  };

  function isDeclaredHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return DECLARED_DOMAINS.some((d) => h === d || h.endsWith('.' + d));
  }

  function parsePublicOrigin(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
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

  function parsePublicUrl(value, base) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw, base);
      return Park.url.parse(u.href, base, [u.hostname]) ? u.href : '';
    } catch (_) {
      return '';
    }
  }

  function formatIsoDuration(raw) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(raw || '').trim());
    if (!m) return '';
    const h = Number(m[1] || 0);
    const min = Number(m[2] || 0);
    const sec = Number(m[3] || 0);
    if (!h && !min && !sec) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(min)}:${pad(sec)}` : `${pad(min)}:${pad(sec)}`;
  }

  function extractJsonObjectAfter(text, marker) {
    const idx = text.indexOf(marker);
    if (idx < 0) return null;
    const start = text.indexOf('{', idx + marker.length);
    if (start < 0 || start - idx > 200) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    const limit = Math.min(text.length, start + 65536);
    for (let i = start; i < limit; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) {
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch (_) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function parseVideoLdJson(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      const raw = (script.textContent || '').trim();
      if (!raw || raw.length > 131072) continue;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed['@type'] === 'VideoObject') return parsed;
      } catch (_) {
        /* ignore malformed ld+json blocks */
      }
    }
    return null;
  }

  Park.register({
    i18n: {
      'zh-Hant': {
        '九色': '九色',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': '國產自拍與成人影片站，支援多榜單、搜尋、多線路 HLS 播放與自訂鏡像網域',
        '当前最热': '目前最熱',
        '本月最热': '本月最熱',
        '高清视频': '高畫質影片',
        '91原创': '91原創',
        '更多榜单': '更多榜單',
        '榜单': '榜單',
        '最近加精': '最近加精',
        '本月收藏': '本月收藏',
        '收藏最多': '收藏最多',
        '上月最热': '上月最熱',
        '10分钟以上': '10分鐘以上',
        '20分钟以上': '20分鐘以上',
        '本月讨论': '本月討論',
        '非付费': '非付費',
        '最近得分': '最近得分',
        '发布时间': '發佈時間',
        '一周内': '一週內',
        '一月内': '一月內',
        '三月内': '三月內',
        '一年内': '一年內',
        '镜像域名（留空自动切换）': '鏡像網域（留空自動切換）',
        '镜像域名格式无效': '鏡像網域格式無效',
        '搜索关键词、作者名或粘贴视频链接': '搜尋關鍵字、作者名或貼上影片連結',
        '此视频需要原站会员权限': '此影片需要原站會員權限',
        '此影片没有可用的 HLS 线路': '此影片沒有可用的 HLS 線路',
        '线路 {n}': '線路 {n}',
        '九色返回 HTTP {status}': '九色傳回 HTTP {status}',
      },
      ja: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': '成人向け動画サイト。ランキング、検索、複数回線 HLS 再生、カスタムミラーに対応',
        '当前最热': '現在の人気',
        '本月最热': '今月の人気',
        '高清视频': 'HD動画',
        '91原创': 'オリジナル',
        '更多榜单': 'その他ランキング',
        '榜单': 'ランキング',
        '最近加精': 'おすすめ',
        '本月收藏': '今月のお気に入り',
        '收藏最多': 'お気に入り順',
        '上月最热': '先月の人気',
        '10分钟以上': '10分以上',
        '20分钟以上': '20分以上',
        '本月讨论': '今月の話題',
        '非付费': '無料',
        '最近得分': '高評価',
        '发布时间': '投稿時期',
        '一周内': '1週間以内',
        '一月内': '1か月以内',
        '三月内': '3か月以内',
        '一年内': '1年以内',
        '镜像域名（留空自动切换）': 'ミラードメイン（空欄で自動切替）',
        '镜像域名格式无效': 'ミラードメインの形式が無効です',
        '搜索关键词、作者名或粘贴视频链接': 'キーワード・投稿者名で検索、または動画URLを貼り付け',
        '此视频需要原站会员权限': 'この動画の視聴にはサイト会員権限が必要です',
        '此影片没有可用的 HLS 线路': '利用可能な HLS 再生回線がありません',
        '线路 {n}': '回線 {n}',
        '九色返回 HTTP {status}': 'Jiuse が HTTP {status} を返しました',
      },
      ko: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': '성인 동영상 사이트. 다양한 인기 순위, 검색, 다중 회선 HLS 재생 및 사용자 지정 미러 도메인 지원',
        '当前最热': '현재 인기',
        '本月最热': '이달의 인기',
        '高清视频': 'HD 동영상',
        '91原创': '오리지널',
        '更多榜单': '더 많은 순위',
        '榜单': '순위',
        '最近加精': '최근 추천',
        '本月收藏': '이달의 즐겨찾기',
        '收藏最多': '즐겨찾기 많은 순',
        '上月最热': '지난달 인기',
        '10分钟以上': '10분 이상',
        '20分钟以上': '20분 이상',
        '本月讨论': '이달의 화제',
        '非付费': '무료',
        '最近得分': '최근 평점',
        '发布时间': '업로드 기간',
        '一周内': '1주 이내',
        '一月内': '1개월 이내',
        '三月内': '3개월 이내',
        '一年内': '1년 이내',
        '镜像域名（留空自动切换）': '미러 도메인 (비우면 자동 전환)',
        '镜像域名格式无效': '미러 도메인 형식이 올바르지 않습니다',
        '搜索关键词、作者名或粘贴视频链接': '키워드, 작성자 검색 또는 동영상 링크 붙여넣기',
        '此视频需要原站会员权限': '이 동영상은 사이트 회원 권한이 필요합니다',
        '此影片没有可用的 HLS 线路': '사용 가능한 HLS 재생 회선이 없습니다',
        '线路 {n}': '회선 {n}',
        '九色返回 HTTP {status}': 'Jiuse가 HTTP {status}을(를) 반환했습니다',
      },
      en: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': 'Adult video site with rankings, search, multi-CDN HLS playback and custom mirror domain support',
        '当前最热': 'Hot now',
        '本月最热': 'Monthly hot',
        '高清视频': 'HD videos',
        '91原创': 'Originals',
        '更多榜单': 'More lists',
        '榜单': 'List',
        '最近加精': 'Featured',
        '本月收藏': 'Monthly favorites',
        '收藏最多': 'Most favorited',
        '上月最热': 'Last month hot',
        '10分钟以上': '10+ min',
        '20分钟以上': '20+ min',
        '本月讨论': 'Monthly discussed',
        '非付费': 'Free',
        '最近得分': 'Top rated',
        '发布时间': 'Uploaded',
        '一周内': 'Past week',
        '一月内': 'Past month',
        '三月内': 'Past 3 months',
        '一年内': 'Past year',
        '镜像域名（留空自动切换）': 'Mirror domain (leave empty for auto)',
        '镜像域名格式无效': 'Invalid mirror domain',
        '搜索关键词、作者名或粘贴视频链接': 'Search keywords, creator name or paste a video link',
        '此视频需要原站会员权限': 'This video requires site VIP access',
        '此影片没有可用的 HLS 线路': 'No playable HLS streams found for this video',
        '线路 {n}': 'Mirror {n}',
        '九色返回 HTTP {status}': 'Jiuse returned HTTP {status}',
      },
      es: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': 'Sitio de vídeos para adultos con listas populares, búsqueda, reproducción HLS multi-CDN y dominio espejo personalizado',
        '当前最热': 'Más vistos ahora',
        '本月最热': 'Populares del mes',
        '高清视频': 'Vídeos HD',
        '91原创': 'Originales',
        '更多榜单': 'Más listas',
        '榜单': 'Lista',
        '最近加精': 'Destacados',
        '本月收藏': 'Favoritos del mes',
        '收藏最多': 'Más guardados',
        '上月最热': 'Mes pasado',
        '10分钟以上': 'Más de 10 min',
        '20分钟以上': 'Más de 20 min',
        '本月讨论': 'Más comentados',
        '非付费': 'Gratis',
        '最近得分': 'Mejor valorados',
        '发布时间': 'Fecha',
        '一周内': 'Última semana',
        '一月内': 'Último mes',
        '三月内': 'Últimos 3 meses',
        '一年内': 'Último año',
        '镜像域名（留空自动切换）': 'Dominio espejo (vacío = automático)',
        '镜像域名格式无效': 'Formato de dominio espejo no válido',
        '搜索关键词、作者名或粘贴视频链接': 'Busca palabras clave, autores o pega un enlace',
        '此视频需要原站会员权限': 'Este vídeo requiere membresía VIP del sitio',
        '此影片没有可用的 HLS 线路': 'No hay flujos HLS disponibles para este vídeo',
        '线路 {n}': 'Línea {n}',
        '九色返回 HTTP {status}': 'Jiuse devolvió HTTP {status}',
      },
      ru: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': 'Видеосайт для взрослых с рейтингами, поиском, воспроизведением HLS и настройкой зеркала',
        '当前最热': 'Сейчас в топе',
        '本月最热': 'Топ месяца',
        '高清视频': 'HD-видео',
        '91原创': 'Оригиналы',
        '更多榜单': 'Другие списки',
        '榜单': 'Список',
        '最近加精': 'Рекомендуемые',
        '本月收藏': 'Избранное за месяц',
        '收藏最多': 'Чаще в избранном',
        '上月最热': 'Топ прошлого месяца',
        '10分钟以上': 'От 10 минут',
        '20分钟以上': 'От 20 минут',
        '本月讨论': 'Обсуждаемые',
        '非付费': 'Бесплатные',
        '最近得分': 'Высокий рейтинг',
        '发布时间': 'Период',
        '一周内': 'За неделю',
        '一月内': 'За месяц',
        '三月内': 'За 3 месяца',
        '一年内': 'За год',
        '镜像域名（留空自动切换）': 'Зеркало (пусто — автовыбор)',
        '镜像域名格式无效': 'Неверный формат домена зеркала',
        '搜索关键词、作者名或粘贴视频链接': 'Поиск по ключевым словам, автору или ссылке',
        '此视频需要原站会员权限': 'Для этого видео требуется VIP-доступ сайта',
        '此影片没有可用的 HLS 线路': 'Нет доступных HLS-потоков для этого видео',
        '线路 {n}': 'Линия {n}',
        '九色返回 HTTP {status}': 'Jiuse вернул HTTP {status}',
      },
      ar: {
        '九色': 'Jiuse',
        '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名': 'موقع فيديوهات للبالغين يدعم القوائم الشائعة والبحث وتشغيل HLS متعدد الخوادم ونطاقات المرآة المخصصة',
        '当前最热': 'الأكثر رواجًا الآن',
        '本月最热': 'الأكثر رواجًا هذا الشهر',
        '高清视频': 'فيديوهات HD',
        '91原创': 'أصلي',
        '更多榜单': 'المزيد من القوائم',
        '榜单': 'القائمة',
        '最近加精': 'مختارات',
        '本月收藏': 'مفضلات الشهر',
        '收藏最多': 'الأكثر حفظًا',
        '上月最热': 'الأكثر رواجًا الشهر الماضي',
        '10分钟以上': 'أكثر من 10 دقائق',
        '20分钟以上': 'أكثر من 20 دقيقة',
        '本月讨论': 'الأكثر نقاشًا',
        '非付费': 'مجاني',
        '最近得分': 'الأعلى تقييمًا',
        '发布时间': 'تاريخ النشر',
        '一周内': 'خلال أسبوع',
        '一月内': 'خلال شهر',
        '三月内': 'خلال 3 أشهر',
        '一年内': 'خلال سنة',
        '镜像域名（留空自动切换）': 'نطاق المرآة (اتركه فارغًا للتبديل التلقائي)',
        '镜像域名格式无效': 'صيغة نطاق المرآة غير صالحة',
        '搜索关键词、作者名或粘贴视频链接': 'ابحث بالكلمات المفتاحية أو اسم المنشئ أو الصق رابط الفيديو',
        '此视频需要原站会员权限': 'يتطلب هذا الفيديو عضوية VIP في الموقع',
        '此影片没有可用的 HLS 线路': 'لا توجد روابط HLS متاحة لهذا الفيديو',
        '线路 {n}': 'الخادم {n}',
        '九色返回 HTTP {status}': 'أعاد Jiuse حالة HTTP {status}',
      },
    },
    key: 'jiuse',
    name: '九色',
    version: '0.0.2',
    minAppVersion: '0.13.6',
    type: 'video',
    category: 'adult',
    language: 'zh',
    color: '#E91E63',
    description: '国产自拍与成人视频站，支持多榜单、搜索、多线路 HLS 播放与自定义镜像域名',
    homepage: 'https://jiuse.ai',
    domains: DECLARED_DOMAINS,
    linkPatterns: [
      '(?:jiuse\\.(?:ai|icu)|91porny\\.com|(?:www\\.)?91pn\\d+\\.sbs)/video/view(?:hd)?/([0-9a-f]{16,32})(?:[?#]|$)',
    ],
    idPattern: '^[0-9a-f]{16,32}$',
    idExample: '1a48dadf44a834ed27db',
    imageHeaders: { Referer: 'https://jiuse.ai/' },
    network: { mode: 'auto', origin: 'https://jiuse.ai', vpnHint: true },
    media: {
      mode: 'native',
      scope: 'session',
      origin: 'https://jiuse.ai',
      referrerDomains: ['91porny.com', 'jiuse.icu'],
    },
    account: {
      type: 'cookies',
      title: '登录',
      hint: '登录后可使用原站账号功能',
      loginUrl: 'https://jiuse.ai/',
      cookieUrl: 'https://jiuse.ai',
      fields: [],
      async login(values) {
        for (const origin of this.candidateOrigins()) {
          try { await this.cookies.set(origin, values || {}); } catch (_) {}
        }
        const st = await this.account.status.call(this);
        if (!st.loggedIn) throw Park.error('LOGIN_REQUIRED', '需要登录');
        return { name: st.name };
      },
      async logout() {
        for (const origin of this.candidateOrigins()) {
          try { await this.cookies.clear(origin); } catch (_) {}
        }
        this.store.set('account', null);
      },
      async status() {
        let activeOrigin = '';
        let cookies = {};
        for (const origin of this.candidateOrigins()) {
          const c = await this.cookies.get(origin);
          if (c && Object.keys(c).some((k) => /session|auth|token|user|remember|uid/i.test(k) && c[k])) {
            activeOrigin = origin;
            cookies = c;
            break;
          }
        }
        if (!activeOrigin) {
          this.store.set('account', null);
          return { loggedIn: false, configured: false, name: '' };
        }
        try {
          const res = await this.http.get(activeOrigin + '/');
          if (res.ok && /\/logout|退出登录|登出/i.test(res.body || '')) {
            const name = String(this.store.get('account')?.name || '');
            this.store.set('account', { name });
            return { loggedIn: true, configured: true, name };
          }
        } catch (_) {}
        const strong = Object.keys(cookies).some((k) => /remember|token|auth|uid/i.test(k) && cookies[k]);
        return { loggedIn: strong || Boolean(this.store.get('account')), configured: strong || Boolean(this.store.get('account')), name: String(this.store.get('account')?.name || '') };
      },
    },
    settings: [
      {
        key: 'mirrorDomain',
        type: 'text',
        label: '镜像域名（留空自动切换）',
        default: '',
      },
    ],
    rankings: [
      { key: 'hot', label: '当前最热', category: 'adult', section: 'site', metric: '站内热度', feed: 'hot' },
      { key: 'top', label: '本月最热', category: 'adult', section: 'site', metric: '站内热度', feed: 'top' },
    ],
    defaultFeed: 'hot',
    feeds: [
      { key: 'hot', label: '当前最热' },
      { key: 'top', label: '本月最热' },
      { key: 'latest', label: '最近更新' },
      { key: 'hd', label: '高清视频' },
      { key: 'ori', label: '91原创' },
      {
        key: 'more',
        label: '更多榜单',
        options: [
          {
            key: 'board',
            label: '榜单',
            type: 'select',
            default: 'recent-favorite',
            values: MORE_BOARDS,
          },
        ],
      },
    ],
    searchHint: '搜索关键词、作者名或粘贴视频链接',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        type: 'select',
        default: '',
        values: [
          { value: '', label: '默认' },
          { value: 'new', label: '最新' },
          { value: 'hot', label: '热门' },
        ],
      },
      {
        key: 'time',
        label: '发布时间',
        type: 'select',
        default: '',
        values: [
          { value: '', label: '全部' },
          { value: 'week1', label: '一周内' },
          { value: 'month1', label: '一月内' },
          { value: 'month3', label: '三月内' },
          { value: 'year1', label: '一年内' },
        ],
      },
    ],

    candidateOrigins() {
      const custom = parsePublicOrigin(this.config?.mirrorDomain);
      if (custom) return [custom];
      const saved = this.store.get('origin');
      const ordered = [];
      if (typeof saved === 'string' && DEFAULT_ORIGINS.includes(saved)) {
        ordered.push(saved);
      }
      for (const origin of DEFAULT_ORIGINS) {
        if (!ordered.includes(origin)) ordered.push(origin);
      }
      return ordered;
    },

    validId(id) {
      const value = String(id || '').trim().toLowerCase();
      if (!/^[0-9a-f]{16,32}$/.test(value)) {
        throw Park.error('NOT_FOUND', '影片编号无效');
      }
      return value;
    },

    async getPage(path, params) {
      if (!path.startsWith('/') || path.startsWith('//')) {
        throw Park.error('CONFIG', '列表路径无效');
      }
      const origins = this.candidateOrigins();
      let lastError = null;
      for (let i = 0; i < origins.length; i++) {
        const origin = origins[i];
        const declared = isDeclaredHost(new URL(origin).hostname);
        try {
          const res = await this.http.get(origin + path, {
            params,
            timeout: 20000,
            mode: declared ? 'auto' : 'native',
          });
          if (res.status === 404) throw Park.error('NOT_FOUND', '影片不存在');
          if (!res.ok) {
            const err = Park.error('HTTP', '九色返回 HTTP {status}', {
              status: res.status,
              params: { status: res.status },
            });
            if (i + 1 < origins.length && [403, 502, 503, 504].includes(res.status)) {
              lastError = err;
              continue;
            }
            throw err;
          }
          if (res.body.length > 4 * 1024 * 1024) {
            throw Park.error('PARSE', '影片页面过大');
          }
          if (DEFAULT_ORIGINS.includes(origin) && this.store.get('origin') !== origin) {
            this.store.set('origin', origin);
          }
          return { html: res.body, doc: Park.html.parse(res.body), origin };
        } catch (err) {
          if (err?.code === 'NOT_FOUND' || err?.code === 'CONFIG' || err?.code === 'CANCELLED') {
            throw err;
          }
          lastError = err;
          if (i + 1 >= origins.length) throw err;
        }
      }
      throw lastError || Park.error('NETWORK', '网络连接失败');
    },

    cards(doc, origin) {
      const items = [];
      const seen = new Set();
      for (const card of doc.querySelectorAll('article.card, .video-elem')) {
        // Skip VIP-only /video/viewhd/ entries which require paid login.
        const link = card.querySelector('a[href^="/video/view/"]');
        if (!link) continue;
        const m = /^\/video\/view\/([0-9a-f]{16,32})(?:[?#]|$)/i.exec(
          link.getAttribute('href') || '',
        );
        if (!m) continue;
        const id = m[1].toLowerCase();
        if (seen.has(id)) continue;

        const img = card.querySelector('img');
        const bgDiv = !img ? card.querySelector('.img[style]') : null;
        const titleEl =
          card.querySelector('h4 a[href^="/video/view/"], a.title[href^="/video/view/"]') || link;
        const title = (Park.html.text(titleEl) || img?.getAttribute('alt') || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!title) continue;

        let rawCover =
          img?.getAttribute('data-src') ||
          img?.getAttribute('data-original') ||
          img?.getAttribute('src') ||
          '';
        if (!rawCover && bgDiv) {
          const bm = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i.exec(bgDiv.getAttribute('style') || '');
          if (bm) rawCover = bm[1];
        }
        const cover = parsePublicUrl(rawCover, origin);
        const duration = Park.html.text(card.querySelector('.duration, small.layer')).trim();
        const author = Park.html.text(card.querySelector('a[href^="/author/"]')).trim();
        const timeEl = card.querySelector('time[datetime]');
        const uploaded = (timeEl?.getAttribute('datetime') || '').slice(0, 10);

        seen.add(id);
        items.push({
          id,
          title,
          cover,
          coverAspect: 16 / 9,
          duration,
          authors: author ? [author] : [],
          uploaded,
          language: 'zh',
        });
      }
      return items;
    },

    parsePagination(doc, page, mode) {
      let totalPages = page;
      let hasNext = false;
      for (const a of doc.querySelectorAll('.pagination a[href], a.pagination-link[href]')) {
        const href = a.getAttribute('href') || '';
        const text = Park.html.text(a).trim();
        let n = NaN;
        if (mode === 'query') {
          const m = /[?&]page=(\d+)/.exec(href);
          if (m) n = Number(m[1]);
        } else {
          const m = /\/(\d+)(?:[?#]|$)/.exec(href);
          if (m) n = Number(m[1]);
        }
        if (Number.isSafeInteger(n) && n > totalPages) totalPages = n;
        if (n === page + 1 || text === '»' || text === '下一页') hasNext = true;
      }
      return { totalPages, hasNext: hasNext || page < totalPages };
    },

    async listing(basePath, req, queryParams = null) {
      const page = Math.max(1, Math.floor(Number(req?.page) || 1));
      const isQuery = queryParams !== null;
      const path = isQuery ? basePath : page > 1 ? `${basePath}/${page}` : basePath;
      const params = isQuery
        ? { ...queryParams, ...(page > 1 ? { page: String(page) } : {}) }
        : undefined;
      const { doc, origin } = await this.getPage(path, params);
      const items = this.cards(doc, origin);
      const { totalPages, hasNext } = this.parsePagination(doc, page, isQuery ? 'query' : 'path');
      return { items, page, totalPages, hasNext };
    },

    async feed(key, req = {}) {
      if (key === 'more') {
        const board = String(req.options?.board || 'recent-favorite');
        if (!MORE_BOARDS.some((b) => b.value === board)) {
          throw Park.error('CONFIG', '未知视频列表');
        }
        return this.listing('/video/category/' + board, req);
      }
      const path = FEED_PATHS[key];
      if (!path) throw Park.error('CONFIG', '未知视频列表');
      return this.listing(path, req);
    },

    async search(req = {}) {
      const filters = req.filters || {};
      if (typeof filters.tag === 'string' && filters.tag.trim()) {
        return this.listing('/tags/' + encodeURIComponent(filters.tag.trim()), req);
      }
      if (typeof filters.author === 'string' && filters.author.trim()) {
        return this.listing('/author/' + encodeURIComponent(filters.author.trim()), req);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      const params = { keywords: keyword };
      if (['new', 'hot'].includes(filters.sort)) params.sort = filters.sort;
      if (['week1', 'month1', 'month3', 'year1'].includes(filters.time)) params.time = filters.time;
      return this.listing('/search', req, params);
    },

    async detail(rawId) {
      const id = this.validId(rawId);
      const { doc, origin } = await this.getPage('/video/view/' + id);
      const ld = parseVideoLdJson(doc);
      const title = (
        Park.html.text(doc.querySelector('h1')) ||
        ld?.name ||
        doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!title) throw Park.error('NOT_FOUND', '影片不存在');

      const cover = parsePublicUrl(
        ld?.thumbnailUrl ||
          doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
          '',
        origin,
      );
      const description = String(ld?.description || '').trim();
      const uploaded = String(ld?.uploadDate || '').slice(0, 10);
      const duration = formatIsoDuration(ld?.duration);

      const authors = [];
      const seenAuthors = new Set();
      for (const a of doc.querySelectorAll('a[href^="/author/"]')) {
        if (a.closest('article.card, .video-elem')) continue;
        const name = Park.html.text(a).trim();
        if (!name || seenAuthors.has(name)) continue;
        seenAuthors.add(name);
        authors.push(name);
      }

      const tags = [];
      const seenTags = new Set();
      for (const a of doc.querySelectorAll('a[href^="/tags/"]')) {
        if (a.closest('article.card, .video-elem')) continue;
        const name = Park.html.text(a).trim();
        if (!name || seenTags.has(name)) continue;
        seenTags.add(name);
        tags.push({ name, keyword: '', filters: { tag: name } });
      }

      const related = this.cards(doc, origin).filter((item) => item.id !== id);

      return {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url: origin + '/video/view/' + id,
        description,
        authors,
        uploaded,
        duration,
        language: 'zh',
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        related,
      };
    },

    async videos(rawId) {
      const id = this.validId(rawId);
      const { html, doc, origin } = await this.getPage('/video/view/' + id);
      const referer = isDeclaredHost(new URL(origin).hostname)
        ? origin + '/'
        : 'https://jiuse.ai/';
      const out = [];
      const seen = new Set();
      const pushLine = (url) => {
        const clean = parsePublicUrl(url, origin);
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        const idx = out.length + 1;
        out.push({
          url: clean,
          quality: 0,
          label: idx === 1 ? '原画' : `线路 ${idx}`,
          format: 'hls',
          preferred: idx === 1,
          headers: { Referer: referer },
        });
      };

      const avdt = extractJsonObjectAfter(html, 'window.$avdt');
      if (avdt && typeof avdt === 'object') {
        if (avdt.needAuth === true || !avdt.hls || typeof avdt.hls !== 'string') {
          throw Park.error('LOGIN_REQUIRED', '此视频需要原站会员权限');
        }
        const hlsPath = avdt.hls.startsWith('/') ? avdt.hls : '/' + avdt.hls;
        const cdns = Array.isArray(avdt.cdns) ? avdt.cdns : [];
        for (const rawCdn of cdns) {
          const host = String(rawCdn || '')
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '');
          if (!host) continue;
          pushLine('https://' + host + hlsPath);
        }
      }

      // Classic mirror template (e.g. 91porny.com) embeds HLS directly on <video id="video-play" data-src="...">
      if (!out.length) {
        const videoEl = doc.querySelector('video#video-play[data-src], video[data-src], video source[src]');
        const direct = videoEl?.getAttribute('data-src') || videoEl?.getAttribute('src') || '';
        if (direct && /\.m3u8(?:[?#]|$)/i.test(direct)) {
          pushLine(direct);
        }
      }

      if (!out.length) {
        if (/vip|会员|登录观看|needAuth/i.test(html)) {
          throw Park.error('LOGIN_REQUIRED', '此视频需要原站会员权限');
        }
        throw Park.error('UNSUPPORTED', '此影片没有可用的 HLS 线路');
      }
      return out;
    },
  });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {
  dimensions: [
    { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
    { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
  ],
});
