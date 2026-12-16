import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Router, type Request, type Response } from 'express';
import { AppError, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { openSafe, readLimited, UpstreamTimeoutError } from '../../lib/safeHttp.js';
import { BlockedUrlError } from '../../lib/ssrf.js';
import { urlScheme } from '../../lib/m3u.js';
import { bodySnippet, isRateLimited } from '../monitoring/checker.js';
import type { Ctx } from '../../context.js';
import { z } from 'zod';
import { h, parse } from '../../middleware/http.js';
import { detectKind, looksLikeM3u, rewriteHls, safeContentType, streamProbe, upstreamHeaders, type MediaKind } from './media.js';

const UA = 'Mozilla/5.0 (Linux; Android 14) GuralTV-Admin-Player/1.0';
const CONNECT_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 30_000;
/** A continuous (radio / raw TS) stream is cut after this long; the browser can reconnect. */
const MAX_STREAM_MS = 60 * 60_000;
const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const PROBE_BYTES = 16 * 1024;
/** How long a registered preview stream (a channel offered by an import) stays playable. */
const PREVIEW_TTL_MS = 3 * 60 * 60_000;
const MAX_PREVIEWS = 2000;
const PREVIEW_PREFIX = 'preview-';

interface PreviewStream {
  uid: string;
  name: string;
  type: 'TV' | 'RADIO';
  url: string;
  userAgent: string | null;
  referrer: string | null;
  urlSuffix: string | null;
  expires: number;
}

const upstreamError = (message: string, status = 502) => new AppError(status, 'UPSTREAM_ERROR', message);

/** Host and path of a stream URL for the logs: the query often carries a subscription token. */
function logUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

/**
 * Status the proxy answers with when the stream server answered `code`: an upstream 4xx/5xx is
 * passed through (the player then shows the real reason, e.g. 403 = access denied by the
 * provider); anything else becomes 502.
 */
export function proxiedErrorStatus(code: number): number {
  return code >= 400 && code <= 599 ? code : 502;
}

const UPSTREAM_HINTS: Record<number, string> = {
  401: 'the stream requires authorization',
  403: 'access denied by the provider: expired token, too many connections for the subscription, or an IP/region block',
  404: 'the stream does not exist (any more) on the server',
  410: 'the stream was removed from the server',
  429: 'the provider limits the number of requests',
  451: 'unavailable in this region',
};

/** `detail`: readable start of the upstream error body, which often carries the real reason. */
export function upstreamStatusMessage(code: number, detail?: string | null): string {
  const hint = isRateLimited(code, detail ?? null) && code !== 429
    ? "the stream server's own source limits its requests (HTTP 429); it usually works again after a short wait"
    : (UPSTREAM_HINTS[code] ?? (code >= 500 ? 'the stream server has a problem' : null));
  return `The stream server answered HTTP ${code}${hint ? ` (${hint})` : ''}${detail ? `: ${detail}` : ''}`;
}

const ERROR_BODY_BYTES = 2048;

/** Reads the start of an upstream error body and closes the response. */
async function errorDetail(up: IncomingMessage): Promise<string | null> {
  const contentType = String(up.headers['content-type'] ?? '') || null;
  const { body } = await readLimited(up, ERROR_BODY_BYTES, 5_000).catch(() => ({ body: Buffer.alloc(0) }));
  up.destroy();
  return bodySnippet(body, contentType);
}

/** Pauses before each retry of a 5xx / 429 upstream answer. */
const ENTRY_RETRY_DELAYS_MS = [1500, 3000];
const RESOURCE_RETRY_DELAYS_MS = [1000];

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

function describe(e: unknown): string {
  if (e instanceof UpstreamTimeoutError) return 'The stream server did not answer in time';
  if (e instanceof BlockedUrlError) return e.message;
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Stream host not found';
  if (code === 'ECONNREFUSED') return 'Connection refused by the stream server';
  if (code === 'ECONNRESET') return 'Connection reset by the stream server';
  if (code?.startsWith('ERR_TLS') || code?.includes('CERT')) return `TLS error (${code})`;
  return (e as Error).message || 'Stream request failed';
}

/** Waits for the first chunk of a response (null when the body is empty). */
function firstChunk(res: IncomingMessage, idleMs: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => res.destroy(new UpstreamTimeoutError('Timed out')), idleMs);
    const done = (v: Buffer | null) => {
      clearTimeout(timer);
      res.off('data', onData);
      res.off('end', onEnd);
      res.off('error', onError);
      res.pause();
      resolve(v);
    };
    const onData = (c: Buffer) => done(c);
    const onEnd = () => done(null);
    const onError = (e: Error) => {
      clearTimeout(timer);
      reject(e);
    };
    res.on('data', onData);
    res.once('end', onEnd);
    res.once('error', onError);
  });
}

