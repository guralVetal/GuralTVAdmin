import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { BlockedUrlError, resolveSafe } from '../../lib/ssrf.js';
import { urlScheme } from '../../lib/m3u.js';

export type StreamStatus = 'online' | 'offline' | 'timeout' | 'error' | 'unknown' | 'checking';

export interface CheckOptions {
  timeoutMs: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowPrivate?: boolean;
  userAgent?: string | null;
  referrer?: string | null;
  /** GET sends `Range: bytes=0-<maxBytes-1>` (default true). */
  range?: boolean;
  accept?: string;
}

export interface CheckResult {
  status: StreamStatus;
  httpCode: number | null;
  responseTimeMs: number | null;
  method: 'HEAD' | 'GET' | null;
  finalUrl: string | null;
  contentType: string | null;
  error: string | null;
  /** The server (or the source it relays) limits the request rate: a temporary failure. */
  rateLimited?: boolean;
}

interface RawResponse {
  code: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  finalUrl: string;
  /** The body was cut at maxBytes. */
  truncated: boolean;
}

class TimeoutError extends Error {}

const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 14) GuralTV-Admin-StreamCheck/1.0';
/** How much of an error response body is read to explain the failure. */
const ERROR_BODY_BYTES = 2048;

/**
 * Short readable text of an error response body (HTML tags stripped), or null when the body is
 * empty or binary. Restreaming scripts put the real reason there, e.g. "... HTTP 429".
 */
export function bodySnippet(body: Buffer, contentType: string | null, max = 160): string | null {
  if (!body.length) return null;
  if (contentType && !/^(text\/|application\/(json|xml|problem\+json))/i.test(contentType)) return null;
  const text = body
    .toString('utf8')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // eslint-disable-next-line no-control-regex
  if (!text || /[\u0000-\u0008\u000e-\u001f]/.test(text)) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * True when the answer means "too many requests": a real 429, or a 5xx whose body says the
 * relaying script got a 429 (or a rate limit) from its own source.
 */
export function isRateLimited(code: number, snippet: string | null): boolean {
  if (code === 429) return true;
  return code >= 500 && !!snippet && /\b429\b|too many requests|rate.?limit/i.test(snippet);
}

/** One HTTP request to a validated, IP-pinned target. Reads at most maxBytes of the body. */
async function requestOnce(rawUrl: string, method: 'HEAD' | 'GET', o: Required<Pick<CheckOptions, 'timeoutMs' | 'maxBytes'>> & CheckOptions, deadline: number): Promise<RawResponse> {
  const target = await resolveSafe(rawUrl, o.allowPrivate);
  const lookupPinned: LookupFunction = (_host, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: target.address, family: target.family }]);
    else cb(null, target.address, target.family);
  };
  const mod = target.url.protocol === 'https:' ? https : http;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new TimeoutError('Timed out');
  return new Promise<RawResponse>((resolve, reject) => {
    const headers: Record<string, string> = { 'User-Agent': o.userAgent || DEFAULT_UA, Accept: o.accept ?? '*/*', 'Icy-MetaData': '0' };
    if (method === 'GET' && o.range !== false) headers.Range = `bytes=0-${o.maxBytes - 1}`;
    if (o.referrer) headers.Referer = o.referrer;
    const req = mod.request(target.url, { method, headers, lookup: lookupPinned, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      const done = () => {
        clearTimeout(timer);
        resolve({ code: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), finalUrl: target.url.toString(), truncated });
        res.destroy();
      };
      const status = res.statusCode ?? 0;
      if (method === 'HEAD' || (status >= 300 && status < 400)) {
        res.resume();
        done();
        return;
      }
      // Error answers: read only the start of the body, enough to explain the failure.
      const limit = status >= 400 ? Math.min(o.maxBytes, ERROR_BODY_BYTES) : o.maxBytes;
      res.on('data', (c: Buffer) => {
        chunks.push(c);
        size += c.length;
        if (size >= limit) {
          truncated = true;
          done(); // never download whole streams
        }
      });
      res.on('end', done);
      res.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    const timer = setTimeout(() => {
      req.destroy(new TimeoutError('Timed out'));
    }, remaining);
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end();
  });
}

