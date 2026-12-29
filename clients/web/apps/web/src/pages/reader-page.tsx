import { ownMediaControls } from '../media-session.js';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StatusMessage, showToast } from '@hentai-park/design-system';
import { chapterIdentityKey } from '@hentai-park/domain-model';
import { ApiError, api, directImageUrl, mediaUrl, request, type MediaChoiceItem, type MediaTokenRequest, type ReaderPayload } from '../api.js';
import { SourceCatalog, SourceNames, navigateClick } from '../app/app-context.js';
import { MediaChoices, ReaderNavigation } from '../content-controls.js';
import { LocalImage, OfflineMedia, OfflineReader } from '../data-controls.js';
import { CoverImage } from '../cover-image.js';
import { SourceAvatar } from '../home-source.js';
import { t } from '../i18n.js';
import { ImageReaderLayout } from '../image-reader-layout.js';
import { cropComicMargins, restoreImage } from '../image-transform.js';
import { SelectedTextTranslation, TranslateText } from '../language-tools.js';
import { LiveChat } from '../live-chat.js';
import { loadHls, playerModuleError } from '../load-hls.js';
import { useMediaGrant } from '../media-grant.js';
import { MediaSurface } from '../media-surface.js';
import { onScrollIntent, useMediaLifecycle, useSharedState, type ProgressState } from '../native.js';
import { NovelReader } from '../novel-reader.js';
import { StateView, errorMessage, useAsync } from '../page-ui.js';
import { usePreferences } from '../preferences.js';
import { ReadingChrome } from '../reading-chrome.js';
import { RecordingControls } from '../recording-controls.js';
import { FavoriteButton } from '../shared/favorite-button.js';
import { renderLinkedText, resolveSourceReferer } from '../shared/linked-text.js';
import { MediaDownloadButton } from '../shared/media-download-button.js';
import { MediaLightboxModal, type LightboxMediaItem } from '../shared/media-lightbox.js';
import { ControlledWebPlayer } from '../web-player.js';

export function AuthorizedImage({
  authorization,
  alt,
  transform,
  cropMargins = false,
  width,
  height,
  retryGeneration = 0,
  active = true,
  controlled = false,
  className = '',
  retryLabel = t('重试此页'),
}: {
  authorization: NonNullable<ReaderPayload['pages']>[number]['mediaAuthorization'];
  alt: string;
  transform?: NonNullable<ReaderPayload['pages']>[number]['transform'];
  cropMargins?: boolean;
  width?: number;
  height?: number;
  retryGeneration?: number;
  active?: boolean;
  controlled?: boolean;
  className?: string;
  retryLabel?: string;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [fallbackToken, setFallbackToken] = useState<string>();
  const [canvasReady, setCanvasReady] = useState(false);
  const [measured, setMeasured] = useState<{ resourceKey: string; cropMargins: boolean; width: number; height: number }>();
  const [error, setError] = useState<string>();
  const scrollAtRetry = useRef<number | undefined>(undefined);
  const direct = directImageUrl(authorization);
  const needsCanvas = Boolean(transform || cropMargins);
  // Keep the rendered geometry when the image is unloaded, not the decoded pixels.
  const size = measured?.resourceKey === authorization.resourceKey && measured.cropMargins === cropMargins
    ? measured
    : width && height && width > 0 && height > 0 ? { width, height } : undefined;

  useEffect(() => {
    const node = root.current;
    if (controlled || !node || !active) {
      setNear(false);
      return;
    }
    let visible = false;
    const update = () => setNear(visible && !document.hidden);
    const check = () => {
      const box = node.getBoundingClientRect();
      visible = node.getClientRects().length > 0 && box.bottom > -400 && box.top < window.innerHeight + 400;
      update();
    };
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          visible = entries.some((entry) => entry.isIntersecting);
          update();
        },
        { rootMargin: '400px 0px' },
      );
      observer.observe(node);
    } else {
      check();
      window.addEventListener('scroll', check, { passive: true });
      window.addEventListener('resize', check);
    }
    document.addEventListener('visibilitychange', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
      document.removeEventListener('visibilitychange', update);
    };
  }, [active, controlled]);

  useEffect(() => {
    setError(undefined);
    if ((!near && !controlled) || !active || !authorization || direct) return;
    setFallbackToken(undefined);
    const abort = new AbortController();
    let live = true;
    void api
      .mediaToken(authorization, abort.signal)
      .then((value) => {
        if (live) setFallbackToken(value.token);
      })
      .catch((reason) => {
        if (live && !abort.signal.aborted) setError(errorMessage(reason));
      });
    return () => {
      live = false;
      abort.abort();
    };
  }, [authorization, direct, retryGeneration, attempt, near, controlled, active]);

  const shouldRender = (near || controlled) && active;
  let resolvedSrc: string | undefined;
  if (shouldRender) {
    if (direct) {
      if (attempt > 0 || retryGeneration > 0) {
        const url = new URL(direct, window.location.href);
        url.searchParams.set('retry', `${retryGeneration}_${attempt}`);
        resolvedSrc = url.href;
      } else {
        resolvedSrc = direct;
      }
    } else if (fallbackToken) {
      resolvedSrc = mediaUrl(fallbackToken);
    }
  }

  const renderImage = useCallback((image: HTMLImageElement) => {
    try {
      let useCanvas = false;
      if (transform && canvas.current) {
        restoreImage(canvas.current, image, transform);
        if (cropMargins) {
          const tmp = document.createElement('canvas');
          if (cropComicMargins(tmp, canvas.current)) {
            canvas.current.width = tmp.width;
            canvas.current.height = tmp.height;
            canvas.current.getContext('2d')?.drawImage(tmp, 0, 0);
          }
        }
        useCanvas = true;
      } else if (cropMargins && canvas.current) {
        useCanvas = cropComicMargins(canvas.current, image);
      }
      setCanvasReady(useCanvas);
      const rendered = useCanvas ? canvas.current : null;
      const width = rendered?.width ?? image.naturalWidth;
      const height = rendered?.height ?? image.naturalHeight;
      if (width && height) setMeasured({ resourceKey: authorization.resourceKey, cropMargins, width, height });
    } catch (reason) { setError(errorMessage(reason)); }
  }, [transform, cropMargins, authorization.resourceKey]);
  useEffect(() => {
    const image = imageRef.current;
    if (resolvedSrc && image?.complete && image.naturalWidth && image.currentSrc === image.src) renderImage(image);
    else setCanvasReady(false);
  }, [resolvedSrc, renderImage]);

  return (
    <div
      ref={root}
      className={'authorized-image ' + className}
      style={size ? { aspectRatio: size.width + ' / ' + size.height, '--image-width': size.width + 'px' } as React.CSSProperties : undefined}
    >
      {error ? (
        <div className="image-error" role="status">
          <span>{error}</span>
          <button
            className="chip"
            onClick={() => {
              scrollAtRetry.current = window.scrollY;
              setAttempt((value) => value + 1);
            }}
          >
            {retryLabel}
          </button>
        </div>
      ) : resolvedSrc ? (
        <>
          {needsCanvas ? <canvas ref={canvas} role="img" aria-label={alt} hidden={!canvasReady} /> : null}
          <img
            ref={imageRef}
            src={resolvedSrc}
            crossOrigin={needsCanvas ? 'use-credentials' : undefined}
            alt={needsCanvas && canvasReady ? '' : alt}
            hidden={Boolean(transform || (cropMargins && canvasReady))}
            aria-hidden={needsCanvas && canvasReady ? true : undefined}
            loading={needsCanvas || controlled ? 'eager' : 'lazy'}
            decoding="async"
            onError={() => setError(t('图片加载失败，请重试。'))}
            onLoad={(event) => {
              renderImage(event.currentTarget);
              if (scrollAtRetry.current !== undefined) {
                window.scrollTo({ top: scrollAtRetry.current, behavior: 'auto' });
                scrollAtRetry.current = undefined;
              }
            }}
          />
        </>
      ) : (
        <div className={size ? 'image-placeholder sized' : 'image-placeholder'} aria-hidden="true">
          {t('图片待加载')}
        </div>
      )}
    </div>
  );
}

function AuthorizedTrack({
  track,
  selected,
  generation,
  onFailure,
}: {
  track: NonNullable<ReaderPayload['subtitles']>[number];
  selected: boolean;
  generation: number;
  onFailure: (message: string) => void;
}) {
  const [token, setToken] = useState<string>();
  const failure = useRef(onFailure);
  failure.current = onFailure;
  useEffect(() => {
    if (!selected) return;
    setToken(undefined);
    const abort = new AbortController();
    void api
      .mediaToken(track.mediaAuthorization, abort.signal)
      .then((value) => setToken(value.token))
      .catch((error) => {
        if (!abort.signal.aborted) failure.current(track.label + '：' + errorMessage(error));
      });
    return () => abort.abort();
  }, [track.mediaAuthorization, generation, selected]);
  return (
    <track
      src={token ? mediaUrl(token) : undefined}
      label={track.label}
      srcLang={track.language}
      kind="subtitles"
      default={selected}
      onError={() => {
        if (selected) failure.current(track.label + t('字幕加载失败，可重新加载字幕。'));
      }}
    />
  );
}

