import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { fetchPinnedResource } from '@hentai-park/source-host';
import type { SourceCatalog } from './catalog.js';
import { contentObject, contentText } from './content-model.js';

const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 15 * 60 * 1000;
const MAX_ICON_BYTES = 512 * 1024;
const MAX_HTML_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 2500;
const MAX_CONCURRENT = 6;

interface CachedIcon {
  found: boolean;
  mime: string;
  bytes?: Buffer;
}

function detectImageMime(bytes: Uint8Array, headerMime: string): string | null {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return 'image/x-icon';
  }
  const headText = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 512)))
    .toString('utf8')
    .trimStart();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'image/svg+xml';
  }
  const normalized = headerMime.split(';')[0]!.trim().toLowerCase();
  if (
    normalized.startsWith('image/') &&
    !headText.toLowerCase().startsWith('<!doctype') &&
    !headText.toLowerCase().startsWith('<html')
  ) {
    return normalized;
  }
  return null;
}

async function readBounded(response: Response, maxBytes: number, truncate = false): Promise<Buffer | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        if (truncate) {
          const remain = maxBytes - total;
          if (remain > 0) {
            chunks.push(value.subarray(0, remain));
            total += remain;
          }
          await reader.cancel().catch(() => {});
          break;
        }
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => {});
    if (!truncate || total === 0) return null;
  }
  return Buffer.concat(chunks, total);
}

