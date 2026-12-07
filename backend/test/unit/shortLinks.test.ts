import { describe, expect, it } from 'vitest';
import { aliasFor, IsGdProvider, ShortLinkError } from '../../src/lib/shortLinks.js';

const LONG = 'https://raw.githubusercontent.com/guralVetal/iptv-playlists/main/playlists/tv.m3u';

function fakeIsGd(handler: (path: string, q: URLSearchParams) => object) {
  const calls: string[] = [];
  const fetcher = (async (input: string | URL) => {
    const u = new URL(String(input));
    calls.push(`${u.pathname}?${u.searchParams.get('shorturl')}`);
    return new Response(JSON.stringify(handler(u.pathname, u.searchParams)), { status: 200 });
  }) as typeof fetch;
  return { provider: new IsGdProvider(fetcher, 'https://is.gd'), calls };
}

describe('aliasFor', () => {
  it('follows is.gd alias rules', () => {
    expect(aliasFor('default-tv')).toBe('gtv_default_tv');
    expect(aliasFor('55')).toBe('gtv_55');
    const long = aliasFor('a-very-long-playlist-identifier-that-is-way-too-long');
    expect(long).toMatch(/^[a-z0-9_]{5,30}$/);
    expect(long).not.toBe(aliasFor('a-very-long-playlist-identifier-that-is-different'));
  });
});

describe('IsGdProvider', () => {
  it('creates a link with the requested alias', async () => {
    const { provider } = fakeIsGd((_p, q) => {
      expect(q.get('url')).toBe(LONG);
      expect(q.get('format')).toBe('json');
      return { shorturl: `https://is.gd/${q.get('shorturl')}` };
    });
    expect(await provider.shorten(LONG, 'gtv_default_tv')).toBe('https://is.gd/gtv_default_tv');
  });

  it('reuses a taken alias that already points to the same URL', async () => {
    const { provider, calls } = fakeIsGd((p) =>
      p === '/create.php' ? { errorcode: 2, errormessage: 'The shortened URL you picked already exists, please choose another.' } : { url: LONG },
    );
    expect(await provider.shorten(LONG, 'gtv_default_tv')).toBe('https://is.gd/gtv_default_tv');
    expect(calls).toEqual(['/create.php?gtv_default_tv', '/forward.php?gtv_default_tv']);
  });

  it('falls back to a URL-specific alias when someone else owns the alias', async () => {
    const { provider } = fakeIsGd((p, q) => {
      if (p === '/forward.php') return { url: 'https://example.com/other' };
      return q.get('shorturl') === 'gtv_default_tv'
        ? { errorcode: 2, errormessage: 'The shortened URL you picked already exists, please choose another.' }
        : { shorturl: `https://is.gd/${q.get('shorturl')}` };
    });
    expect(await provider.shorten(LONG, 'gtv_default_tv')).toMatch(/^https:\/\/is\.gd\/gtv_default_tv_[0-9a-f]{4}$/);
  });

  it('reports rate limiting and network errors', async () => {
    const { provider } = fakeIsGd(() => ({ errorcode: 3, errormessage: 'Rate limit exceeded' }));
    await expect(provider.shorten(LONG, 'gtv_tv')).rejects.toMatchObject({ code: 'rate_limited' });
    const down = new IsGdProvider((async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch);
    await expect(down.shorten(LONG, 'gtv_tv')).rejects.toBeInstanceOf(ShortLinkError);
  });
});
