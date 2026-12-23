export type ContentType = 'TV' | 'RADIO';
export type PlaylistType = 'TV' | 'RADIO' | 'MIXED';
export interface DuplicateInfo {
  group: string;
  count: number;
  others: { uid: string; name: string; playlistId: string; playlistName: string; disabled: boolean; url: string; sameUrl: boolean }[];
}

export type StreamStatus = 'online' | 'offline' | 'timeout' | 'error' | 'unknown' | 'checking';

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MonitoringInfo {
  status: StreamStatus;
  httpCode: number | null;
  responseTimeMs: number | null;
  checkedAt: string | null;
  lastOnlineAt: string | null;
  error: string | null;
  /** Who made the latest check: this admin or the daily check of the bot. */
  checkedBy: 'admin' | 'bot' | null;
}

export interface Entry {
  uid: string;
  playlistId: string;
  playlistName: string;
  playlistType: PlaylistType;
  position: number;
  type: ContentType;
  name: string;
  url: string;
  tvgId: string | null;
  tvgName: string | null;
  logo: string | null;
  group: string | null;
  language: string | null;
  country: string | null;
  description: string | null;
  userAgent: string | null;
  referrer: string | null;
  extraAttributes: Record<string, string>;
  disabled: boolean;
  /** Disabled by the stream-check bot (attribute guraltv-auto-off), not by hand; the bot re-enables it when it works. */
  autoDisabled: boolean;
  /** Date the bot disabled it, if known. */
  autoDisabledAt: string | null;
  stableKey: string;
  change: 'unchanged' | 'added' | 'modified';
  monitoring: MonitoringInfo;
  /** Only in /monitoring/results with the duplicates filter: the other copies of this channel. */
  duplicates?: DuplicateInfo;
}

export interface EntryDetails extends Entry {
  attributes: Record<string, string>;
  directives: string[];
  monitoringDetails: (MonitoringInfo & { method: string | null; finalUrl: string | null; contentType: string | null; consecutiveFailures: number }) | null;
}

export interface EntryInput {
  name: string;
  url: string;
  group: string;
  tvgId?: string | null;
  tvgName?: string | null;
  logo?: string | null;
  language?: string | null;
  country?: string | null;
  description?: string | null;
  userAgent?: string | null;
  referrer?: string | null;
  extraAttributes?: Record<string, string>;
  playlistId?: string;
  disabled?: boolean;
}

export interface Category {
  id: string;
  name: string;
  type: ContentType;
  order: number;
  count: number;
  enabledCount: number;
  /** Entries the stream-check bot disabled. */
  autoDisabledCount: number;
  playlists: string[];
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
  files?: { filename: string; status: string; additions: number; deletions: number }[];
}

export interface PlaylistOverview {
  id: string;
  name: string;
  description: string | null;
  type: PlaylistType;
  url: string;
  /** Short link to `url` (manifest.json `shortUrl`), null until created. */
  shortUrl: string | null;
  path: string;
  epgUrl: string | null;
  enabled: boolean;
  publishedEnabled: boolean | null;
  version: number;
  nextVersion: number;
  sha256: string | null;
  entries: number;
  tv: number;
  radio: number;
  disabledEntries: number;
  pending: boolean;
  isNew: boolean;
  /** Link the playlist was last imported from (admin-only, not published). */
  source: {
    /** 'url' (default) = an M3U link; 'radio-browser' = the Radio Browser directory. */
    kind?: 'url' | 'radio-browser';
    url: string;
    radioBrowser?: RadioBrowserOptions;
    lastImportAt: string;
    user: string;
    /** Source categories picked at the last import ('' = no category); absent = all. */
    groups?: string[];
    /** Every category the source had at the last import. */
    knownGroups?: string[];
  } | null;
  lastModified: CommitInfo | null;
  lastPublication: { at: string; commitSha?: string; commitUrl?: string; user: string } | null;
}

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

export interface Pending {
  changed: boolean;
  count: number;
  files: string[];
}

export interface GithubStatus {
  configured: boolean;
  repoUrl: string;
  branch: string;
  loaded: boolean;
  loadError?: string | null;
  baseSha?: string;
  baseDate?: string;
  loadedAt?: string;
  remote: CommitInfo | null;
  remoteError: string | null;
  behind?: boolean | null;
  schemaVersion?: number;
  catalogVersion?: number;
  nextCatalogVersion?: number;
  updatedAt?: string;
  playlists?: { id: string; name: string; version: number; sha256: string; enabled: boolean }[];
  pending?: Pending;
  lastPublication?: Publication | null;
}

