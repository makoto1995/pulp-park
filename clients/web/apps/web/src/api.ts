// 封装实例请求、会话与错误文案。受控浏览器的操作保持局部更新，避免重置当前结果。
import { uuid } from './uuid.js';
import { t } from './i18n.js';
import { sharedStateStore, type DownloadIdentity } from './native.js';
import { workIdentityKey } from '@hentai-park/domain-model';
import type {
  CapabilitySnapshot,
  DownloadTaskStatus,
  MediaKind,
  ReadState,
  DomainEvent as ModelDomainEvent,
  EventType,
  WorkTag,
} from '@hentai-park/domain-model';
import type { CapabilitySet } from '@hentai-park/source-contract';

type Row = Record<string, unknown>;

export const API_BASE = (
  ((import.meta as ImportMeta & { env?: Record<string, string> }).env?.VITE_API_BASE_URL) ?? ''
).replace(/\/$/, '');

export type DiscoveryShelf = {
  key: string;
  source: string;
  sourceName?: string;
  category?: string;
  title: string;
  feedKey?: string;
  sectionIndex?: number;
  layout?: string;
  hasNext?: boolean;
  itemCount?: number;
  previewTruncated?: boolean;
  items: ApiWork[];
};
export type PageInfo = { limit: number; nextCursor: string | null };
export type ApiEnvelope<T> = { items: T[]; page: PageInfo; requestId: string; [key: string]: unknown };
export type ApiErrorShape = {
  code?: string;
  messageKey?: string;
  retryable?: boolean;
  requestId?: string;
  operation?: string;
  causeCategory?: string;
  details?: unknown;
};
export class ApiError extends Error {
  code?: string;
  messageKey?: string;
  retryable = false;
  requestId?: string;
  operation?: string;
  causeCategory?: string;
  details?: unknown;
  status: number;
  constructor(message: string, status: number, shape?: ApiErrorShape) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (shape) {
      const { message: _ignoredMessage, ...rest } = shape as ApiErrorShape & { message?: unknown };
      Object.assign(this, rest);
    }
  }
}

export type Session = {
  sessionId: string;
  mode: 'local' | 'server';
  authenticated: boolean;
  locked?: boolean;
  hasPin?: boolean;
  hasInstanceCredential?: boolean;
  csrfToken?: string;
  requestId?: string;
};

export type SourceAccountSummary = {
  loggedIn: boolean;
  name?: string | null;
  configured?: boolean;
};

export type RemoteFavoriteFolder = {
  id: string;
  name: string;
  count?: number;
};

export type RemoteFavoritesImportPageResult = {
  fetched: number;
  added: number;
  existing: number;
  categoryId?: string | null;
  categoryName?: string | null;
  nextCursor?: string | null;
  hasNext: boolean;
  requestId?: string;
};

export type Source = {
  homeScope?: string;
  source: string;
  enabled: boolean;
  installed?: boolean;
  official?: boolean;
  custom?: boolean;
  availableVersion?: string;
  manifest?: Record<string, unknown>;
  account?: SourceAccountSummary;
  updatedAt?: string;
  defaultOrder?: number;
  status?: string;
  error?: string;
};

export type VoiceNodeType = 'directory' | 'audio' | 'video' | 'subtitle' | 'image' | 'script' | 'other';
export type MediaTokenRequest = { source: string; resourceKey: string; authorizationId: string; directUrl?: string };

export type ComicReaderMode = 'vertical' | 'leftToRight' | 'rightToLeft';
export type WorkReaderMode = { mode: ComicReaderMode | null; version: number };
export type ApiWork = {
  source: string;
  workId: string;
  blocked?: boolean;
  previewOnly?: boolean;
  title: string;
  presentation?: 'post' | 'work';
  sourceUrl: string;
  mediaKind: MediaKind;
  version: number;
  updatedAt: string;
  contentUpdatedAt?: string | null;
  category: string;
  tags?: WorkTag[];
  tagSearchMaxTerms?: number;
  tagSearchMaxLength?: number;
  cover?: string | null;
  coverAuthorization?: MediaTokenRequest;
  summary?: string | null;
  unreadCount?: number | null;
  downloaded?: boolean;
  coverAspect?: number;
  coverBlurred?: boolean;
  subtitle?: string;
  duration?: string | number;
  uploaded?: string;
  pages?: number;
  likes?: number;
  views?: number;
  rating?: number;
  badge?: string;
  language?: string;
  editions?: string[];
  voiceMediaForm?: string;
  voiceLanguageStatus?: string;
  workCode?: string;
  actors?: string[];
  authors?: Array<string | { name?: string; label?: string }>;
  capabilities: CapabilitySnapshot & CapabilitySet;
  voiceRoot?: { id: string; name: string; type: VoiceNodeType };
  voiceSubtitles?: Record<string, string[]>;
  requestId?: string;
};

export type ApiChapter = {
  source: string;
  workId: string;
  chapterId: string;
  title: string;
  nodeType?: VoiceNodeType;
  readState: ReadState;
  pageProgress: number | null;
  videoPosition: number | null;
  duration: number | null;
  version: number;
  mediaAuthorization?: MediaTokenRequest | null;
};

export type ImageTransform = { type: 'unscramble-strips'; segments: number };
export type WebPlayer = {
  playerId: string;
  frameUrl: string;
  audioUrl: string;
  controlUrl: string;
  statusUrl: string;
  expiresAt: number;
  windowMode?: 'native' | 'remote';
  url?: string;
};
export type WebPlayerStatus = {
  paused: boolean;
  position: number;
  duration: number | null;
  rate: number;
  muted: boolean;
  hasAudio: boolean;
  state: 'ready' | 'loading' | 'verification_required' | 'failed' | 'closed';
  viewport: { width: number; height: number };
  windowMode?: 'native' | 'remote';
  url?: string;
  title?: string;
};
export type WebPlayerControl = {
  action: 'play' | 'pause' | 'seek' | 'rate' | 'click' | 'move' | 'key' | 'close' | 'focus';
  position?: number;
  rate?: number;
  x?: number;
  y?: number;
  key?: string;
};
export type ArticleBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaAuthorization: MediaTokenRequest }
  | { type: 'video'; id: string; previewAuthorization?: MediaTokenRequest };
export type AlbumMedia = {
  hiddenByPreferences?: boolean;
  id: string;
  type: 'image' | 'video';
  order?: number;
  previewOnly: boolean;
  blurred: boolean;
  mediaAuthorization: MediaTokenRequest;
  previewAuthorization?: MediaTokenRequest;
};
export type AlbumItem = {
  blocked?: boolean;
  id: string;
  source: string;
  title: string;
  text: string;
  date: string;
  presentation: 'post' | 'work';
  locked: boolean;
  coverBlurred: boolean;
  media: AlbumMedia[];
};
export type MediaChoiceItem = {
  id: string;
  label: string;
  quality?: number;
  format?: string;
  preferred?: boolean;
  mirrors: number;
  mediaAuthorization: MediaTokenRequest;
  mirrorAuthorizations?: MediaTokenRequest[];
};
export type LocalPage = { index: number; url: string; transform?: ImageTransform; aspect?: number };
export type OfflineContent = {
  source: string;
  workId: string;
  chapterId: string;
  title?: string;
  workTitle?: string;
  sourceUrl?: string;
  originSource?: string;
  originWorkId?: string;
  originPresentation?: 'work' | 'post';
  mediaKind: MediaKind;
  content?: string;
  textOffset?: number;
  pageProgress?: number;
  videoPosition?: number;
  version?: number;
  totalCount?: number;
  incomplete?: boolean;
  previewOnly?: boolean;
  blocks?: Array<{ type: 'text'; text: string } | { type: 'image'; url: string } | { type: 'video'; url: string }>;
  pages: LocalPage[];
  mediaUrl?: string;
  volumes?: Array<{ volume: number; url: string }>;
  paragraphs?: string[];
  files: Array<{ id: number; url: string; kind: string }>;
};

