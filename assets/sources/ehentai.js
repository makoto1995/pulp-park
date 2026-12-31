/*
 * E-Hentai / ExHentai.
 * - Lists (home / search / popular / toplist / favorites) and gallery details are parsed directly from
 *   HTML with cookies `sl=dm_2` (Extended view) and `nw=1`, avoiding E-Hentai's strictly rate-limited
 *   `gdata` JSON API (`api.php`) unless an unexpected page layout requires a throttled fallback.
 * - Search pagination is cursor based (next=<gid>); the cursor is handed back to the host.
 * - Images: per-page links `/s/{pToken}/{gid}-{n}` are persisted across warm-pool evictions/restarts,
 *   loaded in one shot via Multi-Page Viewer (`/mpv/{gid}/{token}/`) when the signed-in account has
 *   MPV access, or fetched lazily by gallery thumbnail page (`?p=N`). Single pages reuse `showkey` via
 *   a separately rate-limited `showpage` call; retries pass non-repeating `nl` tokens to switch H@H
 *   nodes. Temporary IP bans and 509 quota limits trip a fail-fast cooldown without retry amplification.
 */
(function () {
const browseFilters = [
    {
      key: 'categories',
      label: '分类',
      type: 'multi',
      default: [],
      values: [
        { value: 'Doujinshi', label: '同人志', color: '#9E2720' },
        { value: 'Manga', label: '漫画', color: '#DB6C24' },
        { value: 'Artist CG', label: '画师CG', color: '#D38F1D' },
        { value: 'Game CG', label: '游戏CG', color: '#617C63' },
        { value: 'Western', label: '西方', color: '#AB9F60' },
        { value: 'Non-H', label: '非H', color: '#5FA9CF' },
        { value: 'Image Set', label: '图集', color: '#325CA2' },
        { value: 'Cosplay', label: 'Cosplay', color: '#6A32A2' },
        { value: 'Asian Porn', label: '亚洲', color: '#A23282' },
        { value: 'Misc', label: '杂项', color: '#777777' },
      ],
    },
    {
      key: 'language',
      label: '语言',
      default: '',
      values: [
        { value: '', label: '不限' },
        { value: 'chinese', label: '中文' },
        { value: 'japanese', label: '日文' },
        { value: 'english', label: '英文' },
      ],
    },
    { key: 'minRating', label: '最低评分', type: 'number', min: 0, max: 5, step: 0.01, default: 0 },
    { key: 'uploader', label: '上传者', type: 'text', default: '' },
    { key: 'torrent', label: '仅显示有种子的画廊', type: 'switch', default: false },
    { key: 'expunged', label: '搜索已删除的画廊', type: 'switch', default: false },
    { key: 'disableLanguage', label: '忽略原站语言排除规则', type: 'switch', default: false },
    { key: 'disableUploader', label: '忽略原站上传者排除规则', type: 'switch', default: false },
    { key: 'disableTags', label: '忽略原站标签排除规则', type: 'switch', default: false },
  ];
  const rankingPeriod = {
    key: 'period',
    label: '周期',
    default: '15',
    values: [
      { value: '15', label: '昨日' },
      { value: '13', label: '近一月' },
      { value: '12', label: '近一年' },
      { value: '11', label: '总榜' },
    ],
  };
  // 热门和榜单只能筛选原栏目已返回的作品；搜索专用排除开关不冒充栏目能力。
  const columnFilters = browseFilters.filter(f => !['expunged', 'disableLanguage', 'disableUploader', 'disableTags'].includes(f.key));
  const PTOKEN_CACHE_KEY = 'eh_ptoken_cache';
  const COOLDOWN_KEY = 'eh_cooldown';
  const MPV_SUPPORT_KEY = 'eh_mpv_support';
  const PTOKEN_CACHE_LIMIT = 12;
  const COOLDOWN_MS = 60 * 1000;

  function createJitteredLimiter(minInterval, jitterRatio = 0.25) {
    const base = Math.max(100, Number(minInterval) || 800);
    const maxJitter = Math.min(300, Math.round(base * jitterRatio));
    let last = 0;
    let chain = Promise.resolve();
    return function wait() {
      const run = chain.then(async () => {
        const jitter = maxJitter > 0 ? Math.floor(Math.random() * maxJitter) : 0;
        const delay = last + base + jitter - Date.now();
        if (delay > 0) await Park.utils.sleep(delay);
        last = Date.now();
      });
      chain = run.catch(() => {});
      return run;
    };
  }

  function minimumRating(filters) {
    const rating = Number(filters?.minRating || 0);
    if (!Number.isFinite(rating) || rating < 0 || rating > 5) throw Park.error('CONFIG', '筛选参数无效');
    return rating;
  }
  function matchesColumn(meta, filters = {}, common = {}) {
    const categories = Array.isArray(filters.categories) ? filters.categories : [];
    if (categories.length && !categories.includes(meta.category)) return false;
    if (filters.language && !(meta.tags || []).includes('language:' + filters.language)) return false;
    if (Number(meta.rating || 0) < minimumRating(filters)) return false;
    const uploader = String(filters.uploader || '').trim().toLowerCase();
    if (uploader && String(meta.uploader || '').toLowerCase() !== uploader) return false;
    if (filters.torrent === true && Number(meta.torrentcount || 0) < 1) return false;
    const pages = Number(meta.filecount || 0);
    if (common.pages?.min != null && pages < Number(common.pages.min)) return false;
    if (common.pages?.max != null && pages > Number(common.pages.max)) return false;
    return true;
  }
Park.register({
  i18n: {
    "zh-Hant": {"0.2 秒（激进）": "0.2 秒（激進）", "0.4 秒（推荐）": "0.4 秒（推薦）", "0.5 秒（较快）": "0.5 秒（較快）", "0.8 秒（保守）": "0.8 秒（保守）", "0.8 秒（推荐）": "0.8 秒（推薦）", "1.2 秒（保守）": "1.2 秒（保守）", "2 星": "2 星", "3 星": "3 星", "32 位十六进制字符": "32 位十六進位制字元", "4 星": "4 星", "5 星": "5 星", "E-Hentai 只能按顺序翻页": "E-Hentai 只能按順序翻頁", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "E-Hentai 圖片配額已用盡（509），請稍後再試或登入後重置配額", "E-Hentai 账号": "E-Hentai 賬號", "E-Hentai（表站）": "E-Hentai（表站）", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai 返回了 Sad Panda：當前賬號沒有裡站權限或 igneous Cookie 已失效", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai 返回空頁面：請先登入，或該賬號沒有裡站許可權", "ExHentai（里站）": "ExHentai（裡站）", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "IP 被 E-Hentai 臨時封禁，請稍後再試或更換網路", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "IP 被 E-Hentai 臨時封禁（剩餘 {value0}），請稍後再試或更換網路", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous 為 mystery，當前賬號暫無裡站權限或需重新獲取裡站 Cookie", "临时": "臨時", "亚洲": "亞洲", "会员 ID，一串数字": "會員 ID，一串數字", "会员 {value0}": "會員 {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "歷史最悠久的畫廊站，標籤體系完善；登入後可切換裡站 ExHentai", "女性": "女性", "当前热门": "當前熱門", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "當前網路地區被 E-Hentai / ExHentai 限制訪問，請更換代理節點", "找不到第 {value0} 页": "找不到第 {value0} 頁", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "支援標籤語法：female:\"big breasts\"$、artist:xxx、language:chinese", "无效的画廊 ID：{value0}": "無效的畫廊 ID：{value0}", "昨日": "昨日", "最低评分": "最低評分", "杂项": "雜項", "没有符合条件的画廊": "沒有符合條件的畫廊", "混合": "混合", "游戏CG": "遊戲CG", "男性": "男性", "画师CG": "畫師CG", "画廊不存在或已被删除": "畫廊不存在或已被刪除", "画廊没有图片": "畫廊沒有圖片", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "登入後可以訪問裡站 ExHentai，並解除部分畫廊的訪問限制。", "私有": "私有", "第 {value0} 页没有图片": "第 {value0} 頁沒有圖片", "缺少 ipb_member_id 或 ipb_pass_hash": "缺少 ipb_member_id 或 ipb_pass_hash", "西方": "西方", "访问里站时需要": "訪問裡站時需要", "请求间隔": "請求間隔", "近一年": "近一年", "近一月": "近一月", "里站 ExHentai 需要登录且账号有访问权限": "裡站 ExHentai 需要登入且賬號有訪問許可權", "重分类": "重分類", "间隔过短容易被临时封禁 IP": "間隔過短容易被臨時封禁 IP", "非H": "非H", "韩文": "韓文"},
    "ja": {"0.2 秒（激进）": "0.2 秒 (アグレッシブ)", "0.4 秒（推荐）": "0.4秒（推奨）", "0.5 秒（较快）": "0.5 秒（速め）", "0.8 秒（保守）": "0.8 秒 (保守的)", "0.8 秒（推荐）": "0.8 秒（推奨）", "1.2 秒（保守）": "1.2 秒（保守的）", "2 星": "2つ星", "3 星": "3つ星", "32 位十六进制字符": "32ビットの16進文字", "4 星": "星4つ", "5 星": "5つ星", "E-Hentai 只能按顺序翻页": "E-Hentai のページは順番に読み込む必要があります", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "E-Hentai 画像の割り当て量がなくなりました (509)。後でもう一度試すか、ログイン後に割り当て量をリセットしてください。", "E-Hentai 账号": "E-Hentai アカウント", "E-Hentai（表站）": "E-Hentai（公開サイト）", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai が Sad Panda を返しました。アカウントにアクセス権がないか、igneous Cookie が無効です", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai が空のページを返しました。ログインしていないか、アカウントにアクセス権がありません", "ExHentai（里站）": "ExHentai（アクセス制限あり）", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "IP は E-Hentai によって一時的にブロックされています。後でもう一度試すか、ネットワークを変更してください。", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "IP は E-Hentai によって一時的にブロックされています（残り {value0}）。後でもう一度試すか、ネットワークを変更してください。", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous が mystery です。ExHentai のアクセス権がないか、Cookie の再取得が必要です", "临时": "一時的な", "亚洲": "アジア", "会员 ID，一串数字": "会員ID、数字の列", "会员 {value0}": "会員 {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "長い歴史と豊富なタグを持つギャラリーサイト。アクセス権のあるアカウントでログインすると ExHentai に切り替えられます", "女性": "女性", "当前热门": "現在のホットトピック", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "現在のネットワーク地域は E-Hentai / ExHentai から制限されています。プロキシノードを変更してください", "找不到第 {value0} 页": "ページ {value0} が見つかりません", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "タグ構文：female:\"big breasts\"$、artist:xxx、language:chinese", "无效的画廊 ID：{value0}": "無効なギャラリー ID: {value0}", "昨日": "昨日", "最低评分": "最低スコア", "杂项": "その他", "没有符合条件的画廊": "一致するギャラリーがありません", "混合": "ミックス", "游戏CG": "ゲームCG", "男性": "男性", "画师CG": "ペインターCG", "画廊不存在或已被删除": "ギャラリーが存在しないか、削除されています", "画廊没有图片": "ギャラリーには写真がありません", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "ログイン後、ExHentai サイトにアクセスし、一部のギャラリーへのアクセス制限を解除できます。", "私有": "プライベート", "第 {value0} 页没有图片": "ページ {value0} には画像がありません", "缺少 ipb_member_id 或 ipb_pass_hash": "ipb_member_id または ipb_pass_hash がありません", "西方": "ウェスト", "访问里站时需要": "サイト訪問時に必要", "请求间隔": "リクエスト間隔", "近一年": "ほぼ１年", "近一月": "ほぼ一ヶ月", "里站 ExHentai 需要登录且账号有访问权限": "ExHentai の利用には、アクセス権のあるアカウントでのログインが必要です", "重分类": "再分類", "间隔过短容易被临时封禁 IP": "間隔が短すぎる場合、IP が一時的に禁止される可能性があります。", "非H": "Hではない", "韩文": "韓国人"},
    "ko": {"0.2 秒（激进）": "0.2초(공격적)", "0.4 秒（推荐）": "0.4초(권장)", "0.5 秒（较快）": "0.5초(빠름)", "0.8 秒（保守）": "0.8초(보수적)", "0.8 秒（推荐）": "0.8초(권장)", "1.2 秒（保守）": "1.2초(보수적)", "2 星": "별 2개", "3 星": "별 3개", "32 位十六进制字符": "16진수 문자 32개", "4 星": "별 4개", "5 星": "별 5개", "E-Hentai 只能按顺序翻页": "E-Hentai 페이지는 순서대로만 불러올 수 있습니다", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "E-Hentai 사진 할당량이 소진되었습니다(509). 나중에 다시 시도하거나 로그인 후 할당량을 재설정하십시오.", "E-Hentai 账号": "E-Hentai 계정", "E-Hentai（表站）": "E-Hentai (공개 사이트)", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai가 Sad Panda를 반환했습니다. 계정에 접근 권한이 없거나 igneous 쿠키가 만료되었습니다", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai가 빈 페이지를 반환했습니다. 로그인하지 않았거나 계정에 접근 권한이 없습니다", "ExHentai（里站）": "ExHentai (접근 제한 사이트)", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "IP가 E-Hentai에 의해 일시적으로 차단되었습니다. 나중에 다시 시도하거나 네트워크를 변경하세요.", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "IP가 E-Hentai에 의해 일시적으로 차단되었습니다(남은 시간: {value0}). 나중에 다시 시도하거나 네트워크를 변경하세요.", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous 값이 mystery입니다. ExHentai 접근 권한이 없거나 쿠키를 다시 가져와야 합니다", "临时": "일시적인", "亚洲": "아시아", "会员 ID，一串数字": "회원 ID, 일련의 숫자", "会员 {value0}": "회원 {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "오랜 역사를 가진 갤러리 사이트로 태그가 풍부합니다. 접근 권한이 있는 계정으로 로그인하면 ExHentai로 전환할 수 있습니다", "女性": "여성", "当前热门": "현재 인기 있는", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "현재 네트워크 지역은 E-Hentai / ExHentai 접근이 제한되어 있습니다. 프록시 노드를 변경해 주세요", "找不到第 {value0} 页": "페이지 {value0}를 찾을 수 없습니다", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "태그 구문: female:\"big breasts\"$, artist:xxx, language:chinese", "无效的画廊 ID：{value0}": "잘못된 갤러리 ID: {value0}", "昨日": "어제", "最低评分": "최저 등급", "杂项": "여러 가지 잡다한", "没有符合条件的画廊": "일치하는 갤러리가 없습니다.", "混合": "혼합", "游戏CG": "게임 CG", "男性": "남성", "画师CG": "화가 CG", "画廊不存在或已被删除": "갤러리가 존재하지 않거나 삭제되었습니다.", "画廊没有图片": "갤러리에 사진이 없습니다", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "로그인한 후 ExHentai 사이트에 액세스하고 일부 갤러리에 대한 액세스 제한을 제거할 수 있습니다.", "私有": "사적인", "第 {value0} 页没有图片": "페이지 {value0}에 이미지가 없습니다.", "缺少 ipb_member_id 或 ipb_pass_hash": "ipb_member_id 또는 ipb_pass_hash 누락", "西方": "서쪽", "访问里站时需要": "사이트 접속 시 필수", "请求间隔": "요청 간격", "近一年": "거의 1년", "近一月": "거의 한 달", "里站 ExHentai 需要登录且账号有访问权限": "ExHentai를 이용하려면 접근 권한이 있는 계정으로 로그인해야 합니다", "重分类": "재분류", "间隔过短容易被临时封禁 IP": "간격이 너무 짧을 경우 해당 IP가 일시적으로 차단될 수 있습니다.", "非H": "H 아님", "韩文": "한국인"},
    "en": {"0.2 秒（激进）": "0.2 seconds (aggressive)", "0.4 秒（推荐）": "0.4 seconds (recommended)", "0.5 秒（较快）": "0.5 seconds (faster)", "0.8 秒（保守）": "0.8 seconds (conservative)", "0.8 秒（推荐）": "0.8 seconds (recommended)", "1.2 秒（保守）": "1.2 seconds (conservative)", "2 星": "2 stars", "3 星": "3 stars", "32 位十六进制字符": "32-bit hexadecimal characters", "4 星": "4 stars", "5 星": "5 stars", "E-Hentai 只能按顺序翻页": "E-Hentai pages can only be loaded sequentially", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "E-Hentai picture quota has been exhausted (509), please try again later or reset the quota after logging in", "E-Hentai 账号": "E-Hentai account", "E-Hentai（表站）": "E-Hentai (public site)", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai returned Sad Panda: this account lacks access or the igneous cookie has expired", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai returned an empty page: sign in first, or check that your account has access", "ExHentai（里站）": "ExHentai (restricted site)", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "The IP is temporarily blocked by E-Hentai, please try again later or change the network", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "The IP is temporarily banned by E-Hentai ({value0} remaining); please try again later or switch networks", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous is 'mystery': this account does not have ExHentai access or needs a fresh cookie", "临时": "Temporary", "亚洲": "Asia", "会员 ID，一串数字": "Member ID, a string of numbers", "会员 {value0}": "Member {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "A long-established gallery site with extensive tags; sign in to switch to ExHentai if your account has access", "女性": "Female", "当前热门": "Current hot topics", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "Access from your current network region is restricted by E-Hentai / ExHentai; please switch proxy nodes", "找不到第 {value0} 页": "Page {value0} not found", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "Tag syntax: female:\"big breasts\"$, artist:xxx, language:chinese", "无效的画廊 ID：{value0}": "Invalid gallery ID: {value0}", "昨日": "Yesterday", "最低评分": "lowest score", "杂项": "Miscellaneous", "没有符合条件的画廊": "No matching galleries", "混合": "Mix", "游戏CG": "Game CG", "男性": "Male", "画师CG": "Painter CG", "画廊不存在或已被删除": "The gallery does not exist or has been deleted", "画廊没有图片": "There are no pictures in the gallery", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "After logging in, you can access ExHentai, and lift access restrictions on some galleries.", "私有": "Private", "第 {value0} 页没有图片": "Page {value0} has no picture", "缺少 ipb_member_id 或 ipb_pass_hash": "Missing ipb_member_id or ipb_pass_hash", "西方": "West", "访问里站时需要": "Needed when visiting the site", "请求间隔": "Request interval", "近一年": "Nearly one year", "近一月": "Nearly one month", "里站 ExHentai 需要登录且账号有访问权限": "ExHentai requires sign-in with an account that has access permission", "重分类": "Reclassification", "间隔过短容易被临时封禁 IP": "If the interval is too short, the IP will be temporarily blocked.", "非H": "Not H", "韩文": "Korean"},
    "es": {"0.2 秒（激进）": "0,2 segundos (agresivo)", "0.4 秒（推荐）": "0,4 segundos (recomendado)", "0.5 秒（较快）": "0,5 segundos (rápido)", "0.8 秒（保守）": "0,8 segundos (conservador)", "0.8 秒（推荐）": "0,8 segundos (recomendado)", "1.2 秒（保守）": "1,2 segundos (conservador)", "2 星": "2 estrellas", "3 星": "3 estrellas", "32 位十六进制字符": "Caracteres hexadecimales de 32 bits", "4 星": "4 estrellas", "5 星": "5 estrellas", "E-Hentai 只能按顺序翻页": "Las páginas de E-Hentai solo se pueden cargar en orden", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "La cuota de imágenes E-Hentai se ha agotado (509), inténtelo de nuevo más tarde o restablezca la cuota después de iniciar sesión", "E-Hentai 账号": "Cuenta de E-Hentai", "E-Hentai（表站）": "E-Hentai (sitio público)", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai devolvió Sad Panda: esta cuenta no tiene acceso o la cookie igneous caducó", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai devolvió una página vacía: inicia sesión o comprueba los permisos de tu cuenta", "ExHentai（里站）": "ExHentai (acceso restringido)", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "La IP está bloqueada temporalmente por E-Hentai, inténtelo nuevamente más tarde o cambie la red", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "La IP está bloqueada temporalmente por E-Hentai (restante: {value0}); inténtelo más tarde o cambie la red", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous es 'mystery': esta cuenta no tiene acceso a ExHentai o necesita renovar la cookie", "临时": "Temporal", "亚洲": "Asia", "会员 ID，一串数字": "ID de miembro, una cadena de números", "会员 {value0}": "Miembro {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "Sitio de galerías de larga trayectoria con etiquetas detalladas; inicia sesión para cambiar a ExHentai si tu cuenta tiene acceso", "女性": "Mujer", "当前热门": "Temas candentes actuales", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "El acceso desde tu región de red está restringido por E-Hentai / ExHentai; cambia de nodo proxy", "找不到第 {value0} 页": "Página {value0} no encontrada", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "Sintaxis de etiquetas: female:\"big breasts\"$, artist:xxx, language:chinese", "无效的画廊 ID：{value0}": "ID de galería no válida: {value0}", "昨日": "Ayer", "最低评分": "puntuación más baja", "杂项": "Varios", "没有符合条件的画廊": "No hay galerías coincidentes", "混合": "Mezclar", "游戏CG": "Juego CG", "男性": "Masculino", "画师CG": "Pintor CG", "画廊不存在或已被删除": "La galería no existe o ha sido eliminada", "画廊没有图片": "No hay imágenes en la galería.", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "Después de iniciar sesión, puede acceder a ExHentai y eliminar las restricciones de acceso en algunas galerías.", "私有": "Privado", "第 {value0} 页没有图片": "La página {value0} no tiene imagen", "缺少 ipb_member_id 或 ipb_pass_hash": "Falta ipb_member_id o ipb_pass_hash", "西方": "Oeste", "访问里站时需要": "Necesario al visitar el sitio", "请求间隔": "Intervalo de solicitud", "近一年": "Casi un año", "近一月": "Casi un mes", "里站 ExHentai 需要登录且账号有访问权限": "ExHentai requiere iniciar sesión con una cuenta que tenga permiso de acceso", "重分类": "Reclasificación", "间隔过短容易被临时封禁 IP": "Si el intervalo es demasiado corto, la IP se bloqueará temporalmente.", "非H": "No H", "韩文": "coreano"},
    "ru": {"0.2 秒（激进）": "0,2 секунды (агрессивный)", "0.4 秒（推荐）": "0,4 секунды (рекомендуется)", "0.5 秒（较快）": "0,5 секунды (быстрее)", "0.8 秒（保守）": "0,8 секунды (консервативный)", "0.8 秒（推荐）": "0,8 секунды (рекомендуется)", "1.2 秒（保守）": "1,2 секунды (консервативный)", "2 星": "2 звезды", "3 星": "3 звезды", "32 位十六进制字符": "32-битные шестнадцатеричные символы", "4 星": "4 звезды", "5 星": "5 звезд", "E-Hentai 只能按顺序翻页": "Страницы E-Hentai можно загружать только последовательно", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "Квота изображений E-Hentai исчерпана (509), повторите попытку позже или сбросьте квоту после входа в систему.", "E-Hentai 账号": "Аккаунт E-Hentai", "E-Hentai（表站）": "E-Hentai (открытый сайт)", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "ExHentai вернул Sad Panda: у аккаунта нет доступа или cookie igneous устарел", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "ExHentai вернул пустую страницу: войдите в аккаунт или проверьте разрешение на доступ", "ExHentai（里站）": "ExHentai (ограниченный доступ)", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "IP-адрес временно заблокирован E-Hentai, повторите попытку позже или измените сеть.", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "IP-адрес временно заблокирован E-Hentai (осталось {value0}); повторите попытку позже или смените сеть.", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "igneous имеет значение mystery: у аккаунта нет доступа к ExHentai или нужно обновить cookie", "临时": "Временный", "亚洲": "Азия", "会员 ID，一串数字": "Идентификатор участника, строка цифр.", "会员 {value0}": "Участник {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "Галерея с долгой историей и развитой системой тегов; после входа можно перейти на ExHentai при наличии доступа", "女性": "Женский", "当前热门": "Текущая популярность", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "Доступ из текущего сетевого региона ограничен E-Hentai / ExHentai; смените прокси-узел", "找不到第 {value0} 页": "Страница {value0} не найдена", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "Синтаксис тегов: female:\"big breasts\"$, artist:xxx, language:chinese", "无效的画廊 ID：{value0}": "Неверный идентификатор галереи: {value0}.", "昨日": "Вчера", "最低评分": "самый низкий балл", "杂项": "Разное", "没有符合条件的画廊": "Нет подходящих галерей.", "混合": "Микс", "游戏CG": "Игровая компьютерная графика", "男性": "Мужчина", "画师CG": "Художник компьютерной графики", "画廊不存在或已被删除": "Галерея не существует или была удалена", "画廊没有图片": "В галерее нет фотографий", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "После входа в систему вы можете получить доступ к ExHentai и снять ограничения доступа к некоторым галереям.", "私有": "Частное", "第 {value0} 页没有图片": "Страница {value0} не имеет изображения", "缺少 ipb_member_id 或 ipb_pass_hash": "Отсутствует ipb_member_id или ipb_pass_hash.", "西方": "Запад", "访问里站时需要": "Требуется при посещении сайта", "请求间隔": "Интервал запроса", "近一年": "Почти год", "近一月": "Почти месяц", "里站 ExHentai 需要登录且账号有访问权限": "Для ExHentai необходимо войти в аккаунт с разрешением на доступ", "重分类": "Реклассификация", "间隔过短容易被临时封禁 IP": "Если интервал слишком короткий, IP будет временно заблокирован.", "非H": "Не Н", "韩文": "Корейский"},
    "ar": {"0.2 秒（激进）": "0.2 ثانية (عدوانية)", "0.4 秒（推荐）": "0.4 ثانية (مستحسن)", "0.5 秒（较快）": "0.5 ثانية (أسرع)", "0.8 秒（保守）": "0.8 ثانية (محافظ)", "0.8 秒（推荐）": "0.8 ثانية (مستحسن)", "1.2 秒（保守）": "1.2 ثانية (محافظ)", "2 星": "نجمتان", "3 星": "3 نجوم", "32 位十六进制字符": "أحرف سداسية عشرية 32 بت", "4 星": "4 نجوم", "5 星": "5 نجوم", "E-Hentai 只能按顺序翻页": "يمكن تحميل صفحات E-Hentai بالترتيب فقط", "E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额": "تم استنفاد حصة صور E-Hentai (509)، يرجى المحاولة مرة أخرى لاحقًا أو إعادة ضبط الحصة بعد تسجيل الدخول", "E-Hentai 账号": "حساب E-Hentai", "E-Hentai（表站）": "E-Hentai (الموقع العام)", "ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效": "أعاد ExHentai صفحة Sad Panda: هذا الحساب لا يملك صلاحية الوصول أو انتهت صلاحية ملف تعريف الارتباط igneous", "ExHentai 返回空页面：请先登录，或该账号没有里站权限": "أعاد ExHentai صفحة فارغة: سجّل الدخول أولًا أو تحقق من صلاحية وصول حسابك", "ExHentai（里站）": "ExHentai (وصول مقيّد)", "IP 被 E-Hentai 临时封禁，请稍后再试或更换网络": "تم حظر عنوان IP مؤقتًا بواسطة E-Hentai، يرجى المحاولة مرة أخرى لاحقًا أو تغيير الشبكة", "IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络": "تم حظر عنوان IP مؤقتًا بواسطة E-Hentai (المتبقي {value0})، يرجى المحاولة لاحقًا أو تغيير الشبكة", "igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie": "قيمة igneous هي mystery: هذا الحساب لا يملك صلاحية ExHentai أو يحتاج إلى تجديد ملف تعريف الارتباط", "临时": "مؤقت", "亚洲": "آسيا", "会员 ID，一串数字": "معرف العضو، سلسلة من الأرقام", "会员 {value0}": "عضو {value0}", "历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai": "موقع معارض عريق بنظام وسوم شامل؛ سجّل الدخول للتبديل إلى ExHentai إذا كان حسابك يملك صلاحية الوصول", "女性": "أنثى", "当前热门": "الشعبية الحالية", "当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点": "الوصول من منطقتك الحالية مقيّد بواسطة E-Hentai / ExHentai؛ يرجى تبديل عقدة الوكيل", "找不到第 {value0} 页": "الصفحة {value0} غير موجودة", "支持标签语法：female:\"big breasts\"$、artist:xxx、language:chinese": "صيغة الوسوم: female:\"big breasts\"$, artist:xxx, language:chinese", "无效的画廊 ID：{value0}": "معرف المعرض غير صالح: {value0}", "昨日": "أمس", "最低评分": "أدنى درجة", "杂项": "متنوعة", "没有符合条件的画廊": "لا توجد معارض مؤهلة", "混合": "ميكس", "游戏CG": "لعبة CG", "男性": "ذكر", "画师CG": "الرسام سي جي", "画廊不存在或已被删除": "المعرض غير موجود أو تم حذفه", "画廊没有图片": "لا توجد صور في المعرض", "登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。": "بعد تسجيل الدخول، يمكنك الوصول إلى ExHentai، ورفع قيود الوصول عن بعض المعارض.", "私有": "خاص", "第 {value0} 页没有图片": "الصفحة {value0} لا تحتوي على صور", "缺少 ipb_member_id 或 ipb_pass_hash": "ipb_member_id أو ipb_pass_hash مفقود", "西方": "الغرب", "访问里站时需要": "مطلوب عند زيارة الموقع", "请求间隔": "الفاصل الزمني للطلب", "近一年": "سنة واحدة تقريبًا", "近一月": "ما يقرب من شهر واحد", "里站 ExHentai 需要登录且账号有访问权限": "يتطلب ExHentai تسجيل الدخول بحساب لديه إذن الوصول", "重分类": "إعادة التصنيف", "间隔过短容易被临时封禁 IP": "إذا كان الفاصل الزمني قصيرًا جدًا، فسيتم حظر IP مؤقتًا.", "非H": "ليس ح", "韩文": "الكورية"},
  },
  key: 'ehentai',
  name: 'E-Hentai',
  version: '0.0.30', minAppVersion: '0.13.6',
  type: 'comic',
  category: 'doujin',
  color: '#9C2A2A',
  icon: 'https://e-hentai.org/favicon.ico',
  description: '历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai',
  homepage: 'https://e-hentai.org',
  domains: ['e-hentai.org', 'exhentai.org'],
  language: 'multi',
  linkPatterns: ['(?:e-hentai|exhentai)\\.org/g/(\\d+/[0-9a-f]{10})'],
  idPattern: '^(\\d+)[_/ ]([0-9a-f]{10})/?$',
  idExample: '2345678/abcdef1234',
  imageHeaders: { Referer: 'https://e-hentai.org/' },
  network: { vpnHint: true },

  settings: [
    {
      key: 'site',
      type: 'select',
      label: '站点',
      description: '里站 ExHentai 需要登录且账号有访问权限',
      default: 'e-hentai',
      options: [
        { value: 'e-hentai', label: 'E-Hentai（表站）' },
        { value: 'exhentai', label: 'ExHentai（里站）' },
      ],
    },
    {
      key: 'interval',
      type: 'select',
      label: '请求间隔',
      description: '间隔过短容易被临时封禁 IP',
      default: '800',
      options: [
        { value: '500', label: '0.5 秒（较快）' },
        { value: '800', label: '0.8 秒（推荐）' },
        { value: '1200', label: '1.2 秒（保守）' },
      ],
    },
  ],

  favoriteTarget: true,

  async favoriteListing(params) {
    const base = await this.siteBase();
    await this.ensurePrefs(base);
    const html = await this.page(base + '/favorites.php', params);
    const doc = Park.html.parse(html);
    const names = new Map();
    for (const entry of doc.querySelectorAll('.fp, a[href*="favorites.php?favcat="], select[name="favcat"] option')) {
      const link = entry.getAttribute('href') || entry.getAttribute('onclick') || '';
      const id = entry.getAttribute('value') || /[?&]favcat=(\d)(?!\d)/.exec(link)?.[1];
      if (!/^\d$/.test(id)) continue;
      const labels = entry.querySelectorAll('div');
      const name = Park.html.text(labels[labels.length - 1] || entry).trim();
      if (name && !names.has(id)) names.set(id, name);
    }
    if (!names.size) {
      if (/\blog[ -]?in\b|logged in|sign in/i.test(html)) throw Park.error('LOGIN_REQUIRED', '请先登录');
      throw Park.error('PARSE', '原站互动数据无效');
    }
    return { base, html, doc, folders: Array.from(names, ([id, name]) => ({id, name})) };
  },

  async favoriteFolders() {
    return (await this.favoriteListing({})).folders;
  },

  async favorites({folder, page = 1, cursor} = {}) {
    const params = {};
    if (folder != null) {
      if (!/^\d$/.test(folder)) throw Park.error('CONFIG', '原站互动数据无效');
      params.favcat = folder;
    }
    if (page > 1 && !cursor) throw Park.error('UNSUPPORTED', 'E-Hentai 只能按顺序翻页');
    if (cursor != null) {
      if (!/^\d+(?:-\d+)?$/.test(cursor)) throw Park.error('CONFIG', '分页链接无效');
      params.next = cursor;
    }
    const {base, html, doc, folders} = await this.favoriteListing(params);
    if (folder != null && !folders.some(row => row.id === folder)) throw Park.error('PARSE', '原站互动数据无效');
    const listing = this.parseListing(html, doc);
    const link = doc.querySelector('#unext')?.getAttribute('href');
    const next = link ? new URL(link, base).searchParams.get('next') : null;
    if (link && (!next || !/^\d+(?:-\d+)?$/.test(next) || next === cursor)) {
      throw Park.error('PARSE', '分页链接无效');
    }
    const metas = await this.resolveListingMetas(listing, base);
    if (listing.pairs.length && !metas.length) throw Park.error('PARSE', '原站互动数据无效');
    return {items: metas.map(meta => this.toItem(meta, base)), page, cursor: next, hasNext: !!next};
  },

  async favoriteForm(url) {
    const doc = Park.html.parse(await this.page(url.href));
    const form = doc.querySelector('form:has(select[name="favcat"])') || doc.querySelector('form:has(input[name="favcat"])');
    if (!form) throw Park.error('LOGIN_REQUIRED', '请先登录');
    const choices = [...form.querySelectorAll('select[name="favcat"] option, input[name="favcat"]')];
    const selected = choices.find(item => item.hasAttribute('selected') || item.hasAttribute('checked'));
    return {form, values: choices.map(item => item.getAttribute('value')), selected: selected?.getAttribute('value')};
  },

  async interaction(id, req = {}) {
    if (req.value !== undefined && !['rating', 'favorite'].includes(req.type)) throw Park.error('CONFIG', '原站互动数据无效');
    const [gid, token, base] = await this.splitId(id);
    let html = await this.page(`${base}/g/${gid}/${token}/`);
    const uid = /\bapiuid\s*=\s*(-?\d+)/.exec(html);
    const key = /\bapikey\s*=\s*["']([^"']+)["']/.exec(html);
    if (!uid || Number(uid[1]) < 0 || !key) throw Park.error('LOGIN_REQUIRED', '请先登录');
    let personalRating = null;
    const states = () => {
      const link = Park.html.parse(html).querySelector('#favoritelink');
      const label = link && Park.html.text(link);
      return [...(label ? [{type: 'favorite', value: !/^Add to Favorites$/i.test(label)}] : []), {type: 'rating', value: personalRating}];
    };
    // display_rating 也可能是平均分，不能把它显示为用户的评分。
    if (req.value === undefined) return states();
    if (req.type === 'favorite') {
      if (typeof req.value !== 'boolean') throw Park.error('CONFIG', '原站互动数据无效');
      const current = states().find(state => state.type === 'favorite');
      if (!current) throw Park.error('PARSE', '原站互动数据无效');
      if (req.folder != null && (!req.value || !/^\d$/.test(req.folder))) throw Park.error('CONFIG', '原站互动数据无效');
      if (current.value === req.value && req.folder == null) return states();
      const popbase = /\bpopbase\s*=\s*["']([^"']+)["']/.exec(html);
      if (!popbase) throw Park.error('PARSE', '原站互动数据无效');
      const url = new URL(popbase[1] + 'addfav', base);
      const {form, values, selected} = await this.favoriteForm(url);
      const action = new URL(form.getAttribute('action') || url.href, url);
      const category = req.value ? req.folder ?? values.find(value => /^\d$/.test(value)) : 'favdel';
      if (!category || !values.includes(category)) throw Park.error('PARSE', '原站互动数据无效');
      if (current.value && selected === category) return states().map(row =>
        row.type === 'favorite' ? {...row, folder: category} : row);
      const fields = {};
      for (const input of form.querySelectorAll('input[name], textarea[name]')) {
        const type = input.getAttribute('type');
        if (['radio', 'checkbox'].includes(type) && !input.hasAttribute('checked')) continue;
        fields[input.getAttribute('name')] = input.tagName.toLowerCase() === 'textarea' ? input.textContent : input.getAttribute('value') || '';
      }
      fields.favcat = category;
      await this.waitHtml();
      const response = await this.http.post(action.href, {form: fields, headers: {Referer: url.href}});
      if (!response.ok) throw Park.error('AUTH', '原站操作未成功，请重试');
      html = await this.page(`${base}/g/${gid}/${token}/`);
      if (states().find(state => state.type === 'favorite')?.value !== req.value) throw Park.error('AUTH', '原站操作未成功，请重试');
      if (req.folder != null) {
        const saved = await this.favoriteForm(url);
        if (saved.selected !== category) throw Park.error('AUTH', '原站操作未成功，请重试');
        return states().map(row => row.type === 'favorite' ? {...row, folder: category} : row);
      }
      return states();
    }
    const value = req.value;
    if (typeof value !== 'number' || value < 0.5 || value > 5 || !Number.isInteger(value * 2)) {
      throw Park.error('CONFIG', '原站互动数据无效');
    }
    this.ensureNotCoolingDown(false);
    await this.waitApi();
    const res = await this.http.json(this.apiUrl(base), {method: 'POST', json: {
      method: 'rategallery', apiuid: Number(uid[1]), apikey: key[1], gid, token, rating: value * 2,
    }});
    if (res.login !== undefined) throw Park.error('LOGIN_REQUIRED', '请先登录');
    if (res.error || typeof res.rating_usr !== 'number' || res.rating_usr !== value) {
      throw Park.error('AUTH', '原站操作未成功，请重试');
    }
    personalRating = res.rating_usr;
    return states();
  },

  account: {
    type: 'cookies',
    title: 'E-Hentai 账号',
    hint: '登录后可以访问里站 ExHentai，并解除部分画廊的访问限制。',
    loginUrl: 'https://forums.e-hentai.org/index.php?act=Login&CODE=00',
    cookieUrl: 'https://e-hentai.org',
    requiredCookies: ['ipb_member_id', 'ipb_pass_hash'],
    fields: [
      { key: 'ipb_member_id', label: 'ipb_member_id', hint: '会员 ID，一串数字' },
      { key: 'ipb_pass_hash', label: 'ipb_pass_hash', hint: '32 位十六进制字符', secret: true },
      { key: 'igneous', label: 'igneous', hint: '访问里站时需要', secret: true, optional: true },
    ],
    async login(values) {
      const cookies = {};
      for (const k of ['ipb_member_id', 'ipb_pass_hash', 'igneous']) if (values[k]) cookies[k] = String(values[k]).trim();
      if (!cookies.ipb_member_id || !cookies.ipb_pass_hash) throw Park.error('LOGIN_REQUIRED', '缺少 ipb_member_id 或 ipb_pass_hash');
      if (cookies.igneous && cookies.igneous.toLowerCase() === 'mystery') {
        throw Park.error('LOGIN_REQUIRED', 'igneous 为 mystery，当前账号暂无里站权限或需重新获取里站 Cookie');
      }
      const existing = await this.cookies.get('https://exhentai.org');
      if (existing.ipb_member_id !== cookies.ipb_member_id && existing.igneous) await this.cookies.clear('https://exhentai.org');
      for (const host of ['https://e-hentai.org', 'https://exhentai.org', 'https://forums.e-hentai.org']) {
        await this.cookies.set(host, cookies);
      }
      this.store.set('account', { id: cookies.ipb_member_id, igneous: !!cookies.igneous });
      this.store.set(COOLDOWN_KEY, null);
      this.store.set(MPV_SUPPORT_KEY, null);
      return { name: `会员 ${cookies.ipb_member_id}` };
    },
    async logout() {
      for (const host of ['https://e-hentai.org', 'https://exhentai.org', 'https://forums.e-hentai.org']) {
        await this.cookies.clear(host);
      }
      this.store.set('account', null);
      this.store.set(COOLDOWN_KEY, null);
      this.store.set(MPV_SUPPORT_KEY, null);
    },
    async status() {
      const session = await this.memberCookies();
      return session ? { loggedIn: true, name: `会员 ${session.ipb_member_id}` } : { loggedIn: false };
    },
  },

  rankings: [{ key: 'toplist', label: '排行榜', category: 'doujin', metric: '站内热度', feed: 'toplist' }],
  defaultFeed: 'toplist',
  feeds: [
    {key: 'category', label: '全部', options: browseFilters, commonFilters: {pages: {range: true}}},
    { key: 'latest', label: '最新', options: browseFilters, commonFilters: {pages: {range: true}} },
    { key: 'popular', label: '当前热门', options: columnFilters, commonFilters: {pages: {range: true}} },
    {
      key: 'toplist',
      label: '排行榜',
      options: [...columnFilters, rankingPeriod],
      commonFilters: {pages: {range: true}},
    },
  ],

  searchHint: '支持标签语法：female:"big breasts"$、artist:xxx、language:chinese',
  searchFilters: browseFilters,
  searchCommonFilters: {pages: {range: true}},
  CATEGORY_BITS: {
    Misc: 1,
    Doujinshi: 2,
    Manga: 4,
    'Artist CG': 8,
    'Game CG': 16,
    'Image Set': 32,
    Cosplay: 64,
    'Asian Porn': 128,
    'Non-H': 256,
    Western: 512,
  },
  CATEGORY_LABELS: {
    Doujinshi: ['同人志', '#9E2720'],
    Manga: ['漫画', '#DB6C24'],
    'Artist CG': ['画师CG', '#D38F1D'],
    'Game CG': ['游戏CG', '#617C63'],
    Western: ['西方', '#AB9F60'],
    'Non-H': ['非H', '#5FA9CF'],
    'Image Set': ['图集', '#325CA2'],
    Cosplay: ['Cosplay', '#6A32A2'],
    'Asian Porn': ['亚洲', '#A23282'],
    Misc: ['杂项', '#777777'],
    'Private': ['私有', '#777777'],
  },
  LANGUAGE_LABELS: { chinese: '中文', japanese: '日文', english: '英文', korean: '韩文' },
  NAMESPACES: [
    ['language', '语言'],
    ['parody', '原作'],
    ['character', '角色'],
    ['artist', '作者'],
    ['group', '社团'],
    ['cosplayer', 'Coser'],
    ['female', '女性'],
    ['male', '男性'],
    ['mixed', '混合'],
    ['other', '其他'],
    ['reclass', '重分类'],
    ['temp', '临时'],
  ],

  init() {
    // 保底至少 400ms，避免旧配置中的 200ms 激进档导致高频封 IP；默认 800ms + 随机抖动。
    const baseInterval = Math.max(400, Number(this.config.interval) || 800);
    this.waitHtml = createJitteredLimiter(baseInterval, 0.25);
    this.waitApi = createJitteredLimiter(Math.max(baseInterval, 900), 0.25);
    this.waitGdata = createJitteredLimiter(5000, 0.2);
    this.wait = () => this.waitHtml();
    this.galleries = Park.utils.lruMap(30); // origin/gid/token → thumbnail & pToken state
    this.showkeys = Park.utils.lruMap(30);
    this.showkeyRequests = new Map();
    this.nls = Park.utils.lruMap(500);
    this.triedNls = Park.utils.lruMap(500);
    this.prefsSet = new Set();
  },

  onSettingsChanged() {
    this.store.set(COOLDOWN_KEY, null);
    this.store.set(MPV_SUPPORT_KEY, null);
    this.init();
  },

  // Web login imports cookies into the source jar without calling account.login.
  // Never assemble a credential pair from different hosts or accounts.
  async memberCookies() {
    for (const host of ['https://e-hentai.org', 'https://forums.e-hentai.org', 'https://exhentai.org']) {
      const cookies = await this.cookies.get(host);
      if (cookies.ipb_member_id && cookies.ipb_pass_hash) return cookies;
    }
    return null;
  },

  async siteBase(requested) {
    const publicSite = 'https://e-hentai.org', restricted = 'https://exhentai.org';
    if (requested === publicSite || (!requested && this.config.site !== 'exhentai')) return publicSite;
    const cookies = await this.cookies.get(restricted);
    if (!cookies.ipb_member_id || !cookies.ipb_pass_hash || !cookies.igneous || cookies.igneous === 'mystery') return publicSite;
    const current = await this.memberCookies();
    return current?.ipb_member_id === cookies.ipb_member_id ? restricted : publicSite;
  },

  apiUrl(base) {
    return base === 'https://exhentai.org' ? base + '/api.php' : 'https://api.e-hentai.org/api.php';
  },

  throwBanError(expiresText) {
    const opts = { status: 403, diagnostics: { reason: 'FIREWALL_BLOCKED' } };
    if (expiresText) {
      throw Park.error('BLOCKED', 'IP 被 E-Hentai 临时封禁（剩余 {value0}），请稍后再试或更换网络', {
        ...opts,
        params: { value0: expiresText },
      });
    }
    throw Park.error('BLOCKED', 'IP 被 E-Hentai 临时封禁，请稍后再试或更换网络', opts);
  },

  tripCooldown(kind, detail = '') {
    this.store.set(COOLDOWN_KEY, { kind, until: Date.now() + COOLDOWN_MS, detail });
  },

  ensureNotCoolingDown(checkQuota = false) {
    const cd = this.store.get(COOLDOWN_KEY);
    if (!cd || typeof cd !== 'object') return;
    if (Number(cd.until || 0) <= Date.now()) {
      this.store.set(COOLDOWN_KEY, null);
      return;
    }
    if (cd.kind === 'ban') {
      this.throwBanError(cd.detail || '');
    }
    if (checkQuota && cd.kind === 'quota') {
      throw Park.error('LIMIT', 'E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额');
    }
  },

  responseHeader(res, name) {
    const headers = res && res.headers;
    if (!headers || typeof headers !== 'object') return '';
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return String(v || '');
    }
    return '';
  },

  checkResponse(res) {
    const body = String(res.body || '');
    const contentType = this.responseHeader(res, 'content-type').toLowerCase();
    if (contentType.includes('image/gif') || /^GIF8[79]a/.test(body)) {
      throw Park.error('LOGIN_REQUIRED', 'ExHentai 返回了 Sad Panda：当前账号没有里站权限或 igneous Cookie 已失效');
    }
    if (
      res.status === 429 ||
      /(?:Your|This) IP address has been temporarily banned/i.test(body) ||
      /Excessive (?:pageloads|request rate|number of requests)/i.test(body) ||
      (body.length < 4096 && /temporarily banned/i.test(body) && /IP address/i.test(body) && /automated|excessive/i.test(body))
    ) {
      const m = /The ban expires in\s+([^.<\n]+)/i.exec(body);
      const expiresText = m ? m[1].trim() : '';
      this.tripCooldown('ban', expiresText);
      this.throwBanError(expiresText);
    }
    if (body.includes('kokomade.jpg') || /IP address that is not allowed|This content is not available in your country/i.test(body)) {
      throw Park.error('BLOCKED', '当前网络地区被 E-Hentai / ExHentai 限制访问，请更换代理节点', {
        status: 403,
        diagnostics: { reason: 'FIREWALL_BLOCKED' },
      });
    }
    if (res.status === 404 || /Key missing, or incorrect key provided|This gallery has been removed/.test(body)) {
      throw Park.error('NOT_FOUND', '画廊不存在或已被删除');
    }
    if (!res.ok) throw Park.error('HTTP', 'HTTP {status}', { params: {status: res.status}, status: res.status });
    if (!body.trim()) {
      throw Park.error('LOGIN_REQUIRED', 'ExHentai 返回空页面：请先登录，或该账号没有里站权限');
    }
    return body;
  },

  async page(url, params, headers) {
    this.ensureNotCoolingDown(false);
    await this.waitHtml();
    return this.checkResponse(await this.http.get(url, { params, headers }));
  },

  async ensurePrefs(base) {
    if (!(this.prefsSet instanceof Set)) this.prefsSet = new Set();
    if (this.prefsSet.has(base)) return;
    // sl=dm_2 请求扩展列表视图，nw=1 跳过内容警告页，避免列表/详情再额外调用 gdata API。
    await this.cookies.set(base, { nw: '1', sl: 'dm_2' });
    this.prefsSet.add(base);
  },

  async ensureNoWarning(base) {
    return this.ensurePrefs(base);
  },

  normalizeCategory(raw) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) return 'Misc';
    if (this.CATEGORY_LABELS[clean]) return clean;
    const lower = clean.toLowerCase();
    for (const key of Object.keys(this.CATEGORY_LABELS)) {
      if (key.toLowerCase() === lower || key.toLowerCase().replace(/[\s-]+/g, '') === lower.replace(/[\s-]+/g, '')) {
        return key;
      }
    }
    return clean;
  },

  normalizeDate(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    const iso = /(\d{4}-\d{2}-\d{2})/.exec(text);
    if (iso) return iso[1];
    return Park.utils.formatDate(text);
  },

  parseRatingStyle(style) {
    const m = /background-position:\s*(-?\d+)(?:px)?\s+(-?\d+)(?:px)?/i.exec(String(style || ''));
    if (!m) return null;
    const x = Math.abs(Number(m[1]));
    const y = Math.abs(Number(m[2]));
    let score = 5 - Math.round(x / 16);
    if (y >= 16) score -= 0.5;
    return Math.max(0, Math.min(5, score));
  },

  extractElementTags(container) {
    const tags = [];
    const seen = new Set();
    const pushTag = (raw) => {
      const value = Park.html.unescape(String(raw || '')).trim();
      if (value && !seen.has(value)) {
        seen.add(value);
        tags.push(value);
      }
    };
    for (const el of container.querySelectorAll('.gt[title], .gtl[title], .gtw[title]')) {
      pushTag(el.getAttribute('title'));
    }
    if (!tags.length) {
      for (const row of container.querySelectorAll('tr')) {
        const tc = row.querySelector('.tc');
        if (!tc) continue;
        const ns = Park.html.text(tc).replace(/:$/, '').trim();
        for (const div of row.querySelectorAll('div')) {
          const name = Park.html.text(div);
          if (name) pushTag(ns ? `${ns}:${name}` : name);
        }
      }
    }
    return tags;
  },

  parseListingRow(container) {
    const linkEl = container.querySelector('.gl3c a[href*="/g/"], .gl2e a[href*="/g/"], .gl1e a[href*="/g/"], .gl3m a[href*="/g/"], a[href*="/g/"]');
    const href = linkEl ? (linkEl.getAttribute('href') || '') : '';
    const gm = /\/g\/(\d+)\/([0-9a-f]{10})/.exec(href);
    if (!gm) return null;
    const gid = Number(gm[1]);
    const token = gm[2];

    const imgEl = container.querySelector('.gl1e img, .glthumb img, .gl1t img, img[src*="ehgt.org"], img[data-src*="ehgt.org"], img[src*="exhentai.org"], img[data-src*="exhentai.org"]');
    let thumb = '';
    if (imgEl) {
      const dataSrc = imgEl.getAttribute('data-src') || '';
      const src = imgEl.getAttribute('src') || '';
      thumb = dataSrc || (!/blank\.gif/i.test(src) ? src : '');
    }

    const title = Park.html.text(container.querySelector('.glink')) ||
      Park.html.unescape(imgEl?.getAttribute('title') || imgEl?.getAttribute('alt') || '').trim();
    if (!title && !thumb) return null;

    const catEl = container.querySelector('.gl3e .cn, .gl1c .cn, .gl1m .cn, .cn, .cs');
    const category = this.normalizeCategory(Park.html.text(catEl));

    const postedEl = container.querySelector('[id^="posted_"], [id^="postedpop_"]');
    const posted = this.normalizeDate(Park.html.text(postedEl));

    const ratingEl = container.querySelector('.ir');
    const rating = this.parseRatingStyle(ratingEl?.getAttribute('style'));

    const uploaderEl = container.querySelector('a[href*="/uploader/"]');
    const uploader = Park.html.text(uploaderEl);

    let filecount = 0;
    for (const div of container.querySelectorAll('.gl3e div, .gl4c div, .glthumb div, .gl5t div, .gl4m div, div')) {
      const text = Park.html.text(div);
      const pm = /^([\d,]+)\s+pages?$/i.exec(text);
      if (pm) {
        filecount = Park.utils.toInt(pm[1], 0);
        break;
      }
    }

    const torrentcount = container.querySelector('.gldown a[href*="gallerytorrents.php"]') ? 1 : 0;
    const tags = this.extractElementTags(container);

    return {
      gid,
      token,
      title,
      title_jpn: '',
      thumb,
      category,
      posted,
      rating,
      uploader,
      filecount,
      torrentcount,
      tags,
    };
  },

  parseListing(html, existingDoc) {
    const doc = existingDoc || Park.html.parse(html);
    const metaByGid = new Map();
    const pairs = [];
    const seen = new Set();

    // 1. 优先直接从 HTML DOM 解析 Extended / Compact / Minimal / Thumbnail 列表，避免触发 gdata API。
    const rowNodes = [];
    for (const tr of doc.querySelectorAll('table.itg tr')) {
      if (tr.querySelector('td.gl1e, td.gl1c, td.gl2c, td.gl1m')) rowNodes.push(tr);
    }
    if (!rowNodes.length) {
      for (const tile of doc.querySelectorAll('div.itg .gl1t, .gl1t')) rowNodes.push(tile);
    }
    for (const node of rowNodes) {
      const meta = this.parseListingRow(node);
      if (!meta || seen.has(String(meta.gid))) continue;
      seen.add(String(meta.gid));
      pairs.push([meta.gid, meta.token]);
      metaByGid.set(meta.gid, meta);
    }

    // 2. 兜底扫描页面中可能遗漏的画廊链接，保持顺序。
    const re = /\/g\/(\d+)\/([0-9a-f]{10})/g;
    let m;
    while ((m = re.exec(html))) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        pairs.push([Number(m[1]), m[2]]);
      }
    }

    const missingPairs = pairs.filter(([gid]) => !metaByGid.has(gid));
    const nextMatch = /id="unext"\s+href="[^"]*?(?:[?&]|&amp;)next=([\d-]+)/.exec(html);
    const found = /Found(?: about)? ([\d,]+) results?/.exec(html);
    return {
      pairs,
      metaByGid,
      missingPairs,
      next: nextMatch ? nextMatch[1] : null,
      total: found ? Park.utils.toInt(found[1]) : null,
    };
  },

  async resolveListingMetas(listing, base, firstBatch) {
    if (!listing.pairs.length) return [];
    const byGid = new Map(listing.metaByGid || []);
    if (listing.missingPairs && listing.missingPairs.length) {
      const fetched = await this.gdata(listing.missingPairs, base, firstBatch);
      for (const meta of fetched) byGid.set(meta.gid, meta);
    }
    const out = [];
    for (const [gid] of listing.pairs) {
      const meta = byGid.get(gid);
      if (meta) out.push(meta);
    }
    return out;
  },

  async gdata(pairs, base, firstBatch) {
    const out = [];
    const order = new Map(pairs.map(([gid], i) => [gid, i]));
    const byListing = (a, b) => order.get(a.gid) - order.get(b.gid);
    for (let i = 0; i < pairs.length; i += 25) {
      this.ensureNotCoolingDown(false);
      await this.waitGdata();
      const res = await this.http.post(this.apiUrl(base), {
        method: 'POST',
        readOnly: true,
        json: { method: 'gdata', gidlist: pairs.slice(i, i + 25), namespace: 1 },
      });
      this.checkResponse(res);
      const data = res.json();
      for (const meta of data.gmetadata || []) if (!meta.error) out.push(meta);
      if (i === 0 && pairs.length > 25 && firstBatch) firstBatch(out.slice().sort(byListing));
    }
    return out.sort(byListing);
  },

  thumb(url) {
    return String(url || '').replace('s.exhentai.org', 'ehgt.org');
  },

  tagGroups(tags) {
    const groups = {};
    for (const raw of tags || []) {
      const t = String(raw);
      const idx = t.indexOf(':');
      const ns = idx > 0 ? t.slice(0, idx) : 'misc';
      const name = idx > 0 ? t.slice(idx + 1) : t;
      (groups[ns] = groups[ns] || []).push(name);
    }
    return groups;
  },

  toItem(meta, base) {
    const groups = this.tagGroups(meta.tags);
    const lang = (groups.language || []).find((l) => l !== 'translated' && l !== 'rewrite') ||
      String(meta.pageLanguage || '').toLowerCase();
    const cat = this.CATEGORY_LABELS[meta.category] || [meta.category, '#777777'];
    return {
      // Keep the origin with every list item.  The user can change the site
      // setting between loading a list and opening its detail page, and a
      // bare gid/token would then be resolved against the new origin.
      id: `${base}/g/${meta.gid}/${meta.token}/`,
      title: Park.html.unescape(meta.title),
      subtitle: Park.html.unescape(meta.title_jpn || ''),
      authors: (groups.artist || []).concat(groups.group || []),
      uploader: Park.html.unescape(meta.uploader || ''),
      cover: this.thumb(meta.thumb),
      pages: Number(meta.filecount) || 0,
      rating: meta.rating != null ? Park.utils.toFloat(meta.rating) : null,
      language: this.LANGUAGE_LABELS[lang] || lang,
      category: cat[0],
      badgeColor: cat[1],
      uploaded: this.normalizeDate(meta.posted),
      tags: (meta.tags || []).map(String),
      url: `${base}/g/${meta.gid}/${meta.token}/`,
    };
  },

  async listPage(base, path, params, page, filters, common, onFirstBatch) {
    const url = path === '/toplist.php' ? 'https://e-hentai.org/toplist.php' : base + path;
    await this.ensurePrefs(base);
    const listing = this.parseListing(await this.page(url, params));
    const cards = rows => rows.filter(m => !filters || matchesColumn(m, filters, common)).map(m => this.toItem(m, base));
    const metas = await this.resolveListingMetas(listing, base, onFirstBatch && (rows => onFirstBatch(cards(rows))));
    return {
      items: cards(metas),
      page,
      totalPages: !filters && listing.total ? Math.ceil(listing.total / 25) : null,
      total: filters ? null : listing.total,
      hasNext: !!listing.next || (url.includes('/toplist.php') && listing.pairs.length > 0 && page < 200),
      cursor: listing.next,
    };
  },

  async feed(key, req) {
    const page = Math.max(1, req.page || 1);
    if (key === 'popular') {
      const res = await this.listPage(await this.siteBase(), '/popular', null, 1, req.options || {}, req.common, req.onFirstBatch);
      return Object.assign(res, { hasNext: false, cursor: null, totalPages: 1 });
    }
    if (key === 'toplist') {
      const tl = (req.options && req.options.period) || '15';
      const params = { tl };
      if (page > 1) params.p = String(page - 1);
      const res = await this.listPage(await this.siteBase(), '/toplist.php', params, page, req.options || {}, req.common, req.onFirstBatch);
      return Object.assign(res, { hasNext: res.hasNext && page < 200, cursor: null, totalPages: 200 });
    }
    return this.search({ keyword: '', page, cursor: req.cursor, filters: req.options || {}, common: req.common, onFirstBatch: req.onFirstBatch });
  },

  searchParams(req) {
    const f = req.filters || {};
    const common = req.common || {};
    const params = {};
    const words = [String(req.keyword || '').trim()];
    if (f.language && !/language:/i.test(words[0])) words.push(`language:${f.language}`);
    const uploader = String(f.uploader || '').trim().replace(/["\\]/g, '');
    if (uploader) words.push(`uploader:"${uploader}"`);
    const search = words.filter(Boolean).join(' ');
    if (search) params.f_search = search;
    const cats = Array.isArray(f.categories) ? f.categories : f.categories ? [f.categories] : [];
    if (cats.length) {
      let mask = 1023;
      for (const c of cats) mask &= ~(this.CATEGORY_BITS[c] || 0);
      params.f_cats = String(mask);
    }
    const rating = minimumRating(f);
    if (rating >= 2) Object.assign(params, { advsearch: '1', f_srdd: String(Math.floor(Math.min(rating, 5))) });
    for (const [bound, param] of [['min', 'f_spf'], ['max', 'f_spt']]) {
      if (common.pages?.[bound] !== undefined) {
        params.advsearch = '1';
        params[param] = String(common.pages[bound]);
      }
    }
    for (const [key, param] of [['torrent', 'f_sto'], ['expunged', 'f_sh'],
      ['disableLanguage', 'f_sfl'], ['disableUploader', 'f_sfu'], ['disableTags', 'f_sft']]) {
      if (f[key] === true) { params.advsearch = '1'; params[param] = 'on'; }
    }
    return params;
  },

  async searchSuggestions(keyword, context = {}) {
    keyword = String(keyword || '').trim();
    if (!keyword) return [];
    const token = /(?:^|\s)(-?(?:[a-z]+:)?(?:"[^"]*"?\$?|[^\s"]*))$/i.exec(keyword);
    if (!token || !token[1]) return [];
    const start = keyword.length - token[1].length;
    const negative = token[1].startsWith('-');
    const text = token[1].replace(/^-/, '').replace(/["$]/g, '');
    const dictionary = Array.isArray(context.dictionary) ? context.dictionary : [];
    const local = dictionary.map(t => ({appendable: true, keyword: keyword.slice(0, start) + (negative ? '-' : '') + (t.namespace ? t.namespace + ':' : '') + '"' + t.name + '"$', label: (t.namespace ? t.namespace + ':' : '') + t.name, subtitle: t.translation || ''}));
    // 原站联想不检索本地译名；本地命中无需等待网络或登录验证。
    if (local.length) return local;
    this.ensureNotCoolingDown(false);
    await this.waitApi();
    const response = await this.http.post(this.apiUrl(await this.siteBase()), {
      readOnly: true,
      json: { method: 'tagsuggest', text },
    });
    this.checkResponse(response);
    let data;
    try { data = JSON.parse(response.body); } catch (_) { throw Park.error('PARSE', '媒体数据无效'); }
    if (!data?.tags || typeof data.tags !== 'object') throw Park.error('PARSE', '媒体数据无效');
    return Object.values(data.tags).filter(t => typeof t.ns === 'string' && typeof t.tn === 'string').slice(0, 10)
      .map(t => ({ appendable: true, keyword: keyword.slice(0, start) + (negative ? '-' : '') + t.ns + ':"' + t.tn + '"$', label: t.ns + ':' + t.tn, subtitle: '' }));
  },

  async search(req) {
    const page = Math.max(1, req.page || 1);
    const params = this.searchParams(req);
    if (page > 1 && !req.cursor) {
      throw Park.error('UNSUPPORTED', 'E-Hentai 只能按顺序翻页');
    }
    if (req.cursor) params.next = String(req.cursor);
    const minimum = minimumRating(req.filters);
    const localRating = minimum > 0 && (minimum < 2 || !Number.isInteger(minimum));
    return this.listPage(await this.siteBase(), '/', params, page, localRating ? {minRating: minimum} : null, undefined, req.onFirstBatch);
  },

  contentUrl(value) {
    try {
      const url = new URL(String(value));
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
          !['e-hentai.org', 'exhentai.org'].includes(url.hostname)) return null;
      url.protocol = 'https:';
      return url;
    } catch (_) { return null; }
  },

  resolveContentLink(value) {
    const url = this.contentUrl(value);
    if (!url) return null;
    if (/^\/g\/\d+\/[0-9a-f]{10}\/?$/.test(url.pathname))
      return {type: 'work', id: url.origin + url.pathname.replace(/\/?$/, '/')};
    if (url.pathname === '/' || /^\/tag\/[^/]+(?:\/\d+)?\/?$/.test(url.pathname)) {
      // Read-only listing paths; reject query parameters used by account/write routes.
      const allowed = /^(?:f_[a-z_]+|advsearch|next|prev|seek|range|page)$/;
      if ([...url.searchParams.keys()].some(key => !allowed.test(key))) return {type: 'external', url: url.href};
      url.hash = '';
      return {type: 'search', url: url.href};
    }
    return {type: 'external', url: url.href};
  },

  async searchLink(value, req = {}) {
    const target = this.resolveContentLink(value);
    if (target?.type !== 'search') throw Park.error('CONFIG', '站点链接无效');
    const url = new URL(target.url), page = Math.max(1, Math.floor(Number(req.page) || 1));
    if (page > 1 && !req.cursor) throw Park.error('UNSUPPORTED', 'E-Hentai 只能按顺序翻页');
    if (req.cursor) {
      if (!/^\d+$/.test(String(req.cursor))) throw Park.error('CONFIG', '分页链接无效');
      url.searchParams.delete('prev'); url.searchParams.delete('page');
      url.searchParams.set('next', String(req.cursor));
    }
    url.hostname = new URL(await this.siteBase(url.origin)).hostname;
    await this.ensurePrefs(url.origin);
    const listing = this.parseListing(await this.page(url.href));
    const metas = await this.resolveListingMetas(listing, url.origin);
    return {items: metas.map(meta => ({...this.toItem(meta, url.origin), id: `${url.origin}/g/${meta.gid}/${meta.token}/`,
      url: `${url.origin}/g/${meta.gid}/${meta.token}/`})), page, total: listing.total,
      hasNext: !!listing.next, cursor: listing.next};
  },

  async comments(id, req = {}) {
    if (req.parentId || Number(req.page) > 1) return {items: [], hasNext: false};
    const [gid, token, base] = await this.splitId(id), url = `${base}/g/${gid}/${token}/`;
    await this.ensurePrefs(base);
    const doc = Park.html.parse(await this.page(url, {hc: '1'}));
    if (!doc.querySelector('#cdiv')) throw Park.error('PARSE', '评论数据无效');
    const items = [...doc.querySelectorAll('#cdiv .c1')].map(row => {
      const content = row.querySelector('.c6'), author = row.querySelector('.c3 a'),
        commentId = (content?.getAttribute('id') || row.getAttribute('id') || '').match(/\d+/)?.[0];
      if (!commentId || !content) throw Park.error('PARSE', '评论数据无效');
      const score = Park.html.text(row.querySelector('.c5'));
      return {id: commentId, author: {name: Park.html.text(author), url: author?.getAttribute('href')},
        body: Park.comments.html(content.innerHTML, url),
        date: Park.html.text(row.querySelector('.c3')).replace(/Posted on\s*/i, '').split(' by:')[0].trim(),
        likes: Number(score.match(/-?\d+/)?.[0]) || 0};
    }).filter(c => c.body.length);
    return {items, hasNext: false};
  },

  async random(req) {
    // gid grows over time: jump to a random cursor between the newest and oldest galleries.
    const params = this.searchParams(req || {});
    const base = await this.siteBase();
    await this.ensurePrefs(base);
    const newest = this.parseListing(await this.page(`${base}/`, params));
    if (!newest.pairs.length) throw Park.error('NOT_FOUND', '没有符合条件的画廊');
    let pairs = newest.pairs;
    if (newest.next) {
      const oldest = this.parseListing(await this.page(`${base}/`, Object.assign({}, params, { prev: '1' })));
      const low = Math.min(...(oldest.pairs.length ? oldest.pairs : pairs).map((p) => p[0]));
      const high = Math.max(...pairs.map((p) => p[0]));
      if (high > low) {
        const cursor = low + 1 + Math.floor(Math.random() * (high - low));
        const jumped = this.parseListing(await this.page(`${base}/`, Object.assign({}, params, { next: String(cursor) })));
        if (jumped.pairs.length) pairs = jumped.pairs;
      }
    }
    const pick = pairs[Math.floor(Math.random() * pairs.length)];
    return `${pick[0]}/${pick[1]}`;
  },

  async splitId(id) {
    const url = this.contentUrl(id);
    const m = url ? /^\/g\/(\d+)\/([0-9a-f]{10})\/?$/.exec(url.pathname) : /^(\d+)[_/ ]([0-9a-f]{10})\/?$/.exec(String(id));
    if (!m) throw Park.error('NOT_FOUND', '无效的画廊 ID：{value0}', { params: {value0: id} });
    return [Number(m[1]), m[2], await this.siteBase(url?.origin)];
  },

  readPersistedPTokens(galleryKey) {
    const all = this.store.get(PTOKEN_CACHE_KEY);
    if (!all || typeof all !== 'object') return null;
    const entry = all[galleryKey];
    return entry && typeof entry === 'object' ? entry : null;
  },

  persistPTokens(galleryKey, state, gid) {
    if (!state || !state.links || !state.links.size) return;
    const raw = this.store.get(PTOKEN_CACHE_KEY);
    const all = raw && typeof raw === 'object' ? { ...raw } : {};
    const existing = all[galleryKey] && typeof all[galleryKey] === 'object' ? all[galleryKey] : {};
    const tokens = existing.tokens && typeof existing.tokens === 'object' ? { ...existing.tokens } : {};
    for (const [index, link] of state.links.entries()) {
      const m = /\/s\/([0-9a-f]{10})\//.exec(String(link));
      if (m) tokens[String(index)] = m[1];
    }
    all[galleryKey] = {
      gid,
      perPage: state.perPage || existing.perPage || 20,
      thumbPages: state.thumbPages || existing.thumbPages || 1,
      tokens,
      updatedAt: Date.now(),
    };
    const keys = Object.keys(all);
    if (keys.length > PTOKEN_CACHE_LIMIT) {
      keys.sort((a, b) => Number(all[a]?.updatedAt || 0) - Number(all[b]?.updatedAt || 0));
      for (const k of keys.slice(0, keys.length - PTOKEN_CACHE_LIMIT)) delete all[k];
    }
    this.store.set(PTOKEN_CACHE_KEY, all);
  },

  hydrateGalleryState(gid, token, base) {
    const key = `${base}/${gid}/${token}`;
    let state = this.galleries.get(key);
    if (!state) {
      state = { links: new Map(), thumbs: new Map(), loaded: new Set(), pending: new Map(), perPage: 0, thumbPages: 1, mpvTried: false };
      const persisted = this.readPersistedPTokens(key);
      if (persisted && persisted.tokens) {
        state.perPage = Number(persisted.perPage) || 20;
        state.thumbPages = Number(persisted.thumbPages) || 1;
        for (const [idxStr, pToken] of Object.entries(persisted.tokens)) {
          const idx = Number(idxStr);
          if (Number.isInteger(idx) && idx >= 0 && typeof pToken === 'string' && /^[0-9a-f]{10}$/.test(pToken)) {
            state.links.set(idx, `${base}/s/${pToken}/${gid}-${idx + 1}`);
          }
        }
      }
      this.galleries.set(key, state);
    }
    return { key, state };
  },

  /** Parses one gallery thumbnail page: page links and (sprite) thumbnails keyed by 0-based index. */
  parseGalleryPage(html, gid) {
    const doc = Park.html.parse(html);
    const entries = [];
    for (const a of doc.querySelectorAll('#gdt a')) {
      const href = a.getAttribute('href') || '';
      const m = new RegExp(`/s/[0-9a-f]{10}/${gid}-(\\d+)`).exec(href);
      if (!m) continue;
      const div = a.querySelector('div[style]');
      const img = a.querySelector('img');
      let thumb = null;
      if (div) {
        const style = div.getAttribute('style') || '';
        const url = /url\(["']?([^)"']+)["']?\)/.exec(style);
        const w = /width:\s*(\d+)px/.exec(style);
        const h = /height:\s*(\d+)px/.exec(style);
        const pos = /\)\s*(-?\d+)(?:px)?\s+(-?\d+)(?:px)?/.exec(style);
        if (url) {
          thumb = {
            url: this.thumb(url[1]),
            width: w ? Number(w[1]) : null,
            height: h ? Number(h[1]) : null,
            offsetX: pos ? -Number(pos[1]) : 0,
            offsetY: pos ? -Number(pos[2]) : 0,
          };
        }
      } else if (img) {
        thumb = { url: this.thumb(img.getAttribute('data-src') || img.getAttribute('src') || '') };
      }
      entries.push({ index: Number(m[1]) - 1, link: href, thumb });
    }
    const pageNums = [...doc.querySelectorAll('table.ptt td a, table.ptb td a')].map((a) => Number(a.textContent)).filter((n) => n > 0);
    return { entries, thumbPages: pageNums.length ? Math.max(...pageNums) : 1, doc };
  },

  parseGalleryDetail(doc, gid, token) {
    const title = Park.html.text(doc.querySelector('#gn'));
    if (!title) return null;
    const subtitle = Park.html.text(doc.querySelector('#gj'));
    const coverStyle = doc.querySelector('#gd1 div')?.getAttribute('style') || '';
    const coverMatch = /url\(["']?([^)"']+)["']?\)/.exec(coverStyle);
    const thumb = coverMatch ? coverMatch[1] : (doc.querySelector('#gd1 img')?.getAttribute('src') || '');
    const category = this.normalizeCategory(Park.html.text(doc.querySelector('#gdc .cs, #gdc div')));
    const uploader = Park.html.text(doc.querySelector('#gdn a') || doc.querySelector('#gdn'));

    let posted = '';
    let size = '';
    let filecount = 0;
    let expunged = false;
    let pageLanguage = '';
    for (const row of doc.querySelectorAll('#gdd tr')) {
      const label = Park.html.text(row.querySelector('.gdt1')).replace(/:$/, '').toLowerCase();
      const val = Park.html.text(row.querySelector('.gdt2'));
      if (label === 'posted') posted = this.normalizeDate(val);
      else if (label === 'file size') size = val;
      else if (label === 'length') {
        const pm = /([\d,]+)\s+pages?\b/i.exec(val);
        if (pm) filecount = Park.utils.toInt(pm[1], 0);
      } else if (label === 'visible') {
        expunged = /^no\b/i.test(val);
      } else if (label === 'language') {
        pageLanguage = val.replace(/\bTR\b/i, '').trim().toLowerCase();
      }
    }

    const avgText = Park.html.text(doc.querySelector('#rating_label'));
    const avgMatch = /Average:\s*([\d.]+)/i.exec(avgText);
    const rating = avgMatch ? Park.utils.toFloat(avgMatch[1]) : this.parseRatingStyle(doc.querySelector('#rating_image')?.getAttribute('style'));

    const tags = [];
    const seen = new Set();
    for (const row of doc.querySelectorAll('#taglist tr')) {
      const ns = Park.html.text(row.querySelector('.tc')).replace(/:$/, '').trim() || 'misc';
      for (const el of row.querySelectorAll('div a, div[id^="td_"]')) {
        if (el.tagName.toLowerCase() === 'div' && el.querySelector('a')) continue;
        const name = Park.html.text(el);
        const full = `${ns}:${name}`;
        if (name && !seen.has(full)) {
          seen.add(full);
          tags.push(full);
        }
      }
    }

    return {
      gid,
      token,
      title,
      title_jpn: subtitle,
      thumb,
      category,
      posted,
      rating,
      uploader,
      filecount,
      size,
      expunged,
      pageLanguage,
      tags,
    };
  },

  async galleryPage(gid, token, p, base) {
    const { key, state } = this.hydrateGalleryState(gid, token, base);
    if (state.loaded.has(p) && (p !== 0 || state.doc)) return state;
    if (!state.pending.has(p)) {
      state.pending.set(p, (async () => {
        await this.ensurePrefs(base);
        const html = await this.page(`${base}/g/${gid}/${token}/`, p ? { p: String(p) } : null);
        const parsed = this.parseGalleryPage(html, gid);
        // HTTP 成功不代表画廊有效；不能把拦截页缓存为已完成，导致继续下载永远复用坏状态。
        if (!parsed.entries.length) throw Park.error('PARSE', '媒体数据无效');
        for (const e of parsed.entries) {
          state.links.set(e.index, e.link);
          if (e.thumb) state.thumbs.set(e.index, e.thumb);
        }
        if (p === 0) {
          state.perPage = parsed.entries.length || 20;
          state.thumbPages = parsed.thumbPages;
          state.doc = parsed.doc;
        }
        state.loaded.add(p);
        this.persistPTokens(key, state, gid);
        return state;
      })().finally(() => state.pending.delete(p)));
    }
    return state.pending.get(p);
  },

  async tryLoadMpv(gid, token, base, state, key) {
    if (state.mpvTried) return false;
    state.mpvTried = true;
    // 未登录账号通常没有 Multi-Page Viewer 权限，不发无效请求；已确认无权限的站点也不再重复探测。
    if (!(await this.memberCookies())) return false;
    const supportMap = this.store.get(MPV_SUPPORT_KEY);
    if (supportMap && supportMap[base] === false) return false;
    try {
      await this.ensurePrefs(base);
      const html = await this.page(`${base}/mpv/${gid}/${token}/`, null, {
        Referer: `${base}/g/${gid}/${token}/`,
      });
      const m = /\bvar\s+imagelist\s*=\s*(\[[\s\S]*?\])\s*;/.exec(html);
      if (!m) {
        if (/Multi-Page Viewer is not available|Hath Perks/i.test(html)) {
          this.store.set(MPV_SUPPORT_KEY, Object.assign({}, supportMap || {}, { [base]: false }));
        }
        return false;
      }
      const list = JSON.parse(m[1]);
      if (!Array.isArray(list) || !list.length) return false;
      let added = 0;
      for (let i = 0; i < list.length; i++) {
        const k = list[i] && list[i].k;
        if (typeof k === 'string' && /^[0-9a-f]{10}$/.test(k)) {
          state.links.set(i, `${base}/s/${k}/${gid}-${i + 1}`);
          added++;
        }
      }
      if (added > 0) {
        this.store.set(MPV_SUPPORT_KEY, Object.assign({}, supportMap || {}, { [base]: true }));
        this.persistPTokens(key, state, gid);
        return true;
      }
      return false;
    } catch (err) {
      if (err && (err.code === 'BLOCKED' || err.code === 'LIMIT' || err.code === 'CANCELLED')) throw err;
      return false;
    }
  },

  async detail(id) {
    const [gid, token, base] = await this.splitId(id);
    // 仅请求一次画廊详情 HTML，直接解析完整元数据、标签和首批缩略图，不再触发 gdata API。
    const state = await this.galleryPage(gid, token, 0, base);
    let meta = state.doc ? this.parseGalleryDetail(state.doc, gid, token) : null;
    if (!meta) {
      const metas = await this.gdata([[gid, token]], base);
      meta = metas[0];
    }
    if (!meta) throw Park.error('NOT_FOUND', '画廊不存在或已被删除');
    const item = this.toItem(meta, base);
    const groups = this.tagGroups(meta.tags);
    const known = new Set(this.NAMESPACES.map(([ns]) => ns));
    const tags = this.NAMESPACES.filter(([ns]) => groups[ns])
      .concat(Object.keys(groups).filter((ns) => !known.has(ns)).map((ns) => [ns, ns]))
      .map(([ns, label]) => ({
        namespace: ns,
        label,
        tags: groups[ns].map((name) => {
          const keyword = `${ns}:"${name}$"`;
          const searchTerm = /^[a-z]+$/.test(ns) && !/["\\$*%]/.test(name) ? keyword : undefined;
          return { name, keyword, searchTerm };
        }),
      }));
    const thumbs = [];
    for (let i = 0; i < state.perPage && i < item.pages; i++) thumbs.push(state.thumbs.get(i) || null);
    return Object.assign(item, {
      // A public fallback must not change the history, favorite or download key.
      id: String(id),
      url: `${base}/g/${gid}/${token}/`,
      authors: (groups.artist || []).concat(groups.group || []),
      uploader: Park.html.unescape(meta.uploader || ''),
      size: meta.size || (meta.filesize ? `${(meta.filesize / 1048576).toFixed(1)} MB` : ''),
      expunged: !!meta.expunged,
      tagSearchMaxTerms: 5, tagSearchMaxLength: 200,
      tags,
      chapters: null,
      thumbnails: thumbs.filter(Boolean),
      thumbnailsTotal: item.pages,
    });
  },

  /** Thumbnails for the preview grid, one gallery thumbnail page at a time. */
  async thumbnails(id, page) {
    const [gid, token, base] = await this.splitId(id);
    const first = await this.galleryPage(gid, token, 0, base);
    const p = Math.max(0, Number(page) || 0);
    const state = p === 0 ? first : await this.galleryPage(gid, token, p, base);
    const start = p * state.perPage;
    const list = [];
    for (let i = start; i < start + state.perPage; i++) {
      if (state.thumbs.has(i)) list.push(Object.assign({ index: i }, state.thumbs.get(i)));
    }
    return { thumbnails: list, page: p, hasNext: p + 1 < state.thumbPages };
  },

  async chapter(id) {
    const [gid, token, base] = await this.splitId(id);
    const state = await this.galleryPage(gid, token, 0, base);
    // 下载只需要画廊页数，不再依赖额外的元数据 API；恢复时同样复用缩略图状态。
    const lengthRow = [...state.doc.querySelectorAll('#gdd tr')].find(row =>
      /^Length:\s*$/.test(row.querySelector('.gdt1')?.textContent.trim() || ''));
    if (!lengthRow) throw Park.error('PARSE', '媒体数据无效');
    const count = Number((lengthRow?.querySelector('.gdt2')?.textContent || '').replace(/,/g, '').match(/(\d+)\s+pages?\b/)?.[1]);
    if (!count) throw Park.error('NOT_FOUND', '画廊没有图片');
    // Images are resolved lazily one page at a time by resolveImage.
    return { pages: Array.from({ length: count }, (_, i) => ({ token: String(i) })) };
  },

  async pageLink(gid, token, index, base) {
    const { key, state } = this.hydrateGalleryState(gid, token, base);
    if (state.links.has(index)) return state.links.get(index);
    const first = state.perPage > 0 ? state : await this.galleryPage(gid, token, 0, base);
    if (first.links.has(index)) return first.links.get(index);
    // 需要翻到后续缩略图页时，若已登录且支持 MPV，优先单次请求拿全本所有 pToken。
    if (index >= (first.perPage || 20)) {
      await this.tryLoadMpv(gid, token, base, first, key);
      if (first.links.has(index)) return first.links.get(index);
    }
    await this.galleryPage(gid, token, Math.floor(index / (first.perPage || 20)), base);
    const link = first.links.get(index);
    if (!link) throw Park.error('NOT_FOUND', '找不到第 {value0} 页', { params: {value0: index + 1} });
    return link;
  },

  parseSinglePage(html) {
    const imgTag = /<img\b[^>]*\bid="img"[^>]*>/i.exec(html)?.[0] || '';
    const src = /\bsrc="([^"]+)"/i.exec(imgTag);
    const style = /\bstyle="([^"]+)"/i.exec(imgTag)?.[1] || '';
    const width = /\bwidth:\s*(\d+)px/i.exec(style);
    const height = /\bheight:\s*(\d+)px/i.exec(style);
    const nl = /nl\('([^']+)'\)/.exec(html);
    const showkey = /showkey\s*=\s*"([^"]+)"/.exec(html);
    return {
      url: src ? Park.html.unescape(src[1]) : '',
      width: width ? Number(width[1]) : null,
      height: height ? Number(height[1]) : null,
      nl: nl ? nl[1] : null,
      showkey: showkey ? showkey[1] : null,
    };
  },

  async resolveImage(req) {
    this.ensureNotCoolingDown(true);
    const [gid, token, base] = await this.splitId(req.id);
    const index = Number(req.token !== undefined ? req.token : req.index);
    const link = await this.pageLink(gid, token, index, base);
    const galleryKey = `${base}/${gid}/${token}`, nlKey = `${galleryKey}-${index}`;
    const pageHeaders = { Referer: `${base}/g/${gid}/${token}/` };
    let result;
    // 首批并发页共享一次 showkey 初始化，后续直接使用受控限流的 showpage API。
    if (!this.showkeys.has(galleryKey) && !(req.retry > 0)) {
      if (!this.showkeyRequests.has(galleryKey)) {
        this.showkeyRequests.set(galleryKey, (async () => {
          const parsed = this.parseSinglePage(await this.page(link, null, pageHeaders));
          if (parsed.showkey) this.showkeys.set(galleryKey, parsed.showkey);
          return { index, parsed };
        })().finally(() => this.showkeyRequests.delete(galleryKey)));
      }
      const initial = await this.showkeyRequests.get(galleryKey);
      if (initial.index === index) result = initial.parsed;
    }
    const showkey = this.showkeys.get(galleryKey);
    const nextNl = this.nls.get(nlKey);
    const tried = this.triedNls.get(nlKey) || [];
    if (req.retry > 0 && nextNl && !tried.includes(nextNl)) {
      this.triedNls.set(nlKey, [...tried, nextNl]);
      result = this.parseSinglePage(await this.page(link, { nl: nextNl }, { Referer: link }));
    } else if (!result && showkey) {
      this.ensureNotCoolingDown(true);
      await this.waitApi();
      const imgkey = /\/s\/([0-9a-f]{10})\//.exec(link)[1];
      const previous = index > 0 ? await this.pageLink(gid, token, index - 1, base) : link;
      const res = await this.http.post(this.apiUrl(base), {
        readOnly: true,
        json: { method: 'showpage', gid, page: index + 1, imgkey, showkey },
        headers: { Origin: base, Referer: previous },
      });
      this.checkResponse(res);
      let data;
      try {
        data = res.json();
      } catch (error) {
        if (error.code !== 'PARSE') throw error;
      }
      if (data && typeof data === 'object' && !data.error) {
        const parsed = this.parseSinglePage(`${data.i3 || ''}${data.i6 || ''}`);
        if (parsed.url) result = Object.assign(parsed, { width: Number(data.x) || null, height: Number(data.y) || null });
      }
      if (!result) {
        // showkey 随会话失效；重新读取原图片页并更新 key，避免继续下载反复复用旧 key。
        this.showkeys.delete(galleryKey);
        result = this.parseSinglePage(await this.page(link, null, pageHeaders));
      }
    } else if (!result) {
      result = this.parseSinglePage(await this.page(link, null, pageHeaders));
    }
    if (result.showkey) this.showkeys.set(galleryKey, result.showkey);
    if (result.nl) this.nls.set(nlKey, result.nl);
    if (!result.url) throw Park.error('PARSE', '第 {value0} 页没有图片', { params: {value0: index + 1} });
    if (/\/509s?\.gif$/.test(result.url)) {
      this.tripCooldown('quota');
      throw Park.error('LIMIT', 'E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额');
    }
    return {
      url: result.url,
      width: result.width,
      height: result.height,
      headers: { Referer: link },
      cacheKey: `eh-${gid}-${index}`,
    };
  },
});

})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {"dimensions":[{"key":"search","label":"搜索关键词","hint":"输入作品、作者或话题关键词"},{"key":"filter","label":"标签或作者筛选","hint":"从详情页标签菜单添加"}]});
