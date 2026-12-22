import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { showToast } from '@hentai-park/design-system';
import { api, type Source, type Subscription } from './api.js';
import { SourceCatalog, navigateClick } from './app/app-context.js';
import { SourceAvatar } from './home-source.js';
import { pluginText, t } from './i18n.js';
import { errorMessage } from './page-ui.js';
import { SourceAccountSheet } from './shared/source-account-sheet.js';

export type FilterValueDef = { value: string | number | boolean; label: string };
export type FilterFieldDef = {
  key: string;
  label?: string;
  type?: string;
  default?: unknown;
  dynamic?: boolean;
  dependsOn?: string[];
  values?: FilterValueDef[];
  options?: FilterValueDef[];
  min?: number;
  max?: number;
};
export type FeedDef = {
  key: string;
  label?: string;
  options?: FilterFieldDef[];
  commonFilters?: Record<string, { range?: boolean | string[]; sort?: boolean | string[] }>;
};
export type SubscriptionDimensionDef = { key: string; label?: string; hint?: string };

export const SUBSCRIPTIONS_CHANGED_EVENT = 'hp:subscriptions-changed';

export function notifySubscriptionsChanged() {
  window.dispatchEvent(new CustomEvent(SUBSCRIPTIONS_CHANGED_EVENT));
}