function parseIconLinksFromHtml(html: string, baseUrl: string): string[] {
  const scored: Array<{ url: string; score: number }> = [];
  const seen = new Set<string>();
  const linkRegex = /<link\b[^>]*>/gi;
  for (const match of html.matchAll(linkRegex)) {
    const tag = match[0];
    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? '').toLowerCase();
    const rawHref = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim();
    if (!rawHref || !/\bicon\b/.test(rel)) continue;
    let resolved: string;
    try {
      const parsed = new URL(rawHref, baseUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      resolved = parsed.href;
    } catch {
      continue;
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    let score = 10;
    if (rel.includes('apple-touch-icon')) score += 40;
    if (/\.svg(?:[?#]|$)/i.test(resolved)) score += 35;
    else if (/\.png(?:[?#]|$)/i.test(resolved)) score += 25;
    else if (/\.webp(?:[?#]|$)/i.test(resolved)) score += 20;
    else if (/\.ico(?:[?#]|$)/i.test(resolved)) score += 5;
    const sizesMatch = tag.match(/\bsizes\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const sizes = sizesMatch?.[1] ?? sizesMatch?.[2] ?? sizesMatch?.[3] ?? '';
    const sizeNum = Number(sizes.split('x')[0]);
    if (Number.isFinite(sizeNum) && sizeNum >= 32 && sizeNum <= 256) score += 20;
    else if (Number.isFinite(sizeNum) && sizeNum > 256) score += 10;
    scored.push({ url: resolved, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.url);
}

export function registerSourceIconRoute(
  app: FastifyInstance,
  catalog: SourceCatalog,
  options: { dataDirectory: string; signal?: (request: FastifyRequest) => AbortSignal | undefined },
) {
  const cacheDir = join(options.dataDirectory, 'cache', 'source-icons');
  const inFlight = new Map<string, Promise<CachedIcon>>();
  const negativeCache = new Map<string, number>();
  let activeFetches = 0;
  const waiters: Array<() => void> = [];

  const acquire = async () => {
    while (activeFetches >= MAX_CONCURRENT) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    activeFetches++;
  };
  const release = () => {
    activeFetches = Math.max(0, activeFetches - 1);
    waiters.shift()?.();
  };

  const cacheKeyFor = (source: string) => createHash('sha256').update(source).digest('hex');

  const readDiskCache = async (source: string): Promise<CachedIcon | null> => {
    const key = cacheKeyFor(source);
    const metaPath = join(cacheDir, `${key}.json`);
    const binPath = join(cacheDir, `${key}.bin`);
    try {
      const info = await stat(metaPath);
      if (Date.now() - info.mtimeMs > POSITIVE_TTL_MS) return null;
      const meta = JSON.parse(await readFile(metaPath, 'utf8')) as { mime?: string };
      if (!meta.mime) return null;
      const bytes = await readFile(binPath);
      if (!bytes.length) return null;
      return { found: true, mime: meta.mime, bytes };
    } catch {
      return null;
    }
  };

  const writeDiskCache = async (source: string, mime: string, bytes: Buffer) => {
    try {
      await mkdir(cacheDir, { recursive: true });
      const key = cacheKeyFor(source);
      const binTmp = join(cacheDir, `${key}.bin.tmp`);
      const metaTmp = join(cacheDir, `${key}.json.tmp`);
      await writeFile(binTmp, bytes);
      await rename(binTmp, join(cacheDir, `${key}.bin`));
      await writeFile(metaTmp, JSON.stringify({ mime, updatedAt: Date.now() }));
      await rename(metaTmp, join(cacheDir, `${key}.json`));
    } catch {
      /* Ignore transient cache write errors on Windows */
    }
  };

  const tryFetchImage = async (url: string, allowedDomains: string[]): Promise<{ mime: string; bytes: Buffer } | null> => {
    try {
      const host = new URL(url).hostname;
      const domains = allowedDomains.includes(host) ? allowedDomains : [...allowedDomains, host];
      const response = await fetchPinnedResource(url, domains, {
        timeoutMs: FETCH_TIMEOUT_MS,
        headers: { Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/x-icon,image/*;q=0.8,*/*;q=0.5' },
      });
      if (!response.ok) return null;
      const bytes = await readBounded(response, MAX_ICON_BYTES, false);
      if (!bytes || !bytes.length) return null;
      const mime = detectImageMime(bytes, response.headers.get('content-type') ?? '');
      if (!mime) return null;
      return { mime, bytes };
    } catch {
      return null;
    }
  };

  const resolveIcon = async (source: string): Promise<CachedIcon> => {
    const cached = await readDiskCache(source);
    if (cached) return cached;

    const negAt = negativeCache.get(source);
    if (negAt && Date.now() - negAt < NEGATIVE_TTL_MS) {
      return { found: false, mime: '' };
    }

    let manifest: ReturnType<SourceCatalog['manifest']>;
    try {
      manifest = catalog.manifest(source);
    } catch {
      return { found: false, mime: '' };
    }

    const primaryDomains = (manifest.domains ?? []).filter((d): d is string => typeof d === 'string' && Boolean(d.trim()));
    if (!primaryDomains.length) return { found: false, mime: '' };
    const allowedDomains = [
      ...new Set([
        ...primaryDomains,
        ...primaryDomains.map((d) => (d.startsWith('www.') ? d.slice(4) : `www.${d}`)),
        ...(manifest.media?.domains ?? []),
        ...(manifest.imageNetwork?.domains ?? []),
      ]),
    ];

    await acquire();
    try {
      const candidates: string[] = [];
      const seen = new Set<string>();
      const pushCandidate = (url: string) => {
        if (!seen.has(url)) {
          seen.add(url);
          candidates.push(url);
        }
      };

      // 1. Fast path: try direct /favicon.ico first (sub-second on most sites), then homepage <link rel="icon">.
      const primary = primaryDomains[0]!;
      const fastDirect = [
        `https://${primary}/favicon.ico`,
        ...(primary.startsWith('www.') ? [] : [`https://www.${primary}/favicon.ico`]),
      ];
      for (const directUrl of fastDirect) {
        const icon = await tryFetchImage(directUrl, allowedDomains);
        if (icon) {
          negativeCache.delete(source);
          await writeDiskCache(source, icon.mime, icon.bytes);
          return { found: true, mime: icon.mime, bytes: icon.bytes };
        }
      }

      // 2. Parse real <link rel="icon" / "apple-touch-icon"> from homepage HTML of the primary domain.
      const origin = `https://${primary}`;
      try {
        const homeRes = await fetchPinnedResource(origin + '/', allowedDomains, {
          timeoutMs: FETCH_TIMEOUT_MS,
          headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
        });
        if (homeRes.ok) {
          const htmlBytes = await readBounded(homeRes, MAX_HTML_BYTES, true);
          if (htmlBytes?.length) {
            const finalUrl = homeRes.url || origin + '/';
            for (const link of parseIconLinksFromHtml(htmlBytes.toString('utf8'), finalUrl)) {
              pushCandidate(link);
            }
          }
        }
      } catch {
        /* Fallback below */
      }
      pushCandidate(`${origin}/apple-touch-icon.png`);

      for (const candidateUrl of candidates.slice(0, 4)) {
        const icon = await tryFetchImage(candidateUrl, allowedDomains);
        if (icon) {
          negativeCache.delete(source);
          await writeDiskCache(source, icon.mime, icon.bytes);
          return { found: true, mime: icon.mime, bytes: icon.bytes };
        }
      }

      // 3. Fallback to public favicon services for sites behind anti-bot / Cloudflare challenges.
      const domainParts = primary.split('.');
      const rootDomain = domainParts.length > 2 ? domainParts.slice(-2).join('.') : undefined;
      const fallbacks: Array<{ url: string; domains: string[] }> = [
        {
          url: `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${encodeURIComponent(primary)}&size=64`,
          domains: ['t2.gstatic.com', 'gstatic.com', 'googleusercontent.com'],
        },
        {
          url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(primary)}&sz=64`,
          domains: ['www.google.com', 'google.com', 'gstatic.com', 'googleusercontent.com'],
        },
        {
          url: `https://icons.duckduckgo.com/ip3/${encodeURIComponent(primary)}.ico`,
          domains: ['icons.duckduckgo.com', 'duckduckgo.com'],
        },
        ...(rootDomain
          ? [
              {
                url: `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${encodeURIComponent(rootDomain)}&size=64`,
                domains: ['t2.gstatic.com', 'gstatic.com', 'googleusercontent.com'],
              },
            ]
          : []),
      ];
      for (const fb of fallbacks) {
        const icon = await tryFetchImage(fb.url, fb.domains);
        if (icon && icon.bytes.length > 100) {
          negativeCache.delete(source);
          await writeDiskCache(source, icon.mime, icon.bytes);
          return { found: true, mime: icon.mime, bytes: icon.bytes };
        }
      }

      negativeCache.set(source, Date.now());
      return { found: false, mime: '' };
    } finally {
      release();
    }
  };

  app.get('/api/v1/sources/:source/icon', async (request, reply) => {
    const source = contentText(contentObject(request.params).source, 100);
    let task = inFlight.get(source);
    if (!task) {
      task = resolveIcon(source).finally(() => {
        if (inFlight.get(source) === task) inFlight.delete(source);
      });
      inFlight.set(source, task);
    }
    const result = await task;
    if (!result.found || !result.bytes) {
      reply.header('Cache-Control', 'public, max-age=900');
      reply.code(404);
      return '';
    }
    reply.header('Content-Type', result.mime);
    reply.header('Cache-Control', 'public, max-age=604800, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(result.bytes);
  });
}
