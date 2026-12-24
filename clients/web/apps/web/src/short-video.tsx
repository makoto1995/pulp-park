import { usePreferences } from './preferences.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { showToast } from '@hentai-park/design-system';
import { api } from './api.js';
import { t } from './i18n.js';
import { StateView, useAsync } from './page-ui.js';
import { getInternalNavDepth, useSharedState } from './native.js';
import { workIdentityKey } from '@hentai-park/domain-model';

export default function ShortVideoPage({
  source,
  manifest,
  navigate,
  renderReader,
}: {
  source: string;
  manifest: Record<string, unknown>;
  navigate: (href: string, replace?: boolean) => void;
  renderReader: (parts: string[], active: boolean) => ReactNode;
}) {
  const prefs = usePreferences();
  const params = new URLSearchParams(window.location.search);
  const feed = params.get('feed') ?? undefined;
  const link = params.get('link') ?? undefined;
  const filters = params.get('filters') ?? undefined;
  const cursor = params.get('cursor') ?? undefined;
  const requestedWork = params.get('work') ?? undefined;
  const scope = JSON.stringify([source, feed, link, filters]);
  const trail = useRef<Array<{ cursor?: string; work?: string }>>([]);
  const priorScope = useRef(scope);
  if (priorScope.current !== scope) {
    priorScope.current = scope;
    trail.current = [];
  }
  const list = useAsync(
    async (signal) => ({ scope, cursor, page: await api.works({ source, feed, link, filters, cursor, limit: 24 }, signal) }),
    [scope, cursor],
    undefined,
    { cacheKey: 'short-video-list:' + JSON.stringify([scope, cursor]) },
  );
  const page = list.data?.scope === scope && list.data.cursor === cursor ? list.data.page : undefined;
  const listLoading = list.loading || Boolean(list.data && !page);
  const items = page?.items ?? [];
  const workId = requestedWork ?? items[0]?.workId;
  const index = items.findIndex((item) => item.workId === workId);
  const href = (work?: string, nextCursor: string | null | undefined = cursor, listMode = false) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ feed, link, filters, cursor: nextCursor, work, view: listMode ? 'list' : undefined })) {
      if (value !== undefined && value !== null) query.set(key, value);
    }
    return '/source/' + encodeURIComponent(source) + (query.size ? '?' + query.toString() : '');
  };
  const previous = index > 0 ? href(items[index - 1]!.workId) : undefined;
  const next = index >= 0 && index + 1 < items.length ? href(items[index + 1]!.workId) : undefined;
  const nextCursor = page?.page?.nextCursor;
  const canGoPrev = Boolean(previous || trail.current.length);
  const canGoNext = Boolean(next || nextCursor);

  const nextPage = () => {
    if (nextCursor) {
      trail.current.push({ cursor, work: items.at(-1)?.workId });
      navigate(href(undefined, nextCursor), true);
    }
  };
  const previousPage = () => {
    const prev = trail.current.pop();
    if (prev) navigate(href(prev.work, prev.cursor ?? null), true);
  };
  const step = (direction: number) => {
    if (listLoading || list.error) return;
    if (direction < 0) {
      if (previous) navigate(previous, true);
      else previousPage();
    } else if (next) {
      navigate(next, true);
    } else {
      nextPage();
    }
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  const surface = useRef<HTMLElement>(null);
  const touch = useRef<{
    x: number;
    y: number;
    t: number;
    locked: 'none' | 'vertical' | 'horizontal';
  } | null>(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const lastWheelAt = useRef(0);

  useEffect(() => {
    setDragY(0);
    setDragging(false);
    surface.current?.focus({ preventScroll: true });
  }, [workId]);

  // Lock background document scrolling & sync dark Android system bars while inside the full-viewport TikTok feed.
  useEffect(() => {
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    const bridge = (window as unknown as { HentaiParkAndroid?: { setImmersiveDarkBars?: (enabled: boolean) => void } })
      .HentaiParkAndroid;
    try {
      bridge?.setImmersiveDarkBars?.(true);
    } catch {
      // Ignore bridge errors on older Android APKs.
    }
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      try {
        bridge?.setImmersiveDarkBars?.(false);
      } catch {
        // Ignore bridge errors on older Android APKs.
      }
    };
  }, []);

  const isInteractive = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest('input,textarea,select,button,a,video,audio,[contenteditable="true"],[role="slider"],[role="dialog"]'));
  const blocksSwipe = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(
      target.closest(
        'input,textarea,select,button,a,[contenteditable="true"],[role="slider"],[role="dialog"],.media-control-layer,.media-settings,.short-video-top-hud,.short-video-side-rail,.short-video-bottom-meta',
      ),
    );

  const goBack = () => {
    const previousRoute =
      typeof window.history.state?.hpFrom === 'string' && /^\/(?!\/)/.test(window.history.state.hpFrom)
        ? window.history.state.hpFrom
        : undefined;
    if (previousRoute || getInternalNavDepth() > 0) {
      window.history.back();
    } else {
      navigate('/discover');
    }
  };

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isInteractive(event.target)) {
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        stepRef.current(event.key === 'ArrowUp' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const follow = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(event.currentTarget.getAttribute('href')!);
  };
  const followReplace = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(event.currentTarget.getAttribute('href')!, true);
  };

  const sourceLabel = String(manifest.name ?? source);

  return (
    <section
      ref={surface}
      className="short-video-page short-video-theater short-video-tiktok"
      tabIndex={0}
      aria-label={t('短视频浏览')}
      onWheel={(e) => {
        if (blocksSwipe(e.target) || Math.abs(e.deltaY) < 42) return;
        const now = Date.now();
        if (now - lastWheelAt.current < 520) return;
        lastWheelAt.current = now;
        step(e.deltaY > 0 ? 1 : -1);
      }}
      onTouchStart={(event) => {
        if (event.touches.length !== 1 || blocksSwipe(event.target)) {
          touch.current = null;
          return;
        }
        const point = event.touches[0]!;
        touch.current = { x: point.clientX, y: point.clientY, t: Date.now(), locked: 'none' };
      }}
      onTouchMove={(event) => {
        const start = touch.current;
        if (!start || event.touches.length !== 1) return;
        const point = event.touches[0]!;
        const dy = point.clientY - start.y;
        const dx = point.clientX - start.x;
        if (start.locked === 'none') {
          if (Math.abs(dy) < 12 && Math.abs(dx) < 12) return;
          start.locked = Math.abs(dy) > Math.abs(dx) * 1.25 ? 'vertical' : 'horizontal';
        }
        if (start.locked !== 'vertical') return;
        // Apply rubber-band resistance when pulling past the first or last item.
        const blockedEdge = (dy > 0 && !canGoPrev) || (dy < 0 && !canGoNext);
        const visualOffset = blockedEdge ? dy * 0.28 : dy * 0.85;
        setDragging(true);
        setDragY(Math.max(-280, Math.min(280, visualOffset)));
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        setDragging(false);
        const point = event.changedTouches[0];
        if (!start || !point || event.touches.length || start.locked !== 'vertical') {
          setDragY(0);
          return;
        }
        const dy = point.clientY - start.y;
        const dx = point.clientX - start.x;
        const elapsed = Math.max(1, Date.now() - start.t);
        const velocity = Math.abs(dy) / elapsed;
        const threshold = Math.min(130, Math.max(84, window.innerHeight * 0.15));
        const isCommit =
          Math.abs(dy) > Math.abs(dx) * 1.6 && (Math.abs(dy) >= threshold || (Math.abs(dy) >= 56 && velocity >= 0.45));
        setDragY(0);
        if (isCommit) {
          if (dy < 0 && canGoNext) step(1);
          else if (dy > 0 && canGoPrev) step(-1);
        }
      }}
      onTouchCancel={() => {
        touch.current = null;
        setDragging(false);
        setDragY(0);
      }}
    >
      <header className="short-video-top-hud">
        <div className="short-video-top-left">
          <button
            type="button"
            className="short-video-hud-icon-btn"
            aria-label={t('返回')}
            title={t('返回')}
            onClick={goBack}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5m6-6-6 6 6 6" />
            </svg>
          </button>
          <div className="short-video-top-title">
            <h1>{sourceLabel}</h1>
            {index >= 0 ? (
              <span className="short-video-counter" role="status">
                {index + 1} / {items.length}
              </span>
            ) : null}
          </div>
        </div>
        <nav className="short-video-top-right" aria-label={t('短视频导航')}>
          <a className="short-video-hud-pill" href={href(workId, cursor, true)} onClick={follow}>
            {t('列表')}
          </a>
        </nav>
      </header>

      <div
        className={`short-video-tiktok-track${dragging ? ' is-dragging' : ''}`}
        style={dragY !== 0 ? { transform: `translate3d(0, ${dragY}px, 0)` } : undefined}
      >
        <StateView loading={listLoading && !requestedWork} error={requestedWork ? undefined : list.error} empty={!items.length && !workId}>
          {prefs.ready ? (
            index >= 0 ? (
              items
                .slice(
                  Math.max(0, index - Number(prefs.settings.shortVideoRetainedCount)),
                  index + 1 + Number(prefs.settings.shortVideoPreloadCount),
                )
                .map((item) => (
                  <ShortVideoSlot
                    key={item.workId}
                    source={source}
                    sourceLabel={sourceLabel}
                    workId={item.workId}
                    active={item.workId === workId}
                    navigate={navigate}
                    renderReader={renderReader}
                    canGoPrev={canGoPrev}
                    canGoNext={canGoNext}
                    previousHref={previous}
                    nextHref={next}
                    hasPrevPage={trail.current.length > 0 && !list.error}
                    hasNextPage={Boolean(nextCursor)}
                    onPrevPage={previousPage}
                    onNextPage={nextPage}
                    onFollow={follow}
                    onStepFollow={followReplace}
                  />
                ))
            ) : workId ? (
              <ShortVideoSlot
                key={workId}
                source={source}
                sourceLabel={sourceLabel}
                workId={workId}
                active
                navigate={navigate}
                renderReader={renderReader}
                canGoPrev={canGoPrev}
                canGoNext={canGoNext}
                previousHref={previous}
                nextHref={next}
                hasPrevPage={trail.current.length > 0 && !list.error}
                hasNextPage={Boolean(nextCursor)}
                onPrevPage={previousPage}
                onNextPage={nextPage}
                onFollow={follow}
                onStepFollow={followReplace}
              />
            ) : null
          ) : null}
        </StateView>
        {requestedWork && list.error ? <StateView loading={false} error={list.error} empty={false}>{null}</StateView> : null}
      </div>
    </section>
  );
}

