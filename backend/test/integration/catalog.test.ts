import { describe, expect, it } from 'vitest';
import { parseManifest, sha256Hex } from '../../src/lib/manifest.js';
import { login, setup } from '../helpers/app.js';
import { pythonCheck } from '../helpers/pythonCheck.js';

const RAW = 'https://raw.githubusercontent.com/guralVetal/iptv-playlists/main/';

describe('catalog management and publishing', () => {
  it('loads the manifest and playlists from GitHub and splits TV / radio like the app', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const tv = await api.get('/api/channels?pageSize=500').expect(200);
    const radio = await api.get('/api/radio?pageSize=500').expect(200);
    expect(tv.body.total).toBe(6); // 5 in tv.m3u + Current Time TV from additional.m3u
    expect(radio.body.total).toBe(21); // 20 in radio.m3u + Львівська хвиля
    const avers = tv.body.items.find((i: { name: string }) => i.name === 'Avers');
    expect(avers).toMatchObject({ tvgId: 'Avers.ua', group: 'Регіональні', stableKey: 'tv:id:avers.ua', playlistId: 'default-tv' });
    const pl = await api.get('/api/playlists').expect(200);
    expect(pl.body.items.map((p: { id: string }) => p.id)).toEqual(['default-tv', 'default-radio', 'default-additional']);
    const status = await api.get('/api/github/status').expect(200);
    expect(status.body.pending.changed).toBe(false);
  });

  it('adds, edits and publishes a channel as one commit with correct versions and checksums', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const created = await api
      .post('/api/channels', { playlistId: 'default-tv', name: 'Test TV', url: 'https://example.com/live.m3u8', group: 'Регіональні', tvgId: 'TestTV.ua', logo: 'https://example.com/l.png', language: 'Ukrainian', country: 'UA' })
      .expect(201);
    expect(created.body.change).toBe('added');
    // edit without changing the id
    const edited = await api.put(`/api/channels/${created.body.uid}`, { url: 'https://example.com/live2.m3u8' }).expect(200);
    expect(edited.body.uid).toBe(created.body.uid);
    expect(edited.body.tvgId).toBe('TestTV.ua');

    const preview = await api.post('/api/github/preview').expect(200);
    const tvPrev = preview.body.playlists.find((p: { id: string }) => p.id === 'default-tv');
    expect(tvPrev.added).toHaveLength(1);
    expect(tvPrev.versionBefore).toBe(1);
    expect(tvPrev.versionAfter).toBe(2);
    expect(preview.body.catalogVersionAfter).toBe(3);
    expect(preview.body.files.map((f: { path: string }) => f.path)).toEqual(['playlists/tv.m3u', 'manifest.json']);

    const commitsBefore = github.commits.size;
    await api.post('/api/github/publish', {}).expect(400); // confirmation required
    const pub = await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.commits.size).toBe(commitsBefore + 1); // single commit
    expect(pub.body.commit.sha).toBe(github.head);

    const files = github.files;
    const manifest = parseManifest(files['manifest.json']);
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.version).toBe(3);
    const tv = manifest.playlists.find((p) => p.id === 'default-tv')!;
    expect(tv.version).toBe(2);
    expect(tv.sha256).toBe(sha256Hex(files['playlists/tv.m3u']));
    expect(tv.url).toBe(`${RAW}playlists/tv.m3u`);
    // untouched playlists keep version and bytes
    const radio = manifest.playlists.find((p) => p.id === 'default-radio')!;
    expect(radio.version).toBe(2);
    expect(radio.sha256).toBe(sha256Hex(files['playlists/radio.m3u']));
    expect(files['playlists/tv.m3u']).toContain(
      '#EXTINF:-1 tvg-id="TestTV.ua" tvg-name="Test TV" tvg-logo="https://example.com/l.png" group-title="Регіональні" tvg-language="Ukrainian" tvg-country="UA",Test TV\nhttps://example.com/live2.m3u8\n',
    );
    // the catalog's own CI accepts the result
    const check = pythonCheck(files);
    expect(check.ok, check.output).toBe(true);

    const after = await api.get('/api/github/status').expect(200);
    expect(after.body.pending.changed).toBe(false);
    expect(after.body.catalogVersion).toBe(3);
    const history = await api.get('/api/history?status=published').expect(200);
    expect(history.body.items.some((r: { action: string; commitSha: string }) => r.action === 'channel.created' && r.commitSha === github.head)).toBe(true);
  });

  it('does not bump versions when nothing changed and refuses empty publications', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const tv = await api.get('/api/channels').expect(200);
    const uid = tv.body.items[0].uid;
    await api.put(`/api/channels/${uid}`, { name: 'Changed' }).expect(200);
    await api.put(`/api/channels/${uid}`, { name: 'Avers' }).expect(200);
    const preview = await api.post('/api/github/preview').expect(200);
    expect(preview.body.changed).toBe(false);
    expect(preview.body.catalogVersionAfter).toBe(2);
    await api.post('/api/github/publish', { confirm: true }).expect(400);
  });

  it('prevents duplicates and validates input', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const dup = await api.post('/api/channels', { playlistId: 'default-tv', name: 'Another', url: 'https://avers.pp.ua/hls/efir.m3u8', group: 'X' }).expect(409);
    expect(dup.body.error.code).toBe('DUPLICATE');
    await api.post('/api/channels', { playlistId: 'default-tv', name: 'Avers 2', tvgId: 'avers.UA', url: 'https://x.example/a.m3u8', group: 'X' }).expect(409);
    const bad = await api.post('/api/channels', { playlistId: 'default-tv', name: '', url: 'javascript:alert(1)', group: '' }).expect(400);
    expect(bad.body.error.details.length).toBeGreaterThanOrEqual(3);
    await api.post('/api/radio', { playlistId: 'default-tv', name: 'R', url: 'https://r.example/s', group: 'Music' }).expect(400);
  });

  it('adds radio stations with radio="true", disables entries as comments and keeps the CI happy', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const st = await api.post('/api/radio', { playlistId: 'default-additional', name: 'Нова хвиля', url: 'https://radio.example/stream', group: 'Радіо' }).expect(201);
    expect(st.body.type).toBe('RADIO');
    const tv = await api.get('/api/channels?playlistId=default-tv').expect(200);
    await api.patch(`/api/channels/${tv.body.items[1].uid}/state`, { disabled: true }).expect(200);
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.files['playlists/additional.m3u']).toContain('radio="true",Нова хвиля');
    expect(github.files['playlists/tv.m3u']).toContain('#GURALTV-DISABLED #EXTINF:-1 tvg-id="IRT.ua"');
    expect(pythonCheck(github.files).ok).toBe(true);
    // disabled state survives a reload from GitHub
    const again = await api.get(`/api/channels?playlistId=default-tv&disabled=true`).expect(200);
    expect(again.body.items[0].name).toBe('IRT');
  });

  it('renames categories in group-title and requires reassignment before deleting non-empty ones', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const cats = await api.get('/api/categories?type=TV').expect(200);
    const regional = cats.body.items.find((c: { name: string }) => c.name === 'Регіональні');
    expect(regional.count).toBe(5);
    await api.put(`/api/categories/${regional.id}`, { name: 'Регіони' }).expect(200);
    const news = cats.body.items.find((c: { name: string }) => c.name === 'Новини');
    const del = await api.del(`/api/categories/${news.id}`).expect(409);
    expect(del.body.error.code).toBe('CATEGORY_NOT_EMPTY');
    await api.del(`/api/categories/${news.id}?reassignTo=${regional.id}`).expect(204);
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.files['playlists/tv.m3u']).not.toContain('Регіональні');
    expect(github.files['playlists/tv.m3u'].match(/group-title="Регіони"/g)).toHaveLength(5);
    expect(github.files['playlists/additional.m3u']).toContain('group-title="Регіони"');
  });

  it('imports an M3U with preview, duplicate detection, merge and explicit replace', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const content = '#EXTM3U\n#EXTINF:-1 tvg-id="New.ua" group-title="Нові",New\nhttps://new.example/a.m3u8\n#EXTINF:-1 tvg-id="Avers.ua",Avers\nhttps://avers.pp.ua/hls/efir.m3u8\n#EXTINF:-1,Bad\nftp://x/y\n';
    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content }).expect(200);
    expect(prev.body.summary).toMatchObject({ total: 2, duplicates: 1, errors: 1 });
    await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'replace', selected: [0] }).expect(400);
    const merged = await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'merge', selected: [0, 1] }).expect(200);
    expect(merged.body).toMatchObject({ added: 1, skipped: 1, removed: 0 });
    const replaced = await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'replace', selected: [0], confirmReplace: true }).expect(200);
    expect(replaced.body).toMatchObject({ added: 1, removed: 6 });
    const exp = await api
      .get('/api/playlists/default-tv/export')
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => cb(null, data));
      })
      .expect(200);
    expect(exp.headers['content-disposition']).toContain('default-tv-draft.m3u');
    expect(exp.body).toBe('#EXTM3U\n#EXTINF:-1 tvg-id="New.ua" group-title="Інше",New\nhttps://new.example/a.m3u8\n'); // "Нові" is not a catalog category
  });

  it('updates the stream URL of a channel that moved to another link instead of skipping it', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const before = (await api.get('/api/channels?playlistId=default-tv').expect(200)).body.items.find((i: { name: string }) => i.name === 'Avers');
    const content =
      '#EXTM3U\n' +
      '#EXTINF:-1 tvg-id="Avers.ua" group-title="Інше",Avers\n#EXTVLCOPT:http-user-agent=NewUA\n#EXTVLCOPT:http-referrer=https://avers.example/\nhttps://avers.example/moved.m3u8\n' +
      '#EXTINF:-1 tvg-id="Avers.ua",Avers\nhttps://avers.example/other.m3u8\n' +
      '#EXTINF:-1 tvg-id="Avers.ua",Avers\nhttps://avers.pp.ua/hls/efir.m3u8\n';
    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content }).expect(200);
    expect(prev.body.entries[0].duplicateOf).toMatchObject({ uid: before.uid, match: 'identity', url: before.url });
    expect(prev.body.entries[1].duplicateInFile).toBe(0);
    expect(prev.body.entries[2].duplicateOf).toMatchObject({ match: 'url' });
    expect(prev.body.summary.urlChanges).toBe(1);

    // Without the flag the old behaviour stays: everything is skipped.
    const plain = await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'merge', selected: [0] }).expect(200);
    expect(plain.body).toMatchObject({ added: 0, updated: 0, skipped: 1 });

    const res = await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'merge', selected: [0, 1, 2], updateUrls: true }).expect(200);
    expect(res.body).toMatchObject({ added: 0, updated: 1, skipped: 2, removed: 0 });
    const after = (await api.get('/api/channels?playlistId=default-tv').expect(200)).body.items.filter((i: { tvgId: string }) => i.tvgId === 'Avers.ua');
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ uid: before.uid, url: 'https://avers.example/moved.m3u8', group: before.group, name: 'Avers' });
    const full = await api.get(`/api/channels/${before.uid}`).expect(200);
    expect(full.body.directives).toEqual(['#EXTVLCOPT:http-user-agent=NewUA', '#EXTVLCOPT:http-referrer=https://avers.example/']);
  });

  it('matches imported channels by name and tag together', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const avers = (await api.get('/api/channels?playlistId=default-tv').expect(200)).body.items.find((i: { name: string }) => i.name === 'Avers');
    const content =
      '#EXTM3U\n' +
      '#EXTINF:-1 tvg-id="avers.UA",AVERS\nhttps://avers.pp.ua/hls/efir.m3u8\n' + // name, tag, URL: duplicate
      '#EXTINF:-1 tvg-id="Avers.ua",Avers HD\nhttps://avers.example/hd.m3u8\n' + // same tag, other name: new
      '#EXTINF:-1 tvg-id="AversTwo.ua",Avers\nhttps://avers.example/two.m3u8\n' + // same name, other tag: new
      '#EXTINF:-1 tvg-id="Plus.ua",NTK Plus\nhttps://avers.pp.ua/hls/efir.m3u8\n' + // same URL only: new
      '#EXTINF:-1 tvg-id="Avers.ua",Kanal Avers\nhttps://avers.pp.ua/hls/efir.m3u8\n'; // same tag and URL, other name: identity conflict wins
    const prev = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content }).expect(200);
    const e = prev.body.entries;
    expect(e[0].duplicateOf).toMatchObject({ uid: avers.uid, match: 'url' });
    expect(e[1]).toMatchObject({ duplicateOf: null, conflict: { uid: avers.uid, match: 'identity' } });
    expect(e[2]).toMatchObject({ duplicateOf: null, duplicateInFile: null });
    expect(e[3]).toMatchObject({ duplicateOf: null, conflict: { match: 'url' } });
    expect(e[4]).toMatchObject({ duplicateOf: null, conflict: { uid: avers.uid, match: 'identity' } });
    const res = await api.post('/api/playlists/import', { playlistId: 'default-tv', content, mode: 'merge', selected: [0, 2, 3], updateUrls: true }).expect(200);
    expect(res.body).toMatchObject({ added: 2, updated: 0, skipped: 1 });

    // Two new rows of one file with the same tag but other names would share one app identity.
    const twins = '#EXTM3U\n#EXTINF:-1 tvg-id="Twin HD UA",Twin HD UA\nhttps://t.example/1.m3u8\n#EXTINF:-1 tvg-id="Twin HD UA",Kanal Twin\nhttps://t.example/2.m3u8\n';
    const tw = await api.post('/api/playlists/import/preview', { playlistId: 'default-tv', content: twins }).expect(200);
    expect(tw.body.entries.map((x: { identityInFile: number | null }) => x.identityInFile)).toEqual([null, 0]);
  });

  it('detects remote changes, keeps local changes on conflict and re-applies them after refresh', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const tv = await api.get('/api/channels?playlistId=default-tv').expect(200);
    const avers = tv.body.items.find((i: { name: string }) => i.name === 'Avers');
    await api.put(`/api/channels/${avers.uid}`, { url: 'https://avers.example/new.m3u8' }).expect(200);

    // someone edits the same playlist directly on GitHub (another channel) and the radio file
    const remoteTv = github.files['playlists/tv.m3u'].replace('tvg-name="NTK"', 'tvg-name="NTK HD"');
    const remoteRadio = github.files['playlists/radio.m3u'] + '#EXTINF:-1 group-title="Рок" radio="true",Rock FM\nhttps://rock.example/live\n';
    github.pushExternal({ 'playlists/tv.m3u': remoteTv, 'playlists/radio.m3u': remoteRadio });

    const fail = await api.post('/api/github/publish', { confirm: true }).expect(409);
    expect(fail.body.error.code).toBe('STALE_BASE');
    expect(fail.body.error.details.changedFiles).toEqual(expect.arrayContaining(['playlists/tv.m3u', 'playlists/radio.m3u']));
    const still = await api.get('/api/github/status').expect(200);
    expect(still.body.pending.changed).toBe(true);
    expect(still.body.behind).toBe(true);

    const refreshed = await api.post('/api/github/refresh').expect(200);
    expect(refreshed.body.report.merged).toContain('default-tv');
    expect(refreshed.body.report.tookRemote).toContain('default-radio');
    expect(refreshed.body.report.conflicts).toHaveLength(0);

    await api.post('/api/github/publish', { confirm: true }).expect(200);
    const files = github.files;
    expect(files['playlists/tv.m3u']).toContain('https://avers.example/new.m3u8');
    expect(files['playlists/tv.m3u']).toContain('tvg-name="NTK HD"');
    expect(files['playlists/radio.m3u']).toContain('Rock FM');
    // radio changed remotely without a manifest update: the admin fixes version + checksum too
    expect(pythonCheck(files).ok).toBe(true);
  });

  it('keeps pending changes when GitHub fails and allows retrying', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    const tv = await api.get('/api/channels').expect(200);
    await api.put(`/api/channels/${tv.body.items[0].uid}`, { logo: 'https://logo.example/a.png' }).expect(200);
    const { AppError } = await import('../../src/lib/errors.js');
    github.failNextCommit = new AppError(502, 'GITHUB_ERROR', 'GitHub is down');
    await api.post('/api/github/publish', { confirm: true }).expect(502);
    expect((await api.get('/api/github/status')).body.pending.changed).toBe(true);
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    const pubs = await api.get('/api/github/publications').expect(200);
    expect(pubs.body.items.map((p: { status: string }) => p.status)).toEqual(['success', 'failed']);
  });

  it('discards local changes', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const tv = await api.get('/api/channels').expect(200);
    await api.del(`/api/channels/${tv.body.items[0].uid}`).expect(204);
    expect((await api.get('/api/channels')).body.total).toBe(5);
    await api.post('/api/github/discard', { confirm: true }).expect(200);
    expect((await api.get('/api/channels')).body.total).toBe(6);
    expect((await api.get('/api/github/status')).body.pending.changed).toBe(false);
  });

  it('toggles playlists, reorders and duplicates entries', async () => {
    const { agent, github } = await setup();
    const api = await login(agent);
    await api.put('/api/playlists/default-additional', { enabled: false }).expect(200);
    const tv = await api.get('/api/channels?playlistId=default-tv').expect(200);
    await api.post(`/api/channels/${tv.body.items[4].uid}/move`, { toIndex: 0 }).expect(200);
    const dup = await api.post(`/api/channels/${tv.body.items[0].uid}/duplicate`).expect(201);
    expect(dup.body).toMatchObject({ disabled: true, tvgId: null, name: 'Avers (copy)' });
    const v = await api.post('/api/github/validate').expect(200);
    expect(v.body.valid).toBe(true);
    await api.post('/api/github/publish', { confirm: true }).expect(200);
    const m = parseManifest(github.files['manifest.json']);
    expect(m.playlists.find((p) => p.id === 'default-additional')).toMatchObject({ enabled: false, version: 1 });
    expect(github.files['playlists/tv.m3u'].split('\n')[1]).toContain('TelekanalRAI.ua');
    expect(pythonCheck(github.files).ok).toBe(true);
  });
});
