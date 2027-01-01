import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AdaptiveSheet, EmptyState, StatusMessage, showToast } from '@hentai-park/design-system';
import {
  allPages,
  api,
  ApiError,
  type ApiWork,
  type RemoteFavoriteFolder,
  type Source,
} from './api.js';
import { CategoryCatalog, SourceCatalog } from './app/app-context.js';
import { SourceAvatar } from './home-source.js';
import { pluginText, t } from './i18n.js';
import { errorMessage } from './page-ui.js';
import { WorkGrid } from './shared/work-card.js';

function supportsRemoteFavorites(source: Source): boolean {
  const caps = source.manifest?.capabilities as Record<string, unknown> | undefined;
  return source.enabled !== false && source.installed !== false && caps?.favorites === true;
}

function isAuthError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.code === 'LOGIN_REQUIRED' || err.code === 'VERIFICATION_REQUIRED' || err.status === 401;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /login|登录|登入|sign in|401/i.test(msg);
}

type SyncProgress = {
  folderLabel: string;
  folderIndex: number;
  folderTotal: number;
  page: number;
  fetched: number;
  added: number;
  existing: number;
};

export function RemoteFavoritesImportSheet({
  open,
  onClose,
  navigate,
  initialSource,
  initialFolder,
  onOpenLogin,
}: {
  open: boolean;
  onClose: () => void;
  navigate: (to: string, replace?: boolean) => void;
  initialSource?: string;
  initialFolder?: string;
  onOpenLogin?: (sourceKey: string) => void;
}) {
  const catalog = useContext(SourceCatalog);
  const { items: libraryCategories } = useContext(CategoryCatalog);
  const [fallbackSources, setFallbackSources] = useState<Source[]>([]);

  useEffect(() => {
    if (!open || (catalog.data && catalog.data.length > 0)) return;
    let alive = true;
    void allPages(api.sources)
      .then((list) => {
        if (alive) setFallbackSources(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, catalog.data]);

  const eligibleSources = useMemo(() => {
    const raw = catalog.data?.length ? catalog.data : fallbackSources;
    return raw
      .filter(supportsRemoteFavorites)
      .sort((a, b) => {
        const aLogged = a.account?.loggedIn === true ? 0 : 1;
        const bLogged = b.account?.loggedIn === true ? 0 : 1;
        if (aLogged !== bLogged) return aLogged - bLogged;
        if (a.source === 'ehentai') return -1;
        if (b.source === 'ehentai') return 1;
        return a.source.localeCompare(b.source);
      });
  }, [catalog.data, fallbackSources]);

  const [selectedSource, setSelectedSource] = useState<string>('');
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [foldersError, setFoldersError] = useState<unknown>(null);
  const [supportedFolders, setSupportedFolders] = useState(false);
  const [folders, setFolders] = useState<RemoteFavoriteFolder[]>([]);
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [createCategoryByFolder, setCreateCategoryByFolder] = useState(true);
  const [extraCategoryId, setExtraCategoryId] = useState<string>('');
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [syncResult, setSyncResult] = useState<{ added: number; existing: number; cancelled: boolean } | null>(null);
  const [syncError, setSyncError] = useState('');
  const syncAbortRef = useRef<AbortController | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) {
      syncAbortRef.current?.abort();
      syncAbortRef.current = null;
      setSyncing(false);
      return;
    }
    if (justOpened) {
      setSyncResult(null);
      setSyncError('');
      setProgress(null);
    }
    if (justOpened && initialSource && eligibleSources.some((s) => s.source === initialSource)) {
      setSelectedSource(initialSource);
    } else if (!selectedSource || !eligibleSources.some((s) => s.source === selectedSource)) {
      setSelectedSource(eligibleSources[0]?.source ?? '');
    }
  }, [open, initialSource, eligibleSources, selectedSource]);

  const activeSourceRecord = useMemo(
    () => eligibleSources.find((s) => s.source === selectedSource),
    [eligibleSources, selectedSource],
  );

  const loadFolders = useCallback(
    async (sourceKey: string, signal?: AbortSignal) => {
      if (!sourceKey) return;
      setFoldersLoading(true);
      setFoldersError(null);
      setSyncResult(null);
      setSyncError('');
      try {
        const res = await api.sourceFavoriteFolders(sourceKey, signal);
        if (signal?.aborted) return;
        setSupportedFolders(res.supportedFolders);
        setFolders(res.items ?? []);
        if (res.supportedFolders && res.items.length > 0) {
          if (initialFolder && res.items.some((f) => f.id === initialFolder)) {
            setSelectedFolderIds([initialFolder]);
          } else {
            setSelectedFolderIds(res.items.map((f) => f.id));
          }
        } else {
          setSelectedFolderIds([]);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setFoldersError(err);
          setFolders([]);
          setSelectedFolderIds([]);
        }
      } finally {
        if (!signal?.aborted) setFoldersLoading(false);
      }
    },
    [initialFolder],
  );

  useEffect(() => {
    if (!open || !selectedSource) return;
    const ctrl = new AbortController();
    void loadFolders(selectedSource, ctrl.signal);
    return () => ctrl.abort();
  }, [open, selectedSource, loadFolders]);

  const toggleFolder = (id: string) => {
    setSelectedFolderIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const stopSync = () => {
    syncAbortRef.current?.abort();
  };

  const startSync = async () => {
    if (!selectedSource || syncing) return;
    const sourceLabel = activeSourceRecord
      ? pluginText(activeSourceRecord.manifest ?? {}, String(activeSourceRecord.manifest?.name ?? selectedSource))
      : selectedSource;
    const targets: Array<{ id?: string; name: string }> =
      supportedFolders && folders.length > 0
        ? folders.filter((f) => selectedFolderIds.includes(f.id)).map((f) => ({ id: f.id, name: f.name }))
        : [{ id: undefined, name: sourceLabel }];
    if (!targets.length) return;

    const ctrl = new AbortController();
    syncAbortRef.current = ctrl;
    setSyncing(true);
    setSyncError('');
    setSyncResult(null);

    let totalFetched = 0;
    let totalAdded = 0;
    let totalExisting = 0;
    let cancelled = false;

    try {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]!;
        let cursor: string | undefined;
        let page = 1;
        while (page <= 200) {
          if (ctrl.signal.aborted) {
            cancelled = true;
            break;
          }
          setProgress({
            folderLabel: target.name,
            folderIndex: i + 1,
            folderTotal: targets.length,
            page,
            fetched: totalFetched,
            added: totalAdded,
            existing: totalExisting,
          });
          const res = await api.importSourceFavoritesPage(
            selectedSource,
            {
              folder: target.id,
              folderName: target.name,
              cursor,
              createCategoryByFolder,
              categoryIds: extraCategoryId ? [extraCategoryId] : undefined,
            },
            ctrl.signal,
          );
          totalFetched += res.fetched;
          totalAdded += res.added;
          totalExisting += res.existing;
          setProgress({
            folderLabel: target.name,
            folderIndex: i + 1,
            folderTotal: targets.length,
            page,
            fetched: totalFetched,
            added: totalAdded,
            existing: totalExisting,
          });
          if (!res.hasNext || !res.nextCursor || res.nextCursor === cursor) break;
          cursor = res.nextCursor;
          page++;
        }
        if (cancelled) break;
      }
      setSyncResult({ added: totalAdded, existing: totalExisting, cancelled });
      window.dispatchEvent(new Event('hp:invalidate'));
      if (!cancelled) {
        showToast(t('同步完成'), 'success');
      }
    } catch (err) {
      if (ctrl.signal.aborted) {
        setSyncResult({ added: totalAdded, existing: totalExisting, cancelled: true });
        if (totalAdded > 0 || totalExisting > 0) {
          window.dispatchEvent(new Event('hp:invalidate'));
        }
      } else {
        setSyncError(errorMessage(err));
      }
    } finally {
      if (syncAbortRef.current === ctrl) {
        syncAbortRef.current = null;
        setSyncing(false);
      }
    }
  };

  const canStart =
    Boolean(selectedSource) &&
    !foldersLoading &&
    !foldersError &&
    !syncing &&
    (!supportedFolders || selectedFolderIds.length > 0);

  return (
    <AdaptiveSheet
      open={open}
      title={t('同步原站收藏夹')}
      closeLabel={t('关闭')}
      onClose={() => {
        if (syncing) stopSync();
        onClose();
      }}
    >
      <div className="remote-fav-sheet">
        {eligibleSources.length === 0 ? (
          <EmptyState
            title={t('暂无支持同步收藏夹的站点')}
            detail={t('请先在站点管理中启用并登录 E-Hentai、Pixiv、禁漫天堂等站点。')}
          />
        ) : (
          <>
            <div className="remote-fav-section">
              <div className="dl-label-rail" role="tablist" aria-label={t('选择站点')}>
                {eligibleSources.map((src) => {
                  const name = pluginText(src.manifest ?? {}, String(src.manifest?.name ?? src.source));
                  const active = src.source === selectedSource;
                  const loggedIn = src.account?.loggedIn === true;
                  return (
                    <button
                      key={src.source}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={syncing}
                      className={`chip ${active ? 'active' : ''}`}
                      onClick={() => setSelectedSource(src.source)}
                    >
                      <SourceAvatar
                        sourceKey={src.source}
                        name={name}
                        category={String(src.manifest?.category ?? '')}
                        brandColor={src.manifest?.color}
                        size="sm"
                      />
                      <span>{name}</span>
                      {loggedIn ? (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="remote-fav-logged-check" aria-label={t('已登录')}>
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {foldersLoading ? (
              <p role="status" className="muted" style={{ margin: 0 }}>
                {t('正在读取原站收藏夹…')}
              </p>
            ) : foldersError ? (
              <StatusMessage
                tone={isAuthError(foldersError) ? 'warning' : 'danger'}
                title={isAuthError(foldersError) ? t('请先登录站点账号') : t('读取原站收藏夹失败')}
              >
                {errorMessage(foldersError)}
                <div className="action-row" style={{ marginTop: 8 }}>
                  {isAuthError(foldersError) && selectedSource ? (
                    <button
                      type="button"
                      className="primary-link"
                      onClick={() => {
                        if (onOpenLogin) {
                          onOpenLogin(selectedSource);
                        } else {
                          onClose();
                          navigate('/source/' + encodeURIComponent(selectedSource) + '?tab=manage');
                        }
                      }}
                    >
                      {t('前往站点登录')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="chip"
                    onClick={() => void loadFolders(selectedSource)}
                  >
                    {t('重试')}
                  </button>
                </div>
              </StatusMessage>
            ) : (
              <>
                {supportedFolders && folders.length > 0 ? (
                  <div className="remote-fav-section">
                    <div className="remote-fav-section-head">
                      <span className="settings-inline-heading">{t('选择收藏夹')}</span>
                      <div className="remote-fav-inline-tools">
                        <button
                          type="button"
                          className="chip"
                          disabled={syncing}
                          onClick={() => setSelectedFolderIds(folders.map((f) => f.id))}
                        >
                          {t('全选')}
                        </button>
                        <button
                          type="button"
                          className="chip"
                          disabled={syncing || selectedFolderIds.length === 0}
                          onClick={() => setSelectedFolderIds([])}
                        >
                          {t('清空')}
                        </button>
                      </div>
                    </div>
                    <div className="remote-fav-folder-list">
                      {folders.map((folder) => {
                        const checked = selectedFolderIds.includes(folder.id);
                        return (
                          <label key={folder.id} className="remote-fav-folder-row">
                            <input
                              type="checkbox"
                              disabled={syncing}
                              checked={checked}
                              onChange={() => toggleFolder(folder.id)}
                            />
                            <span className="remote-fav-folder-name">{folder.name}</span>
                            {typeof folder.count === 'number' ? (
                              <span className="muted tabular-num">{folder.count}</span>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    {t('将增量同步该站点账号下的全部原站收藏，已收藏作品会自动跳过重复并保留阅读进度。')}
                  </p>
                )}

                <div className="remote-fav-section">
                  <label className="discover-prefer-latest-row" style={{ borderTop: 0, paddingTop: 0 }}>
                    <span>{t('按原站收藏夹名自动归类到书架')}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      disabled={syncing}
                      checked={createCategoryByFolder}
                      onChange={(event) => setCreateCategoryByFolder(event.target.checked)}
                    />
                  </label>
                  {libraryCategories.length > 0 ? (
                    <div className="remote-fav-cat-picker">
                      <small className="muted">{t('附加归入书架分类（可选）')}</small>
                      <div className="dl-label-rail">
                        <button
                          type="button"
                          disabled={syncing}
                          className={`chip ${extraCategoryId === '' ? 'active' : ''}`}
                          onClick={() => setExtraCategoryId('')}
                        >
                          {t('不额外指定')}
                        </button>
                        {libraryCategories.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            disabled={syncing}
                            className={`chip ${extraCategoryId === cat.id ? 'active' : ''}`}
                            onClick={() => setExtraCategoryId(cat.id)}
                          >
                            {cat.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                {progress ? (
                  <div className="remote-fav-progress tabular-num" role="status">
                    <span>
                      {progress.folderLabel} ({progress.folderIndex}/{progress.folderTotal}) · {t('第 {value0} 页', { value0: progress.page })}
                    </span>
                    <span className="muted">
                      +{progress.added} / {t('已存在')} {progress.existing}
                    </span>
                  </div>
                ) : null}

                {syncResult ? (
                  <p role="status" className="remote-fav-result tabular-num">
                    {syncResult.cancelled ? t('已停止同步') : t('同步完成')} · {t('新增')} {syncResult.added} · {t('已存在')} {syncResult.existing}
                  </p>
                ) : null}

                {syncError ? <p role="alert">{syncError}</p> : null}

                <div className="action-row" style={{ margin: 0 }}>
                  {syncing ? (
                    <button type="button" className="chip danger-action" onClick={stopSync}>
                      {t('停止同步')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-link"
                      disabled={!canStart}
                      onClick={() => void startSync()}
                    >
                      {t('开始同步')}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </AdaptiveSheet>
  );
}

export function SourceRemoteFavoritesPanel({
  source,
  view,
  navigate,
  onOpenLogin,
}: {
  source: string;
  view: 'grid' | 'list';
  navigate: (to: string, replace?: boolean) => void;
  onOpenLogin?: () => void;
}) {
  const [folders, setFolders] = useState<RemoteFavoriteFolder[]>([]);
  const [supportedFolders, setSupportedFolders] = useState(false);
  const [activeFolder, setActiveFolder] = useState<string>('');
  const [items, setItems] = useState<ApiWork[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [syncOpen, setSyncOpen] = useState(false);

  const loadInitial = useCallback(
    async (folderOverride?: string, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        let nextFolder = folderOverride;
        if (folderOverride === undefined) {
          const folderRes = await api.sourceFavoriteFolders(source, signal);
          if (signal?.aborted) return;
          setSupportedFolders(folderRes.supportedFolders);
          setFolders(folderRes.items ?? []);
          nextFolder = '';
          setActiveFolder('');
        }
        const pageRes = await api.sourceFavorites(
          source,
          { folder: nextFolder || undefined },
          signal,
        );
        if (signal?.aborted) return;
        setItems(pageRes.items ?? []);
        setCursor(pageRes.page?.nextCursor ?? null);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err);
          setItems([]);
          setCursor(null);
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [source],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    void loadInitial(undefined, ctrl.signal);
    return () => ctrl.abort();
  }, [loadInitial]);

  const selectFolder = (folderId: string) => {
    setActiveFolder(folderId);
    void loadInitial(folderId);
  };

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api.sourceFavorites(source, {
        folder: activeFolder || undefined,
        cursor,
      });
      setItems((prev) => {
        const seen = new Set(prev.map((w) => w.workId));
        return [...prev, ...(res.items ?? []).filter((w) => !seen.has(w.workId))];
      });
      setCursor(res.page?.nextCursor ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className="remote-fav-browse" aria-label={t('原站收藏')}>
      <div className="dl-label-bar">
        <div className="dl-label-rail" role="tablist" aria-label={t('原站收藏夹')}>
          {supportedFolders && folders.length > 0 ? (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={activeFolder === ''}
                className={`chip ${activeFolder === '' ? 'active' : ''}`}
                onClick={() => selectFolder('')}
              >
                {t('全部')}
              </button>
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  role="tab"
                  aria-selected={activeFolder === folder.id}
                  className={`chip ${activeFolder === folder.id ? 'active' : ''}`}
                  onClick={() => selectFolder(folder.id)}
                >
                  <span>{folder.name}</span>
                  {typeof folder.count === 'number' ? (
                    <span className="muted tabular-num">{folder.count}</span>
                  ) : null}
                </button>
              ))}
            </>
          ) : (
            <span className="muted" style={{ fontSize: 13 }}>{t('原站收藏')}</span>
          )}
        </div>
        <button
          type="button"
          className="chip"
          style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
          onClick={() => setSyncOpen(true)}
        >
          {t('同步到书架')}
        </button>
      </div>

      {loading ? (
        <p role="status" className="muted">{t('正在加载')}</p>
      ) : error ? (
        <StatusMessage
          tone={isAuthError(error) ? 'warning' : 'danger'}
          title={isAuthError(error) ? t('请先登录站点账号') : t('读取原站收藏夹失败')}
        >
          {errorMessage(error)}
          <div className="action-row" style={{ marginTop: 8 }}>
            {isAuthError(error) && onOpenLogin ? (
              <button type="button" className="primary-link" onClick={onOpenLogin}>
                {t('站点登录')}
              </button>
            ) : null}
            <button type="button" className="chip" onClick={() => void loadInitial(activeFolder || undefined)}>
              {t('重试')}
            </button>
          </div>
        </StatusMessage>
      ) : items.length === 0 ? (
        <EmptyState title={t('暂无内容')} detail={t('原站收藏夹')} />
      ) : (
        <>
          <WorkGrid items={items} view={view} navigate={navigate} cacheScope="cards" />
          {cursor ? (
            <div className="action-row">
              <button type="button" className="chip" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? t('正在加载') : t('加载更多')}
              </button>
            </div>
          ) : null}
        </>
      )}

      <RemoteFavoritesImportSheet
        open={syncOpen}
        onClose={() => setSyncOpen(false)}
        navigate={navigate}
        initialSource={source}
        initialFolder={activeFolder || undefined}
        onOpenLogin={
          onOpenLogin
            ? () => {
                setSyncOpen(false);
                onOpenLogin();
              }
            : undefined
        }
      />
    </section>
  );
}
