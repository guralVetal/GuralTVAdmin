import { randomUUID } from 'node:crypto';
import { JsonStore } from '../../lib/store.js';

export type AuditStatus = 'pending' | 'published' | 'discarded' | 'failed' | 'info';

export interface AuditRecord {
  id: string;
  at: string;
  user: string;
  action: string;
  targetType: 'channel' | 'radio' | 'category' | 'playlist' | 'catalog' | 'monitoring' | 'auth' | 'settings';
  targetId?: string;
  targetName?: string;
  playlistId?: string;
  before?: unknown;
  after?: unknown;
  status: AuditStatus;
  commitSha?: string;
  commitUrl?: string;
  message?: string;
}

const MAX_RECORDS = 10_000;

/**
 * Application-level audit log. Published catalog changes are also visible in Git history; this
 * log adds who did what in the admin (including unpublished and discarded edits).
 */
export class AuditLog {
  private store: JsonStore<AuditRecord[]>;
  constructor(dataDir: string) {
    this.store = new JsonStore<AuditRecord[]>(dataDir, 'audit.json', () => []);
  }

  record(r: Omit<AuditRecord, 'id' | 'at' | 'status'> & { status?: AuditStatus }): AuditRecord {
    const rec: AuditRecord = { id: randomUUID(), at: new Date().toISOString(), status: 'pending', ...r };
    this.store.update((all) => {
      all.unshift(rec);
      if (all.length > MAX_RECORDS) all.length = MAX_RECORDS;
    });
    return rec;
  }

  resolvePending(status: 'published' | 'discarded', commit?: { sha: string; url: string }) {
    this.store.update((all) => {
      for (const r of all) {
        if (r.status === 'pending') {
          r.status = status;
          if (commit) {
            r.commitSha = commit.sha;
            r.commitUrl = commit.url;
          }
        }
      }
    });
  }

  pendingCount(): number {
    return this.store.get().filter((r) => r.status === 'pending').length;
  }

  query(f: {
    from?: string;
    to?: string;
    action?: string;
    search?: string;
    playlistId?: string;
    status?: string;
    page: number;
    pageSize: number;
  }) {
    const q = f.search?.toLowerCase();
    const items = this.store.get().filter((r) => {
      if (f.from && r.at < f.from) return false;
      if (f.to && r.at > f.to) return false;
      if (f.action && r.action !== f.action) return false;
      if (f.status && r.status !== f.status) return false;
      if (f.playlistId && r.playlistId !== f.playlistId && r.targetId !== f.playlistId) return false;
      if (q && !`${r.targetName ?? ''} ${r.targetId ?? ''} ${r.message ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const start = (f.page - 1) * f.pageSize;
    return { items: items.slice(start, start + f.pageSize), total: items.length, page: f.page, pageSize: f.pageSize };
  }

  recent(n: number, filter?: (r: AuditRecord) => boolean) {
    return this.store.get().filter(filter ?? (() => true)).slice(0, n);
  }

  actions(): string[] {
    return [...new Set(this.store.get().map((r) => r.action))].sort();
  }
}
