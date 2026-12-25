(function(){
 'use strict';
 const ROOT='https://fanbox.cc/',HOME='https://www.fanbox.cc',BASE='https://api.fanbox.cc';
 const LOGIN='请登录 pixivFANBOX；Cookie 可能已过期，请重新登录';
 const VALID_SESSION=/^\d+_[A-Za-z0-9_-]{8,}$/;
 function normalize(input){let s=String(input||'').trim();if(/^https?:\/\//i.test(s)){const u=new URL(s);if(u.protocol!=='https:'||u.username||u.password)throw Park.error('CONFIG','订阅目标无效');if(u.hostname.endsWith('.fanbox.cc')&&!['www.fanbox.cc','api.fanbox.cc'].includes(u.hostname)&&u.pathname==='/')s=u.hostname.slice(0,-10);else if(u.hostname==='www.fanbox.cc'&&/^\/@[a-zA-Z0-9_-]+\/?$/.test(u.pathname))s=u.pathname.replace(/^\/@|\/$/g,'');else throw Park.error('CONFIG','订阅目标无效');}s=s.replace(/^@/,'');if(!/^[a-zA-Z0-9_-]{1,64}$/.test(s))throw Park.error('CONFIG','订阅目标无效');return {id:s,label:s};}
 async function readCookies(source){
  const merged={};
  let session='',apiHasSession=false;
  for(const u of [BASE+'/',ROOT,HOME+'/']){
   try{
    const c=await source.cookies.get(u);
    if(c&&typeof c==='object'){
     for(const [k,v] of Object.entries(c)){
      const s=String(v||'').trim();
      if(!s)continue;
      if(!(k in merged))merged[k]=s;
      if(k==='FANBOXSESSID'&&VALID_SESSION.test(s)){
       if(!session)session=s;
       if(u===BASE+'/')apiHasSession=true;
      }
     }
    }
   }catch(_){}
  }
  return {session,apiHasSession,merged};
 }
 async function sessionCookie(source){return (await readCookies(source)).session;}
 let preferBrowser=false,browserUnsupported=false;
 async function api(source,url,params,requireAuth=false){
  const baseHeaders={Origin:HOME,Referer:HOME+'/',Accept:'application/json, text/plain, */*'};
  const headers={...baseHeaders};
  const {session,apiHasSession,merged}=await readCookies(source);
  if(!session&&requireAuth)throw Park.error('LOGIN_REQUIRED',LOGIN);
  // 仅当 api.fanbox.cc 对应 Cookie Jar 缺失 FANBOXSESSID 时手动拼合完整 Cookie，
  // 避免覆写 Cookie 头导致 park-net 丢弃 cf_clearance 等同域防护 Cookie；
  // 同时补写到根域，确保浏览器回退会话也能携带 FANBOXSESSID。
  if(session&&!apiHasSession){
   try{await source.cookies.set(ROOT,{FANBOXSESSID:session});}catch(_){}
   merged.FANBOXSESSID=session;
   headers.Cookie=Object.entries(merged).map(([k,v])=>k+'='+v).join('; ');
  }
  const runNative=()=>source.http.get(url,{params,headers,mode:'native'});
  const runBrowser=()=>source.http.get(url,{params,headers:baseHeaders,origin:HOME+'/',mode:'browser'});
  // 已登录时优先走真实浏览器会话：Cloudflare WAF 会拦截带 FANBOXSESSID 的原生请求
  // 并在 403/列表响应里回写低信任 __cf_bm，导致紧随其后的浏览器请求也被同一 Cookie 牵连拦截。
  const useBrowserFirst=(Boolean(session)||preferBrowser)&&!browserUnsupported;
  const requestOnce=async()=>{
   if(useBrowserFirst){
    try{
     const br=await runBrowser();
     if(br.status!==403)preferBrowser=true;
     return br;
    }catch(err){
     if(err?.code==='UNSUPPORTED'){
      browserUnsupported=true;
      preferBrowser=false;
      return await runNative();
     }
     if(err?.code==='NETWORK'){
      throw Park.error('CONFIRM_REQUIRED','站点验证暂未完成',{url:HOME+'/',status:403});
     }
     throw err;
    }
   }
   let r=null,nativeErr=null;
   try{
    r=await runNative();
   }catch(err){
    if(err?.code==='CLOUDFLARE'||err?.code==='CONNECTION'){
     nativeErr=err;
    }else{
     throw err;
    }
   }
   if(nativeErr||r.status===403||r.status===429){
    if(!browserUnsupported){
     try{
      const br=await runBrowser();
      if(br.status!==403)preferBrowser=true;
      return br;
     }catch(brErr){
      if(brErr?.code==='UNSUPPORTED'){
       browserUnsupported=true;
       if(nativeErr)throw nativeErr;
       return r;
      }
      if(brErr?.code==='NETWORK'&&(nativeErr||r?.status===403)){
       throw Park.error('CONFIRM_REQUIRED','站点验证暂未完成',{url:HOME+'/',status:403});
      }
      throw brErr;
     }
    }
    if(nativeErr)throw nativeErr;
   }
   return r;
  };
  let r=await requestOnce();
  if(r.status===429||(r.status>=500&&r.status<600)){
   await new Promise(resolve=>setTimeout(resolve,600));
   r=await requestOnce();
  }
  if(r.status===401||(requireAuth&&r.status===400)||(r.status===400&&!session))throw Park.error('LOGIN_REQUIRED',LOGIN);
  if(r.status===403){
   let detail='';
   try{detail=String(r.json()?.error||'').trim();}catch(_){}
   if(requireAuth&&detail)throw Park.error('LOGIN_REQUIRED',LOGIN);
   // api.fanbox.cc 对未赞助付费帖返回 HTTP 200 + isRestricted:true；
   // HTTP 403 通常为 Cloudflare/风控拦截，引导站点验证以刷新浏览器会话。
   throw Park.error('CONFIRM_REQUIRED','站点验证暂未完成',{url:HOME+'/',status:403});
  }
  if(r.status===429)throw Park.error('RATE_LIMITED','请求过于频繁，请稍后重试',{status:429});
  if(r.status===404)throw Park.error('NOT_FOUND','内容不存在或已被移除',{status:404});
  if(r.status>=500)throw Park.error('HTTP','pixivFANBOX 服务暂时不可用（HTTP '+r.status+'）',{status:r.status});
  if(!r.ok){
   let detail='';
   try{detail=String(r.json()?.error||'').trim();}catch(_){}
   throw Park.error('HTTP',detail?`pixivFANBOX 请求失败（HTTP ${r.status}: ${detail}）`:`pixivFANBOX 请求失败（HTTP ${r.status}）`,{status:r.status});
  }
  return r.json().body;
 }
 async function postInfo(source,id){const b=await api(source,BASE+'/post.info',{postId:id});const p=b?.post||(b?.id?b:null);if(!p||String(p.id)!==String(id))throw Park.error('PARSE','站点接口已变化，请稍后重试');return p;}
 const IMG_EXT=/^(jpe?g|png|webp|gif|avif|bmp)$/i;
 function formatSize(bytes){const n=Number(bytes);if(!Number.isFinite(n)||n<=0)return '';if(n>=1048576)return (n/1048576).toFixed(1)+' MB';if(n>=1024)return Math.round(n/1024)+' KB';return n+' B';}
 function buildPost(p,creatorId,summary){
  const id=String(p.id||summary?.id||'');
  const cid=String(p.creatorId||creatorId||'').trim();
  const hasBody=p.body!=null&&(typeof p.body==='string'?p.body.trim().length>0:typeof p.body==='object');
  const locked=p.isRestricted===true||(!hasBody&&Number(p.feeRequired)>0);
  const coverUrl=String(p.coverImageUrl||p.cover?.url||summary?.coverUrl||'').trim();
  const media=[],textParts=[],attachments=[];
  const seenUrl=new Set(),seenFileUrl=new Set(),seenEmbed=new Set();
  const addImage=(img,mid)=>{
   const url=String(img?.originalUrl||img?.url||'').trim();
   if(!url||seenUrl.has(url))return;
   seenUrl.add(url);
   const preview=String(img?.thumbnailUrl||url).trim();
   media.push({id:String(mid),type:'image',url,preview});
  };
  const addFile=(file,fid)=>{
   if(!file)return;
   const url=String(file.url||'').trim();
   const ext=String(file.extension||'').replace(/^\./,'');
   const name=String(file.name||file.id||'file')+(ext?'.'+ext:'');
   if(url&&IMG_EXT.test(ext)){addImage({originalUrl:url,thumbnailUrl:url},fid);return;}
   const dedupeKey=url||name;
   if(seenFileUrl.has(dedupeKey))return;
   seenFileUrl.add(dedupeKey);
   const size=formatSize(file.size);
   attachments.push(url?`[附件] ${name}${size?' ('+size+')':''}\n${url}`:`[附件] ${name}${size?' ('+size+')':''}`);
  };
  const addEmbed=(emb)=>{
   if(!emb)return;
   const u=String(emb.url||emb.contentId||'').trim();
   if(!u||seenEmbed.has(u))return;
   seenEmbed.add(u);
   const label=emb.serviceProvider&&emb.contentId&&!emb.url?`${emb.serviceProvider}: ${emb.contentId}`:u;
   textParts.push(label);
  };
  if(!locked&&hasBody){
   if(typeof p.body==='string'){
    textParts.push(p.body);
   }else{
    const usedImg=new Set(),usedFile=new Set(),usedUrlEmbed=new Set(),usedEmbed=new Set();
    const blocks=Array.isArray(p.body.blocks)?p.body.blocks:[];
    for(let i=0;i<blocks.length;i++){
     const block=blocks[i];
     if(!block)continue;
     if(block.type==='image'){
      if(block.imageId)usedImg.add(String(block.imageId));
      addImage(p.body.imageMap?.[block.imageId]||block.image||block,'b'+i);
     }else if(block.type==='file'){
      if(block.fileId)usedFile.add(String(block.fileId));
      addFile(p.body.fileMap?.[block.fileId]||block.file||block,'bf'+i);
     }else if(block.type==='url_embed'){
      if(block.urlEmbedId)usedUrlEmbed.add(String(block.urlEmbedId));
      addEmbed(p.body.urlEmbedMap?.[block.urlEmbedId]||block);
     }else if(block.type==='embed'){
      if(block.embedId)usedEmbed.add(String(block.embedId));
      addEmbed(p.body.embedMap?.[block.embedId]||block);
     }else if(block.text){
      let line=String(block.text);
      const links=Array.isArray(block.links)?block.links.filter(lk=>lk&&typeof lk.url==='string'&&lk.url.trim()):[];
      if(links.length){
       const ranged=links
        .filter(lk=>Number.isInteger(lk.offset)&&Number.isInteger(lk.length)&&lk.offset>=0&&lk.length>0&&lk.offset+lk.length<=line.length)
        .sort((a,b)=>a.offset-b.offset);
       if(ranged.length){
        let rebuilt='',pos=0;
        for(const lk of ranged){
         if(lk.offset<pos)continue;
         const target=lk.url.trim();
         const label=line.slice(lk.offset,lk.offset+lk.length);
         rebuilt+=line.slice(pos,lk.offset);
         if(/^https?:\/\//i.test(label.trim())){
          rebuilt+=target;
         }else if(label.includes(target)){
          rebuilt+=label;
         }else{
          rebuilt+=label+' ('+target+')';
         }
         seenEmbed.add(target);
         pos=lk.offset+lk.length;
        }
        rebuilt+=line.slice(pos);
        line=rebuilt;
       }
       textParts.push(line);
       for(const lk of links){
        const target=lk.url.trim();
        if(target&&!line.includes(target))addEmbed({url:target});
       }
      }else{
       textParts.push(line);
      }
     }
    }
    if(Array.isArray(p.body.images))for(let i=0;i<p.body.images.length;i++)addImage(p.body.images[i],'i'+i);
    for(const [k,img] of Object.entries(p.body.imageMap||{}))if(!usedImg.has(String(k)))addImage(img,'im_'+k);
    if(Array.isArray(p.body.files))for(let i=0;i<p.body.files.length;i++)addFile(p.body.files[i],'f'+i);
    for(const [k,file] of Object.entries(p.body.fileMap||{}))if(!usedFile.has(String(k)))addFile(file,'fm_'+k);
    for(const [k,emb] of Object.entries(p.body.urlEmbedMap||{}))if(!usedUrlEmbed.has(String(k)))addEmbed(emb);
    for(const [k,emb] of Object.entries(p.body.embedMap||{}))if(!usedEmbed.has(String(k)))addEmbed(emb);
    if(typeof p.body.text==='string'&&p.body.text.trim()){
     const bodyText=p.body.text.trim();
     if(!textParts.includes(bodyText))textParts.push(bodyText);
    }
    if(p.body.video?.serviceProvider&&p.body.video?.videoId)addEmbed({serviceProvider:p.body.video.serviceProvider,contentId:p.body.video.videoId});
   }
   if(attachments.length)textParts.push(attachments.join('\n'));
   if(!media.length&&coverUrl)media.push({id:'cover',type:'image',url:coverUrl,preview:coverUrl});
  }else if(coverUrl){
   media.push({id:'cover',type:'image',url:coverUrl,preview:coverUrl,previewOnly:locked});
  }
  const text=textParts.join('\n').trim()||String(p.excerpt||summary?.text||'').trim();
  const first=media[0];
  return {
   id,
   presentation:'post',
   title:String(p.title||summary?.title||''),
   text,
   description:text,
   subtitle:text,
   author:String(p.user?.name||cid||''),
   date:String(p.publishedDatetime||summary?.date||''),
   url:cid?`https://${cid}.fanbox.cc/posts/${id}`:`https://www.fanbox.cc/posts/${id}`,
   locked,
   cover:first?.preview||coverUrl||'',
   mediaKind:media.length?'comic':'article',
   pages:media.filter(m=>m.type==='image').length,
   chapters:[],
   commentsAvailable:!locked,
   media,
  };
 }
 Park.register({
  previewContent: true,
 i18n:{
  "zh-Hant":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"創作者目錄訂閱，支援公開預覽與登入後查看已支持內容","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"支援公開目錄與封面預覽；登入 pixivFANBOX 後可讀取已支持創作者的正文與原圖。","pixivFANBOX 账号":"pixivFANBOX 帳號","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"登入後可查看已支持與關注創作者的正文與原圖；Cookie 僅儲存在本機。","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"貼上 pixivFANBOX 的 FANBOXSESSID 值","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"請登入 pixivFANBOX；Cookie 可能已過期，請重新登入","pixivFANBOX Cookie 格式无效":"pixivFANBOX Cookie 格式無效","pixivFANBOX 请求失败，请检查网络后重试":"pixivFANBOX 請求失敗，請檢查網路後重試"},
  "ja":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"クリエイター購読。公開プレビューおよびログイン後の支援コンテンツ閲覧に対応","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"公開一覧と表紙プレビューに対応。ログインすると支援中クリエイターの本文・原寸画像も閲覧できます。","pixivFANBOX 账号":"pixivFANBOX アカウント","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"ログインすると支援中・フォロー中クリエイターの投稿本文と原寸画像を閲覧できます。Cookie は端末のみに保存されます。","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"pixivFANBOX の FANBOXSESSID の値を貼り付け","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"pixivFANBOX にログインしてください。Cookie の期限が切れた可能性があります","pixivFANBOX Cookie 格式无效":"pixivFANBOX Cookie の形式が無効です","pixivFANBOX 请求失败，请检查网络后重试":"pixivFANBOX へのリクエストに失敗しました。ネットワークを確認して再試行してください"},
  "ko":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"크리에이터 구독, 공개 미리보기 및 로그인 후 후원 콘텐츠 열람 지원","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"공개 목록과 표지 미리보기를 지원하며, 로그인하면 후원 중인 크리에이터의 본문과 원본 이미지를 볼 수 있습니다.","pixivFANBOX 账号":"pixivFANBOX 계정","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"로그인하면 후원 및 팔로우 중인 크리에이터의 본문과 원본 이미지를 볼 수 있습니다. Cookie는 이 기기에만 저장됩니다.","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"pixivFANBOX의 FANBOXSESSID 값을 붙여넣으세요","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"pixivFANBOX에 로그인하세요. Cookie가 만료되었을 수 있습니다","pixivFANBOX Cookie 格式无效":"pixivFANBOX Cookie 형식이 올바르지 않습니다","pixivFANBOX 请求失败，请检查网络后重试":"pixivFANBOX 요청에 실패했습니다. 네트워크를 확인한 후 다시 시도하세요"},
  "en":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"Creator subscriptions with public previews and signed-in supporter posts","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"Public listings and cover previews supported; sign in to read supporter posts and original images.","pixivFANBOX 账号":"pixivFANBOX account","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"Sign in to read posts and original images from creators you support or follow. Cookies stay on this device.","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"Paste the pixivFANBOX FANBOXSESSID value","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"Sign in to pixivFANBOX. Your cookie may have expired","pixivFANBOX Cookie 格式无效":"Invalid pixivFANBOX cookie format","pixivFANBOX 请求失败，请检查网络后重试":"pixivFANBOX request failed. Check your network and try again"},
  "es":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"Suscripciones de creadores con vistas previas públicas y contenido para seguidores tras iniciar sesión","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"Compatible con listados y portadas públicos; inicia sesión para ver publicaciones e imágenes originales de creadores apoyados.","pixivFANBOX 账号":"Cuenta de pixivFANBOX","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"Inicia sesión para ver publicaciones e imágenes originales de los creadores que apoyas. Las cookies se guardan solo en este dispositivo.","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"Pega el valor FANBOXSESSID de pixivFANBOX","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"Inicia sesión en pixivFANBOX. La cookie puede haber caducado","pixivFANBOX Cookie 格式无效":"Formato de cookie de pixivFANBOX no válido","pixivFANBOX 请求失败，请检查网络后重试":"La solicitud a pixivFANBOX falló. Comprueba la red e inténtalo de nuevo"},
  "ru":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"Подписки на авторов: публичные превью и материалы для спонсоров после входа","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"Доступны публичные каталоги и обложки; войдите, чтобы читать посты и оригиналы поддерживаемых авторов.","pixivFANBOX 账号":"Аккаунт pixivFANBOX","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"Войдите для просмотра постов и оригинальных изображений поддерживаемых авторов. Cookie хранятся только на устройстве.","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"Вставьте значение FANBOXSESSID pixivFANBOX","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"Войдите в pixivFANBOX. Возможно, срок действия Cookie истёк","pixivFANBOX Cookie 格式无效":"Некорректный формат Cookie pixivFANBOX","pixivFANBOX 请求失败，请检查网络后重试":"Запрос pixivFANBOX не удался. Проверьте сеть и повторите"},
  "ar":{"创作者目录订阅，支持公开预览与登录后查看已支持内容":"اشتراكات المبدعين مع معاينات عامة ومحتوى الداعمين بعد تسجيل الدخول","支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。":"يدعم القوائم والمعاينات العامة؛ سجّل الدخول لقراءة منشورات وصور المبدعين الذين تدعمهم.","pixivFANBOX 账号":"حساب pixivFANBOX","登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。":"سجّل الدخول لعرض منشورات وصور المبدعين الذين تدعمهم أو تتابعهم. تُحفظ ملفات Cookie على الجهاز فقط.","粘贴 pixivFANBOX 的 FANBOXSESSID 值":"الصق قيمة FANBOXSESSID من pixivFANBOX","请登录 pixivFANBOX；Cookie 可能已过期，请重新登录":"سجّل الدخول إلى pixivFANBOX. قد تكون صلاحية Cookie قد انتهت","pixivFANBOX Cookie 格式无效":"تنسيق Cookie الخاص بـ pixivFANBOX غير صالح","pixivFANBOX 请求失败，请检查网络后重试":"فشل طلب pixivFANBOX. تحقّق من الشبكة وحاول مجدداً"}
 },
 key:'fanbox',name:'pixivFANBOX',version:'0.0.18',minAppVersion:'0.13.6',type:'comic',category:'other',homepage:HOME,domains:['fanbox.cc','pixiv.pximg.net'],imageHeaders:{Referer:HOME+'/'},imageNetwork:{mode:'browser',origin:'https://downloads.fanbox.cc/',domains:['downloads.fanbox.cc']},network:{vpnHint:true},description:'创作者目录订阅，支持公开预览与登录后查看已支持内容',idExample:'rosuuri',
 account:{
  type:'cookies',title:'pixivFANBOX 账号',required:false,
  hint:'登录后可查看已支持与关注创作者的正文与原图；Cookie 仅保存在本机。',
  loginUrl:HOME+'/login',
  loginDomains:['accounts.pixiv.net','pixiv.net','accounts.google.com','appleid.apple.com','account.apple.com','facebook.com','api.weibo.com','passport.weibo.com','passport.weibo.cn','login.sina.com.cn','x.com'],
  cookieUrl:ROOT,requiredCookies:['FANBOXSESSID'],
  fields:[{key:'FANBOXSESSID',label:'FANBOXSESSID',secret:true,hint:'粘贴 pixivFANBOX 的 FANBOXSESSID 值'}],
  async login(values){
   const session=String(values.FANBOXSESSID||'').trim();
   if(!session)throw Park.error('LOGIN_REQUIRED',LOGIN);
   if(!VALID_SESSION.test(session))throw Park.error('CONFIG','pixivFANBOX Cookie 格式无效');
   const r=await this.http.get(BASE+'/creator.listFollowing',{headers:{Origin:HOME,Referer:HOME+'/',Accept:'application/json, text/plain, */*',Cookie:'FANBOXSESSID='+session}});
   if([400,401,403].includes(r.status))throw Park.error('LOGIN_REQUIRED',LOGIN);
   if(!r.ok)throw Park.error('HTTP','pixivFANBOX 请求失败，请检查网络后重试',{status:r.status});
   const userId=session.split('_')[0];
   await this.cookies.set(ROOT,{FANBOXSESSID:session});
   this.store.set('account',{id:userId,name:'Pixiv '+userId});
   await this.store.flush();
   return {name:'Pixiv '+userId};
  },
  async logout(){
   for(const u of [ROOT,HOME+'/',BASE+'/'])try{await this.cookies.clear(u);}catch(_){}
   this.store.set('account',null);
   await this.store.flush();
  },
  async status(){
   const session=await sessionCookie(this);
   if(!session)return {loggedIn:false,configured:false,name:''};
   const account=this.store.get('account')||{};
   try{
    await api(this,BASE+'/creator.listFollowing',undefined,true);
   }catch(err){
    if(err?.code==='LOGIN_REQUIRED')return {loggedIn:false,configured:true,name:account.name||''};
    throw err;
   }
   try{const apiCookies=await this.cookies.get(BASE+'/');if(apiCookies?.FANBOXSESSID!==session)await this.cookies.set(ROOT,{FANBOXSESSID:session});}catch(_){}
   const userId=session.split('_')[0];
   return {loggedIn:true,configured:true,name:account.name||('Pixiv '+userId)};
  }
 },
 async detail(value){
  const id=String(value||'').trim();
  if(!/^[1-9]\d{0,19}$/.test(id))throw Park.error('CONFIG','作品编号无效');
  const p=await postInfo(this,id);
  return buildPost(p,p.creatorId);
 },
 async comments(value,req={}) {
  const id=String(value||''),page=Math.max(1,Math.floor(Number(req.page)||1));
  if(!/^[1-9]\d{0,19}$/.test(id))throw Park.error('CONFIG','作品编号无效');
  if(req.parentId)return {items:[],page,hasNext:false};
  const post=await postInfo(this,id);
  if(post.isRestricted)throw Park.error('BLOCKED','访问受限，请在原站检查权限');
  const cursorUrl=(value)=>{
   let u;try{u=new URL(value);}catch(_){throw Park.error('CONFIG','分页参数无效');}
   return u;
  };
  if(page>1&&!req.cursor)throw Park.error('CONFIG','分页参数无效');
  const current=req.cursor?cursorUrl(String(req.cursor)):null;
  const data=await api(this,current?.href||BASE+'/post.getComments',current?undefined:{postId:id,limit:10,offset:0});
  if(data?.viewMode==='PLEDGE_INSUFFICIENT')throw Park.error('BLOCKED','访问受限，请在原站检查权限');
  const list=data?.commentList;
  if(!list&&['COMMENTING_RESTRICTED','OWNER'].includes(data?.viewMode))throw Park.error('BLOCKED','访问受限，请在原站检查权限');
  if(!list||!Array.isArray(list.items))throw Park.error('PARSE','评论数据无效');
  const seen=new Set();
  const parseComment=(row,root)=>{
   const cid=String(row?.id||''),parent=String(row?.parentCommentId||'0'),rootId=String(row?.rootCommentId||'0');
   if(!/^[1-9]\d*$/.test(cid)||typeof row.body!=='string'||(root?rootId!==root:rootId!=='0'||parent!=='0'))throw Park.error('PARSE','评论数据无效');
   if(seen.has(cid))return null;
   seen.add(cid);
   const body=Park.comments.text(row.body),replies=[];
   if(!root){
    if(!Array.isArray(row.replies))throw Park.error('PARSE','评论数据无效');
    const nested=row.replies.map(r=>parseComment(r,cid)).filter(Boolean),byId=new Map(nested.map(r=>[r.id,r]));
    for(const reply of nested){
     const visited=new Set([reply.id]);let parent=reply.parentId;
     while(parent!==cid){if(visited.has(parent)||!byId.has(parent))throw Park.error('PARSE','评论数据无效');visited.add(parent);parent=byId.get(parent).parentId;}
     if(reply.parentId===cid)replies.push(reply);else byId.get(reply.parentId).replies.push(reply);
    }
    for(const reply of nested)reply.replyCount=reply.replies.length;
   }
   if(!body.length)return null;
   return {id:cid,parentId:root?parent:undefined,author:{name:String(row.user?.name||''),avatar:Park.comments.url(row.user?.iconUrl,HOME)||undefined},
    body,date:String(row.createdDatetime||''),likes:Math.max(0,Number(row.likeCount)||0),replies,replyCount:replies.length};
  };
  const items=list.items.map(row=>parseComment(row)).filter(Boolean);
  let cursor=null;
  if(list.nextUrl){
   const next=cursorUrl(String(list.nextUrl));
   if(Number(next.searchParams.get('offset'))<=Number(current?.searchParams.get('offset')||0))throw Park.error('PARSE','评论数据无效');
   cursor=next.href;
  }
  return {items,page,cursor,hasNext:!!cursor};
 },
 subscription:{hint:'支持公开目录与封面预览；登录 pixivFANBOX 后可读取已支持创作者的正文与原图。',normalize,
  async resolve(input){return normalize(input);},
  async targets(){
   const session=await sessionCookie(this);
   if(!session)throw Park.error('LOGIN_REQUIRED',LOGIN);
   const [supRes,folRes]=await Promise.allSettled([
    api(this,BASE+'/plan.listSupporting',undefined,true),
    api(this,BASE+'/creator.listFollowing',undefined,true),
   ]);
   if(supRes.status==='rejected'&&folRes.status==='rejected')throw supRes.reason;
   const byId=new Map(),targets=[];
   const push=(raw)=>{
    const list=Array.isArray(raw)?raw:(Array.isArray(raw?.plans)?raw.plans:(Array.isArray(raw?.supportingPlans)?raw.supportingPlans:(Array.isArray(raw?.creators)?raw.creators:(Array.isArray(raw?.items)?raw.items:[]))));
    for(const row of list){
     const cid=String(row?.creatorId||row?.plan?.creatorId||row?.creator?.creatorId||'').trim();
     if(!cid)continue;
     const name=String(row?.user?.name||row?.creator?.name||row?.creator?.user?.name||row?.plan?.user?.name||'').trim();
     const existing=byId.get(cid);
     if(existing){
      if(name&&existing.label===cid)existing.label=name+' (@'+cid+')';
      continue;
     }
     const entry={id:cid,label:name?name+' (@'+cid+')':cid,kind:'creator'};
     byId.set(cid,entry);
     targets.push(entry);
    }
   };
   if(supRes.status==='fulfilled')push(supRes.value);
   if(folRes.status==='fulfilled')push(folRes.value);
   return {targets,hasNext:false,queryApplied:false};
  },
  async posts(input,options){
   const t=normalize(input);
   const d=await api(this,BASE+'/post.paginateCreator',{creatorId:t.id});
   const urls=Array.isArray(d)?d:(Array.isArray(d?.pageUrls)?d.pageUrls:[]);
   const index=Number(options?.cursor||0);
   if(!Number.isInteger(index)||index<0||index>100000)throw Park.error('CONFIG','分页参数无效');
   if(index>=urls.length)return {items:[],hasNext:false};
   const u=new URL(urls[index]);
   if(u.origin!==BASE||u.pathname!=='/post.listCreator'||String(u.searchParams.get('creatorId')||'').toLowerCase()!==t.id.toLowerCase())throw Park.error('PARSE','站点接口已变化，请稍后重试');
   const page=await api(this,u.href);
   const rows=Array.isArray(page)?page:(Array.isArray(page?.posts)?page.posts:[]);
   const items=await Park.utils.mapLimit(rows,2,async p=>{
    const coverUrl=String(p.cover?.url||p.coverImageUrl||'').trim();
    const summary={
     id:String(p.id),
     presentation:'post',
     title:String(p.title||''),
     text:String(p.excerpt||''),
     author:String(p.user?.name||t.id),
     date:String(p.publishedDatetime||''),
     url:`https://${t.id}.fanbox.cc/posts/${p.id}`,
     locked:p.isRestricted===true,
     coverUrl,
     media:coverUrl?[{id:'cover',type:'image',url:coverUrl,preview:coverUrl,previewOnly:true}]:[],
    };
    if(summary.locked)return summary;
    try{
     const full=await postInfo(this,summary.id);
     return buildPost(full,t.id,summary);
    }catch(_){
     return {...summary,partial:true};
    }
   });
   return {items,cursor:String(index+1),hasNext:index+1<urls.length};
  },
  async media(scope,options={}){
   const target=normalize(scope.target);
   return this.subscription.posts.call(this,target.id,options);
  }
 }
 });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {"dimensions":[{"key":"posts","label":"频道或博主","hint":"用户名、频道名或主页链接"}]});
