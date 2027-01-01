import { useId, useState } from 'react';
import { EmptyState, confirmAction, showToast } from '@hentai-park/design-system';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { PageHeader, StateView, errorMessage, useAsync } from '../page-ui.js';
import { shareAndroidTextFile } from '../tauri-bridge.js';

export async function exportDiagnosticsReport(options?: {
  format?: 'txt' | 'json';
  redactLevel?: 'standard' | 'strict';
}): Promise<boolean> {
  try {
    const { filename, mimeType, text } = await api.diagnosticsExport(options);
    if (shareAndroidTextFile(filename, mimeType, text)) {
      showToast(t('已调起系统分享导出脱敏报告'), 'success');
      return true;
    }
    const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(t('脱敏诊断报告已导出'), 'success');
    return true;
  } catch {
    showToast(t('导出诊断报告失败，请重试'), 'danger');
    return false;
  }
}

export function LogsPage({ navigate: _navigate }: { navigate: (to: string) => void }) {
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [strictRedact, setStrictRedact] = useState(false);
  const state = useAsync(() => api.diagnosticsLogs(500), [attempt]);
  const items = state.data?.items ?? [];
  const totalCount = state.data?.total ?? items.length;
  const redactLevel: 'standard' | 'strict' = strictRedact ? 'strict' : 'standard';

  const handleExport = async (format: 'txt' | 'json') => {
    setExporting(true);
    try {
      await exportDiagnosticsReport({ format, redactLevel });
    } finally {
      setExporting(false);
    }
  };

  const copyLogs = async () => {
    setExporting(true);
    try {
      const { text } = await api.diagnosticsExport({ format: 'txt', redactLevel });
      await navigator.clipboard.writeText(text);
      showToast(t('已复制脱敏诊断日志'), 'success');
    } catch {
      try {
        await navigator.clipboard.writeText(JSON.stringify(items, null, 2));
        showToast(t('已复制脱敏诊断日志'), 'success');
      } catch {
        showToast(t('复制失败，请重试'), 'danger');
      }
    } finally {
      setExporting(false);
    }
  };

  const clearLogs = async () => {
    const ok = await confirmAction({
      title: t('清空诊断日志？'),
      confirmLabel: t('清空'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.clearDiagnosticsLogs();
      setAttempt((n) => n + 1);
      showToast(t('日志已清空'), 'success');
    } finally {
      setBusy(false);
    }
  };

  const moreMenuId = useId();
  const hideMore = () => {
    (document.getElementById(moreMenuId) as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
  };

  return (
    <>
      <PageHeader
        title={t('运行与诊断日志')}
        description={t('仅记录白名单事件与状态码，自动过滤账号、Cookie、Token、请求体、作品内容与本机路径。')}
      >
        <button
          type="button"
          className="primary-link"
          disabled={exporting || state.loading}
          onClick={() => void handleExport('txt')}
        >
          {t('导出脱敏报告')}
        </button>
        <button type="button" className="chip" disabled={exporting || state.loading} onClick={() => void copyLogs()}>
          {t('复制报告')}
        </button>
        <div className="popover-anchor-wrap">
          <button
            type="button"
            className="chip"
            aria-controls={moreMenuId}
            {...({ popovertarget: moreMenuId, popovertargetaction: 'toggle' } as Record<string, string>)}
          >
            {t('更多')}
          </button>
          <div
            id={moreMenuId}
            className="native-popover-menu"
            {...({ popover: 'auto' } as Record<string, string>)}
          >
            <button
              type="button"
              className="popover-menu-item"
              disabled={exporting || state.loading}
              onClick={() => {
                hideMore();
                void handleExport('json');
              }}
            >
              {t('导出 JSON')}
            </button>
            <button
              type="button"
              className="popover-menu-item"
              onClick={() => {
                hideMore();
                setAttempt((n) => n + 1);
              }}
            >
              {t('刷新')}
            </button>
            <button
              type="button"
              className="popover-menu-item is-danger"
              disabled={busy || !items.length}
              onClick={() => {
                hideMore();
                void clearLogs();
              }}
            >
              {t('清空日志')}
            </button>
          </div>
        </div>
      </PageHeader>
      <div className="logs-toolbar-strip">
        <label>
          <input
            type="checkbox"
            checked={strictRedact}
            onChange={(e) => setStrictRedact(e.target.checked)}
          />
          <span>{t('严格脱敏（隐藏系统与接口详情）')}</span>
        </label>
        <span className="logs-count-meta">{t('共 {count} 条诊断记录', { count: totalCount })}</span>
      </div>
      <StateView loading={state.loading} error={state.error ? errorMessage(state.error) : undefined} empty={!items.length}>
        {!items.length ? (
          <EmptyState title={t('暂无诊断记录')} detail={t('系统运行正常，白名单事件触发后将按时间记录在此。')} />
        ) : (
          <pre className="diagnostics" style={{ maxHeight: '70dvh' }} tabIndex={0}>
            {items
              .map((entry) => {
                const meta = Object.fromEntries(
                  Object.entries(entry).filter(
                    ([k, v]) =>
                      !['at', 'level', 'event'].includes(k) &&
                      v !== undefined &&
                      v !== null &&
                      (!strictRedact || k !== 'operation'),
                  ),
                );
                const ts = entry.at || (entry as unknown as { timestamp?: string }).timestamp || '';
                const lvl = typeof entry.level === 'string' ? entry.level.toUpperCase() : 'INFO';
                return `${ts ? `[${ts}] ` : ''}[${lvl}] ${entry.event}${
                  Object.keys(meta).length ? ' ' + JSON.stringify(meta) : ''
                }`;
              })
              .join('\n')}
          </pre>
        )}
      </StateView>
    </>
  );
}

const OPEN_SOURCE_COMPONENTS = [
  { name: 'PulpPark (Inspired by twobirdsfly/Hentai-Park)', license: 'AGPL-3.0-only', note: 'Unified Tauri v2 & Rust application' },
  { name: 'React & React DOM', license: 'MIT', note: 'UI component runtime' },
  { name: 'Tauri v2 & Axum', license: 'MIT / Apache-2.0', note: 'Cross-platform desktop/mobile shell & local HTTP server' },
  { name: 'QuickJS (rquickjs)', license: 'MIT', note: 'Isolated source plugin JS runtime' },
  { name: 'hls.js', license: 'Apache-2.0', note: 'HTTP Live Streaming media source engine' },
];

export function LicensesPage({ navigate: _navigate }: { navigate: (to: string) => void }) {
  return (
    <>
      <PageHeader title={t('开源许可与声明')} description="GNU Affero General Public License v3.0 (AGPL-3.0-only)" />
      <section className="settings-panel">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>PulpPark</h2>
          <span className="meta-code-tag">AGPL-3.0-only</span>
        </div>
        <p style={{ lineHeight: 1.7 }}>
          {t(
            'PulpPark 采用 GNU Affero General Public License v3.0 (AGPL-3.0-only) 许可发布。修改或通过网络提供本软件服务时，须按许可证要求公开完整对应源代码并保留原始版权及许可声明。',
          )}
        </p>
        <p style={{ lineHeight: 1.7, opacity: 0.82 }}>
          Inspired by{' '}
          <a href="https://github.com/twobirdsfly/Hentai-Park" target="_blank" rel="noreferrer">
            twobirdsfly/Hentai-Park
          </a>
        </p>
      </section>
      <section className="settings-panel">
        <h2>{t('第三方开源组件')}</h2>
        <ul className="chapter-list">
          {OPEN_SOURCE_COMPONENTS.map((item) => (
            <li key={item.name}>
              <span>
                <strong>{item.name}</strong>
                <small className="chapter-state">{item.note}</small>
              </span>
              <span className="meta-code-tag">{item.license}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
