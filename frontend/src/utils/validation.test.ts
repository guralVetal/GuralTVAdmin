import { describe, expect, it } from 'vitest';
import { entrySchema, isStreamUrl } from './validation';

describe('client-side validation', () => {
  it('accepts catalog stream schemes only', () => {
    expect(isStreamUrl('https://a.b/c.m3u8')).toBe(true);
    expect(isStreamUrl('rtmp://a.b/live')).toBe(true);
    expect(isStreamUrl('javascript:alert(1)')).toBe(false);
    expect(isStreamUrl('file:///etc/passwd')).toBe(false);
    expect(isStreamUrl('https://a b/c')).toBe(false);
  });
  it('requires name, url and category', () => {
    const r = entrySchema.safeParse({ playlistId: 'p', name: '', url: '', group: '' });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(['name', 'url', 'group']));
  });
  it('rejects quotes that would break M3U attributes', () => {
    expect(entrySchema.safeParse({ playlistId: 'p', name: 'A', url: 'https://x.y/z', group: 'G"' }).success).toBe(false);
  });
});
