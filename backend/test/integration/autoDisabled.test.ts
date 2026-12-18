import { describe, expect, it } from 'vitest';
import { login, setup } from '../helpers/app.js';
import { FakeGitHub } from '../helpers/fakeGithub.js';

/** Avers disabled by the stream-check bot (guraltv-auto-off), IRT disabled by hand, the rest enabled. */
function catalog() {
  const base = FakeGitHub.fromFixtures();
  const tv = base.files['playlists/tv.m3u']
    .split('\n')
    .map((line, i, all) => {
      if (/tvg-id="Avers\.ua"/.test(line)) return `#GURALTV-DISABLED ${line.replace(',Avers', ' guraltv-auto-off="2026-12-18",Avers')}`;
      if (/tvg-id="IRT\.ua"/.test(line)) return `#GURALTV-DISABLED ${line}`;
      const prev = all[i - 1] ?? '';
      if (!line.startsWith('#') && line.trim() && /tvg-id="(Avers|IRT)\.ua"/.test(prev)) return `#GURALTV-DISABLED ${line}`;
      return line;
    })
    .join('\n');
  return new FakeGitHub({ ...base.files, 'playlists/tv.m3u': tv });
}

describe('entries disabled by the stream-check bot', () => {
  it('are told apart from manually disabled ones in lists, monitoring and categories', async () => {
    const { agent } = await setup({ github: catalog() });
    const api = await login(agent);
    const all = await api.get('/api/channels?pageSize=500').expect(200);
    const avers = all.body.items.find((e: { name: string }) => e.name === 'Avers');
    const irt = all.body.items.find((e: { name: string }) => e.name === 'IRT');
    expect(avers).toMatchObject({ disabled: true, autoDisabled: true, autoDisabledAt: '2026-12-18' });
    expect(avers.extraAttributes['guraltv-auto-off']).toBe('2026-12-18');
    expect(irt).toMatchObject({ disabled: true, autoDisabled: false, autoDisabledAt: null });

    const bot = await api.get('/api/channels?disabled=bot').expect(200);
    expect(bot.body.items.map((e: { name: string }) => e.name)).toEqual(['Avers']);
    const manual = await api.get('/api/channels?disabled=manual').expect(200);
    expect(manual.body.items.map((e: { name: string }) => e.name)).toEqual(['IRT']);

    const monDefault = await api.get('/api/monitoring/results?pageSize=500').expect(200);
    expect(monDefault.body.items.some((e: { disabled: boolean }) => e.disabled)).toBe(false);
    expect(monDefault.body.autoDisabled).toBe(1);
    const monBot = await api.get('/api/monitoring/results?state=bot').expect(200);
    expect(monBot.body.items.map((e: { name: string }) => e.name)).toEqual(['Avers']);
    const monAll = await api.get('/api/monitoring/results?state=all&pageSize=500&type=TV').expect(200);
    expect(monAll.body.items.map((e: { name: string }) => e.name)).toEqual(expect.arrayContaining(['Avers', 'IRT', 'NTK']));

    const cats = await api.get('/api/categories?type=TV').expect(200);
    const regional = cats.body.items.find((c: { name: string }) => c.name === 'Регіональні');
    expect(regional.autoDisabledCount).toBe(1);
    expect(regional.count - regional.enabledCount).toBe(2);
  });

  it('a state set by hand drops the bot mark', async () => {
    const { agent, ctx } = await setup({ github: catalog() });
    const api = await login(agent);
    const all = await api.get('/api/channels?pageSize=500').expect(200);
    const avers = all.body.items.find((e: { name: string }) => e.name === 'Avers');

    // "Keep disabled": stays disabled, becomes manual
    const kept = await api.patch(`/api/channels/${avers.uid}/state`, { disabled: true }).expect(200);
    expect(kept.body).toMatchObject({ disabled: true, autoDisabled: false });
    expect(ctx.catalog.getEntry(avers.uid).attributes['guraltv-auto-off']).toBeUndefined();

    // a copy of a bot-disabled entry is a manual one
    const { agent: a2 } = await setup({ github: catalog() });
    const api2 = await login(a2);
    const list2 = await api2.get('/api/channels?pageSize=500').expect(200);
    const avers2 = list2.body.items.find((e: { name: string }) => e.name === 'Avers');
    const copy = await api2.post(`/api/channels/${avers2.uid}/duplicate`).expect(201);
    expect(copy.body).toMatchObject({ disabled: true, autoDisabled: false });
    // enabling by hand drops the mark too
    const on = await api2.patch(`/api/channels/${avers2.uid}/state`, { disabled: false }).expect(200);
    expect(on.body).toMatchObject({ disabled: false, autoDisabled: false });
    expect(on.body.extraAttributes['guraltv-auto-off']).toBeUndefined();
  });
});
