import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../src/lib/manifest.js';
import type { ShortLinkProvider } from '../../src/lib/shortLinks.js';
import { login, setup } from '../helpers/app.js';

function fakeProvider(failFor: string[] = []): ShortLinkProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: 'fake',
    calls,
    async shorten(url, alias) {
      calls.push(alias);
      if (failFor.some((id) => url.endsWith(`/${id}.m3u`))) throw new Error('service down');
      return `https://s.example/${alias}`;
    },
  };
}

describe('short links', () => {
  it('creates one for a new playlist and publishes it in manifest.json', async () => {
    const shortLinks = fakeProvider();
    const { agent, github } = await setup({ shortLinks });
    const api = await login(agent);
    const created = await api.post('/api/playlists', { id: 'news', name: 'News', type: 'TV' }).expect(201);
    expect(created.body.shortUrl).toBe('https://s.example/gtv_news');
    await api.post('/api/channels', { playlistId: 'news', name: 'N', url: 'https://example.com/n.m3u8', group: 'Новини' }).expect(201);

    const preview = await api.post('/api/github/preview').expect(200);
    expect(preview.body.playlists.find((p: { id: string }) => p.id === 'news').metaChanges).toContainEqual({ field: 'shortUrl', after: 'https://s.example/gtv_news' });

    await api.post('/api/github/publish', { confirm: true }).expect(200);
    const manifest = parseManifest(github.files['manifest.json']);
    expect(manifest.playlists.find((p) => p.id === 'news')!.shortUrl).toBe('https://s.example/gtv_news');
    // the existing playlists got theirs in the same publication
    expect(manifest.playlists.map((p) => p.shortUrl)).toEqual([
      'https://s.example/gtv_default_tv',
      'https://s.example/gtv_default_radio',
      'https://s.example/gtv_default_additional',
      'https://s.example/gtv_news',
    ]);
    const list = await api.get('/api/playlists').expect(200);
    expect(list.body.shortLinks).toEqual({ enabled: true, provider: 'fake' });
    expect(list.body.items[0].shortUrl).toBe('https://s.example/gtv_default_tv');

    // already present: never recreated
    shortLinks.calls.length = 0;
    expect((await api.post('/api/playlists/short-links').expect(200)).body.created).toEqual([]);
    expect(shortLinks.calls).toEqual([]);
  });

  it('generates missing links on demand as a draft change and never blocks publishing', async () => {
    const { agent, github } = await setup({ shortLinks: fakeProvider(['radio']) });
    const api = await login(agent);
    const res = await api.post('/api/playlists/short-links').expect(200);
    expect(res.body.created.map((c: { id: string }) => c.id)).toEqual(['default-tv', 'default-additional']);
    expect(res.body.failed).toEqual([{ id: 'default-radio', error: 'service down' }]);
    expect((await api.get('/api/github/status').expect(200)).body.pending.changed).toBe(true);

    await api.post('/api/github/publish', { confirm: true }).expect(200);
    const manifest = parseManifest(github.files['manifest.json']);
    expect(manifest.playlists.find((p) => p.id === 'default-radio')!.shortUrl).toBeUndefined();
    const notes = await api.get('/api/notifications').expect(200);
    expect(JSON.stringify(notes.body)).toContain('Short links not created');
  });

  it('is off with SHORTLINK_PROVIDER=none', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const created = await api.post('/api/playlists', { id: 'news', name: 'News', type: 'TV' }).expect(201);
    expect(created.body.shortUrl).toBeUndefined();
    await api.post('/api/playlists/short-links').expect(400);
  });
});
