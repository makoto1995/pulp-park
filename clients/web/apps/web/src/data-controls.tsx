import { uuid } from './uuid.js';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { AdaptiveSheet, confirmAction } from '@hentai-park/design-system';
import { matchSubscriptionBlockReason } from '@hentai-park/domain-model';
import { QuickBlockSheet } from './block-preferences.js';
import {
  api,
  ApiError,
  historyScopeKey,
  request,
  type DownloadTask,
  type HistoryEntry,
  type LocalPage,
  type MediaTokenRequest,
  type OfflineContent,
  type Source,
} from './api.js';
import { sharedStateStore, useBackDismissable, useMediaLifecycle, type ProgressState } from './native.js';
import { AppNavigate, CategoryCatalog, SourceCatalog, SourceNames, navigateClick } from './app/app-context.js';
import { MediaPlaceholderIcon } from './browse-ui.js';
import { CoverImage } from './cover-image.js';
import { FileActionsDialog } from './file-actions-dialog.js';
import { SourceAvatar } from './home-source.js';
import { t, useLanguage } from './i18n.js';
import { ImageReaderLayout } from './image-reader-layout.js';
import { cropComicMargins, restoreImage } from './image-transform.js';
import { MediaSurface } from './media-surface.js';
import { NovelReader } from './novel-reader.js';
import { usePreferences } from './preferences.js';
import { ReadingChrome } from './reading-chrome.js';
import { renderLinkedText, resolveSourceReferer } from './shared/linked-text.js';
import { MediaLightboxModal, type LightboxMediaItem } from './shared/media-lightbox.js';
import { openSubscription } from './subscription-navigation.js';
import { downloadAndroidFile, isAndroidTauri } from './tauri-bridge.js';

type Row = Record<string, unknown>;
const key = () => uuid();
const changed = () => window.dispatchEvent(new Event('hp:invalidate'));
const message = (reason: unknown) => (reason instanceof Error ? reason.message : t('操作未完成，请重试。'));

async function write<T>(path: string, method: string, body: Row = {}) {
  const result = await request<T>('/api/v1' + path, { method, body: JSON.stringify({ ...body, requestKey: key() }) });
  changed();
  return result;
}

function useResource<T>(path: string) {
  const [snapshot, setSnapshot] = useState<{ path: string; value: T }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const refresh = () => setAttempt((value) => value + 1);
    window.addEventListener('hp:server-update', refresh);
    window.addEventListener('hp:invalidate', refresh);
    return () => {
      window.removeEventListener('hp:server-update', refresh);
      window.removeEventListener('hp:invalidate', refresh);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void request<T>('/api/v1' + path, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSnapshot({ path, value });
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      });
    return () => controller.abort();
  }, [path, attempt]);
  return { data: snapshot?.path === path ? snapshot.value : undefined, error, reload: () => setAttempt((value) => value + 1) };
}

function Notice({ error, notice }: { error?: string; notice?: string }) {
  return error ? <p role="alert">{error}</p> : notice ? <p role="status">{notice}</p> : null;
}

