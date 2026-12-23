/**
 * Ports of the Android app's `ContentClassifier` and `StableKey` (com.guraltv.parser.m3u).
 * Keep them in sync: they decide which page (TV / Radio) an entry appears on and which key
 * the app uses for favorites and history.
 */
import { entryGroup, type M3uEntry } from './m3u.js';

export type ContentType = 'TV' | 'RADIO';
export type PlaylistType = 'TV' | 'RADIO' | 'MIXED';

const RADIO_WORDS = ['radio', 'радіо', 'радио', 'rádio', 'fm', 'am radio', 'online radio'];
const RADIO_GROUP_WORDS = [...RADIO_WORDS, 'music radio', 'станції', 'станции'];
const AUDIO_EXTENSIONS = ['.mp3', '.aac', '.aacp', '.ogg', '.oga', '.opus', '.flac', '.m4a', '.wma', '.pls'];
const AUDIO_URL_HINTS = ['icecast', 'shoutcast', ';stream', '/listen', 'radio', '/stream.mp3', 'audio', ':8000/', '/live.mp3'];
const VIDEO_EXTENSIONS = ['.ts', '.mpd', '.mp4', '.mkv', '.flv', '.avi', '.mov'];
const WORD_SPLIT = /[^\p{L}\p{N}]+/u;
const NON_ALNUM = /[^\p{L}\p{N}]+/gu;
const RADIO_THRESHOLD = 3;

function explicitType(entry: M3uEntry): ContentType | null {
  const a = entry.attributes;
  const radio = a['radio'];
  if (radio !== undefined && (radio.toLowerCase() === 'true' || radio === '1')) return 'RADIO';
  const declared = (a['tvg-type'] ?? a['type'] ?? a['media-type'])?.toLowerCase();
  if (declared === 'radio' || declared === 'audio') return 'RADIO';
  if (declared && ['tv', 'video', 'live', 'movie', 'series'].includes(declared)) return 'TV';
  return null;
}

export function radioScore(entry: M3uEntry): number {
  let score = 0;
  const group = (entryGroup(entry) ?? '').toLowerCase();
  const groupWords = new Set(group.split(WORD_SPLIT));
  if (RADIO_GROUP_WORDS.some((w) => groupWords.has(w) || (w.includes(' ') && group.includes(w)))) score += 3;
  const nameWords = new Set(entry.name.toLowerCase().split(WORD_SPLIT));
  if (RADIO_WORDS.some((w) => nameWords.has(w))) score += 2;
  const lowerUrl = entry.url.toLowerCase();
  const path = lowerUrl.split('?')[0];
  if (AUDIO_EXTENSIONS.some((e) => path.endsWith(e))) score += 3;
  else if (AUDIO_URL_HINTS.some((h) => lowerUrl.includes(h))) score += 2;
  if (VIDEO_EXTENSIONS.some((e) => path.endsWith(e))) score -= 3;
  if (path.endsWith('.m3u8')) score -= 1;
  const tvgId = entry.attributes['tvg-id']?.trim();
  if (tvgId && tvgId.includes('.')) score -= 1;
  return score;
}

export function classify(entry: M3uEntry, declared?: PlaylistType | null): ContentType {
  if (declared === 'TV') return 'TV';
  if (declared === 'RADIO') return 'RADIO';
  const explicit = explicitType(entry);
  if (explicit) return explicit;
  return radioScore(entry) >= RADIO_THRESHOLD ? 'RADIO' : 'TV';
}

export function normalizeName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(NON_ALNUM, '');
}

/** Identifier the Android app attaches favorites and history to. */
export function stableKey(entry: M3uEntry, type: ContentType): string {
  const prefix = type === 'RADIO' ? 'radio' : 'tv';
  const tvgId = entry.attributes['tvg-id']?.trim();
  if (tvgId) return `${prefix}:id:${tvgId.toLowerCase()}`;
  const name = normalizeName(entry.attributes['tvg-name']?.trim() || entry.name);
  if (name) return `${prefix}:name:${name}`;
  return `${prefix}:url:${entry.url.trim().toLowerCase()}`;
}

/**
 * What an import matches a channel by: its name and its tag (tvg-id) together. Names compare without case,
 * spaces and punctuation; the tag without case ('' when there is none, so two untagged entries match by name).
 */
export function importKey(entry: M3uEntry): string {
  const tag = entry.attributes['tvg-id']?.trim().toLowerCase() ?? '';
  return `${normalizeName(entry.name)}\u0000${tag}`;
}

/** importKey as stored in admin/import-rejected.json ("name|tag"); null for an entry with neither a usable name nor a tag. */
export function rejectionKey(entry: M3uEntry): string | null {
  const key = importKey(entry).replace('\u0000', '|');
  return key === '|' ? null : key;
}

/** Suggests an iptv-org style tvg-id ("ChannelName.ua") for a new entry. */
export function suggestTvgId(name: string, country?: string | null): string {
  const base = transliterate(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
  const translit = base || 'Channel';
  const cc = (country ?? 'ua').trim().toLowerCase().slice(0, 2) || 'ua';
  return `${translit}.${cc}`;
}

const UA_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch',
  ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ё: 'io', ъ: '',
};

function transliterate(s: string): string {
  return [...s]
    .map((ch) => {
      const lower = ch.toLowerCase();
      const t = UA_MAP[lower];
      if (t === undefined) return ch;
      return ch !== lower && t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
    })
    .join('');
}
