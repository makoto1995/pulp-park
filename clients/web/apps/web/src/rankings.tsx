import { useEffect, useState } from 'react';
import { EmptyState, StatusMessage } from '@hentai-park/design-system';
import { ApiError, allPages, api } from './api.js';
import { categoryLabels } from './browse-ui.js';
import { CoverImage } from './cover-image.js';
import { preferenceKey, rankingSearchChoices, rankingTarget, RankingSearchPicker, searchDestination } from './ranking-search.js';
import { usePreferences } from './preferences.js';
import { pluginText, t } from './i18n.js';

function message(error: unknown) {
  return error instanceof ApiError
    ? (error.code ? error.code + '：' : '') + error.message
    : error instanceof Error
      ? error.message
      : t('请求失败');
}

const rankingCache = new Map<string, unknown>();
function useRankingQuery<T>(load: (signal: AbortSignal) => Promise<T>, identity: string) {
  const [state, setState] = useState<{ data?: T; loading: boolean; error?: unknown }>(() => ({
    data: rankingCache.get(identity) as T | undefined,
    loading: !rankingCache.has(identity),
  }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    const cached = rankingCache.get(identity) as T | undefined;
    setState({ data: cached, loading: cached === undefined });
    void load(control.signal)
      .then((data) => {
        rankingCache.set(identity, data);
        while (rankingCache.size > 128) rankingCache.delete(rankingCache.keys().next().value!);
        if (!control.signal.aborted) setState({ data, loading: false });
      })
      .catch((error) => {
        if (!control.signal.aborted) setState((previous) => ({ data: cached ?? previous.data, error, loading: false }));
      });
    return () => control.abort();
  }, [identity, attempt]);
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}

function jump(event: React.MouseEvent, href: string, navigate: (to: string) => void) {
  if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    navigate(href);
  }
}

