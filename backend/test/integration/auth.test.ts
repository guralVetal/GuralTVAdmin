import { describe, expect, it } from 'vitest';
import { login, PASSWORD, setup } from '../helpers/app.js';

describe('authentication', () => {
  it('rejects unauthenticated API access', async () => {
    const { agent } = await setup();
    await agent.get('/api/channels').expect(401);
    await agent.get('/api/health').expect(200);
  });

  it('logs in with an HttpOnly SameSite cookie and logs out', async () => {
    const { agent } = await setup();
    const res = await agent.post('/api/auth/login').send({ username: 'admin', password: PASSWORD }).expect(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(res.body.csrfToken).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
    await agent.get('/api/auth/me').expect(200);
    await agent.post('/api/auth/logout').set('X-CSRF-Token', res.body.csrfToken).expect(200);
    await agent.get('/api/auth/me').expect(401);
  });

  it('rejects wrong credentials and rate-limits repeated failures', async () => {
    const { agent } = await setup();
    for (let i = 0; i < 5; i++) await agent.post('/api/auth/login').send({ username: 'admin', password: 'nope' }).expect(401);
    await agent.post('/api/auth/login').send({ username: 'admin', password: PASSWORD }).expect(429);
  });

  it('requires the CSRF token for state-changing requests', async () => {
    const { agent } = await setup();
    await login(agent);
    await agent.post('/api/github/refresh').send({}).expect(403);
    await agent.post('/api/github/refresh').set('X-CSRF-Token', 'wrong').send({}).expect(403);
  });

  it('never returns the GitHub token', async () => {
    const { agent } = await setup();
    const api = await login(agent);
    const res = await api.get('/api/settings').expect(200);
    expect(res.body.github.tokenConfigured).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/token":\s*"/);
  });
});
