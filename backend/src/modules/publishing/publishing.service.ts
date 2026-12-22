import { randomUUID } from 'node:crypto';
import { AppError, badRequest } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { validateCatalogM3u, validateManifest, type ValidationIssue } from '../../lib/manifest.js';
import { isHttpUrl } from '../../lib/m3u.js';
import { JsonStore, Mutex } from '../../lib/store.js';
import { diffViews, PLAYLIST_META_KEYS, type CatalogOutput, type CatalogService } from '../catalog/catalog.service.js';
import { toView, type EntryView } from '../catalog/model.js';
import type { CatalogRepoClient } from '../github/client.js';
import type { AuditLog } from '../history/audit.js';
import type { Notifications } from '../notifications/notifications.js';
import type { ShortLinkService } from '../shortlinks/shortLinks.service.js';

export interface Publication {
  id: string;
  at: string;
  user: string;
  status: 'success' | 'failed' | 'conflict';
  message: string;
  commitSha?: string;
  commitUrl?: string;
  catalogVersion?: number;
  playlists: { id: string; versionBefore: number; versionAfter: number }[];
  error?: string;
}

type WarningKind = 'noCategory' | 'badLogo' | 'plainHttp' | 'duplicateUrl' | 'identity';

/** Entry warnings: the text for one entry and for a group of `n` entries of one playlist. */
const WARNINGS: Record<WarningKind, { one: (item: string) => string; many: (n: number) => string }> = {
  noCategory: { one: (n) => `"${n}" has no category`, many: (n) => `${n} entries have no category` },
  badLogo: { one: (n) => `"${n}" has a logo URL the app will ignore`, many: (n) => `${n} entries have a logo URL the app will ignore` },
  plainHttp: {
    one: (n) => `"${n}" uses plain HTTP (the app allows it, but the stream is unencrypted and some networks block it)`,
    many: (n) => `${n} entries use plain HTTP (the app allows it, but the streams are unencrypted and some networks block them)`,
  },
  duplicateUrl: { one: (d) => `same stream URL: ${d}`, many: (n) => `${n} entries duplicate the stream URL of another entry` },
  identity: { one: (d) => `app identity changes ${d}; users lose it from favorites`, many: (n) => `${n} entries change their app identity; users lose them from favorites` },
};

/** Entry names listed under a grouped warning (the count is always exact). */
const MAX_WARNING_ITEMS = 300;

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

type Summary = Pick<EntryView, 'uid' | 'name' | 'url' | 'group' | 'logo' | 'type' | 'stableKey' | 'disabled'>;
const summary = (v: EntryView): Summary => ({
  uid: v.uid,
  name: v.name,
  url: v.url,
  group: v.group,
  logo: v.logo,
  type: v.type,
  stableKey: v.stableKey,
  disabled: v.disabled,
});

export class PublishingService {
  private log: JsonStore<Publication[]>;
  private mutex = new Mutex();

  constructor(
    dataDir: string,
    private readonly catalog: CatalogService,
    private readonly client: CatalogRepoClient,
    private readonly audit: AuditLog,
    private readonly notifications: Notifications,
    private readonly shortLinks?: ShortLinkService,
  ) {
    this.log = new JsonStore<Publication[]>(dataDir, 'publications.json', () => []);
  }

  publications(): Publication[] {
    return this.log.get();
  }

  lastSuccess(): Publication | undefined {
    return this.log.get().find((p) => p.status === 'success');
  }

