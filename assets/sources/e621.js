(function () {
'use strict';
const E621_API = 'https://e621.net';
const E621_UA = 'HentaiPark/0.17.2 (https://github.com/twobirdsfly/Hentai-Park)';
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function toBase64(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    out += B64_CHARS[a >> 2] + B64_CHARS[((a & 3) << 4) | (b >> 4)]
      + (i + 1 < bytes.length ? B64_CHARS[((b & 15) << 2) | (c >> 6)] : '=')
      + (i + 2 < bytes.length ? B64_CHARS[c & 63] : '=');
  }
  return out;
}
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
const VIDEO_EXTS = ['mp4', 'webm'];

const publicUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const u = new URL(value.trim(), E621_API);
    return Park.url.parse(u.href, E621_API, [u.hostname]) ? u.href : '';
  } catch (_) {
    return '';
  }
};

const ratingOf = (rating) => ({ s: 'safe', q: 'r18', e: 'r18' })[rating] || 'unknown';
const pageOf = (value) => Math.max(1, Math.floor(Number(value) || 1));
const idOf = (value) => {
  const id = String(value);
  if (!/^[1-9]\d{0,11}$/.test(id)) throw Park.error('NOT_FOUND', '内容不存在或已被删除');
  return id;
};

const ratingOption = {
  key: 'rating',
  label: '站点分级',
  default: '',
  values: [
    { value: '', label: '全部' },
    { value: 's', label: 'Safe' },
    { value: 'q', label: 'Questionable' },
    { value: 'e', label: 'Explicit' },
  ],
};

const mediaTypeOption = {
  key: 'mediaType',
  label: '内容类型',
  default: '',
  values: [
    { value: '', label: '全部' },
    { value: 'image', label: '图片' },
    { value: 'video', label: '视频' },
  ],
};

const sortOption = {
  key: 'sort',
  label: '排序',
  default: '',
  values: [
    { value: '', label: '默认' },
    { value: 'rank', label: '热门' },
    { value: 'score', label: '评分' },
    { value: 'favcount', label: '收藏' },
    { value: 'date', label: '最新' },
  ],
};

const scaleOption = {
  key: 'scale',
  label: '榜单周期',
  default: 'day',
  values: [
    { value: 'day', label: '今日' },
    { value: 'week', label: '本周' },
    { value: 'month', label: '本月' },
  ],
};

function formatDuration(sec) {
  const n = Math.floor(Number(sec) || 0);
  if (!n || n <= 0) return '';
  const m = Math.floor(n / 60);
  const s = n % 60;
  return m + ':' + String(s).padStart(2, '0');
}

function filterTags(keyword, filters = {}, common = {}) {
  const rating = String(filters.rating || '');
  const sort = String(filters.sort || '');
  const mediaType = String(filters.mediaType || '');
  if (
    !['', 's', 'q', 'e'].includes(rating) ||
    !['', 'rank', 'score', 'favcount', 'date'].includes(sort) ||
    !['', 'image', 'video'].includes(mediaType)
  ) {
    throw Park.error('CONFIG', '筛选参数无效');
  }
  let words = String(keyword || '').trim().split(/\s+/).filter(Boolean);
  if (rating) {
    words = words.filter((w) => !/^-?rating:/i.test(w));
    words.push('rating:' + rating);
  }
  if (mediaType === 'video') {
    words = words.filter((w) => !/^[~-]?type:(?:webm|mp4|swf|jpg|png|gif)$/i.test(w));
    words.push('~type:webm', '~type:mp4');
  } else if (mediaType === 'image') {
    words = words.filter((w) => !/^[~-]?type:(?:webm|mp4|swf)$/i.test(w));
    words.push('-type:webm', '-type:mp4', '-type:swf');
  }
  if (sort) {
    words = words.filter((w) => !/^-?order:/i.test(w));
    words.push('order:' + (sort === 'date' ? 'id_desc' : sort));
  }
  for (const [dimension, tag] of [['score', 'score'], ['favorites', 'favcount']]) {
    const range = common[dimension];
    if (!range || (range.min === undefined && range.max === undefined)) continue;
    words = words.filter((w) => !new RegExp('^-?' + tag + ':', 'i').test(w));
    words.push(tag + ':' + (range.min ?? '') + '..' + (range.max ?? ''));
  }
  return words.join(' ');
}

