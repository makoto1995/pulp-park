import { useEffect, useState } from 'react';
import { t } from './i18n.js';

export type AndroidSiteAuthPayload = {
  loginId: string;
  source: string;
  url: string;
  cookieUrl?: string;
  title?: string;
  domains?: string[];
  localStorageKeys?: string[];
  userAgent?: string | null;
  syncUrl: string;
  seedUrl?: string | null;
  isLogin?: boolean;
};

type AndroidNativeBridge = {
  isAndroid?: () => boolean;
  setVolumeKeyPaging?: (enabled: boolean) => void;
  openSiteAuth?: (payloadJson: string) => void;
  shareTextFile?: (filename: string, mimeType: string, content: string) => boolean;
  downloadAndShare?: (url: string, filename: string, mimeType: string) => boolean;
  isPackageInstalled?: (packageName: string) => boolean;
  downloadAndSendToPackage?: (url: string, filename: string, mimeType: string, packageName: string) => boolean;
  shareTextToPackage?: (text: string, subject: string, packageName: string) => boolean;
  openExternalLink?: (url: string, referer: string) => boolean;
  openExternalUrl?: (url: string) => boolean;
  pickImportDirectory?: (format: string) => boolean;
  importPickedDirectory?: (payloadJson: string) => boolean;
  cancelPickedDirectoryImport?: () => boolean;
};

export const TAURITAVERN_ANDROID_PACKAGE = 'com.tauritavern.client';

function getAndroidBridge(): AndroidNativeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { HentaiParkAndroid?: AndroidNativeBridge }).HentaiParkAndroid;
}

/** Detects whether the frontend is running inside Android native WebView / mobile shell. */
export function isAndroidTauri(): boolean {
  if (typeof window === 'undefined') return false;
  if (getAndroidBridge()?.isAndroid?.() === true || Boolean(getAndroidBridge()?.openSiteAuth)) return true;
  return /Android/i.test(navigator.userAgent || '');
}

/** Enables or disables Android hardware volume-key interception for reader page turning. */
export function setAndroidVolumeKeyPaging(enabled: boolean): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.setVolumeKeyPaging) return false;
  try {
    bridge.setVolumeKeyPaging(Boolean(enabled));
    return true;
  } catch {
    return false;
  }
}

/** Opens the Android native SiteAuthActivity WebView for site login or verification. */
export function openAndroidSiteAuth(payload: AndroidSiteAuthPayload): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.openSiteAuth) return false;
  try {
    bridge.openSiteAuth(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/** Shares/exports a UTF-8 text or JSON file via Android native FileProvider + system share sheet. */
export function shareAndroidTextFile(filename: string, mimeType: string, content: string): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.shareTextFile) return false;
  try {
    return bridge.shareTextFile(filename, mimeType, content) === true;
  } catch {
    return false;
  }
}

/** Streams a local loopback export/download URL natively on Android and opens the system share/save sheet. */
export function downloadAndroidFile(url: string, filename = '', mimeType = ''): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.downloadAndShare) return false;
  try {
    const resolved = new URL(url, window.location.origin).href;
    return bridge.downloadAndShare(resolved, filename, mimeType) === true;
  } catch {
    return false;
  }
}

/** Detects whether TauriTavern is installed on the current Android device. */
export function isTauriTavernInstalled(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.isPackageInstalled) return false;
  try {
    return bridge.isPackageInstalled(TAURITAVERN_ANDROID_PACKAGE) === true;
  } catch {
    return false;
  }
}

/** Downloads a local loopback file and sends it directly to TauriTavern via Android ACTION_SEND (with chooser fallback). */
export function sendAndroidFileToTauriTavern(url: string, filename = '', mimeType = ''): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.downloadAndSendToPackage) return downloadAndroidFile(url, filename, mimeType);
  try {
    const resolved = new URL(url, window.location.origin).href;
    return bridge.downloadAndSendToPackage(resolved, filename, mimeType, TAURITAVERN_ANDROID_PACKAGE) === true;
  } catch {
    return false;
  }
}

/** Sends a supported character card / lorebook URL directly to TauriTavern via Android ACTION_SEND text/plain. */
export function sendAndroidUrlToTauriTavern(url: string, subject = ''): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.shareTextToPackage) return false;
  try {
    return bridge.shareTextToPackage(url.trim(), subject, TAURITAVERN_ANDROID_PACKAGE) === true;
  } catch {
    return false;
  }
}

/** Opens a public HTTP(S) external URL in the system browser (or an isolated in-app browser when a source Referer origin is provided). */
export async function openExternalUrl(url: string, referer?: string): Promise<boolean> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  const cleanReferer = (() => {
    const raw = (referer ?? '').trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' ? `${parsed.origin}/` : '';
    } catch {
      return '';
    }
  })();
  const bridge = getAndroidBridge();
  if (cleanReferer && bridge?.openExternalLink) {
    try {
      if (bridge.openExternalLink(trimmed, cleanReferer)) return true;
    } catch {
      /* fall through */
    }
  }
  if (bridge?.openExternalUrl) {
    try {
      if (bridge.openExternalUrl(trimmed)) return true;
    } catch {
      /* fall through */
    }
  }
  if (isTauriDesktopWindow()) {
    try {
      const resp = await fetch('/api/v1/app/open-url', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cleanReferer ? { url: trimmed, referer: cleanReferer } : { url: trimmed }),
      });
      if (resp.ok) return true;
    } catch {
      /* fall through */
    }
  }
  const win = window.open(trimmed, '_blank', 'noopener,noreferrer');
  if (win) return true;
  if (!isTauriEnvironment()) {
    window.location.assign(trimmed);
    return true;
  }
  return false;
}

