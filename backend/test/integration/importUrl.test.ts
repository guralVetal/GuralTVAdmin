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
