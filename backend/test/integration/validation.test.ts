import { describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';

interface Issue {
  level: string;
  playlistId?: string;
  message: string;
  count?: number;
  items?: string[];
}

describe('publication warnings', () => {
  it('reports entry warnings only for changed entries and groups identical ones', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    // The fixtures already hold a plain HTTP entry: it is not reported again at every publication.
    expect((await api.post('/api/github/validate').expect(200)).body.warnings).toEqual([]);
    const all = (await api.post('/api/playlists/default-additional/validate').expect(200)).body.warnings as Issue[];
    expect(all.some((w) => /plain HTTP/.test(w.message))).toBe(true);

    for (const n of ['Http One', 'Http Two', 'Http Three']) {
      await api.post('/api/channels', { playlistId: 'default-tv', name: n, tvgId: `${n.replace(/ /g, '')}.ua`, url: `http://plain.example/${n.replace(/ /g, '')}.m3u8`, group: 'Регіональні' }).expect(201);
    }
    const v = (await api.post('/api/github/validate').expect(200)).body;
    expect(v.valid).toBe(true);
    const http = (v.warnings as Issue[]).filter((w) => /plain HTTP/.test(w.message));
    expect(http).toHaveLength(1);
    expect(http[0]).toMatchObject({ playlistId: 'default-tv', count: 3, items: ['Http One', 'Http Two', 'Http Three'] });
    expect(http[0].message).toMatch(/^default-tv: 3 entries use plain HTTP/);
  });

  it('gives imported entries without a category the default one', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const content = '#EXTM3U\n#EXTINF:-1 tvg-id="NoCat.ua",No Cat\nhttps://nocat.example/a.m3u8\n#EXTINF:-1 tvg-id="WithCat.ua" group-title="Новини",With Cat\nhttps://withcat.example/a.m3u8\n';
    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content }).expect(200);
    expect(prev.body.entries.map((e: { group: string; issues: string[] }) => [e.group, e.issues])).toEqual([['Інше', []], ['Новини', []]]);
    await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'merge', selected: [0, 1] }).expect(200);
    const tv = await api.get('/api/channels?pageSize=500').expect(200);
    expect(tv.body.items.find((e: { name: string }) => e.name === 'No Cat').group).toBe('Інше');
  });

  it('moves entries without a category to the default one in one step', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const cats = (await api.get('/api/categories?type=TV').expect(200)).body;
    const c = cats.items.find((x: { name: string }) => x.name === 'Регіональні');
    await api.del(`/api/categories/${c.id}?force=true`).expect(204);
    const before = (await api.get('/api/categories').expect(200)).body.uncategorized.TV;
    expect(before).toBeGreaterThan(0);
    expect(((await api.post('/api/github/validate').expect(200)).body.warnings as Issue[]).some((w) => /no category/.test(w.message))).toBe(true);

    const r = await api.post('/api/categories/uncategorized/assign', { type: 'TV' }).expect(200);
    expect(r.body).toEqual({ changed: before, category: 'Інше' });
    const after = (await api.get('/api/categories?type=TV').expect(200)).body;
    expect(after.uncategorized.TV).toBe(0);
    expect(after.items.find((x: { name: string }) => x.name === 'Інше').count).toBe(before);
    expect(((await api.post('/api/github/validate').expect(200)).body.warnings as Issue[]).some((w) => /no category/.test(w.message))).toBe(false);
  });
});
