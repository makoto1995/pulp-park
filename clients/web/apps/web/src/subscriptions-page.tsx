import { useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { EmptyState, SegmentedTabs, StatusMessage, confirmAction } from '@hentai-park/design-system';
import { countActiveBlockRules, matchSubscriptionBlockReason } from '@hentai-park/domain-model';
import { allPages, api, historyScopeKey, request, type Source, type Subscription } from './api.js';
import { SourceNames, navigateClick } from './app/app-context.js';
import { BlockRulesSheet } from './block-preferences.js';
import { MediaPlaceholderIcon, workCoverAspect } from './browse-ui.js';
import { CoverImage } from './cover-image.js';
import { SourceAvatar } from './home-source.js';
import { SubscriptionEventDestination, SubscriptionUpdates } from './data-controls.js';
import { t } from './i18n.js';
import { PageHeader, StateView, errorMessage, useAsync, useServerVersion } from './page-ui.js';
import { SubscriptionBuilderDialog, SubscriptionOnboarding } from './subscription-builder.js';
import {
  dimensionDisplayLabel,
  formatConditionSummary,
  notifySubscriptionsChanged,
  subscriptionDestinationHref,
} from './subscription-condition.js';

export function SubscriptionsPage({ navigate }: { navigate: (href: string, replace?: boolean) => void }) {
  const event = new URLSearchParams(location.search).get('open');
  if (event) return <SubscriptionEventDestination id={event} navigate={navigate} />;
  return <SubscriptionList navigate={navigate} />;
}

function SubscriptionList({ navigate }: { navigate: (href: string, replace?: boolean) => void }) {
  const version = useServerVersion([
    'subscription.updated',
    'subscription.contentSeen',
    'library.updated',
    'collection.changed',
    'plugin.installed',
    'account.updated',
    'backup.restored',
    'sync.required',
  ]);
  const historyVersion = useServerVersion(['chapter.progressed', 'work.updated', 'account.updated']);
  const sourceNames = useContext(SourceNames);
  const state = useAsync(() => api.subscriptions({ limit: 200 }), [version], undefined, { cacheKey: 'subscriptions' });
  const sourceState = useAsync(() => allPages(api.sources), [version], undefined, { cacheKey: 'source-catalog' });
  const settingsState = useAsync(() => api.settings(), [version], undefined, { cacheKey: 'settings' });
  const [liveSettings, setLiveSettings] = useState<Record<string, unknown>>({});
  useEffect(() => {
    if (settingsState.data?.settings) setLiveSettings(settingsState.data.settings);
  }, [settingsState.data]);
  const [blockSheetOpen, setBlockSheetOpen] = useState(false);
  const [showBlockedLibrary, setShowBlockedLibrary] = useState(false);
  const libraryUpdates = useAsync(
    (signal) => api.libraryUpdates({ limit: 100, ...(showBlockedLibrary ? { includeBlocked: 1 } : {}) }, signal),
    [version, showBlockedLibrary],
    undefined,
    { cacheKey: showBlockedLibrary ? 'library-updates:all' : 'library-updates' },
  );
  const recentHistory = useAsync(
    () => api.history({ limit: 12, uniqueWorks: true }),
    [historyVersion],
    undefined,
    { cacheKey: 'feed-continue-history' },
  );
  const [checkingLibrary, setCheckingLibrary] = useState(false);
  const [libraryCheckMsg, setLibraryCheckMsg] = useState('');
  const libraryCheckAbort = useRef<AbortController | null>(null);
  useEffect(() => () => { libraryCheckAbort.current?.abort(); }, []);

  const checkLibraryUpdates = async () => {
    if (libraryCheckAbort.current) {
      libraryCheckAbort.current.abort();
      return;
    }
    const ctrl = new AbortController();
    libraryCheckAbort.current = ctrl;
    setCheckingLibrary(true);
    setLibraryCheckMsg('');
    try {
      const result = await request<{ checked: number; updated: number }>('/api/v1/library/check-updates', {
        method: 'POST',
        body: JSON.stringify({}),
        signal: ctrl.signal,
      });
      if (libraryCheckAbort.current === ctrl) {
        setLibraryCheckMsg(`${t('检查完成')} · ${result.checked} / +${result.updated}`);
      }
    } catch (reason) {
      if (libraryCheckAbort.current === ctrl) {
        setLibraryCheckMsg(ctrl.signal.aborted ? t('已取消') : errorMessage(reason));
      }
    } finally {
      if (libraryCheckAbort.current === ctrl) {
        libraryCheckAbort.current = null;
        setCheckingLibrary(false);
        window.dispatchEvent(new Event('hp:invalidate'));
      }
    }
  };

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [extra, setExtra] = useState<Subscription[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [previous, setPrevious] = useState<Awaited<ReturnType<typeof api.subscriptions>>>();
  const [previousSources, setPreviousSources] = useState<Source[]>([]);

  useEffect(() => {
    if (state.data) setPrevious(state.data);
  }, [state.data]);
  useEffect(() => {
    if (sourceState.data) setPreviousSources(sourceState.data);
  }, [sourceState.data]);

  const snapshot = state.data ?? previous;
  const sourceSnapshot = sourceState.data ?? previousSources;
  const date = (value: string | null) =>
    value ? <time dateTime={value}>{new Date(value).toLocaleString('zh-CN', { hour12: false })}</time> : t('尚无记录');
  const interval = (value: number | null) =>
    value !== null && Number.isFinite(value) && value > 0
      ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value / 1000) + t(' 秒')
      : t('后台尚未提供');

  const availableSources = (sourceSnapshot ?? []).filter(
    (item) =>
      item.enabled &&
      item.installed !== false &&
      (item.manifest?.capabilities as Record<string, boolean> | undefined)?.subscriptionUpdates === true,
  );

  useEffect(() => {
    setExtra([]);
    setCursor(snapshot?.page?.nextCursor);
  }, [snapshot]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    setMessage(t('正在提交…'));
    try {
      await action();
      notifySubscriptionsChanged();
      setMessage(t('操作已完成'));
    } catch (reason) {
      setError(errorMessage(reason));
      setMessage('');
    } finally {
      setBusy(false);
    }
  };

  const [builderOpen, setBuilderOpen] = useState(false);
  const [editing, setEditing] = useState<Subscription>();
  const [builderPreset, setBuilderPreset] = useState<{
    source?: string;
    mode?: 'feed' | 'search_combo' | 'posts' | 'work' | 'code' | 'series';
  }>();
  const trigger = useRef<HTMLElement | null>(null);

  const openBuilder = (
    item?: Subscription,
    preset?: { source?: string; mode?: 'feed' | 'search_combo' | 'posts' | 'work' | 'code' | 'series' },
  ) => {
    trigger.current = document.activeElement as HTMLElement;
    setEditing(item);
    setBuilderPreset(preset);
    setBuilderOpen(true);
  };

  const closeBuilder = () => {
    setBuilderOpen(false);
    trigger.current?.focus();
  };

  const link = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(event.currentTarget.getAttribute('href')!);
    }
  };

  const activeBlockCount = useMemo(() => countActiveBlockRules(liveSettings), [liveSettings]);
  const blockFilterEnabled = liveSettings.filterSubscriptionsByBlockRules !== false;

  const evaluatedLibraryUpdates = useMemo(
    () =>
      (libraryUpdates.data?.items ?? []).map((item) => {
        const localReason = matchSubscriptionBlockReason(
          {
            source: item.source,
            workId: item.workId,
            title: item.workTitle,
            workTitle: item.workTitle,
            chapterTitle: item.chapterTitle,
            tags: item.tags,
            authors: item.authors,
          },
          liveSettings,
        );
        const reason = localReason ?? (item.blocked === true ? item.blockedReason || t('屏蔽词') : null);
        return { item, blockedReason: reason };
      }),
    [libraryUpdates.data?.items, liveSettings],
  );
  const clientBlockedLibraryCount = useMemo(
    () => evaluatedLibraryUpdates.filter((entry) => entry.blockedReason !== null).length,
    [evaluatedLibraryUpdates],
  );
  const hiddenLibraryCount = showBlockedLibrary
    ? clientBlockedLibraryCount
    : Math.max(libraryUpdates.data?.blockedCount ?? 0, clientBlockedLibraryCount);
  const visibleLibraryUpdates = useMemo(
    () =>
      showBlockedLibrary
        ? evaluatedLibraryUpdates
        : evaluatedLibraryUpdates.filter((entry) => entry.blockedReason === null),
    [evaluatedLibraryUpdates, showBlockedLibrary],
  );

  const items = [...(snapshot?.items ?? []), ...extra];
  const rawView = new URLSearchParams(window.location.search).get('view');
  const activeTab: 'updates' | 'library' | 'manage' =
    rawView === 'manage' ? 'manage' : rawView === 'library' ? 'library' : 'updates';
  const continueItems = recentHistory.data?.items ?? [];

  const contentHref = (item: Subscription) => {
    const manifest = sourceSnapshot.find((source) => source.source === item.source)?.manifest;
    return subscriptionDestinationHref(item, manifest);
  };

  return (
    <>
      <PageHeader title={t('订阅')}>
        <button
          type="button"
          className={`chip ${activeBlockCount > 0 && blockFilterEnabled ? 'active' : ''}`}
          onClick={() => setBlockSheetOpen(true)}
        >
          <span>{t('屏蔽词')}</span>
          {activeBlockCount > 0 ? <span className="filter-count-dot">{activeBlockCount}</span> : null}
        </button>
        {activeTab === 'library' ? (
          <button className="chip" onClick={() => void checkLibraryUpdates()}>
            {checkingLibrary ? t('取消') : t('检查收藏更新')}
          </button>
        ) : (
          <button
            className="primary-link"
            disabled={busy || sourceState.loading}
            onClick={() => (availableSources.length ? openBuilder() : navigate('/sources'))}
          >
            {t('添加订阅')}
          </button>
        )}
      </PageHeader>

      <SegmentedTabs
        ariaLabel={t('订阅')}
        value={activeTab}
        onChange={(next) =>
          navigate(next === 'updates' ? '/subscriptions' : `/subscriptions?view=${next}`, true)
        }
        items={[
          { value: 'updates', label: t('更新'), badge: snapshot?.unreadCount || undefined },
          { value: 'library', label: t('收藏追更'), badge: visibleLibraryUpdates.length || undefined },
          { value: 'manage', label: t('管理订阅'), badge: items.length || undefined },
        ]}
      />

      {message ? <p role="status">{message}</p> : null}
      {libraryCheckMsg ? <p role="status">{libraryCheckMsg}</p> : null}
      {error ? (
        <StatusMessage tone="danger" title={t('订阅操作失败')}>
          {error}
        </StatusMessage>
      ) : null}

      {activeTab === 'updates' ? (
        <>
          {continueItems.length > 0 ? (
            <section className="section-block feed-continue-strip" aria-label={t('继续看')}>
              <div className="section-header">
                <h2>{t('继续看')}</h2>
                <a href="/history" onClick={(event) => navigateClick(event, navigate, '/history')}>
                  {t('全部')}
                </a>
              </div>
              <div className="continue-track" role="region" aria-label={t('继续看')}>
                {continueItems.map((entry) => {
                  const workHref = '/work/' + [entry.source, entry.workId].map(encodeURIComponent).join('/');
                  const play = entry.nodeType
                    ? ['audio', 'video'].includes(entry.nodeType)
                    : entry.mediaKind === 'video' || entry.mediaKind === 'voice';
                  const href = entry.chapterId
                    ? (play ? '/watch/' : '/read/') + [entry.source, entry.workId, entry.chapterId].map(encodeURIComponent).join('/')
                    : workHref;
                  const title = entry.workTitle ?? entry.workId;
                  const sourceName = sourceNames[entry.source] ?? entry.source;
                  const progressLabel =
                    entry.page != null
                      ? `${entry.page + 1}${entry.pageCount ? '/' + entry.pageCount : ''}P`
                      : entry.position
                        ? `${Math.floor(entry.position)}s`
                        : entry.chapterTitle ?? undefined;
                  const isLandscape = entry.mediaKind
                    ? workCoverAspect({ mediaKind: entry.mediaKind, category: entry.category ?? 'comic' }) > 1.1
                    : play;
                  return (
                    <article
                      className="continue-mini-card clickable-list-row"
                      key={historyScopeKey(entry)}
                      onClick={(event) => {
                        if ((event.target as HTMLElement | null)?.closest('a, button')) return;
                        navigate(href);
                      }}
                    >
                      <a
                        className={`continue-mini-thumb ${isLandscape ? 'is-landscape' : ''}`}
                        href={href}
                        aria-hidden="true"
                        tabIndex={-1}
                        onClick={(event) => navigateClick(event, navigate, href)}
                      >
                        {entry.coverAuthorization ? (
                          <CoverImage
                            authorization={entry.coverAuthorization}
                            alt=""
                            className="cover-image"
                            retryLabel={t('重试封面')}
                            scope="cards"
                          />
                        ) : (
                          <MediaPlaceholderIcon
                            mediaKind={entry.mediaKind ?? undefined}
                            category={entry.category ?? undefined}
                          />
                        )}
                      </a>
                      <div className="continue-mini-body">
                        <a
                          className="continue-mini-link"
                          title={title}
                          href={href}
                          onClick={(event) => navigateClick(event, navigate, href)}
                        >
                          {title}
                        </a>
                        <p className="continue-mini-meta" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          {progressLabel ? <span className="continue-mini-progress">{progressLabel}</span> : null}
                          <span>{sourceName}</span>
                        </p>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          {snapshot && items.length === 0 && !snapshot.unreadCount ? (
            <SubscriptionOnboarding
              sources={sourceSnapshot}
              navigate={navigate}
              onOpenBuilder={(preset) => (availableSources.length ? openBuilder(undefined, preset) : navigate('/sources'))}
            />
          ) : (
            <SubscriptionUpdates
              navigate={navigate}
              sources={sourceSnapshot}
              unreadTotal={snapshot?.unreadCount ?? 0}
              settings={liveSettings}
              onSettingsUpdated={(next) => setLiveSettings(next)}
              onOpenBlockRules={() => setBlockSheetOpen(true)}
            />
          )}
        </>
      ) : activeTab === 'library' ? (
        <StateView loading={libraryUpdates.loading && !libraryUpdates.data} error={libraryUpdates.data ? undefined : libraryUpdates.error} empty={false}>
          {hiddenLibraryCount > 0 || showBlockedLibrary ? (
            <div className="sub-block-banner" role="status">
              <span className="sub-block-banner-text">
                {showBlockedLibrary
                  ? t('当前临时显示 {count} 条已屏蔽更新', { count: hiddenLibraryCount })
                  : t('已按屏蔽词隐藏 {count} 条更新', { count: hiddenLibraryCount })}
              </span>
              <div className="sub-block-banner-actions">
                <button
                  type="button"
                  className="chip"
                  onClick={() => setShowBlockedLibrary((prev) => !prev)}
                >
                  {showBlockedLibrary ? t('隐藏已屏蔽') : t('显示已屏蔽')}
                </button>
                <button type="button" className="chip" onClick={() => setBlockSheetOpen(true)}>
                  {t('管理屏蔽词')}
                </button>
              </div>
            </div>
          ) : null}
          {visibleLibraryUpdates.length ? (
            <ul className="chapter-list">
              {visibleLibraryUpdates.map(({ item, blockedReason }) => {
                const play = item.mediaKind === 'video' || item.mediaKind === 'voice';
                const chapterHref =
                  (play ? '/watch/' : '/read/') +
                  [item.source, item.workId, item.chapterId].map(encodeURIComponent).join('/');
                const workHref = '/work/' + [item.source, item.workId].map(encodeURIComponent).join('/');
                return (
                  <li
                    key={item.source + ':' + item.workId + ':' + item.chapterId}
                    className={`clickable-list-row${blockedReason ? ' is-blocked-preview' : ''}`}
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
                      {blockedReason ? (
                        <span className="sub-block-reason-pill" style={{ marginTop: 4 }}>
                          {t('命中屏蔽词：{rule}', { rule: blockedReason })}
                        </span>
                      ) : null}
                    </span>
                    <a className="chip" href={chapterHref} onClick={(e) => navigateClick(e, navigate, chapterHref)}>
                      {play ? t('开始播放') : t('开始阅读')}
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : hiddenLibraryCount > 0 ? null : (
            <EmptyState title={t('暂无更新')} detail={t('检查收藏更新后，未读新章节会按时间显示在这里。')} />
          )}
        </StateView>
      ) : (
        <>
          <div className="action-row">
            <a className="chip" href="/settings?section=subscriptions" onClick={link}>
              {t('订阅与通知')}
            </a>
          </div>
          {sourceState.error ? (
            <StatusMessage tone="danger" title={t('订阅站点读取失败')}>
              {errorMessage(sourceState.error)}
            </StatusMessage>
          ) : null}
          {!sourceState.loading && !sourceState.error && !availableSources.length ? (
            <StatusMessage title={t('暂无支持更新订阅的站点')}>
              <a href="/sources" onClick={link}>
                {t('前往站点管理')}
              </a>
            </StatusMessage>
          ) : null}
          {state.error && snapshot ? (
            <StatusMessage tone="warning" title={t('订阅列表刷新失败')}>
              {t('当前保留上次读取的检查状态。')}
              {errorMessage(state.error)}
            </StatusMessage>
          ) : null}

          <StateView loading={state.loading && !snapshot} error={snapshot ? undefined : state.error} empty={false}>
            {!items.length ? (
              <SubscriptionOnboarding
                sources={sourceSnapshot}
                navigate={navigate}
                onOpenBuilder={(preset) => (availableSources.length ? openBuilder(undefined, preset) : navigate('/sources'))}
              />
            ) : null}
            {[...new Set(items.map((item) => item.source))].map((source) => {
              const sourceMeta = sourceSnapshot.find((item) => item.source === source);
              const sourceName = String(sourceMeta?.manifest?.name ?? source);
              return (
                <section className="subscription-group" key={source}>
                  <h2 className="subscription-group-title">
                    <SourceAvatar
                      sourceKey={source}
                      name={sourceName}
                      category={String(sourceMeta?.manifest?.category ?? '')}
                      brandColor={sourceMeta?.manifest?.color}
                      size="sm"
                    />
                    <span>{sourceName}</span>
                  </h2>
                  <ul className="subscription-list">
                    {items
                      .filter((item) => item.source === source)
                      .map((item) => {
                        const readableSummary = formatConditionSummary(
                          sourceMeta?.manifest,
                          item.dimension,
                          item.target,
                        );
                        const primaryTitle = item.label || readableSummary;
                        return (
                          <li key={item.subscriptionId}>
                            <a className="subscription-target" href={contentHref(item)} onClick={link}>
                              <strong>{primaryTitle}</strong>
                              <small style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', alignItems: 'center' }}>
                                {primaryTitle !== readableSummary ? <span>{readableSummary}</span> : null}
                                <span>{dimensionDisplayLabel(item.dimension)}</span>
                                {!item.enabled ? (
                                  <span className="config-status-pill is-warning">{t('检查已暂停')}</span>
                                ) : null}
                                {item.lastError ? (
                                  <span className="config-status-pill is-danger">
                                    {item.lastError} ({item.failures})
                                  </span>
                                ) : null}
                              </small>
                            </a>
                            <div className="action-row">
                              <button
                                className="chip"
                                disabled={busy || !item.enabled}
                                onClick={() => void run(() => api.checkSubscription(item.subscriptionId))}
                              >
                                {t('立即检查')}
                              </button>
                              <button
                                className="chip"
                                disabled={busy}
                                onClick={() =>
                                  void run(() =>
                                    api.updateSubscription(item.subscriptionId, {
                                      enabled: !item.enabled,
                                      version: item.version,
                                    }),
                                  )
                                }
                              >
                                {t(item.enabled ? '暂停' : '启用')}
                              </button>
                            </div>
                            <details className="subscription-options">
                              <summary style={{ display: 'list-item', paddingBlock: 12 }}>{t('更多')}</summary>
                              <div className="action-row">
                                <button className="chip" disabled={busy} onClick={() => openBuilder(item)}>
                                  {t('编辑订阅')}
                                </button>
                                <button
                                  className="chip"
                                  disabled={busy}
                                  aria-pressed={item.notify}
                                  onClick={() =>
                                    void run(() =>
                                      api.updateSubscription(item.subscriptionId, {
                                        notify: !item.notify,
                                        version: item.version,
                                      }),
                                    )
                                  }
                                >
                                  {t(item.notify ? '通知已启用' : '通知已关闭')}
                                </button>
                                <a className="chip" href={'/source/' + encodeURIComponent(source) + '?tab=manage'} onClick={link}>
                                  {t('账号与站点设置')}
                                </a>
                                <button
                                  className="chip danger-action"
                                  disabled={busy}
                                  onClick={async () => {
                                    if (await confirmAction({ title: t('删除订阅并保留更新历史？'), danger: true })) {
                                      void run(() => api.deleteSubscription(item.subscriptionId));
                                    }
                                  }}
                                >
                                  {t('删除')}
                                </button>
                              </div>
                              <dl className="sub-meta-dl">
                                <div>
                                  <dt>{t('订阅状态')}</dt>
                                  <dd>{t(item.baseline ? '已建立' : '待首次检查')}</dd>
                                </div>
                                <div>
                                  <dt>{t('最近成功：')}</dt>
                                  <dd>{date(item.lastSuccess)}</dd>
                                </div>
                                <div>
                                  <dt>{t('检查周期：')}</dt>
                                  <dd>{interval(item.intervalMs)}</dd>
                                </div>
                                <div>
                                  <dt>{t('最近检查：')}</dt>
                                  <dd>{date(item.lastCheckedAt)}</dd>
                                </div>
                              </dl>
                            </details>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              );
            })}
            {cursor ? (
              <button
                className="chip"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const value = await api.subscriptions({ cursor: cursor ?? undefined, limit: 200 });
                    setExtra((rows) => [...rows, ...value.items]);
                    setCursor(value.page?.nextCursor);
                  })
                }
              >
                {t('加载更多订阅')}
              </button>
            ) : null}
          </StateView>
        </>
      )}

      <SubscriptionBuilderDialog
        open={builderOpen}
        editing={editing}
        preset={builderPreset}
        availableSources={availableSources}
        existingSubscriptions={items}
        navigate={navigate}
        onClose={closeBuilder}
        onSaved={(msg) => {
          setMessage(msg);
        }}
      />

      <BlockRulesSheet
        open={blockSheetOpen}
        onClose={() => setBlockSheetOpen(false)}
        settings={liveSettings}
        onSettingsUpdated={(next) => setLiveSettings(next)}
        onOpenFullSettings={() => navigate('/settings?section=filter')}
      />
    </>
  );
}
