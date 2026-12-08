import { promises as dns } from 'node:dns';
import { z } from 'zod';
import { DEFAULT_CATEGORY } from './m3u.js';

/**
 * Radio Browser (https://www.radio-browser.info) client: turns a preset ("Ukrainian" / "English-language")
 * into an M3U document that goes through the normal import preview, so the admin reviews every station
 * before it reaches a playlist.
 *
 * API etiquette (https://api.radio-browser.info): a descriptive User-Agent, servers discovered via DNS
 * and tried in random order, falling back to the next one when a request fails.
 */

export const RB_USER_AGENT = 'GuralTVAdmin/1.0 (+catalog admin)';
const FALLBACK_SERVERS = ['https://de1.api.radio-browser.info'];
const SERVER_CACHE_MS = 60 * 60_000;
export const RB_DEFAULT_EN_COUNTRIES = ['US', 'GB', 'CA', 'AU', 'IE'];

export const radioBrowserOptions = z.object({
  preset: z.enum(['ua', 'en']),
  /** At most this many stations, the most voted first. */
  limit: z.number().int().min(1).max(1000).optional(),
  /** English preset only: ISO country codes to take stations from (empty = any country). */
  countries: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)).max(30).optional(),
});
export type RadioBrowserOptions = z.infer<typeof radioBrowserOptions>;

/** Fills the defaults so what is stored and shown is exactly what was fetched. */
export function normaliseRbOptions(o: RadioBrowserOptions): Required<RadioBrowserOptions> {
  return o.preset === 'ua'
    ? { preset: 'ua', limit: o.limit ?? 1000, countries: [] }
    : { preset: 'en', limit: o.limit ?? 200, countries: [...new Set(o.countries ?? RB_DEFAULT_EN_COUNTRIES)] };
}

export interface RbStation {
  stationuuid: string;
  name: string;
  url: string;
  url_resolved?: string;
  favicon?: string;
  tags?: string;
  countrycode?: string;
  language?: string;
  codec?: string;
  bitrate?: number;
  votes?: number;
  lastcheckok?: number;
}

type Fetcher = (url: string, o: { timeoutMs: number; maxBytes: number; allowPrivate?: boolean; userAgent?: string; accept?: string }) => Promise<{ text: string }>;

export interface RadioBrowserDeps {
  fetcher: Fetcher;
  allowPrivate?: boolean;
  /** Origins to query, e.g. https://de1.api.radio-browser.info. Defaults to DNS discovery. */
  servers?: () => Promise<string[]>;
}

let cachedServers: { at: number; list: string[] } | null = null;

/** SRV record first, then the all.api round-robin name (reverse-resolved), then a known server. */
export async function discoverServers(): Promise<string[]> {
  if (cachedServers && Date.now() - cachedServers.at < SERVER_CACHE_MS) return cachedServers.list;
  let names: string[] = [];
  try {
    names = (await dns.resolveSrv('_api._tcp.radio-browser.info')).map((r) => r.name);
  } catch {
    try {
      const ips = await dns.lookup('all.api.radio-browser.info', { all: true });
      const rev = await Promise.all(ips.map((ip) => dns.reverse(ip.address).then((n) => n[0]).catch(() => null)));
      names = rev.filter((n): n is string => !!n && n.endsWith('.radio-browser.info'));
    } catch {
      /* fall back below */
    }
  }
  const list = names.length ? [...new Set(names.map((n) => `https://${n.replace(/\.$/, '')}`))] : FALLBACK_SERVERS;
  cachedServers = { at: Date.now(), list };
  return list;
}

function shuffle<T>(a: T[]): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class RadioBrowserError extends Error {}

async function getJson<T>(deps: RadioBrowserDeps, servers: string[], path: string): Promise<{ data: T; server: string }> {
  let last: unknown = null;
  for (const server of servers) {
    try {
      const { text } = await deps.fetcher(server + path, { timeoutMs: 30_000, maxBytes: 20 * 1024 * 1024, allowPrivate: deps.allowPrivate, userAgent: RB_USER_AGENT, accept: 'application/json' });
      return { data: JSON.parse(text) as T, server };
    } catch (e) {
      last = e;
    }
  }
  throw new RadioBrowserError(`Radio Browser is not reachable: ${last instanceof Error ? last.message : String(last)}`);
}