export function LocalImage({
  page,
  active = true,
  windowed = false,
  onFailure,
  cropMargins = false,
  onImageState,
  onUserRetry,
}: {
  page: LocalPage;
  active?: boolean;
  windowed?: boolean;
  onFailure?: () => void;
  cropMargins?: boolean;
  onUserRetry?: (page: LocalPage) => void;
  onImageState?: (page: LocalPage, image: HTMLImageElement, ready: boolean) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [canvasReady, setCanvasReady] = useState(false);
  const [measured, setMeasured] = useState<{ url: string; width: number; height: number }>();
  const [error, setError] = useState('');
  const needsCanvas = Boolean(page.transform || cropMargins);
  const shouldRender = !windowed || active;
  useEffect(() => {
    if (error) onFailure?.();
  }, [error, onFailure]);

  const ratioStyle = useMemo(() => {
    if (measured?.url === page.url && measured.width > 0 && measured.height > 0) {
      return {
        aspectRatio: `${measured.width} / ${measured.height}`,
        '--image-width': `${measured.width}px`,
      } as CSSProperties;
    }
    if (typeof page.aspect === 'number' && Number.isFinite(page.aspect) && page.aspect > 0) {
      return { aspectRatio: String(page.aspect) } as CSSProperties;
    }
    if (windowed) {
      return { aspectRatio: '3 / 4' } as CSSProperties;
    }
    return undefined;
  }, [measured, page.url, page.aspect, windowed]);

  return (
    <div
      className={windowed ? 'authorized-image is-offline-page' : 'authorized-image'}
      style={!shouldRender || (windowed && !measured) ? ratioStyle : undefined}
    >
      {error && !onFailure ? (
        <p role="alert">
          {error}
          <button
            className="chip"
            onClick={() => {
              setError('');
              const image = imageRef.current;
              if (image?.isConnected) {
                onImageState?.(page, image, false);
                onUserRetry?.(page);
                image.src = page.url;
              }
            }}
          >
            {t('重试图片')}
          </button>
        </p>
      ) : null}
      {shouldRender ? (
        <>
          {needsCanvas ? (
            <canvas
              ref={canvas}
              role="img"
              aria-label={t('离线漫画第') + (page.index + 1) + t('页')}
              hidden={!canvasReady}
              style={{ maxWidth: '100%', height: 'auto' }}
            />
          ) : null}
          <img
            ref={imageRef}
            src={page.url}
            crossOrigin={needsCanvas ? 'use-credentials' : undefined}
            alt={needsCanvas && canvasReady ? '' : t('离线漫画第') + (page.index + 1) + t('页')}
            hidden={needsCanvas && canvasReady}
            loading={windowed ? 'eager' : 'lazy'}
            decoding="async"
            style={{
              maxWidth: '100%',
              height: 'auto',
              visibility: page.transform && !canvasReady ? 'hidden' : undefined,
            }}
            onLoad={(event) => {
              const image = event.currentTarget;
              if (!image.isConnected) return;
              try {
                let useCanvas = false;
                if (page.transform && canvas.current) {
                  restoreImage(canvas.current, image, page.transform);
                  useCanvas = true;
                } else if (cropMargins && canvas.current) {
                  useCanvas = cropComicMargins(canvas.current, image);
                }
                setCanvasReady(useCanvas);
                const rendered = useCanvas ? canvas.current : null;
                const width = rendered?.width ?? image.naturalWidth;
                const height = rendered?.height ?? image.naturalHeight;
                if (width > 0 && height > 0) {
                  setMeasured((prev) =>
                    prev?.url === page.url && prev.width === width && prev.height === height
                      ? prev
                      : { url: page.url, width, height },
                  );
                }
                onImageState?.(page, image, true);
              } catch (reason) {
                if (!image.isConnected) return;
                onImageState?.(page, image, false);
                setError(message(reason));
              }
            }}
            onError={(event) => {
              onImageState?.(page, event.currentTarget, false);
              setError(t('本地图片读取失败，请检查下载文件。'));
            }}
          />
        </>
      ) : (
        <div
          className={measured || page.aspect ? 'image-placeholder sized' : 'image-placeholder'}
          aria-hidden="true"
        >
          {t('图片待加载')}
        </div>
      )}
    </div>
  );
}

type OfflineProgress = {page?:number;pageCount?:number;position?:number;duration?:number};
type MediaSave = {onFailure?: () => void; active?: boolean; position?:number; onProgress?: (state:ProgressState) => void};
export function OfflineMedia({ url, audio, position, onProgress, onFailure, active = true }: { url: string; audio: boolean } & MediaSave) {
  const [media,setMedia] = useState<HTMLMediaElement | null>(null);
  const [error, setError] = useState('');
  useMediaLifecycle(media,url,onProgress);
  useEffect(() => { if (error) onFailure?.(); }, [error, onFailure]);
  useEffect(() => { if (!active) media?.pause(); }, [active, media]);
  const resume = useRef(position);
  useEffect(() => {
    let live = true;
    let dispose: (() => void) | undefined;
    const controller = new AbortController();
    const restore = () => {
      if (media && resume.current && media.currentTime === 0 && Number.isFinite(media.duration)) {
        media.currentTime = Math.min(resume.current,media.duration);
      }
    };
    if (media) {
      const failed = () => {
        if (live && media.error && media.error.code !== MediaError.MEDIA_ERR_ABORTED) setError(t('本地媒体文件不可用'));
      };
      media.addEventListener('error', failed, { signal: controller.signal });
      media.addEventListener('loadedmetadata',restore,{once:true});
      if (/\.m3u8(?:$|\?)/i.test(url)) {
        void import('./hls.js')
          .then(({ attachHls }) => {
            if (live) dispose = attachHls(media, url, setError);
          })
          .catch((reason) => {
            if (!controller.signal.aborted) setError(message(reason));
          });
      } else {
        void fetch(url, { method: 'HEAD', credentials: 'include', signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) throw Error(t('本地媒体文件不可用'));
            if (/mpegurl/i.test(response.headers.get('content-type') ?? '')) {
              const { attachHls } = await import('./hls.js');
              if (live) dispose = attachHls(media, url, setError);
            } else if (live) media.src = url;
          })
          .catch((reason) => {
            if (!controller.signal.aborted) setError(message(reason));
          });
      }
    }
    return () => {
      live = false;
      controller.abort();
      dispose?.();
      if (media) {
        media.removeEventListener('loadedmetadata',restore);
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
    };
  }, [url,media]);

  return (
    <>
      <MediaSurface key={url} audio={audio}>
        {audio ? (
          <audio
            ref={setMedia}
            controls
            preload="metadata"
            aria-label={t('离线音声')}
          />
        ) : (
          <video
            ref={setMedia}
            controls
            playsInline
            preload="metadata"
            style={{ maxWidth: '100%' }}
            aria-label={t('离线视频')}
          />
        )}
      </MediaSurface>
      <Notice error={error} />
    </>
  );
}

function OfflinePlayback({ content,position,onProgress,onFailure,active }: { content: OfflineContent } & MediaSave) {
  const [volume, setVolume] = useState(0);
  const volumes = content.volumes ?? [];
  const url = volumes[volume]?.url ?? content.mediaUrl;
  return (
    <div className="offline-media-stage">
      {volumes.length > 1 ? (
        <div className="offline-volume-bar" role="group" aria-label={t('录制分卷')}>
          <span className="offline-volume-label">{t('录制分卷')}</span>
          {volumes.length <= 6 ? (
            <div className="comic-seg-group is-compact" role="radiogroup" aria-label={t('录制分卷')}>
              {volumes.map((item, index) => (
                <button
                  key={item.volume}
                  type="button"
                  role="radio"
                  aria-checked={volume === index}
                  className={`comic-seg-btn${volume === index ? ' active' : ''}`}
                  onClick={() => setVolume(index)}
                >
                  {t('第 {volume} 卷', { volume: item.volume + 1 })}
                </button>
              ))}
            </div>
          ) : (
            <select aria-label={t('录制分卷')} value={volume} onChange={(event) => setVolume(Number(event.target.value))}>
              {volumes.map((item, index) => (
                <option key={item.volume} value={index}>
                  {t('第 {volume} 卷', { volume: item.volume + 1 })}
                </option>
              ))}
            </select>
          )}
        </div>
      ) : null}
      {url ? <OfflineMedia key={url} onFailure={onFailure} active={active} url={url} audio={content.mediaKind === 'voice'}
        position={volumes.length > 1 ? undefined : position} onProgress={volumes.length > 1 ? undefined : onProgress} /> : null}
    </div>
  );
}

export function OfflinePage({ taskId }: { taskId: string }) {
  const navigate = useContext(AppNavigate);
  const allowIncomplete = new URLSearchParams(window.location.search).get('incomplete') === '1';
  const state = useResource<OfflineContent>(
    '/offline/' + encodeURIComponent(taskId) + (allowIncomplete ? '?allowIncomplete=true' : ''),
  );
  const data = state.data;
  const isComic = Boolean(data && data.pages.length > 0 && !data.blocks);
  const isNovel = Boolean(data && data.mediaKind === 'novel' && (data.paragraphs?.length || data.content));
  const isArticle = Boolean(data && data.blocks && data.blocks.length > 0);
  const isImmersiveReader = isComic || isNovel;
  const primaryHeading = data?.workTitle || data?.title || t('离线阅读与播放');
  const secondaryHeading = data?.title && data.title !== primaryHeading ? data.title : '';
  const originWorkHref = data
    ? (() => {
        const targetSource = data.originSource || data.source;
        const targetWorkId = data.originWorkId || data.workId;
        const prefix =
          data.originPresentation === 'post' || (isArticle && targetSource !== 'local' && targetSource !== '_local')
            ? '/post/'
            : '/work/';
        return prefix + [targetSource, targetWorkId].map(encodeURIComponent).join('/');
      })()
    : undefined;

  return (
    <ReadingChrome active={isImmersiveReader}>
      <section
        className={`offline-content${isImmersiveReader ? ' is-offline-reader' : ' is-offline-document'}${isComic ? ' is-offline-comic' : ''}${isArticle ? ' is-offline-article' : ''}`}
        aria-label={t('离线内容')}
      >
        <div className={`reader-top offline-reader-top${isImmersiveReader ? '' : ' offline-doc-top'}`}>
          <div className="offline-reader-top-left">
            <a
              className="editorial-inline-link reader-work-link"
              href="/downloads"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                const from = (window.history.state as { hpFrom?: string } | null)?.hpFrom;
                if (typeof from === 'string' && from.split('?')[0] === '/downloads' && window.history.length > 1) {
                  event.preventDefault();
                  window.history.back();
                  return;
                }
                navigateClick(event, navigate, '/downloads');
              }}
            >
              {t('返回下载')}
            </a>
            {!isArticle ? (
              <span className="offline-reader-title" title={secondaryHeading ? `${primaryHeading} ${secondaryHeading}` : primaryHeading}>
                <span>{primaryHeading}</span>
                {secondaryHeading ? <small className="offline-reader-subtitle">{secondaryHeading}</small> : null}
              </span>
            ) : null}
          </div>
          <div className="offline-reader-top-actions">
            {originWorkHref ? (
              <a
                className="chip"
                href={originWorkHref}
                onClick={(event) => navigateClick(event, navigate, originWorkHref)}
              >
                {t('作品详情')}
              </a>
            ) : null}
            {data?.incomplete ? (
              <button type="button" className="chip" onClick={state.reload}>
                {t('刷新已下载页')}
              </button>
            ) : data ? (
              <a
                className="chip"
                href={api.downloadExportUrl(taskId, 'raw')}
                download
                onClick={(event) => {
                  if (isAndroidTauri() && downloadAndroidFile(api.downloadExportUrl(taskId, 'raw'), taskId, '')) {
                    event.preventDefault();
                  }
                }}
              >
                {t('保存文件')}
              </a>
            ) : null}
          </div>
        </div>
        {data?.incomplete && !isImmersiveReader ? (
          <p className="offline-doc-incomplete-note" role="status">
            {t('正在边下边读，新页面下载完成后可点击刷新加载。')}
          </p>
        ) : null}
        {state.error ? (
          <div className="offline-reader-state">
            <Notice error={state.error} />
            <button type="button" className="chip" onClick={state.reload}>
              {t('重试本地内容')}
            </button>
          </div>
        ) : !data ? (
          <p className="offline-reader-state" role="status">
            {t('正在读取本地文件…')}
          </p>
        ) : (
          <OfflineReader key={taskId} content={data} />
        )}
      </section>
    </ReadingChrome>
  );
}

