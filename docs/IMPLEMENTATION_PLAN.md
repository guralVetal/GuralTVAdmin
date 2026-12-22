# GuralTV Admin — repository analysis & implementation plan

## 1. Findings: `guralVetal/iptv-playlists` (catalog, source of truth)

| Item | Actual implementation |
|---|---|
| Layout | `manifest.json`, `playlists/{tv,radio,additional}.m3u`, `tools/update_manifest.py`, `.github/workflows/validate.yml` |
| Manifest | `schemaVersion: 1`, `version` (int), `updatedAt` (ISO-8601, seconds, `Z`), optional `epgUrl`, `playlists[]` with `id, name, description, type (TV/RADIO/MIXED), url, version, enabled, sha256`, optional `epgUrl` |
| Formatting | `json.dumps(ensure_ascii=False, indent=2) + "\n"`; files are UTF-8, LF, trailing newline |
| Playlist URL rule | must start with `https://raw.githubusercontent.com/guralVetal/iptv-playlists/main/` (the file path is derived from it) |
| Validation (`update_manifest.py`) | UTF-8; first non-empty line starts with `#EXTM3U` (BOM tolerated); every non-`#` line has scheme `http/https/rtsp/rtmp`; at least one stream |
| Versioning | per playlist: if `sha256` differs → `sha256` = new hash, `version += 1`; if anything changed → manifest `version += 1`, `updatedAt` = now. CI runs `--check` and fails when the manifest is stale |
| M3U style | `#EXTINF:-1 tvg-id=".." tvg-name=".." tvg-logo=".." group-title=".." tvg-language=".." tvg-country="..",Name` + URL line. Radio entries carry `radio="true"` and usually no `tvg-id` |

## 2. Findings: `guralVetal/GuralTV` (Android app, must stay compatible)

* Manifest URL: `BuildConfig.CATALOG_MANIFEST_URL` = `https://raw.githubusercontent.com/guralVetal/iptv-playlists/main/manifest.json` (user override possible).
* `ManifestParser`: rejects `schemaVersion > 1`; per entry: non-empty unique id, HTTPS URL, `version >= 0`, `sha256` 64-hex or empty. Unknown keys ignored.
* `VersionCheck.needsUpdate`: re-download when local `version` != remote `version` (either direction) or `sha256` differs.
* `CatalogSyncEngine`: downloads to temp, verifies SHA-256, parses, atomically replaces; playlists that are no longer listed **or** `enabled: false` are removed from the device.
* `M3uParser`: tolerant; attributes lower-cased; supports `#EXTGRP`, `#EXTIMG`, `#EXTVLCOPT:http-user-agent/http-referrer`, Kodi `url|User-Agent=..`; stream schemes `http/https/rtsp/rtmp/rtmps`; lines starting with `#` that are not known directives are ignored.
* `ContentClassifier`: declared TV/RADIO playlist forces the type; MIXED → `radio="true"`, `tvg-type/type/media-type`, then a heuristic score.
* `StableKey` (favorites/history key): `tv|radio:id:<tvg-id lower>` → `:name:<NFKC lower alnum of tvg-name or name>` → `:url:<url>`. **Renaming a channel without tvg-id changes its key** → favorites are lost. tvg-id must be preserved.
* Groups are shown sorted alphabetically; channels by file order (`sortOrder`).

## 3. Compatibility decisions

1. Never change `schemaVersion`; write manifest with exactly the Python formatting.
2. Unchanged playlists are emitted byte-for-byte from their original text (no version bump). Changed ones are regenerated; untouched entries keep their original raw lines.
3. Version/sha rules are a port of `update_manifest.py`; the publish pipeline runs the same validation (`--check` would pass on the resulting commit).
4. Channel "disabled" state is stored **in the M3U file itself** as comment lines `#GURALTV-DISABLED <line>`. Android and the Python validator ignore `#` lines, so the repository stays the only source of truth for the catalog.
5. Playlist enable/disable maps to `playlists[].enabled` (Android removes disabled playlists). A deleted playlist leaves the manifest and its file is removed in the same commit; its id goes to `retiredPlaylistIds` in the manifest, so ids are never reused.
6. Classification (TV vs radio pages) uses a port of `ContentClassifier`; the Android `StableKey` is shown and changes to it are flagged in preview.
7. Admin-only metadata (category order/type for empty categories, monitoring results, settings, audit log, unpublished draft) lives in `DATA_DIR` as JSON files — operational state, not catalog content.

## 4. Architecture

```
backend/src
  config/        env parsing (zod)
  lib/           m3u parser/generator, classifier, stable key, manifest, sha, versioning, ssrf, json store
  modules/
    auth/        scrypt hash, sessions (HttpOnly cookie), CSRF token, login rate limit
    github/      Octokit client: read tree/files at a ref, atomic commit via Git Data API, history
    catalog/     draft working state (base snapshot + edited playlists), rebase on remote changes
    channels/    TV + radio CRUD (same service, filtered by classified type)
    categories/  group-title registry, rename/move/delete with reassignment
    playlists/   manifest playlist meta, import (parse → preview → merge/replace), export
    monitoring/  stream checker, job queue (concurrency, per-host spacing), scheduler
    publishing/  validate, preview diff, publish, conflict detection
    history/     audit log + GitHub commit history
    dashboard/   stats
frontend/src     React 18 + Vite + AntD 5 + Router + TanStack Query + RHF + Zod
docker/          nginx configs; docker-compose.yml (proxy, frontend, backend)
```

## 5. Phases

1. Foundation: workspace, backend skeleton, auth, frontend layout/theme.
2. Catalog: M3U parser/generator (round-trip byte-identical on the real files), draft store, CRUD, categories, import/export.
3. GitHub: load at ref, preview/diff, validation, versioning, single-commit publish, conflict detection + rebase.
4. Monitoring: SSRF-safe checker, background jobs, scheduler, UI.
5. History, notifications, global search.
6. Docker, nginx, CI, tests, README.
