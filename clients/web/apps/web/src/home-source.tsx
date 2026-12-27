// 按可见性和站点配置加载发现页分区，分页与验证后的重试复用当前站点会话。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { contrastInkForHex } from '@hentai-park/design-system';
import { sourceProtocol } from '@hentai-park/domain-model';
import { ApiError, type ApiWork, type Source, type DiscoveryShelf } from './api.js';
import { Arrow, ContentShelf, computeBatchAspect, shelfAspectClass, shelfAspectStyle } from './browse-ui.js';
import { errorMessage } from './page-ui.js';
import { t, pluginText } from './i18n.js';

import {usePreferences} from './preferences.js';
import { browseSession } from './browse-session-cache.js';
import { navigateClick } from './app/app-context.js';
// 在受阻站点的原列表位置验证并重读失败的分页。
import { ReadVerification } from './source-login-controls.js';

const FALLBACK_AVATAR_PALETTE = [
  '#30302e', // Charcoal Ink
  '#9c5138', // Terracotta
  '#3b6650', // Pine Green
  '#3e5c76', // Slate Blue
  '#6c4f70', // Muted Plum
  '#8c6239', // Warm Ochre
  '#5a6351', // Olive
  '#7d4953', // Dusty Rose
] as const;

function normalizeBrandHex(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) return trimmed;
  return undefined;
}

export function computeSourceBadge(
  sourceKey: string,
  displayName: string,
  category?: string,
  brandColor?: unknown,
): { short: string; color: string; ink: string } {
  const cleanName = displayName.trim();
  let short = '';
  const cjkMatch = cleanName.match(/[\u4e00-\u9fa5]/);
  const digitsMatch = cleanName.match(/^\d{2,3}/);
  if (digitsMatch) {
    short = digitsMatch[0]!.slice(0, 2);
  } else if (cjkMatch && /^[\u4e00-\u9fa5]/.test(cleanName)) {
    short = cleanName.slice(0, 1);
  } else {
    const words = cleanName.replace(/[^a-zA-Z0-9\s-]/g, ' ').trim().split(/[\s-]+/).filter(Boolean);
    if (words.length >= 2) {
      short = (words[0]![0]! + words[1]![0]!).toUpperCase();
    } else if (words.length === 1 && words[0]!.length >= 2) {
      const caps = words[0]!.replace(/[^A-Z]/g, '');
      short = caps.length >= 2 ? caps.slice(0, 2) : words[0]!.slice(0, 2).toUpperCase();
    } else {
      short = cleanName.slice(0, 2).toUpperCase() || 'HP';
    }
  }
  const declared = normalizeBrandHex(brandColor);
  let color = declared;
  if (!color) {
    let hash = 0;
    const seed = sourceKey + ':' + (category ?? '');
    for (let i = 0; i < seed.length; i++) {
      hash = (hash * 31 + seed.charCodeAt(i)) | 0;
    }
    color = FALLBACK_AVATAR_PALETTE[Math.abs(hash) % FALLBACK_AVATAR_PALETTE.length]!;
  }
  return { short, color, ink: contrastInkForHex(color) };
}

const iconStatusCache = new Map<string, 'loaded' | 'error'>();
const iconQueue: Array<() => void> = [];
let iconInFlight = 0;
const MAX_CONCURRENT_ICON_FETCHES = 2;

function pumpIconQueue() {
  while (iconInFlight < MAX_CONCURRENT_ICON_FETCHES && iconQueue.length > 0) {
    const start = iconQueue.shift();
    if (start) {
      iconInFlight++;
      start();
    }
  }
}

function releaseIconSlot() {
  iconInFlight = Math.max(0, iconInFlight - 1);
  pumpIconQueue();
}