export type ReaderPayload = ApiChapter & {
  offlineCandidate?: boolean;
  offlineContent?: OfflineContent;
  offlineFallback?: boolean;
  workTitle: string;
  category: string;
  format?: string;
  mediaChoices?: MediaChoiceItem[];
  offlineTaskId?: string;
  partialOfflineTaskId?: string;
  liveChatAvailable?: boolean;
  webPlayer?: WebPlayer;
  blocks?: ArticleBlock[];
  tagLinks?: Array<{ name: string; url: string }>;
  pages?: Array<{
    mediaAuthorization: MediaTokenRequest;
    index: number;
    alt?: string;
    width?: number;
    height?: number;
    transform?: ImageTransform;
  }>;
  mediaKind: MediaKind;
  content?: string;
  paragraphs?: string[];
  textOffset?: number;
  textLength?: number;
  language?: string;
  subtitles?: Array<{ mediaAuthorization: MediaTokenRequest; label: string; language?: string }>;
};
export type DownloadTask = {
  damaged?: boolean;
  coverAuthorization?: MediaTokenRequest;
  downloadLabel?: string | null;
  tags?: string[];
  authors?: string[];
  ehGid?: string | null;
  ehToken?: string | null;
  ehEnriched?: boolean;
  externalFormat?: string | null;
  lastReadAt?: string | null;
  chapterSort?: number | null;
  recording?: { durationSeconds: number; stopRequested: boolean };
  mediaKind?: string;
  taskId: string;
  source: string;
  workId: string;
  chapterId: string;
  variant: string;
  workTitle: string;
  chapterTitle: string;
  speed: number | null;
  createdAt: string;
  uploadedAt?: string | null;
  status: DownloadTaskStatus;
  completedCount: number;
  totalCount: number;
  bytes: number;
  failureCode: string | null;
  recoverable: boolean;
  updatedAt: string;
  version: number;
  requestId?: string;
};
export type DownloadLabelEntry = {
  name: string;
  count: number;
  isDefault: boolean;
};

export type DownloadLabelsSummary = {
  labels: DownloadLabelEntry[];
  defaultLabel: string;
  uncategorizedCount: number;
  totalCount: number;
};

export type NovelPreviewChapter = {
  index: number;
  title: string;
  chars: number;
};

export type NovelPreview = {
  format: 'txt' | 'epub' | string;
  encoding: string;
  title: string;
  authors: string[];
  hasCover: boolean;
  chapterCount: number;
  totalChars: number;
  sampleChapters: NovelPreviewChapter[];
};

export type NovelImportResult = {
  source: string;
  workId: string;
  title: string;
  authors: string[];
  format: string;
  encoding: string;
  chapterCount: number;
  firstChapterId: string;
  totalChars: number;
  hasCover: boolean;
  favorite: boolean;
  downloadLabel?: string | null;
};

export type ScannedExternalWork = {
  path: string;
  detectedFormat: 'ehviewer' | 'tachiyomi' | string;
  title: string;
  sourceName: string;
  suggestedLabel?: string | null;
  gid?: string | null;
  authors: string[];
  tags: string[];
  chapterCount: number;
  pageCount: number;
  bytes: number;
  hasCover: boolean;
  alreadyImported: boolean;
};

export type ScanDirectoryResult = {
  rootPath: string;
  detectedDbLabels: number;
  items: ScannedExternalWork[];
};

export type ImportedExternalItem = {
  source: string;
  workId: string;
  title: string;
  detectedFormat: string;
  chapterCount: number;
  pageCount: number;
  downloadLabel?: string | null;
  alreadyExisted: boolean;
};

export type DirectoryImportResult = {
  imported: number;
  skipped: number;
  failed: number;
  createdLabels: string[];
  items: ImportedExternalItem[];
  errors: string[];
};

export type Subscription = {
  subscriptionId: string;
  source: string;
  dimension: string;
  target: string;
  label?: string | null;
  enabled: boolean;
  notify: boolean;
  baseline: string | null;
  lastSuccess: string | null;
  nextDue: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  intervalMs: number | null;
  failures: number;
  version: number;
  updatedAt: string;
};
export type AppUpdateAsset = {
  name: string;
  size: number;
  downloadUrl: string;
  sha256Url?: string | null;
};

export type AppUpdateInfo = {
  repo: string;
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  title: string;
  status: 'up_to_date' | 'update_available' | 'rollback';
  hasUpdate: boolean;
  isRollback: boolean;
  publishedAt?: string | null;
  releaseUrl: string;
  asset?: AppUpdateAsset | null;
  notes: string;
  platform: string;
  arch: string;
  checkedAt: string;
};

export type LibraryEntry = {
  source: string;
  workId: string;
  favorite: boolean;
  favoritedAt?: string | null;
  categoryIds: string[];
  version: number;
  updatedAt: string;
};
export type LibraryUpdateItem = {
  source: string;
  workId: string;
  workTitle: string;
  chapterId: string;
  chapterTitle: string;
  sort: number;
  readState: ReadState;
  version: number;
  mediaKind: MediaKind;
  category: string;
  updatedAt: string;
  coverAuthorization?: MediaTokenRequest;
  tags?: unknown;
  authors?: string[];
  blocked?: boolean;
  blockedReason?: string;
};
export type DomainEvent = Omit<Partial<ModelDomainEvent<Record<string, unknown>>>, 'eventType'> & {
  eventType: EventType | 'sync.required' | 'download.telemetry';
};
export type HistoryEntry = {
  nodeType?: VoiceNodeType | null;
  source: string;
  workId: string;
  workTitle?: string | null;
  mediaKind?: MediaKind | null;
  category?: string | null;
  coverAuthorization?: MediaTokenRequest;
  chapterId?: string | null;
  chapterTitle?: string | null;
  page?: number | null;
  pageCount?: number | null;
  position?: number | null;
  duration?: number | null;
  readState?: ReadState | null;
  updatedAt?: string;
};
export function historyScopeKey(entry: Pick<HistoryEntry, 'source' | 'workId' | 'chapterId'>): string {
  return JSON.stringify([entry.source, entry.workId, entry.chapterId ?? null]);
}

export type RankingItem = {
  source: string;
  rank: number;
  title: string;
  kind: 'work' | 'actress' | 'seller';
  workId?: string;
  url?: string;
  keyword?: string;
  subtitle?: string;
  metricText?: string;
  coverAuthorization?: MediaTokenRequest;
};
export type ReverseMatch = {
  source: string;
  title: string;
  keyword?: string;
  url?: string;
  description?: string;
  similarity?: number;
  uncertain?: boolean;
  details?: Record<string, unknown>;
  episode?: string | number;
  from?: number;
  to?: number;
  images?: Array<{ label?: string; similarity?: number; mediaAuthorization: MediaTokenRequest }>;
};
export type DiagnosticLogEntry = {
  at: string;
  level: string;
  event: string;
  source?: string;
  code?: string;
  status?: number;
  durationMs?: number;
  requestId?: string;
  count?: number;
  operation?: string;
};

