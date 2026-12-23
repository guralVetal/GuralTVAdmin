import { randomUUID } from 'node:crypto';
import { conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { JsonStore } from '../../lib/store.js';
import type { CatalogService } from '../catalog/catalog.service.js';
import type { EntryView } from '../catalog/model.js';
import type { Notifications } from '../notifications/notifications.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { BotStatusService } from './botStatus.js';
import { checkStream, type CheckResult, type StreamStatus } from './checker.js';

export interface StoredResult extends CheckResult {
  url: string;
  checkedAt: string;
  lastOnlineAt: string | null;
  consecutiveFailures: number;
}

/** The latest known check of a stream: made by this admin, or by the daily check of the bot. */
export interface LatestResult extends StoredResult {
  checkedBy: 'admin' | 'bot';
}

export interface Job {
  id: string;
  kind: 'all' | 'selected' | 'failed' | 'scheduled';
  status: 'running' | 'done' | 'cancelled';
  total: number;
  done: number;
  counts: Partial<Record<StreamStatus, number>>;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string;
}

type Checker = typeof checkStream;

/** Pause after a rate-limited answer (multiplied by the attempt number). */
const RATE_LIMIT_BACKOFF_MS = 3000;
/** Pause before retrying a 5xx answer. */
const SERVER_ERROR_RETRY_MS = 1500;

/**
 * Runs stream checks in the background: a bounded worker pool with a minimum delay between
 * requests to the same host. Results are keyed by stream URL (the thing being checked) and kept
 * in DATA_DIR/monitoring.json.
 */
export class MonitoringService {
  private results: JsonStore<Record<string, StoredResult>>;
  private inFlight = new Set<string>();
  private hostNext = new Map<string, number>();
  private job: Job | null = null;
  private cancelRequested = false;
  private active = 0;
  private waiters: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    dataDir: string,
    private readonly catalog: CatalogService,
    private readonly settings: SettingsService,
    private readonly notifications: Notifications,
    private readonly allowPrivate: boolean,
    private readonly checker: Checker = checkStream,
    private readonly bot: Pick<BotStatusService, 'get'> | null = null,
  ) {
    this.results = new JsonStore<Record<string, StoredResult>>(dataDir, 'monitoring.json', () => ({}));
    settings.onChange(() => this.schedule());
  }

  // ---------------------------------------------------------------- scheduling

  start() {
    this.schedule();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    this.stop();
    const m = this.settings.get().monitoring;
    if (!m.enabled) return;
    this.timer = setTimeout(() => {
      if (!this.job || this.job.status !== 'running') {
        try {
          this.startJob('scheduled', this.targets(), 'scheduler');
        } catch (e) {
          logger.warn('scheduled monitoring skipped', { error: (e as Error).message });
        }
      }
      this.schedule();
    }, m.intervalMinutes * 60_000);
    this.timer.unref?.();
  }

  nextRunAt(): string | null {
    const m = this.settings.get().monitoring;
    if (!m.enabled) return null;
    return this.lastScheduledBase ? new Date(this.lastScheduledBase + m.intervalMinutes * 60_000).toISOString() : null;
  }
  private lastScheduledBase = Date.now();

  // ---------------------------------------------------------------- data

  result(url: string): LatestResult | null {
    const r = this.latest(url);
    if (!this.inFlight.has(url)) return r;
    return r ? { ...r, status: 'checking' } : ({ url, status: 'checking' } as LatestResult);
  }

  /** The newer of this admin's own check and the bot's one. */
  private latest(url: string): LatestResult | null {
    const own = this.results.get()[url];
    const bot = this.bot?.get(url);
    const lastOnlineAt = [own?.lastOnlineAt, bot?.lastOnlineAt].filter((d) => !!d).sort().at(-1) ?? null;
    if (bot && (!own || bot.checkedAt > own.checkedAt)) {
      const failed = bot.status !== 'online' && bot.status !== 'unknown';
      return {
        ...bot,
        url,
        lastOnlineAt,
        responseTimeMs: null,
        method: null,
        finalUrl: null,
        contentType: null,
        consecutiveFailures: failed ? (own?.consecutiveFailures ?? 0) + 1 : 0,
        checkedBy: 'bot',
      };
    }
    return own ? { ...own, lastOnlineAt, checkedBy: 'admin' } : null;
  }

  status(url: string): StreamStatus {
    return this.result(url)?.status ?? 'unknown';
  }

  currentJob(): Job | null {
    return this.job;
  }

  /** Enabled entries of enabled playlists, one target per unique URL. */
  targets(filter?: (e: EntryView) => boolean): EntryView[] {
    if (!this.catalog.loaded) return [];
    const enabledPlaylists = new Set(this.catalog.state().manifest.playlists.filter((p) => p.enabled).map((p) => p.id));
    const seen = new Set<string>();
    return this.catalog.allEntries().filter((e) => {
      if (filter ? !filter(e) : e.disabled || !enabledPlaylists.has(e.playlistId)) return false;
      if (seen.has(e.url)) return false;
      seen.add(e.url);
      return true;
    });
  }

  // ---------------------------------------------------------------- checking

  private async acquire() {
    while (this.active >= this.settings.get().monitoring.concurrency) {
      await new Promise<void>((r) => this.waiters.push(r));
    }
    this.active++;
  }

  private release() {
    this.active--;
    this.waiters.shift()?.();
  }

  private async hostSlot(url: string) {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      return;
    }
    const delay = this.settings.get().monitoring.perHostDelayMs;
    const now = Date.now();
    const at = Math.max(now, this.hostNext.get(host) ?? 0);
    this.hostNext.set(host, at + delay);
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }

  /** Pushes the next allowed request to the URL's host at least `ms` into the future. */
  private penalizeHost(url: string, ms: number) {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      return;
    }
    this.hostNext.set(host, Math.max(this.hostNext.get(host) ?? 0, Date.now() + ms));
  }

  /** Checks one stream (bounded by the timeout and retries); used by jobs and single checks. */
  async checkOne(e: Pick<EntryView, 'url' | 'userAgent' | 'referrer'>): Promise<StoredResult> {
    return this.checkStream(e, true) as Promise<StoredResult>;
  }

  /**
   * Checks a stream that is not in the catalog (e.g. a channel offered by an import) the same way,
   * through the shared worker pool, but without storing the result.
   */
  async probe(e: Pick<EntryView, 'url' | 'userAgent' | 'referrer'>): Promise<CheckResult> {
    return this.checkStream(e, false);
  }

  private async checkStream(e: Pick<EntryView, 'url' | 'userAgent' | 'referrer'>, store: boolean): Promise<CheckResult | StoredResult> {
    const m = this.settings.get().monitoring;
    if (store) this.inFlight.add(e.url);
    await this.acquire();
    try {
      let result: CheckResult | null = null;
      for (let attempt = 0; attempt <= m.retries; attempt++) {
        await this.hostSlot(e.url);
        result = await this.checker(e.url, { timeoutMs: m.timeoutMs, allowPrivate: this.allowPrivate, userAgent: e.userAgent, referrer: e.referrer });
        if (result.status === 'online' || result.status === 'unknown') break;
        if (result.rateLimited) {
          // Every request makes a relaying server ask its source again: back off this host for
          // all workers, not only this retry, so the job does not keep the limit alive.
          const wait = RATE_LIMIT_BACKOFF_MS * (attempt + 1);
          this.penalizeHost(e.url, wait);
          if (attempt < m.retries) await new Promise((r) => setTimeout(r, wait));
        } else if (result.status === 'error' && (result.httpCode ?? 0) >= 500 && attempt < m.retries) {
          await new Promise((r) => setTimeout(r, SERVER_ERROR_RETRY_MS));
        }
      }
      if (!store) return result!;
      const prev = this.results.get()[e.url];
      const now = new Date().toISOString();
      const stored: StoredResult = {
        ...result!,
        url: e.url,
        checkedAt: now,
        lastOnlineAt: result!.status === 'online' ? now : (prev?.lastOnlineAt ?? null),
        consecutiveFailures: result!.status === 'online' || result!.status === 'unknown' ? 0 : (prev?.consecutiveFailures ?? 0) + 1,
      };
      this.results.update((all) => {
        all[e.url] = stored;
      });
      return stored;
    } finally {
      this.release();
      if (store) this.inFlight.delete(e.url);
    }
  }

  startJob(kind: Job['kind'], targets: EntryView[], user: string): Job {
    if (this.job?.status === 'running') throw conflict('A monitoring job is already running', { job: this.job }, 'JOB_RUNNING');
    if (kind === 'scheduled') this.lastScheduledBase = Date.now();
    const job: Job = { id: randomUUID(), kind, status: 'running', total: targets.length, done: 0, counts: {}, startedAt: new Date().toISOString(), finishedAt: null, startedBy: user };
    this.job = job;
    this.cancelRequested = false;
    for (const t of targets) this.inFlight.add(t.url);
    void this.run(job, targets);
    return job;
  }

  cancelJob() {
    if (this.job?.status === 'running') this.cancelRequested = true;
  }

  private async run(job: Job, targets: EntryView[]) {
    const queue = [...targets];
    const worker = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        if (this.cancelRequested) {
          this.inFlight.delete(t.url);
          continue;
        }
        try {
          const r = await this.checkOne(t);
          job.counts[r.status] = (job.counts[r.status] ?? 0) + 1;
        } catch (e) {
          logger.error('stream check crashed', { url: t.url, error: (e as Error).message });
        }
        job.done++;
      }
    };
    const workers = Math.max(1, Math.min(this.settings.get().monitoring.concurrency, targets.length));
    await Promise.all(Array.from({ length: workers }, worker));
    job.status = this.cancelRequested ? 'cancelled' : 'done';
    job.finishedAt = new Date().toISOString();
    const bad = (job.counts.offline ?? 0) + (job.counts.timeout ?? 0) + (job.counts.error ?? 0);
    this.notifications.push({
      level: bad ? 'warning' : 'success',
      title: `Stream check ${job.status === 'cancelled' ? 'cancelled' : 'finished'}: ${job.counts.online ?? 0} online, ${bad} with problems`,
      message: `${job.done}/${job.total} streams checked`,
      link: '/monitoring',
    });
  }

  stats() {
    const targets = this.targets();
    const counts: Record<StreamStatus, number> = { online: 0, offline: 0, timeout: 0, error: 0, unknown: 0, checking: 0 };
    for (const t of targets) counts[this.status(t.url)]++;
    return { total: targets.length, ...counts, attention: counts.timeout + counts.error };
  }
}
