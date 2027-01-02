import { uuid } from '../uuid.js';
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { AdaptiveSheet, SegmentedTabs, StatusMessage, confirmAction, showToast } from '@hentai-park/design-system';
import { allPages, api, ApiError, request, requestErrorMessage, type DownloadTask } from '../api.js';
import { navigateClick } from '../app/app-context.js';
import { mediaLabels } from '../browse-ui.js';
import { ImportComic } from '../data-controls.js';
import { CoverImage } from '../cover-image.js';
import {
  DownloadLabelManager,
  EhViewerEnrichSection,
  ExternalDirectoryImportPanel,
  MoveDownloadLabelPanel,
  NovelImportPanel,
} from '../external-import-controls.js';
import { FileActionsDialog } from '../file-actions-dialog.js';
import { lookupTagTranslation, useTagPacksMap } from '../language-tools.js';
import { t } from '../i18n.js';
import { usePreferences } from '../preferences.js';
import { useBackDismissable, useDownloadTelemetry } from '../native.js';
import { PageHeader, StateView, errorMessage, useAsync, useServerVersion } from '../page-ui.js';
import { GameDownloadList } from './game-download-list.js';
import { RecordingControls, StopRecording } from '../recording-controls.js';
import { downloadAndroidFile, isAndroidTauri } from '../tauri-bridge.js';

function resolveOriginWorkHref(item: DownloadTask): string {
  const isLocal = item.source === 'local' || item.source === '_local';
  const gid = item.ehGid?.trim();
  const tok = item.ehToken?.trim();
  if (isLocal && gid && /^\d+$/.test(gid) && tok && /^[0-9a-fA-F]{6,}$/.test(tok)) {
    return '/work/ehentai/' + encodeURIComponent(`${gid}/${tok}`);
  }
  const prefix = item.mediaKind === 'article' && !isLocal ? '/post/' : '/work/';
  return prefix + [item.source, item.workId].map(encodeURIComponent).join('/');
}

function PdfExportOptions({ href, close }: { href: string; close: () => void }) {
  const [revision, refresh] = useState(0);
  const snapshot = useAsync(() => api.settings(), [revision]);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const stored = Number(snapshot.data?.settings.pdfPagesPerFile ?? 300);
  const value = draft ?? (snapshot.data ? String(stored) : '');
  const submit = async () => {
    if (busy || !snapshot.data || !/^\d{1,4}$/.test(value) || Number(value) > 5000) return;
    setBusy(true);
    setFailure('');
    try {
      if (Number(value) !== stored) await api.updateSettings({ pdfPagesPerFile: Number(value) }, snapshot.data.version);
      const url = new URL(href);
      url.searchParams.set('pagesPerFile', String(Number(value)));
      if (!isAndroidTauri() || !downloadAndroidFile(url.href, '', 'application/pdf')) {
        window.location.assign(url.href);
      }
      close();
    } catch (reason) {
      setFailure(errorMessage(reason));
      if (reason instanceof ApiError && reason.status === 409) refresh(current => current + 1);
    } finally {
      setBusy(false);
    }
  };
  const formId = 'pdf-export-form';
  return (
    <AdaptiveSheet
      open
      title={t('整部PDF')}
      closeLabel={t('取消')}
      onClose={() => { if (!busy) close(); }}
      footer={
        <>
          {snapshot.error ? <button className="chip" type="button" onClick={() => refresh(current => current + 1)}>{t('重试')}</button> : null}
          <button className="chip" type="button" disabled={busy} onClick={close}>{t('取消')}</button>
          <button className="primary-link" type="submit" form={formId} disabled={busy || snapshot.loading || !snapshot.data}>{t('导出PDF')}</button>
        </>
      }
    >
      <form id={formId} className="settings-stack" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label className="settings-stacked-field">{t('每个 PDF 页数（0 为不分卷）')}
          <input required type="number" min={0} max={5000} step={1} value={value}
            disabled={busy || snapshot.loading || !snapshot.data}
            onChange={event => setDraft(event.currentTarget.value)} />
        </label>
        {failure || snapshot.error ? <p role="alert">{failure || errorMessage(snapshot.error)}</p> : null}
      </form>
    </AdaptiveSheet>
  );
}

