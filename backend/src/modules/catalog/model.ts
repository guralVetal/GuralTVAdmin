import { createHash } from 'node:crypto';
import type { SharedData } from './shared.js';
import { classify, stableKey, type ContentType, type PlaylistType } from '../../lib/classify.js';
import { entryGroup, entryLogo, touch, type M3uDocument, type M3uEntry } from '../../lib/m3u.js';
import type { Manifest, ManifestPlaylist } from '../../lib/manifest.js';

export interface CatalogEntry extends M3uEntry {
  /** Admin-internal id; stable for the lifetime of the entry in the admin. Not written to files. */
  uid: string;
}

export interface PlaylistDoc {
  header: string | null;
  preamble: string[];
  trailer: string[];
  entries: CatalogEntry[];
}

export interface CatalogState {
  schema: 1;
  /** Playlist URL prefix the state was loaded with; a different configuration invalidates it. */
  rawPrefix?: string;
  /** Commit the draft is based on. */
  baseSha: string;
  baseDate: string;
  loadedAt: string;
  baseManifest: Manifest;
  baseManifestText: string;
  /** playlistId -> original text at baseSha (null when the file does not exist yet). */
  baseTexts: Record<string, string | null>;
  baseDocs: Record<string, PlaylistDoc>;
  /** Working copy. */
  manifest: Manifest;
  docs: Record<string, PlaylistDoc>;
  /** Shared admin data (admin/*.json) at baseSha, its file texts (null = missing) and its working copy. */
  baseShared?: SharedData;
  baseSharedTexts?: Record<string, string | null>;
  shared?: SharedData;
}

/**
 * Set by the stream-check bot (english_telegram_bot, stream_checker.py) on an entry it disabled because the stream
 * did not work; the value is the date. Entries disabled by hand (without it) are checked too: the bot
 * updates their links and enables any entry whose stream works, so the mark only tells who disabled it. It stays an extra attribute, so it can be edited in the form.
 */
export const AUTO_OFF_ATTR = 'guraltv-auto-off';

export const KNOWN_ATTRIBUTES = [
  'tvg-id',
  'tvg-name',
  'tvg-logo',
  'group-title',
  'tvg-language',
  'tvg-country',
  'radio',
  'description',
] as const;

export interface EntryView {
  uid: string;
  playlistId: string;
  playlistName: string;
  playlistType: PlaylistType;
  position: number;
  type: ContentType;
  name: string;
  url: string;
  tvgId: string | null;
  tvgName: string | null;
  logo: string | null;
  group: string | null;
  language: string | null;
  country: string | null;
  description: string | null;
  userAgent: string | null;
  referrer: string | null;
  extraAttributes: Record<string, string>;
  disabled: boolean;
  /** Disabled by the stream-check bot (see AUTO_OFF_ATTR), not by hand. */
  autoDisabled: boolean;
  /** Date the bot disabled it (the attribute value); null when not disabled by the bot or without a date. */
  autoDisabledAt: string | null;
  stableKey: string;
  change: 'unchanged' | 'added' | 'modified';
}

export function playlistType(p: ManifestPlaylist | undefined): PlaylistType {
  const t = String(p?.type ?? '').toUpperCase();
  return t === 'TV' || t === 'RADIO' ? t : 'MIXED';
}

export function vlcOpt(entry: M3uEntry, key: string): string | null {
  for (const d of entry.directives) {
    const m = /^#EXTVLCOPT:([^=]+)=(.*)$/i.exec(d);
    if (m && m[1].trim().toLowerCase() === key) return m[2].trim() || null;
  }
  return null;
}

export function entryFingerprint(e: M3uEntry): string {
  const { raw: _r, ...rest } = e as CatalogEntry;
  const { uid: _u, ...content } = rest as CatalogEntry;
  return JSON.stringify(content);
}

export function isAutoDisabled(e: M3uEntry): boolean {
  return e.disabled && AUTO_OFF_ATTR in e.attributes;
}

export function toView(
  e: CatalogEntry,
  position: number,
  p: ManifestPlaylist,
  baseByUid: Map<string, CatalogEntry> | null,
): EntryView {
  const pType = playlistType(p);
  const type = classify(e, pType);
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(e.attributes)) {
    if (!(KNOWN_ATTRIBUTES as readonly string[]).includes(k)) extra[k] = v;
  }
  let change: EntryView['change'] = 'unchanged';
  if (baseByUid) {
    const base = baseByUid.get(e.uid);
    if (!base) change = 'added';
    else if (entryFingerprint(base) !== entryFingerprint(e)) change = 'modified';
  }
  return {
    uid: e.uid,
    playlistId: p.id,
    playlistName: p.name,
    playlistType: pType,
    position,
    type,
    name: e.name,
    url: e.url,
    tvgId: e.attributes['tvg-id'] || null,
    tvgName: e.attributes['tvg-name'] || null,
    logo: entryLogo(e),
    group: entryGroup(e),
    language: e.attributes['tvg-language'] || null,
    country: e.attributes['tvg-country'] || null,
    description: e.attributes['description'] || null,
    userAgent: vlcOpt(e, 'http-user-agent'),
    referrer: vlcOpt(e, 'http-referrer') ?? vlcOpt(e, 'http-referer'),
    extraAttributes: extra,
    disabled: e.disabled,
    autoDisabled: isAutoDisabled(e),
    autoDisabledAt: isAutoDisabled(e) ? e.attributes[AUTO_OFF_ATTR]?.trim() || null : null,
    stableKey: stableKey(e, type),
    change,
  };
}

