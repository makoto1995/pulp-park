import { execFile } from 'node:child_process';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

function normalizeProxyCandidate(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Reject explicit non-HTTP(S) schemes such as socks:// or socks5://
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return undefined;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.hostname.length > 253 ||
    url.username.length > 2048 ||
    url.password.length > 2048
  ) {
    return undefined;
  }
  return url.href.replace(/\/$/, '');
}

/**
 * Parse Windows Registry `ProxyServer` value into an HTTP(S) CONNECT proxy URL
 * compatible with `@hentai-park/source-host`'s `configureHttpProxy()`.
 *
 * Supported formats:
 * - `127.0.0.1:7897` / `localhost:10809` / `[::1]:7897`
 * - `http://127.0.0.1:7897` / `https://proxy.example.com:8443`
 * - `http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898`
 *
 * Pure SOCKS entries (`socks=...`, `socks5://...`) are ignored because
 * SourceHost uses HTTP(S) CONNECT tunnels.
 */
export function parseWindowsProxyServer(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (!trimmed.includes('=')) {
    return normalizeProxyCandidate(trimmed);
  }

  const entries = new Map();
  let bareCandidate;
  for (const part of trimmed.split(';')) {
    const segment = part.trim();
    if (!segment) continue;
    const eq = segment.indexOf('=');
    if (eq === -1) {
      bareCandidate ??= normalizeProxyCandidate(segment);
      continue;
    }
    const scheme = segment.slice(0, eq).trim().toLowerCase();
    const target = segment.slice(eq + 1).trim();
    if (!scheme || !target) continue;
    if (scheme === 'https' || scheme === 'http') {
      const normalized = normalizeProxyCandidate(target);
      if (normalized && !entries.has(scheme)) {
        entries.set(scheme, normalized);
      }
    }
  }

  // SourceHost upstream requests are HTTPS-only, so prefer the `https=` entry over `http=`.
  return entries.get('https') ?? entries.get('http') ?? bareCandidate;
}

/**
 * Parse `reg.exe query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"` output.
 */
export function parseRegQueryOutput(stdout) {
  if (typeof stdout !== 'string' || !stdout) {
    return { enabled: false, proxy: undefined, pacOnly: false };
  }
  let enabled = false;
  let rawServer;
  let autoConfigUrl;

  for (const line of stdout.split(/\r?\n/)) {
    const enableMatch = /^\s+ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)\s*$/i.exec(line);
    if (enableMatch) {
      const parsed = Number.parseInt(enableMatch[1], enableMatch[1].toLowerCase().startsWith('0x') ? 16 : 10);
      enabled = Number.isFinite(parsed) && parsed !== 0;
      continue;
    }
    const serverMatch = /^\s+ProxyServer\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i.exec(line);
    if (serverMatch) {
      rawServer = serverMatch[1].trim();
      continue;
    }
    const pacMatch = /^\s+AutoConfigURL\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i.exec(line);
    if (pacMatch) {
      autoConfigUrl = pacMatch[1].trim();
    }
  }

  if (!enabled) {
    return { enabled: false, proxy: undefined, pacOnly: Boolean(autoConfigUrl) };
  }
  return {
    enabled: true,
    proxy: parseWindowsProxyServer(rawServer),
    pacOnly: false,
  };
}

export async function detectWindowsSystemProxy() {
  if (process.platform !== 'win32') {
    return { enabled: false, proxy: undefined, pacOnly: false };
  }
  const regExe = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'reg.exe') : 'reg.exe';
  return new Promise((resolve) => {
    execFile(
      regExe,
      ['query', INTERNET_SETTINGS_KEY],
      { windowsHide: true, timeout: 2000, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve({ enabled: false, proxy: undefined, pacOnly: false });
          return;
        }
        resolve(parseRegQueryOutput(String(stdout ?? '')));
      },
    );
  });
}

export function redactProxyForDisplay(proxyUrl) {
  if (!proxyUrl) return '';
  try {
    const url = new URL(proxyUrl);
    return `${url.protocol}//${url.host}`;
  } catch {
    return '<invalid-proxy>';
  }
}

/**
 * Resolve the effective proxy for `local` mode respecting explicit `.env` / shell overrides.
 * - Explicit `WEB_HTTP_PROXY` (including empty string `WEB_HTTP_PROXY=`) always wins and disables auto-detection.
 * - Explicit `HTTPS_PROXY` / `HTTP_PROXY` (in local mode) wins over Windows Registry auto-detection.
 * - `WEB_USE_SYSTEM_PROXY=false` disables Windows Registry auto-detection.
 */
export async function resolveLocalProxy(env = process.env, detect = detectWindowsSystemProxy) {
  if (env.WEB_HTTP_PROXY !== undefined) {
    const explicit = env.WEB_HTTP_PROXY.trim();
    return { proxy: explicit || undefined, source: explicit ? 'env' : 'disabled', autoDetect: false };
  }
  const shellProxy = (env.HTTPS_PROXY ?? env.HTTP_PROXY ?? env.https_proxy ?? env.http_proxy)?.trim();
  if (shellProxy) {
    return { proxy: shellProxy, source: 'env', autoDetect: false };
  }
  if (process.platform !== 'win32' || env.WEB_USE_SYSTEM_PROXY === 'false') {
    return { proxy: undefined, source: 'none', autoDetect: false };
  }
  const detected = await detect();
  return {
    proxy: detected.proxy,
    source: detected.proxy ? 'windows-system' : 'none',
    autoDetect: true,
    pacOnly: detected.pacOnly,
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url).toLowerCase() === resolvePath(process.argv[1]).toLowerCase();
if (isMain && process.argv.includes('--print')) {
  const resolved = await resolveLocalProxy(process.env);
  if (resolved.proxy) {
    process.stdout.write(resolved.proxy);
  }
}
