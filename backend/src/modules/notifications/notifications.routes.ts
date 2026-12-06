import { Router } from 'express';
import type { Ctx } from '../../context.js';

export function notificationRoutes(ctx: Ctx) {
  const r = Router();
  r.get('/', (_req, res) => {
    res.json(ctx.notifications.list());
  });
  r.post('/read-all', (_req, res) => {
    ctx.notifications.markAllRead();
    res.json({ ok: true });
  });
  return r;
}
