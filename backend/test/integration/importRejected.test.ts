import { describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';
import { FakeGitHub } from '../helpers/fakeGithub.js';

const pid = 'default-tv';
const A = 'https://a.example/list.m3u';
const B = 'https://b.example/list.m3u';
const FILE = 'admin/import-rejected.json';
const row = (name: string, group = 'Новини') => `#EXTINF:-1 tvg-id="${name}.ua" group-title="${group}",${name}\nhttps://a.example/${name}.m3u8\n`;
const content = '#EXTM3U\n' + row('RejOne') + row('RejTwo') + row('RejThree') + row('RejSport', 'Спорт');

type Api = Awaited<ReturnType<typeof login>>;
const imp = (api: Api, selected: number[], over: object = {}) =>
  api.post('/api/playlists/import', { playlistId: pid, content, mode: 'merge', selected, groups: ['Новини'], updateUrls: true, sourceUrl: A, ...over }).expect(200);
const rejected = async (api: Api, sourceUrl?: string) =>
  ((await api.post('/api/playlists/import/preview', { playlistId: pid, content, sourceUrl }).expect(200)).body.entries as { rejected: string | null }[]).map((e) => e.rejected);
const remove = async (api: Api, name: string) => {
  const items = (await api.get(`/api/playlists/${pid}`).expect(200)).body.items as { name: string; uid: string }[];
  await api.del(`/api/channels/${items.find((e) => e.name === name)!.uid}`);
};

describe('channels rejected at an import', () => {
  it('remembers unticked and deleted channels per source until they are picked again', async () => {
    const api = await login((await setup()).agent);
    await imp(api, [0, 1]);
    // RejSport is in a category that was not picked: that is remembered with the categories, not as a rejection.
    expect(await rejected(api, A)).toEqual([null, null, 'unselected', null]);

    await remove(api, 'RejOne');
    expect(await rejected(api, A)).toEqual(['removed', null, 'unselected', null]);
    expect(await rejected(api, B)).toEqual([null, null, null, null]); // another link
    expect(await rejected(api)).toEqual([null, null, null, null]); // a file

    // Left unticked again they keep their reason; picked, they are imported and forgotten.
    const r = await imp(api, [2]);
    expect(r.body).toMatchObject({ added: 1 });
    expect(await rejected(api, A)).toEqual(['removed', null, null, null]);
    await remove(api, 'RejThree');
    expect(await rejected(api, A)).toEqual(['removed', null, 'removed', null]);
  });

  it('forgets them when the changes are discarded', async () => {
    const api = await login((await setup()).agent);
    await imp(api, [0]);
    expect(await rejected(api, A)).toContain('unselected');
    await api.post('/api/github/discard', { confirm: true }).expect(200);
    expect(await rejected(api, A)).toEqual([null, null, null, null]);
  });

  it('publishes them and merges rejections of two installations', async () => {
    const github = FakeGitHub.fromFixtures();
    const api1 = await login((await setup({ github })).agent);
    const api2 = await login((await setup({ github })).agent);
    await imp(api1, [0, 1, 2]);
    await api1.post('/api/github/publish', { confirm: true }).expect(200);
    expect(github.files[FILE]).toBeUndefined(); // nothing rejected yet
    await api2.get(`/api/playlists/${pid}`).expect(200);
    await api2.post('/api/github/refresh').expect(200);

    await remove(api1, 'RejOne');
    await api1.post('/api/github/publish', { confirm: true }).expect(200);
    expect(JSON.stringify(JSON.parse(github.files[FILE]))).toContain('"rejone|rejone.ua":"removed"');
    await remove(api2, 'RejTwo');
    await api2.post('/api/github/refresh').expect(200);
    expect(await rejected(api2, A)).toEqual(['removed', 'removed', null, null]);
  });
});