export function canonicalPlainObject(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
    const val = (obj as Record<string, unknown>)[key];
    if (val === undefined || val === null || val === '') continue;
    if (Array.isArray(val)) {
      const cleanArr = val.filter((v) => v !== undefined && v !== null && v !== '');
      if (cleanArr.length) out[key] = cleanArr;
    } else if (typeof val === 'object') {
      const nested = canonicalPlainObject(val);
      if (Object.keys(nested).length) out[key] = nested;
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function splitFilterPayload(rawFilters?: string | Record<string, unknown>): {
  values: Record<string, unknown>;
  common: Record<string, unknown>;
} {
  let parsed: Record<string, unknown> = {};
  if (typeof rawFilters === 'string' && rawFilters.trim()) {
    try {
      const obj = JSON.parse(rawFilters) as unknown;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  } else if (rawFilters && typeof rawFilters === 'object' && !Array.isArray(rawFilters)) {
    parsed = rawFilters;
  }
  const { common: rawCommon, ...rest } = parsed;
  return {
    values: canonicalPlainObject(rest),
    common: canonicalPlainObject(rawCommon),
  };
}

export function describeFilterValues(
  manifest: Record<string, unknown> | undefined,
  defs: FilterFieldDef[] | undefined,
  values: Record<string, unknown>,
  common: Record<string, unknown>,
): string[] {
  const parts: string[] = [];
  const defList = Array.isArray(defs) ? defs : [];
  for (const key of Object.keys(values)) {
    const raw = values[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const field = defList.find((d) => d.key === key);
    const valList = Array.isArray(field?.values)
      ? field.values
      : Array.isArray(field?.options)
        ? field.options
        : [];
    const labelFor = (val: unknown) => {
      const hit = valList.find((item) => String(item.value) === String(val));
      const rawText = hit ? String(hit.label || hit.value) : String(val);
      return manifest ? pluginText(manifest, rawText) : rawText;
    };
    if (Array.isArray(raw)) {
      const joined = raw.map(labelFor).join('/');
      if (joined) parts.push(joined);
    } else if (typeof raw === 'boolean') {
      if (raw && field?.label) parts.push(manifest ? pluginText(manifest, field.label) : field.label);
    } else {
      parts.push(labelFor(raw));
    }
  }
  for (const [k, v] of Object.entries(common)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const entry = v as { min?: unknown; max?: unknown; order?: unknown };
    if (entry.min !== undefined || entry.max !== undefined) {
      parts.push(`${k}:${entry.min ?? ''}..${entry.max ?? ''}`);
    }
    if (entry.order) {
      parts.push(`${k}:${String(entry.order)}`);
    }
  }
  return parts;
}

export function buildFeedCondition(
  manifest: Record<string, unknown> | undefined,
  feedKey: string,
  rawOptions?: Record<string, unknown>,
  rawCommon?: Record<string, unknown>,
): { dimension: 'feed'; target: string; label: string } {
  const feeds = Array.isArray(manifest?.feeds) ? (manifest.feeds as FeedDef[]) : [];
  const feedDef = feeds.find((f) => f.key === feedKey);
  const options = canonicalPlainObject(rawOptions);
  const common = canonicalPlainObject(rawCommon);
  const payload: Record<string, unknown> = { feed: feedKey };
  if (Object.keys(options).length) payload.options = options;
  if (Object.keys(common).length) payload.common = common;
  const feedTitle = manifest ? pluginText(manifest, String(feedDef?.label || feedKey)) : String(feedDef?.label || feedKey);
  const extras = describeFilterValues(manifest, feedDef?.options, options, common);
  const label = (extras.length ? `${feedTitle} · ${extras.join(' · ')}` : feedTitle).slice(0, 128);
  return { dimension: 'feed', target: JSON.stringify(payload), label };
}

export function buildSearchCondition(
  manifest: Record<string, unknown> | undefined,
  keywordRaw: string,
  rawFilters?: Record<string, unknown>,
  rawCommon?: Record<string, unknown>,
): { dimension: 'search' | 'filter'; target: string; label: string } | undefined {
  const keyword = keywordRaw.trim();
  const filters = canonicalPlainObject(rawFilters);
  const common = canonicalPlainObject(rawCommon);
  const hasFilters = Object.keys(filters).length > 0;
  const hasCommon = Object.keys(common).length > 0;
  if (!keyword && !hasFilters && !hasCommon) return undefined;
  if (!hasFilters && !hasCommon) {
    return { dimension: 'search', target: keyword, label: keyword.slice(0, 128) };
  }
  const payload: Record<string, unknown> = { keyword, filters };
  if (hasCommon) payload.common = common;
  const searchDefs = Array.isArray(manifest?.searchFilters) ? (manifest.searchFilters as FilterFieldDef[]) : [];
  const extras = describeFilterValues(manifest, searchDefs, filters, common);
  const label = ([keyword, ...extras].filter(Boolean).join(' · ') || keyword || t('筛选条件')).slice(0, 128);
  return { dimension: 'filter', target: JSON.stringify(payload), label };
}

export function getUpdateDimensions(manifest: Record<string, unknown> | undefined): SubscriptionDimensionDef[] {
  const raw = (manifest?.updateSubscriptions as { dimensions?: SubscriptionDimensionDef[] } | undefined)?.dimensions;
  return Array.isArray(raw) ? raw : [];
}

export function hasUpdateDimension(manifest: Record<string, unknown> | undefined, dimension: string): boolean {
  const caps = (manifest?.capabilities ?? {}) as Record<string, unknown>;
  if (caps.subscriptionUpdates !== true) return false;
  return getUpdateDimensions(manifest).some((d) => d.key === dimension);
}

export function dimensionDisplayLabel(key: string, fallback?: string): string {
  switch (key) {
    case 'feed':
      return t('栏目与筛选');
    case 'search':
      return t('搜索关键词');
    case 'filter':
      return t('关键词与筛选');
    case 'posts':
      return t('原站关注 / 频道');
    case 'work':
      return t('连载追更');
    case 'code':
      return t('番号追更');
    case 'series':
      return t('系列更新');
    default:
      return fallback || key;
  }
}

export function formatConditionSummary(
  manifest: Record<string, unknown> | undefined,
  dimension: string,
  target: string,
): string {
  if (dimension === 'feed') {
    try {
      const data = JSON.parse(target) as { feed?: string; options?: Record<string, unknown>; common?: Record<string, unknown> };
      if (data && typeof data.feed === 'string') {
        return buildFeedCondition(manifest, data.feed, data.options, data.common).label;
      }
    } catch {
      /* ignore */
    }
    return target;
  }
  if (dimension === 'filter') {
    try {
      const data = JSON.parse(target) as { keyword?: string; filters?: Record<string, unknown>; common?: Record<string, unknown> };
      if (data && typeof data === 'object') {
        const built = buildSearchCondition(manifest, String(data.keyword ?? ''), data.filters, data.common);
        if (built) return built.label;
      }
    } catch {
      /* ignore */
    }
    return target;
  }
  return target;
}

export function subscriptionDestinationHref(
  item: Pick<Subscription, 'source' | 'dimension' | 'target'>,
  manifest?: Record<string, unknown>,
): string {
  const caps = (manifest?.capabilities ?? {}) as Record<string, unknown>;
  const encSource = encodeURIComponent(item.source);
  if (item.dimension === 'posts' && caps.subscription === true) {
    return '/channel/' + encSource + '?target=' + encodeURIComponent(item.target);
  }
  if (item.dimension === 'work' && caps.detail === true) {
    return '/work/' + encSource + '/' + encodeURIComponent(item.target);
  }
  if (item.dimension === 'feed') {
    try {
      const data = JSON.parse(item.target) as { feed?: string; options?: Record<string, unknown>; common?: Record<string, unknown> };
      if (data && typeof data.feed === 'string') {
        const params = new URLSearchParams({ feed: data.feed });
        const merged: Record<string, unknown> = { ...(data.options ?? {}) };
        if (data.common && Object.keys(data.common).length) merged.common = data.common;
        if (Object.keys(merged).length) params.set('filters', JSON.stringify(merged));
        return '/source/' + encSource + '?' + params.toString();
      }
    } catch {
      /* ignore */
    }
    return '/source/' + encSource;
  }
  if (item.dimension === 'search' || item.dimension === 'code') {
    return '/search?source=' + encSource + '&q=' + encodeURIComponent(item.target);
  }
  if (item.dimension === 'filter') {
    try {
      const data = JSON.parse(item.target) as { keyword?: string; filters?: Record<string, unknown>; common?: Record<string, unknown> };
      const params = new URLSearchParams({ source: item.source });
      if (data.keyword) params.set('q', data.keyword);
      const merged: Record<string, unknown> = { ...(data.filters ?? {}) };
      if (data.common && Object.keys(data.common).length) merged.common = data.common;
      if (Object.keys(merged).length) params.set('filters', JSON.stringify(merged));
      return '/search?' + params.toString();
    } catch {
      /* ignore */
    }
  }
  return '/source/' + encSource;
}

let cachedSubscriptions: Subscription[] | null = null;
let inflightSubscriptions: Promise<Subscription[]> | null = null;

async function fetchSubscriptionsShared(force = false): Promise<Subscription[]> {
  if (!force && cachedSubscriptions) return cachedSubscriptions;
  if (!force && inflightSubscriptions) return inflightSubscriptions;
  inflightSubscriptions = api
    .subscriptions({ limit: 200 })
    .then((res) => {
      cachedSubscriptions = res.items ?? [];
      return cachedSubscriptions;
    })
    .finally(() => {
      inflightSubscriptions = null;
    });
  return inflightSubscriptions;
}

export function useSubscriptionIndex() {
  const [items, setItems] = useState<Subscription[]>(cachedSubscriptions ?? []);
  const [ready, setReady] = useState(Boolean(cachedSubscriptions));

  const reload = useCallback(async (force = false) => {
    try {
      const list = await fetchSubscriptionsShared(force);
      setItems(list);
      setReady(true);
    } catch {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload(false);
    const onChange = () => void reload(true);
    window.addEventListener(SUBSCRIPTIONS_CHANGED_EVENT, onChange);
    window.addEventListener('hp:invalidate', onChange);
    return () => {
      window.removeEventListener(SUBSCRIPTIONS_CHANGED_EVENT, onChange);
      window.removeEventListener('hp:invalidate', onChange);
    };
  }, [reload]);

  const findMatch = useCallback(
    (source: string, dimension: string, target: string) =>
      items.find(
        (sub) => sub.source === source && sub.dimension === dimension && sub.target === target,
      ),
    [items],
  );

  return { items, ready, reload, findMatch };
}

export function QuickSubscribeButton({
  source,
  dimension,
  target,
  label,
  buttonLabel,
  subscribedLabel,
  className = 'chip',
  disabled = false,
}: {
  source: string;
  dimension: string;
  target: string;
  label: string;
  buttonLabel?: string;
  subscribedLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  const { findMatch } = useSubscriptionIndex();
  const [busy, setBusy] = useState(false);
  const existing = findMatch(source, dimension, target);

  const toggle = async () => {
    if (busy || disabled || !target.trim()) return;
    setBusy(true);
    try {
      if (existing) {
        await api.deleteSubscription(existing.subscriptionId, true);
        notifySubscriptionsChanged();
        showToast(t('已取消订阅') + '：' + (existing.label || label), 'info');
      } else {
        await api.createSubscription({
          source,
          dimension,
          target,
          label: label.slice(0, 128),
          enabled: true,
          notify: true,
        });
        notifySubscriptionsChanged();
        showToast(t('已加入订阅') + '：' + label, 'success');
      }
    } catch (reason) {
      showToast(errorMessage(reason), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`${className} quick-subscribe-btn${existing ? ' is-subscribed active' : ''}`}
      aria-pressed={Boolean(existing)}
      disabled={busy || disabled || !target.trim()}
      onClick={() => void toggle()}
    >
      {busy
        ? t('正在提交…')
        : existing
          ? subscribedLabel ?? t('已订阅此条件')
          : buttonLabel ?? t('订阅当前条件')}
    </button>
  );
}

export function AccountLoginSpotlight({
  navigate,
  sources: explicitSources,
  hideTitle = false,
}: {
  navigate: (to: string) => void;
  sources?: Source[];
  hideTitle?: boolean;
}) {
  const catalog = useContext(SourceCatalog);
  const list = explicitSources ?? catalog.data ?? [];
  const [filterText, setFilterText] = useState('');
  const [activeSource, setActiveSource] = useState<string | null>(null);

  const accountSources = useMemo(() => {
    const priority = ['pixiv', 'x', 'fanbox', 'ehentai', 'telegram', 'reddit', 'pica', 'jm', 'myfans'];
    return list
      .filter((item) => item.installed !== false && item.enabled && Boolean(item.manifest?.account))
      .sort((a, b) => {
        const ai = priority.indexOf(a.source);
        const bi = priority.indexOf(b.source);
        if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
        const aReq = Boolean((a.manifest?.account as { required?: boolean } | undefined)?.required);
        const bReq = Boolean((b.manifest?.account as { required?: boolean } | undefined)?.required);
        if (aReq !== bReq) return aReq ? -1 : 1;
        return String(a.manifest?.name ?? a.source).localeCompare(String(b.manifest?.name ?? b.source));
      });
  }, [list]);

  const filteredSources = useMemo(() => {
    const q = filterText.trim().toLocaleLowerCase();
    if (!q) return accountSources;
    return accountSources.filter((item) => {
      const manifest = item.manifest ?? {};
      const name = pluginText(manifest, String(manifest.name ?? item.source));
      const accName = typeof item.account?.name === 'string' ? item.account.name : '';
      return [item.source, name, accName].join(' ').toLocaleLowerCase().includes(q);
    });
  }, [accountSources, filterText]);

  const { loggedInSources, loggedOutSources } = useMemo(() => {
    const loggedIn: Source[] = [];
    const loggedOut: Source[] = [];
    for (const item of filteredSources) {
      if (item.account?.loggedIn === true || item.account?.configured === true) loggedIn.push(item);
      else loggedOut.push(item);
    }
    return { loggedInSources: loggedIn, loggedOutSources: loggedOut };
  }, [filteredSources]);

  const activeRecord = useMemo(
    () => (activeSource ? accountSources.find((item) => item.source === activeSource) : undefined),
    [accountSources, activeSource],
  );

  if (!accountSources.length) return null;

  const renderChannelRow = (item: Source, signedInGroup: boolean) => {
    const manifest = item.manifest ?? {};
    const acc = manifest.account as { required?: boolean } | undefined;
    const caps = (manifest.capabilities ?? {}) as Record<string, unknown>;
    const name = pluginText(manifest, String(manifest.name ?? item.source));
    const verifiedSignedIn = item.account?.loggedIn === true;
    const configuredOnly = !verifiedSignedIn && item.account?.configured === true;
    const accountName = typeof item.account?.name === 'string' ? item.account.name.trim() : '';
    const subline = verifiedSignedIn
      ? accountName || t('已登录')
      : configuredOnly
        ? t('Cookie已保存，账号状态尚未验证')
        : acc?.required
          ? t('需登录使用')
          : caps.subscription === true
            ? t('可同步原站关注')
            : t('支持账号登录');
    const stateClass = verifiedSignedIn
      ? 'is-logged-in'
      : configuredOnly
        ? 'is-configured'
        : 'is-logged-out';
    const stateText = verifiedSignedIn
      ? t('已登录')
      : configuredOnly
        ? t('已保存')
        : t('未登录');
    return (
      <button
        key={item.source}
        type="button"
        className={`account-spotlight-card ${signedInGroup ? stateClass : 'is-logged-out'}`}
        onClick={() => setActiveSource(item.source)}
      >
        <SourceAvatar
          sourceKey={item.source}
          name={name}
          category={String(manifest.category ?? '')}
          brandColor={typeof manifest.color === 'string' ? manifest.color : undefined}
          size="sm"
        />
        <span className="account-spotlight-copy">
          <strong>{name}</strong>
          <small>{subline}</small>
        </span>
        <span className={`account-spotlight-state ${stateClass}`}>
          <span className="account-spotlight-dot" aria-hidden="true" />
          {stateText}
        </span>
        <svg className="account-spotlight-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
    );
  };

  return (
    <section className="account-spotlight" aria-label={t('站点账号')}>
      {hideTitle ? (
        <div className="account-spotlight-toolbar">
          <input
            type="search"
            className="library-compact-search"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder={t('筛选站点')}
            aria-label={t('筛选站点')}
          />
          <span className="muted">
            {filteredSources.length} / {accountSources.length}
          </span>
        </div>
      ) : (
        <div className="section-header">
          <h2>{t('站点账号')}</h2>
          <div className="action-row" style={{ margin: 0 }}>
            <a
              className="chip"
              href="/settings?section=network"
              onClick={(event) => navigateClick(event, navigate, '/settings?section=network')}
            >
              {t('网络与代理设置')}
            </a>
            <a
              className="chip"
              href="/settings?section=sites"
              onClick={(event) => navigateClick(event, navigate, '/settings?section=sites')}
            >
              {t('站点管理')}
            </a>
          </div>
        </div>
      )}

      <div className="account-spotlight-group">
        <header className="account-spotlight-group-head">
          <h3 className="account-spotlight-group-title is-logged-in">
            <span className="account-spotlight-dot" aria-hidden="true" />
            {t('已登录')}
            <span className="account-spotlight-group-count">{loggedInSources.length}</span>
          </h3>
        </header>
        {loggedInSources.length ? (
          <div className="account-spotlight-grid">
            {loggedInSources.map((item) => renderChannelRow(item, true))}
          </div>
        ) : (
          <p className="account-spotlight-empty">{t('暂无已登录站点')}</p>
        )}
      </div>

      <div className="account-spotlight-group">
        <header className="account-spotlight-group-head">
          <h3 className="account-spotlight-group-title is-logged-out">
            <span className="account-spotlight-dot" aria-hidden="true" />
            {t('未登录')}
            <span className="account-spotlight-group-count">{loggedOutSources.length}</span>
          </h3>
        </header>
        {loggedOutSources.length ? (
          <div className="account-spotlight-grid">
            {loggedOutSources.map((item) => renderChannelRow(item, false))}
          </div>
        ) : (
          <p className="account-spotlight-empty">{t('全部支持的站点均已登录。')}</p>
        )}
      </div>

      <SourceAccountSheet
        source={activeSource}
        initialRecord={activeRecord}
        onClose={() => setActiveSource(null)}
        navigate={navigate}
      />
    </section>
  );
}
