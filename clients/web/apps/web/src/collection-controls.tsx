import { DownloadLines } from './shared/download-lines.js';
import { uuid } from './uuid.js';
import { t } from './i18n.js';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AdaptiveSheet, StatusMessage } from '@hentai-park/design-system';
import { workIdentityKey } from '@hentai-park/domain-model';
import { api, request, allPages, type ApiChapter, type DownloadTask } from './api.js';
import { AppNavigate, CategoryCatalog, navigateClick } from './app/app-context.js';
import { dedupeDownload, useBackDismissable, useSharedState } from './native.js';
import { useServerVersion } from './page-ui.js';

const message = (error: unknown) => error instanceof Error ? error.message : t("请求未能完成。");
function categoryIds(text: string) { const ids = [...new Set(text.split(/\r?\n/).map(value => value.trim()).filter(Boolean))]; if (ids.length > 128 || ids.some(value => value.length > 128 || !/^[A-Za-z0-9_][A-Za-z0-9._:-]*$/.test(value) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value))) throw new Error(t("分类ID格式无效：每项最长128字符，以字母、数字或下划线开头，可含点、短横线和冒号，不接受网址；最多128项。")); return ids; }

export function CategoryEditor({ source, workId, title, label = t('编辑收藏分类'), openRequest=0,favoriteOnSave=false,onFinish }: { source: string; workId: string; title: string; label?: string; openRequest?:number;favoriteOnSave?:boolean;onFinish?:()=>void }) {
  const navigate = useContext(AppNavigate);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const { items: categories, loading: categoryLoading, error: loadError, retry } = useContext(CategoryCatalog);
  const categoryError = loadError ? message(loadError) : '';
  const [addingFavorite, setAddingFavorite] = useState(false);
  const [creatingName,setCreatingName]=useState<string|null>(null),[createError,setCreateError]=useState('');
  const [newRows,setNewRows]=useState<Array<{id:string;name:string}>>([]);
  const available=[...categories,...newRows.filter(row=>!categories.some(category=>category.id===row.id))];
  useEffect(()=>{setNewRows(prior=>prior.some(row=>categories.some(category=>category.id===row.id))?prior.filter(row=>!categories.some(category=>category.id===row.id)):prior);},[categories]);
  const shared = useSharedState(); const entry = shared.collections[workIdentityKey({ source, id: workId })]; const currentVersion = entry?.version ?? 0;
  const committed=useRef<{text:string;version:number;dirty:boolean}|undefined>(undefined);
  const [draft, setDraft] = useState<{ text: string; version: number; dirty: boolean }>(); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(''); const [error, setError] = useState('');
  const activeDraft = draft && (draft.dirty || draft.version > currentVersion) ? draft : undefined; const value = activeDraft?.text ?? (entry?.categoryIds ?? []).join('\n'); const baseVersion = activeDraft?.version ?? currentVersion; const dirty = activeDraft?.dirty === true;
  const closeSheet = () => {
    if (busy) return;
    setOpen(false);
    setConfirmReload(false);
    setDraft(committed.current);
    setError('');
    if (onFinish) onFinish();
    else trigger.current?.focus();
  };
  const reload = async () => { setBusy(true); setError(''); setConfirmReload(false); setNotice(t("正在读取分类…")); try { const entries = await allPages(api.library); const fresh = entries.find(value => value.source === source && value.workId === workId); setDraft({ text: (fresh?.categoryIds ?? []).join('\n'), version: fresh?.version ?? 0, dirty: false }); window.dispatchEvent(new Event('hp:invalidate')); setNotice(t("已读取当前服务端分类")); } catch (reason) { setError(message(reason)); setNotice(''); } finally { setBusy(false); } };
  useEffect(()=>{if(openRequest>0){setAddingFavorite(favoriteOnSave);setDraft({text:(entry?.categoryIds??[]).join('\n'),version:currentVersion,dirty:false});setError('');setConfirmReload(false);setOpen(true);}},[openRequest]);
  const save = async () => { let ids: string[]; try { ids = categoryIds(value); } catch (reason) { setError(message(reason)); return; } setBusy(true); setError(''); setNotice(t("正在保存分类…")); try { const saved = await api.setLibrary({ source, workId, categoryIds: ids, version: baseVersion,...(addingFavorite?{favorite:true}:{}) }); committed.current={ text: saved.categoryIds.join('\n'), version: saved.version, dirty: false }; setDraft(committed.current); setNotice(t("分类已保存")); setOpen(false); if (onFinish) onFinish(); else trigger.current?.focus(); } catch (reason) { setError(message(reason)); setNotice(''); } finally { setBusy(false); } };
  const createCategory=async()=>{
    if(busy || creatingName===null || !creatingName.trim()) return;
    setBusy(true);setCreateError('');
    try{
      const ids=categoryIds(value);
      const row=await request<{id:string;name:string}>('/api/v1/categories',{method:'POST',body:JSON.stringify({name:creatingName.trim(),requestKey:uuid()})});
      setNewRows(prior=>[...prior,row]);setDraft({text:[...new Set([...ids,row.id])].join('\n'),version:baseVersion,dirty:true});
      setCreatingName(null);retry();
    }catch(reason){setCreateError(message(reason));}finally{setBusy(false);}
  };
  return (
    <div className="collection-editor">
      {!onFinish && (
        <button ref={trigger} type="button" className="chip" onClick={()=>{setAddingFavorite(false);committed.current={text:value,version:baseVersion,dirty:false};setNotice('');setConfirmReload(false);setOpen(true);}}>
          {label}
        </button>
      )}
      <AdaptiveSheet open={open} title={label} closeLabel={t('取消')} onClose={closeSheet}>
        <div className="collection-sheet-body">
          <p className="collection-work-title">{title}</p>
          {addingFavorite && categories.length > 0 && (creatingName === null ? (
            <button type="button" className="chip" disabled={busy} onClick={()=>{setCreatingName('');setCreateError('');}}>
              {t('创建分类')}
            </button>
          ) : (
            <form className="form-row" onSubmit={e=>{e.preventDefault();void createCategory();}}>
              <label>{t('新分类名称')}<input autoFocus value={creatingName} maxLength={128} disabled={busy} onChange={e=>setCreatingName(e.target.value)}/></label>
              <button className="secondary-link" type="submit" disabled={busy||!creatingName.trim()}>{t('创建分类')}</button>
              <button className="chip" type="button" disabled={busy} onClick={()=>{setCreatingName(null);setCreateError('');}}>{t('取消')}</button>
              {createError && <p role="alert">{createError}</p>}
            </form>
          ))}
          <form onSubmit={event => { event.preventDefault(); void save(); }}>
            <fieldset>
              <legend>{t('选择分类')}</legend>
              {categoryLoading ? <p role="status">{t("正在读取分类…")}</p> : null}
              {categoryError ? <p role="alert">{categoryError}<button type="button" className="chip" onClick={retry}>{t("重试")}</button></p> : null}
              {!categoryLoading && !categoryError && !categories.length ? <p>{t("还没有分类，创建后可在作品中归类。")}</p> : null}
              {available.map(category=>(
                <label key={category.id}>
                  <input type="checkbox" disabled={busy||!shared.collectionsReady} checked={value.split('\n').includes(category.id)} onChange={event=>{const ids=value.split('\n').filter(Boolean);setDraft({text:(event.target.checked?[...new Set([...ids,category.id])]:ids.filter(id=>id!==category.id)).join('\n'),version:baseVersion,dirty:true});setNotice('');}}/>
                  {category.name}
                </label>
              ))}
            </fieldset>
            <a className="collection-manage-link" href="/library#library-management" onClick={(event) => { closeSheet(); navigateClick(event, navigate, '/library#library-management'); }}>
              {t('管理分类名称与排序')}
            </a>
            <details className="advanced-options">
              <summary>{t("分类ID")}</summary>
              <label>{t("分类ID")}<textarea aria-label={t("分类ID ") + title} rows={3} value={value} disabled={busy || !shared.collectionsReady} onChange={event => { setDraft({ text: event.target.value, version: baseVersion, dirty: true }); setNotice(''); }} /></label>
              {confirmReload ? (
                <div className="sheet-inline-confirm" role="alertdialog" aria-label={t('重新读取分类')}>
                  <p>{t("重新读取会放弃未保存的分类选择，继续？")}</p>
                  <div className="action-row" style={{ margin: 0 }}>
                    <button type="button" className="chip danger-action" disabled={busy} onClick={() => void reload()}>{t("重新读取分类")}</button>
                    <button type="button" className="chip" disabled={busy} onClick={() => setConfirmReload(false)}>{t("取消")}</button>
                  </div>
                </div>
              ) : (
                <button className="chip" disabled={busy || !shared.collectionsReady} type="button" onClick={() => { if (!dirty) void reload(); else setConfirmReload(true); }}>
                  {t("重新读取分类")}
                </button>
              )}
            </details>
            <div className="action-row collection-dialog-actions">
              <button type="button" className="chip" disabled={busy} onClick={closeSheet}>{t("取消")}</button>
              <button className="primary-link" disabled={busy || creatingName!==null || !shared.collectionsReady || (!dirty&&!addingFavorite)} type="submit">{t("保存分类")}</button>
            </div>
          </form>
          {dirty && currentVersion > baseVersion ? <StatusMessage tone="warning" title={t("分类已在其他页面变更")}>{t("当前草稿已保留，保存前请重新读取服务端分类。")}</StatusMessage> : null}
          {error ? <StatusMessage tone="danger" title={t("分类保存失败")}>{error}</StatusMessage> : null}
          {busy && notice ? <p role="status">{notice}</p> : null}
        </div>
      </AdaptiveSheet>
      {!busy && notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}

type Submission = { task?: DownloadTask; error?: string };
type ReadUpdate = Pick<ApiChapter, 'chapterId' | 'readState' | 'version'>;

const chapterDownloadStatusLabel = (task: DownloadTask): { text: string; tone: 'done' | 'active' | 'failed' | 'paused' } => {
  if (task.status === 'completed') return { text: t('已下载'), tone: 'done' };
  if (task.status === 'failed') return { text: t('下载失败'), tone: 'failed' };
  if (task.status === 'paused') return { text: t('已暂停'), tone: 'paused' };
  if (task.status === 'running') {
    const total = task.totalCount ?? 0;
    const pct = total > 0 ? Math.min(99, Math.round(((task.completedCount ?? 0) / total) * 100)) : 0;
    return { text: pct > 0 ? `${t('下载中')} ${pct}%` : t('下载中'), tone: 'active' };
  }
  return { text: t('等待下载'), tone: 'active' };
};

export function ChapterDownloads({
  source,
  workId,
  chapters,
  renderChapter,
  isVideo = false,
  allowDownload = true,
  hasMore = false,
}: {
  source: string;
  workId: string;
  chapters: ApiChapter[];
  renderChapter: (chapter: ApiChapter) => ReactNode;
  isVideo?: boolean;
  allowDownload?: boolean;
  hasMore?: boolean;
}) {
  const navigate = useContext(AppNavigate);
  const downloadVersion = useServerVersion(['download.statusChanged']);
  const [existingTasks, setExistingTasks] = useState<DownloadTask[]>([]);
  const [pendingLines, setPendingLines] = useState<{ items: ApiChapter[]; retry: boolean }>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, Submission>>({});
  const [busy, setBusy] = useState(false);
  const [total, setTotal] = useState(0);
  const [submitted, setSubmitted] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [readUpdates, setReadUpdates] = useState<Record<string, ReadUpdate>>({});
  const [readMessage, setReadMessage] = useState('');
  const [readError, setReadError] = useState('');
  const alive = useRef(true);
  const selectButton = useRef<HTMLButtonElement>(null);
  const selectionTools = useRef<HTMLDivElement>(null);
  const lastToggledIndex = useRef<number | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!allowDownload) {
      setExistingTasks([]);
      return;
    }
    let cancelled = false;
    void allPages(api.downloads)
      .then((all) => {
        if (!cancelled) {
          setExistingTasks(all.filter((task) => task.source === source && task.workId === workId && !task.damaged));
        }
      })
      .catch(() => {
        /* Non-blocking download status lookup */
      });
    return () => {
      cancelled = true;
    };
  }, [source, workId, allowDownload, downloadVersion]);

  const taskByChapter = useMemo(() => {
    const map = new Map<string, DownloadTask>();
    for (const task of existingTasks) {
      if (task.chapterId) map.set(task.chapterId, task);
    }
    for (const [cid, sub] of Object.entries(results)) {
      if (sub.task && !map.has(cid)) map.set(cid, sub.task);
    }
    return map;
  }, [existingTasks, results]);

  useEffect(() => {
    const syncSelection = () => {
      const active = window.location.hash === '#chapter-downloads';
      setSelecting(active);
      if (!active) {
        setSelected(new Set());
        lastToggledIndex.current = null;
      }
    };
    syncSelection();
    window.addEventListener('hashchange', syncSelection);
    return () => window.removeEventListener('hashchange', syncSelection);
  }, []);

  useEffect(() => {
    if (selecting) selectionTools.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [selecting]);

  const rows = chapters.map((chapter) => {
    const update = readUpdates[chapter.chapterId];
    return update && update.version >= chapter.version ? { ...chapter, ...update } : chapter;
  });
  const eligible = rows.filter(
    (chapter) => !chapter.nodeType || ['audio', 'video', 'image', 'script', 'subtitle'].includes(chapter.nodeType),
  );
  const eligibleIds = new Set(eligible.map((chapter) => chapter.chapterId));
  const chosen = eligible.filter((chapter) => selected.has(chapter.chapterId));
  const allChosen = chosen.length > 0 && chosen.length === eligible.length;
  const downloadedCount = eligible.filter((chapter) => taskByChapter.get(chapter.chapterId)?.status === 'completed').length;
  const undownloadedIds = eligible
    .filter((chapter) => {
      const st = taskByChapter.get(chapter.chapterId)?.status;
      return st !== 'completed' && st !== 'running' && st !== 'queued';
    })
    .map((chapter) => chapter.chapterId);

  const visibleKey = JSON.stringify([...eligibleIds]);
  useEffect(() => {
    const valid = new Set<string>(JSON.parse(visibleKey));
    setSelected((prior) =>
      [...prior].every((id) => valid.has(id)) ? prior : new Set([...prior].filter((id) => valid.has(id))),
    );
  }, [visibleKey]);

  const failed = eligible.filter((chapter) => results[chapter.chapterId]?.error);
  const accepted = Object.values(results).filter((result) => result.task).length;
  const unread = eligible.filter((chapter) => chapter.readState !== 'read').length;
  const previous =
    chosen.length === 1 ? eligible.slice(0, eligible.findIndex((chapter) => chapter.chapterId === chosen[0]!.chapterId)) : [];
  const ordered = reversed ? [...rows].reverse() : rows;

  const beginSelection = () => {
    if (window.location.hash !== '#chapter-downloads') {
      window.history.pushState({ ...window.history.state, chapterSelection: true }, '', '#chapter-downloads');
    }
    setSelecting(true);
  };

  const finishSelection = () => {
    setSelected(new Set());
    lastToggledIndex.current = null;
    setSelecting(false);
    if (window.location.hash === '#chapter-downloads') {
      if (window.history.state?.chapterSelection) window.history.back();
      else window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    requestAnimationFrame(() => selectButton.current?.focus({ preventScroll: true }));
  };

  useBackDismissable(selecting && !busy && !pendingLines, finishSelection);

  const toggleChapterSelection = (orderedIndex: number, chapterId: string, shiftKey = false) => {
    setSelected((values) => {
      const next = new Set(values);
      if (shiftKey && lastToggledIndex.current !== null && lastToggledIndex.current !== orderedIndex) {
        const start = Math.min(lastToggledIndex.current, orderedIndex);
        const end = Math.max(lastToggledIndex.current, orderedIndex);
        const shouldSelect = !values.has(chapterId);
        for (let i = start; i <= end; i++) {
          const row = ordered[i];
          if (row && eligibleIds.has(row.chapterId)) {
            if (shouldSelect) next.add(row.chapterId);
            else next.delete(row.chapterId);
          }
        }
      } else {
        if (next.has(chapterId)) next.delete(chapterId);
        else next.add(chapterId);
      }
      return next;
    });
    lastToggledIndex.current = orderedIndex;
  };

  const submit = async (items: ApiChapter[], retry = false, lines?: Map<string, string>) => {
    if (busy || !allowDownload || !items.length) return;
    if (isVideo && !lines) {
      setPendingLines({ items, retry });
      return;
    }
    setBusy(true);
    setTotal(items.length);
    setSubmitted(0);
    for (let index = 0; index < items.length; index++) {
      const chapter = items[index]!;
      const lineKey = lines?.get(chapter.chapterId) || undefined;
      const input = { source, workId, chapterId: chapter.chapterId, variant: 'original' };
      let result: Submission;
      try {
        result = {
          task: await dedupeDownload(input, () =>
            api.createDownload({
              ...input,
              chapterTitle: chapter.title,
              mediaKind: isVideo ? 'video' : undefined,
              lineKey,
            }),
          ),
        };
      } catch (reason) {
        result = { error: message(reason) };
      }
      if (alive.current) {
        setResults((values) => ({ ...values, [chapter.chapterId]: result }));
        setSubmitted(index + 1);
      }
    }
    if (alive.current) {
      setBusy(false);
      window.dispatchEvent(new Event('hp:invalidate'));
      if (!retry) finishSelection();
    }
  };

  const mark = async (items: ApiChapter[], readState: 'read' | 'unread') => {
    if (busy || !items.length) return;
    setBusy(true);
    setReadError('');
    setReadMessage(t('正在保存已读状态…'));
    try {
      for (let offset = 0; offset < items.length; offset += 200) {
        const batch = items.slice(offset, offset + 200);
        const result = await request<{ items: ReadUpdate[] }>(
          '/api/v1/works/' + encodeURIComponent(source) + '/' + encodeURIComponent(workId) + '/chapters/read-state',
          {
            method: 'POST',
            body: JSON.stringify({
              chapters: batch.map((chapter) => ({ chapterId: chapter.chapterId, version: chapter.version })),
              readState,
              requestKey: uuid(),
            }),
          },
        );
        if (alive.current) {
          setReadUpdates((values) => ({ ...values, ...Object.fromEntries(result.items.map((item) => [item.chapterId, item])) }));
          setSelected((values) => new Set([...values].filter((id) => !result.items.some((item) => item.chapterId === id))));
          setReadMessage(t('已更新已读状态') + ' · ' + Math.min(offset + 200, items.length) + ' / ' + items.length);
        }
      }
      if (alive.current) finishSelection();
    } catch (reason) {
      if (alive.current) setReadError(message(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <section
      id="chapter-downloads"
      tabIndex={-1}
      className={`chapter-downloads${selecting ? ' is-selecting' : ''}`}
      aria-label={t(isVideo ? '选集' : '章节')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selecting && !busy) {
          event.preventDefault();
          event.stopPropagation();
          finishSelection();
        }
      }}
    >
      {!selecting ? (
        <div className="section-header chapter-section-header">
          <div className="chapter-section-title">
            <h2>
              {t(isVideo ? '选集' : '章节')} · {hasMore ? t('已加载') + ' ' : ''}
              {rows.length}
            </h2>
            <span className="chapter-section-meta">
              {!isVideo && unread ? `${t('未读')} ${unread}` : null}
              {!isVideo && unread && downloadedCount > 0 ? ' · ' : null}
              {downloadedCount > 0 ? `${t('已下载')} ${downloadedCount}/${eligible.length}` : null}
            </span>
          </div>
          {rows.length > 1 || (eligible.length > 0 && !(isVideo && rows.length === 1)) ? (
            <div className="action-row" style={{ margin: 0 }}>
              {rows.length > 1 ? (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => setReversed((value) => !value)}
                  aria-label={t('切换章节排序')}
                >
                  {t(reversed ? '倒序' : '正序')}
                </button>
              ) : null}
              {eligible.length > 0 && !(isVideo && rows.length === 1) ? (
                <button ref={selectButton} type="button" className="chip" disabled={busy} onClick={beginSelection}>
                  {allowDownload ? t('批量下载') : t('选择章节')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div ref={selectionTools} className="chapter-download-tools" role="group" aria-label={t('章节选择操作')}>
          <div className="chapter-select-bar-head">
            <strong>
              {t('已选 {value0}', { value0: chosen.length })} / {eligible.length}
            </strong>
            <div className="chapter-select-quick">
              <button
                type="button"
                className="chip"
                disabled={busy || !eligible.length}
                onClick={() => setSelected(allChosen ? new Set() : new Set(eligibleIds))}
              >
                {t(allChosen ? '取消全选' : '全选已加载章节')}
              </button>
              {allowDownload && undownloadedIds.length > 0 && undownloadedIds.length < eligible.length ? (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => setSelected(new Set(undownloadedIds))}
                >
                  {t('仅选未下载')} ({undownloadedIds.length})
                </button>
              ) : null}
              {eligible.length > 1 ? (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() =>
                    setSelected((prior) => new Set([...eligibleIds].filter((id) => !prior.has(id))))
                  }
                >
                  {t('反选')}
                </button>
              ) : null}
              {rows.length > 1 ? (
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => setReversed((value) => !value)}
                  aria-label={t('切换章节排序')}
                >
                  {t(reversed ? '倒序' : '正序')}
                </button>
              ) : null}
            </div>
          </div>
          {allowDownload && busy && total > submitted ? (
            <p className="chapter-select-progress">
              {t('正在提交 ')}
              {submitted} / {total} · {t('已接收任务会在后台继续。请等待提交结束后再关闭页面。')}
            </p>
          ) : null}
        </div>
      )}

      {pendingLines ? (
        <DownloadLines
          source={source}
          workId={workId}
          chapters={pendingLines.items}
          cancel={() => setPendingLines(undefined)}
          confirm={(lines) => {
            const target = pendingLines;
            setPendingLines(undefined);
            void submit(target.items, target.retry, lines);
          }}
        />
      ) : null}

      <ul
        className={
          'chapter-list ' +
          (rows.length >= 4 && !rows.some((chapter) => chapter.nodeType === 'directory') ? 'chapter-list-multi' : 'chapter-list-single')
        }
      >
        {ordered.map((chapter, orderedIndex) => {
          const isEligible = eligibleIds.has(chapter.chapterId);
          const isSelected = selected.has(chapter.chapterId);
          const dlTask = taskByChapter.get(chapter.chapterId);
          const dlBadge = dlTask ? chapterDownloadStatusLabel(dlTask) : null;
          return (
            <li
              key={chapter.chapterId}
              className={`chapter-list-row${selecting && isEligible ? ' is-selectable' : ''}${isSelected ? ' is-selected' : ''}`}
              onClick={
                selecting && isEligible
                  ? (event) => {
                      const target = event.target as HTMLElement | null;
                      if (target?.closest('input[type="checkbox"]')) return;
                      event.preventDefault();
                      toggleChapterSelection(orderedIndex, chapter.chapterId, event.shiftKey);
                    }
                  : undefined
              }
            >
              {selecting && isEligible ? (
                <label className="chapter-select">
                  <input
                    type="checkbox"
                    aria-label={t('选择章节') + ' ' + chapter.title}
                    checked={isSelected}
                    disabled={busy}
                    onChange={(event) => {
                      const nativeEvent = event.nativeEvent as MouseEvent;
                      toggleChapterSelection(orderedIndex, chapter.chapterId, Boolean(nativeEvent?.shiftKey));
                    }}
                  />
                </label>
              ) : null}
              <div className="chapter-row-content">{renderChapter(chapter)}</div>
              {dlBadge ? (
                <span className={`chapter-dl-badge is-${dlBadge.tone}`} title={dlBadge.text}>
                  {dlBadge.text}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>

      {selecting ? (
        <div className="download-floating-bar chapter-select-floating" role="toolbar" aria-label={t('章节选择操作')}>
          <span className="download-floating-count">
            {busy && total > 0
              ? `${submitted}/${total}`
              : t('已选 {value0}', { value0: chosen.length })}
          </span>
          <button
            type="button"
            className="chip"
            disabled={busy || !eligible.length || allChosen}
            onClick={() => setSelected(new Set(eligibleIds))}
          >
            {t('选中全部')}
          </button>
          <button
            type="button"
            className="chip"
            disabled={busy || !chosen.length}
            onClick={() => setSelected(new Set())}
          >
            {t('取消全部')}
          </button>
          {allowDownload ? (
            <button
              type="button"
              className="chip download-primary-chip"
              disabled={busy || !chosen.length}
              onClick={() => void submit(chosen)}
            >
              {t('下载所选章节')}
              {chosen.length > 0 ? ` (${chosen.length})` : ''}
            </button>
          ) : null}
          {!isVideo ? (
            <>
              <button type="button" className="chip" disabled={busy || !chosen.length} onClick={() => void mark(chosen, 'read')}>
                {t('标为已读')}
              </button>
              <button type="button" className="chip" disabled={busy || !chosen.length} onClick={() => void mark(chosen, 'unread')}>
                {t('标为未读')}
              </button>
              {chosen.length === 1 && previous.length > 0 ? (
                <button type="button" className="chip" disabled={busy} onClick={() => void mark(previous, 'read')}>
                  {t('此前已加载章节标为已读')}
                </button>
              ) : null}
            </>
          ) : null}
          <button type="button" className="chip" disabled={busy} onClick={finishSelection}>
            {t('取消选择')}
          </button>
        </div>
      ) : null}

      {readMessage ? <p role="status">{readMessage}</p> : null}
      {readError ? (
        <StatusMessage tone="danger" title={t('已读状态保存失败')}>
          {readError}
          <button className="chip" disabled={busy} onClick={() => window.dispatchEvent(new Event('hp:retry-read'))}>
            {t('重新读取章节')}
          </button>
        </StatusMessage>
      ) : null}
      {total > 0 ? (
        <p role="status">
          {busy && total > submitted ? t('正在提交 ') + submitted + ' / ' + total : t('提交结束')} · {accepted}
          {t(' 项已接收，')}
          {failed.length}
          {t(' 项未提交')}{' '}
          <a href="/downloads" onClick={(event) => navigateClick(event, navigate, '/downloads')}>
            {t('查看下载任务')}
          </a>
        </p>
      ) : null}
      {failed.length ? (
        <>
          <button className="chip" disabled={busy} onClick={() => void submit(failed, true)}>
            {t('重试失败章节')}
          </button>
          <ul className="download-failures">
            {failed.map((chapter) => (
              <li key={chapter.chapterId}>
                {chapter.title}：{results[chapter.chapterId]?.error}
                <button
                  className="chip"
                  disabled={busy}
                  aria-label={t('重试下载 ') + chapter.title}
                  onClick={() => void submit([chapter], true)}
                >
                  {t('重试此章')}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
