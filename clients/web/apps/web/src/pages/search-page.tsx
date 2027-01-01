// 从地址栏恢复搜索条件，分别处理分组与混合分页。人工验证完成后只更新失败来源。
import { knownTranslations, normalizeSearchTranslation } from '../search-language.js';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AdaptiveSheet, StatusMessage } from '@hentai-park/design-system';
import { domainOrder, keywordHistoryBuckets, type WorkTag } from '@hentai-park/domain-model';
import {
  // 仅展示协议允许的错误码，未知异常不复制异常正文。
  diagnosticCode,
  // 从结构化诊断提取已验证的网络原因和上游状态。
  toPluginError,
} from '@hentai-park/source-contract';
import {
  // 反搜服务目录需要合并分页。
  allPages,
  // 聚合搜索和单站重试共用请求入口。
  api,
  request,
  // 搜索结果与访问缓存使用同一种作品结构。
  type ApiWork,
  // 按反搜服务归类图片匹配结果。
  type ReverseMatch,
  // 将错误码映射到现有本地化提示。
  requestErrorMessage,
} from '../api.js';
import { SourceCatalog, SourceNames, navigateClick, searchSelectionQuery } from '../app/app-context.js';
import { ContentShelf, categoryLabels, mediaLabels } from '../browse-ui.js';
import { CoverImage } from '../cover-image.js';
import { FilePicker } from '../file-picker.js';
import { t } from '../i18n.js';
import { useBackDismissable, useSharedState } from '../native.js';
import { PageHeader, StateView, errorMessage, useAsync } from '../page-ui.js';
import { SourceSearchForm, withinWorkDates } from './source-page.js';
import { usePreferences } from '../preferences.js';
import { ReverseHistory } from '../reverse-history.js';
import { SearchScope } from '../search-scope.js';
import {
  buildSearchHref,
  isSearchableSource,
  loadSavedSearchScope,
  saveSearchScope,
  sourceMatchesMediaKind,
} from '../search-scope-prefs.js';
import { SearchTools } from '../search-tools.js';
import {
  QuickSubscribeButton,
  buildSearchCondition,
  hasUpdateDimension,
  splitFilterPayload,
} from '../subscription-condition.js';
import {
  // 在失败的站点旁打开人工验证，完成后只重读该站。
  ReadVerification,
  // 从同站多个关键词的结果中选择服务端允许验证的一项。
  verificationIdOf,
} from '../source-login-controls.js';
import { ImageCropModal } from '../shared/image-crop-modal.js';
import { MediaLightboxModal, type LightboxMediaItem } from '../shared/media-lightbox.js';
import { SearchBox } from '../shared/search-combobox.js';
import { WorkCard, WorkGrid } from '../shared/work-card.js';

async function normalizeSearchImage(file: File, signal: AbortSignal) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 32_000_000) {
    throw new Error(t('请选择不超过32MB的PNG、JPEG、WebP或GIF图片'));
  }
  const bitmap = await createImageBitmap(file);
  try {
    let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 12; attempt++) {
      if (signal.aborted) throw new DOMException(t('已取消'), 'AbortError');
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error(t('浏览器无法处理图片'));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error(t('图片编码失败')))), 'image/png'),
      );
      if (blob.size <= 1_800_000) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let encoded = '';
        for (let index = 0; index < bytes.length; index += 8192) {
          encoded += String.fromCharCode(...bytes.subarray(index, index + 8192));
        }
        return btoa(encoded);
      }
      scale *= 0.75;
    }
    throw new Error(t('图片无法缩减到上传大小限制，请换一张图片'));
  } finally {
    bitmap.close();
  }
}

type ReverseGroup = 'anime' | 'manga' | 'illust' | 'jav' | 'general';

function classifyReverseGroup(sourceKey: string, manifest?: Record<string, unknown>): ReverseGroup {
  const declared = String(manifest?.reverseSearchCategory ?? '').toLowerCase();
  const id = (sourceKey + ' ' + String(manifest?.name ?? '')).toLowerCase();
  if (declared === 'jav' || /avscan|jav/.test(id)) return 'jav';
  if (declared === 'anime' || /trace|anime|whatanime/.test(id)) return 'anime';
  if (declared === 'gallery') {
    if (/eh|e-hentai|nhentai|hitomi|manga|comic|ascii2d/.test(id)) return 'manga';
    return 'illust';
  }
  if (/eh|e-hentai|nhentai|hitomi|manga|comic|ascii2d/.test(id)) return 'manga';
  if (/saucenao|iqdb|danbooru|pixiv|illust/.test(id)) return 'illust';
  return 'general';
}

