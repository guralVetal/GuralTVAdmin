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

/** Why an import does not pre-select a channel: deleted from the playlist, or unticked in the import wizard. */
export type RejectReason = 'removed' | 'unselected';

/** Channels the admin turned down: playlist id → sourceTag() of the source → rejectionKey() → why. */
export type RejectedChannels = Record<string, Record<string, Record<string, RejectReason>>>;

export interface SharedData {
  categories: CategoryRecord[];
  sources: Record<string, PlaylistSource>;
  /** Absent in working copies saved before it existed. */
  rejected?: RejectedChannels;
}

export function setRejected(d: SharedData, playlistId: string, tag: string, key: string, reason: RejectReason) {
  (((d.rejected ??= {})[playlistId] ??= {})[tag] ??= {})[key] = reason;
}

export function clearRejected(d: SharedData, playlistId: string, tag: string, key: string) {
  const ofPlaylist = d.rejected?.[playlistId];
  if (!ofPlaylist?.[tag]) return;
  delete ofPlaylist[tag][key];
  if (!Object.keys(ofPlaylist[tag]).length) delete ofPlaylist[tag];
  if (!Object.keys(ofPlaylist).length) delete d.rejected![playlistId];
}

export type SharedKey = keyof SharedData;

/** Repository path of each shared document. */
export const SHARED_FILES: Record<SharedKey, string> = {
  categories: 'admin/categories.json',
  sources: 'admin/playlist-sources.json',
  rejected: 'admin/import-rejected.json',
};

/** Files the first versions kept in DATA_DIR; migrated into the working copy once. */
const LEGACY_FILES: Partial<Record<SharedKey, string>> = {
  categories: 'categories.json',
  sources: 'playlist-sources.json',
};

const KEYS = Object.keys(SHARED_FILES) as SharedKey[];
const LEGACY_KEYS = Object.keys(LEGACY_FILES) as SharedKey[];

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
  const value = key === 'categories' ? sortCategories(data.categories) : (data[key] ?? {});
  return JSON.stringify(canon(value), null, 2) + '\n';
}

function parseOne(key: 'categories' | 'sources', text: string | null): SharedData[SharedKey] {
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

function parseRejected(text: string | null): RejectedChannels {
  const out: SharedData = { categories: [], sources: {}, rejected: {} };
  if (text == null) return out.rejected!;
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
    for (const [pid, tags] of Object.entries(v)) {
      for (const [tag, keys] of Object.entries((tags ?? {}) as object)) {
        for (const [key, reason] of Object.entries((keys ?? {}) as object)) {
          if (reason === 'removed' || reason === 'unselected') setRejected(out, pid, tag, key, reason);
        }
      }
    }
  } catch (e) {
    logger.warn('ignoring an unreadable admin data file', { key: 'rejected', error: (e as Error).message });
  }
  return out.rejected!;
}

export function parseShared(texts: Record<string, string | null | undefined>): SharedData {
  return {
    categories: parseOne('categories', texts[SHARED_FILES.categories] ?? null) as CategoryRecord[],
    sources: parseOne('sources', texts[SHARED_FILES.sources] ?? null) as Record<string, PlaylistSource>,
    rejected: parseRejected(texts[SHARED_FILES.rejected] ?? null),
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

/** One record per channel, so channels rejected on two installations are merged rather than one list winning. */
const byChannel = (rejected: RejectedChannels = {}) =>
  new Map(
    Object.entries(rejected).flatMap(([pid, tags]) =>
      Object.entries(tags).flatMap(([tag, keys]) => Object.entries(keys).map(([key, reason]) => [JSON.stringify([pid, tag, key]), reason] as const)),
    ),
  );

function mergeRejected(base: SharedData, local: SharedData, remote: SharedData): RejectedChannels {
  const out: SharedData = { categories: [], sources: {}, rejected: {} };
  for (const [id, reason] of merge3(byChannel(base.rejected), byChannel(local.rejected), byChannel(remote.rejected))) {
    const [pid, tag, key] = JSON.parse(id) as [string, string, string];
    setRejected(out, pid, tag, key, reason);
  }
  return out.rejected!;
}

/** Local changes since `base` re-applied on top of `remote` (local wins when both changed a record). */
export function mergeShared(base: SharedData, local: SharedData, remote: SharedData): SharedData {
  return {
    categories: normaliseCategories([...merge3(byId(base.categories), byId(local.categories), byId(remote.categories)).values()]),
    sources: Object.fromEntries(merge3(byKey(base.sources), byKey(local.sources), byKey(remote.sources))),
    rejected: mergeRejected(base, local, remote),
  };
}

/** `primary` plus whatever only `extra` has (used to fold old local files into the repository data). */
export function combineShared(primary: SharedData, extra: SharedData): SharedData {
  return {
    categories: normaliseCategories([...primary.categories, ...extra.categories]),
    sources: { ...extra.sources, ...primary.sources },
    rejected: primary.rejected,
  };
}

export function sharedChanged(key: SharedKey, base: SharedData, data: SharedData): boolean {
  return serializeShared(key, base) !== serializeShared(key, data);
}

/** Reads the pre-repository files from DATA_DIR, if there are any. */
export function readLegacyShared(dataDir: string): SharedData | null {
  const files = LEGACY_KEYS.map((k) => path.join(dataDir, LEGACY_FILES[k]!));
  if (!files.some((f) => existsSync(f))) return null;
  const texts: Record<string, string | null> = {};
  LEGACY_KEYS.forEach((k, i) => {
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
  for (const k of LEGACY_KEYS) {
    const f = path.join(dataDir, LEGACY_FILES[k]!);
    if (existsSync(f)) {
      renameSync(f, `${f}.migrated`);
      logger.info('admin data moved to the catalog repository working copy', { file: LEGACY_FILES[k], path: SHARED_FILES[k] });
    }
  }
}

export const SHARED_KEYS = KEYS;