export function SourceAvatar({
  sourceKey,
  name,
  category,
  brandColor,
  size = 'md',
}: {
  sourceKey: string;
  name: string;
  category?: string;
  brandColor?: unknown;
  size?: 'sm' | 'md' | 'lg';
}) {
  const badge = computeSourceBadge(sourceKey, name, category, brandColor);
  const iconUrl = '/api/v1/sources/' + encodeURIComponent(sourceKey) + '/icon';
  const hostRef = useRef<HTMLSpanElement>(null);
  const slotHeld = useRef(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>(
    () => iconStatusCache.get(sourceKey) ?? 'idle',
  );

  useEffect(() => {
    const cached = iconStatusCache.get(sourceKey);
    if (cached) {
      setStatus(cached);
      return;
    }
    setStatus('idle');
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let queued = false;
    let cancelled = false;
    const task = () => {
      if (cancelled) {
        releaseIconSlot();
        return;
      }
      slotHeld.current = true;
      setStatus('loading');
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !queued) {
          queued = true;
          observer.disconnect();
          iconQueue.push(task);
          pumpIconQueue();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
      const idx = iconQueue.indexOf(task);
      if (idx >= 0) iconQueue.splice(idx, 1);
      if (slotHeld.current) {
        slotHeld.current = false;
        releaseIconSlot();
      }
    };
  }, [sourceKey]);

  const finish = (next: 'loaded' | 'error') => {
    iconStatusCache.set(sourceKey, next);
    setStatus(next);
    if (slotHeld.current) {
      slotHeld.current = false;
      releaseIconSlot();
    }
  };

  return (
    <span
      ref={hostRef}
      className={`source-avatar-badge source-avatar-${size}${status === 'loaded' ? ' has-site-icon' : ''}`}
      style={status === 'loaded' ? undefined : { background: badge.color, color: badge.ink }}
      aria-hidden="true"
    >
      {status !== 'loaded' ? <span className="source-avatar-fallback">{badge.short}</span> : null}
      {status === 'loading' || status === 'loaded' ? (
        <img
          className={`source-avatar-img${status === 'loaded' ? ' is-loaded' : ''}`}
          src={iconUrl}
          alt=""
          decoding="async"
          onLoad={() => finish('loaded')}
          onError={() => finish('error')}
        />
      ) : null}
    </span>
  );
}

export function summarizeSourceCapabilities(manifest: Record<string, unknown>, tr: (k: string) => string): string {
  const desc = typeof manifest.description === 'string' && manifest.description.trim() ? manifest.description.trim() : '';
  if (desc) return desc;
  const caps = (manifest.capabilities ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (manifest.metadataOnly === true) parts.push(tr('作品资料'));
  if (Array.isArray(manifest.rankings) && manifest.rankings.length) parts.push(tr('排行榜'));
  if (caps.feed === true) parts.push(tr('推荐浏览'));
  if (caps.search === true || caps.metadataSearch === true) parts.push(tr('搜索'));
  if (caps.reverseSearch === true) parts.push(tr('以图搜图'));
  if (caps.subscription === true) parts.push(tr('订阅'));
  return parts.length ? parts.join(' · ') : tr('内容站点');
}

/** Each displayed source owns its request and cursor, just as an Android feed session does. */
export function HomeSource({ source, visible, directory, hiddenWorks = false, saving = false, onToggleHidden, navigate, renderItem }: {
  source: Source; visible: boolean; directory: boolean;
  hiddenWorks?: boolean; saving?: boolean; onToggleHidden?: () => void;
  navigate: (url: string) => void; renderItem: (work: ApiWork, aspect: number) => ReactNode;
}) {
  const prefs=usePreferences();directory=directory||prefs.settings.dataSavingMode!=='off';
  const root = useRef<HTMLElement>(null);
  const [activated, setActivated] = useState(false);
  const [foreground,setForeground] = useState(!document.hidden);
  useEffect(() => {
    const changed = () => setForeground(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange',changed);
  }, []);
  const manifest = source.manifest ?? {};
  const feeds = manifest.feeds as Array<{key:string;label?:string;options?:Array<{key:string;default?:unknown}>}> | undefined;
  const defaultFeed = String(manifest.defaultFeed ?? feeds?.[0]?.key ?? '');
  const latestFeed = prefs.settings.discoverPreferLatest === true
    ? feeds?.find((item) => /^(?:latest|recent|new|newest|updates)$/i.test(String(item.key)))?.key
    : undefined;
  const feed = String(latestFeed ?? defaultFeed);
  const filters = JSON.stringify(Object.fromEntries((feeds?.find(item => item.key === feed)?.options ?? []).filter(option => option.default !== undefined).map(option => [option.key,option.default])));
  const privateMode = !prefs.ready || prefs.settings.incognito === true;
  const identity = JSON.stringify([privateMode,source.homeScope,source.source,source.updatedAt,source.enabled,source.installed,source.manifest,feed,filters]);
  const session = useMemo(() => browseSession(source,feed,filters,privateMode),[identity]);
  const snapshot = useSyncExternalStore(session.subscribe,session.getSnapshot);
  const {pages,loading,error} = snapshot;
  const hasPages = pages.length > 0;
  const canLoad = prefs.ready && !directory && !hiddenWorks && (manifest.capabilities as Record<string,unknown> | undefined)?.feed === true && !!feed;
  const name = pluginText(manifest, String(manifest.name ?? source.source));
  const href = '/source/' + encodeURIComponent(source.source) + (latestFeed && latestFeed !== defaultFeed ? '?feed=' + encodeURIComponent(latestFeed) : '');
  const albumHref = feed && (manifest.capabilities as Record<string, unknown> | undefined)?.album === true
    ? '/album/' + encodeURIComponent(source.source) + '?scope=' + encodeURIComponent(JSON.stringify({ feed, options: JSON.parse(filters) }))
    : undefined;

  useEffect(() => {
    const element = root.current;
    if (!element || !visible || !canLoad || !foreground) { setActivated(false); return; }
    // Ignore shelves flashed past while scrolling and brief viewport exits.
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const shown = entries.at(-1)?.isIntersecting === true;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => setActivated(shown), shown ? 250 : 600);
      },
      { rootMargin: '240px 0px' },
    );
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [visible, canLoad, foreground]);

  useEffect(() => {
    if (activated && visible && canLoad) return session.retainVisibleShelf();
    if (!visible || !canLoad) session.pauseIfHidden();
  }, [activated, visible, canLoad, session]);
  useEffect(() => {
    if (!activated || !visible || !canLoad || error || snapshot.paused || loading || snapshot.loadingMore) return;
    const more = !!pages.at(-1)?.page?.nextCursor && !pages.some(p => [...p.items,...(p.sections?.flatMap(s=>s.items) ?? [])].some(w=>!w.blocked));
    void session.load(more);
  }, [activated, visible, canLoad, session, snapshot, error]);
  useLayoutEffect(() => {
    if (!visible || !canLoad || privateMode) return;
    const track = root.current?.querySelector<HTMLElement>('.shelf-carousel:not(.home-skeleton-carousel) .shelf-track');
    if (!track) return;
    const key = JSON.stringify([source.source, feed, filters]);
    const saved = window.history.state?.hpShelfOffsets?.[key];
    track.scrollLeft = Number.isFinite(saved) ? saved : session.scrollLeft;
    const save = () => { if (track.isConnected && track.getClientRects().length) session.scrollLeft = track.scrollLeft; };
    const saveEntry = () => {
      if (!track.getClientRects().length) return;
      const state = window.history.state ?? {};
      window.history.replaceState({...state, hpShelfOffsets: {...state.hpShelfOffsets, [key]: track.scrollLeft}}, '');
    };
    track.addEventListener('scroll',save,{passive:true});
    window.addEventListener('hp:before-navigate',saveEntry);
    return () => {
      track.removeEventListener('scroll',save);
      window.removeEventListener('hp:before-navigate',saveEntry);
    };
  }, [session,hasPages,visible,canLoad,privateMode,source.source,feed,filters]);

  const items: ApiWork[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const sections = page.sections;
    const grouped = new Set(sections?.flatMap(section => section.items.map(item => item.workId)) ?? []);
    // Android's home preview appends section items in source order to one shelf.
    // Full source pages retain their section boundaries and real pagination.
    const ordered = [...(sections?.flatMap(section => section.items) ?? []), ...page.items.filter(item => !grouped.has(item.workId))];
    for (const item of ordered) { const key=JSON.stringify([item.source,item.workId]); if (!seen.has(key)) { seen.add(key); items.push(item); } }
  }
  const shelf: DiscoveryShelf = {key:source.source,source:source.source,feedKey:feed,title:name,items};
  const nextCursor = pages.at(-1)?.page?.nextCursor;
  const loadNext = useCallback(() => { if (nextCursor) void session.load(true); }, [nextCursor,session]);
  const firstBatch = pages.map(page => [...(page.sections?.flatMap(section => section.items) ?? []), ...page.items].filter(work=>!work.blocked)).find(batch=>batch.length);
  const aspect = computeBatchAspect(firstBatch ?? [],String(manifest.type ?? ''),String(manifest.category ?? ''));
  const description = summarizeSourceCapabilities(manifest, t);
  const category = String(manifest.category ?? '');
  const brandColor = manifest.color;
  const needsLogin = (manifest.account as Record<string, unknown> | undefined)?.required === true;
  if (directory) {
    return (
      <a
        className="source-directory-card"
        href={href}
        hidden={!visible}
        onClick={(event) => {
          if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            navigate(href);
          }
        }}
      >
        <div className="source-directory-card-main">
          <SourceAvatar sourceKey={source.source} name={name} category={category} brandColor={brandColor} size="md" />
          <span className="source-directory-card-copy">
            <strong>
              <span>{name}</span>
              {needsLogin ? <span className="source-meta-dot" title={t('需要登录')} aria-label={t('需要登录')} /> : null}
            </strong>
            <small>{description}</small>
          </span>
        </div>
        <svg className="source-directory-chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="m9 5 7 7-7 7" />
        </svg>
      </a>
    );
  }
  const errorCode = error instanceof ApiError ? error.code : undefined;
  const errorTone =
    errorCode && ['CLOUDFLARE', 'VERIFICATION_REQUIRED', 'CONFIRM_REQUIRED', 'AUTH', 'LOGIN_REQUIRED'].includes(errorCode)
      ? 'warning'
      : 'neutral';
  const errorLabel =
    errorCode && ['CLOUDFLARE', 'VERIFICATION_REQUIRED', 'CONFIRM_REQUIRED'].includes(errorCode)
      ? t('需要验证')
      : errorCode && ['AUTH', 'LOGIN_REQUIRED'].includes(errorCode)
        ? t('需要登录')
        : errorCode === 'TIMEOUT' || errorCode === 'NETWORK'
          ? t('网络')
          : t('站点不可用');
  return <section ref={root} hidden={!visible} className="source-shelves" data-home-source={source.source} aria-busy={loading}>
    <div className="section-header source-heading"><h2><a href={href} onClick={event => {if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigate(href);}}}><SourceAvatar sourceKey={source.source} name={name} category={category} brandColor={brandColor} size="sm" /><span>{name}</span></a></h2><div className="source-heading-actions">
      {albumHref && <a href={albumHref} onClick={event => navigateClick(event, navigate, albumHref)}>{t('打开相册')}</a>}
      {!directory && (manifest.capabilities as Record<string,unknown> | undefined)?.feed === true && onToggleHidden ? <button className="source-visibility" disabled={saving} aria-pressed={hiddenWorks} aria-label={t(hiddenWorks ? '显示该站点的作品并自动加载' : '隐藏该站点的作品并停止自动加载')} title={t(hiddenWorks ? '显示该站点的作品并自动加载' : '隐藏该站点的作品并停止自动加载')} onClick={onToggleHidden}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>{hiddenWorks?<path d="m3 3 18 18"/>:null}</svg></button>:null}<a href={href} onClick={event => {if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigate(href);}}}>{t('进入站点')}</a></div></div>
    {canLoad ? <>
      {pages.length ? <ContentShelf shelf={shelf} heading={false} local navigate={navigate} renderItem={renderItem} batchAspect={aspect} loadingMore={snapshot.loadingMore} onReachEnd={activated && visible && nextCursor && !snapshot.paused && !loading && !error ? loadNext : undefined} /> : null}
      {snapshot.paused && !error && <button className="chip" onClick={() => void session.load(true,true)}>{t('继续加载')}</button>}
      {!hasPages && !error ? <HomeShelfSkeleton manifest={manifest} aspect={aspect} /> : null}
      {error ? <div className={`source-feed-status source-feed-status-${errorTone}`} role="status">
        <div className="source-feed-status-copy">
          <span className="source-feed-status-tag">{errorLabel}</span>
          <p>{errorMessage(error)}</p>
        </div>
        <div className="source-feed-status-actions">
          {visible && <ReadVerification source={source.source} error={error} onRetry={() => void session.retry()} />}
          {errorCode && ['AUTH', 'LOGIN_REQUIRED'].includes(errorCode) ? (
            <a className="chip" href={href} onClick={(event) => navigateClick(event, navigate, href)}>
              {t('前往站点登录或验证')}
            </a>
          ) : null}
          <button className="chip" onClick={() => void session.retry()}>{t('重试')}</button>
        </div>
      </div> : null}
    </> : !directory && !hiddenWorks && (manifest.capabilities as Record<string,unknown> | undefined)?.subscription ? <div className="source-feed-actions"><a className="chip" href={'/channel/' + encodeURIComponent(source.source)} onClick={event => {if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigate(event.currentTarget.getAttribute('href')!);}}}>{t('打开频道')}</a><p className="muted">{t('此站点不提供公开推荐，使用上方的可用入口浏览。')}</p></div> : !directory && !hiddenWorks ? <p className="muted">{t((manifest.capabilities as Record<string,unknown> | undefined)?.reverseSearch || (manifest.capabilities as Record<string,unknown> | undefined)?.metadataSearch || manifest.rankingOnly ? '此站点不提供公开推荐，使用上方的可用入口浏览。' : '此来源不提供公开目录，可从已收藏作品或作品直达链接进入。')}</p> : null}
  </section>;
}

function HomeShelfSkeleton({ manifest, aspect }: { manifest: Record<string, unknown>; aspect: number }) {
  const mediaKind = sourceProtocol.types.find(type => type === manifest.type) ?? (manifest.isPlayable === true ? 'video' : 'comic');
  return <div className="content-shelf shelf-carousel home-skeleton-carousel" role="status" aria-label={t('正在加载')}>
    <button className="shelf-side shelf-side-start" disabled aria-label={t('向前浏览')}><Arrow previous full /></button>
    <div className={'shelf-track home-skeleton-strip ' + shelfAspectClass(aspect) + ' shelf-' + mediaKind} style={shelfAspectStyle(aspect)} data-media-kind={mediaKind} aria-hidden="true">
      {[0, 1, 2, 3].map((slot) => (
        <div className="shelf-item" key={slot}>
          <div className={'work-card browse-cover-card media-' + mediaKind}>
            <div className="browse-cover-frame cover" style={{ aspectRatio: String(Number(aspect.toFixed(4))) }} />
            <div className="browse-card-body work-meta" />
          </div>
        </div>
      ))}
    </div>
    <button className="shelf-side shelf-side-end" disabled aria-label={t('向后浏览')}><Arrow full /></button>
  </div>;
}
