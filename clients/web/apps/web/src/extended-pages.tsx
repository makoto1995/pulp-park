import { uuid } from './uuid.js';
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { confirmAction, showToast } from '@hentai-park/design-system';
import { api, ApiError, request, type MediaTokenRequest, type Subscription } from './api.js';
import { AppNavigate, SourceCatalog, SourceNames, navigateClick } from './app/app-context.js';
import { ContentImage } from './content-controls.js';
import { FilePicker } from './file-picker.js';
import { t } from './i18n.js';
import { useMediaGrant } from './media-grant.js';
import { MediaSurface } from './media-surface.js';
import {
  downloadAndroidFile,
  isAndroidTauri,
  isTauriTavernInstalled,
  openExternalUrl,
  sendAndroidFileToTauriTavern,
  sendAndroidUrlToTauriTavern,
  shareAndroidTextFile,
} from './tauri-bridge.js';
import { FavoriteButton } from './shared/favorite-button.js';
import { renderLinkedText, resolveSourceReferer } from './shared/linked-text.js';
import { MediaDownloadButton, type PostDownloadItem } from './shared/media-download-button.js';
import { MediaLightboxModal, type LightboxMediaItem } from './shared/media-lightbox.js';
import { ReadVerification, SourceLoginControls, verificationIdOf } from './source-login-controls.js';
import { useOpenedSubscription } from './subscription-navigation.js';

type Row = Record<string, unknown>;
const enc = encodeURIComponent;
const errorText = (e: unknown) => (e instanceof Error ? e.message : t('请求未能完成。'));

