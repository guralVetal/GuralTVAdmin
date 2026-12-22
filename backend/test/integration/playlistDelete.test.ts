import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../src/lib/manifest.js';
import { login, setup } from '../helpers/app.js';

describe('deleting playlists', () => {
  it('requires the id as confirmation', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    await api.del('/api/playlists/default-additional').send({}).expect(400);
    await api.del('/api/playlists/default-additional').send({ confirm: 'default-tv' }).expect(400);
    await api.del('/api/playlists/missing').send({ confirm: 'missing' }).expect(404);
  });

  it('drops an unpublished playlist without touching the catalog', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const pendingBefore = (await api.get('/api/github/status').expect(200)).body.pending;
    await api.post('/api/playlists', { id: 'fas-tv-com-auto', name: 'FAS', type: 'TV' }).expect(201);
    const res = await api.del('/api/playlists/fas-tv-com-auto').send({ confirm: 'fas-tv-com-auto' }).expect(200);
    expect(res.body).toMatchObject({ published: false, entries: 0 });
    const list = await api.get('/api/playlists').expect(200);
    expect(list.body.items.map((p: { id: string }) => p.id)).not.toContain('fas-tv-com-auto');
    const status = await api.get('/api/github/status').expect(200);
    expect(status.body.pending.files).toEqual(pendingBefore.files);
  });

  it('removes a published playlist, its file and source at publication, and reserves the id', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const before = (await api.get('/api/channels?pageSize=500').expect(200)).body.total;
    await api.del('/api/playlists/default-additional').send({ confirm: 'default-additional' }).expect(200);
    // Its channels are gone from the working copy at once.
    const after = (await api.get('/api/channels?pageSize=500').expect(200)).body.total;
    expect(after).toBe(before - 1);

    const preview = await api.post('/api/github/preview').expect(200);
    expect(preview.body.deletedPlaylists).toEqual([expect.objectContaining({ id: 'default-additional', path: 'playlists/additional.m3u' })]);
    expect(preview.body.files).toContainEqual(expect.objectContaining({ path: 'playlists/additional.m3u', deleted: true }));
    expect(preview.body.validation.valid).toBe(true);

    await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.files['playlists/additional.m3u']).toBeUndefined();
    const manifest = parseManifest(github.files['manifest.json']);
    expect(manifest.playlists.map((p) => p.id)).toEqual(['default-tv', 'default-radio']);
    expect(manifest.retiredPlaylistIds).toEqual(['default-additional']);
    expect(github.files['playlists/tv.m3u']).toBeDefined();

    // The id is never given to other content.
    await api.post('/api/playlists', { id: 'default-additional', name: 'Again', type: 'TV' }).expect(409);
    const status = await api.get('/api/github/status').expect(200);
    expect(status.body.pending.changed).toBe(false);
  });

  it('keeps a local deletion when the remote catalog changed meanwhile', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    await api.del('/api/playlists/default-additional').send({ confirm: 'default-additional' }).expect(200);
    github.pushExternal({ 'README.md': '# changed\n' });
    await api.post('/api/github/refresh').expect(200);
    const list = await api.get('/api/playlists').expect(200);
    expect(list.body.items.map((p: { id: string }) => p.id)).not.toContain('default-additional');
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.files['playlists/additional.m3u']).toBeUndefined();
    expect(parseManifest(github.files['manifest.json']).retiredPlaylistIds).toEqual(['default-additional']);
  });
});
