import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AdaptiveSheet, EmptyState, SegmentedTabs, StatusMessage, confirmAction } from '@hentai-park/design-system';
import { workIdentityKey } from '@hentai-park/domain-model';
import { allPages, api, historyScopeKey, request, type ApiWork, type LibraryEntry } from '../api.js';
import { CategoryCatalog, SourceNames, identityMatches, navigateClick } from '../app/app-context.js';
import { categoryLabels, domainOrder } from '../browse-ui.js';
import { CategoryEditor } from '../collection-controls.js';
import { CoverImage } from '../cover-image.js';
import { AuthorShelf } from '../author-playlists.js';
import { LibraryManagement } from '../data-controls.js';
import { NovelImportPanel } from '../external-import-controls.js';
import { RemoteFavoritesImportSheet } from '../remote-favorites.js';
import { t } from '../i18n.js';
import { LibraryBatch } from '../library-batch.js';
import { LibraryMigration } from '../library-migration.js';
import { useBackDismissable, useSharedState } from '../native.js';
import { PageHeader, StateView, errorMessage, useAsync, useServerVersion } from '../page-ui.js';
import { PreferenceFields } from '../preference-fields.js';
import { usePreferences } from '../preferences.js';
import { WorkGrid } from '../shared/work-card.js';

export function LibraryPage({
  navigate,
  view,
  category,
}: {
  navigate: (to: string, replace?: boolean) => void;
  view: 'favorites' | 'history' | 'continue' | 'recent';
  category: string;
}) {
  const prefs = usePreferences();
  const p = prefs.settings;
  const shared = useSharedState();
  const categoryNames = useContext(CategoryCatalog).names;
  const sourceNames = useContext(SourceNames);
  const historyCategories = new URLSearchParams(window.location.search).get('categories') ?? undefined;
  const historyMode = view === 'history' || view === 'continue';
  const version = useServerVersion();
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState('');
  const activeCheck = useRef<AbortController | null>(null);
  useEffect(() => {
    setChecking(false);
    setCheckMessage('');
    return () => {
      activeCheck.current?.abort();
      activeCheck.current = null;
    };
  }, [category, view]);

  const state = useAsync(
    async (signal) => {
      const [library, history, works] = await Promise.all([
        allPages(api.library),
        allPages((params) => api.history({ ...params, categories: historyCategories })),
        request<{ items: ApiWork[] }>('/api/v1/library/works', { signal }),
      ]);
      return { library, history, works: works.items, failures: 0 };
    },
    [historyCategories],
    undefined,
    { refreshKey: version },
  );
  const updatesFeed = useAsync(
    (signal) => (view === 'recent' ? api.libraryUpdates({ limit: 100 }, signal) : Promise.resolve(undefined)),
    [view, version],
  );
  const sourceState = useAsync(() => allPages(api.sources), [version]);

  const checkUpdates = async () => {
    if (activeCheck.current) {
      activeCheck.current.abort();
      return;
    }
    const current = new AbortController();
    activeCheck.current = current;
    setChecking(true);
    setCheckMessage('');
    try {
      const result = await request<{ checked: number; updated: number; failed?: number }>('/api/v1/library/check-updates', {
        method: 'POST',
        body: JSON.stringify(category ? { category } : {}),
        signal: current.signal,
      });
      if (activeCheck.current !== current) return;
      setCheckMessage(`${t('检查完成')} · ${result.checked} / +${result.updated}`);
    } catch (reason) {
      if (activeCheck.current === current) setCheckMessage(current.signal.aborted ? t('已取消') : errorMessage(reason));
    } finally {
      if (activeCheck.current === current) {
        activeCheck.current = null;
        setChecking(false);
        window.dispatchEvent(new Event('hp:invalidate'));
      }
    }
  };

  const data = state.data;

  const params = new URLSearchParams(window.location.search);
  const display = params.get('display') ?? String(p[view === 'history' || view === 'continue' ? 'historyDisplay' : 'libraryDisplay']);
  const sort = params.get('sort') ?? (historyMode ? 'read' : String(p.librarySort));
  const ascending = p.librarySortAsc === true;
  const filter = params.get('q') ?? '';
  const historySource = params.get('source') ?? '';
  const requestedPage = Number(params.get('page'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const pageSize = 24;

  const url = (patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return (view === 'history' || view === 'continue' ? '/history' : '/library') + (next.size ? '?' + next.toString() : '');
  };

  const byKey = useMemo(
    () => new Map((data?.works ?? []).map((work) => [workIdentityKey({ source: work.source, id: work.workId }), work])),
    [data?.works],
  );
  const historyByWorkKey = useMemo(() => {
    const map = new Map<string, NonNullable<typeof data>['history']>();
    for (const row of data?.history ?? []) {
      const key = workIdentityKey({ source: row.source, id: row.workId });
      const list = map.get(key);
      if (list) list.push(row);
      else map.set(key, [row]);
    }
    return map;
  }, [data?.history]);
  const completedDownloadWorkKeys = useMemo(() => {
    const set = new Set<string>();
    if (!p.libraryFilterDownloaded) return set;
    for (const row of Object.values(shared.downloads)) {
      if (row.status !== 'completed') continue;
      try {
        const parts = JSON.parse(row.key.replace(/^download:/, ''));
        if (typeof parts[0] === 'string' && typeof parts[1] === 'string') {
          set.add(workIdentityKey({ source: parts[0], id: parts[1] }));
        }
      } catch {
        /* Ignore malformed download keys */
      }
    }
    return set;
  }, [shared.downloads, p.libraryFilterDownloaded]);

  const lowerFilter = filter.toLocaleLowerCase();
  const matches = useCallback(
    (item: { source: string; workId: string; workTitle?: string | null }) =>
      !lowerFilter ||
      [item.source, item.workId, item.workTitle ?? byKey.get(workIdentityKey({ source: item.source, id: item.workId }))?.title ?? '']
        .join(' ')
        .toLocaleLowerCase()
        .includes(lowerFilter),
    [lowerFilter, byKey],
  );
  const sourceFilter = Array.isArray(p.libraryFilterSources) ? (p.libraryFilterSources as string[]) : [];
  const sourceFilterSet = useMemo(() => (sourceFilter.length ? new Set(sourceFilter) : undefined), [p.libraryFilterSources]);

  const allRows = useMemo(() => {
    if (historyMode) return [];
    const extraMatch = (item: { source: string; workId: string }) => {
      const key = workIdentityKey({ source: item.source, id: item.workId });
      const work = byKey.get(key);
      const hist = historyByWorkKey.get(key) ?? [];
      return (
        (!sourceFilterSet || sourceFilterSet.has(item.source)) &&
        (p.libraryFilterKind === 'all' || work?.mediaKind === p.libraryFilterKind) &&
        (!p.libraryFilterDownloaded || completedDownloadWorkKeys.has(key)) &&
        (!p.libraryFilterUnread ||
          (work?.unreadCount != null ? work.unreadCount > 0 : !hist.length || hist.some((row) => row.readState !== 'read')))
      );
    };
    const sortValue = (item: LibraryEntry) => {
      const key = workIdentityKey({ source: item.source, id: item.workId });
      const work = byKey.get(key);
      return sort === 'title'
        ? work?.title ?? item.workId
        : sort === 'read'
          ? historyByWorkKey.get(key)?.[0]?.updatedAt ?? ''
          : sort === 'updated'
            ? work?.contentUpdatedAt ?? item.updatedAt
            : item.favoritedAt ?? item.updatedAt;
    };
    return (data?.library ?? [])
      .filter((item) => item.favorite && (!category || item.categoryIds.includes(category)))
      .filter(matches)
      .filter(extraMatch)
      .filter((item) => view !== 'recent' || Boolean(byKey.get(workIdentityKey({ source: item.source, id: item.workId }))?.contentUpdatedAt))
      .sort((a, b) => (ascending ? 1 : -1) * sortValue(a).localeCompare(sortValue(b)));
  }, [
    historyMode,
    data?.library,
    category,
    matches,
    byKey,
    historyByWorkKey,
    sourceFilterSet,
    p.libraryFilterKind,
    p.libraryFilterDownloaded,
    completedDownloadWorkKeys,
    p.libraryFilterUnread,
    view,
    sort,
    ascending,
  ]);

  const rows = useMemo(() => allRows.slice((page - 1) * pageSize, page * pageSize), [allRows, page, pageSize]);
  const works = useMemo(
    () =>
      rows
        .map((item) => byKey.get(workIdentityKey({ source: item.source, id: item.workId })))
        .filter((item): item is ApiWork => Boolean(item)),
    [rows, byKey],
  );
  const unavailable = useMemo(
    () => rows.filter((item) => !byKey.has(workIdentityKey({ source: item.source, id: item.workId }))),
    [rows, byKey],
  );
  const categories = useMemo(
    () => [...new Set((data?.library ?? []).flatMap((item) => item.categoryIds))].sort(),
    [data?.library],
  );

  const history = useMemo(() => {
    if (!historyMode) return [];
    return (data?.history ?? [])
      .filter((item) => !historySource || item.source === historySource)
      .filter(matches)
      .filter((item) => view !== 'continue' || (item.readState !== 'read' && (item.pageCount == null || item.page == null || item.page + 1 < item.pageCount)))
      .sort((a, b) =>
        sort === 'title'
          ? (a.workTitle ?? byKey.get(workIdentityKey({ source: a.source, id: a.workId }))?.title ?? a.workId).localeCompare(
              b.workTitle ?? byKey.get(workIdentityKey({ source: b.source, id: b.workId }))?.title ?? b.workId,
              'zh-CN',
            )
          : (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
      );
  }, [historyMode, data?.history, historySource, matches, byKey, view, sort]);

  const total = historyMode ? history.length : view === 'recent' ? updatesFeed.data?.items.length ?? 0 : allRows.length;

  const [selected, setSelected] = useState<string[]>([]);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const toggleSelected = (key: string) =>
    setSelected((value) => (value.includes(key) ? value.filter((item) => item !== key) : [...value, key]));

  const removeSelected = async () => {
    if (!selected.length) return;
    const ok = await confirmAction({
      title: t(historyMode ? '删除选中的历史记录？' : '取消收藏选中的作品？'),
      confirmLabel: historyMode ? t('删除历史') : t('移除收藏'),
      danger: true,
    });
    if (!ok) return;
    setSelectionBusy(true);
    setSelectionError('');
    try {
      if (historyMode) {
        await api.deleteHistoryEntries(selected);
        setSelected([]);
      } else {
        const results = await Promise.allSettled(
          selected.map((key) => {
            const item = (data?.library ?? []).find((row) => workIdentityKey({ source: row.source, id: row.workId }) === key);
            return item
              ? api.setLibrary({
                  source: item.source,
                  workId: item.workId,
                  favorite: false,
                  categoryIds: item.categoryIds,
                  version: item.version,
                })
              : Promise.reject(new Error(t('内容已发生变化，请刷新后重试。')));
          }),
        );
        const failed = selected.filter((_, index) => results[index]?.status === 'rejected');
        setSelected(failed);
        if (failed.length) setSelectionError(t('部分操作失败，失败项仍处于选中状态。'));
      }
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (error) {
      setSelectionError(errorMessage(error));
    } finally {
      setSelectionBusy(false);
    }
  };

  useEffect(() => {
    setSelected([]);
    setSelectionError('');
  }, [view, historySource, historyCategories, category, filter]);

  const historySelectionActive = historyMode && selected.length > 0 && !selectionBusy;
  useEffect(() => {
    if (!historySelectionActive) return;
    const cancelSelection = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setSelected([]);
    };
    window.addEventListener('keydown', cancelSelection);
    return () => window.removeEventListener('keydown', cancelSelection);
  }, [historySelectionActive]);

  const clearHistoryScope = async () => {
    const scope = [historySource && (sourceNames[historySource] ?? historySource),
      historyCategories?.split(',').map(key => t(categoryLabels[key] ?? key)).join(' / ')]
      .filter(Boolean).join(' · ');
    if (!await confirmAction({
      title: scope ? t('清空此范围的访问历史？') : t('清空全部访问历史？此操作不删除收藏或下载。'),
      description: scope || undefined,
      confirmLabel: t('清空历史'),
      danger: true,
    })) return;
    setSelectionBusy(true);
    setSelectionError('');
    try {
      await api.clearHistoryScope(historySource || undefined, historyCategories);
      setSelected([]);
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (error) {
      setSelectionError(errorMessage(error));
    } finally {
      setSelectionBusy(false);
    }
  };

  const distinctLibrarySources = [...new Set((data?.library ?? []).map((row) => row.source))];
  const moreMenuId = useId();
  const [filterOpen, setFilterOpen] = useState(false);
  const [novelImportOpen, setNovelImportOpen] = useState(false);
  const [remoteFavOpen, setRemoteFavOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(() => window.location.hash === '#library-management');
  useBackDismissable(filterOpen, () => setFilterOpen(false));
  useBackDismissable(novelImportOpen, () => setNovelImportOpen(false));
  useBackDismissable(remoteFavOpen, () => setRemoteFavOpen(false));
  useBackDismissable(manageOpen, () => setManageOpen(false));
  const pendingDownloads = Object.values(shared.downloads).filter((task) => !['completed', 'cancelled'].includes(task.status)).length;
  const activeFilterCount = historyMode
    ? Number(Boolean(historyCategories)) + Number(Boolean(historySource)) + Number(view === 'continue')
    : Number(sourceFilter.length > 0) +
      Number(p.libraryFilterKind !== 'all' && Boolean(p.libraryFilterKind)) +
      Number(Boolean(p.libraryFilterDownloaded)) +
      Number(Boolean(p.libraryFilterUnread));

  return (
    <>
      {selectionError ? (
        <StatusMessage tone="danger" title={t('操作未完成，请重试。')}>
          {selectionError}
        </StatusMessage>
      ) : null}
      {prefs.busy ? <p role="status">{t('正在保存…')}</p> : null}
      {prefs.error ? <p role="status">{prefs.error}</p> : null}

      <PageHeader title={t('书架')}>
        {!historyMode ? (
          checking ? (
            <button type="button" className="chip active" onClick={() => void checkUpdates()}>
              {t('取消')}
            </button>
          ) : (
            <div className="popover-anchor-wrap">
              <button
                type="button"
                className="chip"
                aria-label={t('更多')}
                aria-controls={moreMenuId}
                {...({ popovertarget: moreMenuId, popovertargetaction: 'toggle' } as Record<string, string>)}
              >
                {t('更多')}
              </button>
              <div
                id={moreMenuId}
                className="native-popover-menu"
                {...({ popover: 'auto' } as Record<string, string>)}
              >
                <button
                  type="button"
                  className="popover-menu-item"
                  onClick={() => {
                    (document.getElementById(moreMenuId) as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
                    setRemoteFavOpen(true);
                  }}
                >
                  {t('同步原站收藏夹')}
                </button>
                <button
                  type="button"
                  className="popover-menu-item"
                  onClick={() => {
                    (document.getElementById(moreMenuId) as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
                    void checkUpdates();
                  }}
                >
                  {t('检查收藏更新')}
                </button>
                <button
                  type="button"
                  className="popover-menu-item"
                  onClick={() => {
                    (document.getElementById(moreMenuId) as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
                    setNovelImportOpen(true);
                  }}
                >
                  {t('导入小说')}
                </button>
              </div>
            </div>
          )
        ) : (
          <button
            className="chip danger-action"
            disabled={selectionBusy || !state.data || !data?.history.some((row) => !historySource || row.source === historySource)}
            onClick={() => void clearHistoryScope()}
          >
            {t('清空历史')}
          </button>
        )}
      </PageHeader>

      <SegmentedTabs
        ariaLabel={t('书架视图')}
        value={historyMode ? 'history' : 'favorites'}
        onChange={(next) => {
          if (next === 'favorites') navigate('/library', true);
          else if (next === 'history') navigate('/history', true);
          else if (next === 'downloads') navigate('/downloads', true);
        }}
        items={[
          { value: 'favorites', label: t('收藏') },
          { value: 'history', label: t('历史') },
          { value: 'downloads', label: t('下载'), badge: pendingDownloads || undefined },
        ]}
      />

      {checkMessage ? <p role="status">{checkMessage}</p> : null}

      {selected.length ? (
        <div className="selection-toolbar action-row" role="toolbar">
          <strong>{t('已选 {value0}', { value0: selected.length })}</strong>
          {!historyMode ? (
            <>
              <LibraryBatch
                items={(data?.library ?? []).filter((item) =>
                  selected.includes(workIdentityKey({ source: item.source, id: item.workId })),
                )}
                categories={categoryNames}
                onComplete={(failed) => setSelected(failed.map((item) => workIdentityKey({ source: item.source, id: item.workId })))}
              />
              <LibraryMigration
                items={(data?.library ?? []).filter((item) =>
                  selected.includes(workIdentityKey({ source: item.source, id: item.workId })),
                )}
                works={data?.works ?? []}
                sources={sourceState.data ?? []}
                incognito={p.incognito === true}
                onComplete={(failed) => setSelected(failed.map((item) => workIdentityKey({ source: item.source, id: item.workId })))}
              />
            </>
          ) : null}
          <button className="chip danger-action" disabled={selectionBusy} onClick={() => void removeSelected()}>
            {historyMode ? t('删除历史') : t('移除收藏')}
          </button>
          <button className="chip" onClick={() => setSelected([])}>
            {t('取消选择')}
          </button>
        </div>
      ) : null}

      <div className="library-compact-bar">
        <input
          type="search"
          className="library-compact-search"
          aria-label={t(historyMode ? '搜索' : '查找收藏')}
          placeholder={t(historyMode ? '搜索' : '查找收藏')}
          value={filter}
          onChange={(event) => navigate(url({ q: event.target.value, page: '' }), true)}
        />
        {historyMode ? (
          <button
            type="button"
            className={`chip ${view === 'continue' ? 'active' : ''}`}
            aria-pressed={view === 'continue'}
            onClick={() => navigate(url({ mode: view === 'continue' ? '' : 'continue', page: '' }), true)}
          >
            {t('继续阅读')}
          </button>
        ) : null}
        <button
          type="button"
          className={`chip ${activeFilterCount > 0 ? 'active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen(true)}
        >
          <span>{t('筛选与排序')}</span>
          {activeFilterCount > 0 ? (
            <span className="filter-count-dot" aria-hidden="true">{activeFilterCount}</span>
          ) : null}
        </button>
      </div>

      <AdaptiveSheet
        open={novelImportOpen}
        title={t('导入外部小说（TXT / EPUB）')}
        closeLabel={t('关闭')}
        onClose={() => setNovelImportOpen(false)}
      >
        <NovelImportPanel defaultFavorite navigate={navigate} />
      </AdaptiveSheet>

      <AdaptiveSheet
        open={filterOpen}
        title={t('筛选与排序')}
        closeLabel={t('关闭')}
        onClose={() => setFilterOpen(false)}
      >
        <div className="library-sheet-body">
          <div className="history-primary-filters">
            {historyMode && (
              <label>
                {t('内容范围')}
                <select
                  value={historyCategories ?? 'all'}
                  onChange={(event) =>
                    navigate(
                      url({
                        categories: event.target.value === 'all' ? '' : event.target.value,
                        source: '',
                        page: '',
                      }),
                      true,
                    )
                  }
                >
                  <option value="all">{t('全部')}</option>
                  {historyCategories !== undefined && !domainOrder.some((key) => key === historyCategories) && (
                    <option value={historyCategories}>
                      {historyCategories
                        .split(',')
                        .map((key) => t(categoryLabels[key] ?? key))
                        .join(' / ') || t('没有结果')}
                    </option>
                  )}
                  {domainOrder.map((key) => (
                    <option key={key} value={key}>
                      {t(categoryLabels[key] ?? key)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {historyMode && (
              <label>
                {t('筛选站点')}
                <select value={historySource} onChange={(event) => navigate(url({ source: event.target.value, page: '' }), true)}>
                  <option value="">{t('全部站点')}</option>
                  {[...new Set([historySource, ...(data?.history ?? []).map((entry) => entry.source)].filter(Boolean))]
                    .sort()
                    .map((source) => (
                      <option key={source} value={source}>
                        {sourceNames[source] ?? source}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              {t('排序')}
              <select
                aria-label={t(historyMode ? '排序' : '收藏排序')}
                value={sort}
                onChange={(event) => {
                  const value = event.target.value;
                  if (historyMode) navigate(url({ sort: value, page: '' }), true);
                  else void prefs.save({ librarySort: value }).then(() => navigate(url({ sort: value, page: '' }), true));
                }}
              >
                {!historyMode && <option value="added">{t('收藏时间')}</option>}
                <option value="read">{t('阅读时间')}</option>
                {!historyMode && <option value="updated">{t('最近更新')}</option>}
                <option value="title">{t('标题')}</option>
              </select>
            </label>
            <label>
              {t('视图')}
              <select
                aria-label={t(historyMode ? '历史视图' : '收藏视图')}
                value={display}
                onChange={(event) => {
                  const value = event.target.value;
                  void prefs
                    .save({ [historyMode ? 'historyDisplay' : 'libraryDisplay']: value })
                    .then(() => navigate(url({ display: value }), true));
                }}
              >
                <option value="grid">{t('网格')}</option>
                <option value="list">{t('列表')}</option>
              </select>
            </label>
          </div>
          {!historyMode ? (
            <>
              <div className="history-advanced-fields">
                <PreferenceFields
                  keys={['librarySortAsc', 'libraryFilterKind', 'libraryFilterDownloaded', 'libraryFilterUnread']}
                  disabled={!prefs.ready}
                  settings={p}
                  onChange={(patch) => void prefs.save(patch)}
                />
                {distinctLibrarySources.length > 0 ? (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <small className="muted">{t('站点筛选')}</small>
                    <div className="multi-pill-group">
                      {distinctLibrarySources.map((src) => {
                        const active = sourceFilter.includes(src);
                        return (
                          <button
                            key={src}
                            type="button"
                            className={`chip ${active ? 'active' : ''}`}
                            aria-pressed={active}
                            onClick={() =>
                              void prefs.save({
                                libraryFilterSources: active ? sourceFilter.filter((s) => s !== src) : [...sourceFilter, src],
                              })
                            }
                          >
                            {sourceNames[src] ?? src}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
              <AuthorShelf />
            </>
          ) : null}
        </div>
      </AdaptiveSheet>

      {!historyMode && view !== 'recent' ? (
        <div className="dl-label-bar">
          <div className="dl-label-rail" role="tablist" aria-label={t('收藏分类')}>
            <button
              type="button"
              role="tab"
              aria-selected={!category}
              className={`chip ${!category ? 'active' : ''}`}
              onClick={() => navigate(url({ category: '', page: '' }), true)}
            >
              {t('全部收藏')}
            </button>
            {categories.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={category === id}
                className={`chip ${category === id ? 'active' : ''}`}
                onClick={() => navigate(url({ category: id, page: '' }), true)}
              >
                {categoryNames[id] ?? id}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="dl-label-manage-btn"
            aria-label={t('分类与历史管理')}
            title={t('分类与历史管理')}
            aria-haspopup="dialog"
            aria-expanded={manageOpen}
            onClick={() => setManageOpen(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <path d="M4 6h16M4 12h10M4 18h6" strokeLinecap="round" />
              <circle cx="17" cy="15" r="3" />
            </svg>
          </button>
        </div>
      ) : null}

      <AdaptiveSheet
        open={manageOpen}
        title={t('分类与历史管理')}
        closeLabel={t('关闭')}
        onClose={() => setManageOpen(false)}
      >
        <LibraryManagement />
      </AdaptiveSheet>

      <StateView loading={state.loading && !data} error={data ? undefined : state.error} empty={false}>
        {historyMode ? (
          history.length ? (
            <ul className={'chapter-list ' + (display === 'grid' ? 'history-grid' : '')}>
              {history.slice((page - 1) * pageSize, page * pageSize).map((entry) => {
                const work = byKey.get(workIdentityKey({ source: entry.source, id: entry.workId }));
                const workHref = '/work/' + [entry.source, entry.workId].map(encodeURIComponent).join('/');
                const play = entry.nodeType
                  ? ['audio', 'video'].includes(entry.nodeType)
                  : (entry.mediaKind ?? work?.mediaKind) === 'video' || (entry.mediaKind ?? work?.mediaKind) === 'voice';
                const href = entry.chapterId
                  ? (play ? '/watch/' : '/read/') + [entry.source, entry.workId, entry.chapterId].map(encodeURIComponent).join('/')
                  : workHref;
                const rowKey = historyScopeKey(entry);
                return (
                  <li
                    key={rowKey}
                    className="clickable-list-row"
                    onClick={(event) => {
                      if ((event.target as HTMLElement | null)?.closest('a, button, input, label')) return;
                      navigate(href);
                    }}
                  >
                    <label>
                      <input type="checkbox" checked={selected.includes(rowKey)} onChange={() => toggleSelected(rowKey)} />
                      <span>
                        <a href={workHref} onClick={(event) => navigateClick(event, navigate, workHref)}>
                          {entry.workTitle ?? work?.title ?? entry.workId}
                        </a>
                        <small className="chapter-state" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
                          <span>
                            {entry.chapterTitle && entry.chapterTitle !== '_'
                              ? entry.chapterTitle
                              : entry.chapterId && entry.chapterId !== '_'
                                ? entry.chapterId
                                : (sourceNames[entry.source] ?? entry.source ?? t('作品'))}
                          </span>
                          {entry.page !== null && entry.page !== undefined ? (
                            <span>{`${entry.page + 1}${entry.pageCount ? '/' + entry.pageCount : ''}P`}</span>
                          ) : null}
                          {entry.position ? <span>{Math.floor(entry.position)}{t('秒')}</span> : null}
                        </small>
                      </span>
                    </label>
                    <a className="chip history-row-action" href={href} onClick={(event) => navigateClick(event, navigate, href)}>
                      {play ? t('继续播放') : t('继续阅读')}
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState title={t('暂无历史')} detail={t('浏览过的作品会显示在这里。')} />
          )
        ) : view === 'recent' ? (
          updatesFeed.data?.items.length ? (
            <ul className="chapter-list">
              {updatesFeed.data.items.filter(matches).map((item) => {
                const play = item.mediaKind === 'video' || item.mediaKind === 'voice';
                const chapterHref =
                  (play ? '/watch/' : '/read/') +
                  [item.source, item.workId, item.chapterId].map(encodeURIComponent).join('/');
                const workHref = '/work/' + [item.source, item.workId].map(encodeURIComponent).join('/');
                return (
                  <li
                    key={item.source + ':' + item.workId + ':' + item.chapterId}
                    className="clickable-list-row"
                    style={{ gap: 14 }}
                    onClick={(event) => {
                      if ((event.target as HTMLElement | null)?.closest('a, button')) return;
                      navigate(chapterHref);
                    }}
                  >
                    {item.coverAuthorization ? (
                      <div style={{ width: 52, aspectRatio: '3 / 4', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
                        <CoverImage authorization={item.coverAuthorization} alt={item.workTitle} allowUnblur />
                      </div>
                    ) : null}
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <a href={workHref} onClick={(e) => navigateClick(e, navigate, workHref)}>
                        <strong>{item.workTitle}</strong>
                      </a>
                      <small className="chapter-state" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
                        <span>{item.chapterTitle}</span>
                        <span>{sourceNames[item.source] ?? item.source}</span>
                        <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString()}</time>
                      </small>
                    </span>
                    <a className="chip" href={chapterHref} onClick={(e) => navigateClick(e, navigate, chapterHref)}>
                      {play ? t('开始播放') : t('开始阅读')}
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState title={t('暂无更新')} detail={t('检查收藏更新后，未读新章节会按时间显示在这里。')} />
          )
        ) : (
          <>
            {works.length ? (
              <WorkGrid
                selection={{ keys: selected, toggle: toggleSelected }}
                items={works}
                view={display === 'list' ? 'list' : 'grid'}
                navigate={navigate}
                hideFavoriteBadge
              />
            ) : null}
            {unavailable.length ? (
              <ul className="chapter-list">
                {unavailable.map((entry) => (
                  <li key={workIdentityKey({ source: entry.source, id: entry.workId })}>
                    <span>
                      {entry.source} · {entry.workId}
                      {t('（详情暂不可用）')}
                    </span>
                    <CategoryEditor source={entry.source} workId={entry.workId} title={entry.workId} />
                  </li>
                ))}
              </ul>
            ) : null}
            {!rows.length ? (
              <EmptyState
                title={category ? t('此分类暂无作品') : t('暂无收藏')}
                detail={t('可在作品详情中收藏或编辑分类。')}
              />
            ) : null}
          </>
        )}
      </StateView>

      {view !== 'recent' && total > 0 ? (
        <nav className="action-row" aria-label={t('收藏分页')}>
          <span>
            {total}
            {t(' 项 · 第 ')}
            {page}
            {t(' 页')}
          </span>
          {page > 1 ? (
            <a className="chip" href={url({ page: String(page - 1) })} onClick={(event) => navigateClick(event, navigate, url({ page: String(page - 1) }), true)}>
              {t('上一页')}
            </a>
          ) : null}
          {page * pageSize < total ? (
            <a className="chip" href={url({ page: String(page + 1) })} onClick={(event) => navigateClick(event, navigate, url({ page: String(page + 1) }), true)}>
              {t('下一页')}
            </a>
          ) : null}
        </nav>
      ) : null}
      <RemoteFavoritesImportSheet
        open={remoteFavOpen}
        onClose={() => setRemoteFavOpen(false)}
        navigate={navigate}
      />
    </>
  );
}
