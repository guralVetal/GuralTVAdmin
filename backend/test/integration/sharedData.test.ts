import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';
import { FakeGitHub } from '../helpers/fakeGithub.js';

type Cat = { id: string; name: string; type: string; order: number };
const SOURCE = 'https://example.com/list.m3u';
const M3U = '#EXTM3U\n#EXTINF:-1 tvg-id="Shared.ua" group-title="Новини",Shared One\nhttps://example.com/shared.m3u8\n';

async function names(api: Awaited<ReturnType<typeof login>>) {
  return ((await api.get('/api/categories?type=TV').expect(200)).body.items as Cat[]).map((c) => c.name);
}

describe('admin data shared through the catalog repository', () => {
  it('publishes categories and playlist sources so another installation sees them', async () => {
    const github = FakeGitHub.fromFixtures();
    const a = await setup({ github });
    const api = await login(a.agent);

    // Looking at the categories is not a change.
    const cats = (await api.get('/api/categories?type=TV').expect(200)).body.items as Cat[];
    expect(cats.length).toBeGreaterThan(1);
    expect((await api.post('/api/github/preview').expect(200)).body.changed).toBe(false);

    const reversed = [...cats].reverse();
    await api.post('/api/categories/reorder', { type: 'TV', ids: reversed.map((c) => c.id) }).expect(200);
    await api.post('/api/categories', { name: 'Порожня', type: 'TV' }).expect(201);
    await api.post('/api/playlists/import', { playlistId: 'default-tv', content: M3U, mode: 'merge', selected: [0], sourceUrl: SOURCE }).expect(200);

    const preview = (await api.post('/api/github/preview').expect(200)).body;
    expect(preview.files.map((f: { path: string }) => f.path)).toEqual(expect.arrayContaining(['admin/categories.json', 'admin/playlist-sources.json']));
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(JSON.parse(github.files['admin/playlist-sources.json'])['default-tv'].url).toBe(SOURCE);
    expect((await api.post('/api/github/preview').expect(200)).body.changed).toBe(false);

    // A second installation (another computer) with an empty data folder.
    const b = await setup({ github });
    const api2 = await login(b.agent);
    expect(await names(api2)).toEqual(await names(api));
    expect(await names(api2)).toContain('Порожня');
    expect((await api2.get('/api/playlists/default-tv').expect(200)).body.source.url).toBe(SOURCE);
    expect((await api2.post('/api/github/preview').expect(200)).body.changed).toBe(false);
  });

  it('publishes admin data alone without a new catalog version', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const manifest = github.files['manifest.json'];
    await api.post('/api/categories', { name: 'Нова', type: 'RADIO' }).expect(201);
    const pending = (await api.get('/api/dashboard/stats').expect(200)).body;
    expect(JSON.stringify(pending)).toContain('admin/categories.json');
    const r = await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(r.body.commit.message).toMatch(/^Update admin data/);
    expect(github.files['manifest.json']).toBe(manifest);
    expect(JSON.parse(github.files['admin/categories.json']).some((c: Cat) => c.name === 'Нова')).toBe(true);
  });

  it('merges local admin changes with ones published elsewhere', async () => {
    const github = FakeGitHub.fromFixtures();
    const api1 = await login((await setup({ github })).agent);
    const api2 = await login((await setup({ github })).agent);
    await api2.get('/api/categories').expect(200);

    await api1.post('/api/categories', { name: 'З першого', type: 'TV' }).expect(201);
    await api1.post('/api/github/publish', { confirm: true }).expect(200);

    await api2.post('/api/categories', { name: 'З другого', type: 'TV' }).expect(201);
    await api2.post('/api/github/publish', { confirm: true }).expect(409); // the repository moved
    await api2.post('/api/github/refresh').expect(200);
    expect(await names(api2)).toEqual(expect.arrayContaining(['З першого', 'З другого']));
    await api2.post('/api/github/publish', { confirm: true }).expect(200);
    const stored = JSON.parse(github.files['admin/categories.json']) as Cat[];
    expect(stored.map((c) => c.name)).toEqual(expect.arrayContaining(['З першого', 'З другого']));
  });

  it('moves the old local files into the working copy once', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'gtv-legacy-'));
    writeFileSync(path.join(dataDir, 'categories.json'), JSON.stringify([{ id: 'old-1', name: 'Стара', type: 'TV', order: 0 }]));
    writeFileSync(path.join(dataDir, 'playlist-sources.json'), JSON.stringify({ 'default-tv': { url: SOURCE, lastImportAt: '2026-12-01T00:00:00Z', user: 'admin' } }));
    const { agent } = await setup({ env: { DATA_DIR: dataDir } });
    const api = await login(agent);
    expect(await names(api)).toContain('Стара');
    expect((await api.get('/api/playlists/default-tv').expect(200)).body.source.url).toBe(SOURCE);
    expect(existsSync(path.join(dataDir, 'categories.json'))).toBe(false);
    expect(existsSync(path.join(dataDir, 'categories.json.migrated'))).toBe(true);
    expect((await api.post('/api/github/preview').expect(200)).body.changed).toBe(true);
  });
});