function shortHash(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 12);
}

/**
 * Gives parsed entries admin ids. Entries that match an entry of `previous` (same stable key and
 * URL, then same stable key, then same URL) keep its uid; others get a deterministic id derived
 * from playlist + stable key, so reloading the same commit yields the same ids.
 */
export function assignUids(
  doc: M3uDocument,
  playlistId: string,
  pType: PlaylistType,
  previous: CatalogEntry[] = [],
): PlaylistDoc {
  const used = new Set<string>();
  const prev = previous.map((p) => ({ e: p, key: stableKey(p, classify(p, pType)) }));
  const take = (pred: (x: { e: CatalogEntry; key: string }) => boolean) => {
    const hit = prev.find((x) => !used.has(x.e.uid) && pred(x));
    return hit?.e.uid;
  };
  const entries = doc.entries.map((e) => {
    const key = stableKey(e, classify(e, pType));
    let uid = take((x) => x.key === key && x.e.url === e.url) ?? take((x) => x.key === key) ?? take((x) => x.e.url === e.url);
    if (!uid) {
      let n = 0;
      do uid = 'e' + shortHash(`${playlistId}|${key}|${n++}`);
      while (used.has(uid));
    }
    used.add(uid);
    return { ...e, uid };
  });
  return { header: doc.header, preamble: doc.preamble, trailer: doc.trailer, entries };
}

export function setAttr(attrs: Record<string, string>, key: string, value: string | null | undefined): Record<string, string> {
  const v = value?.trim();
  if (!v) {
    const { [key]: _drop, ...rest } = attrs;
    return rest;
  }
  return { ...attrs, [key]: v };
}

export function setVlcOpt(directives: string[], key: string, value: string | null | undefined): string[] {
  const rest = directives.filter((d) => {
    const m = /^#EXTVLCOPT:([^=]+)=/i.exec(d);
    return !(m && m[1].trim().toLowerCase() === key);
  });
  const v = value?.trim();
  return v ? [...rest, `#EXTVLCOPT:${key}=${v}`] : rest;
}

export interface EntryFields {
  name: string;
  url: string;
  group: string;
  tvgId?: string | null;
  tvgName?: string | null;
  logo?: string | null;
  language?: string | null;
  country?: string | null;
  description?: string | null;
  userAgent?: string | null;
  referrer?: string | null;
  extraAttributes?: Record<string, string>;
}

/** Applies form fields to an entry, preserving attribute order and unrelated attributes. */
export function applyFields(entry: CatalogEntry, f: Partial<EntryFields>): CatalogEntry {
  let attrs = { ...entry.attributes };
  if (f.tvgId !== undefined) attrs = setAttr(attrs, 'tvg-id', f.tvgId);
  if (f.tvgName !== undefined) attrs = setAttr(attrs, 'tvg-name', f.tvgName);
  if (f.logo !== undefined) {
    attrs = setAttr(attrs, 'tvg-logo', f.logo);
    if ('logo' in attrs) attrs = setAttr(attrs, 'logo', null);
  }
  if (f.group !== undefined) attrs = setAttr(attrs, 'group-title', f.group);
  if (f.language !== undefined) attrs = setAttr(attrs, 'tvg-language', f.language);
  if (f.country !== undefined) attrs = setAttr(attrs, 'tvg-country', f.country);
  if (f.description !== undefined) attrs = setAttr(attrs, 'description', f.description);
  if (f.extraAttributes) {
    for (const k of Object.keys(attrs)) {
      if (!(KNOWN_ATTRIBUTES as readonly string[]).includes(k) && !(k in f.extraAttributes)) delete attrs[k];
    }
    for (const [k, v] of Object.entries(f.extraAttributes)) attrs = setAttr(attrs, k.toLowerCase(), v);
  }
  let directives = entry.directives;
  if (f.group !== undefined) directives = directives.filter((d) => !/^#EXTGRP:/i.test(d));
  if (f.logo !== undefined) directives = directives.filter((d) => !/^#EXTIMG:/i.test(d));
  if (f.userAgent !== undefined) directives = setVlcOpt(directives, 'http-user-agent', f.userAgent);
  if (f.referrer !== undefined) {
    directives = setVlcOpt(directives, 'http-referer', null);
    directives = setVlcOpt(directives, 'http-referrer', f.referrer);
  }
  const next: CatalogEntry = {
    ...(touch(entry) as CatalogEntry),
    attributes: attrs,
    directives,
    name: f.name !== undefined ? f.name.trim() : entry.name,
    url: f.url !== undefined ? f.url.trim() : entry.url,
  };
  return entryFingerprint(next) === entryFingerprint(entry) ? entry : next;
}

/** Attribute order used by the existing catalog files. */
export function orderedAttributes(attrs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KNOWN_ATTRIBUTES) if (attrs[k]) out[k] = attrs[k];
  for (const [k, v] of Object.entries(attrs)) if (!(k in out) && v) out[k] = v;
  return out;
}
