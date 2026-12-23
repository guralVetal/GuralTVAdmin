import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { h, paginate, paginationSchema, parse, user } from '../../middleware/http.js';
import { withMonitoring } from '../channels/channels.routes.js';
import { streamProbe, upstreamHeaders } from '../player/media.js';
import { findDuplicates } from './duplicates.js';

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
    res.json({ job: ctx.monitoring.currentJob(), nextRunAt: ctx.monitoring.nextRunAt(), settings: ctx.settings.get().monitoring, bot: ctx.botStatus.info() });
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
        /** Only entries that have copies (the same stream URL or tvg-id / name), in one playlist or the whole catalog. */
        duplicates: z.enum(['playlist', 'catalog']).optional(),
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
    let duplicateGroups: number | undefined;
    if (q.duplicates) {
      // Copies are looked for among all entries of enabled playlists, whatever the other filters show.
      const pool = ctx.catalog
        .allEntries({ type: q.type })
        .filter((e) => q.includeDisabled === 'true' || enabledPlaylists.has(e.playlistId));
      const dups = findDuplicates(pool, q.duplicates);
      const order = new Map(pool.map((e, i) => [e.uid, i]));
      const groupOrder = new Map<string, number>();
      for (const e of pool) {
        const d = dups.get(e.uid);
        if (d && !groupOrder.has(d.group)) groupOrder.set(d.group, groupOrder.size);
      }
      // Copies of one channel next to each other, groups in catalog order.
      const withDup = items
        .filter((i) => dups.has(i.uid))
        .map((i) => ({ ...i, duplicates: dups.get(i.uid)! }))
        .sort((a, b) => groupOrder.get(a.duplicates.group)! - groupOrder.get(b.duplicates.group)! || order.get(a.uid)! - order.get(b.uid)!);
      duplicateGroups = new Set(withDup.map((i) => i.duplicates.group)).size;
      items = withDup;
    }
    const autoDisabled = inEnabled.filter((e) => e.autoDisabled).length;
    res.json({ ...paginate(items, q.page, q.pageSize), stats: ctx.monitoring.stats(), autoDisabled, duplicateGroups, job: ctx.monitoring.currentJob() });
  });

  /** Enables or disables many entries (TV and radio alike) at once. Unknown ids fail the whole request. */
  r.post('/state', (req, res) => {
    const { ids, disabled } = parse(z.object({ ids: z.array(z.string()).min(1).max(5000), disabled: z.boolean() }), req.body);
    const unique = [...new Set(ids)];
    for (const uid of unique) ctx.catalog.getEntry(uid); // 404 before anything changes
    let changed = 0;
    for (const uid of unique) {
      const before = ctx.catalog.getEntry(uid);
      const after = ctx.catalog.setDisabled(user(req), uid, disabled);
      if (before.disabled !== after.disabled) changed++;
    }
    res.json({ changed, total: unique.length });
  });

  return r;
}