export interface ValidationIssue {
  level: 'error' | 'warning';
  playlistId?: string;
  message: string;
  /** Number of entries a grouped warning stands for (1 when absent). */
  count?: number;
  /** Entries of a grouped warning (may be shorter than `count`). */
  items?: string[];
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface EntrySummary {
  uid: string;
  name: string;
  url: string;
  group: string | null;
  logo: string | null;
  type: ContentType;
  stableKey: string;
  disabled: boolean;
}

export interface PlaylistDiff {
  id: string;
  name: string;
  path: string;
  isNew: boolean;
  contentChanged: boolean;
  versionBefore: number | null;
  versionAfter: number;
  shaBefore: string | null;
  shaAfter: string;
  metaChanges: { field: string; before: unknown; after: unknown }[];
  added: EntrySummary[];
  removed: EntrySummary[];
  modified: { uid: string; name: string; type: ContentType; changes: { field: string; before: unknown; after: unknown }[]; stableKeyChanged: boolean }[];
  reordered: boolean;
  changedUrls: number;
  changedCategories: number;
  changedLogos: number;
}

export interface Preview {
  baseSha: string;
  changed: boolean;
  catalogVersionBefore: number;
  catalogVersionAfter: number;
  playlists: PlaylistDiff[];
  /** Published playlists deleted in the working copy: removed from manifest.json and the repository. */
  deletedPlaylists: { id: string; name: string; path: string; entries: number; version: number | null }[];
  validation: ValidationResult;
  files: { path: string; before: string | null; after: string; deleted?: boolean }[];
}

export interface AuditRecord {
  id: string;
  at: string;
  user: string;
  action: string;
  targetType: string;
  targetId?: string;
  targetName?: string;
  playlistId?: string;
  before?: unknown;
  after?: unknown;
  status: 'pending' | 'published' | 'discarded' | 'failed' | 'info';
  commitSha?: string;
  commitUrl?: string;
  message?: string;
}

export interface Job {
  id: string;
  kind: string;
  status: 'running' | 'done' | 'cancelled';
  total: number;
  done: number;
  counts: Partial<Record<StreamStatus, number>>;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string;
}

export interface StreamStats {
  total: number;
  online: number;
  offline: number;
  timeout: number;
  error: number;
  unknown: number;
  checking: number;
  attention: number;
}

export interface MonitoringSettings {
  enabled: boolean;
  intervalMinutes: number;
  concurrency: number;
  timeoutMs: number;
  retries: number;
  perHostDelayMs: number;
}

export interface DashboardStats {
  counts: {
    tv: number;
    tvEnabled: number;
    radio: number;
    radioEnabled: number;
    playlists: number;
    playlistsEnabled: number;
    categories: number;
    categoriesTv: number;
    categoriesRadio: number;
  };
  streams: StreamStats;
  lastPublication: Publication | null;
  catalog: { version: number; updatedAt: string; baseSha: string; baseDate: string };
  sync: { remoteSha: string | null; remoteDate: string | null; remoteMessage: string | null; behind: boolean | null; pending: Pending };
  playlists: { id: string; name: string; type: PlaylistType; enabled: boolean; entries: number; version: number }[];
  recentChanges: AuditRecord[];
  recentlyAdded: AuditRecord[];
  job: Job | null;
  repoUrl: string;
}

export interface Notification {
  id: string;
  at: string;
  level: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
  link?: string;
  read: boolean;
}

export interface RadioBrowserOptions {
  preset: 'ua' | 'en';
  limit: number;
  /** English preset only; empty = any country. */
  countries?: string[];
}

export interface ImportPreviewEntry {
  index: number;
  name: string;
  url: string;
  group: string | null;
  /** The source's own category, before it was mapped to one of the catalog categories ('' = none). */
  sourceGroup: string;
  logo: string | null;
  tvgId: string | null;
  type: ContentType;
  disabled: boolean;
  /** User-Agent / Referer / Kodi `|…` suffix the source gives for the stream. */
  userAgent: string | null;
  referrer: string | null;
  urlSuffix: string | null;
  valid: boolean;
  issues: string[];
  duplicateInFile: number | null;
  /** Matched by name + tag (tvg-id). match 'url' = name, tag and URL are the same (duplicate); 'identity' = another URL (url = the current one);
   *  'other-source' = another URL, and the current entry was imported from another source link (updated only when picked). */
  duplicateOf: { uid: string; name: string; reason: string; match: 'url' | 'identity' | 'other-source'; url: string } | null;
  /** New by name + tag, but a current channel has the same app identity ('identity', publishing rejects it) or stream URL ('url'). */
  conflict: { uid: string; name: string; match: 'url' | 'identity'; url: string } | null;
  /** A new row with the same app identity as this earlier new row of the file (publishing rejects both together). */
  identityInFile: number | null;
  /** A new row turned down before for this playlist and source (deleted or unticked): not pre-selected. */
  rejected: 'removed' | 'unselected' | null;
}

export interface ImportPreview {
  playlist: { id: string; name: string; type: PlaylistType };
  hasHeader: boolean;
  entries: ImportPreviewEntry[];
  parseErrors: { line: number; message: string; text: string }[];
  summary: { total: number; valid: number; duplicates: number; urlChanges: number; errors: number; currentEntries: number };
  /** Current entries of the target playlist per category ('' = no category). */
  currentCategories: Record<string, number>;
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
