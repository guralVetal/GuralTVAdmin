import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkStream } from '../../src/modules/monitoring/checker.js';
import { login, setup } from '../helpers/app.js';
import { FakeGitHub } from '../helpers/fakeGithub.js';

let server: http.Server;
let base = '';
let bytesSent = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/ok') return res.writeHead(200, { 'content-type': 'video/mp2t' }).end();
    if (url === '/nohead') {
      if (req.method === 'HEAD') return res.writeHead(405).end();
      return res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXT-X-VERSION:3\n');
    }
    if (url === '/endless') {
      // an "infinite" live stream without HEAD support: the ranged GET must stop after a few KB
      if (req.method === 'HEAD') return res.writeHead(405).end();
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      const chunk = Buffer.alloc(8192, 1);
      const timer = setInterval(() => {
        bytesSent += chunk.length;
        if (!res.write(chunk)) return;
      }, 1);
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (url === '/redirect') return res.writeHead(302, { location: '/ok' }).end();
    if (url === '/hang') return; // never answers
    if (url === '/relay-limited') return res.writeHead(500, { 'content-type': 'text/html; charset=UTF-8' }).end('Ошибка получения потока: Ошибка получения страницы: HTTP 429 ');
    if (url === '/broken') return res.writeHead(503, { 'content-type': 'text/html' }).end('<html><body><h1>Service Unavailable</h1></body></html>');
    if (url === '/fake.m3u8') return res.writeHead(200, { 'content-type': 'text/html' }).end('<html>login</html>');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const opts = { timeoutMs: 1500, allowPrivate: true };

describe('stream checker', () => {
  it('marks a stream online via HEAD', async () => {
    const r = await checkStream(`${base}/ok`, opts);
    expect(r).toMatchObject({ status: 'online', httpCode: 200, method: 'HEAD' });
    expect(r.responseTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('falls back to a ranged GET when HEAD is not supported', async () => {
    expect(await checkStream(`${base}/nohead`, opts)).toMatchObject({ status: 'online', httpCode: 206, method: 'GET' });
  });

  it('never downloads whole streams', async () => {
    bytesSent = 0;
    const r = await checkStream(`${base}/endless`, opts);
    expect(r.status).toBe('online');
    await new Promise((res) => setTimeout(res, 100));
    expect(bytesSent).toBeLessThan(512 * 1024);
  });

  it('reports a relay whose source is rate-limited as a temporary error, with the reason', async () => {
    const r = await checkStream(`${base}/relay-limited`, opts);
    expect(r).toMatchObject({ status: 'error', httpCode: 500, rateLimited: true });
    expect(r.error).toMatch(/rate-limits/);
    expect(r.error).toContain('HTTP 429');
  });

  it('reports other 5xx answers as errors with the body text, not as offline', async () => {
    const r = await checkStream(`${base}/broken`, opts);
    expect(r).toMatchObject({ status: 'error', httpCode: 503, error: 'HTTP 503: Service Unavailable' });
    expect(r.rateLimited).toBeUndefined();
  });

  it('follows redirects, reports offline and timeouts', async () => {
    expect(await checkStream(`${base}/redirect`, opts)).toMatchObject({ status: 'online', finalUrl: `${base}/ok` });
    expect(await checkStream(`${base}/missing`, opts)).toMatchObject({ status: 'offline', httpCode: 404 });
    expect((await checkStream(`${base}/hang`, { timeoutMs: 1000, allowPrivate: true })).status).toBe('timeout');
    expect(await checkStream(`${base}/fake.m3u8`, opts)).toMatchObject({ status: 'error' });
  });

  it('blocks private addresses unless explicitly allowed', async () => {
    const r = await checkStream(`${base}/ok`, { timeoutMs: 1000 });
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/private|not allowed/);
  });

  it('does not check non-HTTP protocols', async () => {
    expect((await checkStream('rtmp://example.com/live', opts)).status).toBe('unknown');
  });
});

describe('monitoring API', () => {
  it('checks single streams and runs background jobs', async () => {
    const files = FakeGitHub.fromFixtures().files;
    const tv = `#EXTM3U\n#EXTINF:-1 tvg-id="A.ua" group-title="G",A\n${base}/ok\n#EXTINF:-1 tvg-id="B.ua" group-title="G",B\n${base}/missing\n#EXTINF:-1 tvg-id="C.ua" group-title="G",C\n${base}/nohead\n`;
    const github = new FakeGitHub({ ...files, 'playlists/tv.m3u': tv });
    const { agent } = await setup({
      github,
      checker: (url, o) => checkStream(url, { ...o, allowPrivate: true }),
    });
    const api = await login(agent);
    await api.put('/api/settings/monitoring', { timeoutMs: 2000, retries: 0, perHostDelayMs: 0 }).expect(200);
    const list = await api.get('/api/channels?playlistId=default-tv').expect(200);
    const single = await api.post(`/api/monitoring/check/${list.body.items[0].uid}`).expect(200);
    expect(single.body.status).toBe('online');

    const ids = list.body.items.map((i: { uid: string }) => i.uid);
    const job = await api.post('/api/monitoring/check-selected', { ids }).expect(202);
    expect(job.body.total).toBe(3);
    let state = job.body;
    for (let i = 0; i < 50 && state.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      state = (await api.get('/api/monitoring/job')).body.job;
    }
    expect(state).toMatchObject({ status: 'done', done: 3, counts: { online: 2, offline: 1 } });
    const results = await api.get('/api/monitoring/results?type=TV&status=offline').expect(200);
    expect(results.body.items.map((i: { name: string }) => i.name)).toEqual(['B']);
    const stats = await api.get('/api/dashboard/stats').expect(200);
    expect(stats.body.streams.online).toBe(2);
    expect(stats.body.counts.tv).toBe(4);
  });
});
