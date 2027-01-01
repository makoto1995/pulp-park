import type { Source } from './api.js';
import { categoryInScope } from './browse-ui.js';

export type SavedSearchScope = {
  sources?: string[];
  category?: string;
  mediaKind?: string;
  scope?: string;
};

const STORAGE_KEY = 'hp-search-scope-v1';
let inMemoryScope: SavedSearchScope | null | undefined = undefined;

function normalizeScope(raw: unknown): SavedSearchScope | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const sources = Array.isArray(obj.sources)
    ? [...new Set(obj.sources.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))]
    : [];
  const category = typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : '';
  const mediaKind = typeof obj.mediaKind === 'string' && obj.mediaKind.trim() ? obj.mediaKind.trim() : '';
  const scope =
    typeof obj.scope === 'string' && ['title', 'summary', 'id', 'link', 'metadata'].includes(obj.scope.trim())
      ? obj.scope.trim()
      : '';
  if (!sources.length && !category && !mediaKind && !scope) return null;
  const next: SavedSearchScope = {};
  if (sources.length) next.sources = sources;
  if (category) next.category = category;
  if (mediaKind) next.mediaKind = mediaKind;
  if (scope) next.scope = scope;
  return next;
}

export function loadSavedSearchScope(incognito?: boolean): SavedSearchScope | null {
  if (incognito === true) return inMemoryScope ?? null;
  if (inMemoryScope !== undefined) return inMemoryScope;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      inMemoryScope = null;
      return null;
    }
    inMemoryScope = normalizeScope(JSON.parse(raw));
    return inMemoryScope;
  } catch {
    return null;
  }
}

export function saveSearchScope(next: SavedSearchScope | null, incognito?: boolean): void {
  const clean = normalizeScope(next);
  inMemoryScope = clean;
  if (incognito === true) return;
  try {
    if (!clean) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* ignore storage failures */
  }
}

export function inferSourceMediaKinds(source: Pick<Source, 'manifest'>): string[] {
  const manifest = source.manifest ?? {};
  const kinds = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) kinds.add(value.trim());
  };
  add(manifest.mediaKind);
  add(manifest.type);
  if (Array.isArray(manifest.mediaKinds)) {
    for (const item of manifest.mediaKinds) add(item);
  }
  const cat = String(manifest.category ?? '');
  if (!kinds.size || kinds.has('mixed')) {
    if (['doujin', 'illustration', 'gallery'].includes(cat)) kinds.add('comic');
    else if (['anime', 'jav', 'adult', 'shortvideo', 'aiDrama', 'recording', 'live'].includes(cat)) kinds.add('video');
    else if (cat === 'novel') kinds.add('novel');
    else if (cat === 'asmr') kinds.add('voice');
    else if (cat === 'feed') kinds.add('article');
    else if (cat === 'game' || cat === 'onlineGame') kinds.add('game');
    else if (cat === 'tavern') kinds.add('tavern');
  }
  return [...kinds];
}

export function sourceMatchesMediaKind(source: Pick<Source, 'manifest'>, mediaKind?: string): boolean {
  if (!mediaKind) return true;
  const kinds = inferSourceMediaKinds(source);
  if (!kinds.length) return false;
  return kinds.includes(mediaKind) || kinds.includes('mixed');
}

export function isSearchableSource(source: Source, scope = 'all'): boolean {
  if (!source.enabled || source.installed === false) return false;
  const manifest = source.manifest ?? {};
  if (manifest.rankingOnly === true || manifest.reverseSearchOnly === true) return false;
  const caps = (manifest.capabilities ?? {}) as Record<string, unknown>;
  if (scope === 'metadata') {
    return manifest.metadataOnly === true && (caps.search === true || caps.metadataSearch === true);
  }
  return caps.search === true && manifest.metadataOnly !== true;
}

export function buildSearchHref(options?: {
  category?: string;
  mediaKind?: string;
  sources?: string[];
  scope?: string;
  incognito?: boolean;
  preferSaved?: boolean;
  discoverFallback?: {
    dimension?: string;
    media?: string;
    categories?: string[];
    sources?: Source[];
  };
}): string {
  const params = new URLSearchParams();
  const preferSaved = options?.preferSaved !== false;
  const saved = preferSaved ? loadSavedSearchScope(options?.incognito) : null;

  if (options?.category) {
    params.set('category', options.category);
    if (options.scope && options.scope !== 'all') params.set('scope', options.scope);
    return '/search?' + params.toString();
  }

  if (options?.sources?.length || options?.mediaKind || (options?.scope && options.scope !== 'all')) {
    if (options.scope && options.scope !== 'all') params.set('scope', options.scope);
    if (options.mediaKind) params.set('mediaKind', options.mediaKind);
    for (const src of options.sources ?? []) params.append('sources', src);
    return params.size ? '/search?' + params.toString() : '/search';
  }

  if (saved) {
    if (saved.scope && saved.scope !== 'all') params.set('scope', saved.scope);
    if (saved.category) params.set('category', saved.category);
    if (saved.mediaKind) params.set('mediaKind', saved.mediaKind);
    for (const src of saved.sources ?? []) params.append('sources', src);
    return params.size ? '/search?' + params.toString() : '/search';
  }

  const fb = options?.discoverFallback;
  if (fb && ((fb.dimension && fb.dimension !== 'all') || (fb.media && fb.media !== 'all'))) {
    const categories = fb.categories ?? [];
    if (categories.length === 1) {
      params.set('category', categories[0]!);
      return '/search?' + params.toString();
    }
    if (fb.sources?.length) {
      const catSet = new Set(categories);
      const matched = fb.sources
        .filter((item) => {
          if (!isSearchableSource(item)) return false;
          const cat = String(item.manifest?.category ?? 'other');
          if (catSet.size && !catSet.has(cat)) return false;
          return categoryInScope(cat, fb.dimension ?? 'all', fb.media ?? 'all');
        })
        .map((item) => item.source);
      if (matched.length > 0 && matched.length < fb.sources.filter((item) => isSearchableSource(item)).length) {
        for (const src of matched) params.append('sources', src);
        return '/search?' + params.toString();
      }
    }
  }

  return '/search';
}
