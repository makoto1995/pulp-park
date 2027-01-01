import { useContext, useEffect, useMemo, useState } from 'react';
import { sourceProtocol } from '@hentai-park/domain-model';
import { allPages, api, type Source } from './api.js';
import { SourceCatalog } from './app/app-context.js';
import { categoryLabels, domainOrder, mediaLabels } from './browse-ui.js';
import { pluginText, t } from './i18n.js';
import { useSharedState } from './native.js';
import {
  isSearchableSource,
  saveSearchScope,
  sourceMatchesMediaKind,
} from './search-scope-prefs.js';

const MATCH_SCOPES = [
  ['all', '全部内容'],
  ['title', '标题'],
  ['summary', '简介'],
  ['id', '编号'],
  ['link', '链接'],
  ['metadata', '资料'],
] as const;

export function SearchScope({
  navigate,
  excluded = [],
  onDone,
}: {
  navigate: (url: string, replace?: boolean) => void;
  excluded?: string[];
  onDone?: () => void;
}) {
  const catalog = useContext(SourceCatalog);
  const shared = useSharedState();
  const [fallbackSources, setFallbackSources] = useState<Source[]>([]);
  const [error, setError] = useState('');
  const [siteFilter, setSiteFilter] = useState('');

  useEffect(() => {
    if (catalog.data?.length) return;
    let live = true;
    void allPages(api.sources)
      .then((value) => {
        if (live) setFallbackSources(value);
      })
      .catch((reason) => {
        if (live) setError(String(reason instanceof Error ? reason.message : reason));
      });
    return () => {
      live = false;
    };
  }, [catalog.data]);

  const sources = catalog.data?.length ? catalog.data : fallbackSources;
  const current = new URLSearchParams(window.location.search);
  const currentScope = current.get('scope') || 'all';
  const currentCategory = current.get('category') ?? '';
  const currentMediaKind = current.get('mediaKind') ?? '';
  const singleSource = current.get('source') ?? '';
  const selected = current.getAll('sources').length
    ? current.getAll('sources')
    : singleSource
      ? [singleSource]
      : [];

  const searchableAll = useMemo(
    () =>
      sources.filter(
        (item) => isSearchableSource(item, currentScope) && !excluded.includes(item.source),
      ),
    [sources, currentScope, excluded],
  );

  const availableCategories = useMemo(() => {
    const present = new Set(searchableAll.map((item) => String(item.manifest?.category ?? 'other')));
    return [
      ...domainOrder.filter((cat) => present.has(cat)),
      ...[...present].filter((cat) => !domainOrder.includes(cat)).sort(),
    ];
  }, [searchableAll]);

  const filteredByFacet = useMemo(
    () =>
      searchableAll.filter((item) => {
        if (currentCategory && String(item.manifest?.category ?? 'other') !== currentCategory) return false;
        if (currentMediaKind && !sourceMatchesMediaKind(item, currentMediaKind)) return false;
        return true;
      }),
    [searchableAll, currentCategory, currentMediaKind],
  );

  const visibleSources = useMemo(() => {
    const q = siteFilter.trim().toLowerCase();
    if (!q) return filteredByFacet;
    return filteredByFacet.filter((item) => {
      const label = pluginText(item.manifest ?? {}, String(item.manifest?.name ?? item.source)).toLowerCase();
      return label.includes(q) || item.source.toLowerCase().includes(q);
    });
  }, [filteredByFacet, siteFilter]);

  const applyChanges = (patch: {
    sources?: string[];
    category?: string;
    mediaKind?: string;
    scope?: string;
    clearSingleSource?: boolean;
  }) => {
    const next = new URLSearchParams(window.location.search);
    next.delete('cursor');
    next.delete('all');

    const nextSources = patch.sources !== undefined ? patch.sources : selected;
    const nextCategory = patch.category !== undefined ? patch.category : currentCategory;
    const nextMediaKind = patch.mediaKind !== undefined ? patch.mediaKind : currentMediaKind;
    const nextScope = patch.scope !== undefined ? patch.scope : currentScope;

    if (patch.sources !== undefined || patch.clearSingleSource) {
      next.delete('sources');
      next.delete('source');
      for (const item of nextSources) {
        if (item) next.append('sources', item);
      }
    }
    if (patch.category !== undefined) {
      next.delete('category');
      if (nextCategory) next.set('category', nextCategory);
    }
    if (patch.mediaKind !== undefined) {
      next.delete('mediaKind');
      if (nextMediaKind) next.set('mediaKind', nextMediaKind);
    }
    if (patch.scope !== undefined) {
      if (!nextScope || nextScope === 'all') next.delete('scope');
      else next.set('scope', nextScope);
    }

    saveSearchScope(
      {
        sources: nextSources,
        category: nextCategory || undefined,
        mediaKind: nextMediaKind || undefined,
        scope: nextScope && nextScope !== 'all' ? nextScope : undefined,
      },
      shared.incognito === true,
    );

    const qs = next.toString();
    navigate(qs ? '/search?' + qs : '/search', true);
  };

  const resetAllSources = () => {
    const next = new URLSearchParams(window.location.search);
    next.delete('cursor');
    next.delete('sources');
    next.delete('source');
    next.delete('category');
    next.delete('mediaKind');
    next.delete('scope');
    next.delete('all');
    saveSearchScope(null, shared.incognito === true);
    const qs = next.toString();
    navigate(qs ? '/search?' + qs : '/search', true);
  };

  const hasCustomScope = Boolean(selected.length || currentCategory || currentMediaKind || currentScope !== 'all');
  const activeCount = selected.length
    ? selected.filter((id) => searchableAll.some((item) => item.source === id)).length
    : filteredByFacet.length;

  return (
    <div className="search-scope-sheet">
      <div className="search-scope-summary-bar">
        <span className="muted tabular-num">
          {t('将搜索 {active} / {total} 个已启用站点', {
            active: activeCount,
            total: searchableAll.length,
          })}
        </span>
        {hasCustomScope ? (
          <button type="button" className="chip ghost-button" onClick={resetAllSources}>
            {t('恢复全部站点')}
          </button>
        ) : null}
      </div>

      <section className="scope-sheet-section">
        <h3>{t('内容分类')}</h3>
        <div className="search-scope-rail" role="group" aria-label={t('内容分类')}>
          <button
            type="button"
            className={`chip ${!currentCategory ? 'active' : ''}`}
            aria-pressed={!currentCategory}
            onClick={() => applyChanges({ category: '', clearSingleSource: Boolean(singleSource) })}
          >
            {t('全部分类')}
          </button>
          {availableCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`chip ${currentCategory === cat ? 'active' : ''}`}
              aria-pressed={currentCategory === cat}
              onClick={() => applyChanges({ category: cat, clearSingleSource: Boolean(singleSource) })}
            >
              {t(categoryLabels[cat] ?? cat)}
            </button>
          ))}
        </div>
      </section>

      <section className="scope-sheet-section">
        <h3>{t('媒体类型')}</h3>
        <div className="search-scope-rail" role="group" aria-label={t('媒体类型')}>
          <button
            type="button"
            className={`chip ${!currentMediaKind ? 'active' : ''}`}
            aria-pressed={!currentMediaKind}
            onClick={() => applyChanges({ mediaKind: '', clearSingleSource: Boolean(singleSource) })}
          >
            {t('全部')}
          </button>
          {sourceProtocol.mediaKinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`chip ${currentMediaKind === kind ? 'active' : ''}`}
              aria-pressed={currentMediaKind === kind}
              onClick={() => applyChanges({ mediaKind: kind, clearSingleSource: Boolean(singleSource) })}
            >
              {t(mediaLabels[kind] ?? kind)}
            </button>
          ))}
        </div>
      </section>

      <section className="scope-sheet-section">
        <div className="search-scope-sites-head">
          <h3>
            {t('指定站点')}
            {selected.length ? <span className="muted tabular-num"> · {selected.length}</span> : null}
          </h3>
          <div className="search-scope-sites-actions">
            {filteredByFacet.length > 0 && selected.length < filteredByFacet.length ? (
              <button
                type="button"
                className="chip ghost-button"
                onClick={() => applyChanges({ sources: filteredByFacet.map((item) => item.source) })}
              >
                {t('全选当前')}
              </button>
            ) : null}
            {selected.length > 0 ? (
              <button
                type="button"
                className="chip ghost-button"
                onClick={() => applyChanges({ sources: [] })}
              >
                {t('不限站点')}
              </button>
            ) : null}
          </div>
        </div>

        {filteredByFacet.length > 8 ? (
          <div className="search-scope-filter-input">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={siteFilter}
              onChange={(event) => setSiteFilter(event.target.value)}
              placeholder={t('筛选站点名称')}
              aria-label={t('筛选站点名称')}
            />
            {siteFilter ? (
              <button
                type="button"
                className="search-scope-clear-mini"
                aria-label={t('清除输入')}
                onClick={() => setSiteFilter('')}
              >
                ×
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="search-scope-grid">
          {visibleSources.map((item) => {
            const checked = selected.includes(item.source);
            const label = pluginText(item.manifest ?? {}, String(item.manifest?.name ?? item.source));
            return (
              <label key={item.source} className={`search-scope-option ${checked ? 'is-selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => {
                    const nextList = event.target.checked
                      ? [...new Set([...selected, item.source])]
                      : selected.filter((value) => value !== item.source);
                    applyChanges({ sources: nextList });
                  }}
                />
                <span title={label}>{label}</span>
              </label>
            );
          })}
          {!visibleSources.length ? (
            <p className="muted" style={{ margin: '6px 0', gridColumn: '1 / -1' }}>
              {t('当前条件下没有可搜索站点')}
            </p>
          ) : null}
        </div>
      </section>

      <section className="scope-sheet-section">
        <h3>{t('匹配字段')}</h3>
        <div className="search-scope-rail" role="group" aria-label={t('匹配字段')}>
          {MATCH_SCOPES.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`chip ${currentScope === value ? 'active' : ''}`}
              aria-pressed={currentScope === value}
              onClick={() => applyChanges({ scope: value })}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </section>

      {error ? <p role="alert">{error}</p> : null}

      {onDone ? (
        <div className="search-scope-sheet-footer">
          <button type="button" className="primary-link" onClick={onDone}>
            {t('完成')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
