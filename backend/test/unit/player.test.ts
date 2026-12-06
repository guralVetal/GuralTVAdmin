import { describe, expect, it } from 'vitest';
import { detectKind, rewriteHls, safeContentType, upstreamHeaders } from '../../src/modules/player/media.js';

describe('player media helpers', () => {
  it('rewrites segment, variant, key and map URIs of an HLS playlist', () => {
    const src = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin",IV=0x1',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="https://cdn.example/audio.m3u8"',
      '#EXTINF:6.0,',
      'seg1.ts?x=1',
      '#EXT-X-STREAM-INF:BANDWIDTH=1',
      '/abs/hi.m3u8',
      '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://fairplay"',
      '#EXT-X-SESSION-DATA:DATA-ID="x",URI="data:text/plain,hi"',
    ].join('\n');
    const out = rewriteHls(src, 'https://host.example/live/index.m3u8', (u) => `P(${u})`);
    expect(out).toContain('URI="P(https://host.example/live/keys/k1.bin)"');
    expect(out).toContain('URI="P(https://host.example/live/init.mp4)"');
    expect(out).toContain('URI="P(https://cdn.example/audio.m3u8)"');
    expect(out).toContain('\nP(https://host.example/live/seg1.ts?x=1)\n');
    expect(out).toContain('\nP(https://host.example/abs/hi.m3u8)\n');
    expect(out).toContain('URI="skd://fairplay"');
    expect(out).toContain('URI="data:text/plain,hi"');
  });

  it('detects stream formats', () => {
    const ts = Buffer.alloc(400);
    ts[0] = ts[188] = ts[376] = 0x47;
    expect(detectKind(null, Buffer.from('#EXTM3U\n'), 'https://x/a')).toBe('hls');
    expect(detectKind('audio/mpeg', Buffer.from([0xff, 0xfb]), 'https://x/live')).toBe('audio');
    expect(detectKind('application/octet-stream', ts, 'http://x:8000/Doktor')).toBe('ts');
    expect(detectKind('application/dash+xml', Buffer.from('<MPD'), 'https://x/a')).toBe('dash');
    expect(detectKind('video/mp4', Buffer.alloc(10), 'https://x/a')).toBe('video');
    expect(detectKind(null, Buffer.alloc(0), 'https://x/a.m3u8?t=1')).toBe('hls');
    expect(detectKind('text/html', Buffer.from('<html>'), 'https://x/a')).toBe('unknown');
  });

  it('never forwards HTML or script content types', () => {
    expect(safeContentType('text/html; charset=utf-8')).toBe('application/octet-stream');
    expect(safeContentType('image/svg+xml')).toBe('application/octet-stream');
    expect(safeContentType('application/javascript')).toBe('application/octet-stream');
    expect(safeContentType('audio/aacp')).toBe('audio/aacp');
    expect(safeContentType('video/MP2T')).toBe('video/mp2t');
  });

  it('builds upstream headers from #EXTVLCOPT and Kodi suffixes', () => {
    expect(upstreamHeaders({ userAgent: null, referrer: null, urlSuffix: 'User-Agent=My%20UA&Referer=https://site.example/&Origin=https://o.example' })).toEqual({
      'User-Agent': 'My UA',
      Referer: 'https://site.example/',
      Origin: 'https://o.example',
    });
    expect(upstreamHeaders({ userAgent: 'VLC', referrer: 'https://r.example/', urlSuffix: 'User-Agent=Other' })).toEqual({ 'User-Agent': 'VLC', Referer: 'https://r.example/' });
    expect(upstreamHeaders({ userAgent: 'bad\r\nX-Evil: 1', referrer: null })).toEqual({});
  });
});
