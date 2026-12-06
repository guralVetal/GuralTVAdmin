import { Router } from 'express';
import type { Ctx } from '../context.js';
import { h } from '../middleware/http.js';

/** Global search across channels, stations, playlists and categories. */
export function searchRoutes(ctx: Ctx) {
  const r = Router();
  r.get('/', h(async (req, res) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    if (q.length < 2) {
      res.json({ channels: [], playlists: [], categories: [] });
      return;
    }
    await ctx.catalog.ensureLoaded();
    res.json({
      channels: ctx.catalog
        .allEntries({ search: q })
        .slice(0, 15)
        .map((e) => ({ uid: e.uid, name: e.name, type: e.type, group: e.group, playlistId: e.playlistId, logo: e.logo })),
      playlists: ctx.catalog
        .state()
        .manifest.playlists.filter((p) => `${p.id} ${p.name}`.toLowerCase().includes(q))
        .map((p) => ({ id: p.id, name: p.name })),
      categories: ctx.categories
        .list()
        .filter((c) => c.name.toLowerCase().includes(q))
        .slice(0, 10)
        .map((c) => ({ id: c.id, name: c.name, type: c.type })),
    });
  }));
  return r;
}
