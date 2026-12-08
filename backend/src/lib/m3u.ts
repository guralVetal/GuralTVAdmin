/**
 * M3U parser / generator for the GuralTV catalog.
 *
 * Mirrors the tolerant behaviour of the Android `M3uParser` (attribute syntax, #EXTGRP, #EXTIMG,
 * #EXTVLCOPT, Kodi `url|Header=..` suffixes, plain URL lists) and additionally keeps everything
 * needed to write a file back without losing information:
 *   - attribute order and unknown attributes,
 *   - extra directive lines that belong to an entry,
 *   - the original raw lines of each entry (an untouched entry is written back byte-for-byte),
 *   - disabled entries, stored as `#GURALTV-DISABLED <line>` comments (ignored by the app and CI).
 */

export const DISABLED_PREFIX = '#GURALTV-DISABLED ';
export const STREAM_SCHEMES = ['http', 'https', 'rtsp', 'rtmp', 'rtmps'];
/** Schemes accepted by the catalog CI (`tools/update_manifest.py`). */
export const CATALOG_STREAM_SCHEMES = ['http', 'https', 'rtsp', 'rtmp'];

export interface M3uEntry {
  /** Duration token as written after `#EXTINF:` (usually `-1`). */
  duration: string;
  /** Lower-cased attribute keys in their original order. */
  attributes: Record<string, string>;
  name: string;
  /** Stream URL without Kodi header suffix. */
  url: string;
  /** Kodi style `|User-Agent=..` suffix (without the pipe), kept verbatim. */
  urlSuffix?: string;
  /** Other directive lines attached to the entry (#EXTVLCOPT, #EXTGRP, #EXTIMG, ...). */
  directives: string[];
  disabled: boolean;
  /** Original lines; when present the entry is emitted exactly like this. Cleared on edit. */
  raw?: string[];
}

export interface M3uIssue {
  line: number;
  message: string;
  text: string;
}

export interface M3uDocument {
  /** Raw `#EXTM3U ...` header line, or null if the source had none. */
  header: string | null;
  headerAttributes: Record<string, string>;
  /** Comment lines between the header and the first entry, kept verbatim. */
  preamble: string[];
  entries: M3uEntry[];
  /** Lines after the last entry that belong to no entry, kept verbatim. */
  trailer: string[];
  issues: M3uIssue[];
}

const BOM = '﻿';
const ATTRIBUTE_REGEX = /([A-Za-z0-9_\-:.]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s",]+))/g;

export function parseAttributes(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of text.matchAll(ATTRIBUTE_REGEX)) {
    const key = m[1].toLowerCase();
    const value = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!(key in result)) result[key] = value;
  }
  return result;
}

function findNameSeparator(body: string): number {
  let inQuotes = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (c === ',' && !inQuotes) return i;
  }
  return -1;
}

export function urlScheme(url: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

export function isAllowedStreamUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || /[\s\u0000-\u001f]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    const scheme = u.protocol.replace(':', '').toLowerCase();
    return STREAM_SCHEMES.includes(scheme) && !!u.hostname;
  } catch {
    return false;
  }
}

export function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

interface Pending {
  duration: string;
  attributes: Record<string, string>;
  name: string;
  directives: string[];
  raw: string[];
  disabled: boolean;
  line: number;
}

/** Category given to entries that have none (imports, bulk fix of uncategorized entries). */
export const DEFAULT_CATEGORY = 'Інше';

