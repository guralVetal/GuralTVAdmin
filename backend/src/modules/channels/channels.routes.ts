import { Router } from 'express';
import { z } from 'zod';
import type { ContentType } from '../../lib/classify.js';
import { suggestTvgId } from '../../lib/classify.js';
import { CATALOG_STREAM_SCHEMES, isHttpUrl, urlScheme } from '../../lib/m3u.js';
import type { Ctx } from '../../context.js';
import { h, paginate, paginationSchema, parse, user } from '../../middleware/http.js';
import type { EntryView } from '../catalog/model.js';

const text = (max: number) => z.string().trim().max(max);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/["\r\n]/.test(v), 'Must not contain quotes or line breaks')
    .nullish();

export const streamUrl = z
  .string()
  .trim()
  .min(1, 'Stream URL is required')
  .max(2000)
  .refine((v) => !/\s/.test(v), 'URL must not contain spaces')
  .refine((v) => {
    try {
      const u = new URL(v);
      return CATALOG_STREAM_SCHEMES.includes(urlScheme(v) ?? '') && !!u.hostname;
    } catch {
      return false;
    }
  }, `Must be a valid ${CATALOG_STREAM_SCHEMES.join('/')} URL`);

const logoUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => v === '' || isHttpUrl(v), 'Logo must be an http(s) URL')
  .nullish();

export const entryFieldsSchema = z.object({
  name: text(200).min(1, 'Name is required').refine((v) => !/[\r\n]/.test(v), 'Name must be one line'),
  url: streamUrl,
  group: text(100).min(1, 'Category is required').refine((v) => !/["\r\n]/.test(v), 'Invalid category'),
  tvgId: optional(200),
  tvgName: optional(200),
  logo: logoUrl,
  language: optional(100),
  country: optional(50),
  description: optional(500),
  userAgent: optional(300),
  referrer: optional(500),
  extraAttributes: z
    .record(z.string().regex(/^[A-Za-z0-9_\-:.]+$/, 'Invalid attribute name').max(60), z.string().max(500).refine((v) => !/["\r\n]/.test(v)))
    .optional(),
});

const createSchema = entryFieldsSchema.extend({
  playlistId: z.string().min(1),
  position: z.number().int().min(0).optional(),
  disabled: z.boolean().optional(),
});

const listSchema = paginationSchema.extend({
  search: z.string().optional(),
  playlistId: z.string().optional(),
  category: z.string().optional(),
  status: z.enum(['online', 'offline', 'timeout', 'error', 'unknown', 'checking']).optional(),
  /** 'bot' / 'manual' — only disabled entries, by the stream-check bot or by hand. */
  disabled: z.enum(['true', 'false', 'bot', 'manual']).optional(),
  change: z.enum(['unchanged', 'added', 'modified']).optional(),
});

/** The `disabled` list filter as an EntryFilter. */
export function disabledFilter(v: 'true' | 'false' | 'bot' | 'manual' | undefined): { disabled?: boolean; disabledBy?: 'bot' | 'manual' } {
  if (v === 'bot' || v === 'manual') return { disabledBy: v };
  return v === undefined ? {} : { disabled: v === 'true' };
}

export function withMonitoring(ctx: Ctx, v: EntryView) {
  const r = ctx.monitoring.result(v.url);
  return {
    ...v,
    monitoring: r
      ? { status: r.status, httpCode: r.httpCode, responseTimeMs: r.responseTimeMs, checkedAt: r.checkedAt, lastOnlineAt: r.lastOnlineAt, error: r.error, checkedBy: r.checkedBy ?? null }
      : { status: 'unknown', httpCode: null, responseTimeMs: null, checkedAt: null, lastOnlineAt: null, error: null, checkedBy: null },
  };
}

/** Same router for TV channels and radio stations; entries are split by the app's classifier. */
export function entryRoutes(ctx: Ctx, kind: ContentType) {
  const r = Router();

  r.get(
    '/',
    h(async (req, res) => {
      await ctx.catalog.ensureLoaded();
      const q = parse(listSchema, req.query);
      let items = ctx.catalog
        .allEntries({
          type: kind,
          playlistId: q.playlistId,
          group: q.category === '__none__' ? '' : q.category,
          search: q.search,
          ...disabledFilter(q.disabled),
        })
        .map((v) => withMonitoring(ctx, v));
      if (q.status) items = items.filter((i) => i.monitoring.status === q.status);
      if (q.change) items = items.filter((i) => i.change === q.change);
      res.json(paginate(items, q.page, q.pageSize));
    }),
  );

  r.get('/suggest-id', (req, res) => {
    const name = String(req.query.name ?? '');
    res.json({ tvgId: name ? suggestTvgId(name, String(req.query.country ?? 'ua')) : '' });
  });

  r.post(
    '/',
    h(async (req, res) => {
      await ctx.catalog.ensureLoaded();
      const { playlistId, position, disabled, ...fields } = parse(createSchema, req.body);
      let v = ctx.catalog.createEntry(user(req), kind, playlistId, fields, position);
      if (disabled) v = ctx.catalog.setDisabled(user(req), v.uid, true);
      res.status(201).json(withMonitoring(ctx, v));
    }),
  );

  r.get(
    '/:id',
    h(async (req, res) => {
      await ctx.catalog.ensureLoaded();
      const e = ctx.catalog.getEntry(String(req.params.id));
      const r = ctx.monitoring.result(e.url);
      res.json({ ...withMonitoring(ctx, e), monitoringDetails: r });
    }),
  );

  r.put(
    '/:id',
    h(async (req, res) => {
      const fields = parse(entryFieldsSchema.partial(), req.body);
      res.json(withMonitoring(ctx, ctx.catalog.updateEntry(user(req), String(req.params.id), fields)));
    }),
  );

  r.delete('/:id', (req, res) => {
    ctx.catalog.deleteEntry(user(req), String(req.params.id));
    res.status(204).end();
  });

  r.patch('/:id/state', (req, res) => {
    const { disabled } = parse(z.object({ disabled: z.boolean() }), req.body);
    res.json(withMonitoring(ctx, ctx.catalog.setDisabled(user(req), String(req.params.id), disabled)));
  });

  r.post('/:id/duplicate', (req, res) => {
    res.status(201).json(withMonitoring(ctx, ctx.catalog.duplicateEntry(user(req), String(req.params.id))));
  });

  r.post('/:id/copy', (req, res) => {
    const { playlistId } = parse(z.object({ playlistId: z.string().min(1) }), req.body);
    res.status(201).json(withMonitoring(ctx, ctx.catalog.copyToPlaylist(user(req), String(req.params.id), playlistId)));
  });

  r.post('/:id/move', (req, res) => {
    const { toIndex } = parse(z.object({ toIndex: z.number().int().min(0) }), req.body);
    res.json(ctx.catalog.moveEntry(user(req), String(req.params.id), toIndex));
  });

  return r;
}
