/** Helpers for the in-browser player: format detection and HLS playlist rewriting. */
import { z } from 'zod';

/** A stream outside the catalog (a channel offered by an import): its URL and the headers the source gives for it. */
export const streamProbe = z.object({
  url: z.string().trim().min(1).max(4000),
  userAgent: z.string().max(1000).nullish(),
  referrer: z.string().max(2000).nullish(),
  urlSuffix: z.string().max(2000).nullish(),
});

export type MediaKind = 'hls' | 'audio' | 'video' | 'ts' | 'dash' | 'unknown';

export function looksLikeM3u(head: Buffer | string): boolean {
  const s = (typeof head === 'string' ? head : head.toString('utf8', 0, Math.min(head.length, 64))).replace(/^﻿/, '').trimStart();
  return s.startsWith('#EXTM3U');
}

/** Detects the stream format from the content type and the first bytes of the body. */
export function detectKind(contentType: string | null, head: Buffer, url: string): MediaKind {
  const ct = (contentType ?? '').toLowerCase();
  if (looksLikeM3u(head) || /mpegurl/.test(ct)) return 'hls';
  const text = head.toString('utf8', 0, Math.min(head.length, 200)).trimStart();
  if (/dash\+xml/.test(ct) || /^(<\?xml[^>]*>\s*)?<MPD/i.test(text) || /\.mpd(\?|$)/i.test(url)) return 'dash';
  // MPEG-TS: 0x47 sync byte every 188 bytes
  if (ct.includes('mp2t') || (head.length >= 377 && head[0] === 0x47 && head[188] === 0x47 && head[376] === 0x47)) return 'ts';
  if (ct.startsWith('audio/') || ct === 'application/ogg') return 'audio';
  if (ct.startsWith('video/')) return 'video';
  if (/\.(mp3|aac|ogg|opus|m4a|flac)(\?|$)/i.test(url)) return 'audio';
  if (/\.(mp4|webm|mkv|mov)(\?|$)/i.test(url)) return 'video';
  if (/\.m3u8?(\?|$)/i.test(url)) return 'hls';
  return 'unknown';
}

/**
 * Rewrites every URI of an HLS playlist (segments, variant playlists, keys, init sections,
 * renditions...) to an absolute URL passed through `map`, so the browser loads them via the proxy.
 */
export function rewriteHls(text: string, baseUrl: string, map: (absoluteUrl: string) => string): string {
  const abs = (u: string) => {
    try {
      const resolved = new URL(u.trim(), baseUrl);
      return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? map(resolved.toString()) : u;
    } catch {
      return u;
    }
  };
  return text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) return line.replace(/URI="([^"]*)"/g, (_m, u: string) => (u.startsWith('data:') ? _m : `URI="${abs(u)}"`));
      return abs(t);
    })
    .join('\n');
}

/** Media types the proxy may forward; anything else is served as opaque bytes. */
const SAFE_TYPES = /^(audio\/[\w.+-]+|video\/[\w.+-]+|application\/(vnd\.apple\.mpegurl|x-mpegurl|octet-stream|ogg|mp4)|binary\/octet-stream)$/i;

export function safeContentType(ct: string | null): string {
  const base = (ct ?? '').split(';')[0].trim().toLowerCase();
  return SAFE_TYPES.test(base) ? base : 'application/octet-stream';
}

/** Headers from #EXTVLCOPT and a Kodi style `|User-Agent=..&Referer=..` suffix. */
export function upstreamHeaders(e: { userAgent: string | null; referrer: string | null; urlSuffix?: string | null }): Record<string, string> {
  const h: Record<string, string> = {};
  if (e.urlSuffix) {
    for (const part of e.urlSuffix.split('&')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      const k = part.slice(0, i).trim().toLowerCase();
      let v = part.slice(i + 1).trim();
      try {
        v = decodeURIComponent(v);
      } catch {
        /* keep raw */
      }
      if (!v || /[\r\n]/.test(v)) continue;
      if (k === 'user-agent') h['User-Agent'] = v;
      else if (k === 'referer' || k === 'referrer') h.Referer = v;
      else if (k === 'origin') h.Origin = v;
    }
  }
  if (e.userAgent && !/[\r\n]/.test(e.userAgent)) h['User-Agent'] = e.userAgent;
  if (e.referrer && !/[\r\n]/.test(e.referrer)) h.Referer = e.referrer;
  return h;
}
