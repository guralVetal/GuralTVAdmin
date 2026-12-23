import express, { Router } from 'express';
import { z } from 'zod';
import { classify, importKey, rejectionKey, stableKey } from '../../lib/classify.js';
import { badRequest } from '../../lib/errors.js';
import { CATALOG_STREAM_SCHEMES, entryGroup, entryLogo, parseM3u, urlScheme } from '../../lib/m3u.js';
import type { Ctx } from '../../context.js';
import { h, parse, user } from '../../middleware/http.js';
import { applyFields, playlistType, vlcOpt, type CatalogEntry } from '../catalog/model.js';
import { clearRejected, setRejected, type PlaylistSource } from '../catalog/shared.js';
import { withMonitoring } from '../channels/channels.routes.js';
import { FetchError, fetchText } from '../monitoring/checker.js';
import { categoryFor } from '../../lib/categories.js';
import { attrSafeGroup, SOURCE_GROUP_ATTR, sourceTag } from '../../lib/sourceTag.js';
import { fetchStations, normaliseRbOptions, RadioBrowserError, radioBrowserOptions, stationsToM3u } from '../../lib/radioBrowser.js';

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const httpUrl = z.string().trim().max(2000).url().refine((u) => /^https?:\/\//i.test(u), 'Use an http:// or https:// link');

const importBase = z.object({
  playlistId: z.string().min(1),
  content: z.string().min(1).max(20 * 1024 * 1024),
  filename: z.string().max(300).optional(),
  sourceUrl: httpUrl.optional(),
  /** Set when the content came from Radio Browser; remembered instead of a link. */
  radioBrowser: radioBrowserOptions.optional(),
});

const importApply = importBase.extend({
  mode: z.enum(['merge', 'replace', 'replace-groups']),
  /** Source categories the admin picked ('' = no category). Required for replace-groups; remembered with the link. */
  groups: z.array(z.string().trim().max(200)).max(5000).optional(),
  selected: z.array(z.number().int().min(0)).max(100000),
  confirmReplace: z.boolean().optional(),
  group: z.string().trim().max(100).refine((v) => !/["\r\n]/.test(v)).optional(),
  /** Selected entries that match a current one by tvg-id / name but carry another URL update that entry's URL. */
  updateUrls: z.boolean().optional(),
});

/** sourceTag() of where import content came from; undefined for a file upload. */
function importTag(b: { sourceUrl?: string; radioBrowser?: unknown }): string | undefined {
  if (b.radioBrowser) return sourceTag({ kind: 'radio-browser', url: '' });
  return b.sourceUrl ? sourceTag({ kind: 'url', url: b.sourceUrl }) : undefined;
}

export function playlistRoutes(ctx: Ctx, fetcher: typeof fetchText = fetchText) {
  const r = Router();
  r.use(h(async (_req, _res, next) => {
    await ctx.catalog.ensureLoaded();
    next();
  }));

  const lastModified = new Map<string, { at: number; commit: unknown }>();
  async function lastCommitFor(path: string) {
    const c = lastModified.get(path);
    if (c && Date.now() - c.at < 5 * 60_000) return c.commit;
    try {
      const [commit] = await ctx.client.listCommits({ page: 1, perPage: 1, path });
      lastModified.set(path, { at: Date.now(), commit: commit ?? null });
      return commit ?? null;
    } catch {
      return null;
    }
  }

  async function overview(id: string) {
    const s = ctx.catalog.state();
    const out = ctx.catalog.buildOutput(s);
    const p = s.manifest.playlists.find((x) => x.id === id)!;
    const published = s.baseManifest.playlists.find((x) => x.id === id);
    const file = out.files.find((f) => f.playlistId === id)!;
    const entries = ctx.catalog.allEntries({ playlistId: id });
    const lastPub = ctx.publishing.publications().find((x) => x.status === 'success' && x.playlists.some((pp) => pp.id === id));
    return {
      id: p.id,
      name: p.name,
      description: p.description ?? null,
      type: playlistType(p),
      url: p.url,
      shortUrl: p.shortUrl ?? null,
      path: file.path,
      epgUrl: p.epgUrl ?? null,
      enabled: p.enabled,
      publishedEnabled: published?.enabled ?? null,
      version: published?.version ?? 0,
      nextVersion: out.manifest.playlists.find((x) => x.id === id)?.version ?? 0,
      sha256: published?.sha256 ?? null,
      entries: entries.length,
      tv: entries.filter((e) => e.type === 'TV').length,
      radio: entries.filter((e) => e.type === 'RADIO').length,
      disabledEntries: entries.filter((e) => e.disabled).length,
      pending: file.changed || JSON.stringify(published ?? null) !== JSON.stringify(p),
      isNew: !published,
      source: ctx.catalog.sharedData().sources[id] ?? null,
      lastModified: published ? await lastCommitFor(file.path) : null,
      lastPublication: lastPub ? { at: lastPub.at, commitSha: lastPub.commitSha, commitUrl: lastPub.commitUrl, user: lastPub.user } : null,
    };
  }

  r.get('/', h(async (_req, res) => {
    const ids = ctx.catalog.state().manifest.playlists.map((p) => p.id);
    res.json({ items: await Promise.all(ids.map(overview)), shortLinks: { enabled: ctx.shortLinks.enabled, provider: ctx.shortLinks.providerName } });
  }));

  /** Creates the missing short links (a draft change of manifest.json, published with the catalog). */
  r.post('/short-links', h(async (req, res) => {
    const b = parse(z.object({ ids: z.array(z.string().min(1)).max(500).optional() }), req.body ?? {});
    if (!ctx.shortLinks.enabled) throw badRequest('Short links are disabled (SHORTLINK_PROVIDER=none)');
    res.json(await ctx.shortLinks.ensure(user(req), b.ids));
  }));

  r.post('/', h(async (req, res) => {
    const b = parse(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/, 'Use 2-49 lowercase letters, digits and dashes'),
        name: z.string().trim().min(1).max(100),
        description: z.string().trim().max(300).optional(),
        type: z.enum(['TV', 'RADIO', 'MIXED']),
      }),
      req.body,
    );
    const created = ctx.catalog.createPlaylist(user(req), b);
    // Best effort; a playlist left without one gets it at publication.
    await ctx.shortLinks.ensure(user(req), [created.id]);
    res.status(201).json(ctx.catalog.playlistMeta(created.id));
  }));

  r.get('/:id', h(async (req, res) => {
    const id = String(req.params.id);
    ctx.catalog.playlistMeta(id);
    res.json({ ...(await overview(id)), items: ctx.catalog.allEntries({ playlistId: id }).map((e) => withMonitoring(ctx, e)) });
  }));

  r.put('/:id', (req, res) => {
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(100).optional(),
        description: z.string().trim().max(300).nullable().optional(),
        enabled: z.boolean().optional(),
        epgUrl: z.string().trim().url().startsWith('https://').nullable().optional().or(z.literal('')),
      }),
      req.body,
    );
    res.json(ctx.catalog.updatePlaylist(user(req), String(req.params.id), { ...b, epgUrl: b.epgUrl === '' ? null : b.epgUrl }));
  });

  /** Deletes a playlist from the working copy; `confirm` must repeat its id. Published with the catalog. */
  r.delete('/:id', (req, res) => {
    const id = String(req.params.id);
    const { confirm } = parse(z.object({ confirm: z.string() }), req.body ?? {});
    if (confirm !== id) throw badRequest('Deleting a playlist requires confirmation: send its id as "confirm"');
    res.json(ctx.catalog.deletePlaylist(user(req), id));
  });

  r.post('/:id/reorder', (req, res) => {
    const { uids } = parse(z.object({ uids: z.array(z.string()).max(100000) }), req.body);
    ctx.catalog.reorderPlaylist(user(req), String(req.params.id), uids);
    res.json({ ok: true });
  });

  r.get('/:id/export', (req, res) => {
    const id = String(req.params.id);
    const source = req.query.source === 'published' ? 'published' : 'draft';
    const text = ctx.catalog.exportText(id, source);
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${id}${source === 'published' ? '' : '-draft'}.m3u"`);
    res.send(text);
  });

  r.post('/:id/validate', (req, res) => {
    const id = String(req.params.id);
    ctx.catalog.playlistMeta(id);
    const v = ctx.publishing.validate(undefined, { scope: 'all' });
    const only = (l: typeof v.errors) => l.filter((i) => !i.playlistId || i.playlistId === id);
    const errors = only(v.errors);
    res.json({ valid: errors.length === 0, errors, warnings: only(v.warnings) });
  });

  // ---- import: parse → preview → apply (never overwrites without explicit confirmation)
  const big = express.json({ limit: '25mb' });

  function analyse(playlistId: string, content: string, tag?: string) {
    const meta = ctx.catalog.playlistMeta(playlistId);
    const pType = playlistType(meta);
    const doc = parseM3u(content);
    // The source's own categories never reach the catalog: every entry goes into one of the fixed TV or radio
    // categories (an entry without a recognisable one into "Інше"). The type is read before, from the source category.
    const sourceGroups = doc.entries.map((e) => entryGroup(e));
    doc.entries = doc.entries.map((e) => {
      const type = classify(e, pType === 'MIXED' ? null : pType);
      const group = categoryFor(e, type);
      if (entryGroup(e) === group) return e;
      // In a mixed playlist the source category may be what made it radio ("РАДІО"): keep it radio without it.
      const keepRadio = pType === 'MIXED' && type === 'RADIO' && !e.attributes.radio;
      const base = keepRadio ? { ...e, attributes: { ...e.attributes, radio: 'true' } } : e;
      return applyFields({ ...base, uid: '' } as CatalogEntry, { group });
    });
    const rejectedBefore = (tag && ctx.catalog.sharedData().rejected?.[playlistId]?.[tag]) || {};
    // A repeated row is one with the same name and tag (tvg-id) as an earlier row of the file.
    const seenKeys = new Map<string, number>();
    // App identity (tvg-id, else name) of rows that would be added as new: two of them must not share one.
    const newIdentities = new Map<string, number>();
    const entries = doc.entries.map((e, index) => {
      const type = classify({ ...e, attributes: { ...e.attributes, 'group-title': sourceGroups[index] ?? '' } }, pType === 'MIXED' ? null : pType);
      const issues: string[] = [];
      if (!CATALOG_STREAM_SCHEMES.includes(urlScheme(e.url) ?? '')) issues.push('URL scheme not accepted by the catalog CI');
      if (!entryGroup(e)) issues.push('No category');
      const key = importKey(e);
      const dupInFile = seenKeys.get(key) ?? null;
      if (dupInFile === null) seenKeys.set(key, index);
      const { match: dup, conflict } = ctx.catalog.findImportMatch(playlistId, e, tag);
      let identityInFile: number | null = null;
      if (!dup && dupInFile === null) {
        const identity = stableKey(e, classify(e, pType === 'MIXED' ? null : pType));
        identityInFile = newIdentities.get(identity) ?? null;
        if (identityInFile === null) newIdentities.set(identity, index);
      }
      return {
        index,
        name: e.name,
        url: e.url,
        group: entryGroup(e),
        sourceGroup: sourceGroups[index] ?? '',
        logo: entryLogo(e),
        tvgId: e.attributes['tvg-id'] ?? null,
        type,
        disabled: e.disabled,
        attributes: e.attributes,
        // What the source gives to open the stream: needed to preview or check it before import.
        userAgent: vlcOpt(e, 'http-user-agent'),
        referrer: vlcOpt(e, 'http-referrer') ?? vlcOpt(e, 'http-referer'),
        urlSuffix: e.urlSuffix ?? null,
        valid: !issues.some((i) => i.startsWith('URL')),
        issues,
        duplicateInFile: dupInFile,
        duplicateOf: dup ? { uid: dup.entry.uid, name: dup.entry.name, reason: dup.reason, match: dup.match, url: dup.entry.url } : null,
        // New by name + tag, yet a current channel has the same app identity (publishing rejects it) or stream URL.
        conflict: conflict ? { uid: conflict.entry.uid, name: conflict.entry.name, match: conflict.match, url: conflict.entry.url } : null,
        // A new row with the same app identity as an earlier new row of the file (other name, same tvg-id).
        identityInFile,
        // A new row the admin turned down before (deleted or unticked) for this source: not pre-selected.
        rejected: (!dup && rejectedBefore[rejectionKey(e) ?? '']) || null,
      };
    });
    return { doc, entries, meta };
  }

  r.post('/import/preview', big, (req, res) => {
    const b = parse(importBase, req.body);
    const { doc, entries, meta } = analyse(b.playlistId, b.content, importTag(b));
    res.json({
      playlist: { id: meta.id, name: meta.name, type: playlistType(meta) },
      hasHeader: doc.header !== null,
      entries,
      parseErrors: doc.issues,
      summary: {
        total: entries.length,
        valid: entries.filter((e) => e.valid).length,
        duplicates: entries.filter((e) => e.duplicateOf || e.duplicateInFile !== null).length,
        // Same channel (name + tag) with a new stream URL: can update the current entry instead of being skipped.
        urlChanges: entries.filter((e) => e.valid && e.duplicateOf?.match === 'identity' && e.duplicateInFile === null).length,
        errors: doc.issues.length,
        currentEntries: ctx.catalog.allEntries({ playlistId: meta.id }).length,
      },
      // Current entries per category ('' = none), so the wizard can say what a category replace removes.
      currentCategories: countBy(ctx.catalog.state().docs[meta.id]?.entries ?? [], (e) => entryGroup(e) ?? ''),
    });
  });

  // Downloads an M3U playlist from a link; the result goes through the same preview/apply steps.
  r.post('/import/fetch', h(async (req, res) => {
    const { url } = parse(z.object({ url: httpUrl }), req.body);
    let got: Awaited<ReturnType<typeof fetchText>>;
    try {
      got = await fetcher(url, { timeoutMs: 30_000, maxBytes: MAX_IMPORT_BYTES, allowPrivate: ctx.config.monitor.allowPrivateNetworks });
    } catch (e) {
      if (e instanceof FetchError) throw badRequest(`Could not download the playlist: ${e.message}`);
      throw e;
    }
    if (!/#EXTINF/i.test(got.text) && !/^#EXTM3U/m.test(got.text)) {
      throw badRequest(
        /<html|<!doctype/i.test(got.text.slice(0, 1000))
          ? 'The link returned a web page, not an M3U playlist'
          : 'The link did not return an M3U playlist (no #EXTM3U / #EXTINF lines)',
      );
    }
    const name = decodeURIComponent(new URL(got.finalUrl).pathname.split('/').pop() || '') || 'playlist.m3u';
    res.json({ content: got.text, filename: name.slice(0, 300), finalUrl: got.finalUrl, size: got.size, contentType: got.contentType });
  }));

  // Builds an M3U from the Radio Browser directory; the result goes through the same preview/apply steps.
  r.post('/import/radio-browser', h(async (req, res) => {
    const opts = parse(radioBrowserOptions, req.body);
    let got: Awaited<ReturnType<typeof fetchStations>>;
    try {
      got = await fetchStations(
        { fetcher, allowPrivate: ctx.config.monitor.allowPrivateNetworks, servers: ctx.config.radioBrowser.servers.length ? async () => ctx.config.radioBrowser.servers : undefined },
        opts,
      );
    } catch (e) {
      if (e instanceof RadioBrowserError) throw badRequest(e.message);
      throw e;
    }
    if (!got.stations.length) throw badRequest('Radio Browser returned no stations for these settings');
    const content = stationsToM3u(got.stations, got.options.preset);
    res.json({ content, filename: `radio-browser-${got.options.preset}.m3u`, size: Buffer.byteLength(content), stations: got.stations.length, server: got.server, options: got.options });
  }));

  r.post('/import', big, (req, res) => {
    const b = parse(importApply, req.body);
    if ((b.mode === 'replace' || b.mode === 'replace-groups') && !b.confirmReplace) {
      throw badRequest('Replacing the playlist content requires explicit confirmation (confirmReplace: true)');
    }
    if (b.mode === 'replace-groups' && !b.groups?.length) throw badRequest('Choose the categories to replace');
    const tag = importTag(b);
    const { doc, entries } = analyse(b.playlistId, b.content, tag);
    const wanted = new Set(b.selected);
    // `groups` are the source's own categories: only entries from them are imported.
    const sourcePicked = b.groups ? new Set(b.groups) : null;
    const inPicked = (i: number) => !sourcePicked || sourcePicked.has(entries[i].sourceGroup);
    // From a link, each entry remembers the source category it came from, so the playlist bot updates it only from there.
    const fromLink = !!b.sourceUrl && !b.radioBrowser;
    const withSourceGroup = (e: (typeof doc.entries)[number], i: number) => {
      const attrs = { ...e.attributes };
      delete attrs[SOURCE_GROUP_ATTR];
      const g = attrSafeGroup(entries[i].sourceGroup);
      if (g) attrs[SOURCE_GROUP_ATTR] = g;
      return { ...e, attributes: attrs };
    };
    const picked = doc.entries
      .map((e, i) => ({ e, i }))
      .filter(({ i }) => wanted.has(i) && entries[i].valid && inPicked(i))
      .map(({ e, i }) => (fromLink ? withSourceGroup(e, i) : e))
      .map((e) => (b.group ? applyFields({ ...e, uid: '' } as CatalogEntry, { group: b.group }) : e));
    if (!picked.length) throw badRequest('No valid entries selected');
    // Replacing works on catalog categories: the ones the picked source categories map to,
    // or, with an assigned category, the one the imported entries land in.
    const scope = b.group ? [b.group] : [...new Set(entries.filter((_, i) => inPicked(i)).map((e) => e.group ?? ''))];
    const result = ctx.catalog.importEntries(user(req), b.playlistId, picked, b.mode, scope, { updateUrls: b.updateUrls, sourceTag: tag });
    if (b.sourceUrl || b.radioBrowser) {
      const knownGroups = [...new Set(entries.map((e) => e.sourceGroup))];
      const origin: Pick<PlaylistSource, 'kind' | 'url' | 'radioBrowser'> = b.radioBrowser
        ? { kind: 'radio-browser', url: 'https://www.radio-browser.info', radioBrowser: normaliseRbOptions(b.radioBrowser) }
        : { kind: 'url', url: b.sourceUrl! };
      // Shared admin data: published with the catalog, so every admin installation can update from it.
      ctx.catalog.updateShared((d) => {
        d.sources[b.playlistId] = {
          ...origin,
          lastImportAt: new Date().toISOString(),
          user: user(req),
          // Picking every category is remembered as "all", so categories added to the source later are included too.
          ...(b.groups && knownGroups.some((g) => !b.groups!.includes(g)) ? { groups: [...new Set(b.groups)] } : {}),
          knownGroups,
        };
        // New channels offered pre-selected but unticked are not offered pre-selected again; picked ones are forgiven.
        const offered = entries.filter((e) => inPicked(e.index) && e.valid && !e.duplicateOf && e.duplicateInFile === null && e.identityInFile === null && e.conflict?.match !== 'identity' && !e.rejected);
        for (const e of offered) {
          const key = rejectionKey(doc.entries[e.index]);
          if (key && !wanted.has(e.index)) setRejected(d, b.playlistId, tag!, key, 'unselected');
        }
        for (const e of entries) {
          const key = rejectionKey(doc.entries[e.index]);
          if (key && wanted.has(e.index) && e.valid && inPicked(e.index)) clearRejected(d, b.playlistId, tag!, key);
        }
      });
    }
    res.json(result);
  });

  return r;
}

function countBy<T>(items: T[], key: (item: T) => string) {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return out;
}
