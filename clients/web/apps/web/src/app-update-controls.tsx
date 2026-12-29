import { useCallback, useEffect, useState } from 'react';
import { AdaptiveSheet, StatusMessage, showToast } from '@hentai-park/design-system';
import { api, type AppUpdateInfo } from './api.js';
import { t, useLanguage } from './i18n.js';
import { errorMessage } from './page-ui.js';
import { openExternalUrl } from './tauri-bridge.js';

const DISMISSED_KEY = 'pulppark:dismissed-app-update';
let sessionAutoChecked = false;

function readDismissedTag(): string {
  try {
    return localStorage.getItem(DISMISSED_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeDismissedTag(tag: string) {
  try {
    if (tag) localStorage.setItem(DISMISSED_KEY, tag);
    else localStorage.removeItem(DISMISSED_KEY);
  } catch {
    /* ignore storage quota errors */
  }
}

function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function UpdateDetailSheet({
  info,
  open,
  onClose,
  onDismissVersion,
}: {
  info: AppUpdateInfo;
  open: boolean;
  onClose: () => void;
  onDismissVersion: () => void;
}) {
  const [opening, setOpening] = useState(false);

  const openLink = async (url: string) => {
    setOpening(true);
    try {
      await openExternalUrl(url);
    } finally {
      setOpening(false);
    }
  };

  return (
    <AdaptiveSheet
      open={open}
      title={info.title || `PulpPark ${info.tagName}`}
      closeLabel={t('关闭')}
      onClose={onClose}
    >
      <div className="app-update-sheet">
        <div className="app-update-meta">
          <span className="muted">{t('当前版本')}</span>
          <span className="meta-code-tag">v{info.currentVersion}</span>
          <span className="muted">{t('最新版本')}</span>
          <span className="meta-code-tag">{info.tagName}</span>
        </div>
        {info.isRollback ? (
          <StatusMessage tone="warning" title={t('检测到版本号回退')}>
            {t('当前安装版本高于官方最新正式版，如需安装请确认覆盖风险。')}
          </StatusMessage>
        ) : null}
        {info.notes ? (
          <div className="app-update-notes" role="region" aria-label={t('更新说明')}>
            <pre>{info.notes}</pre>
          </div>
        ) : null}
        {info.asset ? (
          <p className="app-update-asset-info tabular-num">
            <span>{info.asset.name}</span>
            {info.asset.size ? <span className="meta-code-tag">{formatAssetSize(info.asset.size)}</span> : null}
          </p>
        ) : null}
        <div className="action-row">
          {info.asset?.downloadUrl ? (
            <button
              type="button"
              className="primary-link"
              disabled={opening}
              onClick={() => void openLink(info.asset!.downloadUrl)}
            >
              {t('下载安装包')}
            </button>
          ) : null}
          <button
            type="button"
            className={info.asset?.downloadUrl ? 'chip' : 'primary-link'}
            disabled={opening}
            onClick={() => void openLink(info.releaseUrl)}
          >
            {t('查看发布页')}
          </button>
          <button
            type="button"
            className="chip"
            onClick={() => {
              onDismissVersion();
              onClose();
            }}
          >
            {t('不再提醒此版本')}
          </button>
        </div>
      </div>
    </AdaptiveSheet>
  );
}

/** Silent startup update check banner rendered once per session when a newer official release exists. */
export function AppUpdateBanner({ incognito }: { incognito: boolean }) {
  const language = useLanguage();
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [closed, setClosed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (incognito || sessionAutoChecked) return;
    sessionAutoChecked = true;
    let alive = true;
    const timer = window.setTimeout(() => {
      void api
        .checkAppUpdate(language)
        .then((res) => {
          if (!alive) return;
          if (res.hasUpdate && !res.isRollback && readDismissedTag() !== res.tagName) {
            setInfo(res);
          }
        })
        .catch(() => {
          /* Silent background check: never disrupt startup on offline/rate-limit errors */
        });
    }, 3500);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [incognito, language]);

  if (!info || closed) return null;

  return (
    <>
      <div className="app-update-banner" role="status">
        <span className="app-update-banner-copy">
          <strong>{t('发现新版本')}</strong>
          <span>
            {info.tagName}
            {info.asset?.size ? ` · ${formatAssetSize(info.asset.size)}` : ''}
          </span>
        </span>
        <div className="app-update-banner-actions">
          <button type="button" className="primary-link" onClick={() => setSheetOpen(true)}>
            {t('查看更新')}
          </button>
          <button
            type="button"
            className="chip"
            aria-label={t('关闭')}
            onClick={() => setClosed(true)}
          >
            ×
          </button>
        </div>
      </div>
      <UpdateDetailSheet
        info={info}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        onDismissVersion={() => {
          writeDismissedTag(info.tagName);
          setClosed(true);
        }}
      />
    </>
  );
}

/** Manual update check card inside Settings → About across Windows, Linux, Android, and Web. */
export function AppUpdatePanel({ currentVersion }: { currentVersion?: string }) {
  const language = useLanguage();
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [error, setError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

  const check = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.checkAppUpdate(language, true);
      setInfo(res);
      if (res.hasUpdate) {
        setSheetOpen(true);
      } else {
        showToast(t('当前已是最新版本'), 'success');
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }, [busy, language]);

  const versionText = info?.currentVersion || currentVersion || '';

  return (
    <div className="app-update-panel">
      <div className="app-update-panel-row">
        <div>
          <strong>{t('应用更新')}</strong>
          {versionText ? (
            <div className="app-update-version-row">
              <span className="meta-code-tag">v{versionText}</span>
              {info && !info.hasUpdate ? <span className="muted">{t('当前已是最新版本')}</span> : null}
              {info && info.hasUpdate ? (
                <span className="muted">
                  {t('最新版本')} {info.tagName}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="action-row" style={{ margin: 0 }}>
          {info?.hasUpdate ? (
            <button type="button" className="primary-link" onClick={() => setSheetOpen(true)}>
              {t('查看更新')}
            </button>
          ) : null}
          <button type="button" className="chip" disabled={busy} onClick={() => void check()}>
            {busy ? t('正在检查更新…') : t('检查应用更新')}
          </button>
        </div>
      </div>
      {error ? (
        <StatusMessage tone="danger" title={t('检查更新失败')}>
          {error}
        </StatusMessage>
      ) : null}
      {info ? (
        <UpdateDetailSheet
          info={info}
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          onDismissVersion={() => writeDismissedTag(info.tagName)}
        />
      ) : null}
    </div>
  );
}