export function InlineMedia({
  load,
  reload,
  autoplay = false,
}: {
  autoplay?: boolean;
  load: (signal: AbortSignal) => Promise<ReaderPayload>;
  reload?: (signal: AbortSignal) => Promise<ReaderPayload>;
}) {
  const [attempt, setAttempt] = useState(0);
  const state = useAsync((signal) => (attempt > 0 && reload ? reload(signal) : load(signal)), [load, reload, attempt]);
  const [token, setToken] = useState<string>();
  const [error, setError] = useState<string>();
  const [media, setMedia] = useState<HTMLMediaElement | null>(null);
  const position = useRef(0);
  const paused = useRef(true);
  const changing = useCallback(() => {
    if (media) {
      position.current = media.currentTime;
      paused.current = media.paused;
    }
  }, [media]);
  const grant = useMediaGrant(state.data?.mediaAuthorization, attempt, changing);
  useEffect(() => {
    setToken(grant.token);
    setError(grant.error);
  }, [grant.token, grant.error]);
  useEffect(() => {
    if (!media || !position.current) return;
    const restore = () => {
      media.currentTime = position.current;
      if (!paused.current) void media.play().catch(() => {});
    };
    media.addEventListener('loadedmetadata', restore, { once: true });
    return () => media.removeEventListener('loadedmetadata', restore);
  }, [media, token]);
  useEffect(() => {
    if (!media || !autoplay) return;
    const play = () => {
      void media.play().catch(() => {});
    };
    media.addEventListener('canplay', play, { once: true });
    if (media.readyState >= 2) play();
    return () => media.removeEventListener('canplay', play);
  }, [media, autoplay]);
  useEffect(
    () => () => {
      if (media) {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
    },
    [media],
  );
  return (
    <div className="inline-media-frame">
      <StateView loading={state.loading} error={state.error} empty={false}>
        {state.data ? (
          <ReaderContent
            reader={state.data}
            mediaKind={state.data.mediaKind}
            formatHint={state.data.format}
            token={token}
            mediaError={error}
            initialPage={0}
            retryGeneration={attempt}
            embedded
            setMedia={setMedia}
            setMediaError={setError}
            onPageChange={() => {}}
            onRetry={() => {
              changing();
              setAttempt((v) => v + 1);
            }}
          />
        ) : null}
      </StateView>
    </div>
  );
}

function ArticleVideo({
  source,
  workId,
  id,
  showBlocked,
}: {
  source: string;
  workId: string;
  id: string;
  showBlocked?: boolean;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api.articleMedia(source, workId, id, signal, showBlocked),
    [source, workId, id, showBlocked],
  );
  return <InlineMedia load={load} autoplay />;
}

function ArticleContent({
  reader,
  initialPage,
  onPageChange,
  navigate,
  showBlocked,
  onFailure,
  visible,
}: {
  showBlocked?: boolean;
  onFailure: () => void;
  visible: boolean;
  reader: ReaderPayload;
  initialPage: number;
  onPageChange: (page: number) => void;
  navigate: (to: string) => void;
}) {
  const sourceCatalog = useContext(SourceCatalog);
  const sourceNames = useContext(SourceNames);
  const articleReferer = resolveSourceReferer(reader.offlineContent?.sourceUrl, reader.source, sourceCatalog.data);
  const [active, setActive] = useState<string>();
  const [lightboxIndex, setLightboxIndex] = useState<number>();
  const [readProgress, setReadProgress] = useState(0);
  const elements = useRef<Array<HTMLDivElement | null>>([]);
  const save = useRef(onPageChange);
  save.current = onPageChange;

  useEffect(() => {
    const updateProgress = () => {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      setReadProgress(scrollable > 40 ? Math.max(0, Math.min(100, (window.scrollY / scrollable) * 100)) : 0);
    };
    updateProgress();
    window.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', updateProgress);
    return () => {
      window.removeEventListener('scroll', updateProgress);
      window.removeEventListener('resize', updateProgress);
    };
  }, [reader]);

  useEffect(() => {
    const target = elements.current[initialPage];
    let restoring = initialPage > 0 && !!target;
    let stopListening: (() => void) | undefined;
    let timeout: number | undefined;
    const stop = () => {
      restoring = false;
      stopListening?.();
      window.clearTimeout(timeout);
      resize.disconnect();
    };
    const restore = () => {
      if (restoring) target?.scrollIntoView({ block: 'start' });
    };
    const resize = new ResizeObserver(restore);
    if (restoring) {
      stopListening = onScrollIntent(stop);
      timeout = window.setTimeout(stop, 4000);
      for (const element of elements.current.slice(0, initialPage + 1)) if (element) resize.observe(element);
      restore();
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (restoring) return;
        for (const entry of entries) {
          if (entry.isIntersecting) save.current(Number((entry.target as HTMLElement).dataset.block));
        }
      },
      { rootMargin: '-15% 0px -65% 0px' },
    );
    for (const element of elements.current) if (element) observer.observe(element);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [reader]);

  useEffect(() => {
    const stop = () => setActive(undefined);
    window.addEventListener('pagehide', stop);
    return () => window.removeEventListener('pagehide', stop);
  }, []);

  const blocks = reader.offlineContent?.blocks ?? reader.blocks ?? [];
  const imageBlocks = blocks.flatMap<LightboxMediaItem>(
    (block, idx) =>
      block.type === 'image'
        ? ['url' in block
            ? { id: String(idx), type: 'image', url: block.url }
            : { id: String(idx), type: 'image', authorization: block.mediaAuthorization }]
        : [],
  );
  const videoCount = blocks.filter((b) => b.type === 'video').length;

  // Group consecutive image blocks (2+) into clean magazine galleries while keeping single inline images full-width
  type Segment =
    | { kind: 'single'; index: number; block: (typeof blocks)[number] }
    | { kind: 'gallery'; items: Array<{ index: number; block: Extract<(typeof blocks)[number], { type: 'image' }> }> };

  const segments: Segment[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (block.type === 'image') {
      const run: Array<{ index: number; block: Extract<(typeof blocks)[number], { type: 'image' }> }> = [{ index: i, block }];
      while (i + 1 < blocks.length && blocks[i + 1]!.type === 'image') {
        i++;
        run.push({ index: i, block: blocks[i]! as Extract<(typeof blocks)[number], { type: 'image' }> });
      }
      if (run.length >= 2) segments.push({ kind: 'gallery', items: run });
      else segments.push({ kind: 'single', index: run[0]!.index, block: run[0]!.block });
    } else {
      segments.push({ kind: 'single', index: i, block });
    }
  }

  return (
    <article className="article-reader editorial-article" aria-label={t('文章正文')}>
      {readProgress > 1 ? (
        <div className="article-reading-progress" aria-hidden="true">
          <span style={{ width: `${readProgress}%` }} />
        </div>
      ) : null}

      <header className="article-hero">
        <div className="article-hero-meta">
          <span className="article-source-label">{sourceNames[reader.source] ?? reader.source}</span>
          {imageBlocks.length > 0 ? <span>{t('{count} 张图片', { count: imageBlocks.length })}</span> : null}
          {videoCount > 0 ? <span>{t('{count} 段视频', { count: videoCount })}</span> : null}
          {imageBlocks.length > 1 ? (
            <button type="button" className="article-gallery-jump" onClick={() => setLightboxIndex(0)}>
              {t('通览全部图片')}
            </button>
          ) : null}
        </div>
        <h1>{reader.workTitle}</h1>
      </header>

      <div className="article-body">
        {segments.map((seg) => {
          if (seg.kind === 'gallery') {
            const cols = seg.items.length === 2 ? 'cols-2' : seg.items.length === 3 ? 'cols-3' : 'cols-grid';
            return (
              <div
                key={'gal-' + seg.items[0]!.index}
                className={`article-image-gallery ${cols}`}
                data-block={seg.items[0]!.index}
                data-block-type="image"
                ref={(element) => {
                  elements.current[seg.items[0]!.index] = element;
                }}
              >
                {seg.items.map(({ index, block }) => {
                  const pos = imageBlocks.findIndex((b) => b.id === String(index));
                  return (
                    <button
                      key={index}
                      type="button"
                      className="article-gallery-tile"
                      aria-label={t('查看正文图片 ') + (index + 1)}
                      onClick={() => {
                        if (pos >= 0) setLightboxIndex(pos);
                      }}
                    >
                      {'url' in block ? (
                        <LocalImage page={{ index, url: block.url }} onFailure={onFailure} />
                      ) : (
                        <AuthorizedImage authorization={block.mediaAuthorization} alt={t('正文图片 ') + (index + 1)} />
                      )}
                      {pos >= 0 ? <span className="article-tile-index">{pos + 1}</span> : null}
                    </button>
                  );
                })}
              </div>
            );
          }

          const { index, block } = seg;
          return (
            <div
              key={index}
              data-block={index}
              data-block-type={block.type}
              ref={(element) => {
                elements.current[index] = element;
              }}
            >
              {block.type === 'text' ? (
                <p className="article-text">{renderLinkedText(block.text, articleReferer)}</p>
              ) : block.type === 'image' ? (
                <button
                  type="button"
                  className="article-media-open"
                  aria-label={t('查看正文图片 ') + (index + 1)}
                  onClick={() => {
                    const pos = imageBlocks.findIndex((b) => b.id === String(index));
                    if (pos >= 0) setLightboxIndex(pos);
                  }}
                >
                  {'url' in block ? (
                    <LocalImage page={{ index, url: block.url }} onFailure={onFailure} />
                  ) : (
                    <AuthorizedImage authorization={block.mediaAuthorization} alt={t('正文图片 ') + (index + 1)} />
                  )}
                </button>
              ) : 'url' in block ? (
                <section className="article-video" aria-label={t('帖内视频 ') + (index + 1)}>
                  <OfflineMedia url={block.url} audio={false} active={visible} />
                </section>
              ) : (
                <section className="article-video" aria-label={t('帖内视频 ') + (index + 1)}>
                  {active === block.id ? (
                    <div className="article-video-active">
                      <ArticleVideo key={block.id} source={reader.source} workId={reader.workId} id={block.id} showBlocked={showBlocked} />
                      <div className="article-video-bar">
                        <button type="button" className="chip" onClick={() => setActive(undefined)}>
                          {t('关闭视频')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="article-video-poster">
                      {block.previewAuthorization ? (
                        <AuthorizedImage authorization={block.previewAuthorization} alt={t('视频预览')} />
                      ) : null}
                      <button
                        type="button"
                        className="article-video-play"
                        aria-label={t('播放视频 ') + (index + 1)}
                        onClick={() => {
                          save.current(index);
                          setActive(block.id);
                        }}
                      >
                        <span className="poster-play-disc" aria-hidden="true">
                          <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                            <path d="M7.5 4.5v15l12-7.5-12-7.5Z" />
                          </svg>
                        </span>
                        <span className="poster-play-label">{t('播放视频')}</span>
                      </button>
                    </div>
                  )}
                </section>
              )}
            </div>
          );
        })}
      </div>

      {reader.tagLinks?.length ? (
        <nav className="tag-row article-tags" aria-label={t('文章标签')}>
          {reader.tagLinks.map((tag) => {
            const href = '/source/' + encodeURIComponent(reader.source) + '?link=' + encodeURIComponent(tag.url);
            return (
              <a className="chip" key={tag.url} href={href} onClick={(event) => navigateClick(event, navigate, href)}>
                #{tag.name}
              </a>
            );
          })}
        </nav>
      ) : null}
      <SelectedTextTranslation />
      <MediaLightboxModal
        open={lightboxIndex !== undefined}
        title={reader.workTitle}
        items={imageBlocks}
        index={lightboxIndex ?? 0}
        onIndexChange={setLightboxIndex}
        onClose={() => setLightboxIndex(undefined)}
      />
    </article>
  );
}

type ChapterNavRow = { chapterId: string; title: string };
type ChapterNavPayload = {
  previous: ChapterNavRow | null;
  next: ChapterNavRow | null;
  items?: ChapterNavRow[];
  page?: { nextCursor?: string | null };
};
type VoicePlayMode = 'sequence' | 'loop' | 'stop';

function readStoredFlag(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStoredFlag(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch { /* ignore storage restrictions */ }
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function ReaderContent({
  reader,
  mediaKind,
  formatHint,
  playbackOptions,
  token,
  mediaError,
  initialPage,
  retryGeneration,
  setMedia,
  setMediaError,
  onPageChange,
  onRetry,
  chapterFooter,
  navigate,
  chapterId,
  embedded = false,
  active = true,
  offlineTaskId,
  mediaChoices,
  activeChoiceId,
  onSelectChoice,
}: {
  reader: ReaderPayload;
  mediaKind: string;
  formatHint?: string;
  playbackOptions?: ReactNode;
  token?: string;
  mediaError?: string;
  initialPage: number;
  retryGeneration: number;
  setMedia: (media: HTMLMediaElement | null) => void;
  setMediaError: (message: string) => void;
  onPageChange: (page: number) => void;
  onRetry: () => void;
  chapterFooter?: ReactNode;
  navigate?: (to: string, replace?: boolean) => void;
  chapterId?: string;
  embedded?: boolean;
  active?: boolean;
  offlineTaskId?: string;
  mediaChoices?: MediaChoiceItem[];
  activeChoiceId?: string;
  onSelectChoice?: (choice: MediaChoiceItem) => void;
}) {
  const prefs = usePreferences();
  const sourceNames = useContext(SourceNames);
  const pages = reader.pages ?? [];
  const [rate, setRate] = useState(1);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const effectiveChapterId = chapterId ?? reader.chapterId ?? '_';
  const navFn = navigate ?? ((to: string) => window.location.assign(to));

  useEffect(() => {
    setRate(Number(prefs.settings.playbackRate));
    if (mediaRef.current) mediaRef.current.playbackRate = Number(prefs.settings.playbackRate);
  }, [prefs.settings.playbackRate]);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden && mediaKind === 'voice' && prefs.settings.voiceBackgroundPlayback !== true) {
        mediaRef.current?.pause();
      }
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [mediaKind, prefs.settings.voiceBackgroundPlayback]);

  const audio = mediaKind === 'voice';
  const playback = audio || mediaKind === 'video';

  const workState = useAsync(
    (signal) =>
      playback && !embedded && reader.source && reader.workId
        ? api.work(reader.source, reader.workId, signal)
        : Promise.resolve(undefined),
    [playback, embedded, reader.source, reader.workId],
  );

  // Chapter / track navigation for in-place episode sidebar (video) & track queue (voice)
  const navBase =
    playback && !embedded && reader.source && reader.workId
      ? '/api/v1/works/' + [reader.source, reader.workId].map(encodeURIComponent).join('/') + '/navigation/' + encodeURIComponent(effectiveChapterId)
      : undefined;
  const navState = useAsync(
    (signal) => (navBase ? request<ChapterNavPayload>(navBase, { signal }) : Promise.resolve(undefined)),
    [navBase],
  );
  const [extraChapters, setExtraChapters] = useState<ChapterNavRow[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreNav, setLoadingMoreNav] = useState(false);

  useEffect(() => {
    setExtraChapters([]);
    setExtraCursor(undefined);
  }, [navBase]);

  const navItems = useMemo(() => {
    const base = navState.data?.items ?? [];
    if (!extraChapters.length) return base;
    const map = new Map<string, ChapterNavRow>();
    for (const row of [...base, ...extraChapters]) map.set(row.chapterId, row);
    return [...map.values()];
  }, [navState.data?.items, extraChapters]);

  const nextNavCursor = extraCursor === undefined ? (navState.data?.page?.nextCursor ?? null) : extraCursor;
  const loadMoreNav = async () => {
    if (!navBase || !nextNavCursor || loadingMoreNav) return;
    setLoadingMoreNav(true);
    try {
      const next = await request<ChapterNavPayload>(navBase + '?cursor=' + encodeURIComponent(nextNavCursor));
      setExtraChapters((prior) => [...prior, ...(next.items ?? [])]);
      setExtraCursor(next.page?.nextCursor ?? null);
    } catch { /* non-blocking */ }
    finally {
      setLoadingMoreNav(false);
    }
  };

  const watchHref = useCallback(
    (cid: string) => '/watch/' + [reader.source, reader.workId, cid].map(encodeURIComponent).join('/'),
    [reader.source, reader.workId],
  );

  const goChapter = useCallback(
    (cid: string) => {
      navFn(watchHref(cid), true);
    },
    [navFn, watchHref],
  );

  // Video auto-next & Voice play mode / sleep timer state
  const [videoAutoNext, setVideoAutoNext] = useState(() => readStoredFlag('hp-video-autoplay-next', '1') === '1');
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [voiceMode, setVoiceMode] = useState<VoicePlayMode>(() => {
    const saved = readStoredFlag('hp-voice-play-mode', 'sequence');
    return saved === 'loop' || saved === 'stop' ? saved : 'sequence';
  });
  const [sleepOption, setSleepOption] = useState<number>(0); // 0=off, -1=end of track, >0=minutes
  const [sleepRemaining, setSleepRemaining] = useState<number>(0);
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  const sleepWrapRef = useRef<HTMLDivElement>(null);

  const hasSubtitles = Boolean(audio && reader.subtitles?.length);
  const [voiceTab, setVoiceTab] = useState<'lyrics' | 'tracks'>(() => (hasSubtitles ? 'lyrics' : 'tracks'));
  useEffect(() => {
    setVoiceTab(reader.subtitles?.length ? 'lyrics' : 'tracks');
  }, [reader.source, reader.workId, effectiveChapterId, reader.subtitles?.length]);

  useEffect(() => {
    if (!sleepMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (sleepWrapRef.current && !sleepWrapRef.current.contains(e.target as Node)) setSleepMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [sleepMenuOpen]);

  // Sleep countdown tick (minute-based timer)
  useEffect(() => {
    if (!audio || sleepOption <= 0) {
      setSleepRemaining(0);
      return;
    }
    const deadline = Date.now() + sleepOption * 60_000;
    setSleepRemaining(sleepOption * 60);
    const id = window.setInterval(() => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left <= 0) {
        window.clearInterval(id);
        setSleepOption(0);
        setSleepRemaining(0);
        mediaRef.current?.pause();
        showToast(t('睡眠定时已到，已暂停播放'), 'info');
      } else {
        setSleepRemaining(left);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [audio, sleepOption]);

  // Apply loop property for voice single-track loop mode and short-video TikTok loop mode
  useEffect(() => {
    if (!mediaRef.current) return;
    if (audio) {
      mediaRef.current.loop = voiceMode === 'loop' && sleepOption !== -1;
    } else if (embedded) {
      mediaRef.current.loop = true;
    }
  }, [audio, embedded, voiceMode, sleepOption, token]);

  // Short-video TikTok mode: auto-play & loop when active, pause & rewind when swiped away.
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !playback || audio || !embedded) return;
    if (!active) {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        /* ignore before metadata */
      }
      return;
    }
    let cancelled = false;
    const tryPlay = () => {
      if (cancelled) return;
      const promise = el.play();
      if (promise && typeof promise.catch === 'function') {
        void promise.catch((err: unknown) => {
          if (cancelled) return;
          // Fallback to muted autoplay only if browser autoplay policy blocks unmuted playback.
          const name = err instanceof DOMException ? err.name : '';
          if (name === 'NotAllowedError' && !el.muted) {
            el.muted = true;
            void el.play().catch(() => {});
          }
        });
      }
    };
    el.addEventListener('loadeddata', tryPlay);
    el.addEventListener('canplay', tryPlay);
    if (el.readyState >= 2) tryPlay();
    return () => {
      cancelled = true;
      el.removeEventListener('loadeddata', tryPlay);
      el.removeEventListener('canplay', tryPlay);
    };
  }, [playback, audio, embedded, active, token]);

  // Cancel auto-next countdown on chapter change
  useEffect(() => {
    setAutoNextCountdown(null);
  }, [reader.source, reader.workId, effectiveChapterId]);

  // Countdown tick for video auto-next
  useEffect(() => {
    if (autoNextCountdown === null) return;
    const nextChapter = navState.data?.next;
    if (!nextChapter) {
      setAutoNextCountdown(null);
      return;
    }
    if (autoNextCountdown <= 0) {
      setAutoNextCountdown(null);
      goChapter(nextChapter.chapterId);
      return;
    }
    const timer = window.setTimeout(() => setAutoNextCountdown((n) => (n === null ? null : n - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [autoNextCountdown, navState.data?.next, goChapter]);

  // Handle media ended: voice sequential / sleep-at-end, or video auto-next
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !playback || embedded) return;
    const onEnded = () => {
      if (audio) {
        if (sleepOption === -1) {
          setSleepOption(0);
          showToast(t('本轨已播放完毕，睡眠定时已暂停'), 'info');
          return;
        }
        if (voiceMode === 'sequence' && navState.data?.next) {
          goChapter(navState.data.next.chapterId);
        }
      } else if (videoAutoNext && navState.data?.next) {
        setAutoNextCountdown(3);
      }
    };
    el.addEventListener('ended', onEnded);
    return () => el.removeEventListener('ended', onEnded);
  }, [playback, embedded, audio, sleepOption, voiceMode, videoAutoNext, navState.data?.next, goChapter, token]);

  const [controlError, setControlError] = useState('');
  const canFullscreen = document.fullscreenEnabled !== false && typeof document.documentElement.requestFullscreen === 'function';
  const displayControl = (name: string, action: () => Promise<unknown>) => {
    setControlError('');
    const failed = (error: unknown) =>
      setControlError(
        name +
          t('不可用：') +
          errorMessage(error) +
          (playback ? t('。普通播放器仍可继续使用。') : t('。当前阅读布局仍可继续使用。')),
      );
    try {
      void action().catch(failed);
    } catch (error) {
      failed(error);
    }
  };
  const controlNotice = controlError ? (
    <StatusMessage tone="warning" title={t('显示控制不可用')}>
      {controlError}
      <button className="chip" onClick={() => setControlError('')}>
        {t('关闭显示提示')}
      </button>
    </StatusMessage>
  ) : null;

  const [subtitleErrors, setSubtitleErrors] = useState<string[]>([]);
  const [subtitleAttempt, setSubtitleAttempt] = useState(0);
  const [subtitleIndex, setSubtitleIndex] = useState(
    Math.max(0, reader.subtitles?.findIndex((track) => track.language === 'zh') ?? 0),
  );
  const [cueText, setCueText] = useState('');
  const [cueList, setCueList] = useState<Array<{ startTime: number; endTime: number; text: string }>>([]);
  const [activeCueIdx, setActiveCueIdx] = useState(-1);
  const lyricsScrollRef = useRef<HTMLDivElement>(null);
  const cueRowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const manualLyricsScrollUntil = useRef(0);
  const [lyricsDetached, setLyricsDetached] = useState(false);

  const subtitleFailure = useCallback((message: string) => setSubtitleErrors((value) => [...new Set([...value, message])]), []);

  useEffect(() => {
    if (!audio) return;
    const media = mediaRef.current;
    if (!media) return;
    const observed = new Set<TextTrack>();
    const syncCues = () => {
      const selected = media.textTracks[subtitleIndex];
      const all = Array.from(selected?.cues ?? []).map((item) => ({
        startTime: item.startTime,
        endTime: item.endTime,
        text: 'text' in item ? String((item as VTTCue).text) : '',
      }));
      setCueList(all);
      const activeText = Array.from(selected?.activeCues ?? [])
        .map((item) => ('text' in item ? String((item as VTTCue).text) : ''))
        .join('\n');
      setCueText(activeText);
      const activeIdx = all.findIndex((c) => media.currentTime >= c.startTime && media.currentTime <= c.endTime);
      setActiveCueIdx(activeIdx);
    };
    const configure = () => {
      Array.from(media.textTracks).forEach((track, index) => {
        track.mode = index === subtitleIndex ? 'hidden' : 'disabled';
        if (!observed.has(track)) {
          observed.add(track);
          track.addEventListener('cuechange', syncCues);
        }
      });
      syncCues();
    };
    media.textTracks.addEventListener('addtrack', configure);
    media.addEventListener('loadedmetadata', configure);
    media.addEventListener('loadeddata', configure);
    media.addEventListener('timeupdate', syncCues);
    configure();
    return () => {
      media.textTracks.removeEventListener('addtrack', configure);
      media.removeEventListener('loadedmetadata', configure);
      media.removeEventListener('loadeddata', configure);
      media.removeEventListener('timeupdate', syncCues);
      observed.forEach((track) => track.removeEventListener('cuechange', syncCues));
    };
  }, [audio, token, subtitleIndex, subtitleAttempt]);

  // Auto-scroll active lyric line into center unless user recently scrolled manually
  const scrollToActiveCue = useCallback((smooth = true) => {
    const container = lyricsScrollRef.current;
    const row = activeCueIdx >= 0 ? cueRowRefs.current[activeCueIdx] : null;
    if (!container || !row) return;
    const targetTop = row.offsetTop - container.clientHeight / 2 + row.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: smooth ? 'smooth' : 'auto' });
  }, [activeCueIdx]);

  useEffect(() => {
    if (!audio || activeCueIdx < 0 || voiceTab !== 'lyrics') return;
    if (Date.now() < manualLyricsScrollUntil.current) return;
    scrollToActiveCue(true);
  }, [audio, activeCueIdx, voiceTab, scrollToActiveCue]);

  const subtitleTracks = (reader.subtitles ?? []).map((track, index) => (
    <AuthorizedTrack
      key={track.mediaAuthorization.authorizationId}
      track={track}
      selected={index === subtitleIndex}
      generation={subtitleAttempt}
      onFailure={subtitleFailure}
    />
  ));

  const currentRate = useRef(rate);
  currentRate.current = rate;
  const attachMedia = useCallback(
    (element: HTMLMediaElement | null) => {
      mediaRef.current = element;
      if (element) element.playbackRate = currentRate.current;
      setMedia(element);
    },
    [setMedia],
  );
  const mediaFailure = useRef(setMediaError);
  mediaFailure.current = setMediaError;

  useEffect(() => {
    const media = mediaRef.current;
    if (!playback || !media) return;
    let release: (() => void) | undefined;
    const attach = () => {
      release = ownMediaControls({
        play: () => void media.play().catch(() => {}),
        pause: () => media.pause(),
        seekbackward: () => { media.currentTime = Math.max(0, media.currentTime - 10); },
        seekforward: () => { media.currentTime += 10; },
      });
    };
    if (!media.paused) attach();
    media.addEventListener('play', attach);
    return () => {
      media.removeEventListener('play', attach);
      release?.();
    };
  }, [playback, token, mediaKind]);

  /* Direct format-hinted attachment: eliminates blocking HEAD probe when `format` is already known! */
  useEffect(() => {
    if (!playback || !token) return;
    const media = mediaRef.current;
    if (!media) return;
    const abort = new AbortController();
    let live = true;
    let destroy: (() => void) | undefined;
    const source = mediaUrl(token);
    const effectiveFormat = formatHint ?? reader.format;

    void (async () => {
      let isHls = effectiveFormat === 'hls' || /m3u8|mpegurl/i.test(effectiveFormat ?? '');
      if (!effectiveFormat) {
        const response = await fetch(source, { method: 'HEAD', credentials: 'include', signal: abort.signal });
        if (!response.ok) {
          throw new Error(
            t(response.status === 401 || response.status === 403 ? '播放权限验证失败，请重新加载。' : '播放内容加载失败，请重试。'),
          );
        }
        isHls = /mpegurl/i.test(response.headers.get('content-type') ?? '');
      }
      if (!live) return;
      if (isHls && media.canPlayType('application/vnd.apple.mpegurl') !== 'probably') {
        const { attachHls } = await loadHls();
        if (!live) return;
        destroy = attachHls(media, source, (message) => mediaFailure.current(message));
      } else {
        media.src = source;
      }
    })().catch((error) => {
      if (live && !abort.signal.aborted) mediaFailure.current(errorMessage(error));
    });

    return () => {
      live = false;
      abort.abort();
      destroy?.();
      media.removeAttribute('src');
      media.load();
    };
  }, [playback, token, formatHint, reader.format]);

  const onMediaError = () => setMediaError(t('媒体加载失败，请重试播放。'));
  const fullscreen = () => {
    const target = mediaRef.current?.requestFullscreen ? mediaRef.current : document.documentElement;
    if (typeof target.requestFullscreen !== 'function') {
      setControlError(t('浏览器未提供全屏，当前内容仍可正常使用。'));
      return;
    }
    displayControl(t('全屏'), () => target.requestFullscreen());
  };

  if (playback) {
    const workData = workState.data;
    const favWork = workData ?? {
      source: reader.source,
      workId: reader.workId,
      title: reader.workTitle || reader.title || reader.workId,
      mediaKind: reader.mediaKind,
      category: reader.category ?? 'other',
      capabilities: {},
    };
    const canDownloadMedia = !embedded && reader.category !== 'live' && !reader.webPlayer;
    const activeChoice = mediaChoices?.find((c) => c.id === activeChoiceId) ?? mediaChoices?.find((c) => c.preferred) ?? mediaChoices?.[0];
    const hasEpisodes = !embedded && navItems.length > 1;
    const voiceSubtitleIds = workData?.voiceSubtitles?.[effectiveChapterId];

    const handleRateChange = (value: number) => {
      setRate(value);
      void prefs.save({ playbackRate: value });
      if (mediaRef.current) mediaRef.current.playbackRate = value;
    };

    const settingsNode = (
      <>
        <div className="media-settings-section">
          <span className="media-settings-label">{t('播放速度')}</span>
          <div className="comic-seg-group media-rate-seg" role="radiogroup" aria-label={t('播放速度')}>
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={rate === value}
                className={`comic-seg-btn${rate === value ? ' active' : ''}`}
                onClick={() => handleRateChange(value)}
              >
                {value}×
              </button>
            ))}
          </div>
        </div>
        {playbackOptions}
      </>
    );

    const mediaChild = mediaError ? (
      <StatusMessage tone="danger" title={t('媒体加载失败')}>
        {mediaError}
        <button className="chip" onClick={mediaError === playerModuleError() ? () => window.location.reload() : onRetry}>
          {mediaError === playerModuleError() ? t('刷新页面') : t('重试播放')}
        </button>
      </StatusMessage>
    ) : token ? (
      audio ? (
        <audio ref={attachMedia} controls preload="metadata" aria-label={t('作品音频播放器')} onError={onMediaError}>
          {subtitleTracks}
        </audio>
      ) : (
        <video
          ref={attachMedia}
          controls={!embedded}
          autoPlay={embedded && active}
          loop={embedded}
          preload={embedded ? 'auto' : 'metadata'}
          playsInline
          aria-label={t('作品视频播放器')}
          onError={onMediaError}
        >
          {subtitleTracks}
        </video>
      )
    ) : (
      <StatusMessage title={t('正在加载播放内容')}>{t('正在准备播放，请稍候。')}</StatusMessage>
    );

    // ==================== VOICE ALBUM STUDIO ====================
    if (audio && !embedded) {
      const cycleVoiceMode = () => {
        const next: VoicePlayMode = voiceMode === 'sequence' ? 'loop' : voiceMode === 'loop' ? 'stop' : 'sequence';
        setVoiceMode(next);
        writeStoredFlag('hp-voice-play-mode', next);
      };
      const voiceModeLabel =
        voiceMode === 'loop' ? t('单轨循环') : voiceMode === 'stop' ? t('播完停止') : t('顺序连播');
      const sleepLabel =
        sleepOption === -1
          ? t('本轨结束')
          : sleepRemaining > 0
            ? formatCountdown(sleepRemaining)
            : t('睡眠定时');

      const showDrawer = hasSubtitles || navItems.length > 0;
      const effectiveVoiceTab = !hasSubtitles ? 'tracks' : voiceTab;

      return (
        <div className={`media-stage voice-studio-layout${showDrawer ? ' has-drawer' : ''}`}>
          {prefs.error ? <p role="status">{prefs.error}</p> : null}
          {controlNotice}

          <section className="voice-studio-stage" aria-label={t('音声播放器')}>
            {workData?.coverAuthorization ? (
              <div className="voice-ambient-backdrop" aria-hidden="true">
                <CoverImage authorization={workData.coverAuthorization} alt="" />
              </div>
            ) : null}

            <div className="voice-studio-stage-inner">
              <MediaSurface
                audio
                title={reader.workTitle || reader.title}
                subtitle={reader.title && reader.title.trim() !== reader.workTitle?.trim() ? reader.title : undefined}
                artwork={
                  workData?.coverAuthorization ? (
                    <CoverImage authorization={workData.coverAuthorization} alt={workData.title} />
                  ) : undefined
                }
                hasPrev={Boolean(navState.data?.previous)}
                hasNext={Boolean(navState.data?.next)}
                onPrev={navState.data?.previous ? () => goChapter(navState.data!.previous!.chapterId) : undefined}
                onNext={navState.data?.next ? () => goChapter(navState.data!.next!.chapterId) : undefined}
                onPlaybackRateChange={handleRateChange}
                footerExtras={
                  <>
                    <button
                      type="button"
                      className={`voice-tool-pill${voiceMode !== 'stop' ? ' is-active' : ''}`}
                      title={voiceModeLabel}
                      aria-label={voiceModeLabel}
                      onClick={cycleVoiceMode}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {voiceMode === 'loop' ? (
                          <>
                            <path d="m17 2 4 4-4 4" />
                            <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                            <path d="m7 22-4-4 4-4" />
                            <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                            <path d="M12 10v4" />
                          </>
                        ) : (
                          <>
                            <path d="m17 2 4 4-4 4" />
                            <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                            <path d="m7 22-4-4 4-4" />
                            <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                          </>
                        )}
                      </svg>
                      <span>{voiceModeLabel}</span>
                    </button>

                    <div ref={sleepWrapRef} className="voice-sleep-wrap">
                      <button
                        type="button"
                        className={`voice-tool-pill${sleepOption !== 0 ? ' is-active' : ''}`}
                        aria-expanded={sleepMenuOpen}
                        onClick={() => setSleepMenuOpen((v) => !v)}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                        </svg>
                        <span>{sleepLabel}</span>
                      </button>
                      {sleepMenuOpen ? (
                        <div className="media-dl-popover voice-sleep-popover" role="menu">
                          <div className="media-dl-popover-head">{t('睡眠定时关闭')}</div>
                          {[
                            { value: 0, label: t('关闭定时') },
                            { value: -1, label: t('播完本轨停止') },
                            { value: 15, label: t('15 分钟后') },
                            { value: 30, label: t('30 分钟后') },
                            { value: 45, label: t('45 分钟后') },
                            { value: 60, label: t('60 分钟后') },
                          ].map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              role="menuitem"
                              className={`media-dl-option${sleepOption === opt.value ? ' is-current' : ''}`}
                              onClick={() => {
                                setSleepOption(opt.value);
                                setSleepMenuOpen(false);
                              }}
                            >
                              <span>{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </>
                }
                settings={settingsNode}
              >
                {mediaChild}
              </MediaSurface>

              <div className="voice-studio-actions">
                <FavoriteButton work={favWork} navigate={navFn} className="chip media-fav-btn" />
                {canDownloadMedia ? (
                  <MediaDownloadButton
                    source={reader.source}
                    workId={reader.workId}
                    chapterId={effectiveChapterId}
                    chapterTitle={reader.title || reader.workTitle}
                    mediaKind="voice"
                    navigate={navFn}
                    voiceSubtitleIds={voiceSubtitleIds}
                    voiceNodeType={reader.nodeType}
                    offlineTaskId={offlineTaskId}
                  />
                ) : null}
                {workData?.authors?.length ? (
                  <span className="voice-studio-credit">
                    {workData.authors
                      .map((a) => (typeof a === 'string' ? a : String(a.name ?? a.label ?? '')))
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : null}
              </div>
            </div>
          </section>

          {showDrawer ? (
            <aside className="voice-studio-drawer" aria-label={t('音声台本与音轨')}>
              <header className="voice-drawer-header">
                <div className="voice-drawer-tabs" role="tablist">
                  {hasSubtitles ? (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveVoiceTab === 'lyrics'}
                      className={`voice-drawer-tab${effectiveVoiceTab === 'lyrics' ? ' is-active' : ''}`}
                      onClick={() => setVoiceTab('lyrics')}
                    >
                      {t('台本字幕')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={effectiveVoiceTab === 'tracks'}
                    className={`voice-drawer-tab${effectiveVoiceTab === 'tracks' ? ' is-active' : ''}`}
                    onClick={() => setVoiceTab('tracks')}
                  >
                    {t('音轨列表')}
                    {navItems.length > 0 ? <small>{navItems.length}</small> : null}
                  </button>
                </div>

                {effectiveVoiceTab === 'lyrics' && (reader.subtitles?.length ?? 0) > 1 ? (
                  <select
                    className="voice-subtitle-select"
                    aria-label={t('音声字幕轨道')}
                    value={subtitleIndex}
                    onChange={(event) => setSubtitleIndex(Number(event.target.value))}
                  >
                    {reader.subtitles!.map((track, index) => (
                      <option key={index} value={index}>
                        {track.label}
                      </option>
                    ))}
                  </select>
                ) : null}
              </header>

              {subtitleErrors.length ? (
                <StatusMessage tone="warning" title={t('部分字幕不可用')}>
                  {subtitleErrors.join('；')}
                  <button
                    className="chip"
                    onClick={() => {
                      setSubtitleErrors([]);
                      setSubtitleAttempt((value) => value + 1);
                    }}
                  >
                    {t('重新加载字幕')}
                  </button>
                </StatusMessage>
              ) : null}

              {effectiveVoiceTab === 'lyrics' && hasSubtitles ? (
                <div className="voice-lyrics-panel">
                  {cueList.length > 0 ? (
                    <>
                      <div
                        ref={lyricsScrollRef}
                        className="voice-lyrics-scroll"
                        onWheel={() => {
                          manualLyricsScrollUntil.current = Date.now() + 4500;
                          setLyricsDetached(true);
                        }}
                        onTouchStart={() => {
                          manualLyricsScrollUntil.current = Date.now() + 4500;
                          setLyricsDetached(true);
                        }}
                      >
                        {cueList.map((cue, i) => {
                          const isCurrent = i === activeCueIdx;
                          return (
                            <button
                              key={i}
                              ref={(el) => {
                                cueRowRefs.current[i] = el;
                              }}
                              type="button"
                              className={`voice-lyric-line${isCurrent ? ' is-current' : i < activeCueIdx ? ' is-past' : ''}`}
                              onClick={() => {
                                manualLyricsScrollUntil.current = 0;
                                setLyricsDetached(false);
                                if (mediaRef.current) {
                                  mediaRef.current.currentTime = cue.startTime;
                                  void mediaRef.current.play().catch(() => {});
                                }
                              }}
                            >
                              <span className="voice-lyric-ts">{formatCountdown(cue.startTime)}</span>
                              <span className="voice-lyric-body">
                                <span>{cue.text}</span>
                                {isCurrent && cue.text && prefs.settings.contentTranslationEnabled ? (
                                  <span className="voice-lyric-translation">
                                    <TranslateText text={cue.text} />
                                  </span>
                                ) : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {lyricsDetached && activeCueIdx >= 0 ? (
                        <button
                          type="button"
                          className="chip voice-lyrics-sync-btn"
                          onClick={() => {
                            manualLyricsScrollUntil.current = 0;
                            setLyricsDetached(false);
                            scrollToActiveCue(true);
                          }}
                        >
                          {t('回到当前句')}
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <div className="voice-lyrics-fallback">
                      <p className="voice-lyric-live">{cueText || t('当前时间没有字幕')}</p>
                      {cueText && prefs.settings.contentTranslationEnabled ? <TranslateText text={cueText} /> : null}
                    </div>
                  )}
                </div>
              ) : (
                <div className="voice-tracklist-panel">
                  {navItems.length > 0 ? (
                    <ol className="media-playlist">
                      {navItems.map((row, idx) => {
                        const isCurrent = row.chapterId === effectiveChapterId;
                        const href = watchHref(row.chapterId);
                        return (
                          <li key={row.chapterId}>
                            <a
                              href={href}
                              aria-current={isCurrent ? 'page' : undefined}
                              className={`media-playlist-row${isCurrent ? ' is-current' : ''}`}
                              onClick={(e) => navigateClick(e, navFn, href, true)}
                            >
                              <span className="media-playlist-index">
                                {isCurrent ? (
                                  <span className="media-eq-bars" aria-hidden="true">
                                    <i />
                                    <i />
                                    <i />
                                  </span>
                                ) : (
                                  String(idx + 1).padStart(2, '0')
                                )}
                              </span>
                              <span className="media-playlist-title">{row.title}</span>
                            </a>
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <p className="voice-tracklist-empty">{t('当前仅此一条音轨')}</p>
                  )}
                  {nextNavCursor ? (
                    <button type="button" className="chip" disabled={loadingMoreNav} onClick={() => void loadMoreNav()}>
                      {loadingMoreNav ? t('正在加载') : t('加载更多音轨')}
                    </button>
                  ) : null}
                </div>
              )}
            </aside>
          ) : null}
        </div>
      );
    }

    // ==================== VIDEO EDITORIAL CINEMA (and embedded video/audio) ====================
    return (
      <div className={`media-stage${!embedded && !audio ? ' video-cinema-layout' : ''}${hasEpisodes ? ' has-episodes' : ''}`}>
        <div className="video-cinema-main">
          {prefs.error ? <p role="status">{prefs.error}</p> : null}
          {controlNotice}

          <div className="video-cinema-stage-wrap">
            <MediaSurface
              audio={audio}
              shortVideo={embedded && !audio}
              globalShortcuts={!embedded}
              title={reader.workTitle || reader.title}
              subtitle={reader.title}
              qualityLabel={!audio ? activeChoice?.label : undefined}
              onPlaybackRateChange={handleRateChange}
              artwork={
                workData?.coverAuthorization ? (
                  <CoverImage authorization={workData.coverAuthorization} alt={workData.title} />
                ) : undefined
              }
              settings={settingsNode}
            >
              {mediaChild}
            </MediaSurface>

            {autoNextCountdown !== null && navState.data?.next ? (
              <div className="video-autonext-banner" role="status">
                <span>
                  {t('{seconds} 秒后播放下一集：', { seconds: autoNextCountdown })}
                  <strong>{navState.data.next.title}</strong>
                </span>
                <div className="video-autonext-actions">
                  <button
                    type="button"
                    className="primary-link"
                    onClick={() => {
                      const nextId = navState.data?.next?.chapterId;
                      setAutoNextCountdown(null);
                      if (nextId) goChapter(nextId);
                    }}
                  >
                    {t('立即播放')}
                  </button>
                  <button type="button" className="chip" onClick={() => setAutoNextCountdown(null)}>
                    {t('取消')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {!embedded ? (
            <div className="video-editorial-meta">
              <div className="video-editorial-heading">
                <h1>{reader.workTitle || t('视频播放器')}</h1>
                <div className="video-editorial-subline">
                  <span className="video-source-tag">{sourceNames[reader.source] ?? reader.source}</span>
                  {reader.title && reader.title.trim() !== reader.workTitle?.trim() ? (
                    <span>{reader.title}</span>
                  ) : null}
                  {workData?.authors?.length ? (
                    <span>
                      {workData.authors
                        .map((a) => (typeof a === 'string' ? a : String(a.name ?? a.label ?? '')))
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="video-editorial-toolbar">
                <div className="video-toolbar-primary">
                  <FavoriteButton work={favWork} navigate={navFn} className="chip media-fav-btn" />
                  {canDownloadMedia ? (
                    <MediaDownloadButton
                      source={reader.source}
                      workId={reader.workId}
                      chapterId={effectiveChapterId}
                      chapterTitle={reader.title || reader.workTitle}
                      mediaKind="video"
                      navigate={navFn}
                      mediaChoices={mediaChoices}
                      activeChoiceId={activeChoice?.id}
                      offlineTaskId={offlineTaskId}
                    />
                  ) : null}
                  {hasEpisodes ? (
                    <button
                      type="button"
                      className={`chip video-autonext-toggle${videoAutoNext ? ' active' : ''}`}
                      aria-pressed={videoAutoNext}
                      onClick={() => {
                        const next = !videoAutoNext;
                        setVideoAutoNext(next);
                        writeStoredFlag('hp-video-autoplay-next', next ? '1' : '0');
                      }}
                    >
                      {videoAutoNext ? t('自动连播：开') : t('自动连播：关')}
                    </button>
                  ) : null}
                </div>

                {(mediaChoices?.length ?? 0) > 1 && onSelectChoice ? (
                  <div className="video-quality-strip" role="group" aria-label={t('清晰度切换')}>
                    {mediaChoices!.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        className={`chip video-quality-pill${choice.id === activeChoice?.id ? ' active' : ''}`}
                        aria-pressed={choice.id === activeChoice?.id}
                        onClick={() => onSelectChoice(choice)}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              {subtitleErrors.length ? (
                <StatusMessage tone="warning" title={t('部分字幕不可用')}>
                  {subtitleErrors.join('；')}
                  <button
                    className="chip"
                    onClick={() => {
                      setSubtitleErrors([]);
                      setSubtitleAttempt((value) => value + 1);
                    }}
                  >
                    {t('重新加载字幕')}
                  </button>
                </StatusMessage>
              ) : null}
            </div>
          ) : null}
        </div>

        {hasEpisodes ? (
          <aside className="video-episodes-rail" aria-label={t('选集列表')}>
            <header className="video-episodes-header">
              <h2>{t('选集')}</h2>
              <span className="tabular-num">
                {navItems.findIndex((row) => row.chapterId === effectiveChapterId) + 1 || 1} / {navItems.length}
              </span>
            </header>
            <ol className="media-playlist">
              {navItems.map((row, idx) => {
                const isCurrent = row.chapterId === effectiveChapterId;
                const href = watchHref(row.chapterId);
                return (
                  <li key={row.chapterId}>
                    <a
                      href={href}
                      aria-current={isCurrent ? 'page' : undefined}
                      className={`media-playlist-row${isCurrent ? ' is-current' : ''}`}
                      onClick={(e) => navigateClick(e, navFn, href, true)}
                    >
                      <span className="media-playlist-index">
                        {isCurrent ? (
                          <span className="media-eq-bars" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        ) : (
                          String(idx + 1).padStart(2, '0')
                        )}
                      </span>
                      <span className="media-playlist-title">{row.title}</span>
                    </a>
                  </li>
                );
              })}
            </ol>
            {nextNavCursor ? (
              <button type="button" className="chip" disabled={loadingMoreNav} onClick={() => void loadMoreNav()}>
                {loadingMoreNav ? t('正在加载') : t('加载更多选集')}
              </button>
            ) : null}
          </aside>
        ) : null}
      </div>
    );
  }

  if (pages.length) {
    return (
      <ImageReaderLayout
        key={JSON.stringify([reader.source,reader.workId])} source={reader.source} workId={reader.workId}
        count={pages.length}
        pageTransform={index => pages[index]?.transform}
        title={reader.workTitle + ' · ' + reader.title}
        initialPage={initialPage}
        onPageChange={onPageChange}
        notice={controlNotice}
        controls={
          canFullscreen ? (
            <button className="chip" onClick={fullscreen}>
              {t('全屏')}
            </button>
          ) : null
        }
        chapterFooter={chapterFooter}
        renderPage={(index, active, cropMargins) => {
          const item = pages[index]!;
          return (
            <AuthorizedImage
              authorization={item.mediaAuthorization}
              transform={item.transform}
              cropMargins={cropMargins}
              width={item.width}
              height={item.height}
              alt={item.alt ?? t('漫画页面')}
              retryGeneration={retryGeneration}
              active={active}
              controlled
            />
          );
        }}
      />
    );
  }

  return (
    <article className="text-reader">
      <h1>{reader.title ?? t('阅读内容')}</h1>
      {reader.content ? (
        <p className="chapter-text">{reader.content}</p>
      ) : (
        <StatusMessage tone="warning" title={t('没有可用内容')}>
          {t('来源没有返回可阅读或播放的内容。')}
        </StatusMessage>
      )}
    </article>
  );
}

export function ReaderPage({
  mode,
  parts,
  navigate,
  embedded = false,
  active = true,
  requestedPage = 0,
}: {
  mode: 'read' | 'watch';
  parts: string[];
  navigate: (to: string, replace?: boolean) => void;
  embedded?: boolean;
  active?: boolean;
  requestedPage?: number;
}) {
  const source = decodeURIComponent(parts[0] ?? '');
  const workId = decodeURIComponent(parts[1] ?? '');
  const chapterId = decodeURIComponent(parts[2] ?? '');
  const [attempt, setAttempt] = useState(0);
  const [showBlocked, setShowBlocked] = useState(false);
  const progressKey = chapterIdentityKey({ source, workId, chapterId });
  const [failedLocal, setFailedLocal] = useState<string>();
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const onlineOnly = failedLocal === progressKey;
  const fallback = useCallback(() => setFailedLocal(progressKey), [progressKey]);
  useEffect(() => {
    setNoticeDismissed(false);
    setFailedLocal(undefined);
  }, [progressKey]);
  const state = useAsync(
    (signal) => api.reader(source, workId, chapterId, signal, showBlocked, !onlineOnly),
    [source, workId, chapterId, attempt, showBlocked, onlineOnly],
    (value) => {
      if (value.webPlayer) void api.webPlayerControl(value.webPlayer.controlUrl, { action: 'close' }, true).catch(() => undefined);
    },
  );

  useEffect(() => {
    const refresh = () => setAttempt((value) => value + 1);
    window.addEventListener('hp:session-rotated', refresh);
    return () => window.removeEventListener('hp:session-rotated', refresh);
  }, []);

  const [media, setMedia] = useState<HTMLMediaElement | null>(null);
  const [token, setToken] = useState<string>();
  const [tokenAttempt, setTokenAttempt] = useState(0);
  const [mediaError, setMediaError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [localPage, setLocalPage] = useState<{ key: string; page: number }>();
  const [selectedMedia, setSelectedMedia] = useState<{ auth: MediaTokenRequest; format?: string; choiceId?: string }>();
  const [availableChoices, setAvailableChoices] = useState<MediaChoiceItem[]>([]);
  const [activeChoiceId, setActiveChoiceId] = useState('');

  const shared = useSharedState();
  const pageCount = state.data?.offlineContent?.blocks?.length ?? state.data?.blocks?.length ?? state.data?.pages?.length ?? 0;
  const previewIndex = Number.isSafeInteger(requestedPage) && requestedPage > 0 && pageCount
    ? Math.min(requestedPage, pageCount) - 1
    : undefined;
  const initialPage = localPage?.key === progressKey ? localPage.page
    : previewIndex ?? Math.max(0, Math.min(pageCount - 1, state.data?.pageProgress ?? 0));

  const queue = useRef(Promise.resolve());
  const progressVersions = useRef(new Map<string, number>());
  useEffect(() => {
    if (state.data?.version) progressVersions.current.set(progressKey, state.data.version);
  }, [progressKey, state.data?.version]);

  const resumePosition = useRef<number | undefined>(undefined);
  const resumePaused = useRef<boolean | undefined>(undefined);
  const [playbackNotice, setPlaybackNotice] = useState('');
  useEffect(() => {
    resumePosition.current = undefined;
    setSelectedMedia(undefined);
  }, [source, workId, chapterId]);

  const authorEpoch = new URLSearchParams(window.location.search).get('authorEpoch');
  const persist = useCallback(
    (progress: ProgressState) => {
      if (progress.page === undefined) resumePosition.current = progress.position;
      if (!active || shared.incognito || state.data?.category === 'live') return;
      const identity = { source, workId, chapterId };
      const data =
        progress.page !== undefined
          ? { page: progress.page, pageCount: state.data?.offlineContent?.blocks?.length ?? state.data?.blocks?.length ?? state.data?.pages?.length }
          : { position: progress.position, duration: progress.duration };
      queue.current = queue.current.catch(() => undefined).then(async () => {
        try {
          const saved = await api.saveHistory(identity.source, identity.workId, identity.chapterId, {
            ...data, ...(authorEpoch===null?{}:{authorEpoch}),
            version: progressVersions.current.get(progressKey),
          });
          if (saved.saved) progressVersions.current.set(progressKey, saved.version);
          setSaveError(undefined);
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            typeof (error.details as { version?: number } | undefined)?.version === 'number'
          ) {
            progressVersions.current.set(progressKey, (error.details as { version: number }).version);
          }
          setSaveError(t('进度保存失败：') + errorMessage(error));
        }
      });
    },
    [active, source, workId, chapterId, progressKey, mode, authorEpoch, shared.incognito, state.data?.category, state.data?.offlineContent?.blocks?.length, state.data?.blocks?.length, state.data?.pages?.length],
  );

  const pageSave = useRef<{ page: number; save: () => void } | undefined>(undefined);
  const pageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushPage = useCallback(() => {
    if (pageTimer.current) clearTimeout(pageTimer.current);
    pageTimer.current = undefined;
    const pending = pageSave.current;
    pageSave.current = undefined;
    pending?.save();
  }, []);
  const savePage = useCallback(
    (page: number) => {
      setLocalPage({ key: progressKey, page });
      if (pageSave.current?.page === page) return;
      pageSave.current = { page, save: () => persist({ page, position: 0, updatedAt: Date.now() }) };
      if (pageTimer.current) clearTimeout(pageTimer.current);
      pageTimer.current = setTimeout(flushPage, 1000);
    },
    [persist, progressKey, flushPage],
  );

  const openedPreview = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!active || previewIndex === undefined) return;
    const target = JSON.stringify([progressKey, previewIndex]);
    if (openedPreview.current === target) return;
    openedPreview.current = target;
    savePage(previewIndex);
  }, [active, previewIndex, progressKey, savePage]);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden) flushPage();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', flushPage);
    return () => {
      flushPage();
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', flushPage);
    };
  }, [progressKey, flushPage]);

  useMediaLifecycle(active ? media : null, progressKey, persist);
  useEffect(() => {
    if (!active) media?.pause();
  }, [active, media]);

  useEffect(() => {
    if (!media) return;
    const position = state.data?.category === 'live' ? undefined : resumePosition.current ?? state.data?.videoPosition;
    const restore = () => {
      if (typeof position === 'number' && Number.isFinite(position) && position > 0 && media.currentTime === 0) {
        media.currentTime = Math.min(position, Number.isFinite(media.duration) ? media.duration : position);
      }
      if (resumePaused.current === false) {
        void media
          .play()
          .then(() => setPlaybackNotice(''))
          .catch(() => setPlaybackNotice(t('浏览器暂停了自动恢复，请点击播放器继续播放。')));
      }
    };
    if (media.readyState >= 1) restore();
    else media.addEventListener('loadedmetadata', restore, { once: true });
    return () => media.removeEventListener('loadedmetadata', restore);
  }, [media, state.data?.videoPosition, state.data?.category, token]);

  const preservePosition = useCallback(() => {
    if (media) {
      if (media.currentTime > 0) resumePosition.current = media.currentTime;
      resumePaused.current = media.paused;
    }
  }, [media]);

  const grant = useMediaGrant(selectedMedia?.auth ?? state.data?.mediaAuthorization, tokenAttempt, preservePosition);
  useEffect(() => {
    setToken(grant.token);
    setMediaError(grant.error);
  }, [grant.token, grant.error]);

  useEffect(() => {
    if (!mediaError || tokenAttempt >= 2) return;
    const timer = setTimeout(() => {
      if (media && media.currentTime > 0) resumePosition.current = media.currentTime;
      setTokenAttempt((value) => value + 1);
    }, 500 * 2 ** tokenAttempt);
    return () => clearTimeout(timer);
  }, [mediaError, tokenAttempt, media]);

  const reader = state.data;
  const novelOffset = useRef(0);
  const persistText = useCallback(
    (offset: number) => {
      novelOffset.current = offset;
      if (shared.incognito || !state.data) return;
      const key = progressKey;
      queue.current = queue.current.catch(() => undefined).then(async () => {
        try {
          const saved = await api.saveHistory(source, workId, chapterId, {
            textOffset: offset,
            textLength: state.data?.textLength,
            version: progressVersions.current.get(key),
          });
          if (saved.saved) progressVersions.current.set(key, saved.version);
          setSaveError(undefined);
        } catch (error) {
          if (error instanceof ApiError && typeof (error.details as { version?: number } | undefined)?.version === 'number') {
            progressVersions.current.set(key, (error.details as { version: number }).version);
          }
          setSaveError(t('进度保存失败：') + errorMessage(error));
        }
      });
    },
    [source, workId, chapterId, progressKey, shared.incognito, state.data],
  );

  const visited = useRef<string | undefined>(undefined);
  const recordVisit = useCallback(async () => {
    try {
      const saved = await api.saveHistory(source, workId, chapterId, { version: progressVersions.current.get(progressKey) });
      if (saved.saved) progressVersions.current.set(progressKey, saved.version);
      setSaveError(undefined);
    } catch (error) {
      setSaveError(t('网页访问记录保存失败：') + errorMessage(error));
    }
  }, [source, workId, chapterId, progressKey]);

  useEffect(() => {
    if (active && reader?.webPlayer && shared.incognito === false && reader.category !== 'live' && visited.current !== progressKey) {
      visited.current = progressKey;
      void recordVisit();
    }
  }, [reader?.webPlayer?.playerId, shared.incognito, reader?.category, progressKey, recordVisit, active]);

  const sourceNames = useContext(SourceNames);
  const sourceCatalog = useContext(SourceCatalog);
  const sourceRecord = sourceCatalog.data?.find((item) => item.source === source);
  const workHref = '/work/' + [source, workId].map(encodeURIComponent).join('/');
  const sourceHref = '/source/' + encodeURIComponent(source);
  const offlineTask = reader?.offlineTaskId ?? reader?.partialOfflineTaskId;
  const offlineHref = offlineTask
    ? '/offline/' + encodeURIComponent(offlineTask) + (reader?.offlineTaskId ? '' : '?incomplete=1')
    : undefined;
  const isArticleView = Boolean(reader && (reader.mediaKind === 'article' || reader.blocks || reader.offlineContent?.blocks));

  return (
    <ReadingChrome active={!embedded && Boolean(reader && ['comic', 'novel'].includes(reader.mediaKind))}>
      {!embedded && isArticleView && reader ? (
        <div className="article-work-topbar reader-article-topbar">
          <div className="reader-article-topbar-left">
            <a
              className="work-source-pill"
              href={sourceHref}
              onClick={(event) => navigateClick(event, navigate, sourceHref)}
            >
              <SourceAvatar
                sourceKey={source}
                name={sourceNames[source] ?? source}
                category={String(sourceRecord?.manifest?.category ?? reader.category ?? '')}
                brandColor={sourceRecord?.manifest?.color}
                size="sm"
              />
              <span>{sourceNames[source] ?? source}</span>
            </a>
            <a
              className="editorial-inline-link reader-work-link"
              href={workHref}
              onClick={(event) => navigateClick(event, navigate, workHref)}
            >
              {t('作品详情')}
            </a>
          </div>
          <div className="article-work-topbar-actions">
            {reader.offlineContent ? <span className="chip">{t('本地离线')}</span> : null}
            {shared.incognito ? <span className="muted">{t('无痕浏览，不保存进度')}</span> : null}
            <FavoriteButton
              work={{ source, workId, title: reader.workTitle || reader.title || workId }}
              className="chip media-fav-btn"
              navigate={navigate}
            />
            <MediaDownloadButton
              source={source}
              workId={workId}
              chapterId={chapterId}
              chapterTitle={reader.workTitle || reader.title}
              mediaKind="article"
              offlineTaskId={reader.offlineTaskId}
              navigate={navigate}
            />
          </div>
        </div>
      ) : !embedded ? (
        <div className="reader-top">
          <a className="editorial-inline-link reader-work-link" href={workHref} onClick={(event) => navigateClick(event, navigate, workHref)}>
            {t('作品详情')}
          </a>
          <div className="action-row" style={{ margin: 0 }}>
            {reader?.offlineContent ? (
              <span className="chip">{t('本地离线')}</span>
            ) : offlineHref ? (
              <a
                className="chip"
                href={offlineHref}
                onClick={(e) => navigateClick(e, navigate, offlineHref)}
              >
                {reader?.offlineTaskId ? t('使用离线文件打开') : t('边下边读（离线缓存）')}
              </a>
            ) : null}
            {shared.incognito ? <span>{t('无痕浏览，不保存进度')}</span> : null}
          </div>
        </div>
      ) : null}

      {reader && (reader.offlineFallback || onlineOnly) && !noticeDismissed ? (
        <div role="status" className="action-row">
          {t('本地离线文件不可用，已自动切换在线源')}
          <button className="chip" onClick={() => setNoticeDismissed(true)}>{t('关闭')}</button>
        </div>
      ) : null}
      {saveError ? (
        <StatusMessage tone="danger" title={t('进度尚未保存')}>
          {saveError}
          <button
            className="chip"
            onClick={() =>
              reader?.webPlayer
                ? void recordVisit()
                : reader?.mediaKind === 'novel'
                  ? persistText(novelOffset.current)
                  : persist(
                      media
                        ? {
                            position: media.currentTime,
                            duration: Number.isFinite(media.duration) ? media.duration : undefined,
                            updatedAt: Date.now(),
                          }
                        : { page: initialPage, position: 0, updatedAt: Date.now() },
                    )
            }
          >
            {t('重试保存')}
          </button>
        </StatusMessage>
      ) : null}

      {state.error instanceof ApiError && state.error.code === 'BLOCKED' ? (
        <button className="chip" onClick={() => setShowBlocked(true)}>
          {t('临时显示此章节')}
        </button>
      ) : null}

      <StateView loading={state.loading} error={state.error} empty={false}>
        {reader && !reader.webPlayer && !['video', 'voice', 'article', 'novel'].includes(reader.mediaKind) && !isArticleView && !embedded ? (
          <ReaderNavigation source={source} workId={workId} chapterId={chapterId} />
        ) : null}
        <section className={'reader-canvas reader-kind-' + (reader?.mediaKind ?? 'loading')}>
          {playbackNotice ? <p role="status">{playbackNotice}</p> : null}
          {reader?.webPlayer ? (
            <ControlledWebPlayer key={reader.webPlayer.playerId} player={reader.webPlayer} onRetry={() => setAttempt((value) => value + 1)} />
          ) : reader?.mediaKind === 'novel' ? (
            <NovelReader reader={reader} initialOffset={reader.textOffset ?? 0} onOffsetChange={persistText} navigate={navigate} workHref={workHref} />
          ) : reader?.blocks || reader?.offlineContent?.blocks ? (
            <ArticleContent
              visible={active}
              onFailure={fallback}
              reader={reader}
              initialPage={initialPage}
              onPageChange={savePage}
              navigate={navigate}
              showBlocked={showBlocked}
            />
          ) : reader?.offlineContent ? (
            <OfflineReader key={progressKey} content={reader.offlineContent} active={active} requestedPage={requestedPage} onFailure={fallback} />
          ) : reader ? (
            <ReaderContent
              key={chapterIdentityKey({ source, workId, chapterId })}
              reader={reader}
              mediaKind={reader.mediaKind}
              formatHint={selectedMedia?.format ?? reader.format}
              navigate={navigate}
              chapterId={chapterId}
              embedded={embedded}
              active={active}
              offlineTaskId={reader.offlineTaskId}
              mediaChoices={availableChoices.length ? availableChoices : reader.mediaChoices}
              activeChoiceId={selectedMedia?.choiceId ?? activeChoiceId}
              onSelectChoice={(choice) => {
                preservePosition();
                setMediaError(undefined);
                setSelectedMedia({ auth: choice.mediaAuthorization, format: choice.format, choiceId: choice.id });
                setActiveChoiceId(choice.id);
                setTokenAttempt(0);
              }}
              playbackOptions={
                reader.mediaAuthorization &&
                ['video', 'voice'].includes(reader.mediaKind) &&
                (!reader.nodeType || ['audio', 'video'].includes(reader.nodeType)) ? (
                  <MediaChoices
                    audio={reader.nodeType === 'audio' || (reader.mediaKind === 'voice' && !reader.nodeType)}
                    source={source}
                    workId={workId}
                    chapterId={chapterId}
                    initialItems={reader.mediaChoices}
                    failed={mediaError}
                    onStateChange={(items, selected) => {
                      setAvailableChoices(items);
                      if (selected) setActiveChoiceId(selected);
                    }}
                    onSelect={(auth, fmt) => {
                      preservePosition();
                      setMediaError(undefined);
                      setSelectedMedia({ auth, format: fmt });
                      setTokenAttempt(0);
                    }}
                  />
                ) : null
              }
              token={token}
              mediaError={mediaError}
              initialPage={initialPage}
              retryGeneration={tokenAttempt}
              setMedia={setMedia}
              setMediaError={setMediaError}
              onPageChange={savePage}
              onRetry={() => {
                if (media && media.currentTime > 0) resumePosition.current = media.currentTime;
                setToken(undefined);
                setMediaError(undefined);
                setSelectedMedia(undefined);
                setTokenAttempt(0);
                setAttempt((value) => value + 1);
              }}
              chapterFooter={
                !embedded && reader.mediaKind === 'comic' ? (
                  <ReaderNavigation source={source} workId={workId} chapterId={chapterId} />
                ) : undefined
              }
            />
          ) : null}
        </section>
        {reader && !reader.webPlayer && reader.offlineContent && reader.mediaKind === 'comic' && !embedded ? (
          <ReaderNavigation source={source} workId={workId} chapterId={chapterId} />
        ) : null}
        {reader?.category === 'live' ? (
          <div className="live-tools">
            {reader.mediaAuthorization ? <RecordingControls source={source} workId={workId} chapterId={chapterId} /> : null}
            {reader.liveChatAvailable ? <LiveChat source={source} workId={workId} /> : null}
          </div>
        ) : null}
      </StateView>
    </ReadingChrome>
  );
}
