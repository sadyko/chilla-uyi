# Chilla: self-updating from GitHub Releases — design

Date: 2026-12-21. Status: approved in brainstorming, awaiting spec review.

## Goal

The Chilla clinic runs its own fork of Easy-Med (this folder). Today it is
started by hand with `start-easymed.bat` on the system Node, and every change
means a visit. After this work:

- the owner changes code here, runs `npm run release X.Y.Z`, and the Chilla
  server PC installs that version by itself;
- the PC starts Easy-Med on its own when Windows starts;
- the owner learns by Telegram whether each update landed or failed.

Only Chilla runs this code. It is published from the public GitHub repo
`sadyko/chilla-uyi`, which nothing else points at, so "this clinic only" holds
by construction.

## Decisions (from brainstorming)

| Question | Decision |
|---|---|
| Update source | GitHub Releases of `sadyko/chilla-uyi`, like easymed's release flow; no vendor control plane |
| Build and signing | GitHub Actions on a `v*` tag (approach A); Ed25519 signature, key in a GitHub secret |
| When to apply | (1) at PC/launcher start, before the server starts; (2) daily 07:30–08:00 if the PC stayed on |
| Clinic OS | Windows 10/11 64-bit; bundled Node 24 x64 in `runtime\` |
| LIS Forwarder | removed from the project; never published to GitHub |
| Feedback | Telegram message from a separate owner bot, not the clinic's patient bot |
| Admin consent | none: updates are automatic |

### Relation to "no network dependencies" (CLAUDE.md)

The app still stores everything locally and runs with no internet. The updater
is the one new outbound use of the network, and it carries no clinic data:
GitHub is only read from, and Telegram messages contain version numbers and
error reasons only — never patient, staff or financial data. With no internet
the clinic keeps running its installed version. CLAUDE.md gets a line saying
this during implementation.

## Reference and what is reused

The reference is the easymed clinic install (`implementation workflow\easymed.clinic`,
built from `sadyko/easymed-local`): `versions\<v>\` + a `current` junction,
signed bundles, `recover.cmd`, a launcher that restarts on exit code 75. Its
updater stack is ~4,700 lines because it serves many clinics through a control
plane (check-in, rings, consent screen, auto-halt). Chilla takes only:

- the bundle format and verification order (signature first, then sha256, then
  version floor), from `server/services/control/bundle.js`;
- the explicit choice of `System32\tar.exe` over whatever `tar` is on PATH;
- the versioned layout and junction switch done in Node (`fs.symlinkSync(..., 'junction')`,
  no elevation), not in PowerShell — the reference's own post-mortem
  (`docs/plans/2026-08-24-node-native-updates.md`) traced every update defect to
  its PowerShell layer;
- `recover.cmd` as the manual way back.

Not taken: control-plane check-in, enrollment, rings, consent and schedule UI,
progress screen, `EasyMed.exe` (C#), disk-guard module, licence gate.

## 1. Layout on the clinic PC

A new folder. The old install is never modified and stays as the fallback.

```
C:\EasyMed-Chilla\
  EasyMed.cmd            launcher; never replaced by updates
  recover.cmd            manual: point `current` at the previous version
  runtime\node.exe       Node 24 x64
  versions\1.0.0\        server\, public\, node_modules\, package.json
  current -> versions\1.0.0          (directory junction)
  data\                  easymed.db (+ -wal/-shm), storage, keys, backups
  data\update.json       updater settings (Telegram token + chat id)
  data\update-state.json updater state (staged version, pending switch, last result)
  data\update.log        updater log, one line per event
  data\backups\          before-<version>-<yyyymmdd-hhmm>.db, last 3 kept