/** Whole words or phrases (any script), so "rock" matches "pop rock" but not "rockabilly"-like stems by accident. */
const words = (...w: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${w.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

/**
 * Category rules, first match wins. Tags are tried first; many stations have none or only "ukraine,music",
 * so the station name is tried next. Everything else lands in "Інше".
 */
const CATEGORY_RULES: [string, RegExp][] = [
  ['Новини', words('news', 'talk', 'information', 'sports?', 'politics', 'current affairs', 'npr', 'новини', 'інформ\\p{L}*', 'informator', 'nv')],
  ['Релігійні', words('christian', 'religion', 'religious', 'catholic', 'evangelical', 'gospel', 'word of god', 'church', 'християнськ\\p{L}*', 'церк\\p{L}*')],
  ['Ретро', words('oldies', 'retro', 'classic hits', 'golden', 'gold', 'nostalgi[ae]', '(?:19)?[5-9]0s', 'ретро', 'ностальжі', 'мелодія')],
  ['Рок', words('rock', 'roks', 'metal', 'punk', 'grunge', 'alternative', 'indie', 'рок')],
  ['Електронна', words('electronic', 'electro', 'house', 'techno', 'trance', 'edm', 'dnb', 'drum (?:and|n|&) bass', 'dubstep', 'synthwave', 'deep', 'phonk')],
  ['Релакс і джаз', words('jazz', 'chill', 'chillout', 'lounge', 'relax', 'relaxing', 'ambient', 'classical', 'classic', 'smooth', 'blues', 'easy listening', 'soul', 'instrumental', 'джаз', 'релакс', 'класика')],
  ['Поп і танцювальна', words('pop', 'dance', 'hits?', 'top ?40', 'charts?', 'disco', 'r&b', 'rnb', 'hip ?hop', 'rap', 'trap', 'adult contemporary', 'kiss fm', 'хіт\\p{L}*', 'поп')],
  ['Українська', words('україномовне', 'ukrainian music', 'українська музика', 'народне')],
  ['Регіональні', words('regional radio', 'regional', 'local')],
];
export const RB_FALLBACK_CATEGORY = DEFAULT_CATEGORY;

export function categoryForStation(tags: string | undefined, name = ''): string {
  const list = (tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  for (const [category, re] of CATEGORY_RULES) if (list.some((t) => re.test(t))) return category;
  for (const [category, re] of CATEGORY_RULES) if (re.test(name)) return category;
  return RB_FALLBACK_CATEGORY;
}

const clean = (v: string | undefined) => (v ?? '').replace(/[\r\n"]+/g, ' ').replace(/\s+/g, ' ').trim();
const isHttp = (u: string) => /^https?:\/\/\S+$/i.test(u);

/** Stations of a preset, deduplicated and ordered by votes (most voted first), capped at `limit`. */
export async function fetchStations(deps: RadioBrowserDeps, opts: RadioBrowserOptions) {
  const o = normaliseRbOptions(opts);
  const servers = shuffle(await (deps.servers ?? discoverServers)());
  const common = `hidebroken=true&order=votes&reverse=true&limit=${o.limit}`;
  const paths =
    o.preset === 'ua'
      ? [
          `/json/stations/bycountrycodeexact/UA?${common}`,
          `/json/stations/search?language=ukrainian&${common}`,
          `/json/stations/search?language=ukranian&${common}`, // a common misspelling in the directory
        ]
      : o.countries.length
        ? o.countries.map((c) => `/json/stations/search?language=english&countrycode=${c}&${common}`)
        : [`/json/stations/search?language=english&${common}`];
  let server = '';
  const lists: RbStation[][] = [];
  for (const p of paths) {
    const r = await getJson<RbStation[]>(deps, servers, p);
    if (!Array.isArray(r.data)) throw new RadioBrowserError('Radio Browser returned an unexpected answer');
    server = r.server;
    lists.push(r.data);
  }
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const stations = lists
    .flat()
    .sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0))
    .filter((s) => {
      const url = (s.url_resolved || s.url || '').trim();
      if (!s.stationuuid || !clean(s.name) || !isHttp(url) || s.lastcheckok === 0) return false;
      if (seenIds.has(s.stationuuid) || seenUrls.has(url.toLowerCase())) return false;
      seenIds.add(s.stationuuid);
      seenUrls.add(url.toLowerCase());
      return true;
    })
    .slice(0, o.limit);
  return { stations, server, options: o };
}

/** The stations as an M3U document in the catalog's radio format; rb-uuid keeps the directory identity. */
export function stationsToM3u(stations: RbStation[], preset: RadioBrowserOptions['preset']): string {
  const language = preset === 'ua' ? 'Ukrainian' : 'English';
  const lines = ['#EXTM3U'];
  for (const s of stations) {
    const name = clean(s.name);
    const attrs: [string, string][] = [['tvg-name', name]];
    const logo = clean(s.favicon);
    if (isHttp(logo)) attrs.push(['tvg-logo', logo]);
    attrs.push(['group-title', categoryForStation(s.tags, name)], ['tvg-language', language]);
    if (/^[A-Z]{2}$/i.test(s.countrycode ?? '')) attrs.push(['tvg-country', s.countrycode!.toUpperCase()]);
    attrs.push(['radio', 'true'], ['rb-uuid', clean(s.stationuuid)]);
    lines.push(`#EXTINF:-1 ${attrs.map(([k, v]) => `${k}="${v}"`).join(' ')},${name}`, (s.url_resolved || s.url).trim());
  }
  return lines.join('\n') + '\n';
}
