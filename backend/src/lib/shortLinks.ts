import { createHash } from 'node:crypto';

/**
 * Creates short links to playlist URLs, so people can type them on a TV remote.
 * Playlist URLs point to the branch, never to a commit, so a link made once stays valid forever.
 */
export interface ShortLinkProvider {
  readonly name: string;
  /** Returns a short URL redirecting to `longUrl`, preferably named `alias`. */
  shorten(longUrl: string, alias: string): Promise<string>;
}

export class ShortLinkError extends Error {
  constructor(
    message: string,
    readonly code: 'taken' | 'invalid' | 'rate_limited' | 'failed',
  ) {
    super(message);
  }
}

const ALIAS_MAX = 30;

/** `gtv_<id>` with is.gd's alias rules: 5-30 characters, letters, digits and underscores. */
export function aliasFor(playlistId: string): string {
  const alias = 'gtv_' + playlistId.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  if (alias.length <= ALIAS_MAX) return alias;
  const hash = createHash('sha256').update(playlistId).digest('hex').slice(0, 6);
  return `${alias.slice(0, ALIAS_MAX - 7)}_${hash}`;
}

type Fetch = typeof fetch;

interface IsGdResponse {
  shorturl?: string;
  url?: string;
  errorcode?: number;
  errormessage?: string;
}

/** https://is.gd/apishorteningreference.php — free, no API key, links never expire and cannot be edited. */
export class IsGdProvider implements ShortLinkProvider {
  readonly name = 'is.gd';

  constructor(
    private readonly fetcher: Fetch = fetch,
    private readonly base = 'https://is.gd',
    private readonly timeoutMs = 10_000,
  ) {}

  async shorten(longUrl: string, alias: string): Promise<string> {
    // The alias may be taken by an earlier run (ours) or by someone else: then use a variant tied to the URL.
    const suffix = createHash('sha256').update(longUrl).digest('hex').slice(0, 4);
    const candidates = [alias, `${alias.slice(0, ALIAS_MAX - 5)}_${suffix}`];
    let lastError: ShortLinkError | null = null;
    for (const candidate of candidates) {
      try {
        return await this.create(longUrl, candidate);
      } catch (e) {
        if (!(e instanceof ShortLinkError) || e.code !== 'taken') throw e;
        lastError = e;
        if ((await this.lookup(candidate)) === longUrl) return `${this.base}/${candidate}`;
      }
    }
    throw lastError!;
  }

  private async create(longUrl: string, alias: string): Promise<string> {
    const data = await this.call('create.php', { format: 'json', url: longUrl, shorturl: alias, logstats: '0' });
    if (data.shorturl) return data.shorturl;
    const message = data.errormessage ?? 'is.gd returned no short URL';
    if (data.errorcode === 2 && /exists|taken|already/i.test(message)) throw new ShortLinkError(message, 'taken');
    if (data.errorcode === 1 || data.errorcode === 2) throw new ShortLinkError(message, 'invalid');
    if (data.errorcode === 3) throw new ShortLinkError(message, 'rate_limited');
    throw new ShortLinkError(message, 'failed');
  }

  private async lookup(alias: string): Promise<string | null> {
    try {
      return (await this.call('forward.php', { format: 'json', shorturl: alias })).url ?? null;
    } catch {
      return null;
    }
  }

  private async call(path: string, params: Record<string, string>): Promise<IsGdResponse> {
    const url = `${this.base}/${path}?${new URLSearchParams(params)}`;
    let res: Response;
    try {
      res = await this.fetcher(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { Accept: 'application/json' } });
    } catch (e) {
      throw new ShortLinkError(`is.gd is unreachable: ${(e as Error).message}`, 'failed');
    }
    const text = await res.text();
    try {
      return JSON.parse(text) as IsGdResponse;
    } catch {
      throw new ShortLinkError(`is.gd answered HTTP ${res.status} with an unexpected body`, res.status === 429 ? 'rate_limited' : 'failed');
    }
  }
}

export function createShortLinkProvider(name: 'isgd' | 'none'): ShortLinkProvider | null {
  return name === 'isgd' ? new IsGdProvider() : null;
}
