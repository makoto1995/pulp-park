import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n.js';
import './media-surface.css';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
const QUICK_RATES = [1, 1.25, 1.5, 2, 0.75];

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const total = Math.floor(value);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
};

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]'));

export interface MediaSurfaceProps {
  children: ReactNode;
  settings?: ReactNode;
  audio?: boolean;
  title?: string;
  artwork?: ReactNode;
  subtitle?: string;
  qualityLabel?: string;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPlaybackRateChange?: (rate: number) => void;
  footerExtras?: ReactNode;
  globalShortcuts?: boolean;
  shortVideo?: boolean;
}

/** Owns only presentation and input. The caller retains loading, authorization and progress. */
export function MediaSurface({
  children,
  settings,
  audio = false,
  title,
  artwork,
  subtitle,
  qualityLabel,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
  onPlaybackRateChange,
  footerExtras,
  globalShortcuts = true,
  shortVideo = false,
}: MediaSurfaceProps) {
  const root = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);

  const [media, setMedia] = useState<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [ratio, setRatio] = useState<number>();
  const [boost, setBoost] = useState(false);
  const [seekBadge, setSeekBadge] = useState<{ side: 'left' | 'right'; text: string; seq: number } | null>(null);
  const [hoverTime, setHoverTime] = useState<{ pct: number; sec: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [awake, setAwake] = useState(true);
  const [focused, setFocused] = useState(false);
  const [hoveringControls, setHoveringControls] = useState(false);
  const [native, setNative] = useState(false);
  const [target, setTarget] = useState<number | null>(null);
  const [captionTracks, setCaptionTracks] = useState<Array<{ index: number; label: string }>>([]);
  const [activeCaption, setActiveCaption] = useState(-1);

  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const badgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const targetRef = useRef<number | null>(null);
  const savedVolume = useRef(1);

  const reveal = useCallback(() => {
    setAwake(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setAwake(false), 3000);
  }, []);

  const hideSoon = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setAwake(false), 600);
  }, []);

  useEffect(() => {
    reveal();
    return () => clearTimeout(idle.current);
  }, [playing, open, hoveringControls, dragging, reveal]);

  useEffect(() => {
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', syncFs);
    return () => document.removeEventListener('fullscreenchange', syncFs);
  }, []);

  const tap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelTap = () => {
    clearTimeout(tap.current);
    tap.current = undefined;
  };
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const previousRate = useRef<number | undefined>(undefined);
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const cancelHold = useCallback(() => {
    clearTimeout(hold.current);
    hold.current = undefined;
    pointer.current = undefined;
    if (media && previousRate.current !== undefined) {
      media.playbackRate = previousRate.current;
      setPlaybackRate(previousRate.current);
      previousRate.current = undefined;
    }
    setBoost(false);
  }, [media]);

  useEffect(() => {
    if (open) root.current?.querySelector<HTMLButtonElement>('.media-settings header button')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    const picture = root.current?.querySelector('.media-picture');
    if (!picture) return;
    let current: HTMLMediaElement | null = null;
    const attach = () => {
      const next = picture.querySelector('video,audio') as HTMLMediaElement | null;
      if (next !== current) {
        current = next;
        setMedia(next);
      }
    };
    const observer = new MutationObserver(attach);
    observer.observe(picture, { childList: true, subtree: true });
    attach();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = media;
    if (!element) {
      setBuffering(false);
      return;
    }
    element.controls = native;
    const update = () => {
      setPlaying(!element.paused && !element.ended);
      setPosition((targetRef.current ?? element.currentTime) || 0);
      setDuration(Number.isFinite(element.duration) ? element.duration : 0);
      setMuted(element.muted || element.volume === 0);
      setVolume(element.muted ? 0 : element.volume);
      if (element.volume > 0 && !element.muted) savedVolume.current = element.volume;
      setPlaybackRate(element.playbackRate || 1);
      if (element.buffered && element.buffered.length > 0) {
        try {
          let end = 0;
          for (let i = 0; i < element.buffered.length; i++) {
            const s = element.buffered.start(i);
            const e = element.buffered.end(i);
            if (element.currentTime >= s - 1 && e > end) end = e;
          }
          if (end === 0) end = element.buffered.end(element.buffered.length - 1);
          setBufferedEnd(Number.isFinite(end) ? end : 0);
        } catch { /* ignore TimeRanges race */ }
      }
      if (element instanceof HTMLVideoElement) {
        setRatio(element.videoHeight ? element.videoWidth / element.videoHeight : undefined);
      }
    };
    const onWaiting = () => setBuffering(true);
    const onReady = () => {
      setBuffering(false);
      update();
    };
    const settled = () => {
      targetRef.current = null;
      setTarget(null);
      setBuffering(false);
      update();
    };
    const failed = () => {
      targetRef.current = null;
      setTarget(null);
      setBuffering(false);
      update();
    };
    const events = [
      'timeupdate',
      'durationchange',
      'loadedmetadata',
      'loadeddata',
      'progress',
      'resize',
      'play',
      'pause',
      'ended',
      'volumechange',
      'ratechange',
      'emptied',
    ];
    const syncTracks = () => {
      const list = Array.from(element.textTracks);
      const nextTracks = list.map((track, index) => ({
        index,
        label: track.label || track.language || String(index + 1),
      }));
      const showing = list.findIndex((track) => track.mode === 'showing');
      setCaptionTracks(nextTracks);
      setActiveCaption(showing);
    };
    element.textTracks.addEventListener('addtrack', syncTracks);
    element.textTracks.addEventListener('removetrack', syncTracks);
    element.textTracks.addEventListener('change', syncTracks);
    events.forEach((name) => element.addEventListener(name, update));
    element.addEventListener('waiting', onWaiting);
    element.addEventListener('stalled', onWaiting);
    element.addEventListener('seeking', onWaiting);
    element.addEventListener('playing', onReady);
    element.addEventListener('canplay', onReady);
    element.addEventListener('pause', onReady);
    element.addEventListener('ended', onReady);
    element.addEventListener('seeked', settled);
    element.addEventListener('error', failed);
    update();
    syncTracks();
    return () => {
      element.textTracks.removeEventListener('addtrack', syncTracks);
      element.textTracks.removeEventListener('removetrack', syncTracks);
      element.textTracks.removeEventListener('change', syncTracks);
      events.forEach((name) => element.removeEventListener(name, update));
      element.removeEventListener('waiting', onWaiting);
      element.removeEventListener('stalled', onWaiting);
      element.removeEventListener('seeking', onWaiting);
      element.removeEventListener('playing', onReady);
      element.removeEventListener('canplay', onReady);
      element.removeEventListener('pause', onReady);
      element.removeEventListener('ended', onReady);
      element.removeEventListener('seeked', settled);
      element.removeEventListener('error', failed);
      targetRef.current = null;
      element.controls = true;
      clearTimeout(hold.current);
      if (previousRate.current !== undefined) element.playbackRate = previousRate.current;
    };
  }, [media, native]);

  useEffect(() => {
    const cancel = () => {
      cancelTap();
      cancelHold();
    };
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      cancel();
      clearTimeout(badgeTimer.current);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [cancelHold]);

  const toggle = useCallback(() => {
    if (!media) return;
    setError('');
    if (media.paused) void media.play().catch(() => setError(t('播放未能开始，请重试。')));
    else media.pause();
  }, [media]);

  const seek = useCallback(
    (value: number) => {
      if (!media || !Number.isFinite(value) || !duration) return;
      const next = Math.max(0, Math.min(duration, value));
      targetRef.current = next;
      setTarget(next);
      setPosition(next);
      media.currentTime = next;
    },
    [media, duration],
  );

  const flashSeek = useCallback((delta: number) => {
    clearTimeout(badgeTimer.current);
    setSeekBadge({
      side: delta < 0 ? 'left' : 'right',
      text: `${delta > 0 ? '+' : ''}${delta}s`,
      seq: Date.now(),
    });
    badgeTimer.current = setTimeout(() => setSeekBadge(null), 650);
  }, []);

  const seekBy = useCallback(
    (delta: number, showBadge = false) => {
      if (!duration) return;
      seek((targetRef.current ?? position) + delta);
      if (showBadge && !audio) flashSeek(delta);
    },
    [duration, seek, position, audio, flashSeek],
  );

  const toggleMute = useCallback(() => {
    if (!media) return;
    if (media.muted || media.volume === 0) {
      media.muted = false;
      media.volume = savedVolume.current > 0.05 ? savedVolume.current : 1;
    } else {
      savedVolume.current = media.volume;
      media.muted = true;
    }
  }, [media]);

  const applyRate = useCallback(
    (next: number) => {
      if (!media) return;
      media.playbackRate = next;
      setPlaybackRate(next);
      onPlaybackRateChange?.(next);
    },
    [media, onPlaybackRateChange],
  );

  const cycleRate = useCallback(() => {
    const idx = QUICK_RATES.findIndex((r) => Math.abs(r - playbackRate) < 0.01);
    const next = QUICK_RATES[(idx + 1) % QUICK_RATES.length] ?? 1;
    applyRate(next);
  }, [playbackRate, applyRate]);

  const close = () => {
    setOpen(false);
    menuButton.current?.focus();
  };

  const video = media instanceof HTMLVideoElement ? (media as HTMLVideoElement & { webkitEnterFullscreen?: () => void }) : null;

  const toggleFullscreen = useCallback(async () => {
    setError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled && root.current) {
        try {
          await root.current.requestFullscreen();
        } catch (reason) {
          if (!video?.webkitEnterFullscreen) throw reason;
          video.webkitEnterFullscreen();
        }
      } else video?.webkitEnterFullscreen?.();
    } catch {
      setError(t('全屏不可用'));
    }
  }, [video]);

  const canPiP =
    !audio &&
    Boolean(video) &&
    document.pictureInPictureEnabled &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';

  const togglePiP = useCallback(async () => {
    if (!video) return;
    setError('');
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      setError(t('画中画不可用'));
    }
  }, [video]);

  // Global keyboard shortcuts while player is active (ignores inputs/dialogs)
  useEffect(() => {
    if (!globalShortcuts || !media || native) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isTypingTarget(event.target)) return;
      if (open) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false);
        }
        return;
      }
      const key = event.key;
      if (key === ' ' || key === 'k' || key === 'K') {
        if (key === ' ' && event.target instanceof Element && event.target.closest('button,a')) return;
        event.preventDefault();
        reveal();
        cancelHold();
        toggle();
      } else if (key === 'ArrowLeft') {
        event.preventDefault();
        reveal();
        seekBy(-5, true);
      } else if (key === 'ArrowRight') {
        event.preventDefault();
        reveal();
        seekBy(5, true);
      } else if (key === 'j' || key === 'J') {
        event.preventDefault();
        reveal();
        seekBy(-10, true);
      } else if (key === 'l' || key === 'L') {
        event.preventDefault();
        reveal();
        seekBy(10, true);
      } else if (key === 'ArrowUp') {
        event.preventDefault();
        reveal();
        media.muted = false;
        media.volume = Math.min(1, media.volume + 0.05);
      } else if (key === 'ArrowDown') {
        event.preventDefault();
        reveal();
        media.muted = false;
        media.volume = Math.max(0, media.volume - 0.05);
      } else if (key === 'm' || key === 'M') {
        event.preventDefault();
        reveal();
        toggleMute();
      } else if ((key === 'f' || key === 'F') && !audio) {
        event.preventDefault();
        reveal();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [globalShortcuts, media, native, open, audio, reveal, cancelHold, toggle, seekBy, toggleMute, toggleFullscreen]);

  // Progress bar pointer interactions
  const progressPctFromClientX = (clientX: number) => {
    const rect = progressRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const currentPos = target ?? position;
  const playedPct = duration > 0 ? Math.min(100, (currentPos / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  const volumeIcon =
    muted || volume === 0 ? (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
        <path d="m22 9-6 6M16 9l6 6" />
      </svg>
    ) : volume < 0.5 ? (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      </svg>
    ) : (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14" />
      </svg>
    );

  const volumeControl = media ? (
    <div className="media-volume">
      <button type="button" className="media-mute" aria-label={t(muted ? '取消静音' : '静音')} onClick={toggleMute}>
        {volumeIcon}
      </button>
      <input
        type="range"
        aria-label={t('音量')}
        min={0}
        max={1}
        step={0.05}
        value={muted ? 0 : volume}
        onChange={(event) => {
          const val = Number(event.target.value);
          media.muted = val === 0;
          media.volume = val;
        }}
      />
    </div>
  ) : null;

  const selectCaption = useCallback(
    (index: number) => {
      if (!media) return;
      Array.from(media.textTracks).forEach((track, i) => {
        track.mode = i === index ? 'showing' : 'disabled';
      });
      setActiveCaption(index);
    },
    [media],
  );

  const cycleCaption = useCallback(() => {
    if (!captionTracks.length) return;
    const next = activeCaption + 1 >= captionTracks.length ? -1 : activeCaption + 1;
    selectCaption(next);
  }, [captionTracks.length, activeCaption, selectCaption]);

  const controlsVisible = shortVideo || audio || awake || !playing || open || focused || hoveringControls || dragging;

  return (
    <div
      ref={root}
      className={
        'media-surface' +
        (audio ? ' media-surface-audio' : '') +
        (shortVideo ? ' media-surface-short' : '') +
        (playing ? ' is-playing' : '')
      }
      data-native={native}
      data-controls-visible={controlsVisible}
      data-portrait={ratio !== undefined && ratio < 1}
      onPointerMove={reveal}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && playing && !open && !dragging && !audio && !shortVideo) {
          setHoveringControls(false);
          hideSoon();
        }
      }}
      onFocusCapture={(event) => {
        setFocused(event.target.matches(':focus-visible'));
        reveal();
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setFocused(false);
      }}
      style={ratio ? ({ '--media-ratio': ratio } as React.CSSProperties) : undefined}
      tabIndex={0}
      aria-label={t(audio ? '音声播放器' : '视频播放器')}
    >
      <div
        className="media-picture"
        onClick={(event) => {
          if (native || audio || event.target !== media) return;
          if (held.current) {
            held.current = false;
            return;
          }
          if (shortVideo) {
            // TikTok mode: single tap immediately toggles play/pause without waiting.
            toggle();
            return;
          }
          if (event.detail !== 1) return;
          const showOnly = playing && !awake && !focused;
          reveal();
          if (showOnly) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const edge = event.clientX < rect.left + rect.width * 0.25 || event.clientX > rect.left + rect.width * 0.75;
          if (duration && edge) tap.current = setTimeout(toggle, 260);
          else toggle();
        }}
        onDoubleClick={(event) => {
          if (shortVideo || native || audio || event.target !== media || !duration) return;
          cancelTap();
          const rect = event.currentTarget.getBoundingClientRect();
          const delta = event.clientX < rect.left + rect.width * 0.25 ? -10 : event.clientX > rect.left + rect.width * 0.75 ? 10 : 0;
          if (delta) seekBy(delta, true);
          else void toggleFullscreen();
        }}
        onPointerDown={(event) => {
          if (native || audio || open || event.button !== 0 || !video || event.target !== video) return;
          cancelTap();
          held.current = false;
          pointer.current = { x: event.clientX, y: event.clientY };
          if (!shortVideo) {
            video.setPointerCapture(event.pointerId);
          }
          hold.current = setTimeout(() => {
            held.current = true;
            previousRate.current = video.playbackRate;
            video.playbackRate = 2;
            setPlaybackRate(2);
            setBoost(true);
          }, 450);
        }}
        onPointerMove={(event) => {
          if (pointer.current && Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 12) {
            held.current = true;
            cancelHold();
          }
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onLostPointerCapture={cancelHold}
      >
        {children}
      </div>

      {/* Buffering spinner & center paused play emblem for video */}
      {!audio && !native && buffering ? (
        <div className="media-buffering" aria-live="polite" aria-label={t('正在缓冲')}>
          <span className="inline-spinner" />
        </div>
      ) : null}

      {!audio && !native && media && !playing && !buffering && !open ? (
        <button
          type="button"
          className="media-center-play"
          aria-label={t('播放')}
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M7.5 4.5v15l12-7.5-12-7.5Z" />
          </svg>
        </button>
      ) : null}

      {!audio && seekBadge ? (
        <span key={seekBadge.seq} className={`media-seek-feedback is-${seekBadge.side}`} role="status">
          {seekBadge.text}
        </span>
      ) : null}

      {audio ? (
        <div className="audio-now-playing">
          <div className={`audio-artwork ${playing ? 'is-playing' : ''}`}>
            {artwork || (
              <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <circle cx="50" cy="50" r="34" />
                <circle cx="50" cy="50" r="10" />
                <path d="M50 16a34 34 0 0 1 34 34M50 28a22 22 0 0 1 22 22" />
              </svg>
            )}
          </div>
          <div className="audio-meta">
            <strong>{title || t('音声')}</strong>
            {subtitle && subtitle !== title ? <span>{subtitle}</span> : null}
          </div>
        </div>
      ) : null}

      {boost ? (
        <span className="media-boost" role="status">
          2×
        </span>
      ) : null}

      {media && !native && shortVideo ? (
        <div
          className={`media-control-layer media-short-bar${dragging ? ' is-dragging' : ''}`}
          onPointerEnter={() => setHoveringControls(true)}
          onPointerLeave={() => setHoveringControls(false)}
        >
          {dragging && duration > 0 ? (
            <div className="media-short-drag-time" role="status">
              <strong>{formatTime(currentPos)}</strong>
              <span> / {formatTime(duration)}</span>
            </div>
          ) : null}
          <div
            ref={progressRef}
            className={`media-scrubber media-short-scrubber ${dragging ? 'is-dragging' : ''} ${!duration ? 'is-disabled' : ''}`}
            role="slider"
            tabIndex={duration ? 0 : -1}
            aria-label={t('播放位置')}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentPos)}
            aria-valuetext={`${formatTime(currentPos)} / ${duration ? formatTime(duration) : t('正在加载')}`}
            onPointerDown={(e) => {
              if (!duration) return;
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(true);
              const pct = progressPctFromClientX(e.clientX);
              const sec = pct * duration;
              setHoverTime({ pct: pct * 100, sec });
              seek(sec);
            }}
            onPointerMove={(e) => {
              if (!duration) return;
              const pct = progressPctFromClientX(e.clientX);
              const sec = pct * duration;
              setHoverTime({ pct: pct * 100, sec });
              if (dragging) seek(sec);
            }}
            onPointerUp={(e) => {
              if (dragging) {
                setDragging(false);
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch { /* ignore */ }
              }
            }}
            onPointerCancel={() => setDragging(false)}
            onPointerLeave={() => {
              if (!dragging) setHoverTime(null);
            }}
          >
            <div className="media-scrubber-track">
              <div className="media-scrubber-buffered" style={{ width: `${bufferedPct}%` }} />
              <div className="media-scrubber-played" style={{ width: `${playedPct}%` }} />
            </div>
            <div className="media-scrubber-thumb" style={{ insetInlineStart: `${playedPct}%` }} />
          </div>
        </div>
      ) : null}

      {media && !native && !shortVideo ? (
        <div
          className="media-control-layer"
          onPointerEnter={() => setHoveringControls(true)}
          onPointerLeave={() => setHoveringControls(false)}
        >
          {/* Custom dual-layer progress scrubber with buffer + hover timestamp */}
          <div className="media-progress-wrap">
            <div
              ref={progressRef}
              className={`media-scrubber ${dragging ? 'is-dragging' : ''} ${!duration ? 'is-disabled' : ''}`}
              role="slider"
              tabIndex={duration ? 0 : -1}
              aria-label={t('播放位置')}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(currentPos)}
              aria-valuetext={`${formatTime(currentPos)} / ${duration ? formatTime(duration) : t('正在加载')}`}
              onPointerDown={(e) => {
                if (!duration) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragging(true);
                const pct = progressPctFromClientX(e.clientX);
                const sec = pct * duration;
                setHoverTime({ pct: pct * 100, sec });
                seek(sec);
              }}
              onPointerMove={(e) => {
                if (!duration) return;
                const pct = progressPctFromClientX(e.clientX);
                const sec = pct * duration;
                setHoverTime({ pct: pct * 100, sec });
                if (dragging) seek(sec);
              }}
              onPointerUp={(e) => {
                if (dragging) {
                  setDragging(false);
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch { /* ignore */ }
                }
              }}
              onPointerCancel={() => setDragging(false)}
              onPointerLeave={() => {
                if (!dragging) setHoverTime(null);
              }}
              onKeyDown={(e) => {
                if (!duration) return;
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  seek(currentPos - 5);
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  seek(currentPos + 5);
                }
              }}
            >
              <div className="media-scrubber-track">
                <div className="media-scrubber-buffered" style={{ width: `${bufferedPct}%` }} />
                <div className="media-scrubber-played" style={{ width: `${playedPct}%` }} />
              </div>
              <div className="media-scrubber-thumb" style={{ insetInlineStart: `${playedPct}%` }} />
              {hoverTime && duration > 0 ? (
                <span className="media-scrubber-tooltip" style={{ insetInlineStart: `${Math.max(4, Math.min(96, hoverTime.pct))}%` }}>
                  {formatTime(hoverTime.sec)}
                </span>
              ) : null}
            </div>
            <div className="media-time-row">
              <span>{formatTime(currentPos)}</span>
              <span>{duration ? formatTime(duration) : t('正在加载')}</span>
            </div>
          </div>

          <div className="media-actions">
            {audio ? (
              <>
                <div className="audio-transport">
                  <button
                    type="button"
                    className="media-step-btn"
                    disabled={!hasPrev || !onPrev}
                    aria-label={t('上一轨')}
                    onClick={onPrev}
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
                    </svg>
                  </button>
                  <button type="button" className="media-rewind" aria-label={t('后退15秒')} onClick={() => seekBy(-15)}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                      <path d="M5 8a8 8 0 1 1-1 7M5 3v5h5" />
                    </svg>
                    <span>15</span>
                  </button>
                  <button className="media-play" type="button" onClick={toggle} aria-label={t(playing ? '暂停' : '播放')}>
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      {playing ? <path d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path d="M7.5 3.5v17l13.5-8.5z" />}
                    </svg>
                  </button>
                  <button type="button" className="media-forward" aria-label={t('前进15秒')} onClick={() => seekBy(15)}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                      <path d="M19 8a8 8 0 1 0 1 7M19 3v5h-5" />
                    </svg>
                    <span>15</span>
                  </button>
                  <button
                    type="button"
                    className="media-step-btn"
                    disabled={!hasNext || !onNext}
                    aria-label={t('下一轨')}
                    onClick={onNext}
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
                    </svg>
                  </button>
                </div>
                <div className="audio-secondary-row">
                  {volumeControl}
                  <div className="audio-secondary-right">
                    {footerExtras}
                    <button
                      type="button"
                      className="media-rate-pill"
                      aria-label={t('播放速度')}
                      title={t('切换播放速度')}
                      onClick={cycleRate}
                    >
                      {playbackRate}×
                    </button>
                    <button
                      ref={menuButton}
                      type="button"
                      className="media-icon-btn"
                      aria-label={t('播放设置')}
                      aria-expanded={open}
                      onClick={() => {
                        cancelHold();
                        setOpen((value) => !value);
                      }}
                    >
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                        <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
                        <circle cx="9" cy="7" r="2" />
                        <circle cx="15" cy="17" r="2" />
                      </svg>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="media-actions-left">
                  <button className="media-play" type="button" onClick={toggle} aria-label={t(playing ? '暂停' : '播放')}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      {playing ? <path d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path d="M7 3v18l15-9z" />}
                    </svg>
                  </button>
                  <button type="button" className="media-skip-btn" aria-label={t('后退10秒')} onClick={() => seekBy(-10, true)}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M5 8a8 8 0 1 1-1 7M5 3v5h5" />
                    </svg>
                    <span>10</span>
                  </button>
                  <button type="button" className="media-skip-btn" aria-label={t('前进10秒')} onClick={() => seekBy(10, true)}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M19 8a8 8 0 1 0 1 7M19 3v5h-5" />
                    </svg>
                    <span>10</span>
                  </button>
                  {volumeControl}
                  <span className="media-inline-time">
                    {formatTime(currentPos)} / {duration ? formatTime(duration) : '--:--'}
                  </span>
                </div>
                <div className="media-actions-right">
                  {captionTracks.length > 0 ? (
                    <button
                      type="button"
                      className={`media-rate-pill${activeCaption >= 0 ? ' is-active' : ''}`}
                      aria-label={t('字幕')}
                      aria-pressed={activeCaption >= 0}
                      title={
                        activeCaption >= 0
                          ? `${t('字幕')}: ${captionTracks[activeCaption]?.label ?? ''}`
                          : t('开启字幕')
                      }
                      onClick={cycleCaption}
                    >
                      CC
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="media-rate-pill"
                    aria-label={t('播放速度')}
                    title={t('切换播放速度')}
                    onClick={cycleRate}
                  >
                    {playbackRate}×
                  </button>
                  <button
                    ref={menuButton}
                    type="button"
                    className="media-settings-btn"
                    aria-label={t('播放设置')}
                    aria-expanded={open}
                    onClick={() => {
                      cancelHold();
                      setOpen((value) => !value);
                    }}
                  >
                    <svg className="media-compact-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                      <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
                      <circle cx="9" cy="7" r="2" />
                      <circle cx="15" cy="17" r="2" />
                    </svg>
                    <span>{qualityLabel || t('播放设置')}</span>
                  </button>
                  {canPiP ? (
                    <button type="button" className="media-pip-btn" aria-label={t('画中画')} title={t('画中画')} onClick={() => void togglePiP()}>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="2" y="4" width="20" height="16" rx="2" />
                        <rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor" />
                      </svg>
                    </button>
                  ) : null}
                  {document.fullscreenEnabled || video?.webkitEnterFullscreen ? (
                    <button type="button" aria-label={t(isFullscreen ? '退出全屏' : '全屏')} onClick={() => void toggleFullscreen()}>
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {isFullscreen ? (
                          <path d="M8 3v5H3m18 0h-5V3m0 18v-5h5M3 16h5v5" />
                        ) : (
                          <path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6" />
                        )}
                      </svg>
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      <section hidden={!open} className="media-settings" aria-label={t('播放设置')}>
        <header>
          <div>
            <strong>{t('播放设置')}</strong>
            {title ? <p>{title}</p> : null}
          </div>
          <button type="button" className="chip" onClick={close}>
            {t('关闭')}
          </button>
        </header>
        {!audio && volumeControl}
        {settings || (
          <div className="media-settings-section">
            <span className="media-settings-label">{t('播放速度')}</span>
            <div className="comic-seg-group media-rate-seg" role="radiogroup" aria-label={t('播放速度')}>
              {RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  role="radio"
                  aria-checked={playbackRate === rate}
                  className={`comic-seg-btn${playbackRate === rate ? ' active' : ''}`}
                  onClick={() => applyRate(rate)}
                >
                  {rate}×
                </button>
              ))}
            </div>
          </div>
        )}
        {captionTracks.length > 0 ? (
          <div className="media-settings-section">
            <label className="media-settings-row">
              <span className="media-settings-label">{t('字幕')}</span>
              <select
                value={String(activeCaption)}
                onChange={(event) => selectCaption(Number(event.target.value))}
              >
                <option value="-1">{t('关闭')}</option>
                {captionTracks.map((track) => (
                  <option key={track.index} value={String(track.index)}>
                    {track.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        <button
          type="button"
          className="chip"
          onClick={() => {
            setNative(true);
            setOpen(false);
          }}
        >
          {t('使用浏览器播放控件')}
        </button>
      </section>

      {native ? (
        <button type="button" className="chip media-native-return" onClick={() => setNative(false)}>
          {t('恢复播放器控件')}
        </button>
      ) : null}
      {error ? (
        <p className="media-control-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
