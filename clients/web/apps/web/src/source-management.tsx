import { uuid } from './uuid.js';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { confirmAction, showToast } from '@hentai-park/design-system';
import { request } from './api.js';
import { pluginText, t } from './i18n.js';
import { SourceLoginControls } from './source-login-controls.js';

type Row = Record<string, unknown>;
type Setting = {
  key: string;
  label: string;
  description?: string;
  type: string;
  values?: Array<{ value: string | number | boolean; label: string }>;
  options?: Array<{ value: string | number | boolean; label: string }>;
};

const failure = (error: unknown) => (error instanceof Error ? error.message : t('操作未能完成。'));

function isTechnicalField(item: Setting): boolean {
  if (item.type === 'password') return true;
  return /header|cookie|agent|proxy|mirror|url|host|domain|token|secret|key|ua$/i.test(item.key);
}

function placeholderForSetting(item: Setting, hasRequestHeaders: boolean, value: unknown): string | undefined {
  if (item.key === 'siteRequestHeaders' && hasRequestHeaders && value === undefined) return '••••••••';
  const k = item.key.toLowerCase();
  if (k.includes('header')) return '{"Referer": "https://..."}';
  if (k.includes('cookie')) return 'name=value; ...';
  if (k.includes('useragent') || k === 'ua') return 'Mozilla/5.0 ...';
  if (k.includes('proxy')) return 'http://127.0.0.1:7890';
  if (k.includes('url') || k.includes('mirror') || k.includes('domain') || k.includes('host')) return 'https://...';
  return undefined;
}

