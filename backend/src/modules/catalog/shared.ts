import { existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { ContentType } from '../../lib/classify.js';
import { logger } from '../../lib/logger.js';
import type { RadioBrowserOptions } from '../../lib/radioBrowser.js';

/**
 * Admin data that is not part of the M3U files but must be the same on every admin installation:
 * the category registry and where playlists are imported from. It lives in the catalog repository
 * (admin/*.json), is part of the working copy and is published together with the catalog.
 */

export interface CategoryRecord {
  id: string;
  name: string;
  type: ContentType;
  order: number;
}

/** Where a playlist was imported from, for one-click "Update from link". */
export interface PlaylistSource {
  /** 'url' (default): an M3U link. 'radio-browser': the Radio Browser directory with `radioBrowser` options. */
  kind?: 'url' | 'radio-browser';
  url: string;
  radioBrowser?: Required<RadioBrowserOptions>;
  lastImportAt: string;
  user: string;
  /** Source categories chosen at the last import ('' = entries without a category); absent = all. */
  groups?: string[];
  /** Every category the source had at the last import, to point out new ones next time. */
  knownGroups?: string[];
}

export interface SharedData {
  categories: CategoryRecord[];
  sources: Record<string, PlaylistSource>;
}

export type SharedKey = keyof SharedData;

/** Repository path of each shared document. */
export const SHARED_FILES: Record<SharedKey, string> = {
  categories: 'admin/categories.json',
  sources: 'admin/playlist-sources.json',
};

/** Files the first versions kept in DATA_DIR; migrated into the working copy once. */
const LEGACY_FILES: Record<SharedKey, string> = {
  categories: 'categories.json',
  sources: 'playlist-sources.json',
};

const KEYS = Object.keys(SHARED_FILES) as SharedKey[];

export const emptyShared = (): SharedData => ({ categories: [], sources: {} });

/** JSON with sorted object keys, so equal data always compares and serialises the same way. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

const sortCategories = (list: CategoryRecord[]) =>
  [...list].sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order || a.name.localeCompare(b.name));

export function serializeShared(key: SharedKey, data: SharedData): string {
  const value = key === 'categories' ? sortCategories(data.categories) : data.sources;
  return JSON.stringify(canon(value), null, 2) + '\n';
}

function parseOne(key: SharedKey, text: string | null): SharedData[SharedKey] {
  if (text == null) return key === 'categories' ? [] : {};
  try {
    const v = JSON.parse(text) as unknown;
    if (key === 'categories') {
      if (!Array.isArray(v)) throw new Error('expected an array');
      return v.filter(
        (c): c is CategoryRecord =>
          !!c && typeof c.id === 'string' && typeof c.name === 'string' && (c.type === 'TV' || c.type === 'RADIO'),
      ).map((c, i) => ({ id: c.id, name: c.name, type: c.type, order: typeof c.order === 'number' ? c.order : i }));
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
    return Object.fromEntries(
      Object.entries(v as Record<string, PlaylistSource>).filter(([, s]) => !!s && typeof s === 'object' && typeof s.url === 'string'),
    );
  } catch (e) {
    logger.warn('ignoring an unreadable admin data file', { key, error: (e as Error).message });
    return key === 'categories' ? [] : {};
  }
}

export function parseShared(texts: Record<string, string | null | undefined>): SharedData {
  return {
    categories: parseOne('categories', texts[SHARED_FILES.categories] ?? null) as CategoryRecord[],
    sources: parseOne('sources', texts[SHARED_FILES.sources] ?? null) as Record<string, PlaylistSource>,
  };
}

/** One category per type and name (case-insensitive), the first one wins; orders renumbered per type. */
function normaliseCategories(list: CategoryRecord[]): CategoryRecord[] {
  const seen = new Set<string>();
  const unique = list.filter((c) => {
    const k = `${c.type}\0${c.name.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const out: CategoryRecord[] = [];
  for (const type of new Set(unique.map((c) => c.type))) {
    unique
      .map((c, i) => ({ c, i }))
      .filter((x) => x.c.type === type)
      .sort((a, b) => a.c.order - b.c.order || a.i - b.i)
      .forEach((x, order) => out.push({ ...x.c, order }));
  }
  return out;
}

/** Three-way merge of keyed records: local additions, edits and deletions are replayed onto remote. */
function merge3<T>(base: Map<string, T>, local: Map<string, T>, remote: Map<string, T>): Map<string, T> {
  const out = new Map(remote);
  for (const key of new Set([...base.keys(), ...local.keys()])) {
    const b = base.get(key);
    const l = local.get(key);
    if (same(b, l)) continue;
    if (l === undefined) out.delete(key);
    else out.set(key, l);
  }
  return out;
}

const byId = (list: CategoryRecord[]) => new Map(list.map((c) => [c.id, c]));
const byKey = (rec: Record<string, PlaylistSource>) => new Map(Object.entries(rec));

/** Local changes since `base` re-applied on top of `remote` (local wins when both changed a record). */
export function mergeShared(base: SharedData, local: SharedData, remote: SharedData): SharedData {
  return {
    categories: normaliseCategories([...merge3(byId(base.categories), byId(local.categories), byId(remote.categories)).values()]),
    sources: Object.fromEntries(merge3(byKey(base.sources), byKey(local.sources), byKey(remote.sources))),
  };
}

/** `primary` plus whatever only `extra` has (used to fold old local files into the repository data). */
export function combineShared(primary: SharedData, extra: SharedData): SharedData {
  return {
    categories: normaliseCategories([...primary.categories, ...extra.categories]),
    sources: { ...extra.sources, ...primary.sources },
  };
}

export function sharedChanged(key: SharedKey, base: SharedData, data: SharedData): boolean {
  return serializeShared(key, base) !== serializeShared(key, data);
}

/** Reads the pre-repository files from DATA_DIR, if there are any. */
export function readLegacyShared(dataDir: string): SharedData | null {
  const files = KEYS.map((k) => path.join(dataDir, LEGACY_FILES[k]));
  if (!files.some((f) => existsSync(f))) return null;
  const texts: Record<string, string | null> = {};
  KEYS.forEach((k, i) => {
    try {
      texts[SHARED_FILES[k]] = readFileSync(files[i], 'utf8');
    } catch {
      texts[SHARED_FILES[k]] = null;
    }
  });
  return parseShared(texts);
}

/** Keeps the old files as *.migrated so they are not merged again. */
export function retireLegacyShared(dataDir: string) {
  for (const k of KEYS) {
    const f = path.join(dataDir, LEGACY_FILES[k]);
    if (existsSync(f)) {
      renameSync(f, `${f}.migrated`);
      logger.info('admin data moved to the catalog repository working copy', { file: LEGACY_FILES[k], path: SHARED_FILES[k] });
    }
  }
}

export const SHARED_KEYS = KEYS;
