import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '@hentai-park/design-system';
import { api, directImageUrl, mediaUrl, type MediaTokenRequest } from '../api.js';
import { CoverImage } from '../cover-image.js';
import { t } from '../i18n.js';
import { loadHls } from '../load-hls.js';
import { useMediaGrant } from '../media-grant.js';
import { MediaSurface } from '../media-surface.js';
import { useBackDismissable } from '../native.js';

export type LightboxMediaItem = {
  id: string;
  format?: string;
  caption?: string;
} & ({ type: 'image' | 'video'; authorization: MediaTokenRequest } | { type: 'image'; url: string });

function LightboxVideo({ authorization, format }: { authorization: MediaTokenRequest; format?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const grant = useMediaGrant(authorization, attempt);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !grant.token) return;
    let dispose: (() => void) | undefined;
    let live = true;
    setError('');
    const url = mediaUrl(grant.token);
    if (format === 'hls' && video.canPlayType('application/vnd.apple.mpegurl') !== 'probably') {
      void loadHls()
        .then(({ attachHls }) => {
          if (live && videoRef.current) dispose = attachHls(videoRef.current, url, setError);
        })
        .catch((err) => {
          if (live) setError(err instanceof Error ? err.message : t('视频加载失败，请重取授权。'));
        });
    } else {
      video.src = url;
    }
    return () => {
      live = false;
      dispose?.();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [grant.token, format]);

  return (
    <div className="media-lightbox-video-wrap">
      {error || grant.error ? (
        <div className="action-row" role="alert">
          <span>{error || grant.error}</span>
          <button type="button" className="chip" onClick={() => setAttempt((n) => n + 1)}>
            {t('重试播放')}
          </button>
        </div>
      ) : null}
      <MediaSurface globalShortcuts={false}>
        <video ref={videoRef} autoPlay playsInline preload="metadata" aria-label={t('视频播放器')} />
      </MediaSurface>
    </div>
  );
}

/**
 * Fullscreen unified media lightbox supporting mixed images & videos in one continuous stream,
 * with pinch/Ctrl+wheel/double-tap zoom, pan, swipe prev/next, desktop floating nav arrows,
 * direct save/download, and mobile back-gesture dismissal.
 */
