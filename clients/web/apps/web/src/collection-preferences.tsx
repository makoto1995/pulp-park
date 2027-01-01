import { useMemo, useState, useEffect } from 'react';
import { AdaptiveSheet, confirmAction } from '@hentai-park/design-system';
import { languages } from '@hentai-park/domain-model';
import { allPages, api, type Source } from './api.js';
import { categoryLabels, domainOrder } from './browse-ui.js';
import { t } from './i18n.js';
import { useBackDismissable } from './native.js';

export function CollectionPreferences({
  settings,
  onChange,
  kind,
  disabled = false,
  hideLegend = false,
}: {
  settings: Record<string, unknown>;
  onChange: (patch: Record<string, string[]>) => void;
  kind: 'home' | 'sources' | 'languages';
  disabled?: boolean;
  hideLegend?: boolean;
}) {
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [siteQuery, setSiteQuery] = useState('');
  useBackDismissable(sheetOpen, () => setSheetOpen(false));

  useEffect(() => {
    if (kind === 'sources') {
      void allPages(api.sources)
        .then(setSources)
        .catch((err) => setError(String(err.message)));
    }
  }, [kind]);

  const key = kind === 'home' ? 'homeCategories' : kind === 'sources' ? 'aggregateExcluded' : 'translateTargets';
  const selected = Array.isArray(settings[key]) ? (settings[key] as string[]) : [];
  const order = Array.isArray(settings.domainOrder) ? (settings.domainOrder as string[]) : [];
  const domains = [...order.filter((value) => domainOrder.includes(value)), ...domainOrder.filter((value) => !order.includes(value))];

  const choices: Array<[string, string]> =
    kind === 'home'
      ? domains.map((id) => [id, t(categoryLabels[id] ?? id)])
      : kind === 'sources'
        ? sources.map((source) => [source.source, String(source.manifest?.name ?? source.source)])
        : Object.entries(languages).map(([, info]) => [info.translationId, t(info.name)]);

  const move = (index: number, direction: number) => {
    const next = [...domains];
    [next[index], next[index + direction]] = [next[index + direction]!, next[index]!];
    onChange({ domainOrder: next });
  };

  const chosen = kind === 'home' && !selected.length ? domains : selected;
  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...new Set([...chosen, id])] : chosen.filter((value) => value !== id);
    if (kind === 'home') {
      if (!next.length) return;
      const categories = domains.filter((value) => next.includes(value));
      onChange({ homeCategories: categories.length === domains.length ? [] : categories });
    } else {
      onChange({ [key]: next });
    }
  };

  const resetOrder = async () => {
    const confirmed = await confirmAction({
      title: t('恢复默认顺序'),
      description: t('将替换当前手动排列的分类顺序，是否继续？'),
      confirmLabel: t('恢复'),
    });
    if (confirmed) onChange({ domainOrder: [...domainOrder] });
  };

  const filteredSources = useMemo(() => {
    const q = siteQuery.trim().toLowerCase();
    if (!q) return choices;
    return choices.filter(([id, label]) => label.toLowerCase().includes(q) || id.toLowerCase().includes(q));
  }, [choices, siteQuery]);

  if (kind === 'languages') {
    return (
      <div className="collection-pref-section">
        {!hideLegend ? <h3 className="settings-inline-heading">{t('搜索翻译目标语言')}</h3> : null}
        <div className="multi-pill-group" role="group" aria-label={t('搜索翻译目标语言')}>
          {choices.map(([id, label]) => {
            const checked = chosen.includes(id);
            return (
              <button
                key={id}
                type="button"
                className={`chip ${checked ? 'active' : ''}`}
                aria-pressed={checked}
                disabled={disabled}
                onClick={() => toggle(id, !checked)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (kind === 'sources') {
    return (
      <div className="collection-pref-section">
        <button
          type="button"
          className="settings-nav-row clickable-list-row"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
        >
          <span>{t('排除聚合搜索站点')}</span>
          <span className="settings-nav-row-meta">
            <span className="muted tabular-num">
              {selected.length > 0 ? t('{count} 站', { count: selected.length }) : '0'}
            </span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </span>
        </button>
        {error ? <p role="status">{error}</p> : null}

        <AdaptiveSheet
          open={sheetOpen}
          title={t('排除聚合搜索站点')}
          closeLabel={t('关闭')}
          onClose={() => setSheetOpen(false)}
        >
          <div className="search-scope-sheet">
            <div className="search-scope-summary-bar">
              <span className="muted tabular-num">
                {t('已选 {active} / {total}', { active: selected.length, total: choices.length })}
              </span>
              {selected.length > 0 ? (
                <button type="button" className="chip ghost-button" onClick={() => onChange({ [key]: [] })}>
                  {t('清空')}
                </button>
              ) : null}
            </div>
            {choices.length > 8 ? (
              <div className="search-scope-filter-input">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  type="search"
                  value={siteQuery}
                  onChange={(e) => setSiteQuery(e.target.value)}
                  placeholder={t('筛选站点名称')}
                  aria-label={t('筛选站点名称')}
                />
                {siteQuery ? (
                  <button type="button" className="search-scope-clear-mini" aria-label={t('清除输入')} onClick={() => setSiteQuery('')}>
                    ×
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="search-scope-grid">
              {filteredSources.map(([id, label]) => {
                const checked = chosen.includes(id);
                return (
                  <label key={id} className={`search-scope-option ${checked ? 'is-selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={(event) => toggle(id, event.target.checked)}
                    />
                    <span title={label}>{label}</span>
                  </label>
                );
              })}
            </div>
            <div className="search-scope-sheet-footer">
              <button type="button" className="primary-link" onClick={() => setSheetOpen(false)}>
                {t('完成')}
              </button>
            </div>
          </div>
        </AdaptiveSheet>
      </div>
    );
  }

  return (
    <fieldset className={'collection-pref-group is-' + kind} disabled={disabled}>
      {!hideLegend ? <legend>{t('首页内容与顺序')}</legend> : null}
      {error ? <p role="status">{error}</p> : null}
      <div className="order-pref-toolbar">
        <button
          type="button"
          className="chip"
          disabled={domains.every((d, i) => d === domainOrder[i])}
          onClick={() => void resetOrder()}
        >
          {t('恢复默认顺序')}
        </button>
      </div>
      <div className="order-pref-list">
        {choices.map(([id, label], index) => (
          <div className="order-pref-row" key={id}>
            <label className="settings-inline-check">
              <input
                type="checkbox"
                checked={chosen.includes(String(id))}
                disabled={chosen.length === 1 && chosen[0] === id}
                onChange={(event) => toggle(String(id), event.target.checked)}
              />
              {label}
            </label>
            <div className="order-pref-btns">
              <button
                type="button"
                className="chip"
                disabled={index === 0}
                aria-label={label + ' ' + t('上移')}
                onClick={() => move(index, -1)}
              >
                {t('上移')}
              </button>
              <button
                type="button"
                className="chip"
                disabled={index === domains.length - 1}
                aria-label={label + ' ' + t('下移')}
                onClick={() => move(index, 1)}
              >
                {t('下移')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
