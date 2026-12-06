import { randomBytes } from 'node:crypto';

export interface Session {
  id: string;
  username: string;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
}

/** Server-side sessions; the cookie only carries a random 256-bit id. */
export class SessionStore {
  private sessions = new Map<string, Session>();
  constructor(private ttlMs: number) {}

  create(username: string): Session {
    this.sweep();
    const now = Date.now();
    const s: Session = {
      id: randomBytes(32).toString('base64url'),
      username,
      csrfToken: randomBytes(24).toString('base64url'),
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.sessions.set(s.id, s);
    return s;
  }

  get(id: string | undefined): Session | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.expiresAt < Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return s;
  }

  destroy(id: string | undefined) {
    if (id) this.sessions.delete(id);
  }

  private sweep() {
    const now = Date.now();
    for (const [id, s] of this.sessions) if (s.expiresAt < now) this.sessions.delete(id);
  }
}

/** Fixed-window failed-login limiter per client IP. */
export class LoginLimiter {
  private attempts = new Map<string, { count: number; resetAt: number }>();
  constructor(private max = 5, private windowMs = 15 * 60_000) {}

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const a = this.attempts.get(key);
    if (!a || a.resetAt < Date.now()) return { allowed: true, retryAfterSec: 0 };
    return { allowed: a.count < this.max, retryAfterSec: Math.ceil((a.resetAt - Date.now()) / 1000) };
  }

  fail(key: string) {
    const now = Date.now();
    const a = this.attempts.get(key);
    if (!a || a.resetAt < now) this.attempts.set(key, { count: 1, resetAt: now + this.windowMs });
    else a.count++;
  }

  reset(key: string) {
    this.attempts.delete(key);
  }
}
