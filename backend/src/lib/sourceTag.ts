import { createHash } from 'node:crypto';

/**
 * Attribute that remembers which source an entry was imported from (written to the M3U files, so the
 * playlist bot reads it too). Its value is sourceTag() of that source. An entry without it (added by hand,
 * from a file, or imported before the attribute existed) belongs to no particular source.
 */
export const SOURCE_ATTR = 'guraltv-src';

/**
 * Attribute that remembers the source's own category (its group-title) an entry was imported from: the catalog
 * replaces group-title with one of its fixed categories, so without it the playlist bot could only look a channel
 * up across the whole source and might take a namesake's stream from another category (a VPN-only or test one).
 * Written only for a link source and only when the source row has a category; an entry without it is looked up
 * in the categories remembered with the playlist's source.
 */
export const SOURCE_GROUP_ATTR = 'guraltv-src-group';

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

export function entrySourceGroup(e: { attributes: Record<string, string> }): string {
  return e.attributes[SOURCE_GROUP_ATTR]?.trim() ?? '';
}

/** A source category as it can be stored in an attribute (the M3U writer drops quotes and line breaks). */
export function attrSafeGroup(group: string): string {
  return group.replace(/["\r\n]/g, '').trim();
}
