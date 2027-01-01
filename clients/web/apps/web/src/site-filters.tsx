import { useState } from 'react';
import { categoryLabels, domainOrder } from './browse-ui.js';
import { t } from './i18n.js';

export function categoryTitle(id: string) {
  return Object.hasOwn(categoryLabels, id) ? t(categoryLabels[id]!) : id;
}

export function useSiteFilters<T>(
  rows: T[],
  categoryOf: (row: T) => string,
  keywords: (row: T) => unknown[],
  disabled: boolean,
  onChange?: () => void,
) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const term = query.trim().toLowerCase();
  const categories = new Set(rows.map(categoryOf));
  if (category) categories.add(category);
  const orderedCategories = [
    ...domainOrder.filter((id) => categories.has(id)),
    ...Array.from(categories).filter((id) => !domainOrder.includes(id)).sort(),
  ];
  const visible = rows.filter((row) => {
    const id = categoryOf(row);
    return (
      (!category || category === id) &&
      (!term ||
        [...keywords(row), id, categoryTitle(id)].some((text) =>
          String(text ?? '')
            .toLowerCase()
            .includes(term),
        ))
    );
  });
  const reset = () => {
    setQuery('');
    setCategory('');
    onChange?.();
  };
  const active = Boolean(category || term);
  const controls = (
    <div className="site-filters-stack">
      <div className="site-filters-search-row">
        <div className="search-scope-filter-input site-filters-input-wrap">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            type="search"
            placeholder={t('搜索站点')}
            aria-label={t('搜索站点')}
            disabled={disabled}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              onChange?.();
            }}
          />
          {query ? (
            <button
              type="button"
              className="search-scope-clear-mini"
              aria-label={t('清除输入')}
              onClick={() => {
                setQuery('');
                onChange?.();
              }}
            >
              ×
            </button>
          ) : null}
        </div>
        <span className="muted tabular-num site-filters-count" role="status">
          {visible.length ? `${visible.length} / ${rows.length}` : t('没有找到')}
        </span>
      </div>
      {orderedCategories.length > 1 ? (
        <div className="search-scope-rail" role="tablist" aria-label={t('全部分类')}>
          <button
            type="button"
            role="tab"
            aria-selected={!category}
            className={`chip ${!category ? 'active' : ''}`}
            disabled={disabled}
            onClick={() => {
              setCategory('');
              onChange?.();
            }}
          >
            {t('全部分类')}
          </button>
          {orderedCategories.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={category === id}
              className={`chip ${category === id ? 'active' : ''}`}
              disabled={disabled}
              onClick={() => {
                setCategory(id);
                onChange?.();
              }}
            >
              {categoryTitle(id)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
  return { visible, controls, active, reset };
}
