import { randomUUID } from 'node:crypto';
import { classify, importKey, rejectionKey, stableKey, type ContentType } from '../../lib/classify.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { entryGroup, generateM3u, parseM3u, touch, type M3uEntry } from '../../lib/m3u.js';
import {
  applyVersioning,
  parseManifest,
  pathFromUrl,
  RETIRED_IDS_KEY,
  retiredIds,
  serializeManifest,
  type Manifest,
  type ManifestPlaylist,
} from '../../lib/manifest.js';
import { entrySourceTag, SOURCE_ATTR, SOURCE_GROUP_ATTR, sourceTag } from '../../lib/sourceTag.js';
import { JsonStore, Mutex } from '../../lib/store.js';
import type { CatalogRepoClient, CommitInfo } from '../github/client.js';
import type { AuditLog } from '../history/audit.js';
import {
  applyFields,
  assignUids,
  AUTO_OFF_ATTR,
  entryFingerprint,
  orderedAttributes,
  playlistType,
  toView,
  type CatalogEntry,
  type CatalogState,
  type EntryFields,
  type EntryView,
  type PlaylistDoc,
} from './model.js';
import {
  combineShared,
  emptyShared,
  mergeShared,
  parseShared,
  setRejected,
  readLegacyShared,
  retireLegacyShared,
  serializeShared,
  sharedChanged,
  SHARED_FILES,
  SHARED_KEYS,
  type SharedData,
  type SharedKey,
} from './shared.js';

/** Manifest playlist fields the admin edits (merged on rebase, listed in the publication preview). */
export const PLAYLIST_META_KEYS = ['name', 'description', 'enabled', 'type', 'epgUrl', 'shortUrl'] as const;

export interface OutputFile {
  playlistId: string;
  path: string;
  text: string;
  baseText: string | null;
  changed: boolean;
}

export interface SharedOutputFile {
  key: SharedKey;
  path: string;
  text: string;
  baseText: string | null;
  changed: boolean;
}

/** A published playlist deleted in the working copy: its file is removed from the repository at publication. */
export interface DeletedFile {
  playlistId: string;
  name: string;
  path: string;
  baseText: string | null;
}

export interface CatalogOutput {
  files: OutputFile[];
  deletedFiles: DeletedFile[];
  /** Shared admin data files (admin/*.json); `changed` ones are published with the catalog. */
  sharedFiles: SharedOutputFile[];
  manifest: Manifest;
  manifestText: string;
  manifestChanged: boolean;
  changedPlaylists: string[];
  changed: boolean;
}

export interface EntryFilter {
  type?: ContentType;
  playlistId?: string;
  group?: string;
  search?: string;
  disabled?: boolean;
  /** Only disabled entries: 'bot' — disabled by the stream-check bot, 'manual' — by hand. */
  disabledBy?: 'bot' | 'manual';
}

export interface RebaseReport {
  previousBase: string;
  newBase: string;
  remoteChangedFiles: string[];
  keptLocal: string[];
  tookRemote: string[];
  merged: string[];
  conflicts: { playlistId: string; uid: string; name: string; resolution: string }[];
}

const notLoaded = () =>
  new AppError(503, 'CATALOG_NOT_LOADED', 'The catalog has not been loaded from GitHub yet. Check the GitHub settings and refresh.');

