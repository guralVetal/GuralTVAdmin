import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { h, parse, user } from '../../middleware/http.js';

const type = z.enum(['TV', 'RADIO']);
const name = z.string().trim().min(1).max(100).refine((v) => !/["\r\n]/.test(v), 'Must not contain quotes or line breaks');

export function categoryRoutes(ctx: Ctx) {
  const r = Router();
  r.use(h(async (_req, _res, next) => {
    await ctx.catalog.ensureLoaded();
    next();
  }));

  r.get('/', (req, res) => {
    const t = req.query.type ? parse(type, req.query.type) : undefined;
    res.json({
      items: ctx.categories.list(t),
      uncategorized: { TV: ctx.categories.uncategorized('TV'), RADIO: ctx.categories.uncategorized('RADIO') },
    });
  });
  r.post('/', (req, res) => {
    res.status(201).json(ctx.categories.create(user(req), parse(z.object({ name, type }), req.body)));
  });
  r.post('/reorder', (req, res) => {
    const b = parse(z.object({ type, ids: z.array(z.string()).max(1000) }), req.body);
    ctx.categories.reorder(user(req), b.type, b.ids);
    res.json({ ok: true });
  });
  r.put('/:id', (req, res) => {
    res.json(ctx.categories.update(user(req), String(req.params.id), parse(z.object({ name: name.optional(), type: type.optional() }), req.body)));
  });
  r.delete('/:id', (req, res) => {
    const q = parse(z.object({ reassignTo: z.string().optional(), force: z.enum(['true', 'false']).optional() }), req.query);
    ctx.categories.remove(user(req), String(req.params.id), { reassignTo: q.reassignTo, force: q.force === 'true' });
    res.status(204).end();
  });
  // Registered before '/:id/assign', which would take "uncategorized" for an id.
  r.post('/uncategorized/assign', (req, res) => {
    const b = parse(z.object({ type }), req.body);
    res.json(ctx.categories.assignUncategorized(user(req), b.type));
  });
  r.post('/:id/assign', (req, res) => {
    const { uids } = parse(z.object({ uids: z.array(z.string()).min(1).max(5000) }), req.body);
    res.json(ctx.categories.assign(user(req), String(req.params.id), uids));
  });
  return r;
}
