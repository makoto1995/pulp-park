Park.register({
  key: 'avscan', name: 'AVScan', version: '0.0.5', minAppVersion: '0.9.2', apiVersion: 2,
  type: 'comic', category: 'other', reverseSearchCategory: 'jav', homepage: 'https://www.avscan.ai/',
  description: 'JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用',
  domains: ['avscan.ai', 'www.avscan.ai', 'avscan.cc'], network: { vpnHint: true },
  i18n: {
    "zh-Hant": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "JAV 截圖查番號（avscan.ai / avscan.cc）；顯示候選番號與匹配影格時間點，限個人非商業使用"
    },
    "ja": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "JAV画像から品番を検索（avscan.ai / avscan.cc）。候補品番と一致フレームの時刻を表示、個人の非商用利用限定"
    },
    "ko": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "JAV 장면으로 품번 검색(avscan.ai / avscan.cc). 후보 품번과 일치 프레임 시점을 표시, 개인 비상업 용도 한정"
    },
    "en": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "Find JAV catalog numbers from screenshots (avscan.ai / avscan.cc); shows candidates and matched frame timestamps, personal non-commercial use"
    },
    "es": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "Busca códigos JAV por captura (avscan.ai / avscan.cc); muestra candidatos y marcas de tiempo, uso personal no comercial"
    },
    "ru": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "Поиск кодов JAV по кадрам (avscan.ai / avscan.cc); кандидаты и таймкоды совпадений, личное некоммерческое использование"
    },
    "ar": {
      "JAV 截图查番号（avscan.ai / avscan.cc）；显示候选番号与匹配帧时间点，限个人非商业使用": "البحث عن أرقام JAV باللقطات (avscan.ai / avscan.cc)؛ يعرض المرشحين وتوقيت الإطارات المطابقة، للاستخدام الشخصي غير التجاري"
    }
  },
  async reverseSearch(image) {
    const origins = ['https://avscan.ai', 'https://avscan.cc'];
    const ext = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType === 'image/webp' ? 'webp' : 'png';
    let response = null;
    let activeOrigin = origins[0];
    let lastError = null;
    for (const origin of origins) {
      try {
        const res = await this.http.post(origin + '/search', {
          multipart: {
            file: { name: 'file', filename: 'image.' + ext, mimeType: image.mimeType, base64: image.base64 },
          },
          headers: { Referer: origin + '/', Origin: origin },
          timeout: 75000,
        });
        if (res.status >= 200 && res.status < 300) {
          response = res;
          activeOrigin = origin;
          break;
        }
        lastError = res;
        if (res.status >= 400 && res.status < 500 && res.status !== 403 && res.status !== 429) {
          this.http.ensureOk(res);
        }
      } catch (err) {
        lastError = err;
      }
    }
    if (!response) {
      if (lastError && typeof lastError === 'object' && 'status' in lastError) {
        this.http.ensureOk(lastError);
      }
      throw lastError || Park.error('NETWORK', '反搜服务连接失败');
    }
    let data;
    try {
      data = response.json();
    } catch {
      throw Park.error('PARSE', '反搜服务返回无效数据');
    }
    if (!data || !Array.isArray(data.results)) throw Park.error('PARSE', '反搜服务返回无效数据');

    const parseFrameLabel = (imageName) => {
      if (typeof imageName !== 'string' || !imageName.trim()) return undefined;
      const stem = imageName.trim().replace(/\.[^.]+$/, '');
      if (/_cover_(?:full|left|right)$/i.test(stem)) return '封面';
      const ts = stem.match(/_(\d{2})-(\d{2})-(\d{2})$/);
      if (ts) return `${ts[1]}:${ts[2]}:${ts[3]}`;
      return imageName.trim();
    };

    const resolveThumb = (videoCode, frame) => {
      let rawPath = typeof frame.thumb === 'string' && frame.thumb.trim() ? frame.thumb.trim() : '';
      if (!rawPath && typeof frame.image_name === 'string' && frame.image_name.trim()) {
        const stem = frame.image_name.trim().replace(/\.[^.]+$/, '');
        rawPath = /_cover_(?:full|left|right)$/i.test(stem)
          ? `/thumb/covers/${stem}.webp`
          : `/thumb/${encodeURIComponent(videoCode)}/${stem}.webp`;
      }
      if (!rawPath) throw Park.error('PARSE', '反搜服务返回无效数据');
      const url = new URL(rawPath, activeOrigin + '/').href;
      if (!/^https:\/\/(?:www\.)?avscan\.(?:ai|cc)\//.test(url)) {
        throw Park.error('PARSE', '反搜服务返回无效数据');
      }
      return url;
    };

    return data.results.map(row => {
      const score = typeof row?.best_similarity === 'string' ? Number(row.best_similarity) : row?.best_similarity;
      const code = typeof row?.video_code === 'string' ? row.video_code.trim() : '';
      if (!row || typeof score !== 'number' || !Number.isFinite(score) ||
          score < 0 || score > 100 || !/^[A-Za-z0-9._\-\s]{2,80}$/.test(code) ||
          !Array.isArray(row.frames)) {
        throw Park.error('PARSE', '反搜服务返回无效数据');
      }
      const images = row.frames.map(frame => {
        if (!frame || typeof frame !== 'object') throw Park.error('PARSE', '反搜服务返回无效数据');
        const url = resolveThumb(code, frame);
        const label = parseFrameLabel(frame.image_name);
        const sim = typeof frame.similarity === 'number' && Number.isFinite(frame.similarity)
          ? Number(frame.similarity.toFixed(2))
          : undefined;
        return { url, label, similarity: sim };
      });
      const firstTime = images.find(img => img.label && /^\d{2}:\d{2}:\d{2}$/.test(img.label))?.label;
      const descParts = [];
      if (firstTime) descParts.push(firstTime);
      if (images.length) descParts.push(`${images.length} frames`);
      return {
        title: code,
        keyword: code,
        similarity: Number(score.toFixed(2)),
        description: descParts.length ? descParts.join(' · ') : undefined,
        images,
        details: row,
      };
    }).sort((a, b) => b.similarity - a.similarity);
  },
});