export function RankingsPage({ search, navigate }: { search: string; navigate: (to: string, replace?: boolean) => void }) {
  const params = new URLSearchParams(search);
  const categoryFilter = params.get('category') ?? '';
  const source = params.get('source') ?? '';
  const board = params.get('board') ?? '';
  const cursor = params.get('cursor') ?? '';
  const rawOptions = params.get('options') ?? '';

  let options: Record<string, unknown> = {};
  let optionError = '';
  try {
    if (rawOptions) {
      const value: unknown = JSON.parse(rawOptions);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid');
      options = value as Record<string, unknown>;
    }
  } catch {
    optionError = t('URL 中的榜单选项无效，请重新选择条件。');
  }

  const [draftCategory, setDraftCategory] = useState(categoryFilter);
  const [draftSource, setDraftSource] = useState(source);
  const [draftBoard, setDraftBoard] = useState(board);
  const [draftOptions, setDraftOptions] = useState(options);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    window.addEventListener('hp:server-update', changed);
    return () => window.removeEventListener('hp:server-update', changed);
  }, []);

  useEffect(() => {
    setDraftCategory(categoryFilter);
    setDraftSource(source);
    setDraftBoard(board);
    setDraftOptions(options);
  }, [categoryFilter, source, board, rawOptions]);

  const sources = useRankingQuery(() => allPages(api.sources), 'sources:' + revision);
  const allEligible = (sources.data ?? []).filter(
    (item) => item.installed !== false && item.enabled && Array.isArray(item.manifest?.rankings) && item.manifest.rankings.length,
  );
  const availableCategories = [
    ...new Set(
      allEligible.flatMap((item) => {
        const cat = String(item.manifest?.category ?? '');
        const boards = Array.isArray(item.manifest?.rankings) ? (item.manifest.rankings as Array<{ category?: string }>) : [];
        return [cat, ...boards.map((b) => b.category ?? '')].filter(Boolean);
      }),
    ),
  ];
  const eligible = draftCategory
    ? allEligible.filter((item) => {
        if (String(item.manifest?.category ?? '') === draftCategory) return true;
        const boards = Array.isArray(item.manifest?.rankings) ? (item.manifest.rankings as Array<{ category?: string }>) : [];
        return boards.some((b) => b.category === draftCategory);
      })
    : allEligible;

  const declarations = (key: string) => {
    const value = allEligible.find((item) => item.source === key)?.manifest?.rankings;
    const list = Array.isArray(value)
      ? (value as Array<{ key: string; label: string; metric?: string; category?: string }>)
      : [];
    return draftCategory ? list.filter((b) => !b.category || b.category === draftCategory) : list;
  };

  const openRanking = (
    nextSource: string,
    nextBoard: string,
    nextCategory: string,
    nextOptions: Record<string, unknown> = {},
  ) => {
    if (!nextSource || !nextBoard) return;
    navigate(
      '/rankings?source=' +
        encodeURIComponent(nextSource) +
        '&board=' +
        encodeURIComponent(nextBoard) +
        (nextCategory ? '&category=' + encodeURIComponent(nextCategory) : '') +
        (Object.keys(nextOptions).length ? '&options=' + encodeURIComponent(JSON.stringify(nextOptions)) : ''),
      true,
    );
  };

  // Auto-select the first eligible source & board when entering /rankings without explicit selection.
  useEffect(() => {
    if (source && board) return;
    if (!eligible.length) return;
    const pickedSource = (source && eligible.some((item) => item.source === source) ? source : eligible[0]!.source);
    const pickedBoard = declarations(pickedSource)[0]?.key ?? '';
    if (pickedSource && pickedBoard) {
      openRanking(pickedSource, pickedBoard, draftCategory);
    }
  }, [source, board, eligible.length, draftCategory]);

  const activeSourceManifest = allEligible.find((item) => item.source === source)?.manifest ?? {};
  const activeBoard = (Array.isArray(activeSourceManifest.rankings) ? activeSourceManifest.rankings as Array<{key:string;label:string;metric?:string;category?:string}> : []).find(item=>item.key===board);
  const prefs = usePreferences();
  const activeCategory = activeBoard?.category || String(activeSourceManifest.category ?? '');
  const searchSites = rankingSearchChoices(sources.data ?? [],activeCategory,prefs.settings.homeSourceOrder);
  const searchTarget = rankingTarget(prefs.settings[preferenceKey(activeCategory)],searchSites);

  const optionState = useRankingQuery(
    (signal) => (draftSource && draftBoard ? api.rankingOptions(draftSource, draftBoard, signal) : Promise.resolve(null)),
    JSON.stringify(['options', draftSource, draftBoard, revision]),
  );
  const results = useRankingQuery(
    (signal) =>
      source && board && !optionError
        ? api.rankings({ source, board, options: rawOptions || undefined, cursor: cursor || undefined, limit: 24 }, signal)
        : Promise.resolve(null),
    JSON.stringify(['rows', source, board, rawOptions, cursor, revision]),
  );

  const target = (nextCursor?: string) =>
    '/rankings?source=' +
    encodeURIComponent(source) +
    '&board=' +
    encodeURIComponent(board) +
    (draftCategory ? '&category=' + encodeURIComponent(draftCategory) : '') +
    (rawOptions ? '&options=' + encodeURIComponent(rawOptions) : '') +
    (nextCursor ? '&cursor=' + encodeURIComponent(nextCursor) : '');

  const external = (url: string | undefined) => {
    try {
      const value = new URL(url ?? '');
      return value.protocol === 'https:' && !value.username && !value.password ? value.href : undefined;
    } catch {
      return undefined;
    }
  };

  return (
    <>
      <section className="page-header">
        <div>
          <h1>{t('排行榜')}</h1>
        </div>
      </section>

      {sources.error ? (
        <StatusMessage tone="danger" title={t('榜单站点读取失败')}>
          {message(sources.error)}
          <button className="chip" onClick={sources.retry}>
            {t('重试站点')}
          </button>
        </StatusMessage>
      ) : null}

      {availableCategories.length > 1 ? (
        <div className="search-scope-rail" style={{ marginBottom: 10 }} role="tablist" aria-label={t('内容分类')}>
          <button
            type="button"
            role="tab"
            aria-selected={!draftCategory}
            className={`chip ${!draftCategory ? 'active' : ''}`}
            onClick={() => {
              setDraftCategory('');
              const firstSrc = allEligible[0];
              if (firstSrc) {
                const bds = (firstSrc.manifest?.rankings as Array<{ key: string }> | undefined) ?? [];
                const nextBoard = bds[0]?.key ?? '';
                setDraftSource(firstSrc.source);
                setDraftBoard(nextBoard);
                setDraftOptions({});
                openRanking(firstSrc.source, nextBoard, '');
              }
            }}
          >
            {t('全部')}
          </button>
          {availableCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={draftCategory === cat}
              className={`chip ${draftCategory === cat ? 'active' : ''}`}
              onClick={() => {
                setDraftCategory(cat);
                const firstSrc = allEligible.find(
                  (item) =>
                    String(item.manifest?.category ?? '') === cat ||
                    ((item.manifest?.rankings as Array<{ category?: string }> | undefined) ?? []).some((b) => b.category === cat),
                );
                if (firstSrc) {
                  setDraftSource(firstSrc.source);
                  const bds = (firstSrc.manifest?.rankings as Array<{ key: string; category?: string }> | undefined) ?? [];
                  const nextBoard = (bds.find((b) => !b.category || b.category === cat) ?? bds[0])?.key ?? '';
                  if (draftSource !== firstSrc.source || draftBoard !== nextBoard) setDraftOptions({});
                  setDraftBoard(nextBoard);
                  openRanking(firstSrc.source, nextBoard, cat);
                }
              }}
            >
              {t(categoryLabels[cat] ?? cat)}
            </button>
          ))}
        </div>
      ) : null}

      {eligible.length > 0 ? (
        <div className="rankings-filter-bar" aria-label={t('榜单条件')}>
          <div className="search-scope-rail" role="group" aria-label={t('榜单站点')}>
            {eligible.map((item) => {
              const active = draftSource === item.source;
              return (
                <button
                  key={item.source}
                  type="button"
                  className={`chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    const nextBoard = declarations(item.source)[0]?.key ?? '';
                    setDraftSource(item.source);
                    setDraftBoard(nextBoard);
                    setDraftOptions({});
                    openRanking(item.source, nextBoard, draftCategory);
                  }}
                >
                  {pluginText(item.manifest ?? {}, String(item.manifest?.name ?? item.source))}
                </button>
              );
            })}
          </div>

          {declarations(draftSource).length > 1 ? (
            <div className="search-scope-rail" role="group" aria-label={t('榜单')}>
              {declarations(draftSource).map((item) => {
                const active = draftBoard === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`chip ${active ? 'active' : ''}`}
                    aria-pressed={active}
                    onClick={() => {
                      setDraftBoard(item.key);
                      setDraftOptions({});
                      openRanking(draftSource, item.key, draftCategory);
                    }}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {optionState.loading && draftBoard ? <p role="status" className="muted" style={{ margin: 0 }}>{t('正在加载榜单选项')}</p> : null}
          {optionState.error ? (
            <StatusMessage tone="danger" title={t('榜单选项读取失败')}>
              {message(optionState.error)}
              <button className="chip" type="button" onClick={optionState.retry}>
                {t('重试榜单选项')}
              </button>
            </StatusMessage>
          ) : null}
          {(optionState.data?.items ?? []).length > 0 ? (
            <div className="rankings-dynamic-options">
              {(optionState.data?.items ?? []).map((item) => (
                <label key={item.key} className="rankings-option-field">
                  <span>{item.label}</span>
                  <select
                    aria-label={t('榜单选项：') + item.label}
                    value={String(draftOptions[item.key] ?? item.default ?? '')}
                    onChange={(event) => {
                      const selected = item.values.find((value) => String(value.value) === event.target.value);
                      const nextOpts = { ...draftOptions };
                      if (selected) nextOpts[item.key] = selected.value;
                      else delete nextOpts[item.key];
                      setDraftOptions(nextOpts);
                      openRanking(draftSource, draftBoard, draftCategory, nextOpts);
                    }}
                  >
                    <option value="">{t('来源默认')}</option>
                    {item.values.map((value) => (
                      <option key={String(value.value)} value={String(value.value)}>
                        {value.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {optionError ? (
        <StatusMessage tone="danger" title={t('榜单条件无效')}>
          {optionError}
        </StatusMessage>
      ) : null}
      {activeBoard ? (
        <div className="section-header">
          <h2>{pluginText(activeSourceManifest, activeBoard.label)}</h2>
          {activeCategory && <RankingSearchPicker category={activeCategory} sites={searchSites}/>}
          <span>{activeBoard.metric ?? ''}</span>
        </div>
      ) : null}
      {!source || !board ? <EmptyState title={t('选择榜单')} detail={t('选择已启用站点及它声明的榜单，再查看真实排名。')} /> : null}
      {results.loading && source && board ? <p role="status">{t('正在加载榜单')}</p> : null}
      {results.error ? (
        <StatusMessage tone="danger" title={t('榜单读取失败')}>
          {message(results.error)}
          <button className="chip" onClick={results.retry}>
            {t('重试榜单')}
          </button>
        </StatusMessage>
      ) : null}

      {results.data?.items.length ? (
        <div className="work-grid" aria-label={t('榜单结果')}>
          {results.data.items.map((item, index) => {
            const original = external(item.url);
            const workHref =
              item.kind === 'work' && item.workId && activeSourceManifest.rankingOnly !== true
                ? '/work/' + [item.source, item.workId].map(encodeURIComponent).join('/')
                : undefined;
            const searchHref =
              item.kind === 'seller'
                ? undefined
                : prefs.ready && activeBoard && !sources.loading && !sources.error
                  ? searchDestination(item.keyword ?? item.title, searchTarget, true)
                  : undefined;
            const primaryHref = workHref ?? searchHref;
            const rankBadgeColor =
              item.rank === 1 ? '#d97706' : item.rank === 2 ? '#64748b' : item.rank === 3 ? '#b45309' : undefined;

            return (
              <article
                className="work-card browse-cover-card"
                key={JSON.stringify([item.source, item.kind, item.workId ?? item.url ?? item.keyword ?? item.title, index])}
              >
                <div className="browse-cover-frame cover" style={{ aspectRatio: item.kind === 'actress' ? '1 / 1' : '3 / 4' }}>
                  {item.coverAuthorization ? (
                    <CoverImage authorization={item.coverAuthorization} alt={item.title} className="cover-image" allowUnblur />
                  ) : (
                    <div className="image-placeholder" style={{ fontSize: 26, fontWeight: 800 }}>
                      #{item.rank}
                    </div>
                  )}
                  {primaryHref ? (
                    <a
                      href={primaryHref}
                      className="browse-cover-link"
                      onClick={(e) => jump(e, primaryHref, navigate)}
                    >
                      <div className="browse-cover-top-badges">
                        <span
                          className="browse-badge ranking-rank-num"
                          style={rankBadgeColor ? { background: rankBadgeColor, color: '#fff', justifyContent: 'center' } : { justifyContent: 'center' }}
                        >
                          #{item.rank}
                        </span>
                      </div>
                      <div className="browse-cover-bottom-scrim">
                        <span>{{ work: t('作品'), actress: t('人物'), seller: t('卖家') }[item.kind]}</span>
                        {item.metricText ? <span>{item.metricText}</span> : null}
                      </div>
                    </a>
                  ) : null}
                </div>
                <div className="browse-card-body work-meta">
                  <h3 className="browse-card-title">
                    {primaryHref ? (
                      <a href={primaryHref} onClick={(e) => jump(e, primaryHref, navigate)}>
                        {item.title}
                      </a>
                    ) : (
                      item.title
                    )}
                  </h3>
                  {item.subtitle ? <p className="browse-card-subtitle">{item.subtitle}</p> : null}
                  {workHref && searchHref ? (
                    <div className="action-row" style={{ marginTop: 6, marginBottom: 0 }}>
                      <a className="chip" href={searchHref} onClick={(e) => jump(e, searchHref, navigate)}>
                        {searchTarget ? t('搜索') : t('跨站搜索')}
                      </a>
                    </div>
                  ) : original ? (
                    <div className="action-row" style={{ marginTop: 6, marginBottom: 0 }}>
                      <a className="chip" href={original} target="_blank" rel="noopener noreferrer">
                        {t('打开原站')}
                      </a>
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : results.data && !results.loading ? (
        <EmptyState title={t('榜单暂无结果')} detail={t('当前条件没有返回条目，可修改条件重试。')} />
      ) : null}

      <nav className="action-row" aria-label={t('榜单分页')}>
        {cursor ? (
          <a className="chip" href={target()} onClick={(event) => jump(event, target(), navigate)}>
            {t('返回榜单首页')}
          </a>
        ) : null}
        {results.data?.page?.nextCursor ? (
          <a
            className="chip"
            href={target(results.data.page.nextCursor)}
            onClick={(event) => jump(event, target(results.data!.page!.nextCursor!), navigate)}
          >
            {t('下一页榜单')}
          </a>
        ) : null}
      </nav>
    </>
  );
}
