/* 2048AI 短剧：JSON 接口站点，封面前 100 字节使用固定密钥 XOR 加密，播放地址经站点代理转换为标准 HLS。 */
Park.register({
  i18n: {
    "zh-Hant": {
      "2048AI短剧": "2048AI短劇",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "AI成人短劇，支援推薦、榜單、搜尋和分集播放",
      "追剧榜": "追劇榜",
      "追剧日历": "追劇日曆",
      "搜索短剧名称": "搜尋短劇名稱",
      "AI短剧作品或分集不存在": "AI短劇作品或分集不存在",
      "AI短剧请求失败": "AI短劇請求失敗",
      "AI短剧数据解析失败": "AI短劇資料解析失敗",
      "AI短剧列表选项无效": "AI短劇列表選項無效",
      "AI短剧访问受限": "AI短劇存取受限",
      "AI短剧该分集暂无可用播放地址": "AI短劇此分集暫無可用播放網址",
      "AI短剧播放地址无效": "AI短劇播放網址無效"
    },
    "ja": {
      "2048AI短剧": "2048AIショートドラマ",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "AI成人向けショートドラマ。おすすめ、ランキング、検索、話数別再生に対応",
      "追剧榜": "視聴ランキング",
      "追剧日历": "更新カレンダー",
      "搜索短剧名称": "ショートドラマ名を検索",
      "AI短剧作品或分集不存在": "AIショートドラマの作品またはエピソードが見つかりません",
      "AI短剧请求失败": "AIショートドラマへのリクエストに失敗しました",
      "AI短剧数据解析失败": "AIショートドラマのデータを解析できませんでした",
      "AI短剧列表选项无效": "AIショートドラマの一覧オプションが無効です",
      "AI短剧访问受限": "AIショートドラマへのアクセスが制限されています",
      "AI短剧该分集暂无可用播放地址": "このAIショートドラマのエピソードには再生可能なURLがありません",
      "AI短剧播放地址无效": "AIショートドラマの再生URLが無効です"
    },
    "ko": {
      "2048AI短剧": "2048AI 숏드라마",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "AI 성인 숏드라마. 추천, 순위, 검색 및 회차별 재생 지원",
      "追剧榜": "드라마 순위",
      "追剧日历": "업데이트 캘린더",
      "搜索短剧名称": "숏드라마 이름 검색",
      "AI短剧作品或分集不存在": "AI 숏드라마 작품 또는 회차를 찾을 수 없습니다",
      "AI短剧请求失败": "AI 숏드라마 요청에 실패했습니다",
      "AI短剧数据解析失败": "AI 숏드라마 데이터를 분석하지 못했습니다",
      "AI短剧列表选项无效": "AI 숏드라마 목록 옵션이 올바르지 않습니다",
      "AI短剧访问受限": "AI 숏드라마 접속이 제한되었습니다",
      "AI短剧该分集暂无可用播放地址": "이 AI 숏드라마 회차에는 재생 가능한 주소가 없습니다",
      "AI短剧播放地址无效": "AI 숏드라마 재생 주소가 올바르지 않습니다"
    },
    "en": {
      "2048AI短剧": "2048AI Shorts",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "Adult AI short dramas with recommendations, charts, search and episode playback",
      "追剧榜": "Drama chart",
      "追剧日历": "Update calendar",
      "搜索短剧名称": "Search short drama titles",
      "AI短剧作品或分集不存在": "AI short drama or episode not found",
      "AI短剧请求失败": "AI short drama request failed",
      "AI短剧数据解析失败": "Could not parse AI short drama data",
      "AI短剧列表选项无效": "Invalid AI short drama list option",
      "AI短剧访问受限": "Access to AI short drama data is restricted",
      "AI短剧该分集暂无可用播放地址": "No playable URL is currently available for this AI short drama episode",
      "AI短剧播放地址无效": "Invalid AI short drama playback URL"
    },
    "es": {
      "2048AI短剧": "Series cortas 2048AI",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "Series cortas de IA para adultos con recomendaciones, clasificaciones, búsqueda y reproducción por episodio",
      "追剧榜": "Clasificación de series",
      "追剧日历": "Calendario de estrenos",
      "搜索短剧名称": "Buscar títulos de series cortas",
      "AI短剧作品或分集不存在": "No se encontró la serie corta de IA ni el episodio",
      "AI短剧请求失败": "La solicitud a la serie corta de IA falló",
      "AI短剧数据解析失败": "No se pudieron interpretar los datos de la serie corta de IA",
      "AI短剧列表选项无效": "Opción de lista de series cortas de IA no válida",
      "AI短剧访问受限": "El acceso a los datos de las series cortas de IA está restringido",
      "AI短剧该分集暂无可用播放地址": "No hay una URL de reproducción disponible para este episodio de la serie corta de IA",
      "AI短剧播放地址无效": "URL de reproducción de la serie corta de IA no válida"
    },
    "ru": {
      "2048AI短剧": "Короткие сериалы 2048AI",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "ИИ-мини-драмы для взрослых с рекомендациями, рейтингами, поиском и просмотром по сериям",
      "追剧榜": "Рейтинг сериалов",
      "追剧日历": "Календарь обновлений",
      "搜索短剧名称": "Поиск по названию мини-сериала",
      "AI短剧作品或分集不存在": "Произведение или серия ИИ-мини-драмы не найдены",
      "AI短剧请求失败": "Ошибка запроса к ИИ-мини-драме",
      "AI短剧数据解析失败": "Не удалось разобрать данные ИИ-мини-драмы",
      "AI短剧列表选项无效": "Недопустимая настройка списка ИИ-мини-драм",
      "AI短剧访问受限": "Доступ к данным ИИ-мини-драм ограничен",
      "AI短剧该分集暂无可用播放地址": "Для этой серии ИИ-мини-драмы пока нет доступной ссылки на видео",
      "AI短剧播放地址无效": "Недопустимая ссылка на видео ИИ-мини-драмы"
    },
    "ar": {
      "2048AI短剧": "مسلسلات 2048AI القصيرة",
      "AI成人短剧，支持推荐、榜单、搜索和分集播放": "مسلسلات قصيرة بالذكاء الاصطناعي للبالغين مع توصيات وترتيب وبحث وتشغيل الحلقات",
      "追剧榜": "ترتيب المسلسلات",
      "追剧日历": "تقويم التحديثات",
      "搜索短剧名称": "البحث في أسماء المسلسلات القصيرة",
      "AI短剧作品或分集不存在": "لم يُعثر على العمل أو الحلقة في المسلسل القصير بالذكاء الاصطناعي",
      "AI短剧请求失败": "فشل الطلب إلى المسلسل القصير بالذكاء الاصطناعي",
      "AI短剧数据解析失败": "تعذّر تحليل بيانات المسلسل القصير بالذكاء الاصطناعي",
      "AI短剧列表选项无效": "خيار قائمة المسلسلات القصيرة بالذكاء الاصطناعي غير صالح",
      "AI短剧访问受限": "الوصول إلى بيانات المسلسلات القصيرة بالذكاء الاصطناعي مقيّد",
      "AI短剧该分集暂无可用播放地址": "لا يتوفر حاليًا رابط تشغيل لهذه الحلقة من المسلسل القصير بالذكاء الاصطناعي",
      "AI短剧播放地址无效": "رابط تشغيل المسلسل القصير بالذكاء الاصطناعي غير صالح"
    }
  },
  key: '2048ai', name: '2048AI短剧', version: '0.0.1', minAppVersion: '0.17.5',
  type: 'video', category: 'aiDrama', color: '#E0607E',
  description: 'AI成人短剧，支持推荐、榜单、搜索和分集播放',
  homepage: 'https://2048ai.vip', domains: ['2048ai.vip', '2346dv1m.work'], language: 'zh',
  linkPatterns: ['2048ai\\.vip/short-dramas/(\\d+)(?:/|[?#]|$)'],
  idPattern: '^[1-9]\\d*$',
  imageDecrypt: { type: 'xor', key: '2020-zq3-888', bytes: 100 },
  network: { mode: 'native', vpnHint: true },
  media: { mode: 'native', scope: 'session', origin: 'https://2048ai.vip' },
  defaultFeed: 'recommend', searchHint: '搜索短剧名称',
  feeds: [
    { key: 'recommend', label: '推荐' },
    { key: 'ranking', label: '追剧榜' },
    { key: 'latest', label: '追剧日历' },
    { key: 'all', label: '全部', options: [
      { key: 'sort', label: '排序', type: 'select', default: 'heat', values: [
        { value: 'heat', label: '热门' }, { value: 'latest', label: '最新' },
      ] },
    ] },
  ],
  SITE: 'https://2048ai.vip',
  API: 'https://mdaiapi.2346dv1m.work/api/v1',
  PAGE_SIZE: 20,
  COVER_ASPECT: 2 / 3,
  id(value) {
    const id = String(value || '');
    if (!/^[1-9]\d*$/.test(id)) throw Park.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    return id;
  },
  page(value) {
    const page = value == null ? 1 : Number(value);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw Park.error('CONFIG', 'AI短剧列表选项无效');
    return page;
  },
  image(value) {
    if (typeof value !== 'string' || !value) return '';
    try { const u = new URL(value.trim(), this.SITE); return Park.url.parse(u.href, this.SITE, [u.hostname])?.href || ''; }
    catch (_) { return ''; }
  },
  async api(path, params) {
    const url = this.API + path;
    const res = await this.http.get(url, {
      params, headers: { Referer: this.SITE + '/', Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) throw Park.error('BLOCKED', 'AI短剧访问受限');
    if (res.status === 404) throw Park.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    if (!res.ok) throw Park.error('HTTP', 'AI短剧请求失败', { status: res.status });
    Park.url.response(this, res, url);
    let payload;
    try { payload = res.json(); } catch (_) { throw Park.error('PARSE', 'AI短剧数据解析失败'); }
    if (!payload || typeof payload !== 'object') throw Park.error('PARSE', 'AI短剧数据解析失败');
    if (payload.code === 404) throw Park.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    if (payload.code !== 200 || !payload.data || typeof payload.data !== 'object') throw Park.error('PARSE', 'AI短剧数据解析失败');
    return payload.data;
  },
  card(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id ?? ''), title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!/^[1-9]\d*$/.test(id) || !title) return null;
    const item = { id, title, cover: this.image(raw.coverUrl), coverAspect: this.COVER_ASPECT };
    const rating = Number(raw.rating);
    if (Number.isFinite(rating) && rating > 0) item.rating = rating;
    const views = Number(raw.heatCount ?? raw.viewCount);
    if (Number.isSafeInteger(views) && views >= 0) item.views = views;
    return item;
  },
  cards(list) {
    const out = [], seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      const item = this.card(raw);
      if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
    }
    return out;
  },
  pageResult(data, page) {
    if (!data || !Array.isArray(data.items)) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const items = this.cards(data.items);
    if (data.items.length && !items.length) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const total = Number(data.total), totalPages = Number(data.totalPages);
    const validPages = Number.isSafeInteger(totalPages) && totalPages >= page ? totalPages : page;
    const hasNext = validPages > page || (Number.isSafeInteger(total) && total > 0 && page * this.PAGE_SIZE < total);
    return {
      items, page, totalPages: validPages, hasNext,
      ...(Number.isSafeInteger(total) && total >= 0 ? { total } : {}),
    };
  },
  async feed(key, req = {}) {
    const page = this.page(req.page), options = req.options || {};
    if (key === 'recommend') {
      if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
      const data = await this.api('/short-dramas/home', { productId: 1 });
      const raw = [];
      for (const field of ['featured', 'chaseRank']) if (Array.isArray(data[field])) raw.push(...data[field]);
      const items = this.cards(raw);
      if (!items.length) throw Park.error('PARSE', 'AI短剧数据解析失败');
      return { items, page, totalPages: 1, hasNext: false };
    }
    if (key === 'ranking') {
      return this.pageResult(await this.api('/short-dramas/rankings', { productId: 1, page, size: this.PAGE_SIZE }), page);
    }
    if (key === 'latest') {
      return this.pageResult(await this.api('/short-dramas/latest', { productId: 1, page, size: this.PAGE_SIZE }), page);
    }
    if (key === 'all') {
      const sort = String(options.sort || 'heat');
      if (!['heat', 'latest'].includes(sort)) throw Park.error('CONFIG', 'AI短剧列表选项无效');
      return this.pageResult(await this.api('/short-dramas', { productId: 1, sortBy: sort, page, size: this.PAGE_SIZE }), page);
    }
    throw Park.error('CONFIG', 'AI短剧列表选项无效');
  },
  async search(req = {}) {
    const keyword = String(req.keyword || '').trim(), page = this.page(req.page);
    if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
    const data = await this.api('/search', {
      productId: 1, q: keyword, contentType: 'drama', page, size: this.PAGE_SIZE, sortBy: 'relevance',
    });
    if (!Array.isArray(data.items)) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const dramas = data.items.filter(item => item && item.contentType === 'drama');
    const items = this.cards(dramas);
    if (dramas.length && !items.length) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const total = Number(data.total), totalPages = Number(data.totalPages);
    const validPages = Number.isSafeInteger(totalPages) && totalPages >= page ? totalPages : page;
    const hasNext = validPages > page || (Number.isSafeInteger(total) && total > 0 && page * this.PAGE_SIZE < total);
    return {
      items, page, totalPages: validPages, hasNext,
      ...(Number.isSafeInteger(total) && total >= 0 ? { total } : {}),
    };
  },
  async drama(id) {
    const data = await this.api('/short-dramas/' + id, { productId: 1 });
    if (String(data.id) !== id) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const chapters = [], raw = new Map(), seen = new Set();
    for (const episode of Array.isArray(data.episodes) ? data.episodes : []) {
      const no = Number(episode && episode.episodeNo);
      if (!Number.isInteger(no) || no < 1 || seen.has(no)) throw Park.error('PARSE', 'AI短剧数据解析失败');
      const fallback = '第' + no + '集';
      const title = String((episode && (episode.titleOverride || episode.title)) || fallback).trim() || fallback;
      seen.add(no);
      raw.set(String(no), episode);
      chapters.push({ id: String(no), title, order: no });
    }
    chapters.sort((a, b) => a.order - b.order);
    if (!chapters.length) throw Park.error('PARSE', 'AI短剧数据解析失败');
    return { data, chapters: chapters.map(({ id: chapterId, title }) => ({ id: chapterId, title })), raw };
  },
  async detail(value) {
    const id = this.id(value), { data, chapters } = await this.drama(id);
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    if (!title) throw Park.error('PARSE', 'AI短剧数据解析失败');
    const result = {
      id, title, url: this.SITE + '/short-dramas/' + id + '/episodes/' + chapters[0].id,
      cover: this.image(data.coverUrl), coverAspect: this.COVER_ASPECT,
      description: typeof data.description === 'string' ? data.description.trim() : '',
      authors: [], chapters,
    };
    const rating = Number(data.rating);
    if (Number.isFinite(rating) && rating > 0) result.rating = rating;
    const views = Number(data.heatCount);
    if (Number.isSafeInteger(views) && views > 0) result.views = views;
    return result;
  },
  async videos(value, episodeId = '_') {
    const id = this.id(value), { chapters, raw } = await this.drama(id);
    const chapter = episodeId === '_' ? chapters[0] : chapters.find(item => item.id === String(episodeId));
    if (!chapter) throw Park.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    const episode = raw.get(chapter.id);
    const candidate = typeof (episode && episode.videoUrl) === 'string' ? episode.videoUrl.trim() : '';
    if (!candidate) throw Park.error('NOT_FOUND', 'AI短剧该分集暂无可用播放地址');
    let resolved;
    try { resolved = new URL(candidate, this.API + '/'); } catch (_) { throw Park.error('PARSE', 'AI短剧播放地址无效'); }
    if (!/^https?:$/.test(resolved.protocol) || resolved.username || resolved.password) throw Park.error('PARSE', 'AI短剧播放地址无效');
    const path = resolved.searchParams.get('path') || resolved.pathname.replace(/^\/+/, '');
    if (!path || path.includes('\\') || /(^|\/)\.\.(\/|$)/.test(path)) throw Park.error('PARSE', 'AI短剧播放地址无效');
    if (/\.m3u8$/i.test(path)) {
      return [{ label: '原画', url: this.API + '/m3u8/proxy?path=' + encodeURIComponent(path), format: 'hls', preferred: true }];
    }
    if (/\.mp4$/i.test(path)) {
      if (resolved.protocol !== 'https:') throw Park.error('PARSE', 'AI短剧播放地址无效');
      return [{ label: '原画', url: resolved.href, format: 'mp4', preferred: true }];
    }
    throw Park.error('PARSE', 'AI短剧播放地址无效');
  },
});
