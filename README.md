# GuralTV Admin

Web admin panel for the GuralTV IPTV catalog. It edits the playlists in
[`guralVetal/iptv-playlists`](https://github.com/guralVetal/iptv-playlists), checks stream availability and
publishes changes back to GitHub as one validated commit. The
[GuralTV Android app](https://github.com/guralVetal/GuralTV) picks them up through its existing sync.

**GitHub stays the single source of truth.** The admin keeps only a *working copy* (unpublished edits, based
on a specific commit) plus operational data: monitoring results, settings, audit log. Nothing reaches users
until an administrator previews and confirms a publication.

Repository analysis and design decisions: [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).

## Features

| Area | What it does |
|---|---|
| Dashboard | Counts from the real catalog, stream health, sync state, recent changes, quick actions |
| TV channels / Radio stations | CRUD, details, test stream, duplicate, enable/disable, copy to another playlist, reorder, bulk actions. Entries go on the TV or radio page using a port of the app's `ContentClassifier` |
| Categories | `group-title` values: create, rename (rewrites every entry), change type (empty only), reorder, assign/move channels, delete with reassignment |
| Playlists | Read from `manifest.json`: overview, enable/disable, create, edit metadata, import M3U from a file, a link or the Radio Browser directory (download → pick categories → review → merge, replace selected categories or replace everything; the link and chosen categories are remembered for one-click *Update from link*), export, validate |
| Watch / listen | Play TV channels (with sound) and radio stations in the browser: directly, or through the server when direct playback is impossible |
| Stream monitoring | Background checks with a worker pool, per-host spacing, retries, timeouts, a schedule, SSRF protection; bulk enable / disable of selected entries; a *Duplicates* filter (same stream URL or same tvg-id / name, in one playlist or across the catalog) that groups copies and can select the extra ones |
| Publishing & versions | Validate, preview (entry diff + file diff), publish as one Git commit, conflict detection and reconciliation, discard |
| Change history | Git commits (with files) and the admin audit log, with filters |
| Security | One admin account (scrypt hash), server-side sessions in an HttpOnly SameSite=Strict cookie, CSRF token, login rate limit, token only on the backend |

## Compatibility with the Android app

- `manifest.json` keeps `schemaVersion: 1` and is written byte-for-byte like `json.dumps(indent=2, ensure_ascii=False)`.
- Versioning is a port of `tools/update_manifest.py`. When a playlist's content changes, its `sha256` is recomputed and its `version` goes up by 1. When anything changes, the catalog `version` goes up and `updatedAt` is set. Unchanged playlists are written back byte-for-byte, so their versions stay the same. The integration tests run the real `update_manifest.py --check` on every published result.
- Entries you don't edit keep their original lines. Unknown attributes, `#EXTVLCOPT`, `#EXTGRP` and Kodi `|headers` are kept as they are.
- A **disabled channel** stays in the M3U file as `#GURALTV-DISABLED …` comment lines. The app and the CI ignore `#` lines, so the state lives in the repository, not in the admin.
- A channel **disabled by the stream-check bot** ([english_telegram_bot](https://github.com/guralVetal/english_telegram_bot), `stream_checker.py`, daily at 08:05) also carries `guraltv-auto-off="<date>"`. Channels disabled by hand (without the attribute) are handled the same way: the bot updates their links, checks them and enables any channel whose stream works, so the attribute only tells who disabled it. To remove a channel for good, delete it. The admin shows them as **off by bot** (Stream Monitoring: *State* column, filter and *Off by bot* card; channel lists: tag and *State* filter; Categories: *Disabled* column split into *by bot* / *by hand*). Enabling or disabling a channel by hand removes the attribute.
- The bot publishes **when and with what result it checked every stream** to `stream-status.json` in the separate `status` branch (one commit, overwritten every time; streams are identified by a hash of the URL). The admin reads it at startup and every 5 minutes, and shows the newer of the bot's check and its own, with who made it. At startup and after new bot results it also loads the latest catalog, unless there are unpublished changes. Checks made in the admin stay in that installation (`monitoring.json`).
- The app keys favorites by its `StableKey`: `tvg-id`, otherwise the normalised name. The admin shows this key, keeps `tvg-id` when you edit, suggests a `tvg-id` for new channels, and warns before a change that would make users lose favorites.
- Disabling a playlist sets `enabled: false`; the app then removes it from devices, and the playlist can be enabled again. **Deleting** a playlist (Playlists page menu, or *Delete* on its page; you type its id to confirm) removes it with its entries and import source from the working copy. A playlist that was never published simply disappears. A published one leaves `manifest.json` at the next publication and its file is deleted in the same commit; the app removes it from devices just as for a disabled one. Its id is added to `retiredPlaylistIds` in `manifest.json` (ignored by the app, the bot and `update_manifest.py`), so ids are never reused.
- Each playlist gets a **short link** (`https://is.gd/gtv_<id>`) for typing on TVs and other IPTV players, shown with a copy button and a QR code on the Playlists page. It redirects to the branch URL, so it always serves the latest version and is created only once. It is stored as an optional `shortUrl` field in `manifest.json` (the app ignores unknown keys). It is created with a new playlist or at the next publication, and *Create short links* adds any that are missing. If is.gd is unavailable, publishing goes ahead anyway and the link is retried next time. Set `SHORTLINK_PROVIDER=none` to turn this off.
- raw.githubusercontent.com caches files for a few minutes. Right after a publication, an app may briefly see a new manifest with an old file. It rejects the checksum mismatch, keeps its current copy and retries later. This is existing app behaviour.

## Architecture

```
backend/   Node 20 + Express 5 + TypeScript + Octokit + Zod
  src/lib/              M3U parser/generator, classifier/StableKey ports, manifest + versioning, SSRF guard, JSON store
  src/modules/auth      password hashing, sessions, rate limiting
  src/modules/github    Git Data API client (tree + commit + fast-forward ref, never force)
  src/modules/catalog   working copy based on a commit, 3-way rebase on remote changes
  src/modules/…         channels, categories, playlists, monitoring, publishing, history, settings, dashboard
frontend/  React 18 + Vite + Ant Design 5 + React Router + TanStack Query + Axios + React Hook Form + Zod + Lucide
docker/    nginx configs (SPA server and reverse proxy)
```

Operational data is kept as small JSON files in `DATA_DIR`, written atomically: `catalog.json` (working copy),
`audit.json`, `monitoring.json`, `publications.json`, `settings.json`, `notifications.json`, `bot-status.json`.
In Docker this directory is the `admin-data` volume.

Admin data that every installation must share is kept in the catalog repository itself and published with the
catalog (one commit, no new catalog version when only this data changed):
`admin/categories.json` (category order and empty categories), `admin/import-rejected.json` (channels turned down at
imports, see [Rejected channels](#rejected-channels)) and `admin/playlist-sources.json` (links and
Radio Browser settings playlists were imported from). On refresh, local unpublished changes to them are merged with
the remote ones. Older installations kept these in `DATA_DIR/categories.json` and `playlist-sources.json`: they are
folded into the working copy on the first start (renamed to `*.migrated`) and reach the repository with the next
publication. The catalog repository is public, so these files are public too.

### Publishing flow

1. Edits change the working copy, which is based on commit `baseSha`.
2. *Preview* builds the M3U files and `manifest.json`, applies the version rules and shows the entry and file diffs.
3. *Validate* runs the CI rules (header, URL schemes, at least one stream, URL prefix), the Android manifest rules (HTTPS, unique ids, sha format), duplicate-identity checks, and warnings (no category, plain HTTP, identity changes).
4. *Publish* (requires confirmation) checks that the branch head still equals `baseSha`. It then creates one commit with every changed file and the manifest and fast-forwards the branch (`force: false`).
5. If someone else pushed in the meantime, nothing is written and the response is `409 STALE_BASE`. *Refresh & reconcile* loads the new head and re-applies your edits:
   - a file changed only on GitHub is taken from GitHub;
   - a file changed only locally keeps your version;
   - a file changed on both sides is merged entry by entry, and any conflicts are listed.
6. If publishing fails, the working copy is kept so you can retry.

## Local development

Requirements: Node.js 20.12+, npm 10+; Python 3 only for the integration tests.

```bash
npm ci
cp .env.example backend/.env                          # local config lives in backend/.env
npm run -s hash-password -- 'a long admin password'  # prints one scrypt$… line
# edit backend/.env: ADMIN_PASSWORD_HASH=<that line>, GITHUB_TOKEN=<token> (needed only to publish)
npm run dev                                           # backend + frontend together; Ctrl+C stops both
```

`npm run dev` starts both processes in one terminal (Linux, macOS and Windows, via `concurrently`). You can also run them separately in two
terminals: `npm run dev:backend` (API on :4100, reads `backend/.env`) and `npm run dev:frontend`
(UI on http://localhost:5180, proxies `/api` to :4100).

Where the files are:

| File | Used by | Contents |
|---|---|---|
| `backend/.env` | local run (`npm run dev:backend`) | all settings, including `ADMIN_PASSWORD_HASH` and `GITHUB_TOKEN` |
| `.env` (project root, next to `docker-compose.yml`) | Docker Compose only | settings **without** secrets: leave `ADMIN_PASSWORD_HASH` and `GITHUB_TOKEN` empty |
| `secrets/admin_password_hash`, `secrets/github_token` | Docker Compose only | the secrets, one value per file |

Notes:
- `backend/.env` is loaded only when it exists; variables already set in the environment take precedence. Point `ENV_FILE` at another file if needed.
- Without `-s`, npm prints its own banner lines around the hash. Copy only the `scrypt$…` line.
- Locally, data is stored in `backend/data/`.
- Use `localhost`, not `127.0.0.1` or a LAN IP. With `COOKIE_SECURE=true`, browsers accept the session cookie over plain HTTP only on `localhost`; otherwise set `COOKIE_SECURE=false` in `backend/.env`.
- Port 4100 busy (another project)? Set another `PORT` in `backend/.env`: the Vite dev proxy reads the port from that file, nothing else to change. `VITE_API_PROXY=http://host:port` overrides it. The UI port (5180) is set in `frontend/vite.config.ts` with `strictPort`, so Vite stops with an error instead of moving to another port.

Without `GITHUB_TOKEN` the catalog is read anonymously (GitHub allows 60 requests/hour). You can edit,
validate and preview, but not publish.

### GitHub token

Create a **fine-grained personal access token** with:
- *Repository access*: only `guralVetal/iptv-playlists`;
- *Permissions*: **Contents: Read and write** (Metadata: read is added automatically).

The token is used only by the backend. It is never sent to the browser, stored in localStorage or written to the logs.

### Tests

```bash
npm test            # backend (unit + integration) and frontend unit tests
npm run typecheck
```

- **Backend unit tests:** M3U parsing; byte-for-byte round trip on the real playlists; generator; manifest serialisation; versioning; SHA-256; classifier and StableKey ports; SSRF ranges; configuration.
- **Backend integration tests** (in-memory fake GitHub plus a local HTTP server):
  - authentication, CSRF and rate limiting;
  - catalog loading, CRUD, duplicates and categories;
  - import, merge and replace;
  - single-commit publication checked by `update_manifest.py --check`;
  - conflict detection and rebase;
  - failed publication with retry, and discard;
  - the stream checker (HEAD → ranged GET fallback, redirects, timeouts, HTML pages, no full downloads) and background jobs.
- **Frontend unit tests:** validation schema and the diff algorithm.

## Deployment (Docker Compose, Linux VPS)

```bash
git clone <this repo> guraltv-admin && cd guraltv-admin
cp .env.example .env                          # root .env; leave ADMIN_PASSWORD_HASH and GITHUB_TOKEN empty here
mkdir -p secrets && chmod 700 secrets
docker compose build
 docker run --rm guraltv-admin-backend node dist/scripts/hashPassword.js 'a long admin password' > secrets/admin_password_hash
 printf '%s' 'github_pat_…' > secrets/github_token
chmod 600 secrets/*
docker compose up -d --build
docker compose ps                             # backend, frontend, proxy should be healthy
```

The hash is generated with the backend image, so the server does not need Node.js. On a machine with Node.js,
`npm run -s hash-password -- '…'` gives the same result. The two commands that contain secrets start with a space,
so bash does not save them in its history (this needs `HISTCONTROL=ignorespace` or `ignoreboth`, the Ubuntu default).

Compose needs the root `.env` even for `docker compose build`; `up` also needs both files in `secrets/`. Secrets
are not put in `.env` because Compose would treat the `$` characters in the password hash as variables.

If `docker compose` reports `failed to connect to the docker API at unix:///…/.docker/desktop/docker.sock`,
the active context points to Docker Desktop, which is not running. Start it, or use the system daemon with
`docker context use default`.

Services:
- `proxy` (nginx): the only published port, `${HTTP_BIND}:${HTTP_PORT}` (default `127.0.0.1:8080`). It routes `/api` to the backend and everything else to the frontend. It adds security headers and CSP and rate-limits `/api/auth/login`.
- `frontend` (nginx): serves the static build.
- `backend` (Node): the API. It stores its data in the `admin-data` volume and gets its secrets from Docker secrets.

All services have health checks, `restart: unless-stopped` and rotated JSON logs (`docker compose logs -f backend`).
Backend logs are structured JSON with secrets redacted.

**TLS:** put the stack behind HTTPS, for example Caddy, Traefik or a host nginx with Let's Encrypt, proxying to
`127.0.0.1:8080`. Session cookies are `Secure` in production, so plain HTTP only works on `localhost`, or if you
set `COOKIE_SECURE=false` on a trusted network.

### Security checklist for an internet-facing server

The admin can publish to your catalog repository and relay video through your server, so treat it as a
privileged service:

- **Keep the port private.** Leave `HTTP_BIND=127.0.0.1` and expose the admin only through the TLS reverse proxy.
  Never publish port 8080 (or the backend's 4000) directly to the internet.
- **Use HTTPS and keep `COOKIE_SECURE=true`.** Without TLS the session cookie and the password travel in clear text.
- **Use a long, unique admin password** (a passphrase of 4+ random words or 16+ characters). Login is rate-limited,
  but that does not replace a strong password.
- **Limit the GitHub token.** Use a fine-grained PAT scoped to the catalog repository only, with *Contents: Read and
  write* and nothing else, and set an expiry date. Revoke it at once if the server may be compromised.
- **Protect `secrets/`.** Keep it `chmod 700`, the files in it `chmod 600`, and never commit them or copy them into
  backups that others can read.
- **Mind the stream relay.** With `PLAYER_PROXY=true` the server downloads streams while someone watches
  (HD TV ~3–6 Mbit/s each). Lower `PLAYER_PROXY_MAX_STREAMS` on a small VPS or a metered plan, or set
  `PLAYER_PROXY=false`. The relay works only for a logged-in admin and only for catalog entries.
- **Keep `MONITOR_ALLOW_PRIVATE_NETWORKS=false`.** Turning it on lets stream checks reach your server's internal
  network.
- **Optionally restrict access further**: allow only your IP addresses in the reverse proxy or firewall, or put
  the admin behind a VPN such as WireGuard or Tailscale.
- **Keep it up to date** (see below): rebuild regularly to get security fixes for Node.js, nginx and dependencies.
- **Publish only streams you are allowed to distribute.** You are responsible for the content of your catalog;
  copyright holders can send takedown notices to your Git host and to your server's hosting provider.

### Updating

```bash
git pull
docker compose up -d --build
docker image prune -f
```

The working copy and logs are kept in the volume. Back it up with
`docker run --rm -v guraltv-admin_admin-data:/d -v "$PWD":/b alpine tar czf /b/admin-data.tgz -C /d .`
(the volume name depends on the folder; check `docker volume ls`).

## Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `ADMIN_USERNAME` | `admin` | Login name |
| `ADMIN_PASSWORD_HASH` / `ADMIN_PASSWORD_HASH_FILE` | — | scrypt hash from `npm run hash-password`; login is disabled without it |
| `SESSION_TTL_HOURS` | `12` | Session lifetime |
| `COOKIE_SECURE` | `true` in production | `Secure` flag on the session cookie |
| `GITHUB_OWNER` / `GITHUB_REPOSITORY` / `GITHUB_BRANCH` | `guralVetal` / `iptv-playlists` / `main` | Catalog repository |
| `GITHUB_STATUS_BRANCH` | `status` | Branch the stream-check bot publishes its results to; `none` = do not read them |
| `GITHUB_TOKEN` / `GITHUB_TOKEN_FILE` | — | Fine-grained PAT, Contents read/write |
| `GITHUB_COMMITTER_NAME` / `_EMAIL` | token owner | Commit identity |
| `CATALOG_RAW_PREFIX` | `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/` | Prefix that playlist URLs must use (same rule as `update_manifest.py`) |
| `DATA_DIR` | `./data`, resolved from the backend folder, so `backend/data` locally (`/data` in Docker) | Operational data |
| `ENV_FILE` | `.env` | File loaded at startup for a local run (`backend/.env`); missing file is ignored |
| `PORT` | `4100` locally (`4000` inside Docker) | Backend port |
| `TRUST_PROXY` | `loopback` | Express trust proxy setting, needed for correct client IPs in rate limiting |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `MONITOR_ALLOW_PRIVATE_NETWORKS` | `false` | Turns off the private-address SSRF block; only for tests |
| `PLAYER_PROXY` | `true` | Lets the player relay streams through the backend when direct playback fails |
| `PLAYER_PROXY_MAX_STREAMS` | `24` | Maximum simultaneous upstream connections of the relay (an HLS view uses 1–2) |

You can change the monitoring interval, concurrency, timeout, retries and per-host delay in **Settings**.

## Stream checks and SSRF protection

The checker:
- accepts only http/https;
- resolves DNS and rejects private, loopback, link-local, CGNAT, multicast and metadata addresses (IPv4 and IPv6, including mapped and NAT64 forms);
- pins the connection to the address it checked, so DNS rebinding cannot redirect it;
- re-validates every redirect;
- reads at most 16 KB of the body;
- applies a timeout to the whole check.

HEAD is tried first, with part of the time budget. A failed or unsupported HEAD falls back to `GET` with a `Range` header and never marks a stream offline by itself. HTML answers and `.m3u8` URLs that don't return a playlist are reported as errors. `rtsp`/`rtmp` streams are reported as *unknown*.

A check is a technical diagnostic run from the admin server. It does not guarantee that every Android device can play the stream.

### Import from a link

The admin server downloads the link, not the browser. It uses the same protection as stream checks:
- only http/https;
- private, local and metadata addresses are blocked, and every redirect is re-checked;
- at most 20 MB, with a 30 s timeout;
- the charset the server declares is respected.

A link that returns a web page instead of an M3U is rejected. The downloaded entries go through the usual review step, and nothing changes until you confirm.

The link is stored only in the admin. It is not added to `manifest.json`, and the Android app does not see it.

### Choosing categories

After the download (from a link or a file) the wizard lists the categories of the source with their counts: entries, new ones to add, duplicates and invalid ones. Only the ticked categories go on to the review step. Entries without `group-title`/`#EXTGRP` form their own *(no category)* group.

Three import modes:
- **Merge** appends the selected entries and skips duplicates.
- **Replace selected categories** first removes the playlist's current entries in those categories, then imports. Other categories stay as they are. With *Assign category* set, that category is the one replaced. Requires ticking the confirmation.
- **Replace everything** removes every current entry. Requires ticking the confirmation.

For a link, the chosen categories are remembered with it, so *Update from link* pre-selects them. Ticking every category is remembered as "all", so categories that appear in the source later are included too. Categories new since the last import are marked *new*, and remembered ones that vanished from the source are listed in a warning.

Going back from the review step to the categories keeps the ticks you made.

### Rejected channels

For a link or Radio Browser, the admin remembers per playlist and source which channels you turned down:
- new channels you unticked in the review step (including with *Unselect … not working*);
- channels you deleted from the playlist. One without a source mark counts for the playlist's current source.

The next import from the same source shows them as **rejected earlier** and does not pre-select them. Select one to import it again; it is then no longer remembered as rejected. Unticking an URL update of a channel already in the playlist is not remembered. Channels are recognised by name and tag (tvg-id), so one renamed in the source or in the admin counts as new, and a changed link counts as a new source. File imports remember nothing.

The list is `admin/import-rejected.json` in the catalog repository: it is part of the working copy, so publish it with the catalog. Discarding the changes discards new rejections too.

### Which source a channel belongs to

A playlist remembers only its last source, but channels can be merged into it from several links. The admin therefore marks every channel imported from a link or from Radio Browser with the attribute `guraltv-src`:
- for a link, the value is the first 12 hex digits of the SHA-256 of the link (trimmed);
- for Radio Browser, the value is `radio-browser`.

The attribute is written to the published M3U file (players ignore unknown attributes), so the daily playlist update bot ([english_telegram_bot](https://github.com/guralVetal/english_telegram_bot), `playlist_updater.py`) can read it. The bot updates a channel's stream URL only from that channel's own source, so two sources with a channel of the same name and tag cannot overwrite each other's link.

On import:
- new entries and entries whose URL gets updated are marked with the import's source;
- a current channel without the attribute that the source gives with the same stream URL gets marked too. Re-importing a link marks the channels added before this feature existed;
- a channel marked with **another** source is shown as **other source** in the review step and is not pre-selected. If you select it, its URL is updated and it moves to the new source;
- importing from a file sets no mark and does not compare sources.

A channel imported from a link also remembers the source's own category it came from, in the attribute `guraltv-src-group` (the catalog replaces `group-title` with one of its fixed categories, so the source's category is lost otherwise). The bot looks a channel up only in that category of the source, so a namesake in another category (a VPN-only, test or foreign one) cannot replace its stream. If the category disappears from the source (renamed, removed), the channel is not updated and the bot's report says so: import it again from the new category. The attribute is not written for a source row without a category, for Radio Browser (stations are matched by `rb-uuid`) or for a file. An URL update and a re-import that gives the channel unchanged refresh it.

Channels without the attribute (added by hand, from a file, or imported before it existed) are updated by the bot from the playlist's current source, but only from the categories remembered with that source (all of them when every category was picked). A changed link (for example, a new token in the URL) counts as a new source: to move the old channels to it, select them (*other source*) in the import wizard.

### Radio Browser

Radio and mixed playlists have a **Radio Browser** button (and *Add from Radio Browser* in the playlist menu). It opens the import wizard with the [Radio Browser](https://www.radio-browser.info) directory as the source:
- **Ukrainian**: stations from Ukraine plus stations in Ukrainian (also the common misspelling "ukranian"), up to 1000.
- **English-language**: the 200 most voted English-language stations, by default from US, GB, CA, AU and IE. The number and countries can be changed.

The admin server queries the directory, not the browser. It takes only stations that passed Radio Browser's last check, removes repeats (same station id or stream URL) and turns them into M3U with `radio="true"`, `tvg-logo`, `tvg-language`, `tvg-country` and `rb-uuid` (the station's id in the directory). http streams are kept.

Radio Browser has free-form tags, not categories. Its tags (and, when they say nothing, the station name) are mapped to the radio categories: Новини, Релігійні, Ретро, Рок, Електронна, Релакс і джаз, Поп і танцювальна, Українська, Регіональні. Everything else goes to *Інше*, about a third of the Ukrainian stations, because many have no tags. Then come the usual steps: categories, review (play a station with ▶ before adding it), merge or replace.

The settings are remembered for the playlist, so the button becomes *Update from Radio Browser*. Keep Ukrainian and English-language stations in separate radio playlists: each remembers its own preset.

API etiquette: requests carry a `GuralTVAdmin/…` User-Agent, and servers are found via DNS (`_api._tcp.radio-browser.info`) and tried in random order. Set `RADIO_BROWSER_SERVERS` only to override them. Radio Browser states no license for the station data. Check with its maintainer before commercial use.

## In-browser player

Every TV channel and radio station has a ▶ button. It is in the table row, the row menu, the details panel, the playlist page and the monitoring page.
- **TV** opens a player window with sound, volume and fullscreen.
- **Radio** plays in a bar at the bottom of the screen. The bar stays while you move between pages.

How the player chooses where to load the stream from:
1. The server first checks the stream (`GET /api/play/:uid/info`) to find its format: HLS, Icecast/MP3/AAC, raw MPEG-TS, MP4, or DASH (not supported).
2. Normally the browser plays the stream **directly** from its server:
   - HLS uses hls.js, or native HLS in Safari;
   - raw TS uses mpegts.js;
   - radio uses the plain `<audio>` element.

   The libraries are loaded only the first time the player is opened.
3. The player goes **through the server** (`/api/play/:uid/stream`) straight away in two cases:
   - the stream is `http://` while the admin is served over HTTPS (the browser would block it);
   - the entry needs its own `User-Agent`/`Referer` (`#EXTVLCOPT` or a Kodi `|` suffix).

   If direct playback fails, for example because the stream server does not allow other websites (CORS), the player switches to the server automatically.
4. The player shows which path is used ("Direct" or "Via server") and why. You can switch between them by hand.

How the relay is protected:
- it needs a logged-in admin;
- it fetches only the entry's own URL, plus URLs from that entry's HLS playlists, signed with an HMAC by the server. It cannot be used to open arbitrary addresses;
- it follows the same SSRF rules as the stream checker;
- it never serves HTML from the admin domain;
- it limits the number of simultaneous connections and cuts a continuous stream after one hour;
- it closes the connection to the stream server as soon as the viewer leaves.

The relay uses the server's bandwidth while someone watches. Disable it with `PLAYER_PROXY=false`.

What the browser cannot play:
- `rtsp`/`rtmp` streams;
- DASH;
- video codecs that browsers do not decode, such as MPEG-2 in raw TS. In that case only the sound plays, and the player says so.

Like monitoring, a preview shows whether the stream works from your browser or from the server. It does not guarantee playback on every Android device.

## Manual test checklist

1. Log in and log out, and check the rate limit after 5 failed attempts.
2. Add a TV channel and edit it. Check that its `tvg-id` stays the same and that it shows as *new* or *edited*.
3. Delete a TV channel (a confirmation is required).
4. Add a radio station to *GuralTV Extra*. It gets `radio="true"` and appears on the Radio page.
5. Import an M3U file, and import a playlist from a link (*Import from link*, then *Update from link*). Review the duplicates and errors, then merge. Replace requires ticking the confirmation.
6. Change a stream URL and move a channel to another category. Rename a category.
7. Watch a TV channel and listen to a radio station: direct playback, server playback, and a channel whose server does not allow other websites (it switches to the server automatically). Check one stream, the selected streams and all streams. Then use *Retry failed*.
8. Open the preview and check the added, removed and modified entries, the versions, the SHA-256 values and the file diffs.
9. Publish. Then check the commit on GitHub, check `manifest.json` (playlist and catalog versions and `sha256`), and run `python3 tools/update_manifest.py --check` in the catalog repository.
10. On a device, tap **Update Playlists** in GuralTV and check that the change appears.

## License

[MIT](LICENSE) © 2026 guralVetal
