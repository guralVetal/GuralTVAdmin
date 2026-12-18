import { createHash } from 'node:crypto';

/**
 * Attribute that remembers which source an entry was imported from (written to the M3U files, so the
 * playlist bot reads it too). Its value is sourceTag() of that source. An entry without it (added by hand,
 * from a file, or imported before the attribute existed) belongs to no particular source.
 */
export const SOURCE_ATTR = 'guraltv-src';

/**
 * Short stable id of an import source: "radio-browser" for the Radio Browser directory (its stations are
 * matched by rb-uuid anyway), otherwise the first 12 hex digits of sha256 of the link. The bot
 * (playlist_updater.source_tag) computes the same value.
 */
export function sourceTag(origin: { kind?: string; url: string }): string {
  if (origin.kind === 'radio-browser') return 'radio-browser';
  return createHash('sha256').update(origin.url.trim(), 'utf8').digest('hex').slice(0, 12);
}

export function entrySourceTag(e: { attributes: Record<string, string> }): string {
  return e.attributes[SOURCE_ATTR]?.trim() ?? '';
}
