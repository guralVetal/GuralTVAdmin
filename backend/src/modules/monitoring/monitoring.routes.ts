import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { h, paginate, paginationSchema, parse, user } from '../../middleware/http.js';
import { withMonitoring } from '../channels/channels.routes.js';
import { streamProbe, upstreamHeaders } from '../player/media.js';

export function monitoringRoutes(ctx: Ctx) {
  const r = Router();
  r.use(h(async (_req, _res, next) => {
    await ctx.catalog.ensureLoaded();
    next();
  }));

  /** Single check: bounded by timeout × retries, runs through the shared worker pool. */
  r.post('/check/:id', h(async (req, res) => {
    const e = ctx.catalog.getEntry(String(req.params.id));
    const result = await ctx.monitoring.checkOne(e);
    res.json({ uid: e.uid, ...result });
  }));

  /**
   * Checks a stream that is not in the catalog yet (a channel offered by an import), with the
   * User-Agent / Referer the source gives for it. The result is returned, not stored.
   */
  r.post('/check-stream', h(async (req, res) => {
    const b = parse(streamProbe, req.body);
    const headers = upstreamHeaders({ userAgent: b.userAgent ?? null, referrer: b.referrer ?? null, urlSuffix: b.urlSuffix ?? null });
    const result = await ctx.monitoring.probe({ url: b.url, userAgent: headers['User-Agent'] ?? null, referrer: headers.Referer ?? null });
    res.json(result);
  }));

  r.post('/check-selected', (req, res) => {
    const { ids } = parse(z.object({ ids: z.array(z.string()).min(1).max(5000) }), req.body);
    const set = new Set(ids);
    const job = ctx.monitoring.startJob('selected', ctx.monitoring.targets((e) => set.has(e.uid)), user(req));
    res.status(202).json(job);
  });

  r.post('/check-all', (req, res) => {
    const type = req.body?.type as 'TV' | 'RADIO' | undefined;
    const job = ctx.monitoring.startJob('all', ctx.monitoring.targets().filter((t) => !type || t.type === type), user(req));
    res.status(202).json(job);
  });

  r.post('/retry-failed', (req, res) => {
    const failed = ctx.monitoring.targets().filter((t) => ['offline', 'timeout', 'error'].includes(ctx.monitoring.status(t.url)));
    res.status(202).json(ctx.monitoring.startJob('failed', failed, user(req)));
  });

  r.post('/cancel', (_req, res) => {
    ctx.monitoring.cancelJob();
    res.json({ job: ctx.monitoring.currentJob() });
  });

  r.get('/job', (_req, res) => {
    res.json({ job: ctx.monitoring.currentJob(), nextRunAt: ctx.monitoring.nextRunAt(), settings: ctx.settings.get().monitoring });
  });

  r.get('/results', (req, res) => {
    const q = parse(
      paginationSchema.extend({
        type: z.enum(['TV', 'RADIO']).optional(),
        status: z.enum(['online', 'offline', 'timeout', 'error', 'unknown', 'checking']).optional(),
        category: z.string().optional(),
        playlistId: z.string().optional(),
        search: z.string().optional(),
        includeDisabled: z.enum(['true', 'false']).optional(),
        /**
         * Which entries of enabled playlists: 'enabled' (the default, what the checks cover), 'disabled', 'bot'
         * (disabled by the stream-check bot), 'manual' (disabled by hand) or 'all'.
         */
        state: z.enum(['enabled', 'disabled', 'bot', 'manual', 'all']).optional(),
      }),
      req.query,
    );
    const enabledPlaylists = new Set(ctx.catalog.state().manifest.playlists.filter((p) => p.enabled).map((p) => p.id));
    const state = q.state ?? (q.includeDisabled === 'true' ? 'all' : 'enabled');
    const inEnabled = ctx.catalog
      .allEntries({ type: q.type, playlistId: q.playlistId, search: q.search, group: q.category })
      .filter((e) => q.includeDisabled === 'true' || enabledPlaylists.has(e.playlistId));
    let items = inEnabled
      .filter((e) => {
        if (state === 'enabled') return !e.disabled;
        if (state === 'disabled') return e.disabled;
        if (state === 'bot') return e.autoDisabled;
        if (state === 'manual') return e.disabled && !e.autoDisabled;
        return true;
      })
      .map((e) => withMonitoring(ctx, e));
    if (q.status) items = items.filter((i) => i.monitoring.status === q.status);
    const autoDisabled = inEnabled.filter((e) => e.autoDisabled).length;
    res.json({ ...paginate(items, q.page, q.pageSize), stats: ctx.monitoring.stats(), autoDisabled, job: ctx.monitoring.currentJob() });
  });

  return r;
}