function extractPostFile(post) {
  // Support both e621 2026 flat `files` schema and legacy `file`/`preview`/`sample` schema
  const files = post.files;
  if (files && typeof files === 'object') {
    const meta = files.meta || {};
    const orig = files.original || {};
    const prev = files.preview || {};
    const samp = files.sample || {};
    const vid = files.video || null;
    const ext = String(meta.ext || '').toLowerCase();
    const originalUrl = publicUrl(orig.url);
    const previewUrl = publicUrl(prev.jpg || prev.webp || samp.jpg || samp.webp || (!VIDEO_EXTS.includes(ext) ? originalUrl : ''));
    const sampleUrl = publicUrl(samp.jpg || samp.webp || '');
    const width = Number(orig.width) || Number(samp.width) || Number(prev.width) || 0;
    const height = Number(orig.height) || Number(samp.height) || Number(prev.height) || 0;
    const duration = Number(meta.duration) || 0;
    return { ext, originalUrl, previewUrl, sampleUrl, width, height, duration, videoObj: vid, alternates: null };
  }
  const f = post.file || {};
  const prev = post.preview || {};
  const samp = post.sample || {};
  const ext = String(f.ext || '').toLowerCase();
  const originalUrl = publicUrl(f.url);
  const previewUrl = publicUrl(prev.url || samp.url || (!VIDEO_EXTS.includes(ext) ? originalUrl : ''));
  const sampleUrl = publicUrl(samp.url || '');
  const width = Number(f.width) || Number(samp.width) || Number(prev.width) || 0;
  const height = Number(f.height) || Number(samp.height) || Number(prev.height) || 0;
  const duration = Number(post.duration) || 0;
  return { ext, originalUrl, previewUrl, sampleUrl, width, height, duration, videoObj: null, alternates: samp.alternates || null };
}

function extractVideos(post) {
  const info = extractPostFile(post);
  if (!VIDEO_EXTS.includes(info.ext)) return [];
  const out = [];
  const seenUrl = new Set();
  const push = (urlRaw, quality, label, format) => {
    const url = publicUrl(urlRaw);
    if (!url || seenUrl.has(url)) return;
    seenUrl.add(url);
    out.push({
      quality: Number(quality) || 0,
      label,
      format,
      url,
      headers: { Referer: E621_API + '/' },
    });
  };

  if (info.videoObj && typeof info.videoObj === 'object') {
    const v = info.videoObj;
    const variants = v.variants || {};
    if (variants.mp4 && variants.mp4.url) {
      const q = Number(variants.mp4.height) || info.height || 1080;
      push(variants.mp4.url, q, q + 'P MP4', 'mp4');
    }
    const samples = v.samples || {};
    for (const [key, item] of Object.entries(samples)) {
      if (!item || !item.url) continue;
      const q = Number(item.height) || parseInt(key, 10) || 480;
      const fmt = /\.webm(?:$|\?)/i.test(item.url) ? 'webm' : 'mp4';
      push(item.url, q, q + 'P ' + fmt.toUpperCase(), fmt);
    }
    if (v.original && v.original.url) {
      const q = Number(v.original.height) || info.height || 1080;
      const fmt = info.ext === 'webm' ? 'webm' : 'mp4';
      push(v.original.url, q + (fmt === 'mp4' ? 1 : 0), q + 'P ' + fmt.toUpperCase(), fmt);
    }
  } else if (info.alternates && typeof info.alternates === 'object') {
    for (const [key, alt] of Object.entries(info.alternates)) {
      if (!alt || !Array.isArray(alt.urls)) continue;
      const mp4Url = alt.urls.find((u) => typeof u === 'string' && /\.mp4(?:$|\?)/i.test(u));
      const anyUrl = mp4Url || alt.urls.find((u) => typeof u === 'string' && u);
      if (!anyUrl) continue;
      const q = Number(alt.height) || parseInt(key, 10) || info.height || 720;
      const fmt = /\.webm(?:$|\?)/i.test(anyUrl) ? 'webm' : 'mp4';
      push(anyUrl, q, q + 'P ' + fmt.toUpperCase(), fmt);
    }
  }

  if (info.originalUrl) {
    const q = info.height || 1080;
    const fmt = info.ext === 'webm' ? 'webm' : 'mp4';
    push(info.originalUrl, q, q + 'P ' + fmt.toUpperCase(), fmt);
  }

  out.sort((a, b) => {
    // Prefer MP4 over WebM at comparable quality for universal hardware decoding
    if (a.format !== b.format) return a.format === 'mp4' ? -1 : 1;
    return b.quality - a.quality;
  });
  const best = out.find((x) => x.format === 'mp4' && x.quality <= 1080) || out[0];
  if (best) best.preferred = true;
  return out;
}

