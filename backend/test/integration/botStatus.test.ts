import { describe, expect, it } from 'vitest';
import { parseStatusFile, STATUS_FILE, urlKey } from '../../src/modules/monitoring/botStatus.js';
import type { checkStream } from '../../src/modules/monitoring/checker.js';
import { login, setup } from '../helpers/app.js';

const checker = (async () => ({ status: 'online', httpCode: 200, responseTimeMs: 5, method: 'HEAD', finalUrl: null, contentType: null, error: null })) as unknown as typeof checkStream;

type Result = { status: string; checkedAt: string; lastOnlineAt?: string; httpCode?: number; error?: string };
const file = (results: Record<string, Result>, checkedAt = '2026-12-23T06:19:05Z') =>
  JSON.stringify({ version: 1, checkedAt, results: Object.fromEntries(Object.entries(results).map(([url, r]) => [urlKey(url), r])) });

async function start() {
  const s = await setup({ checker });
  const http = await login(s.agent);
  await s.ctx.catalog.ensureLoaded();
  const entry = s.ctx.catalog.allEntries({ type: 'TV' })[0];
  const get = async () => (await http.get(`/api/channels/${entry.uid}`).expect(200)).body.monitoring;
  return { ...s, http, entry, get };
}

describe('results of the stream-check bot', () => {
  it('hashes URLs exactly like stream_checker.py', () => {
    expect(urlKey('https://example.com/live.m3u8?token=абв')).toBe('b0fdcbffe7dde42c');
    expect(urlKey(' https://example.com/live.m3u8?token=абв|User-Agent=x')).toBe('b0fdcbffe7dde42c');
  });

  it('ignores broken records and rejects unknown formats', () => {
    const r = parseStatusFile('{"version":1,"results":{"a":{"status":"online","checkedAt":"nope"},"b":null,"c":{"status":"x","checkedAt":"2026-12-23T06:00:00Z"}}}');
    expect(r).toEqual({ checkedAt: null, results: {} });
    expect(() => parseStatusFile('{"version":2,"results":{}}')).toThrow(/unsupported/);
  });

  it('shows the bot check, then a newer admin check, then a newer bot check', async () => {
    const { ctx, github, http, entry, get } = await start();
    expect(await get()).toMatchObject({ status: 'unknown', checkedAt: null, checkedBy: null });

    github.pushBranch('status', { [STATUS_FILE]: file({ [entry.url]: { status: 'offline', checkedAt: '2026-12-23T06:10:00Z', lastOnlineAt: '2026-12-22T06:10:00Z', httpCode: 404, error: 'HTTP 404' } }) });
    await ctx.botStatus.sync();
    expect(await get()).toMatchObject({ status: 'offline', checkedAt: '2026-12-23T06:10:00.000Z', lastOnlineAt: '2026-12-22T06:10:00.000Z', httpCode: 404, checkedBy: 'bot' });
    expect((await http.get('/api/monitoring/job').expect(200)).body.bot).toEqual({ checkedAt: '2026-12-23T06:19:05.000Z', error: null });

    // Make the bot's check older than the admin's, whatever today's date is.
    github.pushBranch('status', { [STATUS_FILE]: file({ [entry.url]: { status: 'offline', checkedAt: '2020-01-01T00:00:00Z' } }) });
    await ctx.botStatus.sync();
    await http.post(`/api/monitoring/check/${entry.uid}`).expect(200);
    const own = await get();
    expect(own).toMatchObject({ status: 'online', checkedBy: 'admin' });

    const later = new Date(Date.now() + 60_000).toISOString();
    github.pushBranch('status', { [STATUS_FILE]: file({ [entry.url]: { status: 'timeout', checkedAt: later } }) });
    await ctx.botStatus.sync();
    expect(await get()).toMatchObject({ status: 'timeout', checkedAt: later, lastOnlineAt: own.checkedAt, checkedBy: 'bot' });
  });

  it('works without the status branch and keeps the old results when the file is broken', async () => {
    const { ctx, github, entry, get } = await start();
    await ctx.botStatus.sync();
    expect(ctx.botStatus.info()).toEqual({ checkedAt: null, error: null });
    github.pushBranch('status', { [STATUS_FILE]: file({ [entry.url]: { status: 'online', checkedAt: '2026-12-23T06:10:00Z' } }) });
    await ctx.botStatus.sync();
    github.pushBranch('status', { [STATUS_FILE]: 'not json' });
    await ctx.botStatus.sync();
    expect(ctx.botStatus.info().error).toBeTruthy();
    expect(await get()).toMatchObject({ status: 'online', checkedBy: 'bot' });
  });
});

describe('automatic catalog sync', () => {
  // The fixtures as the repository stores them, whatever line endings Git checked them out with.
  const lf = async () => {
    const s = await start();
    s.github.pushExternal(Object.fromEntries(Object.entries(s.github.files).map(([p, t]) => [p, t.replace(/\r\n/g, '\n')])));
    await s.ctx.catalog.refresh('test');
    s.ctx.catalog.discard('test');
    return s;
  };

  it('loads new commits when nothing is unpublished', async () => {
    const { ctx, github } = await lf();
    const sha = github.pushExternal({ 'README.md': 'new' });
    await ctx.botStatus.sync(true);
    expect(ctx.catalog.state().baseSha).toBe(sha);
  });

  it('leaves a working copy with unpublished changes alone', async () => {
    const { ctx, github, entry } = await lf();
    ctx.catalog.setDisabled('admin', entry.uid, true);
    const before = ctx.catalog.state().baseSha;
    github.pushExternal({ 'README.md': 'new' });
    await ctx.botStatus.sync(true);
    expect(ctx.catalog.state().baseSha).toBe(before);
    expect(ctx.catalog.getEntry(entry.uid).disabled).toBe(true);
  });

  it('does not lose a change made while the new state is downloading', async () => {
    const { ctx, github, entry } = await lf();
    const before = ctx.catalog.state().baseSha;
    github.pushExternal({ 'README.md': 'new' });
    const read = github.readFiles.bind(github);
    github.readFiles = async (ref, paths) => {
      if (!ctx.catalog.getEntry(entry.uid).disabled) ctx.catalog.setDisabled('admin', entry.uid, true);
      return read(ref, paths);
    };
    await ctx.catalog.refreshIfClean('system');
    expect(ctx.catalog.state().baseSha).toBe(before);
    expect(ctx.catalog.getEntry(entry.uid).disabled).toBe(true);
  });
});
