import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { resolveSafe } from './ssrf.js';

export interface OpenOptions {
  headers?: Record<string, string>;
  allowPrivate?: boolean;
  /** Time allowed until the response headers arrive (per hop). */
  timeoutMs: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export class UpstreamTimeoutError extends Error {}

/**
 * Opens a GET request with the SSRF rules of the stream checker: every hop is resolved and
 * validated, the connection is pinned to the validated address and redirects are followed
 * manually. The body is NOT read: the caller consumes or destroys `res`.
 */
export async function openSafe(rawUrl: string, o: OpenOptions): Promise<{ res: http.IncomingMessage; finalUrl: string }> {
  let current = rawUrl;
  for (let hop = 0; hop <= (o.maxRedirects ?? 5); hop++) {
    if (o.signal?.aborted) throw new Error('Aborted');
    const target = await resolveSafe(current, o.allowPrivate);
    const lookup: LookupFunction = (_h, opts, cb) => {
      if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: target.address, family: target.family }]);
      else cb(null, target.address, target.family);
    };
    const mod = target.url.protocol === 'https:' ? https : http;
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = mod.request(target.url, { method: 'GET', headers: o.headers, lookup, agent: false }, (r) => {
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
        resolve(r);
      });
      const onAbort = () => req.destroy(new Error('Aborted'));
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => req.destroy(new UpstreamTimeoutError('Timed out')), o.timeoutMs);
      req.on('error', (e) => {
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
        reject(e);
      });
      req.end();
    });
    const code = res.statusCode ?? 0;
    if (code >= 300 && code < 400 && res.headers.location) {
      res.destroy();
      current = new URL(res.headers.location, current).toString();
      continue;
    }
    // A request aborted later (client went away) must also tear down the response.
    o.signal?.addEventListener('abort', () => res.destroy(), { once: true });
    return { res, finalUrl: target.url.toString() };
  }
  throw new Error('Too many redirects');
}

/** Reads the body up to `max` bytes (resolves with `truncated` when the limit is hit). */
export function readLimited(res: http.IncomingMessage, max: number, idleMs: number): Promise<{ body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    // The body may already be complete (e.g. a small response delivered in its first chunk).
    if (res.readableEnded) return resolve({ body: Buffer.alloc(0), truncated: false });
    const chunks: Buffer[] = [];
    let size = 0;
    const idle = () => res.destroy(new UpstreamTimeoutError('Timed out'));
    let timer = setTimeout(idle, idleMs);
    const finish = (truncated: boolean) => {
      clearTimeout(timer);
      res.removeAllListeners('data');
      resolve({ body: Buffer.concat(chunks), truncated });
    };
    res.on('data', (c: Buffer) => {
      clearTimeout(timer);
      timer = setTimeout(idle, idleMs);
      chunks.push(c);
      size += c.length;
      if (size >= max) {
        finish(true);
        res.destroy();
      }
    });
    res.on('end', () => finish(false));
    res.on('error', (e) => {
      clearTimeout(timer);
      if (size > 0) resolve({ body: Buffer.concat(chunks), truncated: true });
      else reject(e);
    });
  });
}
