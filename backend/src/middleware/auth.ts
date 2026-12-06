import type { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { Session, SessionStore } from '../modules/auth/sessions.js';

declare module 'express-serve-static-core' {
  interface Request {
    session?: Session;
  }
}

export const SESSION_COOKIE = 'gtv_session';

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Requires a valid session cookie. State-changing requests must also carry the session's CSRF
 * token in the X-CSRF-Token header (the cookie is SameSite=Strict as a second layer).
 */
export function requireAuth(sessions: SessionStore) {
  return (req: Request, res: Response, next: NextFunction) => {
    const s = sessions.get(readCookie(req, SESSION_COOKIE));
    if (!s) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
      return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const token = req.get('x-csrf-token') ?? '';
      if (!safeEqual(token, s.csrfToken)) {
        res.status(403).json({ error: { code: 'CSRF', message: 'Invalid or missing CSRF token' } });
        return;
      }
    }
    req.session = s;
    next();
  };
}
