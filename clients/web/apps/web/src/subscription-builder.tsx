import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { StatusMessage, showToast } from '@hentai-park/design-system';
import { api, request, type ApiWork, type Source, type Subscription } from './api.js';
import { navigateClick } from './app/app-context.js';
import { MediaPlaceholderIcon, categoryLabels } from './browse-ui.js';
import { CoverImage } from './cover-image.js';
import { SourceAvatar } from './home-source.js';
import { pluginText, t } from './i18n.js';
import { errorMessage } from './page-ui.js';
import {
  buildFeedCondition,
  buildSearchCondition,
  dimensionDisplayLabel,
  getUpdateDimensions,
  notifySubscriptionsChanged,
  type FeedDef,
  type FilterFieldDef,
  type FilterValueDef,
} from './subscription-condition.js';

const COMMON_DIMENSION_LABELS: Record<string, string> = {
  score: '评分',
  favorites: '收藏数',
  views: '播放 / 浏览',
  duration: '时长（分钟）',
  pages: '页数',
  date: '发布时间',
};

const POPULAR_NO_LOGIN_KEYS = ['ehentai', 'jm', 'danbooru', 'e621', 'hanime1', 'rule34video', 'feed51cg', 'pornhub'];
const COMMUNITY_KEYS = ['pixiv', 'x', 'fanbox', 'reddit', 'telegram'];

type BuilderMode = 'feed' | 'search_combo' | 'posts' | 'work' | 'code' | 'series';

function modeLabel(mode: BuilderMode): string {
  switch (mode) {
    case 'feed':
      return t('按栏目与筛选');
    case 'search_combo':
      return t('按关键词与筛选');
    case 'posts':
      return t('原站关注 / 频道');
    case 'work':
      return t('连载追更');
    case 'code':
      return t('番号追更');
    case 'series':
      return t('系列更新');
  }
}

