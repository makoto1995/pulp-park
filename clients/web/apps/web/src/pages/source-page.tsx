// 按站点、分区与筛选条件加载列表，验证后的重试保留已读页及滚动位置。
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AdaptiveSheet, StatusMessage, confirmAction, showToast } from '@hentai-park/design-system';
import { useSourceFeed } from '../source-feed.js';
import { allPages, api, type ApiWork, type Source } from '../api.js';
import { navigateClick } from '../app/app-context.js';
import { ContentShelf, categoryLabels } from '../browse-ui.js';
import { pluginText, t } from '../i18n.js';
import { MaintenanceStatus } from '../maintenance-status.js';
import { useBackDismissable } from '../native.js';
import { PageHeader, StateView, errorMessage, useAsync, useServerVersion } from '../page-ui.js';
import { usePreferences } from '../preferences.js';
import {
  // 展示本站的搜索辅助操作与用户授权的联想。
  SearchTools,
  // 判断是否允许自动请求含有输入词的动态筛选与联想。
  useSearchInputPrivacy,
} from '../search-tools.js';
import ShortVideoPage from '../short-video.js';
import {CollectAuthorQueue} from '../author-playlists.js';
import { SourceManagement } from '../source-management.js';
// 仅为当前目录请求失败的分页提供原地验证与恢复。
import { ReadVerification, SourceLoginControls } from '../source-login-controls.js';
import { categoryTitle, useSiteFilters } from '../site-filters.js';
import { SourcePackageControls } from '../source-packages-controls.js';
import { SourceAvatar, summarizeSourceCapabilities } from '../home-source.js';
import { SourceAccountSheet, parsePastedCredentials } from '../shared/source-account-sheet.js';
import { SourceRemoteFavoritesPanel } from '../remote-favorites.js';
import { WorkCard, WorkGrid } from '../shared/work-card.js';
import {
  QuickSubscribeButton,
  buildFeedCondition,
  hasUpdateDimension,
  splitFilterPayload,
} from '../subscription-condition.js';

export { parsePastedCredentials };

export type ReviewSource = Source & {
  version?: string;
  candidate?: {
    manifest: Record<string, unknown>;
    version: string;
    sha256: string;
    permissions: { added: string[]; removed: string[] };
  };
};

export function SourceStatus({
  source,
  manifest,
  onOpenLogin,
}: {
  source: Source;
  manifest: Record<string, unknown>;
  onOpenLogin?: () => void;
}) {
  if (!Object.keys(manifest).length) {
    return (
      <StatusMessage tone="danger" title={t('站点能力缺失')}>
        {t('服务端未返回 manifest，暂时无法安全渲染该站点。')}
      </StatusMessage>
    );
  }
  if (!source.enabled) {
    return (
      <StatusMessage tone="warning" title={t('站点已停用')}>
        {t('该站点已被停用，启用后才能浏览内容。')}
      </StatusMessage>
    );
  }
  const status = String(source.status ?? manifest.status ?? '');
  if (status === 'rate_limited' || status === 'limited') {
    return (
      <StatusMessage tone="warning" title={t('站点限流')}>
        {t('服务端正在限流，请稍后再试。')}
      </StatusMessage>
    );
  }
  if (status === 'login_required' || manifest.requiresLogin === true) {
    return (
      <StatusMessage tone="warning" title={t('需要登录')}>
        {t('请先完成站点登录。')}
        {onOpenLogin ? (
          <button type="button" className="chip" onClick={onOpenLogin}>
            {t('站点登录')}
          </button>
        ) : null}
      </StatusMessage>
    );
  }
  if (status === 'verification_required' || manifest.requiresVerification === true) {
    return (
      <StatusMessage tone="warning" title={t('需要验证')}>
        {t('请先完成站点验证。')}
      </StatusMessage>
    );
  }
  if (source.error) {
    return (
      <StatusMessage tone="danger" title={t('站点部分失败')}>
        {source.error}
      </StatusMessage>
    );
  }
  if (status === 'partial') {
    return (
      <StatusMessage tone="warning" title={t('部分内容不可用')}>
        {t('部分目录未能加载，其余内容仍可浏览。')}
      </StatusMessage>
    );
  }
  if (status === 'unavailable') {
    return (
      <StatusMessage tone="danger" title={t('站点不可用')}>
        {t('站点无法加载内容。')}
      </StatusMessage>
    );
  }
  return null;
}