export function parseM3u(input: string): M3uDocument {
  const text = input.startsWith(BOM) ? input.slice(1) : input;
  const lines = text.split(/\r?\n/);
  const doc: M3uDocument = { header: null, headerAttributes: {}, preamble: [], entries: [], trailer: [], issues: [] };
  let firstContent = true;
  let pending: Pending | null = null;
  let loose: { directives: string[]; raw: string[]; disabled: boolean } = { directives: [], raw: [], disabled: false };

  const flushPendingWithoutUrl = () => {
    if (pending) {
      doc.issues.push({ line: pending.line, message: '#EXTINF without a stream URL', text: pending.raw[0] });
      pending = null;
    }
  };

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    let line = rawLine.trim();
    if (line.startsWith(BOM)) line = line.slice(1);
    if (!line) return;

    if (firstContent) {
      firstContent = false;
      if (/^#EXTM3U/i.test(line)) {
        doc.header = rawLine;
        doc.headerAttributes = parseAttributes(line.slice(7));
        return;
      }
    }

    let disabled = false;
    let content = line;
    if (line.startsWith(DISABLED_PREFIX.trim())) {
      disabled = true;
      content = line.slice(DISABLED_PREFIX.trim().length).trim();
      if (!content) return;
    }

    if (/^#EXTINF/i.test(content)) {
      flushPendingWithoutUrl();
      const body = content.includes(':') ? content.slice(content.indexOf(':') + 1) : '';
      const comma = findNameSeparator(body);
      const meta = comma >= 0 ? body.slice(0, comma) : body;
      const name = comma >= 0 ? body.slice(comma + 1).trim() : '';
      const durationToken = meta.trimStart().split(/\s/)[0] ?? '-1';
      pending = {
        duration: durationToken || '-1',
        attributes: parseAttributes(meta.trimStart().slice(durationToken.length)),
        name,
        directives: loose.directives,
        raw: [...loose.raw, rawLine],
        disabled: disabled || loose.disabled,
        line: lineNo,
      };
      loose = { directives: [], raw: [], disabled: false };
      return;
    }

    if (content.startsWith('#')) {
      const isDirective = /^#(EXTGRP|EXTIMG|EXTVLCOPT|KODIPROP|EXTHTTP):/i.test(content);
      if (pending) {
        pending.raw.push(rawLine);
        pending.directives.push(content);
      } else if (isDirective) {
        loose.directives.push(content);
        loose.raw.push(rawLine);
        loose.disabled = loose.disabled || disabled;
      } else if (doc.entries.length === 0) {
        doc.preamble.push(rawLine);
      } else {
        // A comment between entries: attach to the next entry so it survives round trips.
        loose.directives.push(content);
        loose.raw.push(rawLine);
      }
      return;
    }

    // URL line
    const pipe = content.indexOf('|');
    const url = (pipe >= 0 ? content.slice(0, pipe) : content).trim();
    const urlSuffix = pipe >= 0 ? content.slice(pipe + 1) : undefined;
    const p: Pending = pending ?? {
      duration: '-1',
      attributes: {},
      name: '',
      directives: loose.directives,
      raw: [...loose.raw],
      disabled: loose.disabled,
      line: lineNo,
    };
    pending = null;
    loose = { directives: [], raw: [], disabled: false };
    if (!isAllowedStreamUrl(url)) {
      doc.issues.push({ line: lineNo, message: 'Unsupported or invalid stream URL', text: content });
      return;
    }
    const name = p.name || p.attributes['tvg-name'] || fallbackName(url);
    doc.entries.push({
      duration: p.duration,
      attributes: p.attributes,
      name,
      url,
      urlSuffix,
      directives: p.directives,
      disabled: p.disabled || disabled,
      raw: [...p.raw, rawLine],
    });
  });
  flushPendingWithoutUrl();
  doc.trailer.push(...loose.raw);
  return doc;
}

function fallbackName(url: string): string {
  const path = url.split('?')[0].replace(/\/+$/, '');
  return path.slice(path.lastIndexOf('/') + 1) || url;
}

/** Group as the Android app sees it: group-title attribute, otherwise #EXTGRP. */
export function entryGroup(entry: M3uEntry): string | null {
  const g = entry.attributes['group-title']?.trim();
  if (g) return g;
  const grp = entry.directives.find((d) => /^#EXTGRP:/i.test(d));
  const v = grp?.slice(grp.indexOf(':') + 1).trim();
  return v || null;
}

export function entryLogo(entry: M3uEntry): string | null {
  const l = entry.attributes['tvg-logo']?.trim() || entry.attributes['logo']?.trim();
  if (l) return l;
  const img = entry.directives.find((d) => /^#EXTIMG:/i.test(d));
  return img?.slice(img.indexOf(':') + 1).trim() || null;
}

function sanitizeAttr(value: string): string {
  return value.replace(/["\r\n]/g, '').trim();
}

function sanitizeName(value: string): string {
  return value.replace(/[\r\n]/g, ' ').trim();
}

export function entryLines(entry: M3uEntry): string[] {
  if (entry.raw) return entry.raw;
  const attrs = Object.entries(entry.attributes)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${k}="${sanitizeAttr(String(v))}"`)
    .join(' ');
  const extinf = `#EXTINF:${entry.duration || '-1'}${attrs ? ' ' + attrs : ''},${sanitizeName(entry.name)}`;
  const urlLine = entry.urlSuffix ? `${entry.url.trim()}|${entry.urlSuffix}` : entry.url.trim();
  const lines = [extinf, ...entry.directives, urlLine];
  return entry.disabled ? lines.map((l) => DISABLED_PREFIX + l) : lines;
}

/** Serialises a document; LF line endings and a trailing newline, like the catalog files. */
export function generateM3u(doc: Pick<M3uDocument, 'header' | 'preamble' | 'entries'> & { trailer?: string[] }): string {
  const out: string[] = [doc.header ?? '#EXTM3U', ...doc.preamble];
  for (const e of doc.entries) out.push(...entryLines(e));
  out.push(...(doc.trailer ?? []));
  return out.join('\n') + '\n';
}

/** Marks an entry as modified so it is regenerated instead of copied verbatim. */
export function touch(entry: M3uEntry): M3uEntry {
  const { raw: _raw, ...rest } = entry;
  return rest;
}