function ShortVideoSlot({
  source,
  sourceLabel,
  workId,
  active,
  navigate,
  renderReader,
  canGoPrev,
  canGoNext,
  previousHref,
  nextHref,
  hasPrevPage,
  hasNextPage,
  onPrevPage,
  onNextPage,
  onFollow,
  onStepFollow,
}: {
  source: string;
  sourceLabel: string;
  workId: string;
  active: boolean;
  navigate: (href: string) => void;
  renderReader: (parts: string[], active: boolean) => ReactNode;
  canGoPrev: boolean;
  canGoNext: boolean;
  previousHref?: string;
  nextHref?: string;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onFollow: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  onStepFollow: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  const content = useAsync(
    async (signal) => {
      const work = await api.work(source, workId, signal);
      if (work.capabilities.metadataOnly) return undefined;
      const chapters = await api.chapters(source, workId, {}, signal);
      const chapter = chapters.items.find((item) => !item.nodeType || item.nodeType === 'video');
      if (!chapter) throw Error(t('此作品没有可播放的视频'));
      return { work, chapter };
    },
    [source, workId],
    undefined,
    { cacheKey: 'short-video-work:' + JSON.stringify([source, workId]) },
  );
  const shared = useSharedState();
  const entry = shared.collections[workIdentityKey({ source, id: workId })];
  const [busy, setBusy] = useState(false);
  const [expandedTitle, setExpandedTitle] = useState(false);

  useEffect(() => {
    setExpandedTitle(false);
  }, [workId]);

  const saveFavorite = async () => {
    if (!content.data || busy) return;
    setBusy(true);
    try {
      const nextFav = !entry?.favorite;
      await api.setLibrary({ source, workId, favorite: nextFav, version: entry?.version ?? 0 });
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t(nextFav ? '已加入收藏' : '已取消收藏'), 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('操作未完成，请重试。'), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!content.data || busy) return;
    setBusy(true);
    try {
      await api.createDownload({
        source,
        workId,
        chapterId: content.data.chapter.chapterId,
        chapterTitle: content.data.chapter.title || content.data.work.title,
        mediaKind: 'video',
        variant: 'original',
      });
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t('已加入后台下载队列'), 'success', {
        actionLabel: t('查看下载'),
        onAction: () => navigate('/downloads'),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('操作未完成，请重试。'), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const workHref = '/work/' + [source, workId].map(encodeURIComponent).join('/');

  return (
    <div hidden={!active} data-short-video={workId} aria-hidden={!active} className="short-video-slot short-video-tiktok-slot">
      <StateView loading={content.loading} error={content.error} empty={false}>
        {content.data && (active || content.data.work.capabilities.videos) ? (
          <div className="short-video-stage short-video-tiktok-stage">
            <div className="short-video-player-host short-video-tiktok-player">
              {renderReader([source, workId, content.data.chapter.chapterId].map(encodeURIComponent), active)}
            </div>

            <aside className="short-video-side-rail" aria-label={t('切换短视频')}>
              <button
                type="button"
                className={`short-video-rail-action${entry?.favorite ? ' is-liked' : ''}`}
                disabled={busy || !shared.collectionsReady}
                aria-pressed={entry?.favorite === true}
                aria-label={t(entry?.favorite ? '已收藏' : '收藏')}
                onClick={() => void saveFavorite()}
              >
                <span className="short-video-rail-circle">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill={entry?.favorite ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                  </svg>
                </span>
                <span className="short-video-rail-label">{t(entry?.favorite ? '已收藏' : '收藏')}</span>
              </button>

              {content.data.work.capabilities.videos ? (
                <button
                  type="button"
                  className="short-video-rail-action"
                  disabled={busy}
                  aria-label={t('下载')}
                  onClick={() => void download()}
                >
                  <span className="short-video-rail-circle">
                    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                  </span>
                  <span className="short-video-rail-label">{t('下载')}</span>
                </button>
              ) : null}

              <a
                className="short-video-rail-action"
                href={workHref}
                aria-label={t('作品详情')}
                onClick={onFollow}
              >
                <span className="short-video-rail-circle">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 16v-4" />
                    <path d="M12 8h.01" />
                  </svg>
                </span>
                <span className="short-video-rail-label">{t('详情')}</span>
              </a>

              <div className="short-video-rail-stepper">
                {previousHref ? (
                  <a className="short-video-rail-step-btn" aria-label={t('上一条')} href={previousHref} onClick={onStepFollow}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m18 15-6-6-6 6" />
                    </svg>
                  </a>
                ) : hasPrevPage ? (
                  <button type="button" className="short-video-rail-step-btn" aria-label={t('上一页')} onClick={onPrevPage}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m18 15-6-6-6 6" />
                    </svg>
                  </button>
                ) : (
                  <button type="button" className="short-video-rail-step-btn" aria-label={t('上一条')} disabled={!canGoPrev}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m18 15-6-6-6 6" />
                    </svg>
                  </button>
                )}

                {nextHref ? (
                  <a className="short-video-rail-step-btn" aria-label={t('下一条')} href={nextHref} onClick={onStepFollow}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </a>
                ) : hasNextPage ? (
                  <button type="button" className="short-video-rail-step-btn" aria-label={t('加载下一页')} onClick={onNextPage}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                ) : (
                  <button type="button" className="short-video-rail-step-btn" aria-label={t('已到末尾')} disabled={!canGoNext}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                )}
              </div>
            </aside>

            <footer
              className={`short-video-bottom-meta${expandedTitle ? ' is-expanded' : ''}`}
              onClick={() => setExpandedTitle((v) => !v)}
            >
              <span className="short-video-bottom-source">@{sourceLabel}</span>
              <h2>{content.data.work.title}</h2>
              {content.data.work.subtitle && content.data.work.subtitle !== content.data.work.title ? (
                <p>{content.data.work.subtitle}</p>
              ) : null}
            </footer>
          </div>
        ) : null}
      </StateView>
    </div>
  );
}