function DownloadLineOptions({ task, close, saved }: { task: DownloadTask; close: () => void; saved: () => void }) {
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const endpoint = '/api/v1/downloads/' + encodeURIComponent(task.taskId);
  const state = useAsync(() => request<{version:number;items:{key:string;label:string;format?:string;quality?:number}[]}>(endpoint+'/lines'), [endpoint, revision]);
  async function choose(key:string) {
    if (!state.data || busy) return;
    setBusy(true);
    setFailure('');
    try {
      await request(endpoint+'/line', {method:'POST',body:JSON.stringify({key,version:state.data.version,requestKey:uuid()})});
      saved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return <AdaptiveSheet open title={t('线路与清晰度')} closeLabel={t('取消')} onClose={() => { if (!busy) close(); }}>
    <div className="download-line-picker-sheet">
      <div className="download-line-picker-target">
        <strong>{task.workTitle}</strong>
        {task.chapterTitle ? <span className="muted">{task.chapterTitle}</span> : null}
      </div>
      {state.loading && <p role="status" className="muted">{t('正在读取播放线路')}</p>}
      {state.data?.items.length ? (
        <div className="download-line-picker-list">
          {state.data.items.map(line => (
            <button key={line.key} type="button" className="clickable-list-row" disabled={busy}
              onClick={() => void choose(line.key)}>
              <span>{line.label}</span>
              <span className="download-line-picker-meta tabular-num">
                {line.quality && !line.label.toLowerCase().includes(String(line.quality)) ? <code className="meta-code-tag">{line.quality}p</code> : null}
                {line.format ? <code className="meta-code-tag">{line.format.toUpperCase()}</code> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {(state.error || failure) && <p role="alert" className="action-row"><span>{failure || errorMessage(state.error)}</span>
        <button type="button" className="chip" disabled={busy} onClick={() => { setFailure(''); refresh(value => value + 1); }}>{t('重新加载线路')}</button></p>}
    </div>
  </AdaptiveSheet>;
}

type ActionMenuTarget =
  | { kind: 'single'; task: DownloadTask }
  | { kind: 'group'; head: DownloadTask; tasks: DownloadTask[] };

const sizeFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

type DownloadSortBy = 'downloaded' | 'uploaded' | 'title';
type DownloadSortOrder = 'desc' | 'asc';

const DOWNLOAD_SORT_STORAGE_KEY = 'hp:downloads-sort';

const CONVENTION_PREFIX_RE =
  /^(?:C\d{2,3}[a-z]?|FF\d{1,3}|PF\d{1,3}|CWT[- ]?\d+|COMIC\s*1(?:\b|[☆★\s\d-]).*|COMITIA\s*\d*.*|SC\d{2,4}.*|サンクリ.*|Sunshine\s*Creation.*|(?:春季|秋季)?例大祭.*|紅楼夢.*|コミケ.*|コミックマーケット.*|コミトレ.*|こみトレ.*|エアコミケ.*|Air\s*Comiket.*|砲雷撃戦.*|歌姫庭園.*|僕ラブ.*|ふたけっと.*|ガタケット.*|芸カ.*|ISF\d+.*|M3[- ]?\d+.*|ぱんっあ.*|同人誌.*|成年コミック|一般コミック|商業誌|同人CG集|CG集|Reitaisai.*|Kouroumu.*|Comiket.*|Comic\s*Market.*)$/i;

function matchLeadingParenGroup(text: string): { inner: string; rest: string } | null {
  if (!text || (text[0] !== '(' && text[0] !== '（')) return null;
  let depth = 0;
  let end = -1;
  const maxScan = Math.min(text.length, 64);
  for (let i = 0; i < maxScan; i++) {
    const ch = text[i]!;
    if (ch === '(' || ch === '（') depth++;
    else if (ch === ')' || ch === '）') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end <= 1) return null;
  return {
    inner: text.slice(1, end).trim(),
    rest: text.slice(end + 1).trim(),
  };
}

export function cleanDownloadTitle(raw: string): string {
  const original = raw.trim();
  if (!original) return original;
  let current = original;
  for (let i = 0; i < 3; i++) {
    const group = matchLeadingParenGroup(current);
    if (!group || !group.rest) break;
    const normalizedInner = group.inner.normalize('NFKC').trim();
    // Standard doujinshi format: one or more leading (...) / （...） event tags before [Circle/Author] / 【...】
    let probe = group.rest;
    while (probe.startsWith('(') || probe.startsWith('（')) {
      const nextGroup = matchLeadingParenGroup(probe);
      if (!nextGroup || !nextGroup.rest) break;
      probe = nextGroup.rest;
    }
    const followedByBracket = probe.startsWith('[') || probe.startsWith('【') || probe.startsWith('［');
    if (followedByBracket || CONVENTION_PREFIX_RE.test(normalizedInner)) {
      current = group.rest;
      continue;
    }
    break;
  }
  return current || original;
}

function readStoredDownloadSort(): { sortBy: DownloadSortBy; sortOrder: DownloadSortOrder } {
  try {
    const raw = localStorage.getItem(DOWNLOAD_SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { sortBy?: string; sortOrder?: string };
      const sortBy: DownloadSortBy =
        parsed.sortBy === 'uploaded' || parsed.sortBy === 'title' ? parsed.sortBy : 'downloaded';
      const sortOrder: DownloadSortOrder =
        parsed.sortOrder === 'asc' || parsed.sortOrder === 'desc'
          ? parsed.sortOrder
          : sortBy === 'title'
            ? 'asc'
            : 'desc';
      return { sortBy, sortOrder };
    }
  } catch {
    // Ignore storage read failure.
  }
  return { sortBy: 'downloaded', sortOrder: 'desc' };
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return '';
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (m) return m[1]!;
  const ms = parseTimestampMs(value);
  if (ms === null) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

export function DownloadsPage({
  navigate,
  active,
  search,
}: {
  navigate: (url: string, replace?: boolean) => void;
  active: boolean;
  search?: string;
}) {
  const prefs = usePreferences();
  const grid = prefs.settings.downloadDisplay === 'grid';
  const version = useServerVersion(['download.statusChanged', 'plugin.installed', 'account.updated', 'backup.restored', 'sync.required']);
  const telemetry = useDownloadTelemetry(active);
  const [reload, setReload] = useState(0);
  const [pdfExport, setPdfExport] = useState<string>();
  const [lineTask, setLineTask] = useState<DownloadTask>();
  const [shareTask, setShareTask] = useState<DownloadTask>();
  const [actionMenu, setActionMenu] = useState<ActionMenuTarget>();
  const retry = () => setReload(value => value + 1);
  const state = useAsync(() => allPages(api.downloads), [reload], undefined, { refreshKey: version, cacheKey: 'downloads' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [previous, setPrevious] = useState<DownloadTask[]>([]);
  const [optimisticRemoved, setOptimisticRemoved] = useState<Set<string>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedTasks, setSelectedTasks] = useState<string[]>([]);
  const [expandedWorks, setExpandedWorks] = useState<string[]>([]);
  const [workSortReverse, setWorkSortReverse] = useState<Record<string, boolean>>({});
  const [workChapterFilter, setWorkChapterFilter] = useState<Record<string, 'all' | 'active' | 'failed' | 'completed'>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ action: 'delete' | 'pause' | 'resume'; done: number; total: number } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [storedSort, setStoredSort] = useState(readStoredDownloadSort);
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<'directory' | 'novel' | 'cbz'>('directory');
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [labelPickerQuery, setLabelPickerQuery] = useState('');
  const [labelManagerOpen, setLabelManagerOpen] = useState(false);
  const labelScrollRef = useRef<HTMLDivElement>(null);
  const [moveLabelTarget, setMoveLabelTarget] = useState<{
    works: Array<{ source: string; workId: string; title?: string }>;
    currentLabel?: string | null;
  }>();
  const [labelRevision, setLabelRevision] = useState(0);
  const labelsState = useAsync((signal) => api.downloadLabels(signal), [reload, labelRevision], undefined, {
    refreshKey: version,
    cacheKey: 'download-labels',
  });
  const longPressTimer = useRef<number | undefined>(undefined);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClick = useRef(false);
  const selecting = selectionMode || selectedTasks.length > 0;
  const exitSelection = () => {
    setSelectionMode(false);
    setSelectedTasks([]);
  };
  useBackDismissable(active && selecting && !moveLabelTarget, exitSelection);
  useBackDismissable(active && filterOpen, () => setFilterOpen(false));
  useBackDismissable(active && importOpen, () => setImportOpen(false));
  useBackDismissable(active && labelPickerOpen, () => setLabelPickerOpen(false));
  useBackDismissable(active && labelManagerOpen, () => setLabelManagerOpen(false));
  useBackDismissable(active && Boolean(moveLabelTarget), () => setMoveLabelTarget(undefined));
  useBackDismissable(active && Boolean(actionMenu), () => setActionMenu(undefined));

  useEffect(() => () => {
    if (longPressTimer.current !== undefined) window.clearTimeout(longPressTimer.current);
  }, []);

  useEffect(() => {
    if (state.data) {
      setPrevious(state.data);
      setOptimisticRemoved((prev) => (prev.size ? new Set() : prev));
    }
  }, [state.data]);
  const items = (state.data ?? previous)
    .filter((task) => !optimisticRemoved.has(task.taskId))
    .map((task) => {
      const live = telemetry[task.taskId];
      return live
        ? {
            ...task,
            bytes: live.bytes ?? task.bytes,
            completedCount: live.completedCount ?? task.completedCount,
            totalCount: live.totalCount ?? task.totalCount,
            speed: live.speed !== undefined ? live.speed : task.speed,
          }
        : task;
    });

  const sourceState = useAsync(
    () => allPages((params) => api.sources({ ...params, limit: 500, summary: 'minimal' })),
    [],
    undefined,
    { refreshKey: version, cacheKey: 'source-catalog-minimal' },
  );
  const sourceLabel = (id: string) =>
    id === 'local' || id === '_local'
      ? t('本地导入')
      : String(sourceState.data?.find((item) => item.source === id)?.manifest?.name ?? id);

  const lastActiveSearch = useRef(search ?? window.location.search);
  if (active) {
    lastActiveSearch.current = search !== undefined ? search : window.location.search;
  }
  const params = new URLSearchParams(lastActiveSearch.current);
  const query = params.get('q') ?? '';
  const kind = params.get('kind') ?? '';
  const status = params.get('status') ?? '';
  const source = params.get('source') ?? '';
  const activeLabel = params.get('label') ?? '';
  const sortParam = params.get('sort');
  const orderParam = params.get('order');
  const sortBy: DownloadSortBy =
    sortParam === 'downloaded' || sortParam === 'uploaded' || sortParam === 'title'
      ? sortParam
      : storedSort.sortBy;
  const sortOrder: DownloadSortOrder =
    orderParam === 'asc' || orderParam === 'desc'
      ? orderParam
      : sortParam
        ? sortParam === 'title'
          ? 'asc'
          : 'desc'
        : storedSort.sortOrder;

  const updateSort = (nextBy: DownloadSortBy, nextOrder?: DownloadSortOrder) => {
    const resolvedOrder: DownloadSortOrder =
      nextOrder ?? (nextBy === sortBy ? sortOrder : nextBy === 'title' ? 'asc' : 'desc');
    setStoredSort({ sortBy: nextBy, sortOrder: resolvedOrder });
    try {
      localStorage.setItem(
        DOWNLOAD_SORT_STORAGE_KEY,
        JSON.stringify({ sortBy: nextBy, sortOrder: resolvedOrder }),
      );
    } catch {
      // Ignore storage write failure.
    }
    const next = new URLSearchParams(window.location.search);
    next.set('sort', nextBy);
    next.set('order', resolvedOrder);
    navigate('/downloads?' + next, true);
  };
  function exportUrl(site: string, work: string, format: 'pdf' | 'cbz', split?: string | null) {
    const url = new URL(api.workExportUrl(site, work, format), window.location.origin);
    for (const key of ['status', 'kind', 'q', 'source']) {
      const value = params.get(key);
      if (value) url.searchParams.set(key, value);
    }
    if (format === 'pdf' && split != null) url.searchParams.set('pagesPerFile', split);
    return url.href;
  }
  const exportSource = params.get('exportSource');
  const exportWork = params.get('exportWork');
  const exportFormat = params.get('exportFormat');
  const exportRetry = exportSource && exportWork && (exportFormat === 'pdf' || exportFormat === 'cbz')
    ? exportUrl(exportSource, exportWork, exportFormat, params.get('pagesPerFile')) : undefined;
  useEffect(() => {
    setSelectionMode(false);
    setSelectedTasks([]);
  }, [query, kind, status, source, activeLabel]);

  useEffect(() => {
    const scroller = labelScrollRef.current;
    if (!scroller) return;
    const activePill = scroller.querySelector<HTMLElement>('.dl-label-pill.active');
    activePill?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [activeLabel, labelsState.data?.labels?.length]);

  const filter = (name: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(name, value);
    else next.delete(name);
    navigate('/downloads' + (next.size ? '?' + next : ''), true);
  };

  const tagPackSources = [
    ...new Set([
      ...items.map((item) => item.source),
      ...(items.some((item) => item.source === 'local' || item.source === '_local') ? ['ehentai'] : []),
    ]),
  ];
  const tagPacks = useTagPacksMap(tagPackSources);

  const queryTokens = query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const getMatchedTags = (item: DownloadTask): Array<{ raw: string; display: string }> => {
    if (!queryTokens.length || !item.tags?.length) return [];
    const matched: Array<{ raw: string; display: string }> = [];
    for (const raw of item.tags) {
      const lower = raw.toLocaleLowerCase();
      const colon = lower.indexOf(':');
      const bare = colon > 0 ? lower.slice(colon + 1) : lower;
      const translated = lookupTagTranslation(tagPacks, item.source, raw);
      const transLower = translated.toLocaleLowerCase();
      if (queryTokens.some((tok) => lower.includes(tok) || bare.includes(tok) || (transLower && transLower.includes(tok)))) {
        matched.push({ raw, display: translated || (colon > 0 ? raw.slice(colon + 1) : raw) });
        if (matched.length >= 3) break;
      }
    }
    return matched;
  };

  const ehMissingTagsCount = new Set(
    items
      .filter(
        (item) =>
          (item.source === 'local' || item.source === '_local') &&
          (item.externalFormat === 'ehviewer' || item.workId.startsWith('eh-') || Boolean(item.ehGid)) &&
          !item.ehEnriched &&
          (!item.tags || item.tags.length === 0),
      )
      .map((item) => item.workId),
  ).size;

  const matchesQuery = (item: DownloadTask) => {
    if (!queryTokens.length) return true;
    const tagStrings: string[] = [];
    if (item.tags?.length) {
      for (const raw of item.tags) {
        tagStrings.push(raw);
        const translated = lookupTagTranslation(tagPacks, item.source, raw);
        if (translated) tagStrings.push(translated);
      }
    }
    const haystack = [
      item.workTitle,
      item.chapterTitle,
      item.workId,
      item.downloadLabel ?? '',
      sourceLabel(item.source),
      ...(item.authors ?? []),
      ...tagStrings,
    ]
      .join(' ')
      .toLocaleLowerCase();
    return queryTokens.every((tok) => haystack.includes(tok));
  };

  const visible = items.filter(
    (item) =>
      matchesQuery(item) &&
      (!kind || item.mediaKind === kind) &&
      (!status || item.status === status) &&
      (!source || item.source === source) &&
      (!activeLabel ||
        (activeLabel === '__uncategorized__'
          ? !item.downloadLabel
          : item.downloadLabel === activeLabel)),
  );

  const grouped = new Map<string, DownloadTask[]>();
  const selectableVisible = visible.filter((task) => !task.damaged);
  const selectedSet = new Set(selectedTasks);
  const selected = selectableVisible.filter((task) => selectedSet.has(task.taskId));
  const toggleTaskIds = (ids: string[]) => {
    if (!ids.length) return;
    setSelectedTasks((current) => {
      const set = new Set(current);
      const allSelected = ids.every((id) => set.has(id));
      if (allSelected) {
        ids.forEach((id) => set.delete(id));
      } else {
        ids.forEach((id) => set.add(id));
      }
      return [...set];
    });
  };
  const cancelLongPress = () => {
    if (longPressTimer.current !== undefined) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = undefined;
    }
    longPressOrigin.current = null;
  };
  const longPressHandlers = (ids: string[], openHref?: string) => ({
    onPointerDown: (event: ReactPointerEvent) => {
      if (batchBusy || selecting) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, input, select, textarea, label, .download-chapter-tree')) return;
      cancelLongPress();
      longPressOrigin.current = { x: event.clientX, y: event.clientY };
      longPressTimer.current = window.setTimeout(() => {
        longPressTimer.current = undefined;
        longPressOrigin.current = null;
        suppressNextClick.current = true;
        setSelectionMode(true);
        setSelectedTasks((current) => {
          const next = new Set(current);
          ids.forEach((id) => next.add(id));
          return [...next];
        });
        try {
          navigator.vibrate?.(12);
        } catch {
          // Ignore vibration unsupported error.
        }
      }, 420);
    },
    onPointerMove: (event: ReactPointerEvent) => {
      const start = longPressOrigin.current;
      if (!start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
        cancelLongPress();
      }
    },
    onPointerUp: cancelLongPress,
    onPointerCancel: cancelLongPress,
    onPointerLeave: cancelLongPress,
    onContextMenu: (event: { preventDefault: () => void }) => {
      if (longPressTimer.current !== undefined || suppressNextClick.current) {
        event.preventDefault();
      }
    },
    onClick: (event: React.MouseEvent) => {
      if (suppressNextClick.current) {
        suppressNextClick.current = false;
        event.preventDefault();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (selecting) {
        if (target?.closest('input[type="checkbox"], .dl-expand-btn, .download-chapter-tree')) return;
        event.preventDefault();
        toggleTaskIds(ids);
        return;
      }
      if (!openHref) return;
      if (target?.closest('a, button, input, select, label, summary, .download-chapter-tree')) return;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      navigate(openHref);
    },
  });
  for (const item of visible) {
    if (item.damaged) continue;
    const key = JSON.stringify([item.source, item.workId]);
    const list = grouped.get(key);
    if (list) list.push(item);
    else grouped.set(key, [item]);
  }
  const sortedGroupedEntries = [...grouped.entries()].sort(([, groupA], [, groupB]) => {
    const headA = groupA[0]!;
    const headB = groupB[0]!;
    const titleA = cleanDownloadTitle(headA.workTitle || headA.workId);
    const titleB = cleanDownloadTitle(headB.workTitle || headB.workId);
    const dir = sortOrder === 'asc' ? 1 : -1;
    if (sortBy === 'title') {
      const cmp = titleA.localeCompare(titleB, undefined, { numeric: true, sensitivity: 'base' });
      if (cmp !== 0) return cmp * dir;
    } else if (sortBy === 'uploaded') {
      const upA = groupA.reduce<number | null>((best, row) => {
        const ms = parseTimestampMs(row.uploadedAt);
        return ms === null ? best : best === null || ms > best ? ms : best;
      }, null);
      const upB = groupB.reduce<number | null>((best, row) => {
        const ms = parseTimestampMs(row.uploadedAt);
        return ms === null ? best : best === null || ms > best ? ms : best;
      }, null);
      if (upA !== null && upB !== null && upA !== upB) return (upA - upB) * dir;
      if (upA !== null && upB === null) return -1;
      if (upA === null && upB !== null) return 1;
    } else {
      const dlA = groupA.reduce<number>((best, row) => Math.max(best, parseTimestampMs(row.createdAt) ?? 0), 0);
      const dlB = groupB.reduce<number>((best, row) => Math.max(best, parseTimestampMs(row.createdAt) ?? 0), 0);
      if (dlA !== dlB) return (dlA - dlB) * dir;
    }
    return titleA.localeCompare(titleB, undefined, { numeric: true, sensitivity: 'base' });
  });

  const size = (bytes: number) => {
    const value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
    const unit = value >= 1073741824 ? 'GiB' : value >= 1048576 ? 'MiB' : value >= 1024 ? 'KiB' : 'B';
    const divisor = unit === 'GiB' ? 1073741824 : unit === 'MiB' ? 1048576 : unit === 'KiB' ? 1024 : 1;
    return sizeFormatter.format(value / divisor) + ' ' + unit;
  };

  const statusNames: Record<string, string> = {
    queued: t('等待下载'),
    running: t('下载中'),
    paused: t('已暂停'),
    completed: t('已完成'),
    failed: t('下载失败'),
    cancelling: t('正在取消'),
    cancelled: t('已取消'),
  };

  const run = async (item: DownloadTask, action: 'pause' | 'resume' | 'retry' | 'cancel' | 'delete') => {
    const id = item.taskId;
    if (!id) return;
    if (action === 'delete') {
      const ok = await confirmAction({
        title: t('删除任务及其本地文件？'),
        description: `${item.workTitle} · ${item.chapterTitle} — ${item.source === '_local'
          ? t('将删除书库中的导入副本，原始归档会保留。')
          : t('已下载的文件也会一并删除。')}`,
        confirmLabel: t('删除'),
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(id);
    if (action === 'delete') setBatchProgress({ action: 'delete', done: 0, total: 1 });
    setError('');
    try {
      if (action === 'delete') {
        await api.deleteDownload(id);
        setOptimisticRemoved((prev) => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
        setBatchProgress({ action: 'delete', done: 1, total: 1 });
        showToast(t('已删除 {count} 项', { count: 1 }), 'success');
      } else {
        await api.downloadAction(id, action);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy('');
      if (action === 'delete') setBatchProgress(null);
    }
  };

  async function removeDamaged(task: DownloadTask) {
    if (!await confirmAction({
      title: t('移除损坏的下载记录？'),
      description: t('只移除无法恢复的下载记录，保留本地文件。'),
      confirmLabel: t('移除记录'), danger: true,
    })) return;
    setBusy(task.taskId);
    setError('');
    try {
      await api.removeDamagedDownload(task.taskId, task.version);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy('');
      retry();
    }
  }

  function eligible(task: DownloadTask, action: 'pause' | 'resume' | 'delete') {
    if (task.damaged) return false;
    if (action === 'pause') return task.status === 'queued' || task.status === 'running';
    if (action === 'resume') return task.status === 'paused' || (task.status === 'failed' && task.recoverable);
    return true;
  }

  const batch = async (action: 'pause' | 'resume' | 'delete', scope = selected) => {
    const targets = scope.filter(task => eligible(task, action));
    if (!targets.length || batchBusy) return;
    if (action === 'delete') {
      const previewLines = targets
        .slice(0, 5)
        .map((item) => [item.workTitle || item.workId, item.chapterTitle || item.chapterId].join(' · '));
      if (targets.length > 5) {
        previewLines.push(t('…… 等共 {count} 项', { count: targets.length }));
      }
      const ok = await confirmAction({
        title: t('删除所选任务及其本地文件？'),
        description: previewLines.join('\n'),
        confirmLabel: t('删除'),
        danger: true,
      });
      if (!ok) return;
    }
    setBatchBusy(true);
    setBatchProgress({ action, done: 0, total: targets.length });
    setError('');
    let firstError: unknown;
    let deletedTotal = 0;
    try {
      if (action === 'delete') {
        const CHUNK_SIZE = 15;
        let useSingleFallback = false;
        let doneCount = 0;
        for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
          const chunk = targets.slice(i, i + CHUNK_SIZE);
          const isLast = i + CHUNK_SIZE >= targets.length;
          let removedChunk: string[] = [];

          if (!useSingleFallback) {
            try {
              const resp = await api.batchDeleteDownloads(
                chunk.map((task) => task.taskId),
                isLast,
              );
              removedChunk = resp.deletedIds ?? [];
              if (resp.failedIds?.length && !firstError) {
                firstError = new Error(t('操作未完成，请重试。'));
              }
            } catch (reason) {
              if (reason instanceof ApiError && (reason.status === 404 || reason.status === 405)) {
                useSingleFallback = true;
              } else {
                if (!firstError) firstError = reason;
              }
            }
          }

          if (useSingleFallback) {
            const CONCURRENCY = 4;
            for (let j = 0; j < chunk.length; j += CONCURRENCY) {
              const slice = chunk.slice(j, j + CONCURRENCY);
              const res = await Promise.allSettled(slice.map((task) => api.deleteDownload(task.taskId)));
              res.forEach((r, idx) => {
                if (r.status === 'fulfilled') removedChunk.push(slice[idx]!.taskId);
                else if (!firstError) firstError = r.reason;
              });
            }
          }

          doneCount = Math.min(targets.length, i + chunk.length);
          deletedTotal += removedChunk.length;
          if (removedChunk.length > 0) {
            const removedSet = new Set(removedChunk);
            setOptimisticRemoved((prev) => {
              const next = new Set(prev);
              removedSet.forEach((id) => next.add(id));
              return next;
            });
            setSelectedTasks((current) => {
              const remaining = current.filter((id) => !removedSet.has(id));
              if (!remaining.length) setSelectionMode(false);
              return remaining;
            });
          }
          setBatchProgress({ action: 'delete', done: doneCount, total: targets.length });
        }
        if (deletedTotal > 0) {
          showToast(t('已删除 {count} 项', { count: deletedTotal }), 'success');
        }
      } else {
        const CONCURRENCY = 6;
        let doneCount = 0;
        for (let i = 0; i < targets.length; i += CONCURRENCY) {
          const slice = targets.slice(i, i + CONCURRENCY);
          const results = await Promise.allSettled(
            slice.map((task) =>
              api.downloadAction(task.taskId, action === 'resume' && task.status === 'failed' ? 'retry' : action),
            ),
          );
          const failure = results.find((result) => result.status === 'rejected');
          if (failure && !firstError) firstError = failure.reason;
          doneCount = Math.min(targets.length, i + slice.length);
          setBatchProgress({ action, done: doneCount, total: targets.length });
        }
      }
      if (firstError) setError(errorMessage(firstError));
      setLabelRevision((v) => v + 1);
      retry();
      window.dispatchEvent(new Event('hp:invalidate'));
    } finally {
      setBatchBusy(false);
      setBatchProgress(null);
    }
  };

  const handleAndroidExport = (
    event: ReactMouseEvent<HTMLAnchorElement>,
    href: string,
    filename: string,
    mimeType: string,
  ) => {
    if (isAndroidTauri() && downloadAndroidFile(href, filename, mimeType)) {
      event.preventDefault();
    }
  };

  const loadShareVideo = useCallback(async (signal: AbortSignal) => {
    if (!shareTask) throw new Error();
    const rawUrl = api.downloadExportUrl(shareTask.taskId, 'raw');
    const response = await fetch(rawUrl, { credentials: 'include', signal });
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    const archive = blob.type === 'application/zip';
    const encoded = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const name = encoded ? decodeURIComponent(encoded) : (shareTask.chapterTitle || shareTask.workTitle) + (archive ? '.zip' : '.mp4');
    return new File([blob], name, { type: archive ? 'application/zip' : 'video/mp4' });
  }, [shareTask]);

  void RecordingControls;

  const activeDlFilterCount = Number(Boolean(kind)) + Number(Boolean(status)) + Number(Boolean(source));
  const pausableCount = items.filter((task) => eligible(task, 'pause')).length;
  const resumableCount = items.filter((task) => eligible(task, 'resume')).length;
  const hasQueueControls = pausableCount > 0 || resumableCount > 0;
  const canShareVideo = !isAndroidTauri() && typeof navigator.canShare === 'function';

  const statusTone = (st: string) =>
    st === 'completed'
      ? 'is-completed'
      : st === 'failed'
        ? 'is-failed'
        : st === 'running' || st === 'queued'
          ? 'is-active'
          : 'is-muted';

  const needsSiteAuth = (code?: string | null) =>
    code === 'VERIFICATION_REQUIRED' || code === 'LOGIN_REQUIRED';

  const moreIcon = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="19" cy="12" r="1.75" />
    </svg>
  );

  return (
    <>
      {pdfExport ? <PdfExportOptions href={pdfExport} close={() => setPdfExport(undefined)} /> : null}
      {lineTask ? (
        <DownloadLineOptions
          task={lineTask}
          close={() => setLineTask(undefined)}
          saved={() => {
            setLineTask(undefined);
            retry();
          }}
        />
      ) : null}
      {shareTask ? (
        <FileActionsDialog
          label={shareTask.chapterTitle || shareTask.workTitle}
          loadFile={loadShareVideo}
          shareLabel={t('分享')}
          close={() => setShareTask(undefined)}
        />
      ) : null}

      <PageHeader title={t('书架')}>
        {state.loading || state.error ? (
          <span className="muted" aria-label={t('下载列表同步状态')}>
            {state.error ? t('更新失败') : t('正在同步')}
          </span>
        ) : null}
        <button type="button" className="chip" onClick={() => setImportOpen(true)}>
          {t('导入本地内容')}
        </button>
        {selectableVisible.length ? (
          <button
            type="button"
            className={`chip ${selecting ? 'active' : ''}`}
            disabled={batchBusy}
            onClick={() => (selecting ? exitSelection() : setSelectionMode(true))}
          >
            {selecting ? t('取消选择') : t('批量选择')}
          </button>
        ) : null}
      </PageHeader>

      <SegmentedTabs
        ariaLabel={t('书架视图')}
        value="downloads"
        onChange={(next) => {
          if (next === 'favorites') navigate('/library', true);
          else if (next === 'history') navigate('/history', true);
          else if (next === 'downloads') navigate('/downloads', true);
        }}
        items={[
          { value: 'favorites', label: t('收藏') },
          { value: 'history', label: t('历史') },
          { value: 'downloads', label: t('下载') },
        ]}
      />

      {/* Single-line horizontally scrollable label strip with pinned all-labels grid picker & manage triggers */}
      <div className="dl-label-strip" role="region" aria-label={t('下载分类')}>
        <div className="dl-label-scroll" ref={labelScrollRef}>
          <button
            type="button"
            className={`chip dl-label-pill${!activeLabel ? ' active' : ''}`}
            aria-pressed={!activeLabel}
            onClick={() => filter('label', '')}
          >
            <span>{t('全部')}</span>
            {labelsState.data ? <span className="dl-label-pill-count tabular-num">{labelsState.data.totalCount}</span> : null}
          </button>
          <button
            type="button"
            className={`chip dl-label-pill${activeLabel === '__uncategorized__' ? ' active' : ''}`}
            aria-pressed={activeLabel === '__uncategorized__'}
            onClick={() => filter('label', activeLabel === '__uncategorized__' ? '' : '__uncategorized__')}
          >
            <span>{t('未分类')}</span>
            {labelsState.data ? (
              <span className="dl-label-pill-count tabular-num">{labelsState.data.uncategorizedCount}</span>
            ) : null}
          </button>
          {(labelsState.data?.labels ?? []).map((lbl) => (
            <button
              key={lbl.name}
              type="button"
              className={`chip dl-label-pill${activeLabel === lbl.name ? ' active' : ''}`}
              aria-pressed={activeLabel === lbl.name}
              onClick={() => filter('label', activeLabel === lbl.name ? '' : lbl.name)}
            >
              {lbl.isDefault ? (
                <svg className="inline-ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z" />
                </svg>
              ) : null}
              <span>{lbl.name}</span>
              <span className="dl-label-pill-count tabular-num">{lbl.count}</span>
            </button>
          ))}
        </div>
        <div className="dl-label-strip-actions">
          {(labelsState.data?.labels?.length ?? 0) > 0 ? (
            <button
              type="button"
              className={`dl-label-manage-trigger${labelPickerOpen ? ' active' : ''}`}
              aria-label={t('全部分类')}
              title={t('全部分类')}
              aria-haspopup="dialog"
              aria-expanded={labelPickerOpen}
              onClick={() => {
                setLabelPickerQuery('');
                setLabelPickerOpen(true);
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.2" />
                <rect x="14" y="3" width="7" height="7" rx="1.2" />
                <rect x="3" y="14" width="7" height="7" rx="1.2" />
                <rect x="14" y="14" width="7" height="7" rx="1.2" />
              </svg>
              <span className="dl-label-manage-text tabular-num">
                {t('全部分类')} ({labelsState.data?.labels?.length ?? 0})
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className="dl-label-manage-trigger"
            aria-label={t('管理下载分类')}
            title={t('管理下载分类')}
            onClick={() => setLabelManagerOpen(true)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h10" />
              <circle cx="18" cy="18" r="2.2" />
            </svg>
            <span className="dl-label-manage-text">{t('管理分类')}</span>
          </button>
        </div>
      </div>

      <GameDownloadList active={active} />

      <div className="dl-toolbar-row">
        <input
          type="search"
          className="dl-toolbar-search"
          aria-label={t('搜索标题、标签、作者')}
          placeholder={t('搜索标题、标签、作者')}
          value={query}
          onChange={(event) => filter('q', event.target.value)}
        />
        <button
          type="button"
          className={`chip ${activeDlFilterCount > 0 || sortBy !== 'downloaded' || sortOrder !== 'desc' ? 'active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen(true)}
        >
          <span>{t('筛选与排序')}</span>
          {activeDlFilterCount > 0 ? (
            <span className="filter-count-dot" aria-hidden="true">{activeDlFilterCount}</span>
          ) : null}
        </button>
        <div className="view-toggle-group" role="group" aria-label={t('下载视图')}>
          <button
            type="button"
            className={`view-toggle-btn ${!grid ? 'active' : ''}`}
            disabled={!prefs.ready}
            aria-pressed={!grid}
            aria-label={t('列表')}
            title={t('列表')}
            onClick={() => void prefs.save({ downloadDisplay: 'list' })}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            className={`view-toggle-btn ${grid ? 'active' : ''}`}
            disabled={!prefs.ready}
            aria-pressed={grid}
            aria-label={t('网格')}
            title={t('网格')}
            onClick={() => void prefs.save({ downloadDisplay: 'grid' })}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
          </button>
        </div>
      </div>

      {/* Quiet queue control bar — only appears when tasks are actively running or paused/resumable */}
      {hasQueueControls ? (
        <div className="dl-queue-strip">
          <span className="muted tabular-num">
            {pausableCount > 0 ? `${t('下载中')} ${pausableCount}` : null}
            {pausableCount > 0 && resumableCount > 0 ? ' · ' : null}
            {resumableCount > 0 ? `${t('已暂停')} ${resumableCount}` : null}
          </span>
          <div className="dl-queue-strip-actions">
            {pausableCount > 0 ? (
              <button type="button" className="dl-text-btn" disabled={batchBusy} onClick={() => void batch('pause', items)}>
                {t('全部暂停')}
              </button>
            ) : null}
            {resumableCount > 0 ? (
              <button type="button" className="dl-text-btn" disabled={batchBusy} onClick={() => void batch('resume', items)}>
                {t('全部继续')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <AdaptiveSheet open={filterOpen} title={t('筛选与排序')} closeLabel={t('关闭')} onClose={() => setFilterOpen(false)}>
        <div className="library-sheet-body">
          <div className="dl-sort-section">
            <div className="dl-sort-head">
              <span className="dl-sort-label">{t('排序')}</span>
              <div className="dl-sort-order-toggle" role="group" aria-label={t('排序')}>
                <button
                  type="button"
                  className={`chip ${sortOrder === 'desc' ? 'active' : ''}`}
                  aria-pressed={sortOrder === 'desc'}
                  onClick={() => updateSort(sortBy, 'desc')}
                >
                  {t('降序')}
                </button>
                <button
                  type="button"
                  className={`chip ${sortOrder === 'asc' ? 'active' : ''}`}
                  aria-pressed={sortOrder === 'asc'}
                  onClick={() => updateSort(sortBy, 'asc')}
                >
                  {t('升序')}
                </button>
              </div>
            </div>
            <div className="dl-sort-options" role="radiogroup" aria-label={t('排序')}>
              {(
                [
                  ['downloaded', t('下载时间')],
                  ['uploaded', t('原上传时间')],
                  ['title', t('书库名')],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={sortBy === value}
                  className={`chip ${sortBy === value ? 'active' : ''}`}
                  onClick={() => updateSort(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="history-primary-filters">
            <label>
              {t('媒体类型')}
              <select aria-label={t('媒体类型')} value={kind} onChange={(event) => filter('kind', event.target.value)}>
                <option value="">{t('全部')}</option>
                {Object.entries(mediaLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('状态')}
              <select aria-label={t('状态')} value={status} onChange={(event) => filter('status', event.target.value)}>
                <option value="">{t('全部')}</option>
                {Object.entries(statusNames).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('站点')}
              <select aria-label={t('站点')} value={source} onChange={(event) => filter('source', event.target.value)}>
                <option value="">{t('全部')}</option>
                {[...new Set(items.map((item) => item.source))].map((value) => (
                  <option key={value} value={value}>
                    {sourceLabel(value)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {activeDlFilterCount > 0 ? (
            <div className="action-row">
              <button
                type="button"
                className="chip"
                onClick={() => {
                  navigate('/downloads' + (query ? '?q=' + encodeURIComponent(query) : ''), true);
                  setFilterOpen(false);
                }}
              >
                {t('清除筛选')}
              </button>
            </div>
          ) : null}
          {ehMissingTagsCount > 0 ? (
            <EhViewerEnrichSection
              missingCount={ehMissingTagsCount}
              onEnriched={() => {
                setLabelRevision((v) => v + 1);
                retry();
              }}
            />
          ) : null}
        </div>
      </AdaptiveSheet>

      <AdaptiveSheet open={importOpen} title={t('导入本地内容')} closeLabel={t('关闭')} onClose={() => setImportOpen(false)}>
        <div className="ext-import-sheet">
          <SegmentedTabs
            ariaLabel={t('导入类型')}
            value={importTab}
            onChange={(next) => setImportTab(next as 'directory' | 'novel' | 'cbz')}
            items={[
              { value: 'directory', label: t('Tachiyomi / EhViewer') },
              { value: 'novel', label: t('TXT / EPUB') },
              { value: 'cbz', label: t('CBZ 漫画') },
            ]}
          />
          {importTab === 'directory' ? (
            <ExternalDirectoryImportPanel
              ehMissingTagsCount={ehMissingTagsCount}
              onDone={() => {
                setLabelRevision((v) => v + 1);
                retry();
              }}
            />
          ) : importTab === 'novel' ? (
            <NovelImportPanel
              defaultFavorite={false}
              navigate={navigate}
              onImported={() => {
                setLabelRevision((v) => v + 1);
                retry();
              }}
            />
          ) : (
            <ImportComic
              onImported={() => {
                setLabelRevision((v) => v + 1);
                retry();
              }}
            />
          )}
        </div>
      </AdaptiveSheet>

      <AdaptiveSheet
        open={labelPickerOpen}
        title={t('下载分类')}
        closeLabel={t('关闭')}
        onClose={() => setLabelPickerOpen(false)}
      >
        {(() => {
          const allLabels = labelsState.data?.labels ?? [];
          const q = labelPickerQuery.trim().toLocaleLowerCase();
          const filteredLabels = q
            ? allLabels.filter((lbl) => lbl.name.toLocaleLowerCase().includes(q))
            : allLabels;
          const pickLabel = (value: string) => {
            filter('label', value);
            setLabelPickerOpen(false);
          };
          return (
            <div className="dl-label-picker-body">
              {allLabels.length >= 6 ? (
                <input
                  type="search"
                  className="dl-label-picker-search"
                  aria-label={t('筛选分类')}
                  placeholder={t('筛选分类')}
                  value={labelPickerQuery}
                  onChange={(event) => setLabelPickerQuery(event.target.value)}
                />
              ) : null}
              <div className="dl-label-picker-grid" role="listbox" aria-label={t('下载分类')}>
                {!q ? (
                  <>
                    <button
                      type="button"
                      role="option"
                      aria-selected={!activeLabel}
                      className={`dl-label-picker-item${!activeLabel ? ' active' : ''}`}
                      onClick={() => pickLabel('')}
                    >
                      <span className="dl-label-picker-name">{t('全部')}</span>
                      {labelsState.data ? (
                        <span className="dl-label-picker-count tabular-num">{labelsState.data.totalCount}</span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      role="option"
                      aria-selected={activeLabel === '__uncategorized__'}
                      className={`dl-label-picker-item${activeLabel === '__uncategorized__' ? ' active' : ''}`}
                      onClick={() => pickLabel('__uncategorized__')}
                    >
                      <span className="dl-label-picker-name">{t('未分类')}</span>
                      {labelsState.data ? (
                        <span className="dl-label-picker-count tabular-num">{labelsState.data.uncategorizedCount}</span>
                      ) : null}
                    </button>
                  </>
                ) : null}
                {filteredLabels.map((lbl) => (
                  <button
                    key={lbl.name}
                    type="button"
                    role="option"
                    aria-selected={activeLabel === lbl.name}
                    className={`dl-label-picker-item${activeLabel === lbl.name ? ' active' : ''}`}
                    onClick={() => pickLabel(lbl.name)}
                  >
                    <span className="dl-label-picker-name">
                      {lbl.isDefault ? (
                        <svg className="inline-ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z" />
                        </svg>
                      ) : null}
                      <span>{lbl.name}</span>
                    </span>
                    <span className="dl-label-picker-count tabular-num">{lbl.count}</span>
                  </button>
                ))}
              </div>
              {q && !filteredLabels.length ? (
                <p className="muted dl-label-picker-empty">{t('未找到匹配的分类')}</p>
              ) : null}
              <div className="dl-label-picker-footer">
                <button
                  type="button"
                  className="chip"
                  onClick={() => {
                    setLabelPickerOpen(false);
                    setLabelManagerOpen(true);
                  }}
                >
                  {t('管理下载分类')}
                </button>
              </div>
            </div>
          );
        })()}
      </AdaptiveSheet>

      <AdaptiveSheet
        open={labelManagerOpen}
        title={t('管理下载分类')}
        closeLabel={t('关闭')}
        onClose={() => setLabelManagerOpen(false)}
      >
        <DownloadLabelManager
          summary={labelsState.data}
          onChanged={() => {
            setLabelRevision((v) => v + 1);
            retry();
          }}
        />
      </AdaptiveSheet>

      <AdaptiveSheet
        open={Boolean(moveLabelTarget)}
        title={t('移动下载分类')}
        closeLabel={t('关闭')}
        onClose={() => setMoveLabelTarget(undefined)}
      >
        {moveLabelTarget ? (
          <MoveDownloadLabelPanel
            works={moveLabelTarget.works}
            currentLabel={moveLabelTarget.currentLabel}
            summary={labelsState.data}
            onDone={() => {
              setMoveLabelTarget(undefined);
              exitSelection();
              setLabelRevision((v) => v + 1);
              retry();
            }}
          />
        ) : null}
      </AdaptiveSheet>

      {/* Unified More Actions Sheet for single task or multi-chapter work */}
      <AdaptiveSheet
        open={Boolean(actionMenu)}
        title={
          actionMenu
            ? actionMenu.kind === 'single'
              ? actionMenu.task.workTitle || actionMenu.task.chapterTitle || actionMenu.task.workId
              : actionMenu.head.workTitle || actionMenu.head.workId
            : t('更多操作')
        }
        closeLabel={t('关闭')}
        onClose={() => setActionMenu(undefined)}
      >
        {actionMenu?.kind === 'single' ? (() => {
          const item = actionMenu.task;
          const baseLabel = (item.workTitle || item.chapterTitle || item.workId).trim();
          const cbzUrl = api.downloadExportUrl(item.taskId, 'cbz');
          const pdfUrl = api.downloadExportUrl(item.taskId, 'pdf');
          const rawUrl = api.downloadExportUrl(item.taskId, 'raw');
          const sourceHref = '/source/' + encodeURIComponent(item.source);
          const originHref = resolveOriginWorkHref(item);
          return (
            <div className="sub-sheet-actions">
              <a
                className="sub-action-item"
                href={originHref}
                onClick={(event) => {
                  setActionMenu(undefined);
                  navigateClick(event, navigate, originHref);
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </svg>
                <span>{t('作品详情')}</span>
              </a>
              <button
                type="button"
                className="sub-action-item"
                onClick={() => {
                  setActionMenu(undefined);
                  setMoveLabelTarget({
                    works: [{ source: item.source, workId: item.workId, title: item.workTitle }],
                    currentLabel: item.downloadLabel,
                  });
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                <span>{t('移动下载分类')}</span>
              </button>

              {item.status === 'completed' && item.mediaKind === 'comic' ? (
                <>
                  <a
                    className="sub-action-item"
                    download
                    href={cbzUrl}
                    onClick={(event) => {
                      handleAndroidExport(event, cbzUrl, baseLabel + '.cbz', 'application/vnd.comicbook+zip');
                      setActionMenu(undefined);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                    </svg>
                    <span>{t('导出CBZ')}</span>
                  </a>
                  <a
                    className="sub-action-item"
                    download
                    href={pdfUrl}
                    onClick={(event) => {
                      handleAndroidExport(event, pdfUrl, baseLabel + '.pdf', 'application/pdf');
                      setActionMenu(undefined);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M14 3v5a1 1 0 0 0 1 1h5M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
                    </svg>
                    <span>{t('导出PDF')}</span>
                  </a>
                </>
              ) : null}

              {item.status === 'completed' && item.mediaKind !== 'comic' ? (
                <a
                  className="sub-action-item"
                  download
                  href={rawUrl}
                  onClick={(event) => {
                    handleAndroidExport(event, rawUrl, baseLabel, '');
                    setActionMenu(undefined);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                  </svg>
                  <span>{t('保存文件')}</span>
                </a>
              ) : null}

              {item.status === 'completed' && item.mediaKind === 'video' && canShareVideo ? (
                <button
                  type="button"
                  className="sub-action-item"
                  onClick={() => {
                    setActionMenu(undefined);
                    setShareTask(item);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13" />
                  </svg>
                  <span>{t('分享')}</span>
                </button>
              ) : null}

              {item.mediaKind === 'video' && !item.recording && ['paused', 'failed'].includes(item.status) ? (
                <button
                  type="button"
                  className="sub-action-item"
                  onClick={() => {
                    setActionMenu(undefined);
                    setLineTask(item);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4" />
                  </svg>
                  <span>{t('线路与清晰度')}</span>
                </button>
              ) : null}

              {item.status === 'failed' && needsSiteAuth(item.failureCode) ? (
                <a
                  className="sub-action-item"
                  href={sourceHref}
                  onClick={(e) => {
                    setActionMenu(undefined);
                    navigateClick(e, navigate, sourceHref);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3" />
                  </svg>
                  <span>{t('前往站点登录或验证')}</span>
                </a>
              ) : null}

              <button
                type="button"
                className="sub-action-item is-danger"
                disabled={busy === item.taskId}
                onClick={() => {
                  setActionMenu(undefined);
                  void run(item, 'delete');
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h16M9.5 4h5M9 11v6M15 11v6M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12" />
                </svg>
                <span>{t('删除')}</span>
              </button>
            </div>
          );
        })() : actionMenu?.kind === 'group' ? (() => {
          const { head, tasks } = actionMenu;
          const completedCount = tasks.filter((row) => row.status === 'completed').length;
          const activeList = tasks.filter((row) => eligible(row, 'pause'));
          const resumableList = tasks.filter((row) => eligible(row, 'resume'));
          const originHref = resolveOriginWorkHref(head);
          return (
            <div className="sub-sheet-actions">
              <a
                className="sub-action-item"
                href={originHref}
                onClick={(event) => {
                  setActionMenu(undefined);
                  navigateClick(event, navigate, originHref);
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </svg>
                <span>{t('作品详情')}</span>
              </a>
              <button
                type="button"
                className="sub-action-item"
                onClick={() => {
                  setActionMenu(undefined);
                  setMoveLabelTarget({
                    works: [{ source: head.source, workId: head.workId, title: head.workTitle }],
                    currentLabel: head.downloadLabel,
                  });
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                <span>{t('移动下载分类')}</span>
              </button>

              {completedCount > 0 && head.mediaKind === 'comic' ? (
                <>
                  <a
                    className="sub-action-item"
                    href={exportUrl(head.source, head.workId, 'cbz')}
                    onClick={(event) => {
                      handleAndroidExport(
                        event,
                        event.currentTarget.href,
                        (head.workTitle || head.workId) + '.cbz',
                        'application/vnd.comicbook+zip',
                      );
                      setActionMenu(undefined);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                    </svg>
                    <span>{t('整部CBZ')}</span>
                  </a>
                  <button
                    type="button"
                    className="sub-action-item"
                    onClick={() => {
                      const href = exportUrl(head.source, head.workId, 'pdf');
                      setActionMenu(undefined);
                      setPdfExport(href);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M14 3v5a1 1 0 0 0 1 1h5M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
                    </svg>
                    <span>{t('整部PDF')}</span>
                  </button>
                </>
              ) : null}

              {activeList.length > 0 ? (
                <button
                  type="button"
                  className="sub-action-item"
                  disabled={batchBusy}
                  onClick={() => {
                    setActionMenu(undefined);
                    void batch('pause', activeList);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="6" y="4" width="4" height="16" rx="1" />
                    <rect x="14" y="4" width="4" height="16" rx="1" />
                  </svg>
                  <span>{t('全部暂停')}</span>
                </button>
              ) : null}

              {resumableList.length > 0 ? (
                <button
                  type="button"
                  className="sub-action-item"
                  disabled={batchBusy}
                  onClick={() => {
                    setActionMenu(undefined);
                    void batch('resume', resumableList);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m7 4 13 8-13 8z" />
                  </svg>
                  <span>{t('全部继续')}</span>
                </button>
              ) : null}

              <button
                type="button"
                className="sub-action-item is-danger"
                disabled={batchBusy}
                onClick={() => {
                  setActionMenu(undefined);
                  void batch('delete', tasks);
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h16M9.5 4h5M9 11v6M15 11v6M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12" />
                </svg>
                <span>{t('删除')}</span>
              </button>
            </div>
          );
        })() : null}
      </AdaptiveSheet>

      {exportRetry && (
        <StatusMessage tone="danger" title={t('下载操作失败')}>
          {items.find((item) => item.source === exportSource && item.workId === exportWork)?.workTitle ?? exportWork}
          {' · '}{exportFormat?.toUpperCase()}{' '}
          <a className="chip" href={exportRetry} onClick={(event) => {
            const clean = new URL(window.location.href);
            for (const key of ['exportSource', 'exportWork', 'exportFormat']) clean.searchParams.delete(key);
            navigate(clean.pathname + clean.search);
            if (isAndroidTauri() && downloadAndroidFile(exportRetry)) {
              event.preventDefault();
            }
          }}>{t('重试下载')}</a>
        </StatusMessage>
      )}
      {error ? (
        <StatusMessage tone="danger" title={t('下载操作失败')}>
          {error}
        </StatusMessage>
      ) : null}
      {state.error && items.length ? (
        <StatusMessage tone="warning" title={t('下载列表刷新失败')}>
          {t('当前保留上次读取的进度。')}
          {errorMessage(state.error)}
        </StatusMessage>
      ) : null}

      <StateView
        loading={state.loading && !items.length}
        skeleton="list"
        error={items.length ? undefined : state.error}
        empty={!state.loading && !state.error && !visible.length}
      >
        {prefs.error && <StatusMessage title={t('更新失败')}>{prefs.error}</StatusMessage>}
        {visible.filter(task => task.damaged).map(task => (
          <section key={task.taskId} data-damaged-download className="download-work-card">
            <h2>{t('下载记录恢复失败')}</h2>
            <p>{task.workTitle} · {task.chapterTitle}</p>
            <p>{t('原始记录和本地文件已保留，可以重试或仅移除记录。')}</p>
            <div className="action-row">
              <button className="chip" disabled={state.refreshing} onClick={retry}>{t('重试')}</button>
              <button className="chip danger-action" disabled={busy === task.taskId}
                onClick={() => void removeDamaged(task)}>{t('移除记录')}</button>
            </div>
          </section>
        ))}

        <div className={grid ? 'downloads-grid' : 'downloads-list'}>
          {sortedGroupedEntries.map(([key, group]) => {
            const head = group[0]!;
            const isSingle = group.length === 1;
            const rawWorkTitle = head.workTitle || head.workId;
            const displayWorkTitle = cleanDownloadTitle(rawWorkTitle);
            const groupUploadedAt = group.reduce<string | null>((best, row) => {
              const ms = parseTimestampMs(row.uploadedAt);
              if (ms === null) return best;
              const bestMs = parseTimestampMs(best);
              return bestMs === null || ms > bestMs ? (row.uploadedAt ?? null) : best;
            }, null);
            const uploadedDateLabel = sortBy === 'uploaded' ? formatShortDate(groupUploadedAt) : '';
            const totalFiles = group.reduce((acc, row) => acc + Math.max(1, row.totalCount || 1), 0);
            const doneFiles = group.reduce(
              (acc, row) => acc + (row.status === 'completed' ? Math.max(1, row.totalCount || 1) : row.completedCount || 0),
              0,
            );
            const progressPct = Math.min(100, Math.round((doneFiles / Math.max(1, totalFiles)) * 100));
            const totalBytes = group.reduce((acc, row) => acc + (row.bytes || 0), 0);
            const activeSpeed = group.reduce((acc, row) => acc + (row.status === 'running' && row.speed ? row.speed : 0), 0);
            const completedChapters = group.filter((row) => row.status === 'completed').length;
            const isOpen = !isSingle && expandedWorks.includes(key);
            const workHref = resolveOriginWorkHref(head);
            const sourceHref = '/source/' + encodeURIComponent(head.source);

            const saved = group
              .filter((task) => task.status === 'completed' || task.completedCount > 0)
              .sort(
                (a, b) =>
                  (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? '') ||
                  (a.chapterSort ?? Infinity) - (b.chapterSort ?? Infinity),
              )[0];
            const readerHref =
              saved && '/offline/' + encodeURIComponent(saved.taskId) + (saved.status === 'completed' ? '' : '?incomplete=1');
            const primaryHref = readerHref || workHref;
            const coverHref = primaryHref;
            const titleHref = primaryHref;

            const renderQuickAction = (item: DownloadTask) => {
              const id = item.taskId;
              const canOpenPartial = item.completedCount > 0 && item.status !== 'completed';
              const offlineHref = '/offline/' + encodeURIComponent(id) + (canOpenPartial ? '?incomplete=1' : '');

              // Completed items open directly via full-row click; no repetitive dark CTA button needed.
              if (item.status === 'completed') {
                return null;
              }
              if (item.status === 'failed' && item.recoverable !== false) {
                return (
                  <button
                    type="button"
                    className="chip download-primary-chip"
                    disabled={busy === id}
                    onClick={() => void run(item, 'retry')}
                  >
                    {t('重试')}
                  </button>
                );
              }
              if (item.status === 'paused') {
                return (
                  <button
                    type="button"
                    className="chip download-primary-chip"
                    disabled={busy === id}
                    onClick={() => void run(item, 'resume')}
                  >
                    {t('恢复')}
                  </button>
                );
              }
              if (canOpenPartial) {
                return (
                  <>
                    <a
                      className="chip download-primary-chip"
                      href={offlineHref}
                      onClick={(e) => navigateClick(e, navigate, offlineHref)}
                    >
                      {t('边下边读')}
                    </a>
                    {eligible(item, 'pause') ? (
                      <button type="button" className="chip" disabled={busy === id} onClick={() => void run(item, 'pause')}>
                        {t('暂停')}
                      </button>
                    ) : null}
                  </>
                );
              }
              if (eligible(item, 'pause')) {
                return (
                  <button type="button" className="chip" disabled={busy === id} onClick={() => void run(item, 'pause')}>
                    {t('暂停')}
                  </button>
                );
              }
              return null;
            };

            if (isSingle) {
              const single = head;
              const singleTotal = single.totalCount ?? 0;
              const showMeter = single.status !== 'completed' && single.status !== 'failed' && singleTotal > 0;
              const showStatusPill = single.status !== 'completed';
              const isSelected = selectedSet.has(single.taskId);
              const hasStopRecording = Boolean(
                single.recording &&
                  (['queued', 'running', 'paused'].includes(single.status) || (single.status === 'failed' && single.bytes > 0)),
              );
              const quickAction = renderQuickAction(single);
              const needsAuthAction = single.status === 'failed' && needsSiteAuth(single.failureCode);
              const hasSecondaryActions = !selecting && (hasStopRecording || Boolean(quickAction) || needsAuthAction);
              const rowOpenHref = readerHref || undefined;
              return (
                <section
                  className={`download-work-card download-work-card-single${selecting ? ' is-selectable' : rowOpenHref ? ' is-clickable' : ''}${isSelected ? ' is-selected' : ''}`}
                  key={key}
                  {...longPressHandlers([single.taskId], rowOpenHref)}
                >
                  <div className={`download-work-header download-work-header-single${selecting ? ' has-check' : ''}`}>
                    {selecting ? (
                      <label className="download-check-target">
                        <input
                          type="checkbox"
                          aria-label={t('选择下载任务') + ' ' + displayWorkTitle}
                          checked={isSelected}
                          disabled={batchBusy}
                          onChange={() => toggleTaskIds([single.taskId])}
                        />
                      </label>
                    ) : null}

                    <div className="download-work-thumb">
                      {head.coverAuthorization ? (
                        <CoverImage authorization={head.coverAuthorization} alt="" scope="cards" />
                      ) : (
                        <span className="download-work-thumb-fallback">{progressPct}%</span>
                      )}
                      <a
                        className="download-cover-target"
                        href={coverHref}
                        aria-label={(readerHref ? t('离线打开') : t('作品详情')) + ' · ' + displayWorkTitle}
                        onClick={(e) => {
                          if (selecting) {
                            e.preventDefault();
                            return;
                          }
                          navigateClick(e, navigate, coverHref);
                        }}
                      />
                    </div>

                    <div className="download-work-info">
                      <div className="download-work-title-row">
                        <h2 className="download-work-title" title={rawWorkTitle}>
                          <a
                            href={titleHref}
                            onClick={(e) => {
                              if (selecting) {
                                e.preventDefault();
                                return;
                              }
                              navigateClick(e, navigate, titleHref);
                            }}
                          >
                            {displayWorkTitle}
                          </a>
                        </h2>
                        {showStatusPill ? (
                          <span className={`download-status-pill ${statusTone(single.status)}`}>
                            {statusNames[single.status] ?? single.status}
                          </span>
                        ) : null}
                      </div>

                      <p className="chapter-state download-work-meta tabular-num">
                        <span>{sourceLabel(head.source)}</span>
                        {uploadedDateLabel ? <span>· {uploadedDateLabel}</span> : null}
                        {totalBytes > 0 ? <span>· {size(totalBytes)}</span> : null}
                        {single.status !== 'completed' && singleTotal > 0 ? (
                          <span>· {single.completedCount ?? 0}/{singleTotal}</span>
                        ) : null}
                        {activeSpeed > 0 ? <span>· {size(activeSpeed)}/s</span> : null}
                        {head.downloadLabel ? <span className="download-label-tag">{head.downloadLabel}</span> : null}
                      </p>

                      {(() => {
                        const matchedTags = getMatchedTags(single);
                        return matchedTags.length > 0 ? (
                          <div className="dl-matched-tags" aria-label={t('命中标签')}>
                            {matchedTags.map((mt) => (
                              <span key={mt.raw} className="dl-matched-tag" title={mt.raw}>
                                #{mt.display}
                              </span>
                            ))}
                          </div>
                        ) : null;
                      })()}

                      {showMeter ? (
                        <div className="download-inline-meter" aria-label={t('下载进度')}>
                          <span className="download-inline-meter-track">
                            <span style={{ width: `${progressPct}%` }} />
                          </span>
                          <span className="download-inline-meter-pct">{progressPct}%</span>
                        </div>
                      ) : null}

                      {hasSecondaryActions ? (
                        <div className="dl-card-actions">
                          <StopRecording task={single} />
                          {quickAction}
                          {needsAuthAction ? (
                            <a
                              className="chip"
                              href={sourceHref}
                              onClick={(e) => navigateClick(e, navigate, sourceHref)}
                            >
                              {t('前往站点登录或验证')}
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {!selecting ? (
                      <button
                        type="button"
                        className="dl-icon-btn dl-card-more-btn"
                        aria-label={t('更多操作')}
                        title={t('更多操作')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setActionMenu({ kind: 'single', task: single });
                        }}
                      >
                        {moreIcon}
                      </button>
                    ) : null}
                  </div>

                  {single.status === 'failed' && single.failureCode ? (
                    <p className="download-error-banner" role="status">
                      {requestErrorMessage(single.failureCode)}
                    </p>
                  ) : null}
                </section>
              );
            }

            const sortedGroup = [...group].sort((a, b) => {
              const sa = a.chapterSort ?? Number.POSITIVE_INFINITY;
              const sb = b.chapterSort ?? Number.POSITIVE_INFINITY;
              if (sa !== sb) return sa - sb;
              return (a.chapterTitle ?? a.chapterId ?? '').localeCompare(b.chapterTitle ?? b.chapterId ?? '', undefined, {
                numeric: true,
                sensitivity: 'base',
              });
            });
            const groupIds = sortedGroup.map((row) => row.taskId);
            const selectedInGroup = groupIds.filter((id) => selectedSet.has(id)).length;
            const groupAllSelected = selectedInGroup === groupIds.length;
            const groupSomeSelected = selectedInGroup > 0 && !groupAllSelected;
            const activeChapters = sortedGroup.filter((row) => row.status === 'running' || row.status === 'queued');
            const failedChapters = sortedGroup.filter((row) => row.status === 'failed');
            const pausedChapters = sortedGroup.filter((row) => row.status === 'paused');
            const resumableFailed = failedChapters.filter((row) => row.recoverable !== false);
            const groupAllDone = completedChapters === sortedGroup.length;
            const groupSummaryTone =
              activeChapters.length > 0
                ? 'is-active'
                : failedChapters.length > 0
                  ? 'is-failed'
                  : 'is-muted';
            const groupSummaryLabel =
              activeChapters.length > 0
                ? `${t('下载中')} ${activeChapters.length}`
                : failedChapters.length > 0
                  ? `${t('下载失败')} ${failedChapters.length}`
                  : pausedChapters.length > 0
                    ? `${t('已暂停')} ${pausedChapters.length}`
                    : `${completedChapters}/${sortedGroup.length}`;
            const chapterFilterMode = workChapterFilter[key] ?? 'all';
            const chapterReversed = workSortReverse[key] === true;
            const distinctBuckets =
              Number(activeChapters.length > 0) +
              Number(failedChapters.length > 0) +
              Number(pausedChapters.length > 0) +
              Number(completedChapters > 0);
            const filteredChapters = sortedGroup.filter((row) => {
              if (chapterFilterMode === 'active') return row.status === 'running' || row.status === 'queued' || row.status === 'paused';
              if (chapterFilterMode === 'failed') return row.status === 'failed';
              if (chapterFilterMode === 'completed') return row.status === 'completed';
              return true;
            });
            const orderedChapters = chapterReversed ? [...filteredChapters].reverse() : filteredChapters;
            const toggleExpand = () =>
              setExpandedWorks((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

            const groupOpenHref = readerHref || undefined;
            const expandLabel = `${isOpen ? t('收起章节') : t('展开章节')} (${sortedGroup.length})`;

            return (
              <section
                className={`download-work-card download-work-group${isOpen ? ' is-expanded' : ''}${selecting ? ' is-selectable' : groupOpenHref ? ' is-clickable' : ''}${groupAllSelected ? ' is-selected' : ''}`}
                key={key}
                {...longPressHandlers(groupIds, groupOpenHref)}
              >
                <div className={`download-work-header download-work-header-single has-expand${selecting ? ' has-check' : ''}`}>
                  {selecting ? (
                    <label className="download-check-target">
                      <input
                        type="checkbox"
                        aria-label={t('选择下载任务') + ' ' + displayWorkTitle}
                        checked={groupAllSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = groupSomeSelected;
                        }}
                        disabled={batchBusy}
                        onChange={() => toggleTaskIds(groupIds)}
                      />
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className={`dl-expand-btn${isOpen ? ' is-open' : ''}`}
                    aria-expanded={isOpen}
                    aria-label={expandLabel}
                    title={expandLabel}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleExpand();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </button>
                  <div className="download-work-thumb">
                    {head.coverAuthorization ? (
                      <CoverImage authorization={head.coverAuthorization} alt="" scope="cards" />
                    ) : (
                      <span className="download-work-thumb-fallback">{progressPct}%</span>
                    )}
                    <a
                      className="download-cover-target"
                      href={coverHref}
                      aria-label={(readerHref ? t('离线打开') : t('作品详情')) + ' · ' + displayWorkTitle}
                      onClick={(e) => {
                        if (selecting) {
                          e.preventDefault();
                          return;
                        }
                        navigateClick(e, navigate, coverHref);
                      }}
                    />
                  </div>

                  <div className="download-work-info">
                    <div className="download-work-title-row">
                      <h2 className="download-work-title" title={rawWorkTitle}>
                        <a
                          href={titleHref}
                          onClick={(e) => {
                            if (selecting) {
                              e.preventDefault();
                              return;
                            }
                            navigateClick(e, navigate, titleHref);
                          }}
                        >
                          {displayWorkTitle}
                        </a>
                      </h2>
                      {!groupAllDone ? (
                        <span className={`download-status-pill ${groupSummaryTone}`}>{groupSummaryLabel}</span>
                      ) : null}
                    </div>
                    <p className="chapter-state download-work-meta tabular-num">
                      <span>{sourceLabel(head.source)}</span>
                      {uploadedDateLabel ? <span>· {uploadedDateLabel}</span> : null}
                      <span>· {completedChapters}/{sortedGroup.length} {t('章节')}</span>
                      <span>· {size(totalBytes)}</span>
                      {activeSpeed > 0 ? <span>· {size(activeSpeed)}/s</span> : null}
                      {head.downloadLabel ? <span className="download-label-tag">{head.downloadLabel}</span> : null}
                    </p>
                    {(() => {
                      const matchedTags = getMatchedTags(head);
                      return matchedTags.length > 0 ? (
                        <div className="dl-matched-tags" aria-label={t('命中标签')}>
                          {matchedTags.map((mt) => (
                            <span key={mt.raw} className="dl-matched-tag" title={mt.raw}>
                              #{mt.display}
                            </span>
                          ))}
                        </div>
                      ) : null;
                    })()}
                    {progressPct < 100 ? (
                      <div className="download-inline-meter" aria-label={t('下载进度')}>
                        <span className="download-inline-meter-track">
                          <span style={{ width: `${progressPct}%` }} />
                        </span>
                        <span className="download-inline-meter-pct">{progressPct}%</span>
                      </div>
                    ) : null}
                    {!selecting && resumableFailed.length > 0 ? (
                      <div className="dl-card-actions">
                        <button
                          type="button"
                          className="chip"
                          disabled={batchBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void batch('resume', resumableFailed);
                          }}
                        >
                          {t('重试失败')} ({resumableFailed.length})
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {!selecting ? (
                    <button
                      type="button"
                      className="dl-icon-btn dl-card-more-btn"
                      aria-label={t('更多操作')}
                      title={t('更多操作')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActionMenu({ kind: 'group', head, tasks: sortedGroup });
                      }}
                    >
                      {moreIcon}
                    </button>
                  ) : null}
                </div>

                {isOpen ? (
                  <div className="download-chapter-tree" onClick={(event) => event.stopPropagation()}>
                    <div className="download-chapter-toolbar">
                      {distinctBuckets > 1 ? (
                        <div className="download-chapter-filter-pills" role="group" aria-label={t('状态')}>
                          {(
                            [
                              ['all', `${t('全部')} (${sortedGroup.length})`],
                              ...(activeChapters.length + pausedChapters.length > 0
                                ? ([['active', `${t('进行中')} (${activeChapters.length + pausedChapters.length})`]] as const)
                                : []),
                              ...(failedChapters.length > 0
                                ? ([['failed', `${t('下载失败')} (${failedChapters.length})`]] as const)
                                : []),
                              ...(completedChapters > 0
                                ? ([['completed', `${t('已完成')} (${completedChapters})`]] as const)
                                : []),
                            ] as ReadonlyArray<readonly ['all' | 'active' | 'failed' | 'completed', string]>
                          ).map(([modeKey, label]) => (
                            <button
                              key={modeKey}
                              type="button"
                              className={`download-sub-pill${chapterFilterMode === modeKey ? ' active' : ''}`}
                              aria-pressed={chapterFilterMode === modeKey}
                              onClick={() => setWorkChapterFilter((prev) => ({ ...prev, [key]: modeKey }))}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="download-chapter-tree-label tabular-num">
                          {t('章节')} · {completedChapters}/{sortedGroup.length}
                        </span>
                      )}
                      <button
                        type="button"
                        className="download-sub-pill"
                        onClick={() => setWorkSortReverse((prev) => ({ ...prev, [key]: !prev[key] }))}
                      >
                        {chapterReversed ? t('倒序') : t('正序')}
                      </button>
                    </div>

                    <ol className="download-chapter-rows" aria-busy={state.loading}>
                      {orderedChapters.map((item) => {
                        const id = item.taskId;
                        const total = item.totalCount ?? 0;
                        const pct = total > 0 ? Math.min(100, Math.round(((item.completedCount ?? 0) / total) * 100)) : 0;
                        const canOpenPartial = item.completedCount > 0 && item.status !== 'completed';
                        const canOpen = item.status === 'completed' || canOpenPartial;
                        const offlineHref =
                          '/offline/' + encodeURIComponent(id) + (canOpenPartial ? '?incomplete=1' : '');
                        const rawRowTitle = (item.chapterTitle ?? item.chapterId ?? '').trim();
                        const rowLabel = rawRowTitle || t('离线内容');
                        const itemSelected = selectedSet.has(id);
                        const tone = statusTone(item.status);
                        return (
                          <li
                            key={id}
                            className={`download-chapter-row${selecting ? ' is-selectable' : canOpen ? ' is-clickable' : ''}${itemSelected ? ' is-selected' : ''}`}
                            onClick={(event) => {
                              const target = event.target as HTMLElement | null;
                              if (selecting) {
                                if (target?.closest('input[type="checkbox"]')) return;
                                event.stopPropagation();
                                event.preventDefault();
                                toggleTaskIds([id]);
                                return;
                              }
                              if (!canOpen) return;
                              if (target?.closest('a, button, input, label')) return;
                              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                              event.stopPropagation();
                              navigate(offlineHref);
                            }}
                          >
                            <div className="download-chapter-row-main">
                              {selecting ? (
                                <label className="download-check-target">
                                  <input
                                    type="checkbox"
                                    aria-label={t('选择下载任务') + ' ' + (item.chapterTitle ?? item.chapterId)}
                                    checked={itemSelected}
                                    disabled={batchBusy}
                                    onChange={() => toggleTaskIds([id])}
                                  />
                                </label>
                              ) : (
                                <span className={`download-chapter-dot ${tone}`} aria-hidden="true" />
                              )}
                              <div className="download-chapter-copy">
                                {canOpen ? (
                                  <a
                                    className="download-chapter-link"
                                    href={offlineHref}
                                    onClick={(event) => {
                                      if (selecting) {
                                        event.preventDefault();
                                        return;
                                      }
                                      navigateClick(event, navigate, offlineHref);
                                    }}
                                  >
                                    {rowLabel}
                                  </a>
                                ) : (
                                  <span className="download-chapter-title">{rowLabel}</span>
                                )}
                                <div className="download-chapter-meta">
                                  {item.status !== 'completed' ? (
                                    <>
                                      <span>{statusNames[item.status] ?? item.status}</span>
                                      <span>·</span>
                                    </>
                                  ) : null}
                                  <span>{size(item.bytes)}</span>
                                  {total > 0 && item.status !== 'completed' ? (
                                    <>
                                      <span>·</span>
                                      <span>
                                        {item.completedCount ?? 0}/{total}
                                      </span>
                                    </>
                                  ) : null}
                                  {item.status === 'running' && item.speed !== null && item.speed > 0 ? (
                                    <>
                                      <span>·</span>
                                      <span>{size(item.speed)}/s</span>
                                    </>
                                  ) : null}
                                </div>
                              </div>

                              {!selecting ? (
                                <div className="dl-chapter-row-trailing">
                                  <StopRecording task={item} />
                                  {item.status === 'failed' && item.recoverable !== false ? (
                                    <button
                                      type="button"
                                      className="dl-text-btn"
                                      disabled={busy === id}
                                      onClick={() => void run(item, 'retry')}
                                    >
                                      {t('重试')}
                                    </button>
                                  ) : item.status === 'paused' ? (
                                    <button
                                      type="button"
                                      className="dl-text-btn"
                                      disabled={busy === id}
                                      onClick={() => void run(item, 'resume')}
                                    >
                                      {t('恢复')}
                                    </button>
                                  ) : eligible(item, 'pause') ? (
                                    <button
                                      type="button"
                                      className="dl-text-btn"
                                      disabled={busy === id}
                                      onClick={() => void run(item, 'pause')}
                                    >
                                      {t('暂停')}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="dl-icon-btn"
                                    aria-label={t('更多操作')}
                                    title={t('更多操作')}
                                    onClick={() => setActionMenu({ kind: 'single', task: item })}
                                  >
                                    {moreIcon}
                                  </button>
                                </div>
                              ) : null}
                            </div>

                            {item.status !== 'completed' && item.status !== 'failed' && total > 0 ? (
                              <div className="download-inline-meter download-chapter-meter" aria-label={t('下载进度')}>
                                <span className="download-inline-meter-track">
                                  <span style={{ width: `${pct}%` }} />
                                </span>
                                <span className="download-inline-meter-pct">{pct}%</span>
                              </div>
                            ) : null}

                            {item.failureCode ? (
                              <p className="download-error-banner download-chapter-error" role="status">
                                {requestErrorMessage(item.failureCode)}
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      </StateView>

      {batchProgress ? (
        <div className="download-floating-bar download-floating-progress" role="status" aria-live="polite">
          <span className="download-floating-progress-copy tabular-num">
            {batchProgress.action === 'delete'
              ? t('正在删除 {done} / {total}…', { done: batchProgress.done, total: batchProgress.total })
              : t('正在处理 {done} / {total}…', { done: batchProgress.done, total: batchProgress.total })}
          </span>
          <span className="download-floating-progress-track" aria-hidden="true">
            <span
              style={{
                width: `${Math.min(100, Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100))}%`,
              }}
            />
          </span>
        </div>
      ) : selecting ? (
        <div className="download-floating-bar" role="toolbar" aria-label={t('批量选择')}>
          <span className="download-floating-count tabular-num">
            {t('已选 {value0}', { value0: selected.length })}
          </span>
          <button
            type="button"
            className="chip"
            disabled={batchBusy || !selectableVisible.length || selected.length === selectableVisible.length}
            onClick={() => setSelectedTasks(selectableVisible.map((task) => task.taskId))}
          >
            {t('选中全部')}
          </button>
          <button
            type="button"
            className="chip"
            disabled={batchBusy || !selected.length}
            onClick={() => setSelectedTasks([])}
          >
            {t('取消全部')}
          </button>
          <button
            type="button"
            className="chip download-primary-chip"
            disabled={batchBusy || !selected.length}
            onClick={() => {
              const uniqueWorks = [
                ...new Map(
                  selected.map((task) => [
                    `${task.source}\0${task.workId}`,
                    { source: task.source, workId: task.workId, title: task.workTitle },
                  ]),
                ).values(),
              ];
              setMoveLabelTarget({ works: uniqueWorks });
            }}
          >
            {t('移动下载分类')}
          </button>
          {selected.some((task) => eligible(task, 'pause')) ? (
            <button type="button" className="chip" disabled={batchBusy} onClick={() => void batch('pause')}>
              {t('暂停')}
            </button>
          ) : null}
          {selected.some((task) => eligible(task, 'resume')) ? (
            <button type="button" className="chip" disabled={batchBusy} onClick={() => void batch('resume')}>
              {t('恢复')}
            </button>
          ) : null}
          <button
            type="button"
            className="chip danger-action"
            disabled={batchBusy || !selected.length}
            onClick={() => void batch('delete')}
          >
            {t('删除')}
          </button>
          <button type="button" className="chip" disabled={batchBusy} onClick={exitSelection}>
            {t('取消选择')}
          </button>
        </div>
      ) : null}
    </>
  );
}