export function MediaLightboxModal({
  open,
  title,
  items,
  index,
  onIndexChange,
  onClose,
}: {
  open: boolean;
  title?: string;
  items: LightboxMediaItem[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef(0);

  useBackDismissable(open, onClose);

  const resetTransform = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    resetTransform();
  }, [index, open, resetTransform]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
      dialog.scrollLeft = 0;
      dialog.scrollTop = 0;
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const step = useCallback(
    (delta: number) => {
      const next = index + delta;
      if (next >= 0 && next < items.length) onIndexChange(next);
    },
    [index, items.length, onIndexChange],
  );

  if (!open || !items.length) return null;
  const clamped = Math.max(0, Math.min(items.length - 1, index));
  const current = items[clamped]!;

  const saveCurrent = async () => {
    if (saving) return;
    setSaving(true);
    try {
      let href = '';
      if ('url' in current) {
        href = current.url;
      } else {
        const direct = current.type === 'image' ? directImageUrl(current.authorization) : undefined;
        if (direct) {
          href = direct;
        } else {
          const issued = await api.mediaToken(current.authorization);
          href = mediaUrl(issued.token);
        }
      }
      const res = await fetch(href, { credentials: 'include' });
      if (!res.ok) throw new Error(t('保存失败，请重试'));
      const blob = await res.blob();
      const mime = blob.type || (current.type === 'video' ? 'video/mp4' : 'image/jpeg');
      const ext = mime.includes('png')
        ? 'png'
        : mime.includes('webp')
          ? 'webp'
          : mime.includes('gif')
            ? 'gif'
            : mime.includes('mp4')
              ? 'mp4'
              : mime.includes('webm')
                ? 'webm'
                : current.type === 'video'
                  ? 'mp4'
                  : 'jpg';
      const safeTitle = (title || 'media').replace(/[\\/:*?"<>|]/g, '_').slice(0, 48);
      const filename = `${safeTitle}_${clamped + 1}.${ext}`;
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
      showToast(t('已保存媒体文件'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('保存失败，请重试'), 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="media-lightbox"
      aria-label={title || t('图片预览')}
      onClose={onClose}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          step(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          step(1);
        } else if (e.key === '0' && current.type === 'image') {
          e.preventDefault();
          resetTransform();
        }
      }}
    >
      <header className="media-lightbox-bar">
        <div className="media-lightbox-title">
          <strong>{title || t('图片预览')}</strong>
          <span className="media-lightbox-counter">
            {clamped + 1} / {items.length}
          </span>
        </div>
        <div className="media-lightbox-actions">
          {current.type === 'image' ? (
            <div className="media-lightbox-zoom" role="group" aria-label={t('缩放')}>
              <button
                type="button"
                aria-label={t('缩小')}
                disabled={zoom <= 1}
                onClick={() =>
                  setZoom((z) => {
                    const next = Math.max(1, Number((z - 0.5).toFixed(1)));
                    if (next === 1) setPan({ x: 0, y: 0 });
                    return next;
                  })
                }
              >
                −
              </button>
              <button
                type="button"
                className="media-lightbox-zoom-reset"
                title={t('重置缩放')}
                onClick={resetTransform}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                aria-label={t('放大')}
                disabled={zoom >= 4}
                onClick={() => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(1))))}
              >
                +
              </button>
            </div>
          ) : null}
          {current.format !== 'hls' ? (
            <button
              type="button"
              className="media-lightbox-btn"
              disabled={saving}
              onClick={() => void saveCurrent()}
            >
              {saving ? t('正在保存…') : t('保存')}
            </button>
          ) : null}
          <button type="button" className="media-lightbox-btn" aria-label={t('关闭')} onClick={onClose}>
            {t('关闭')}
          </button>
        </div>
      </header>

      <div
        className="media-lightbox-stage"
        onWheel={(e) => {
          if (current.type !== 'image') return;
          if (e.ctrlKey || zoom > 1) {
            e.preventDefault();
            const next = Math.max(1, Math.min(4, zoom * (e.deltaY < 0 ? 1.15 : 0.87)));
            setZoom(next);
            if (next === 1) setPan({ x: 0, y: 0 });
          }
        }}
        onPointerDown={(e) => {
          if (current.type !== 'image') return;
          if ((e.target as Element)?.closest?.('.media-lightbox-nav')) return;
          const now = Date.now();
          if (now - lastTapRef.current < 280) {
            setZoom((z) => {
              const next = z > 1 ? 1 : 2.5;
              if (next === 1) setPan({ x: 0, y: 0 });
              return next;
            });
            lastTapRef.current = 0;
            return;
          }
          lastTapRef.current = now;
          if (zoom > 1) {
            dragRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
          }
        }}
        onPointerMove={(e) => {
          if (dragRef.current && zoom > 1) {
            setPan({
              x: dragRef.current.panX + (e.clientX - dragRef.current.x),
              y: dragRef.current.panY + (e.clientY - dragRef.current.y),
            });
          }
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 2 && current.type === 'image') {
            const dx = e.touches[0]!.clientX - e.touches[1]!.clientX;
            const dy = e.touches[0]!.clientY - e.touches[1]!.clientY;
            pinchRef.current = { dist: Math.hypot(dx, dy), zoom };
            swipeRef.current = null;
          } else if (e.touches.length === 1 && zoom <= 1) {
            swipeRef.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY };
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length === 2 && pinchRef.current) {
            const dx = e.touches[0]!.clientX - e.touches[1]!.clientX;
            const dy = e.touches[0]!.clientY - e.touches[1]!.clientY;
            const ratio = Math.hypot(dx, dy) / Math.max(1, pinchRef.current.dist);
            setZoom(Math.max(1, Math.min(4, pinchRef.current.zoom * ratio)));
          }
        }}
        onTouchEnd={(e) => {
          pinchRef.current = null;
          if (swipeRef.current && zoom <= 1 && e.changedTouches[0]) {
            const dx = e.changedTouches[0].clientX - swipeRef.current.x;
            const dy = e.changedTouches[0].clientY - swipeRef.current.y;
            if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.8) {
              step(dx < 0 ? 1 : -1);
            }
          }
          swipeRef.current = null;
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget && zoom <= 1) onClose();
        }}
      >
        {items.length > 1 && clamped > 0 ? (
          <button
            type="button"
            className="media-lightbox-nav is-prev"
            aria-label={t('上一张')}
            onClick={(e) => {
              e.stopPropagation();
              step(-1);
            }}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        ) : null}

        <div
          className="media-lightbox-content"
          style={
            current.type === 'image'
              ? {
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transition: dragRef.current || pinchRef.current ? 'none' : 'transform 120ms ease-out',
                  cursor: zoom > 1 ? 'grab' : 'default',
                }
              : undefined
          }
        >
          {current.type === 'video' ? (
            <LightboxVideo key={current.id} authorization={current.authorization} format={current.format} />
          ) : 'url' in current ? (
            <img src={current.url} alt={current.caption || title || t('图片预览')} draggable={false} />
          ) : (
            <CoverImage
              key={current.id}
              authorization={current.authorization}
              alt={current.caption || title || t('图片预览')}
              eager
            />
          )}
        </div>

        {items.length > 1 && clamped < items.length - 1 ? (
          <button
            type="button"
            className="media-lightbox-nav is-next"
            aria-label={t('下一张')}
            onClick={(e) => {
              e.stopPropagation();
              step(1);
            }}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        ) : null}
      </div>

      {current.caption || items.length > 1 ? (
        <footer className="media-lightbox-footer">
          {current.caption ? <p className="media-lightbox-caption">{current.caption}</p> : null}
          {items.length > 1 && items.length <= 14 ? (
            <div className="media-lightbox-dots" role="tablist" aria-label={t('媒体进度')}>
              {items.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={i === clamped}
                  aria-label={`${i + 1} / ${items.length}`}
                  className={`media-lightbox-dot ${i === clamped ? 'is-active' : ''}`}
                  onClick={() => onIndexChange(i)}
                />
              ))}
            </div>
          ) : items.length > 14 ? (
            <div className="media-lightbox-progress-bar" aria-hidden="true">
              <span style={{ width: `${((clamped + 1) / items.length) * 100}%` }} />
            </div>
          ) : null}
        </footer>
      ) : null}
    </dialog>
  );
}