function readable(post) {
  if (!post || !Number.isSafeInteger(post.id)) return false;
  if (post.flags && post.flags.deleted) return false;
  const info = extractPostFile(post);
  if (IMAGE_EXTS.includes(info.ext)) return !!info.originalUrl;
  if (VIDEO_EXTS.includes(info.ext)) return extractVideos(post).length > 0;
  return false;
}

function extractTagGroups(post) {
  const out = [];
  if (post.rating) {
    out.push({
      namespace: 'rating',
      label: '原站分级',
      tags: [{ name: 'rating:' + post.rating, keyword: 'rating:' + post.rating }],
    });
  }
  const raw = post.tags;
  if (Array.isArray(raw)) {
    const list = raw
      .filter((t) => typeof t === 'string' && t)
      .slice(0, 80)
      .map((name) => ({ name: name.replace(/_/g, ' '), keyword: name }));
    if (list.length) out.push({ namespace: 'general', label: '标签', tags: list });
    return out;
  }
  if (raw && typeof raw === 'object') {
    const groups = [
      ['artist', '画师', 'artist'],
      ['copyright', '作品', 'copyright'],
      ['character', '角色', 'character'],
      ['species', '种族', 'species'],
      ['general', '标签', 'general'],
    ];
    for (const [namespace, label, key] of groups) {
      const arr = Array.isArray(raw[key]) ? raw[key] : [];
      if (!arr.length) continue;
      out.push({
        namespace,
        label,
        tags: arr.filter((t) => typeof t === 'string' && t).map((name) => ({ name: name.replace(/_/g, ' '), keyword: name })),
      });
    }
  }
  return out;
}

function extractAuthors(post) {
  if (post.tags && !Array.isArray(post.tags) && Array.isArray(post.tags.artist)) {
    return post.tags.artist.filter((a) => typeof a === 'string' && a && a !== 'conditional_dnp');
  }
  if (typeof post.uploader_name === 'string' && post.uploader_name) {
    return [post.uploader_name];
  }
  return [];
}

