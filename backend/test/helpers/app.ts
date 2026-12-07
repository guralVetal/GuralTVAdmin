import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp, createContext } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import type { checkStream } from '../../src/modules/monitoring/checker.js';
import type { ShortLinkProvider } from '../../src/lib/shortLinks.js';
import { FakeGitHub } from './fakeGithub.js';

export const PASSWORD = 'correct horse battery';

export async function setup(opts: { checker?: typeof checkStream; github?: FakeGitHub; env?: Record<string, string>; shortLinks?: ShortLinkProvider } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'gtv-admin-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD),
    GITHUB_OWNER: 'guralVetal',
    GITHUB_REPOSITORY: 'iptv-playlists',
    GITHUB_BRANCH: 'main',
    SHORTLINK_PROVIDER: 'none',
    ...opts.env,
  });
  const github = opts.github ?? FakeGitHub.fromFixtures();
  const ctx = createContext(config, github, opts.checker, opts.shortLinks ?? null);
  const app = createApp(ctx);
  const agent = request.agent(app);
  return { app, agent, ctx, github, dataDir };
}

/** Logs in and returns helpers that send the CSRF header. */
export async function login(agent: ReturnType<typeof request.agent>) {
  const res = await agent.post('/api/auth/login').send({ username: 'admin', password: PASSWORD }).expect(200);
  const csrf = res.body.csrfToken as string;
  return {
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set('X-CSRF-Token', csrf).send(body ?? {}),
    put: (url: string, body?: object) => agent.put(url).set('X-CSRF-Token', csrf).send(body ?? {}),
    patch: (url: string, body?: object) => agent.patch(url).set('X-CSRF-Token', csrf).send(body ?? {}),
    del: (url: string) => agent.delete(url).set('X-CSRF-Token', csrf),
  };
}
