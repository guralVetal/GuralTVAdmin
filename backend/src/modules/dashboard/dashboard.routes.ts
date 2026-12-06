import { Router } from 'express';
import type { Ctx } from '../../context.js';
import { h } from '../../middleware/http.js';

export function dashboardRoutes(ctx: Ctx) {
  const r = Router();
  r.get('/stats', h(async (_req, res) => {
    await ctx.catalog.ensureLoaded();
    const s = ctx.catalog.state();
    const entries = ctx.catalog.allEntries();
    const tv = entries.filter((e) => e.type === 'TV');
    const radio = entries.filter((e) => e.type === 'RADIO');
    let remote = null;
    try {
      remote = await ctx.catalog.remoteHead();
    } catch {
      /* offline */
    }
    const categories = ctx.categories.list();
    const playlists = s.manifest.playlists.map((p) => {
      const list = entries.filter((e) => e.playlistId === p.id);
      return { id: p.id, name: p.name, type: p.type, enabled: p.enabled, entries: list.length, version: s.baseManifest.playlists.find((b) => b.id === p.id)?.version ?? 0 };
    });
    res.json({
      counts: {
        tv: tv.length,
        tvEnabled: tv.filter((e) => !e.disabled).length,
        radio: radio.length,
        radioEnabled: radio.filter((e) => !e.disabled).length,
        playlists: s.manifest.playlists.length,
        playlistsEnabled: s.manifest.playlists.filter((p) => p.enabled).length,
        categories: categories.length,
        categoriesTv: categories.filter((c) => c.type === 'TV').length,
        categoriesRadio: categories.filter((c) => c.type === 'RADIO').length,
      },
      streams: ctx.monitoring.stats(),
      lastPublication: ctx.publishing.lastSuccess() ?? null,
      catalog: { version: s.baseManifest.version, updatedAt: s.baseManifest.updatedAt, baseSha: s.baseSha, baseDate: s.baseDate },
      sync: {
        remoteSha: remote?.sha ?? null,
        remoteDate: remote?.date ?? null,
        remoteMessage: remote?.message ?? null,
        behind: remote ? remote.sha !== s.baseSha : null,
        pending: ctx.publishing.pendingSummary(),
      },
      playlists,
      recentChanges: ctx.audit.recent(8, (r) => !r.action.startsWith('auth.')),
      recentlyAdded: ctx.audit.recent(6, (r) => r.action === 'channel.created' || r.action === 'radio.created'),
      job: ctx.monitoring.currentJob(),
      repoUrl: ctx.client.repoUrl,
    });
  }));
  return r;
}