export function SubscriptionOnboarding({
  sources,
  navigate,
  onOpenBuilder,
}: {
  sources: Source[];
  navigate: (href: string) => void;
  onOpenBuilder: (preset?: { source?: string; mode?: BuilderMode }) => void;
}) {
  const quickBrowseSources = useMemo(() => {
    const enabled = sources.filter(
      (s) => s.enabled && s.installed !== false && (s.manifest?.capabilities as Record<string, unknown> | undefined)?.subscriptionUpdates === true,
    );
    const picked: Source[] = [];
    for (const key of POPULAR_NO_LOGIN_KEYS) {
      const hit = enabled.find((s) => s.source === key);
      if (hit) picked.push(hit);
    }
    if (picked.length < 6) {
      for (const s of enabled) {
        if (picked.length >= 8) break;
        if (!picked.some((p) => p.source === s.source) && !(s.manifest?.account as { required?: boolean } | undefined)?.required) {
          picked.push(s);
        }
      }
    }
    return picked.slice(0, 8);
  }, [sources]);

  const communitySources = useMemo(() => {
    return COMMUNITY_KEYS.map((key) => sources.find((s) => s.source === key && s.enabled && s.installed !== false)).filter(
      (item): item is Source => Boolean(item),
    );
  }, [sources]);

  return (
    <section className="sub-onboarding" aria-label={t('订阅上手向导')}>
      <div className="sub-onboarding-hero">
        <h2>{t('从你喜欢的站点开始追更')}</h2>
        <p className="muted">
          {t('不用手填复杂参数——逛站点时随时点「订阅当前条件」，或直接同步已登录站点的关注列表。')}
        </p>
      </div>

      <div className="sub-onboarding-grid">
        <article className="sub-onboarding-card is-recommended">
          <div className="sub-onboarding-card-head">
            <span className="sub-onboarding-step">1</span>
            <div>
              <h3>{t('逛站点顺手一键订阅')}</h3>
              <p className="muted">{t('进入站点挑好分类、筛选或搜好词，点顶部的「订阅当前条件」即可自动追更。')}</p>
            </div>
          </div>
          {quickBrowseSources.length > 0 ? (
            <div className="sub-onboarding-chips">
              {quickBrowseSources.map((src) => {
                const name = pluginText(src.manifest ?? {}, String(src.manifest?.name ?? src.source));
                const href = '/source/' + encodeURIComponent(src.source);
                return (
                  <a
                    key={src.source}
                    className="sub-onboarding-site-chip"
                    href={href}
                    onClick={(event) => navigateClick(event, navigate, href)}
                  >
                    <SourceAvatar
                      sourceKey={src.source}
                      name={name}
                      category={String(src.manifest?.category ?? '')}
                      brandColor={typeof src.manifest?.color === 'string' ? src.manifest.color : undefined}
                      size="sm"
                    />
                    <span>{name}</span>
                  </a>
                );
              })}
            </div>
          ) : null}
          <div className="sub-onboarding-card-foot">
            <a
              className="primary-link"
              href="/discover"
              onClick={(event) => navigateClick(event, navigate, '/discover')}
            >
              {t('去发现页浏览推荐')}
            </a>
          </div>
        </article>

        <article className="sub-onboarding-card">
          <div className="sub-onboarding-card-head">
            <span className="sub-onboarding-step">2</span>
            <div>
              <h3>{t('导入原站关注与频道')}</h3>
              <p className="muted">{t('先登录对应站点账号，即可直接从关注列表一键勾选导入画师或频道。')}</p>
            </div>
          </div>
          <ul className="sub-onboarding-community-list">
            {communitySources.map((src) => {
              const name = pluginText(src.manifest ?? {}, String(src.manifest?.name ?? src.source));
              const loginHref = '/source/' + encodeURIComponent(src.source) + '?tab=manage';
              return (
                <li key={src.source} className="sub-onboarding-community-row">
                  <span className="sub-onboarding-community-meta">
                    <SourceAvatar
                      sourceKey={src.source}
                      name={name}
                      category={String(src.manifest?.category ?? '')}
                      brandColor={typeof src.manifest?.color === 'string' ? src.manifest.color : undefined}
                      size="sm"
                    />
                    <strong>{name}</strong>
                  </span>
                  <span className="sub-onboarding-community-actions">
                    <a
                      className="chip"
                      href={loginHref}
                      onClick={(event) => navigateClick(event, navigate, loginHref)}
                    >
                      {t('登录配置')}
                    </a>
                    <button
                      type="button"
                      className="chip"
                      onClick={() => onOpenBuilder({ source: src.source, mode: 'posts' })}
                    >
                      {t('导入关注')}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        </article>

        <article className="sub-onboarding-card">
          <div className="sub-onboarding-card-head">
            <span className="sub-onboarding-step">3</span>
            <div>
              <h3>{t('按条件可视化创建')}</h3>
              <p className="muted">
                {t('自由选择任意站点的栏目、关键词、分级、排序或番号，支持先预览匹配内容再保存。')}
              </p>
            </div>
          </div>
          <div className="sub-onboarding-card-foot">
            <button
              type="button"
              className="secondary-link"
              onClick={() => onOpenBuilder()}
            >
              {t('打开条件构建器')}
            </button>
            <a
              className="chip"
              href="/settings?section=network"
              onClick={(event) => navigateClick(event, navigate, '/settings?section=network')}
            >
              {t('网络与代理设置')}
            </a>
          </div>
        </article>
      </div>
    </section>
  );
}

export function SubscriptionBuilderDialog({
  open,
  editing,
  preset,
  availableSources,
  existingSubscriptions,
  navigate,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing?: Subscription;
  preset?: { source?: string; mode?: BuilderMode };
  availableSources: Source[];
  existingSubscriptions: Subscription[];
  navigate: (href: string) => void;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [sourceKey, setSourceKey] = useState('');
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [sourceQuery, setSourceQuery] = useState('');
  const [mode, setMode] = useState<BuilderMode>('feed');

  // Feed condition state
  const [feedKey, setFeedKey] = useState('');
  const [feedValues, setFeedValues] = useState<Record<string, unknown>>({});

  // Search / filter condition state
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchValues, setSearchValues] = useState<Record<string, unknown>>({});

  // Common filter state (shared by active feed / search mode)
  const [commonDim, setCommonDim] = useState('');
  const [commonSort, setCommonSort] = useState('');
  const [commonMin, setCommonMin] = useState('');
  const [commonMax, setCommonMax] = useState('');

  // Dynamic filter options cache
  const [dynamicOptions, setDynamicOptions] = useState<Record<string, FilterValueDef[]>>({});

  // Direct text target (posts / work / code / series)
  const [rawTarget, setRawTarget] = useState('');
  const [label, setLabel] = useState('');
  const [notify, setNotify] = useState(true);

  // Remote channel picker (posts mode)
  const [pickerKind, setPickerKind] = useState<'creator' | 'community'>('creator');
  const [pickerFilter, setPickerFilter] = useState('');
  const [pickerItems, setPickerItems] = useState<Array<{ id: string; label: string }>>([]);
  const [pickerCursor, setPickerCursor] = useState<string>();
  const [pickerMore, setPickerMore] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerNeedsLogin, setPickerNeedsLogin] = useState(false);
  const [quickBusyId, setQuickBusyId] = useState('');
  const [batchImporting, setBatchImporting] = useState(false);

  // Live preview
  const [previewItems, setPreviewItems] = useState<ApiWork[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewChecked, setPreviewChecked] = useState(false);
  const previewAbort = useRef<AbortController | null>(null);

  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');

  const selectedSource = useMemo(
    () => availableSources.find((item) => item.source === sourceKey),
    [availableSources, sourceKey],
  );
  const manifest = selectedSource?.manifest ?? {};
  const caps = (manifest.capabilities ?? {}) as Record<string, unknown>;
  const subDecl = (manifest.subscription ?? {}) as Record<string, unknown>;
  const rawDims = useMemo(() => getUpdateDimensions(manifest), [manifest]);
  const feeds = useMemo(
    () => (Array.isArray(manifest.feeds) ? (manifest.feeds as FeedDef[]) : []),
    [manifest],
  );
  const searchFilters = useMemo(
    () => (Array.isArray(manifest.searchFilters) ? (manifest.searchFilters as FilterFieldDef[]) : []),
    [manifest],
  );
  const searchCommonDef = useMemo(
    () => (manifest.searchCommonFilters ?? {}) as Record<string, { range?: boolean | string[]; sort?: boolean | string[] }>,
    [manifest],
  );

  const availableModes = useMemo<BuilderMode[]>(() => {
    const out: BuilderMode[] = [];
    const has = (k: string) => rawDims.some((d) => d.key === k);
    if (has('posts')) out.push('posts');
    if (has('feed') && feeds.length > 0) out.push('feed');
    if (has('search') || has('filter')) out.push('search_combo');
    if (has('code')) out.push('code');
    if (has('series')) out.push('series');
    if (has('work')) out.push('work');
    return out;
  }, [rawDims, feeds]);

  const activeFeedDef = useMemo(
    () => feeds.find((f) => f.key === feedKey) ?? feeds[0],
    [feeds, feedKey],
  );

  const resetCommonFromObject = (rawCommon?: Record<string, unknown>) => {
    const entries = rawCommon && typeof rawCommon === 'object' ? Object.entries(rawCommon) : [];
    const first = entries[0];
    if (first && first[1] && typeof first[1] === 'object') {
      const val = first[1] as { min?: unknown; max?: unknown; order?: unknown };
      setCommonDim(first[0]);
      setCommonSort(typeof val.order === 'string' ? val.order : '');
      setCommonMin(val.min !== undefined && val.min !== null ? String(val.min) : '');
      setCommonMax(val.max !== undefined && val.max !== null ? String(val.max) : '');
    } else {
      setCommonDim('');
      setCommonSort('');
      setCommonMin('');
      setCommonMax('');
    }
  };

  const buildCommonObject = (): Record<string, unknown> => {
    if (!commonDim) return {};
    const entry: Record<string, unknown> = {};
    if (commonMin.trim() !== '' && Number.isFinite(Number(commonMin))) entry.min = Number(commonMin);
    if (commonMax.trim() !== '' && Number.isFinite(Number(commonMax))) entry.max = Number(commonMax);
    if (commonSort) entry.order = commonSort;
    return Object.keys(entry).length ? { [commonDim]: entry } : {};
  };

  // Sync dialog open/close
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else {
      previewAbort.current?.abort();
      if (el.open) el.close();
    }
  }, [open]);

  // Initialize state whenever dialog opens
  useEffect(() => {
    if (!open) return;
    setDialogError('');
    setPreviewItems([]);
    setPreviewError('');
    setPreviewChecked(false);
    setSourceQuery('');
    setSourcePickerOpen(false);
    setPickerKind('creator');
    setPickerFilter('');
    setDynamicOptions({});

    const pickDefaultSource = () => {
      if (editing?.source) return editing.source;
      if (preset?.source && availableSources.some((s) => s.source === preset.source)) return preset.source;
      for (const pref of ['ehentai', 'e621', 'pixiv', 'danbooru', 'jm', 'rule34video']) {
        if (availableSources.some((s) => s.source === pref)) return pref;
      }
      return availableSources[0]?.source ?? '';
    };

    const nextSrc = pickDefaultSource();
    setSourceKey(nextSrc);
    const srcMeta = availableSources.find((s) => s.source === nextSrc)?.manifest ?? {};
    const srcFeeds = Array.isArray(srcMeta.feeds) ? (srcMeta.feeds as FeedDef[]) : [];
    const srcDims = getUpdateDimensions(srcMeta);
    const defaultFeed = String(srcMeta.defaultFeed || srcFeeds[0]?.key || '');

    setNotify(editing?.notify ?? true);
    setLabel(editing?.label ?? '');

    if (editing) {
      if (editing.dimension === 'feed') {
        setMode('feed');
        try {
          const parsed = JSON.parse(editing.target) as {
            feed?: string;
            options?: Record<string, unknown>;
            common?: Record<string, unknown>;
          };
          setFeedKey(parsed.feed || defaultFeed);
          setFeedValues(parsed.options ?? {});
          resetCommonFromObject(parsed.common);
        } catch {
          setFeedKey(defaultFeed);
          setFeedValues({});
          resetCommonFromObject();
        }
        setSearchKeyword('');
        setSearchValues({});
        setRawTarget('');
      } else if (editing.dimension === 'filter') {
        setMode('search_combo');
        try {
          const parsed = JSON.parse(editing.target) as {
            keyword?: string;
            filters?: Record<string, unknown>;
            common?: Record<string, unknown>;
          };
          setSearchKeyword(String(parsed.keyword ?? ''));
          setSearchValues(parsed.filters ?? {});
          resetCommonFromObject(parsed.common);
        } catch {
          setSearchKeyword(editing.target);
          setSearchValues({});
          resetCommonFromObject();
        }
        setFeedKey(defaultFeed);
        setFeedValues({});
        setRawTarget('');
      } else if (editing.dimension === 'search') {
        setMode('search_combo');
        setSearchKeyword(editing.target);
        setSearchValues({});
        setFeedKey(defaultFeed);
        setFeedValues({});
        resetCommonFromObject();
        setRawTarget('');
      } else {
        setMode(
          (['posts', 'work', 'code', 'series'].includes(editing.dimension)
            ? editing.dimension
            : 'work') as BuilderMode,
        );
        setRawTarget(editing.target);
        setFeedKey(defaultFeed);
        setFeedValues({});
        setSearchKeyword('');
        setSearchValues({});
        resetCommonFromObject();
      }
    } else {
      const hasDim = (k: string) => srcDims.some((d) => d.key === k);
      const initialMode: BuilderMode =
        preset?.mode &&
        ((preset.mode === 'search_combo' && (hasDim('search') || hasDim('filter'))) || hasDim(preset.mode))
          ? preset.mode
          : hasDim('posts')
            ? 'posts'
            : hasDim('feed') && srcFeeds.length > 0
              ? 'feed'
              : hasDim('search') || hasDim('filter')
                ? 'search_combo'
                : ((srcDims[0]?.key as BuilderMode) ?? 'feed');
      setMode(initialMode);
      setFeedKey(defaultFeed);
      setFeedValues({});
      setSearchKeyword('');
      setSearchValues({});
      resetCommonFromObject();
      setRawTarget('');
    }
  }, [open, editing, preset, availableSources]);

  const handleSelectSource = (nextKey: string) => {
    setSourceKey(nextKey);
    setSourcePickerOpen(false);
    setDialogError('');
    setPreviewItems([]);
    setPreviewError('');
    setPreviewChecked(false);
    setDynamicOptions({});
    setFeedValues({});
    setSearchValues({});
    setSearchKeyword('');
    setRawTarget('');
    setLabel('');
    resetCommonFromObject();

    const nextManifest = availableSources.find((s) => s.source === nextKey)?.manifest ?? {};
    const nextFeeds = Array.isArray(nextManifest.feeds) ? (nextManifest.feeds as FeedDef[]) : [];
    const nextDims = getUpdateDimensions(nextManifest);
    const hasDim = (k: string) => nextDims.some((d) => d.key === k);
    setFeedKey(String(nextManifest.defaultFeed || nextFeeds[0]?.key || ''));
    if (hasDim('posts')) setMode('posts');
    else if (hasDim('feed') && nextFeeds.length > 0) setMode('feed');
    else if (hasDim('search') || hasDim('filter')) setMode('search_combo');
    else setMode((nextDims[0]?.key as BuilderMode) ?? 'feed');
  };

  // Load dynamic filter options when needed
  useEffect(() => {
    if (!open || !sourceKey || caps.filterOptions !== true) return;
    if (mode !== 'feed' && mode !== 'search_combo') return;
    const scope = mode === 'feed' ? 'feed' : 'search';
    const defs = mode === 'feed' ? activeFeedDef?.options ?? [] : searchFilters;
    const dynamicDefs = defs.filter((d) => d.dynamic === true);
    if (!dynamicDefs.length) return;
    const values = mode === 'feed' ? feedValues : searchValues;
    const abort = new AbortController();
    for (const def of dynamicDefs) {
      const body: Record<string, unknown> = {
        scope,
        filter: def.key,
        values,
        ...(scope === 'feed' && activeFeedDef?.key ? { feed: activeFeedDef.key } : {}),
      };
      void api
        .sourceFilterOptions(sourceKey, body, abort.signal)
        .then((res) => {
          if (!abort.signal.aborted && Array.isArray(res.items)) {
            setDynamicOptions((prev) => ({ ...prev, [`${scope}:${activeFeedDef?.key ?? ''}:${def.key}`]: res.items }));
          }
        })
        .catch(() => {});
    }
    return () => abort.abort();
  }, [open, sourceKey, mode, activeFeedDef, feedValues, searchValues, searchFilters, caps.filterOptions]);

  // Remote channel targets picker for `posts` mode
  const canPickChannels = open && !editing && Boolean(sourceKey) && mode === 'posts' && caps.subscription === true;
  const loadPickerTargets = async (src: string, kindVal: string, nextCursor?: string, signal?: AbortSignal) => {
    const base = '/api/v1/channels/' + encodeURIComponent(src);
    setPickerLoading(true);
    if (!nextCursor) setPickerNeedsLogin(false);
    try {
      const merged = new Map<string, { id: string; label: string }>();
      if (!nextCursor) {
        try {
          const savedRes = await request<{ items?: Array<{ id?: unknown; label?: unknown }> }>(base + '/saved', { signal });
          for (const r of savedRes.items ?? []) {
            const id = String(r.id ?? '').trim();
            if (id) merged.set(id, { id, label: String(r.label ?? id) });
          }
        } catch {
          /* ignore */
        }
      }
      if (subDecl.joinedTargets === true) {
        try {
          const q = new URLSearchParams({ kind: kindVal });
          if (nextCursor) q.set('cursor', nextCursor);
          const remote = await request<{ items?: Array<{ id?: unknown; label?: unknown }>; cursor?: string; hasNext?: boolean }>(
            base + '/targets?' + q,
            { signal },
          );
          for (const r of remote.items ?? []) {
            const id = String(r.id ?? '').trim();
            if (id && !merged.has(id)) merged.set(id, { id, label: String(r.label ?? id) });
          }
          if (!signal?.aborted) {
            setPickerCursor(remote.cursor);
            setPickerMore(remote.hasNext === true);
          }
        } catch {
          if (!signal?.aborted) {
            setPickerNeedsLogin(true);
            setPickerMore(false);
          }
        }
      } else if (!signal?.aborted) {
        setPickerMore(false);
        setPickerCursor(undefined);
      }
      if (!signal?.aborted) {
        const nextList = [...merged.values()];
        setPickerItems((prior) =>
          nextCursor
            ? [...new Map([...prior, ...nextList].map((r) => [r.id, r])).values()]
            : nextList,
        );
      }
    } finally {
      if (!signal?.aborted) setPickerLoading(false);
    }
  };

  useEffect(() => {
    if (!canPickChannels) {
      setPickerItems([]);
      setPickerCursor(undefined);
      setPickerMore(false);
      setPickerNeedsLogin(false);
      return;
    }
    const abort = new AbortController();
    setPickerItems([]);
    setPickerCursor(undefined);
    setPickerMore(false);
    setPickerFilter('');
    void loadPickerTargets(sourceKey, pickerKind, undefined, abort.signal);
    return () => abort.abort();
  }, [canPickChannels, sourceKey, pickerKind]);

  const normSubKey = (v: string) => v.trim().replace(/^@/, '').toLocaleLowerCase();
  const isTargetSubscribed = (tgt: string) => {
    const key = normSubKey(tgt);
    return existingSubscriptions.some(
      (it) => it.source === sourceKey && it.dimension === 'posts' && normSubKey(it.target) === key,
    );
  };

  const quickSubscribeCandidate = async (candidate: { id: string; label: string }) => {
    if (!sourceKey) return;
    setQuickBusyId(candidate.id);
    setDialogError('');
    try {
      await api.createSubscription({
        source: sourceKey,
        dimension: 'posts',
        target: candidate.id,
        ...(candidate.label && candidate.label !== candidate.id ? { label: candidate.label } : {}),
        notify,
        enabled: true,
      });
      notifySubscriptionsChanged();
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(t('已加入订阅') + '：' + candidate.label, 'success');
    } catch (reason) {
      setDialogError(errorMessage(reason));
    } finally {
      setQuickBusyId('');
    }
  };

  const filteredPickerItems = pickerItems.filter(
    (row) =>
      !pickerFilter.trim() ||
      [row.id, row.label].join(' ').toLocaleLowerCase().includes(pickerFilter.trim().toLocaleLowerCase()),
  );

  const unsubscribedFiltered = filteredPickerItems.filter((row) => !isTargetSubscribed(row.id));

  const batchSubscribeCandidates = async () => {
    if (!sourceKey || !unsubscribedFiltered.length || batchImporting) return;
    setBatchImporting(true);
    setDialogError('');
    let added = 0;
    try {
      for (const candidate of unsubscribedFiltered.slice(0, 30)) {
        try {
          await api.createSubscription({
            source: sourceKey,
            dimension: 'posts',
            target: candidate.id,
            ...(candidate.label && candidate.label !== candidate.id ? { label: candidate.label } : {}),
            notify,
            enabled: true,
          });
          added++;
        } catch {
          /* skip individual failed entries */
        }
      }
      notifySubscriptionsChanged();
      window.dispatchEvent(new Event('hp:invalidate'));
      showToast(`${t('已批量添加订阅')} (${added})`, 'success');
    } finally {
      setBatchImporting(false);
    }
  };

  // Compute the current resolved subscription payload
  const resolvedPayload = useMemo<{ dimension: string; target: string; autoLabel: string } | undefined>(() => {
    if (!sourceKey) return undefined;
    const common = buildCommonObject();
    if (mode === 'feed') {
      const fKey = activeFeedDef?.key;
      if (!fKey) return undefined;
      const cond = buildFeedCondition(manifest, fKey, feedValues, common);
      return { dimension: 'feed', target: cond.target, autoLabel: cond.label };
    }
    if (mode === 'search_combo') {
      const cond = buildSearchCondition(manifest, searchKeyword, searchValues, common);
      if (!cond) return undefined;
      const hasSearch = rawDims.some((d) => d.key === 'search');
      const hasFilter = rawDims.some((d) => d.key === 'filter');
      if (cond.dimension === 'search' && !hasSearch && hasFilter) {
        return {
          dimension: 'filter',
          target: JSON.stringify({ keyword: cond.target, filters: {} }),
          autoLabel: cond.label,
        };
      }
      if (cond.dimension === 'filter' && !hasFilter && hasSearch && searchKeyword.trim()) {
        return { dimension: 'search', target: searchKeyword.trim(), autoLabel: searchKeyword.trim() };
      }
      return { dimension: cond.dimension, target: cond.target, autoLabel: cond.label };
    }
    const clean = rawTarget.trim();
    if (!clean) return undefined;
    return { dimension: mode, target: clean, autoLabel: clean };
  }, [sourceKey, mode, activeFeedDef, manifest, feedValues, searchKeyword, searchValues, commonDim, commonSort, commonMin, commonMax, rawDims, rawTarget]);

  const runPreview = async () => {
    if (!sourceKey || (mode !== 'feed' && mode !== 'search_combo')) return;
    previewAbort.current?.abort();
    const ctrl = new AbortController();
    previewAbort.current = ctrl;
    setPreviewLoading(true);
    setPreviewError('');
    setPreviewChecked(true);
    try {
      const common = buildCommonObject();
      if (mode === 'feed' && activeFeedDef?.key) {
        const merged: Record<string, unknown> = { ...feedValues };
        if (Object.keys(common).length) merged.common = common;
        const res = await api.works(
          {
            source: sourceKey,
            feed: activeFeedDef.key,
            filters: Object.keys(merged).length ? JSON.stringify(merged) : undefined,
            limit: 6,
          },
          ctrl.signal,
        );
        const list = (res.items ?? []).length
          ? res.items
          : (res.sections ?? []).flatMap((sec) => sec.items ?? []);
        if (!ctrl.signal.aborted) setPreviewItems(list.slice(0, 6));
      } else if (mode === 'search_combo') {
        const merged: Record<string, unknown> = { ...searchValues };
        if (Object.keys(common).length) merged.common = common;
        const res = await api.search(
          {
            source: sourceKey,
            query: searchKeyword.trim(),
            filters: Object.keys(merged).length
              ? (merged as Parameters<typeof api.search>[0]['filters'])
              : undefined,
            limit: 6,
          },
          ctrl.signal,
        );
        if (!ctrl.signal.aborted) setPreviewItems((res.items ?? []).slice(0, 6));
      }
    } catch (reason) {
      if (!ctrl.signal.aborted) {
        setPreviewError(errorMessage(reason));
        setPreviewItems([]);
      }
    } finally {
      if (!ctrl.signal.aborted) setPreviewLoading(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!resolvedPayload) return;
    setBusy(true);
    setDialogError('');
    try {
      const finalLabel = label.trim() || resolvedPayload.autoLabel;
      if (editing) {
        await api.updateSubscription(editing.subscriptionId, {
          target: resolvedPayload.target,
          label: finalLabel || null,
          notify,
          version: editing.version,
        });
      } else {
        await api.createSubscription({
          source: sourceKey,
          dimension: resolvedPayload.dimension,
          target: resolvedPayload.target,
          ...(finalLabel ? { label: finalLabel.slice(0, 128) } : {}),
          notify,
          enabled: true,
        });
      }
      notifySubscriptionsChanged();
      window.dispatchEvent(new Event('hp:invalidate'));
      onSaved(t(editing ? '订阅已更新' : '已加入订阅') + '：' + finalLabel);
      onClose();
    } catch (reason) {
      setDialogError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const linkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      onClose();
      navigate(event.currentTarget.getAttribute('href')!);
    }
  };

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLocaleLowerCase();
    return availableSources.filter((item) => {
      if (!q) return true;
      const name = String(item.manifest?.name ?? item.source).toLocaleLowerCase();
      const desc = String(item.manifest?.description ?? '').toLocaleLowerCase();
      const cat = String(categoryLabels[String(item.manifest?.category ?? '')] ?? '').toLocaleLowerCase();
      return name.includes(q) || item.source.toLocaleLowerCase().includes(q) || desc.includes(q) || cat.includes(q);
    });
  }, [availableSources, sourceQuery]);

  const activeFilterDefs = mode === 'feed' ? activeFeedDef?.options ?? [] : mode === 'search_combo' ? searchFilters : [];
  const activeFilterValues = mode === 'feed' ? feedValues : searchValues;
  const setActiveFilterValue = (key: string, nextVal: unknown) => {
    const setter = mode === 'feed' ? setFeedValues : setSearchValues;
    setter((prev) => {
      const next = { ...prev };
      if (nextVal === undefined || nextVal === '' || nextVal === null) delete next[key];
      else next[key] = nextVal;
      return next;
    });
  };

  const activeCommonSchema = mode === 'feed' ? activeFeedDef?.commonFilters ?? {} : mode === 'search_combo' ? searchCommonDef : {};
  const activeCommonCap = commonDim ? activeCommonSchema[commonDim] : undefined;
  const commonRanges = activeCommonCap?.range === true ? ['min', 'max'] : Array.isArray(activeCommonCap?.range) ? activeCommonCap.range : [];
  const commonOrders = activeCommonCap?.sort === true ? ['desc', 'asc'] : Array.isArray(activeCommonCap?.sort) ? activeCommonCap.sort : [];

  const activeHint = (() => {
    if (mode === 'search_combo') {
      const d = rawDims.find((x) => x.key === 'search' || x.key === 'filter');
      return pluginText(manifest, String(d?.hint || manifest.searchHint || t('输入关键词、标签或画师名，下方可叠加筛选条件')));
    }
    const d = rawDims.find((x) => x.key === mode);
    if (d?.hint) return pluginText(manifest, d.hint);
    if (mode === 'posts') return pluginText(manifest, String(subDecl.hint || t('输入画师/频道 ID，或直接从下方关注列表点选')));
    if (mode === 'code') return t('请输入完整番号，例如 ABP-123');
    if (mode === 'work') return t('粘贴作品详情页链接或作品 ID，用于追踪新章节');
    if (mode === 'series') return t('粘贴详情页中的系列链接');
    return '';
  })();

  const selectedSourceName = pluginText(manifest, String(manifest.name ?? sourceKey));
  const selectedSourceCat = t(categoryLabels[String(manifest.category ?? '')] ?? '内容站点');
  const hasAccount = Boolean(manifest.account);

  return (
    <dialog
      ref={dialogRef}
      className="sub-builder-dialog"
      aria-labelledby="subscription-dialog-title"
      onCancel={(event) => {
        if (busy) {
          event.preventDefault();
        } else {
          onClose();
        }
      }}
    >
      <form className="sub-builder-form" onSubmit={(event) => void submit(event)}>
        <header className="sub-builder-header">
          <div>
            <h2 id="subscription-dialog-title">{t(editing ? '编辑订阅条件' : '创建订阅条件')}</h2>
            <p className="muted">
              {t(editing ? '调整条件后保存，原有更新历史会保留。' : '选择站点与追更条件，可先预览实际匹配内容再保存。')}
            </p>
          </div>
          <button type="button" className="chip sub-builder-close-btn" disabled={busy} onClick={onClose} aria-label={t('关闭')}>
            ✕
          </button>
        </header>

        <div className="sub-builder-body">
        {/* Step 1: Source picker */}
        <section className="sub-builder-section">
          <div className="sub-builder-section-label">
            <span>{t('1. 选择站点')}</span>
            {hasAccount && sourceKey ? (
              <a
                className="sub-builder-inline-link"
                href={'/source/' + encodeURIComponent(sourceKey) + '?tab=manage'}
                onClick={linkClick}
              >
                {t('账号与登录配置')}
              </a>
            ) : null}
          </div>

          <div className="sub-builder-selected-source">
            <div className="sub-builder-selected-source-main">
              {sourceKey ? (
                <SourceAvatar
                  sourceKey={sourceKey}
                  name={selectedSourceName}
                  category={String(manifest.category ?? '')}
                  brandColor={typeof manifest.color === 'string' ? manifest.color : undefined}
                  size="md"
                />
              ) : null}
              <div className="sub-builder-selected-source-copy">
                <strong>{selectedSourceName || t('请选择站点')}</strong>
                <small>
                  {selectedSourceCat}
                  {manifest.description ? ' · ' + pluginText(manifest, String(manifest.description)) : ''}
                </small>
              </div>
            </div>
            {!editing ? (
              <button
                type="button"
                className="chip sub-builder-switch-site-btn"
                aria-expanded={sourcePickerOpen}
                onClick={() => setSourcePickerOpen((v) => !v)}
              >
                {sourcePickerOpen ? t('收起站点列表') : t('切换站点')}
              </button>
            ) : null}
          </div>

          {!editing && sourcePickerOpen ? (
            <div className="sub-builder-source-panel">
              <input
                type="search"
                value={sourceQuery}
                placeholder={t('搜索站点名称、分类或关键词（如 e621、r34、本子、吃瓜）')}
                onChange={(event) => setSourceQuery(event.target.value)}
              />
              <div className="sub-builder-source-grid" role="listbox" aria-label={t('订阅站点')}>
                {filteredSources.map((item) => {
                  const m = item.manifest ?? {};
                  const name = pluginText(m, String(m.name ?? item.source));
                  const active = item.source === sourceKey;
                  return (
                    <button
                      key={item.source}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`sub-builder-source-option${active ? ' is-active' : ''}`}
                      onClick={() => handleSelectSource(item.source)}
                    >
                      <SourceAvatar
                        sourceKey={item.source}
                        name={name}
                        category={String(m.category ?? '')}
                        brandColor={typeof m.color === 'string' ? m.color : undefined}
                        size="sm"
                      />
                      <span className="sub-builder-source-option-copy">
                        <strong>{name}</strong>
                        <small>{t(categoryLabels[String(m.category ?? '')] ?? '其他')}</small>
                      </span>
                    </button>
                  );
                })}
                {!filteredSources.length ? <p className="muted">{t('没有匹配的站点')}</p> : null}
              </div>
            </div>
          ) : null}
        </section>

        {/* Step 2: Mode selector */}
        {!editing && availableModes.length > 0 ? (
          <section className="sub-builder-section">
            <div className="sub-builder-section-label">
              <span>{t('2. 选择追更方式')}</span>
            </div>
            <div className="sub-builder-modes" role="tablist" aria-label={t('追更方式')}>
              {availableModes.map((mKey) => (
                <button
                  key={mKey}
                  type="button"
                  role="tab"
                  aria-selected={mode === mKey}
                  className={`chip${mode === mKey ? ' active' : ''}`}
                  onClick={() => {
                    setMode(mKey);
                    setPreviewItems([]);
                    setPreviewError('');
                    setPreviewChecked(false);
                    resetCommonFromObject();
                  }}
                >
                  {modeLabel(mKey)}
                </button>
              ))}
            </div>
          </section>
        ) : editing ? (
          <p className="muted" style={{ margin: 0 }}>
            {t('当前追更方式：')}
            {dimensionDisplayLabel(editing.dimension)}
          </p>
        ) : null}

        {/* Step 3: Condition controls */}
        <section className="sub-builder-section">
          <div className="sub-builder-section-label">
            <span>{t(editing ? '调整条件' : '3. 设定追更条件')}</span>
          </div>

          {mode === 'feed' ? (
            <div className="sub-builder-fields">
              <label>
                {t('选择栏目')}
                <select
                  value={activeFeedDef?.key ?? ''}
                  onChange={(event) => {
                    setFeedKey(event.target.value);
                    setFeedValues({});
                    resetCommonFromObject();
                    setPreviewItems([]);
                    setPreviewChecked(false);
                  }}
                >
                  {feeds.map((f) => (
                    <option key={f.key} value={f.key}>
                      {pluginText(manifest, String(f.label || f.key))}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {mode === 'search_combo' ? (
            <div className="sub-builder-fields">
              <label>
                {t('搜索关键词 / 标签')}
                <input
                  value={searchKeyword}
                  placeholder={activeHint}
                  onChange={(event) => setSearchKeyword(event.target.value)}
                />
              </label>
              {activeHint ? <p className="sub-builder-hint">{activeHint}</p> : null}
            </div>
          ) : null}

          {/* Dynamic static/remote filter controls for feed or search_combo */}
          {(mode === 'feed' || mode === 'search_combo') && activeFilterDefs.length > 0 ? (
            <div className="sub-builder-filters-grid">
              {activeFilterDefs.map((field) => {
                const dynKey = `${mode === 'feed' ? 'feed' : 'search'}:${activeFeedDef?.key ?? ''}:${field.key}`;
                const options = (dynamicOptions[dynKey] ?? field.values ?? field.options ?? []).map((opt) => ({
                  ...opt,
                  label: pluginText(manifest, String(opt.label ?? opt.value)),
                }));
                const val = activeFilterValues[field.key];
                const fieldLabel = pluginText(manifest, String(field.label ?? field.key));

                if (field.type === 'switch') {
                  return (
                    <label key={field.key} className="sub-builder-switch-row">
                      <input
                        type="checkbox"
                        checked={val === true}
                        onChange={(event) => setActiveFilterValue(field.key, event.target.checked || undefined)}
                      />
                      <span>{fieldLabel}</span>
                    </label>
                  );
                }
                if (field.type === 'select' || (!field.type && options.length > 0) || field.dynamic) {
                  return (
                    <label key={field.key}>
                      {fieldLabel}
                      <select
                        value={val === undefined ? '' : JSON.stringify(val)}
                        onChange={(event) => {
                          if (!event.target.value) {
                            setActiveFilterValue(field.key, undefined);
                            return;
                          }
                          const matched = options.find((opt) => JSON.stringify(opt.value) === event.target.value);
                          setActiveFilterValue(field.key, matched ? matched.value : event.target.value);
                        }}
                      >
                        <option value="">{t('默认 / 不限')}</option>
                        {options.map((opt) => (
                          <option key={JSON.stringify(opt.value)} value={JSON.stringify(opt.value)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                }
                return (
                  <label key={field.key}>
                    {fieldLabel}
                    <input
                      type={field.type === 'number' ? 'number' : 'text'}
                      min={field.min}
                      max={field.max}
                      value={typeof val === 'string' || typeof val === 'number' ? val : ''}
                      onChange={(event) =>
                        setActiveFilterValue(
                          field.key,
                          event.target.value
                            ? field.type === 'number'
                              ? Number(event.target.value)
                              : event.target.value
                            : undefined,
                        )
                      }
                    />
                  </label>
                );
              })}
            </div>
          ) : null}

          {/* Common range/sort filter controls */}
          {(mode === 'feed' || mode === 'search_combo') && Object.keys(activeCommonSchema).length > 0 ? (
            <div className="sub-builder-filters-grid">
              <label>
                {t('附加数值筛选')}
                <select
                  value={commonDim}
                  onChange={(event) => {
                    setCommonDim(event.target.value);
                    setCommonSort('');
                    setCommonMin('');
                    setCommonMax('');
                  }}
                >
                  <option value="">{t('不限制')}</option>
                  {Object.keys(activeCommonSchema).map((k) => (
                    <option key={k} value={k}>
                      {t(COMMON_DIMENSION_LABELS[k] ?? k)}
                    </option>
                  ))}
                </select>
              </label>
              {commonOrders.length > 0 ? (
                <label>
                  {t('排序方向')}
                  <select value={commonSort} onChange={(event) => setCommonSort(event.target.value)}>
                    <option value="">{t('来源默认')}</option>
                    {commonOrders.map((ord) => (
                      <option key={ord} value={ord}>
                        {ord === 'asc' ? t('升序') : t('降序')}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {commonRanges.includes('min') ? (
                <label>
                  {t('最小值')}
                  <input
                    type="number"
                    min={commonDim === 'score' ? undefined : 0}
                    value={commonMin}
                    onChange={(event) => setCommonMin(event.target.value)}
                  />
                </label>
              ) : null}
              {commonRanges.includes('max') ? (
                <label>
                  {t('最大值')}
                  <input
                    type="number"
                    min={commonMin || (commonDim === 'score' ? undefined : 0)}
                    value={commonMax}
                    onChange={(event) => setCommonMax(event.target.value)}
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          {/* Direct target input for posts / work / code / series */}
          {mode !== 'feed' && mode !== 'search_combo' ? (
            <div className="sub-builder-fields">
              <label>
                {t('订阅目标')}
                <input
                  value={rawTarget}
                  placeholder={activeHint}
                  required
                  onChange={(event) => setRawTarget(event.target.value)}
                />
              </label>
              {activeHint ? <p className="sub-builder-hint">{activeHint}</p> : null}
            </div>
          ) : null}

          {/* Remote channel picker for `posts` */}
          {canPickChannels ? (
            <section className="subscription-picker" aria-label={t('从原站关注列表快速选择')}>
              <div className="subscription-picker-head">
                <strong>{t('从原站关注列表快速选择')}</strong>
                <div className="action-row" style={{ margin: 0, gap: 6 }}>
                  {unsubscribedFiltered.length > 1 ? (
                    <button
                      type="button"
                      className="chip"
                      disabled={batchImporting || busy}
                      onClick={() => void batchSubscribeCandidates()}
                    >
                      {batchImporting
                        ? t('正在导入…')
                        : `${t('一键导入本页')} (${Math.min(unsubscribedFiltered.length, 30)})`}
                    </button>
                  ) : null}
                  {subDecl.communities === true ? (
                    <select
                      aria-label={t('频道类型 ')}
                      value={pickerKind}
                      onChange={(event) => setPickerKind(event.target.value === 'community' ? 'community' : 'creator')}
                    >
                      <option value="creator">{t('创作者')}</option>
                      <option value="community">{t('社群')}</option>
                    </select>
                  ) : null}
                </div>
              </div>
              {pickerItems.length > 4 ? (
                <input
                  type="search"
                  className="subscription-picker-filter"
                  value={pickerFilter}
                  placeholder={t('筛选已关注或已保存频道')}
                  onChange={(event) => setPickerFilter(event.target.value)}
                />
              ) : null}
              {pickerLoading && !pickerItems.length ? (
                <p className="muted" role="status">{t('正在读取内容')}</p>
              ) : null}
              {filteredPickerItems.length > 0 ? (
                <div className="subscription-picker-list">
                  {filteredPickerItems.map((row) => {
                    const already = isTargetSubscribed(row.id);
                    const rowBusy = quickBusyId === row.id;
                    return (
                      <div key={row.id} className="subscription-picker-item">
                        <button
                          type="button"
                          className="subscription-picker-pick"
                          onClick={() => {
                            setRawTarget(row.id);
                            if (row.label !== row.id) setLabel(row.label);
                          }}
                        >
                          <span title={row.label}>{row.label}</span>
                          {row.label !== row.id ? <small title={row.id}>{row.id}</small> : null}
                        </button>
                        <button
                          type="button"
                          className={`chip channel-sub-btn ${already ? 'is-subscribed' : ''}`}
                          disabled={already || rowBusy || busy || batchImporting}
                          onClick={() => void quickSubscribeCandidate(row)}
                        >
                          {already ? t('已订阅') : rowBusy ? t('正在订阅…') : t('一键订阅')}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {pickerMore ? (
                <button
                  type="button"
                  className="chip"
                  disabled={pickerLoading}
                  onClick={() => void loadPickerTargets(sourceKey, pickerKind, pickerCursor)}
                >
                  {t('加载更多已关注频道')}
                </button>
              ) : null}
              {pickerNeedsLogin ? (
                <p className="muted subscription-picker-hint">
                  {t('登录后可从原站关注列表快速选择')} ·{' '}
                  <a href={'/source/' + encodeURIComponent(sourceKey) + '?tab=manage'} onClick={linkClick}>
                    {t('去登录配置')}
                  </a>
                </p>
              ) : null}
            </section>
          ) : null}

          {/* Live preview box for feed / search_combo */}
          {(mode === 'feed' || mode === 'search_combo') ? (
            <div className="sub-builder-preview-box">
              <div className="sub-builder-preview-head">
                <button
                  type="button"
                  className="chip"
                  disabled={previewLoading || !resolvedPayload}
                  onClick={() => void runPreview()}
                >
                  {previewLoading ? t('正在预览…') : t('预览匹配内容')}
                </button>
                {resolvedPayload ? (
                  <small className="muted">
                    {t('将追踪：')}
                    {resolvedPayload.autoLabel}
                  </small>
                ) : (
                  <small className="muted">{t('请先填写关键词或选择至少一个条件')}</small>
                )}
              </div>
              {previewError ? <p className="sub-builder-preview-err">{previewError}</p> : null}
              {previewChecked && !previewLoading && !previewError && !previewItems.length ? (
                <p className="muted" style={{ margin: '6px 0 0' }}>{t('当前条件暂未返回匹配条目，可放宽关键词或筛选项。')}</p>
              ) : null}
              {previewItems.length > 0 ? (
                <div className="sub-builder-preview-strip">
                  {previewItems.map((w) => (
                    <div key={w.source + ':' + w.workId} className="sub-builder-preview-card" title={w.title}>
                      <div className="sub-builder-preview-thumb">
                        {w.coverAuthorization ? (
                          <CoverImage
                            authorization={w.coverAuthorization}
                            alt=""
                            className="cover-image"
                            retryLabel={t('重试封面')}
                            scope="cards"
                          />
                        ) : (
                          <MediaPlaceholderIcon mediaKind={w.mediaKind} category={w.category} />
                        )}
                      </div>
                      <span className="sub-builder-preview-title">{w.title}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Step 4: Label & Notify */}
        <section className="sub-builder-section sub-builder-meta-row">
          <label>
            {t('备注名称（可选，留空自动命名）')}
            <input
              value={label}
              maxLength={128}
              placeholder={resolvedPayload?.autoLabel || t('例如：画师主页 / 连载追更')}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <label className="sub-builder-switch-row">
            <input
              type="checkbox"
              checked={notify}
              onChange={(event) => setNotify(event.target.checked)}
            />
            <span>{t('新内容通知')}</span>
          </label>
        </section>

        {dialogError ? (
          <StatusMessage tone="danger" title={t('订阅操作失败')}>
            {dialogError}
          </StatusMessage>
        ) : null}
        </div>

        <footer className="action-row sub-builder-footer">
          <button type="button" className="chip" disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type="submit"
            className="primary-link"
            disabled={busy || !resolvedPayload}
          >
            {t(busy ? '正在提交…' : editing ? '保存修改' : '保存订阅')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