```

`versions\` keeps the current version and the two before it; older ones are
deleted after a confirmed switch.

### App change: one data directory

`server/index.js` hardcodes `DATA_DIR = <code root>/data`, and eight other
server files build `data` paths themselves (`app.js`, `lis/mllp-server.js`,
`services/telegram/{crypto,deeplinks,flow,media}.js`, `site/{app,media}.js`).
They all switch to one function, `getDataDir()` in a new `server/data-dir.js`:
`process.env.EASYMED_DATA_DIR` if set, otherwise `<code root>/data` (so
`npm start` in this dev folder keeps working unchanged). `EasyMed.cmd` sets
`EASYMED_DATA_DIR=C:\EasyMed-Chilla\data`. Ports stay as today: 9000 (app),
8001 (site, `SITE_PORT`), 2575 (LIS, `LIS_PORT`).

## 2. Launcher and autostart

`EasyMed.cmd` (plain batch, kept deliberately small because a running batch
file must never be rewritten) loops:

1. `runtime\node.exe current\server\update-cli.js boot` — the start-up update
   (§3.1). Bounded: it gives up after 3 minutes and the current version starts.
2. `runtime\node.exe current\server\index.js` with `EASYMED_DATA_DIR` set.
3. Server exit code **75** → an update was just applied → back to step 2 at once.
4. Any other exit → `runtime\node.exe current\server\update-cli.js crashed`
   (§3.4), wait 10 seconds, back to step 1.

Closing the window stops the server (same console). Autostart is a shortcut in
the current user's Startup folder (`shell:startup`) running `EasyMed.cmd`
minimized — no administrator rights. Limitation, stated to the owner: it starts
only after a Windows user logs in; a PC left at the login screen needs
auto-login.

## 3. The updater (clinic side)

New folder `server/updater/`, each file one job:

| File | Does |
|---|---|
| `github.js` | `GET https://api.github.com/repos/sadyko/chilla-uyi/releases/latest` (no token; public repo; ≤ 5 requests/hour against the 60/hour anonymous limit). Picks assets `chilla-<v>.tar.gz` and `chilla-<v>.manifest.json`. Download is streamed, size-capped (150 MB), with a timeout. |
| `bundle.js` | `compareVersions`, `verifyBundle(manifest, tarPath)`: Ed25519 signature over the canonical manifest payload, then sha256 and size of the tarball, then version checks. `unpack(tarPath, destDir)` with `System32\tar.exe`. |
| `release-key.js` | The compiled-in Chilla release **public** key (a new keypair, never easymed's). |
| `apply.js` | `stage(version)`: download, verify, unpack into `versions\<v>.tmp`, rename to `versions\<v>`. `switchTo(version)`: database snapshot, repoint `current`, record a pending switch. `rollback()`, `confirm()`, `prune()`. |
| `state.js` | Reads/writes `data\update-state.json` atomically (write temp + rename), JSON without BOM. |
| `notify.js` | Telegram `sendMessage` to the owner chat with the owner bot from `data\update.json`. Never throws; failures only logged. No dependency on the app's Telegram module. |
| `schedule.js` | `inMorningWindow(now)` = local time in [07:30, 08:00). |
| `runtime.js` | In-server loop (§3.2) started from `server/index.js`. |
| `../update-cli.js` | Entry for the launcher: `boot`, `crashed`, and for people: `status`, `check`. |

### Manifest

```json
{
  "payload": {
    "kind": "chilla-release",
    "v": 1,
    "version": "1.3.0",
    "min_from": "1.0.0",
    "sha256": "<hex of chilla-1.3.0.tar.gz>",
    "size": 31457280,
    "created_at": "2026-12-21T10:00:00Z",
    "notes": "<first 1000 chars of RELEASE_NOTES.md or empty>"
  },
  "sig": "<base64 Ed25519 over canonical(payload)>"
}
```

Accepted only if: the signature verifies with the compiled-in key; `kind`/`v`
match; `version` is a plain `X.Y.Z` strictly newer than installed;
installed ≥ `min_from`; tarball sha256 and size match. Nothing in the manifest
is trusted before the signature check.

### 3.1 Start-up update (`update-cli.js boot`)

Runs before the server, so nobody can be using the app.

1. Finish anything half done: delete `versions\*.tmp`; if a switch is pending
   (§3.4) leave it to `crashed`/`confirm`.
2. Ask GitHub for the latest release (timeout 15 s). Not newer → exit 0.
3. If not already staged: stage it (download + verify + unpack).
4. Switch to it. Exit 0. The launcher then starts the server, which runs on
   the new version.

Any failure → log, Telegram, exit 0 so the current version starts.

### 3.2 While the server is running (`runtime.js`)

- 2 minutes after start, then every 15 minutes: check GitHub; if a newer
  version exists and is not staged, stage it in the background.
- Every minute: if `inMorningWindow(now)` and a staged version is ready →
  switch to it, then `process.exit(75)`. The launcher restarts on the new
  version; the clinic sees 5–10 seconds of "connection lost" at 07:30–08:00.
- Errors are logged and reported, never thrown: the running clinic is never
  harmed by the updater.

### 3.3 Switching

1. Snapshot the database with better-sqlite3 `db.backup()` (WAL-safe, never a
   file copy) to `data\backups\before-<new>-<yyyymmdd-hhmm>.db`. In `boot` mode
   the server is not running; the CLI opens the database itself just for the
   backup.
2. Write the pending switch to state: `{ from, to, backup, at, healthy: false }`.
3. Repoint `current` to `versions\<new>` (remove the junction, create it again).
4. Log and notify are sent after confirmation, not here.

### 3.4 Confirm or roll back

- **Confirm:** the new server, once listening on port 9000 and answering
  `/api/health` from itself, marks the pending switch `healthy: true`, sends
  "Chilla: <from> → <to> updated" (+ notes), prunes old versions and backups,
  and clears the pending switch.
- **Automatic rollback (`update-cli.js crashed`):** if a pending switch exists
  and was never healthy, the new version died before it could serve anyone, so
  no user data was written to it. Repoint `current` to `from`, restore the
  database from the switch's backup, mark `<to>` as bad in state (never staged
  or offered again until a newer version appears), and send
  "Chilla: <to> failed to start, returned to <from>". A crash with no pending
  switch, or after the switch was confirmed, is an ordinary crash: the launcher
  just restarts.
