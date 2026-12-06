import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { readCookie, requireAuth, SESSION_COOKIE } from '../../middleware/auth.js';
import { h, parse } from '../../middleware/http.js';
import { verifyPassword } from './password.js';

const loginSchema = z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(500) });

export function authRoutes(ctx: Ctx) {
  const r = Router();
  const cookieOpts = {
    httpOnly: true,
    secure: ctx.config.session.cookieSecure,
    sameSite: 'strict' as const,
    path: '/',
  };

  r.post(
    '/login',
    h(async (req, res) => {
      const key = req.ip ?? 'unknown';
      const limit = ctx.limiter.check(key);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({ error: { code: 'RATE_LIMITED', message: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` } });
        return;
      }
      const { username, password } = parse(loginSchema, req.body);
      const hash = ctx.config.admin.passwordHash;
      const ok = !!hash && username === ctx.config.admin.username && (await verifyPassword(password, hash));
      if (!ok) {
        ctx.limiter.fail(key);
        ctx.audit.record({ user: username.slice(0, 50), action: 'auth.login_failed', targetType: 'auth', status: 'info', message: `from ${key}` });
        res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: hash ? 'Invalid username or password' : 'Administrator password is not configured on the server' } });
        return;
      }
      ctx.limiter.reset(key);
      ctx.sessions.destroy(readCookie(req, SESSION_COOKIE));
      const s = ctx.sessions.create(username);
      res.cookie(SESSION_COOKIE, s.id, { ...cookieOpts, maxAge: ctx.config.session.ttlMs });
      ctx.audit.record({ user: username, action: 'auth.login', targetType: 'auth', status: 'info', message: `from ${key}` });
      res.json({ username: s.username, csrfToken: s.csrfToken, expiresAt: new Date(s.expiresAt).toISOString() });
    }),
  );

  r.post('/logout', requireAuth(ctx.sessions), (req, res) => {
    ctx.sessions.destroy(req.session!.id);
    res.clearCookie(SESSION_COOKIE, cookieOpts);
    res.json({ ok: true });
  });

  r.get('/me', requireAuth(ctx.sessions), (req, res) => {
    const s = req.session!;
    res.json({ username: s.username, csrfToken: s.csrfToken, expiresAt: new Date(s.expiresAt).toISOString() });
  });

  return r;
}