function requestKey() {
  return uuid();
}
let csrfToken = '';
let currentSessionId = '';
const logoutKey = 'hp:session-logout';
const sessionChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new BroadcastChannel(logoutKey) : undefined;
function clearSession() {
  csrfToken = '';
  currentSessionId = '';
  window.dispatchEvent(new Event('hp:unauthorized'));
}
if (sessionChannel) sessionChannel.onmessage = event => {if (event.data === 'logout') clearSession();};
else if (typeof window !== 'undefined') window.addEventListener('storage',event => {
  if (event.key === logoutKey) clearSession();
});
let documentActive = true;
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    documentActive = false;
  });
  window.addEventListener('pageshow', () => {
    const resumed = !documentActive;
    documentActive = true;
    if (resumed) window.dispatchEvent(new Event('hp:resume-read'));
  });
}

export function getCsrfToken(): string {
  if (typeof document !== 'undefined') {
    const cookie = document.cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('hp_csrf='));
    if (cookie) csrfToken = cookie.slice('hp_csrf='.length);
  }
  return csrfToken;
}

export function requestErrorMessage(code?: string, details?: unknown) {
  const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : undefined;
  if (code === 'FIREWALL_BLOCKED' || (code === 'BLOCKED' && reason === 'FIREWALL_BLOCKED')) {
    return t('当前网络或 IP 已被站点拦截，请更换代理节点或稍后重试。');
  }
  switch (code) {
    case 'NETWORK':
      return t('连接失败，请稍后重试。');
    case 'HTTP':
      return t('服务器返回了错误响应。');
    case 'PARSE':
      return t('无法解析服务器响应。');
    case 'INTERNAL_ERROR':
      return t('服务器内部错误。');
    case 'BROWSER_UNAVAILABLE':
      return t('未找到可用的 Chrome、Edge 或 Chromium 浏览器，请安装浏览器或在 .env 中设置 PLAYWRIGHT_EXECUTABLE_PATH。');
    case 'TIMEOUT':
      return t('请求超时，请重试。');
    case 'CANCELLED':
      return t('请求已取消。');
    case 'APP_LOCKED':
      return t('实例已锁定，请输入应用锁 PIN 解锁。');
    case 'INVALID_PIN':
      return t('PIN 不正确，请重试。');
    case 'AUTH':
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return t('请登录后重试。');
    case 'VERIFICATION_REQUIRED':
    case 'CLOUDFLARE':
      return t('请完成站点验证后重试。');
    case 'VERIFICATION_EXPIRED':
      return t('验证请求已过期，请重新加载内容。');
    case 'BLOCKED':
    case 'FORBIDDEN':
    case 'PERMISSION_DENIED':
      return t('当前没有访问此内容的权限。');
    case 'NOT_FOUND':
      return t('内容不存在或已被移除。');
    case 'RATE_LIMITED':
      return t('请求过于频繁，请稍后重试。');
    case 'TAVERN_RESOURCE_IN_USE':
      return t('请先删除使用此资源的会话');
    case 'CONFLICT':
    case 'VERSION_CONFLICT':
      return t('内容已发生变化，请刷新后重试。');
    case 'UNSUPPORTED':
    case 'INCOMPATIBLE':
      return t('此站点暂不支持该操作。');
    case 'MEDIA_SOURCE_BLOCKED':
      return t('图片或媒体来源地址未通过安全校验，请检查站点或网络设置。');
    case 'VALIDATION':
    case 'VALIDATION_ERROR':
    case 'BACKUP_DECRYPT_FAILED':
      return t('无法解密备份，请检查密码、实例密钥或文件是否完整。');
    case 'BAD_REQUEST':
      return t('提交的内容无效，请检查后重试。');
    case 'CONFIRM_REQUIRED':
      return t('请确认此操作后继续。');
    default:
      return t('请求失败，请稍后重试。');
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!documentActive && !init.keepalive) throw new DOMException('The document is inactive', 'AbortError');
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  headers.set('x-request-id', uuid());
  if (init.body && !(init.body instanceof FormData) && !(init.body instanceof Blob) && !(init.body instanceof ArrayBuffer) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const csrf = getCsrfToken();
  if (init.method && init.method !== 'GET' && csrf) headers.set('x-csrf-token', csrf);
  const search = path === '/api/v1/search';
  const response = await fetch(API_BASE + path, { ...init, headers, credentials: 'include' }).catch((error: unknown) => {
    // 只在 fetch 本身失败时判断为传输故障，避免把渲染或解析异常误归为网络问题。
    if (!search || init.signal?.aborted || !(error instanceof TypeError)) throw error;
    throw new ApiError(requestErrorMessage('NETWORK'), 0, { code: 'NETWORK' });
  });
  // 备份文件保持二进制，非成功响应继续使用统一的错误与会话处理。
  if (response.ok && path === '/api/v1/backup/export-file') return (await response.blob()) as T;
  const body = (await response.json().catch((error: unknown) => {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return null;
  })) as T | { error?: ApiErrorShape } | null;
  const responseRequestId = response.headers.get('x-request-id') ?? undefined;
  if (!response.ok) {
    const shape = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
    if (response.status === 423 || shape?.code === 'APP_LOCKED') {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hp:app-locked'));
    } else if (response.status === 401 && shape?.causeCategory !== 'source' && typeof window !== 'undefined') {
      if (path.endsWith('/session/app-lock-pin')) {
        window.dispatchEvent(new Event('hp:retry-read'));
      } else if (!path.endsWith('/session/login') && !path.endsWith('/session/unlock')) {
        window.dispatchEvent(new Event('hp:unauthorized'));
      }
    }
    // 反向代理可能只返回 HTML。保留 HTTP 状态，站点自己提供的错误码优先。
    const code = shape?.code ?? (search ? ([408, 504].includes(response.status) ? 'TIMEOUT' : 'HTTP') : undefined);
    throw new ApiError(requestErrorMessage(code, shape?.details), response.status, {
      ...shape,
      code,
      ...(search && !shape?.code ? { details: { status: response.status } } : {}),
      requestId: shape?.requestId ?? responseRequestId,
    });
  }
  if (search && (!body || typeof body !== 'object' || !('items' in body) || !Array.isArray(body.items))) {
    throw new ApiError(requestErrorMessage('PARSE'), response.status, { code: 'PARSE' });
  }
  if (body && typeof body === 'object' && 'csrfToken' in body) csrfToken = String(body.csrfToken ?? '');
  if (body && typeof body === 'object' && 'sessionId' in body && 'authenticated' in body && body.authenticated === true) {
    const next = String(body.sessionId);
    if (currentSessionId && currentSessionId !== next) window.dispatchEvent(new Event('hp:session-rotated'));
    currentSessionId = next;
  }
  if (path.endsWith('/session/logout')) {
    if (sessionChannel) sessionChannel.postMessage('logout');
    else {
      try {localStorage.setItem(logoutKey,uuid());} catch { /* 已禁用跨标签存储。 */ }
    }
    clearSession();
  }
  // 验证弹窗的启动、操作、关闭和完成均由发起页局部处理。网页登录成功仍需通知账号界面。
  const verificationAction = path.endsWith('/verify-browser') ||
    (path.startsWith('/api/v1/source-logins/') && (!path.endsWith('/complete') ||
      (body && typeof body === 'object' && 'verification' in body && body.verification === 'completed')));
  if (
    response.ok &&
    !verificationAction &&
    !path.startsWith('/api/v1/web-player/') &&
    init.method &&
    init.method !== 'GET' &&
    ![
      '/search',
      '/search/resolve',
      '/reverse-search',
      '/media/tokens',
      '/backup/export',
      '/backup/import/preview',
      '/filter-options',
      '/session/activity',
      '/session/unlock',
      '/session/lock',
      '/downloads/batch-delete',
    ].some((suffix) => path.endsWith(suffix)) &&
    typeof window !== 'undefined'
  ) {
    let keys: string[] | undefined;
    if (path === '/api/v1/settings' && typeof init.body === 'string') {
      try {
        const parsed = JSON.parse(init.body) as { settings?: unknown };
        if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
          keys = Object.keys(parsed.settings);
        }
      } catch {
        /* Accepted by server. */
      }
    }
    const eventTypes =
      init.method === 'PATCH' && path.startsWith('/api/v1/history/')
        ? ['chapter.progressed']
        : undefined;
    window.dispatchEvent(new CustomEvent('hp:committed', { detail: { path, keys, eventTypes } }));
  }
  return body as T;
}

