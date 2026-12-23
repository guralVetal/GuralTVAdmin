import { createHash } from 'node:crypto';
import { logger } from '../../lib/logger.js';
import { JsonStore } from '../../lib/store.js';
import type { CatalogService } from '../catalog/catalog.service.js';
import type { CatalogRepoClient } from '../github/client.js';
import type { StreamStatus } from './checker.js';

/** File the stream-check bot (english_telegram_bot, stream_checker.py) keeps in the status branch. */
export const STATUS_FILE = 'stream-status.json';
const SYNC_INTERVAL_MS = 5 * 60_000;
const STATUSES: readonly string[] = ['online', 'offline', 'timeout', 'error', 'unknown'];

export interface BotResult {
  status: StreamStatus;
  checkedAt: string;
  lastOnlineAt: string | null;
  httpCode: number | null;
  error: string | null;
}

interface Stored {
  sha: string | null;
  checkedAt: string | null;
  results: Record<string, BotResult>;
}

export interface BotStatusInfo {
  /** When the bot finished its last published check. */
  checkedAt: string | null;
  /** Why the last sync failed, if it did; the results of the previous one stay in use. */
  error: string | null;
}

/** Key of a stream in the status file. Must equal url_key() of stream_checker.py. */
export function urlKey(url: string): string {
  return createHash('sha256').update(url.split('|', 1)[0].trim()).digest('hex').slice(0, 16);
}

/** ISO date normalised to toISOString() format, so dates compare as strings; null when invalid. */
function isoDate(v: unknown): string | null {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function parseStatusFile(text: string): Omit<Stored, 'sha'> {
  const data = JSON.parse(text) as { version?: unknown; checkedAt?: unknown; results?: unknown } | null;
  if (data?.version !== 1 || !data.results || typeof data.results !== 'object') throw new Error(`${STATUS_FILE} has an unsupported format`);
  const results: Record<string, BotResult> = {};
  for (const [key, raw] of Object.entries(data.results as Record<string, Record<string, unknown> | null>)) {
    const checkedAt = isoDate(raw?.checkedAt);
    if (!raw || !checkedAt || !STATUSES.includes(raw.status as string)) continue;
    results[key] = {
      status: raw.status as StreamStatus,
      checkedAt,
      lastOnlineAt: isoDate(raw.lastOnlineAt),
      httpCode: typeof raw.httpCode === 'number' ? raw.httpCode : null,
      error: typeof raw.error === 'string' ? raw.error : null,
    };
  }
  return { checkedAt: isoDate(data.checkedAt), results };
}

/**
 * Results of the bot's daily stream check. They are read from a separate branch of the catalog
 * repository, so that publishing them never moves the catalog branch, and cached in
 * DATA_DIR/bot-status.json.
 */
export class BotStatusService {
  private store: JsonStore<Stored>;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private error: string | null = null;

  constructor(
    dataDir: string,
    private readonly client: CatalogRepoClient,
    private readonly catalog: CatalogService,
    private readonly branch: string | null,
  ) {
    this.store = new JsonStore<Stored>(dataDir, 'bot-status.json', () => ({ sha: null, checkedAt: null, results: {} }));
  }

  /** Syncs now and then every few minutes. */
  start() {
    void this.sync(true);
    this.timer = setInterval(() => void this.sync(), SYNC_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get(url: string): BotResult | null {
    if (!this.branch) return null;
    return this.store.get().results[urlKey(url)] ?? null;
  }

  info(): BotStatusInfo {
    return { checkedAt: this.branch ? this.store.get().checkedAt : null, error: this.error };
  }

  /**
   * Fetches new results. The bot checks the stream links it updated just before, so the catalog is
   * brought up to date too (`withCatalog`, or when there are new results); a working copy with
   * unpublished changes is left alone. Never throws.
   */
  sync(withCatalog = false): Promise<void> {
    this.running ??= this.run(withCatalog).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(withCatalog: boolean) {
    let updated = false;
    if (this.branch) {
      try {
        updated = await this.fetch(this.branch);
        this.error = null;
      } catch (e) {
        this.error = (e as Error).message;
        logger.warn('reading the bot check results failed', { error: this.error });
      }
    }
    if (!withCatalog && !updated) return;
    try {
      await this.catalog.refreshIfClean('system');
    } catch (e) {
      logger.warn('automatic catalog sync failed', { error: (e as Error).message });
    }
  }

  private async fetch(branch: string): Promise<boolean> {
    const sha = await this.client.branchHead(branch);
    if (!sha || sha === this.store.get().sha) return false;
    const text = (await this.client.readFiles(sha, [STATUS_FILE]))[STATUS_FILE];
    if (text == null) throw new Error(`${STATUS_FILE} not found in the '${branch}' branch`);
    this.store.set({ sha, ...parseStatusFile(text) });
    return true;
  }
}
