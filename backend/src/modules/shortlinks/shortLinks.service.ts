import { logger } from '../../lib/logger.js';
import { aliasFor, type ShortLinkProvider } from '../../lib/shortLinks.js';
import type { CatalogService } from '../catalog/catalog.service.js';

export interface ShortLinkResult {
  created: { id: string; shortUrl: string }[];
  failed: { id: string; error: string }[];
}

/** Fills the manifest's optional `shortUrl` for playlists that have none (draft change, published with the catalog). */
export class ShortLinkService {
  private running: Promise<ShortLinkResult> | null = null;

  constructor(
    private readonly catalog: CatalogService,
    private readonly provider: ShortLinkProvider | null,
  ) {}

  get enabled(): boolean {
    return this.provider !== null;
  }

  get providerName(): string | null {
    return this.provider?.name ?? null;
  }

  /** Never throws: failures are reported per playlist and retried on the next call. */
  ensure(user: string, ids?: string[]): Promise<ShortLinkResult> {
    // One run at a time; a concurrent caller waits for it, then runs again only if it asked for more.
    const run = async (): Promise<ShortLinkResult> => {
      if (this.running) await this.running.catch(() => undefined);
      return this.fill(user, ids);
    };
    const p = run();
    this.running = p;
    return p.finally(() => {
      if (this.running === p) this.running = null;
    });
  }

  private async fill(user: string, ids?: string[]): Promise<ShortLinkResult> {
    const result: ShortLinkResult = { created: [], failed: [] };
    if (!this.provider || !this.catalog.loaded) return result;
    const missing = this.catalog
      .state()
      .manifest.playlists.filter((p) => !p.shortUrl && (!ids || ids.includes(p.id)))
      .map((p) => ({ id: p.id, url: p.url }));
    for (const p of missing) {
      try {
        const shortUrl = await this.provider.shorten(p.url, aliasFor(p.id));
        if (this.catalog.setShortUrl(user, p.id, p.url, shortUrl)) result.created.push({ id: p.id, shortUrl });
      } catch (e) {
        const error = (e as Error).message;
        result.failed.push({ id: p.id, error });
        logger.warn('short link not created', { playlist: p.id, provider: this.provider.name, error });
      }
    }
    return result;
  }
}