export function SourcePackageReview({
  item,
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  item: ReviewSource;
  action: 'install' | 'update';
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const candidate = item.candidate;
  const title = action === 'install' ? t('安装前审阅') : t('更新前审阅');
  const handleClose = () => {
    if (!busy) onCancel();
  };
  useBackDismissable(true, handleClose);

  if (!candidate) {
    return (
      <AdaptiveSheet
        open
        title={title}
        closeLabel={t('关闭')}
        onClose={handleClose}
        footer={
          <div className="source-review-footer">
            <button type="button" className="secondary-link" disabled={busy} onClick={handleClose}>
              {t('关闭')}
            </button>
          </div>
        }
      >
        <StatusMessage tone="danger" title={t('没有可信候选包')}>
          {t('服务端未提供可审阅的安装包，无法确认安装或更新。')}
        </StatusMessage>
      </AdaptiveSheet>
    );
  }

  const currentVer = item.installed ? item.version ?? String(item.manifest?.version ?? '') : t('未安装');
  const displayName = pluginText(candidate.manifest, String(candidate.manifest.name ?? item.source));
  const metaItems = [
    { label: t('插件标识'), value: item.source, mono: true },
    ...(candidate.manifest.type ? [{ label: t('类型'), value: String(candidate.manifest.type) }] : []),
    ...(candidate.manifest.category ? [{ label: t('分类'), value: String(candidate.manifest.category) }] : []),
    ...(candidate.manifest.minAppVersion ? [{ label: t('最低应用版本'), value: String(candidate.manifest.minAppVersion), mono: true }] : []),
  ];

  return (
    <AdaptiveSheet
      open
      title={title}
      closeLabel={t('关闭')}
      onClose={handleClose}
      footer={
        <div className="source-review-footer">
          <button type="button" className="secondary-link" disabled={busy} onClick={handleClose}>
            {t('取消审阅')}
          </button>
          <button type="button" className="primary-link" disabled={busy} onClick={onConfirm}>
            {action === 'install' ? t('确认安装') : t('确认更新')}
          </button>
        </div>
      }
    >
      <div className="source-review-sheet" role="region" aria-label={t('插件权限审阅')}>
        <div className="source-review-hero">
          <div className="source-review-identity">
            <strong>{displayName}</strong>
            <span className="source-review-version-badge">
              <span>{currentVer}</span>
              <svg className="inline-ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
              <strong>{candidate.version}</strong>
            </span>
          </div>
        </div>

        <dl className="source-review-meta">
          {metaItems.map((entry) => (
            <div key={entry.label} className="source-review-meta-row">
              <dt>{entry.label}</dt>
              <dd className={entry.mono ? 'is-mono' : undefined}>{entry.value}</dd>
            </div>
          ))}
          <div className="source-review-meta-row is-full">
            <dt>SHA-256</dt>
            <dd className="is-mono">
              <code>{candidate.sha256}</code>
            </dd>
          </div>
        </dl>

        <div className="source-review-section">
          <h3>{t('新增权限')}</h3>
          {candidate.permissions.added.length ? (
            <ul className="source-review-perms is-added">
              {candidate.permissions.added.map((value) => (
                <li key={value}>{value}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t('无新增权限')}</p>
          )}
        </div>

        <div className="source-review-section">
          <h3>{t('移除权限')}</h3>
          {candidate.permissions.removed.length ? (
            <ul className="source-review-perms is-removed">
              {candidate.permissions.removed.map((value) => (
                <li key={value}>{value}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t('无移除权限')}</p>
          )}
        </div>

        <p className="source-review-note">
          {action === 'install'
            ? t('确认后执行插件代码，并允许访问上述声明的网络与能力。')
            : t('更新会替换当前插件；新增权限可能扩大可访问范围。校验或安装失败时保留上一可用版本，可在站点页回滚。')}
        </p>
      </div>
    </AdaptiveSheet>
  );
}

type SourceFilterDeclaration = {
  key: string;
  label: string;
  type: string;
  step?: number;
  min?: number;
  max?: number;
  dynamic?: boolean;
  dependsOn?: string[];
  keywordDependent?: boolean;
  default?: unknown;
  values?: Array<{ value: string | number | boolean; label: string }>;
  options?: Array<{ value: string | number | boolean; label: string }>;
};

type FilterOptionItem = { value: string | number | boolean; label: string };
const inlineFilterCache = new Map<string, { items: FilterOptionItem[]; written: number }>();
if (typeof window !== 'undefined') {
  window.addEventListener('hp:browse-invalidated', () => inlineFilterCache.clear());
}

const INLINE_CATEGORY_COLLAPSE_LIMIT = 18;

function resolveInlineCategorySpec(
  activeFeed: string,
  options: SourceFilterDeclaration[] | undefined,
): { categoryOpt: SourceFilterDeclaration; parentOpt?: SourceFilterDeclaration } | undefined {
  if (!options?.length) return undefined;
  const eligible = options.filter(
    (item) =>
      !item.keywordDependent &&
      (item.dynamic === true ||
        item.type === 'select' ||
        (!item.type && ((item.values?.length ?? 0) > 0 || (item.options?.length ?? 0) > 0))),
  );
  const categoryOpt =
    eligible.find((item) => item.key === 'category') ??
    (activeFeed === 'categories' ? eligible.at(-1) : undefined);
  if (!categoryOpt) return undefined;
  const parentKey = categoryOpt.dependsOn?.[0];
  const parentOpt = parentKey ? options.find((item) => item.key === parentKey) : undefined;
  if (categoryOpt.dependsOn && categoryOpt.dependsOn.length > 1) return undefined;
  return { categoryOpt, parentOpt };
}

function SourceInlineCategoryBar({
  source,
  manifest,
  activeFeed,
  categoryOpt,
  parentOpt,
  browseFilters,
  from,
  to,
  hasSavedPreset,
  navigate,
  onVerified,
}: {
  source: string;
  manifest: Record<string, unknown>;
  activeFeed: string;
  categoryOpt: SourceFilterDeclaration;
  parentOpt?: SourceFilterDeclaration;
  browseFilters?: string;
  from: string;
  to: string;
  hasSavedPreset: boolean;
  navigate: (to: string, replace?: boolean) => void;
  onVerified: () => void;
}) {
  const currentFilters: Record<string, unknown> = (() => {
    try {
      const parsed = JSON.parse(browseFilters ?? '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  })();

  const initialParent = parentOpt ? (currentFilters[parentOpt.key] ?? parentOpt.default ?? '0') : undefined;
  const [parentValue, setParentValue] = useState<unknown>(initialParent);
  const [parentOptions, setParentOptions] = useState<FilterOptionItem[]>(() =>
    parentOpt && !parentOpt.dynamic ? (parentOpt.values ?? parentOpt.options ?? []) : [],
  );
  const [options, setOptions] = useState<FilterOptionItem[]>(() =>
    !categoryOpt.dynamic ? (categoryOpt.values ?? categoryOpt.options ?? []) : [],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
    setParentValue(parentOpt ? (currentFilters[parentOpt.key] ?? parentOpt.default ?? '0') : undefined);
  }, [source, activeFeed, parentOpt?.key, browseFilters]);

  // Load optional parent range selector (e.g. 1-200, 201-400)
  useEffect(() => {
    if (!parentOpt) {
      setParentOptions([]);
      return;
    }
    if (!parentOpt.dynamic) {
      setParentOptions(parentOpt.values ?? parentOpt.options ?? []);
      return;
    }
    const cacheKey = JSON.stringify([source, activeFeed, parentOpt.key, {}]);
    const cached = inlineFilterCache.get(cacheKey);
    if (cached && Date.now() - cached.written < 120000) {
      setParentOptions(cached.items);
      return;
    }
    const control = new AbortController();
    void api
      .sourceFilterOptions(source, { scope: 'feed', feed: activeFeed, filter: parentOpt.key, values: {} }, control.signal)
      .then((res) => {
        if (control.signal.aborted) return;
        inlineFilterCache.set(cacheKey, { items: res.items, written: Date.now() });
        setParentOptions(res.items);
      })
      .catch(() => {
        /* Handled by primary category request below */
      });
    return () => control.abort();
  }, [source, activeFeed, parentOpt?.key, parentOpt?.dynamic, attempt]);

  const depsKey = JSON.stringify(parentOpt ? { [parentOpt.key]: parentValue ?? parentOpt.default ?? '0' } : {});

  useEffect(() => {
    if (!categoryOpt.dynamic) {
      setOptions(categoryOpt.values ?? categoryOpt.options ?? []);
      setLoading(false);
      setError(undefined);
      return;
    }
    const deps = JSON.parse(depsKey) as Record<string, unknown>;
    const cacheKey = JSON.stringify([source, activeFeed, categoryOpt.key, deps]);
    const cached = inlineFilterCache.get(cacheKey);
    if (cached && Date.now() - cached.written < 120000) {
      setOptions(cached.items);
      setLoading(false);
      setError(undefined);
      return;
    }
    const control = new AbortController();
    setLoading(true);
    setError(undefined);
    void api
      .sourceFilterOptions(
        source,
        { scope: 'feed', feed: activeFeed, filter: categoryOpt.key, values: deps },
        control.signal,
      )
      .then((res) => {
        if (control.signal.aborted) return;
        inlineFilterCache.set(cacheKey, { items: res.items, written: Date.now() });
        setOptions(res.items);
      })
      .catch((err) => {
        if (!control.signal.aborted) setError(err);
      })
      .finally(() => {
        if (!control.signal.aborted) setLoading(false);
      });
    return () => control.abort();
  }, [source, activeFeed, categoryOpt.key, categoryOpt.dynamic, depsKey, attempt]);

  const selectedValue = currentFilters[categoryOpt.key] ?? categoryOpt.default ?? '';
  const selectedSerialized = JSON.stringify(selectedValue);

  const selectCategory = (val: string | number | boolean) => {
    const next: Record<string, unknown> = { ...currentFilters };
    const defaultIsEmpty = categoryOpt.default === '' || categoryOpt.default === undefined;
    if ((val === '' && defaultIsEmpty) || val === undefined) {
      delete next[categoryOpt.key];
      if (parentOpt) delete next[parentOpt.key];
    } else {
      if (parentOpt && parentValue !== undefined) next[parentOpt.key] = parentValue;
      next[categoryOpt.key] = val;
    }
    const qs = new URLSearchParams({ feed: activeFeed });
    if (Object.keys(next).length) qs.set('filters', JSON.stringify(next));
    else if (hasSavedPreset) qs.set('filters', '{}');
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    navigate('/source/' + encodeURIComponent(source) + '?' + qs.toString(), true);
  };

  const activeIndex = options.findIndex((opt) => JSON.stringify(opt.value) === selectedSerialized);
  const canCollapse = options.length > INLINE_CATEGORY_COLLAPSE_LIMIT;
  const visibleOptions =
    expanded || !canCollapse
      ? options
      : activeIndex >= INLINE_CATEGORY_COLLAPSE_LIMIT
        ? [...options.slice(0, INLINE_CATEGORY_COLLAPSE_LIMIT - 1), options[activeIndex]!]
        : options.slice(0, INLINE_CATEGORY_COLLAPSE_LIMIT);

  return (
    <section className="source-category-bar" aria-label={pluginText(manifest, categoryOpt.label || t('分类'))}>
      {parentOpt && parentOptions.length > 1 ? (
        <div className="source-category-ranges" role="group" aria-label={pluginText(manifest, parentOpt.label)}>
          {parentOptions.map((range) => {
            const active = JSON.stringify(range.value) === JSON.stringify(parentValue ?? parentOpt.default ?? '0');
            return (
              <button
                key={JSON.stringify(range.value)}
                type="button"
                className={`chip source-range-chip ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => setParentValue(range.value)}
              >
                {pluginText(manifest, range.label)}
              </button>
            );
          })}
        </div>
      ) : null}

      {loading && !options.length ? (
        <div className="source-category-status" role="status">
          <span className="muted">{t('正在加载选项')}</span>
        </div>
      ) : error ? (
        <div className="source-category-status" role="status">
          <span className="muted">{errorMessage(error)}</span>
          <ReadVerification
            source={source}
            error={error}
            onRetry={() => {
              setAttempt((v) => v + 1);
              onVerified();
            }}
          />
          <button type="button" className="chip" onClick={() => setAttempt((v) => v + 1)}>
            {t('重试')}
          </button>
        </div>
      ) : options.length ? (
        <div className="source-category-chips" role="list">
          {visibleOptions.map((option) => {
            const serialized = JSON.stringify(option.value);
            const active = serialized === selectedSerialized;
            return (
              <button
                key={serialized}
                type="button"
                className={`chip ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => selectCategory(option.value)}
              >
                {pluginText(manifest, option.label)}
              </button>
            );
          })}
          {canCollapse ? (
            <button
              type="button"
              className="chip ghost-button source-category-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? t('收起') : `${t('展开')} (+${options.length - visibleOptions.length})`}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function DynamicSourceFilter({
  source,
  scope,
  feed,
  item,
  values,
  keyword,
  value,
  onChange,
}: {
  source: string;
  scope: 'feed' | 'search';
  feed?: string;
  item: SourceFilterDeclaration;
  values: Record<string, unknown>;
  keyword?: string;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const [options, setOptions] = useState<Array<{ value: string | number | boolean; label: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const dependencies = Object.fromEntries((item.dependsOn ?? []).map((key) => [key, values[key]]));
  const ready =
    Object.values(dependencies).every(
      (val) =>
        typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val)) || (typeof val === 'string' && Boolean(val)),
    ) &&
    (!item.keywordDependent || Boolean(keyword?.trim()));
  const identity = JSON.stringify([source, scope, feed, item.key, keyword, dependencies, ready]);

  useEffect(() => {
    const control = new AbortController();
    setOptions([]);
    setError('');
    if (!ready) {
      setLoading(false);
      return () => control.abort();
    }
    setLoading(true);
    void api
      .sourceFilterOptions(
        source,
        { scope, filter: item.key, values: dependencies, ...(scope === 'feed' ? { feed } : { keyword: keyword ?? '' }) },
        control.signal,
      )
      .then((result) => {
        if (!control.signal.aborted) setOptions(result.items);
      })
      .catch((err) => {
        if (!control.signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        if (!control.signal.aborted) setLoading(false);
      });
    return () => control.abort();
  }, [identity, attempt]);

  return (
    <div>
      <label>
        {item.label}
        <select
          aria-label={(scope === 'feed' ? t('目录筛选：') : t('搜索筛选：')) + item.label}
          disabled={!ready || loading || Boolean(error)}
          value={value === undefined ? '' : JSON.stringify(value)}
          onChange={(event) =>
            onChange(options.find((option) => JSON.stringify(option.value) === event.target.value)?.value)
          }
        >
          <option value="">
            {loading ? t('正在加载选项') : !ready ? t('请先选择上级条件或输入关键词') : t('不限制')}
          </option>
          {options.map((option) => (
            <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <StatusMessage tone="danger" title={item.label + t('选项加载失败')}>
          {error}
          <button className="chip" type="button" onClick={() => setAttempt((v) => v + 1)}>
            {t('重试')}
          </button>
        </StatusMessage>
      ) : null}
    </div>
  );
}

export function withinWorkDates(work: ApiWork, from: string, to: string) {
  if (!from && !to) return true;
  const uploaded = work.uploaded ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(uploaded) ? uploaded : (() => {
    const value = new Date(uploaded);
    if (!Number.isFinite(value.getTime())) return '';
    return [value.getFullYear(), String(value.getMonth()+1).padStart(2,'0'), String(value.getDate()).padStart(2,'0')].join('-');
  })();
  return Boolean(date && (!from || date >= from) && (!to || date <= to));
}

export function SourceSearchForm(props: SourceFormProps) {
  const params = new URLSearchParams(window.location.search);
  const feeds = Array.isArray(props.manifest.feeds) ? props.manifest.feeds : [];
  const [feed, setFeed] = useState(params.get('feed') ?? String(props.manifest.defaultFeed ?? feeds[0]?.key ?? ''));
  const prefs = usePreferences();
  if (!prefs.ready) return null;
  return <SourceFilterFields key={JSON.stringify([props.source, feed, params.get('filters'), params.get('q'), params.get('from'), params.get('to')])}
    {...props} feedKey={feed} setFeedKey={setFeed} />;
}

type SourceFormProps = {
  source: string;
  manifest: Record<string, unknown>;
  navigate: (to: string, replace?: boolean) => void;
  browse?: boolean;
  results?: boolean;
  onApplied?: () => void;
};

function SourceFilterFields({
  source,
  manifest,
  navigate,
  browse = false,
  results = false,
  onApplied,
  feedKey, setFeedKey,
}: SourceFormProps & { feedKey: string; setFeedKey: (key: string) => void }) {
  const params = new URLSearchParams(window.location.search);
  const prefs = usePreferences();
  const scope = JSON.stringify([source, browse ? feedKey : null]);
  const presets = (prefs.settings.rememberedFilters ?? {}) as Record<string,string>;
  const routeApplies = (browse && (params.get('feed') ?? String(manifest.defaultFeed ?? '')) === feedKey) || !browse && params.get('source') === source;
  const routeFilters = routeApplies ? params.get('filters') : null;
  const savedParams = new URLSearchParams(presets[scope]);
  const initial = routeApplies && (routeFilters !== null || params.has('from') || params.has('to')) ? params : savedParams;
  const [from, setFrom] = useState(initial.get('from') ?? '');
  const [to, setTo] = useState(initial.get('to') ?? '');
  const [remember, setRemember] = useState(Boolean(presets[scope]));
  const feeds = Array.isArray(manifest.feeds)
    ? (manifest.feeds as Array<{
        key: string;
        label: string;
        options?: SourceFilterDeclaration[];
        commonFilters?: Record<string, { range?: true | string[]; sort?: true | string[] }>;
      }>)
    : [];
  const selectedFeed = feeds.find((item) => item.key === feedKey);
  const [query, setQuery] = useState(!browse && routeApplies ? params.get('q') ?? '' : '');
  const [filterKeyword, setFilterKeyword] = useState(query);
  const { allowSuggestions, recordInput } = useSearchInputPrivacy();
  const [filters, setFilters] = useState<Record<string, unknown>>(() => {
    try {
      const value = JSON.parse(initial.get('filters') ?? '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      const next = { ...value };
      delete next.common;
      return next;
    } catch {
      return {};
    }
  });
  const declarations = browse
    ? selectedFeed?.options ?? []
    : Array.isArray(manifest.searchFilters)
      ? (manifest.searchFilters as SourceFilterDeclaration[])
      : [];
  const common = browse
    ? selectedFeed?.commonFilters ?? {}
    : manifest.searchCommonFilters && typeof manifest.searchCommonFilters === 'object'
      ? (manifest.searchCommonFilters as Record<string, { range?: true | string[]; sort?: true | string[] }>)
      : {};
  const initialCommon = (() => {
    try {
      return JSON.parse(initial.get('filters') ?? '{}').common ?? {};
    } catch {
      return {};
    }
  })() as Record<string, { order?: string; min?: number; max?: number }>;
  const initialDimension = Object.keys(initialCommon)[0] ?? '';
  const [sort, setSort] = useState(initialCommon[initialDimension]?.order ?? '');
  const [minimum, setMinimum] = useState(
    initialCommon[initialDimension]?.min === undefined ? '' : String(initialCommon[initialDimension]!.min),
  );
  const [maximum, setMaximum] = useState(
    initialCommon[initialDimension]?.max === undefined ? '' : String(initialCommon[initialDimension]!.max),
  );
  const [dimension, setDimension] = useState(initialDimension);
  const effectiveValues = Object.fromEntries(declarations.map((item) => [item.key, filters[item.key] ?? item.default]));
  const updateValue = (key: string, value: unknown) =>
    setFilters((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      const pending = [key];
      while (pending.length) {
        const parent = pending.pop()!;
        for (const child of declarations) {
          if (child.dependsOn?.includes(parent)) {
            delete next[child.key];
            pending.push(child.key);
          }
        }
      }
      return next;
    });
  useEffect(() => {
    for (const item of declarations) if (item.keywordDependent) updateValue(item.key, undefined);
  }, [query]);
  const caps = (manifest.capabilities ?? {}) as Record<string, unknown>;
  if (browse ? !feeds.length || caps.feed !== true : caps.search !== true && caps.metadataSearch !== true) return null;
  const dimensions: Record<string, string> = {
    pages: t('页数'),
    likes: t('点赞数'),
    duration: t('时长'),
    score: t('评分'),
    favorites: t('收藏数'),
  };
  const selected = common[dimension];
  const ranges = selected?.range === true ? ['min', 'max'] : selected?.range ?? [];
  const orders = selected?.sort === true ? ['asc', 'desc'] : selected?.sort ?? [];
  const prefix = browse ? t('目录筛选：') : t('搜索筛选：');

  return (
    <form
      className="source-search-form"
      aria-label={browse ? t('目录筛选与排序') : t('站内搜索与筛选')}
      onSubmit={(event) => {
        event.preventDefault();
        const values = { ...filters };
        for (const item of declarations) {
          if (!item.dynamic && values[item.key] === undefined && item.default !== undefined) values[item.key] = item.default;
        }
        if (dimension && (sort || minimum || maximum)) {
          values.common = {
            [dimension]: {
              ...(sort ? { order: sort } : {}),
              ...(minimum ? { min: Number(minimum) } : {}),
              ...(maximum ? { max: Number(maximum) } : {}),
            },
          };
        }
        const applied = new URLSearchParams();
        if (Object.keys(values).length) applied.set('filters', JSON.stringify(values));
        if (from) applied.set('from', from);
        if (to) applied.set('to', to);
        const filterQuery = applied.size ? '&' + applied.toString() : '';
        const next = {...presets};
        if (remember) next[scope] = applied.toString();
        else delete next[scope];
        if (remember || scope in presets) void prefs.save({rememberedFilters: next});

        onApplied?.();
        if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'album') {
          navigate(
            '/album/' +
              encodeURIComponent(source) +
              '?scope=' +
              encodeURIComponent(
                JSON.stringify(
                  browse
                    ? {
                        feed: feedKey,
                        options: Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'common')),
                        ...(values.common ? { common: values.common } : {}),
                      }
                    : {
                        search: {
                          keyword: query.trim(),
                          filters: Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'common')),
                          ...(values.common ? { common: values.common } : {}),
                        },
                      },
                ),
              ),
          );
          return;
        }
        if (results) {
          const destination = new URLSearchParams(params);
          for (const key of ['cursor', 'filters', 'from', 'to']) destination.delete(key);
          applied.forEach((value,key) => destination.set(key,value));
          navigate('/search?' + destination.toString(), true);
          return;
        }
        navigate(
          browse
            ? '/source/' + encodeURIComponent(source) + '?feed=' + encodeURIComponent(feedKey) + filterQuery
            : '/search?q=' +
                encodeURIComponent(query.trim()) +
                '&scope=' +
                (caps.search === true ? 'all' : 'metadata') +
                '&source=' +
                encodeURIComponent(source) +
                '&view=grid' +
                filterQuery,
          browse,
        );
      }}
    >
      {browse ? (
        <label>
          {t('站点目录')}
          <select
            aria-label={t('站点目录')}
            value={feedKey}
            onChange={(event) => setFeedKey(event.target.value)}
          >
            {feeds.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : results ? null : (
        <label>
          {t('站内关键词')}
          <input aria-label={t('站内关键词')} required value={query} onChange={(event) => { recordInput(); setQuery(event.target.value); }} />
        </label>
      )}
      {!browse && !results && !allowSuggestions && query.trim() && query !== filterKeyword &&
        declarations.some((item) => item.dynamic && item.keywordDependent) ? (
        <button className="chip" type="button" onClick={() => setFilterKeyword(query)}>
          {t('用当前关键词加载筛选选项')}
        </button>
      ) : null}
      {declarations.map((item) => {
        const options = item.values ?? item.options ?? [];
        const value = filters[item.key] ?? item.default;
        if (item.dynamic) {
          return (
            <DynamicSourceFilter
              key={item.key}
              source={source}
              scope={browse ? 'feed' : 'search'}
              feed={browse ? feedKey : undefined}
              item={item}
              values={effectiveValues}
              // 非关键词筛选不需要搜索框内容，关键词筛选须等提交或明确授权。
              keyword={!browse && item.keywordDependent && (allowSuggestions || query === filterKeyword) ? query : undefined}
              value={value}
              onChange={(next) => updateValue(item.key, next)}
            />
          );
        }
        if (item.type === 'number' && typeof item.min === 'number' && typeof item.max === 'number' && item.max > item.min) {
          const step = item.step ?? 1;
          const digits = String(step).split('.')[1]?.length ?? 0;
          const current = Math.max(item.min, Math.min(item.max, Number(value ?? item.min)));
          return <label key={item.key}>
            <span className="filter-slider-label">{pluginText(manifest,item.label)}<output>{current.toFixed(digits)}</output></span>
            <input type="range" aria-label={prefix + item.label} min={item.min} max={item.max} step={step} value={current}
              onChange={event => updateValue(item.key, event.currentTarget.valueAsNumber)} />
          </label>;
        }
        if (item.type === 'multi') {
          const currentArr = Array.isArray(value) ? value.map((v) => JSON.stringify(v)) : [];
          return (
            <fieldset key={item.key} style={{ flexBasis: '100%', margin: 0 }}>
              <legend>{item.label}</legend>
              <div className="multi-pill-group">
                {options.map((option) => {
                  const serialized = JSON.stringify(option.value);
                  const active = currentArr.includes(serialized);
                  return (
                    <button
                      key={serialized}
                      type="button"
                      className={`chip ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => {
                        const nextArr = active
                          ? currentArr.filter((v) => v !== serialized)
                          : [...currentArr, serialized];
                        updateValue(
                          item.key,
                          nextArr
                            .map((s) => options.find((cand) => JSON.stringify(cand.value) === s)?.value)
                            .filter((v) => v !== undefined),
                        );
                      }}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        }
        return (
          <label key={item.key}>
            {item.label}
            {item.type === 'select' || (!item.type && options.length > 0) ? (
              <select
                aria-label={prefix + item.label}
                value={value === undefined ? '' : JSON.stringify(value)}
                onChange={(event) =>
                  updateValue(item.key, options.find((option) => JSON.stringify(option.value) === event.target.value)?.value)
                }
              >
                <option value="">{t('不限制')}</option>
                {options.map((option) => (
                  <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : item.type === 'switch' ? (
              <input
                type="checkbox"
                role="switch"
                aria-label={prefix + item.label}
                checked={value === true}
                onChange={(event) => updateValue(item.key, event.target.checked)}
              />
            ) : (
              <input
                aria-label={prefix + item.label}
                min={item.min} max={item.max}
                type={item.type === 'number' ? 'number' : item.type === 'password' ? 'password' : 'text'}
                value={typeof value === 'string' || typeof value === 'number' ? value : ''}
                onChange={(event) =>
                  updateValue(
                    item.key,
                    event.target.value ? (item.type === 'number' ? Number(event.target.value) : event.target.value) : undefined,
                  )
                }
              />
            )}
          </label>
        );
      })}
      {Object.keys(common).length ? (
        <>
          <label>
            {t('筛选维度')}
            <select
              aria-label={prefix + t('维度')}
              value={dimension}
              onChange={(event) => {
                setDimension(event.target.value);
                setSort('');
                setMinimum('');
                setMaximum('');
              }}
            >
              <option value="">{t('来源默认')}</option>
              {Object.keys(common).map((key) => (
                <option key={key} value={key}>
                  {dimensions[key] ?? key}
                </option>
              ))}
            </select>
          </label>
          {orders.length ? (
            <label>
              {t('排序方向')}
              <select aria-label={prefix + t('排序方向')} value={sort} onChange={(event) => setSort(event.target.value)}>
                <option value="">{t('来源默认')}</option>
                {orders.map((order) => (
                  <option key={order} value={order}>
                    {order === 'asc' ? t('升序') : t('降序')}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {ranges.includes('min') ? (
            <label>
              {t('最小值')}
              <input
                aria-label={prefix + t('最小值')}
                type="number"
                min={dimension === 'score' ? undefined : 0}
                step={dimension === 'duration' ? 'any' : 1}
                value={minimum}
                onChange={(event) => setMinimum(event.target.value)}
              />
            </label>
          ) : null}
          {ranges.includes('max') ? (
            <label>
              {t('最大值')}
              <input
                aria-label={prefix + t('最大值')}
                type="number"
                min={minimum || (dimension === 'score' ? undefined : 0)}
                step={dimension === 'duration' ? 'any' : 1}
                value={maximum}
                onChange={(event) => setMaximum(event.target.value)}
              />
            </label>
          ) : null}
        </>
      ) : null}
      <label>{t('起始日期')}<input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></label>
      <label>{t('结束日期')}<input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></label>
      <div className="action-row" style={{ flexBasis: '100%', margin: 0 }}>
        <label className="remember-filters"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />{t('记住筛选项')}</label>
        <button className="primary-link" disabled={browse ? !feedKey : !query.trim()}>
          {results ? t('应用筛选') : browse ? t('应用目录条件') : t('搜索此站')}
        </button>
        {browse || results ? (
          <button
            type="button"
            className="chip"
            onClick={() => {
              setFrom(''); setTo('');
              setFilters({});
              setDimension('');
              setSort('');
              setMinimum('');
              setMaximum('');
            }}
          >
            {t('重置筛选')}
          </button>
        ) : null}
        {caps.album === true ? (
          <button className="chip" value="album" disabled={browse ? !feedKey : !query.trim()}>
            {t('浏览相册')}
          </button>
        ) : null}
      </div>
      {!browse && !results ? (
        <SearchTools
          requestSuggestions={allowSuggestions}
          keyword={query}
          source={source}
          navigate={navigate}
          search={(keyword, keywords) => {
            onApplied?.();
            navigate(
              '/search?' +
                new URLSearchParams({
                  q: keyword,
                  scope: caps.search === true ? 'all' : 'metadata',
                  source,
                  filters: JSON.stringify({
                    ...filters,
                    ...(dimension && (sort || minimum || maximum)
                      ? {
                          common: {
                            [dimension]: {
                              ...(sort ? { order: sort } : {}),
                              ...(minimum ? { min: Number(minimum) } : {}),
                              ...(maximum ? { max: Number(maximum) } : {}),
                            },
                          },
                        }
                      : {}),
                  }),
                  ...(keywords ? { keywords: JSON.stringify(keywords) } : {}),
                }),
            );
          }}
        />
      ) : null}
    </form>
  );
}

export function SourcesPage({ navigate, embedded = false }: { navigate: (to: string) => void; embedded?: boolean }) {
  const version = useServerVersion();
  const state = useAsync(() => allPages(api.sources), [version], undefined, { cacheKey: 'source-catalog' });
  const [source, setSource] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ReviewSource>();
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  useBackDismissable(installSheetOpen, () => setInstallSheetOpen(false));
  const categoryOf = (item: Source) => String(item.manifest?.category || 'other');
  const filters = useSiteFilters(
    state.data ?? [],
    categoryOf,
    (item) => {
      const manifest = (item.manifest ?? {}) as Record<string, unknown>;
      return [item.source, pluginText(manifest, String(manifest.name ?? item.source)), summarizeSourceCapabilities(manifest, t)];
    },
    busy,
    () => setChosen([]),
  );
  const filteredSources = filters.visible;
  const visibleInstalled = filteredSources.filter((item) => item.installed !== false);
  const selected = visibleInstalled.filter((item) => chosen.includes(item.source));

  const changeSelected = async (enabled: boolean) => {
    const targets = selected.filter((item) => item.enabled !== enabled);
    if (!targets.length || busy) return;
    setBusy(true);
    setMessage('');
    try {
      for (const item of targets) {
        await api.sourceAction(item.source, 'enable', { enabled });
      }
      setChosen([]);
      setSelecting(false);
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t(enabled ? '已启用所选站点' : '已停用所选站点'), 'success');
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const prepare = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setReview(undefined);
    try {
      const value = (await api.source(source.trim())) as ReviewSource;
      if (!value.candidate) throw new Error(t('服务端未提供可信候选包'));
      setReview(value);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!review) return;
    setBusy(true);
    setMessage(t('正在安装…'));
    try {
      const latest = (await api.source(review.source)) as ReviewSource;
      if (JSON.stringify([latest.version, latest.candidate]) !== JSON.stringify([review.version, review.candidate])) {
        setReview(latest);
        throw new Error(t('候选包或当前版本已变化，请重新审阅后确认'));
      }
      const value = await api.sourceAction(review.source, 'update', {
        action: 'install',
        expectedSha256: review.candidate?.sha256,
        expectedVersion: review.candidate?.version,
        expectedCurrentVersion: review.version ?? null,
      });
      if (value.status !== 'completed') throw new Error(t('服务端未确认安装完成'));
      setMessage(t('服务端安装状态：') + String(value.status));
      setReview(undefined);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const uninstall = async (key: string, name: string) => {
    const ok = await confirmAction({
      title: t('卸载插件'),
      description: `${name} (${key}) — ${t('卸载后已收藏和历史记录保留，插件脚本将被移除。')}`,
      confirmLabel: t('卸载'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.uninstallSource(key);
      showToast(t('插件已卸载'), 'success');
      window.dispatchEvent(new Event('hp:invalidate'));
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={'sources-manage-page' + (embedded ? ' is-embedded' : '')}>
      {!embedded ? (
        <PageHeader title={t('站点管理')}>
          <button
            type="button"
            className="chip"
            aria-haspopup="dialog"
            aria-expanded={installSheetOpen}
            onClick={() => setInstallSheetOpen(true)}
          >
            {t('安装与更新插件')}
          </button>
          {visibleInstalled.length > 0 ? (
            <button
              type="button"
              className={`chip ${selecting ? 'active' : ''}`}
              disabled={busy}
              onClick={() => {
                setSelecting((v) => !v);
                setChosen([]);
              }}
            >
              {selecting ? t('取消') : t('批量操作')}
            </button>
          ) : null}
        </PageHeader>
      ) : (
        <div className="action-row" style={{ margin: '0 0 10px' }}>
          <button
            type="button"
            className="chip"
            aria-haspopup="dialog"
            aria-expanded={installSheetOpen}
            onClick={() => setInstallSheetOpen(true)}
          >
            {t('安装与更新插件')}
          </button>
          {visibleInstalled.length > 0 ? (
            <button
              type="button"
              className={`chip ${selecting ? 'active' : ''}`}
              disabled={busy}
              onClick={() => {
                setSelecting((v) => !v);
                setChosen([]);
              }}
            >
              {selecting ? t('取消') : t('批量操作')}
            </button>
          ) : null}
        </div>
      )}

      <div className="sources-manage-toolbar">
        {filters.controls}
        {selecting && visibleInstalled.length > 0 ? (
          <div className="action-row" style={{ margin: 0 }}>
            <button
              type="button"
              className="chip"
              disabled={busy}
              onClick={() =>
                setChosen(selected.length === visibleInstalled.length ? [] : visibleInstalled.map((item) => item.source))
              }
            >
              {selected.length === visibleInstalled.length ? t('取消全选') : t('全选')}
            </button>
            <span className="muted tabular-num">
              {selected.length} / {visibleInstalled.length}
            </span>
            <button
              type="button"
              className="chip"
              disabled={busy || !selected.some((item) => !item.enabled)}
              onClick={() => void changeSelected(true)}
            >
              {t('启用站点')}
            </button>
            <button
              type="button"
              className="chip"
              disabled={busy || !selected.some((item) => item.enabled)}
              onClick={() => void changeSelected(false)}
            >
              {t('停用站点')}
            </button>
          </div>
        ) : null}
      </div>

      <AdaptiveSheet
        open={installSheetOpen}
        title={t('安装与更新插件')}
        closeLabel={t('关闭')}
        onClose={() => setInstallSheetOpen(false)}
      >
        <div className="sources-install-tools">
          <MaintenanceStatus />
          <SourcePackageControls onInstalled={() => window.dispatchEvent(new Event('hp:invalidate'))} />
          <form className="album-target-inline" onSubmit={(e) => void prepare(e)}>
            <input
              aria-label={t('安装站点标识')}
              disabled={busy}
              value={source}
              onChange={(event) => {
                setSource(event.target.value);
                setReview(undefined);
              }}
              required
              placeholder={t('官方索引中的站点标识')}
            />
            <button className="primary-link" type="submit" disabled={busy || !source.trim()}>
              {t('安装站点')}
            </button>
          </form>
        </div>
      </AdaptiveSheet>

      {review ? (
        <SourcePackageReview
          item={review}
          action="install"
          busy={busy}
          onConfirm={() => void install()}
          onCancel={() => {
            setReview(undefined);
            setMessage(t('已取消安装，未提交安装请求'));
          }}
        />
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <StateView loading={state.loading} error={state.error} empty={!state.loading && !state.error && !filteredSources.length}>
        <ul className="sources-manage-list">
          {filteredSources.map((item) => {
            const manageHref = '/source/' + encodeURIComponent(item.source) + '?tab=manage';
            const browseHref = '/source/' + encodeURIComponent(item.source);
            const manifest = (item.manifest ?? {}) as Record<string, unknown>;
            const name = pluginText(manifest, String(manifest.name ?? item.source));
            const desc = summarizeSourceCapabilities(manifest, t);
            const isChecked = chosen.includes(item.source);
            const isAbnormalState = item.installed === false || !item.enabled;
            return (
              <li
                key={item.source}
                className={`sources-manage-row clickable-list-row${isChecked ? ' is-selected' : ''}`}
                onClick={(event) => {
                  const target = event.target as HTMLElement | null;
                  if (target?.closest('a,button,input,label')) return;
                  if (selecting && item.installed !== false) {
                    setChosen((prev) => (prev.includes(item.source) ? prev.filter((k) => k !== item.source) : [...prev, item.source]));
                  } else {
                    navigate(manageHref);
                  }
                }}
              >
                <div className="source-directory-card-main">
                  {selecting && item.installed !== false ? (
                    <input
                      type="checkbox"
                      aria-label={name}
                      checked={isChecked}
                      onChange={(event) =>
                        setChosen((prev) =>
                          event.target.checked
                            ? [...new Set([...prev, item.source])]
                            : prev.filter((k) => k !== item.source),
                        )
                      }
                    />
                  ) : null}
                  <SourceAvatar
                    sourceKey={item.source}
                    name={name}
                    category={String(manifest.category ?? '')}
                    brandColor={manifest.color}
                    size="md"
                  />
                  <div className="source-directory-card-copy">
                    <div className="source-manage-title-line">
                      <a
                        className="source-manage-title-link"
                        href={manageHref}
                        onClick={(event) => {
                          if (selecting && item.installed !== false) {
                            event.preventDefault();
                            setChosen((prev) =>
                              prev.includes(item.source) ? prev.filter((k) => k !== item.source) : [...prev, item.source],
                            );
                          } else {
                            navigateClick(event, navigate, manageHref);
                          }
                        }}
                      >
                        <strong>{name}</strong>
                      </a>
                      {manifest.version ? <span className="meta-code-tag">v{String(manifest.version)}</span> : null}
                      {isAbnormalState ? (
                        <span className="config-status-pill is-warning">
                          {item.installed === false ? t('未安装') : t('已停用')}
                        </span>
                      ) : null}
                    </div>
                    <small className="source-manage-subline">
                      <span>{categoryTitle(categoryOf(item))}</span>
                      {desc ? <span>{desc}</span> : null}
                      {item.account?.loggedIn ? <span>{t('已登录')}</span> : null}
                    </small>
                  </div>
                </div>
                <div className="action-row sources-manage-actions">
                  {item.installed !== false && item.enabled ? (
                    <a
                      className="chip"
                      href={browseHref}
                      onClick={(event) => navigateClick(event, navigate, browseHref)}
                    >
                      {t('站点主页')}
                    </a>
                  ) : null}
                  {item.installed !== false ? (
                    <button
                      type="button"
                      className="chip danger-action"
                      disabled={busy}
                      onClick={() => void uninstall(item.source, name)}
                    >
                      {t('卸载')}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </StateView>
    </div>
  );
}

export function SourcePage({
  source,
  navigate,
  renderEmbeddedReader,
}: {
  source: string;
  navigate: (to: string, replace?: boolean) => void;
  renderEmbeddedReader: (parts: string[], active: boolean) => ReactNode;
}) {
  const prefs = usePreferences();
  const [loadRequested, setLoadRequested] = useState(false);
  const suppressFeed = !prefs.ready || (prefs.settings.dataSavingMode === 'super' && !loadRequested);
  useEffect(() => setLoadRequested(false), [source]);

  const [version, refreshSource] = useState(0);
  useEffect(() => {
    const invalidate = (event: Event) => {
      const target = (event as CustomEvent<{ source?: string }>).detail?.source;
      if (!target || target === source) refreshSource(value => value + 1);
    };
    window.addEventListener('hp:browse-invalidated', invalidate);
    return () => window.removeEventListener('hp:browse-invalidated', invalidate);
  }, [source]);
  const browseParams = new URLSearchParams(window.location.search);
  const manageMode = browseParams.get('tab') === 'manage' || window.location.hash === '#source-management';
  const browseLink = browseParams.get('link') ?? undefined;
  const browseCursor = browseParams.get('cursor') ?? undefined;
  const initialBrowseView = browseParams.get('view');
  const browseFeed = browseParams.get('feed') ?? undefined;
  const state = useAsync(() => api.source(source), [source], undefined, { cacheKey: 'source:' + source, refreshKey: version });
  const presets = (prefs.settings.rememberedFilters ?? {}) as Record<string,string>;
  const scope = JSON.stringify([source, browseFeed ?? state.data?.manifest?.defaultFeed ?? '']);
  const applied = browseLink || ['filters','from','to'].some(key => browseParams.has(key)) ? browseParams : new URLSearchParams(presets[scope]);
  const browseFilters = applied.get('filters') ?? undefined;

  /* Instant client-side Grid/List toggle without network re-fetching! */
  const [layoutOverride, setLayoutOverride] = useState<'grid' | 'list' | undefined>(
    initialBrowseView === 'list' ? 'list' : initialBrowseView === 'grid' ? 'grid' : undefined,
  );
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  useBackDismissable(filterDrawerOpen, () => setFilterDrawerOpen(false));

  const isShortVideoList = state.data?.manifest?.category === 'shortvideo' && (initialBrowseView === 'list' || layoutOverride === 'list');
  const sourceInfo = state.data;
  const isFavoritesTab = browseFeed === '__favorites__';
  const canLoadFeed = !manageMode && !suppressFeed && !isFavoritesTab && sourceInfo?.enabled === true && sourceInfo.installed !== false &&
    (sourceInfo.manifest?.capabilities as Record<string, unknown> | undefined)?.feed === true &&
    (sourceInfo.manifest?.category !== 'shortvideo' || isShortVideoList);

  const from = applied.get('from') ?? '';
  const to = applied.get('to') ?? '';
  const feed = useSourceFeed(
    { source, link: browseLink, feed: browseFeed, filters: browseFilters, cursor: browseCursor, limit: 24 },
    canLoadFeed, prefs.settings.dataSavingMode !== 'super', prefs.settings.incognito === true, version,
    JSON.stringify([from, to]), work => withinWorkDates(work, from, to),
  );
  const { cursor, sentinelRef, moreError, loadingMore, loadMore } = feed;

  function changeView(view: 'grid' | 'list') {
    const anchor = Array.from(document.querySelectorAll<HTMLElement>('[data-site-card]'))
      .find(card => card.getBoundingClientRect().bottom > 0 && card.getBoundingClientRect().top < innerHeight);
    const top = anchor?.getBoundingClientRect().top;
    setLayoutOverride(view);
    if (anchor && top !== undefined) requestAnimationFrame(() => {
      const target = Array.from(document.querySelectorAll<HTMLElement>('[data-site-card]'))
        .find(card => card.dataset.siteCard === anchor.dataset.siteCard);
      if (target) window.scrollBy(0, target.getBoundingClientRect().top - top);
    });
  }

  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);
  const [review, setReview] = useState<ReviewSource>();
  const sourceMoreMenuId = useId();

  useEffect(() => {
    setMessage('');
    setReview(undefined);
    setAccountSheetOpen(false);
  }, [source, manageMode]);

  const sourceSnapshot = useRef<Source | undefined>(undefined);
  if (state.data) sourceSnapshot.current = state.data;
  const details = state.data ?? sourceSnapshot.current;
  const result = details ? ([details, feed.data ?? { items: [] as ApiWork[] }] as const) : undefined;
  const manifest = details?.manifest ?? {};
  const capabilities = (manifest.capabilities ?? {}) as Record<string, unknown>;
  const account = manifest.account as
    | {
        type?: string;
        loginUrl?: string;
        fields?: Array<{ key: string; label: string; hint?: string; secret?: boolean; optional?: boolean }>;
      }
    | undefined;
  const network = manifest.network as { confirmation?: { selector?: string } } | undefined;

  const run = async (operation: 'enable' | 'update' | 'verify', body: Record<string, unknown>) => {
    setBusy(true);
    setMessage(t('正在提交…'));
    try {
      const value = await api.sourceAction(source, operation, body);
      if (value.status !== 'completed') throw new Error(t('服务端未确认操作完成'));
      setMessage(t('服务端状态：') + String(value.status));
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const prepareUpdate = async () => {
    setBusy(true);
    setMessage('');
    try {
      const value = (await api.sourceCheckUpdate(source)) as ReviewSource;
      if (!value.candidate) {
        setMessage(value.installed !== false ? t('当前已是最新版本') : t('服务端未提供可信候选包'));
        return;
      }
      setReview(value);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmUpdate = async () => {
    if (!review) return;
    setBusy(true);
    try {
      const latest = (await api.sourceCheckUpdate(source)) as ReviewSource;
      if (JSON.stringify([latest.version, latest.candidate]) !== JSON.stringify([review.version, review.candidate])) {
        setReview(latest);
        throw new Error(t('候选包或当前版本已变化，请重新审阅后确认'));
      }
      await run('update', {
        action: review.installed ? 'update' : 'install',
        expectedSha256: review.candidate?.sha256,
        expectedVersion: review.candidate?.version,
        expectedCurrentVersion: review.version ?? null,
      });
      setReview(undefined);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const boards = Array.isArray(manifest.rankings) ? (manifest.rankings as Array<{ key: string; label: string }>) : [];
  const rawFeeds = Array.isArray(manifest.feeds) ? (manifest.feeds as Array<{ key: string; label: string }>) : [];
  const hasRemoteFavorites = capabilities.favorites === true;
  const feeds = hasRemoteFavorites
    ? [...rawFeeds, { key: '__favorites__', label: t('原站收藏') }]
    : rawFeeds;
  const activeFeed = browseFeed ?? String(manifest.defaultFeed ?? rawFeeds[0]?.key ?? '');
  const selectedFeed = (Array.isArray(manifest.feeds) ? manifest.feeds : []).find(
    (item: { key?: string }) => item.key === activeFeed,
  ) as { options?: SourceFilterDeclaration[]; commonFilters?: Record<string, unknown> } | undefined;
  const inlineCategorySpec = !browseLink && !isFavoritesTab ? resolveInlineCategorySpec(activeFeed, selectedFeed?.options) : undefined;
  const hasBrowseFilters = !isFavoritesTab && Boolean(selectedFeed?.options?.length || Object.keys(selectedFeed?.commonFilters ?? {}).length);
  const canSubscribeFeed = Boolean(
    !manageMode &&
      !isFavoritesTab &&
      activeFeed &&
      !browseLink &&
      hasUpdateDimension(manifest, 'feed'),
  );
  const currentFeedSub = canSubscribeFeed
    ? (() => {
        const { values, common } = splitFilterPayload(browseFilters);
        return buildFeedCondition(manifest, activeFeed, values, common);
      })()
    : undefined;

  useEffect(() => {
    document
      .querySelector<HTMLElement>('.feed-tabs [aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeFeed]);

  const sections = feed.data?.sections ?? [];
  const ungrouped = feed.data?.items ?? [];
  const effectiveLayout = layoutOverride ?? (manifest.browseLayout === 'list' ? 'list' : 'grid');

  if (!manageMode && !suppressFeed && details?.enabled && manifest.category === 'shortvideo' && !isShortVideoList) {
    return (
      <ShortVideoPage
        source={source}
        manifest={manifest}
        navigate={navigate}
        renderReader={renderEmbeddedReader}
      />
    );
  }

  const extraNavLinks = [
    capabilities.reverseSearch === true
      ? { href: '/search?mode=reverse&source=' + encodeURIComponent(source) + '#reverse-search', label: t('以图搜图'), primary: true }
      : null,
    capabilities.subscription === true
      ? { href: '/channel/' + encodeURIComponent(source), label: t('打开频道'), primary: false }
      : null,
    capabilities.album === true
      ? { href: '/album/' + encodeURIComponent(source), label: t('打开相册'), primary: false }
      : null,
    capabilities.metadataSearch === true
      ? { href: '/search?q=&scope=metadata&source=' + encodeURIComponent(source), label: t('搜索此站资料'), primary: capabilities.reverseSearch !== true }
      : null,
  ].filter((item): item is { href: string; label: string; primary: boolean } => Boolean(item));
  const foldExtrasToMenu = capabilities.feed === true && extraNavLinks.length > 0;

  return (
    <div className="source-page-shell">
      <PageHeader
        leading={
          <SourceAvatar
            sourceKey={source}
            name={pluginText(manifest, String(manifest.name ?? source))}
            category={String(manifest.category ?? '')}
            brandColor={manifest.color}
            size="lg"
          />
        }
        title={pluginText(manifest, String(manifest.name ?? source))}
        description={
          manifest.metadataOnly
            ? t(categoryLabels[String(manifest.category ?? '')] ?? '内容站点') + ' · ' + t('资料站点')
            : t(categoryLabels[String(manifest.category ?? '')] ?? '内容站点')
        }
      >
        {manifest.category === 'shortvideo' && isShortVideoList ? (
          <button type="button" className="chip" onClick={() => setLayoutOverride(undefined)}>
            {t('短视频')}
          </button>
        ) : null}
        {manageMode ? (
          <button
            type="button"
            className="chip"
            onClick={() => navigate('/source/' + encodeURIComponent(source), true)}
          >
            {t('站点主页')}
          </button>
        ) : (
          <button
            type="button"
            className="chip icon-only-chip"
            aria-label={t('站点设置')}
            title={t('站点设置')}
            onClick={() => navigate('/source/' + encodeURIComponent(source) + '?tab=manage', true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
        )}
      </PageHeader>

      {!manageMode ? (
        <div className="source-toolbar-strip">
          {result && feeds.length ? (
            <nav className="feed-tabs" aria-label={t('站点分区')}>
              {feeds.map((item) => {
                const href = '/source/' + encodeURIComponent(source) + '?feed=' + encodeURIComponent(item.key);
                return (
                  <a
                    key={item.key}
                    className={activeFeed === item.key ? 'active' : ''}
                    aria-current={activeFeed === item.key ? 'page' : undefined}
                    href={href}
                    onClick={(event) => navigateClick(event, navigate, href, true)}
                  >
                    {pluginText(manifest, item.label)}
                  </a>
                );
              })}
            </nav>
          ) : null}
          <div className="source-quick-actions" role="toolbar" aria-label={t('站点工具')}>
            {account && details?.enabled === true ? (
              <button type="button" className="chip" onClick={() => setAccountSheetOpen(true)}>
                {details.account?.loggedIn ? t('已登录') : t('站点登录')}
              </button>
            ) : null}
            {currentFeedSub ? (
              <QuickSubscribeButton
                source={source}
                dimension={currentFeedSub.dimension}
                target={currentFeedSub.target}
                label={currentFeedSub.label}
                buttonLabel={t('订阅当前条件')}
                subscribedLabel={t('已订阅此条件')}
              />
            ) : null}
            {hasBrowseFilters ? (
              <button type="button" className="chip" onClick={() => setFilterDrawerOpen(true)}>
                {t('筛选')}
              </button>
            ) : null}
            {capabilities.search === true || capabilities.metadataSearch === true ? (
              <button
                type="button"
                className={`chip ${searchOpen ? 'active' : ''}`}
                aria-expanded={searchOpen}
                onClick={() => setSearchOpen((v) => !v)}
              >
                {t('站内搜索')}
              </button>
            ) : null}
            <div className="view-toggle-group" role="group" aria-label={t('视图')}>
              <button
                type="button"
                className={`view-toggle-btn ${effectiveLayout === 'grid' ? 'active' : ''}`}
                aria-pressed={effectiveLayout === 'grid'}
                aria-label={t('网格')}
                title={t('网格')}
                onClick={() => changeView('grid')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <rect x="14" y="14" width="7" height="7" rx="1" />
                </svg>
              </button>
              <button
                type="button"
                className={`view-toggle-btn ${effectiveLayout === 'list' ? 'active' : ''}`}
                aria-pressed={effectiveLayout === 'list'}
                aria-label={t('列表')}
                title={t('列表')}
                onClick={() => changeView('list')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            {foldExtrasToMenu ? (
              <div className="popover-anchor-wrap">
                <button
                  type="button"
                  className="chip"
                  aria-label={t('更多')}
                  aria-controls={sourceMoreMenuId}
                  {...({ popovertarget: sourceMoreMenuId, popovertargetaction: 'toggle' } as Record<string, string>)}
                >
                  {t('更多')}
                </button>
                <div
                  id={sourceMoreMenuId}
                  className="native-popover-menu"
                  {...({ popover: 'auto' } as Record<string, string>)}
                >
                  {extraNavLinks.map((item) => (
                    <a
                      key={item.href}
                      className="popover-menu-item"
                      href={item.href}
                      onClick={(event) => {
                        (document.getElementById(sourceMoreMenuId) as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
                        navigateClick(event, navigate, item.href);
                      }}
                    >
                      {item.label}
                    </a>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {!manageMode && suppressFeed ? (
        <p>
          <button className="chip" disabled={!prefs.ready} onClick={() => setLoadRequested(true)}>
            {t('加载站点作品')}
          </button>
        </p>
      ) : null}

      {!manageMode && sourceInfo?.enabled && browseLink && browseParams.get('authorQueue')==='1' && browseParams.get('author') ? <CollectAuthorQueue source={source} url={browseLink} author={browseParams.get('author')!}/> : null}
      {!manageMode && result ? (
        <>
          {!suppressFeed && details?.enabled === true && inlineCategorySpec ? (
            <SourceInlineCategoryBar
              source={source}
              manifest={manifest}
              activeFeed={activeFeed}
              categoryOpt={inlineCategorySpec.categoryOpt}
              parentOpt={inlineCategorySpec.parentOpt}
              browseFilters={browseFilters}
              from={from}
              to={to}
              hasSavedPreset={Boolean(presets[scope])}
              navigate={navigate}
              onVerified={() => feed.retry()}
            />
          ) : null}
          {searchOpen && (capabilities.search === true || capabilities.metadataSearch === true) ? (
            <section id="source-search" className="source-inline-search" aria-label={t('站内搜索与筛选')}>
              <SourceSearchForm key={source} source={source} manifest={manifest} navigate={navigate} />
            </section>
          ) : null}
        </>
      ) : null}

      {filterDrawerOpen ? (
        <AdaptiveSheet
          open={filterDrawerOpen}
          side="right"
          title={t('目录筛选与排序')}
          closeLabel={t('关闭')}
          onClose={() => setFilterDrawerOpen(false)}
        >
          <SourceSearchForm
            key={'browse:' + source + (browseFeed ?? '') + (browseFilters ?? '')}
            source={source}
            manifest={manifest}
            navigate={navigate}
            browse
            onApplied={() => setFilterDrawerOpen(false)}
          />
        </AdaptiveSheet>
      ) : null}

      {!manageMode ? (
        <StateView loading={state.loading && !details} error={state.error} empty={false}>
        {result ? (
          <>
            {!foldExtrasToMenu && extraNavLinks.length > 0 ? (
              <div className="action-row">
                {extraNavLinks.map((item) => (
                  <a
                    key={item.href}
                    className={item.primary ? 'primary-link' : 'secondary-link'}
                    href={item.href}
                    onClick={(event) => navigateClick(event, navigate, item.href)}
                  >
                    {item.label}
                  </a>
                ))}
              </div>
            ) : null}
            {boards.length ? (
              <nav className="source-directory" aria-label={t('站点榜单')}>
                {boards.map((board) => (
                  <a
                    key={board.key}
                    href={'/rankings?source=' + encodeURIComponent(source) + '&board=' + encodeURIComponent(board.key)}
                    onClick={(event) => navigateClick(event, navigate, event.currentTarget.getAttribute('href')!)}
                  >
                    {pluginText(manifest, board.label)}
                  </a>
                ))}
              </nav>
            ) : null}

            {isFavoritesTab && hasRemoteFavorites ? (
              <SourceRemoteFavoritesPanel
                source={source}
                view={effectiveLayout}
                navigate={navigate}
                onOpenLogin={account ? () => setAccountSheetOpen(true) : undefined}
              />
            ) : capabilities.feed === true ? (
              <StateView
                loading={feed.loading}
                error={feed.data ? undefined : feed.error}
                read={{ source, onRetry: feed.retry }}
                empty={!feed.loading && !feed.error && !cursor && !ungrouped.length && !sections.length}
              >
                {sections.map((section) => {
                  let sectionIndex: number | undefined;
                  try {
                    const [page, index] = JSON.parse(section.key);
                    if (page === 1) sectionIndex = index;
                  } catch {
                    /* ignore */
                  }
                  return effectiveLayout === 'list' ? (
                    <section
                      key={section.key}
                      id={sectionIndex === undefined ? undefined : 'section-' + source + '-' + sectionIndex}
                      tabIndex={-1}
                    >
                      <h2>{section.title}</h2>
                      <WorkGrid firstAspect={feed.data?.aspect} items={section.items} view="list" navigate={navigate} cacheScope="cards" />
                    </section>
                  ) : (
                    <ContentShelf
                      key={section.key}
                      local
                      shelf={{ ...section, source, sectionIndex }}
                      navigate={navigate}
                      renderItem={(work) => <WorkCard coverAspect={feed.data?.aspect} work={work} navigate={navigate} cacheScope="cards" />}
                    />
                  );
                })}
                {ungrouped.length ? (
                  <>
                    {feeds.length <= 1 ? (
                      <h2>{pluginText(manifest, feeds.find((item) => item.key === activeFeed)?.label ?? t('内容列表'))}</h2>
                    ) : null}
                    <WorkGrid firstAspect={feed.data?.aspect} items={ungrouped} view={effectiveLayout} navigate={navigate} cacheScope="cards" />
                  </>
                ) : null}

              </StateView>
            ) : (
              <p className="muted">
                {capabilities.subscription ||
                capabilities.album ||
                capabilities.reverseSearch ||
                capabilities.search ||
                capabilities.metadataSearch ||
                boards.length
                  ? t('此站点不提供公开推荐，使用上方的可用入口浏览。')
                  : t('此来源不提供公开目录，可从已收藏作品或单条播放链接进入。')}
              </p>
            )}

            {feed.data && feed.error ? <StateView error={feed.error} read={{ source, onRetry: feed.retry }}>{null}</StateView> : null}
            {capabilities.feed === true && cursor && !feed.error ? (
              <>
              <div ref={sentinelRef} style={{ height: 1 }} aria-hidden="true" />
              <nav className={`pagination ${moreError ? 'has-more-error' : ''}`} aria-label={t('列表分页')}>
                {moreError ? (
                  <div className="pagination-error-bar" role="status">
                    <span>{errorMessage(moreError)}</span>
                    <div className="pagination-error-actions">
                      <ReadVerification source={source} error={moreError} onRetry={() => void loadMore()} />
                      <button className="chip" disabled={loadingMore} onClick={() => void loadMore()}>
                        {loadingMore ? t('正在加载') : t('重试')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="chip" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore ? t('正在加载') : t('加载更多')}
                  </button>
                )}
              </nav>
              </>
            ) : null}
          </>
        ) : null}
        </StateView>
      ) : null}

      {manageMode ? (
        <StateView loading={state.loading && !result} error={result ? undefined : state.error} empty={false}>
          {result ? (() => {
            const site = result[0];
            const siteVersion = typeof manifest.version === 'string' ? manifest.version : typeof (site as ReviewSource).version === 'string' ? (site as ReviewSource).version : '';
            const statusTone = !Object.keys(manifest).length || site.error || String(site.status ?? manifest.status ?? '') === 'unavailable'
              ? 'is-danger'
              : !site.enabled
                ? 'is-neutral'
                : ['rate_limited', 'limited', 'login_required', 'verification_required', 'partial'].includes(String(site.status ?? manifest.status ?? ''))
                  ? 'is-warning'
                  : 'is-success';
            const statusText = details?.installed === false
              ? t('未安装')
              : site.enabled
                ? t('已启用')
                : t('已停用');

            return (
              <section id="source-management" className="source-management-tools source-manage-stack">
                <section className="source-manage-section source-config-hero" aria-label={t('站点设置')}>
                  <div className="source-config-hero-top">
                    <div className="source-config-identity">
                      {statusTone !== 'is-success' ? (
                        <span className={`config-status-pill ${statusTone}`}>
                          <span className="config-status-text">{statusText}</span>
                        </span>
                      ) : null}
                      <span className="source-config-meta">
                        <span className="meta-code-tag">{source}</span>
                        {siteVersion ? <span className="meta-code-tag">v{siteVersion}</span> : null}
                      </span>
                    </div>
                    {details?.installed !== false ? (
                      <label className="source-enable-switch" title={site.enabled ? t('停用站点') : t('启用站点')}>
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={site.enabled ? t('停用站点') : t('启用站点')}
                          checked={site.enabled}
                          disabled={busy}
                          onChange={() => void run('enable', { enabled: !site.enabled })}
                        />
                      </label>
                    ) : null}
                  </div>

                  <div className="source-config-toolbar">
                    {typeof manifest.homepage === 'string' ? (
                      <a className="secondary-link source-tool-btn" href={manifest.homepage} target="_blank" rel="noreferrer">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                          <polyline points="15 3 21 3 21 9" />
                          <line x1="10" y1="14" x2="21" y2="3" />
                        </svg>
                        <span>{t('打开原站')}</span>
                      </a>
                    ) : null}
                    <button type="button" className="secondary-link source-tool-btn" disabled={busy} onClick={() => void prepareUpdate()}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                        <polyline points="21 3 21 9 15 9" />
                      </svg>
                      <span>{details?.installed === false ? t('安装') : t('更新')}</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-link source-tool-btn"
                      disabled={busy || details?.installed === false}
                      onClick={async () => {
                        if (await confirmAction(t('回滚到上一可用插件版本？'))) void run('update', { action: 'rollback' });
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="1 4 1 10 7 10" />
                        <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                      </svg>
                      <span>{t('回滚')}</span>
                    </button>
                    {network?.confirmation ? (
                      <button
                        type="button"
                        className="secondary-link source-tool-btn"
                        disabled={busy}
                        onClick={() => void run('verify', { url: manifest.homepage, selector: network.confirmation?.selector })}
                      >
                        <span>{t('验证站点')}</span>
                      </button>
                    ) : null}
                    {details?.installed !== false && details?.enabled === true ? (
                      <SourceLoginControls
                        source={source}
                        verification
                        triggerClassName="secondary-link source-tool-btn"
                        onCompleted={() => setMessage(t('站点验证已完成，请返回内容页面重试。'))}
                      />
                    ) : null}
                  </div>

                  {message ? <p className="config-inline-notice" role="status">{message}</p> : null}
                </section>

                <SourceStatus
                  source={site}
                  manifest={manifest}
                  onOpenLogin={account && details?.enabled === true ? () => setAccountSheetOpen(true) : undefined}
                />

                {review ? (
                  <SourcePackageReview
                    item={review}
                    action={review.installed ? 'update' : 'install'}
                    busy={busy}
                    onConfirm={() => void confirmUpdate()}
                    onCancel={() => {
                      setReview(undefined);
                      setMessage(t('已取消审阅，未提交安装或更新请求'));
                    }}
                  />
                ) : null}

                {details?.installed !== false ? (
                  <SourceManagement
                    key={source}
                    source={source}
                    manifest={manifest}
                    enabled={details?.enabled === true}
                    hideVerification
                    onOpenAccount={account ? () => setAccountSheetOpen(true) : undefined}
                  />
                ) : null}
              </section>
            );
          })() : null}
        </StateView>
      ) : null}

      <SourceAccountSheet
        source={accountSheetOpen ? source : null}
        initialRecord={details}
        hideSettingsLink={manageMode}
        onClose={() => setAccountSheetOpen(false)}
        navigate={navigate}
        onUpdated={() => {
          if (!manageMode) feed.retry();
        }}
      />
    </div>
  );
}