/** Follows redirects manually so every hop is re-validated against the SSRF rules. */
async function request(url: string, method: 'HEAD' | 'GET', o: Required<Pick<CheckOptions, 'timeoutMs' | 'maxBytes'>> & CheckOptions, deadline: number) {
  let current = url;
  for (let hop = 0; hop <= (o.maxRedirects ?? 5); hop++) {
    const res = await requestOnce(current, method, o, deadline);
    if (res.code >= 300 && res.code < 400 && res.headers.location) {
      current = new URL(res.headers.location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

function classifyError(e: unknown): { status: StreamStatus; error: string } {
  if (e instanceof TimeoutError) return { status: 'timeout', error: 'Timed out' };
  if (e instanceof BlockedUrlError) return { status: 'error', error: e.message };
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { status: 'offline', error: 'Host not found' };
  if (code === 'ECONNREFUSED') return { status: 'offline', error: 'Connection refused' };
  if (code === 'ECONNRESET') return { status: 'error', error: 'Connection reset' };
  if (code === 'ETIMEDOUT') return { status: 'timeout', error: 'Connection timed out' };
  if (code?.startsWith('ERR_TLS') || code?.includes('CERT')) return { status: 'error', error: `TLS error (${code})` };
  return { status: 'error', error: (e as Error).message || String(e) };
}

/**
 * Technical availability check: HEAD first; when HEAD is not supported or fails, GET with a
 * small Range. A failed HEAD alone never marks a stream offline.
 */
export async function checkStream(url: string, opts: CheckOptions): Promise<CheckResult> {
  const scheme = urlScheme(url);
  if (scheme !== 'http' && scheme !== 'https') {
    return { status: 'unknown', httpCode: null, responseTimeMs: null, method: null, finalUrl: null, contentType: null, error: `${scheme ?? 'This'} streams cannot be checked over HTTP` };
  }
  const o = { maxBytes: 16 * 1024, ...opts };
  const started = Date.now();
  const elapsed = () => Date.now() - started;

  // HEAD gets part of the budget: some servers (e.g. Icecast) hang on HEAD instead of refusing it.
  try {
    const head = await request(url, 'HEAD', o, started + Math.max(1000, Math.round(o.timeoutMs * 0.4)));
    const headType = String(head.headers['content-type'] ?? '');
    // An HTML answer is usually an error or login page: verify the body with GET instead.
    if (head.code >= 200 && head.code < 300 && !/text\/html/i.test(headType)) {
      return { status: 'online', httpCode: head.code, responseTimeMs: elapsed(), method: 'HEAD', finalUrl: head.finalUrl, contentType: String(head.headers['content-type'] ?? '') || null, error: null };
    }
  } catch (e) {
    if (e instanceof BlockedUrlError) return { ...classifyError(e), httpCode: null, responseTimeMs: null, method: 'HEAD', finalUrl: null, contentType: null };
    // any other HEAD failure (405, 403, timeout, reset...) falls through to GET
  }

  try {
    const getStarted = Date.now();
    const res = await request(url, 'GET', o, getStarted + o.timeoutMs);
    const contentType = String(res.headers['content-type'] ?? '') || null;
    if (res.code >= 200 && res.code < 300) {
      const looksHls = /\.m3u8(\?|$)/i.test(url) || /mpegurl/i.test(contentType ?? '');
      if (looksHls && res.body.length > 0 && !res.body.toString('utf8', 0, 512).includes('#EXTM3U')) {
        return { status: 'error', httpCode: res.code, responseTimeMs: elapsed(), method: 'GET', finalUrl: res.finalUrl, contentType, error: 'Response is not an HLS playlist' };
      }
      if (/text\/html/i.test(contentType ?? '')) {
        return { status: 'error', httpCode: res.code, responseTimeMs: elapsed(), method: 'GET', finalUrl: res.finalUrl, contentType, error: 'Server returned an HTML page instead of a stream' };
      }
      return { status: 'online', httpCode: res.code, responseTimeMs: elapsed(), method: 'GET', finalUrl: res.finalUrl, contentType, error: null };
    }
    const snippet = bodySnippet(res.body, contentType);
    const rateLimited = isRateLimited(res.code, snippet);
    let error = `HTTP ${res.code}${snippet ? `: ${snippet}` : ''}`;
    if (res.code === 429) error = 'Rate limited by the server';
    else if (rateLimited) error = `HTTP ${res.code}: the server's own source rate-limits it (temporary)${snippet ? ` — ${snippet}` : ''}`;
    return {
      // 4xx: the stream is gone or refused; 5xx: the server failed this time and may work on retry.
      status: res.code >= 500 || rateLimited ? 'error' : 'offline',
      httpCode: res.code,
      responseTimeMs: elapsed(),
      method: 'GET',
      finalUrl: res.finalUrl,
      contentType,
      error,
      ...(rateLimited ? { rateLimited: true } : {}),
    };
  } catch (e) {
    return { ...classifyError(e), httpCode: null, responseTimeMs: elapsed(), method: 'GET', finalUrl: null, contentType: null };
  }
}

export class FetchError extends Error {}

/**
 * Downloads a text document (an M3U playlist) with the same SSRF protection as stream checks:
 * validated + IP-pinned connections, re-validated redirects, a size cap and an overall timeout.
 */
export async function fetchText(url: string, o: { timeoutMs: number; maxBytes: number; allowPrivate?: boolean; userAgent?: string; accept?: string }) {
  const scheme = urlScheme(url);
  if (scheme !== 'http' && scheme !== 'https') throw new FetchError('Only http:// and https:// links can be imported');
  let res: RawResponse;
  try {
    res = await request(url, 'GET', { ...o, range: false, accept: o.accept ?? 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*' }, Date.now() + o.timeoutMs);
  } catch (e) {
    throw new FetchError(classifyError(e).error);
  }
  if (res.code < 200 || res.code >= 300) throw new FetchError(`The server answered HTTP ${res.code}`);
  if (res.truncated) throw new FetchError(`The playlist is larger than ${Math.round(o.maxBytes / 1024 / 1024)} MB`);
  const contentType = String(res.headers['content-type'] ?? '') || null;
  const charset = /charset=([\w-]+)/i.exec(contentType ?? '')?.[1]?.toLowerCase();
  let text: string;
  try {
    text = new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8').decode(res.body);
  } catch {
    text = res.body.toString('utf8');
  }
  return { text: text.replace(/^\uFEFF/, ''), finalUrl: res.finalUrl, contentType, size: res.body.length };
}
