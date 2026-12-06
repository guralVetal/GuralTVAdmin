import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../../lib/errors.js';
import type { Ctx } from '../../context.js';
import { h, parse, user } from '../../middleware/http.js';

export function githubRoutes(ctx: Ctx) {
  const r = Router();

  r.get('/status', h(async (_req, res) => {
    let remote = null;
    let remoteError: string | null = null;
    try {
      remote = await ctx.catalog.remoteHead(30_000);
    } catch (e) {
      remoteError = (e as Error).message;
    }
    if (!ctx.catalog.loaded) {
      try {
        await ctx.catalog.ensureLoaded();
      } catch {
        /* reported below */
      }
    }
    if (!ctx.catalog.loaded) {
      res.json({ configured: ctx.client.configured, repoUrl: ctx.client.repoUrl, branch: ctx.client.branch, loaded: false, loadError: ctx.catalog.loadError ?? remoteError, remote, remoteError });
      return;
    }
    const s = ctx.catalog.state();
    const pending = ctx.publishing.pendingSummary();
    const out = ctx.catalog.buildOutput(s);
    res.json({
      configured: ctx.client.configured,
      repoUrl: ctx.client.repoUrl,
      branch: ctx.client.branch,
      loaded: true,
      baseSha: s.baseSha,
      baseDate: s.baseDate,
      loadedAt: s.loadedAt,
      remote,
      remoteError,
      behind: remote ? remote.sha !== s.baseSha : null,
      schemaVersion: s.baseManifest.schemaVersion,
      catalogVersion: s.baseManifest.version,
      nextCatalogVersion: out.manifest.version,
      updatedAt: s.baseManifest.updatedAt,
      playlists: s.baseManifest.playlists.map((p) => ({ id: p.id, name: p.name, version: p.version, sha256: p.sha256, enabled: p.enabled })),
      pending,
      lastPublication: ctx.publishing.lastSuccess() ?? null,
    });
  }));

  r.get('/manifest', h(async (req, res) => {
    await ctx.catalog.ensureLoaded();
    const s = ctx.catalog.state();
    if (req.query.source === 'draft') res.type('application/json').send(ctx.catalog.buildOutput(s).manifestText);
    else res.type('application/json').send(s.baseManifestText);
  }));

  r.post('/validate', h(async (_req, res) => {
    await ctx.catalog.ensureLoaded();
    res.json(ctx.publishing.validate());
  }));

  r.post('/preview', h(async (_req, res) => {
    await ctx.catalog.ensureLoaded();
    res.json(ctx.publishing.preview());
  }));

  r.post('/publish', h(async (req, res) => {
    const b = parse(z.object({ confirm: z.literal(true), message: z.string().max(2000).optional() }), req.body ?? {});
    if (!b.confirm) throw badRequest('Publishing requires confirmation');
    res.json(await ctx.publishing.publish(user(req), b.message));
  }));

  r.post('/refresh', h(async (req, res) => {
    res.json(await ctx.catalog.refresh(user(req)));
  }));

  r.post('/discard', h(async (req, res) => {
    await ctx.catalog.ensureLoaded();
    parse(z.object({ confirm: z.literal(true) }), req.body ?? {});
    ctx.catalog.discard(user(req));
    res.json({ ok: true });
  }));

  r.get('/history', h(async (req, res) => {
    const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30), path: z.string().optional() }), req.query);
    res.json({ items: await ctx.client.listCommits({ page: q.page, perPage: q.pageSize, path: q.path }), page: q.page, pageSize: q.pageSize, repoUrl: ctx.client.repoUrl });
  }));

  r.get('/history/:sha', h(async (req, res) => {
    const sha = parse(z.string().regex(/^[0-9a-f]{7,40}$/i), req.params.sha);
    res.json(await ctx.client.getCommit(sha));
  }));

  r.get('/publications', (_req, res) => {
    res.json({ items: ctx.publishing.publications().slice(0, 100) });
  });

  return r;
}
