import { createHash } from 'node:crypto';
import { CATALOG_STREAM_SCHEMES } from './m3u.js';

/** manifest.json, schema 1 (see iptv-playlists/README.md and Android ManifestDto). */
export interface ManifestPlaylist {
  id: string;
  name: string;
  description?: string;
  type: 'TV' | 'RADIO' | 'MIXED';
  url: string;
  version: number;
  enabled: boolean;
  sha256: string;
  epgUrl?: string;
  /** Optional short link to `url` for typing on other devices; the Android app ignores it. */
  shortUrl?: string;
  [extra: string]: unknown;
}

export interface Manifest {
  schemaVersion: number;
  version: number;
  updatedAt: string;
  epgUrl?: string;
  playlists: ManifestPlaylist[];
  [extra: string]: unknown;
}

export const SUPPORTED_SCHEMA_VERSION = 1;

/**
 * Manifest field listing the ids of deleted playlists, so an id is never given to other content.
 * The Android app, the playlist bot and tools/update_manifest.py ignore and keep unknown fields.
 */
export const RETIRED_IDS_KEY = 'retiredPlaylistIds';

export function retiredIds(m: Manifest): string[] {
  const v = m[RETIRED_IDS_KEY];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function isValidSha(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value);
}

/** Same bytes as Python `json.dumps(m, ensure_ascii=False, indent=2) + "\n"`. */
export function serializeManifest(manifest: Manifest): string {
  return JSON.stringify(manifest, null, 2) + '\n';
}

export function parseManifest(text: string): Manifest {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`manifest.json is not valid JSON: ${(e as Error).message}`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray((data as Manifest).playlists)) {
    throw new Error('manifest.json has no playlists array');
  }
  const m = data as Manifest;
  if (typeof m.schemaVersion !== 'number' || m.schemaVersion < 1 || m.schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    throw new Error(`Unsupported manifest schemaVersion ${String(m.schemaVersion)}`);
  }
  return m;
}

/** ISO-8601 UTC, seconds precision, `Z` suffix — like the Python helper. */
export function nowIso(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export interface ValidationIssue {
  level: 'error' | 'warning';
  playlistId?: string;
  message: string;
  /** Number of entries a grouped warning stands for (1 when absent). */
  count?: number;
  /** Entries of a grouped warning (at most a few hundred; `count` is exact). */
  items?: string[];
}

/** Port of `validate_m3u` from tools/update_manifest.py. Returns stream count or throws. */
export function validateCatalogM3u(name: string, text: string): number {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (!lines.length || !lines[0].replace(/^﻿/, '').startsWith('#EXTM3U')) {
    throw new Error(`${name}: missing #EXTM3U header`);
  }
  const streams = lines.filter((l) => !l.startsWith('#'));
  const bad = streams.filter((l) => !CATALOG_STREAM_SCHEMES.includes(l.split('://')[0]));
  if (bad.length) throw new Error(`${name}: unsupported stream URLs: ${bad.slice(0, 3).join(', ')}`);
  if (!streams.length) throw new Error(`${name}: no streams`);
  return streams.length;
}

/** Android ManifestParser + Python helper rules for the manifest itself. */
export function validateManifest(m: Manifest, rawPrefix: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (m.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    issues.push({ level: 'error', message: `schemaVersion must stay ${SUPPORTED_SCHEMA_VERSION}` });
  }
  const seen = new Set<string>();
  for (const p of m.playlists) {
    const id = (p.id ?? '').trim();
    if (!id) issues.push({ level: 'error', message: 'Playlist with empty id' });
    else if (seen.has(id)) issues.push({ level: 'error', playlistId: id, message: `Duplicate playlist id '${id}'` });
    seen.add(id);
    if (!p.url?.startsWith('https://')) issues.push({ level: 'error', playlistId: id, message: 'Playlist URL must use HTTPS' });
    if (!p.url?.startsWith(rawPrefix)) {
      issues.push({ level: 'error', playlistId: id, message: `URL must start with ${rawPrefix}` });
    }
    if (!Number.isInteger(p.version) || p.version < 0) {
      issues.push({ level: 'error', playlistId: id, message: 'version must be a non-negative integer' });
    }
    if (p.sha256 && !isValidSha(p.sha256)) issues.push({ level: 'error', playlistId: id, message: 'Invalid sha256' });
    if (!['TV', 'RADIO', 'MIXED'].includes(p.type)) {
      issues.push({ level: 'warning', playlistId: id, message: `Unknown type '${p.type}', the app treats it as MIXED` });
    }
  }
  return issues;
}

export function pathFromUrl(url: string, rawPrefix: string): string {
  if (!url.startsWith(rawPrefix)) throw new Error(`Playlist URL must start with ${rawPrefix}`);
  return url.slice(rawPrefix.length);
}

export interface VersionedFile {
  id: string;
  content: string;
}

/**
 * Port of update_manifest.py: for every playlist whose content hash differs, set sha256 and bump
 * its version; if anything changed (content or manifest metadata) bump catalog version/updatedAt.
 * `metadataChanged` lets non-content edits (enable/disable, rename) bump the catalog version too.
 */
export function applyVersioning(
  base: Manifest,
  next: Manifest,
  files: VersionedFile[],
  now = new Date(),
): { manifest: Manifest; changedPlaylists: string[]; changed: boolean } {
  const out: Manifest = structuredClone(next);
  const byId = new Map(files.map((f) => [f.id, f.content]));
  const changedPlaylists: string[] = [];
  for (const entry of out.playlists) {
    const content = byId.get(entry.id);
    if (content === undefined) continue;
    const digest = sha256Hex(content);
    if (entry.sha256 !== digest) {
      const prev = base.playlists.find((p) => p.id === entry.id);
      entry.sha256 = digest;
      entry.version = Math.max(Number(prev?.version ?? 0), Number(entry.version ?? 0)) + 1;
      changedPlaylists.push(entry.id);
    }
  }
  const baseComparable = serializeManifest({ ...base, version: 0, updatedAt: '' });
  const nextComparable = serializeManifest({ ...out, version: 0, updatedAt: '' });
  const changed = changedPlaylists.length > 0 || baseComparable !== nextComparable;
  if (changed) {
    out.version = Number(base.version ?? 0) + 1;
    out.updatedAt = nowIso(now);
  } else {
    out.version = base.version;
    out.updatedAt = base.updatedAt;
  }
  return { manifest: out, changedPlaylists, changed };
}