- **Manual (`recover.cmd`):** repoints `current` to the previous version in
  `versions\` and marks the newer one bad. It does **not** restore the
  database, because after a confirmed switch the clinic has been saving real
  data into it. It prints a warning to that effect.

Known limit: a new version that **hangs** at start (never listens, never
exits) is not detected automatically — the launcher waits on it. The owner sees
no "updated" message; `recover.cmd` is the way back.

Migrations stay forward-only and run at server start as they do today. A
release whose migration is not safe for the previous version to run on is the
release author's responsibility; the spec does not add down-migrations.

### 3.5 Error handling, in one rule

Every failure (no internet, GitHub error or rate limit, bad signature, hash
mismatch, disk full, tar error, junction error) is: logged to `data\update.log`,
reported to Telegram at most once per version per day, retried at the next
check. Before staging, free space must be at least 3× the bundle size, or the
stage is skipped with a "disk space" message.

## 4. Repo and publishing

### First push

The existing `.git` is an empty shell (no objects, no refs): history is not
recoverable. A new repo is created from today's code and pushed to `main` of
`sadyko/chilla-uyi` (public, currently empty).

`.gitignore` adds: `LIS Forwarder/`, `.claude/worktrees/`, `accdep.cjs`
(one-off patch script). Already ignored: `data/`, `node_modules/`, `*.bak*`.
Before the first push, the tracked files are scanned for secrets (Telegram bot
tokens, private keys, passwords, API keys, real phone numbers in code); any hit
is shown to the owner, and pushing waits for the owner's yes.

`package.json`: name `easymed-chilla`, version `1.0.0`, new scripts `release`
and `build:bundle`. Release 1.0.0 = today's code + this updater + the data
directory change.

### `npm run release X.Y.Z` (`scripts/release.mjs`)

Refuses unless: the working tree is clean, the branch is `main`, it is in step
with `origin/main`, and `X.Y.Z` is newer than `package.json`'s version. Then it
sets the version, commits "Release X.Y.Z", tags `vX.Y.Z`, pushes the commit and
the tag.

### `.github/workflows/release.yml` (on tag `v*`, `windows-latest`)

Uses only `actions/checkout` and `actions/setup-node` (Node 24); release upload
with the preinstalled `gh` CLI.

1. Refuse a tag that is not on `main`, or that differs from `package.json`'s version.
2. `npm ci`, then `npm test` (one retry with a visible warning, as in easymed).
3. `node scripts/build-bundle.mjs`: tarball from an allowlist — `server/`,
   `public/`, `node_modules/` (production dependencies only), `package.json`,
   `package-lock.json` — minus `*.test.js`, test helpers, better-sqlite3 C
   sources and non-Windows prebuilds. Fails if
   `node_modules/better-sqlite3/prebuilds/win32-x64.node` is missing. Writes
   and signs the manifest with secret `CHILLA_RELEASE_KEY`; `min_from` comes
   from `release.config.json`.
4. `gh release create vX.Y.Z chilla-X.Y.Z.tar.gz chilla-X.Y.Z.manifest.json`
   with `RELEASE_NOTES.md` (if present) as the body.

### Keys

`node scripts/release-keygen.mjs` (run once, on the owner's PC) writes the
private key to `%USERPROFILE%\.chilla-release\release.key` and prints the
public key for `server/updater/release-key.js`. The owner stores the private
key as the `CHILLA_RELEASE_KEY` secret and keeps an offline copy. Losing it
means one manual re-setup at the clinic with a new key.

## 5. One-time setup at the clinic

A `chilla-setup\` folder (a few KB) taken to the clinic: `setup.cmd`,
`setup.mjs`, and a copy of the updater's `bundle.js` + `release-key.js` so the
very first install is signature-checked too. Every step that changes something
asks first.

1. **Checks:** Windows 10/11 x64; github.com, api.github.com, nodejs.org,
   api.telegram.org reachable. Any failure stops before anything is changed.
2. **Node** (`setup.cmd`, no PowerShell): `curl.exe` downloads the pinned
   Node 24 x64 zip from nodejs.org; `certutil -hashfile` must match the SHA256
   pinned in the script; `tar.exe` unpacks `node.exe` to `runtime\`. Then
   `runtime\node.exe setup.mjs` does the rest.
3. **App:** download the latest release, verify, unpack to `versions\<v>\`,
   create `current`, write `EasyMed.cmd` and `recover.cmd`.
4. **Old install:** find the running `node.exe` whose command line is
   `server\index.js` and take its folder as the suggestion; the owner confirms
   or types the path. Ask before stopping it; then copy its `data\` to the new
   `data\` (database copied only with the old server stopped). The old folder is
   not changed.
5. **Telegram:** ask for the owner bot token and chat id, write
   `data\update.json`, send a test message.
6. **Firewall:** one UAC prompt running
   `netsh advfirewall firewall add rule name="EasyMed Chilla" dir=in action=allow protocol=TCP localport=9000,8001,2575`.
   Needed because the existing "Allow access" rule is tied to the old
   `node.exe` path.
7. **Autostart:** create the Startup shortcut. If a Startup entry starts the
   old `start-easymed.bat`, ask to remove it (two servers would fight for port
   9000).
8. **Start:** launch `EasyMed.cmd`, wait for `/api/health` on port 9000, print
   "log in at http://localhost:9000 and check patients and the queue are
   there", Telegram "Chilla: installed <v>".

If it goes wrong on site: close `EasyMed.cmd`, delete the new Startup
shortcut, start the old folder the old way.

## 6. Tests

- **Unit:** `compareVersions`; manifest verification (good, bad signature,
  tampered payload, wrong sha256, wrong size, older version, below `min_from`);
  `inMorningWindow` edges (07:29, 07:30, 07:59, 08:00); release/asset picking
  from a recorded GitHub API reply; the rollback rule (pending + never healthy
  → roll back; confirmed → plain restart; no pending → plain restart); state
  file atomic write and BOM-free read.
- **End-to-end, in `npm test` (so in CI too):** a scratch `versions\` +
  `current` + `data\` layout and a local HTTP server pretending to be the
  GitHub API and asset host (base URL injectable for tests only). Covers:
  start-up update (download → verify → unpack → switch); crash after switch
  (junction back, database restored, version marked bad); bad signature
  refused with nothing unpacked; morning-window switch exits with 75.
- **Rehearsal on the owner's PC before the visit:** run `setup.cmd` into a temp
  folder with a copy of the Chilla data, publish test release 1.0.1, watch it
  update at start and send Telegram, then a deliberately broken 1.0.2 to watch
  it roll back.

## Out of scope

- The LIS Forwarder (removed from the project, not published).
- Admin consent screen, update progress UI, version display in the app.
- Licence/activation (Chilla runs with `license: false`).
- The easymed control plane and multi-clinic features (rings, auto-halt).
- Feature changes to the Chilla app itself; those follow as ordinary releases.

## Values fixed during implementation

- Exact Node 24 LTS version and its SHA256 for `setup.cmd` (latest 24.x on
  nodejs.org at implementation time).
- The Chilla release public key (from `release-keygen.mjs`).

## Revision 1 (2026-12-21, after the security review of the rollback code)

What staff and the owner see does not change: updates still apply at start-up and between 07:30 and 08:00, and a version that fails is rolled back. Underneath, three things change:

- **"Healthy" now means "about to serve".**
  - The new server writes a *started* mark before it opens the database.
  - It writes the *confirmed* mark after its migrations, and before it accepts lab results (LIS), Telegram or HTTP.
  - A rollback restores the database only when the new version started but was never confirmed, so it opened the database but served no one.
  - A version that never started is only repointed, with no restore. After 3 such tries it is marked bad.
  - Once a version is confirmed, its database is never restored.
- **The live database file is never renamed, moved or deleted.**
  - A rollback first saves the live database, including its WAL, as `rolled-back-<v>-<stamp>.db`, using SQLite's backup API.
  - It then restores the pre-switch backup into the live file with the same API. The restore is atomic: a crash part-way leaves the live database as it was, and the next run finishes the job.
  - Progress is recorded in the state file.
- **Switching happens only while no server has the database open.**
  - At 07:30–08:00, the running server stops HTTP, LIS and the bots, closes the database and exits 75.
  - The launcher's boot step then takes the backup and switches.

### Revision 1a (2026-12-22, after the second and third security re-reviews)
- **The live database file is never renamed, moved, truncated or deleted by the updater.** A rollback only *copies* it aside: through SQLite's backup API, or byte for byte when SQLite cannot read it.
- **Damaged live database.** If the live database cannot be opened as SQLite, or fails its integrity check (`quick_check`), the rollback stops instead of guessing.
  - It keeps every file as it is, with verified copies in `data\backups`.
  - Neither version starts.
  - The launcher shows a message and the owner gets an urgent Telegram message. Restoring is then done by hand.
- **Started but not confirmed.** A version that started but was never confirmed is restored and retried once. After 2 such runs it is marked bad. A version that never started is marked bad after 3 tries.
- **Persistent restore failure.** When the live database is readable but the backup copy repeatedly cannot be restored, the updater gives up after 3 failures, counted at most one per 10 minutes. It then returns to the old version on the live database as it is, and tells the owner.
