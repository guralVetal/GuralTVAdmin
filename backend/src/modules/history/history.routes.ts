import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { paginationSchema, parse } from '../../middleware/http.js';

export function historyRoutes(ctx: Ctx) {
  const r = Router();
  r.get('/', (req, res) => {
    const q = parse(
      paginationSchema.extend({
        from: z.string().optional(),
        to: z.string().optional(),
        action: z.string().optional(),
        search: z.string().optional(),
        playlistId: z.string().optional(),
        status: z.enum(['pending', 'published', 'discarded', 'failed', 'info']).optional(),
      }),
      req.query,
    );
    res.json({ ...ctx.audit.query(q), repoUrl: ctx.client.repoUrl });
  });
  r.get('/actions', (_req, res) => {
    res.json({ items: ctx.audit.actions() });
  });
  return r;
}