export class CatalogService {
  private store: JsonStore<CatalogState | null>;
  private mutex = new Mutex();
  private headCache: { info: CommitInfo; at: number } | null = null;
  private lastLoadError: string | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly client: CatalogRepoClient,
    private readonly audit: AuditLog,
    readonly rawPrefix: string,
  ) {
    this.store = new JsonStore<CatalogState | null>(dataDir, 'catalog.json', () => null);
    const s = this.store.get();
    if (s && s.rawPrefix !== rawPrefix) {
      logger.warn('catalog configuration changed; reloading the catalog from GitHub', { previous: s.rawPrefix, current: rawPrefix });
      this.store.set(null);
    }
  }

  // ---------------------------------------------------------------- state & loading

  get loaded(): boolean {
    return this.store.get() !== null;
  }

  get loadError(): string | null {
    return this.lastLoadError;
  }

  state(): CatalogState {
    const s = this.store.get();
    if (!s) throw notLoaded();
    return s;
  }

  private save(s: CatalogState) {
    this.store.set({ ...s, rawPrefix: this.rawPrefix });
  }

  /** Loads the catalog at the branch head if nothing is loaded yet. */
  async ensureLoaded(): Promise<void> {
    if (this.loaded && this.store.get()!.shared) return;
    await this.mutex.run(async () => {
      const current = this.store.get();
      if (current?.shared) return;
      try {
        if (current) {
          await this.loadShared(current);
        } else {
          const head = await this.client.getHead();
          this.saveSnapshot(await this.snapshot(head));
          logger.info('catalog loaded', { sha: head.sha });
        }
        this.lastLoadError = null;
      } catch (e) {
        this.lastLoadError = (e as Error).message;
        throw e;
      }
    });
  }

  /** States saved before the shared admin data existed: read it at their base commit, once. */
  private async loadShared(s: CatalogState) {
    const texts = await this.client.readFiles(s.baseSha, Object.values(SHARED_FILES));
    const remote = parseShared(texts);
    this.saveSnapshot({ ...s, baseShared: remote, baseSharedTexts: texts, shared: structuredClone(remote) });
  }

  /**
   * Saves a state freshly built from the repository. Data from the old local files (DATA_DIR/categories.json,
   * playlist-sources.json) is folded into its working copy, to be published with the next publication.
   */
  private saveSnapshot(s: CatalogState) {
    const legacy = readLegacyShared(this.dataDir);
    this.save(legacy ? { ...s, shared: combineShared(s.shared ?? emptyShared(), legacy) } : s);
    if (legacy) retireLegacyShared(this.dataDir);
  }

  // ---------------------------------------------------------------- shared admin data

  /** Working copy of the shared admin data (category registry, playlist sources). */
  sharedData(): SharedData {
    const s = this.state();
    return s.shared ?? s.baseShared ?? emptyShared();
  }

  updateShared(fn: (d: SharedData) => void) {
    this.mutate((s) => {
      s.shared ??= structuredClone(s.baseShared ?? emptyShared());
      fn(s.shared);
    });
  }

  async remoteHead(maxAgeMs = 60_000): Promise<CommitInfo> {
    if (this.headCache && Date.now() - this.headCache.at < maxAgeMs) return this.headCache.info;
    const info = await this.client.getHead();
    this.headCache = { info, at: Date.now() };
    return info;
  }

  private async readRemote(sha: string, previous?: CatalogState) {
    const { 'manifest.json': manifestText, ...sharedTexts } = await this.client.readFiles(sha, ['manifest.json', ...Object.values(SHARED_FILES)]);
    if (manifestText == null) throw new AppError(502, 'MANIFEST_MISSING', 'manifest.json not found in the catalog repository');
    const manifest = parseManifest(manifestText);
    const paths = manifest.playlists.map((p) => pathFromUrl(p.url, this.rawPrefix));
    const texts = await this.client.readFiles(sha, paths);
    const baseTexts: Record<string, string | null> = {};
    const docs: Record<string, PlaylistDoc> = {};
    manifest.playlists.forEach((p, i) => {
      const text = texts[paths[i]] ?? null;
      baseTexts[p.id] = text;
      const parsed = parseM3u(text ?? '');
      docs[p.id] = assignUids(parsed, p.id, playlistType(p), previous?.docs[p.id]?.entries ?? []);
    });
    return { manifest, manifestText, baseTexts, docs, sharedTexts, shared: parseShared(sharedTexts) };
  }

  private async snapshot(head: CommitInfo, previous?: CatalogState): Promise<CatalogState> {
    const r = await this.readRemote(head.sha, previous);
    return {
      schema: 1,
      baseSha: head.sha,
      baseDate: head.date,
      loadedAt: new Date().toISOString(),
      baseManifest: r.manifest,
      baseManifestText: r.manifestText,
      baseTexts: r.baseTexts,
      baseDocs: r.docs,
      manifest: structuredClone(r.manifest),
      docs: structuredClone(r.docs),
      baseShared: r.shared,
      baseSharedTexts: r.sharedTexts,
      shared: structuredClone(r.shared),
    };
  }

  /**
   * Fetches the latest repository state. Without local changes the draft simply follows the
   * remote. With local changes they are re-applied on top of the new remote state.
   */
  async refresh(user: string): Promise<{ changed: boolean; report?: RebaseReport }> {
    return this.mutex.run(async () => {
      const head = await this.client.getHead();
      this.headCache = { info: head, at: Date.now() };
      const current = this.store.get();
      if (!current) {
        this.saveSnapshot(await this.snapshot(head));
        this.lastLoadError = null;
        return { changed: true };
      }
      if (current.baseSha === head.sha) return { changed: false };
      if (!this.buildOutput(current).changed) {
        this.saveSnapshot(await this.snapshot(head, current));
        this.audit.record({ user, action: 'catalog.refreshed', targetType: 'catalog', status: 'info', message: `Now at ${head.sha.slice(0, 7)}` });
        return { changed: true };
      }
      const report = await this.rebase(current, head);
      this.audit.record({
        user,
        action: 'catalog.rebased',
        targetType: 'catalog',
        status: 'info',
        message: `Local changes re-applied on ${head.sha.slice(0, 7)}; ${report.conflicts.length} conflict(s)`,
        after: report,
      });
      return { changed: true, report };
    });
  }

  /**
   * Automatic refresh: follows the remote only when there are no local changes, including ones made
   * while the new state was being downloaded.
   */
  async refreshIfClean(user: string): Promise<{ changed: boolean }> {
    return this.mutex.run(async () => {
      const current = this.store.get();
      if (!current?.shared) return { changed: false }; // the first load is ensureLoaded()'s job
      if (this.buildOutput(current).changed) return { changed: false };
      const head = await this.client.getHead();
      this.headCache = { info: head, at: Date.now() };
      if (current.baseSha === head.sha) return { changed: false };
      const next = await this.snapshot(head, current);
      // Every save stores a new object: a different one means the working copy changed meanwhile.
      if (this.store.get() !== current) return { changed: false };
      this.saveSnapshot(next);
      this.audit.record({ user, action: 'catalog.refreshed', targetType: 'catalog', status: 'info', message: `Now at ${head.sha.slice(0, 7)}` });
      return { changed: true };
    });
  }

  private async rebase(current: CatalogState, head: CommitInfo): Promise<RebaseReport> {
    const remoteChangedFiles = await this.client.changedFiles(current.baseSha, head.sha);
    const remote = await this.readRemote(head.sha, current);
    const report: RebaseReport = {
      previousBase: current.baseSha,
      newBase: head.sha,
      remoteChangedFiles,
      keptLocal: [],
      tookRemote: [],
      merged: [],
      conflicts: [],
    };
    const localOut = this.buildOutput(current);

    // Manifest: remote state + local metadata edits + local new playlists.
    const manifest = structuredClone(remote.manifest);
    for (const draftP of current.manifest.playlists) {
      const baseP = current.baseManifest.playlists.find((p) => p.id === draftP.id);
      const remoteP = manifest.playlists.find((p) => p.id === draftP.id);
      if (!baseP) {
        if (!remoteP) manifest.playlists.push(structuredClone(draftP));
        continue;
      }
      if (!remoteP) continue;
      for (const key of PLAYLIST_META_KEYS) {
        if (JSON.stringify(draftP[key]) !== JSON.stringify(baseP[key])) (remoteP as Record<string, unknown>)[key] = draftP[key];
      }
    }
    // Local deletions: playlists of the old base that the draft no longer has.
    const deleted = new Set(current.baseManifest.playlists.filter((b) => !current.manifest.playlists.some((p) => p.id === b.id)).map((b) => b.id));
    if (deleted.size) {
      manifest.playlists = manifest.playlists.filter((p) => !deleted.has(p.id));
      for (const id of deleted) report.keptLocal.push(id);
    }
    const retired = [...new Set([...retiredIds(remote.manifest), ...retiredIds(current.manifest)])];
    if (retired.length) manifest[RETIRED_IDS_KEY] = retired;

    const docs: Record<string, PlaylistDoc> = {};
    for (const p of manifest.playlists) {
      const id = p.id;
      const baseText = current.baseTexts[id];
      const remoteText = remote.baseTexts[id] ?? null;
      const localChanged = localOut.files.find((f) => f.playlistId === id)?.changed ?? false;
      const remoteDoc = remote.docs[id];
      const draftDoc = current.docs[id];
      if (!draftDoc) {
        docs[id] = remoteDoc;
        continue;
      }
      if (!localChanged) {
        docs[id] = remoteDoc ?? draftDoc;
        if (remoteText !== baseText) report.tookRemote.push(id);
        continue;
      }
      if (remoteText === baseText || !remoteDoc) {
        docs[id] = draftDoc;
        report.keptLocal.push(id);
        continue;
      }
      docs[id] = this.mergeDoc(id, current.baseDocs[id], draftDoc, remoteDoc, report);
      report.merged.push(id);
    }

    this.save({
      schema: 1,
      baseSha: head.sha,
      baseDate: head.date,
      loadedAt: new Date().toISOString(),
      baseManifest: remote.manifest,
      baseManifestText: remote.manifestText,
      baseTexts: remote.baseTexts,
      baseDocs: remote.docs,
      manifest,
      docs,
      baseShared: remote.shared,
      baseSharedTexts: remote.sharedTexts,
      shared: mergeShared(current.baseShared ?? emptyShared(), current.shared ?? current.baseShared ?? emptyShared(), remote.shared),
    });
    return report;
  }

  /** Three-way merge of one playlist: local entry edits are replayed onto the remote entries. */
  private mergeDoc(id: string, base: PlaylistDoc | undefined, local: PlaylistDoc, remote: PlaylistDoc, report: RebaseReport): PlaylistDoc {
    const baseBy = new Map((base?.entries ?? []).map((e) => [e.uid, e]));
    const localBy = new Map(local.entries.map((e) => [e.uid, e]));
    const result = remote.entries.map((e) => ({ ...e }));
    const idx = (uid: string) => result.findIndex((e) => e.uid === uid);

    for (const [uid, b] of baseBy) {
      const l = localBy.get(uid);
      const ri = idx(uid);
      const r = ri >= 0 ? result[ri] : undefined;
      if (!l) {
        if (r) {
          if (entryFingerprint(r) !== entryFingerprint(b)) {
            report.conflicts.push({ playlistId: id, uid, name: b.name, resolution: 'Deleted locally, changed remotely: removed' });
          }
          result.splice(ri, 1);
        }
        continue;
      }
      if (entryFingerprint(l) === entryFingerprint(b)) continue;
      if (!r) {
        report.conflicts.push({ playlistId: id, uid, name: l.name, resolution: 'Edited locally, deleted remotely: re-added' });
        result.push(l);
        continue;
      }
      if (entryFingerprint(r) !== entryFingerprint(b) && entryFingerprint(r) !== entryFingerprint(l)) {
        report.conflicts.push({ playlistId: id, uid, name: l.name, resolution: 'Edited on both sides: local version kept' });
      }
      result[ri] = l;
    }
    // Local additions, placed after their local predecessor when it still exists.
    local.entries.forEach((e, i) => {
      if (baseBy.has(e.uid) || idx(e.uid) >= 0) return;
      const prevUid = i > 0 ? local.entries[i - 1].uid : null;
      const at = prevUid ? idx(prevUid) : -1;
      if (at >= 0) result.splice(at + 1, 0, e);
      else if (i === 0) result.unshift(e);
      else result.push(e);
    });
    return { ...remote, entries: result };
  }

  // ---------------------------------------------------------------- output

  buildOutput(s: CatalogState = this.state()): CatalogOutput {
    const files: OutputFile[] = s.manifest.playlists.map((p) => {
      const path = pathFromUrl(p.url, this.rawPrefix);
      const baseText = s.baseTexts[p.id] ?? null;
      const doc = s.docs[p.id] ?? { header: '#EXTM3U', preamble: [], trailer: [], entries: [] };
      const baseDoc = s.baseDocs[p.id];
      const same = baseText !== null && baseDoc && JSON.stringify(baseDoc) === JSON.stringify(doc);
      const text = same ? baseText : generateM3u(doc);
      return { playlistId: p.id, path, text, baseText, changed: text !== baseText };
    });
    const v = applyVersioning(
      s.baseManifest,
      s.manifest,
      files.map((f) => ({ id: f.playlistId, content: f.text })),
    );
    const baseShared = s.baseShared ?? emptyShared();
    const shared = s.shared ?? baseShared;
    const sharedFiles: SharedOutputFile[] = SHARED_KEYS.map((key) => {
      const baseText = s.baseSharedTexts?.[SHARED_FILES[key]] ?? null;
      const changed = sharedChanged(key, baseShared, shared);
      return { key, path: SHARED_FILES[key], text: changed ? serializeShared(key, shared) : (baseText ?? serializeShared(key, shared)), baseText, changed };
    });
    const kept = new Set(files.map((f) => f.path));
    const deletedFiles: DeletedFile[] = s.baseManifest.playlists
      .filter((b) => !s.manifest.playlists.some((p) => p.id === b.id))
      .map((b) => ({ playlistId: b.id, name: b.name, path: pathFromUrl(b.url, this.rawPrefix), baseText: s.baseTexts[b.id] ?? null }))
      // A file another playlist still uses is never removed.
      .filter((d) => !kept.has(d.path));
    return {
      files,
      deletedFiles,
      sharedFiles,
      manifest: v.manifest,
      manifestText: v.changed ? serializeManifest(v.manifest) : s.baseManifestText,
      manifestChanged: v.changed,
      changedPlaylists: v.changedPlaylists,
      changed: v.changed || files.some((f) => f.changed) || deletedFiles.length > 0 || sharedFiles.some((f) => f.changed),
    };
  }

  /** Makes the published result the new base, keeping admin ids. */
  applyPublished(commit: CommitInfo, out: CatalogOutput) {
    const s = this.state();
    const baseTexts: Record<string, string | null> = {};
    for (const f of out.files) baseTexts[f.playlistId] = f.text;
    this.save({
      ...s,
      baseSha: commit.sha,
      baseDate: commit.date,
      baseManifest: structuredClone(out.manifest),
      baseManifestText: out.manifestText,
      baseTexts,
      baseDocs: structuredClone(s.docs),
      manifest: structuredClone(out.manifest),
      baseShared: structuredClone(s.shared ?? s.baseShared ?? emptyShared()),
      baseSharedTexts: Object.fromEntries(out.sharedFiles.map((f) => [f.path, f.changed ? f.text : f.baseText])),
    });
    this.headCache = { info: commit, at: Date.now() };
  }

  discard(user: string) {
    const s = this.state();
    this.save({ ...s, manifest: structuredClone(s.baseManifest), docs: structuredClone(s.baseDocs), shared: structuredClone(s.baseShared ?? emptyShared()) });
    this.audit.record({ user, action: 'catalog.discarded', targetType: 'catalog', status: 'info', message: 'Unpublished changes discarded' });
    this.audit.resolvePending('discarded');
  }

  // ---------------------------------------------------------------- reading

  playlistMeta(id: string): ManifestPlaylist {
    const p = this.state().manifest.playlists.find((x) => x.id === id);
    if (!p) throw notFound(`Playlist '${id}' not found`);
    return p;
  }

  allEntries(filter: EntryFilter = {}): EntryView[] {
    const s = this.state();
    const out: EntryView[] = [];
    const q = filter.search?.trim().toLowerCase();
    for (const p of s.manifest.playlists) {
      if (filter.playlistId && p.id !== filter.playlistId) continue;
      const doc = s.docs[p.id];
      if (!doc) continue;
      const baseBy = new Map((s.baseDocs[p.id]?.entries ?? []).map((e) => [e.uid, e]));
      doc.entries.forEach((e, i) => {
        const v = toView(e, i, p, baseBy);
        if (filter.type && v.type !== filter.type) return;
        if (filter.group !== undefined && (v.group ?? '') !== filter.group) return;
        if (filter.disabled !== undefined && v.disabled !== filter.disabled) return;
        if (filter.disabledBy && (!v.disabled || v.autoDisabled !== (filter.disabledBy === 'bot'))) return;
        if (q && ![v.name, v.tvgId, v.tvgName, v.url, v.group].some((x) => x?.toLowerCase().includes(q))) return;
        out.push(v);
      });
    }
    return out;
  }

  private locate(uid: string) {
    const s = this.state();
    for (const p of s.manifest.playlists) {
      const doc = s.docs[p.id];
      const i = doc?.entries.findIndex((e) => e.uid === uid) ?? -1;
      if (i >= 0) return { s, p, doc: doc!, index: i, entry: doc!.entries[i] };
    }
    throw notFound('Channel not found');
  }

  getEntry(uid: string): EntryView & { attributes: Record<string, string>; directives: string[]; urlSuffix: string | null } {
    const { s, p, index, entry } = this.locate(uid);
    const baseBy = new Map((s.baseDocs[p.id]?.entries ?? []).map((e) => [e.uid, e]));
    return { ...toView(entry, index, p, baseBy), attributes: entry.attributes, directives: entry.directives, urlSuffix: entry.urlSuffix ?? null };
  }

  // ---------------------------------------------------------------- entry mutations

  /**
   * match 'url': the same stream is already there (a real duplicate).
   * match 'identity': a different stream with the same tvg-id / name, i.e. the same channel the app knows.
   * A URL match wins over an identity match anywhere in the playlist.
   */
  private findDuplicate(doc: PlaylistDoc, candidate: M3uEntry, pType: ReturnType<typeof playlistType>, exceptUid?: string) {
    const url = candidate.url.trim().toLowerCase();
    const byUrl = doc.entries.find((e) => e.uid !== exceptUid && e.url.trim().toLowerCase() === url);
    if (byUrl) return { entry: byUrl, reason: 'the same stream URL', match: 'url' as const };
    const key = stableKey(candidate, classify(candidate, pType));
    const byKey = doc.entries.find((e) => e.uid !== exceptUid && stableKey(e, classify(e, pType)) === key);
    if (byKey) return { entry: byKey, reason: 'the same identity (tvg-id or name), which the app uses for favorites', match: 'identity' as const };
    return null;
  }

  /**
   * How an imported entry relates to the playlist: a channel is matched by its name and tag (tvg-id) together.
   * match 'url': name, tag and stream URL are all the same (a real duplicate, skipped).
   * match 'identity': the same name and tag with another stream URL (importing updates the current entry's URL).
   * match 'other-source': like 'identity', but the current entry was imported from another source link
   * (its guraltv-src differs from `tag`): the wizard does not pre-select it, it is updated only when picked.
   * No match by name and tag: the entry is new.
   * tag: sourceTag() of the import's source; absent (a file upload) means sources are not compared.
   */
  private importMatch(doc: PlaylistDoc, candidate: M3uEntry, tag?: string) {
    const key = importKey(candidate);
    const same = doc.entries.filter((e) => importKey(e) === key);
    if (!same.length) return null;
    const url = candidate.url.trim().toLowerCase();
    const exact = same.find((e) => e.url.trim().toLowerCase() === url);
    if (exact) return { entry: exact, reason: 'the same name, tag (tvg-id) and stream URL', match: 'url' as const };
    const foreign = (e: CatalogEntry) => !!tag && !!entrySourceTag(e) && entrySourceTag(e) !== tag;
    const own = same.find((e) => !foreign(e));
    if (own) return { entry: own, reason: 'the same name and tag (tvg-id) with another stream URL', match: 'identity' as const };
    return { entry: same[0], reason: 'the same name and tag (tvg-id), imported from another source link', match: 'other-source' as const };
  }

  private assertNoDuplicate(doc: PlaylistDoc, e: M3uEntry, pType: ReturnType<typeof playlistType>, exceptUid?: string) {
    const dup = this.findDuplicate(doc, e, pType, exceptUid);
    if (dup) {
      throw conflict(`"${dup.entry.name}" in this playlist already has ${dup.reason}`, { uid: dup.entry.uid }, 'DUPLICATE');
    }
  }

  /** Keeps the entry on the requested page: radio entries carry radio="true" like the existing files. */
  private enforceKind(e: CatalogEntry, kind: ContentType, pType: ReturnType<typeof playlistType>): CatalogEntry {
    if (pType === 'TV' && kind === 'RADIO') throw badRequest('A radio station cannot be added to a TV-only playlist');
    if (pType === 'RADIO' && kind === 'TV') throw badRequest('A TV channel cannot be added to a radio-only playlist');
    const attrs = { ...e.attributes };
    if (kind === 'RADIO') attrs.radio = 'true';
    else {
      delete attrs.radio;
      if (pType === 'MIXED' && classify({ ...e, attributes: attrs }, pType) !== 'TV') attrs['tvg-type'] = 'tv';
    }
    const next = { ...e, attributes: orderedAttributesKeepingExisting(e.attributes, attrs) };
    return entryFingerprint(next) === entryFingerprint(e) ? e : (touch(next) as CatalogEntry);
  }

  private mutate<T>(fn: (s: CatalogState) => T): T {
    const s = this.state();
    const result = fn(s);
    this.save(s);
    return result;
  }

  createEntry(user: string, kind: ContentType, playlistId: string, fields: EntryFields, position?: number): EntryView {
    return this.mutate((s) => {
      const p = s.manifest.playlists.find((x) => x.id === playlistId);
      if (!p) throw notFound(`Playlist '${playlistId}' not found`);
      const pType = playlistType(p);
      const doc = (s.docs[p.id] ??= { header: '#EXTM3U', preamble: [], trailer: [], entries: [] });
      const blank: CatalogEntry = { uid: 'n' + randomUUID().replace(/-/g, '').slice(0, 15), duration: '-1', attributes: {}, name: '', url: '', directives: [], disabled: false };
      let entry = applyFields(blank, { ...fields, tvgName: fields.tvgName || fields.name });
      entry = { ...entry, attributes: orderedAttributes(entry.attributes) };
      entry = this.enforceKind(entry, kind, pType);
      if (classify(entry, pType) !== kind) throw badRequest(`The entry would be classified as ${classify(entry, pType)} by the app`);
      this.assertNoDuplicate(doc, entry, pType);
      const at = position === undefined ? doc.entries.length : Math.max(0, Math.min(position, doc.entries.length));
      doc.entries.splice(at, 0, entry);
      this.audit.record({
        user,
        action: kind === 'RADIO' ? 'radio.created' : 'channel.created',
        targetType: kind === 'RADIO' ? 'radio' : 'channel',
        targetId: entry.uid,
        targetName: entry.name,
        playlistId: p.id,
        after: fields,
      });
      return toView(entry, at, p, new Map());
    });
  }

  updateEntry(user: string, uid: string, fields: Partial<EntryFields>): EntryView {
    const { p, doc, index, entry } = this.locate(uid);
    const pType = playlistType(p);
    const kind = classify(entry, pType);
    let next = applyFields(entry, fields);
    if (next !== entry && classify(next, pType) !== kind) next = this.enforceKind(next, kind, pType);
    if (next === entry) return this.getEntry(uid);
    this.assertNoDuplicate(doc, next, pType, uid);
    const before = toView(entry, index, p, null);
    return this.mutate((s) => {
      s.docs[p.id].entries[index] = next;
      const after = toView(next, index, p, null);
      const changes = diffViews(before, after);
      this.audit.record({
        user,
        action: changes.length === 1 && changes[0] === 'url' ? `${kindPrefix(kind)}.url_changed` : changes.length === 1 && changes[0] === 'group' ? `${kindPrefix(kind)}.category_changed` : `${kindPrefix(kind)}.updated`,
        targetType: kind === 'RADIO' ? 'radio' : 'channel',
        targetId: uid,
        targetName: next.name,
        playlistId: p.id,
        before: pick(before, changes),
        after: pick(after, changes),
      });
      return after;
    });
  }

  /**
   * The deleted channel is remembered as rejected for the source it came from (an unmarked one: for the playlist's
   * current source), so the next import from there does not pre-select it again.
   */
  deleteEntry(user: string, uid: string) {
    const { p, index, entry } = this.locate(uid);
    const kind = classify(entry, playlistType(p));
    this.mutate((s) => {
      s.docs[p.id].entries.splice(index, 1);
      const source = (s.shared ?? s.baseShared)?.sources[p.id];
      const tag = entrySourceTag(entry) || (source ? sourceTag(source) : '');
      const key = rejectionKey(entry);
      if (!tag || !key) return;
      s.shared ??= structuredClone(s.baseShared ?? emptyShared());
      setRejected(s.shared, p.id, tag, key, 'removed');
    });
    this.audit.record({
      user,
      action: `${kindPrefix(kind)}.deleted`,
      targetType: kind === 'RADIO' ? 'radio' : 'channel',
      targetId: uid,
      targetName: entry.name,
      playlistId: p.id,
      before: toView(entry, index, p, null),
    });
  }

  /**
   * A state set by hand always drops the stream-check bot's mark (AUTO_OFF_ATTR): an entry enabled by hand loses a
   * stale mark, and an entry disabled by hand shows as such. (The bot still enables either kind once its stream works.)
   */
  setDisabled(user: string, uid: string, disabled: boolean): EntryView {
    const { p, index, entry } = this.locate(uid);
    const autoMarked = AUTO_OFF_ATTR in entry.attributes;
    if (entry.disabled === disabled && !autoMarked) return toView(entry, index, p, null);
    const kind = classify(entry, playlistType(p));
    const attributes = { ...entry.attributes };
    delete attributes[AUTO_OFF_ATTR];
    const next = { ...(touch(entry) as CatalogEntry), disabled, attributes };
    this.mutate((s) => {
      s.docs[p.id].entries[index] = next;
    });
    this.audit.record({
      user,
      action: `${kindPrefix(kind)}.${disabled ? 'disabled' : 'enabled'}`,
      targetType: kind === 'RADIO' ? 'radio' : 'channel',
      targetId: uid,
      targetName: entry.name,
      playlistId: p.id,
      before: autoMarked ? { disabled: entry.disabled, disabledByBot: entry.disabled } : { disabled: entry.disabled },
      after: { disabled },
    });
    return toView(next, index, p, null);
  }

  /** Copy right after the original; disabled and without tvg-id until the admin edits it. */
  duplicateEntry(user: string, uid: string): EntryView {
    const { p, index, entry } = this.locate(uid);
    const kind = classify(entry, playlistType(p));
    // Without the bot's mark: the copy is disabled by hand, not by the bot.
    const { 'tvg-id': _id, [AUTO_OFF_ATTR]: _auto, ...attrs } = entry.attributes;
    const copy: CatalogEntry = {
      ...(touch(entry) as CatalogEntry),
      uid: 'n' + randomUUID().replace(/-/g, '').slice(0, 15),
      name: `${entry.name} (copy)`,
      attributes: { ...attrs, ...(attrs['tvg-name'] ? { 'tvg-name': `${attrs['tvg-name']} (copy)` } : {}) },
      disabled: true,
    };
    this.mutate((s) => {
      s.docs[p.id].entries.splice(index + 1, 0, copy);
    });
    this.audit.record({ user, action: `${kindPrefix(kind)}.duplicated`, targetType: kind === 'RADIO' ? 'radio' : 'channel', targetId: copy.uid, targetName: copy.name, playlistId: p.id, before: { from: uid } });
    return toView(copy, index + 1, p, null);
  }

  copyToPlaylist(user: string, uid: string, targetId: string): EntryView {
    const { p, entry } = this.locate(uid);
    const kind = classify(entry, playlistType(p));
    const target = this.playlistMeta(targetId);
    if (target.id === p.id) throw badRequest('The channel is already in this playlist');
    const tType = playlistType(target);
    if ((tType === 'TV' && kind === 'RADIO') || (tType === 'RADIO' && kind === 'TV')) {
      throw badRequest(`A ${kind === 'RADIO' ? 'radio station' : 'TV channel'} cannot be added to a ${tType} playlist`);
    }
    return this.mutate((s) => {
      const doc = (s.docs[target.id] ??= { header: '#EXTM3U', preamble: [], trailer: [], entries: [] });
      let copy: CatalogEntry = { ...(touch(entry) as CatalogEntry), uid: 'n' + randomUUID().replace(/-/g, '').slice(0, 15) };
      copy = this.enforceKind(copy, kind, tType);
      this.assertNoDuplicate(doc, copy, tType);
      doc.entries.push(copy);
      this.audit.record({ user, action: `${kindPrefix(kind)}.copied`, targetType: kind === 'RADIO' ? 'radio' : 'channel', targetId: copy.uid, targetName: copy.name, playlistId: target.id, before: { from: uid, playlistId: p.id } });
      return toView(copy, doc.entries.length - 1, target, null);
    });
  }

  moveEntry(user: string, uid: string, toIndex: number): EntryView {
    const { p, index, entry } = this.locate(uid);
    return this.mutate((s) => {
      const list = s.docs[p.id].entries;
      const to = Math.max(0, Math.min(toIndex, list.length - 1));
      list.splice(index, 1);
      list.splice(to, 0, entry);
      this.audit.record({ user, action: `${kindPrefix(classify(entry, playlistType(p)))}.reordered`, targetType: 'channel', targetId: uid, targetName: entry.name, playlistId: p.id, before: { position: index }, after: { position: to } });
      return toView(entry, to, p, null);
    });
  }

  /** Reorders a playlist by the given uid list (missing uids keep their relative order at the end). */
  reorderPlaylist(user: string, playlistId: string, uids: string[]) {
    const p = this.playlistMeta(playlistId);
    this.mutate((s) => {
      const doc = s.docs[p.id];
      const pos = new Map(uids.map((u, i) => [u, i]));
      doc.entries = [...doc.entries].sort((a, b) => (pos.get(a.uid) ?? 1e9) - (pos.get(b.uid) ?? 1e9));
    });
    this.audit.record({ user, action: 'playlist.reordered', targetType: 'playlist', targetId: p.id, targetName: p.name, playlistId: p.id });
  }

  /** Sets the group of many entries at once (category rename / move / delete). */
  setGroup(uids: string[] | ((e: EntryView) => boolean), group: string | null): number {
    const s = this.state();
    let count = 0;
    for (const p of s.manifest.playlists) {
      const doc = s.docs[p.id];
      if (!doc) continue;
      doc.entries = doc.entries.map((e, i) => {
        const match = Array.isArray(uids) ? uids.includes(e.uid) : uids(toView(e, i, p, null));
        if (!match) return e;
        const next = applyFields(e, { group: group ?? '' });
        if (next !== e) count++;
        return next;
      });
    }
    this.save(s);
    return count;
  }

  // ---------------------------------------------------------------- playlists

  createPlaylist(user: string, input: { id: string; name: string; description?: string; type: 'TV' | 'RADIO' | 'MIXED' }) {
    return this.mutate((s) => {
      if (s.manifest.playlists.some((p) => p.id === input.id) || s.baseManifest.playlists.some((p) => p.id === input.id)) {
        throw conflict(`Playlist id '${input.id}' is already used. Ids must never be reused.`);
      }
      if (retiredIds(s.manifest).includes(input.id) || retiredIds(s.baseManifest).includes(input.id)) {
        throw conflict(`Playlist id '${input.id}' belonged to a deleted playlist. Ids must never be reused.`);
      }
      const path = `playlists/${input.id}.m3u`;
      const url = this.rawPrefix + path;
      if (s.manifest.playlists.some((p) => p.url === url)) throw conflict(`File ${path} is already used by another playlist`);
      const p: ManifestPlaylist = {
        id: input.id,
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        type: input.type,
        url,
        version: 0,
        enabled: true,
        sha256: '',
      };
      s.manifest.playlists.push(p);
      s.docs[p.id] = { header: '#EXTM3U', preamble: [], trailer: [], entries: [] };
      this.audit.record({ user, action: 'playlist.created', targetType: 'playlist', targetId: p.id, targetName: p.name, playlistId: p.id, after: input });
      return p;
    });
  }

  /**
   * Removes a playlist from the working copy, with its entries and remembered import source.
   * A playlist that was never published simply disappears. A published one is removed from manifest.json and its
   * file from the repository at the next publication (the Android app then deletes it from devices, as for a
   * disabled one), and its id is recorded in manifest.json (retiredPlaylistIds) so it is never reused.
   */
  deletePlaylist(user: string, id: string) {
    return this.mutate((s) => {
      const i = s.manifest.playlists.findIndex((x) => x.id === id);
      if (i < 0) throw notFound(`Playlist '${id}' not found`);
      const p = s.manifest.playlists[i];
      const published = s.baseManifest.playlists.some((b) => b.id === id);
      const entries = s.docs[id]?.entries.length ?? 0;
      s.manifest.playlists.splice(i, 1);
      delete s.docs[id];
      if (published) s.manifest[RETIRED_IDS_KEY] = [...new Set([...retiredIds(s.manifest), id])];
      const shared = s.shared ?? s.baseShared;
      if (shared?.sources[id] || shared?.rejected?.[id]) {
        s.shared ??= structuredClone(s.baseShared ?? emptyShared());
        delete s.shared.sources[id];
        delete s.shared.rejected?.[id];
      }
      this.audit.record({
        user,
        action: 'playlist.deleted',
        targetType: 'playlist',
        targetId: id,
        targetName: p.name,
        playlistId: id,
        message: published ? `Deleted with ${entries} entries; removed from the catalog at the next publication` : `Unpublished playlist deleted with ${entries} entries`,
        before: { name: p.name, type: p.type, url: p.url, entries },
      });
      return { id, published, entries };
    });
  }

  updatePlaylist(user: string, id: string, patch: { name?: string; description?: string | null; enabled?: boolean; epgUrl?: string | null }) {
    return this.mutate((s) => {
      const p = s.manifest.playlists.find((x) => x.id === id);
      if (!p) throw notFound(`Playlist '${id}' not found`);
      const before = { name: p.name, description: p.description, enabled: p.enabled, epgUrl: p.epgUrl };
      if (patch.name !== undefined) p.name = patch.name;
      if (patch.description !== undefined) {
        if (patch.description) p.description = patch.description;
        else delete p.description;
      }
      if (patch.enabled !== undefined) p.enabled = patch.enabled;
      if (patch.epgUrl !== undefined) {
        if (patch.epgUrl) p.epgUrl = patch.epgUrl;
        else delete p.epgUrl;
      }
      const action = patch.enabled !== undefined && patch.enabled !== before.enabled ? (patch.enabled ? 'playlist.enabled' : 'playlist.disabled') : 'playlist.updated';
      this.audit.record({ user, action, targetType: 'playlist', targetId: id, targetName: p.name, playlistId: id, before, after: patch });
      return p;
    });
  }

  /** Sets the short link if the playlist still has this URL and no short link yet; false otherwise. */
  setShortUrl(user: string, id: string, forUrl: string, shortUrl: string): boolean {
    return this.mutate((s) => {
      const p = s.manifest.playlists.find((x) => x.id === id);
      if (!p || p.url !== forUrl || p.shortUrl) return false;
      p.shortUrl = shortUrl;
      this.audit.record({ user, action: 'playlist.short_link', targetType: 'playlist', targetId: id, targetName: p.name, playlistId: id, message: `Short link ${shortUrl}`, after: { shortUrl } });
      return true;
    });
  }

  /**
   * merge: append, skipping duplicates. replace: drop every current entry first.
   * replace-groups: drop only the current entries whose category is in `scope` ('' = no category),
   * so the rest of the playlist stays untouched.
   * Entries are matched by name and tag (tvg-id) together: the same name, tag and URL is a duplicate (skipped);
   * anything not matching by both name and tag is added as new.
   * updateUrls: an entry with the same name and tag as a current one but another stream URL
   * updates that entry's URL in place (uid, position, category and manual edits are kept) instead of being skipped.
   * sourceTag: sourceTag() of the link or directory the entries come from. Added and updated entries are marked
   * with it (guraltv-src), and so are unmarked current entries the source gives unchanged, so the playlist bot
   * updates every channel only from its own source. `entries` are only what the admin picked, so a current entry
   * of another source ('other-source' match) is updated, and taken over by this source, only when picked.
   * The source category of an entry (guraltv-src-group, set by the import route for a link) is written along with
   * the mark, and refreshed on entries of this source the import gives unchanged.
   */
  importEntries(
    user: string,
    playlistId: string,
    entries: M3uEntry[],
    mode: 'merge' | 'replace' | 'replace-groups',
    scope: string[] = [],
    opts: { updateUrls?: boolean; sourceTag?: string } = {},
  ) {
    const tag = opts.sourceTag;
    // The source category (guraltv-src-group) travels with the source mark: it is the incoming row's, or none.
    const withTag = (attrs: Record<string, string>, from: Record<string, string>) => {
      if (!tag) return attrs;
      const next: Record<string, string> = { ...attrs, [SOURCE_ATTR]: tag };
      delete next[SOURCE_GROUP_ATTR];
      const group = from[SOURCE_GROUP_ATTR]?.trim();
      if (group) next[SOURCE_GROUP_ATTR] = group;
      return next;
    };
    const p = this.playlistMeta(playlistId);
    const pType = playlistType(p);
    return this.mutate((s) => {
      const doc = (s.docs[p.id] ??= { header: '#EXTM3U', preamble: [], trailer: [], entries: [] });
      const before = doc.entries.length;
      if (mode === 'replace') doc.entries = [];
      if (mode === 'replace-groups') {
        const drop = new Set(scope.map((g) => g.trim().toLowerCase()));
        doc.entries = doc.entries.filter((e) => !drop.has((entryGroup(e) ?? '').toLowerCase()));
      }
      const removed = before - doc.entries.length;
      let added = 0;
      let updated = 0;
      let skipped = 0;
      let tagged = 0;
      // Entries added or updated by this import: a repeated row in the file must not overwrite them again.
      const touched = new Set<string>();
      for (const e of entries) {
        const entry: CatalogEntry = { ...(touch(e) as M3uEntry), uid: 'n' + randomUUID().replace(/-/g, '').slice(0, 15) };
        entry.attributes = withTag(entry.attributes, e.attributes);
        const dup = this.importMatch(doc, entry, tag);
        if (dup) {
          if (opts.updateUrls && dup.match !== 'url' && !touched.has(dup.entry.uid)) {
            const i = doc.entries.indexOf(dup.entry);
            const cur = dup.entry;
            const next: CatalogEntry = { ...(touch(cur) as CatalogEntry), attributes: withTag(cur.attributes, e.attributes), url: entry.url.trim(), urlSuffix: entry.urlSuffix, directives: withStreamHeaders(cur.directives, entry.directives) };
            doc.entries[i] = next;
            touched.add(cur.uid);
            updated++;
            const kind = classify(cur, pType);
            this.audit.record({
              user,
              action: `${kindPrefix(kind)}.url_changed`,
              targetType: kind === 'RADIO' ? 'radio' : 'channel',
              targetId: cur.uid,
              targetName: cur.name,
              playlistId: p.id,
              message: 'Stream URL updated from the import source',
              before: { url: cur.url, ...headerDiff(cur.directives, next.directives).before },
              after: { url: next.url, ...headerDiff(cur.directives, next.directives).after },
            });
            continue;
          }
          const own = !entrySourceTag(dup.entry) || entrySourceTag(dup.entry) === tag;
          const marks = withTag(dup.entry.attributes, e.attributes);
          const remark = marks[SOURCE_ATTR] !== dup.entry.attributes[SOURCE_ATTR] || marks[SOURCE_GROUP_ATTR] !== dup.entry.attributes[SOURCE_GROUP_ATTR];
          if (dup.match === 'url' && tag && own && remark && !touched.has(dup.entry.uid)) {
            // The same channel and stream as the source gives: from now on it belongs to this source and to the
            // source category it is in (re-importing a link also marks the category of channels marked before).
            doc.entries[doc.entries.indexOf(dup.entry)] = { ...(touch(dup.entry) as CatalogEntry), attributes: marks };
            touched.add(dup.entry.uid);
            tagged++;
          }
          skipped++;
          continue;
        }
        doc.entries.push(entry);
        touched.add(entry.uid);
        added++;
      }
      this.audit.record({ user, action: mode === 'replace' ? 'playlist.replaced' : mode === 'replace-groups' ? 'playlist.replaced-groups' : 'playlist.imported', targetType: 'playlist', targetId: p.id, targetName: p.name, playlistId: p.id, after: { added, updated, skipped, removed, ...(tagged ? { tagged } : {}), ...(mode === 'replace-groups' ? { categories: scope } : {}) } });
      return { added, updated, skipped, removed, tagged };
    });
  }

  exportText(id: string, source: 'draft' | 'published'): string {
    const s = this.state();
    this.playlistMeta(id);
    if (source === 'published') {
      const t = s.baseTexts[id];
      if (t == null) throw notFound('This playlist has not been published yet');
      return t;
    }
    return this.buildOutput(s).files.find((f) => f.playlistId === id)!.text;
  }

  findDuplicates(playlistId: string, e: M3uEntry) {
    const s = this.state();
    const p = this.playlistMeta(playlistId);
    const doc = s.docs[p.id];
    return doc ? this.findDuplicate(doc, e, playlistType(p)) : null;
  }

  /**
   * For the import preview: the name + tag match of an entry (see importMatch) and, for an entry that is new
   * by that rule, a current channel it still collides with (the same app identity or the same stream URL).
   */
  findImportMatch(playlistId: string, e: M3uEntry, sourceTag?: string) {
    const p = this.playlistMeta(playlistId);
    const doc = this.state().docs[p.id];
    if (!doc) return { match: null, conflict: null };
    const match = this.importMatch(doc, e, sourceTag);
    if (match) return { match, conflict: null };
    // The identity collision is checked first: publishing rejects it, while a shared URL is only a warning.
    const pType = playlistType(p);
    const key = stableKey(e, classify(e, pType));
    const byKey = doc.entries.find((x) => stableKey(x, classify(x, pType)) === key);
    if (byKey) return { match, conflict: { entry: byKey, match: 'identity' as const } };
    return { match, conflict: this.findDuplicate(doc, e, pType) };
  }
}

