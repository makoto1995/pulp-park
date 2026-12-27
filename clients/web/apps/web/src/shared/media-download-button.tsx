import { useEffect, useRef, useState } from 'react';
import { showToast } from '@hentai-park/design-system';
import { api, type DownloadTask, type MediaChoiceItem } from '../api.js';
import { navigateClick } from '../app/app-context.js';
import { t } from '../i18n.js';
import { dedupeDownload } from '../native.js';
import { errorMessage, useAsync, useServerVersion } from '../page-ui.js';

export interface PostDownloadItem {
  id: string;
  label: string;
  chapterId: string;
  previewOnly?: boolean;
}

export interface MediaDownloadButtonProps {
  source: string;
  workId: string;
  chapterId: string;
  chapterTitle?: string;
  mediaKind: 'video' | 'voice' | 'article' | 'post';
  navigate: (to: string) => void;
  className?: string;
  /** Video quality / line choices for picking a download quality. */
  mediaChoices?: MediaChoiceItem[];
  /** Currently playing video choice id (highlighted in picker). */
  activeChoiceId?: string;
  /** Subtitle ids attached to the current voice track (bundled automatically). */
  voiceSubtitleIds?: string[];
  /** Voice node type (defaults to 'audio'). */
  voiceNodeType?: string;
  /** Optional offline task id already reported by the reader payload. */
  offlineTaskId?: string;
  /** Optional downloadScope for channel/album posts. */
  downloadScope?: Record<string, unknown>;
  /** Optional granular items for posts (text + individual media). */
  postItems?: PostDownloadItem[];
  /** Compact icon-friendly button label override. */
  compact?: boolean;
  /** Optional custom idle button label. */
  label?: string;
  disabled?: boolean;
}

const DownloadIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v12m0 0-4-4m4 4 4-4" />
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

const CheckIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