export function OfflineReader({content, onFailure, active = true, requestedPage = 0}: {
  content: OfflineContent; onFailure?: () => void; active?: boolean; requestedPage?: number;
}) {
  const navigate = useContext(AppNavigate);
  const sourceCatalog = useContext(SourceCatalog);
  const sourceNames = useContext(SourceNames);
  const prefs = usePreferences();
  const [lightboxIndex, setLightboxIndex] = useState<number>();
  const offlineReferer = useMemo(
    () => resolveSourceReferer(content.sourceUrl, content.source, sourceCatalog.data),
    [content.sourceUrl, content.source, sourceCatalog.data],
  );
  const offlineArticleImages = useMemo<LightboxMediaItem[]>(
    () =>
      (content.blocks ?? [])
        .map((block, index) => (block.type === 'image' ? { id: String(index), type: 'image' as const, url: block.url } : null))
        .filter((item): item is NonNullable<typeof item> => item !== null),
    [content.blocks],
  );
  const articleTitle = content.workTitle || content.title || '';
  const articleSubTitle = content.title && content.title !== articleTitle ? content.title : '';
  const sourceDisplayName = sourceNames[content.source] ?? content.source;
  const privateMode = prefs.ready ? prefs.settings.incognito === true : undefined;
  const privacy = useRef(privateMode);
  privacy.current = privateMode;
  const privacyGeneration = useRef(0);
  const initial = useRef(requestedPage > 0 && content.pages.length
    ? { ...content, pageProgress: content.pages[Math.min(requestedPage, content.pages.length) - 1]!.index }
    : content).current;
  const version = useRef(initial.version);
  const queue = useRef(Promise.resolve());
  const lastPage = useRef(initial.pageProgress);
  const lastPosition = useRef(initial.videoPosition);
  const [error,setError] = useState('');
  const save = useCallback((progress:OfflineProgress, generation?: number) => {
    if (!version.current || sharedStateStore.getSnapshot().incognito) return;
    queue.current = queue.current.then(async () => {
      if ((generation !== undefined && generation !== privacyGeneration.current) || sharedStateStore.getSnapshot().incognito ||
        (progress.page !== undefined && (privacy.current !== false || progress.page === lastPage.current))
        || (progress.position !== undefined && progress.position === lastPosition.current)) return;
      try {
        const saved = await api.saveHistory(initial.source,initial.workId,initial.chapterId,{...progress,version:version.current});
        if (saved.saved) {
          version.current = saved.version;
          if (progress.page !== undefined) lastPage.current = progress.page;
          if (progress.position !== undefined) lastPosition.current = progress.position;
        }
        setError('');
      } catch(reason) {
        const remoteVersion = reason instanceof ApiError && reason.status === 409 ? (reason.details as {version?:number} | undefined)?.version : undefined;
        if (typeof remoteVersion === 'number') {
          version.current = remoteVersion;
        }
        setError(t('进度保存失败：') + message(reason));
      }
    });
  },[initial]);
  const mediaProgress = useCallback(({position,duration}:ProgressState) => save({position,duration}),[save]);
  const decoded = useRef(new Map<number, {url: string; image: HTMLImageElement}>());
  const pendingPage = useRef<{page: LocalPage; generation: number} | null>(null);
  const selectedPage = useRef(initial.pages.find(page => page.index === initial.pageProgress) ?? initial.pages[0]);
  // This page is only a UI hint; it never enters the write queue without another user action.
  const needsChoice = useRef<LocalPage | null>(null);
  const [choice, setChoice] = useState<'waiting' | 'confirm'>();
  const readyPage = useCallback((page: LocalPage) => {
    const current = selectedPage.current;
    const entry = decoded.current.get(page.index);
    return current?.index === page.index && current.url === page.url && entry?.url === page.url &&
      entry.image.isConnected && entry.image.complete && entry.image.naturalWidth > 0;
  }, []);
  const refreshChoice = useCallback(() => {
    const page = needsChoice.current;
    if (privacy.current === true || sharedStateStore.getSnapshot().incognito === true) needsChoice.current = null;
    setChoice(!needsChoice.current || !page ? undefined : privacy.current !== false ? 'waiting' :
      readyPage(page) ? 'confirm' : undefined);
  }, [readyPage]);
  // A user retry may start a new intent after settings resynchronized. A background load never does.
  const userRetry = (page: LocalPage) => {
    const selected = selectedPage.current;
    if (!selected || selected.index !== page.index || selected.url !== page.url ||
        privacy.current !== false || sharedStateStore.getSnapshot().incognito === true) return;
    needsChoice.current = null;
    setChoice(undefined);
    pendingPage.current = {page, generation: privacyGeneration.current};
  };
  const invalidatePending = useCallback(() => {
    if (pendingPage.current) needsChoice.current = pendingPage.current.page;
    privacyGeneration.current++;
    pendingPage.current = null;
    refreshChoice();
  }, [refreshChoice]);
  const saveDecodedPage = useCallback(() => {
    if (privacy.current === true || sharedStateStore.getSnapshot().incognito === true) {
      invalidatePending();
      return;
    }
    refreshChoice();
    if (privacy.current !== false) return;
    const pending = pendingPage.current;
    if (!pending || pending.generation !== privacyGeneration.current) return;
    const page = pending.page;
    if (!readyPage(page)) return;
    pendingPage.current = null;
    save({page: page.index, pageCount: Math.max(page.index + 1, content.totalCount ?? content.pages.length)}, pending.generation);
  }, [save, invalidatePending, readyPage, refreshChoice, content.totalCount, content.pages.length]);
  const confirmCurrentPage = () => {
    const page = needsChoice.current;
    if (!page || privacy.current !== false || sharedStateStore.getSnapshot().incognito === true || !readyPage(page)) return;
    userRetry(page);
    saveDecodedPage();
  };
  useEffect(() => {
    // Remote settings updates can be coalesced: never revive the old selection after private -> normal.
    const onInvalidate = (event: Event) => {
      const detail = (event as CustomEvent<{path?: string; keys?: string[]; eventTypes?: string[]}>).detail;
      if (detail?.eventTypes?.some(type => type === 'account.updated' || type === 'sync.required') ||
          (detail?.path === '/api/v1/settings' && detail.keys?.includes('incognito'))) invalidatePending();
    };
    window.addEventListener('hp:server-update', onInvalidate);
    window.addEventListener('hp:committed', onInvalidate);
    return () => {
      privacyGeneration.current++;
      pendingPage.current = null;
      needsChoice.current = null;
      window.removeEventListener('hp:server-update', onInvalidate);
      window.removeEventListener('hp:committed', onInvalidate);
    };
  }, [invalidatePending]);
  useEffect(() => {
    saveDecodedPage();
    const unsubscribe = sharedStateStore.subscribe(saveDecodedPage);
    return () => { unsubscribe(); };
  }, [privateMode, saveDecodedPage]);
  // A fetched neighbour is not a read page. A page change may also precede its own decode.
  const imageState = (page: LocalPage, image: HTMLImageElement, ready: boolean) => {
    if (!image.isConnected) return;
    if (ready) {
      decoded.current.set(page.index, {url: page.url, image});
      saveDecodedPage();
    } else if (decoded.current.get(page.index)?.image === image) {
      decoded.current.delete(page.index);
      refreshChoice();
    }
  };
  const firstPage = Math.max(0,content.pages.findIndex(page => page.index === initial.pageProgress));
  return <>
          <Notice error={error} />
          {choice && privateMode !== true && sharedStateStore.getSnapshot().incognito !== true ? <p role="status" className="action-row offline-progress-choice">
            {t('进度尚未保存')}
            {choice === 'confirm' ? <button type="button" className="chip" onClick={confirmCurrentPage}>{t('保存')}</button> : null}
          </p> : null}
          {content.previewOnly ? <p className="offline-doc-preview-note" role="status">{t('仅原站公开预览')}</p> : null}
          {content.blocks ? (
            <article className="article-reader editorial-article offline-article-reader">
              {articleTitle ? (
                <header className="article-hero">
                  <div className="article-hero-meta">
                    <span className="article-source-label">{sourceDisplayName}</span>
                    {articleSubTitle ? <span>{articleSubTitle}</span> : null}
                    {offlineArticleImages.length > 0 ? (
                      <button type="button" className="article-gallery-jump" onClick={() => setLightboxIndex(0)}>
                        {t('通览全部图片')} ({offlineArticleImages.length})
                      </button>
                    ) : null}
                  </div>
                  <h1>{articleTitle}</h1>
                </header>
              ) : null}
              <div className="article-body">
                {content.blocks.map((block, index) =>
                  block.type === 'text' ? (
                    <p key={index} className="article-text offline-post-text">
                      {renderLinkedText(block.text, offlineReferer)}
                    </p>
                  ) : block.type === 'image' ? (
                    <button
                      key={index}
                      type="button"
                      className="article-media-open"
                      aria-label={t('查看正文图片 ') + (index + 1)}
                      onClick={() => {
                        const pos = offlineArticleImages.findIndex((item) => item.id === String(index));
                        if (pos >= 0) setLightboxIndex(pos);
                      }}
                    >
                      <LocalImage onFailure={onFailure} page={{ index, url: block.url }} />
                    </button>
                  ) : (
                    <div className="article-video-block" key={index}>
                      <OfflineMedia active={active} onFailure={onFailure} url={block.url} audio={false} />
                    </div>
                  ),
                )}
              </div>
              {lightboxIndex !== undefined && offlineArticleImages.length > 0 ? (
                <MediaLightboxModal
                  open
                  title={articleTitle || undefined}
                  items={offlineArticleImages}
                  index={lightboxIndex}
                  onIndexChange={setLightboxIndex}
                  onClose={() => setLightboxIndex(undefined)}
                />
              ) : null}
            </article>
          ) : null}
          {content.mediaUrl ? <OfflinePlayback active={active} onFailure={onFailure} content={content} position={initial.videoPosition} onProgress={mediaProgress} /> : null}
          {content.mediaKind === 'novel' && (content.paragraphs?.length || content.content) ? (
            <NovelReader
              reader={{
                source: content.source,
                workId: content.workId,
                chapterId: content.chapterId,
                workTitle: content.workTitle,
                title: content.title,
                paragraphs: content.paragraphs,
                content: content.content,
              }}
              initialOffset={initial.pageProgress ?? 0}
              onOffsetChange={(offset) => save({ page: offset, pageCount: content.content?.length ?? 0 })}
              navigate={navigate}
              workHref={
                content.originSource && content.originWorkId
                  ? '/work/' + [content.originSource, content.originWorkId].map(encodeURIComponent).join('/')
                  : '/work/' + [content.source, content.workId].map(encodeURIComponent).join('/')
              }
            />
          ) : content.paragraphs ? (
            <article className="chapter-text" style={{ maxWidth: '70ch', marginInline: 'auto' }}>
              {content.paragraphs.map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
            </article>
          ) : null}
          {content.pages.length ? (
            <div className="reader-canvas offline-image-reader">
              <ImageReaderLayout
                key={JSON.stringify([content.source,content.workId])} source={content.source} workId={content.workId}
                count={content.pages.length} initialPage={firstPage}
                offline
                pageTransform={index => content.pages[index]?.transform}
                pageNumber={index => content.pages[index]!.index}
                onPageChange={index => {
                  const page = content.pages[index]!;
                  selectedPage.current = page;
                  const privateNow = privacy.current === true || sharedStateStore.getSnapshot().incognito === true;
                  needsChoice.current = !privateNow && privacy.current === undefined ? page : null;
                  pendingPage.current = !privateNow && privacy.current === false
                    ? {page, generation: privacyGeneration.current} : null;
                  saveDecodedPage();
                }}
                renderPage={(index, pageActive, cropMargins) => (
                  <LocalImage
                    onFailure={onFailure}
                    key={content.pages[index]!.url + String(cropMargins)}
                    page={content.pages[index]!}
                    active={active && pageActive}
                    windowed
                    cropMargins={cropMargins}
                    onImageState={imageState}
                    onUserRetry={userRetry}
                  />
                )}
              />
            </div>
          ) : null}
          {content.files
            .filter((file) => !content.blocks && ['script', 'subtitle', 'attachment'].includes(file.kind))
            .map((file) => (
              <p key={file.id}>
                <a
                  href={file.url}
                  download
                  onClick={(event) => {
                    if (isAndroidTauri() && downloadAndroidFile(file.url)) {
                      event.preventDefault();
                    }
                  }}
                >
                  {file.kind === 'subtitle' ? t('保存字幕') : file.kind === 'attachment' ? t('保存附件') : t('保存台本')}
                </a>
              </p>
            ))}
  </>;
}

export function LibraryManagement() {
  const categories = useContext(CategoryCatalog);
  const history = useResource<{ items: HistoryEntry[] }>('/history?limit=200');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();

      history.reload();
      setNotice(t('已保存。'));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="library-management" tabIndex={-1} className="section-block" aria-label={t('分类与历史管理')}>
      <h2>{t('分类管理')}</h2>
      <form
        className="form-row"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await write('/categories', 'POST', { name: name.trim() });
            setName('');
          });
        }}
      >
        <label>
          {t('新分类名称')}
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={128} required disabled={busy} />
        </label>
        <button className="primary-link" disabled={busy || !name.trim()}>
          {t('创建分类')}
        </button>
      </form>
      <Notice error={error || (categories.error ? message(categories.error) : '') || history.error} notice={notice} />
      <ul className="chapter-list">
        {categories.items.map((category, index) => (
          <li key={category.id} style={{ padding: 16 }}>
            <form
              className="form-row"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() =>
                  write('/categories/' + encodeURIComponent(category.id), 'PATCH', {
                    name: (drafts[category.id] ?? category.name).trim(),
                    version: category.version,
                  }),
                );
              }}
            >
              <label>
                {t('分类名称')}
                <input
                  aria-label={t('分类名称 ') + category.name}
                  value={drafts[category.id] ?? category.name}
                  maxLength={128}
                  disabled={busy}
                  onChange={(event) => setDrafts((value) => ({ ...value, [category.id]: event.target.value }))}
                />
              </label>
              <button
                className="chip"
                aria-label={t('保存分类') + ' ' + category.name}
                disabled={
                  busy ||
                  !(drafts[category.id] ?? category.name).trim() ||
                  (drafts[category.id] ?? category.name).trim() === category.name
                }
              >
                {t('保存分类')}
              </button>
            </form>
            <div className="action-row">
              <button
                className="chip"
                aria-label={t('上移') + ' ' + category.name}
                disabled={busy || index === 0}
                onClick={() =>
                  void run(() =>
                    write('/categories/' + encodeURIComponent(category.id), 'PATCH', {
                      moveBefore: categories.items[index - 1].id,
                      previousVersion: categories.items[index - 1].version,
                      version: category.version,
                    }),
                  )
                }
              >
                {t('上移')}
              </button>
              <button
                className="chip danger-action"
                aria-label={t('删除') + ' ' + category.name}
                disabled={busy}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: t('删除分类“') + category.name + t('”？作品、收藏和下载都会保留。'),
                    confirmLabel: t('删除'),
                    danger: true,
                  });
                  if (ok) void run(() => write('/categories/' + encodeURIComponent(category.id), 'DELETE', { version: category.version }));
                }}
              >
                {t('删除')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {!categories.loading && !categories.error && !categories.items.length ? <p>{t('还没有分类，创建后可在作品中归类。')}</p> : null}

      <h2>{t('历史管理')}</h2>
      <p>{t('删除访问记录不会删除收藏或下载文件。')}</p>
      <ul className="chapter-list">
        {history.data?.items.map((item) => {
          const id = historyScopeKey(item);
          return (
            <li key={id} className="library-mgmt-history-row">
              <label className="library-mgmt-history-check">
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  disabled={busy}
                  onChange={(event) =>
                    setSelected((value) => (event.target.checked ? [...value, id] : value.filter((k) => k !== id)))
                  }
                />
                <span className="meta-code-tag">{item.source}</span>
                <span className="library-mgmt-history-title">{item.workTitle ?? item.chapterTitle ?? item.workId}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="action-row">
        <button
          className="chip danger-action"
          disabled={busy || !selected.length}
          onClick={async () => {
            const ok = await confirmAction({
              title: t('删除所选访问记录？收藏、已读状态和下载文件都会保留。'),
              confirmLabel: t('删除'),
              danger: true,
            });
            if (ok) {
              void run(async () => {
                await api.deleteHistoryEntries(selected);
                changed();
                setSelected([]);
              });
            }
          }}
        >
          {t('删除所选历史（')}
          {selected.length}）
        </button>
        <button
          className="chip danger-action"
          disabled={busy}
          onClick={async () => {
            const ok = await confirmAction({
              title: t('清空全部访问历史？此操作不删除收藏或下载。'),
              confirmLabel: t('清空历史'),
              danger: true,
            });
            if (ok) void run(() => write('/history', 'DELETE', { all: true }));
          }}
        >
          {t('清空历史')}
        </button>
      </div>
    </section>
  );
}

type UpdateEvent = {
  event_id: string;
  key?: string;
  source: string;
  kind?: string;
  mediaKind?: string;
  category?: string;
  title?: string;
  summary?: string;
  author?: string;
  contentId?: string;
  content_id?: string;
  workId?: string;
  chapterId?: string;
  unread: number;
  targets: string[];
  targetLabels?: string[];
  tags?: unknown;
  authors?: string[];
  blocked?: boolean;
  blockedReason?: string;
  coverAuthorization?: MediaTokenRequest;
  observed_at?: string | null;
  createdAt?: number;
};

const SUB_UPDATES_VIEW_KEY = 'hp:sub-updates-view';

function formatRelativeTime(isoOrMs: string | number | null | undefined, locale: string): string {
  if (!isoOrMs) return '';
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  try {
    const rtf = new Intl.RelativeTimeFormat(locale || 'zh-CN', { numeric: 'auto' });
    if (abs < 60) return rtf.format(Math.trunc(diffSec / 1), 'second');
    if (abs < 3600) return rtf.format(Math.trunc(diffSec / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.trunc(diffSec / 3600), 'hour');
    if (abs < 2592000) return rtf.format(Math.trunc(diffSec / 86400), 'day');
    return new Date(ts).toLocaleDateString(locale || 'zh-CN', { month: 'short', day: 'numeric' });
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}

function updateDestination(item: UpdateEvent) {
  const id = item.contentId ?? item.content_id ?? '';
  if (item.kind === 'chapter' && item.workId && item.chapterId) {
    return '/work/' + [item.source, item.workId].map(encodeURIComponent).join('/') + '?chapter=' + encodeURIComponent(item.chapterId);
  }
  if (item.kind === 'post') return '/post/' + [item.source, id].map(encodeURIComponent).join('/');
  return '/work/' + [item.source, item.workId ?? id].map(encodeURIComponent).join('/');
}

export function SubscriptionEventDestination({ id, navigate }: { id: string; navigate: (url: string, replace?: boolean) => void }) {
  const state = useResource<{ items: UpdateEvent[] }>('/subscription-events?' + new URLSearchParams({ eventId: id, limit: '1' }));
  const item = state.data?.items.find(row => row.event_id === id);
  useEffect(() => {
    if (item) openSubscription(updateDestination(item), item.unread ? id : undefined, navigate, true);
  }, [id, item, navigate]);
  if (state.error || (state.data && !item)) return <section>
    <Notice error={state.error || t('内容不存在或已被删除')} />
    {state.error && <button type="button" onClick={state.reload}>{t('重试')}</button>}
    <a
      href="/subscriptions?view=updates"
      onClick={(event) => navigateClick(event, navigate, '/subscriptions?view=updates')}
    >
      {t('订阅更新')}
    </a>
  </section>;
  return <p role="status">{t('正在读取更新…')}</p>;
}

export function SubscriptionUpdates({
  navigate,
  sources = [],
  unreadTotal,
  settings = {},
  onSettingsUpdated,
  onOpenBlockRules,
}: {
  navigate: (url: string, replace?: boolean) => void;
  sources?: Source[];
  unreadTotal?: number;
  settings?: Record<string, unknown>;
  onSettingsUpdated?: (next: Record<string, unknown>) => void;
  onOpenBlockRules?: () => void;
}) {
  const language = useLanguage();
  const sourceNames = useContext(SourceNames);
  const route = new URLSearchParams(location.search);
  const cursor = route.get('cursor');
  const unreadOnly = route.get('unread') === '1';
  const [showBlocked, setShowBlocked] = useState(false);
  const [quickBlockItem, setQuickBlockItem] = useState<{
    source: string;
    workId?: string;
    title?: string;
    author?: string;
  } | null>(null);
  const [actionTarget, setActionTarget] = useState<{
    item: UpdateEvent;
    eventId: string;
    href: string;
    label: string;
    sourceName: string;
    category: string;
    brandColor?: string;
    targetBadge: string;
    relTime: string;
    isUnread: boolean;
    isBlockedPreview: boolean;
  } | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const pressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const actionOpenedAtRef = useRef(0);

  const cancelLongPress = useCallback(() => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  useBackDismissable(Boolean(actionTarget), () => setActionTarget(null));
  useBackDismissable(moreMenuOpen, () => setMoreMenuOpen(false));
  useBackDismissable(sourcePickerOpen, () => setSourcePickerOpen(false));
  useBackDismissable(selectMode, () => {
    setSelectMode(false);
    setSelectedIds([]);
  });

  useEffect(() => {
    if (!actionTarget) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActionTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actionTarget]);

  const query = new URLSearchParams({ limit: '100' });
  if (cursor) query.set('cursor', cursor);
  if (unreadOnly) query.set('unread', '1');
  if (showBlocked) query.set('includeBlocked', '1');
  const state = useResource<{ items: UpdateEvent[]; nextCursor: string | null; blockedCount?: number }>('/subscription-events?' + query);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      const saved = window.localStorage.getItem(SUB_UPDATES_VIEW_KEY);
      return saved === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const switchView = (next: 'grid' | 'list') => {
    setViewMode(next);
    try {
      window.localStorage.setItem(SUB_UPDATES_VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  };
  const page = (next: string | null = null, unread = unreadOnly) => {
    const params = new URLSearchParams({ view: 'updates' });
    if (next) params.set('cursor', next);
    if (unread) params.set('unread', '1');
    navigate('/subscriptions?' + params, true);
  };

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      state.reload();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (item?: UpdateEvent) => {
    const confirmed = await confirmAction({
      title: t(item ? '删除订阅更新' : '清空订阅更新'),
      description: item?.title || t('仅删除更新记录，保留订阅和已检查状态，不会重复推送已发现的内容。'),
      confirmLabel: t(item ? '删除' : '清空'), danger: true,
    });
    if (confirmed) await run(() => write('/subscription-events', 'DELETE', item ? { eventId: item.event_id } : { all: true }));
  };
  const removeSelected = async (ids: string[]) => {
    if (!ids.length) return;
    const confirmed = await confirmAction({
      title: t('删除订阅更新'),
      description: `${t('已选 {count}', { count: ids.length })} · ${t('仅删除更新记录，保留订阅和已检查状态，不会重复推送已发现的内容。')}`,
      confirmLabel: t('删除'),
      danger: true,
    });
    if (!confirmed) return;
    await run(async () => {
      for (const id of ids) {
        await request('/api/v1/subscription-events', {
          method: 'DELETE',
          body: JSON.stringify({ eventId: id, requestKey: key() }),
        });
      }
      changed();
      setSelectedIds([]);
      setSelectMode(false);
    });
  };
  const markSelectedRead = async (ids: string[]) => {
    if (!ids.length) return;
    await run(async () => {
      await api.readEvents(ids);
      setSelectedIds([]);
      setSelectMode(false);
    });
  };
  const toggleSelected = useCallback((id: string) => {
    if (!id) return;
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }, []);

  const rawItems = state.data?.items ?? [];
  const evaluated = useMemo(
    () =>
      rawItems.map((item) => {
        const localReason = matchSubscriptionBlockReason(item, settings);
        const reason =
          localReason ?? (item.blocked === true ? item.blockedReason || t('屏蔽词') : null);
        return { item, blockedReason: reason };
      }),
    [rawItems, settings],
  );
  const clientBlockedCount = useMemo(
    () => evaluated.filter((entry) => entry.blockedReason !== null).length,
    [evaluated],
  );
  const hiddenCount = showBlocked
    ? clientBlockedCount
    : Math.max(state.data?.blockedCount ?? 0, clientBlockedCount);
  const allEntries = useMemo(
    () => (showBlocked ? evaluated : evaluated.filter((entry) => entry.blockedReason === null)),
    [evaluated, showBlocked],
  );
  const allItems = useMemo(() => allEntries.map((entry) => entry.item), [allEntries]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source, s])), [sources]);
  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of allItems) counts.set(item.source, (counts.get(item.source) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [allItems]);
  useEffect(() => {
    if (sourceFilter && !sourceCounts.some(([src]) => src === sourceFilter)) setSourceFilter('');
  }, [sourceFilter, sourceCounts]);
  const visibleEntries = useMemo(
    () => (sourceFilter ? allEntries.filter(({ item }) => item.source === sourceFilter) : allEntries),
    [allEntries, sourceFilter],
  );
  const visible = useMemo(() => visibleEntries.map((entry) => entry.item), [visibleEntries]);
  const visibleIds = useMemo(
    () => visible.map((item) => item.event_id ?? item.key ?? '').filter(Boolean),
    [visible],
  );
  useEffect(() => {
    if (!selectMode) return;
    const valid = new Set(visibleIds);
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [selectMode, visibleIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedUnreadIds = useMemo(
    () =>
      visible
        .filter((item) => {
          const id = item.event_id ?? item.key ?? '';
          return id && selectedSet.has(id) && Boolean(item.unread);
        })
        .map((item) => item.event_id ?? item.key ?? ''),
    [visible, selectedSet],
  );
  const allSelected = visibleIds.length > 0 && selectedIds.length === visibleIds.length;
  const hasUnread = (unreadTotal ?? 0) > 0 || allItems.some((item) => Boolean(item.unread));
  const hasMoreActions = hasUnread || allItems.length > 0;

  return (
    <section className={`section-block sub-feed-section${selectMode ? ' is-selecting' : ''}`} aria-label={t('更新内容')}>
      <div className="sub-feed-toolbar">
        <div className="sub-feed-heading">
          <h2>{t('更新内容')}</h2>
          {allItems.length > 0 ? <span className="sub-feed-count">{visible.length}</span> : null}
        </div>
        <div className="sub-feed-controls">
          <button
            type="button"
            className={`chip sub-feed-filter-chip ${unreadOnly ? 'active' : ''}`}
            aria-pressed={unreadOnly}
            onClick={() => page(null, !unreadOnly)}
          >
            {t('仅看未读')}
          </button>
          <div className="sub-feed-view-switch" role="group" aria-label={t('视图')}>
            <button
              type="button"
              className={`sub-feed-icon-btn ${viewMode === 'grid' ? 'active' : ''}`}
              aria-pressed={viewMode === 'grid'}
              aria-label={t('卡片视图')}
              title={t('卡片视图')}
              onClick={() => switchView('grid')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
                <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
                <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
                <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
              </svg>
            </button>
            <button
              type="button"
              className={`sub-feed-icon-btn ${viewMode === 'list' ? 'active' : ''}`}
              aria-pressed={viewMode === 'list'}
              aria-label={t('信息流')}
              title={t('信息流')}
              onClick={() => switchView('list')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <path d="M4 6.5h16M4 12h16M4 17.5h12" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          {hasMoreActions ? (
            <button
              type="button"
              className="sub-feed-icon-btn sub-feed-more-trigger"
              aria-label={t('更多操作')}
              title={t('更多操作')}
              aria-haspopup="dialog"
              aria-expanded={moreMenuOpen}
              disabled={busy}
              onClick={() => setMoreMenuOpen(true)}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5.5" cy="12" r="1.75" />
                <circle cx="12" cy="12" r="1.75" />
                <circle cx="18.5" cy="12" r="1.75" />
              </svg>
            </button>
          ) : null}
        </div>
      </div>

      {sourceCounts.length > 1 ? (
        <div className="sub-feed-source-bar">
          <div className="sub-feed-source-filter" role="tablist" aria-label={t('来源')}>
            <button
              type="button"
              role="tab"
              aria-selected={!sourceFilter}
              className={`chip sub-feed-source-pill ${!sourceFilter ? 'active' : ''}`}
              onClick={() => setSourceFilter('')}
            >
              <span>{t('全部')}</span>
              <small>{allItems.length}</small>
            </button>
            {sourceCounts.map(([src, count]) => {
              const meta = sourceMap.get(src);
              const name = sourceNames[src] ?? String(meta?.manifest?.name ?? src);
              return (
                <button
                  key={src}
                  type="button"
                  role="tab"
                  aria-selected={sourceFilter === src}
                  className={`chip sub-feed-source-pill ${sourceFilter === src ? 'active' : ''}`}
                  onClick={() => setSourceFilter((cur) => (cur === src ? '' : src))}
                >
                  <SourceAvatar
                    sourceKey={src}
                    name={name}
                    category={String(meta?.manifest?.category ?? '')}
                    brandColor={meta?.manifest?.color}
                    size="sm"
                  />
                  <span>{name}</span>
                  <small>{count}</small>
                </button>
              );
            })}
          </div>
          {sourceCounts.length >= 3 ? (
            <button
              type="button"
              className={`sub-feed-source-picker-btn${sourceFilter ? ' has-filter' : ''}`}
              aria-label={t('筛选来源')}
              title={t('筛选来源')}
              onClick={() => setSourcePickerOpen(true)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M3 6h18M6 12h12M10 18h4" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </div>
      ) : null}

      {hiddenCount > 0 || showBlocked ? (
        <div className="sub-block-banner" role="status">
          <span className="sub-block-banner-text">
            {showBlocked
              ? t('当前临时显示 {count} 条已屏蔽更新', { count: hiddenCount })
              : t('已按屏蔽词隐藏 {count} 条更新', { count: hiddenCount })}
          </span>
          <div className="sub-block-banner-actions">
            <button
              type="button"
              className="chip"
              onClick={() => setShowBlocked((prev) => !prev)}
            >
              {showBlocked ? t('隐藏已屏蔽') : t('显示已屏蔽')}
            </button>
            {onOpenBlockRules ? (
              <button type="button" className="chip" onClick={onOpenBlockRules}>
                {t('管理屏蔽词')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <Notice error={error || state.error} />
      {!state.data && !state.error ? <p role="status">{t('正在读取更新…')}</p> : null}
      {state.data && !visible.length && hiddenCount === 0 ? <p className="muted">{t('建立基线后，新发现的内容会显示在这里。')}</p> : null}

      {visibleEntries.length > 0 ? (
        <div className={`sub-feed-list ${viewMode === 'grid' ? 'is-grid' : 'is-stream'}`}>
          {visibleEntries.map(({ item, blockedReason }, idx) => {
            const eventId = item.event_id ?? item.key ?? '';
            const href = updateDestination(item);
            const label = item.title || item.contentId || item.content_id || '';
            const meta = sourceMap.get(item.source);
            const sourceName = sourceNames[item.source] ?? String(meta?.manifest?.name ?? item.source);
            const brandColor = typeof meta?.manifest?.color === 'string' ? meta.manifest.color : undefined;
            const category = item.category ?? String(meta?.manifest?.category ?? '');
            const mediaKind = item.mediaKind ?? String(meta?.manifest?.type ?? '');
            const targetLabels = Array.isArray(item.targetLabels) ? item.targetLabels.filter(Boolean) : [];
            const targetBadge = targetLabels[0] ?? '';
            const relTime = formatRelativeTime(item.observed_at ?? item.createdAt, language);
            const isUnread = Boolean(item.unread);
            const isBlockedPreview = Boolean(blockedReason);
            const hasCover = Boolean(item.coverAuthorization);
            const showMedia = viewMode === 'grid' || hasCover;
            const isSelected = selectMode && Boolean(eventId) && selectedSet.has(eventId);
            const linkHref = isUnread
              ? '/subscriptions?' + new URLSearchParams({ view: 'updates', open: eventId })
              : href;
            const secondaryLine = [
              targetBadge,
              item.author && item.author !== targetBadge && !targetBadge.includes(item.author) ? item.author : '',
            ]
              .filter(Boolean)
              .join(' · ');

            const openActionPopover = () => {
              actionOpenedAtRef.current = Date.now();
              setActionTarget({
                item,
                eventId,
                href,
                label,
                sourceName,
                category,
                brandColor,
                targetBadge,
                relTime,
                isUnread,
                isBlockedPreview,
              });
            };

            const onCardPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
              if (event.button !== 0 || selectMode) return;
              if ((event.target as HTMLElement | null)?.closest('button')) return;
              cancelLongPress();
              pressOriginRef.current = { x: event.clientX, y: event.clientY };
              pressTimerRef.current = window.setTimeout(() => {
                pressTimerRef.current = null;
                pressOriginRef.current = null;
                suppressClickIdRef.current = eventId || href;
                if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                  try {
                    navigator.vibrate(12);
                  } catch {
                    /* ignore */
                  }
                }
                openActionPopover();
              }, 420);
            };

            const onCardPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
              if (!pressOriginRef.current) return;
              const dx = event.clientX - pressOriginRef.current.x;
              const dy = event.clientY - pressOriginRef.current.y;
              if (dx * dx + dy * dy > 100) cancelLongPress();
            };

            return (
              <article
                key={eventId || href}
                className={`sub-feed-card${isUnread ? ' is-unread' : ' is-read'}${hasCover ? ' has-cover' : ' no-cover'}${isBlockedPreview ? ' is-blocked-preview' : ''}${isSelected ? ' is-selected' : ''}${idx >= 12 ? ' is-deferred' : ''}`}
                onPointerDown={onCardPointerDown}
                onPointerMove={onCardPointerMove}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onContextMenu={(event) => {
                  if (selectMode) return;
                  event.preventDefault();
                  cancelLongPress();
                  openActionPopover();
                }}
              >
                {showMedia ? (
                  <div
                    className={`sub-feed-media${hasCover ? '' : ' is-placeholder'}`}
                    style={!hasCover && brandColor ? ({ '--sub-brand': brandColor } as React.CSSProperties) : undefined}
                  >
                    {item.coverAuthorization ? (
                      <CoverImage
                        authorization={item.coverAuthorization}
                        alt=""
                        className="cover-image"
                        retryLabel={t('重试封面')}
                        scope="cards"
                      />
                    ) : (
                      <div className="sub-feed-placeholder">
                        <SourceAvatar
                          sourceKey={item.source}
                          name={sourceName}
                          category={category}
                          brandColor={brandColor}
                          size="lg"
                        />
                        <span className="sub-feed-placeholder-kind">
                          <MediaPlaceholderIcon mediaKind={mediaKind} category={category} />
                          {targetBadge ? <em>{targetBadge}</em> : null}
                        </span>
                      </div>
                    )}
                    {selectMode ? (
                      <span
                        className={`sub-feed-select-badge${isSelected ? ' is-checked' : ''}`}
                        aria-hidden="true"
                      >
                        {isSelected ? (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M5 13l4 4L19 7" />
                          </svg>
                        ) : null}
                      </span>
                    ) : isUnread ? (
                      <span className="sub-feed-unread-pill" aria-label={t('未读')}>
                        <i aria-hidden="true" />
                        {t('未读')}
                      </span>
                    ) : null}
                    {!selectMode ? (
                      <button
                        type="button"
                        className="sub-feed-card-more"
                        aria-label={`${t('更多操作')} · ${label}`}
                        title={t('更多操作')}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          openActionPopover();
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="5.5" cy="12" r="1.9" />
                          <circle cx="12" cy="12" r="1.9" />
                          <circle cx="18.5" cy="12" r="1.9" />
                        </svg>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="sub-feed-body">
                  <header className="sub-feed-meta">
                    <span className="sub-feed-source-tag">
                      <SourceAvatar
                        sourceKey={item.source}
                        name={sourceName}
                        category={category}
                        brandColor={brandColor}
                        size="sm"
                      />
                      <strong>{sourceName}</strong>
                    </span>
                    {!showMedia && selectMode ? (
                      <span
                        className={`sub-feed-select-inline${isSelected ? ' is-checked' : ''}`}
                        aria-hidden="true"
                      >
                        {isSelected ? (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M5 13l4 4L19 7" />
                          </svg>
                        ) : null}
                      </span>
                    ) : !showMedia && isUnread ? (
                      <span className="sub-feed-inline-unread" aria-label={t('未读')}>
                        <i aria-hidden="true" />
                        {t('未读')}
                      </span>
                    ) : null}
                    {relTime ? (
                      <time className="sub-feed-time" dateTime={item.observed_at ?? undefined}>
                        {relTime}
                      </time>
                    ) : null}
                    {!showMedia && !selectMode ? (
                      <button
                        type="button"
                        className="sub-feed-inline-more"
                        aria-label={`${t('更多操作')} · ${label}`}
                        title={t('更多操作')}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          openActionPopover();
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="5.5" cy="12" r="1.9" />
                          <circle cx="12" cy="12" r="1.9" />
                          <circle cx="18.5" cy="12" r="1.9" />
                        </svg>
                      </button>
                    ) : null}
                  </header>

                  <h3 className="sub-feed-title">
                    <a
                      className="sub-feed-link"
                      href={linkHref}
                      title={label}
                      onClick={(event) => {
                        const keyId = eventId || href;
                        if (suppressClickIdRef.current === keyId) {
                          suppressClickIdRef.current = null;
                          event.preventDefault();
                          return;
                        }
                        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        if (selectMode) {
                          toggleSelected(eventId);
                          return;
                        }
                        openSubscription(href, isUnread ? eventId : undefined, navigate);
                      }}
                    >
                      {label}
                    </a>
                  </h3>

                  {secondaryLine ? (
                    <p className="sub-feed-subline" title={secondaryLine}>
                      {secondaryLine}
                    </p>
                  ) : null}
                  {viewMode === 'list' && item.summary ? (
                    <p className="sub-feed-summary">{item.summary}</p>
                  ) : null}
                  {isBlockedPreview ? (
                    <span className="sub-block-reason-pill" title={blockedReason ?? undefined}>
                      {t('命中屏蔽词：{rule}', { rule: blockedReason ?? '' })}
                    </span>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {cursor || state.data?.nextCursor ? (
        <div className="action-row sub-feed-pager">
          {cursor ? (
            <button
              type="button"
              className="chip"
              onClick={() => {
                const previous = history.state?.hpFrom;
                if (typeof previous === 'string' && previous.startsWith('/subscriptions?view=updates')) history.back();
                else page();
              }}
            >
              {t('上一页')}
            </button>
          ) : null}
          {state.data?.nextCursor ? (
            <button type="button" className="chip" onClick={() => page(state.data!.nextCursor)}>
              {t('下一页')}
            </button>
          ) : null}
        </div>
      ) : null}

      {selectMode ? (
        <div className="download-floating-bar sub-floating-bar" role="region" aria-label={t('批量选择')}>
          <span className="sub-floating-count">
            {t('已选 {count}', { count: selectedIds.length })}
          </span>
          <button
            type="button"
            className="chip"
            disabled={busy || !visibleIds.length}
            onClick={() => setSelectedIds(allSelected ? [] : [...visibleIds])}
          >
            {t(allSelected ? '取消全选' : '全选')}
          </button>
          {selectedUnreadIds.length > 0 ? (
            <button
              type="button"
              className="chip"
              disabled={busy}
              onClick={() => void markSelectedRead(selectedUnreadIds)}
            >
              {t('标为已读')}
            </button>
          ) : null}
          <button
            type="button"
            className="chip danger-action"
            disabled={busy || !selectedIds.length}
            onClick={() => void removeSelected(selectedIds)}
          >
            {t('删除')}
          </button>
          <button
            type="button"
            className="chip"
            disabled={busy}
            onClick={() => {
              setSelectMode(false);
              setSelectedIds([]);
            }}
          >
            {t('取消')}
          </button>
        </div>
      ) : null}

      {actionTarget ? (
        <div
          className="sub-action-overlay"
          role="presentation"
          onClick={() => {
            if (Date.now() - actionOpenedAtRef.current < 320) return;
            setActionTarget(null);
          }}
        >
          <div
            className="sub-action-popover"
            role="dialog"
            aria-modal="true"
            aria-label={actionTarget.label}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="sub-action-popover-head">
              <SourceAvatar
                sourceKey={actionTarget.item.source}
                name={actionTarget.sourceName}
                category={actionTarget.category}
                brandColor={actionTarget.brandColor}
                size="sm"
              />
              <div className="sub-action-popover-title-wrap">
                <strong className="sub-action-popover-title">{actionTarget.label}</strong>
                <span className="sub-action-popover-sub">
                  {[actionTarget.sourceName, actionTarget.targetBadge, actionTarget.relTime]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            </div>
            <div className="sub-action-popover-list">
              <button
                type="button"
                className="sub-action-item"
                onClick={() => {
                  const target = actionTarget;
                  setActionTarget(null);
                  openSubscription(target.href, target.isUnread ? target.eventId : undefined, navigate);
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M14 5h5v5M10 14 19 5M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{t('查看详情')}</span>
              </button>
              {actionTarget.isUnread ? (
                <button
                  type="button"
                  className="sub-action-item"
                  disabled={busy}
                  onClick={() => {
                    const id = actionTarget.eventId;
                    setActionTarget(null);
                    void run(() => api.readEvents([id]));
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="m5 12.5 4.2 4.2L19 7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{t('标为已读')}</span>
                </button>
              ) : null}
              {!actionTarget.isBlockedPreview ? (
                <button
                  type="button"
                  className="sub-action-item"
                  disabled={busy}
                  onClick={() => {
                    const target = actionTarget;
                    setActionTarget(null);
                    setQuickBlockItem({
                      source: target.item.source,
                      workId: target.item.workId ?? target.item.contentId ?? target.item.content_id,
                      title: target.label,
                      author: target.item.author,
                    });
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                    <circle cx="12" cy="12" r="8.5" />
                    <path d="m6.2 6.2 11.6 11.6" strokeLinecap="round" />
                  </svg>
                  <span>{t('屏蔽')}</span>
                </button>
              ) : null}
              {actionTarget.eventId ? (
                <button
                  type="button"
                  className="sub-action-item"
                  disabled={busy}
                  onClick={() => {
                    const id = actionTarget.eventId;
                    setActionTarget(null);
                    setSelectMode(true);
                    setSelectedIds([id]);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="3" />
                    <path d="m8.5 12 2.4 2.4L15.8 9.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{t('批量选择')}</span>
                </button>
              ) : null}
              <button
                type="button"
                className="sub-action-item is-danger"
                disabled={busy}
                onClick={() => {
                  const target = actionTarget;
                  setActionTarget(null);
                  void remove({ ...target.item, event_id: target.eventId });
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M4 7h16M9.5 4h5M9 11v6M15 11v6M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{t('删除')}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <AdaptiveSheet
        open={moreMenuOpen}
        title={t('更多操作')}
        closeLabel={t('取消')}
        onClose={() => setMoreMenuOpen(false)}
      >
        <div className="sub-sheet-actions">
          {hasUnread ? (
            <button
              type="button"
              className="sub-action-item"
              disabled={busy}
              onClick={() => {
                setMoreMenuOpen(false);
                void run(() => write('/subscription-events/read-all', 'POST'));
              }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m4 12.5 4 4L18 6.5M10 12.5l4 4L22 8.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t('全部标为已读')}</span>
            </button>
          ) : null}
          {visibleIds.length > 0 ? (
            <button
              type="button"
              className="sub-action-item"
              disabled={busy}
              onClick={() => {
                setMoreMenuOpen(false);
                setSelectMode((prev) => {
                  if (prev) setSelectedIds([]);
                  return !prev;
                });
              }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <rect x="4" y="4" width="16" height="16" rx="3" />
                <path d="m8.5 12 2.4 2.4L15.8 9.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t(selectMode ? '取消选择' : '批量选择')}</span>
            </button>
          ) : null}
          {allItems.length > 0 ? (
            <button
              type="button"
              className="sub-action-item is-danger"
              disabled={busy}
              onClick={() => {
                setMoreMenuOpen(false);
                void remove();
              }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <path d="M4 7h16M9.5 4h5M9 11v6M15 11v6M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t('清空订阅更新')}</span>
            </button>
          ) : null}
        </div>
      </AdaptiveSheet>

      <AdaptiveSheet
        open={sourcePickerOpen}
        title={t('筛选来源')}
        closeLabel={t('取消')}
        onClose={() => setSourcePickerOpen(false)}
      >
        <div className="sub-source-picker-list">
          <button
            type="button"
            className={`sub-source-picker-row${!sourceFilter ? ' active' : ''}`}
            onClick={() => {
              setSourceFilter('');
              setSourcePickerOpen(false);
            }}
          >
            <span className="sub-source-picker-name">{t('全部')}</span>
            <span className="sub-source-picker-count">{allItems.length}</span>
          </button>
          {sourceCounts.map(([src, count]) => {
            const meta = sourceMap.get(src);
            const name = sourceNames[src] ?? String(meta?.manifest?.name ?? src);
            const active = sourceFilter === src;
            return (
              <button
                key={src}
                type="button"
                className={`sub-source-picker-row${active ? ' active' : ''}`}
                onClick={() => {
                  setSourceFilter(active ? '' : src);
                  setSourcePickerOpen(false);
                }}
              >
                <SourceAvatar
                  sourceKey={src}
                  name={name}
                  category={String(meta?.manifest?.category ?? '')}
                  brandColor={meta?.manifest?.color}
                  size="sm"
                />
                <span className="sub-source-picker-name">{name}</span>
                <span className="sub-source-picker-count">{count}</span>
              </button>
            );
          })}
        </div>
      </AdaptiveSheet>

      <QuickBlockSheet
        open={quickBlockItem !== null}
        onClose={() => setQuickBlockItem(null)}
        item={quickBlockItem}
        sourceName={quickBlockItem ? sourceNames[quickBlockItem.source] ?? quickBlockItem.source : undefined}
        settings={settings}
        onSettingsUpdated={onSettingsUpdated}
      />
    </section>
  );
}

export function ImportComic({ onImported }: { onImported?: () => void } = {}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const importFile = async (file: File) => {
    setBusy(true);
    setError('');
    setNotice(t('正在检查漫画文件…'));
    try {
      if (!/\.(cbz|zip)$/i.test(file.name)) throw Error(t('请选择 .cbz 或 .zip 格式的漫画文件。'));
      if (file.size > 256 * 1024 * 1024) throw Error(t('CBZ文件不能超过256MiB。'));
      await api.importCbzFile(file);
      changed();
      setNotice(t('漫画已导入（已解析 ComicInfo.xml 元数据），可从下载列表离线打开。'));
      onImported?.();
    } catch (reason) {
      setError(message(reason));
      setNotice('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dl-import-panel" aria-label={t('导入本地漫画')}>
      <input
        ref={fileInputRef}
        type="file"
        accept={isAndroidTauri() ? '*/*' : '.cbz,application/zip,application/vnd.comicbook+zip'}
        hidden
        disabled={busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importFile(file);
          event.target.value = '';
        }}
      />
      <div className="dl-import-hero">
        <div className="dl-import-hero-icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 3v5a1 1 0 0 0 1 1h5" />
            <path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
            <path d="M9 13h6M9 17h4" />
          </svg>
        </div>
        <p className="dl-import-hero-title">{t('导入CBZ漫画')}</p>
        <p className="dl-import-hero-sub">{t('支持 ComicInfo.xml 元数据，单个文件最大 256 MiB')}</p>
        <button
          type="button"
          className="primary-link dl-import-hero-cta"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          {busy ? t('正在导入…') : t('选择CBZ文件')}
        </button>
      </div>
      <Notice error={error} notice={notice} />
    </div>
  );
}
