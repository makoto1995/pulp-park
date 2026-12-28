import type { ReactNode } from 'react';
import type { Source } from '../api.js';
import { openExternalUrl } from '../tauri-bridge.js';

const POST_URL_RE = /https?:\/\/[^\s<>"'`\u3000\u3002\uff0c\u3001\uff1b\uff1a\uff01\uff1f\uff09\u3011\u300b\u300d\u300f\u201d\u2019]+/gi;

function trimMatchedUrl(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (/[.,;:!?]/.test(ch)) {
      end--;
      continue;
    }
    if (ch === ')' || ch === ']') {
      const open = ch === ')' ? '(' : '[';
      const slice = raw.slice(0, end);
      const opens = slice.split(open).length - 1;
      const closes = slice.split(ch).length - 1;
      if (closes > opens) {
        end--;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

export function originRefererOf(rawUrl: unknown): string {
  const raw = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? `${parsed.origin}/` : '';
  } catch {
    return '';
  }
}

export function resolveSourceReferer(
  primaryUrl: unknown,
  sourceId?: string,
  catalog?: Source[],
): string {
  const direct = originRefererOf(primaryUrl);
  if (direct) return direct;
  if (!sourceId || !catalog?.length) return '';
  const entry = catalog.find((item) => item.source === sourceId);
  const manifest = entry?.manifest;
  if (!manifest) return '';
  return originRefererOf(manifest.homepage ?? manifest.baseUrl);
}

export function renderLinkedText(text: string, referer?: string): ReactNode {
  POST_URL_RE.lastIndex = 0;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = POST_URL_RE.exec(text)) !== null) {
    const start = match.index;
    if (start > cursor) parts.push(text.slice(cursor, start));
    const { url, trailing } = trimMatchedUrl(match[0]);
    let validHref = '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') validHref = parsed.href;
    } catch {
      validHref = '';
    }
    if (validHref) {
      const href = validHref;
      parts.push(
        <a
          key={`url-${idx++}`}
          className="editorial-post-link"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void openExternalUrl(href, referer);
          }}
        >
          {url}
        </a>,
      );
      if (trailing) parts.push(trailing);
    } else {
      parts.push(match[0]);
    }
    cursor = start + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.length > 0 ? parts : text;
}