export function SourceManagement({
  source,
  manifest,
  enabled,
  hideVerification = false,
  manualLogin,
}: {
  source: string;
  manifest: Row;
  enabled: boolean;
  hideVerification?: boolean;
  manualLogin?: ReactNode;
}) {
  const fieldPrefix = useId();
  const path = '/api/v1/sources/' + encodeURIComponent(source);
  const declarations = (Array.isArray(manifest.settings) ? (manifest.settings as Setting[]) : []).filter(
    (item) => !((manifest.account as Row | undefined)?.managedAccount === true && item.key === 'managedAccount'),
  );
  const [settings, setSettings] = useState<Row>({});
  const [hasRequestHeaders, setHasRequestHeaders] = useState(false);
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [account, setAccount] = useState<Row>();

  const reload = async (signal?: AbortSignal) => {
    if (declarations.length || (manifest.account as Row | undefined)?.managedAccount === true) {
      const result = await request<{ settings: Row; version: number; hasRequestHeaders: boolean }>(path + '/settings', { signal });
      if (!signal?.aborted) {
        setHasRequestHeaders(result.hasRequestHeaders);
        setSettings(result.settings);
        setVersion(result.version);
        setDirty(false);
      }
    }
    if (enabled && manifest.account) {
      const result = await request<Row>(path + '/account', { signal });
      if (!signal?.aborted) {
        setAccount(result.account && typeof result.account === 'object' && !Array.isArray(result.account) ? (result.account as Row) : result);
      }
    }
  };

  useEffect(() => {
    const abort = new AbortController();
    void reload(abort.signal).catch((error) => {
      if (!abort.signal.aborted) setNotice(failure(error));
    });
    return () => abort.abort();
  }, [source, enabled]);

  const save = async () => {
    setBusy(true);
    setNotice('');
    try {
      const result = await request<{ settings: Row; version: number; hasRequestHeaders: boolean }>(path + '/settings', {
        method: 'PATCH',
        body: JSON.stringify({ settings, version, requestKey: uuid() }),
      });
      setSettings(result.settings);
      setHasRequestHeaders(result.hasRequestHeaders);
      setVersion(result.version);
      setDirty(false);
      setNotice(t('站点设置已保存。'));
      showToast(t('站点设置已保存。'), 'success');
    } catch (error) {
      setNotice(failure(error) + t(' 当前草稿已保留，可重新读取后再保存。'));
    } finally {
      setBusy(false);
    }
  };

  const operation = async (action: string, enableFlag = true) => {
    setBusy(true);
    try {
      await request(path + '/' + action, {
        method: 'POST',
        body: JSON.stringify({ ...(action === 'managed' ? { confirmed: enableFlag, enabled: enableFlag } : {}), requestKey: uuid() }),
      });
      await reload();
      window.dispatchEvent(new Event('hp:invalidate'));
      setNotice(t('账号状态已更新。'));
      showToast(t('账号状态已更新。'), 'success');
    } catch (error) {
      await reload().catch(() => {});
      setNotice(failure(error));
    } finally {
      setBusy(false);
    }
  };

  const accountSpec = manifest.account as Row | undefined;
  const isLoggedIn = account?.loggedIn === true;
  const isUnverified = !isLoggedIn && account?.configured === true && account.verified === false;
  const accountTone = isLoggedIn ? 'is-success' : isUnverified ? 'is-warning' : 'is-neutral';
  const accountStatusLabel = isLoggedIn
    ? t('已登录')
    : isUnverified
      ? t('Cookie已保存，账号状态尚未验证')
      : account
        ? t('未登录')
        : t('正在读取账号状态');
  const accountName = typeof account?.name === 'string' && account.name.trim() ? account.name.trim() : '';

  // Disabled installed sources keep local settings editable, but must not run account or verification flows.

  return (
    <>
      {enabled && !hideVerification ? (
        <SourceLoginControls
          source={source}
          verification
          onCompleted={() => setNotice(t('站点验证已完成，请返回内容页面重试。'))}
        />
      ) : null}

      {enabled && accountSpec ? (
        <section className="settings-panel config-card source-account-card" aria-label={t('站点账号状态')}>
          <header className="config-card-header">
            <h2>{t('账号状态')}</h2>
            <span className={`config-status-pill ${accountTone}`} role="status">
              <span className="config-status-dot" aria-hidden="true" />
              <span className="config-status-text">
                {accountStatusLabel}
                {accountName ? ` · ${accountName}` : ''}
              </span>
            </span>
          </header>

          {typeof accountSpec.loginUrl === 'string' ? (
            <div className="source-account-web-login">
              <SourceLoginControls
                source={source}
                quietSuccess
                triggerClassName={isLoggedIn ? 'secondary-link' : 'primary-link'}
                onCompleted={() => {
                  void reload()
                    .then(() => window.dispatchEvent(new Event('hp:invalidate')))
                    .catch((error) => setNotice(failure(error)));
                }}
              />
            </div>
          ) : null}

          <div className="action-row source-account-actions">
            <button
              type="button"
              className="secondary-link"
              disabled={busy}
              onClick={() =>
                void reload()
                  .then(() => window.dispatchEvent(new Event('hp:invalidate')))
                  .catch((error) => setNotice(failure(error)))
              }
            >
              {t('刷新账号状态')}
            </button>
            {typeof accountSpec.registerUrl === 'string' ? (
              <a className="secondary-link" href={String(accountSpec.registerUrl)} target="_blank" rel="noreferrer">
                {t('前往原站注册自己的账号')}
              </a>
            ) : null}
            {accountSpec.managedAccount === true ? (
              <button
                type="button"
                className="secondary-link"
                disabled={busy}
                onClick={async () => {
                  if (
                    await confirmAction(
                      t('确认向原站注册专用账号？凭据保存在本实例并用于自动重新登录；失败重试复用同一账号，已有手动账号不会被替换。'),
                    )
                  ) {
                    void operation('managed');
                  }
                }}
              >
                {t(settings.managedAccount === true ? '重试专用账号' : '启用专用自动维护账号')}
              </button>
            ) : null}
            {settings.managedAccount === true ? (
              <button type="button" className="secondary-link" disabled={busy} onClick={() => void operation('managed', false)}>
                {t('关闭专用自动维护账号')}
              </button>
            ) : null}
            <button
              type="button"
              className="chip danger-action"
              disabled={busy}
              onClick={async () => {
                if (await confirmAction({ title: t('退出站点账号并清理会话') + '？', danger: true })) {
                  void operation('logout');
                }
              }}
            >
              {t('退出站点账号并清理会话')}
            </button>
          </div>

          {accountSpec.managedAccount === true ? (
            <p className="config-card-note">
              {t(
                settings.managedAccount === true
                  ? '专用账号已启用；未就绪时请重试，已保存的凭据会被复用。'
                  : '专用账号已关闭。关闭或退出不会删除已保存的专用凭据。',
              )}
            </p>
          ) : null}

          {manualLogin ? <div className="source-account-manual">{manualLogin}</div> : null}
        </section>
      ) : null}

      {declarations.length ? (
        <section className="settings-panel config-card source-settings-card" aria-label={t('站点设置')}>
          <header className="config-card-header">
            <h2>{t('站点设置')}</h2>
          </header>
          <form
            className="config-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="config-field-list">
              {declarations.map((item) => {
                const options = item.values ?? item.options ?? [];
                const value = settings[item.key];
                const inputId = `${fieldPrefix}-${item.key}`;
                const descId = item.description ? `${inputId}-desc` : undefined;
                const labelText = pluginText(manifest, item.label);
                const descText = item.description ? pluginText(manifest, item.description) : '';
                const technical = isTechnicalField(item);
                const change = (next: unknown) => {
                  setSettings((current) => ({ ...current, [item.key]: next }));
                  setDirty(true);
                };

                if (item.type === 'multi') {
                  const selectedArr = Array.isArray(value) ? value.map((v) => JSON.stringify(v)) : [];
                  return (
                    <fieldset key={item.key} className="config-field-item config-field-multi">
                      <legend className="config-field-label">{labelText}</legend>
                      <div className="multi-pill-group">
                        {options.map((opt) => {
                          const ser = JSON.stringify(opt.value);
                          const active = selectedArr.includes(ser);
                          return (
                            <button
                              key={ser}
                              type="button"
                              className={`chip ${active ? 'active' : ''}`}
                              aria-pressed={active}
                              onClick={() => {
                                const nextArr = active ? selectedArr.filter((s) => s !== ser) : [...selectedArr, ser];
                                change(
                                  nextArr
                                    .map((s) => options.find((c) => JSON.stringify(c.value) === s)?.value)
                                    .filter((v) => v !== undefined),
                                );
                              }}
                            >
                              {pluginText(manifest, opt.label)}
                            </button>
                          );
                        })}
                      </div>
                      {descText ? <p className="config-field-hint">{descText}</p> : null}
                    </fieldset>
                  );
                }

                if (item.type === 'switch') {
                  return (
                    <div key={item.key} className="config-field-item config-field-switch">
                      <div className="config-field-copy">
                        <label htmlFor={inputId} className="config-field-label">
                          {labelText}
                        </label>
                        {descText ? (
                          <p id={descId} className="config-field-hint">
                            {descText}
                          </p>
                        ) : null}
                      </div>
                      <input
                        id={inputId}
                        type="checkbox"
                        role="switch"
                        checked={value === true}
                        aria-describedby={descId}
                        onChange={(event) => change(event.target.checked)}
                      />
                    </div>
                  );
                }

                const showClearHeaders = item.key === 'siteRequestHeaders' && hasRequestHeaders && value === undefined;
                return (
                  <div key={item.key} className="config-field-item config-field-stack">
                    <div className="config-field-head">
                      <label htmlFor={inputId} className="config-field-label">
                        {labelText}
                      </label>
                      {showClearHeaders ? (
                        <button type="button" className="chip config-field-inline-action" onClick={() => change('')}>
                          {t('清除')}
                        </button>
                      ) : null}
                    </div>
                    {item.type === 'select' ? (
                      <select
                        id={inputId}
                        aria-describedby={descId}
                        value={value === undefined ? '' : JSON.stringify(value)}
                        onChange={(event) =>
                          change(options.find((option) => JSON.stringify(option.value) === event.target.value)?.value)
                        }
                      >
                        <option value="" disabled>
                          {t('请选择')}
                        </option>
                        {options.map((option) => (
                          <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>
                            {pluginText(manifest, option.label)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={inputId}
                        className={technical ? 'is-mono' : undefined}
                        type={item.type === 'number' ? 'number' : item.type === 'password' ? 'password' : 'text'}
                        value={typeof value === 'string' || typeof value === 'number' ? value : ''}
                        placeholder={placeholderForSetting(item, hasRequestHeaders, value)}
                        aria-describedby={descId}
                        autoComplete="off"
                        spellCheck={technical ? false : undefined}
                        autoCapitalize={technical ? 'none' : undefined}
                        onChange={(event) =>
                          change(item.type === 'number' ? Number(event.target.value) : event.target.value)
                        }
                      />
                    )}
                    {descText ? (
                      <p id={descId} className="config-field-hint">
                        {descText}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="config-form-footer">
              <button type="submit" className="primary-link" disabled={busy || !dirty}>
                {t('保存站点设置')}
              </button>
              <button
                className="secondary-link"
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (!dirty || (await confirmAction(t('重新读取将丢弃此标签页尚未保存的站点设置，继续？')))) {
                    void reload().catch((error) => setNotice(failure(error)));
                  }
                }}
              >
                {t('重新读取')}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {notice ? (
        <p className="config-inline-notice" role="status">
          {notice}
        </p>
      ) : null}
    </>
  );
}