function extractTitle(post) {
  const rawTags = post.tags;
  if (rawTags && !Array.isArray(rawTags)) {
    const chars = Array.isArray(rawTags.character) ? rawTags.character : [];
    const copy = Array.isArray(rawTags.copyright) ? rawTags.copyright : [];
    const artist = Array.isArray(rawTags.artist) ? rawTags.artist.filter((a) => a !== 'conditional_dnp') : [];
    const picked = chars.concat(copy).slice(0, 3);
    if (picked.length) return picked.map((s) => s.replace(/_/g, ' ')).join('、');
    if (artist.length) return artist.slice(0, 2).map((s) => s.replace(/_/g, ' ')).join('、') + ' #' + post.id;
  }
  const descLine = String(post.description || '')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (descLine && descLine.length >= 2 && descLine.length <= 90) {
    return descLine;
  }
  if (Array.isArray(rawTags) && rawTags.length) {
    const clean = rawTags
      .filter((t) => typeof t === 'string' && !/^\d{4}$/.test(t) && !/^(?:hi_res|absurd_res|animated|video|sound|webm|mp4|digital_media_\(artwork\)|mammal|anthro|solo|duo|group)$/i.test(t))
      .slice(0, 4);
    if (clean.length) return clean.map((s) => s.replace(/_/g, ' ')).join(' · ');
  }
  return 'e621 #' + post.id;
}

function postItem(post) {
  if (!post || !post.id) throw Park.error('PARSE', 'e621 返回无效数据');
  const info = extractPostFile(post);
  const isVideo = VIDEO_EXTS.includes(info.ext);
  const stats = post.stats || {};
  const scoreObj = stats.score || post.score || {};
  const scoreTotal = Number(scoreObj.total ?? scoreObj) || 0;
  const favCount = Number(stats.fav_count ?? post.fav_count) || 0;
  const durationText = isVideo ? formatDuration(info.duration) : '';
  const rating = String(post.rating || '');
  return {
    id: idOf(post.id),
    title: extractTitle(post),
    cover: info.previewUrl || info.sampleUrl || (!isVideo ? info.originalUrl : ''),
    url: E621_API + '/posts/' + post.id,
    mediaKind: isVideo ? 'video' : 'comic',
    subtitle: [
      isVideo ? (durationText ? '视频 · ' + durationText : '视频') : info.ext ? info.ext.toUpperCase() : '',
      rating ? 'rating:' + rating : '',
      Number.isFinite(scoreTotal) ? '★ ' + scoreTotal : '',
    ]
      .filter(Boolean)
      .join(' · '),
    duration: durationText || undefined,
    likes: favCount,
    contentRating: ratingOf(rating),
    coverRating: ratingOf(rating),
    coverAspect: info.width && info.height ? info.width / info.height : null,
    authors: extractAuthors(post),
    uploaded: post.created_at || '',
    tags: extractTagGroups(post),
    pages: isVideo ? undefined : 1,
  };
}