export function ReverseSearch({ navigate }: { navigate: (to: string, replace?: boolean) => void }) {
  const shared = useSharedState();
  const sourceNames = useContext(SourceNames);
  const services = useAsync(() => allPages(api.sources), []);
  const [source, setSource] = useState(
    new URLSearchParams(window.location.search).get('mode') === 'reverse'
      ? new URLSearchParams(window.location.search).get('source') ?? ''
      : '',
  );
  const [rawCropFile, setRawCropFile] = useState<File>();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [items, setItems] = useState<ReverseMatch[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [error, setError] = useState('');
  const [lightbox, setLightbox] = useState<{ items: LightboxMediaItem[]; index: number; title: string }>();
  const [enginesSheetOpen, setEnginesSheetOpen] = useState(false);
  useBackDismissable(enginesSheetOpen, () => setEnginesSheetOpen(false));
  const controller = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  const [chosenSources, setChosenSources] = useState<string[]>([]);
  const userTouchedEngines = useRef(false);
  const cursors = useRef(new Map<string, string | null>());

  const available = useMemo(
    () =>
      (services.data ?? []).filter(
        (item) =>
          item.installed !== false &&
          item.enabled &&
          (item.manifest?.capabilities as Record<string, boolean> | undefined)?.reverseSearch === true,
      ),
    [services.data],
  );

  // Auto-select all available engines initially when no explicit single engine was passed,
  // so picking an image immediately enables the primary Search button.
  useEffect(() => {
    if (userTouchedEngines.current || source || chosenSources.length || !available.length) return;
    setChosenSources(available.map((item) => item.source));
  }, [available, source, chosenSources.length]);

  const cancel = () => {
    generation.current++;
    controller.current?.abort();
    setBusy(false);
  };

  useEffect(
    () => () => {
      controller.current?.abort();
      generation.current++;
    },
    [],
  );

  useEffect(() => {
    if (!file) {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const acceptPreparedFile = async (next: File) => {
    cancel();
    const id = generation.current;
    setItems([]);
    setCursor(undefined);
    setError('');
    setMessage('');
    setFile(undefined);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(next.type)) {
      setError(t('请选择PNG、JPEG、WebP或GIF图片'));
      return;
    }
    try {
      const bitmap = await createImageBitmap(next);
      bitmap.close();
      if (id !== generation.current) return;
      setFile(next);
      setMessage(t('图片已准备，选择服务后点击搜索才会上传。'));
    } catch {
      if (id === generation.current) setError(t('浏览器无法处理图片'));
    }
  };

  const openCropFor = (next: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(next.type)) {
      setError(t('请选择PNG、JPEG、WebP或GIF图片'));
      return;
    }
    setRawCropFile(next);
  };

  const selectGroup = (group: 'all' | ReverseGroup) => {
    cancel();
    userTouchedEngines.current = true;
    const matched =
      group === 'all'
        ? available.map((item) => item.source)
        : available.filter((item) => classifyReverseGroup(item.source, item.manifest) === group).map((item) => item.source);
    setSource('');
    setChosenSources(matched);
  };

  const activeSources = chosenSources.length ? chosenSources : source ? [source] : [];
  const isGroupSelected = (group: 'all' | ReverseGroup) => {
    const matched =
      group === 'all'
        ? available.map((item) => item.source)
        : available.filter((item) => classifyReverseGroup(item.source, item.manifest) === group).map((item) => item.source);
    return matched.length > 0 && matched.length === activeSources.length && matched.every((key) => activeSources.includes(key));
  };

  const submit = async (more = false) => {
    if (!more && (!file || (!source && !chosenSources.length))) return;
    cancel();
    const id = ++generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    setMessage(t('正在处理本次反搜…'));
    if (!more) {
      setItems([]);
      setCursor(undefined);
    }
    try {
      const selected = chosenSources.length ? chosenSources : source ? [source] : [];
      const contentBase64 = more ? '' : await normalizeSearchImage(file!, abort.signal);
      if (!more) cursors.current.clear();
      const pending = more ? selected.filter((key) => cursors.current.get(key)) : selected;
      const settled = await Promise.allSettled(
        pending.map(async (src) => ({
          source: src,
          result: await api.reverseSearch(
            more ? { cursor: cursors.current.get(src)! } : { source: src, contentBase64, mimeType: 'image/png' },
            abort.signal,
          ),
        })),
      );
      if (id !== generation.current || abort.signal.aborted) return;
      const fresh: ReverseMatch[] = [];
      const failures: string[] = [];
      for (const [index, result] of settled.entries()) {
        if (result.status === 'fulfilled') {
          fresh.push(...(result.value.result.items ?? []));
          cursors.current.set(result.value.source, result.value.result.page?.nextCursor ?? null);
        } else {
          failures.push(pending[index] + ': ' + errorMessage(result.reason));
        }
      }
      setItems((value) => (more ? [...value, ...fresh] : fresh));
      setCursor([...cursors.current.values()].some(Boolean) ? 'multiple' : null);
      setError(failures.join(' · '));
      setMessage(fresh.length ? t('已返回出处候选，请核对原站信息。') : t('该服务没有找到匹配候选。'));
    } catch (reason) {
      if (id === generation.current && !abort.signal.aborted) {
        setError(errorMessage(reason));
        setMessage('');
      }
    } finally {
      if (id === generation.current) setBusy(false);
    }
  };

  const safeUrl = (value?: string) => {
    try {
      const url = new URL(value ?? '');
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.toString() : undefined;
    } catch {
      return undefined;
    }
  };

  const backToSearchHref = buildSearchHref({ incognito: shared.incognito === true });
  const selectedEngineLabels = activeSources
    .map((id) => {
      const found = available.find((item) => item.source === id);
      return String(found?.manifest?.name ?? sourceNames[id] ?? id);
    })
    .filter(Boolean);
  const engineSummaryText = !available.length
    ? t('暂无可用反搜服务')
    : activeSources.length === 0
      ? t('未选择引擎')
      : activeSources.length === available.length
        ? t('全部引擎 ({count})', { count: available.length })
        : selectedEngineLabels.length <= 2
          ? selectedEngineLabels.join('、')
          : t('{names} 等 {count} 个引擎', {
              names: selectedEngineLabels.slice(0, 2).join('、'),
              count: selectedEngineLabels.length,
            });

  return (
    <div className="reverse-search-page">
      <PageHeader title={t('图片反搜')}>
        <a
          className="chip"
          href={backToSearchHref}
          onClick={(event) => navigateClick(event, navigate, backToSearchHref, true)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <span>{t('关键词搜索')}</span>
        </a>
      </PageHeader>

      <section
        id="reverse-search"
        className="reverse-search"
        tabIndex={0}
        aria-label={t('图片反搜')}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const next = event.dataTransfer.files[0];
          if (next) openCropFor(next);
        }}
        onPaste={(event) => {
          const next = Array.from(event.clipboardData.files).find((item) => item.type.startsWith('image/'));
          if (next) {
            event.preventDefault();
            openCropFor(next);
          }
        }}
      >
        <div className={`reverse-stage ${file ? 'has-file' : ''}`}>
          {preview ? (
            <div className="reverse-preview-frame">
              <img className="reverse-preview" src={preview} alt={t('本次反搜图片预览')} />
            </div>
          ) : (
            <div className="reverse-stage-empty">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <circle cx="9" cy="10" r="1.6" />
                <path d="m21 16-5-5-6 6-2-2-5 5" />
              </svg>
              <p className="muted" style={{ margin: 0 }}>
                {t('拖拽、粘贴或选择图片，点击搜索后将上传至所选服务。')}
              </p>
            </div>
          )}

          <div className="reverse-stage-actions">
            <FilePicker
              label={file ? t('更换图片') : t('选择图片')}
              id="reverse-search-file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={(event) => {
                const next = event.target.files?.[0];
                if (next) openCropFor(next);
                event.target.value = '';
              }}
            />
            {file ? (
              <button type="button" className="chip" onClick={() => setRawCropFile(file)}>
                {t('重新裁剪')}
              </button>
            ) : null}
            {file ? (
              <button
                className="primary-link"
                disabled={busy || !file || !activeSources.length}
                onClick={() => void submit()}
              >
                {busy ? t('搜索中…') : t('搜索图片')}
              </button>
            ) : null}
            {busy ? (
              <button
                className="chip"
                onClick={() => {
                  cancel();
                  setMessage(t('本次反搜已取消，可重新提交。'));
                }}
              >
                {t('取消反搜')}
              </button>
            ) : null}
          </div>
        </div>

        {available.length > 0 ? (
          <div className="reverse-engine-bar">
            {available.length > 1 ? (
              <div className="search-scope-rail" role="group" aria-label={t('反搜引擎分类')}>
                {(
                  [
                    ['all', '全部引擎'],
                    ['illust', '二次元插画'],
                    ['manga', '漫画本子'],
                    ['anime', '番剧动画'],
                    ['jav', 'JAV / 番号'],
                    ['general', '通用引擎'],
                  ] as const
                )
                  .filter(([group]) => group === 'all' || available.some((item) => classifyReverseGroup(item.source, item.manifest) === group))
                  .map(([group, label]) => {
                    const selectedGroup = isGroupSelected(group);
                    return (
                      <button
                        key={group}
                        type="button"
                        className={`chip ${selectedGroup ? 'active' : ''}`}
                        aria-pressed={selectedGroup}
                        disabled={busy}
                        onClick={() => selectGroup(group)}
                      >
                        {t(label)}
                      </button>
                    );
                  })}
              </div>
            ) : null}

            <div className="reverse-engine-summary-row">
              <span className="muted">{engineSummaryText}</span>
              {available.length > 1 ? (
                <button
                  type="button"
                  className="chip ghost-button"
                  disabled={busy}
                  onClick={() => setEnginesSheetOpen(true)}
                >
                  {t('选择引擎')}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <AdaptiveSheet
          open={enginesSheetOpen}
          title={t('选择反搜引擎')}
          closeLabel={t('关闭')}
          onClose={() => setEnginesSheetOpen(false)}
        >
          <div className="search-scope-sheet">
            <div className="search-scope-summary-bar">
              <span className="muted tabular-num">
                {t('已选 {active} / {total}', { active: activeSources.length, total: available.length })}
              </span>
              <div className="search-scope-sites-actions">
                <button type="button" className="chip ghost-button" onClick={() => selectGroup('all')}>
                  {t('全选')}
                </button>
                <button
                  type="button"
                  className="chip ghost-button"
                  onClick={() => {
                    userTouchedEngines.current = true;
                    setSource('');
                    setChosenSources([]);
                  }}
                >
                  {t('清空')}
                </button>
              </div>
            </div>
            <div className="search-scope-grid">
              {available.map((item) => {
                const checked = activeSources.includes(item.source);
                const label = String(item.manifest?.name ?? item.source);
                return (
                  <label key={item.source} className={`search-scope-option ${checked ? 'is-selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => {
                        cancel();
                        userTouchedEngines.current = true;
                        setSource('');
                        setChosenSources((prev) => {
                          const seed = prev.length ? prev : source ? [source] : [];
                          return seed.includes(item.source) ? seed.filter((x) => x !== item.source) : [...seed, item.source];
                        });
                      }}
                    />
                    <span title={label}>{label}</span>
                  </label>
                );
              })}
            </div>
            <div className="search-scope-sheet-footer">
              <button type="button" className="primary-link" onClick={() => setEnginesSheetOpen(false)}>
                {t('完成')}
              </button>
            </div>
          </div>
        </AdaptiveSheet>

        <ReverseHistory file={file} source={source || chosenSources[0]} onLoadFile={(f) => void acceptPreparedFile(f)} />

        <ImageCropModal
          file={rawCropFile}
          open={Boolean(rawCropFile)}
          onCancel={() => setRawCropFile(undefined)}
          onConfirm={(cropped) => {
            setRawCropFile(undefined);
            void acceptPreparedFile(cropped);
          }}
        />

        {services.error ? (
          <StatusMessage tone="danger" title={t('反搜服务读取失败')}>
            {errorMessage(services.error)}
          </StatusMessage>
        ) : !services.loading && !available.length ? (
          <StatusMessage title={t('暂无可用反搜服务')}>
            {t('请先在站点管理中安装并启用支持图片反搜的服务。')}
          </StatusMessage>
        ) : null}
        {message ? <p role="status" className="muted" style={{ margin: '4px 0' }}>{message}</p> : null}
        {error ? (
          <StatusMessage tone="danger" title={t('反搜失败')}>
            {error}
          </StatusMessage>
        ) : null}

        {items.length ? (
          <div className="reverse-results">
            {items.map((item, index) => {
              const matchedSource = available.find((entry) => entry.source === item.source);
              const isJavResult = classifyReverseGroup(item.source, matchedSource?.manifest) === 'jav';
              const javHref =
                isJavResult && item.keyword
                  ? '/search?q=' + encodeURIComponent(item.keyword) + '&scope=all&category=jav'
                  : undefined;
              const href = item.keyword ? '/search?q=' + encodeURIComponent(item.keyword) + '&scope=all' : undefined;
              const original = safeUrl(item.url);
              return (
                <article className="feed-item" key={item.source + ':' + index}>
                  <h3>{item.title}</h3>
                  <p>
                    {sourceNames[item.source] ?? item.source}
                    {item.similarity === undefined ? '' : t(' · 相似度 ') + item.similarity + '%'}
                    {item.uncertain ? t(' · 匹配结果不确定') : ''}
                  </p>
                  {item.description ? <p>{item.description}</p> : null}
                  {item.episode !== undefined ? (
                    <p>
                      {t('集数：')}
                      {item.episode}
                    </p>
                  ) : null}
                  {item.from !== undefined || item.to !== undefined ? (
                    <p>
                      {t('时间片段：')}
                      {item.from ?? t('未知')}–{item.to ?? t('未知')}
                      {t('秒')}
                    </p>
                  ) : null}
                  <div className="action-row">
                    {javHref ? (
                      <a className="secondary-link" href={javHref} onClick={(event) => navigateClick(event, navigate, javHref)}>
                        {t('在 JAV 站点搜番号：')}
                        {item.keyword}
                      </a>
                    ) : null}
                    {href ? (
                      <a className="chip" href={href} onClick={(event) => navigateClick(event, navigate, href)}>
                        {t('继续搜索：')}
                        {item.keyword}
                      </a>
                    ) : null}
                    {original ? (
                      <a className="chip" href={original} target="_blank" rel="noreferrer">
                        {t('打开原站信息')}
                      </a>
                    ) : null}
                  </div>
                  {item.images?.length ? (
                    <div className="reverse-candidate-images">
                      {item.images.map((image, imageIndex) => (
                        <figure key={imageIndex} className="reverse-candidate-image">
                          <button
                            type="button"
                            className="work-preview-button"
                            onClick={() =>
                              setLightbox({
                                title: item.title,
                                index: imageIndex,
                                items: item.images!.map((img, i) => ({
                                  id: String(i),
                                  type: 'image',
                                  authorization: img.mediaAuthorization,
                                  caption: img.label,
                                })),
                              })
                            }
                          >
                            <CoverImage authorization={image.mediaAuthorization} alt={image.label ?? t('候选相关图片')} />
                          </button>
                          <figcaption>
                            {image.label ?? t('相关图片')}
                            {image.similarity === undefined ? '' : ' · ' + image.similarity + '%'}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  ) : null}
                  {item.details ? (
                    <details>
                      <summary>{t('原站信息')}</summary>
                      <pre className="diagnostics" tabIndex={0} role="region" aria-label={t('详细信息')}>
                        {JSON.stringify(item.details, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : null}
        {cursor ? (
          <button className="chip" disabled={busy} onClick={() => void submit(true)}>
            {t('查看全部结果')}
          </button>
        ) : null}

        {lightbox ? (
          <MediaLightboxModal
            open={Boolean(lightbox)}
            title={lightbox.title}
            items={lightbox.items}
            index={lightbox.index}
            onIndexChange={(next) => setLightbox((prev) => (prev ? { ...prev, index: next } : prev))}
            onClose={() => setLightbox(undefined)}
          />
        ) : null}
      </section>
    </div>
  );
}

type SearchStatus = { source: string; status: string; code?: string; details?: unknown };
type SearchBatch = {
  keywords?: string[];
  items: ApiWork[];
  sources: SearchStatus[];
  nextCursor?: string | null;
};

/** 同站的多个关键词、多个分页都可能失败。每站仅显示一次重试，保留不同的安全诊断。 */
function searchFailures(statuses: SearchStatus[]) {
  const failures = new Map<string, Set<string>>();
  for (const status of statuses) {
    if (status.status !== 'error' || status.code === 'CANCELLED') continue;
    const code = diagnosticCode(status.code, 'UNKNOWN');
    const details = toPluginError({ code, details: status.details }).details;
    const reason = details?.reason;
    const message = code === 'UNKNOWN' ? t('未知错误') : requestErrorMessage(code, details);
    const label = [code, reason !== code && reason, details?.status].filter(Boolean).join(' · ');
    const errors = failures.get(status.source) ?? new Set<string>();
    errors.add(message + ' (' + label + ')');
    failures.set(status.source, errors);
  }
  return failures;
}

/** 首次加载与重试使用相同的单站分页大小及查询条件，混合游标不能交给单站使用。 */
async function queryGroup(
  source: string,
  params: Parameters<typeof api.search>[0],
  signal: AbortSignal,
): Promise<SearchBatch> {
  const result = await api.search({ ...params, source, limit: 12 }, signal);
  return {
    keywords: params.keywords,
    items: result.items,
    sources: Array.isArray(result.sources) ? result.sources : [],
    nextCursor: result.page?.nextCursor,
  };
}

/** 全部失败时 HTTP 主错误可能来自另一个站点或关键词，按服务端提供的分项恢复。 */
function failedSources(error: unknown, source?: string): SearchStatus[] {
  const failure = error as { code?: string; details?: unknown } | null;
  const rows = (failure?.details as { sources?: unknown } | undefined)?.sources;
  if (Array.isArray(rows)) {
    const statuses = rows.filter((row): row is SearchStatus =>
      row?.status === 'error' && typeof row.source === 'string' && (!source || source === row.source));
    if (statuses.length) return statuses;
  }
  return source ? [{ source, status: 'error', code: diagnosticCode(failure?.code, 'UNKNOWN'), details: failure?.details }] : [];
}

type SearchVisit = SearchBatch & {
  groups?: Map<string, SearchBatch>;
  remainingSources?: string[];
  totalSources?: number;
  doneSources?: number;
};
const searchVisits = new Map<string, SearchVisit>();
const recentVisitsByQuery = new Map<string, SearchVisit>();
let lastPopstateAt = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    lastPopstateAt = Date.now();
  });
  window.addEventListener('hp:session-rotated', () => {
    searchVisits.clear();
    recentVisitsByQuery.clear();
  });
  window.addEventListener('hp:unauthorized', () => {
    searchVisits.clear();
    recentVisitsByQuery.clear();
  });
}

function normalizedHref(href = location.href) {
  return href.split('#')[0]!;
}

function visitKey(filters: string, href = location.href) {
  const token = history.state?.hpSearchVisit;
  return token ? JSON.stringify([token, normalizedHref(href), filters]) : undefined;
}

function ensureVisitKey(filters: string, href = location.href) {
  if (!history.state?.hpSearchVisit) {
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    history.replaceState({ ...history.state, hpSearchVisit: token }, '');
  }
  return visitKey(filters, href)!;
}

function saveVisit(key: string, visit: SearchVisit, queryKey?: string) {
  searchVisits.delete(key);
  searchVisits.set(key, visit);
  if (searchVisits.size > 32) searchVisits.delete(searchVisits.keys().next().value!);
  if (queryKey) {
    recentVisitsByQuery.delete(queryKey);
    recentVisitsByQuery.set(queryKey, visit);
    if (recentVisitsByQuery.size > 24) recentVisitsByQuery.delete(recentVisitsByQuery.keys().next().value!);
  }
}

function buildQueryCacheKey(parts: {
  selection: string;
  query: string;
  keywords: string;
  scope: string;
  source: string;
  cursor: string;
  limit: number;
  view: string;
  filters: string;
  from: string;
  to: string;
}) {
  return JSON.stringify([
    parts.selection,
    parts.query,
    parts.keywords,
    parts.scope,
    parts.source,
    parts.cursor,
    parts.limit,
    parts.view,
    parts.filters,
    parts.from,
    parts.to,
  ]);
}

function normalizeSourceLanguage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const code = raw.trim().toLowerCase();
  if (!code || code === 'multi' || code === 'all') return undefined;
  if (code === 'zh' || code === 'zh-cn' || code === 'zh-hans') return 'zh-Hans';
  if (code === 'zh-tw' || code === 'zh-hk' || code === 'zh-hant') return 'zh-Hant';
  if (['en', 'ja', 'ko', 'es', 'ru', 'ar'].includes(code)) return code;
  return undefined;
}

function detectQueryLanguage(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 120) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return undefined;
  if (/^[\d\s\-_./:#@]+$/.test(trimmed)) return undefined;
  if (/^(?:[A-Za-z]{1,6}[-_\s]?\d{2,8}|RJ\d{5,8}|FC2[-_\s]?PPV[-_\s]?(\d+))$/i.test(trimmed)) return undefined;
  if (/[\u3040-\u30ff]/.test(trimmed)) return 'ja';
  if (/[\uac00-\ud7af]/.test(trimmed)) return 'ko';
  if (/[\u0400-\u04ff]/.test(trimmed)) return 'ru';
  if (/[\u0600-\u06ff]/.test(trimmed)) return 'ar';
  if (/[\u4e00-\u9fff]/.test(trimmed)) return 'zh-Hans';
  if (/[A-Za-z]{2,}/.test(trimmed)) return 'en';
  return undefined;
}

export function SearchPage({
  selection,
  initialKeywords,
  initialQuery,
  initialScope,
  initialSource,
  initialCursor,
  initialLimit,
  initialView,
  initialFilters: routeFilters,
  navigate,
}: {
  selection: string;
  initialKeywords: string;
  initialQuery: string;
  initialScope: string;
  initialSource: string;
  initialCursor: string;
  initialLimit: number;
  initialView: 'grid' | 'list' | 'grouped';
  initialFilters: string;
  navigate: (to: string, replace?: boolean) => void;
}) {
  const shared = useSharedState();
  const sourceCatalog = useContext(SourceCatalog);
  const sourceNames = useContext(SourceNames);
  const dateParams = new URLSearchParams(window.location.search);
  const prefs = usePreferences();
  const presets = (prefs.settings.rememberedFilters ?? {}) as Record<string,string>;
  const applied = initialSource && !['from','to','filters'].some(key => dateParams.has(key)) ?
    new URLSearchParams(presets[JSON.stringify([initialSource,null])]) : dateParams;
  const initialFilters = routeFilters || applied.get('filters') || '';
  const from = applied.get('from') ?? '';
  const to = applied.get('to') ?? '';
  const manifest = sourceCatalog.data?.find(item => item.source === initialSource)?.manifest;
  const sourceLabel = (id: string) => sourceNames[id] ?? id;
  const queryKey = buildQueryCacheKey({
    selection,
    query: initialQuery,
    keywords: initialKeywords,
    scope: initialScope,
    source: initialSource,
    cursor: initialCursor,
    limit: initialLimit,
    view: initialView,
    filters: initialFilters,
    from,
    to,
  });
  const directVisit = searchVisits.get(visitKey(initialFilters) ?? '');
  const previous =
    directVisit ??
    (Date.now() - lastPopstateAt < 1500 ? recentVisitsByQuery.get(queryKey) : undefined);
  const groupBatches = useRef(new Map<string, SearchBatch>(previous?.groups ?? undefined));
  const grouped = !initialSource && !initialCursor && initialView === 'grouped';
  const awaitingCatalog = grouped && ((sourceCatalog.loading && !sourceCatalog.data) || (!prefs.ready && !prefs.error));
  const excluded = Array.isArray(prefs.settings.aggregateExcluded) ? prefs.settings.aggregateExcluded : [];
  const [execution, setExecution] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null | undefined>(previous?.nextCursor);
  const [view, setView] = useState(initialView);
  const [loadedResults, setResults] = useState<ApiWork[]>(previous?.items ?? []);
  const [remainingSources, setRemainingSources] = useState<string[]>(previous?.remainingSources ?? []);
  const [pausedTotals, setPausedTotals] = useState<{ done: number; total: number } | undefined>(
    previous?.remainingSources?.length && previous.totalSources
      ? { done: previous.doneSources ?? Math.max(0, previous.totalSources - previous.remainingSources.length), total: previous.totalSources }
      : undefined,
  );
  const visible = from || to ? loadedResults.filter(work => withinWorkDates(work, from, to)) : loadedResults;
  const rank = (work: ApiWork) => {
    const terms = ((previous?.groups ?? groupBatches.current).get(work.source)?.keywords ?? [initialQuery]).filter(Boolean);
    const title = work.title.toLowerCase();
    const tags = (work.tags ?? []).map(tag => (tag.label + ' ' + (tag.keyword ?? '')).toLowerCase());
    if (terms.some(term => work.workId === term || title === term.toLowerCase())) return 0;
    return terms.some(term => title.includes(term.toLowerCase()) || tags.some(tag => tag.includes(term.toLowerCase()))) ? 1 : 2;
  };
  const results = grouped
    ? visible.map(work => ({ work, priority: rank(work) })).sort((a, b) => a.priority - b.priority).map(row => row.work)
    : visible;
  const [sourceResults, setSourceResults] = useState<SearchStatus[]>(
    previous?.sources ?? [],
  );
  const [loading, setLoading] = useState(false);
  const [streamingProgress, setStreamingProgress] = useState<{ done: number; total: number }>();
  const [error, setError] = useState<unknown>();
  const [cancelled, setCancelled] = useState(false);
  const generation = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const activeSearchKeyRef = useRef<string>('');

  const runMultiSourceFanout = (params: {
    searchKey: string;
    sourcesToQuery: string[];
    allSourcesCount: number;
    seedItems: ApiWork[];
    seedSources: SearchStatus[];
    seedGroups: Map<string, SearchBatch>;
    seedDone: number;
    parsedSelection: { sources?: string[]; mediaKind?: string; category?: string };
    filters?: WorkTag['filters'];
    keywords?: string[];
  }) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const current = ++generation.current;
    activeSearchKeyRef.current = params.searchKey;

    const catalogItems = sourceCatalog.data ?? [];
    const sourceLangMap = new Map<string, string>();
    for (const item of catalogItems) {
      if (!params.sourcesToQuery.includes(item.source)) continue;
      const lang = normalizeSourceLanguage((item.manifest as { language?: unknown } | undefined)?.language);
      if (lang) sourceLangMap.set(item.source, lang);
    }

    const accumulatedItems = [...params.seedItems];
    const accumulatedSources = [...params.seedSources];
    const workingGroups = new Map<string, SearchBatch>(params.seedGroups);
    groupBatches.current = workingGroups;

    const pendingSet = new Set(params.sourcesToQuery);
    let idx = 0;
    let done = params.seedDone;

    setLoading(true);
    setCancelled(false);
    setError(undefined);
    setPausedTotals(undefined);
    setStreamingProgress({ done, total: params.allSourcesCount });

    const persistSnapshot = (finished: boolean) => {
      const remaining = finished ? [] : params.sourcesToQuery.filter((s) => pendingSet.has(s));
      saveVisit(
        params.searchKey,
        {
          items: [...accumulatedItems],
          sources: [...accumulatedSources],
          groups: new Map(workingGroups),
          remainingSources: remaining,
          totalSources: params.allSourcesCount,
          doneSources: done,
        },
        queryKey,
      );
      return remaining;
    };

    void (async () => {
      const translatedByLang = new Map<string, string>();
      const detected =
        !params.keywords &&
        shared.incognito !== true &&
        prefs.settings.autoTranslateSearch !== false &&
        prefs.settings.contentTranslationEnabled === true
          ? detectQueryLanguage(initialQuery)
          : undefined;
      if (detected) {
        const targetLocales = [...new Set(sourceLangMap.values())]
          .filter((lang) => lang !== detected && !(detected === 'zh-Hans' && lang === 'zh-Hant'))
          .slice(0, 8);
        const pendingLocales: string[] = [];
        const trimmedQuery = initialQuery.trim();
        for (const locale of targetLocales) {
          const apiLocale = locale === 'zh-Hans' ? 'zh-CN' : locale === 'zh-Hant' ? 'zh-TW' : locale;
          const known = knownTranslations[trimmedQuery]?.[apiLocale] ?? knownTranslations[trimmedQuery]?.[locale];
          if (known) translatedByLang.set(locale, known);
          else pendingLocales.push(locale);
        }
        if (pendingLocales.length) {
          try {
            const res = await request<{ translations?: Record<string, string> }>('/api/v1/search/translate', {
              method: 'POST',
              body: JSON.stringify({ text: trimmedQuery, locales: pendingLocales, confirmed: true, automatic: true }),
              signal: controller.signal,
            });
            for (const [locale, value] of Object.entries(res.translations ?? {})) {
              const apiLocale = locale === 'zh-Hans' ? 'zh-CN' : locale === 'zh-Hant' ? 'zh-TW' : locale;
              const clean = normalizeSearchTranslation(value, apiLocale) ?? String(value ?? '').trim();
              if (clean && clean.toLowerCase() !== trimmedQuery.toLowerCase()) {
                translatedByLang.set(locale, clean);
              }
            }
          } catch {
            /* 翻译不可用或取消时静默回退原词，不阻塞搜索 */
          }
        }
      }
      const runWorker = async () => {
        while (idx < params.sourcesToQuery.length && !controller.signal.aborted) {
          const src = params.sourcesToQuery[idx++]!;
          try {
            const srcLang = sourceLangMap.get(src);
            const translated = srcLang ? translatedByLang.get(srcLang) : undefined;
            const effectiveKeywords = params.keywords ?? (translated ? [initialQuery.trim(), translated] : undefined);
            const batch = await queryGroup(
              src,
              {
                query: initialQuery,
                keywords: effectiveKeywords,
                filters: params.filters,
                scope: initialScope,
                ...params.parsedSelection,
                requestGeneration: current,
              },
              controller.signal,
            );
            if (controller.signal.aborted || current !== generation.current) return;
            accumulatedItems.push(...batch.items);
            accumulatedSources.push(...batch.sources);
            workingGroups.set(src, batch);
            pendingSet.delete(src);
          } catch (err) {
            if (controller.signal.aborted || current !== generation.current) return;
            accumulatedSources.push(...failedSources(err, src));
            pendingSet.delete(src);
          } finally {
            if (!controller.signal.aborted && current === generation.current) {
              done++;
              const remaining = persistSnapshot(false);
              setStreamingProgress({ done, total: params.allSourcesCount });
              setRemainingSources(remaining);
              setResults([...accumulatedItems]);
              setSourceResults([...accumulatedSources]);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, params.sourcesToQuery.length) }, () => runWorker()));
    })().finally(() => {
      if (!controller.signal.aborted && current === generation.current) {
        persistSnapshot(true);
        setRemainingSources([]);
        setPausedTotals(undefined);
        setLoading(false);
        setStreamingProgress(undefined);
      } else if (accumulatedItems.length > 0 || accumulatedSources.length > 0) {
        persistSnapshot(false);
      }
    });
  };

  useEffect(() => {
    setView(initialView);
  }, [initialView]);

  useEffect(() => {
    abortRef.current?.abort();
    setCancelled(false);
    setNextCursor(previous?.nextCursor);
    setError(undefined);
    setStreamingProgress(undefined);
    setResults(previous?.items ?? []);
    setSourceResults(previous?.sources ?? []);
    const cachedRemaining = previous?.remainingSources ?? [];
    setRemainingSources(cachedRemaining);
    setPausedTotals(
      cachedRemaining.length && previous?.totalSources
        ? {
            done: previous.doneSources ?? Math.max(0, previous.totalSources - cachedRemaining.length),
            total: previous.totalSources,
          }
        : undefined,
    );
    groupBatches.current = previous?.groups ? new Map(previous.groups) : new Map();
    if (previous) {
      // Ensure this history entry is bound to the restored visit so subsequent backs keep hitting it.
      const boundKey = ensureVisitKey(initialFilters);
      activeSearchKeyRef.current = boundKey;
      if (!directVisit) {
        saveVisit(boundKey, previous, queryKey);
      }
      setLoading(false);
      return () => abortRef.current?.abort();
    }
    let filters: WorkTag['filters'];
    try {
      if (initialFilters) {
        const parsed = JSON.parse(initialFilters);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('筛选条件必须是对象'));
        filters = parsed;
      }
    } catch {
      setError(new Error(t('URL筛选条件无效，请清除筛选后重试')));
      setLoading(false);
      return;
    }
    if (!initialQuery.trim() && (!filters || !Object.keys(filters).length)) {
      setLoading(false);
      return;
    }
    let keywords: string[] | undefined;
    try {
      if (initialKeywords) {
        const values = JSON.parse(initialKeywords);
        if (
          !Array.isArray(values) ||
          values.length > 8 ||
          values.some((value) => typeof value !== 'string' || !value || value.length > 512)
        ) {
          throw Error();
        }
        keywords = values;
      }
    } catch {
      setError(new Error(t('多语言关键词无效')));
      setLoading(false);
      return;
    }

    const searchKey = ensureVisitKey(initialFilters);
    activeSearchKeyRef.current = searchKey;

    if (awaitingCatalog) {
      setLoading(true);
      return;
    }
    const parsedSelection = JSON.parse(selection) as { sources?: string[]; mediaKind?: string; category?: string };

    /* Concurrent per-source streaming fan-out when aggregating across multiple sites in grouped mode! */
    const eligibleMultiSourceItems =
      grouped && prefs.ready && sourceCatalog.data?.length
        ? sourceCatalog.data
            .filter((item) => {
              if (!isSearchableSource(item, initialScope) || excluded.includes(item.source)) return false;
              if (parsedSelection.sources?.length && !parsedSelection.sources.includes(item.source)) return false;
              if (parsedSelection.category && item.manifest?.category !== parsedSelection.category) return false;
              if (parsedSelection.mediaKind && !sourceMatchesMediaKind(item, parsedSelection.mediaKind)) return false;
              return true;
            })
        : [];
    const eligibleMultiSources = eligibleMultiSourceItems.map((item) => item.source);

    if (eligibleMultiSources.length) {
      runMultiSourceFanout({
        searchKey,
        sourcesToQuery: eligibleMultiSources,
        allSourcesCount: eligibleMultiSources.length,
        seedItems: [],
        seedSources: [],
        seedGroups: new Map(),
        seedDone: 0,
        parsedSelection,
        filters,
        keywords,
      });
      return () => abortRef.current?.abort();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const current = ++generation.current;
    setLoading(true);
    void api
      .search(
        {
          ...parsedSelection,
          query: initialQuery,
          keywords,
          filters,
          scope: initialScope,
          source: initialSource || undefined,
          cursor: initialCursor || undefined,
          limit: initialLimit,
          requestGeneration: current,
        },
        controller.signal,
      )
      .then((value) => {
        if (!controller.signal.aborted && current === generation.current) {
          const items = value.items ?? [];
          const sources = Array.isArray(value.sources)
            ? (value.sources as SearchStatus[])
            : [];
          saveVisit(searchKey, { items, sources, nextCursor: value.page?.nextCursor }, queryKey);
          setResults(items);
          setNextCursor(value.page?.nextCursor);
          setSourceResults(sources);
        }
      })
      .catch((reason) => {
        if (controller.signal.aborted || current !== generation.current) return;
        const sources = failedSources(reason, initialSource || undefined);
        if (sources.some(verificationIdOf)) {
          saveVisit(searchKey, { items: [], sources }, queryKey);
          setSourceResults(sources);
        } else setError(reason);
      })
      .finally(() => {
        if (!controller.signal.aborted && current === generation.current) setLoading(false);
      });
    return () => abortRef.current?.abort();
  }, [selection, initialQuery, initialKeywords, initialScope, initialSource, initialCursor, initialLimit, initialFilters, initialView, awaitingCatalog, execution]);

  const submitUrl = (
    queryValue: string,
    scope = initialScope,
    source = initialSource,
    cursor = '',
    limit = initialLimit,
    nextView = view,
    filters = initialFilters,
  ) =>
    '/search?q=' +
    encodeURIComponent(queryValue) +
    '&scope=' +
    encodeURIComponent(scope) +
    '&source=' +
    encodeURIComponent(source) +
    (from ? '&from=' + encodeURIComponent(from) : '') + (to ? '&to=' + encodeURIComponent(to) : '') +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : '') +
    '&limit=' +
    String(limit) +
    '&view=' +
    encodeURIComponent(nextView) +
    (filters || (source && dateParams.has('filters')) ? '&filters=' + encodeURIComponent(filters) : '') +
    (queryValue === initialQuery && initialKeywords ? '&keywords=' + encodeURIComponent(initialKeywords) : '') +
    searchSelectionQuery();

  const repeatSearch = () => {
    searchVisits.delete(visitKey(initialFilters) ?? '');
    recentVisitsByQuery.delete(queryKey);
    setRemainingSources([]);
    setPausedTotals(undefined);
    setExecution(value => value + 1);
  };

  const resumeRemainingSources = () => {
    if (loading || !remainingSources.length) return;
    let filters: WorkTag['filters'];
    try {
      if (initialFilters) filters = JSON.parse(initialFilters);
    } catch {
      return;
    }
    let keywords: string[] | undefined;
    try {
      if (initialKeywords) keywords = JSON.parse(initialKeywords);
    } catch {
      return;
    }
    const parsedSelection = JSON.parse(selection) as { sources?: string[]; mediaKind?: string; category?: string };
    const totalCount = pausedTotals?.total ?? remainingSources.length + (pausedTotals?.done ?? 0);
    const seedDone = Math.max(0, totalCount - remainingSources.length);
    const searchKey = activeSearchKeyRef.current || ensureVisitKey(initialFilters);
    runMultiSourceFanout({
      searchKey,
      sourcesToQuery: [...remainingSources],
      allSourcesCount: totalCount,
      seedItems: loadedResults,
      seedSources: sourceResults,
      seedGroups: groupBatches.current,
      seedDone,
      parsedSelection,
      filters,
      keywords,
    });
  };

  const retrySource = async (source: string, inPlace = false) => {
    if (loading) return;
    // 混合结果的游标绑定整个站点集合。打开独立结果页，返回时复用原集合及位置。
    if (!inPlace && (!grouped || !previous?.groups)) {
      if (source === initialSource && !initialCursor) repeatSearch();
      else navigate(submitUrl(initialQuery, initialScope, source, '', initialLimit, 'grid')
        + (initialFilters || dateParams.has('filters') ? '' : '&filters='));
      return;
    }
    const key = ensureVisitKey(initialFilters);
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setCancelled(false);
    setError(undefined);
    const prior = previous?.groups?.get(source);
    const priorItems = prior?.items ?? loadedResults.filter(work => work.source === source);
    // 与当前弹窗对应的错误仅代表一个关键词，其他关键词的成功和失败都保留。
    const failure = inPlace ? sourceResults.find(row => row.source === source && verificationIdOf(row)) : undefined;
    const retryCursor = (failure?.details as { retryCursor?: string } | undefined)?.retryCursor;
    let batch: SearchBatch;
    try {
      const params = {
        query: initialQuery,
        keywords: initialKeywords ? JSON.parse(initialKeywords) : undefined,
        filters: initialFilters ? JSON.parse(initialFilters) : undefined,
        scope: initialScope,
        ...JSON.parse(selection),
        requestGeneration: generation.current,
      };
      if (previous?.groups) {
        batch = await queryGroup(source, { ...params, cursor: retryCursor || undefined }, controller.signal);
      } else {
        const page = await api.search({
          ...params, source, cursor: retryCursor || (initialSource ? initialCursor || undefined : undefined), limit: initialLimit,
        }, controller.signal);
        batch = { items: page.items, sources: Array.isArray(page.sources) ? page.sources : [], nextCursor: page.page?.nextCursor };
      }
    } catch (error) {
      // 重试仍失败时保留该站已成功的其他关键词结果及其游标。
      batch = { items: [], nextCursor: prior?.nextCursor ?? previous?.nextCursor, sources: failedSources(error, source) };
      if (retryCursor) {
        for (const row of batch.sources) {
          if (verificationIdOf(row)) row.details = { retryCursor, ...row.details as object };
        }
      }
    }
    if (controller.signal.aborted) return;
    setLoading(false);
    if (visitKey(initialFilters) !== key || searchVisits.get(key) !== previous) return;
    const groups = previous?.groups && new Map(previous.groups);
    const mixed = !groups && !initialSource;
    if (mixed || (inPlace && priorItems.length) || batch.sources.some(status => status.status === 'error')) {
      const known = new Set(priorItems.map(item => item.workId));
      const fresh = batch.items.filter(item => !known.has(item.workId));
      batch.items = mixed ? fresh : [...priorItems, ...fresh];
    }
    if (retryCursor) {
      batch.sources = sourceResults.filter(row => row.source === source).flatMap(row => row === failure ? batch.sources : [row]);
    }
    groups?.set(source, batch);
    const items = groups ? [...groups.values()].flatMap(group => group.items)
      : mixed ? [...loadedResults, ...batch.items] : batch.items;
    const sources = [...sourceResults.filter(status => status.source !== source), ...batch.sources];
    // 专用重读返回的下一页仍绑定原混合查询，包含恢复站点的后续页及积压结果。
    const cursor = initialSource ? batch.nextCursor : mixed && retryCursor ? batch.nextCursor ?? previous?.nextCursor : previous?.nextCursor;
    saveVisit(key, { items, sources, groups, nextCursor: cursor, remainingSources }, queryKey);
    if (groups) groupBatches.current = groups;
    setNextCursor(cursor);
    setResults(items);
    setSourceResults(sources);
  };

  const executeOrNavigate = (to: string) => {
    const params = new URL(to, window.location.origin).searchParams;
    if (
      params.get('q') === initialQuery &&
      params.get('scope') === initialScope &&
      (params.get('source') ?? '') === initialSource &&
      (params.get('cursor') ?? '') === initialCursor &&
      Number(params.get('limit')) === initialLimit &&
      params.get('view') === initialView &&
      (params.get('filters') ?? '') === initialFilters
    ) {
      repeatSearch();
    } else navigate(to);
  };

  const clear = () => {
    abortRef.current?.abort();
    searchVisits.delete(visitKey(initialFilters) ?? '');
    recentVisitsByQuery.delete(queryKey);
    setResults([]);
    setSourceResults([]);
    setRemainingSources([]);
    setPausedTotals(undefined);
    setNextCursor(undefined);
    setError(undefined);
    setLoading(false);
    setCancelled(false);
    if (shared.incognito === false) {
      try {
        sessionStorage.removeItem('hp-last-search');
      } catch {
        /* ignore */
      }
    }
    navigate(submitUrl(''), true);
  };

  const restore = () => {
    if (shared.incognito !== false) return;
    try {
      const value = JSON.parse(sessionStorage.getItem('hp-last-search') ?? 'null') as {
        q?: string;
        scope?: string;
        source?: string;
        view?: string;
        filters?: string;
      } | null;
      if (value?.q) {
        executeOrNavigate(
          submitUrl(
            value.q,
            value.scope ?? 'all',
            value.source ?? '',
            '',
            initialLimit,
            value.view === 'grouped' ? 'grouped' : value.view === 'grid' ? 'grid' : value.view === 'list' ? 'list' : 'grouped',
            value.filters ?? '',
          ),
        );
      }
    } catch {
      /* ignore */
    }
  };

  const setViewInUrl = (next: 'grid' | 'list' | 'grouped') => {
    if (next === view) return;
    const nextHref = submitUrl(initialQuery, initialScope, initialSource, initialCursor, initialLimit, next);
    // Preserve already loaded search results across view switches (grouped <-> grid <-> list)
    // so toggling presentation never discards results or re-queries every source.
    if (loadedResults.length > 0 || sourceResults.length > 0) {
      const canReuse = next !== 'grouped' || Boolean(initialSource) || groupBatches.current.size > 0;
      if (canReuse) {
        const nextFullHref = new URL(nextHref, window.location.origin).href;
        const nextVisitKey = ensureVisitKey(initialFilters, nextFullHref);
        const nextQueryKey = buildQueryCacheKey({
          selection,
          query: initialQuery,
          keywords: initialKeywords,
          scope: initialScope,
          source: initialSource,
          cursor: initialCursor,
          limit: initialLimit,
          view: next,
          filters: initialFilters,
          from,
          to,
        });
        saveVisit(
          nextVisitKey,
          {
            items: loadedResults,
            sources: sourceResults,
            groups: groupBatches.current.size ? new Map(groupBatches.current) : undefined,
            nextCursor,
            remainingSources,
            totalSources: pausedTotals?.total ?? streamingProgress?.total,
            doneSources: pausedTotals?.done ?? streamingProgress?.done,
          },
          nextQueryKey,
        );
      }
    }
    setView(next);
    navigate(nextHref, true);
  };

  const nextHref = nextCursor ? submitUrl(initialQuery, initialScope, initialSource, nextCursor) : undefined;
  const firstHref = submitUrl(initialQuery);

  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
  const [sourceFilterSheetOpen, setSourceFilterSheetOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState(initialQuery);
  useBackDismissable(scopeSheetOpen, () => setScopeSheetOpen(false));
  useBackDismissable(toolsSheetOpen, () => setToolsSheetOpen(false));
  useBackDismissable(sourceFilterSheetOpen, () => setSourceFilterSheetOpen(false));

  useEffect(() => {
    setDraftQuery(initialQuery);
  }, [initialQuery]);

  const parsedSel = useMemo(
    () => JSON.parse(selection) as { sources?: string[]; mediaKind?: string; category?: string },
    [selection],
  );

  // If user enters bare /search without explicit scope/query params, silently restore their remembered search scope.
  useEffect(() => {
    if (
      initialQuery.trim() ||
      initialFilters ||
      initialSource ||
      parsedSel.sources?.length ||
      parsedSel.category ||
      parsedSel.mediaKind ||
      initialScope !== 'all' ||
      dateParams.has('all') ||
      dateParams.get('mode') === 'reverse'
    ) {
      return;
    }
    const saved = loadSavedSearchScope(shared.incognito === true);
    if (!saved) return;
    let effectiveSources = saved.sources ?? [];
    if (effectiveSources.length && sourceCatalog.data?.length) {
      const validIds = new Set(
        sourceCatalog.data
          .filter((item) => isSearchableSource(item, saved.scope ?? 'all'))
          .map((item) => item.source),
      );
      effectiveSources = effectiveSources.filter((id) => validIds.has(id));
    }
    const nextHrefToRestore = buildSearchHref({
      sources: effectiveSources.length ? effectiveSources : undefined,
      category: saved.category,
      mediaKind: saved.mediaKind,
      scope: saved.scope,
      incognito: shared.incognito === true,
      preferSaved: false,
    });
    if (nextHrefToRestore !== '/search') {
      navigate(nextHrefToRestore, true);
    }
  }, [
    initialQuery,
    initialFilters,
    initialSource,
    parsedSel,
    initialScope,
    shared.incognito,
    sourceCatalog.data,
    navigate,
  ]);

  const allSearchableSources = useMemo(
    () =>
      (sourceCatalog.data ?? []).filter(
        (item) => isSearchableSource(item, initialScope) && !excluded.includes(item.source),
      ),
    [sourceCatalog.data, initialScope, excluded],
  );

  const matchedSearchableCount = useMemo(() => {
    if (initialSource) return 1;
    return allSearchableSources.filter((item) => {
      if (parsedSel.sources?.length && !parsedSel.sources.includes(item.source)) return false;
      if (parsedSel.category && item.manifest?.category !== parsedSel.category) return false;
      if (parsedSel.mediaKind && !sourceMatchesMediaKind(item, parsedSel.mediaKind)) return false;
      return true;
    }).length;
  }, [allSearchableSources, initialSource, parsedSel]);

  const reverseAvailable = useMemo(
    () =>
      (sourceCatalog.data ?? []).some(
        (item) =>
          item.installed !== false &&
          item.enabled &&
          (item.manifest?.capabilities as Record<string, unknown> | undefined)?.reverseSearch === true,
      ),
    [sourceCatalog.data],
  );

  const scopeFieldLabels: Record<string, string> = {
    title: '标题',
    summary: '简介',
    id: '编号',
    link: '链接',
    metadata: '资料',
  };

  const scopeSummaryText = (() => {
    const parts: string[] = [];
    if (initialSource) {
      parts.push(sourceLabel(initialSource));
    } else if (parsedSel.sources?.length) {
      const names = parsedSel.sources.map(sourceLabel);
      if (names.length <= 2) parts.push(names.join('、'));
      else parts.push(t('{names} 等 {count} 站', { names: names.slice(0, 2).join('、'), count: names.length }));
    } else if (parsedSel.category) {
      parts.push(t(categoryLabels[parsedSel.category] ?? parsedSel.category));
    } else {
      parts.push(t('全部已启用站点'));
    }
    if (!initialSource && parsedSel.mediaKind) {
      parts.push(t(mediaLabels[parsedSel.mediaKind] ?? parsedSel.mediaKind));
    }
    if (initialScope !== 'all' && scopeFieldLabels[initialScope]) {
      parts.push(t(scopeFieldLabels[initialScope]!));
    }
    if (!initialSource && allSearchableSources.length > 0 && (parsedSel.category || parsedSel.mediaKind) && !parsedSel.sources?.length) {
      parts.push(t('{count} 站', { count: matchedSearchableCount }));
    }
    return parts.join(' · ');
  })();

  const hasNarrowSearchScope = Boolean(
    initialSource || parsedSel.sources?.length || parsedSel.category || parsedSel.mediaKind || initialScope !== 'all',
  );

  const resetSearchScopeToAll = () => {
    saveSearchScope(null, shared.incognito === true);
    const next = new URLSearchParams(window.location.search);
    next.delete('source');
    next.delete('sources');
    next.delete('category');
    next.delete('mediaKind');
    next.delete('scope');
    next.delete('cursor');
    next.delete('filters');
    const qs = next.toString();
    navigate(qs ? '/search?' + qs : '/search', true);
  };

  const hasActiveQuery = Boolean(
    initialQuery.trim() ||
      initialFilters ||
      loading ||
      loadedResults.length > 0 ||
      sourceResults.length > 0 ||
      error ||
      cancelled,
  );

  const historyCategory = parsedSel.category ?? '';
  const historyBucket = initialSource
    ? ['source', initialSource]
    : domainOrder.includes(historyCategory)
      ? ['domain', historyCategory]
      : ['all'];
  const historyBuckets = useMemo(() => {
    try {
      return keywordHistoryBuckets(prefs.settings.searchHistories, prefs.settings.searchHistory);
    } catch {
      return undefined;
    }
  }, [prefs.settings.searchHistories, prefs.settings.searchHistory]);
  const canShowIdleHistory = shared.incognito === false && prefs.ready && Boolean(historyBuckets);
  const idleHistoryItems = canShowIdleHistory ? historyBuckets?.[JSON.stringify(historyBucket)] ?? [] : [];

  const editIdleHistory = async (operation: 'remove' | 'clear', word?: string) => {
    if (!canShowIdleHistory) return;
    try {
      const { saved } = await request<{ saved: boolean }>('/api/v1/search/history/edit', {
        method: 'POST',
        body: JSON.stringify({ operation, word, bucket: historyBucket }),
      });
      if (saved) window.dispatchEvent(new Event('hp:invalidate'));
    } catch {
      /* non-fatal */
    }
  };

  const lastSearchRecord = useMemo(() => {
    if (shared.incognito !== false) return null;
    try {
      const value = JSON.parse(sessionStorage.getItem('hp-last-search') ?? 'null') as {
        q?: string;
        scope?: string;
        source?: string;
        view?: string;
        filters?: string;
      } | null;
      return value?.q ? value : null;
    } catch {
      return null;
    }
  }, [shared.incognito, initialQuery]);

  if (new URLSearchParams(window.location.search).get('mode') === 'reverse') {
    return <ReverseSearch navigate={navigate} />;
  }

  const effectiveToolSource =
    initialSource || (parsedSel.sources?.length === 1 ? parsedSel.sources[0]! : '');

  const uniqueResultSourceCount = new Set(results.map((work) => work.source)).size;

  const singleSourceSubscribe =
    initialSource && manifest
      ? (() => {
          const { values, common } = splitFilterPayload(initialFilters);
          const cond = buildSearchCondition(manifest, initialQuery, values, common);
          if (!cond || !hasUpdateDimension(manifest, cond.dimension)) return null;
          return (
            <QuickSubscribeButton
              source={initialSource}
              dimension={cond.dimension}
              target={cond.target}
              label={cond.label}
              buttonLabel={t('订阅此搜索条件')}
              subscribedLabel={t('已订阅此条件')}
            />
          );
        })()
      : null;

  return (
    <div className="search-page">
      <section className="search-hero" aria-label={t('搜索')}>
        <SearchBox
          navigate={navigate}
          initial={initialQuery}
          scope={initialScope}
          source={initialSource}
          view={view}
          filters={initialFilters}
          showDropdownHistory={hasActiveQuery}
          onValueChange={setDraftQuery}
          onSearch={(queryValue) => executeOrNavigate(submitUrl(queryValue))}
        />

        <div className="search-meta-bar">
          <div className="search-scope-pill-group">
            <button
              type="button"
              className={`chip search-scope-trigger ${hasNarrowSearchScope ? 'active' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={scopeSheetOpen}
              onClick={() => setScopeSheetOpen(true)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <path d="M4 6h16M7 12h10M10 18h4" />
              </svg>
              <span className="search-scope-trigger-text">{scopeSummaryText}</span>
            </button>
            {hasNarrowSearchScope ? (
              <button
                type="button"
                className="chip ghost-button search-scope-reset-btn"
                aria-label={t('恢复全部站点')}
                title={t('恢复全部站点')}
                onClick={resetSearchScopeToAll}
              >
                ×
              </button>
            ) : null}
            {initialSource && manifest ? (
              <button
                type="button"
                className={`chip ${initialFilters ? 'active' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={sourceFilterSheetOpen}
                onClick={() => setSourceFilterSheetOpen(true)}
              >
                {t('筛选')}
              </button>
            ) : null}
          </div>

          <div className="search-meta-actions">
            {reverseAvailable ? (
              <a
                className="chip ghost-button"
                href="/search?mode=reverse#reverse-search"
                onClick={(event) => navigateClick(event, navigate, '/search?mode=reverse#reverse-search')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="2.5" />
                  <circle cx="9" cy="10" r="1.5" />
                  <path d="m21 15-4.5-4.5L11 16l-2-2-6 6" />
                </svg>
                <span>{t('以图搜图')}</span>
              </a>
            ) : null}
            <button
              type="button"
              className="chip ghost-button"
              aria-haspopup="dialog"
              aria-expanded={toolsSheetOpen}
              onClick={() => setToolsSheetOpen(true)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
                <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
              </svg>
              <span>{t('更多')}</span>
            </button>
          </div>
        </div>
      </section>

      <AdaptiveSheet
        open={scopeSheetOpen}
        title={t('搜索范围')}
        closeLabel={t('关闭')}
        onClose={() => setScopeSheetOpen(false)}
      >
        <SearchScope
          navigate={navigate}
          excluded={excluded}
          onDone={() => setScopeSheetOpen(false)}
        />
      </AdaptiveSheet>

      {initialSource && manifest ? (
        <AdaptiveSheet
          open={sourceFilterSheetOpen}
          title={sourceLabel(initialSource) + ' · ' + t('筛选')}
          closeLabel={t('关闭')}
          onClose={() => setSourceFilterSheetOpen(false)}
        >
          <SourceSearchForm
            source={initialSource}
            manifest={manifest}
            navigate={(to, replace) => {
              setSourceFilterSheetOpen(false);
              navigate(to, replace);
            }}
            results
          />
        </AdaptiveSheet>
      ) : null}

      <AdaptiveSheet
        open={toolsSheetOpen}
        title={t('搜索工具')}
        closeLabel={t('关闭')}
        onClose={() => setToolsSheetOpen(false)}
      >
        <div className="search-tools-sheet">
          <SearchTools
            embedded
            requestSuggestions={false}
            keyword={draftQuery}
            source={effectiveToolSource}
            navigate={(href) => {
              setToolsSheetOpen(false);
              navigate(href);
            }}
            search={(keyword, keywords) => {
              setToolsSheetOpen(false);
              navigate(
                '/search?q=' +
                  encodeURIComponent(keyword) +
                  '&scope=' +
                  encodeURIComponent(initialScope) +
                  '&source=' +
                  encodeURIComponent(initialSource) +
                  '&filters=' +
                  encodeURIComponent(initialFilters) +
                  (keywords ? '&keywords=' + encodeURIComponent(JSON.stringify(keywords)) : '') +
                  searchSelectionQuery(),
              );
            }}
          />

          <section className="scope-sheet-section search-tools-quick-section">
            <h3>{t('快捷操作')}</h3>
            <div className="action-row" style={{ margin: 0 }}>
              {lastSearchRecord ? (
                <button
                  className="chip"
                  type="button"
                  disabled={shared.incognito !== false}
                  onClick={() => {
                    setToolsSheetOpen(false);
                    restore();
                  }}
                >
                  {t('恢复上次搜索')}
                </button>
              ) : null}
              {initialFilters ? (
                <a
                  className="chip"
                  href={submitUrl(initialQuery, initialScope, initialSource, '', initialLimit, view, '')}
                  onClick={(event) => {
                    setToolsSheetOpen(false);
                    navigateClick(
                      event,
                      navigate,
                      submitUrl(initialQuery, initialScope, initialSource, '', initialLimit, view, ''),
                      true,
                    );
                  }}
                >
                  {t('清除来源筛选')}
                </a>
              ) : null}
              {hasActiveQuery ? (
                <button
                  className="chip"
                  type="button"
                  onClick={() => {
                    setToolsSheetOpen(false);
                    clear();
                  }}
                >
                  {t('清空结果')}
                </button>
              ) : null}
            </div>
            {shared.incognito === true ? (
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
                {t('无痕模式不保存或恢复最近搜索')}
              </p>
            ) : null}
          </section>
        </div>
      </AdaptiveSheet>

      {!hasActiveQuery ? (
        <section className="search-idle-panel" aria-label={t('最近搜索')}>
          {idleHistoryItems.length > 0 ? (
            <div className="search-idle-block">
              <div className="section-header search-idle-head">
                <h2>{t('最近搜索')}</h2>
                <button
                  type="button"
                  className="chip ghost-button"
                  onClick={() => void editIdleHistory('clear')}
                >
                  {t('清空')}
                </button>
              </div>
              <div className="search-history-list">
                {idleHistoryItems.map((term) => (
                  <span key={term} className="search-history-chip">
                    <button
                      type="button"
                      className="search-history-term"
                      onClick={() => executeOrNavigate(submitUrl(term))}
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      className="search-history-remove"
                      aria-label={t('删除') + ' ' + term}
                      onClick={() => void editIdleHistory('remove', term)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {lastSearchRecord && !idleHistoryItems.includes(lastSearchRecord.q ?? '') ? (
            <button type="button" className="search-resume-last-row clickable-list-row" onClick={restore}>
              <span className="muted">{t('恢复上次搜索')}</span>
              <strong>{lastSearchRecord.q}</strong>
            </button>
          ) : null}
        </section>
      ) : (
        <div className="search-results-bar">
          <div className="search-results-status">
            {streamingProgress ? (
              <>
                <span className="muted tabular-num">
                  {t('正在搜索 {done} / {total} 站', streamingProgress)}
                </span>
                <button
                  className="chip ghost-button"
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setLoading(false);
                    setStreamingProgress(undefined);
                    setCancelled(true);
                  }}
                >
                  {t('取消搜索')}
                </button>
              </>
            ) : loading ? (
              <>
                <span className="muted">{t('正在加载')}</span>
                <button
                  className="chip ghost-button"
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setLoading(false);
                    setStreamingProgress(undefined);
                    setCancelled(true);
                  }}
                >
                  {t('取消搜索')}
                </button>
              </>
            ) : remainingSources.length > 0 && pausedTotals ? (
              <>
                <span className="muted tabular-num">
                  {`${pausedTotals.done} / ${pausedTotals.total}`}
                </span>
                <button
                  type="button"
                  className="chip"
                  onClick={resumeRemainingSources}
                >
                  {t('继续搜索剩余 {count} 站', { count: remainingSources.length })}
                </button>
              </>
            ) : results.length > 0 ? (
              <span className="muted tabular-num">
                {uniqueResultSourceCount > 1
                  ? t('{items} 项 · {sources} 站', { items: results.length, sources: uniqueResultSourceCount })
                  : t('{items} 项', { items: results.length })}
              </span>
            ) : null}
            {singleSourceSubscribe}
          </div>

          <div className="segmented-tabs" role="tablist" aria-label={t('视图')}>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'grouped'}
              className={`segmented-tab ${view === 'grouped' ? 'active' : ''}`}
              onClick={() => setViewInUrl('grouped')}
            >
              {t('站点分组')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'grid'}
              className={`segmented-tab ${view === 'grid' ? 'active' : ''}`}
              onClick={() => setViewInUrl('grid')}
            >
              {t('网格')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'list'}
              className={`segmented-tab ${view === 'list' ? 'active' : ''}`}
              onClick={() => setViewInUrl('list')}
            >
              {t('列表')}
            </button>
          </div>
        </div>
      )}

      {cancelled ? <StatusMessage title={t('搜索已取消')}>{t('可以重新提交当前关键词。')}</StatusMessage> : null}
      {!results.length ? [...searchFailures(sourceResults)].map(([source, errors]) => (
          <StatusMessage
            key={source}
            tone="warning"
            title={sourceLabel(source) + ' · ' + t('站点查询失败')}
          >
            {[...errors].map(message => <span key={message}>{message}</span>)}
            <a
              href={'/source/' + encodeURIComponent(source)}
              onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(source))}
            >
              {t('查看站点')}
            </a>
            <button className="chip" disabled={loading} onClick={() => void retrySource(source)}>
              {t('重新查询')}
            </button>
            <ReadVerification source={source} disabled={loading || cancelled}
              error={sourceResults.find(status => status.source === source && status.status === 'error' && verificationIdOf(status))}
              onRetry={() => void retrySource(source, true)} />
          </StatusMessage>
        )) : null}

      {error ? (
        <button className="chip" onClick={repeatSearch}>
          {t('重试当前搜索')}
        </button>
      ) : null}

      <StateView
        loading={loading && !results.length}
        error={error}
        empty={!loading && !error && !cancelled && Boolean(initialQuery || initialFilters) && !results.length && !sourceResults.some(row => row.status === 'error')}
        emptyDetail={t('没有匹配结果，可修改关键词或筛选条件后重试。')}
      >
        {view === 'grouped'
          ? <>
            {[...new Set(results.map((work) => work.source))].map((src) => {
              const groupItems = results.filter((work) => work.source === src);
              const batch = groupBatches.current.get(src);
              const fullSourceHref = submitUrl(initialQuery, initialScope, src, '', batch ? 12 : initialLimit, 'grid', initialFilters)
                + (initialFilters || dateParams.has('filters') ? '' : '&filters=');
              const srcManifest = sourceCatalog.data?.find((item) => item.source === src)?.manifest;
              const srcSubCond =
                srcManifest && initialQuery.trim()
                  ? buildSearchCondition(srcManifest, initialQuery)
                  : undefined;
              const canQuickSubSrc = Boolean(srcSubCond && hasUpdateDimension(srcManifest, srcSubCond.dimension));
              return (
                <section className="section-block" key={src} aria-label={sourceLabel(src)}>
                  <div className="section-header" style={{ marginBottom: 12 }}>
                    <h2 style={{ margin: 0 }}>{sourceLabel(src)}</h2>
                    <div className="action-row" style={{ margin: 0, gap: 8, alignItems: 'center' }}>
                      {canQuickSubSrc && srcSubCond ? (
                        <QuickSubscribeButton
                          source={src}
                          dimension={srcSubCond.dimension}
                          target={srcSubCond.target}
                          label={srcSubCond.label}
                          buttonLabel={t('订阅此搜索')}
                          subscribedLabel={t('已订阅')}
                        />
                      ) : null}
                      <a href={fullSourceHref} onClick={event => navigateClick(event, href => {
                        navigate(href);
                        if (batch && location.href === new URL(href, location.origin).href) {
                          saveVisit(ensureVisitKey(initialFilters), batch);
                        }
                      }, fullSourceHref)}>
                        {t('查看此站全部')} ({groupItems.length}+)
                      </a>
                    </div>
                  </div>
                  <ContentShelf
                    local
                    heading={false}
                    shelf={{ key: src, source: src, title: sourceLabel(src), items: groupItems }}
                    navigate={navigate}
                    renderItem={(work) => <WorkCard work={work} navigate={navigate} />}
                  />
                </section>
              );
            })}
            {(() => {
              const resultSources = new Set(results.map((w) => w.source));
              const failedSet = new Set(searchFailures(sourceResults).keys());
              const emptySources = [...new Set(sourceResults.map((s) => s.source))].filter(
                (src) => !resultSources.has(src) && !failedSet.has(src),
              );
              if (!emptySources.length) return null;
              return (
                <details className="browse-tools" style={{ marginTop: 16 }}>
                  <summary>{t('无匹配结果的站点')} ({emptySources.length})</summary>
                  <div className="tag-row" style={{ marginTop: 8 }}>
                    {emptySources.map((src) => (
                      <a
                        key={src}
                        className="chip"
                        href={'/source/' + encodeURIComponent(src)}
                        onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(src))}
                      >
                        {sourceLabel(src)}
                      </a>
                    ))}
                  </div>
                </details>
              );
            })()}
          </>
          : <WorkGrid items={results} view={view} navigate={navigate} />}
      </StateView>
      {results.length > 0 ? [...searchFailures(sourceResults)].map(([source, errors]) => (
          <StatusMessage
            key={source}
            tone="warning"
            title={sourceLabel(source) + ' · ' + t('站点查询失败')}
          >
            {[...errors].map(message => <span key={message}>{message}</span>)}
            <a
              href={'/source/' + encodeURIComponent(source)}
              onClick={(event) => navigateClick(event, navigate, '/source/' + encodeURIComponent(source))}
            >
              {t('查看站点')}
            </a>
            <button className="chip" disabled={loading} onClick={() => void retrySource(source)}>
              {t('重新查询')}
            </button>
            <ReadVerification source={source} disabled={loading || cancelled}
              error={sourceResults.find(status => status.source === source && status.status === 'error' && verificationIdOf(status))}
              onRetry={() => void retrySource(source, true)} />
          </StatusMessage>
        )) : null}

      <nav className="action-row" aria-label={t('搜索分页')}>
        {initialCursor ? (
          <a className="chip" href={firstHref} onClick={(event) => navigateClick(event, navigate, firstHref, true)}>
            {t('返回首页')}
          </a>
        ) : null}
        {!loading && !cancelled && !error && nextHref ? (
          <a className="chip" href={nextHref} onClick={(event) => navigateClick(event, navigate, nextHref, true)}>
            {t('下一页')}
          </a>
        ) : null}
      </nav>
    </div>
  );
}