/** Detects whether the Android native SAF folder picker bridge is available. */
export function hasAndroidDirectoryPicker(): boolean {
  const bridge = getAndroidBridge();
  return Boolean(bridge?.pickImportDirectory && bridge?.importPickedDirectory);
}

/** Launches Android's native ACTION_OPEN_DOCUMENT_TREE folder picker for local manga/EhViewer imports. */
export function pickAndroidImportDirectory(format: 'auto' | 'ehviewer' | 'tachiyomi' = 'auto'): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.pickImportDirectory) return false;
  try {
    return bridge.pickImportDirectory(format) === true;
  } catch {
    return false;
  }
}

/** Starts streaming SAF directory import on Android via local loopback Rust API. */
export function importAndroidPickedDirectory(payload: {
  sessionId: string;
  selectedPaths: string[];
  format: 'auto' | 'ehviewer' | 'tachiyomi';
  labelMode: 'auto' | 'fixed' | 'none';
  downloadLabel?: string;
  labelOverrides?: Record<string, string>;
  favorite?: boolean;
  categoryIds?: string[];
}): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.importPickedDirectory) return false;
  try {
    return (
      bridge.importPickedDirectory(
        JSON.stringify({
          ...payload,
          apiBaseUrl: window.location.origin,
        }),
      ) === true
    );
  } catch {
    return false;
  }
}

/** Cancels an active Android SAF directory import job. */
export function cancelAndroidPickedDirectoryImport(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge?.cancelPickedDirectoryImport) return false;
  try {
    return bridge.cancelPickedDirectoryImport() === true;
  } catch {
    return false;
  }
}

/** Detects whether the frontend is running inside a Tauri v2 desktop/mobile webview. */
export function isTauriEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__ || isAndroidTauri());
}

/** Detects whether desktop frameless window controls (- / □ / ×) should be shown. */
export function isTauriDesktopWindow(): boolean {
  if (typeof window === 'undefined') return false;
  if (isAndroidTauri()) return false;
  if (/iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')) return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

type TauriWindowApi = {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
};

async function resolveCurrentWindow(): Promise<TauriWindowApi | undefined> {
  if (!isTauriDesktopWindow()) return undefined;
  const w = window as unknown as {
    __TAURI__?: { window?: { getCurrentWindow?: () => TauriWindowApi } };
  };
  const globalWin = w.__TAURI__?.window?.getCurrentWindow?.();
  if (globalWin) return globalWin;
  try {
    const mod = await import('@tauri-apps/api/window');
    return mod.getCurrentWindow();
  } catch {
    return undefined;
  }
}

/** Lazy-loaded Tauri Window operations with safe fallback in standard browsers. */
export async function tauriWindowAction(action: 'minimize' | 'toggleMaximize' | 'close' | 'startDragging'): Promise<void> {
  try {
    const win = await resolveCurrentWindow();
    if (!win) return;
    if (action === 'minimize') await win.minimize();
    else if (action === 'toggleMaximize') await win.toggleMaximize();
    else if (action === 'close') await win.close();
    else if (action === 'startDragging') await win.startDragging();
  } catch {
    /* Graceful no-op when window permissions are not granted */
  }
}

export async function tauriIsMaximized(): Promise<boolean> {
  try {
    const win = await resolveCurrentWindow();
    if (!win) return false;
    return await win.isMaximized();
  } catch {
    return false;
  }
}

/**
 * Arco Design + Tauri v2 Frameless Window Controls.
 * Renders only on desktop Tauri shells (automatically suppressed on Android/iOS mobile).
 */
export function TauriWindowControls({ alwaysShow = false }: { alwaysShow?: boolean }) {
  const [isDesktopTauri, setIsDesktopTauri] = useState(() => isTauriDesktopWindow());
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const detected = isTauriDesktopWindow();
    setIsDesktopTauri(detected);
    if (!detected) return;
    let active = true;
    void tauriIsMaximized().then((val) => {
      if (active) setMaximized(val);
    });
    const onResize = () => {
      void tauriIsMaximized().then((val) => {
        if (active) setMaximized(val);
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      active = false;
      window.removeEventListener('resize', onResize);
    };
  }, []);

  if ((!isDesktopTauri && !alwaysShow) || isAndroidTauri()) return null;

  return (
    <div className="tauri-window-controls" role="group" aria-label="Window controls">
      <button
        type="button"
        className="tauri-win-btn tauri-win-minimize"
        title={t('最小化')}
        aria-label={t('最小化')}
        onClick={() => void tauriWindowAction('minimize')}
      >
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
          <path d="M1.5 6h9" />
        </svg>
      </button>
      <button
        type="button"
        className="tauri-win-btn tauri-win-maximize"
        title={t(maximized ? '还原' : '最大化')}
        aria-label={t(maximized ? '还原' : '最大化')}
        onClick={() => {
          void tauriWindowAction('toggleMaximize').then(() => tauriIsMaximized()).then(setMaximized);
        }}
      >
        {maximized ? (
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
            <rect x="2" y="3.8" width="6.2" height="6.2" rx="1" />
            <path d="M4 3.8V2.5a.8.8 0 0 1 .8-.8h4.7a.8.8 0 0 1 .8.8v4.7a.8.8 0 0 1-.8.8H8.2" />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
            <rect x="2" y="2" width="8" height="8" rx="1.2" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="tauri-win-btn tauri-win-close"
        title={t('关闭')}
        aria-label={t('关闭')}
        onClick={() => void tauriWindowAction('close')}
      >
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6" />
        </svg>
      </button>
    </div>
  );
}