Park.register({
  i18n: {
    'zh-Hant': {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'Furry 與二次元圖集動畫社群，支援圖片原圖、多畫質影片、標籤聯想與分級篩選',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': '支援原站英文標籤（空格分隔、詞內底線）、rating:s/q/e、type:webm 與 order:score',
      '原站分级': '原站分級',
      '画师': '繪師',
      '作品': '作品',
      '种族': '種族',
      '内容类型': '內容類型',
      '榜单周期': '榜單週期',
      '动画视频': '動畫影片',
      'e621 返回无效数据': 'e621 傳回無效資料',
      '未知 e621 列表': '未知 e621 清單',
      'e621 帖子没有可用媒体': 'e621 貼文沒有可用媒體',
    },
    ja: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'ケモノ・二次元イラストと動画のコミュニティ。原寸画像・複数画質動画・タグ補完・レーティング絞り込みに対応',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': '英語タグ（スペース区切り・語内は _）、rating:s/q/e、type:webm、order:score に対応',
      '原站分级': '元サイトの区分',
      '画师': '絵師',
      '作品': '作品',
      '种族': '種族',
      '内容类型': 'コンテンツ種別',
      '榜单周期': '集計期間',
      '动画视频': '動画',
      'e621 返回无效数据': 'e621 の応答データが無効です',
      '未知 e621 列表': '不明な e621 リスト',
      'e621 帖子没有可用媒体': 'この e621 投稿には利用可能なメディアがありません',
    },
    ko: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': '퍼리 및 2D 일러스트·애니메이션 커뮤니티; 원본 이미지, 다중 화질 동영상, 태그 자동완성 및 등급 필터 지원',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': '영문 태그(공백 구분, 단어 내 밑줄), rating:s/q/e, type:webm, order:score 지원',
      '原站分级': '원본 사이트 등급',
      '画师': '작가',
      '作品': '작품',
      '种族': '종족',
      '内容类型': '콘텐츠 유형',
      '榜单周期': '랭킹 기간',
      '动画视频': '동영상',
      'e621 返回无效数据': 'e621에서 잘못된 데이터를 반환했습니다',
      '未知 e621 列表': '알 수 없는 e621 목록',
      'e621 帖子没有可用媒体': '이 e621 게시물에 사용 가능한 미디어가 없습니다',
    },
    en: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'Furry and illustration/animation booru with original images, multi-quality videos, tag autocomplete and rating filters',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': 'Use space-separated tags with underscores inside tags, rating:s/q/e, type:webm, and order:score',
      '原站分级': 'Original rating',
      '画师': 'Artist',
      '作品': 'Copyright',
      '种族': 'Species',
      '内容类型': 'Media type',
      '榜单周期': 'Timeframe',
      '动画视频': 'Videos',
      'e621 返回无效数据': 'e621 returned invalid data',
      '未知 e621 列表': 'Unknown e621 feed',
      'e621 帖子没有可用媒体': 'This e621 post has no available media',
    },
    es: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'Comunidad furry de ilustraciones y animaciones con imágenes originales, videos en varias calidades, autocompletado y filtros',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': 'Usa etiquetas separadas por espacios con guiones bajos internos, rating:s/q/e, type:webm y order:score',
      '原站分级': 'Clasificación original',
      '画师': 'Artista',
      '作品': 'Obra',
      '种族': 'Especie',
      '内容类型': 'Tipo de contenido',
      '榜单周期': 'Periodo',
      '动画视频': 'Videos',
      'e621 返回无效数据': 'e621 devolvió datos no válidos',
      '未知 e621 列表': 'Lista de e621 desconocida',
      'e621 帖子没有可用媒体': 'Esta publicación de e621 no tiene contenido disponible',
    },
    ru: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'Сообщество фурри-артов и анимаций с оригиналами изображений, видео в разных качествах, подсказками тегов и фильтрами',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': 'Используйте теги через пробел с подчёркиванием внутри, rating:s/q/e, type:webm и order:score',
      '原站分级': 'Рейтинг сайта',
      '画师': 'Художник',
      '作品': 'Произведение',
      '种族': 'Вид',
      '内容类型': 'Тип контента',
      '榜单周期': 'Период',
      '动画视频': 'Видео',
      'e621 返回无效数据': 'e621 вернул некорректные данные',
      '未知 e621 列表': 'Неизвестный список e621',
      'e621 帖子没有可用媒体': 'Для этой публикации e621 нет доступных медиафайлов',
    },
    ar: {
      'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选': 'مجتمع رسوم ورسوم متحركة يدعم الصور الأصلية والفيديو متعدد الجودات وإكمال الوسوم وتصفية التصنيفات',
      '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score': 'استخدم وسوماً مفصولة بمسافات مع شرطات سفلية داخل الوسم وrating:s/q/e وtype:webm وorder:score',
      '原站分级': 'تصنيف الموقع الأصلي',
      '画师': 'الفنان',
      '作品': 'العمل',
      '种族': 'الفصيلة',
      '内容类型': 'نوع المحتوى',
      '榜单周期': 'الفترة',
      '动画视频': 'فيديو',
      'e621 返回无效数据': 'أعاد e621 بيانات غير صالحة',
      '未知 e621 列表': 'قائمة e621 غير معروفة',
      'e621 帖子没有可用媒体': 'لا تتوفر وسائط لهذا المنشور في e621',
    },
  },
  key: 'e621',
  name: 'e621',
  version: '0.0.3',
  minAppVersion: '0.13.6',
  apiVersion: 2,
  type: 'comic',
  category: 'illustration',
  language: 'en',
  color: '#012E57',
  homepage: E621_API,
  description: 'Furry 与二次元图集动画社区，支持图片原图、多清晰度视频、标签联想与分级筛选',
  domains: ['e621.net'],
  imageHeaders: { 'User-Agent': E621_UA },
  media: { mode: 'native', scope: 'session', origin: E621_API },
  network: { mode: 'native', vpnHint: true, headers: { 'User-Agent': E621_UA, Accept: 'application/json' } },
  authHeaders() {
    const cred = this.store.get('account');
    if (cred && cred.login && cred.apiKey) {
      return { Authorization: 'Basic ' + toBase64(cred.login + ':' + cred.apiKey) };
    }
    return {};
  },
  account: {
    type: 'password',
    title: '登录',
    hint: '登录后可使用原站账号功能',
    loginUrl: 'https://e621.net/session/new',
    cookieUrl: 'https://e621.net',
    fields: [
      { key: 'username', label: '账号' },
      { key: 'password', label: 'API 密钥', secret: true },
    ],
    async login(values) {
      if (values && (values.username || values.password)) {
        const login = String(values.username || '').trim();
        const apiKey = String(values.password || '').trim();
        if (!login || !apiKey) throw Park.error('LOGIN_REQUIRED', '需要登录');
        const headers = { Authorization: 'Basic ' + toBase64(login + ':' + apiKey) };
        const res = await this.http.get(E621_API + '/favorites.json', { params: { limit: 1 }, headers });
        if (!res.ok) throw Park.error('LOGIN_REQUIRED', '需要登录');
        this.store.set('account', { login, apiKey, name: login });
        return { name: login };
      }
      if (values && typeof values === 'object' && Object.keys(values).length) {
        await this.cookies.set(E621_API, values);
        const st = await this.account.status.call(this);
        if (!st.loggedIn) throw Park.error('LOGIN_REQUIRED', '需要登录');
        return { name: st.name };
      }
      throw Park.error('LOGIN_REQUIRED', '需要登录');
    },
    async logout() {
      this.store.set('account', null);
      await this.cookies.clear(E621_API);
    },
    async status() {
      const cred = this.store.get('account');
      const cookies = await this.cookies.get(E621_API);
      const hasCookie = Boolean(cookies && (cookies._e621_session || cookies.remember));
      if ((!cred || !cred.apiKey) && !hasCookie) {
        return { loggedIn: false, configured: false, name: '' };
      }
      if (cred && cred.login && cred.apiKey) {
        try {
          const res = await this.http.get(E621_API + '/favorites.json', { params: { limit: 1 }, headers: this.authHeaders() });
          if (res.status === 401 || res.status === 403) {
            this.store.set('account', null);
            return { loggedIn: false, configured: false, name: '' };
          }
          if (res.ok) return { loggedIn: true, configured: true, name: String(cred.name || cred.login) };
        } catch (_) {}
      }
      return { loggedIn: Boolean(cred?.apiKey || hasCookie), configured: true, name: String(cred?.name || cred?.login || '') };
    },
  },
  defaultFeed: 'popular',
  feeds: [
    {
      key: 'popular',
      label: '热门',
      options: [ratingOption, mediaTypeOption, sortOption],
      commonFilters: { score: { range: true }, favorites: { range: true } },
    },
    {
      key: 'ranking',
      label: '排行',
      options: [scaleOption, ratingOption, mediaTypeOption],
    },
    {
      key: 'latest',
      label: '最新',
      options: [ratingOption, mediaTypeOption, { ...sortOption, default: 'date' }],
      commonFilters: { score: { range: true }, favorites: { range: true } },
    },
    {
      key: 'video',
      label: '动画视频',
      options: [ratingOption, { ...sortOption, default: 'score' }],
      commonFilters: { score: { range: true }, favorites: { range: true } },
    },
  ],
  searchFilters: [ratingOption, mediaTypeOption, sortOption],
  searchCommonFilters: { score: { range: true }, favorites: { range: true } },
  linkPatterns: ['e621\\.net/posts/(\\d+)'],
  idPattern: '^(\\d{1,12})$',
  searchHint: '支持原站英文标签（空格分隔、词内下划线）、rating:s/q/e、type:webm 与 order:score',

  async listing(path, params, page) {
    const p = pageOf(page);
    const data = await this.http.json(E621_API + path, { params: { ...params, page: p, limit: 24 }, headers: this.authHeaders() });
    const rows = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : null);
    if (!rows) throw Park.error('PARSE', 'e621 返回无效数据');
    const items = [];
    for (const post of rows) {
      if (!post || !Number.isSafeInteger(post.id)) continue;
      if (!readable(post)) continue;
      items.push(postItem(post));
    }
    return { items, page: p, hasNext: rows.length >= 20 };
  },

  async requireFavoriteUser() {
    const st = await this.account.status.call(this);
    if (!st.loggedIn || !st.name) throw Park.error('LOGIN_REQUIRED', '请先登录');
    return st.name;
  },

  async favoriteFolders() {
    const user = await this.requireFavoriteUser();
    const folders = [{ id: 'all', name: '全部收藏' }];
    try {
      const rows = await this.http.json(E621_API + '/post_sets.json', {
        params: { 'search[creator_name]': user, limit: 100 },
        headers: this.authHeaders(),
      });
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const shortname = String(row?.shortname || '').trim();
          const name = String(row?.name || shortname).trim();
          if (!shortname || !name) continue;
          folders.push({
            id: 'set:' + shortname,
            name,
            ...(Number.isFinite(Number(row?.post_count)) ? { count: Number(row.post_count) } : {}),
          });
        }
      }
    } catch (_) {}
    return folders;
  },

  async favorites({ folder = 'all', page = 1 } = {}) {
    const user = await this.requireFavoriteUser();
    const spec = String(folder || 'all');
    const tags = spec.startsWith('set:')
      ? 'set:' + spec.slice(4).replace(/\s+/g, '_')
      : 'fav:' + user.replace(/\s+/g, '_');
    return this.listing('/posts.json', { tags }, page);
  },

  async feed(key, req = {}) {
    const opts = req.options || {};
    if (key === 'ranking') {
      const scale = String(opts.scale || 'day');
      if (!['day', 'week', 'month'].includes(scale)) throw Park.error('CONFIG', '筛选参数无效');
      const rating = String(opts.rating || '');
      const mediaType = String(opts.mediaType || '');
      const data = await this.http.json(E621_API + '/popular.json', { params: { scale }, headers: this.authHeaders() });
      const rows = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : null);
      if (!rows) throw Park.error('PARSE', 'e621 返回无效数据');
      const items = [];
      for (const post of rows) {
        if (!readable(post)) continue;
        if (rating && post.rating !== rating) continue;
        const ext = extractPostFile(post).ext;
        if (mediaType === 'video' && !VIDEO_EXTS.includes(ext)) continue;
        if (mediaType === 'image' && !IMAGE_EXTS.includes(ext)) continue;
        items.push(postItem(post));
      }
      return { items, page: 1, hasNext: false };
    }
    if (key === 'popular') {
      const tags = filterTags('', { sort: 'rank', ...opts }, req.common);
      return this.listing('/posts.json', { tags }, req.page);
    }
    if (key === 'latest') {
      const tags = filterTags('', { sort: 'date', ...opts }, req.common);
      return this.listing('/posts.json', { tags }, req.page);
    }
    if (key === 'video') {
      const tags = filterTags('', { mediaType: 'video', sort: 'score', ...opts }, req.common);
      return this.listing('/posts.json', { tags }, req.page);
    }
    throw Park.error('CONFIG', '未知 e621 列表');
  },

  async search(req = {}) {
    const keyword = filterTags(req.keyword, req.filters, req.common);
    if (!keyword) return { items: [], page: 1, hasNext: false };
    return this.listing('/posts.json', { tags: keyword }, req.page);
  },

  async searchSuggestions(keyword) {
    const match = /^(.*\s)?([~-]?)([^\s:]{2,})$/.exec(String(keyword || ''));
    if (!match) return [];
    const rows = await this.http.json(E621_API + '/tags/autocomplete.json', {
      params: { 'search[name_matches]': match[3] },
    });
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((row) => row && typeof row.name === 'string')
      .slice(0, 12)
      .map((row) => ({
        keyword: (match[1] || '') + match[2] + row.name,
        label: row.name.replace(/_/g, ' '),
        subtitle: Number.isFinite(row.post_count) ? String(row.post_count) : '',
      }));
  },

  async post(value) {
    const id = idOf(value);
    const data = await this.http.json(E621_API + '/posts/' + id + '.json', { headers: this.authHeaders() });
    const post = data && data.post ? data.post : data;
    if (!post || String(post.id) !== id) throw Park.error('PARSE', 'e621 返回无效数据');
    if (!readable(post)) throw Park.error('NOT_FOUND', 'e621 帖子没有可用媒体');
    return post;
  },

  async detail(value) {
    const post = await this.post(value);
    const item = postItem(post);
    const stats = post.stats || {};
    const score = stats.score?.total ?? post.score?.total ?? '';
    const descParts = [
      String(post.description || '').trim(),
      [
        post.rating ? 'rating:' + post.rating : '',
        score !== '' ? 'score:' + score : '',
        Number.isFinite(item.likes) ? 'fav:' + item.likes : '',
      ]
        .filter(Boolean)
        .join(' · '),
      ...(Array.isArray(post.sources) ? post.sources.slice(0, 5) : []),
    ].filter(Boolean);
    return {
      ...item,
      chapters: null,
      description: descParts.join('\n'),
      tags: extractTagGroups(post),
    };
  },

  async chapter(value, chapterId) {
    if (chapterId && chapterId !== '_') throw Park.error('NOT_FOUND', '内容不存在或已被删除');
    const post = await this.post(value);
    const info = extractPostFile(post);
    if (!IMAGE_EXTS.includes(info.ext) || !info.originalUrl) {
      throw Park.error('NOT_FOUND', 'e621 帖子没有可用媒体');
    }
    return {
      pages: [
        {
          url: info.originalUrl,
          width: info.width || undefined,
          height: info.height || undefined,
        },
      ],
    };
  },

  async videos(value) {
    const post = await this.post(value);
    const list = extractVideos(post);
    if (!list.length) throw Park.error('UNSUPPORTED', 'e621 帖子没有可用媒体');
    return list;
  },

  async comments(value, req = {}) {
    const id = idOf(value);
    const page = pageOf(req.page);
    if (req.parentId) return { items: [], hasNext: false };
    const rows = await this.http.json(E621_API + '/comments.json', {
      params: { group_by: 'comment', 'search[post_id]': id, limit: 20, page },
    });
    if (!Array.isArray(rows)) return { items: [], hasNext: false };
    const items = rows
      .filter((c) => c && !c.is_hidden && typeof c.body === 'string')
      .map((c) => ({
        id: String(c.id),
        author: {
          name: String(c.creator_name || c.creator_id || ''),
          url: c.creator_id ? E621_API + '/users/' + c.creator_id : undefined,
        },
        body: Park.comments.text(c.body),
        date: c.created_at || '',
        likes: Number(c.score) || 0,
      }))
      .filter((c) => c.body.length);
    return { items, hasNext: rows.length >= 20 };
  },
});

Park.enableUpdateSubscriptions(Park.__pending, {
  dimensions: [
    { key: 'search', label: '标签或画师关键词', hint: '输入英文标签或画师名，例如 wolf rating:e' },
  ],
});
})();