/** `#EXTVLCOPT:http-…` lines (User-Agent, Referer, Origin, …): the HTTP headers a stream is requested with. */
const isHeaderOpt = (d: string) => /^#EXTVLCOPT:\s*http-[^=]*=/i.test(d);

/**
 * Directives of an entry whose stream URL is updated from an import: when the source gives HTTP headers for
 * the new stream, they replace the current ones (kept in place of the first one); otherwise the current ones stay.
 */
function withStreamHeaders(current: string[], incoming: string[]): string[] {
  const headers = incoming.filter(isHeaderOpt);
  if (!headers.length) return current;
  const at = current.findIndex(isHeaderOpt);
  const rest = current.filter((d) => !isHeaderOpt(d));
  const pos = at < 0 ? rest.length : current.slice(0, at).filter((d) => !isHeaderOpt(d)).length;
  return [...rest.slice(0, pos), ...headers, ...rest.slice(pos)];
}

function headerDiff(before: string[], after: string[]) {
  const b = before.filter(isHeaderOpt);
  const a = after.filter(isHeaderOpt);
  return b.join('\n') === a.join('\n') ? { before: {}, after: {} } : { before: { headers: b }, after: { headers: a } };
}

function kindPrefix(kind: ContentType) {
  return kind === 'RADIO' ? 'radio' : 'channel';
}

function orderedAttributesKeepingExisting(original: Record<string, string>, next: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const k of Object.keys(original)) if (k in next) out[k] = next[k];
  for (const [k, v] of Object.entries(next)) if (!(k in out)) out[k] = v;
  return out;
}

const DIFF_FIELDS = ['name', 'url', 'group', 'logo', 'tvgId', 'tvgName', 'language', 'country', 'description', 'userAgent', 'referrer', 'disabled', 'extraAttributes'] as const;

export function diffViews(a: EntryView, b: EntryView): string[] {
  return DIFF_FIELDS.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

function pick(v: EntryView, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, (v as unknown as Record<string, unknown>)[k]]));
}
