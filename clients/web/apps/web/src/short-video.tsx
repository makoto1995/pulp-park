import { usePreferences } from './preferences.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { showToast } from '@hentai-park/design-system';
import { api } from './api.js';
import { t } from './i18n.js';
import { StateView, useAsync } from './page-ui.js';
import { useSharedState } from './native.js';
import { workIdentityKey } from '@hentai-park/domain-model';

export default function ShortVideoPage({
  source,
  manifest,
  navigate,
  renderReader,
}: {
  source: string;
  manifest: Record<string, unknown>;
  navigate: (href: string) => void;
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
  const nextPage = () => {
    if (nextCursor) {
      trail.current.push({ cursor, work: items.at(-1)?.workId });
      navigate(href(undefined, nextCursor));
    }
  };
  const previousPage = () => {
    const prev = trail.current.pop();
    if (prev) navigate(href(prev.work, prev.cursor ?? null));
  };
  const step = (direction: number) => {
    if (listLoading || list.error) return;
    if (direction < 0) {
      if (previous) navigate(previous);
      else previousPage();
    } else if (next) {
      navigate(next);
    } else {
      nextPage();
    }
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  const surface = useRef<HTMLElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const lastWheelAt = useRef(0);

  useEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, [workId]);

  const isInteractive = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest('input,textarea,select,button,a,video,audio,[contenteditable="true"],[role="slider"],[role="dialog"]'));
  const blocksSwipe = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest('input,textarea,select,button,a,[contenteditable="true"],[role="slider"],[role="dialog"],.media-control-layer,.media-settings'));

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

  return (
    <section
      ref={surface}
      className="short-video-page short-video-theater"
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
        touch.current = { x: point.clientX, y: point.clientY };
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        const point = event.changedTouches[0];
        if (!start || !point || event.touches.length) return;
        const dy = point.clientY - start.y;
        const dx = point.clientX - start.x;
        if (Math.abs(dy) > 90 && Math.abs(dy) > Math.abs(dx) * 2) step(dy < 0 ? 1 : -1);
      }}
      onTouchCancel={() => {
        touch.current = null;
      }}
    >
      <header className="short-video-header">
        <div className="short-video-header-title">
          <h1>{String(manifest.name ?? source)}</h1>
          {index >= 0 ? (
            <span className="short-video-counter" role="status">
              {index + 1} / {items.length}
            </span>
          ) : null}
        </div>
        <nav className="short-video-header-nav" aria-label={t('短视频导航')}>
          <a className="chip" href={href(workId, cursor, true)} onClick={follow}>
            {t('列表')}
          </a>
          {workId ? (
            <a className="chip" href={'/work/' + [source, workId].map(encodeURIComponent).join('/')} onClick={follow}>
              {t('作品详情')}
            </a>
          ) : null}
        </nav>
      </header>

      <div className="short-video-viewport">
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
                    workId={item.workId}
                    active={item.workId === workId}
                    navigate={navigate}
                    renderReader={renderReader}
                  />
                ))
            ) : workId ? (
              <ShortVideoSlot key={workId} source={source} workId={workId} active navigate={navigate} renderReader={renderReader} />
            ) : null
          ) : null}
        </StateView>
        {requestedWork && list.error ? <StateView loading={false} error={list.error} empty={false}>{null}</StateView> : null}

        {!listLoading && (!list.error || requestedWork) ? (
          <nav className="short-video-rail-nav" aria-label={t('切换短视频')}>
            {previous ? (
              <a className="short-video-nav-btn" aria-label={t('上一条')} href={previous} onClick={follow}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m18 15-6-6-6 6" />
                </svg>
              </a>
            ) : trail.current.length ? (
              <button type="button" className="short-video-nav-btn" aria-label={t('上一页')} disabled={Boolean(list.error)} onClick={previousPage}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m18 15-6-6-6 6" />
                </svg>
              </button>
            ) : (
              <button type="button" className="short-video-nav-btn" aria-label={t('上一条')} disabled>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m18 15-6-6-6 6" />
                </svg>
              </button>
            )}
            {next ? (
              <a className="short-video-nav-btn" aria-label={t('下一条')} href={next} onClick={follow}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </a>
            ) : nextCursor ? (
              <button type="button" className="short-video-nav-btn" aria-label={t('加载下一页')} onClick={nextPage}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            ) : (
              <button type="button" className="short-video-nav-btn" aria-label={t('已到末尾')} disabled>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            )}
          </nav>
        ) : null}
      </div>
    </section>
  );
}

function ShortVideoSlot({
  source,
  workId,
  active,
  navigate,
  renderReader,
}: {
  source: string;
  workId: string;
  active: boolean;
  navigate: (href: string) => void;
  renderReader: (parts: string[], active: boolean) => ReactNode;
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

  return (
    <div hidden={!active} data-short-video={workId} aria-hidden={!active} className="short-video-slot">
      <StateView loading={content.loading} error={content.error} empty={false}>
        {content.data && (active || content.data.work.capabilities.videos) ? (
          <div className="short-video-stage">
            <div className="short-video-player-host">
              {renderReader([source, workId, content.data.chapter.chapterId].map(encodeURIComponent), active)}
            </div>
            <footer className="short-video-meta-bar">
              <div className="short-video-meta-copy">
                <h2>{content.data.work.title}</h2>
                {content.data.work.subtitle && content.data.work.subtitle !== content.data.work.title ? (
                  <p>{content.data.work.subtitle}</p>
                ) : null}
              </div>
              <div className="short-video-meta-actions">
                <button
                  type="button"
                  className={`chip${entry?.favorite ? ' active' : ''}`}
                  disabled={busy || !shared.collectionsReady}
                  aria-pressed={entry?.favorite === true}
                  onClick={() => void saveFavorite()}
                >
                  {t(entry?.favorite ? '已收藏' : '收藏')}
                </button>
                {content.data.work.capabilities.videos ? (
                  <button type="button" className="chip" disabled={busy} onClick={() => void download()}>
                    {t('下载')}
                  </button>
                ) : null}
                <a
                  className="chip"
                  href={'/work/' + [source, workId].map(encodeURIComponent).join('/')}
                  onClick={(e) => {
                    if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      navigate('/work/' + [source, workId].map(encodeURIComponent).join('/'));
                    }
                  }}
                >
                  {t('打开作品')}
                </a>
              </div>
            </footer>
          </div>
        ) : null}
      </StateView>
    </div>
  );
}