const sharedGets = new Map<string, Promise<unknown>>();
function sharedGet<T>(path: string): Promise<T> {
  const existing = sharedGets.get(path);
  if (existing) return existing as Promise<T>;
  const pending = request<T>(path).finally(() => sharedGets.delete(path));
  sharedGets.set(path, pending);
  return pending;
}
function query(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && (value !== '' || key === 'categories')) q.set(key, String(value));
  }
  const text = q.toString();
  return text ? '?' + text : '';
}
export function webPlayerUrl(raw: string, resource: 'status' | 'control' | 'frames' | 'audio') {
  const url = new URL(raw, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    !new RegExp('^/api/v1/web-player/[^/]+/' + resource + '$').test(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(t('网页播放器资源地址无效。'));
  }
  return url.pathname;
}
const enc = encodeURIComponent;

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

async function loadReader(
  source: string, workId: string, chapterId: string, signal: AbortSignal | undefined, showBlocked: boolean, preferOffline: boolean,
): Promise<ReaderPayload> {
  const path = '/api/v1/reader/' + [source, workId, chapterId].map(enc).join('/');
  const load = (prefer: boolean) => request<ReaderPayload>(
    path + query({ showBlocked: showBlocked ? 'true' : undefined, preferOffline: prefer ? 'true' : undefined }), { signal },
  );
  const candidate = await load(preferOffline);
  if (!candidate.offlineCandidate || !candidate.offlineTaskId) return candidate;
  try {
    const local = await request<OfflineContent>('/api/v1/offline/' + enc(candidate.offlineTaskId), { signal });
    signal?.throwIfAborted();
    if (local.incomplete || local.previewOnly) return load(false);
    const valid = local.mediaKind === 'novel' ? local.paragraphs?.length
      : local.mediaKind === 'article' ? local.blocks?.length
      : local.mediaKind === 'comic' ? local.pages?.length : local.mediaUrl;
    if (valid && local.source === source && local.workId === workId && local.chapterId === chapterId) {
      return {
        ...candidate, offlineContent: local, mediaKind: local.mediaKind,
        version: local.version ?? candidate.version, paragraphs: local.paragraphs,
        pageProgress: local.pageProgress ?? candidate.pageProgress,
        textLength: local.paragraphs?.join('\n').length, textOffset: local.textOffset ?? candidate.textOffset,
      };
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ApiError && [401, 403, 423].includes(error.status)) throw error;
  }
  return { ...await load(false), offlineFallback: true };
}

export const api = {
  activity: () => request('/api/v1/session/activity', { method: 'POST' }),
  session: {
    get: () => request<Session>('/api/v1/session'),
    login: (token = '') =>
      request<Session>('/api/v1/session/login', {
        method: 'POST',
        body: JSON.stringify({ token, requestKey: requestKey() }),
      }),
    logout: () =>
      request<Session>('/api/v1/session/logout', {
        method: 'POST',
        body: JSON.stringify({ requestKey: requestKey() }),
      }),
    unlock: (pin: string) =>
      request<Session>('/api/v1/session/unlock', {
        method: 'POST',
        body: JSON.stringify({ pin, requestKey: requestKey() }),
      }),
    lock: () =>
      request<Session>('/api/v1/session/lock', {
        method: 'POST',
        body: JSON.stringify({ requestKey: requestKey() }),
      }),
    setAppLockPin: (pin: string | null, currentPin?: string) =>
      request<{ configured: boolean }>('/api/v1/session/app-lock-pin', {
        method: 'POST',
        body: JSON.stringify({ pin, currentPin, requestKey: requestKey() }),
      }),
  },
  discovery: (
    params: { limit?: number; cursor?: string; source?: string; category?: string; categories?: string; refresh?: boolean } = {},
    signal?: AbortSignal,
  ) =>
    request<ApiEnvelope<ApiWork> & { shelves: DiscoveryShelf[]; sources: Array<{source: string; status: string}> }>(
      '/api/v1/discovery' + query({ ...params, refresh: params.refresh ? 'true' : undefined }),
      { signal },
    ),
  sources: (params: { limit?: number; cursor?: string; summary?: 'minimal' } = {}) =>
    sharedGet<ApiEnvelope<Source>>('/api/v1/sources' + query(params)),
  source: (source: string, signal?: AbortSignal) => request<Source>('/api/v1/sources/' + enc(source), { signal }),
  sourceCheckUpdate: (source: string, signal?: AbortSignal) =>
    request<Source>('/api/v1/sources/' + enc(source) + '?checkUpdate=1', { signal }),
  uninstallSource: (source: string) =>
    request<{ removed: boolean }>('/api/v1/sources/' + enc(source), {
      method: 'DELETE',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  sourceFilterOptions: (source: string, body: Record<string, unknown>, signal?: AbortSignal) =>
    request<{ items: Array<{ value: string | number | boolean; label: string; color?: string }> }>(
      '/api/v1/sources/' + enc(source) + '/filter-options',
      { method: 'POST', body: JSON.stringify(body), signal },
    ),
  sourceAction: (
    source: string,
    action: 'enable' | 'update' | 'login' | 'verify',
    body: Record<string, unknown> = {},
  ) =>
    request<Record<string, unknown>>('/api/v1/sources/' + enc(source) + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
    }),
  suggestions: (keyword: string, source?: string, signal?: AbortSignal) =>
    request<{ items: Array<{ keyword: string; label: string; subtitle?: string }> }>(
      source
        ? '/api/v1/sources/' + enc(source) + '/suggestions' + query({ keyword })
        : '/api/v1/suggestions' + query({ keyword }),
      { signal },
    ),
  resolveSearch: (input: string, source?: string, signal?: AbortSignal) =>
    request<{ items: Array<{ source: string; type: string; workId?: string; href?: string; url?: string }> }>(
      '/api/v1/search/resolve',
      { method: 'POST', body: JSON.stringify({ input, ...(source ? { source } : {}) }), signal },
    ),
  search: (
    body: {
      query: string;
      keywords?: string[];
      sources?: string[];
      mediaKind?: string;
      category?: string;
      scope?: string;
      source?: string;
      filters?: WorkTag['filters'];
      cursor?: string;
      limit?: number;
      requestGeneration?: number;
    },
    signal?: AbortSignal,
  ) =>
    request<ApiEnvelope<ApiWork>>('/api/v1/search', {
      method: 'POST',
      body: JSON.stringify({ ...body, requestGeneration: body.requestGeneration ?? 0 }),
      signal,
    }),
  reverseSearch: (
    body: { source: string; contentBase64: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' } | { cursor: string },
    signal?: AbortSignal,
  ) => request<ApiEnvelope<ReverseMatch>>('/api/v1/reverse-search', { method: 'POST', body: JSON.stringify(body), signal }),
  works: (
    params: {
      source?: string;
      category?: string;
      order?: string;
      feed?: string;
      link?: string;
      filters?: string;
      cursor?: string;
      limit?: number;
    } = {},
    signal?: AbortSignal,
  ) =>
    request<ApiEnvelope<ApiWork> & { sections?: Array<{ key: string; title: string; items: ApiWork[] }> }>(
      '/api/v1/works' + query(params),
      { signal },
    ),
  rankings: (
    params: { source: string; board: string; options?: string; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ) => request<ApiEnvelope<RankingItem>>('/api/v1/rankings' + query(params), { signal }),
  rankingOptions: (source: string, board: string, signal?: AbortSignal) =>
    request<{
      items: Array<{
        key: string;
        label: string;
        default?: string | number;
        values: Array<{ value: string | number | boolean; label: string }>;
      }>;
    }>('/api/v1/sources/' + enc(source) + '/rankings/' + enc(board) + '/options', { signal }),
  work: (source: string, workId: string, signal?: AbortSignal) =>
    request<ApiWork>('/api/v1/works/' + enc(source) + '/' + enc(workId), { signal }),
  readerMode: (source: string, workId: string, signal?: AbortSignal) =>
    request<WorkReaderMode>('/api/v1/works/' + enc(source) + '/' + enc(workId) + '/reader-mode', { signal }),
  setReaderMode: (source: string, workId: string, mode: ComicReaderMode | null, version: number) =>
    request<WorkReaderMode>('/api/v1/works/' + enc(source) + '/' + enc(workId) + '/reader-mode', {
      method: 'PUT', body: JSON.stringify({ mode, version, requestKey: requestKey() }),
    }),
  chapters: (
    source: string,
    workId: string,
    params: { directoryId?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    request<ApiEnvelope<ApiChapter>>(
      '/api/v1/works/' + enc(source) + '/' + enc(workId) + '/chapters' + query(params),
      { signal },
    ),
  album: (source: string, scope: string, cursor?: string, signal?: AbortSignal) =>
    request<ApiEnvelope<AlbumItem>>('/api/v1/albums/' + enc(source) + query({ scope, cursor }), { signal }),
  articleMedia: (source: string, workId: string, mediaId: string, signal?: AbortSignal, showBlocked = false) =>
    request<ReaderPayload>(
      '/api/v1/articles/' + [source, workId, 'media', mediaId].map(enc).join('/') + (showBlocked ? '?showBlocked=true' : ''),
      { signal },
    ),
  reader: (source: string, workId: string, chapterId: string, signal?: AbortSignal, showBlocked = false, preferOffline = true) =>
    loadReader(source, workId, chapterId, signal, showBlocked, preferOffline),
  library: (params: { cursor?: string; limit?: number } = {}) =>
    request<ApiEnvelope<LibraryEntry>>('/api/v1/library' + query(params)),
  similarFavorite: (source: string, workId: string, signal?: AbortSignal) =>
    request<{ match: Pick<ApiWork, 'source' | 'workId' | 'title' | 'category' | 'presentation'> | null }>(
      '/api/v1/library/similar-favorite' + query({ source, workId }), { signal },
    ),
  libraryUpdates: (params: { cursor?: string; limit?: number; includeBlocked?: number } = {}, signal?: AbortSignal) =>
    request<ApiEnvelope<LibraryUpdateItem> & { blockedCount?: number }>('/api/v1/library/updates' + query(params), { signal }),
  setLibrary: async (body: { source: string; workId: string; favorite?: boolean; categoryIds?: string[]; version?: number }) => {
    const saved = await request<LibraryEntry>('/api/v1/library', {
      method: 'POST',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
    });
    const key = workIdentityKey({ source: saved.source, id: saved.workId });
    const current = sharedStateStore.getSnapshot().collections[key];
    if (!current || current.version <= saved.version) {
      sharedStateStore.setState(state => ({ ...state, collections: { ...state.collections, [key]: saved } }), false);
    }
    return saved;
  },
  migrateLibrary: (body: {
    fromSource: string;
    fromWorkId: string;
    toSource: string;
    toWorkId: string;
    categories: boolean;
    progress: boolean;
    removeOld: boolean;
  }) =>
    request<{ matched: number; unmatched: number; removed: boolean; categories: string[] }>('/api/v1/library/migrate', {
      method: 'POST',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
    }),
  storage: () =>
    request<{ databaseBytes: number; downloadBytes: number; backupBytes: number; backupCount: number }>(
      '/api/v1/maintenance/storage',
    ),
  deleteReadDownloads: () =>
    request<{ count: number }>('/api/v1/maintenance/delete-read-downloads', {
      method: 'POST',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  clearSiteCookies: (source: string) =>
    request<{ source: string; status: string }>('/api/v1/sources/' + enc(source) + '/cookies', {
      method: 'DELETE',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  history: (
    params: {
      cursor?: string;
      limit?: number;
      source?: string;
      workId?: string;
      resume?: boolean;
      categories?: string;
      category?: string;
      uniqueWorks?: boolean;
    } = {},
  ) =>
    request<ApiEnvelope<HistoryEntry>>(
      '/api/v1/history' +
        query({
          ...params,
          resume: params.resume ? 'true' : undefined,
          uniqueWorks: params.uniqueWorks ? 'true' : undefined,
        }),
    ),
  deleteHistoryEntries: (scopeKeys: string[]) =>
    request<{ deleted: boolean }>('/api/v1/history', {
      method: 'DELETE',
      body: JSON.stringify({ scopeKeys, requestKey: requestKey() }),
    }),
  clearHistoryScope: (source?: string, categories?: string) =>
    request<{ deleted: boolean }>('/api/v1/history', {
      method: 'DELETE',
      body: JSON.stringify({
        ...(source === undefined && categories === undefined ? { all: true } :
          { scope: { source, categories: categories === undefined ? undefined : categories.split(',').filter(Boolean) } }),
        requestKey: requestKey(),
      }),
    }),
  saveHistory: (
    source: string,
    workId: string,
    chapterId: string,
    body: {
      page?: number;
      pageCount?: number;
      position?: number;
      duration?: number;
      authorEpoch?:string;
      textOffset?: number;
      textLength?: number;
      version?: number;
    },
  ) =>
    request<(HistoryEntry & { saved: true; version: number }) | { saved: false }>(
      '/api/v1/history/' + enc(source) + '/' + enc(workId) + '/' + enc(chapterId),
      { method: 'PATCH', body: JSON.stringify({ ...body, requestKey: requestKey() }), keepalive: true },
    ),
  downloads: (params: { cursor?: string; limit?: number } = {}) =>
    request<ApiEnvelope<DownloadTask>>('/api/v1/downloads' + query(params)),
  downloadLines: (
    input: Pick<DownloadIdentity, 'source' | 'workId' | 'chapterId'>,
    signal?: AbortSignal,
  ) =>
    request<{ items: { key: string; label: string; format?: string; quality?: number }[] }>(
      '/api/v1/downloads/lines' + query(input),
      { signal },
    ),
  createDownload: (input: DownloadIdentity & {
    chapterTitle?: string;
    mediaKind?: string;
    lineKey?: string;
    node?: Record<string, unknown> | string;
    downloadScope?: Record<string, unknown>;
  }) =>
    request<DownloadTask>('/api/v1/downloads', {
      method: 'POST',
      body: JSON.stringify({ ...input, requestKey: requestKey() }),
    }),
  downloadAction: (id: string, action: 'pause' | 'resume' | 'retry' | 'cancel') =>
    request<DownloadTask>('/api/v1/downloads/' + enc(id) + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  removeDamagedDownload: (id: string, version: number) =>
    request<{taskId: string}>('/api/v1/downloads/' + enc(id) + '/damaged-record', {
      method: 'DELETE',
      body: JSON.stringify({version, requestKey: requestKey()}),
    }),
  deleteDownload: (id: string) =>
    request<Record<string, unknown>>('/api/v1/downloads/' + enc(id), {
      method: 'DELETE',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  batchDeleteDownloads: (taskIds: string[], emitEvent = false) =>
    request<{ deletedIds: string[]; failedIds: string[] }>('/api/v1/downloads/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ taskIds, emitEvent, requestKey: requestKey() }),
    }),
  downloadExportUrl: (taskId: string, format: 'cbz' | 'pdf' | 'raw') =>
    API_BASE + '/api/v1/downloads/' + enc(taskId) + '/export?format=' + enc(format),
  workExportUrl: (source: string, workId: string, format: 'cbz' | 'pdf') =>
    API_BASE + '/api/v1/works/' + enc(source) + '/' + enc(workId) + '/export?format=' + enc(format),
  importCbzFile: async (file: File, downloadLabel?: string) => {
    const buffer = await file.arrayBuffer();
    const headers: Record<string, string> = {
      'Content-Type': 'application/zip',
      'idempotency-key': requestKey(),
      'x-comic-filename': encodeURIComponent(file.name.replace(/\.cbz$/i, '')),
    };
    if (downloadLabel?.trim()) {
      headers['x-download-label'] = encodeURIComponent(downloadLabel.trim());
    }
    return request<{ taskId: string; workId: string; downloadLabel?: string | null }>('/api/v1/data-transfer/import-cbz', {
      method: 'POST',
      headers,
      body: buffer,
    });
  },
  downloadLabels: (signal?: AbortSignal) =>
    request<DownloadLabelsSummary>('/api/v1/download-labels', { signal }),
  createDownloadLabel: (name: string) =>
    request<{ name: string }>('/api/v1/download-labels', {
      method: 'POST',
      body: JSON.stringify({ name, requestKey: requestKey() }),
    }),
  renameDownloadLabel: (oldName: string, newName: string) =>
    request<{ oldName: string; newName: string; updated: number }>('/api/v1/download-labels', {
      method: 'PATCH',
      body: JSON.stringify({ oldName, newName, requestKey: requestKey() }),
    }),
  reorderDownloadLabels: (labels: string[]) =>
    request<{ labels: string[] }>('/api/v1/download-labels/reorder', {
      method: 'POST',
      body: JSON.stringify({ labels, requestKey: requestKey() }),
    }),
  setDefaultDownloadLabel: (name: string) =>
    request<{ defaultLabel: string }>('/api/v1/download-labels/default', {
      method: 'POST',
      body: JSON.stringify({ name, requestKey: requestKey() }),
    }),
  deleteDownloadLabel: (name: string) =>
    request<{ deleted: string; cleared: number }>('/api/v1/download-labels/' + enc(name), {
      method: 'DELETE',
    }),
  moveDownloadLabels: (works: Array<{ source: string; workId: string }>, label: string | null) =>
    request<{ label: string | null; updated: number }>('/api/v1/downloads/move-label', {
      method: 'POST',
      body: JSON.stringify({ works, label: label ?? '', requestKey: requestKey() }),
    }),
  previewNovel: (file: File, options: { autoSplit?: boolean; chapterRegex?: string } = {}) => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('filename', file.name);
    form.append('autoSplit', options.autoSplit === false ? 'false' : 'true');
    if (options.chapterRegex?.trim()) form.append('chapterRegex', options.chapterRegex.trim());
    return request<{ preview: NovelPreview }>('/api/v1/data-transfer/preview-novel', {
      method: 'POST',
      body: form,
    });
  },
  importNovel: (
    file: File,
    options: {
      title?: string;
      autoSplit?: boolean;
      chapterRegex?: string;
      favorite?: boolean;
      categoryIds?: string[];
      downloadLabel?: string;
    } = {},
  ) => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('filename', file.name);
    if (options.title?.trim()) form.append('title', options.title.trim());
    form.append('autoSplit', options.autoSplit === false ? 'false' : 'true');
    if (options.chapterRegex?.trim()) form.append('chapterRegex', options.chapterRegex.trim());
    form.append('favorite', options.favorite === false ? 'false' : 'true');
    if (options.categoryIds?.length) form.append('categoryIds', JSON.stringify(options.categoryIds));
    if (options.downloadLabel?.trim()) form.append('downloadLabel', options.downloadLabel.trim());
    return request<{ result: NovelImportResult }>('/api/v1/data-transfer/import-novel', {
      method: 'POST',
      body: form,
    });
  },
  scanExternalDirectory: (path: string, format: 'auto' | 'tachiyomi' | 'ehviewer' = 'auto') =>
    request<{ scan: ScanDirectoryResult }>('/api/v1/data-transfer/scan-directory', {
      method: 'POST',
      body: JSON.stringify({ path, format }),
    }),
  importExternalDirectory: (options: {
    path: string;
    format: 'auto' | 'tachiyomi' | 'ehviewer';
    selectedPaths?: string[];
    labelMode: 'auto' | 'fixed' | 'none';
    downloadLabel?: string;
    labelOverrides?: Record<string, string>;
    favorite?: boolean;
    categoryIds?: string[];
  }) =>
    request<{ result: DirectoryImportResult }>('/api/v1/data-transfer/import-directory', {
      method: 'POST',
      body: JSON.stringify({ ...options, requestKey: requestKey() }),
    }),
  parseEhViewerDb: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<{ labels: Record<string, string>; count: number; uniqueLabels: string[] }>(
      '/api/v1/data-transfer/parse-ehviewer-db',
      {
        method: 'POST',
        body: form,
      },
    );
  },
  syncEhViewerDb: (file: File, applyCategoryAsLabel = false) => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('applyCategoryAsLabel', applyCategoryAsLabel ? 'true' : 'false');
    return request<{
      result: {
        dbRecordCount: number;
        matchedWorks: number;
        tokensUpdated: number;
        tagsUpdated: number;
        authorsUpdated: number;
        labelsUpdated: number;
        createdLabels: string[];
      };
    }>('/api/v1/data-transfer/sync-ehviewer-db', {
      method: 'POST',
      body: form,
    });
  },
  enrichEhViewerMetadata: (
    options: {
      force?: boolean;
      applyCategoryAsLabel?: boolean;
      limit?: number;
      excludeWorkIds?: string[];
    } = {},
    signal?: AbortSignal,
  ) =>
    request<{
      result: {
        totalCandidates: number;
        processed?: number;
        remaining?: number;
        enriched: number;
        skippedNoToken: number;
        failed: number;
        failedWorkIds?: string[];
        rateLimited?: boolean;
        aborted?: boolean;
        createdLabels: string[];
        errors: string[];
      };
    }>('/api/v1/data-transfer/enrich-ehviewer', {
      method: 'POST',
      body: JSON.stringify({ ...options, requestKey: requestKey() }),
      signal,
    }),
  importComicFolderFiles: (
    meta: {
      title: string;
      format: string;
      sourceName?: string;
      gid?: string;
      downloadLabel?: string;
      favorite?: boolean;
      categoryIds?: string[];
    },
    files: Array<{ name: string; file: File }>,
  ) => {
    const form = new FormData();
    form.append('meta', JSON.stringify(meta));
    for (const entry of files) {
      form.append('file', entry.file, entry.name);
    }
    return request<{ result: ImportedExternalItem }>('/api/v1/data-transfer/import-comic-files', {
      method: 'POST',
      body: form,
    });
  },
  sourceFavoriteFolders: (source: string, signal?: AbortSignal) =>
    request<{ items: RemoteFavoriteFolder[]; supportedFolders: boolean; requestId?: string }>(
      '/api/v1/sources/' + enc(source) + '/favorites/folders',
      { signal },
    ),
  sourceFavorites: (
    source: string,
    params: { folder?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    request<ApiEnvelope<ApiWork>>(
      '/api/v1/sources/' + enc(source) + '/favorites' + query(params),
      { signal },
    ),
  importSourceFavoritesPage: (
    source: string,
    body: {
      folder?: string;
      folderName?: string;
      cursor?: string;
      createCategoryByFolder?: boolean;
      categoryIds?: string[];
    },
    signal?: AbortSignal,
  ) =>
    request<RemoteFavoritesImportPageResult>(
      '/api/v1/sources/' + enc(source) + '/favorites/import-page',
      {
        method: 'POST',
        body: JSON.stringify({ ...body, requestKey: requestKey() }),
        signal,
      },
    ),
  subscriptions: (params: { cursor?: string; limit?: number } = {}) =>
    request<ApiEnvelope<Subscription> & { unreadCount?: number; unreadEventIds?: string[] }>(
      '/api/v1/subscriptions' + query(params),
    ),
  createSubscription: (body: Pick<Subscription, 'source' | 'dimension' | 'target' | 'enabled' | 'notify'> & { label?: string }) =>
    request<Subscription>('/api/v1/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
    }),
  updateSubscription: (id: string, body: Partial<Subscription>) =>
    request<Subscription>('/api/v1/subscriptions/' + enc(id), {
      method: 'PATCH',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
    }),
  deleteSubscription: (id: string, keepEvents = true) =>
    request<Record<string, unknown>>('/api/v1/subscriptions/' + enc(id), {
      method: 'DELETE',
      body: JSON.stringify({ keepEvents, requestKey: requestKey() }),
    }),
  checkSubscription: (id: string) =>
    request<Record<string, unknown>>('/api/v1/subscriptions/' + enc(id) + '/check', {
      method: 'POST',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  readEvents: (eventIds: string[]) =>
    request<Record<string, unknown>>('/api/v1/events/read', {
      method: 'POST',
      body: JSON.stringify({ eventIds, requestKey: requestKey() }),
    }),
  settings: () => sharedGet<{ settings: Record<string, unknown>; version: number }>('/api/v1/settings'),
  updateSettings: (settings: Record<string, unknown>, version?: number) =>
    request<{ settings: Record<string, unknown>; version: number }>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify({ settings, version, requestKey: requestKey() }),
    }),
  backupExportFile: (include: string[], format: 'json' | 'parkbak', password?: string) =>
    request<Blob>('/api/v1/backup/export-file', {
      method: 'POST',
      body: JSON.stringify({ include, format, password, plaintext: password === undefined }),
    }),
  backupPreview: (backup: Record<string, unknown>) =>
    request<{
      partitions: Record<string, { incoming: number; added: number; replaced: number; retained: number; conflicts: number }>;
      totals: { incoming: number; added: number; replaced: number; retained: number; conflicts: number };
      restoredSourcesDisabled: boolean;
      preview: true;
      canImport: true;
    }>('/api/v1/backup/import/preview', { method: 'POST', body: JSON.stringify({ backup }) }),
  backupPreviewParkbak: async (file: File, password?: string) => {
    const parkbakBase64 = bytesToBase64(await file.arrayBuffer());
    return request<{
      partitions: Record<string, { incoming: number; added: number; replaced: number; retained: number; conflicts: number }>;
      totals: { incoming: number; added: number; replaced: number; retained: number; conflicts: number };
      restoredSourcesDisabled: boolean;
      preview: true;
      canImport: true;
    }>('/api/v1/backup/import/preview', { method: 'POST', body: JSON.stringify({ parkbakBase64, password }) });
  },
  backupImport: (backup: Record<string, unknown>) =>
    request<Record<string, unknown>>('/api/v1/backup/import', {
      method: 'POST',
      body: JSON.stringify({ backup, requestKey: requestKey() }),
    }),
  backupImportParkbak: async (file: File, password?: string) => {
    const parkbakBase64 = bytesToBase64(await file.arrayBuffer());
    return request<Record<string, unknown>>('/api/v1/backup/import', {
      method: 'POST',
      body: JSON.stringify({ parkbakBase64, password, requestKey: requestKey() }),
    });
  },
  diagnostics: () => request<Record<string, unknown>>('/api/v1/diagnostics'),
  diagnosticsLogs: (limit = 500) =>
    request<{ items: DiagnosticLogEntry[]; total?: number; sensitiveFieldsRedacted: boolean }>(
      '/api/v1/diagnostics/logs?limit=' + String(limit),
    ),
  diagnosticsExport: async (options?: {
    format?: 'txt' | 'json';
    redactLevel?: 'standard' | 'strict';
  }): Promise<{ filename: string; mimeType: string; text: string }> => {
    const format = options?.format === 'json' ? 'json' : 'txt';
    const redactLevel = options?.redactLevel === 'strict' ? 'strict' : 'standard';
    const qs = `?format=${format}&redactLevel=${redactLevel}`;
    const response = await fetch(API_BASE + '/api/v1/diagnostics/export' + qs, {
      method: 'GET',
      credentials: 'include',
      headers: { 'x-request-id': uuid() },
    });
    if (!response.ok) {
      throw new ApiError(t('导出诊断报告失败，请重试'), response.status, { code: 'EXPORT_FAILED' });
    }
    const text = await response.text();
    const headerName = response.headers.get('x-export-filename');
    const disp = response.headers.get('content-disposition') ?? '';
    const match = disp.match(/filename="?([^";]+)"?/i);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const filename = headerName || match?.[1] || `pulppark-diagnostics-${stamp}.${format}`;
    const mimeType = format === 'json' ? 'application/json' : 'text/plain';
    return { filename, mimeType, text };
  },
  clearDiagnosticsLogs: () =>
    request<{ cleared: boolean }>('/api/v1/diagnostics/logs', {
      method: 'DELETE',
      body: JSON.stringify({ requestKey: requestKey() }),
    }),
  checkAppUpdate: (lang?: string, force = false) =>
    request<AppUpdateInfo>(
      '/api/v1/app/update-check' + query({ lang: lang || undefined, force: force ? '1' : undefined }),
    ),
  gameSavesExport: (gameId: string) =>
    request<{source:string;game:string;origin:string;localStorage:Record<string,string>}>('/api/v1/game-sessions/' + enc(gameId) + '/saves'),
  gameSavesImport: (gameId: string, saves: Record<string, unknown>) =>
    request<{ imported: boolean; keys:number }>('/api/v1/game-sessions/' + enc(gameId) + '/saves', {
      method: 'POST',
      body: JSON.stringify({ ...saves, reload: true, requestKey: requestKey() }),
    }),
  tavernDeleteAsset: (assetId: string, version?: number) =>
    request<{ deleted: boolean }>('/api/v1/tavern/assets/' + enc(assetId), {
      method: 'DELETE',
      body: JSON.stringify({ ...(version !== undefined ? { version } : {}), requestKey: requestKey() }),
    }),
  tavernUpdateAsset: (assetId: string, body: unknown) =>
    request<Row>('/api/v1/tavern/assets/' + enc(assetId), {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  tavernDeleteConversation: (assetId: string, conversationId: string) =>
    request<{ deleted: boolean }>(
      '/api/v1/tavern/assets/' + enc(assetId) + '/conversations/' + enc(conversationId),
      { method: 'DELETE', body: JSON.stringify({ requestKey: requestKey() }) },
    ),
  tavernListModels: (body: { connectionId?: string; endpoint?: string; apiKey?: string }) =>
    request<{ items: string[] }>('/api/v1/tavern/connections/models', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  webPlayerStatus: (url: string, signal?: AbortSignal) => request<WebPlayerStatus>(webPlayerUrl(url, 'status'), { signal }),
  webPlayerControl: (url: string, body: WebPlayerControl, keepalive = false, signal?: AbortSignal) =>
    request<Record<string, unknown>>(webPlayerUrl(url, 'control'), {
      method: 'POST',
      body: JSON.stringify({ ...body, requestKey: requestKey() }),
      keepalive,
      signal,
    }),
  mediaToken: (input: MediaTokenRequest, signal?: AbortSignal) =>
    request<{ token: string; expiresAt: number }>('/api/v1/media/tokens', {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    }),
};

export async function allPages<T>(
  load: (params: { cursor?: string; limit: number }) => Promise<ApiEnvelope<T>>,
  signal?: AbortSignal,
) {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const page = await load({ cursor, limit: 200 });
    items.push(...page.items);
    const next = page.page?.nextCursor;
    if (!next) break;
    if (seen.has(next)) throw new Error(t('服务端返回了重复分页游标'));
    seen.add(next);
    cursor = next;
  } while (cursor);
  return items;
}

export function mediaUrl(token: string, resource?: string) {
  return API_BASE + '/api/v1/media/' + enc(token) + (resource ? '?resource=' + enc(resource) : '');
}

export function directImageUrl(authorization: MediaTokenRequest): string | undefined {
  if (!authorization.directUrl) return undefined;
  if (!authorization.directUrl.startsWith('/api/v1/media/direct/')) return undefined;
  return API_BASE + authorization.directUrl;
}

export function subscribeEvents(onEvent: (event: DomainEvent) => void, signal?: AbortSignal) {
  let lastEventId = '';
  let stopped = false;
  let retry = 500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let generation = 0;
  const seen = new Set<string>();
  const run = async () => {
    if (stopped || !documentActive || signal?.aborted || (typeof document !== 'undefined' && document.hidden)) return;
    const current = ++generation;
    active = new AbortController();
    try {
      const response = await fetch(API_BASE + '/api/v1/events', {
        headers: { Accept: 'text/event-stream', ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) },
        credentials: 'include',
        signal: active.signal,
      });
      if (response.status === 423) {
        if (current === generation) active = undefined;
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('hp:app-locked'));
        return;
      }
      if (response.status === 401) {
        if (current === generation) active = undefined;
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('hp:unauthorized'));
        return;
      }
      if (!response.ok || !response.body) throw new Error(t('事件连接失败（') + response.status + '）');
      retry = 500;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (!stopped && documentActive && current === generation) {
          const next = await reader.read();
          if (stopped || !documentActive || current !== generation || next.done) break;
          buffer += decoder.decode(next.value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const lines = block.split(/\r?\n/);
            const field = (name: string) =>
              lines
                .filter((line) => line.startsWith(name + ':'))
                .map((line) => line.slice(name.length + 1).replace(/^ /, ''))
                .join('\n');
            const id = field('id');
            const data = field('data');
            if (!data) continue;
            const eventType = field('event') as DomainEvent['eventType'];
            if (eventType === 'download.telemetry') {
              try {
                const payload = JSON.parse(data);
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('hp:download-telemetry', { detail: payload }));
                }
              } catch {
                /* Ignore transient telemetry parse glitch */
              }
              continue;
            }
            let event: DomainEvent;
            try {
              if (!eventType) throw new Error('missing event field');
              event = { ...JSON.parse(data), eventType };
            } catch {
              onEvent({ eventType: 'sync.required' });
              continue;
            }
            const key = event.eventId ?? id;
            if (key && seen.has(key)) {
              if (id) lastEventId = id;
              continue;
            }
            onEvent(event);
            if (id) lastEventId = id;
            if (key) {
              seen.add(key);
              if (seen.size > 1000) seen.delete(seen.values().next().value!);
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch {
      if (stopped || !documentActive || signal?.aborted) return;
    }
    if (current === generation) active = undefined;
    if (!stopped && documentActive && current === generation) {
      timer = setTimeout(() => void run(), retry);
      retry = Math.min(retry * 2, 10000);
    }
  };
  const suspend = () => {
    generation++;
    active?.abort();
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const reconnect = () => {
    if (stopped || !documentActive || signal?.aborted) return;
    if (typeof document !== 'undefined' && document.hidden) {
      suspend();
      return;
    }
    if (active && !active.signal.aborted) return;
    suspend();
    timer = setTimeout(() => void run(), 0);
  };
  const stop = () => {
    stopped = true;
    suspend();
    signal?.removeEventListener('abort', stop);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', reconnect);
      window.removeEventListener('hp:resume-read', reconnect);
      window.removeEventListener('pageshow', reconnect);
      window.removeEventListener('pagehide', suspend);
      document.removeEventListener('visibilitychange', reconnect);
    }
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', reconnect);
    window.addEventListener('hp:resume-read', reconnect);
    window.addEventListener('pageshow', reconnect);
    window.addEventListener('pagehide', suspend);
    document.addEventListener('visibilitychange', reconnect);
  }
  void run();
  return stop;
}
