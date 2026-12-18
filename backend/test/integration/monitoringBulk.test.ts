import { describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';
import { FakeGitHub } from '../helpers/fakeGithub.js';

type Item = { uid: string; name: string; playlistId: string; disabled: boolean; duplicates?: { group: string; count: number; others: { name: string; sameUrl: boolean }[] } };

/**
 * tv.m3u gets "Avers HD" with Avers' stream URL (a copy by URL) and "IRT" with another URL (a copy by tvg-id);
 * additional.m3u gets "NTK" with NTK's tvg-id (the same channel in another playlist).
 */
function catalog() {
  const base = FakeGitHub.fromFixtures();
  const nl = base.files['playlists/tv.m3u'].includes('\r\n') ? '\r\n' : '\n';
  const tv = base.files['playlists/tv.m3u'].replace(/\s*$/, '') + nl
    + '#EXTINF:-1 group-title="Регіональні",Avers HD' + nl + 'https://avers.pp.ua/hls/efir.m3u8' + nl
    + '#EXTINF:-1 tvg-id="IRT.ua" group-title="Регіональні",IRT' + nl + 'https://mirror.example/irt.m3u8' + nl;
  const add = base.files['playlists/additional.m3u'].replace(/\s*$/, '') + nl
    + '#EXTINF:-1 tvg-id="NTKTV.ua" group-title="Новини",NTK' + nl + 'https://other.example/ntk.m3u8' + nl;
  return new FakeGitHub({ ...base.files, 'playlists/tv.m3u': tv, 'playlists/additional.m3u': add });
}

describe('stream monitoring: duplicates and bulk state', () => {
  it('lists copies by URL or identity, grouped, in a playlist or across the catalog', async () => {
    const { agent } = await setup({ github: catalog() });
    const api = await login(agent);

    const pl = await api.get('/api/monitoring/results?duplicates=playlist&state=all&pageSize=500').expect(200);
    const names = (pl.body.items as Item[]).map((i) => `${i.playlistId}:${i.name}`);
    expect(names).toEqual(['default-tv:Avers', 'default-tv:Avers HD', 'default-tv:IRT', 'default-tv:IRT']);
    expect(pl.body.duplicateGroups).toBe(2);
    const avers = (pl.body.items as Item[])[0];
    expect(avers.duplicates).toMatchObject({ count: 2, others: [{ name: 'Avers HD', sameUrl: true }] });
    expect((pl.body.items as Item[])[2].duplicates!.others[0].sameUrl).toBe(false);

    const cat = await api.get('/api/monitoring/results?duplicates=catalog&state=all&pageSize=500').expect(200);
    expect(cat.body.duplicateGroups).toBe(3);
    expect((cat.body.items as Item[]).filter((i) => i.name === 'NTK').map((i) => i.playlistId).sort()).toEqual(['default-additional', 'default-tv']);

    // other filters narrow the list, copies are still found in the whole catalog
    const one = await api.get('/api/monitoring/results?duplicates=catalog&state=all&playlistId=default-additional').expect(200);
    expect((one.body.items as Item[]).map((i) => i.name)).toEqual(['NTK']);
    expect((one.body.items as Item[])[0].duplicates!.count).toBe(2);

    const none = await api.get('/api/monitoring/results?state=all&pageSize=500').expect(200);
    expect((none.body.items as Item[]).every((i) => i.duplicates === undefined)).toBe(true);
  });

  it('enables and disables many entries at once, TV and radio alike', async () => {
    const { agent } = await setup({ github: catalog() });
    const api = await login(agent);
    const all = (await api.get('/api/monitoring/results?state=all&pageSize=500').expect(200)).body.items as (Item & { type: string })[];
    const tv = all.find((i) => i.type === 'TV')!;
    const radio = all.find((i) => i.type === 'RADIO')!;

    const off = await api.post('/api/monitoring/state', { ids: [tv.uid, radio.uid, tv.uid], disabled: true }).expect(200);
    expect(off.body).toEqual({ changed: 2, total: 2 });
    const disabled = (await api.get('/api/monitoring/results?state=manual&pageSize=500').expect(200)).body.items as Item[];
    expect(disabled.map((i) => i.uid).sort()).toEqual([tv.uid, radio.uid].sort());

    const again = await api.post('/api/monitoring/state', { ids: [tv.uid], disabled: true }).expect(200);
    expect(again.body).toEqual({ changed: 0, total: 1 });

    await api.post('/api/monitoring/state', { ids: [tv.uid, 'missing'], disabled: false }).expect(404);
    const still = (await api.get('/api/monitoring/results?state=disabled&pageSize=500').expect(200)).body.items as Item[];
    expect(still).toHaveLength(2); // nothing changed by the failed request

    const on = await api.post('/api/monitoring/state', { ids: [tv.uid, radio.uid], disabled: false }).expect(200);
    expect(on.body).toEqual({ changed: 2, total: 2 });
    await api.post('/api/monitoring/state', { ids: [], disabled: false }).expect(400);
  });
});
