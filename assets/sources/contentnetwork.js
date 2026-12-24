(function () {
  'use strict';

  const BASE = 'https://media.contentnetwork.net';
  const PAGE_SIZE = 12;
  const CACHE_TTL = 5 * 60 * 1000;
  const POST_TTL = 10 * 60 * 1000;
  const RESERVED_PREFIXES = new Set(['creators', 'creator', 'posts', 'search', 'vault']);
  const MONTH_INDEX = {
    January: 1,
    February: 2,
    March: 3,
    April: 4,
    May: 5,
    June: 6,
    July: 7,
    August: 8,
    September: 9,
    October: 10,
    November: 11,
    December: 12,
  };

  const I18N = {
    'zh-Hant': {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'Cosplay 創作者媒體歸檔，支援影片、寫真圖集與創作者訂閱',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': '無需登入即可瀏覽並訂閱全部創作者；網站受 Cloudflare 保護，存取時將透過應用程式內瀏覽器工作階段驗證。',
      '搜索创作者、系列或角色': '搜尋創作者、系列或角色',
      '创作者': '創作者',
      '系列': '系列',
      '角色': '角色',
      '年份': '年份',
      '创作者名称或主页链接': '創作者名稱或主頁連結',
      '输入系列、角色或创作者关键词': '輸入系列、角色或創作者關鍵字',
      '订阅目标无效': '訂閱目標無效',
      '帖子路径无效': '貼文路徑無效',
      '创作者不存在或暂无投稿': '創作者不存在或暫無投稿',
      '帖子不存在或已被删除': '貼文不存在或已被刪除',
      '站点接口已变化，请稍后重试': '網站介面已變更，請稍後重試',
      '站点返回 HTTP {status}': '網站傳回 HTTP {status}',
      '未知列表': '未知清單',
      '筛选参数无效': '篩選參數無效',
      '分页参数无效': '分頁參數無效',
      '此帖子暂无可用播放地址': '此貼文暫無可用播放網址',
    },
    ja: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'コスプレクリエイターのメディアアーカイブ。動画・写真集・クリエイター購読に対応',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': 'ログイン不要ですべてのクリエイターを閲覧・購読できます。Cloudflare 保護のためアプリ内ブラウザセッションで認証します。',
      '搜索创作者、系列或角色': 'クリエイター・シリーズ・キャラクターを検索',
      '创作者': 'クリエイター',
      '系列': 'シリーズ',
      '角色': 'キャラクター',
      '年份': '年',
      '创作者名称或主页链接': 'クリエイター名またはプロフィール URL',
      '输入系列、角色或创作者关键词': 'シリーズ・キャラクター・クリエイター名を入力',
      '订阅目标无效': '購読対象が無効です',
      '帖子路径无效': '投稿パスが無効です',
      '创作者不存在或暂无投稿': 'クリエイターが見つからないか、投稿がありません',
      '帖子不存在或已被删除': '投稿が見つからないか削除されました',
      '站点接口已变化，请稍后重试': 'サイト API が変更されました。しばらくしてから再試行してください',
      '站点返回 HTTP {status}': 'サイトが HTTP {status} を返しました',
      '未知列表': '不明なリストです',
      '筛选参数无效': 'フィルター条件が無効です',
      '分页参数无效': 'ページ指定が無効です',
      '此帖子暂无可用播放地址': 'この投稿には再生可能な動画がありません',
    },
    ko: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': '코스프레 크리에이터 미디어 아카이브. 동영상, 화보 및 크리에이터 구독 지원',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': '로그인 없이 모든 크리에이터를 탐색하고 구독할 수 있습니다. Cloudflare 보호가 적용되어 앱 내 브라우저 세션으로 인증합니다.',
      '搜索创作者、系列或角色': '크리에이터, 시리즈 또는 캐릭터 검색',
      '创作者': '크리에이터',
      '系列': '시리즈',
      '角色': '캐릭터',
      '年份': '연도',
      '创作者名称或主页链接': '크리에이터 이름 또는 프로필 링크',
      '输入系列、角色或创作者关键词': '시리즈, 캐릭터 또는 크리에이터 키워드 입력',
      '订阅目标无效': '구독 대상이 올바르지 않습니다',
      '帖子路径无效': '게시물 경로가 올바르지 않습니다',
      '创作者不存在或暂无投稿': '크리에이터가 없거나 게시물이 없습니다',
      '帖子不存在或已被删除': '게시물이 없거나 삭제되었습니다',
      '站点接口已变化，请稍后重试': '사이트 인터페이스가 변경되었습니다. 잠시 후 다시 시도하세요',
      '站点返回 HTTP {status}': '사이트에서 HTTP {status}을(를) 반환했습니다',
      '未知列表': '알 수 없는 목록입니다',
      '筛选参数无效': '필터 매개변수가 올바르지 않습니다',
      '分页参数无效': '페이지 매개변수가 올바르지 않습니다',
      '此帖子暂无可用播放地址': '이 게시물에 재생 가능한 동영상이 없습니다',
    },
    en: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'Cosplay creator media archive with videos, photo galleries, and creator subscriptions',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': 'Browse and subscribe to all creators without signing in. Protected by Cloudflare and verified via the in-app browser session.',
      '搜索创作者、系列或角色': 'Search creators, series, or characters',
      '创作者': 'Creator',
      '系列': 'Series',
      '角色': 'Character',
      '年份': 'Year',
      '创作者名称或主页链接': 'Creator name or profile URL',
      '输入系列、角色或创作者关键词': 'Enter series, character, or creator keywords',
      '订阅目标无效': 'Invalid subscription target',
      '帖子路径无效': 'Invalid post path',
      '创作者不存在或暂无投稿': 'Creator not found or has no posts',
      '帖子不存在或已被删除': 'Post not found or deleted',
      '站点接口已变化，请稍后重试': 'The site API has changed. Please try again later',
      '站点返回 HTTP {status}': 'The site returned HTTP {status}',
      '未知列表': 'Unknown feed',
      '筛选参数无效': 'Invalid filter parameter',
      '分页参数无效': 'Invalid page parameter',
      '此帖子暂无可用播放地址': 'No playable video is available for this post',
    },
    es: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'Archivo multimedia de creadores de cosplay con vídeos, galerías de fotos y suscripciones',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': 'Explora y suscríbete a todos los creadores sin iniciar sesión. Protegido por Cloudflare mediante la sesión del navegador integrado.',
      '搜索创作者、系列或角色': 'Buscar creadores, series o personajes',
      '创作者': 'Creador',
      '系列': 'Serie',
      '角色': 'Personaje',
      '年份': 'Año',
      '创作者名称或主页链接': 'Nombre del creador o enlace de perfil',
      '输入系列、角色或创作者关键词': 'Introduce palabras clave de serie, personaje o creador',
      '订阅目标无效': 'Destino de suscripción no válido',
      '帖子路径无效': 'Ruta de publicación no válida',
      '创作者不存在或暂无投稿': 'Creador no encontrado o sin publicaciones',
      '帖子不存在或已被删除': 'La publicación no existe o fue eliminada',
      '站点接口已变化，请稍后重试': 'La API del sitio ha cambiado. Inténtalo más tarde',
      '站点返回 HTTP {status}': 'El sitio devolvió HTTP {status}',
      '未知列表': 'Lista desconocida',
      '筛选参数无效': 'Parámetro de filtro no válido',
      '分页参数无效': 'Parámetro de paginación no válido',
      '此帖子暂无可用播放地址': 'No hay ningún vídeo reproducible en esta publicación',
    },
    ru: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'Архив косплей-авторов: видео, фотогалереи и подписки на авторов',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': 'Просматривайте и подписывайтесь на авторов без входа. Сайт защищён Cloudflare и проходит проверку через встроенную сессию браузера.',
      '搜索创作者、系列或角色': 'Поиск авторов, серий и персонажей',
      '创作者': 'Автор',
      '系列': 'Серия',
      '角色': 'Персонаж',
      '年份': 'Год',
      '创作者名称或主页链接': 'Имя автора или ссылка на профиль',
      '输入系列、角色或创作者关键词': 'Введите серию, персонажа или имя автора',
      '订阅目标无效': 'Неверная цель подписки',
      '帖子路径无效': 'Неверный путь публикации',
      '创作者不存在或暂无投稿': 'Автор не найден или у него нет публикаций',
      '帖子不存在或已被删除': 'Публикация не найдена или удалена',
      '站点接口已变化，请稍后重试': 'API сайта изменился. Повторите попытку позже',
      '站点返回 HTTP {status}': 'Сайт вернул HTTP {status}',
      '未知列表': 'Неизвестный раздел',
      '筛选参数无效': 'Неверный параметр фильтра',
      '分页参数无效': 'Неверный параметр страницы',
      '此帖子暂无可用播放地址': 'Для этой публикации нет доступного видео',
    },
    ar: {
      'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅': 'أرشيف وسائط مبدعي الكوسبلاي مع مقاطع فيديو ومعارض صور واشتراكات المبدعين',
      '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。': 'تصفّح جميع المبدعين واشترك بهم دون تسجيل الدخول. الموقع محمي عبر Cloudflare ويُتحقّق منه من خلال جلسة المتصفح المدمجة.',
      '搜索创作者、系列或角色': 'ابحث عن المبدعين أو السلاسل أو الشخصيات',
      '创作者': 'المبدع',
      '系列': 'السلسلة',
      '角色': 'الشخصية',
      '年份': 'السنة',
      '创作者名称或主页链接': 'اسم المبدع أو رابط صفحته',
      '输入系列、角色或创作者关键词': 'أدخل السلسلة أو الشخصية أو اسم المبدع',
      '订阅目标无效': 'هدف الاشتراك غير صالح',
      '帖子路径无效': 'مسار المنشور غير صالح',
      '创作者不存在或暂无投稿': 'المبدع غير موجود أو لا توجد منشورات بعد',
      '帖子不存在或已被删除': 'المنشور غير موجود أو تم حذفه',
      '站点接口已变化，请稍后重试': 'تغيّرت واجهة الموقع، يُرجى المحاولة لاحقاً',
      '站点返回 HTTP {status}': 'أعاد الموقع HTTP {status}',
      '未知列表': 'قائمة غير معروفة',
      '筛选参数无效': 'معامل التصفية غير صالح',
      '分页参数无效': 'معامل التصفح غير صالح',
      '此帖子暂无可用播放地址': 'لا يتوفر فيديو قابل للتشغيل لهذا المنشور',
    },
  };

  const FACET_OPTIONS = [
    { key: 'creator', label: '创作者', type: 'select', default: '', dynamic: true, values: [] },
    { key: 'series', label: '系列', type: 'select', default: '', dynamic: true, values: [] },
    { key: 'character', label: '角色', type: 'select', default: '', dynamic: true, values: [] },
    { key: 'year', label: '年份', type: 'select', default: '', dynamic: true, values: [] },
  ];

  let feedCache = null;
  let creatorsCache = null;
  const creatorPostsCache = Park.utils.lruMap(20);
  const postCache = Park.utils.lruMap(200);

  function safeDecode(value) {
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function encodePath(path) {
    return String(path)
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  function hasControlChars(value) {
    return /[\u0000-\u001f\u007f]/.test(value);
  }

  function normalizePostPath(raw) {
    const cleaned = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned || cleaned.length > 512 || cleaned.includes('\\') || hasControlChars(cleaned)) {
      throw Park.error('NOT_FOUND', '帖子路径无效');
    }
    const parts = cleaned.split('/').map((seg) => safeDecode(seg));
    if (!parts.length || parts.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('/') || hasControlChars(seg))) {
      throw Park.error('NOT_FOUND', '帖子路径无效');
    }
    const head = parts[0].toLowerCase();
    if (RESERVED_PREFIXES.has(head) || head.startsWith('_')) {
      throw Park.error('NOT_FOUND', '帖子路径无效');
    }
    return parts.join('/');
  }

  function normalizeCreator(input) {
    let text = String(input || '').trim();
    if (!text) throw Park.error('CONFIG', '订阅目标无效');
    if (/^https?:\/\//i.test(text)) {
      let url;
      try {
        url = new URL(text);
      } catch (_) {
        throw Park.error('CONFIG', '订阅目标无效');
      }
      if (
        url.protocol !== 'https:' ||
        url.hostname.toLowerCase() !== 'media.contentnetwork.net' ||
        url.username ||
        url.password ||
        (url.port && url.port !== '443')
      ) {
        throw Park.error('CONFIG', '订阅目标无效');
      }
      const match = /^\/creator\/([^/?#]+)\/?$/.exec(url.pathname);
      if (!match) throw Park.error('CONFIG', '订阅目标无效');
      text = safeDecode(match[1]).trim();
    }
    if (
      !text ||
      text.length > 120 ||
      text.includes('/') ||
      text.includes('\\') ||
      text === '.' ||
      text === '..' ||
      hasControlChars(text)
    ) {
      throw Park.error('CONFIG', '订阅目标无效');
    }
    return { id: text, label: text };
  }

  function mediaUrl(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    try {
      const url = new URL(text, BASE);
      const parsed = Park.url.parse(url.href, BASE, [url.hostname]);
      return parsed ? parsed.href : '';
    } catch (_) {
      return '';
    }
  }

  function parseAspect(post) {
    const res = post && post.meta && typeof post.meta.resolution === 'string' ? post.meta.resolution : '';
    const m = /(\d+)\s*[x×]\s*(\d+)/.exec(res);
    if (!m) return undefined;
    const w = parseInt(m[1], 10);
    const h = parseInt(m[2], 10);
    if (w > 0 && h > 0) return w / h;
    return undefined;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(0) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }

  function parseDurationSecs(str) {
    if (!str) return 0;
    const parts = String(str).split(':').map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function formatDurationSecs(secs) {
    if (!secs || secs <= 0) return '';
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return m + ':' + String(s).padStart(2, '0');
  }

  function postIsoDate(post) {
    const year = /^\d{4}$/.test(String(post?.year || '')) ? String(post.year) : '';
    if (!year) return '';
    const month = MONTH_INDEX[String(post?.month || '')] || 1;
    return `${year}-${String(month).padStart(2, '0')}-01T00:00:00Z`;
  }

  function postUploaded(post) {
    const year = /^\d{4}$/.test(String(post?.year || '')) ? String(post.year) : '';
    if (!year) return '';
    const month = MONTH_INDEX[String(post?.month || '')];
    return month ? `${year}-${String(month).padStart(2, '0')}` : year;
  }

  function facetValues(post, field) {
    if (field === 'creator') {
      const c = String(post?.creator || '').trim();
      return c ? [c] : [];
    }
    if (field === 'year') {
      const y = String(post?.year || '').trim();
      return y ? [y] : [];
    }
    const seen = new Set();
    const cosplays = Array.isArray(post?.cosplays) ? post.cosplays : [];
    for (const c of cosplays) {
      const v = String(c?.[field] || '').trim();
      if (!v) continue;
      if (field === 'character' && v.includes(' & ')) {
        for (const part of v.split(' & ')) {
          const trimmed = part.trim();
          if (trimmed) seen.add(trimmed);
        }
      } else {
        seen.add(v);
      }
    }
    return [...seen];
  }

  function heroEyebrow(post) {
    const cosplays = Array.isArray(post?.cosplays) ? post.cosplays : [];
    if (!cosplays.length) return '';
    if (cosplays.length > 1) {
      const firstSeries = String(cosplays[0]?.series || '').trim();
      if (firstSeries && cosplays.every((c) => String(c?.series || '').trim() === firstSeries)) {
        return firstSeries;
      }
      return '';
    }
    return String(cosplays[0]?.series || '').trim();
  }

  function heroLede(post) {
    const lede = String(post?.lede || '').trim();
    if (lede) return lede;
    const cosplays = Array.isArray(post?.cosplays) ? post.cosplays : [];
    const first = String(cosplays[0]?.character || '').trim();
    if (first) {
      if (cosplays.length > 1) return `${first} +${cosplays.length - 1}`;
      return first;
    }
    const creator = String(post?.creator || '').trim();
    if (creator) return creator;
    return String(post?.id || post?.path || '').trim();
  }

  function postTitle(post) {
    const eyebrow = heroEyebrow(post);
    const lede = heroLede(post);
    if (eyebrow && lede && !lede.toLowerCase().includes(eyebrow.toLowerCase())) {
      return `${eyebrow} · ${lede}`;
    }
    return lede || eyebrow || String(post?.id || post?.path || '');
  }

  function platformLabel(platform) {
    if (platform === 'fantia') return 'Fantia';
    if (platform === 'fanclub') return 'Fanclub';
    return String(platform || '').trim();
  }

  function isCoverOf(src, postId) {
    if (!postId) return false;
    const last = String(src || '').split('?')[0].split('/').pop() || '';
    const stem = safeDecode(last).replace(/\.[^.]+$/, '');
    return stem.toLowerCase() === String(postId).toLowerCase();
  }

  function extractMedia(post) {
    const thumb = mediaUrl(post?.thumb);
    const media = [];
    const seen = new Set();

    const rawVideos = Array.isArray(post?.videos) && post.videos.length
      ? post.videos
      : post?.video
        ? [{ url: post.video, name: post.id || 'video', meta: post.meta }]
        : [];

    for (let i = 0; i < rawVideos.length; i++) {
      const v = rawVideos[i];
      const url = mediaUrl(typeof v === 'string' ? v : v?.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const isHls = /\.m3u8(?:\?|$)/i.test(new URL(url).pathname);
      media.push({
        id: 'v:' + i,
        type: 'video',
        url,
        preview: thumb,
        format: isHls ? 'hls' : 'mp4',
        order: media.length,
        name: typeof v === 'object' && v?.name ? String(v.name) : '',
        duration: typeof v === 'object' && v?.meta?.duration ? String(v.meta.duration) : '',
      });
    }

    const hasVideo = media.length > 0;
    const rawImages = Array.isArray(post?.images) ? post.images : [];
    const gallery = hasVideo ? rawImages.filter((src) => !isCoverOf(src, post?.id)) : rawImages;

    for (let i = 0; i < gallery.length; i++) {
      const url = mediaUrl(gallery[i]);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      media.push({
        id: 'i:' + i,
        type: 'image',
        url,
        preview: url,
        order: media.length,
      });
    }

    if (!media.length && thumb) {
      media.push({
        id: 'thumb',
        type: 'image',
        url: thumb,
        preview: thumb,
        order: 0,
      });
    }

    return media;
  }

  function buildPostText(post, media) {
    const lines = [];
    const creator = String(post?.creator || '').trim();
    const pid = String(post?.id || '').trim();
    const uploaded = postUploaded(post);
    const platform = platformLabel(post?.platform);
    const header = [creator, pid ? '#' + pid : '', platform, uploaded].filter(Boolean).join(' · ');
    if (header) lines.push(header);

    const cosplays = Array.isArray(post?.cosplays) ? post.cosplays : [];
    const cosplayLines = [];
    for (const c of cosplays) {
      const pair = [c?.series, c?.character].map((s) => String(s || '').trim()).filter(Boolean).join(' — ');
      if (pair && !cosplayLines.includes(pair)) cosplayLines.push(pair);
    }
    if (cosplayLines.length) lines.push(cosplayLines.join('\n'));

    const videos = Array.isArray(post?.videos) ? post.videos : [];
    const totalSecs = videos.reduce((sum, v) => sum + parseDurationSecs(v?.meta?.duration), 0);
    const totalDur = videos.length > 1 ? formatDurationSecs(totalSecs) : String(post?.meta?.duration || '');
    const m = post?.meta || {};
    const codec = m.codec && m.audioCodec ? `${m.codec} / ${m.audioCodec}` : String(m.codec || '');
    const imgCount = media.filter((x) => x.type === 'image').length || Number(post?.imageCount) || 0;
    const stats = [
      totalDur,
      m.resolution ? String(m.resolution) : '',
      codec,
      m.bitrate ? String(m.bitrate) : '',
      formatBytes(post?.size),
      imgCount ? `${imgCount}P` : '',
    ].filter(Boolean).join(' · ');
    if (stats) lines.push(stats);

    return lines.join('\n');
  }

  function toPostWork(post, detailed = false) {
    const path = normalizePostPath(post?.path);
    const creator = String(post?.creator || '').trim();
    const thumb = mediaUrl(post?.thumb);
    const media = extractMedia(post);
    const firstVideo = media.find((x) => x.type === 'video');
    const firstImage = media.find((x) => x.type === 'image');
    const cover = thumb || firstImage?.preview || '';
    const title = postTitle(post);
    const text = buildPostText(post, media);
    const seriesList = facetValues(post, 'series');
    const characterList = facetValues(post, 'character');
    const year = String(post?.year || '').trim();
    const flatTags = [...new Set([...seriesList, ...characterList, ...(year ? [year] : [])])];
    const videos = Array.isArray(post?.videos) ? post.videos : [];
    const totalSecs = videos.reduce((sum, v) => sum + parseDurationSecs(v?.meta?.duration), 0);
    const duration = videos.length > 1 ? formatDurationSecs(totalSecs) : String(post?.meta?.duration || '');
    const imageCount = media.filter((x) => x.type === 'image').length || Number(post?.imageCount) || 0;
    const aspect = parseAspect(post);
    const sizeText = formatBytes(post?.size);

    const base = {
      id: path,
      title,
      subtitle: text.split('\n')[0] || creator,
      text,
      description: text,
      cover,
      ...(aspect ? { coverAspect: aspect } : {}),
      authors: creator ? [creator] : [],
      uploader: creator,
      url: `${BASE}/${encodePath(path)}/`,
      date: postIsoDate(post),
      uploaded: postUploaded(post),
      ...(duration ? { duration } : {}),
      ...(imageCount ? { pages: imageCount } : {}),
      ...(sizeText ? { size: sizeText } : {}),
      media: media.map(({ id, type, url, preview, format, order }) => ({
        id,
        type,
        url,
        preview,
        ...(format ? { format } : {}),
        order,
      })),
      mediaKind: firstVideo ? 'video' : 'comic',
      presentation: 'post',
      locked: false,
    };

    if (!detailed) {
      return { ...base, tags: flatTags };
    }

    const tagGroups = [];
    if (creator) {
      tagGroups.push({
        namespace: 'cosplayer',
        label: '创作者',
        tags: [{ name: creator, keyword: '', filters: { creator } }],
      });
    }
    if (seriesList.length) {
      tagGroups.push({
        namespace: 'series',
        label: '系列',
        tags: seriesList.map((name) => ({ name, keyword: '', filters: { series: name } })),
      });
    }
    if (characterList.length) {
      tagGroups.push({
        namespace: 'character',
        label: '角色',
        tags: characterList.map((name) => ({ name, keyword: '', filters: { character: name } })),
      });
    }
    if (year) {
      tagGroups.push({
        namespace: 'other',
        label: '年份',
        tags: [{ name: year, keyword: '', filters: { year } }],
      });
    }

    return {
      ...base,
      tags: tagGroups,
      chapters: media.length ? null : [],
      ...(creator ? { authorSearch: { keyword: '', filters: { creator } } } : {}),
    };
  }

  async function apiJson(source, path, params) {
    const res = await source.http.get(BASE + path, {
      params,
      headers: { Accept: 'application/json' },
    });
    if (res.status === 404) throw Park.error('NOT_FOUND', '帖子不存在或已被删除');
    if (!res.ok) {
      throw Park.error('HTTP', '站点返回 HTTP {status}', {
        params: { status: res.status },
        status: res.status,
      });
    }
    let data;
    try {
      data = res.json();
    } catch (_) {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    if (!data || typeof data !== 'object') {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    return data;
  }

  async function loadAllPosts(source) {
    if (feedCache && Date.now() - feedCache.time < CACHE_TTL) {
      return feedCache.posts;
    }
    const data = await apiJson(source, '/_feed', { limit: 10000 });
    if (!Array.isArray(data.posts)) {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    feedCache = { time: Date.now(), posts: data.posts };
    return data.posts;
  }

  async function loadCreators(source) {
    if (creatorsCache && Date.now() - creatorsCache.time < CACHE_TTL) {
      return creatorsCache.creators;
    }
    const data = await apiJson(source, '/_creators');
    if (!Array.isArray(data.creators)) {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    creatorsCache = { time: Date.now(), creators: data.creators };
    return data.creators;
  }

  async function loadCreatorPosts(source, name) {
    const cached = creatorPostsCache.get(name);
    if (cached && Date.now() - cached.time < CACHE_TTL) {
      return cached.posts;
    }
    let data;
    try {
      data = await apiJson(source, '/_creator/' + encodeURIComponent(name));
    } catch (err) {
      if (err && err.code === 'NOT_FOUND') {
        throw Park.error('NOT_FOUND', '创作者不存在或暂无投稿');
      }
      throw err;
    }
    if (!Array.isArray(data.posts)) {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    creatorPostsCache.set(name, { time: Date.now(), posts: data.posts });
    return data.posts;
  }

  async function loadPostDetail(source, summaryOrPath) {
    const path = normalizePostPath(typeof summaryOrPath === 'string' ? summaryOrPath : summaryOrPath?.path);
    const cached = postCache.get(path);
    if (cached && Date.now() - cached.time < POST_TTL) {
      return cached.post;
    }
    const data = await apiJson(source, '/_post', { path });
    if (!data.post || typeof data.post !== 'object') {
      throw Park.error('PARSE', '站点接口已变化，请稍后重试');
    }
    const merged = typeof summaryOrPath === 'object' && summaryOrPath
      ? { ...summaryOrPath, ...data.post, path }
      : { ...data.post, path };
    postCache.set(path, { time: Date.now(), post: merged });
    return merged;
  }

  function hasInlineMedia(post) {
    return (
      (Array.isArray(post?.videos) && post.videos.length > 0) ||
      (Array.isArray(post?.images) && post.images.length > 0) ||
      Boolean(post?.video)
    );
  }

  async function hydratePage(source, list, pageInput) {
    const page = Number(pageInput || 1);
    if (!Number.isInteger(page) || page < 1 || page > 100000) {
      throw Park.error('CONFIG', '分页参数无效');
    }
    const start = (page - 1) * PAGE_SIZE;
    const slice = list.slice(start, start + PAGE_SIZE);
    if (!slice.length) {
      return { items: [], page, total: list.length, totalPages: Math.ceil(list.length / PAGE_SIZE), hasNext: false };
    }
    const detailed = await Park.utils.mapLimit(slice, 4, async (summary) => {
      if (hasInlineMedia(summary)) return summary;
      return loadPostDetail(source, summary);
    });
    const items = detailed.map((p) => toPostWork(p, false));
    const hasNext = start + slice.length < list.length;
    return {
      items,
      page,
      total: list.length,
      totalPages: Math.ceil(list.length / PAGE_SIZE),
      hasNext,
      ...(hasNext ? { cursor: String(page + 1) } : {}),
    };
  }

  function filterPosts(posts, options) {
    const selected = options || {};
    const fields = ['creator', 'series', 'character', 'year'];
    for (const field of fields) {
      const val = selected[field];
      if (val !== undefined && val !== null && typeof val !== 'string') {
        throw Park.error('CONFIG', '筛选参数无效');
      }
      if (typeof val === 'string' && (val.length > 256 || hasControlChars(val))) {
        throw Park.error('CONFIG', '筛选参数无效');
      }
    }
    return posts.filter((post) => {
      for (const field of fields) {
        const wanted = String(selected[field] || '').trim();
        if (!wanted) continue;
        const vals = facetValues(post, field);
        if (!vals.includes(wanted)) return false;
      }
      return true;
    });
  }

  Park.register({
    i18n: I18N,
    key: 'contentnetwork',
    name: 'contentnetwork',
    version: '0.0.1',
    minAppVersion: '0.13.6',
    type: 'comic',
    category: 'other',
    color: '#C8713A',
    language: 'en',
    description: 'Cosplay 创作者媒体归档，支持视频、写真图集与创作者订阅',
    homepage: BASE + '/creators',
    domains: ['contentnetwork.net'],
    linkPatterns: [
      'media\\.contentnetwork\\.net/(?!creators(?:/|$)|creator/|posts(?:/|$)|search(?:/|$)|vault(?:/|$)|_)([^?#]+?)/?(?:[?#]|$)',
    ],
    idExample: 'Rizuna',
    imageHeaders: { Referer: BASE + '/' },
    // 实测 /creators、/_creators、/_feed 均返回 HTTP 403 Cloudflare 验证页，接入无感浏览器会话。
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    imageNetwork: { mode: 'browser', origin: BASE, domains: ['contentnetwork.net'] },
    media: { mode: 'native', scope: 'session', origin: BASE },
    postShortVideos: true,

    defaultFeed: 'latest',
    feeds: [
      { key: 'latest', label: '最新', options: FACET_OPTIONS },
    ],
    searchHint: '搜索创作者、系列或角色',
    searchFilters: FACET_OPTIONS,

    resolveLink(raw) {
      return normalizePostPath(raw);
    },

    async filterOptions(req) {
      const field = String(req?.filter || '');
      if (!['creator', 'series', 'character', 'year'].includes(field)) {
        throw Park.error('CONFIG', '筛选参数无效');
      }
      const posts = await loadAllPosts(this);
      const counts = new Map();
      for (const post of posts) {
        for (const v of facetValues(post, field)) {
          if (!v || v.length > 256 || hasControlChars(v)) continue;
          counts.set(v, (counts.get(v) || 0) + 1);
        }
      }
      const entries = [...counts.entries()].sort(
        field === 'year'
          ? (a, b) => b[0].localeCompare(a[0])
          : (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
      );
      const out = [{ value: '', label: '全部' }];
      for (const [value] of entries) {
        if (out.length >= 500) break;
        out.push({ value, label: value });
      }
      return out;
    },

    async feed(key, req = {}) {
      if (key !== 'latest') throw Park.error('CONFIG', '未知列表');
      const posts = await loadAllPosts(this);
      const filtered = filterPosts(posts, req.options);
      const page = req.cursor ? Number(req.cursor) : Number(req.page || 1);
      return hydratePage(this, filtered, page);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const filters = req.filters || {};
      const hasFilters = ['creator', 'series', 'character', 'year'].some((f) => String(filters[f] || '').trim());
      if (!keyword && !hasFilters) return { items: [], page: 1, hasNext: false };
      if (keyword.length > 200) throw Park.error('CONFIG', '筛选参数无效');

      let posts;
      if (keyword) {
        const data = await apiJson(this, '/_search', { q: keyword });
        if (!Array.isArray(data.posts)) {
          throw Park.error('PARSE', '站点接口已变化，请稍后重试');
        }
        posts = data.posts;
        if (!posts.length && Array.isArray(data.creators) && data.creators.length) {
          const matched = data.creators.find((c) => String(c?.name || '').toLowerCase() === keyword.toLowerCase()) || data.creators[0];
          if (matched && matched.name) {
            posts = await loadCreatorPosts(this, String(matched.name));
          }
        }
      } else {
        posts = await loadAllPosts(this);
      }

      const filtered = filterPosts(posts, filters);
      const page = req.cursor ? Number(req.cursor) : Number(req.page || 1);
      return hydratePage(this, filtered, page);
    },

    async detail(id) {
      const post = await loadPostDetail(this, id);
      return toPostWork(post, true);
    },

    async chapter(id) {
      const post = await loadPostDetail(this, id);
      const media = extractMedia(post);
      return {
        pages: media.filter((m) => m.type === 'image').map((m) => ({ url: m.url })),
      };
    },

    async videos(id, episodeId) {
      const post = await loadPostDetail(this, id);
      const media = extractMedia(post).filter((m) => m.type === 'video');
      if (!media.length) throw Park.error('UNSUPPORTED', '此帖子暂无可用播放地址');
      const selected = episodeId && episodeId !== '_'
        ? media.filter((m) => m.id === String(episodeId))
        : media;
      const list = selected.length ? selected : media;
      return list.map((m, i) => ({
        url: m.url,
        label: m.name || String(i + 1),
        format: m.format || 'mp4',
        ...(i === 0 ? { preferred: true } : {}),
        headers: { Referer: BASE + '/' },
      }));
    },

    subscription: {
      joinedCreators: true,
      hint: '无需登录即可浏览并订阅全部创作者；站点受 Cloudflare 保护，访问时将通过应用内浏览器会话验证。',
      normalize: normalizeCreator,

      async resolve(input) {
        const target = normalizeCreator(input);
        const creators = await loadCreators(this);
        const matched = creators.find((c) => String(c?.name || '').toLowerCase() === target.id.toLowerCase());
        if (matched && matched.name) {
          return { id: String(matched.name), label: String(matched.name) };
        }
        const posts = await loadCreatorPosts(this, target.id);
        if (!posts.length) throw Park.error('NOT_FOUND', '创作者不存在或暂无投稿');
        return target;
      },

      async targets(options = {}) {
        const creators = await loadCreators(this);
        const query = String(options?.query || '').trim().toLowerCase();
        const targets = [];
        for (const c of creators) {
          const name = String(c?.name || '').trim();
          if (!name || hasControlChars(name)) continue;
          if (query && !name.toLowerCase().includes(query)) continue;
          const count = Number(c?.postCount);
          targets.push({
            id: name,
            label: Number.isFinite(count) && count >= 0 ? `${name} (${count})` : name,
            kind: 'creator',
          });
        }
        return { targets, hasNext: false, queryApplied: Boolean(query) };
      },

      async posts(input, options = {}) {
        const target = normalizeCreator(input);
        const posts = await loadCreatorPosts(this, target.id);
        const page = options?.cursor ? Number(options.cursor) : Number(options?.page || 1);
        return hydratePage(this, posts, page);
      },

      async media(scope, options = {}) {
        if (scope?.search) {
          return this.search({ ...options, ...scope.search });
        }
        if (scope?.target) {
          return this.subscription.posts.call(this, scope.target, options);
        }
        return this.feed(scope?.feed || 'latest', { ...options, options: scope?.options });
      },
    },
  });
})();

Park.enableUpdateSubscriptions(Park.__pending, {
  dimensions: [
    { key: 'posts', label: '创作者', hint: '创作者名称或主页链接' },
    { key: 'search', label: '搜索关键词', hint: '输入系列、角色或创作者关键词' },
  ],
});
