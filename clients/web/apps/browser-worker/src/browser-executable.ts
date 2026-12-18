import { access } from 'node:fs/promises';
import { join } from 'node:path';

async function isAccessibleFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function systemChromiumCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [];
  if (platform === 'win32') {
    const pf = env.ProgramFiles;
    const pf86 = env['ProgramFiles(x86)'];
    const localAppData = env.LOCALAPPDATA;
    for (const root of [pf, pf86, localAppData]) {
      if (root) candidates.push(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    for (const root of [pf86, pf, localAppData]) {
      if (root) candidates.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
    for (const root of [pf, pf86, localAppData]) {
      if (root) candidates.push(join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
    }
    if (localAppData) {
      candidates.push(join(localAppData, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/brave-browser',
    );
  }
  return [...new Set(candidates)];
}

/**
 * Resolve the Chromium executable path:
 * 1. Explicit `executablePath` argument or `PLAYWRIGHT_EXECUTABLE_PATH` env var (strict: no fallback if missing).
 * 2. Playwright's bundled Chromium installation, when present.
 * 3. System-installed Chromium-family browsers (Chrome / Edge / Brave / Chromium).
 */
export async function resolveBrowserExecutablePath(
  explicit?: string,
  playwrightCandidate?: () => string | undefined,
): Promise<string | undefined> {
  const configured = (explicit ?? process.env.PLAYWRIGHT_EXECUTABLE_PATH)?.trim();
  if (configured) {
    return (await isAccessibleFile(configured)) ? configured : undefined;
  }

  try {
    const bundled = playwrightCandidate?.()?.trim();
    if (bundled && (await isAccessibleFile(bundled))) {
      return bundled;
    }
  } catch {
    // Fall through to system browser candidates.
  }

  for (const candidate of systemChromiumCandidates()) {
    if (await isAccessibleFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}
