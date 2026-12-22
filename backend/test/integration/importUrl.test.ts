import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';

const M3U = '#EXTM3U\n#EXTINF:-1 tvg-id="UrlOne.ua" group-title="Новини",Url One\nhttps://example.com/one.m3u8\n#EXTINF:-1 group-title="Новини",Url Two\nhttps://example.com/two.m3u8\n';
let server: http.Server;
let base = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/list.m3u') return void res.writeHead(200, { 'content-type': 'audio/x-mpegurl' }).end('﻿' + M3U);
    if (req.url === '/moved') return void res.writeHead(302, { location: '/list.m3u' }).end();
    if (req.url === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body>Login</body></html>');
    if (req.url === '/cp1251') return void res.writeHead(200, { 'content-type': 'text/plain; charset=windows-1251' }).end(Buffer.from([0x23, 0x45, 0x58, 0x54, 0x49, 0x4e, 0x46, 0x3a, 0x2d, 0x31, 0x2c, 0xd2, 0xc5, 0xd1, 0xd2, 0x0a, 0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f, 0x2f, 0x78, 0x2f, 0x0a]));
    if (req.url === '/huge') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      const chunk = Buffer.alloc(1024 * 1024, 0x41);
      let n = 0;
      const pump = () => { while (n < 25 && res.write(chunk)) n++; if (n >= 25) res.end(); else res.once('drain', () => { n++; pump(); }); };
      return pump();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe('import from a link', () => {
  it('downloads, previews and imports a playlist, remembering its source', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true' } });
    const api = await login(agent);
    const f = await api.post('/api/playlists/import/fetch', { url: `${base}/moved` }).expect(200);
    expect(f.body.filename).toBe('list.m3u');
    expect(f.body.finalUrl).toBe(`${base}/list.m3u`);
    expect(f.body.content.startsWith('#EXTM3U')).toBe(true); // BOM stripped

    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content: f.body.content }).expect(200);
    expect(prev.body.summary.total).toBe(2);
    const sourceUrl = `${base}/moved`;
    await api.post('/api/playlists/import', { playlistId: 'default-tv', content: f.body.content, mode: 'merge', selected: [0, 1], sourceUrl }).expect(200);

    const p = await api.get('/api/playlists/default-tv').expect(200);
    expect(p.body.source.url).toBe(sourceUrl);
    expect(p.body.items.some((e: { name: string }) => e.name === 'Url One')).toBe(true);
  });

  it('replaces only the chosen categories and remembers them with the link', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const pid = 'default-tv';
    const row = (name: string, group: string, url: string) => `#EXTINF:-1 tvg-id="${name}.ua" group-title="${group}",${name}\n${url}\n`;
    const first = '#EXTM3U\n' + row('Sport One', 'Спорт', 'https://s.example/1.m3u8') + row('Kino One', 'Кіно', 'https://k.example/1.m3u8');
    await api.post('/api/playlists/import', { playlistId: pid, content: first, mode: 'merge', selected: [0, 1] }).expect(200);
    const before = (await api.get(`/api/playlists/${pid}`).expect(200)).body.items.length;

    // The admin picks the source's own categories; replacing clears the catalog categories they map to
    // (Кіно → Фільми, Музика → Музичні). Source moved on: sport changed, kino changed, a new category appeared.
    // Only sport is picked.
    const next = '#EXTM3U\n' + row('Sport Two', 'Спорт', 'https://s.example/2.m3u8') + row('Kino Two', 'Кіно', 'https://k.example/2.m3u8') + row('Music', 'Музика', 'https://m.example/1.m3u8');
    const prev = await api.post('/api/playlists/import/preview', { playlistId: pid, content: next }).expect(200);
    expect(prev.body.currentCategories['Спорт']).toBe(1);
    const body = { playlistId: pid, content: next, mode: 'replace-groups', selected: [0], groups: ['Спорт'], sourceUrl: 'https://src.example/list.m3u' };
    await api.post('/api/playlists/import', body).expect(400); // needs confirmation
    await api.post('/api/playlists/import', { ...body, confirmReplace: true, groups: [] }).expect(400); // needs categories
    const res = await api.post('/api/playlists/import', { ...body, confirmReplace: true }).expect(200);
    expect(res.body).toMatchObject({ added: 1, removed: 1 });

    const p = (await api.get(`/api/playlists/${pid}`).expect(200)).body;
    const names = p.items.map((e: { name: string }) => e.name);
    expect(names).toContain('Sport Two');
    expect(names).not.toContain('Sport One');
    expect(names).toContain('Kino One'); // other categories untouched
    expect(names).not.toContain('Music');
    expect(p.items.length).toBe(before);
    expect(p.source).toMatchObject({ url: 'https://src.example/list.m3u', groups: ['Спорт'] });
    expect(p.source.knownGroups.sort()).toEqual(['Кіно', 'Музика', 'Спорт'].sort());

    // Picking every category is stored as "all" (no groups list).
    await api.post('/api/playlists/import', { ...body, mode: 'merge', selected: [2], groups: ['Спорт', 'Кіно', 'Музика'] }).expect(200);
    const again = (await api.get(`/api/playlists/${pid}`).expect(200)).body.source;
    expect(again.groups).toBeUndefined();
  });

  it('replaces the catalog category a picked source category maps to and imports only its entries', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const pid = 'default-tv';
    const row = (name: string, group: string, url: string) => `#EXTINF:-1 tvg-id="${name}.ua" group-title="${group}",${name}\n${url}\n`;
    await api.post('/api/playlists/import', { playlistId: pid, content: '#EXTM3U\n' + row('Kino One', 'Кіно', 'https://k.example/1.m3u8'), mode: 'merge', selected: [0] }).expect(200);
    const next = '#EXTM3U\n' + row('Kino Two', 'Кіно', 'https://k.example/2.m3u8') + row('Sport Two', 'Спорт', 'https://s.example/2.m3u8');
    const prev = await api.post('/api/playlists/import/preview', { playlistId: pid, content: next }).expect(200);
    expect(prev.body.entries.map((e: { sourceGroup: string; group: string }) => [e.sourceGroup, e.group])).toEqual([['Кіно', 'Фільми'], ['Спорт', 'Спорт']]);
    // Row 1 is outside the picked source category, so it is not imported even if listed.
    const res = await api.post('/api/playlists/import', { playlistId: pid, content: next, mode: 'replace-groups', confirmReplace: true, selected: [0, 1], groups: ['Кіно'] }).expect(200);
    expect(res.body).toMatchObject({ added: 1, removed: 1 });
    const names = (await api.get(`/api/playlists/${pid}`).expect(200)).body.items.map((e: { name: string }) => e.name);
    expect(names).toContain('Kino Two');
    expect(names).not.toContain('Kino One');
    expect(names).not.toContain('Sport Two');
  });

  it('marks imported channels with their source and does not let another source take them over unasked', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const pid = 'default-tv';
    const row = (name: string, url: string) => `#EXTINF:-1 tvg-id="${name}.ua" group-title="Новини",${name}\n${url}\n`;
    const A = 'https://a.example/list.m3u';
    const B = 'https://b.example/list.m3u';
    const tagA = createHash('sha256').update(A).digest('hex').slice(0, 12);
    const tagB = createHash('sha256').update(B).digest('hex').slice(0, 12);
    const draft = async () =>
      (await api.get(`/api/playlists/${pid}/export`).buffer(true).parse((res, cb) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => cb(null, data));
      }).expect(200)).body as string;

    // A channel added from a file belongs to no source; importing A with the same stream marks it as A's.
    await api.post('/api/playlists/import', { playlistId: pid, content: '#EXTM3U\n' + row('Legacy', 'https://a.example/legacy.m3u8'), mode: 'merge', selected: [0] }).expect(200);
    expect(await draft()).not.toMatch(/Legacy.ua"[^\n]*guraltv-src/);
    const fromA = '#EXTM3U\n' + row('Shared', 'https://a.example/shared.m3u8') + row('Legacy', 'https://a.example/legacy.m3u8');
    const r1 = await api.post('/api/playlists/import', { playlistId: pid, content: fromA, mode: 'merge', selected: [0, 1], updateUrls: true, sourceUrl: A }).expect(200);
    expect(r1.body).toMatchObject({ added: 1, tagged: 1 });
    let text = await draft();
    expect(text).toContain(`tvg-id="Shared.ua" group-title="Новини" guraltv-src="${tagA}" guraltv-src-group="Новини",Shared`);
    expect(text).toContain(`guraltv-src="${tagA}" guraltv-src-group="Новини",Legacy`);

    // Source B has the same channel with another stream: the preview says it belongs to another source,
    // and it is left alone unless picked.
    const fromB = '#EXTM3U\n' + row('Shared', 'https://b.example/shared.m3u8') + row('Only B', 'https://b.example/only.m3u8');
    const prev = await api.post('/api/playlists/import/preview', { playlistId: pid, content: fromB, sourceUrl: B }).expect(200);
    expect(prev.body.entries[0].duplicateOf.match).toBe('other-source');
    expect(prev.body.summary.urlChanges).toBe(0);
    // The same content from A itself would be an ordinary URL update.
    const prevA = await api.post('/api/playlists/import/preview', { playlistId: pid, content: fromB, sourceUrl: A }).expect(200);
    expect(prevA.body.entries[0].duplicateOf.match).toBe('identity');

    await api.post('/api/playlists/import', { playlistId: pid, content: fromB, mode: 'merge', selected: [1], updateUrls: true, sourceUrl: B }).expect(200);
    text = await draft();
    expect(text).toContain('https://a.example/shared.m3u8');
    expect(text).toContain(`guraltv-src="${tagB}" guraltv-src-group="Новини",Only B`);

    // Picked explicitly, it is updated and moves to source B.
    const r2 = await api.post('/api/playlists/import', { playlistId: pid, content: fromB, mode: 'merge', selected: [0], updateUrls: true, sourceUrl: B }).expect(200);
    expect(r2.body).toMatchObject({ updated: 1 });
    text = await draft();
    expect(text).toContain('https://b.example/shared.m3u8');
    expect(text).toContain(`guraltv-src="${tagB}" guraltv-src-group="Новини",Shared`);
  });

  it('remembers the source category of channels imported from a link', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const pid = 'default-tv';
    const A = 'https://a.example/list.m3u';
    const tagA = createHash('sha256').update(A).digest('hex').slice(0, 12);
    const row = (name: string, group: string, url: string) => `#EXTINF:-1 tvg-id="${name}.ua"${group ? ` group-title="${group}"` : ''},${name}\n${url}\n`;
    const draft = async () =>
      (await api.get(`/api/playlists/${pid}/export`).buffer(true).parse((res, cb) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => cb(null, data));
      }).expect(200)).body as string;
    const line = (text: string, name: string) => text.split('\n').find((l) => l.endsWith(`,${name}`)) ?? '';

    // A file upload sets no marks; a row without a category gets only the source mark.
    await api.post('/api/playlists/import', { playlistId: pid, content: '#EXTM3U\n' + row('Legacy', 'Спорт 🏆', 'https://a.example/legacy.m3u8'), mode: 'merge', selected: [0] }).expect(200);
    expect(line(await draft(), 'Legacy')).not.toMatch(/guraltv-src/);

    const content = '#EXTM3U\n' + row('Sport', 'SPORT 🏆', 'https://a.example/sport.m3u8') + row('Plain', '', 'https://a.example/plain.m3u8') + row('Legacy', 'Спорт 🏆', 'https://a.example/legacy.m3u8');
    const r = await api.post('/api/playlists/import', { playlistId: pid, content, mode: 'merge', selected: [0, 1, 2], sourceUrl: A }).expect(200);
    expect(r.body).toMatchObject({ added: 2, tagged: 1 });
    let text = await draft();
    expect(line(text, 'Sport')).toContain(`guraltv-src="${tagA}" guraltv-src-group="SPORT 🏆"`);
    expect(line(text, 'Sport')).toContain('group-title="Спорт"'); // the catalog category is still the fixed one
    expect(line(text, 'Plain')).toContain(`guraltv-src="${tagA}"`);
    expect(line(text, 'Plain')).not.toContain('guraltv-src-group');
    expect(line(text, 'Legacy')).toContain(`guraltv-src="${tagA}" guraltv-src-group="Спорт 🏆"`);

    // The channel moved to another source category: an URL update takes the new category along,
    // and a re-import that gives it unchanged refreshes a stale category too.
    const moved = '#EXTM3U\n' + row('Sport', 'SPORT HD', 'https://a.example/sport2.m3u8') + row('Legacy', 'Інше', 'https://a.example/legacy.m3u8');
    const r2 = await api.post('/api/playlists/import', { playlistId: pid, content: moved, mode: 'merge', selected: [0, 1], updateUrls: true, sourceUrl: A }).expect(200);
    expect(r2.body).toMatchObject({ updated: 1, tagged: 1 });
    text = await draft();
    expect(line(text, 'Sport')).toContain('guraltv-src-group="SPORT HD"');
    expect(line(text, 'Legacy')).toContain('guraltv-src-group="Інше"');

    // Importing the same thing again changes nothing.
    const r3 = await api.post('/api/playlists/import', { playlistId: pid, content: moved, mode: 'merge', selected: [0, 1], updateUrls: true, sourceUrl: A }).expect(200);
    expect(r3.body).toMatchObject({ updated: 0, tagged: 0, skipped: 2 });
  });

  it('decodes the charset declared by the server', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true' } });
    const api = await login(agent);
    const f = await api.post('/api/playlists/import/fetch', { url: `${base}/cp1251` }).expect(200);
    expect(f.body.content).toContain('ТЕСТ');
  });

  it('rejects web pages, errors, oversized files and bad schemes', async () => {
    const { agent } = await setup({ env: { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true' } });
    const api = await login(agent);
    expect((await api.post('/api/playlists/import/fetch', { url: `${base}/page` }).expect(400)).body.error.message).toMatch(/web page/);
    expect((await api.post('/api/playlists/import/fetch', { url: `${base}/nope` }).expect(400)).body.error.message).toMatch(/HTTP 404/);
    expect((await api.post('/api/playlists/import/fetch', { url: `${base}/huge` }).expect(400)).body.error.message).toMatch(/larger than 20 MB/);
    await api.post('/api/playlists/import/fetch', { url: 'file:///etc/passwd' }).expect(400);
  });

  it('blocks private addresses by default (SSRF)', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const res = await api.post('/api/playlists/import/fetch', { url: `${base}/list.m3u` }).expect(400);
    expect(res.body.error.message).toMatch(/not allowed|private|blocked/i);
  });

  it('requires authentication', async () => {
    const { agent } = await setup();
    await agent.post('/api/playlists/import/fetch').send({ url: `${base}/list.m3u` }).expect(401);
  });
});
