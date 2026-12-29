import { uuid } from './uuid.js';
import { t, pluginText } from './i18n.js';
import { useRef, useState } from 'react';
import { AdaptiveSheet } from '@hentai-park/design-system';
import { request } from './api.js';
import { useBackDismissable } from './native.js';
import { officialRepositories } from '@hentai-park/domain-model';

type Entry = {
  key: string;
  name: string;
  version: string;
  url: string;
  sha256: string;
  apiVersion: number;
  minAppVersion: string;
  reverseSearchOnly?: boolean;
  metadataOnly?: boolean;
  repositoryUrl?: string;
  official?: boolean;
};

type Preview = {
  candidateId: string;
  source: string;
  manifest: Record<string, unknown>;
  version: string;
  sha256: string;
  url: string;
  expiresAt: number;
  currentVersion: string | null;
  currentSha256: string | null;
  permissions: { added: string[]; removed: string[] };
  official: boolean;
};

const message = (error: unknown) => (error instanceof Error ? error.message : t('操作未完成，请重试。'));
const defaultRepositories = officialRepositories.channels.map((channel) => officialRepositories.base + '/' + channel + '/index.json');

export function SourcePackageControls({ onInstalled }: { onInstalled?: () => void }) {
  const [url, setUrl] = useState('');
  const [digest, setDigest] = useState('');
  const [repository, setRepository] = useState(defaultRepositories[0]!);
  const [official, setOfficial] = useState(true);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const previewTrigger = useRef<HTMLElement | null>(null);

  const closePreview = () => {
    if (busy) return;
    generation.current++;
    setPreview(undefined);
    setConfirmed(false);
    setNotice('');
    requestAnimationFrame(() => previewTrigger.current?.focus());
  };

  useBackDismissable(Boolean(preview), closePreview);

  const post = <T,>(path: string, body: unknown) =>
    request<T>('/api/v1/source-packages/' + path, { method: 'POST', body: JSON.stringify(body) });

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(message(error));
    } finally {
      setBusy(false);
    }
  };

  const inspect = async (action: () => Promise<Preview>) => {
    previewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const current = ++generation.current;
    setPreview(undefined);
    setConfirmed(false);
    await run(async () => {
      const value = await action();
      if (current === generation.current) {
        setPreview(value);
        setNotice(t('已验证脚本校验值，请核对插件身份与权限后安装。'));
      }
    });
  };

  const loadRepository = () =>
    run(async () => {
      const result = await post<{ entries: Entry[]; failures: Record<string, string> }>('repository', {
        url: repository,
        official,
      });
      setEntries(result.entries.map((entry) => ({ ...entry, repositoryUrl: repository, official })));
      setFailures(result.failures);
      setPreview(undefined);
      setConfirmed(false);
      setNotice(result.entries.length ? t('请选择要预览的插件。') : t('此索引没有可安装的插件。'));
    });

  const check = () =>
    run(async () => {
      const result = await post<{
        complete: boolean;
        failures: Record<string, string>;
        updates: Array<{ entry: Entry; currentVersion: string }>;
        withdrawn: Array<{ source: string; version: string }>;
      }>('check', {});
      setEntries(
        result.updates.map((value) => ({
          ...value.entry,
          official: true,
          repositoryUrl: defaultRepositories[value.entry.reverseSearchOnly ? 1 : value.entry.metadataOnly ? 2 : 0],
        })),
      );
      setFailures(result.failures);
      setPreview(undefined);
      setConfirmed(false);
      setNotice(
        (result.complete ? t('三个官方频道检查完成。') : t('部分频道不可用，未推断插件撤回。')) +
          t(' 发现 ') +
          result.updates.length +
          t(' 项更新。') +
          (result.withdrawn.length
            ? t(' 官方已撤回：') + result.withdrawn.map((value) => value.source).join('、') + t('；当前安装保留，请手动处理。')
            : ''),
      );
    });

  const install = () =>
    run(async () => {
      if (!preview || !confirmed) return;
      await post('install', {
        source: preview.source,
        candidateId: preview.candidateId,
        expectedSha256: preview.sha256,
        expectedVersion: preview.version,
        expectedCurrentVersion: preview.currentVersion,
        expectedCurrentSha256: preview.currentSha256,
        confirmed: true,
        requestKey: uuid(),
      });
      setPreview(undefined);
      setConfirmed(false);
      setNotice(t('插件已安装，原版本可通过插件更新操作回滚。'));
      onInstalled?.();
    });

  return (
    <section className="source-pkg-controls" aria-label={t('安装与更新插件')}>

      <div className="source-repository">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void loadRepository();
          }}
        >
          <label>
            {t('站点')}
            <select
              value={defaultRepositories.includes(repository) ? repository : 'custom'}
              disabled={busy}
              onChange={(event) => {
                if (event.target.value !== 'custom') {
                  setRepository(event.target.value);
                  setOfficial(true);
                }
              }}
            >
              {defaultRepositories.map((value, index) => (
                <option key={value} value={value}>
                  {t(['作品', '图片反搜', '资料'][index]!)}
                </option>
              ))}
              {!defaultRepositories.includes(repository) ? <option value="custom">{t('仓库索引 HTTPS 地址')}</option> : null}
            </select>
          </label>
          <details className="advanced-options">
            <summary>{t('仓库索引 HTTPS 地址')}</summary>
            <label>
              {t('仓库索引 HTTPS 地址')}
              <input
                type="url"
                value={repository}
                required
                onChange={(event) => {
                  setRepository(event.target.value);
                  setOfficial(defaultRepositories.includes(event.target.value));
                }}
                disabled={busy}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={official}
                onChange={(event) => setOfficial(event.target.checked)}
                disabled={busy}
              />
              {t('官方索引，校验固定提交与分发频道')}
            </label>
          </details>
          <div className="action-row">
            <button className="primary-link" disabled={busy}>
              {t('加载仓库')}
            </button>
            <button className="chip" type="button" disabled={busy} onClick={() => void check()}>
              {t('检查三个官方频道更新')}
            </button>
          </div>
        </form>
        {Object.keys(failures).length ? (
          <div role="status">
            <p>{t('以下条目或频道未能验证：')}</p>
            <ul>
              {Object.entries(failures).map(([key, value]) => (
                <li key={key}>
                  {key}：{value}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {entries.length ? (
          <ul className="source-pkg-list">
            {entries.map((entry) => (
              <li key={entry.key} className="source-pkg-row">
                <span className="source-pkg-info">
                  <strong>{entry.name}</strong>
                  <span className="meta-code-tag">v{entry.version}</span>
                </span>
                <button
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() =>
                    void inspect(() =>
                      entry.repositoryUrl
                        ? post<Preview>('repository-preview', {
                            url: entry.repositoryUrl,
                            key: entry.key,
                            official: entry.official === true,
                          })
                        : post<Preview>('preview', { url: entry.url, sha256: entry.sha256 }),
                    )
                  }
                >
                  {t('预览 ')}
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <details className="advanced-options">
        <summary>{t('校验并预览脚本')}</summary>
        <p>{t('输入插件 HTTPS 地址直接预览（可选填写 SHA-256 校验值；留空时由服务端自动计算并在下方展示供人工核对）。')}</p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void inspect(() => post<Preview>('preview', { url, ...(digest.trim() ? { sha256: digest.trim() } : {}) }));
          }}
        >
          <div className="form-row">
            <label>
              {t('脚本 HTTPS 地址')}
              <input
                type="url"
                required
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                disabled={busy}
                placeholder="https://example.com/source.js"
              />
            </label>
            <label>
              {t('发布者提供的 SHA-256（可选）')}
              <input
                pattern="[a-fA-F0-9]{64}"
                value={digest}
                onChange={(event) => setDigest(event.target.value)}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <button className="chip" disabled={busy}>
            {t('校验并预览脚本')}
          </button>
        </form>
      </details>

      <AdaptiveSheet
        open={Boolean(preview)}
        title={preview?.currentVersion ? t('更新前审阅') : t('插件安装预览')}
        closeLabel={t('关闭')}
        onClose={closePreview}
        footer={
          preview ? (
            <div className="source-review-footer-stack">
              <label className="source-review-confirm-check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={busy}
                />
                <span>{t('我已核对插件身份、校验值和权限变化')}</span>
              </label>
              <div className="source-review-footer">
                <button type="button" className="secondary-link" disabled={busy} onClick={closePreview}>
                  {t('取消预览')}
                </button>
                <button
                  type="button"
                  className="primary-link"
                  disabled={busy || !confirmed || Date.now() >= preview.expiresAt}
                  onClick={() => void install()}
                >
                  {t('确认安装 ')}
                  {preview.version}
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {preview ? (
          <div className="source-review-sheet" role="group" aria-label={t('插件安装预览')}>
            <div className="source-review-hero">
              <div className="source-review-identity">
                <strong>{pluginText(preview.manifest, String(preview.manifest.name ?? preview.source))}</strong>
                <span className="source-review-version-badge">
                  <span>{preview.currentVersion ?? t('尚未安装')}</span>
                  <svg className="inline-ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 12h14m-6-6 6 6-6 6" />
                  </svg>
                  <strong>{preview.version}</strong>
                </span>
              </div>
            </div>

            <dl className="source-review-meta">
              <div className="source-review-meta-row">
                <dt>{t('插件标识')}</dt>
                <dd className="is-mono">{preview.source}</dd>
              </div>
              <div className="source-review-meta-row is-full">
                <dt>SHA-256</dt>
                <dd className="is-mono">
                  <code>{preview.sha256}</code>
                </dd>
              </div>
              <div className="source-review-meta-row is-full">
                <dt>{t('脚本地址')}</dt>
                <dd className="is-mono">{preview.url}</dd>
              </div>
            </dl>

            <div className="source-review-section">
              <h3>{t('新增权限')}</h3>
              {preview.permissions.added.length ? (
                <ul className="source-review-perms is-added">
                  {preview.permissions.added.map((value) => (
                    <li key={value}>{value}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t('没有新增权限。')}</p>
              )}
            </div>

            <div className="source-review-section">
              <h3>{t('移除权限')}</h3>
              {preview.permissions.removed.length ? (
                <ul className="source-review-perms is-removed">
                  {preview.permissions.removed.map((value) => (
                    <li key={value}>{value}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t('没有移除权限。')}</p>
              )}
            </div>

            <p className="source-review-note">
              {t('预览有效至 ')}
              {new Date(preview.expiresAt).toLocaleTimeString()}
              {t('。安装状态变化后需要重新预览。')}
            </p>
          </div>
        ) : null}
      </AdaptiveSheet>

      {notice ? (
        <p role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}
      {busy ? <p role="status">{t('正在处理插件请求…')}</p> : null}
    </section>
  );
}
