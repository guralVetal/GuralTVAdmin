import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryForStation as categoryForTags, stationsToM3u } from '../../src/lib/radioBrowser.js';
import { parseM3u } from '../../src/lib/m3u.js';
import { login, setup } from '../helpers/app.js';

const st = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  stationuuid: id,
  name,
  url: `http://stream.example/${id}`,
  url_resolved: `http://stream.example/${id}`,
  favicon: '',
  tags: '',
  countrycode: 'UA',
  language: 'ukrainian',
  votes: 1,
  lastcheckok: 1,
  ...extra,
});

const UA = [st('u1', 'Radio Rock UA', { tags: 'rock,ukraine', votes: 50, favicon: 'https://logo.example/u1.png' }), st('u2', 'News UA', { tags: 'news', votes: 10 })];
const UK_LANG = [st('u2', 'News UA', { tags: 'news', votes: 10 }), st('u3', 'Abroad UA', { countrycode: 'PL', tags: 'pop', votes: 5 })];
const MISSPELT = [st('u4', 'Same Stream', { url_resolved: 'http://stream.example/u1', votes: 1 })]; // duplicate URL of u1
const EN: Record<string, unknown[]> = {
  US: [st('e1', 'Jazz US', { countrycode: 'US', tags: 'jazz', votes: 900 }), st('e2', 'Hits US', { countrycode: 'US', tags: 'top 40', votes: 100 })],
  GB: [st('e3', 'Talk GB', { countrycode: 'GB', tags: 'talk', votes: 500 })],
};

let server: http.Server;
let base = '';
const seen: { url: string; ua: string }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    seen.push({ url: req.url ?? '', ua: String(req.headers['user-agent']) });
    const json = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (u.pathname === '/json/stations/bycountrycodeexact/UA') return json(UA);
    if (u.pathname === '/json/stations/search') {
      const lang = u.searchParams.get('language');
      if (lang === 'ukrainian') return json(UK_LANG);
      if (lang === 'ukranian') return json(MISSPELT);
      if (lang === 'english') return json(EN[u.searchParams.get('countrycode') ?? ''] ?? []);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe('Radio Browser helpers', () => {
  it('maps tags to radio categories', () => {
    expect(categoryForTags('pop,rock')).toBe('Рок');
    expect(categoryForTags('news,talk')).toBe('Новини та розмовні');
    expect(categoryForTags('80s,pop')).toBe('Ретро');
    expect(categoryForTags('drum and bass')).toBe('Танцювальна та електронна');
    expect(categoryForTags('chillout')).toBe('Релакс і лаунж');
    expect(categoryForTags('top 40')).toBe('Поп');
    expect(categoryForTags('misc,variety')).toBe('Інше');
    expect(categoryForTags('')).toBe('Інше');
    expect(categoryForTags('christian,ukraine')).toBe('Релігійні');
    expect(categoryForTags('regional radio')).toBe('Регіональні');
    // No useful tags: the name decides, in Latin or Cyrillic.
    expect(categoryForTags('ukraine,music', 'Радіо ROKS 103.6')).toBe('Рок');
    expect(categoryForTags('', 'Єдині новини')).toBe('Новини та розмовні');
    expect(categoryForTags('ua', 'Радіо Relax 101.5')).toBe('Релакс і лаунж');
    expect(categoryForTags('', 'Хіт FM')).toBe('Поп');
    expect(categoryForTags('80s,pop,christian')).toBe('Релігійні');
    expect(categoryForTags('ukrainian rock')).toBe('Українська музика');
    expect(categoryForTags('classical,ambient')).toBe('Класична');
    expect(categoryForTags('hip hop,rnb')).toBe('Хіп-хоп і R&B');
    expect(categoryForTags('country,folk')).toBe('Кантрі та фолк');
    expect(categoryForTags('', 'Шлягер FM')).toBe('Шансон та естрада');
    expect(categoryForTags('', 'Rockabilly Dreams')).toBe('Інше'); // whole words only
  });

  it('writes stations in the catalog radio format', () => {
    const text = stationsToM3u([st('x"1', 'Bad\n"Name"', { favicon: 'javascript:alert(1)', tags: 'jazz' }) as never], 'en');
    const doc = parseM3u(text);
    expect(doc.issues).toEqual([]);
    expect(doc.entries).toHaveLength(1);
    const e = doc.entries[0];
    expect(e.name).toBe('Bad Name');
    expect(e.attributes).toMatchObject({ radio: 'true', 'group-title': 'Джаз і блюз', 'tvg-language': 'English', 'tvg-country': 'UA' });
    expect(e.attributes['tvg-logo']).toBeUndefined();
  });
});

describe('import from Radio Browser', () => {
  it('builds the Ukrainian preset, deduplicated and ordered by votes', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true', RADIO_BROWSER_SERVERS: base } });
    const api = await login(agent);
    const r = await api.post('/api/playlists/import/radio-browser', { preset: 'ua' }).expect(200);
    expect(r.body.stations).toBe(3); // u2 repeated, u4 has u1's stream URL
    expect(r.body.options).toEqual({ preset: 'ua', limit: 1000, countries: [] });
    const names = parseM3u(r.body.content).entries.map((e) => e.name);
    expect(names).toEqual(['Radio Rock UA', 'News UA', 'Abroad UA']);
    expect(seen.every((s) => s.ua.startsWith('GuralTVAdmin/'))).toBe(true);
    expect(seen.some((s) => s.url.includes('hidebroken=true') && s.url.includes('order=votes'))).toBe(true);
  });

  it('takes the English top N over the chosen countries and remembers the settings', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true', RADIO_BROWSER_SERVERS: base } });
    const api = await login(agent);
    await api.post('/api/playlists', { id: 'radio-en', name: 'Radio EN', type: 'RADIO' }).expect(201);
    const r = await api.post('/api/playlists/import/radio-browser', { preset: 'en', limit: 2, countries: ['us', 'GB'] }).expect(200);
    expect(parseM3u(r.body.content).entries.map((e) => e.name)).toEqual(['Jazz US', 'Talk GB']);

    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'radio-en', content: r.body.content }).expect(200);
    expect(prev.body.entries.every((e: { type: string; valid: boolean }) => e.type === 'RADIO' && e.valid)).toBe(true);
    // The categories picked are the source's own ones.
    const groups = [...new Set(prev.body.entries.map((e: { sourceGroup: string }) => e.sourceGroup))];
    await api
      .post('/api/playlists/import', { playlistId: 'radio-en', content: r.body.content, mode: 'merge', selected: [0, 1], groups, radioBrowser: r.body.options })
      .expect(200);
    const p = (await api.get('/api/playlists/radio-en').expect(200)).body;
    expect(p.items.map((e: { name: string }) => e.name).sort()).toEqual(['Jazz US', 'Talk GB']);
    expect(p.source).toMatchObject({ kind: 'radio-browser', radioBrowser: { preset: 'en', limit: 2, countries: ['US', 'GB'] } });
  });

  it('reports an unreachable directory and validates input', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true', RADIO_BROWSER_SERVERS: 'http://127.0.0.1:1' } });
    const api = await login(agent);
    expect((await api.post('/api/playlists/import/radio-browser', { preset: 'ua' }).expect(400)).body.error.message).toMatch(/not reachable/);
    await api.post('/api/playlists/import/radio-browser', { preset: 'xx' }).expect(400);
    await api.post('/api/playlists/import/radio-browser', { preset: 'en', countries: ['USA'] }).expect(400);
  });
});