/**
 * In-browser playback support.
 *
 *  GET /api/play/:uid/info    probes the stream from the server (format, reachability)
 *  GET /api/play/:uid/stream  proxies the entry's stream (fallback when direct playback fails)
 *  GET /api/play/:uid/r       proxies a URL referenced by a proxied HLS playlist
 *  POST /api/play/preview     registers a stream that is not in the catalog yet (a channel offered
 *                             by an import) and returns a temporary uid to play it with
 *
 * Only URLs of catalog entries or registered previews, or URLs signed by this server while
 * rewriting a playlist of that entry, are fetched: the proxy cannot be used to reach arbitrary addresses. Upstream requests
 * follow the SSRF rules of the stream checker and carry the entry's User-Agent / Referer.
 */
export function playerRoutes(ctx: Ctx) {
  const r = Router();
  const key = randomBytes(32);
  let active = 0;

  const sign = (uid: string, url: string) => createHmac('sha256', key).update(`${uid}\n${url}`).digest('base64url').slice(0, 32);
  const proxied = (uid: string, url: string) => `/api/play/${encodeURIComponent(uid)}/r?u=${Buffer.from(url).toString('base64url')}&s=${sign(uid, url)}`;

  const previews = new Map<string, PreviewStream>();
  const previewFor = (uid: string) => {
    const p = previews.get(uid);
    if (p && p.expires > Date.now()) return p;
    if (p) previews.delete(uid);
    throw notFound('This preview has expired: open the stream again');
  };

  function entryFor(uid: string) {
    const e = uid.startsWith(PREVIEW_PREFIX) ? previewFor(uid) : ctx.catalog.getEntry(uid);
    return { entry: e, headers: { 'User-Agent': UA, ...upstreamHeaders(e) } };
  }

  r.post('/preview', (req, res) => {
    const b = parse(streamProbe.extend({ name: z.string().trim().max(500).default(''), type: z.enum(['TV', 'RADIO']) }), req.body);
    const stream = { url: b.url, userAgent: b.userAgent ?? null, referrer: b.referrer ?? null, urlSuffix: b.urlSuffix ?? null };
    const now = Date.now();
    for (const [k, p] of previews) if (p.expires <= now) previews.delete(k);
    // The same stream keeps its uid while it is registered.
    const same = [...previews.values()].find((p) => p.url === stream.url && p.userAgent === stream.userAgent && p.referrer === stream.referrer && p.urlSuffix === stream.urlSuffix);
    if (same) {
      Object.assign(same, { name: b.name, type: b.type, expires: now + PREVIEW_TTL_MS });
      res.json({ uid: same.uid });
      return;
    }
    while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
    const uid = `${PREVIEW_PREFIX}${randomBytes(12).toString('hex')}`;
    previews.set(uid, { uid, name: b.name, type: b.type, ...stream, expires: now + PREVIEW_TTL_MS });
    res.json({ uid });
  });

  r.use(h(async (_req, _res, next) => {
    await ctx.catalog.ensureLoaded();
    next();
  }));

  r.get('/:uid/info', h(async (req, res) => {
    const { entry, headers } = entryFor(String(req.params.uid));
    const scheme = urlScheme(entry.url);
    const customHeaders = Object.keys(headers).some((k) => k !== 'User-Agent') || headers['User-Agent'] !== UA;
    const base = { uid: entry.uid, name: entry.name, type: entry.type, url: entry.url, scheme, customHeaders, proxyEnabled: ctx.config.player.proxy };
    if (scheme !== 'http' && scheme !== 'https') {
      res.json({ ...base, playable: false, kind: 'unknown' as MediaKind, contentType: null, error: `${scheme ?? 'This'} streams cannot be played in a browser` });
      return;
    }
    try {
      const { res: up, finalUrl } = await openSafe(entry.url, { headers: { ...headers, Range: `bytes=0-${PROBE_BYTES - 1}` }, allowPrivate: ctx.config.monitor.allowPrivateNetworks, timeoutMs: 10_000 });
      const code = up.statusCode ?? 0;
      const contentType = String(up.headers['content-type'] ?? '') || null;
      const { body } = await readLimited(up, PROBE_BYTES, 10_000).finally(() => up.destroy());
      const kind = detectKind(contentType, body, finalUrl);
      const ok = code >= 200 && code < 300;
      const html = /text\/html/i.test(contentType ?? '') && kind === 'unknown';
      const detail = ok ? null : bodySnippet(body, contentType);
      res.json({
        ...base,
        playable: ok && !html && kind !== 'dash',
        kind,
        contentType,
        httpCode: code,
        finalUrl,
        rateLimited: !ok && isRateLimited(code, detail),
        error: !ok ? upstreamStatusMessage(code, detail) : html ? 'The link returns a web page, not a stream' : kind === 'dash' ? 'MPEG-DASH streams are not supported by the browser player' : null,
      });
    } catch (e) {
      res.json({ ...base, playable: false, kind: detectKind(null, Buffer.alloc(0), entry.url), contentType: null, error: describe(e) });
    }
  }));

  async function proxy(req: Request, res: Response, uid: string, url: string, headers: Record<string, string>, retryDelays: number[]) {
    const fail = (message: string, status = 502, upstreamStatus?: number) => {
      logger.warn('player upstream error', { uid, url: logUrl(url), status, upstreamStatus, message });
      if (upstreamStatus) res.setHeader('X-Upstream-Status', String(upstreamStatus));
      return upstreamError(message, status);
    };
    if (!ctx.config.player.proxy) throw new AppError(403, 'PLAYER_PROXY_DISABLED', 'Playback through the server is disabled (PLAYER_PROXY=false)');
    if (active >= ctx.config.player.maxStreams) throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many streams are being played through the server');
    active++;
    const ac = new AbortController();
    const release = (() => {
      let done = false;
      return () => {
        if (!done) {
          done = true;
          active--;
        }
      };
    })();
    res.on('close', () => {
      ac.abort();
      release();
    });
    try {
      const range: Record<string, string> = typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range) ? { Range: req.headers.range } : {};
      let up: IncomingMessage;
      let finalUrl: string;
      let code = 0;
      // A 5xx / 429 is often momentary (a relaying script whose source is rate-limited, an
      // overloaded origin): retry a few times before giving up, so the user need not press Retry.
      for (let attempt = 0; ; attempt++) {
        try {
          ({ res: up, finalUrl } = await openSafe(url, { headers: { Accept: '*/*', 'Icy-MetaData': '0', ...headers, ...range }, allowPrivate: ctx.config.monitor.allowPrivateNetworks, timeoutMs: CONNECT_TIMEOUT_MS, signal: ac.signal }));
        } catch (e) {
          throw fail(describe(e), e instanceof BlockedUrlError ? 403 : 502);
        }
        code = up.statusCode ?? 0;
        if (code >= 200 && code < 300) break;
        const detail = await errorDetail(up);
        const delay = retryDelays[attempt];
        if ((code >= 500 || code === 429) && delay !== undefined && !ac.signal.aborted) {
          logger.debug('player upstream retry', { uid, url: logUrl(url), upstreamStatus: code, attempt: attempt + 1 });
          await sleep(delay, ac.signal);
          if (!ac.signal.aborted) continue;
        }
        throw fail(upstreamStatusMessage(code, detail), proxiedErrorStatus(code), code);
      }
      const contentType = String(up.headers['content-type'] ?? '') || null;
      const first = await firstChunk(up, IDLE_TIMEOUT_MS).catch((e) => {
        throw fail(describe(e));
      });

      // HLS playlist: rewrite its URIs so segments and variants also go through this proxy.
      if (first && looksLikeM3u(first)) {
        const reading = readLimited(up, MAX_PLAYLIST_BYTES, IDLE_TIMEOUT_MS); // attach before resuming
        up.resume();
        const rest = await reading;
        if (rest.truncated) throw fail('The playlist is too large');
        const text = Buffer.concat([first, rest.body]).toString('utf8');
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.send(rewriteHls(text, finalUrl, (u) => proxied(uid, u)));
        return;
      }
      if (/text\/html/i.test(contentType ?? '')) {
        up.destroy();
        throw fail('The stream server returned a web page instead of a stream');
      }

      // Media bytes: stream them through, never buffering the whole response.
      res.status(code === 206 ? 206 : 200);
      res.setHeader('Content-Type', safeContentType(contentType));
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      for (const hname of ['content-length', 'content-range', 'accept-ranges'] as const) {
        const v = up.headers[hname];
        if (typeof v === 'string') res.setHeader(hname, v);
      }
      if (up.readableEnded) {
        // The whole body arrived in the first chunk (short segments, keys).
        release();
        res.end(first ?? undefined);
        return;
      }
      const cap = setTimeout(() => up.destroy(), MAX_STREAM_MS);
      let idle = setTimeout(() => up.destroy(), IDLE_TIMEOUT_MS);
      up.on('data', () => {
        clearTimeout(idle);
        idle = setTimeout(() => up.destroy(), IDLE_TIMEOUT_MS);
      });
      const end = () => {
        clearTimeout(cap);
        clearTimeout(idle);
        release();
      };
      up.on('close', () => {
        end();
        if (!res.writableEnded) res.destroy();
      });
      up.on('error', () => res.destroy());
      if (first) res.write(first);
      up.pipe(res);
    } catch (e) {
      release();
      throw e;
    }
  }

  r.get('/:uid/stream', h(async (req, res) => {
    const uid = String(req.params.uid);
    const { entry, headers } = entryFor(uid);
    const scheme = urlScheme(entry.url);
    if (scheme !== 'http' && scheme !== 'https') throw upstreamError(`${scheme ?? 'This'} streams cannot be played in a browser`, 415);
    logger.debug('player proxy', { uid, url: entry.url });
    await proxy(req, res, uid, entry.url, headers, ENTRY_RETRY_DELAYS_MS);
  }));

  r.get('/:uid/r', h(async (req, res) => {
    const uid = String(req.params.uid);
    const u = typeof req.query.u === 'string' ? req.query.u : '';
    const s = typeof req.query.s === 'string' ? req.query.s : '';
    let url = '';
    try {
      url = Buffer.from(u, 'base64url').toString('utf8');
    } catch {
      /* invalid */
    }
    const expected = Buffer.from(sign(uid, url));
    const given = Buffer.from(s);
    if (!url || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError(403, 'INVALID_SIGNATURE', 'This stream link is not valid (it may have expired after a server restart)');
    }
    let headers: Record<string, string>;
    try {
      headers = entryFor(uid).headers;
    } catch {
      throw notFound('Channel not found');
    }
    await proxy(req, res, uid, url, headers, RESOURCE_RETRY_DELAYS_MS);
  }));

  return r;
}