  /**
   * Validates the draft. Errors always cover the whole catalog (they block the publication).
   * Entry warnings cover only the entries added or changed since the last publication, unless
   * `scope` is 'all'; identical warnings of one playlist are grouped into one issue.
   */
  validate(out: CatalogOutput = this.catalog.buildOutput(), opts: { scope?: 'changes' | 'all' } = {}): ValidationResult {
    const onlyChanges = (opts.scope ?? 'changes') === 'changes';
    const issues: ValidationIssue[] = [...validateManifest(out.manifest, this.catalog.rawPrefix)];
    for (const f of out.files) {
      try {
        validateCatalogM3u(f.path, f.text);
      } catch (e) {
        issues.push({ level: 'error', playlistId: f.playlistId, message: (e as Error).message });
      }
    }
    const s = this.catalog.state();
    for (const p of s.manifest.playlists) {
      if (p.epgUrl && /\.m3u8?(\?|#|$)/i.test(p.epgUrl)) {
        issues.push({ level: 'warning', playlistId: p.id, message: `${p.id}: the EPG URL points to an M3U playlist (${p.epgUrl}). EPG must be an XMLTV programme guide (.xml / .xml.gz); to import channels from a link use "Import from link".` });
      }
      const views = this.catalog.allEntries({ playlistId: p.id });
      const baseViews = new Map(
        (s.baseDocs[p.id]?.entries ?? []).map((e, i) => [e.uid, toView(e, i, p, null)] as const),
      );
      const fresh = (v: EntryView) => {
        if (!onlyChanges) return true;
        const b = baseViews.get(v.uid);
        return !b || diffViews(b, v).length > 0;
      };
      const found = new Map<WarningKind, string[]>();
      const add = (k: WarningKind, item: string) => found.set(k, [...(found.get(k) ?? []), item]);
      const urls = new Map<string, { name: string; fresh: boolean }>();
      const keys = new Map<string, string>();
      for (const v of views) {
        if (v.disabled) continue;
        const where = `${p.id}: "${v.name}"`;
        const isFresh = fresh(v);
        if (isFresh) {
          if (!v.group) add('noCategory', v.name);
          if (v.logo && !isHttpUrl(v.logo)) add('badLogo', v.name);
          if (v.url.startsWith('http://')) add('plainHttp', v.name);
        }
        const u = v.url.toLowerCase();
        const first = urls.get(u);
        if (first && (isFresh || first.fresh)) add('duplicateUrl', `"${v.name}" = "${first.name}"`);
        if (!first) urls.set(u, { name: v.name, fresh: isFresh });
        if (keys.has(v.stableKey)) {
          issues.push({ level: 'error', playlistId: p.id, message: `${where} has the same identity (${v.stableKey}) as "${keys.get(v.stableKey)}"; favorites would collide` });
        }
        keys.set(v.stableKey, v.name);
        const before = baseViews.get(v.uid);
        if (before && before.stableKey !== v.stableKey) add('identity', `"${v.name}": ${before.stableKey} → ${v.stableKey}`);
      }
      for (const [k, items] of found) {
        const text = WARNINGS[k];
        issues.push({
          level: 'warning',
          playlistId: p.id,
          message: items.length === 1 ? `${p.id}: ${text.one(items[0])}` : `${p.id}: ${text.many(items.length)}`,
          count: items.length,
          ...(items.length > 1 ? { items: items.slice(0, MAX_WARNING_ITEMS) } : {}),
        });
      }
    }
    return {
      valid: !issues.some((i) => i.level === 'error'),
      errors: issues.filter((i) => i.level === 'error'),
      warnings: issues.filter((i) => i.level === 'warning'),
    };
  }

  preview() {
    const s = this.catalog.state();
    const out = this.catalog.buildOutput(s);
    const playlists = out.manifest.playlists.map((after) => {
      const before = s.baseManifest.playlists.find((p) => p.id === after.id);
      const meta = s.manifest.playlists.find((p) => p.id === after.id)!;
      const baseEntries = (s.baseDocs[after.id]?.entries ?? []).map((e, i) => toView(e, i, meta, null));
      const draftEntries = (s.docs[after.id]?.entries ?? []).map((e, i) => toView(e, i, meta, null));
      const baseBy = new Map(baseEntries.map((v) => [v.uid, v]));
      const draftBy = new Map(draftEntries.map((v) => [v.uid, v]));
      const added = draftEntries.filter((v) => !baseBy.has(v.uid)).map(summary);
      const removed = baseEntries.filter((v) => !draftBy.has(v.uid)).map(summary);
      const modified = draftEntries
        .filter((v) => baseBy.has(v.uid))
        .map((v) => {
          const b = baseBy.get(v.uid)!;
          const fields = diffViews(b, v);
          return {
            uid: v.uid,
            name: v.name,
            type: v.type,
            changes: fields.map((f) => ({ field: f, before: (b as never)[f], after: (v as never)[f] })),
            stableKeyChanged: b.stableKey !== v.stableKey,
          };
        })
        .filter((m) => m.changes.length > 0);
      const commonBase = baseEntries.filter((v) => draftBy.has(v.uid)).map((v) => v.uid);
      const commonDraft = draftEntries.filter((v) => baseBy.has(v.uid)).map((v) => v.uid);
      const file = out.files.find((f) => f.playlistId === after.id)!;
      const metaChanges = PLAYLIST_META_KEYS
        .filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after[k]))
        .map((k) => ({ field: k, before: before?.[k], after: after[k] }));
      return {
        id: after.id,
        name: after.name,
        path: file.path,
        isNew: !before,
        contentChanged: file.changed,
        versionBefore: before?.version ?? null,
        versionAfter: after.version,
        shaBefore: before?.sha256 ?? null,
        shaAfter: after.sha256,
        metaChanges,
        added,
        removed,
        modified,
        reordered: JSON.stringify(commonBase) !== JSON.stringify(commonDraft),
        changedUrls: modified.filter((m) => m.changes.some((c) => c.field === 'url')).length,
        changedCategories: modified.filter((m) => m.changes.some((c) => c.field === 'group')).length,
        changedLogos: modified.filter((m) => m.changes.some((c) => c.field === 'logo')).length,
      };
    });
    const deletedPlaylists = out.deletedFiles.map((d) => ({
      id: d.playlistId,
      name: d.name,
      path: d.path,
      entries: (s.baseDocs[d.playlistId]?.entries ?? []).length,
      version: s.baseManifest.playlists.find((p) => p.id === d.playlistId)?.version ?? null,
    }));
    return {
      baseSha: s.baseSha,
      changed: out.changed,
      catalogVersionBefore: s.baseManifest.version,
      catalogVersionAfter: out.manifest.version,
      playlists,
      deletedPlaylists,
      validation: this.validate(out),
      files: [
        ...out.files.filter((f) => f.changed).map((f) => ({ path: f.path, before: f.baseText, after: f.text })),
        ...out.deletedFiles.map((d) => ({ path: d.path, before: d.baseText, after: '', deleted: true })),
        ...(out.manifestChanged ? [{ path: 'manifest.json', before: s.baseManifestText, after: out.manifestText }] : []),
        ...out.sharedFiles.filter((f) => f.changed).map((f) => ({ path: f.path, before: f.baseText, after: f.text })),
      ],
    };
  }

  pendingSummary() {
    const p = this.preview();
    const shared = this.catalog.buildOutput().sharedFiles.filter((f) => f.changed).length;
    const count = shared + p.deletedPlaylists.length + p.playlists.reduce((n, x) => n + x.added.length + x.removed.length + x.modified.length + x.metaChanges.length + (x.reordered ? 1 : 0), 0);
    return { changed: p.changed, count, files: p.files.map((f) => f.path) };
  }

  async publish(user: string, message?: string) {
    return this.mutex.run(async () => {
      if (!this.client.configured) {
        throw new AppError(503, 'GITHUB_NOT_CONFIGURED', 'GITHUB_TOKEN is not configured on the server');
      }
      if (!this.catalog.buildOutput().changed) throw badRequest('There are no changes to publish');
      // Best effort: a playlist without a short link gets one in this publication; failures never block it.
      const links = await this.shortLinks?.ensure(user);
      if (links?.failed.length) {
        this.notifications.push({
          level: 'warning',
          title: 'Short links not created',
          message: `${links.failed.map((f) => f.id).join(', ')}: ${links.failed[0].error}. They will be retried at the next publication.`,
        });
      }
      const s = this.catalog.state();
      const out = this.catalog.buildOutput(s);
      if (!out.changed) throw badRequest('There are no changes to publish');
      const validation = this.validate(out);
      if (!validation.valid) throw new AppError(422, 'VALIDATION_FAILED', 'Validation failed; fix the errors before publishing', validation);

      const versions = out.manifest.playlists
        .filter((p) => out.changedPlaylists.includes(p.id))
        .map((p) => ({ id: p.id, versionBefore: s.baseManifest.playlists.find((b) => b.id === p.id)?.version ?? 0, versionAfter: p.version }));
      const sharedFiles = out.sharedFiles.filter((f) => f.changed);
      const catalogChanged = out.manifestChanged || out.files.some((f) => f.changed) || out.deletedFiles.length > 0;
      const parts = [...versions.map((v) => `${v.id} v${v.versionAfter}`), ...out.deletedFiles.map((d) => `${d.playlistId} deleted`)];
      const commitMessage =
        message?.trim() ||
        (catalogChanged
          ? `Update catalog to v${out.manifest.version}` + (parts.length ? `: ${parts.join(', ')}` : '')
          : `Update admin data: ${sharedFiles.map((f) => f.path).join(', ')}`) +
          `\n\nPublished by ${user} via GuralTV Admin.`;
      const files = [
        ...out.files.filter((f) => f.changed).map((f) => ({ path: f.path, content: f.text })),
        ...out.deletedFiles.map((d) => ({ path: d.path, content: null })),
        ...(catalogChanged ? [{ path: 'manifest.json', content: out.manifestText }] : []),
        ...sharedFiles.map((f) => ({ path: f.path, content: f.text })),
      ];
      const record: Publication = {
        id: randomUUID(),
        at: new Date().toISOString(),
        user,
        status: 'success',
        message: commitMessage.split('\n')[0],
        playlists: versions,
        catalogVersion: out.manifest.version,
      };
      try {
        const commit = await this.client.commitFiles(s.baseSha, files, commitMessage);
        record.commitSha = commit.sha;
        record.commitUrl = commit.url;
        this.catalog.applyPublished(commit, out);
        this.audit.resolvePending('published', { sha: commit.sha, url: commit.url });
        this.audit.record({
          user,
          action: 'catalog.published',
          targetType: 'catalog',
          status: 'published',
          commitSha: commit.sha,
          commitUrl: commit.url,
          message: record.message,
          after: { catalogVersion: out.manifest.version, playlists: versions },
        });
        this.notifications.push({
          level: 'success',
          title: catalogChanged ? `Catalog v${out.manifest.version} published` : 'Admin data published',
          message: commit.sha.slice(0, 7),
          link: commit.url,
        });
        logger.info('catalog published', { sha: commit.sha, version: out.manifest.version });
        return { publication: record, commit, validation };
      } catch (e) {
        const err = e as AppError;
        record.status = err.code === 'STALE_BASE' ? 'conflict' : 'failed';
        record.error = err.message;
        let details = err.details;
        if (err.code === 'STALE_BASE') {
          try {
            const head = await this.client.getHead();
            details = { ...(err.details as object), remoteSha: head.sha, remoteMessage: head.message, changedFiles: await this.client.changedFiles(s.baseSha, head.sha) };
          } catch {
            /* keep original details */
          }
        }
        this.audit.record({ user, action: 'catalog.publish_failed', targetType: 'catalog', status: 'failed', message: err.message });
        this.notifications.push({
          level: 'error',
          title: record.status === 'conflict' ? 'Publication blocked: remote catalog changed' : 'Publication failed',
          message: err.message + ' Your changes are kept.',
        });
        logger.warn('publication failed', { code: err.code, message: err.message });
        throw err instanceof AppError ? new AppError(err.status, err.code, err.message, details) : e;
      } finally {
        this.log.update((all) => {
          all.unshift(record);
          if (all.length > 500) all.length = 500;
        });
      }
    });
  }
}