function usePage<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [rawError, setRawError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError('');
    setRawError(undefined);
    void request<T>(path, { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) setData(value);
      })
      .catch((err) => {
        if (!abort.signal.aborted) {
          setError(errorText(err));
          setRawError(err);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [path, attempt]);
  return { data, error, rawError, loading, retry: () => setAttempt((n) => n + 1) };
}

function isVerificationError(err: unknown): boolean {
  const code = err instanceof ApiError ? (err.code ?? '') : '';
  return ['VERIFICATION_REQUIRED', 'CONFIRM_REQUIRED', 'CLOUDFLARE'].includes(code) || Boolean(verificationIdOf(err));
}

function isLoginError(err: unknown): boolean {
  const code = err instanceof ApiError ? (err.code ?? '') : '';
  return ['LOGIN_REQUIRED', 'AUTH'].includes(code);
}

function SourceRecoveryActions({
  source,
  error,
  onRetry,
  navigate,
}: {
  source: string;
  error: unknown;
  onRetry: () => void;
  navigate?: (href: string, replace?: boolean) => void;
}) {
  const verificationId = verificationIdOf(error);
  const needsVerification = isVerificationError(error);
  const needsLogin = isLoginError(error);
  const sourceHref = '/source/' + enc(source);
  return (
    <>
      {verificationId ? (
        <ReadVerification source={source} error={error} onRetry={onRetry} />
      ) : needsVerification ? (
        <SourceLoginControls source={source} verification onCompleted={onRetry} />
      ) : null}
      {needsLogin ? (
        <a
          className="chip navigation-link"
          href={sourceHref}
          onClick={(e) => {
            if (navigate) navigateClick(e, navigate, sourceHref);
          }}
        >
          {t('前往站点登录或验证')}
        </a>
      ) : null}
    </>
  );
}

function ContentVideo({
  authorization,
  format,
  source,
  workId,
  mediaId,
}: {
  authorization: MediaTokenRequest;
  format?: string;
  source: string;
  workId: string;
  mediaId: string;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const position = useRef(0);
  const resume = useRef(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [currentAuthorization, setCurrentAuthorization] = useState(authorization);
  useEffect(() => setCurrentAuthorization(authorization), [authorization]);
  const changed = useCallback(() => {
    if (video.current) {
      position.current = video.current.currentTime;
      resume.current = !video.current.paused;
    }
  }, []);
  const grant = useMediaGrant(currentAuthorization, attempt, changed);

  useEffect(() => {
    if (!grant.token) return;
    const abort = new AbortController();
    let cleanup: (() => void) | undefined;
    setError('');
    void (async () => {
      const url = '/api/v1/media/' + enc(grant.token!);
      let type = format;
      if (!type) {
        const head = await fetch(url, { method: 'HEAD', credentials: 'include', signal: abort.signal });
        if (!head.ok) throw Error(t('媒体授权无法读取，请重试。'));
        type = head.headers.get('content-type') ?? '';
      }
      if (abort.signal.aborted || !video.current) return;
      if (type === 'hls' || /mpegurl/i.test(type)) {
        const { attachHls } = await import('./hls.js');
        if (!abort.signal.aborted && video.current) cleanup = attachHls(video.current, url, setError);
      } else video.current.src = url;
    })().catch((err) => {
      if (!abort.signal.aborted) setError(errorText(err));
    });
    return () => {
      abort.abort();
      cleanup?.();
      if (video.current) {
        video.current.pause();
        video.current.removeAttribute('src');
        video.current.load();
      }
    };
  }, [grant.token, format, attempt]);

  return (
    <div className="post-video-frame">
      {error || grant.error ? (
        <p role="alert" className="action-row">
          {error || grant.error}
          <button
            className="chip"
            onClick={() => {
              changed();
              void request<{ mediaAuthorization: MediaTokenRequest }>(
                '/api/v1/posts/' + [source, workId].map(enc).join('/') + '/media/' + enc(mediaId),
              )
                .then((value) => {
                  setCurrentAuthorization(value.mediaAuthorization);
                  setAttempt((n) => n + 1);
                })
                .catch((err) => setError(errorText(err)));
            }}
          >
            {t('重试视频授权')}
          </button>
        </p>
      ) : null}
      <MediaSurface globalShortcuts={false}>
        <video
          ref={video}
          playsInline
          preload="metadata"
          aria-label={t('帖子视频播放器')}
          onLoadedMetadata={() => {
            if (video.current) {
              if (position.current > 0) video.current.currentTime = position.current;
              if (resume.current) void video.current.play().catch(() => {});
            }
          }}
          onError={() => setError(t('视频加载失败，请重取授权。'))}
        />
      </MediaSurface>
    </div>
  );
}

export function PostDownloads({
  post,
}: {
  post: { source: unknown; id: unknown; workId?: unknown; locked?: unknown; text?: unknown; textDownloadNodeId?: unknown; media?: unknown };
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const add = async (id: string, preview = false) => {
    setBusy(id);
    try {
      await api.createDownload({
        source: String(post.source),
        workId: String(post.workId ?? post.id),
        chapterId: id,
        variant: preview ? 'preview' : 'original',
      });
      setMessage(t('已加入后台下载队列。'));
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="action-row" role="group" aria-label={t('帖子离线下载')}>
      {!post.locked && String(post.text ?? '').length ? (
        <button className="chip" disabled={!!busy} onClick={() => void add(String(post.textDownloadNodeId))}>
          {t('下载帖子正文')}
        </button>
      ) : null}
      {((post.media as Row[]) ?? [])
        .filter((item) => !post.locked || item.previewOnly)
        .map((item, index) => (
          <button
            className="chip"
            key={String(item.id)}
            disabled={!!busy}
            onClick={() => void add(String(item.downloadNodeId ?? item.id), item.previewOnly === true)}
          >
            {t('下载媒体 ')}
            {index + 1}
            {item.previewOnly ? ' · ' + t('仅原站公开预览') : null}
          </button>
        ))}
      {message ? (
        <p role="status">
          {message} <a href="/downloads">{t('查看下载')}</a>
        </p>
      ) : null}
    </div>
  );
}

function formatPostDate(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const ts = Date.parse(text);
  if (!Number.isFinite(ts)) return text;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec >= 0 && diffSec < 60) return t('刚刚');
  if (diffSec >= 60 && diffSec < 3600) return t('{count} 分钟前', { count: Math.floor(diffSec / 60) });
  if (diffSec >= 3600 && diffSec < 86400) return t('{count} 小时前', { count: Math.floor(diffSec / 3600) });
  if (diffSec >= 86400 && diffSec < 86400 * 7) return t('{count} 天前', { count: Math.floor(diffSec / 86400) });
  return new Date(ts).toLocaleDateString();
}

function PostCard({
  post,
  standalone = false,
  channelTarget,
  channelLabel,
  navigate,
}: {
  post: Row;
  standalone?: boolean;
  channelTarget?: string;
  channelLabel?: string;
  navigate?: (to: string) => void;
}) {
  const ctxNavigate = useContext(AppNavigate);
  const sourceCatalog = useContext(SourceCatalog);
  const sourceNames = useContext(SourceNames);
  const postReferer = resolveSourceReferer(post.url, typeof post.source === 'string' ? post.source : undefined, sourceCatalog.data);
  const navFn = navigate ?? ctxNavigate;
  const Heading = standalone ? 'h1' : 'h2';
  const [active, setActive] = useState('');
  const [reveal, setReveal] = useState(false);
  const [expandedText, setExpandedText] = useState(standalone);
  const [selected, setSelected] = useState<{ source: unknown; postId: unknown; mediaId: string }>();
  const opener = useRef<HTMLButtonElement | null>(null);

  const closeGallery = useCallback(() => {
    setSelected(undefined);
    const target = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    setReveal(false);
    setActive('');
    setSelected(undefined);
    setExpandedText(standalone);
  }, [post.source, post.id, post.blocked, post.media, standalone]);

  if (post.blocked && !reveal) {
    return (
      <article className="editorial-post is-blocked">
        <p>{t('已按屏蔽规则隐藏此帖子。')}</p>
        <button type="button" className="chip" onClick={() => setReveal(true)}>
          {t('临时显示此帖子')}
        </button>
      </article>
    );
  }

  const source = String(post.source ?? '');
  const postWorkId = String(post.workId ?? post.id ?? '');
  const postTitle = String(post.title ?? '').trim();
  const postText = String(post.text ?? '').trim();
  const displayTitle = postTitle || (postText ? postText.split(/\r?\n/)[0]!.slice(0, 72) : postWorkId);
  const postHref = '/post/' + [source, postWorkId].map(enc).join('/');
  const media = Array.isArray(post.media) ? (post.media as Row[]) : [];

  // Unified lightbox gallery enabled in BOTH channel feeds and standalone post pages!
  const gallery: LightboxMediaItem[] = media.flatMap((item) => {
    if (
      (item.hiddenByPreferences && !reveal) ||
      item.blurred ||
      (post.locked && !item.previewOnly) ||
      (item.type !== 'image' && item.type !== 'video') ||
      !item.mediaAuthorization
    ) {
      return [];
    }
    return [
      {
        id: String(item.id),
        type: item.type,
        authorization: item.mediaAuthorization as MediaTokenRequest,
        format: typeof item.format === 'string' ? item.format : undefined,
        caption: item.previewOnly ? t('仅原站公开预览') : undefined,
      },
    ];
  });

  const galleryIndex =
    selected && selected.source === post.source && selected.postId === post.id
      ? gallery.findIndex((item) => item.id === selected.mediaId)
      : -1;

  const openGallery = (mediaId: string, button?: HTMLButtonElement | null) => {
    if (button) opener.current = button;
    setActive('');
    setSelected({ source: post.source, postId: post.id, mediaId });
  };

  // Separate hidden-preference notices, visible image grid, and video blocks
  const hiddenMedia = media.filter((item) => item.hiddenByPreferences && !reveal);
  const visibleMedia = media.filter((item) => !(item.hiddenByPreferences && !reveal));
  const imageItems = visibleMedia.filter((item) => item.type === 'image');
  const videoItems = visibleMedia.filter((item) => item.type !== 'image');

  const maxGridTiles = standalone ? imageItems.length : 6;
  const displayedImages = imageItems.slice(0, maxGridTiles);
  const overflowCount = imageItems.length - displayedImages.length;
  const gridVariant =
    displayedImages.length === 1
      ? 'count-1'
      : displayedImages.length === 2
        ? 'count-2'
        : displayedImages.length === 3
          ? 'count-3'
          : displayedImages.length === 4
            ? 'count-4'
            : 'count-many';

  const isLongText = !standalone && (postText.length > 280 || postText.split('\n').length > 6);

  // Build download items list for MediaDownloadButton
  const postDownloadItems: PostDownloadItem[] = [];
  if (!post.locked && postText.length > 0 && post.textDownloadNodeId) {
    postDownloadItems.push({
      id: 'text',
      label: t('下载帖子正文'),
      chapterId: String(post.textDownloadNodeId),
    });
  }
  media
    .filter((item) => !post.locked || item.previewOnly)
    .forEach((item, index) => {
      postDownloadItems.push({
        id: String(item.id),
        label: (item.type === 'video' ? t('视频 ') : t('图片 ')) + (index + 1),
        chapterId: String(item.downloadNodeId ?? item.id),
        previewOnly: item.previewOnly === true,
      });
    });

  const canDownloadPost =
    (!post.locked && postText.length > 0) || media.some((item) => !post.locked || item.previewOnly);

  const favWork = {
    source,
    workId: postWorkId,
    title: displayTitle,
    mediaKind: 'article' as const,
    presentation: 'post' as const,
    category: 'other',
    capabilities: {},
  };

  const formattedDate = formatPostDate(post.date);
  const authorMeta = channelLabel || (typeof post.author === 'string' ? post.author : '') || sourceNames[source] || source;
  const norm = (value: string) => value.replace(/^@/, '').trim().toLowerCase();
  const titleRepeatsAuthor =
    Boolean(postTitle) &&
    (norm(postTitle) === norm(authorMeta) || (Boolean(channelTarget) && norm(postTitle) === norm(channelTarget ?? '')));

  return (
    <article className={`editorial-post${standalone ? ' is-standalone' : ''}`} aria-label={displayTitle}>
      <header className="editorial-post-head">
        <div className="editorial-post-byline">
          <span className="editorial-post-author">{authorMeta}</span>
          {formattedDate ? (
            <time dateTime={String(post.date ?? '')} title={String(post.date ?? '')}>
              {formattedDate}
            </time>
          ) : null}
          {post.locked ? <span className="editorial-post-badge">{t('仅公开预览')}</span> : null}
          {reveal && (post.blocked || media.some((item) => item.hiddenByPreferences)) ? (
            <button
              type="button"
              className="editorial-post-inline-btn"
              onClick={() => {
                setActive('');
                setReveal(false);
              }}
            >
              {post.blocked ? t('恢复屏蔽') : t('恢复隐藏预览')}
            </button>
          ) : null}
        </div>
        {postTitle && postTitle !== postText && (standalone || !titleRepeatsAuthor) ? (
          <Heading className="editorial-post-title" title={postTitle}>
            {standalone ? (
              postTitle
            ) : (
              <a href={postHref} onClick={(e) => navigateClick(e, navFn, postHref)}>
                {postTitle}
              </a>
            )}
          </Heading>
        ) : standalone ? (
          <h1 className="editorial-post-title" title={displayTitle}>
            {displayTitle}
          </h1>
        ) : null}
      </header>

      {post.locked ? <p className="editorial-post-lock-note">{t('原站锁定，仅显示明确公开的内容。')}</p> : null}

      {postText ? (
        <div className="editorial-post-text-wrap">
          <p className={`editorial-post-text${isLongText && !expandedText ? ' is-clamped' : ''}`}>
            {renderLinkedText(postText, postReferer)}
          </p>
          {isLongText ? (
            <button
              type="button"
              className="editorial-post-expand"
              aria-expanded={expandedText}
              onClick={() => setExpandedText((v) => !v)}
            >
              {expandedText ? t('收起') : t('展开全文')}
            </button>
          ) : null}
        </div>
      ) : null}

      {hiddenMedia.length > 0 ? (
        <div className="editorial-post-hidden-notice">
          <span>{t('公开预览已按偏好隐藏。')}</span>
          <button type="button" className="chip" onClick={() => setReveal(true)}>
            {t('临时显示公开预览')}
          </button>
        </div>
      ) : null}

      {displayedImages.length > 0 ? (
        <div className={`post-media-grid ${gridVariant}`}>
          {displayedImages.map((item, idx) => {
            const gIdx = gallery.findIndex((entry) => entry.id === String(item.id));
            const isOverflowTile = overflowCount > 0 && idx === displayedImages.length - 1;
            const canOpen = gIdx >= 0;
            return (
              <figure className="post-grid-tile" key={String(item.id)}>
                <div className="post-grid-media" style={item.blurred ? { filter: 'blur(12px)' } : undefined}>
                  {canOpen ? (
                    <button
                      type="button"
                      className="post-gallery-open"
                      aria-label={t('浏览相册') + ' · ' + (gIdx + 1) + ' / ' + gallery.length}
                      onClick={(event) => openGallery(String(item.id), event.currentTarget)}
                    />
                  ) : null}
                  <ContentImage authorization={item.mediaAuthorization as MediaTokenRequest} alt={t('帖子图片')} />
                  {isOverflowTile ? (
                    <span className="post-grid-overflow" aria-hidden="true">
                      +{overflowCount}
                    </span>
                  ) : null}
                  {item.previewOnly ? <span className="post-tile-tag">{t('预览')}</span> : null}
                </div>
              </figure>
            );
          })}
        </div>
      ) : null}

      {videoItems.length > 0 ? (
        <div className="post-video-stack">
          {videoItems.map((item) => {
            const gIdx = gallery.findIndex((entry) => entry.id === String(item.id));
            return (
              <figure className="post-video-card" key={String(item.id)}>
                {active === String(item.id) ? (
                  <div className="post-video-active">
                    <ContentVideo
                      source={source}
                      workId={postWorkId}
                      mediaId={String(item.id)}
                      authorization={item.mediaAuthorization as MediaTokenRequest}
                      format={typeof item.format === 'string' ? item.format : undefined}
                    />
                    <div className="post-video-active-bar">
                      <button type="button" className="chip" onClick={() => setActive('')}>
                        {t('关闭视频')}
                      </button>
                      {gIdx >= 0 ? (
                        <button
                          type="button"
                          className="chip"
                          onClick={(e) => openGallery(String(item.id), e.currentTarget)}
                        >
                          {t('灯箱查看')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="post-video-poster">
                    {item.previewAuthorization ? (
                      <ContentImage authorization={item.previewAuthorization as MediaTokenRequest} alt={t('视频预览图')} />
                    ) : null}
                    <button
                      type="button"
                      className="post-video-play-btn"
                      aria-label={item.previewOnly ? t('播放公开预览') : t('播放此视频')}
                      onClick={() => setActive(String(item.id))}
                    >
                      <span className="poster-play-disc" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
                          <path d="M7.5 4.5v15l12-7.5-12-7.5Z" />
                        </svg>
                      </span>
                      <span className="poster-play-label">
                        {item.previewOnly ? t('播放公开预览') : t('播放视频')}
                      </span>
                    </button>
                    {item.previewOnly ? <span className="post-tile-tag">{t('仅原站公开预览')}</span> : null}
                  </div>
                )}
              </figure>
            );
          })}
        </div>
      ) : null}

      <footer className="editorial-post-footer">
        <FavoriteButton work={favWork} navigate={navFn} className="chip media-fav-btn" />
        {canDownloadPost ? (
          <MediaDownloadButton
            source={source}
            workId={postWorkId}
            chapterId="_"
            chapterTitle={displayTitle}
            mediaKind="post"
            navigate={navFn}
            downloadScope={
              channelTarget
                ? { target: channelTarget }
                : post.downloadScope && typeof post.downloadScope === 'object'
                  ? (post.downloadScope as Record<string, unknown>)
                  : undefined
            }
            postItems={postDownloadItems}
          />
        ) : null}
        {gallery.length > 1 ? (
          <button
            type="button"
            className="chip"
            onClick={(e) => openGallery(gallery[0]!.id, e.currentTarget)}
          >
            {t('浏览图集')} ({gallery.length})
          </button>
        ) : null}
        {!standalone ? (
          <a
            className="editorial-post-permalink"
            href={postHref}
            onClick={(e) => navigateClick(e, navFn, postHref)}
          >
            {t('查看详情')}
          </a>
        ) : null}
      </footer>

      {galleryIndex >= 0 ? (
        <MediaLightboxModal
          open
          title={displayTitle}
          items={gallery}
          index={galleryIndex}
          onIndexChange={(index) => setSelected({ source: post.source, postId: post.id, mediaId: gallery[index]!.id })}
          onClose={closeGallery}
        />
      ) : null}
    </article>
  );
}

export function ChannelPage({
  source,
  target: initialTarget = '',
  kind: initialKind = 'creator',
  navigate,
}: {
  source: string;
  target?: string;
  kind?: string;
  navigate?: (href: string, replace?: boolean) => void;
}) {
  const [target, setTarget] = useState(initialTarget);
  const [draft, setDraft] = useState(initialTarget);
  const [kind, setKind] = useState(initialKind);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [targets, setTargets] = useState<Row[]>([]);
  const [targetCursor, setTargetCursor] = useState<string>();
  const [moreTargets, setMoreTargets] = useState(false);
  const [posts, setPosts] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [morePosts, setMorePosts] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rawError, setRawError] = useState<unknown>();
  const [subBusyKey, setSubBusyKey] = useState('');
  const [bulkSubscribing, setBulkSubscribing] = useState(false);
  const saved = usePage<{ version: number; items: Row[] }>('/api/v1/channels/' + enc(source) + '/saved');
  const manifest = usePage<{ manifest: Row }>('/api/v1/sources/' + enc(source));
  const subscriptions = usePage<{ items: Subscription[] }>('/api/v1/subscriptions?limit=200');
  const controls = useRef<Set<AbortController>>(new Set());
  const base = '/api/v1/channels/' + enc(source);

  const remoteTargets = useCallback(
    async (next?: string) => {
      const c = new AbortController();
      controls.current.add(c);
      setLoading(true);
      setError('');
      setRawError(undefined);
      try {
        const q = new URLSearchParams({ kind, query: appliedQuery });
        if (next) q.set('cursor', next);
        const value = await request<{ items: Row[]; cursor?: string; hasNext?: boolean; queryApplied?: boolean }>(
          base + '/targets?' + q,
          { signal: c.signal },
        );
        if (!c.signal.aborted) {
          const items = value.queryApplied
            ? value.items
            : value.items.filter(
                (row) => !appliedQuery || [row.id, row.label].join(' ').toLocaleLowerCase().includes(appliedQuery.toLocaleLowerCase()),
              );
          setTargets((prior) => (next ? [...new Map([...prior, ...items].map((row) => [row.id, row])).values()] : items));
          setTargetCursor(value.cursor);
          setMoreTargets(value.hasNext === true);
        }
      } catch (err) {
        if (!c.signal.aborted) {
          setError(t('关注列表加载失败：') + errorText(err));
          setRawError(err);
        }
      } finally {
        controls.current.delete(c);
        if (!c.signal.aborted) setLoading(false);
      }
    },
    [source, kind, appliedQuery, base],
  );

  const loadPosts = useCallback(
    async (next?: string) => {
      if (!target) return;
      const c = new AbortController();
      controls.current.add(c);
      setLoading(true);
      setError('');
      setRawError(undefined);
      try {
        const q = new URLSearchParams({ target });
        if (next) q.set('cursor', next);
        const value = await request<{ items: Row[]; hasNext: boolean; cursor?: string }>(base + '/posts?' + q, {
          signal: c.signal,
        });
        if (!c.signal.aborted) {
          setPosts((prior) => (next ? [...new Map([...prior, ...value.items].map((p) => [p.id, p])).values()] : value.items));
          setCursor(value.cursor);
          setMorePosts(value.hasNext);
        }
      } catch (err) {
        if (!c.signal.aborted) {
          setError(errorText(err));
          setRawError(err);
        }
      } finally {
        controls.current.delete(c);
        if (!c.signal.aborted) setLoading(false);
      }
    },
    [base, target],
  );

  useEffect(() => {
    setPosts([]);
    setCursor(undefined);
    void loadPosts();
    return () => {
      for (const c of controls.current) c.abort();
      controls.current.clear();
    };
  }, [loadPosts]);

  const declaration = (manifest.data?.manifest.subscription ?? {}) as Row;
  const manifestCaps = (manifest.data?.manifest.capabilities ?? {}) as Record<string, unknown>;
  const updateDims = (
    (manifest.data?.manifest.updateSubscriptions as { dimensions?: Array<{ key: string; label?: string }> } | undefined)?.dimensions ?? []
  ).filter((d) => typeof d.key === 'string' && d.key);
  const subDimension = updateDims.find((d) => d.key === 'posts')?.key ?? updateDims[0]?.key ?? '';
  const canSubscribeUpdates = manifestCaps.subscriptionUpdates === true && Boolean(subDimension);

  const normKey = (v: string) => v.trim().replace(/^@/, '').toLocaleLowerCase();
  const findSubscription = (id: string): Subscription | undefined => {
    const key = normKey(id);
    if (!key) return undefined;
    return (subscriptions.data?.items ?? []).find(
      (item) =>
        item.source === source &&
        item.dimension === subDimension &&
        normKey(item.target) === key,
    );
  };

  useEffect(() => {
    if (declaration.joinedTargets === true) void remoteTargets();
  }, [remoteTargets, declaration.joinedTargets]);

  const open = (id: string) => {
    setTarget(id);
    const href = '/channel/' + enc(source) + '?target=' + enc(id);
    if (navigate) navigate(href, true);
    else window.history.replaceState(null, '', href);
  };
  const save = async () => {
    setError('');
    try {
      await request(base + '/saved', { method: 'POST', body: JSON.stringify({ input: draft, version: saved.data?.version ?? 0 }) });
      saved.retry();
    } catch (err) {
      setError(errorText(err));
    }
  };
  const subscribeTarget = async (id: string, label?: string) => {
    if (!canSubscribeUpdates || !id.trim()) return;
    setError('');
    setSubBusyKey(id);
    try {
      await api.createSubscription({
        source,
        dimension: subDimension,
        target: id.trim(),
        ...(label && label.trim() && label.trim() !== id.trim() ? { label: label.trim() } : {}),
        notify: true,
        enabled: true,
      });
      subscriptions.retry();
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubBusyKey('');
    }
  };
  const unsubscribeTarget = async (sub: Subscription) => {
    if (!(await confirmAction({ title: t('删除订阅并保留更新历史？'), danger: true }))) return;
    setError('');
    setSubBusyKey(sub.target);
    try {
      await api.deleteSubscription(sub.subscriptionId);
      subscriptions.retry();
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubBusyKey('');
    }
  };
  const subscribeDraft = async () => {
    if (!canSubscribeUpdates || !draft.trim()) return;
    setError('');
    setSubBusyKey('__draft__');
    try {
      const normalized = await request<{ id: string; label?: string }>(base + '/normalize', {
        method: 'POST',
        body: JSON.stringify({ input: draft }),
      });
      const existing = findSubscription(normalized.id);
      if (existing) {
        showToast(t('已订阅'), 'success');
        return;
      }
      await api.createSubscription({
        source,
        dimension: subDimension,
        target: normalized.id,
        ...(normalized.label && normalized.label !== normalized.id ? { label: normalized.label } : {}),
        notify: true,
        enabled: true,
      });
      subscriptions.retry();
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubBusyKey('');
    }
  };
  const unsubscribedTargets = targets.filter((row) => !findSubscription(String(row.id)));
  const subscribeAllTargets = async () => {
    if (!canSubscribeUpdates || bulkSubscribing || !unsubscribedTargets.length) return;
    setError('');
    setBulkSubscribing(true);
    let added = 0;
    try {
      for (const row of unsubscribedTargets.slice(0, 50)) {
        const id = String(row.id);
        const label = String(row.label ?? id);
        await api.createSubscription({
          source,
          dimension: subDimension,
          target: id,
          ...(label && label !== id ? { label } : {}),
          notify: true,
          enabled: true,
        });
        added++;
      }
      subscriptions.retry();
      window.dispatchEvent(new Event('hp:invalidate'));
      if (added > 0) showToast(t('已批量添加 {count} 项订阅', { count: added }), 'success');
    } catch (err) {
      if (added > 0) {
        subscriptions.retry();
        window.dispatchEvent(new Event('hp:invalidate'));
      }
      setError(errorText(err));
    } finally {
      setBulkSubscribing(false);
    }
  };

  const renderTargetItem = (row: Row, options?: { removable?: boolean }) => {
    const id = String(row.id ?? row.target ?? '');
    const label = String(row.label ?? row.name ?? id);
    if (!id) return null;
    const existingSub = canSubscribeUpdates ? findSubscription(id) : undefined;
    const itemBusy = bulkSubscribing || subBusyKey === id || (existingSub && subBusyKey === existingSub.target);
    return (
      <div key={id} className="channel-target-item">
        <button type="button" className="channel-target-open" onClick={() => open(id)}>
          <strong title={label}>{label}</strong>
          {label !== id ? <small title={id}>{id}</small> : null}
        </button>
        <div className="channel-target-actions">
          {canSubscribeUpdates ? (
            existingSub ? (
              <button
                type="button"
                className="chip channel-sub-btn is-subscribed"
                aria-pressed="true"
                disabled={Boolean(itemBusy)}
                title={t('取消订阅')}
                onClick={() => void unsubscribeTarget(existingSub)}
              >
                {itemBusy ? t('正在订阅…') : t('已订阅')}
              </button>
            ) : (
              <button
                type="button"
                className="chip channel-sub-btn"
                aria-pressed="false"
                disabled={Boolean(itemBusy)}
                onClick={() => void subscribeTarget(id, label)}
              >
                {itemBusy ? t('正在订阅…') : t('添加订阅')}
              </button>
            )
          ) : null}
          {options?.removable ? (
            <button
              type="button"
              className="chip danger-action"
              aria-label={t('移除已保存频道 ') + label}
              onClick={() =>
                void request(base + '/saved', {
                  method: 'DELETE',
                  body: JSON.stringify({ id: row.id, version: saved.data?.version }),
                })
                  .then(saved.retry)
                  .catch((err) => setError(errorText(err)))
              }
            >
              ×
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const currentTargetLabel = target
    ? String([...(saved.data?.items ?? []), ...targets].find((item) => String(item.id) === target)?.label ?? target)
    : '';
  const currentTargetSub = target && canSubscribeUpdates ? findSubscription(target) : undefined;

  const managementBody = (
    <>
      <form
        className="channel-entry-form"
        onSubmit={(e) => {
          e.preventDefault();
          void request<{ id: string }>(base + '/normalize', { method: 'POST', body: JSON.stringify({ input: draft }) })
            .then((row) => open(row.id))
            .catch((err) => setError(errorText(err)));
        }}
      >
        <div className="album-target-inline">
          <input
            aria-label={t('频道或用户链接/ID ')}
            required
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={typeof declaration.communityExample === 'string' ? declaration.communityExample : t('频道或用户链接/ID ')}
          />
          <button className={target ? 'secondary-link' : 'primary-link'} type="submit">
            {t('打开频道')}
          </button>
        </div>
        <div className="action-row" style={{ margin: 0 }}>
          {canSubscribeUpdates ? (
            <button
              className="chip"
              type="button"
              disabled={!draft.trim() || subBusyKey === '__draft__'}
              onClick={() => void subscribeDraft()}
            >
              {subBusyKey === '__draft__' ? t('正在订阅…') : t('添加订阅')}
            </button>
          ) : null}
          <button className="chip" type="button" disabled={!draft.trim()} onClick={() => void save()}>
            {t('保存到本地订阅')}
          </button>
        </div>
      </form>
      <section className="channel-section">
        <div className="channel-section-header">
          <h2>{t('已保存频道')}</h2>
        </div>
        {saved.error ? (
          <p role="status">
            {saved.error}
            <button className="chip" onClick={saved.retry}>
              {t('重新加载频道')}
            </button>
          </p>
        ) : saved.loading ? (
          <p role="status">{t('正在加载已保存频道')}</p>
        ) : !saved.data?.items.length ? (
          <p>{t('尚未保存频道')}</p>
        ) : (
          <div className="channel-target-grid">
            {saved.data?.items.map((row) => renderTargetItem(row, { removable: true }))}
          </div>
        )}
      </section>
      {declaration.joinedTargets === true ? (
        <section className="channel-section">
          <div className="channel-section-header">
            <h2>{t('原站关注列表')}</h2>
            {canSubscribeUpdates && unsubscribedTargets.length > 0 ? (
              <button
                type="button"
                className="chip"
                disabled={bulkSubscribing}
                onClick={() => void subscribeAllTargets()}
              >
                {bulkSubscribing
                  ? t('正在订阅…')
                  : `${t('全部添加订阅')} (${unsubscribedTargets.length})`}
              </button>
            ) : null}
          </div>
          {declaration.communities === true ? (
            <label>
              {t('频道类型 ')}
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="creator">{t('创作者')}</option>
                <option value="community">{t('社群')}</option>
              </select>
            </label>
          ) : null}
          <form
            className="form-row"
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedQuery(query);
            }}
          >
            <label>
              {t('查找已关注频道 ')}
              <input value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <button className="chip">{t('查找')}</button>
          </form>
          <div className="channel-target-grid">
            {targets.map((row) => renderTargetItem(row))}
          </div>
          {moreTargets ? (
            <button className="chip" disabled={loading} onClick={() => void remoteTargets(targetCursor)}>
              {t('加载更多已关注频道')}
            </button>
          ) : null}
        </section>
      ) : null}
    </>
  );

  return (
    <div className="channel-page-shell">
      <header className="page-header">
        <div>
          <h1>{target ? currentTargetLabel : t('频道与创作者')}</h1>
        </div>
        <div className="page-header-actions">
          {target && canSubscribeUpdates ? (
            currentTargetSub ? (
              <button
                type="button"
                className="chip channel-sub-btn is-subscribed"
                aria-pressed="true"
                disabled={subBusyKey === currentTargetSub.target}
                title={t('取消订阅')}
                onClick={() => void unsubscribeTarget(currentTargetSub)}
              >
                {t('已订阅')}
              </button>
            ) : (
              <button
                type="button"
                className="primary-link"
                disabled={subBusyKey === target}
                onClick={() => void subscribeTarget(target, currentTargetLabel)}
              >
                {subBusyKey === target ? t('正在订阅…') : t('订阅此频道')}
              </button>
            )
          ) : null}
          <a
            className="chip navigation-link"
            href={'/source/' + enc(source)}
            onClick={(e) => {
              if (navigate && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                navigate('/source/' + enc(source));
              }
            }}
          >
            {t('站点主页')}
          </a>
        </div>
      </header>
      {target ? (
        <details className="detail-secondary channel-management" key={target}>
          <summary>{t('切换与管理频道')}</summary>
          {managementBody}
        </details>
      ) : (
        managementBody
      )}
      <section className="editorial-post-stream" aria-label={t('完整帖子列表')}>
        {!target ? <h2>{t('选择频道后浏览帖子')}</h2> : null}
        {posts.map((post) => (
          <PostCard
            key={String(post.id)}
            post={post}
            channelTarget={target}
            channelLabel={currentTargetLabel}
            navigate={navigate}
          />
        ))}
        {loading ? (
          <p role="status">{t('正在读取内容')}</p>
        ) : target && !posts.length && !error ? (
          <p>{morePosts ? t('本页暂无帖子，可继续浏览后续内容。') : t('暂无帖子')}</p>
        ) : null}
        {error ? (
          <div role="alert" className="action-row">
            <span>{error}</span>
            <SourceRecoveryActions
              source={source}
              error={rawError}
              onRetry={() => void (target ? loadPosts(cursor) : remoteTargets())}
              navigate={navigate}
            />
            <button className="chip" onClick={() => void (target ? loadPosts(cursor) : remoteTargets())}>
              {t('重试内容')}
            </button>
          </div>
        ) : null}
        {morePosts ? (
          <button className="chip" disabled={loading} onClick={() => void loadPosts(cursor)}>
            {t('加载更多帖子')}
          </button>
        ) : null}
      </section>
    </div>
  );
}

export function PostPage({ source, workId }: { source: string; workId: string }) {
  const navigate = useContext(AppNavigate);
  const value = usePage<Row>('/api/v1/posts/' + [source, workId].map(enc).join('/'));
  const updateRead = useOpenedSubscription(!value.loading && !value.error && value.data?.source === source && value.data.id === workId);
  const channelHref = '/channel/' + enc(source);
  return (
    <div className="editorial-post-page">
      <div className="editorial-post-topbar">
        <a className="editorial-inline-link" href={channelHref} onClick={(e) => navigateClick(e, navigate, channelHref)}>
          {t('频道')}
        </a>
      </div>
      {value.loading ? (
        <p role="status">{t('正在读取帖子')}</p>
      ) : value.error ? (
        <div role="alert" className="action-row">
          <span>{value.error}</span>
          <SourceRecoveryActions source={source} error={value.rawError} onRetry={value.retry} navigate={navigate} />
          <button className="chip" onClick={value.retry}>
            {t('重试内容')}
          </button>
          <a className="chip navigation-link" href={channelHref} onClick={(e) => navigateClick(e, navigate, channelHref)}>
            {t('频道')}
          </a>
        </div>
      ) : value.data ? (
        <PostCard post={value.data} standalone navigate={navigate} />
      ) : null}
      {updateRead.error ? <button className="chip" onClick={updateRead.retry}>{t('标为已读')}</button> : null}
    </div>
  );
}

interface GameView {
  gameId: string;
  frameUrl: string;
  audioUrl: string;
  inputUrl: string;
  closeUrl: string;
  statusUrl?: string;
  url?: string;
  windowMode?: 'native' | 'remote';
  width: number;
  height: number;
}

export function GameDownloadRecovery() {
  const navigate = useContext(AppNavigate);
  const params = new URLSearchParams(window.location.hash.slice(1));
  const ticket = params.get('ticket');
  const source = params.get('source');
  const work = params.get('work');
  const workHref = source && work ? '/work/' + enc(source) + '/' + enc(work) : '/discover';
  return (
    <section className="section-block">
      <h1>{t('下载失败')}</h1>
      <div className="action-row">
        {ticket && /^[a-zA-Z0-9_-]{43}$/.test(ticket) && (
          <a className="primary-link" href={'/api/v1/game-files/' + ticket}>{t('重试下载')}</a>
        )}
        <a className="chip" href={workHref} onClick={(event) => navigateClick(event, navigate, workHref)}>
          {source && work ? t('返回作品详情') : t('返回首页')}
        </a>
      </div>
    </section>
  );
}

export function GameResources({ source, workId, title, online = false }: { source: string; workId: string; title: string; online?: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [resolved, setResolved] = useState<Row>();
  const [confirmationUrl, setConfirmationUrl] = useState<string>();
  const [game, setGame] = useState<GameView>();
  const [attempt, setAttempt] = useState(0);
  const base = '/api/v1/games/' + [source, workId].map(enc).join('/');
  const route=new URLSearchParams(location.search);
  const selectedResource=route.get('gameResource');
  const selectedChannel=route.get('gameChannel');
  const retryScope=!!selectedResource && !!selectedChannel;
  const scopedItems=retryScope ? items.filter(value=>value.id===selectedResource) : items;
  async function enqueue(url:string) {
    if (loading) return;
    setLoading(true);setError('');
    try {
      await request(url+'/enqueue',{method:'POST',body:JSON.stringify({title})});
      setResolved(undefined);showToast(t('已加入下载队列'),'success');
    } catch(err) {setError(errorText(err));}
    finally {setLoading(false);}
  }
  const currentRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => currentRequest.current?.abort(), []);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(t('已复制'), 'success');
    } catch {
      showToast(t('复制失败，请重试'), 'danger');
    }
  };
  const copyAll = (value: Row) => {
    const lines = [title];
    const codes = value.extractionCodes as string[] | undefined;
    for (const [index, url] of ((value.urls as string[]) ?? []).entries()) {
      lines.push('', t('链接 {number}', { number: index + 1 }) + ': ' + url);
      const code = codes?.[index] || value.extractionCode;
      if (code) lines.push(t('提取码') + ': ' + code);
    }
    if (value.archivePassword) lines.push('', t('解压密码') + ': ' + value.archivePassword);
    void copy(lines.join('\n'));
  };

  useEffect(() => {
    if (online) return;
    const abort = new AbortController();
    setLoading(true);
    setError('');
    void request<{ items: Row[] }>(base + '/resources', { signal: abort.signal })
      .then((value) => setItems(value.items))
      .catch((err) => {
        if (!abort.signal.aborted) setError(errorText(err));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [base, online, attempt]);

  const resolve = async (resource: Row, channel: Row) => {
    if (currentRequest.current) return;
    const requestScope = new AbortController();
    currentRequest.current = requestScope;
    const permissionKey = 'hp:game-reply:' + encodeURIComponent(source);
    const needsReply = channel.requiresReply === true;
    let alreadyAllowed = false;
    if (needsReply) {
      try { alreadyAllowed = localStorage.getItem(permissionKey) === 'allow'; }
      catch { /* 浏览器禁用存储时保留逐次确认。 */ }
    }
    let remember = false;
    const ok = alreadyAllowed || await confirmAction({
      title: needsReply ? t('提交回复并获取资源链接？') : t('获取此资源渠道的当次链接？'),
      description: needsReply ? <>
        {t('将向原站发送以下回复后获取链接：\n') + String(channel.replyText ?? '')}
        <br />
        <label><input type="checkbox" onChange={event => { remember = event.currentTarget.checked; }} /> {t('这个站点不再询问')}</label>
      </> : undefined,
    });
    if (!ok || requestScope.signal.aborted) {
      currentRequest.current = undefined;
      return;
    }
    if (needsReply && remember) {
      try { localStorage.setItem(permissionKey, 'allow'); }
      catch { /* 本次确认仍有效，下次明确选择渠道时重新询问。 */ }
    }
    setLoading(true);
    setResolved(undefined);
    setConfirmationUrl(undefined);
    try {
      setResolved(
        await request(base + '/resolve', {
          method: 'POST',
          signal: requestScope.signal,
          body: JSON.stringify({ resourceId: resource.id, channelId: channel.id, consent: channel.consent, confirmed: true }),
        }),
      );
      setError('');
    } catch (err) {
      if (!requestScope.signal.aborted) {
        setError(errorText(err));
        if (err instanceof ApiError && err.code === 'CONFIRM_REQUIRED') {
          const address = (err.details as { confirmationUrl?: unknown } | undefined)?.confirmationUrl;
          if (typeof address === 'string') setConfirmationUrl(address);
        }
      }
    } finally {
      currentRequest.current = undefined;
      setLoading(false);
    }
  };

  const openExternal = (event: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (!/^https?:\/\//i.test(href)) return;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void openExternalUrl(href);
  };

  return (
    <section className="section-block game-resources">
      <div className="game-resources-header">
        <h2>{online ? t('在线游玩') : t('游戏资源')}</h2>
        {online ? (
          <p className="muted game-resources-note">
            {t('开始后可使用键盘、鼠标或虚拟手柄游玩，支持导出和导入本地存档。')}
          </p>
        ) : null}
      </div>
      {online ? (
        game ? (
          <GameSurface game={game} onClose={() => setGame(undefined)} />
        ) : (
          <div className="game-resource-channels">
            <button
              className="primary-link"
              disabled={loading}
              onClick={() => {
                if (currentRequest.current) return;
                const scope = new AbortController();
                currentRequest.current = scope;
                setLoading(true);
                setError('');
                void request<GameView>(base + '/play', { method: 'POST', body: '{}', signal: scope.signal })
                  .then(setGame)
                  .catch((err) => { if (!scope.signal.aborted) setError(errorText(err)); })
                  .finally(() => { currentRequest.current = undefined; if (!scope.signal.aborted) setLoading(false); });
              }}
            >
              {t('开始游玩')}
            </button>
          </div>
        )
      ) : (
        <div className="game-resource-list">
          {scopedItems.map((resource) => {
            const metaItems = [
              resource.version ? t('版本 ') + String(resource.version) : '',
              resource.size ? String(resource.size) : '',
              ...((resource.platforms as string[]) ?? []),
              ...((resource.languages as string[]) ?? []),
              resource.testStatus === 'tested'
                ? t('原站标记已测试')
                : resource.testStatus === 'untested'
                  ? t('原站标记未测试')
                  : t('测试状态未知'),
            ].filter(Boolean);
            const channels = ((resource.channels as Row[]) ?? []).filter(
              (channel) => !retryScope || channel.id === selectedChannel,
            );
            return (
              <article key={String(resource.id)} className="game-resource-card">
                <div className="game-resource-head">
                  <h3>{String(resource.title || resource.id)}</h3>
                  <div className="game-resource-meta">
                    {metaItems.map((item, idx) => (
                      <span key={idx} className="work-summary-item tabular-num">
                        {item}
                      </span>
                    ))}
                  </div>
                </div>
                {resource.notes ? (
                  <details className="game-resource-notes">
                    <summary>{t('准备步骤与资源说明')}</summary>
                    <p>{String(resource.notes)}</p>
                  </details>
                ) : null}
                {channels.length > 0 ? (
                  <div className="game-resource-channels">
                    {channels.map((channel) => (
                      <button
                        type="button"
                        className="chip"
                        key={String(channel.id)}
                        disabled={loading || resource.status === 'expired'}
                        onClick={() => void resolve(resource, channel)}
                      >
                        {resource.status === 'expired' ? t('已失效：') : ''}
                        {String(channel.label || channel.id)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      {retryScope && !loading && !scopedItems.some(resource=>((resource.channels as Row[])??[]).some(channel=>channel.id===selectedChannel)) &&
        <p role="status">{t('暂无游戏资源')}</p>}
      {resolved ? (
        <section className="game-resolved-panel" aria-label={t('当次资源链接')}>
          <div className="game-resolved-head">
            <h3>{t('当次资源链接')}</h3>
            <button type="button" className="chip" onClick={() => setResolved(undefined)}>{t('完成')}</button>
          </div>
          {resolved.downloadUrl ? (
            <div className="game-resolved-row">
              <a
                className="primary-link"
                href={String(resolved.downloadUrl)}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => openExternal(event, String(resolved.downloadUrl))}
              >
                {t('下载资源文件')}
              </a>
              <button type="button" className="chip" disabled={loading} onClick={() => void enqueue(String(resolved.downloadUrl))}>
                {t('加入下载队列')}
              </button>
            </div>
          ) : (
            <div className="game-resolved-rows">
              {((resolved.urls as string[]) ?? []).map((url, index) => {
                const code = (resolved.extractionCodes as string[] | undefined)?.[index];
                return (
                  <div key={index} className="game-resolved-row">
                    <a
                      className={index === 0 ? 'primary-link' : 'secondary-link'}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(event) => openExternal(event, url)}
                    >
                      {t('打开渠道 ')}{index + 1}
                    </a>
                    <button type="button" className="chip" onClick={() => void copy(url)}>{t('复制链接')}</button>
                    {code ? (
                      <button type="button" className="chip tabular-num" onClick={() => void copy(code)}>
                        {t('提取码：')}{code} ({t('复制')})
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {(resolved.extractionCode || resolved.archivePassword || (Array.isArray(resolved.urls) && resolved.urls.length > 0)) ? (
            <div className="game-resolved-footer">
              {resolved.extractionCode ? (
                <button
                  type="button"
                  className="chip tabular-num"
                  onClick={() => void copy(String(resolved.extractionCode))}
                >
                  {t('提取码：')}{String(resolved.extractionCode)} ({t('复制')})
                </button>
              ) : null}
              {resolved.archivePassword ? (
                <button
                  type="button"
                  className="chip tabular-num"
                  onClick={() => void copy(String(resolved.archivePassword))}
                >
                  {t('解压密码：')}{String(resolved.archivePassword)} ({t('复制')})
                </button>
              ) : null}
              {Array.isArray(resolved.urls) && resolved.urls.length > 0 ? (
                <button type="button" className="chip" onClick={() => copyAll(resolved)}>{t('复制全部')}</button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {loading ? <p role="status" className="game-resources-status">{t('正在处理游戏资源')}</p> : null}
      {error ? (
        <div role="alert" className="game-resources-error">
          <span>{error}</span>
          {confirmationUrl ? (
            <a
              className="chip"
              href={confirmationUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => openExternal(event, confirmationUrl)}
            >
              {t('打开原站')}
            </a>
          ) : null}
          {!online ? (
            <button type="button" className="chip" onClick={() => setAttempt((value) => value + 1)}>
              {t('重试内容')}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function GameSurface({ game, onClose }: { game: GameView; onClose: () => void }) {
  if (game.windowMode === 'native') {
    return <NativeGameWindowSurface game={game} onClose={onClose} />;
  }
  return <RemoteGameSurface game={game} onClose={onClose} />;
}

function NativeGameWindowSurface({ game, onClose }: { game: GameView; onClose: () => void }) {
  const [closed, setClosed] = useState(false);
  const [meta, setMeta] = useState<{ url?: string; title?: string }>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const statusPath = game.statusUrl ?? `/api/v1/game-sessions/${enc(game.gameId)}/status`;
    const poll = async () => {
      try {
        const res = await request<{ state?: string; url?: string; title?: string }>(statusPath, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setMeta({ url: res.url, title: res.title });
        if (res.state === 'closed') {
          setClosed(true);
          return;
        }
      } catch {
        if (!abort.signal.aborted) {
          setClosed(true);
          return;
        }
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    const closeWindow = () => void request(game.closeUrl, { method: 'POST', body: '{}', keepalive: true }).catch(() => {});
    window.addEventListener('pagehide', closeWindow);
    return () => {
      abort.abort();
      if (timer) clearTimeout(timer);
      window.removeEventListener('pagehide', closeWindow);
    };
  }, [game]);

  const focusWindow = async () => {
    setBusy(true);
    try {
      await request(game.inputUrl, { method: 'POST', body: JSON.stringify({ action: 'focus', requestKey: uuid() }) });
    } finally {
      setBusy(false);
    }
  };

  const closeWindow = async () => {
    setBusy(true);
    try {
      await request(game.closeUrl, { method: 'POST', body: '{}' }).catch(() => {});
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <section className="game-surface settings-panel" aria-label={t('在线游戏画面')}>
      {closed ? (
        <div className="action-row">
          <p role="status">{t('独立游戏窗口已关闭，可重新开始游玩。')}</p>
          <button type="button" className="primary-link" onClick={onClose}>{t('完成')}</button>
        </div>
      ) : (
        <>
          <p role="status">{t('已在独立原生窗口中运行在线游戏，独立存档会自动保存。')}</p>
          {(meta?.title || meta?.url || game.url) ? (
            <div className="web-player-meta">
              {meta?.title ? <strong>{meta.title}</strong> : null}
              <span className="muted">{meta?.url ?? game.url}</span>
            </div>
          ) : null}
          <div className="action-row">
            <button type="button" className="primary-link" disabled={busy} onClick={() => void focusWindow()}>
              {t('切换到游戏窗口')}
            </button>
            <button type="button" className="chip" disabled={busy} onClick={() => void closeWindow()}>
              {t('关闭游戏窗口')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function RemoteGameSurface({ game, onClose }: { game: GameView; onClose: () => void }) {
  const lastPointer = useRef(0);
  const exit = useRef<HTMLButtonElement | null>(null);
  const held = useRef(new Set<string>());
  const image = useRef<HTMLImageElement | null>(null);
  const [frame, setFrame] = useState('');
  const [error, setError] = useState('');
  const [showPad, setShowPad] = useState(() => typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches);

  useEffect(() => {
    const abort = new AbortController();
    let url = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const response = await fetch(game.frameUrl, { signal: abort.signal, credentials: 'include' });
        if (!response.ok) throw Error(t('游戏会话已结束，请重新开始。'));
        const next = URL.createObjectURL(await response.blob());
        if (abort.signal.aborted) {
          URL.revokeObjectURL(next);
          return;
        }
        if (url) URL.revokeObjectURL(url);
        url = next;
        setFrame(next);
        timer = setTimeout(load, 100);
      } catch (err) {
        if (!abort.signal.aborted) setError(errorText(err));
      }
    };
    void load();
    const close = () => void request(game.closeUrl, { method: 'POST', body: '{}', keepalive: true }).catch(() => {});
    window.addEventListener('pagehide', close);
    return () => {
      abort.abort();
      if (timer) clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [game]);

  const input = (body: Row) =>
    void request(game.inputUrl, { method: 'POST', body: JSON.stringify({ ...body, requestKey: uuid() }) }).catch((err) =>
      setError(errorText(err)),
    );

  const pointer = (event: React.PointerEvent<HTMLImageElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * game.width) / box.width,
      y: ((event.clientY - box.top) * game.height) / box.height,
      button: event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left',
    };
  };

  const release = () => {
    for (const k of held.current) input({ action: 'keyUp', key: k });
    held.current.clear();
  };

  const key = (event: React.KeyboardEvent) => {
    event.preventDefault();
    if (event.key === 'Escape' && event.shiftKey) {
      release();
      exit.current?.focus();
      return;
    }
    const k = event.key === ' ' ? 'Space' : event.key;
    if (event.type === 'keydown') held.current.add(k);
    else held.current.delete(k);
    input({ action: event.type === 'keydown' ? 'keyDown' : 'keyUp', key: k });
  };

  const tapVirtualKey = (k: string, down: boolean) => {
    if (down) held.current.add(k);
    else held.current.delete(k);
    input({ action: down ? 'keyDown' : 'keyUp', key: k });
  };

  const exportSaves = async () => {
    try {
      const data = await api.gameSavesExport(game.gameId);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `game-save-${game.gameId.slice(0, 8)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(t('游戏存档已导出'), 'success');
    } catch (err) {
      setError(errorText(err));
    }
  };

  const importSaves = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const res = await api.gameSavesImport(game.gameId, parsed);
      showToast(`${t('已导入存档条目：')}${res.keys}`, 'success');
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <section className="game-surface" aria-label={t('在线游戏画面')}>
      {frame ? (
        <img
          ref={image}
          src={frame}
          alt={t('在线游戏实时画面')}
          tabIndex={0}
          style={{ width: '100%', maxWidth: 960, touchAction: 'none', borderRadius: 12 }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            input({ action: 'pointerDown', ...pointer(e) });
          }}
          onPointerUp={(e) => input({ action: 'pointerUp', ...pointer(e) })}
          onPointerMove={(e) => {
            if (performance.now() - lastPointer.current < 33) return;
            lastPointer.current = performance.now();
            input({ action: 'pointerMove', ...pointer(e) });
          }}
          onKeyDown={key}
          onKeyUp={key}
          onBlur={release}
        />
      ) : (
        <p role="status">{t('正在读取游戏画面')}</p>
      )}

      {showPad ? (
        <div className="game-virtual-pad" aria-label={t('虚拟手柄')}>
          <div className="game-dpad">
            <span />
            <button
              type="button"
              onPointerDown={() => tapVirtualKey('ArrowUp', true)}
              onPointerUp={() => tapVirtualKey('ArrowUp', false)}
            >
              ↑
            </button>
            <span />
            <button
              type="button"
              onPointerDown={() => tapVirtualKey('ArrowLeft', true)}
              onPointerUp={() => tapVirtualKey('ArrowLeft', false)}
            >
              ←
            </button>
            <span />
            <button
              type="button"
              onPointerDown={() => tapVirtualKey('ArrowRight', true)}
              onPointerUp={() => tapVirtualKey('ArrowRight', false)}
            >
              →
            </button>
            <span />
            <button
              type="button"
              onPointerDown={() => tapVirtualKey('ArrowDown', true)}
              onPointerUp={() => tapVirtualKey('ArrowDown', false)}
            >
              ↓
            </button>
            <span />
          </div>
          <div className="game-ab-buttons">
            {(
              [
                ['Enter', 'OK'],
                ['Escape', 'ESC'],
                ['z', 'Z'],
                ['x', 'X'],
                ['Shift', 'RUN'],
                ['Control', 'SKIP'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="chip"
                onPointerDown={() => tapVirtualKey(k, true)}
                onPointerUp={() => tapVirtualKey(k, false)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="action-row" style={{ marginTop: 12 }}>
        <button type="button" className="chip" aria-pressed={showPad} onClick={() => setShowPad((v) => !v)}>
          {t('虚拟手柄')}
        </button>
        <button type="button" className="chip" onClick={() => void exportSaves()}>
          {t('导出存档')}
        </button>
        <FilePicker
          label={t('导入存档')}
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importSaves(f);
            e.target.value = '';
          }}
        />
        <button ref={exit} className="chip danger-action" onClick={onClose}>
          {t('关闭游戏并保存本地状态')}
        </button>
      </div>

      <details className="detail-secondary">
        <summary>{t('游戏音频')}</summary>
        <audio controls preload="none" src={game.audioUrl} aria-label={t('游戏音频')} />
      </details>
      {error ? (
        <p role="alert" className="action-row">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function sanitizeCardFilename(raw: string, fallback: string) {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '');
  return (cleaned || fallback).slice(0, 120);
}

function triggerBlobDownload(bytes: BlobPart, mime: string, filename: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizeLoreEntries(entries: unknown): Array<{ id: string; keys: string[]; comment: string; content: string; enabled: boolean }> {
  const rawList = Array.isArray(entries)
    ? entries
    : entries && typeof entries === 'object'
      ? Object.values(entries as Record<string, unknown>)
      : [];
  return rawList.map((raw, idx) => {
    const row = (raw && typeof raw === 'object' ? raw : {}) as Row;
    const keys = Array.isArray(row.key)
      ? row.key.map(String)
      : Array.isArray(row.keys)
        ? row.keys.map(String)
        : [];
    return {
      id: String(row.uid ?? row.id ?? idx + 1),
      keys,
      comment: String(row.comment ?? row.name ?? ''),
      content: String(row.content ?? ''),
      enabled: row.disable !== true && row.enabled !== false,
    };
  });
}

function parseCardPayload(asset: Row) {
  const data = ((asset.data && typeof asset.data === 'object' ? asset.data : asset.content) ?? {}) as Row;
  const card = ((data.data && typeof data.data === 'object' ? data.data : data) ?? {}) as Row;
  const isLorebook = asset.kind === 'lorebook' || asset.kind === 'worldbook';
  const hasPng = typeof asset.originalPng === 'string' && asset.originalPng.length > 0;
  const embeddedBook =
    !isLorebook && card.character_book && typeof card.character_book === 'object'
      ? (card.character_book as Row)
      : undefined;
  const loreEntries = isLorebook
    ? normalizeLoreEntries(data.entries ?? card.entries)
    : embeddedBook
      ? normalizeLoreEntries(embeddedBook.entries)
      : [];
  const altGreetings = Array.isArray(card.alternate_greetings)
    ? card.alternate_greetings.filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
    : [];
  return { data, card, isLorebook, hasPng, embeddedBook, loreEntries, altGreetings };
}

function isTauriTavernDirectImportUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'chub.ai' ||
      host === 'www.chub.ai' ||
      host === 'characterhub.org' ||
      host === 'www.characterhub.org' ||
      host === 'realm.risuai.net'
    );
  } catch {
    return false;
  }
}

export function TavernSourcePanel({
  source,
  workId,
  sourceUrl,
}: {
  source: string;
  workId: string;
  sourceUrl?: string;
}) {
  const [asset, setAsset] = useState<Row>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const hasTauriTavern = isTauriTavernInstalled();

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError('');
    setAsset(undefined);
    void request<Row>('/api/v1/tavern/source/' + [source, workId].map(enc).join('/'), { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) setAsset(value);
      })
      .catch((err) => {
        if (!abort.signal.aborted) setError(errorText(err));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [source, workId, attempt]);

  const parsed = asset ? parseCardPayload(asset) : undefined;
  const cardName = parsed ? String(parsed.card.name ?? workId) : workId;

  const sendToTauriTavern = (mode: 'primary' | 'lorebook' = 'primary') => {
    if (!asset || !parsed) return;
    const baseName = sanitizeCardFilename(cardName, workId);
    const downloadBase = '/api/v1/tavern/source/' + [source, workId].map(enc).join('/') + '/download';
    if (mode === 'lorebook') {
      const filename = baseName + (parsed.isLorebook ? '.json' : '-lorebook.json');
      if (sendAndroidFileToTauriTavern(downloadBase + '?format=lorebook', filename, 'application/json')) {
        showToast(t('正在发送到 TauriTavern'), 'success');
      }
      return;
    }
    if (!parsed.isLorebook && parsed.hasPng) {
      if (sendAndroidFileToTauriTavern(downloadBase, baseName + '.png', 'image/png')) {
        showToast(t('正在发送到 TauriTavern'), 'success');
      }
      return;
    }
    if (sourceUrl && isTauriTavernDirectImportUrl(sourceUrl) && sendAndroidUrlToTauriTavern(sourceUrl, cardName)) {
      showToast(t('正在发送到 TauriTavern'), 'success');
      return;
    }
    if (sendAndroidFileToTauriTavern(downloadBase + '?format=json', baseName + '.json', 'application/json')) {
      showToast(t('正在发送到 TauriTavern'), 'success');
    }
  };

  const downloadFile = (mode: 'original' | 'json' | 'lorebook') => {
    if (!asset || !parsed) return;
    const baseName = sanitizeCardFilename(cardName, workId);
    const downloadBase = '/api/v1/tavern/source/' + [source, workId].map(enc).join('/') + '/download';
    if (mode === 'lorebook') {
      const target = parsed.isLorebook ? parsed.data : parsed.embeddedBook;
      if (!target) return;
      const filename = baseName + (parsed.isLorebook ? '.json' : '-lorebook.json');
      const text = JSON.stringify(target, null, 2);
      if (isAndroidTauri()) {
        if (
          downloadAndroidFile(downloadBase + '?format=lorebook', filename, 'application/json') ||
          shareAndroidTextFile(filename, 'application/json', text)
        ) {
          showToast(t('已开始导出文件'), 'success');
          return;
        }
      }
      triggerBlobDownload(text, 'application/json;charset=utf-8', filename);
      showToast(t('已开始下载'), 'success');
      return;
    }

    if (mode === 'original' && parsed.hasPng) {
      const filename = baseName + '.png';
      if (isAndroidTauri() && downloadAndroidFile(downloadBase, filename, 'image/png')) {
        showToast(t('已开始导出文件'), 'success');
        return;
      }
      const bytes = Uint8Array.from(atob(String(asset.originalPng)), (c) => c.charCodeAt(0));
      triggerBlobDownload(bytes, 'image/png', filename);
      showToast(t('已开始下载'), 'success');
      return;
    }

    const filename = baseName + '.json';
    const text = JSON.stringify(parsed.data, null, 2);
    if (isAndroidTauri()) {
      if (
        downloadAndroidFile(downloadBase + '?format=json', filename, 'application/json') ||
        shareAndroidTextFile(filename, 'application/json', text)
      ) {
        showToast(t('已开始导出文件'), 'success');
        return;
      }
    }
    triggerBlobDownload(text, 'application/json;charset=utf-8', filename);
    showToast(t('已开始下载'), 'success');
  };

  return (
    <section className="character-card-panel">
      <div className="character-card-actions">
        {loading ? (
          <p role="status" className="muted" style={{ margin: 0 }}>
            {t('正在加载角色卡或世界书')}
          </p>
        ) : error ? (
          <div className="action-row" style={{ margin: 0 }}>
            <span role="alert">{error}</span>
            <button type="button" className="chip" onClick={() => setAttempt((n) => n + 1)}>
              {t('重试')}
            </button>
          </div>
        ) : parsed ? (
          <>
            <div className="action-row" style={{ margin: 0 }}>
              {hasTauriTavern ? (
                <button type="button" className="primary-link" onClick={() => sendToTauriTavern('primary')}>
                  {t('一键导入 TauriTavern')}
                </button>
              ) : null}
              {parsed.isLorebook ? (
                <button
                  type="button"
                  className={hasTauriTavern ? 'secondary-link' : 'primary-link'}
                  onClick={() => downloadFile('json')}
                >
                  {t('下载世界书 (.json)')}
                </button>
              ) : parsed.hasPng ? (
                <>
                  <button
                    type="button"
                    className={hasTauriTavern ? 'secondary-link' : 'primary-link'}
                    onClick={() => downloadFile('original')}
                  >
                    {t('下载角色卡 (.png)')}
                  </button>
                  <button type="button" className="secondary-link" onClick={() => downloadFile('json')}>
                    {t('下载 JSON')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={hasTauriTavern ? 'secondary-link' : 'primary-link'}
                  onClick={() => downloadFile('json')}
                >
                  {t('下载角色卡 (.json)')}
                </button>
              )}
              {!parsed.isLorebook && parsed.embeddedBook && parsed.loreEntries.length > 0 ? (
                <button type="button" className="chip" onClick={() => downloadFile('lorebook')}>
                  {t('导出内嵌世界书')} ({parsed.loreEntries.length})
                </button>
              ) : null}
            </div>
            <p className="character-card-meta">
              <span>{parsed.isLorebook ? t('世界书') : t('角色卡')}</span>
              <span>{parsed.hasPng ? 'PNG (V2/V3)' : 'JSON'}</span>
              {typeof parsed.card.creator === 'string' && parsed.card.creator.trim() ? (
                <span>{parsed.card.creator.trim()}</span>
              ) : null}
              {typeof parsed.card.character_version === 'string' && parsed.card.character_version.trim() ? (
                <span>v{parsed.card.character_version.trim()}</span>
              ) : null}
              {parsed.altGreetings.length > 0 ? (
                <span className="tabular-num">
                  {t('备用开场白')} ({parsed.altGreetings.length})
                </span>
              ) : null}
              {parsed.loreEntries.length > 0 ? (
                <span className="tabular-num">
                  {t('世界书条目')} ({parsed.loreEntries.length})
                </span>
              ) : null}
            </p>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {t('下载后的文件可直接导入 TauriTavern / SillyTavern 等酒馆客户端使用。')}
            </p>
          </>
        ) : null}
      </div>

      {parsed ? (
        <details className="detail-secondary tavern-asset-details" open={parsed.isLorebook}>
          <summary>{parsed.isLorebook ? t('查看世界书条目') : t('预览角色卡内容')}</summary>
          {(['description', 'personality', 'scenario', 'first_mes', 'creator_notes'] as const)
            .filter((key) => typeof parsed.card[key] === 'string' && String(parsed.card[key]).trim())
            .map((key) => (
              <section key={key} className="character-card-field">
                <h4>
                  {
                    {
                      description: t('描述'),
                      personality: t('性格'),
                      scenario: t('场景'),
                      first_mes: t('开场白'),
                      creator_notes: t('作者说明'),
                    }[key]
                  }
                </h4>
                <p style={{ whiteSpace: 'pre-wrap' }}>{String(parsed.card[key])}</p>
              </section>
            ))}
          {parsed.altGreetings.length > 0 ? (
            <section className="character-card-field">
              <h4>
                {t('备用开场白')} ({parsed.altGreetings.length})
              </h4>
              {parsed.altGreetings.map((text, idx) => (
                <p key={idx} className="character-card-alt-greeting" style={{ whiteSpace: 'pre-wrap' }}>
                  {text}
                </p>
              ))}
            </section>
          ) : null}
          {parsed.loreEntries.length > 0 ? (
            <section className="character-card-field">
              <h4>
                {t('世界书条目')} ({parsed.loreEntries.length})
              </h4>
              <ul className="tavern-lore-list">
                {parsed.loreEntries.map((entry) => (
                  <li key={entry.id} className="tavern-lore-item">
                    <div className="tavern-lore-head">
                      <strong>{entry.comment || `#${entry.id}`}</strong>
                      {entry.keys.map((kw) => (
                        <span key={kw} className="collection-tag">
                          {kw}
                        </span>
                      ))}
                      {!entry.enabled ? <span className="chapter-state">{t('已停用')}</span> : null}
                    </div>
                    <p className="tavern-lore-body">{entry.content}</p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}

export function TavernLibraryPage({ navigate }: { navigate?: (to: string) => void }) {
  const result = usePage<{ items: Row[] }>('/api/v1/tavern/assets');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const items = result.data?.items ?? [];
  const hasTauriTavern = isTauriTavernInstalled();

  const sendSavedToTauriTavern = (item: Row) => {
    const id = String(item.assetId ?? item.id ?? '');
    if (!id) return;
    const baseName = sanitizeCardFilename(String(item.name ?? item.title ?? id), id);
    const isPng = item.format === 'png';
    const downloadUrl = '/api/v1/tavern/assets/' + enc(id) + '/download';
    if (sendAndroidFileToTauriTavern(downloadUrl, baseName + (isPng ? '.png' : '.json'), isPng ? 'image/png' : 'application/json')) {
      showToast(t('正在发送到 TauriTavern'), 'success');
    }
  };

  const exportSaved = async (item: Row, forceJson = false) => {
    const id = String(item.assetId ?? item.id ?? '');
    if (!id) return;
    setBusyId(id);
    setError('');
    try {
      const baseName = sanitizeCardFilename(String(item.name ?? item.title ?? id), id);
      const downloadUrl = '/api/v1/tavern/assets/' + enc(id) + '/download' + (forceJson ? '?format=json' : '');
      if (isAndroidTauri()) {
        const isPng = !forceJson && item.format === 'png';
        const filename = baseName + (isPng ? '.png' : '.json');
        if (downloadAndroidFile(downloadUrl, filename, isPng ? 'image/png' : 'application/json')) {
          showToast(t('已开始导出文件'), 'success');
          return;
        }
      }
      const detail = await request<Row>('/api/v1/tavern/assets/' + enc(id));
      const parsed = parseCardPayload(detail);
      if (!forceJson && parsed.hasPng) {
        const bytes = Uint8Array.from(atob(String(detail.originalPng)), (c) => c.charCodeAt(0));
        triggerBlobDownload(bytes, 'image/png', baseName + '.png');
      } else {
        triggerBlobDownload(JSON.stringify(parsed.data, null, 2), 'application/json;charset=utf-8', baseName + '.json');
      }
      showToast(t('已开始下载'), 'success');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId('');
    }
  };

  const removeSaved = async (item: Row) => {
    const id = String(item.assetId ?? item.id ?? '');
    if (!id) return;
    const ok = await confirmAction({
      title: t('删除此已保存的旧角色卡记录？'),
      description: String(item.name ?? item.title ?? id),
      confirmLabel: t('删除'),
      danger: true,
    });
    if (!ok) return;
    setBusyId(id);
    try {
      await api.tavernDeleteAsset(id, typeof item.version === 'number' ? item.version : undefined);
      showToast(t('资源已删除'), 'success');
      result.retry();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="section-block">
      <header className="page-header">
        <div>
          <h1>{t('角色卡')}</h1>
          <p>{t('内置酒馆对话工作台已移除，推荐使用 TauriTavern 等专用客户端。你仍可在角色卡发现页查找并直接下载原格式卡片文件。')}</p>
        </div>
        <div className="action-row" style={{ margin: 0 }}>
          <a
            className="primary-link"
            href="/domain/tavern"
            onClick={(event) => {
              if (navigate) navigateClick(event, navigate, '/domain/tavern');
            }}
          >
            {t('前往角色卡发现')}
          </a>
        </div>
      </header>
      {error ? <p role="alert">{error}</p> : null}
      {result.loading ? <p role="status">{t('正在读取资源库')}</p> : null}
      {items.length > 0 ? (
        <section style={{ marginTop: 20 }}>
          <h2 style={{ fontSize: 15, marginBottom: 10 }}>{t('旧版已保存的角色卡与世界书')}</h2>
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
            {t('可将此前保存的卡片导出为 PNG 或 JSON 文件后导入 TauriTavern。')}
          </p>
          <ul className="chapter-list tavern-asset-list">
            {items.map((item) => {
              const id = String(item.assetId ?? item.id ?? '');
              const busy = busyId === id;
              return (
                <li key={id} className="tavern-asset-row">
                  <div className="tavern-asset-title">
                    <strong>{String(item.name ?? item.title ?? id)}</strong>
                    <span className="chapter-state">
                      {item.kind === 'lorebook' || item.kind === 'worldbook' ? t('世界书') : t('角色卡')}
                    </span>
                  </div>
                  <div className="tavern-asset-actions">
                    {hasTauriTavern ? (
                      <button type="button" className="secondary-link" disabled={busy} onClick={() => sendSavedToTauriTavern(item)}>
                        {t('一键导入 TauriTavern')}
                      </button>
                    ) : null}
                    <button type="button" className="chip" disabled={busy} onClick={() => void exportSaved(item, false)}>
                      {t('导出原格式文件')}
                    </button>
                    <button type="button" className="chip" disabled={busy} onClick={() => void exportSaved(item, true)}>
                      {t('下载 JSON')}
                    </button>
                    <button type="button" className="chip danger-action" disabled={busy} onClick={() => void removeSaved(item)}>
                      {t('删除')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
