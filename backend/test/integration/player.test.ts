import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { login, PASSWORD, setup } from '../helpers/app.js';

let server: http.Server;
let base = '';
let endlessClosed = 0;
let flakyFailures = 0;
const seen: http.IncomingHttpHeaders[] = [];
const FILE = Buffer.alloc(1000, 7);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.headers);
    const u = req.url ?? '';
    if (u === '/live/index.m3u8') return void res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nhi/index.m3u8\n');
    if (u === '/live/hi/index.m3u8') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../key.bin"\n#EXTINF:6,\nseg1.ts\n');
    if (u === '/live/hi/seg1.ts') return void res.writeHead(200, { 'content-type': 'video/mp2t' }).end(Buffer.alloc(376, 0x47));
    if (u === '/live/key.bin') return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.alloc(16, 1));
    if (u === '/radio') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      let n = 0;
      const t = setInterval(() => {
        res.write(Buffer.alloc(512, 0xff));
        if (++n === 3) {
          clearInterval(t);
          res.end();
        }
      }, 20);
      return;
    }
    if (u === '/file.mp4') {
      const m = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range ?? ''));
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : FILE.length - 1;
        return void res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': `bytes ${start}-${end}/${FILE.length}`, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) }).end(FILE.subarray(start, end + 1));
      }
      return void res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(FILE.length) }).end(FILE);
    }
    if (u === '/endless') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      const t = setInterval(() => res.write(Buffer.alloc(256, 0xff)), 10);
      res.on('close', () => {
        clearInterval(t);
        endlessClosed++;
      });
      return;
    }
    if (u === '/flaky') {
      // a relay that fails while its source rate-limits it, then works
      if (flakyFailures-- > 0) return void res.writeHead(500, { 'content-type': 'text/html' }).end('Stream error: HTTP 429');
      return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.alloc(512, 0xff));
    }
    if (u === '/forbidden.m3u8') return void res.writeHead(403, { 'content-type': 'text/html' }).end('<!doctype html>denied');
    if (u === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><script>alert(1)</script>');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());


const collect = (res: NodeJS.ReadableStream, done: (b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(Buffer.concat(chunks)));
};
const binary = ((res: NodeJS.ReadableStream, cb: (e: Error | null, b: Buffer) => void) => collect(res, (b) => cb(null, b))) as never;

const text = ((res: NodeJS.ReadableStream, cb: (e: Error | null, b: string) => void) => collect(res, (b) => cb(null, b.toString('utf8')))) as never;

async function withChannel(env: Record<string, string> = { MONITOR_ALLOW_PRIVATE_NETWORKS: 'true' }) {
  const t = await setup({ env });
  const api = await login(t.agent);
  const tv = await api.post('/api/channels', { playlistId: 'default-tv', name: 'Proxy TV', tvgId: 'ProxyTV.ua', url: `${base}/live/index.m3u8`, group: 'Test', userAgent: 'TestUA/1.0', referrer: 'https://ref.example/' }).expect(201);
  return { ...t, api, uid: tv.body.uid as string };
}

describe('in-browser player', () => {
  it('probes the stream format and reports custom headers', async () => {
    const { api, uid } = await withChannel();
    const info = await api.get(`/api/play/${uid}/info`).expect(200);
    expect(info.body).toMatchObject({ kind: 'hls', playable: true, customHeaders: true, proxyEnabled: true, error: null });
  });

  it('proxies an HLS stream, rewriting every URI and sending the entry headers', async () => {
    const { api, agent, uid } = await withChannel();
    seen.length = 0;
    const master = await api.get(`/api/play/${uid}/stream`).buffer(true).parse(text).expect(200);
    expect(master.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    const variantUrl = (master.body as string).split('\n').find((l) => l.startsWith('/api/play/'))!;
    expect(variantUrl).toBeTruthy();
    expect(seen[0]['user-agent']).toBe('TestUA/1.0');
    expect(seen[0].referer).toBe('https://ref.example/');

    const variant = await agent.get(variantUrl).buffer(true).parse(text).expect(200);
    const lines = (variant.body as string).split('\n');
    const keyUrl = /URI="([^"]+)"/.exec(lines.find((l) => l.startsWith('#EXT-X-KEY'))!)![1];
    expect(keyUrl.startsWith('/api/play/')).toBe(true);
    const segUrl = lines.find((l) => l.startsWith('/api/play/'))!;
    const seg = await agent.get(segUrl).buffer(true).parse(binary).expect(200);
    expect(seg.headers['content-type']).toBe('video/mp2t');
    expect((seg.body as Buffer).length).toBe(376);
    const key = await agent.get(keyUrl).buffer(true).parse(binary).expect(200);
    expect((key.body as Buffer).length).toBe(16);
  });

  it('rejects tampered or foreign proxy links', async () => {
    const { api, agent, uid } = await withChannel();
    const master = await api.get(`/api/play/${uid}/stream`).buffer(true).parse(text).expect(200);
    const link = (master.body as string).split('\n').find((l) => l.startsWith('/api/play/'))!;
    const forged = link.replace(/u=[^&]+/, `u=${Buffer.from('http://169.254.169.254/latest/meta-data').toString('base64url')}`);
    expect((await agent.get(forged).expect(403)).body.error.code).toBe('INVALID_SIGNATURE');
    const other = (await api.get('/api/channels?pageSize=1').expect(200)).body.items.find((e: { uid: string }) => e.uid !== uid).uid;
    await agent.get(link.replace(`/api/play/${uid}/`, `/api/play/${other}/`)).expect(403);
  });

  it('streams radio audio and passes byte ranges through', async () => {
    const { api, agent } = await withChannel();
    const radio = await api.post('/api/radio', { playlistId: 'default-radio', name: 'Proxy FM', url: `${base}/radio`, group: 'Test' }).expect(201);
    const audio = await agent.get(`/api/play/${radio.body.uid}/stream`).buffer(true).parse(binary).expect(200);
    expect(audio.headers['content-type']).toBe('audio/mpeg');
    expect((audio.body as Buffer).length).toBe(1536);

    const file = await api.post('/api/channels', { playlistId: 'default-tv', name: 'File TV', tvgId: 'FileTV.ua', url: `${base}/file.mp4`, group: 'Test' }).expect(201);
    const part = await agent.get(`/api/play/${file.body.uid}/stream`).set('Range', 'bytes=10-19').buffer(true).parse(binary).expect(206);
    expect(part.headers['content-range']).toBe('bytes 10-19/1000');
    expect((part.body as Buffer).length).toBe(10);
  });

  it('refuses web pages instead of serving them from the admin origin', async () => {
    const { api, agent } = await withChannel();
    const page = await api.post('/api/channels', { playlistId: 'default-tv', name: 'Page TV', tvgId: 'PageTV.ua', url: `${base}/page`, group: 'Test' }).expect(201);
    const info = await api.get(`/api/play/${page.body.uid}/info`).expect(200);
    expect(info.body.playable).toBe(false);
    expect(info.body.error).toMatch(/web page/);
    const res = await agent.get(`/api/play/${page.body.uid}/stream`).expect(502);
    expect(res.body.error.message).toMatch(/web page/);
  });

  it('passes the stream server error status through with the reason', async () => {
    const { api, agent } = await withChannel();
    const ch = await api.post('/api/channels', { playlistId: 'default-tv', name: 'Denied TV', tvgId: 'DeniedTV.ua', url: `${base}/forbidden.m3u8`, group: 'Test' }).expect(201);
    expect((await api.get(`/api/play/${ch.body.uid}/info`).expect(200)).body.error).toMatch(/HTTP 403 \(access denied/);
    const res = await agent.get(`/api/play/${ch.body.uid}/stream`).expect(403);
    expect(res.headers['x-upstream-status']).toBe('403');
    expect(res.body.error.code).toBe('UPSTREAM_ERROR');
    expect(res.body.error.message).toMatch(/HTTP 403 \(access denied/);
  });

  it('retries a momentary 5xx of the stream server before failing', async () => {
    const { api, agent } = await withChannel();
    const radio = await api.post('/api/radio', { playlistId: 'default-radio', name: 'Flaky FM', url: `${base}/flaky`, group: 'Test' }).expect(201);

    flakyFailures = 1;
    const info = await api.get(`/api/play/${radio.body.uid}/info`).expect(200);
    expect(info.body.rateLimited).toBe(true);
    expect(info.body.error).toMatch(/source limits its requests.*HTTP 429/);

    flakyFailures = 1;
    const audio = await agent.get(`/api/play/${radio.body.uid}/stream`).buffer(true).parse(binary).expect(200);
    expect((audio.body as Buffer).length).toBe(512);

    flakyFailures = 10; // more failures than retries: the reason reaches the player
    const res = await agent.get(`/api/play/${radio.body.uid}/stream`).expect(500);
    expect(res.body.error.message).toMatch(/source limits its requests.*Stream error: HTTP 429/);
    flakyFailures = 0;
  }, 15_000);

    it('blocks private addresses unless explicitly allowed (SSRF)', async () => {
    const { api, uid } = await withChannel({});
    expect((await api.get(`/api/play/${uid}/info`).expect(200)).body.error).toMatch(/not allowed|private/);
    await api.get(`/api/play/${uid}/stream`).expect(403);
  });

  it('frees the stream slot and the upstream connection when the listener goes away', async () => {
    const { api, app, agent } = await withChannel({ MONITOR_ALLOW_PRIVATE_NETWORKS: 'true', PLAYER_PROXY_MAX_STREAMS: '1' });
    const radio = await api.post('/api/radio', { playlistId: 'default-radio', name: 'Endless FM', url: `${base}/endless`, group: 'Test' }).expect(201);
    const loginRes = await request(app).post('/api/auth/login').send({ username: 'admin', password: PASSWORD }).expect(200);
    const cookie = (loginRes.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const port = (srv.address() as AddressInfo).port;
    const open = () =>
      new Promise<http.ClientRequest>((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: `/api/play/${radio.body.uid}/stream`, headers: { cookie } }, (res) => {
          if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
          res.once('data', () => resolve(req));
        });
        req.on('error', reject);
      });
    const before = endlessClosed;
    const first = await open();
    // a second listener is refused while the only slot is taken
    await agent.get(`/api/play/${radio.body.uid}/stream`).expect(429);
    first.destroy();
    await new Promise((r) => setTimeout(r, 200));
    expect(endlessClosed).toBe(before + 1); // upstream connection closed
    const second = await open(); // slot is free again
    second.destroy();
    srv.close();
  });

  it('previews a stream that is not in the catalog yet, with the headers the source gives', async () => {
    const { api, app } = await withChannel();
    const body = { url: `${base}/live/index.m3u8`, name: 'Import TV', type: 'TV', urlSuffix: 'User-Agent=SuffixUA%2F2&Referer=https%3A%2F%2Fsfx.example%2F' };
    const { uid } = (await api.post('/api/play/preview', body).expect(200)).body as { uid: string };
    expect(uid).toMatch(/^preview-/);
    // the same stream keeps its uid
    expect((await api.post('/api/play/preview', body).expect(200)).body.uid).toBe(uid);
    expect((await api.get(`/api/play/${uid}/info`).expect(200)).body).toMatchObject({ name: 'Import TV', kind: 'hls', playable: true, customHeaders: true });
    seen.length = 0;
    const master = await api.get(`/api/play/${uid}/stream`).buffer(true).parse(text).expect(200);
    expect((master.body as string).split('\n').some((l) => l.startsWith(`/api/play/${uid}/r?`))).toBe(true);
    expect(seen[0]['user-agent']).toBe('SuffixUA/2');
    expect(seen[0].referer).toBe('https://sfx.example/');
    // unknown or forged preview ids reach nothing; the route needs a session
    await api.get('/api/play/preview-0000/info').expect(404);
    await request(app).post('/api/play/preview').send(body).expect(401);
    await api.post('/api/play/preview', { url: `${base}/radio`, type: 'BOTH' }).expect(400);
  });

  it('checks a stream that is not in the catalog without storing the result', async () => {
    const { api } = await withChannel();
    seen.length = 0;
    const ok = await api.post('/api/monitoring/check-stream', { url: `${base}/radio`, userAgent: 'CheckUA/3' }).expect(200);
    expect(ok.body.status).toBe('online');
    expect(seen.some((h) => h['user-agent'] === 'CheckUA/3')).toBe(true);
    const bad = await api.post('/api/monitoring/check-stream', { url: `${base}/missing` }).expect(200);
    expect(bad.body.status).toBe('offline');
    expect(bad.body.httpCode).toBe(404);
    const results = await api.get('/api/monitoring/results?pageSize=500').expect(200);
    expect(JSON.stringify(results.body)).not.toContain(`${base}/missing`);
  });

  it('can be disabled and requires a session', async () => {
    const { api, uid, app } = await withChannel({ MONITOR_ALLOW_PRIVATE_NETWORKS: 'true', PLAYER_PROXY: 'false' });
    expect((await api.get(`/api/play/${uid}/info`).expect(200)).body.proxyEnabled).toBe(false);
    expect((await api.get(`/api/play/${uid}/stream`).expect(403)).body.error.code).toBe('PLAYER_PROXY_DISABLED');
    await request(app).get(`/api/play/${uid}/info`).expect(401);
  });
});