export function MediaDownloadButton({
  source,
  workId,
  chapterId,
  chapterTitle,
  mediaKind,
  navigate,
  className = 'chip media-dl-trigger',
  mediaChoices,
  activeChoiceId,
  voiceSubtitleIds,
  voiceNodeType,
  offlineTaskId,
  downloadScope,
  postItems,
  compact = false,
  label: customLabel,
  disabled = false,
}: MediaDownloadButtonProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [justQueued, setJustQueued] = useState<DownloadTask | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const version = useServerVersion(['download.statusChanged', 'backup.restored', 'sync.required']);

  // Only poll existing download tasks for work-level consumption views (skip heavy polling inside multi-post feeds)
  const shouldTrack = mediaKind !== 'post';
  const taskState = useAsync(
    () => (shouldTrack ? api.downloads({ limit: 100 }) : Promise.resolve(undefined)),
    [shouldTrack, source, workId, version],
  );

  const matchingTasks = (taskState.data?.items ?? []).filter(
    (item) =>
      !item.damaged &&
      item.source === source &&
      item.workId === workId &&
      (item.chapterId === chapterId || item.chapterId === '_' || mediaKind === 'voice' || mediaKind === 'article'),
  );

  const activeTask =
    matchingTasks.find((t) => t.chapterId === chapterId && t.status !== 'cancelled') ??
    matchingTasks.find((t) => t.status === 'completed') ??
    matchingTasks.find((t) => t.status === 'running' || t.status === 'queued') ??
    matchingTasks[0] ??
    justQueued;

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const enqueue = async (payload: Parameters<typeof api.createDownload>[0], successText?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const task = await dedupeDownload(
        { source: payload.source, workId: payload.workId, chapterId: payload.chapterId, variant: payload.variant },
        () => api.createDownload(payload),
      );
      setJustQueued(task);
      setOpen(false);
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(successText || t('已加入后台下载队列'), 'success', {
        actionLabel: t('查看下载'),
        onAction: () => navigate('/downloads'),
      });
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const enqueuePostAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const task = await api.createDownload({
        source,
        workId,
        chapterId: '_',
        chapterTitle: chapterTitle || workId,
        mediaKind: 'article',
        variant: 'original',
        ...(downloadScope ? { downloadScope } : {}),
      });
      setJustQueued(task);
      setOpen(false);
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t('已加入后台下载队列'), 'success', {
        actionLabel: t('查看下载'),
        onAction: () => navigate('/downloads'),
      });
    } catch (err) {
      // Fallback for self-hosted Node API that downloads per-node items
      if (postItems?.length) {
        let okCount = 0;
        for (const item of postItems) {
          try {
            await api.createDownload({
              source,
              workId,
              chapterId: item.chapterId,
              chapterTitle: item.label,
              variant: item.previewOnly ? 'preview' : 'original',
            });
            okCount++;
          } catch { /* continue remaining items */ }
        }
        if (okCount > 0) {
          setOpen(false);
          window.dispatchEvent(new Event('hp:invalidate'));
          showToast(t('已加入后台下载队列'), 'success', {
            actionLabel: t('查看下载'),
            onAction: () => navigate('/downloads'),
          });
          setBusy(false);
          return;
        }
      }
      showToast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const completedTaskId = activeTask?.status === 'completed' ? activeTask.taskId : offlineTaskId;
  const isRunning = activeTask?.status === 'running' || activeTask?.status === 'queued';
  const isFailed = activeTask?.status === 'failed' || activeTask?.status === 'paused';
  const progressPct =
    activeTask && activeTask.totalCount > 0
      ? Math.min(99, Math.round((activeTask.completedCount / activeTask.totalCount) * 100))
      : 0;

  const hasVideoChoices = mediaKind === 'video' && (mediaChoices?.length ?? 0) > 1;
  const hasVoiceMenu = mediaKind === 'voice';
  const hasPostMenu = mediaKind === 'post' && (postItems?.length ?? 0) > 0;
  const hasCompletedMenu = Boolean(completedTaskId);
  const needsMenu = hasCompletedMenu || hasVideoChoices || hasVoiceMenu || hasPostMenu;

  const onPrimaryClick = () => {
    if (busy || disabled) return;
    if (isRunning) {
      navigate('/downloads');
      return;
    }
    if (isFailed && activeTask) {
      setBusy(true);
      void api
        .downloadAction(activeTask.taskId, activeTask.status === 'paused' ? 'resume' : 'retry')
        .then(() => {
          window.dispatchEvent(new Event('hp:invalidate'));
          showToast(t('已恢复后台下载'), 'success');
        })
        .catch((err) => showToast(errorMessage(err), 'danger'))
        .finally(() => setBusy(false));
      return;
    }
    if (needsMenu) {
      setOpen((v) => !v);
      return;
    }
    if (mediaKind === 'post') {
      void enqueuePostAll();
      return;
    }
    void enqueue({
      source,
      workId,
      chapterId,
      chapterTitle: chapterTitle || chapterId,
      mediaKind,
      variant: 'original',
    });
  };

  let label = customLabel ?? (mediaKind === 'article' && !compact ? t('下载全部内容') : t('下载'));
  if (busy) label = t('正在提交…');
  else if (completedTaskId) label = compact ? t('已离线') : t('已离线');
  else if (isRunning) label = progressPct > 0 ? `${t('下载中')} ${progressPct}%` : t('下载中');
  else if (isFailed) label = activeTask?.status === 'paused' ? t('继续下载') : t('重试下载');

  return (
    <div ref={wrapRef} className="media-dl-wrap">
      <button
        type="button"
        className={`${className}${completedTaskId ? ' is-downloaded' : ''}${isRunning ? ' is-downloading' : ''}`}
        disabled={disabled || busy}
        aria-expanded={needsMenu ? open : undefined}
        aria-haspopup={needsMenu ? 'menu' : undefined}
        onClick={onPrimaryClick}
      >
        {completedTaskId ? <CheckIcon /> : <DownloadIcon />}
        <span>{label}</span>
      </button>

      {open ? (
        <div className="media-dl-popover" role="menu">
          {completedTaskId ? (
            <>
              <div className="media-dl-popover-head">{t('离线资源已就绪')}</div>
              <a
                role="menuitem"
                className="media-dl-option"
                href={'/offline/' + encodeURIComponent(completedTaskId)}
                onClick={(e) => {
                  setOpen(false);
                  navigateClick(e, navigate, '/offline/' + encodeURIComponent(completedTaskId));
                }}
              >
                <span>{t('使用离线文件打开')}</span>
              </a>
              <a
                role="menuitem"
                className="media-dl-option"
                href={api.downloadExportUrl(completedTaskId, 'raw')}
                download
                onClick={() => setOpen(false)}
              >
                <span>{t('保存文件到本地')}</span>
              </a>
              <a
                role="menuitem"
                className="media-dl-option"
                href="/downloads"
                onClick={(e) => {
                  setOpen(false);
                  navigateClick(e, navigate, '/downloads');
                }}
              >
                <span>{t('查看下载任务')}</span>
              </a>
            </>
          ) : hasVideoChoices && mediaChoices ? (
            <>
              <div className="media-dl-popover-head">{t('选择下载清晰度')}</div>
              {mediaChoices.map((choice, idx) => (
                <button
                  key={choice.id}
                  type="button"
                  role="menuitem"
                  className={`media-dl-option${choice.id === activeChoiceId ? ' is-current' : ''}`}
                  disabled={busy}
                  onClick={() =>
                    void enqueue({
                      source,
                      workId,
                      chapterId,
                      chapterTitle: chapterTitle || chapterId,
                      mediaKind: 'video',
                      variant: String(idx),
                    })
                  }
                >
                  <span>{choice.label}</span>
                  {choice.id === activeChoiceId ? <small>{t('当前播放')}</small> : null}
                </button>
              ))}
            </>
          ) : hasVoiceMenu ? (
            <>
              <div className="media-dl-popover-head">{t('音声离线下载')}</div>
              {chapterId && chapterId !== '_' ? (
                <button
                  type="button"
                  role="menuitem"
                  className="media-dl-option"
                  disabled={busy}
                  onClick={() =>
                    void enqueue({
                      source,
                      workId,
                      chapterId,
                      chapterTitle: chapterTitle || chapterId,
                      mediaKind: 'voice',
                      variant: 'original',
                      node: {
                        id: chapterId,
                        name: chapterTitle || chapterId,
                        type: voiceNodeType || 'audio',
                        ...(voiceSubtitleIds?.length ? { subtitleIds: voiceSubtitleIds } : {}),
                      },
                    })
                  }
                >
                  <span>{t('下载当前音轨')}</span>
                  <small>{voiceSubtitleIds?.length ? t('含字幕') : t('单轨')}</small>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className="media-dl-option"
                disabled={busy}
                onClick={() =>
                  void enqueue({
                    source,
                    workId,
                    chapterId: '_',
                    chapterTitle: chapterTitle || workId,
                    mediaKind: 'voice',
                    variant: 'original',
                  })
                }
              >
                <span>{t('下载整部音声专辑')}</span>
                <small>{t('全部音轨')}</small>
              </button>
            </>
          ) : hasPostMenu && postItems ? (
            <>
              <div className="media-dl-popover-head">{t('帖子离线下载')}</div>
              <button
                type="button"
                role="menuitem"
                className="media-dl-option is-primary"
                disabled={busy}
                onClick={() => void enqueuePostAll()}
              >
                <span>{t('下载整帖全部内容')}</span>
                <small>{postItems.length}</small>
              </button>
              <div className="media-dl-divider" />
              {postItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className="media-dl-option"
                  disabled={busy}
                  onClick={() =>
                    void enqueue({
                      source,
                      workId,
                      chapterId: item.chapterId,
                      chapterTitle: item.label,
                      mediaKind: 'article',
                      variant: item.previewOnly ? 'preview' : 'original',
                      ...(downloadScope ? { downloadScope } : {}),
                    })
                  }
                >
                  <span>{item.label}</span>
                  {item.previewOnly ? <small>{t('仅原站公开预览')}</small> : null}
                </button>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
