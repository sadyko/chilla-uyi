# Chilla Self-Updating from GitHub Releases — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Chilla clinic PC installs every release the owner publishes to `sadyko/chilla-uyi` by itself, starts EasyMed with Windows, and reports each update result to the owner on Telegram.

**Architecture:** A tag push makes GitHub Actions test, build and Ed25519-sign `chilla-X.Y.Z.tar.gz` and publish it as a GitHub Release. On the clinic PC the app runs from `versions\<v>\` through a `current` junction; `EasyMed.cmd` runs a start-up update before the server, and the running server stages new releases in the background and switches only between 07:30 and 08:00. A version that never becomes healthy is rolled back automatically, database copy included.

**Tech Stack:** Node 24 (ESM, `node:test`), better-sqlite3 13 (`db.backup`), Windows `System32\tar.exe`, plain `.cmd` batch, GitHub Actions + `gh` CLI, Telegram Bot API.

**Spec:** `docs/superpowers/specs/2026-12-21-chilla-github-updates-design.md`

**Working directory for every command:** `C:\Users\user\Desktop\chilla uyi\easymed.uz (Chilla)` (Git Bash: `cd "/c/Users/user/Desktop/chilla uyi/easymed.uz (Chilla)"`).

**Commits:** every commit message ends with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Nothing is pushed until Task 20.

**Run one test file:** `node --experimental-vm-modules --test path/to/file.test.js`

**Baseline (2026-12-21, before any change):** `npm test` → 2874 tests, 2870 pass, 4 fail (fixed in Task 1).

---

## File map

| File | Responsibility |
|---|---|
| `server/data-dir.js` | `getDataDir()` — `EASYMED_DATA_DIR` or `<code root>/data` |
| `server/updater/exit-codes.js` | `UPDATE_APPLIED_EXIT` (75), `PORT_BUSY_EXIT` (3) |
| `server/updater/versions.js` | `X.Y.Z` check, numeric compare, sort |
| `server/updater/canonical.js` | canonical JSON (the signed bytes) |
| `server/updater/manifest.js` | build/sign/verify the release manifest; tarball size+sha256 check |
| `server/updater/release-key.js` + `release-public-key.pem` | the compiled-in Chilla release public key |
| `server/updater/paths.js` | install layout paths from the install root |
| `server/updater/junction.js` | read/move the `current` junction, list versions |
| `server/updater/state.js` | `data\update-state.json`: pending switch, bad versions, last result, notified |
| `server/updater/log.js` | `data\update.log` lines |
| `server/updater/config.js` | `data\update.json` (owner's Telegram bot), repo constants |
| `server/updater/notify.js` | Telegram sendMessage, never throws |
| `server/updater/schedule.js` | 07:30–08:00 window, local day |
| `server/updater/tar.js` | which tar; pack a file list; unpack |
| `server/updater/github.js` | latest release lookup; streamed, capped download |
| `server/updater/apply.js` | stage / switch / roll back / confirm / prune |
| `server/updater/context.js` | wires the real defaults for CLI and runtime |
| `server/updater/flows.js` | boot, crashed, recover, background check, morning switch |
| `server/updater/runtime.js` | in-server timers + confirm after start |
| `server/updater/testkit.js` | test fixtures only (never shipped) |
| `server/update-cli.js` | entry for `EasyMed.cmd` / `recover.cmd` |
| `install/EasyMed.cmd`, `install/recover.cmd` | launcher loop; manual rollback |
| `install/setup/setup.cmd`, `setup.mjs`, `setup-lib.mjs` | one-time clinic setup |
| `scripts/release-keygen.mjs` | one-time keypair |
| `scripts/build-bundle.mjs` | allowlisted tarball + signed manifest |
| `scripts/release-check.mjs`, `scripts/release.mjs` | `npm run release -- X.Y.Z` |
| `scripts/make-setup.mjs` | builds `dist\chilla-setup\` |
| `.github/workflows/release.yml` | tag → test → build → sign → GitHub Release |
| `release.config.json`, `RELEASE_NOTES.md`, `.gitattributes` | release inputs, line endings |
| `docs/RELEASING.md` | owner's runbook |

---

### Task 0: Prepare the project folder and a fresh git repo

The current `.git` is an empty shell (no objects, no refs). `LIS Forwarder/` leaves the project (owner: "remove the lis forwarder and do not publish it").

**Files:**
- Modify: `.gitignore`
- Create: `.gitattributes`
- Modify: `package.json`, `package-lock.json` (name only)

- [ ] **Step 1: Ask the owner before moving anything**

Ask: "OK to move `.git` (empty shell) to `C:\Users\user\Desktop\chilla uyi\old-git-shell` and `LIS Forwarder\` to `C:\Users\user\Desktop\chilla uyi\LIS Forwarder (removed from EasyMed)`?" Do not continue without a yes. Never open files inside `LIS Forwarder\data`.

- [ ] **Step 2: Move them**

```bash
cd "/c/Users/user/Desktop/chilla uyi/easymed.uz (Chilla)"
mv .git "../old-git-shell"
mv "LIS Forwarder" "../LIS Forwarder (removed from EasyMed)"
ls -a
```
Expected: no `.git`, no `LIS Forwarder` in the listing.

- [ ] **Step 3: Extend `.gitignore`**

Append to the end of `.gitignore`:

```gitignore

# --- Not part of this repository ---
# The analyzer forwarder is a separate program and is never published.
LIS Forwarder/
# Stale Claude Code worktree copies.
.claude/worktrees/
# One-off patch script, already applied.
accdep.cjs
```

- [ ] **Step 4: Create `.gitattributes`**

```gitattributes
* text=auto
# Batch files must have CRLF line endings or cmd.exe mis-reads labels and goto.
*.cmd text eol=crlf
*.bat text eol=crlf
*.pem text eol=lf
*.node binary
*.png binary
*.ico binary
*.xlsx binary
```

- [ ] **Step 5: Rename the package (version stays 0.1.0 — the first `npm run release -- 1.0.0` bumps it)**

```bash
node -e "
const fs=require('fs');
const p=JSON.parse(fs.readFileSync('package.json','utf8'));
p.name='easymed-chilla';
p.scripts.release='node scripts/release.mjs';
p.scripts['build:bundle']='node scripts/build-bundle.mjs --out dist';
p.scripts['build:setup']='node scripts/make-setup.mjs';
fs.writeFileSync('package.json', JSON.stringify(p,null,2)+'\n');
const l=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
l.name='easymed-chilla'; if(l.packages&&l.packages['']) l.packages[''].name='easymed-chilla';
fs.writeFileSync('package-lock.json', JSON.stringify(l,null,2)+'\n');
"
cat package.json
```
Expected: `"name": "easymed-chilla"`, `"version": "0.1.0"`, scripts `start`, `test`, `release`, `build:bundle`, `build:setup`.

- [ ] **Step 6: Init the repo and check what would be tracked**

```bash
git init -b main
git add -A
git status --short | grep -E "LIS Forwarder|^A  data/|node_modules/|worktrees|accdep" ; echo "matches above must be empty"
git status --short | wc -l
```
Expected: the grep prints nothing; the count is a few hundred files.

- [ ] **Step 7: Commit (local only)**

```bash
git commit -m "Chilla: start a fresh repository from the clinic's current code

The previous .git was an empty shell; history is not recoverable.
LIS Forwarder is not part of this repository.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 1: Make the existing test suite green

CI refuses to publish while any test fails. Four tests fail today: three import from a hardcoded `C:\Program Files\easymed.uz` path, one hardcodes the date `2026-12-01`, which is now in the past and gets dropped by `server/site/requests.js` (dates must lie in [today, today + 6 months]).

**Files:**
- Modify: `public/js/admin/__tests__/telegram-attach.test.mjs:65`
- Modify: `public/js/admin/__tests__/telegram-draft.test.mjs:49`
- Modify: `public/js/admin/__tests__/telegram-funnel.test.mjs:78`
- Modify: `server/site/requests.test.js:24-27,47`

- [ ] **Step 1: Confirm the four failures**

```bash
node --experimental-vm-modules --test public/js/admin/__tests__/telegram-attach.test.mjs public/js/admin/__tests__/telegram-draft.test.mjs public/js/admin/__tests__/telegram-funnel.test.mjs server/site/requests.test.js 2>&1 | grep -E "^ℹ (pass|fail)"
```
Expected: `ℹ fail 4` (or more if a file fails at import).

- [ ] **Step 2: Replace the hardcoded imports with paths relative to the test file**

In `public/js/admin/__tests__/telegram-attach.test.mjs` replace
```js
  const chat = await import('file:///c:/Program%20Files/easymed.uz/public/js/admin/views/telegram-chat.js');
```
with
```js
  const chat = await import(new URL('../views/telegram-chat.js', import.meta.url).href);
```

In `public/js/admin/__tests__/telegram-draft.test.mjs` replace
```js
const chat = await import('file:///c:/Program%20Files/easymed.uz/public/js/admin/views/telegram-chat.js');
```
with
```js
const chat = await import(new URL('../views/telegram-chat.js', import.meta.url).href);
```

In `public/js/admin/__tests__/telegram-funnel.test.mjs` replace
```js
  const view = await import('file:///c:/Program%20Files/easymed.uz/public/js/admin/views/telegram-deeplinks.js');
```
with
```js
  const view = await import(new URL('../views/telegram-deeplinks.js', import.meta.url).href);
```

- [ ] **Step 3: Give the request test a date that is always in range**

In `server/site/requests.test.js` replace
```js
const NOW = Date.now();
```
with
```js
const NOW = Date.now();
// Always 10 days ahead: requests.js drops dates outside [today, today + 6 months].
const FUTURE_DAY = new Date(NOW + 10 * 86400000).toISOString().slice(0, 10);
```
replace `preferred_date: '2026-12-01',` with `preferred_date: FUTURE_DAY,`
and replace
```js
    assert.equal(crm.scheduled_date, '2026-12-01');
```
with
```js
    assert.equal(crm.scheduled_date, FUTURE_DAY);
```

- [ ] **Step 4: Run the four files again**

Same command as Step 1. Expected: `ℹ fail 0`.

- [ ] **Step 5: Run the whole suite in a clean clone with no `data\` folder (what CI sees)**

```bash
S="C:/Users/user/AppData/Local/Temp/claude/s/861449069668/scratchpad/ci-clone"
rm -rf "$S" && git clone -q . "$S" && cd "$S" && npm ci --ignore-scripts --silent && npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"; cd - >/dev/null
```
Note: the clone does not contain the uncommitted edits from Steps 2–3. Commit first (Step 6), then run this step.
Expected: `ℹ fail 0`. If any test fails only in the clone, it depends on local `data\` files: fix that test so it creates what it needs in a temp folder (use `systematic-debugging`), and repeat.

- [ ] **Step 6: Commit**

```bash
git add public/js/admin/__tests__/telegram-attach.test.mjs public/js/admin/__tests__/telegram-draft.test.mjs public/js/admin/__tests__/telegram-funnel.test.mjs server/site/requests.test.js
git commit -m "Tests: no hardcoded install path, no expired date

Three tests imported from C:\\Program Files\\easymed.uz; one used 2026-12-01,
which requests.js now drops as a past date.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Then run Step 5.

---

### Task 2: One data directory for every version

In an installed layout the code runs from `versions\<v>\` while data stays in `<install>\data`. Seven server files build `data` paths from their own folder; they all move to `getDataDir()`.

**Files:**
- Create: `server/data-dir.js`, `server/data-dir.test.js`, `server/updater/exit-codes.js`
- Modify: `server/index.js`, `server/app.js:50`, `server/site/app.js:124`, `server/services/telegram/crypto.js:20,26-27,33`, `server/services/telegram/deeplinks.js:23,25,128`, `server/services/telegram/flow.js:21,25,599`, `server/services/telegram/media.js:17,19,29`

- [ ] **Step 1: Write the failing test** — `server/data-dir.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, CODE_ROOT } from './data-dir.js';

test('without EASYMED_DATA_DIR the data folder is <code root>/data, as before', () => {
  assert.equal(getDataDir({}), path.join(CODE_ROOT, 'data'));
  assert.ok(fs.existsSync(path.join(CODE_ROOT, 'server', 'data-dir.js')));
});

test('EASYMED_DATA_DIR wins, resolved to an absolute path', () => {
  assert.equal(getDataDir({ EASYMED_DATA_DIR: 'C:\\EasyMed-Chilla\\data' }), path.resolve('C:\\EasyMed-Chilla\\data'));
});

test('a blank EASYMED_DATA_DIR is ignored', () => {
  assert.equal(getDataDir({ EASYMED_DATA_DIR: '   ' }), path.join(CODE_ROOT, 'data'));
});

test('no server file builds a data path from its own folder (use getDataDir)', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (d.name !== 'node_modules') walk(p); continue; }
      if (!/\.(c|m)?js$/.test(d.name) || /\.test\.(c|m)?js$/.test(d.name)) continue;
      if (/path\.(join|resolve)\(\s*ROOT\s*,\s*'data'/.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(CODE_ROOT, p));
    }
  };
  walk(path.join(CODE_ROOT, 'server'));
  assert.deepEqual(offenders, []);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/data-dir.test.js`
Expected: FAIL, `Cannot find module ... data-dir.js`.

- [ ] **Step 3: Create `server/data-dir.js`**

```js
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// UPDATER_V1 — the folder holding server/ and public/ (this file is server/data-dir.js).
export const CODE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Where the clinic's data lives. In an installed layout EasyMed.cmd sets
 * EASYMED_DATA_DIR to <install>\data, shared by every version under versions\.
 * Unset (npm start in a dev folder): <code root>\data, exactly as before.
 * Every server file takes the data folder from here — never from its own path.
 */
export function getDataDir(env = process.env) {
  const v = env.EASYMED_DATA_DIR ? String(env.EASYMED_DATA_DIR).trim() : '';
  return v ? path.resolve(v) : path.join(CODE_ROOT, 'data');
}
```

- [ ] **Step 4: Create `server/updater/exit-codes.js`**

```js
// UPDATER_V1 — exit codes shared by the server, update-cli.js and EasyMed.cmd.
// EasyMed.cmd tests the number 75 literally; keep them in step.
export const UPDATE_APPLIED_EXIT = 75;   // a new version was switched in: restart at once
export const PORT_BUSY_EXIT = 3;         // port 9000 taken by someone else: never a reason to roll back
```

- [ ] **Step 5: Run the test — the first three pass, the guard still fails**

Run: `node --experimental-vm-modules --test server/data-dir.test.js`
Expected: 3 pass; `no server file builds a data path…` FAILS, listing `server/index.js`, `server/app.js`, `server/site/app.js` and the four telegram files (`crypto.js`, `deeplinks.js`, `flow.js`, `media.js`).

- [ ] **Step 6: Change `server/index.js`**

Replace
```js
import { fileURLToPath } from 'node:url';
import { openDb } from './db/connection.js';
```
with
```js
import { getDataDir } from './data-dir.js';   // UPDATER_V1
import { openDb } from './db/connection.js';
```
Replace
```js
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = path.join(ROOT, 'data');
```
with
```js
// UPDATER_V1 — EASYMED_DATA_DIR in an installed layout, <code root>/data otherwise.
const DATA_DIR = getDataDir();
```
Replace
```js
import { pruneWebsiteAnalytics } from './site/analytics.js';   // WEBSITE_V1 (задача W3-2)
```
with
```js
import { pruneWebsiteAnalytics } from './site/analytics.js';   // WEBSITE_V1 (задача W3-2)
import { PORT_BUSY_EXIT } from './updater/exit-codes.js';      // UPDATER_V1
```
In the `server.on('error', …)` handler replace `    process.exit(1);` with
```js
    process.exit(PORT_BUSY_EXIT);   // UPDATER_V1 — the launcher must not blame a new version for this
```

- [ ] **Step 7: Change `server/app.js`**

Add after `import { fileURLToPath } from 'node:url';`:
```js
import { getDataDir } from './data-dir.js';   // UPDATER_V1
```
Replace
```js
  app.use('/api/storage', requireAuth, storageRoutes(path.join(ROOT, 'data', 'storage')));
```
with
```js
  app.use('/api/storage', requireAuth, storageRoutes(path.join(getDataDir(), 'storage')));
```

- [ ] **Step 8: Change `server/site/app.js`**

Add after `import { fileURLToPath } from 'node:url';`:
```js
import { getDataDir } from '../data-dir.js';   // UPDATER_V1
```
Replace
```js
  const mediaDir = opts.mediaDir || path.join(ROOT, 'data', 'storage', 'website');
```
with
```js
  const mediaDir = opts.mediaDir || path.join(getDataDir(), 'storage', 'website');
```

- [ ] **Step 9: Change the four telegram files** (in each, `ROOT` is used only for the data path)

`server/services/telegram/crypto.js`: replace `import { fileURLToPath } from 'node:url';` with `import { getDataDir } from '../../data-dir.js';   // UPDATER_V1`; delete the two lines
```js
// server/services/telegram/crypto.js -> корень проекта
const ROOT = path.dirname(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))));
```
and replace `path.join(ROOT, 'data', '.telegram-key')` with `path.join(getDataDir(), '.telegram-key')`.

`server/services/telegram/deeplinks.js`: replace `import { fileURLToPath } from 'node:url';` with `import { getDataDir } from '../../data-dir.js';   // UPDATER_V1`; delete the line `const ROOT = path.dirname(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))));`; replace `: path.join(ROOT, 'data', 'storage', node.file_path);` with `: path.join(getDataDir(), 'storage', node.file_path);`.

`server/services/telegram/flow.js`: same import swap and `const ROOT = …` deletion; replace `  return path.join(ROOT, 'data', 'storage');` with `  return path.join(getDataDir(), 'storage');`. If the comment line just above the deleted `ROOT` line (line 23–24, «Корень проекта считаем…») now describes nothing, delete it too.

`server/services/telegram/media.js`: same import swap and `const ROOT = …` deletion; replace `  const baseDir = path.resolve(ROOT, 'data', 'storage', MEDIA_BUCKET);` with `  const baseDir = path.resolve(getDataDir(), 'storage', MEDIA_BUCKET);`.

Then check nothing else still uses `ROOT` or `fileURLToPath` in those four files:
```bash
grep -nE "\bROOT\b|fileURLToPath" server/services/telegram/crypto.js server/services/telegram/deeplinks.js server/services/telegram/flow.js server/services/telegram/media.js
```
Expected: no output.

- [ ] **Step 10: Run the new test and the whole suite**

```bash
node --experimental-vm-modules --test server/data-dir.test.js
npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"
```
Expected: data-dir 4/4 pass; whole suite `ℹ fail 0`.

- [ ] **Step 11: Smoke-test the env var**

```bash
D="C:/Users/user/AppData/Local/Temp/claude/s/861449069668/scratchpad/datadir-smoke"
rm -rf "$D"; mkdir -p "$D"
(EASYMED_DATA_DIR="$D" PORT=9123 SITE_PORT=0 LIS_ENABLED=0 timeout 8 node server/index.js; true) | head -5
ls "$D"
```
Expected: banner `http://localhost:9123`; `easymed.db` (+ `-wal`/`-shm`) created in the scratch folder, not in `data\`.

- [ ] **Step 12: Commit**

```bash
git add server/data-dir.js server/data-dir.test.js server/updater/exit-codes.js server/index.js server/app.js server/site/app.js server/services/telegram/crypto.js server/services/telegram/deeplinks.js server/services/telegram/flow.js server/services/telegram/media.js
git commit -m "One data folder for every version (EASYMED_DATA_DIR)

Seven files built data paths from their own location; in versions\\<v>\\ that
would give each version its own empty database. Port-in-use now exits 3.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Versions and canonical JSON

**Files:**
- Create: `server/updater/versions.js`, `server/updater/versions.test.js`, `server/updater/canonical.js`, `server/updater/canonical.test.js`

- [ ] **Step 1: Write the failing tests**

`server/updater/versions.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isPlainVersion, sortVersionsDesc } from './versions.js';

test('compareVersions compares numerically per segment', () => {
  assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
  assert.equal(compareVersions('2.9.0', '2.10.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
});

test('isPlainVersion accepts only X.Y.Z', () => {
  for (const ok of ['0.1.0', '1.2.3', '10.20.30']) assert.equal(isPlainVersion(ok), true, ok);
  for (const bad of ['v1.2.3', '1.2', '1.2.3-rc', '', null, undefined, '1.2.3.4', ' 1.2.3']) {
    assert.equal(isPlainVersion(bad), false, String(bad));
  }
});

test('sortVersionsDesc: newest first, non-versions dropped', () => {
  assert.deepEqual(sortVersionsDesc(['1.0.0', '1.10.0', 'x', '1.2.0', '1.2.0.tmp']), ['1.10.0', '1.2.0', '1.0.0']);
});
```

`server/updater/canonical.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical } from './canonical.js';

test('canonical sorts keys at every depth and drops undefined', () => {
  assert.equal(canonical({ b: 1, a: [1, { d: 2, c: 3 }], u: undefined }), '{"a":[1,{"c":3,"d":2}],"b":1}');
});

test('canonical gives the same text for the same data in any key order', () => {
  assert.equal(canonical({ x: 1, y: 'é' }), canonical({ y: 'é', x: 1 }));
});
```

- [ ] **Step 2: Run them — expect failure**

Run: `node --experimental-vm-modules --test server/updater/versions.test.js server/updater/canonical.test.js`
Expected: FAIL, modules not found.

- [ ] **Step 3: Create `server/updater/versions.js`**

```js
// UPDATER_V1 — release versions are plain X.Y.Z, compared number by number:
// "2.10.0" is newer than "2.9.0" (a string compare gets this backwards).
export const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export function isPlainVersion(v) {
  return typeof v === 'string' && VERSION_RE.test(v);
}

/** -1, 0 or 1. Never throws; a malformed segment counts as 0. */
export function compareVersions(a, b) {
  const pa = String(a ?? '').split('.').map((s) => Number(s) || 0);
  const pb = String(b ?? '').split('.').map((s) => Number(s) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Plain versions only, newest first. */
export function sortVersionsDesc(list) {
  return [...list].filter(isPlainVersion).sort((a, b) => compareVersions(b, a));
}
```

- [ ] **Step 4: Create `server/updater/canonical.js`**

```js
// UPDATER_V1 — the exact bytes a release signature covers. Same rules as the
// easymed reference (server/services/control/canonical.js): keys sorted at every
// depth, undefined dropped, primitives via JSON.stringify. The signer
// (scripts/build-bundle.mjs) and the verifier (manifest.js) both use this one
// function, so they can never disagree about the text.
export function canonical(value) {
  if (Array.isArray(value)) {
    return '[' + value.map((item) => (item === undefined ? 'null' : canonical(item))).join(',') + ']';
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
```

- [ ] **Step 5: Run the tests — expect pass**

Run: `node --experimental-vm-modules --test server/updater/versions.test.js server/updater/canonical.test.js`
Expected: 5 pass, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add server/updater/versions.js server/updater/versions.test.js server/updater/canonical.js server/updater/canonical.test.js
git commit -m "Updater: version compare and canonical JSON

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Signed release manifest

**Files:**
- Create: `server/updater/manifest.js`, `server/updater/manifest.test.js`

- [ ] **Step 1: Write the failing test** — `server/updater/manifest.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { makePayload, signManifest, verifyManifest, verifyTarball } from './manifest.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const SHA = 'a'.repeat(64);
const payload = (over = {}) => ({
  ...makePayload({ version: '1.3.0', minFrom: '1.0.0', sha256: SHA, size: 10, createdAt: '2026-12-21T00:00:00Z', notes: 'n' }),
  ...over,
});
const signed = (p = payload(), key = privateKey) => JSON.stringify(signManifest(p, key));
const opts = { publicKey, installedVersion: '1.2.0' };

test('a manifest signed with the release key is accepted', () => {
  const r = verifyManifest(signed(), opts);
  assert.equal(r.ok, true);
  assert.equal(r.payload.version, '1.3.0');
});

test('tampering with any signed field breaks the signature', () => {
  const doc = JSON.parse(signed());
  doc.payload.version = '9.9.9';
  assert.deepEqual(verifyManifest(JSON.stringify(doc), opts), { ok: false, reason: 'bad_signature' });
});

test('a manifest signed with another key is refused', () => {
  assert.equal(verifyManifest(signed(payload(), other.privateKey), opts).reason, 'bad_signature');
});

test('garbage is malformed, never a throw', () => {
  for (const raw of ['', 'not json', '[]', '{}', JSON.stringify({ payload: {}, sig: '!!' }), null]) {
    assert.equal(verifyManifest(raw, opts).reason, 'malformed', String(raw));
  }
});

test('signed but wrongly shaped payloads are malformed', () => {
  for (const over of [{ kind: 'other' }, { v: 2 }, { version: 'v1.3.0' }, { sha256: 'xyz' }, { size: 0 }, { min_from: '' }]) {
    assert.equal(verifyManifest(signed(payload(over)), opts).reason, 'malformed', JSON.stringify(over));
  }
});

test('not newer than installed, or installed below min_from, is refused', () => {
  assert.equal(verifyManifest(signed(), { publicKey, installedVersion: '1.3.0' }).reason, 'not_newer');
  assert.equal(verifyManifest(signed(payload({ min_from: '1.2.5' })), opts).reason, 'min_from');
});

test('installedVersion null (first install) skips the version checks', () => {
  assert.equal(verifyManifest(signed(), { publicKey, installedVersion: null }).ok, true);
});

test('no key means no update', () => {
  assert.equal(verifyManifest(signed(), { publicKey: null, installedVersion: '1.2.0' }).reason, 'no_key');
});

test('a UTF-8 BOM in front of the manifest is tolerated', () => {
  assert.equal(verifyManifest('\uFEFF' + signed(), opts).ok, true);
});

test('verifyTarball checks size and sha256', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chilla-tar-'));
  const f = path.join(dir, 'a.tar.gz');
  fs.writeFileSync(f, 'hello tar!');   // 10 bytes
  const sha = createHash('sha256').update('hello tar!').digest('hex');
  assert.deepEqual(await verifyTarball(f, { size: 10, sha256: sha }), { ok: true });
  assert.equal((await verifyTarball(f, { size: 11, sha256: sha })).reason, 'bad_size');
  assert.equal((await verifyTarball(f, { size: 10, sha256: 'b'.repeat(64) })).reason, 'bad_hash');
  assert.equal((await verifyTarball(path.join(dir, 'none'), { size: 10, sha256: sha })).reason, 'missing_tar');
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/manifest.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `server/updater/manifest.js`**

```js
import fs from 'node:fs';
import { createHash, sign, verify } from 'node:crypto';
import { canonical } from './canonical.js';
import { compareVersions, isPlainVersion } from './versions.js';

// UPDATER_V1 — chilla-X.Y.Z.manifest.json: { payload, sig }.
// sig = base64 Ed25519 over canonical(payload). Signed by scripts/build-bundle.mjs
// in CI with CHILLA_RELEASE_KEY; verified here with the compiled-in public key.
// NOTHING in the payload is trusted before the signature check.
export const MANIFEST_KIND = 'chilla-release';
export const MANIFEST_V = 1;
export const MAX_MANIFEST_BYTES = 64 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const malformed = { ok: false, reason: 'malformed' };

export function makePayload({ version, minFrom, sha256, size, createdAt, notes = '' }) {
  return {
    kind: MANIFEST_KIND,
    v: MANIFEST_V,
    version,
    min_from: minFrom,
    sha256,
    size,
    created_at: createdAt,
    notes: String(notes).slice(0, 1000),
  };
}

export function signManifest(payload, privateKey) {
  const sig = sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey).toString('base64');
  return { payload, sig };
}

/**
 * Never throws.
 * @param {string|Buffer|null} raw manifest file contents
 * @param {{publicKey: import('node:crypto').KeyObject|null, installedVersion: string|null}} opts
 *   installedVersion null = first install: skip the newer/min_from checks.
 * @returns {{ok:true, payload:object} | {ok:false, reason:'malformed'|'no_key'|'bad_signature'|'not_newer'|'min_from'}}
 */
export function verifyManifest(raw, { publicKey, installedVersion }) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) return malformed;
  let doc;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return malformed; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return malformed;
  const { payload, sig } = doc;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return malformed;
  if (typeof sig !== 'string' || !BASE64_RE.test(sig)) return malformed;
  if (!publicKey) return { ok: false, reason: 'no_key' };

  let good = false;
  try {
    good = verify(null, Buffer.from(canonical(payload), 'utf8'), publicKey, Buffer.from(sig, 'base64'));
  } catch {
    return malformed;
  }
  if (!good) return { ok: false, reason: 'bad_signature' };

  if (payload.kind !== MANIFEST_KIND || payload.v !== MANIFEST_V) return malformed;
  if (!isPlainVersion(payload.version) || !isPlainVersion(payload.min_from)) return malformed;
  if (typeof payload.sha256 !== 'string' || !SHA256_RE.test(payload.sha256)) return malformed;
  if (!Number.isInteger(payload.size) || payload.size <= 0) return malformed;

  if (installedVersion) {
    if (compareVersions(payload.version, installedVersion) <= 0) return { ok: false, reason: 'not_newer' };
    if (compareVersions(installedVersion, payload.min_from) < 0) return { ok: false, reason: 'min_from' };
  }
  return { ok: true, payload };
}

/** Size, then a streamed sha256 (never reads the whole bundle into memory). Never throws. */
export async function verifyTarball(tarPath, payload) {
  let st;
  try { st = fs.statSync(tarPath); } catch { return { ok: false, reason: 'missing_tar' }; }
  if (st.size !== payload.size) return { ok: false, reason: 'bad_size' };
  try {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(tarPath)) hash.update(chunk);
    if (hash.digest('hex') !== payload.sha256) return { ok: false, reason: 'bad_hash' };
  } catch {
    return { ok: false, reason: 'missing_tar' };
  }
  return { ok: true };
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/manifest.test.js`
Expected: 10 pass, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add server/updater/manifest.js server/updater/manifest.test.js
git commit -m "Updater: signed release manifest and tarball check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Layout paths, the `current` junction, state file, log

**Files:**
- Create: `server/updater/paths.js`, `server/updater/junction.js`, `server/updater/junction.test.js`, `server/updater/state.js`, `server/updater/state.test.js`, `server/updater/log.js`, `server/updater/testkit.js`

- [ ] **Step 1: Create `server/updater/paths.js`** (plain data, tested through the others)

```js
import path from 'node:path';

// UPDATER_V1 — every path of an installed Chilla folder, from its root:
//   EasyMed.cmd  recover.cmd  runtime\node.exe  versions\<v>\  current -> versions\<v>
//   update-tmp\ (downloads in flight)  data\ (shared by every version)
export function layout(root) {
  const r = path.resolve(root);
  const dataDir = path.join(r, 'data');
  return {
    root: r,
    versionsDir: path.join(r, 'versions'),
    current: path.join(r, 'current'),
    tmpDir: path.join(r, 'update-tmp'),
    dataDir,
    dbFile: path.join(dataDir, 'easymed.db'),
    backupsDir: path.join(dataDir, 'backups'),
    stateFile: path.join(dataDir, 'update-state.json'),
    logFile: path.join(dataDir, 'update.log'),
    configFile: path.join(dataDir, 'update.json'),
  };
}
```

- [ ] **Step 2: Create `server/updater/testkit.js`** (fixtures; excluded from the bundle in Task 15)

```js
// UPDATER_V1 — fixtures for the updater tests ONLY. Never shipped: build-bundle.mjs
// excludes this file, and make-setup.mjs does not copy it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { layout } from './paths.js';

export function tmpDir(prefix = 'chilla-upd-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function keys() {
  return generateKeyPairSync('ed25519');
}

/** A folder that passes isUsableVersionDir(dir, version). */
export function writeVersionTree(dir, version, { indexJs = 'console.log("ok");\n' } = {}) {
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'index.js'), indexJs);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'easymed-chilla', version }) + '\n');
}

/** An installed layout in a temp folder: versions\<v> for each version, current -> `current`. */
export function makeInstall({ versions = ['1.0.0'], current = '1.0.0' } = {}) {
  const L = layout(tmpDir());
  for (const v of versions) writeVersionTree(path.join(L.versionsDir, v), v);
  fs.mkdirSync(L.dataDir, { recursive: true });
  fs.symlinkSync(path.join(L.versionsDir, current), L.current, 'junction');
  return L;
}
```

- [ ] **Step 3: Write the failing tests**

`server/updater/junction.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeInstall } from './testkit.js';
import { readCurrent, pointCurrent, removeCurrentLink, listVersions } from './junction.js';

test('readCurrent names the version current points at', () => {
  assert.equal(readCurrent(makeInstall()), '1.0.0');
});

test('pointCurrent moves the junction and never touches the version folders', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  pointCurrent(L, '1.1.0');
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(fs.existsSync(path.join(L.current, 'package.json')), 'current leads into 1.1.0');
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')), '1.0.0 intact');
  pointCurrent(L, '1.0.0');
  assert.equal(readCurrent(L), '1.0.0');
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.1.0', 'server', 'index.js')), '1.1.0 intact');
});

test('pointCurrent refuses a folder that is not a version, and leaves current alone', () => {
  const L = makeInstall();
  assert.throws(() => pointCurrent(L, '9.9.9'), /not a version folder/);
  assert.equal(readCurrent(L), '1.0.0');
});

test('removeCurrentLink removes only the link', () => {
  const L = makeInstall();
  removeCurrentLink(L);
  assert.equal(readCurrent(L), null);
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')));
  removeCurrentLink(L);   // a second call is a no-op
});

test('listVersions: newest first, only X.Y.Z folders', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.10.0', '1.2.0'] });
  fs.mkdirSync(path.join(L.versionsDir, '1.3.0.tmp'));
  fs.mkdirSync(path.join(L.versionsDir, 'junk'));
  assert.deepEqual(listVersions(L), ['1.10.0', '1.2.0', '1.0.0']);
});
```

`server/updater/state.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { readState, writeState, updateState } from './state.js';

const DEFAULTS = { pending: null, bad: [], last: null, notified: {} };

test('missing or broken state reads as defaults', () => {
  const f = path.join(tmpDir(), 'state.json');
  assert.deepEqual(readState(f), DEFAULTS);
  fs.writeFileSync(f, 'garbage');
  assert.deepEqual(readState(f), DEFAULTS);
  fs.writeFileSync(f, '[1,2]');
  assert.deepEqual(readState(f), DEFAULTS);
});

test('write then read round-trips, without a BOM and without temp files left', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  writeState(f, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', healthy: false }, bad: ['0.9.0'] });
  const back = readState(f);
  assert.equal(back.pending.to, '1.1.0');
  assert.deepEqual(back.bad, ['0.9.0']);
  assert.notEqual(fs.readFileSync(f)[0], 0xef, 'no BOM');
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('a BOM written by another tool is tolerated', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f, '\uFEFF{"bad":["1.0.1"]}');
  assert.deepEqual(readState(f).bad, ['1.0.1']);
});

test('updateState applies a change and saves it', () => {
  const f = path.join(tmpDir(), 'state.json');
  updateState(f, (s) => { s.bad.push('2.0.0'); });
  assert.deepEqual(readState(f).bad, ['2.0.0']);
});
```

- [ ] **Step 4: Run them — expect failure**

Run: `node --experimental-vm-modules --test server/updater/junction.test.js server/updater/state.test.js`
Expected: FAIL, `junction.js` / `state.js` not found.

- [ ] **Step 5: Create `server/updater/junction.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import { isPlainVersion, sortVersionsDesc } from './versions.js';

// UPDATER_V1 — `current` is a directory junction to versions\<v>. Node creates
// and removes junctions without elevation (verified by the easymed reference,
// docs/plans/2026-08-24-node-native-updates.md there).

/** The version `current` points at, or null if it is missing/broken/not a link. */
export function readCurrent(L) {
  try {
    const target = String(fs.readlinkSync(L.current)).replace(/[\\/]+$/, '');
    const v = path.basename(target);
    return isPlainVersion(v) ? v : null;
  } catch {
    return null;
  }
}

/** Remove the junction itself. NEVER recursive: that could walk into a version folder. */
export function removeCurrentLink(L) {
  try {
    fs.unlinkSync(L.current);
    return;
  } catch (e) {
    if (e.code === 'ENOENT') return;
    if (e.code !== 'EPERM' && e.code !== 'EISDIR') throw e;
  }
  fs.rmdirSync(L.current);   // removes a junction; throws ENOTEMPTY on a real folder
}

export function pointCurrent(L, version) {
  const target = path.join(L.versionsDir, String(version));
  if (!isPlainVersion(version) || !fs.existsSync(path.join(target, 'server', 'index.js'))) {
    throw new Error('not a version folder: ' + target);
  }
  removeCurrentLink(L);
  fs.symlinkSync(target, L.current, 'junction');
}

/** Folder names under versions\ that are plain X.Y.Z, newest first. */
export function listVersions(L) {
  let names = [];
  try {
    names = fs.readdirSync(L.versionsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* no versions folder yet */ }
  return sortVersionsDesc(names);
}
```

- [ ] **Step 6: Create `server/updater/state.js`**

```js
import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — data\update-state.json:
//   pending  { from, to, backup, at, healthy:false } while a switch is unconfirmed
//   bad      versions that failed here; never staged or applied again
//   last     { ok, from, to, at, reason? } — the latest outcome
//   notified { "<key>": "YYYY-MM-DD" } — once-a-day Telegram dedupe
// Written atomically (temp + rename), UTF-8 without BOM.
const defaults = () => ({ pending: null, bad: [], last: null, notified: {} });

export function readState(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return defaults(); }
  let v;
  try { v = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { return defaults(); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return defaults();
  return {
    pending: v.pending && typeof v.pending === 'object' && !Array.isArray(v.pending) ? v.pending : null,
    bad: Array.isArray(v.bad) ? v.bad.filter((x) => typeof x === 'string') : [],
    last: v.last && typeof v.last === 'object' && !Array.isArray(v.last) ? v.last : null,
    notified: v.notified && typeof v.notified === 'object' && !Array.isArray(v.notified) ? v.notified : {},
  };
}

export function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function updateState(file, change) {
  const s = readState(file);
  change(s);
  writeState(file, s);
  return s;
}
```

- [ ] **Step 7: Create `server/updater/log.js`**

```js
import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — one line per event in data\update.log. Logging never breaks updating.
export function makeLogger(file, { echo = true } = {}) {
  return function log(message) {
    if (echo) console.log('[updater] ' + message);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8');
    } catch { /* disk full or read-only: say nothing, keep going */ }
  };
}
```

- [ ] **Step 8: Run the tests — expect pass**

Run: `node --experimental-vm-modules --test server/updater/junction.test.js server/updater/state.test.js`
Expected: 9 pass, 0 fail.

- [ ] **Step 9: Commit**

```bash
git add server/updater/paths.js server/updater/testkit.js server/updater/junction.js server/updater/junction.test.js server/updater/state.js server/updater/state.test.js server/updater/log.js
git commit -m "Updater: install layout, current junction, state file, log

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Owner's Telegram config, notify, morning window

**Files:**
- Create: `server/updater/config.js`, `server/updater/config.test.js`, `server/updater/notify.js`, `server/updater/notify.test.js`, `server/updater/schedule.js`, `server/updater/schedule.test.js`

- [ ] **Step 1: Write the failing tests**

`server/updater/config.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { readUpdateConfig, writeUpdateConfig } from './config.js';

test('update.json with a token and chat id gives a telegram config', () => {
  const f = path.join(tmpDir(), 'update.json');
  writeUpdateConfig(f, { token: '123:abc', chatId: 456 });
  assert.deepEqual(readUpdateConfig(f), { telegram: { token: '123:abc', chatId: '456' } });
});

test('missing, broken or incomplete update.json means no telegram', () => {
  const f = path.join(tmpDir(), 'update.json');
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
  fs.writeFileSync(f, 'nope');
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
  fs.writeFileSync(f, JSON.stringify({ telegram: { token: '123:abc' } }));
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
});
```

`server/updater/notify.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { notify } from './notify.js';

const cfg = { telegram: { token: '123:abc', chatId: '42' } };

test('notify posts the text to the owner chat through the bot API', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
  assert.equal(await notify(cfg, 'hello', { fetchImpl }), true);
  assert.equal(calls[0].url, 'https://api.telegram.org/bot123:abc/sendMessage');
  assert.equal(calls[0].body.chat_id, '42');
  assert.equal(calls[0].body.text, 'hello');
});

test('without a telegram config nothing is sent', async () => {
  const fetchImpl = async () => { throw new Error('must not be called'); };
  assert.equal(await notify({ telegram: null }, 'x', { fetchImpl }), false);
});

test('notify never throws', async () => {
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => { throw new Error('offline'); } }), false);
  assert.equal(await notify(cfg, 'x', { fetchImpl: async () => ({ ok: false }) }), false);
});
```

`server/updater/schedule.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { inMorningWindow, localDay } from './schedule.js';

const at = (h, m) => new Date(2026, 11, 21, h, m);

test('the morning window is 07:30 up to (not including) 08:00, local time', () => {
  assert.equal(inMorningWindow(at(7, 29)), false);
  assert.equal(inMorningWindow(at(7, 30)), true);
  assert.equal(inMorningWindow(at(7, 59)), true);
  assert.equal(inMorningWindow(at(8, 0)), false);
  assert.equal(inMorningWindow(at(19, 45)), false);
});

test('localDay is the local calendar date', () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});
```

- [ ] **Step 2: Run them — expect failure**

Run: `node --experimental-vm-modules --test server/updater/config.test.js server/updater/notify.test.js server/updater/schedule.test.js`
Expected: FAIL, modules not found.

- [ ] **Step 3: Create `server/updater/config.js`**

```js
import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — where releases come from (fixed: this program exists for one clinic)
// and data\update.json, written by setup: the OWNER's Telegram bot, not the
// clinic's patient bot, so reports go out even when the server is down.
export const REPO = 'sadyko/chilla-uyi';
export const GITHUB_API = 'https://api.github.com';

export function readUpdateConfig(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const t = v && v.telegram;
    const chat = t && (typeof t.chat_id === 'string' || typeof t.chat_id === 'number') ? String(t.chat_id) : '';
    if (t && typeof t.token === 'string' && t.token && chat) return { telegram: { token: t.token, chatId: chat } };
  } catch { /* missing or broken: no reports */ }
  return { telegram: null };
}

export function writeUpdateConfig(file, { token, chatId }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ telegram: { token: String(token), chat_id: String(chatId) } }, null, 2) + '\n', 'utf8');
}
```

- [ ] **Step 4: Create `server/updater/notify.js`**

```js
// UPDATER_V1 — one Telegram message to the owner. Plain text (no HTML parsing),
// capped, 10 s timeout. NEVER throws and never logs the token.
const TELEGRAM_API = 'https://api.telegram.org';

export async function notify(config, text, { fetchImpl = globalThis.fetch, apiBase = TELEGRAM_API, timeoutMs = 10000 } = {}) {
  if (!config || !config.telegram) return false;
  try {
    const res = await fetchImpl(`${apiBase}/bot${config.telegram.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: config.telegram.chatId, text: String(text).slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}
```

- [ ] **Step 5: Create `server/updater/schedule.js`**

```js
// UPDATER_V1 — a PC that stays on switches versions only in this quiet half hour.
// (A PC that was off updates at start-up instead, before the server runs.)
export const WINDOW_START_MIN = 7 * 60 + 30;
export const WINDOW_END_MIN = 8 * 60;

export function inMorningWindow(date) {
  const m = date.getHours() * 60 + date.getMinutes();
  return m >= WINDOW_START_MIN && m < WINDOW_END_MIN;
}

export function localDay(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
```

- [ ] **Step 6: Run the tests — expect pass**

Run: `node --experimental-vm-modules --test server/updater/config.test.js server/updater/notify.test.js server/updater/schedule.test.js`
Expected: 7 pass, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add server/updater/config.js server/updater/config.test.js server/updater/notify.js server/updater/notify.test.js server/updater/schedule.js server/updater/schedule.test.js
git commit -m "Updater: owner Telegram reports and the 07:30-08:00 window

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Tar

**Files:**
- Create: `server/updater/tar.js`, `server/updater/tar.test.js`

- [ ] **Step 1: Write the failing test** — `server/updater/tar.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { packFiles, unpack, tarCommand } from './tar.js';

test('on Windows the System32 tar is used, never whichever tar PATH finds', { skip: process.platform !== 'win32' }, () => {
  assert.match(tarCommand().exe, /System32[\\/]tar\.exe$/i);
});

test('packFiles + unpack round-trip exactly the listed files', () => {
  const src = tmpDir();
  fs.mkdirSync(path.join(src, 'server'));
  fs.writeFileSync(path.join(src, 'server', 'index.js'), 'x');
  fs.writeFileSync(path.join(src, 'secret.txt'), 'must not ship');
  const out = tmpDir();
  const list = path.join(out, 'list.txt');
  fs.writeFileSync(list, 'server/index.js\n');
  const tarPath = path.join(out, 'b.tar.gz');
  packFiles({ cwd: src, listFile: list, outFile: tarPath });
  const dest = path.join(tmpDir(), 'v');
  unpack({ tarPath, destDir: dest });
  assert.equal(fs.readFileSync(path.join(dest, 'server', 'index.js'), 'utf8'), 'x');
  assert.equal(fs.existsSync(path.join(dest, 'secret.txt')), false);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/tar.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `server/updater/tar.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// UPDATER_V1 — which tar, explicitly. Windows ships bsdtar in System32 (handles
// C:\ paths natively). Git Bash's GNU tar reads "C:" in a path as a remote host
// unless given --force-local. Which one "tar" means depends on PATH order, so it
// is never left to PATH (lesson from the easymed reference, bundle.js).
export function tarCommand() {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (process.platform === 'win32' && fs.existsSync(sys)) return { exe: sys, extra: [] };
  return { exe: 'tar', extra: ['--force-local'] };
}

/** Gzipped tar of the files named (one relative POSIX path per line) in listFile. Paths absolute. */
export function packFiles({ cwd, listFile, outFile }) {
  const { exe, extra } = tarCommand();
  execFileSync(exe, [...extra, '-czf', path.resolve(outFile), '-C', path.resolve(cwd), '-T', path.resolve(listFile)], {
    stdio: 'pipe', windowsHide: true,
  });
}

export function unpack({ tarPath, destDir }) {
  fs.mkdirSync(destDir, { recursive: true });
  const { exe, extra } = tarCommand();
  execFileSync(exe, [...extra, '-xzf', path.resolve(tarPath), '-C', path.resolve(destDir)], {
    stdio: 'pipe', windowsHide: true, timeout: 5 * 60 * 1000,
  });
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/tar.test.js`
Expected: 2 pass, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add server/updater/tar.js server/updater/tar.test.js
git commit -m "Updater: pack and unpack with System32 tar

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: GitHub release lookup and download

**Files:**
- Create: `server/updater/github.js`, `server/updater/github.test.js`
- Modify: `server/updater/testkit.js` (add `makeRelease`, `fakeGithub`)

- [ ] **Step 1: Add release fixtures to `server/updater/testkit.js`**

Add these imports at the top of the file (next to the existing ones):
```js
import http from 'node:http';
import { createHash } from 'node:crypto';
import { makePayload, signManifest } from './manifest.js';
import { packFiles } from './tar.js';
import { assetNames } from './github.js';
```
Append at the end of the file:
```js
/** chilla-<v>.tar.gz + its signed manifest, like CI makes them. */
export function makeRelease({ version, privateKey, outDir = tmpDir('chilla-rel-'), minFrom = '1.0.0', notes = '' }) {
  const src = tmpDir('chilla-src-');
  writeVersionTree(src, version);
  const names = assetNames(version);
  const list = path.join(outDir, 'list.txt');
  fs.writeFileSync(list, 'server/index.js\npackage.json\n');
  const tarPath = path.join(outDir, names.tar);
  packFiles({ cwd: src, listFile: list, outFile: tarPath });
  const bytes = fs.readFileSync(tarPath);
  const payload = makePayload({
    version, minFrom, notes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    createdAt: '2026-12-21T00:00:00Z',
  });
  const manifestPath = path.join(outDir, names.manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(signManifest(payload, privateKey)));
  return { tarPath, manifestPath, payload };
}

/** A local stand-in for api.github.com and its download host. */
export async function fakeGithub({ repo = 'sadyko/chilla-uyi' } = {}) {
  const state = { latest: null, status: 200, files: new Map(), requests: [] };
  const server = http.createServer((req, res) => {
    state.requests.push(req.url);
    if (req.url === `/repos/${repo}/releases/latest`) {
      if (state.status !== 200) { res.writeHead(state.status); res.end(); return; }
      if (!state.latest) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.latest));
      return;
    }
    const file = state.files.get(req.url);
    if (!file) { res.writeHead(404); res.end(); return; }
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Length': body.length });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    state,
    /** Make `rel` (from makeRelease) the latest release. */
    publish(rel) {
      const n = assetNames(rel.payload.version);
      state.files.set(`/dl/${n.tar}`, rel.tarPath);
      state.files.set(`/dl/${n.manifest}`, rel.manifestPath);
      state.latest = {
        tag_name: 'v' + rel.payload.version, draft: false, prerelease: false,
        assets: [
          { name: n.tar, browser_download_url: `${base}/dl/${n.tar}` },
          { name: n.manifest, browser_download_url: `${base}/dl/${n.manifest}` },
        ],
      };
    },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
```

- [ ] **Step 2: Write the failing test** — `server/updater/github.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeGithub, tmpDir } from './testkit.js';
import { pickRelease, fetchLatestRelease, downloadToFile, assetNames } from './github.js';

const REPO = 'sadyko/chilla-uyi';
const good = {
  tag_name: 'v1.3.0', draft: false, prerelease: false,
  assets: [
    { name: 'chilla-1.3.0.tar.gz', browser_download_url: 'https://x/t' },
    { name: 'chilla-1.3.0.manifest.json', browser_download_url: 'https://x/m' },
  ],
};

test('assetNames are chilla-<v>.tar.gz and chilla-<v>.manifest.json', () => {
  assert.deepEqual(assetNames('1.3.0'), { tar: 'chilla-1.3.0.tar.gz', manifest: 'chilla-1.3.0.manifest.json' });
});

test('pickRelease finds both assets of a vX.Y.Z release', () => {
  assert.deepEqual(pickRelease(good), { ok: true, release: { version: '1.3.0', tarUrl: 'https://x/t', manifestUrl: 'https://x/m' } });
});

test('pickRelease refuses drafts, odd tags, missing assets and junk', () => {
  assert.equal(pickRelease({ ...good, draft: true }).reason, 'no_release');
  assert.equal(pickRelease({ ...good, prerelease: true }).reason, 'no_release');
  assert.equal(pickRelease({ ...good, tag_name: 'chilla-1' }).reason, 'bad_tag');
  assert.equal(pickRelease({ ...good, assets: good.assets.slice(0, 1) }).reason, 'missing_assets');
  assert.equal(pickRelease(null).reason, 'bad_reply');
});

test('fetchLatestRelease: 404 is "no release", 500 is an http error', async () => {
  const gh = await fakeGithub();
  try {
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base })).reason, 'no_release');
    gh.state.status = 500;
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base })).reason, 'http_500');
  } finally { await gh.close(); }
});

test('fetchLatestRelease: an unreachable host is a network failure', async () => {
  assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: 'http://127.0.0.1:9', timeoutMs: 3000 })).reason, 'network');
});

test('downloadToFile saves the body and enforces the size cap', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.alloc(5000, 7));
  gh.state.files.set('/dl/x.bin', src);
  try {
    const dest = path.join(dir, 'out.bin');
    assert.deepEqual(await downloadToFile(`${gh.base}/dl/x.bin`, dest, { maxBytes: 10000, timeoutMs: 5000 }), { ok: true, bytes: 5000 });
    assert.equal(fs.statSync(dest).size, 5000);
    assert.equal((await downloadToFile(`${gh.base}/dl/x.bin`, path.join(dir, 's.bin'), { maxBytes: 100, timeoutMs: 5000 })).reason, 'too_large');
    assert.equal((await downloadToFile(`${gh.base}/dl/none`, path.join(dir, 'n.bin'), { maxBytes: 100, timeoutMs: 5000 })).reason, 'http_404');
  } finally { await gh.close(); }
});
```

- [ ] **Step 3: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/github.test.js`
Expected: FAIL, `github.js` not found.

- [ ] **Step 4: Create `server/updater/github.js`**

```js
import fs from 'node:fs';
import { isPlainVersion } from './versions.js';

// UPDATER_V1 — the public repo's latest release, read anonymously (60 requests
// per hour per IP; the updater uses at most 5). No token: a clinic PC never holds
// GitHub credentials. Trust comes from the signature, not from GitHub.
const UA = 'easymed-chilla-updater';

export function assetNames(version) {
  return { tar: `chilla-${version}.tar.gz`, manifest: `chilla-${version}.manifest.json` };
}

/** GitHub's release JSON -> { version, tarUrl, manifestUrl }. Never throws. */
export function pickRelease(body) {
  if (!body || typeof body !== 'object') return { ok: false, reason: 'bad_reply' };
  if (body.draft || body.prerelease) return { ok: false, reason: 'no_release' };
  const tag = String(body.tag_name || '');
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  if (!isPlainVersion(version)) return { ok: false, reason: 'bad_tag' };
  const names = assetNames(version);
  const assets = Array.isArray(body.assets) ? body.assets : [];
  const find = (n) => assets.find((a) => a && a.name === n && typeof a.browser_download_url === 'string');
  const tar = find(names.tar);
  const manifest = find(names.manifest);
  if (!tar || !manifest) return { ok: false, reason: 'missing_assets' };
  return { ok: true, release: { version, tarUrl: tar.browser_download_url, manifestUrl: manifest.browser_download_url } };
}

export async function fetchLatestRelease({ repo, apiBase, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  let res;
  try {
    res = await fetchImpl(`${apiBase}/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, reason: 'network', detail: e && e.message };
  }
  if (res.status === 404) return { ok: false, reason: 'no_release' };
  if (!res.ok) return { ok: false, reason: 'http_' + res.status };
  let body;
  try { body = await res.json(); } catch { return { ok: false, reason: 'bad_reply' }; }
  return pickRelease(body);
}

/**
 * Streamed download, capped at maxBytes, bounded by timeoutMs (the whole body).
 * Never throws: { ok:true, bytes } or { ok:false, reason:'network'|'http_<n>'|'too_large'|'disk' }.
 */
export async function downloadToFile(url, dest, { fetchImpl = globalThis.fetch, maxBytes, timeoutMs }) {
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { 'User-Agent': UA, Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, reason: 'network', detail: e && e.message };
  }
  if (!res.ok || !res.body) return { ok: false, reason: 'http_' + res.status };
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: 'too_large' };

  const out = fs.createWriteStream(dest);
  let writeErr = null;
  out.on('error', (e) => { writeErr = e; });
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      if (writeErr) throw writeErr;
      bytes += chunk.length;
      if (bytes > maxBytes) throw Object.assign(new Error('larger than expected'), { code: 'TOO_LARGE' });
      if (!out.write(chunk)) await new Promise((r) => { out.once('drain', r); out.once('error', r); });
    }
    await new Promise((r) => { out.once('error', r); out.end(r); });
    if (writeErr) throw writeErr;
    return { ok: true, bytes };
  } catch (e) {
    out.destroy();
    const reason = e && e.code === 'TOO_LARGE' ? 'too_large' : writeErr ? 'disk' : 'network';
    return { ok: false, reason, detail: e && e.message };
  }
}
```

- [ ] **Step 5: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/github.test.js`
Expected: 6 pass, 0 fail.

- [ ] **Step 6: Commit**

```bash
git add server/updater/github.js server/updater/github.test.js server/updater/testkit.js
git commit -m "Updater: latest GitHub release and capped download

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Stage, switch, roll back, confirm, prune

**Files:**
- Create: `server/updater/apply.js`, `server/updater/apply.test.js`

- [ ] **Step 1: Write the failing test** — `server/updater/apply.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeInstall, makeRelease, fakeGithub, keys } from './testkit.js';
import {
  stageRelease, switchTo, rollbackPending, confirmPending, prune, newestStaged, cleanTmp, isUsableVersionDir, readNotes,
} from './apply.js';
import { readCurrent } from './junction.js';
import { readState, writeState } from './state.js';

const { publicKey, privateKey } = keys();
const quiet = () => {};
const copyBackup = (L) => async (dest) => fs.copyFileSync(L.dbFile, dest);

async function published(version, { signWith = privateKey } = {}) {
  const gh = await fakeGithub();
  const rel = makeRelease({ version, privateKey: signWith });
  gh.publish(rel);
  const [tar, man] = gh.state.latest.assets;
  return { gh, rel, release: { version, tarUrl: tar.browser_download_url, manifestUrl: man.browser_download_url } };
}

test('stageRelease downloads, verifies and unpacks into versions\\<v>, without switching', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    const r = await stageRelease({ L, release, installedVersion: '1.0.0', publicKey, log: quiet });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(fs.existsSync(L.tmpDir), false, 'downloads cleaned up');
  } finally { await gh.close(); }
});

test('a bundle signed with a foreign key is refused and nothing is unpacked', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0', { signWith: keys().privateKey });
  try {
    const r = await stageRelease({ L, release, installedVersion: '1.0.0', publicKey, log: quiet });
    assert.deepEqual([r.ok, r.reason], [false, 'bad_signature']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
  } finally { await gh.close(); }
});

test('a tarball changed after signing is refused', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  fs.appendFileSync(rel.tarPath, 'tamper');
  try {
    const r = await stageRelease({ L, release, installedVersion: '1.0.0', publicKey, log: quiet });
    assert.equal(r.ok, false);
    assert.ok(['download_too_large', 'bad_size', 'bad_hash'].includes(r.reason), r.reason);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
  } finally { await gh.close(); }
});

test('too little disk space: the bundle is not downloaded', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    const r = await stageRelease({ L, release, installedVersion: '1.0.0', publicKey, log: quiet, freeBytes: () => 10 });
    assert.equal(r.reason, 'disk_space');
    assert.equal(gh.state.requests.some((u) => u.endsWith('.tar.gz')), false);
  } finally { await gh.close(); }
});

test('switchTo backs up the database, records the pending switch and moves current', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.writeFileSync(L.dbFile, 'DB-1');
  const when = new Date(2026, 11, 21, 7, 31);
  const r = await switchTo({ L, to: '1.1.0', backupDb: copyBackup(L), now: () => when, log: quiet });
  assert.equal(readCurrent(L), '1.1.0');
  assert.equal(path.basename(r.backup), 'before-1.1.0-20261221-0731.db');
  assert.equal(fs.readFileSync(r.backup, 'utf8'), 'DB-1');
  assert.deepEqual(readState(L.stateFile).pending, { from: '1.0.0', to: '1.1.0', backup: r.backup, at: when.toISOString(), healthy: false });
});

test('rollbackPending: old version back, database restored, version marked bad', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.writeFileSync(L.dbFile, 'DB-1');
  await switchTo({ L, to: '1.1.0', backupDb: copyBackup(L), log: quiet });
  fs.writeFileSync(L.dbFile, 'DB-CHANGED-BY-MIGRATION');
  fs.writeFileSync(L.dbFile + '-wal', 'wal');
  const r = rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.from, r.to, r.restored], [true, '1.0.0', '1.1.0', true]);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(fs.readFileSync(L.dbFile, 'utf8'), 'DB-1');
  assert.equal(fs.existsSync(L.dbFile + '-wal'), false);
  const s = readState(L.stateFile);
  assert.equal(s.pending, null);
  assert.deepEqual(s.bad, ['1.1.0']);
  assert.equal(s.last.ok, false);
});

test('rollbackPending does nothing without a pending switch', () => {
  assert.equal(rollbackPending({ L: makeInstall(), log: quiet }).rolledBack, false);
});

test('confirmPending clears a switch that really happened', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  await switchTo({ L, to: '1.1.0', backupDb: copyBackup(L), log: quiet });
  assert.deepEqual(confirmPending({ L, log: quiet }), { confirmed: true, from: '1.0.0', to: '1.1.0' });
  const s = readState(L.stateFile);
  assert.equal(s.pending, null);
  assert.equal(s.last.ok, true);
});

test('confirmPending drops a switch that never took effect', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, { pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', healthy: false }, bad: [], last: null, notified: {} });
  const c = confirmPending({ L, log: quiet });
  assert.deepEqual([c.confirmed, c.stale], [false, true]);
  assert.equal(readState(L.stateFile).pending, null);
});

test('prune keeps current, the two before it, and staged newer versions; drops bad ones', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0'], current: '1.3.0' });
  writeState(L.stateFile, { pending: null, bad: ['1.5.0'], last: null, notified: {} });
  prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.1.0', '1.2.0', '1.3.0', '1.4.0']);
});

test('prune keeps the 3 newest before-*.db backups and nothing else is touched', () => {
  const L = makeInstall();
  fs.mkdirSync(L.backupsDir, { recursive: true });
  for (let i = 1; i <= 5; i++) {
    const f = path.join(L.backupsDir, `before-1.0.${i}-20261221-000${i}.db`);
    fs.writeFileSync(f, String(i));
    fs.utimesSync(f, new Date(2026, 0, i), new Date(2026, 0, i));
  }
  fs.writeFileSync(path.join(L.backupsDir, 'manual.db'), 'keep');
  prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [
    'before-1.0.3-20261221-0003.db', 'before-1.0.4-20261221-0004.db', 'before-1.0.5-20261221-0005.db', 'manual.db',
  ]);
});

test('newestStaged picks the newest usable, not-bad version above installed', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
  assert.equal(newestStaged(L, '1.0.0', []), '1.2.0');
  assert.equal(newestStaged(L, '1.0.0', ['1.2.0']), '1.1.0');
  assert.equal(newestStaged(L, '1.2.0', []), null);
});

test('cleanTmp removes half-finished downloads and unpacks only', () => {
  const L = makeInstall();
  fs.mkdirSync(L.tmpDir, { recursive: true });
  fs.writeFileSync(path.join(L.tmpDir, 'x.tar.gz'), 'partial');
  fs.mkdirSync(path.join(L.versionsDir, '1.1.0.tmp'));
  cleanTmp(L);
  assert.equal(fs.existsSync(L.tmpDir), false);
  assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0.tmp')), false);
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')));
});

test('readNotes reads RELEASE_NOTES.md of a version, capped at 1000 characters', () => {
  const L = makeInstall();
  assert.equal(readNotes(L, '1.0.0'), '');
  fs.writeFileSync(path.join(L.versionsDir, '1.0.0', 'RELEASE_NOTES.md'), '  ' + 'x'.repeat(1500) + '\n');
  assert.equal(readNotes(L, '1.0.0').length, 1000);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/apply.test.js`
Expected: FAIL, `apply.js` not found.

- [ ] **Step 3: Create `server/updater/apply.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import { verifyManifest, verifyTarball } from './manifest.js';
import { downloadToFile } from './github.js';
import { unpack } from './tar.js';
import { readCurrent, pointCurrent, listVersions } from './junction.js';
import { readState, writeState } from './state.js';
import { compareVersions } from './versions.js';

// UPDATER_V1 — the steps that change an installed folder. Each is small and
// tested on its own; flows.js decides when to call them.
export const MAX_BUNDLE_BYTES = 150 * 1024 * 1024;
export const KEEP_VERSIONS = 3;   // current + the two before it
export const KEEP_BACKUPS = 3;

export function isUsableVersionDir(dir, version) {
  try {
    if (!fs.existsSync(path.join(dir, 'server', 'index.js'))) return false;
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version === version;
  } catch {
    return false;
  }
}

/** Leftovers of an interrupted download or unpack. Never touches current or a finished version. */
export function cleanTmp(L) {
  try { fs.rmSync(L.tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  let names = [];
  try { names = fs.readdirSync(L.versionsDir); } catch { /* none */ }
  for (const n of names) {
    if (n.endsWith('.tmp')) { try { fs.rmSync(path.join(L.versionsDir, n), { recursive: true, force: true }); } catch { /* next time */ } }
  }
}

function defaultFreeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return null; }
}

/**
 * Download, verify and unpack `release` into versions\<v>. Never switches, never throws.
 * Order: manifest, signature, disk space, tarball (capped at the signed size), sha256, unpack.
 * @returns {Promise<{ok:true, version:string} | {ok:false, reason:string, detail?:string}>}
 */
export async function stageRelease({ L, release, installedVersion, publicKey, fetchImpl = globalThis.fetch, log, freeBytes = defaultFreeBytes }) {
  const v = release.version;
  const finalDir = path.join(L.versionsDir, v);
  try {
    fs.mkdirSync(L.tmpDir, { recursive: true });
    const manPath = path.join(L.tmpDir, `chilla-${v}.manifest.json`);
    const dlm = await downloadToFile(release.manifestUrl, manPath, { fetchImpl, maxBytes: 64 * 1024, timeoutMs: 15000 });
    if (!dlm.ok) return { ok: false, reason: 'download_manifest_' + dlm.reason, detail: dlm.detail };
    const vm = verifyManifest(fs.readFileSync(manPath), { publicKey, installedVersion });
    if (!vm.ok) return { ok: false, reason: vm.reason };
    const p = vm.payload;
    if (p.version !== v) return { ok: false, reason: 'version_mismatch' };
    if (isUsableVersionDir(finalDir, v)) return { ok: true, version: v };   // staged earlier
    if (p.size > MAX_BUNDLE_BYTES) return { ok: false, reason: 'too_large' };
    const free = freeBytes(L.root);
    if (free !== null && free < p.size * 3) return { ok: false, reason: 'disk_space', detail: `${Math.round(free / 1048576)} MB free` };

    const tarPath = path.join(L.tmpDir, `chilla-${v}.tar.gz`);
    const dlt = await downloadToFile(release.tarUrl, tarPath, { fetchImpl, maxBytes: p.size, timeoutMs: 150000 });
    if (!dlt.ok) return { ok: false, reason: 'download_' + dlt.reason, detail: dlt.detail };
    const vt = await verifyTarball(tarPath, p);
    if (!vt.ok) return { ok: false, reason: vt.reason };

    const tmpDir = finalDir + '.tmp';
    fs.rmSync(tmpDir, { recursive: true, force: true });
    unpack({ tarPath, destDir: tmpDir });
    if (!isUsableVersionDir(tmpDir, v)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      return { ok: false, reason: 'bad_bundle' };
    }
    // A broken leftover of v, never the running version (v is newer than installed).
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, finalDir);
    log(`staged ${v}`);
    return { ok: true, version: v };
  } catch (e) {
    return { ok: false, reason: 'error', detail: e && e.message };
  } finally {
    try { fs.rmSync(L.tmpDir, { recursive: true, force: true }); } catch { /* next time */ }
  }
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/**
 * Database snapshot -> pending switch on disk -> repoint current.
 * backupDb(dest) must write a complete standalone copy (better-sqlite3 db.backup).
 */
export async function switchTo({ L, to, backupDb, now = () => new Date(), log }) {
  const from = readCurrent(L);
  if (!from) throw new Error('current is missing or broken');
  if (!isUsableVersionDir(path.join(L.versionsDir, to), to)) throw new Error('version not staged: ' + to);
  let backup = null;
  if (fs.existsSync(L.dbFile)) {
    fs.mkdirSync(L.backupsDir, { recursive: true });
    backup = path.join(L.backupsDir, `before-${to}-${stamp(now())}.db`);
    await backupDb(backup);
  }
  const s = readState(L.stateFile);
  s.pending = { from, to, backup, at: now().toISOString(), healthy: false };
  writeState(L.stateFile, s);
  pointCurrent(L, to);
  log(`switched ${from} -> ${to}` + (backup ? ` (backup ${path.basename(backup)})` : ''));
  return { from, to, backup };
}

/**
 * The new version died before it ever answered /api/health, so nobody wrote to it:
 * repoint to `from`, put the pre-switch database back, never try `to` again.
 * Only called while the server is NOT running.
 */
export function rollbackPending({ L, log }) {
  const s = readState(L.stateFile);
  const p = s.pending;
  if (!p || p.healthy) return { rolledBack: false };
  pointCurrent(L, p.from);
  let restored = false;
  if (p.backup && fs.existsSync(p.backup)) {
    for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(L.dbFile + ext); } catch { /* not there */ } }
    fs.copyFileSync(p.backup, L.dbFile);
    restored = true;
  }
  if (!s.bad.includes(p.to)) s.bad.push(p.to);
  s.pending = null;
  s.last = { ok: false, from: p.from, to: p.to, at: new Date().toISOString(), reason: 'did not start' };
  writeState(L.stateFile, s);
  log(`rolled back ${p.to} -> ${p.from}` + (restored ? ', database restored' : ''));
  return { rolledBack: true, from: p.from, to: p.to, restored };
}

/** The new server is up and healthy: the switch is final. */
export function confirmPending({ L, log }) {
  const s = readState(L.stateFile);
  const p = s.pending;
  if (!p) return { confirmed: false };
  const cur = readCurrent(L);
  s.pending = null;
  if (cur !== p.to) {
    writeState(L.stateFile, s);
    log(`switch to ${p.to} never took effect; running ${cur}`);
    return { confirmed: false, stale: true };
  }
  s.last = { ok: true, from: p.from, to: p.to, at: new Date().toISOString() };
  writeState(L.stateFile, s);
  log(`confirmed ${p.to}`);
  return { confirmed: true, from: p.from, to: p.to };
}

/** Keep current + 2 older, and newer staged (not bad) versions; keep the 3 newest backups. */
export function prune({ L, log }) {
  const cur = readCurrent(L);
  if (!cur) return;
  const s = readState(L.stateFile);
  const keep = new Set([cur]);
  const all = listVersions(L);
  for (const v of all) {
    if (keep.size >= KEEP_VERSIONS) break;
    if (compareVersions(v, cur) < 0) keep.add(v);
  }
  for (const v of all) {
    if (keep.has(v)) continue;
    if (compareVersions(v, cur) > 0 && !s.bad.includes(v)) continue;   // staged, waiting for the window
    try { fs.rmSync(path.join(L.versionsDir, v), { recursive: true, force: true }); log(`removed old version ${v}`); } catch { /* next time */ }
  }
  let backups = [];
  try {
    backups = fs.readdirSync(L.backupsDir)
      .filter((n) => /^before-.+\.db$/.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(L.backupsDir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  } catch { /* no backups yet */ }
  for (const b of backups.slice(KEEP_BACKUPS)) {
    try { fs.rmSync(path.join(L.backupsDir, b.n), { force: true }); } catch { /* next time */ }
  }
}

/** Newest version folder above `installed` that is complete and not bad, or null. */
export function newestStaged(L, installed, bad = []) {
  for (const v of listVersions(L)) {
    if (compareVersions(v, installed) <= 0) break;
    if (bad.includes(v)) continue;
    if (isUsableVersionDir(path.join(L.versionsDir, v), v)) return v;
  }
  return null;
}

/** RELEASE_NOTES.md shipped inside a version, for the Telegram report. */
export function readNotes(L, version) {
  try { return fs.readFileSync(path.join(L.versionsDir, version, 'RELEASE_NOTES.md'), 'utf8').trim().slice(0, 1000); } catch { return ''; }
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/apply.test.js`
Expected: 14 pass, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add server/updater/apply.js server/updater/apply.test.js
git commit -m "Updater: stage, switch, roll back, confirm, prune

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: The Chilla release key

**Files:**
- Create: `scripts/release-keygen.mjs`, `server/updater/release-key.js`, `server/updater/release-key.test.js`, `server/updater/release-public-key.pem` (generated)

- [ ] **Step 1: Write the failing test** — `server/updater/release-key.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PUBLIC_KEY_FILE, releasePublicKey } from './release-key.js';

test('the committed release public key is an Ed25519 key', () => {
  assert.ok(fs.existsSync(PUBLIC_KEY_FILE), 'run `node scripts/release-keygen.mjs` once and commit the .pem');
  const k = releasePublicKey();
  assert.ok(k);
  assert.equal(k.asymmetricKeyType, 'ed25519');
});
```

- [ ] **Step 2: Create `server/updater/release-key.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import { createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// UPDATER_V1 — the Chilla release PUBLIC key; every install verifies against it.
// A new keypair, never easymed's. The private half exists only as the
// CHILLA_RELEASE_KEY GitHub secret and the owner's offline copy
// (%USERPROFILE%\.chilla-release\release.key). Replacing this file means every
// installed clinic refuses new releases until it is set up again by hand.
export const PUBLIC_KEY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'release-public-key.pem');

let cached;   // undefined = not read yet; null = missing or unreadable

export function releasePublicKey() {
  if (cached === undefined) {
    try { cached = createPublicKey(fs.readFileSync(PUBLIC_KEY_FILE, 'utf8')); } catch { cached = null; }
  }
  return cached;
}
```

- [ ] **Step 3: Run the test — expect failure (no key yet)**

Run: `node --experimental-vm-modules --test server/updater/release-key.test.js`
Expected: FAIL, `run node scripts/release-keygen.mjs once…`.

- [ ] **Step 4: Create `scripts/release-keygen.mjs`**

```js
#!/usr/bin/env node
// UPDATER_V1 — run ONCE on the owner's PC. Writes:
//   %USERPROFILE%\.chilla-release\release.key  (PRIVATE — GitHub secret + offline copy, never in the repo)
//   server/updater/release-public-key.pem      (public — committed, ships in every release)
// Refuses to overwrite either file: a new key orphans every installed clinic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pubFile = path.join(REPO, 'server', 'updater', 'release-public-key.pem');
const privDir = path.join(os.homedir(), '.chilla-release');
const privFile = path.join(privDir, 'release.key');

for (const f of [privFile, pubFile]) {
  if (fs.existsSync(f)) {
    console.error(`Refusing: ${f} already exists. A new key would make every installed clinic refuse updates.`);
    process.exit(1);
  }
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
fs.mkdirSync(privDir, { recursive: true });
fs.writeFileSync(privFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
fs.writeFileSync(pubFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
console.log('Private key: ' + privFile);
console.log('  -> store it as the GitHub secret CHILLA_RELEASE_KEY (Task 20) and keep an offline copy.');
console.log('Public key:  ' + pubFile + '  (commit this file)');
```

- [ ] **Step 5: Ask the owner, then run it**

Ask: "OK to create the Chilla release signing key now? The private key goes to `%USERPROFILE%\.chilla-release\release.key`; you'll need to keep a copy of it somewhere safe." On yes:

```bash
node scripts/release-keygen.mjs
cat server/updater/release-public-key.pem
```
Expected: both paths printed; the `.pem` starts with `-----BEGIN PUBLIC KEY-----`. Never print or open `release.key`.

- [ ] **Step 6: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/release-key.test.js`
Expected: 1 pass.

- [ ] **Step 7: Commit (the public key only)**

```bash
git add scripts/release-keygen.mjs server/updater/release-key.js server/updater/release-key.test.js server/updater/release-public-key.pem
git status --short | grep -i "release.key" ; echo "must be empty"
git commit -m "Updater: Chilla release public key and keygen

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Flows — start-up, crash, recover, background check, morning switch

**Files:**
- Create: `server/updater/context.js`, `server/updater/flows.js`, `server/updater/flows.test.js`
- Modify: `server/updater/testkit.js` (add `testContext`)

- [ ] **Step 1: Add `testContext` to `server/updater/testkit.js`** (append)

```js
/** A context shaped like context.js makes, pointed at test doubles. */
export function testContext({ L, apiBase, publicKey, now = () => new Date(2026, 11, 21, 12, 0), messages = [], backupDb }) {
  return {
    L,
    repo: 'sadyko/chilla-uyi',
    apiBase,
    publicKey,
    fetchImpl: globalThis.fetch,
    now,
    log: () => {},
    notify: async (text) => { messages.push(text); return true; },
    backupDb: backupDb || (async (dest) => fs.copyFileSync(L.dbFile, dest)),
  };
}
```

- [ ] **Step 2: Write the failing test** — `server/updater/flows.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { makeInstall, makeRelease, fakeGithub, keys, testContext } from './testkit.js';
import { runBoot, runCrashed, runRecover, checkAndStage, maybeSwitchInWindow, notifyOnce } from './flows.js';
import { switchTo } from './apply.js';
import { readCurrent } from './junction.js';
import { readState, writeState } from './state.js';
import { PORT_BUSY_EXIT, UPDATE_APPLIED_EXIT } from './exit-codes.js';

const { publicKey, privateKey } = keys();
const OFFLINE = 'http://127.0.0.1:9';

function seedDb(L) {
  const db = new Database(L.dbFile);
  db.exec('CREATE TABLE visits (id INTEGER PRIMARY KEY, note TEXT)');
  db.prepare('INSERT INTO visits (note) VALUES (?)').run('before update');
  db.close();
}
const sqliteBackup = (L) => async (dest) => {
  const db = new Database(L.dbFile, { fileMustExist: true });
  try { await db.backup(dest); } finally { db.close(); }
};
const visits = (L) => {
  const db = new Database(L.dbFile, { readonly: true });
  try { return db.prepare('SELECT COUNT(*) AS n FROM visits').get().n; } finally { db.close(); }
};

test('start-up update, crash before healthy, automatic rollback, bad version not retried', async () => {
  const L = makeInstall();
  seedDb(L);
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const messages = [];
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, backupDb: sqliteBackup(L) });
  try {
    assert.deepEqual(await runBoot(ctx), { action: 'switched', from: '1.0.0', to: '1.1.0' });
    assert.equal(readCurrent(L), '1.1.0');

    // 1.1.0 writes (a migration) and then dies before it ever served anyone.
    { const db = new Database(L.dbFile); db.prepare('INSERT INTO visits (note) VALUES (?)').run('by broken 1.1.0'); db.close(); }
    const crash = await runCrashed(ctx, 1);
    assert.equal(crash.action, 'rolled_back');
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(visits(L), 1, 'the database is the copy from before the update');
    assert.match(messages.at(-1), /1\.1\.0 failed to start, returned to 1\.0\.0/);

    assert.deepEqual(await runBoot(ctx), { action: 'bad', version: '1.1.0' });
    assert.equal(readCurrent(L), '1.0.0');

    gh.publish(makeRelease({ version: '1.2.0', privateKey }));
    assert.deepEqual(await runBoot(ctx), { action: 'switched', from: '1.0.0', to: '1.2.0' });
  } finally { await gh.close(); }
});

test('a GitHub error is reported once a day; no network is only logged', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.state.status = 500;
  const messages = [];
  try {
    const ctx = testContext({ L, apiBase: gh.base, publicKey, messages });
    assert.equal((await runBoot(ctx)).action, 'check_failed');
    assert.equal((await runBoot(ctx)).action, 'check_failed');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /cannot check for updates \(http_500\)/);
    const offline = testContext({ L, apiBase: OFFLINE, publicKey, messages });
    assert.equal((await runBoot(offline)).action, 'check_failed');
    assert.equal(messages.length, 1);
  } finally { await gh.close(); }
});

test('boot starts an unconfirmed switch as it is, without checking GitHub', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, { pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', healthy: false }, bad: [], last: null, notified: {} });
  assert.equal((await runBoot(testContext({ L, apiBase: OFFLINE, publicKey }))).action, 'pending');
});

test('without a release key updates are off', async () => {
  assert.equal((await runBoot(testContext({ L: makeInstall(), apiBase: OFFLINE, publicKey: null }))).action, 'no_key');
});

test('a busy port is never blamed on the new version', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.writeFileSync(L.dbFile, 'x');
  const ctx = testContext({ L, apiBase: OFFLINE, publicKey });
  await switchTo({ L, to: '1.1.0', backupDb: ctx.backupDb, log: () => {} });
  assert.equal((await runCrashed(ctx, PORT_BUSY_EXIT)).action, 'port_busy');
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(readState(L.stateFile).pending);
});

test('a crash with nothing pending is an ordinary restart', async () => {
  const L = makeInstall();
  assert.equal((await runCrashed(testContext({ L, apiBase: OFFLINE, publicKey }), 1)).action, 'restart');
  assert.equal(readCurrent(L), '1.0.0');
});

test('recover goes back one version and keeps the database', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  fs.writeFileSync(L.dbFile, 'LIVE');
  const messages = [];
  const r = await runRecover(testContext({ L, apiBase: OFFLINE, publicKey, messages }));
  assert.deepEqual([r.action, r.from, r.to], ['recovered', '1.1.0', '1.0.0']);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(fs.readFileSync(L.dbFile, 'utf8'), 'LIVE');
  assert.deepEqual(readState(L.stateFile).bad, ['1.1.0']);
  assert.match(messages[0], /returned by hand from 1\.1\.0 to 1\.0\.0/);
});

test('while running: stage in the background, switch only in the morning window', async () => {
  const L = makeInstall();
  fs.writeFileSync(L.dbFile, 'x');
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  let clock = new Date(2026, 11, 21, 14, 0);
  const ctx = testContext({ L, apiBase: gh.base, publicKey, now: () => clock });
  const exits = [];
  let closed = 0;
  const hooks = { beforeSwitch: async () => { closed++; }, exit: (code) => exits.push(code) };
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.1.0' });
    assert.equal(readCurrent(L), '1.0.0');
    assert.deepEqual(await checkAndStage(ctx), { action: 'already_staged', version: '1.1.0' });
    assert.equal((await maybeSwitchInWindow(ctx, hooks)).action, 'outside_window');
    assert.equal(closed, 0);
    clock = new Date(2026, 11, 22, 7, 40);
    const r = await maybeSwitchInWindow(ctx, hooks);
    assert.deepEqual(r, { action: 'switched', from: '1.0.0', to: '1.1.0' });
    assert.equal(readCurrent(L), '1.1.0');
    assert.deepEqual(exits, [UPDATE_APPLIED_EXIT]);
    assert.equal(closed, 1);
  } finally { await gh.close(); }
});

test('notifyOnce sends a given key once per day', async () => {
  const L = makeInstall();
  const messages = [];
  let clock = new Date(2026, 11, 21, 9, 0);
  const ctx = testContext({ L, apiBase: OFFLINE, publicKey, messages, now: () => clock });
  assert.equal(await notifyOnce(ctx, 'k', 'one'), true);
  assert.equal(await notifyOnce(ctx, 'k', 'two'), false);
  clock = new Date(2026, 11, 22, 9, 0);
  assert.equal(await notifyOnce(ctx, 'k', 'three'), true);
  assert.deepEqual(messages, ['one', 'three']);
});
```

- [ ] **Step 3: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/flows.test.js`
Expected: FAIL, `flows.js` not found.

- [ ] **Step 4: Create `server/updater/context.js`**

```js
import { layout } from './paths.js';
import { makeLogger } from './log.js';
import { readUpdateConfig, REPO, GITHUB_API } from './config.js';
import { notify } from './notify.js';
import { releasePublicKey } from './release-key.js';

// UPDATER_V1 — the real wiring shared by update-cli.js and runtime.js. Tests build
// the same shape with testkit.testContext().
export function makeContext({ root, backupDb, fetchImpl = globalThis.fetch, apiBase = GITHUB_API, repo = REPO, publicKey = releasePublicKey(), now = () => new Date() }) {
  const L = layout(root);
  const log = makeLogger(L.logFile);
  const cfg = readUpdateConfig(L.configFile);
  return {
    L, repo, apiBase, publicKey, fetchImpl, now, log, backupDb,
    async notify(text) {
      const ok = await notify(cfg, text, { fetchImpl });
      if (!ok) log('telegram: report not sent' + (cfg.telegram ? '' : ' (no data\\update.json)'));
      return ok;
    },
  };
}
```

- [ ] **Step 5: Create `server/updater/flows.js`**

```js
import path from 'node:path';
import { fetchLatestRelease } from './github.js';
import { cleanTmp, stageRelease, switchTo, rollbackPending, isUsableVersionDir, newestStaged } from './apply.js';
import { readCurrent, pointCurrent, listVersions } from './junction.js';
import { readState, updateState } from './state.js';
import { compareVersions } from './versions.js';
import { inMorningWindow, localDay } from './schedule.js';
import { PORT_BUSY_EXIT, UPDATE_APPLIED_EXIT } from './exit-codes.js';

// UPDATER_V1 — when to call apply.js. THE RULE: nothing here may harm the running
// clinic. Every failure is logged, reported at most once a day per kind, and
// retried later; none is thrown to the caller as a reason to stop.

const why = (r) => r.reason + (r.detail ? ` (${r.detail})` : '');

/** Send `text` unless `key` was already reported today. Marks only what was really sent. */
export async function notifyOnce(ctx, key, text) {
  const day = localDay(ctx.now());
  if (readState(ctx.L.stateFile).notified[key] === day) return false;
  const sent = await ctx.notify(text);
  if (sent) {
    updateState(ctx.L.stateFile, (s) => {
      s.notified = Object.fromEntries(Object.entries(s.notified).filter(([, d]) => d === day));
      s.notified[key] = day;
    });
  }
  return sent;
}

async function newerRelease(ctx, installed, state) {
  const r = await fetchLatestRelease({ repo: ctx.repo, apiBase: ctx.apiBase, fetchImpl: ctx.fetchImpl });
  if (!r.ok) return { ok: false, action: 'check_failed', reason: r.reason, detail: r.detail };
  const v = r.release.version;
  if (compareVersions(v, installed) <= 0) return { ok: false, action: 'none' };
  if (state.bad.includes(v)) return { ok: false, action: 'bad', version: v };
  return { ok: true, release: r.release };
}

async function reportCheckFailure(ctx, n, installed) {
  ctx.log(`cannot check GitHub: ${why(n)}`);
  // No network means no Telegram either; GitHub errors are worth one message a day.
  if (n.reason !== 'network') {
    await notifyOnce(ctx, `check:${n.reason}`, `Chilla: cannot check for updates (${n.reason}). Still on ${installed}.`);
  }
}

async function stageOrReport(ctx, release, installed) {
  const v = release.version;
  const st = await stageRelease({ L: ctx.L, release, installedVersion: installed, publicKey: ctx.publicKey, fetchImpl: ctx.fetchImpl, log: ctx.log });
  if (!st.ok) {
    ctx.log(`could not prepare ${v}: ${why(st)}`);
    await notifyOnce(ctx, `stage:${v}:${st.reason}`, `Chilla: could not prepare update ${v} (${st.reason}). Still on ${installed}.`);
  }
  return st;
}

/** EasyMed.cmd, before the server starts: nobody is using the app, so switch right away. */
export async function runBoot(ctx) {
  const { L, log } = ctx;
  cleanTmp(L);
  const installed = readCurrent(L);
  if (!installed) { log('boot: current is missing or broken - run recover.cmd'); return { action: 'broken' }; }
  const state = readState(L.stateFile);
  if (state.pending) { log(`boot: switch to ${state.pending.to} not confirmed yet - starting it`); return { action: 'pending' }; }
  if (!ctx.publicKey) { log('boot: no release key - updates are off'); return { action: 'no_key' }; }
  const n = await newerRelease(ctx, installed, state);
  if (!n.ok) {
    if (n.action === 'check_failed') await reportCheckFailure(ctx, n, installed);
    else log(`boot: ${n.action}${n.version ? ' ' + n.version : ''} (installed ${installed})`);
    return n.version ? { action: n.action, version: n.version } : { action: n.action };
  }
  const st = await stageOrReport(ctx, n.release, installed);
  if (!st.ok) return { action: 'stage_failed', reason: st.reason };
  const sw = await switchTo({ L, to: st.version, backupDb: ctx.backupDb, now: ctx.now, log });
  return { action: 'switched', from: sw.from, to: sw.to };
}

/** Running server, every 15 minutes: download and unpack only, never switch. */
export async function checkAndStage(ctx) {
  const { L } = ctx;
  const installed = readCurrent(L);
  const state = readState(L.stateFile);
  if (!installed || state.pending || !ctx.publicKey) return { action: 'skip' };
  const n = await newerRelease(ctx, installed, state);
  if (!n.ok) {
    if (n.action === 'check_failed') await reportCheckFailure(ctx, n, installed);
    return n.version ? { action: n.action, version: n.version } : { action: n.action };
  }
  const v = n.release.version;
  if (isUsableVersionDir(path.join(L.versionsDir, v), v)) return { action: 'already_staged', version: v };
  const st = await stageOrReport(ctx, n.release, installed);
  return st.ok ? { action: 'staged', version: v } : { action: 'stage_failed', reason: st.reason };
}

/**
 * Running server, every minute: inside 07:30-08:00 switch to a staged version and
 * exit 75 so EasyMed.cmd restarts on it. beforeSwitch stops new HTTP requests first.
 */
export async function maybeSwitchInWindow(ctx, { beforeSwitch = async () => {}, exit }) {
  const { L } = ctx;
  if (!inMorningWindow(ctx.now())) return { action: 'outside_window' };
  const installed = readCurrent(L);
  const state = readState(L.stateFile);
  if (!installed || state.pending) return { action: 'skip' };
  const v = newestStaged(L, installed, state.bad);
  if (!v) return { action: 'nothing_staged' };
  await beforeSwitch();
  try {
    await switchTo({ L, to: v, backupDb: ctx.backupDb, now: ctx.now, log: ctx.log });
  } catch (e) {
    // HTTP is already closed: restart cleanly on whatever current is.
    ctx.log(`morning switch to ${v} failed: ${e && e.message}`);
    await notifyOnce(ctx, `switch:${v}`, `Chilla: could not switch to ${v} (${e && e.message}). Still on ${installed}.`);
    exit(UPDATE_APPLIED_EXIT);
    return { action: 'switch_failed', version: v };
  }
  exit(UPDATE_APPLIED_EXIT);
  return { action: 'switched', from: installed, to: v };
}

/** EasyMed.cmd, after the server exited with anything but 75. */
export async function runCrashed(ctx, exitCode) {
  const { L, log } = ctx;
  if (exitCode === PORT_BUSY_EXIT) {
    log('server stopped: port 9000 is used by another program');
    await notifyOnce(ctx, 'port_busy', 'Chilla: EasyMed cannot start - port 9000 is used by another program.');
    return { action: 'port_busy' };
  }
  if (!readState(L.stateFile).pending) { log(`server stopped with code ${exitCode}`); return { action: 'restart' }; }
  const rb = rollbackPending({ L, log });
  await ctx.notify(`Chilla: ${rb.to} failed to start, returned to ${rb.from}.`
    + (rb.restored ? ' Database restored from the copy made just before the update.' : ''));
  return { action: 'rolled_back', ...rb };
}

/** recover.cmd: one version back. Restores the database only for an unconfirmed switch. */
export async function runRecover(ctx) {
  const { L, log } = ctx;
  if (readState(L.stateFile).pending) {
    const rb = rollbackPending({ L, log });
    await ctx.notify(`Chilla: returned by hand from ${rb.to} to ${rb.from} (recover.cmd). The new version never started, so the database copy from before it was put back.`);
    return { action: 'rolled_back', ...rb };
  }
  const cur = readCurrent(L);
  const older = listVersions(L)
    .filter((v) => !cur || compareVersions(v, cur) < 0)
    .filter((v) => isUsableVersionDir(path.join(L.versionsDir, v), v));
  if (!older.length) { log('recover: no older version on disk'); return { action: 'nothing' }; }
  const prev = older[0];
  pointCurrent(L, prev);
  if (cur) {
    updateState(L.stateFile, (s) => {
      if (!s.bad.includes(cur)) s.bad.push(cur);
      s.last = { ok: false, from: cur, to: prev, at: new Date().toISOString(), reason: 'recover.cmd' };
    });
  }
  log(`recover: ${cur} -> ${prev} (database kept)`);
  await ctx.notify(`Chilla: returned by hand from ${cur} to ${prev} (recover.cmd). Database kept as it is.`);
  return { action: 'recovered', from: cur, to: prev };
}
```

- [ ] **Step 6: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/flows.test.js`
Expected: 9 pass, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add server/updater/context.js server/updater/flows.js server/updater/flows.test.js server/updater/testkit.js
git commit -m "Updater: start-up update, crash rollback, recover, morning switch

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: In-server runtime and wiring into `server/index.js`

**Files:**
- Create: `server/updater/runtime.js`, `server/updater/runtime.test.js`
- Modify: `server/index.js` (listen callback)

- [ ] **Step 1: Write the failing test** — `server/updater/runtime.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeInstall, testContext } from './testkit.js';
import { switchTo } from './apply.js';
import { readState } from './state.js';
import { confirmAfterStart, selfHealthy, startUpdaterRuntime } from './runtime.js';

const OFFLINE = 'http://127.0.0.1:9';

async function switched() {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.writeFileSync(path.join(L.versionsDir, '1.1.0', 'RELEASE_NOTES.md'), 'Faster queue screen.\n');
  fs.writeFileSync(L.dbFile, 'x');
  const messages = [];
  const ctx = testContext({ L, apiBase: OFFLINE, publicKey: null, messages });
  await switchTo({ L, to: '1.1.0', backupDb: ctx.backupDb, log: () => {} });
  return { L, ctx, messages };
}

test('a healthy start confirms the switch and reports it with the release notes', async () => {
  const { L, ctx, messages } = await switched();
  assert.deepEqual(await confirmAfterStart(ctx, { port: 0, healthy: async () => true }), { action: 'confirmed', from: '1.0.0', to: '1.1.0' });
  assert.equal(readState(L.stateFile).pending, null);
  assert.deepEqual(messages, ['Chilla: 1.0.0 → 1.1.0 updated.\n\nFaster queue screen.']);
});

test('an unhealthy start leaves the switch pending, for the launcher to roll back', async () => {
  const { L, ctx, messages } = await switched();
  assert.equal((await confirmAfterStart(ctx, { port: 0, healthy: async () => false })).action, 'unhealthy');
  assert.ok(readState(L.stateFile).pending);
  assert.deepEqual(messages, []);
});

test('selfHealthy asks /api/health on this PC', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    assert.equal(await selfHealthy(srv.address().port, { tries: 1 }), true);
  } finally { await new Promise((r) => srv.close(r)); }
  assert.equal(await selfHealthy(9, { tries: 1 }), false);
});

test('without EASYMED_ROOT (a dev folder) the updater stays off', () => {
  assert.equal(startUpdaterRuntime({ db: null, server: null, port: 9000, env: {} }), null);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test server/updater/runtime.test.js`
Expected: FAIL, `runtime.js` not found.

- [ ] **Step 3: Create `server/updater/runtime.js`**

```js
import { makeContext } from './context.js';
import { checkAndStage, maybeSwitchInWindow } from './flows.js';
import { confirmPending, prune, readNotes } from './apply.js';
import { readCurrent } from './junction.js';
import { readState } from './state.js';

// UPDATER_V1 — the part that lives inside the running server.

export async function selfHealthy(port, { fetchImpl = globalThis.fetch, tries = 3, waitMs = 2000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) });
      if (r.ok && (await r.json()).ok === true) return true;
    } catch { /* not yet */ }
    if (i < tries - 1) await new Promise((res) => setTimeout(res, waitMs));
  }
  return false;
}

/** After listen: a pending switch becomes final once this server answers its own health check. */
export async function confirmAfterStart(ctx, { port, healthy = (p) => selfHealthy(p) }) {
  const { L, log } = ctx;
  if (!readState(L.stateFile).pending) return { action: 'nothing_pending' };
  if (!(await healthy(port))) { log('start: own health check failed - switch not confirmed'); return { action: 'unhealthy' }; }
  const c = confirmPending({ L, log });
  if (!c.confirmed) return { action: c.stale ? 'stale' : 'nothing_pending' };
  const notes = readNotes(L, c.to);
  await ctx.notify(`Chilla: ${c.from} → ${c.to} updated.` + (notes ? `\n\n${notes}` : ''));
  prune({ L, log });
  return { action: 'confirmed', from: c.from, to: c.to };
}

/**
 * Started from server/index.js once the HTTP server listens. Only when EasyMed.cmd
 * started us (EASYMED_ROOT set): `npm start` in a dev folder never updates itself.
 */
export function startUpdaterRuntime({ db, server, port, env = process.env, timing = {} }) {
  if (!env.EASYMED_ROOT) return null;
  const ctx = makeContext({ root: env.EASYMED_ROOT, backupDb: (dest) => db.backup(dest) });
  let busy = false;
  const guarded = (fn) => async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { ctx.log('runtime error: ' + (e && e.message)); } finally { busy = false; }
  };
  const closeHttp = () => new Promise((resolve) => {
    const t = setTimeout(resolve, 2000);
    server.close(() => { clearTimeout(t); resolve(); });
    server.closeAllConnections();
  });
  const exit = (code) => { try { db.close(); } catch { /* exiting anyway */ } process.exit(code); };

  guarded(() => confirmAfterStart(ctx, { port }))();
  const check = guarded(() => checkAndStage(ctx));
  const windowTick = guarded(() => maybeSwitchInWindow(ctx, { beforeSwitch: closeHttp, exit }));
  const timers = [
    setTimeout(check, timing.firstCheckMs ?? 2 * 60 * 1000),
    setInterval(check, timing.checkEveryMs ?? 15 * 60 * 1000),
    setInterval(windowTick, timing.windowEveryMs ?? 60 * 1000),
  ];
  ctx.log(`runtime: watching for updates (running ${readCurrent(ctx.L) ?? 'unknown version'})`);
  return { ctx, stop: () => timers.forEach((t) => clearTimeout(t)) };
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test server/updater/runtime.test.js`
Expected: 4 pass, 0 fail.

- [ ] **Step 5: Wire it into `server/index.js`**

Replace
```js
import { PORT_BUSY_EXIT } from './updater/exit-codes.js';      // UPDATER_V1
```
with
```js
import { PORT_BUSY_EXIT } from './updater/exit-codes.js';      // UPDATER_V1
import { startUpdaterRuntime } from './updater/runtime.js';    // UPDATER_V1
```
In the `listen(PORT, '0.0.0.0', () => { … })` callback, after the `if (firstRunPassword) { … }` block and before the closing `});`, add:
```js
  // UPDATER_V1 — self-updates from GitHub Releases (docs/RELEASING.md). Only when
  // EasyMed.cmd started us (EASYMED_ROOT set); `npm start` here never updates.
  startUpdaterRuntime({ db, server, port: PORT });
```

- [ ] **Step 6: Run the whole suite**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"`
Expected: `ℹ fail 0`.

- [ ] **Step 7: Commit**

```bash
git add server/updater/runtime.js server/updater/runtime.test.js server/index.js
git commit -m "Updater: confirm after start, background check, morning switch in the server

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: `server/update-cli.js`

**Files:**
- Create: `server/update-cli.js`

- [ ] **Step 1: Create `server/update-cli.js`**

```js
#!/usr/bin/env node
// UPDATER_V1 — entry for EasyMed.cmd and recover.cmd:
//   update-cli.js boot            before the server starts (start-up update)
//   update-cli.js crashed <code>  after the server exited with anything but 75
//   update-cli.js recover         recover.cmd: one version back
//   update-cli.js check | status  for people
// Exits 0 whatever happens (except bad usage), so EasyMed.cmd always goes on to
// start the server. Needs EASYMED_ROOT, which only EasyMed.cmd/recover.cmd set.
import { makeContext } from './updater/context.js';
import { runBoot, runCrashed, runRecover, checkAndStage } from './updater/flows.js';
import { readCurrent, listVersions } from './updater/junction.js';
import { readState } from './updater/state.js';

async function backupFromFile(dbFile, dest) {
  // Imported here, not at the top: if the SQLite binding ever fails to load, the
  // other commands (crashed, recover) must still work.
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(dbFile, { fileMustExist: true });
  try { await db.backup(dest); } finally { db.close(); }
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const root = process.env.EASYMED_ROOT;
  if (!root) {
    console.log('EASYMED_ROOT is not set: this is not an installed EasyMed folder. Nothing to do.');
    return;
  }
  const ctx = makeContext({ root, backupDb: (dest) => backupFromFile(ctx.L.dbFile, dest) });
  switch (cmd) {
    case 'boot': {
      const r = await runBoot(ctx);
      ctx.log('boot: ' + JSON.stringify(r));
      break;
    }
    case 'crashed':
      await runCrashed(ctx, Number(arg));
      break;
    case 'recover': {
      const r = await runRecover(ctx);
      if (r.action === 'recovered' || r.action === 'rolled_back') console.log(`\nEasyMed now runs ${r.to} (was ${r.from}).`);
      else console.log('\nThere is no older version on this PC to go back to.');
      break;
    }
    case 'check':
      console.log(JSON.stringify(await checkAndStage(ctx), null, 2));
      break;
    case 'status':
      console.log(JSON.stringify({ current: readCurrent(ctx.L), versions: listVersions(ctx.L), state: readState(ctx.L.stateFile) }, null, 2));
      break;
    default:
      console.log('usage: update-cli.js boot | crashed <exit code> | recover | check | status');
      process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error('[updater] ' + ((e && e.stack) || e));
});
```

- [ ] **Step 2: Smoke-test it against a scratch install**

```bash
S="C:/Users/user/AppData/Local/Temp/claude/s/861449069668/scratchpad/cli-smoke"
rm -rf "$S" && mkdir -p "$S/versions/1.0.0/server" "$S/data"
echo 'console.log(1)' > "$S/versions/1.0.0/server/index.js"
echo '{"version":"1.0.0"}' > "$S/versions/1.0.0/package.json"
node -e "require('fs').symlinkSync(process.argv[1]+'/versions/1.0.0', process.argv[1]+'/current', 'junction')" "$S"
EASYMED_ROOT="$S" node server/update-cli.js status
node server/update-cli.js status
EASYMED_ROOT="$S" node server/update-cli.js nope; echo "exit=$?"
```
Expected: first prints `"current": "1.0.0"`, `"versions": ["1.0.0"]`; second prints `EASYMED_ROOT is not set…`; third prints usage and `exit=2`.

- [ ] **Step 3: Smoke-test `boot` against the real (still empty) repo**

```bash
EASYMED_ROOT="$S" node server/update-cli.js boot; echo "exit=$?"; cat "$S/data/update.log"
```
Expected: `exit=0`; the log says `cannot check GitHub: no_release` (the repo has no releases yet) and `boot: {"action":"check_failed",…}`.

- [ ] **Step 4: Commit**

```bash
git add server/update-cli.js
git commit -m "Updater: command line for the launcher and recover.cmd

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Launcher and manual rollback

**Files:**
- Create: `install/EasyMed.cmd`, `install/recover.cmd`

- [ ] **Step 1: Create `install/EasyMed.cmd`**

```bat
@echo off
rem EasyMed Chilla launcher. Lives in the install root and is NEVER replaced by an
rem update (a running batch file must not change under cmd.exe), so keep it small.
rem   1. start-up update (bounded, about 3 minutes at most)
rem   2. the server, from whatever `current` points at
rem   3. exit 75 = an update was switched in: start again at once
rem   4. anything else: let the updater roll back a version that never started,
rem      then start again after 10 seconds
setlocal
title EasyMed Chilla
cd /d "%~dp0"
set "EASYMED_ROOT=%~dp0"
set "EASYMED_DATA_DIR=%~dp0data"
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" (
  echo runtime\node.exe is missing. Run setup again.
  pause
  exit /b 1
)

:boot
"%NODE%" "current\server\update-cli.js" boot

:run
"%NODE%" "current\server\index.js"
set "CODE=%ERRORLEVEL%"
if "%CODE%"=="75" goto run
"%NODE%" "current\server\update-cli.js" crashed %CODE%
echo.
echo EasyMed stopped (code %CODE%). Starting again in 10 seconds...
timeout /t 10 /nobreak >nul
goto boot
```

- [ ] **Step 2: Create `install/recover.cmd`**

```bat
@echo off
rem Manual way back: point `current` at the previous version in versions\.
rem The clinic database is kept as it is (unless the newer version never started).
setlocal
title EasyMed Chilla - back to the previous version
cd /d "%~dp0"
set "EASYMED_ROOT=%~dp0"
set "EASYMED_DATA_DIR=%~dp0data"
echo.
echo This switches EasyMed back to the previous version.
echo The clinic database is kept as it is.
echo.
echo Close the EasyMed window first, then press any key.
pause >nul
set "CLI=current\server\update-cli.js"
if not exist "%CLI%" for /d %%V in (versions\*) do if exist "%%V\server\update-cli.js" set "CLI=%%V\server\update-cli.js"
"%~dp0runtime\node.exe" "%CLI%" recover
echo.
echo Start EasyMed again: double-click EasyMed.cmd, or restart the PC.
pause
```

- [ ] **Step 3: Check line endings after a checkout (`.gitattributes` makes them CRLF)**

```bash
git add install/EasyMed.cmd install/recover.cmd
git commit -m "Launcher loop and recover.cmd

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
rm install/EasyMed.cmd install/recover.cmd && git checkout -- install/EasyMed.cmd install/recover.cmd
file install/EasyMed.cmd install/recover.cmd
```
Expected: `with CRLF line terminators` for both.

- [ ] **Step 4: Run the launcher against a scratch install (dry run of the loop)**

```bash
S="C:/Users/user/AppData/Local/Temp/claude/s/861449069668/scratchpad/launcher-smoke"
rm -rf "$S" && mkdir -p "$S/runtime" "$S/versions/1.0.0" "$S/data"
cp "$(dirname "$(command -v node)")/node.exe" "$S/runtime/node.exe"
cp -r server public node_modules package.json "$S/versions/1.0.0/"
cp install/EasyMed.cmd install/recover.cmd "$S/"
node -e "require('fs').symlinkSync(process.argv[1]+'/versions/1.0.0', process.argv[1]+'/current', 'junction')" "$S"
```
Ask the owner to double-click `EasyMed.cmd` in that folder (Explorer), check `http://localhost:9000/api/health` answers `{"ok":true}`, close the window. Then:
```bash
cat "$S/data/update.log"
ls "$S/data"
```
Expected: log has `boot:` and `runtime: watching for updates (running 1.0.0)`; `easymed.db` was created in `$S/data` (the scratch data, not the dev `data\`). Delete `$S` afterwards.

---

### Task 15: Build and sign a release bundle

**Files:**
- Create: `scripts/build-bundle.mjs`, `scripts/build-bundle.test.js`, `release.config.json`, `RELEASE_NOTES.md`

- [ ] **Step 1: Write the failing test** — `scripts/build-bundle.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldInclude } from './build-bundle.mjs';

test('the bundle carries the app, its runtime dependencies and the launcher', () => {
  for (const p of [
    'server/index.js', 'server/update-cli.js', 'server/updater/release-public-key.pem', 'public/admin.html',
    'node_modules/express/package.json', 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
    'install/EasyMed.cmd', 'install/recover.cmd', 'package.json', 'package-lock.json', 'RELEASE_NOTES.md',
  ]) assert.equal(shouldInclude(p), true, p);
});

test('the bundle leaves out tests, tools, data, other platforms and the setup kit', () => {
  for (const p of [
    'server/updater/flows.test.js', 'public/js/admin/__tests__/telegram-draft.test.mjs', 'server/updater/testkit.js',
    'node_modules/better-sqlite3/prebuilds/linux-x64.node', 'node_modules/better-sqlite3/deps/sqlite3/sqlite3.c',
    'node_modules/better-sqlite3/src/better_sqlite3.cpp', 'node_modules/.bin/semver.cmd', 'node_modules/.package-lock.json',
    'install/setup/setup.mjs', 'scripts/build-bundle.mjs', 'data/easymed.db', 'docs/RELEASING.md',
    '.github/workflows/release.yml', 'LIS Forwarder/START.bat', 'dist/chilla-1.0.0.tar.gz', 'start-easymed.bat',
  ]) assert.equal(shouldInclude(p), false, p);
});

test('Windows separators are accepted', () => {
  assert.equal(shouldInclude('server\\index.js'), true);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test scripts/build-bundle.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `release.config.json`**

```json
{
  "min_from": "1.0.0"
}
```

- [ ] **Step 4: Create `RELEASE_NOTES.md`**

```markdown
First self-updating release of EasyMed for Chilla.
```

- [ ] **Step 5: Create `scripts/build-bundle.mjs`**

```js
#!/usr/bin/env node
// UPDATER_V1 — build and sign ONE release: dist/chilla-<v>.tar.gz + chilla-<v>.manifest.json.
// Runs in CI (.github/workflows/release.yml); never shipped. The signing key comes
// from CHILLA_RELEASE_KEY (PEM text) or CHILLA_RELEASE_KEY_FILE (a path).
//   node scripts/build-bundle.mjs --out dist
// INCLUDE BY ALLOW-LIST: a new top-level folder ships only if added to INCLUDE.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makePayload, signManifest, verifyManifest } from '../server/updater/manifest.js';
import { packFiles } from '../server/updater/tar.js';
import { isPlainVersion } from '../server/updater/versions.js';
import { assetNames } from '../server/updater/github.js';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const INCLUDE = ['server', 'public', 'node_modules', 'install', 'package.json', 'package-lock.json', 'RELEASE_NOTES.md'];
const EXCLUDE = [
  /\.test\.(c|m)?js$/,
  /(^|\/)__tests__\//,
  /^server\/updater\/testkit\.js$/,
  /^node_modules\/better-sqlite3\/(deps|src)\//,
  /^node_modules\/better-sqlite3\/prebuilds\/(?!win32-x64\.node$)/,
  /^node_modules\/\.bin\//,
  /^node_modules\/\.package-lock\.json$/,
  /^install\/setup\//,
];
const MUST_HAVE = [
  'server/index.js', 'server/update-cli.js', 'server/updater/release-public-key.pem',
  'install/EasyMed.cmd', 'install/recover.cmd', 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
];

export function shouldInclude(rel) {
  const p = rel.replace(/\\/g, '/');
  return INCLUDE.some((i) => p === i || p.startsWith(i + '/')) && !EXCLUDE.some((re) => re.test(p));
}

export function collectFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isSymbolicLink()) continue;   // never follow a link out of the tree
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (INCLUDE.some((i) => i === r || i.startsWith(r + '/') || r.startsWith(i + '/'))) walk(path.join(dir, d.name), r);
      } else if (shouldInclude(r)) {
        out.push(r);
      }
    }
  };
  walk(root, '');
  return out.sort();
}

function fail(msg) { console.error('build-bundle: ' + msg); process.exit(1); }

function main() {
  const outArg = process.argv.indexOf('--out');
  const outDir = path.resolve(REPO, outArg > 0 ? process.argv[outArg + 1] : 'dist');
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
  if (!isPlainVersion(version)) fail(`package.json version "${version}" is not X.Y.Z`);
  const minFrom = JSON.parse(fs.readFileSync(path.join(REPO, 'release.config.json'), 'utf8')).min_from;
  if (!isPlainVersion(minFrom)) fail('release.config.json needs "min_from": "X.Y.Z"');
  const pem = process.env.CHILLA_RELEASE_KEY
    || (process.env.CHILLA_RELEASE_KEY_FILE && fs.readFileSync(process.env.CHILLA_RELEASE_KEY_FILE, 'utf8'));
  if (!pem) fail('set CHILLA_RELEASE_KEY (PEM text) or CHILLA_RELEASE_KEY_FILE');
  const privateKey = createPrivateKey(pem);

  const files = collectFiles(REPO);
  for (const f of MUST_HAVE) if (!files.includes(f)) fail(`${f} is missing from the bundle`);

  fs.mkdirSync(outDir, { recursive: true });
  const names = assetNames(version);
  const listFile = path.join(outDir, `files-${version}.txt`);
  fs.writeFileSync(listFile, files.join('\n') + '\n');
  const tarPath = path.join(outDir, names.tar);
  fs.rmSync(tarPath, { force: true });
  packFiles({ cwd: REPO, listFile, outFile: tarPath });
  fs.rmSync(listFile);

  const bytes = fs.readFileSync(tarPath);
  const notesFile = path.join(REPO, 'RELEASE_NOTES.md');
  const payload = makePayload({
    version, minFrom,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    createdAt: new Date().toISOString(),
    notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '',
  });
  const doc = signManifest(payload, privateKey);

  // The committed public key must accept what this key signed, or every clinic
  // would refuse the release. Caught here, before anything is published.
  const pub = createPublicKey(fs.readFileSync(path.join(REPO, 'server', 'updater', 'release-public-key.pem'), 'utf8'));
  const check = verifyManifest(JSON.stringify(doc), { publicKey: pub, installedVersion: null });
  if (!check.ok) fail(`the signing key does not match server/updater/release-public-key.pem (${check.reason})`);

  fs.writeFileSync(path.join(outDir, names.manifest), JSON.stringify(doc, null, 2) + '\n');
  console.log(`${names.tar}: ${files.length} files, ${(bytes.length / 1048576).toFixed(1)} MB, sha256 ${payload.sha256}`);
  console.log(`${names.manifest}: signed, min_from ${minFrom}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
```

- [ ] **Step 6: Run the test — expect pass**

Run: `node --experimental-vm-modules --test scripts/build-bundle.test.js`
Expected: 3 pass, 0 fail.

- [ ] **Step 7: Build a real bundle locally with the owner's key and inspect it**

```bash
CHILLA_RELEASE_KEY_FILE="$USERPROFILE/.chilla-release/release.key" node scripts/build-bundle.mjs --out dist
/c/Windows/System32/tar.exe -tzf dist/chilla-0.1.0.tar.gz > dist/list.txt
wc -l dist/list.txt
grep -cE "\.test\.(m|c)?js$|testkit|prebuilds/linux|install/setup|^data/" dist/list.txt ; echo "must be 0"
grep -E "win32-x64.node|server/update-cli.js|install/EasyMed.cmd" dist/list.txt
rm -rf dist
```
Expected: a size of roughly 10–20 MB; the `must be 0` count is `0`; the three must-have files listed.

- [ ] **Step 8: Commit**

```bash
git add scripts/build-bundle.mjs scripts/build-bundle.test.js release.config.json RELEASE_NOTES.md
git commit -m "Release: allowlisted bundle and signed manifest

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: `npm run release -- X.Y.Z`

**Files:**
- Create: `scripts/release-check.mjs`, `scripts/release-check.test.js`, `scripts/release.mjs`

- [ ] **Step 1: Write the failing test** — `scripts/release-check.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseProblem, bumpPackageJson, bumpLock } from './release-check.mjs';

const ok = { requested: '1.3.0', current: '1.2.0', branch: 'main', dirty: false, behind: 0 };

test('a clean main and a newer version can be released', () => {
  assert.equal(releaseProblem(ok), null);
});

test('each blocker is named in plain words', () => {
  assert.match(releaseProblem({ ...ok, requested: 'v1.3.0' }), /X\.Y\.Z/);
  assert.match(releaseProblem({ ...ok, requested: '1.2.0' }), /not newer/);
  assert.match(releaseProblem({ ...ok, branch: 'feature' }), /from main/);
  assert.match(releaseProblem({ ...ok, dirty: true }), /commit or stash/);
  assert.match(releaseProblem({ ...ok, behind: 2 }), /git pull/);
});

test('bumpPackageJson changes only the version and keeps line endings', () => {
  assert.equal(bumpPackageJson('{\n  "name": "easymed-chilla",\n  "version": "1.2.0"\n}\n', '1.3.0'),
    '{\n  "name": "easymed-chilla",\n  "version": "1.3.0"\n}\n');
  assert.equal(bumpPackageJson('{\r\n  "version": "1.2.0"\r\n}\r\n', '1.3.0'), '{\r\n  "version": "1.3.0"\r\n}\r\n');
});

test('bumpLock changes the root version only', () => {
  const lock = JSON.parse(bumpLock(JSON.stringify({
    name: 'easymed-chilla', version: '1.2.0', lockfileVersion: 3,
    packages: { '': { name: 'easymed-chilla', version: '1.2.0' }, 'node_modules/x': { version: '9.9.9' } },
  }), '1.3.0'));
  assert.equal(lock.version, '1.3.0');
  assert.equal(lock.packages[''].version, '1.3.0');
  assert.equal(lock.packages['node_modules/x'].version, '9.9.9');
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test scripts/release-check.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `scripts/release-check.mjs`**

```js
import { isPlainVersion, compareVersions } from '../server/updater/versions.js';

// UPDATER_V1 — the pure part of `npm run release`, tested on its own.

/** null when the release may go ahead, else the reason in plain words. */
export function releaseProblem({ requested, current, branch, dirty, behind }) {
  if (!isPlainVersion(requested)) return `give the new version as X.Y.Z, e.g. npm run release -- 1.3.0 (got "${requested ?? ''}")`;
  if (compareVersions(requested, current) <= 0) return `${requested} is not newer than the current ${current}`;
  if (branch !== 'main') return `releases are made from main (you are on ${branch})`;
  if (dirty) return 'commit or stash your changes first (git status is not clean)';
  if (behind > 0) return `origin/main has ${behind} commit(s) you do not have - git pull first`;
  return null;
}

function rewrite(text, change) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const obj = JSON.parse(text);
  change(obj);
  return JSON.stringify(obj, null, 2).replace(/\n/g, nl) + nl;
}

export function bumpPackageJson(text, version) {
  return rewrite(text, (p) => { p.version = version; });
}

export function bumpLock(text, version) {
  return rewrite(text, (l) => {
    l.version = version;
    if (l.packages && l.packages['']) l.packages[''].version = version;
  });
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test scripts/release-check.test.js`
Expected: 4 pass, 0 fail.

- [ ] **Step 5: Create `scripts/release.mjs`**

```js
#!/usr/bin/env node
// UPDATER_V1 — npm run release -- 1.3.0
// Checks, shows RELEASE_NOTES.md, asks, then: version bump commit, tag v1.3.0,
// push both. GitHub Actions (release.yml) builds, signs and publishes; the clinic
// installs it at its next start or 07:30-08:00. See docs/RELEASING.md.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { releaseProblem, bumpPackageJson, bumpLock } from './release-check.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();

async function main() {
  const requested = process.argv[2];
  const pkgFile = path.join(REPO, 'package.json');
  const lockFile = path.join(REPO, 'package-lock.json');
  const current = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version;
  git('fetch', 'origin', 'main');
  const [, behind] = git('rev-list', '--left-right', '--count', 'HEAD...origin/main').split(/\s+/).map(Number);
  const problem = releaseProblem({
    requested, current,
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
    behind,
  });
  if (problem) { console.error('Not released: ' + problem); process.exit(1); }

  const notesFile = path.join(REPO, 'RELEASE_NOTES.md');
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '';
  console.log(`\nRelease ${current} -> ${requested}. Notes sent with it (RELEASE_NOTES.md):\n`);
  console.log(notes ? notes.split('\n').map((l) => '  | ' + l).join('\n') : '  (none)');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('\nPublish to the clinic? (y/N) ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'y' && answer !== 'yes') { console.log('Nothing changed.'); return; }

  fs.writeFileSync(pkgFile, bumpPackageJson(fs.readFileSync(pkgFile, 'utf8'), requested));
  fs.writeFileSync(lockFile, bumpLock(fs.readFileSync(lockFile, 'utf8'), requested));
  git('add', 'package.json', 'package-lock.json');
  git('commit', '-m', `Release ${requested}`);
  git('tag', '-a', `v${requested}`, '-m', `Release ${requested}`);
  git('push', 'origin', 'main');
  git('push', 'origin', `v${requested}`);
  console.log(`\nTagged v${requested} and pushed. Follow the build: gh run watch -R sadyko/chilla-uyi`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
```

- [ ] **Step 6: Check that the refusal path works (no remote yet → it must stop before changing anything)**

```bash
npm run release -- 1.0.0; echo "exit=$?"; git status --short
```
Expected: an error (fetch from `origin` fails, or `Not released: …`), non-zero exit, `git status` clean. If `npm run release 1.0.0` (without `--`) also passes the argument through, note that in `docs/RELEASING.md` (Task 19).

- [ ] **Step 7: Commit**

```bash
git add scripts/release-check.mjs scripts/release-check.test.js scripts/release.mjs
git commit -m "Release: npm run release -- X.Y.Z

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 17: GitHub Actions release workflow

**Files:**
- Create: `.github/workflows/release.yml`

- [ ] **Step 1: Create `.github/workflows/release.yml`**

```yaml
# UPDATER_V1 — a v* tag on main becomes a signed GitHub Release, and nothing else
# does. The Chilla clinic PC reads the latest release of this repo anonymously
# and verifies the Ed25519 signature before unpacking (server/updater/).
#
# Only actions/checkout and actions/setup-node (both GitHub's own) run here: a
# compromised third-party action next to CHILLA_RELEASE_KEY could sign anything.
# Publishing uses the preinstalled gh CLI.
name: Release

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: write

jobs:
  release:
    # The same OS as the clinic PC: tests and the native SQLite module run for real.
    runs-on: windows-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Refuse a tag that is not on main
        shell: bash
        run: |
          git fetch origin main:refs/remotes/origin/main --force
          if ! git merge-base --is-ancestor "$GITHUB_SHA" origin/main; then
            echo "::error::$GITHUB_REF_NAME ($GITHUB_SHA) is not on main. Release with: npm run release -- X.Y.Z"
            exit 1
          fi

      - name: Set up Node
        uses: actions/setup-node@v4
        with:
          node-version: 24

      - name: Tag must match package.json
        shell: bash
        run: |
          V=$(node -p "require('./package.json').version")
          if [ "v$V" != "$GITHUB_REF_NAME" ]; then
            echo "::error::tag $GITHUB_REF_NAME but package.json says $V"
            exit 1
          fi

      - name: Install dependencies
        # --ignore-scripts: better-sqlite3 13 ships its prebuilt binaries in the
        # package; nothing needs to compile (same as SETUP.md for dev machines).
        run: npm ci --ignore-scripts

      - name: Test
        shell: bash
        run: |
          if ! npm test; then
            echo "::warning::npm test failed once - retrying. Check the log above before trusting this release."
            npm test
          fi

      - name: Build and sign
        shell: bash
        env:
          CHILLA_RELEASE_KEY: ${{ secrets.CHILLA_RELEASE_KEY }}
        run: node scripts/build-bundle.mjs --out dist

      - name: Publish the GitHub release
        shell: bash
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          V="${GITHUB_REF_NAME#v}"
          NOTES=RELEASE_NOTES.md
          if [ ! -s "$NOTES" ]; then echo "Release $V" > dist/notes.md; NOTES=dist/notes.md; fi
          gh release create "$GITHUB_REF_NAME" "dist/chilla-$V.tar.gz" "dist/chilla-$V.manifest.json" \
            --title "Chilla $V" --notes-file "$NOTES" --verify-tag
```

- [ ] **Step 2: Check the YAML parses**

```bash
node -e "const t=require('fs').readFileSync('.github/workflows/release.yml','utf8'); if(!/runs-on: windows-latest/.test(t)||!/CHILLA_RELEASE_KEY/.test(t)) process.exit(1); console.log('ok')"
```
Expected: `ok`. (The real check is the first CI run in Task 20.)

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "CI: tag -> tests -> signed bundle -> GitHub Release

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 18: One-time clinic setup kit

**Files:**
- Create: `install/setup/setup-lib.mjs`, `install/setup/setup-lib.test.js`, `install/setup/setup.mjs`, `install/setup/setup.cmd`, `scripts/make-setup.mjs`

- [ ] **Step 1: Write the failing test** — `install/setup/setup-lib.test.js`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pidListeningOn, startupEntryMatches, starterCmd, firewallCmd, looksLikeBotToken, looksLikeChatId, candidateDirs,
} from './setup-lib.mjs';

const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
  '  TCP    0.0.0.0:9000           0.0.0.0:0              LISTENING       4242',
  '  TCP    192.168.1.5:9000       192.168.1.7:51000      ESTABLISHED     4242',
  '  TCP    0.0.0.0:19000          0.0.0.0:0              LISTENING       77',
].join('\r\n');

test('pidListeningOn finds the program listening on a port, not on a longer one', () => {
  assert.equal(pidListeningOn(NETSTAT, 9000), 4242);
  assert.equal(pidListeningOn(NETSTAT, 8001), null);
});

test('old autostart entries are recognised by start-easymed or by the old folder inside them', () => {
  assert.equal(startupEntryMatches({ name: 'a.cmd', bytes: Buffer.from('call start-easymed.bat') }, null), true);
  assert.equal(startupEntryMatches({ name: 'b.lnk', bytes: Buffer.from('C:\\Program Files\\easymed.uz\\x', 'utf16le') }, 'C:\\Program Files\\easymed.uz'), true);
  assert.equal(startupEntryMatches({ name: 'c.lnk', bytes: Buffer.from('Telegram.exe', 'utf16le') }, 'C:\\Program Files\\easymed.uz'), false);
});

test('the starter opens EasyMed.cmd minimized; the firewall rule opens the three ports', () => {
  assert.equal(starterCmd('C:\\EasyMed-Chilla'), '@echo off\r\nstart "EasyMed Chilla" /min "C:\\EasyMed-Chilla\\EasyMed.cmd"\r\n');
  assert.match(firewallCmd(), /name=EasyMed-Chilla dir=in action=allow protocol=TCP localport=9000,8001,2575/);
});

test('bot token and chat id shapes', () => {
  assert.equal(looksLikeBotToken('123456789:' + 'a'.repeat(35)), true);
  assert.equal(looksLikeBotToken('hello'), false);
  assert.equal(looksLikeChatId('123456789'), true);
  assert.equal(looksLikeChatId('-1001234567890'), true);
  assert.equal(looksLikeChatId('@me'), false);
});

test('candidateDirs lists folders that hold an old EasyMed (server + database)', () => {
  const tree = new Set([
    'C:\\x\\easymed.uz\\server\\index.js', 'C:\\x\\easymed.uz\\data\\easymed.db', 'C:\\x\\other\\server\\index.js',
  ]);
  const found = candidateDirs({ roots: ['C:\\x'], readdir: () => ['easymed.uz', 'other', 'missing'], exists: (p) => tree.has(p) });
  assert.deepEqual(found, ['C:\\x\\easymed.uz']);
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `node --experimental-vm-modules --test install/setup/setup-lib.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `install/setup/setup-lib.mjs`**

```js
import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — the pure parts of setup.mjs, tested on their own.
export const DEFAULT_ROOT = 'C:\\EasyMed-Chilla';
export const FIREWALL_RULE = 'EasyMed-Chilla';
export const PORTS = [9000, 8001, 2575];   // app, public site, LIS (analyzers)

/** PID listening on `port` in `netstat -ano -p TCP` output, or null. */
export function pidListeningOn(netstatText, port) {
  for (const line of String(netstatText).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f[0] === 'TCP' && f[3] === 'LISTENING' && f[1].endsWith(':' + port)) return Number(f[4]);
  }
  return null;
}

export function isOldInstall(dir, exists = fs.existsSync) {
  return exists(path.win32.join(dir, 'server', 'index.js')) && exists(path.win32.join(dir, 'data', 'easymed.db'));
}

/** Child folders of `roots` that hold an old EasyMed (server\index.js + data\easymed.db). */
export function candidateDirs({ roots, readdir = (d) => fs.readdirSync(d), exists = fs.existsSync, skip = [] }) {
  const out = [];
  for (const r of roots) {
    let names = [];
    try { names = readdir(r); } catch { continue; }
    for (const n of names) {
      const d = path.win32.join(r, n);
      if (!skip.includes(d) && isOldInstall(d, exists)) out.push(d);
    }
  }
  return out;
}

/** A Startup-folder entry that starts the old EasyMed (.cmd/.bat text or a .lnk's UTF-16 target). */
export function startupEntryMatches({ bytes }, oldRoot) {
  const hay = (bytes.toString('utf8') + '\n' + bytes.toString('utf16le')).toLowerCase();
  return hay.includes('start-easymed') || Boolean(oldRoot && hay.includes(oldRoot.toLowerCase()));
}

export function starterCmd(root) {
  return `@echo off\r\nstart "EasyMed Chilla" /min "${path.win32.join(root, 'EasyMed.cmd')}"\r\n`;
}

export function firewallCmd() {
  return `@echo off\r\nnetsh advfirewall firewall add rule name=${FIREWALL_RULE} dir=in action=allow protocol=TCP localport=${PORTS.join(',')}\r\n`;
}

export function looksLikeBotToken(t) { return /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(String(t || '').trim()); }
export function looksLikeChatId(id) { return /^-?\d{3,20}$/.test(String(id || '').trim()); }
```

- [ ] **Step 4: Run the test — expect pass**

Run: `node --experimental-vm-modules --test install/setup/setup-lib.test.js`
Expected: 5 pass, 0 fail.

- [ ] **Step 5: Create `install/setup/setup.mjs`** (runs only inside the kit, where `./updater/` exists)

```js
// UPDATER_V1 — one-time setup of the self-updating Chilla install. Started by
// setup.cmd with the freshly downloaded runtime\node.exe:  node setup.mjs C:\EasyMed-Chilla
// Order keeps the clinic's downtime short: everything that can happen while the
// old EasyMed still runs happens first; it is stopped only to copy the database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { layout } from './updater/paths.js';
import { fetchLatestRelease } from './updater/github.js';
import { stageRelease } from './updater/apply.js';
import { pointCurrent, readCurrent } from './updater/junction.js';
import { releasePublicKey } from './updater/release-key.js';
import { REPO, GITHUB_API, readUpdateConfig, writeUpdateConfig } from './updater/config.js';
import { notify } from './updater/notify.js';
import { makeLogger } from './updater/log.js';
import {
  DEFAULT_ROOT, PORTS, FIREWALL_RULE, pidListeningOn, isOldInstall, candidateDirs, startupEntryMatches,
  starterCmd, firewallCmd, looksLikeBotToken, looksLikeChatId,
} from './setup-lib.mjs';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q, def = '') => (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim() || def;
const yes = async (q) => /^(y|yes|д|да|ha)$/i.test(await ask(`${q} (y/n)`, 'n'));
const step = (n, t) => console.log(`\n=== ${n}. ${t} ===`);
function stop(msg) { console.error(`\nSTOPPED: ${msg}`); rl.close(); process.exit(1); }

async function reachable(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'easymed-chilla-setup' } });
    return r.status < 500;
  } catch { return false; }
}

function firewallRuleExists() {
  return spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${FIREWALL_RULE}`], { windowsHide: true }).status === 0;
}

async function waitHealthy(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return true;
    } catch { /* not yet */ }
    await new Promise((res) => setTimeout(res, 2000));
  }
  return false;
}

async function main() {
  const root = path.resolve(process.argv[2] || DEFAULT_ROOT);
  const L = layout(root);
  const log = makeLogger(L.logFile, { echo: false });
  console.log(`EasyMed Chilla setup -> ${root}`);

  step(1, 'Checks');
  for (const u of ['https://api.github.com', 'https://api.telegram.org']) {
    if (!(await reachable(u))) stop(`cannot reach ${u}. Check the internet connection. Nothing was changed.`);
  }
  const publicKey = releasePublicKey();
  if (!publicKey) stop('updater\\release-public-key.pem is missing from this setup folder.');
  console.log('Internet: OK. Release key: OK.');

  step(2, 'Download the program');
  let current = readCurrent(L);
  if (current) {
    console.log(`Already installed: ${current}. Keeping it (it updates itself).`);
  } else {
    const r = await fetchLatestRelease({ repo: REPO, apiBase: GITHUB_API });
    if (!r.ok) stop(`cannot read the latest release of ${REPO} (${r.reason}).`);
    fs.mkdirSync(L.versionsDir, { recursive: true });
    const st = await stageRelease({ L, release: r.release, installedVersion: null, publicKey, log });
    if (!st.ok) stop(`could not download ${r.release.version}: ${st.reason}${st.detail ? ` (${st.detail})` : ''}`);
    pointCurrent(L, st.version);
    current = st.version;
    console.log(`Installed ${current} (signature checked).`);
  }
  for (const f of ['EasyMed.cmd', 'recover.cmd']) fs.copyFileSync(path.join(L.versionsDir, current, 'install', f), path.join(root, f));

  step(3, 'Telegram reports to you');
  if (readUpdateConfig(L.configFile).telegram && !(await yes('Telegram is already set up. Change it?'))) {
    console.log('Keeping the Telegram settings.');
  } else {
    const token = await ask('Your bot token from @BotFather (empty = skip)');
    if (token) {
      const chatId = await ask('Your chat id');
      if (!looksLikeBotToken(token) || !looksLikeChatId(chatId)) {
        console.log('That does not look like a bot token and chat id. Skipped: run setup again to set it.');
      } else {
        writeUpdateConfig(L.configFile, { token, chatId });
        const ok = await notify(readUpdateConfig(L.configFile), 'Chilla: setup is running.');
        console.log(ok ? 'Test message sent.' : 'Test message NOT sent: check the token and chat id, and that you pressed Start in the bot.');
      }
    }
  }

  step(4, 'Firewall (other clinic PCs and the lab analyzers)');
  if (firewallRuleExists()) {
    console.log('Firewall rule already there.');
  } else if (await yes(`Open TCP ${PORTS.join(', ')} in Windows Firewall? Windows will ask for administrator permission.`)) {
    const f = path.join(os.tmpdir(), 'chilla-firewall.cmd');
    fs.writeFileSync(f, firewallCmd());
    spawnSync('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${f.replace(/'/g, "''")}' -Verb RunAs -Wait`], { stdio: 'inherit' });
    console.log(firewallRuleExists() ? 'Firewall rule added.' : 'Firewall rule NOT added: other PCs may not connect. Run setup again and accept the prompt.');
  }

  step(5, 'Clinic data from the old EasyMed');
  let oldRoot = null;
  if (fs.existsSync(L.dbFile)) {
    console.log('This folder already has data\\easymed.db. Nothing is copied.');
  } else {
    const found = candidateDirs({
      roots: [path.join(os.homedir(), 'Desktop'), 'C:\\', 'C:\\Program Files', 'D:\\'], skip: [root],
    });
    found.forEach((d, i) => console.log(`  ${i + 1}) ${d}`));
    let answer = await ask('Old EasyMed folder (a number from the list, or the full path)', found.length === 1 ? '1' : '');
    if (/^\d+$/.test(answer)) answer = found[Number(answer) - 1] || '';
    if (!answer || !isOldInstall(answer)) stop(`"${answer}" has no server\\index.js and data\\easymed.db.`);
    oldRoot = answer;

    const pid = pidListeningOn(execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }), 9000);
    if (pid) {
      const image = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).trim();
      if (!/^"node\.exe"/i.test(image)) stop(`port 9000 is used by ${image.split(',')[0]}, not by EasyMed.`);
      if (!(await yes('The old EasyMed is running. Stop it now? Staff lose the connection until the new one starts (about a minute).'))) {
        stop('the old EasyMed must be stopped so the database is copied safely. Nothing was copied.');
      }
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'inherit' });
      await new Promise((r) => setTimeout(r, 3000));
    }
    fs.cpSync(path.join(oldRoot, 'data'), L.dataDir, { recursive: true, force: false, errorOnExist: false });
    console.log(`Copied ${oldRoot}\\data to ${L.dataDir}. The old folder was not changed.`);
  }

  step(6, 'Start with Windows');
  const startupDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  fs.mkdirSync(startupDir, { recursive: true });
  const starter = path.join(startupDir, 'EasyMed-Chilla.cmd');
  const old = fs.readdirSync(startupDir).filter((n) => n !== 'EasyMed-Chilla.cmd').filter((n) => {
    try { return startupEntryMatches({ name: n, bytes: fs.readFileSync(path.join(startupDir, n)) }, oldRoot); } catch { return false; }
  });
  if (old.length && (await yes(`Old autostart entries found: ${old.join(', ')}. Move them to ${root}\\old-startup?`))) {
    fs.mkdirSync(path.join(root, 'old-startup'), { recursive: true });
    for (const n of old) fs.renameSync(path.join(startupDir, n), path.join(root, 'old-startup', n));
  }
  if (await yes('Start EasyMed automatically when this Windows user logs in?')) {
    fs.writeFileSync(starter, starterCmd(root));
    console.log(`Added ${starter}`);
  }

  step(7, 'Start EasyMed');
  console.log('If Windows asks whether node.exe may use the network: click ALLOW.');
  console.log('Never click Cancel there: Cancel creates a rule that BLOCKS the other PCs.');
  const launcher = path.join(os.tmpdir(), 'chilla-start.cmd');
  fs.writeFileSync(launcher, starterCmd(root));
  spawn('cmd.exe', ['/c', launcher], { detached: true, stdio: 'ignore' }).unref();
  console.log('Waiting for http://localhost:9000 ...');
  if (!(await waitHealthy(9000, 180000))) {
    stop('EasyMed did not answer within 3 minutes. Look at the EasyMed window and data\\update.log.');
  }
  await notify(readUpdateConfig(L.configFile), `Chilla: installed ${readCurrent(L)} in ${root}.`);
  console.log(`\nDone. EasyMed ${readCurrent(L)} is running.`);
  console.log('Log in at http://localhost:9000 and check that patients, the queue and today\'s visits are there.');
  console.log('Then open http://<this PC address>:9000 from another clinic PC.');
  rl.close();
}

main().catch((e) => stop((e && e.stack) || String(e)));
```

- [ ] **Step 6: Create `install/setup/setup.cmd`**

```bat
@echo off
rem EasyMed Chilla - one-time setup. Double-click this file.
rem Downloads Node.js (pinned version, checked by SHA256) into <install>\runtime,
rem then hands over to setup.mjs. No PowerShell needed for any of this.
setlocal EnableExtensions
title EasyMed Chilla - setup
cd /d "%~dp0"

rem Node.js for the clinic PC. To move to a newer Node 24, change both lines:
rem the SHA256 is the node-v<version>-win-x64.zip line of
rem https://nodejs.org/dist/v<version>/SHASUMS256.txt
set "NODE_VER=24.24.0"
set "NODE_SHA=97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"

echo.
echo  EasyMed Chilla - one-time setup
echo  ===============================
echo.
ver | findstr /c:"Version 10." >nul
if errorlevel 1 (
  echo This needs Windows 10 or 11.
  goto fail
)
if /i not "%PROCESSOR_ARCHITECTURE%"=="AMD64" (
  echo This needs 64-bit Windows.
  goto fail
)
where curl.exe >nul 2>nul || ( echo curl.exe is missing - Windows 10 version 1803 or newer is needed. & goto fail )
where tar.exe >nul 2>nul || ( echo tar.exe is missing - Windows 10 version 1803 or newer is needed. & goto fail )

set "ROOT=C:\EasyMed-Chilla"
set /p "ROOT=Install folder [C:\EasyMed-Chilla]: "

if exist "%ROOT%\runtime\node.exe" goto havenode
echo.
echo Downloading Node.js %NODE_VER% ...
set "ZIP=%TEMP%\node-v%NODE_VER%-win-x64.zip"
curl.exe -fL --retry 3 -o "%ZIP%" "https://nodejs.org/dist/v%NODE_VER%/node-v%NODE_VER%-win-x64.zip"
if errorlevel 1 ( echo Download failed - check the internet connection. & goto fail )
set "GOT="
for /f "skip=1 delims=" %%H in ('certutil -hashfile "%ZIP%" SHA256') do if not defined GOT set "GOT=%%H"
set "GOT=%GOT: =%"
if /i not "%GOT%"=="%NODE_SHA%" ( echo The Node.js download is not the expected file - stopped. & del "%ZIP%" & goto fail )
set "UNZ=%TEMP%\chilla-node-%RANDOM%"
mkdir "%UNZ%"
tar.exe -xf "%ZIP%" -C "%UNZ%"
if errorlevel 1 ( echo Could not unpack Node.js. & goto fail )
mkdir "%ROOT%\runtime" 2>nul
copy /y "%UNZ%\node-v%NODE_VER%-win-x64\node.exe" "%ROOT%\runtime\node.exe" >nul
if errorlevel 1 ( echo Could not copy node.exe into %ROOT%\runtime. & goto fail )
rmdir /s /q "%UNZ%"
del "%ZIP%"

:havenode
echo Node.js: OK
"%ROOT%\runtime\node.exe" "%~dp0setup.mjs" "%ROOT%"
if errorlevel 1 goto fail
echo.
pause
exit /b 0

:fail
echo.
echo Setup did not finish.
pause
exit /b 1
```

- [ ] **Step 7: Create `scripts/make-setup.mjs`**

```js
#!/usr/bin/env node
// UPDATER_V1 — builds dist/chilla-setup/, the folder taken to the clinic:
//   setup.cmd  setup.mjs  setup-lib.mjs  package.json (type: module)  README.txt
//   updater/   the updater modules + release-public-key.pem, so even the very
//              first install is signature-checked
// Rebuild it after any release-key change. It holds no secrets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(REPO, 'dist', 'chilla-setup');
const SRC = path.join(REPO, 'install', 'setup');
const UPD = path.join(REPO, 'server', 'updater');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'updater'), { recursive: true });

// cmd.exe needs CRLF whatever the working copy has.
fs.writeFileSync(path.join(OUT, 'setup.cmd'), fs.readFileSync(path.join(SRC, 'setup.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));
for (const f of ['setup.mjs', 'setup-lib.mjs']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2) + '\n');

if (!fs.existsSync(path.join(UPD, 'release-public-key.pem'))) {
  console.error('server/updater/release-public-key.pem is missing - run scripts/release-keygen.mjs first.');
  process.exit(1);
}
for (const f of fs.readdirSync(UPD)) {
  const keep = (f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'testkit.js') || f === 'release-public-key.pem';
  if (keep) fs.copyFileSync(path.join(UPD, f), path.join(OUT, 'updater', f));
}
fs.writeFileSync(path.join(OUT, 'README.txt'), [
  'EasyMed Chilla - one-time setup',
  '',
  '1. Copy this folder to the clinic server PC (any place, e.g. the Desktop).',
  '2. Double-click setup.cmd and answer its questions.',
  '3. When Windows asks whether node.exe may use the network: Allow (never Cancel).',
  '',
  'After setup EasyMed starts with Windows and installs new versions by itself.',
  '',
].join('\r\n'));
console.log('Built ' + OUT);
```

- [ ] **Step 8: Build the kit and check it imports cleanly**

```bash
node scripts/make-setup.mjs
ls dist/chilla-setup dist/chilla-setup/updater
file dist/chilla-setup/setup.cmd
cd dist/chilla-setup && node -e "import('./updater/apply.js').then(()=>import('./setup-lib.mjs')).then(()=>console.log('imports ok'))"; cd - >/dev/null
```
Expected: `setup.cmd setup.mjs setup-lib.mjs package.json README.txt updater`; `updater/` has no `*.test.js` and no `testkit.js` but has `release-public-key.pem`; `setup.cmd` has CRLF; `imports ok`.

- [ ] **Step 9: Run the whole suite and commit**

```bash
npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"
git add install/setup scripts/make-setup.mjs
git commit -m "One-time clinic setup kit

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Expected: `ℹ fail 0`.

---

### Task 19: Documentation

**Files:**
- Create: `docs/RELEASING.md`
- Modify: `CLAUDE.md`, `SETUP.md`

- [ ] **Step 1: Create `docs/RELEASING.md`**

~~~~markdown
# Releasing Chilla, and the clinic install

Chilla's EasyMed updates itself from the GitHub Releases of `sadyko/chilla-uyi`.
Design: `docs/superpowers/specs/2026-12-21-chilla-github-updates-design.md`.

## Publish a new version

1. Make the change on `main` and commit it. `npm test` must pass: CI refuses otherwise.
2. Put a few lines for the clinic in `RELEASE_NOTES.md` and commit. They are sent
   to your Telegram with the update. Replace them every release.
3. `npm run release -- 1.3.0` — shows the notes, asks, then commits the version,
   tags `v1.3.0` and pushes.
4. `gh run watch -R sadyko/chilla-uyi` — Actions tests, builds and signs
   `chilla-1.3.0.tar.gz` and publishes the release.
5. The clinic installs it the next time its PC starts, or between 07:30 and 08:00
   if the PC stayed on. Telegram tells you one of:
   - `Chilla: 1.2.0 → 1.3.0 updated.`
   - `Chilla: 1.3.0 failed to start, returned to 1.2.0. Database restored…`
   - `Chilla: could not prepare update 1.3.0 (<reason>). Still on 1.2.0.`

Rules:
- Versions are `X.Y.Z` and always go up. A version that failed at the clinic is
  never retried there: fix it and release a higher number.
- Never move or delete a published tag.
- The repo is public: no tokens, passwords, keys or patient data in it, ever.

## Database changes

Migrations run forward only, at server start. Automatic rollback puts the
pre-update database copy back only when the new version never started, so no
user data is lost. After a version has been running at the clinic, going back
(`recover.cmd`) keeps the database as it is. So a migration must leave the
database usable by the previous version: add tables and columns; do not rename
or drop in the same release that starts using the new shape.

## The release key

- Private: `%USERPROFILE%\.chilla-release\release.key` + the GitHub secret
  `CHILLA_RELEASE_KEY` + your offline copy. Never in the repo.
- Public: `server/updater/release-public-key.pem` (committed; in every release).
- If the private key is lost: run `scripts/release-keygen.mjs` again (move the old
  `.pem` away first), set the new secret, release, and run setup at the clinic
  again by hand: the installed version only trusts the old key.

## The clinic folder

```
C:\EasyMed-Chilla\
  EasyMed.cmd        launcher (started from the Startup folder)
  recover.cmd        go back one version by hand
  runtime\node.exe   Node 24
  versions\<v>\      the program, one folder per version (3 kept)
  current            junction -> versions\<v>
  data\              database, files, keys, backups\  (shared by all versions)
  data\update.json   your Telegram bot token + chat id
  data\update.log    what the updater did
```

Status at the clinic (cmd):
```
cd /d C:\EasyMed-Chilla
set EASYMED_ROOT=%CD%
runtime\node.exe current\server\update-cli.js status
type data\update.log
```

## One-time setup at the clinic

1. Here: `npm run build:setup` → `dist\chilla-setup\`. Take that folder along.
2. There: copy it to the server PC, double-click `setup.cmd`, answer the questions:
   install folder (default `C:\EasyMed-Chilla`), Telegram bot token + chat id,
   firewall (yes; accept the admin prompt), the old EasyMed folder, stop the old
   EasyMed (yes), autostart (yes).
3. When Windows asks whether `node.exe` may use the network: **Allow**. Cancel
   creates a block rule and the other PCs cannot connect.
4. Check: log in at `http://localhost:9000`; patients, queue and today's visits are
   there; another clinic PC opens `http://<server address>:9000`; analyzer results
   arrive (LIS port 2575); Telegram said "installed".
5. If it goes wrong: close the EasyMed window, delete
   `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EasyMed-Chilla.cmd`,
   start the old folder the old way. Setup never changes the old folder.

Autostart runs when a Windows user logs in. A PC that stays at the login screen
needs auto-login to start EasyMed by itself.

## No Telegram message after a release

- Check the Actions run: `gh run list -R sadyko/chilla-uyi` (a failed test or
  build means nothing was published).
- The clinic PC may simply be off: it updates at its next start.
- A new version that **hangs** at start (never answers, never exits) is not rolled
  back automatically and sends nothing. At the clinic: close the EasyMed window,
  double-click `recover.cmd`, start EasyMed again; then fix and release a higher
  version.
~~~~

- [ ] **Step 2: Update `CLAUDE.md`**

In `CLAUDE.md`, after the `## Overview` paragraph, add:
```markdown
**Chilla edition.** This repository (`sadyko/chilla-uyi`, public) is the Chilla
clinic's own EasyMed, adapted to Chilla Uyi. It is NOT kept in step with the main
EasyMed (`sadyko/easymed-local`): Chilla changes are made here, and anything
wanted from the main EasyMed is ported by hand, never merged. It updates itself
from this repo's GitHub Releases:
`server/updater/`, `install/`, `scripts/build-bundle.mjs`, `.github/workflows/release.yml`;
runbook `docs/RELEASING.md`. The updater is the one outbound network use: it only
reads from GitHub and sends version numbers/errors to the owner's Telegram — no
clinic data ever leaves the PC. Never commit tokens, keys or patient data: the
repo is public.
```
In `## Conventions`, replace
```markdown
- No network/backend dependencies — all data must live locally.
```
with
```markdown
- No network/backend dependencies — all data must live locally (exception:
  `server/updater/`, see Overview).
- The data folder comes from `getDataDir()` (`server/data-dir.js`), never from a
  path relative to the code: installed, the code runs from `versions\<v>\`.
```

- [ ] **Step 3: Update `SETUP.md`**

Append:
```markdown
## At the Chilla clinic

The clinic does not run `npm start`. It runs the self-updating install made by
the setup kit (`npm run build:setup`): `C:\EasyMed-Chilla\EasyMed.cmd`, started
with Windows, installing each GitHub release by itself. See `docs/RELEASING.md`.
```

- [ ] **Step 4: Commit**

```bash
git add docs/RELEASING.md CLAUDE.md SETUP.md
git commit -m "Docs: releasing and the clinic install

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 20: Secret scan, first push, signing secret, release 1.0.0

Everything in this task is outward-facing. Each push/secret step needs the owner's explicit yes at that moment.

- [ ] **Step 1: Scan what will be published — report locations only, never the matched values**

```bash
git ls-files | wc -l
git grep -nIE "[0-9]{8,10}:[A-Za-z0-9_-]{35}" -- . | cut -d: -f1,2 | sed 's/$/  [telegram-token-like]/'
git grep -nIE "BEGIN [A-Z ]*PRIVATE KEY" -- . | cut -d: -f1,2 | sed 's/$/  [private key]/'
git grep -nIiE "(api[_-]?key|secret|passw(or)?d|token)[\"']?\s*[:=]\s*[\"'][^\"' ]{12,}" -- . ':!*.test.js' ':!*.test.mjs' | cut -d: -f1,2 | sed 's/$/  [credential-like]/'
git grep -nIE "\+?998[ -]?\(?[0-9]{2}\)?[ -]?[0-9]{3}[ -]?[0-9]{2}[ -]?[0-9]{2}" -- . | cut -d: -f1 | sort | uniq -c | sed 's/$/  [uz phone numbers]/'
git ls-files | grep -iE "\.db$|\.sqlite|\.key$|\.env|backup|\.xlsx$" ; echo "(files above must not exist)"
```
Show the owner the list of `file:line [kind]` and phone-number counts per file. Do not print the values. For each hit the owner decides: fake test data (keep) or real (remove).

If anything real is removed, the value is still inside the earlier local commits. Nothing is pushed yet, so collapse the local history into one commit before pushing (with the owner's yes):
```bash
git reset --soft "$(git rev-list --max-parents=0 HEAD)"
git commit --amend -m "Chilla: EasyMed for Chilla Uyi with self-updates from GitHub Releases

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Then run the scan again; it must come back clean for what was removed.

- [ ] **Step 2: Owner's yes → push `main`**

Ask: "Push the code to the public repo github.com/sadyko/chilla-uyi now?" On yes:
```bash
git remote add origin https://github.com/sadyko/chilla-uyi.git
git push -u origin main
gh repo view sadyko/chilla-uyi --json defaultBranchRef --jq .defaultBranchRef.name
```
Expected: `main`.

- [ ] **Step 3: Owner's yes → the `release` environment, the signing secret in it, and who may release**

Follow `docs/RELEASING.md` §4.2 (corrected during Task 19: `release.yml` reads the secret from the `release` *environment*; a plain `gh secret set -R` would make a repository secret, which any workflow can read).

1. Owner creates the `release` environment (Settings → Environments) limited to tags `v*`.
2. Ask: "Store `%USERPROFILE%\.chilla-release\release.key` as the secret CHILLA_RELEASE_KEY of the `release` environment of sadyko/chilla-uyi?" On yes (never open or print the key):
   ```bash
   gh secret set CHILLA_RELEASE_KEY --env release -R sadyko/chilla-uyi < "$USERPROFILE/.chilla-release/release.key"
   gh secret list --env release -R sadyko/chilla-uyi
   gh secret list -R sadyko/chilla-uyi
   ```
   Expected: listed for the environment, NOT listed as a repository secret (delete it there if it is).
3. Owner decides who may release (§4.2 step 4): a required reviewer on the environment (leave "Prevent self-review" OFF when the owner is the only reviewer and pushes the tags: with it on, nobody can approve), and/or a tag ruleset restricting creation, update and deletion of `v*` to the admin.

Remind the owner to keep an offline copy of `release.key`.

- [ ] **Step 3a: Owner → the offline recovery key (before the first release)**

`npm run release`, CI's "Build and sign" and `npm run build:setup` all refuse until `server/updater/recovery-public-key.pem` is committed (`eed389a`; `docs/RELEASING.md` §4.4). The owner makes it himself, with two USB sticks. The agent never opens, prints or copies the private file. In cmd, with the first stick as `E:`:
```
npm run keygen:recovery -- --private E:\chilla-recovery.key
node scripts/release-keygen.mjs --fingerprint E:\chilla-recovery.key
git add server/updater/recovery-public-key.pem
git commit -m "The offline recovery key"
```
Expected: the fingerprint check ends with `  = server/updater/recovery-public-key.pem`. The owner copies the file onto the second stick (and checks it the same way), writes the fingerprint on paper, and keeps both sticks offline. Never a GitHub secret, never in CI. Step 4's `npm run release` pushes the commit with `main`.

- [ ] **Step 4: Owner's yes → release 1.0.0**

`RELEASE_NOTES.md` already says "First self-updating release of EasyMed for Chilla." Ask: "Publish release 1.0.0?" On yes, the owner runs (it asks y/N):
```bash
npm run release -- 1.0.0
gh run watch -R sadyko/chilla-uyi --exit-status
gh release view v1.0.0 -R sadyko/chilla-uyi --json assets --jq '.assets[].name'
```
Expected: the run succeeds; assets `chilla-1.0.0.tar.gz` and `chilla-1.0.0.manifest.json`. If the run fails, read its log (`gh run view --log-failed -R sadyko/chilla-uyi`), fix, and release `1.0.1` (never re-tag 1.0.0).

- [ ] **Step 5: Verify the published release with the clinic's own code**

```bash
S="C:/Users/user/AppData/Local/Temp/claude/s/861449069668/scratchpad/verify-1.0.0"
rm -rf "$S" && mkdir -p "$S/versions" "$S/data"
node --input-type=module -e "
import { layout } from './server/updater/paths.js';
import { fetchLatestRelease } from './server/updater/github.js';
import { stageRelease } from './server/updater/apply.js';
import { releasePublicKey } from './server/updater/release-key.js';
const L = layout(process.argv[1]);
const r = await fetchLatestRelease({ repo: 'sadyko/chilla-uyi', apiBase: 'https://api.github.com' });
console.log(r.ok ? r.release.version : r);
console.log(await stageRelease({ L, release: r.release, installedVersion: null, publicKey: releasePublicKey(), log: console.log }));
" "$S"
ls "$S/versions/1.0.0"
```
Expected: `1.0.0`, `{ ok: true, version: '1.0.0' }`, and the folder holds `server public node_modules install package.json package-lock.json RELEASE_NOTES.md`. Delete `$S`.

---

### Task 21: Rehearsal on the owner's PC

The owner drives the interactive parts; the agent checks results with commands. Port 9000 must be free on this PC (no `npm start` running).

- [ ] **Step 1: Build the kit and run setup into a test folder**

```bash
npm run build:setup
```
Owner: double-click `dist\chilla-setup\setup.cmd`; install folder `C:\EasyMed-Chilla-test`; Telegram: real token + chat id; firewall: **no**; old folder: type `C:\Users\user\Desktop\chilla uyi\easymed.uz (Chilla)` (its `data\` gets copied; nothing runs there); autostart: **no**.

- [ ] **Step 2: Check the install**

```bash
T="/c/EasyMed-Chilla-test"
ls "$T" "$T/versions"
curl -s http://127.0.0.1:9000/api/health
cat "$T/data/update.log"
```
Expected: `EasyMed.cmd recover.cmd runtime versions current data`; `versions/1.0.0`; `{"ok":true}`; Telegram got "setup is running" and "installed 1.0.0".

- [ ] **Step 3: A good update at start-up (1.0.1)**

Change `RELEASE_NOTES.md` to `Rehearsal: start-up update.`, commit, `npm run release -- 1.0.1`, wait for `gh run watch`. Owner: close the test EasyMed window, double-click `C:\EasyMed-Chilla-test\EasyMed.cmd`. Then:
```bash
EASYMED_ROOT="C:/EasyMed-Chilla-test" node server/update-cli.js status
ls "C:/EasyMed-Chilla-test/data/backups"
```
Expected: `"current": "1.0.1"`, pending `null`, `last.ok: true`; one `before-1.0.1-*.db`; Telegram "1.0.0 → 1.0.1 updated." with the notes.

- [ ] **Step 4: A broken update rolls back (1.0.2)**

Add as the first line after the imports of `server/index.js`: `if (process.env.EASYMED_ROOT) throw new Error('rehearsal: broken on purpose');` (it fails only inside an installed folder, so CI's tests still pass), notes `Rehearsal: broken on purpose.`, commit, `npm run release -- 1.0.2`, wait for CI. Owner: close and restart the test EasyMed. Expected within ~30 s: the window shows the crash, then the old version starts; Telegram "1.0.2 failed to start, returned to 1.0.1. Database restored…"; `status` shows `current 1.0.1`, `bad: ["1.0.2"]`.

- [ ] **Step 5: Repair (1.0.3)**

Remove the `if (process.env.EASYMED_ROOT) throw …` line, notes `Rehearsal: repaired.`, commit, `npm run release -- 1.0.3`. Restart the test EasyMed → Telegram "1.0.1 → 1.0.3 updated."

- [ ] **Step 6: recover.cmd**

Owner: close EasyMed, double-click `C:\EasyMed-Chilla-test\recover.cmd`. Expected: "EasyMed now runs 1.0.1 (was 1.0.3)", Telegram "returned by hand…"; restarting EasyMed keeps 1.0.1 (1.0.3 is bad here — only in this test folder).

- [ ] **Step 7: Clean up (owner's yes)**

Owner: close the test EasyMed. Ask: "Delete `C:\EasyMed-Chilla-test`?" On yes: `rm -rf "/c/EasyMed-Chilla-test"`. Restore `RELEASE_NOTES.md` to real clinic notes before the next release. The latest release on GitHub is now 1.0.3 (good) — that is what the clinic will install.

---

### Task 22: Clinic day (owner, on site)

- [ ] `npm run build:setup` on the day before (after the last release), copy `dist\chilla-setup\` to a USB stick.
- [ ] At the clinic: copy the folder to the server PC, double-click `setup.cmd`, follow `docs/RELEASING.md` → "One-time setup at the clinic".
- [ ] Firewall prompt for `node.exe`: **Allow**.
- [ ] Check: local login; another PC at `http://<server address>:9000`; the website on 8001 if used; an analyzer result arrives (port 2575); Telegram "installed".
- [ ] Remove any desktop shortcut to the old `start-easymed.bat`, so nobody starts the old copy (it would only say the port is busy, but it confuses staff).
- [ ] Before anyone prints a patient contract: an admin enters the company details once in Settings (Настройки) → Компания, section «Реквизиты для договора» (legal name, ИНН, bank account, bank, bank code, the director as signed and after «в лице директора»), and checks the address and phone above it (`docs/RELEASING.md` §6.5, step 7). Since `ce81b92` the code holds none of them (migration 113 adds empty columns); until they are entered, the contract prints blank lines in those places. Print one contract to check. Never write the real details into the repo, an issue, a commit or `RELEASE_NOTES.md`.
- [ ] Tell the staff: EasyMed may restart for a few seconds between 07:30 and 08:00, and after the PC is switched on it can take up to a few minutes to start when an update is waiting.
- [ ] Back home: next release as usual (`npm run release -- X.Y.Z`); watch for the Telegram message the next morning.

---

## Review carry-forward (added during execution)

Findings from task reviews that belong to later tasks. The implementer of each task listed must handle them, and the reviewers must check them.

- **Task 11 (flows) — throttle the start-up check.** `runBoot` asks GitHub on every pass. When the server crash-loops, or keeps exiting 3 (port busy), `EasyMed.cmd` goes back to `boot` every ~10 s, about 300 requests an hour. GitHub allows 60 an hour without a token. Skip the network check in `runBoot` if the last check was under 10 minutes ago, keeping the time in `update-state.json`. A newer version that is already staged must still be switched in. Test both cases.
- **Task 11 (flows) and Task 14 (launcher) — environment errors are not a version's fault.** Exit 3 now covers both EADDRINUSE and EACCES on port 9000; this was fixed in Task 2's review round. `runCrashed` must never roll back for exit 3. Check that the notify text still fits: "port 9000 is used by another program or blocked by Windows".
- **Task 12 (runtime/health) — the LIS listener can die without anyone noticing.** If port 2575 fails to bind, the error is only logged, so analyzer results silently stop arriving. Optional: include LIS listener state in the health or confirm step, and send one Telegram message per day if it is down. Treat this as optional and note it in the report if skipped.
- **All later tasks — known local flake.** This PC's dynamic TCP port range is 1024–15000. That range includes ports that `fetch` refuses, so random `listen(0)` tests sometimes fail with `fetch failed` / `bad port`. If a full run fails only on that, re-run once and report both results. CI (windows-latest) uses 49152–65535 and also retries `npm test` once.
- **Task 12 — wiring `startUpdaterRuntime` into `server/index.js` — only after a successful listen.** Express 5's `app.listen(port, cb)` also calls `cb(err)` when the port is busy. Since Task 2's review round, both listen callbacks in `index.js` start with `if (err) return;`. Put `startUpdaterRuntime(...)` after that guard, never before it, and never in a separate callback without it. Otherwise the updater would start, and run its health check, against whatever program holds port 9000.
- **Tasks 9, 11, 13, 14 — one updater at a time (security review of Tasks 3–4, IMPORTANT).** A second `EasyMed.cmd` is easy to start: the Startup shortcut plus a double-click. Its server exits 3, and then `crashed 3` and `goto boot` run `runBoot` every ~10 s while the first server's runtime runs `checkAndStage`. Two hazards follow:
  - Two `stageRelease` calls share `update-tmp\chilla-<v>.tar.gz`, so one can unpack bytes the other wrote after it was hashed. That is a verification bypass.
  - The second launcher's `runBoot` can `switchTo` (backup, set pending, move `current`) while the first server is still writing patients. A later `crashed` then restores the old backup over those records, which is data loss.

  Required fixes:
  - (a) **Single-instance lock.** The running server's updater runtime and every `update-cli.js` command (boot, crashed, recover, check) take the same lock. Use either a TCP listen on `127.0.0.1:47219`, which the OS frees when the process dies (the same pattern as the lab forwarder's `src\lock.js`), or an exclusive `wx` lock file with stale-PID handling. If the lock is held, `update-cli` exits with a new code, `ALREADY_RUNNING_EXIT = 4` in `exit-codes.js`, and `EasyMed.cmd` prints "EasyMed is already running" and exits instead of looping. Test: a second `boot` while the lock is held must not touch state, `current` or `data`.
  - (b) **Per-call temp folder in `stageRelease`.** Download the manifest and tarball into `fs.mkdtempSync(path.join(L.tmpDir, 'stage-'))`, verify, unpack and move from there. Remove only that folder in `finally`, and have `cleanTmp` remove only stale `stage-*` folders. Test: two concurrent `stageRelease` calls for the same version never unpack bytes they did not hash.
- **Task 17 (release.yml) — protect the signing secret.** Put `CHILLA_RELEASE_KEY` in a GitHub *environment* (e.g. `release`) that only `v*` tag pushes can use, and reference it with `environment: release`. Otherwise any workflow that someone with push access adds could sign anything. Add the setup steps to `docs/RELEASING.md`. The owner creates the environment by hand in Task 20.
- **Task 18 (setup.mjs) — no replayed old release on a broken install.** Step 2 calls `verifyManifest(..., { installedVersion: null })` whenever `readCurrent` is null, which includes a broken `current` on an existing install. On that branch, refuse a release older than the newest folder in `versions\` (or `data\update-state.json`'s last known version). That stops it from switching an old build onto a database that newer versions have already migrated.
- **docs/RELEASING.md (Task 19) — known limits.** A party controlling the download could serve a genuine but superseded release that is still newer than the installed one, or withhold new releases. `created_at` is signed but not used. Accepted for v1; write it down. Also write down: never change `canonical()` or the payload keys. Installed clinics verify with their own copy; the golden-bytes test in `canonical.test.js` / `manifest.test.js` guards this.
- **Task 17 (addition) — the environment alone is not enough.** Someone with push access can push a `v*` tag whose commit carries their own workflow. Also add a required reviewer on the `release` environment (the owner, with "prevent self-review"), or a tag ruleset limiting who may create `v*` tags. Document both steps in `docs/RELEASING.md`, and have the owner do them in Task 20.
- **Task 9 (stageRelease) — do not freeze the clinic while unpacking.** `unpack` uses `execFileSync`, which stalls the running server's event loop (measured at 1.86 s for a 15 MB bundle on an SSD; longer on an HDD with Defender), freezing HTTP and the LIS listener. Add an async `unpackAsync` (promisified `execFile`) to `tar.js` and `await` it in `stageRelease`. Prefer `fs.promises.rm` over `rmSync` there too. Before renaming the unpacked `.tmp` folder into `versions\<v>`, scan it and refuse the release if any symlink or junction is inside (`lstat().isSymbolicLink()`). This is defence in depth: the bundle is already signed.
- **Task 11 (flows) — `runBoot` heals a missing or dangling `current`.** After the Tasks 5–7 review round, `readCurrent` returns null for a missing, dangling or out-of-tree junction. `runBoot` must then repair instead of only logging. With a pending switch, call `rollbackPending`. Without one, `pointCurrent` at the newest usable version in `versions\` that is not marked bad. In both cases send one Telegram message per day: "Chilla: the program folder link was broken and has been repaired (now X)". If nothing usable exists, notify "run recover.cmd / setup again". Test all three cases.
- **Task 14 (EasyMed.cmd) — survive a missing `current`.** `:boot` and the `crashed` call run `current\server\update-cli.js`. If `current` is missing, that fails with MODULE_NOT_FOUND and the launcher loops forever without reaching the repair in `runBoot`. Use the same CLI fallback that `recover.cmd` has: pick `update-cli.js` from the newest `versions\*` folder when `current\server\update-cli.js` does not exist.
- **Tasks 9, 11, 13, 18 — API changes from the Tasks 5–7 review round (adapt the plan's code to these):**
  - `readCurrent(L)` returns null for a missing, dangling or out-of-tree `current`, and for a version folder without `server\index.js`. Every caller must treat null as "no usable current": apply code around plan lines 1850/1896/1911, `runRecover` (~2435, must not crash on null), and setup (~3496).
  - `pointCurrent(L, v)` restores the old link and rethrows if creating the new one fails. A throw therefore leaves the old `current` in place.
  - `writeState`/`updateState` can throw after 10 rename retries. Callers in the apply code (~1861/1886/1899/1904) must handle that. Pass `log` to `readState(file, log)` / `updateState(file, change, log)` so that corruption is recorded. `readState` keeps unknown keys, so `lastCheckAt` (Task 11 throttle) can live there. A `pending` without valid `from`/`to` reads as null.
  - Use `await unpackAsync(tarPath, destDir)` (positional arguments) in Task 9; `unpack({tarPath, destDir})` stays for sync callers.
  - `notify(..., { onFail })` reports `'no-config' | 'http <status>' | 'network'`, never the token. Wire `onFail: (r) => log('telegram: ' + r)` in the flows context (~2281).
  - `tarCommand()` throws on Windows when System32 `tar.exe` is missing. Boot and setup must report that as "cannot update", not crash.
- **Tasks 9, 11, 13 — `readState` can throw.** On a persistent read error, such as a file locked by antivirus, it throws after retries. Callers must treat that as "cannot read state: do nothing destructive". That means no rollback, no switch and no prune; log it and retry later. It must never be read as "no pending". A state recovered from `.bak` always has `pending: null`, by design: losing an automatic rollback is safe, resurrecting one is not.
- **Task 9 — downloader options.** `downloadToFile` refuses to run without a finite `maxBytes`. Pass `MAX_MANIFEST_BYTES` for the manifest and the signed `size` for the tarball. It refuses a non-https final URL unless `allowHttp: true` is set. Thread `allowHttp` through the flows/stage context as a TEST-ONLY option (the `fakeGithub` tests are http). Production code and config must never set it.
- **Task 9 (apply.js) — downloader timeouts, after the Task 8 review fix lands.** `downloadToFile` now needs `timeoutMs` (otherwise `no_timeout`), takes `idleTimeoutMs` (default 60 s, reset on every chunk) and can fail with `timeout`, `tls` or `rate_limited` (with `retryAt`). Manifest: `timeoutMs: 30_000`. Tarball: `timeoutMs: Math.max(10 * 60_000, Math.ceil(p.size / 20_480) * 1000)` (at least 20 KB/s), `idleTimeoutMs: 60_000`. Pass `reason`, `detail` and `retryAt` of a failed download through in the stage result.
- **Task 11 (flows) — slow or blocked networks (Task 8 review).**
  - After a failed tarball download, wait before the next try: 2 h, doubling up to 24 h (`downloadFailures`, `nextDownloadAt` in state). Reset on success or when a newer version appears.
  - `rate_limited`: set `nextCheckAt = retryAt` in state and only log it. Never notify.
  - Notify at most once a day for repeated `timeout`, and for `tls` ("this PC blocks or inspects HTTPS, perhaps antivirus HTTPS scanning").
  - `runBoot` never starts a long download before the server starts. It switches only to a version that is already staged. Downloads run in the server's runtime.
  - `makeContext` does not accept `allowHttp`. Only `testContext` may set it.
- **Task 11 (flows) — Task 9's return values.** `rollbackPending` never throws. It returns `{ rolledBack, to, ... }` or a `reason` (`state_unreadable`, `healthy`, `from_missing`, `db_in_use`, `repoint_failed`). `runCrashed`/`runRecover` send "returned to X" only when `rb.rolledBack`. `db_in_use` means "could not roll back, the database is in use": report it and do not switch. `runBoot` calls `cleanTmp(L, { staleMs: 0 })` only after it holds the single-instance lock.
- **Task 12 (runtime) — confirm or roll back before staff work (Task 9 concern 1).** If `confirmAfterStart` sees `unhealthy`, the server exits (not 75, not 3) so the launcher's `crashed` rolls back at once. If `confirmPending` returns a `reason` (`state_unreadable`, `state_write_failed`), that means "try again". Retry every 30 s. After 10 failures, notify the owner once. Never treat it as `nothing_pending`.
- **Task 11/19 — `rolled-back-*.db`.** A rollback keeps the failed version's database as `data\backups\rolled-back-<v>-<stamp>.db`. It may hold staff work, so it is never deleted automatically. The rollback Telegram message names the file. RELEASING.md tells the owner how to look at it and restore records from it by hand.
- **Task 14 (EasyMed.cmd) — trust the Windows certificate store.** Start `node.exe` with `--use-system-ca` (Node 24.14 accepts it) for the server and for every `update-cli.js` call. Then antivirus or company root certificates in the Windows store work for GitHub and Telegram.
- **Task 17 (release.yml) — "latest".** GitHub marks the most recently published release as latest. Pass `--latest` only when the tag is the highest version, otherwise `--latest=false`, so a hotfix to an older line never hides newer releases.
- **Task 18/19 (docs) — proxy.** Node does not read the Windows system proxy or PAC file. If the clinic needs a proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` for the launcher. Document this, and the "latest" rule above, in README/RELEASING.
- **Task 11 (flows) — rollback results after Task 9's spec review (`ee48998`).**
  - `restore_failed` means try again, the same as `db_in_use`. If it keeps happening, notify the owner once a day ("the update to X keeps failing and cannot be rolled back; the backup copy cannot be read").
  - `{ rolledBack:true, restored:false, reason:'never_linked' }` is not a release failure. Do not send "X failed to start". Send "the update to X could not be applied; back on Y". `to` is not marked bad.
  - `switchTo` may throw and leave `current` missing with pending `{ ..., backup:null, neverLinked:true }`. The next `runBoot` heals that through `rollbackPending`.
- **Task 9 (next round, with the downloader timeouts) — stage heartbeat.** `stageRelease` writes `stage-*/alive` (its PID) and touches it every 60 s with an unref'd timer, cleared in `finally`. `cleanTmp` judges staleness by the newest of the mtimes of `alive` and of the folder. It also keeps a folder whose PID is still alive. `STALE_STAGE_MS` becomes about 15 min.
- **Task 11 (flows) — notes from the downloader re-review (`2297032`).**
  - `retryAt` comes from GitHub's clock (`x-ratelimit-reset`, or the HTTP-date form of `retry-after`), and clinic PCs often have a wrong clock. Clamp it: `nextCheckAt = min(max(retryAt, now + 60_000), now + 2 * 3600_000)`.
  - In `github.js`, change the failure clean-up `fs.rmSync(dest, { force, maxRetries: 3, retryDelay: 100 })` to `await fs.promises.rm(...)` with the same options. The sync version can block the running server for about 0.6 s when antivirus holds the file. Keep the test that asserts the order open → close → rm.
- **Task 12 (runtime) — pass `running` to `confirmPending` (Task 9, round 3).** `confirmAfterStart` must always call `confirmPending(L, { running: <this server's package.json version>, ... })`. If it is left out, a healthy new server whose `current` link vanished keeps getting `not_linked`. A later crash would then restore the backup over work done by a version that was healthy, which the spec forbids. `not_linked` means try again, not `nothing_pending`.
- **Tasks 11, 12, 13, 14, 18 — start/serve marks and switching only at boot (Task 9 security review, round 5). This overrides the plan's code where they differ.**
  - **Server order in installed mode (Task 12, `server/index.js`):**
    1. `markStarted(L, { running })` BEFORE `openDb`. If it is not ok, exit with a new `NOT_CONFIRMED_EXIT` (add it to exit-codes.js; the launcher treats it like a crash).
    2. `openDb`, `migrate`, `bootstrapAdmin`.
    3. `confirmPending(L, { running })` BEFORE the LIS listener, the Telegram bots and HTTP `listen`. On a retry reason, try again for about 10 s, then exit `NOT_CONFIRMED_EXIT`. Nothing has been served, so the rollback may restore.
    4. Only then start LIS, the bots and HTTP. The HTTP health check (`confirmAfterStart`) becomes a monitor only: once confirmed, there is never a DB restore.
  - **No fresh DB by accident (Task 12):** in installed mode, if `data\easymed.db` is missing while `data\backups\` has `before-*.db` or the state file exists, log it, notify, and exit. Never create an empty DB with a first-run admin there.
  - **The morning switch moves to boot (Tasks 11, 12, 14):**
    - `maybeSwitchInWindow` no longer calls `switchTo`. Between 07:30 and 08:00, with a newer staged, non-bad version, it stops HTTP, LIS, the bots and the timers, closes the DB, and exits 75.
    - `EasyMed.cmd` goes to `:boot` on 75. `runBoot` holds the single-instance lock, so no server has the DB open, and calls `switchTo` on the newest staged, non-bad version.
    - `switchTo` is never called inside the running server.
  - **`runBoot` with a pending switch (Task 11):**
    - If `pending.restore` or `pending.startedAt` is set (the last run died before confirming, e.g. a power cut), call `rollbackPending` first.
    - If pending has neither, start `to`: that is its first try.
    - Honour `state.attempts`: after 3 never-started tries the version is marked bad.
  - **Task 13 (update-cli):** `backupFromFile` becomes `db-copy.js`'s `snapshotDb`.
  - **Task 18 (setup):** write `versions\<v>\.staged-ok` (holding the tarball sha256) after verifying, because `isUsableVersionDir` requires it.
- **Tasks 11 onward — after round 5 (`0c6ea27`).**
  - `testkit.js` `makeInstall` must write `versions\<v>\.staged-ok` (64 hex chars, see `STAGED_MARK` in apply.js); otherwise `isUsableVersionDir`/`newestStaged` ignore its versions. Update it in Task 11, and remove the local helper in apply.test.js.
  - `rollbackPending` and `prune` are now async, and every API takes the object form `({ L, ... })`.
  - `confirmPending` returns `{ confirmed:false, nothing:true }` when nothing is pending.
  - **Owner reports (Task 11):**
    - `restore_failed` that keeps repeating because the live DB is not SQLite at all → one Telegram message a day naming the set-aside copies. Never delete or overwrite the damaged file automatically.
    - At every boot, if `data\backups\rolled-back-*.db` together use more than 2 GB or more than 10 % of the free space, send one message a day. They are never deleted automatically.
- **Task 12 (`server/index.js`) — nothing writes before the confirm (re-review of `0c6ea27`).**
  - Call `markStarted` unconditionally before `openDb` in installed mode. With no pending switch it returns `{ ok:true, nothing:true }`.
  - Today `server/index.js` arms the shift auto-close timer (about line 29) and starts `startDailyReportJob` (about line 73) before LIS. Move every timer and background job — the shift auto-close, the daily report, the Telegram bots, LIS and anything else that writes or sends — to after `confirmPending` returns `confirmed`, or `nothing`.
  - `rollback_needed` and `rollback_in_progress` from the marks mean: do not serve; exit `NOT_CONFIRMED_EXIT`.
- **Tasks 12 and 14 — never start on an empty or missing database, nor on a damaged one (Task 9, rounds 6–7).**
  - `rollbackPending` returns `live_damaged` when the live file is not SQLite. The pending entry is kept, so both marks refuse and nothing starts.
  - In installed mode, `server/index.js` refuses to start when `data\easymed.db` is missing or 0 bytes while `data\backups\` holds `before-*.db` or `rolled-back-*` files, or the state file exists. It exits with a new `DATA_MISSING_EXIT` and never creates a fresh database with a first-run admin there.
  - `EasyMed.cmd` (Task 14), on `DATA_MISSING_EXIT` or a `crashed` result of `live_damaged`: print a clear Russian message («База данных недоступна или повреждена — программа не запущена. Копии сохранены в data\backups. Сообщите владельцу.») and wait for a key. Do not loop.
  - `update-cli` sends one urgent Telegram message. RELEASING.md (Task 19) describes the manual restore from `data\backups`.
  - **Task 11 — `runBoot` when `rollbackPending` returns a retry reason** (`db_in_use`, `no_space`, `restore_failed`, `state_write_failed`) while `pending.startedAt` is set: do not start anything at once. Wait 60 s and call `rollbackPending` again, up to 5 times. Only then start `current` and notify the owner once.
- **After Task 9's approval (round 7, `1208902`) — follow-ups for later tasks.**
  - **Task 12, first release:** the `DATA_MISSING_EXIT` start guard must ship in the FIRST release that contains this updater. After a `no_copy`/`bad_backup` rollback, it is the *old* version's server that must refuse a missing or empty DB. Treat "SQLite sees 0 pages" the same as "0 bytes" (the same test as `readable()` in apply.js). Test both cases.
  - **Task 11, `runBoot`:** after the 5 retries, starting `current` can let `to` start and confirm when `startedAt` is set but the rollback recorded nothing (an early `no_space` or `db_in_use`). That is acceptable only with the owner notified. Say so in the code comment.
  - **Task 19, RELEASING.md (manual restore):**
    - A pending rollback puts the pre-switch copy back over a hand-repaired database. Clear the pending entry, with `recover.cmd`, before repairing by hand.
    - The byte copies of a damaged DB are named in the log and in the Telegram message. Copy them elsewhere before opening any of them with SQLite: opening a copy whose `-wal` sits beside it lets SQLite delete that `-wal`.
- **Task 19, RELEASING.md — handling the copies (Task 9, round 8 approved, `b5a686e`).**
  - Before looking at any `data\backups\rolled-back-*` file, copy it elsewhere and open the copy read-only.
  - Orphan side files are saved as `rolled-back-<v>-<stamp>.wal-orphan` and `.journal-orphan`. SQLite never pairs these names. To use one, copy it next to a copy of the matching main file and rename it to `<main>-wal` or `<main>-journal` there.
  - Optional hardening for later: set the read-only attribute on the byte copies.
- **After the Task 11 spec review (`361dcab`).**
  - **Task 12 — no gap without the lock.** Between the boot CLI exiting and the runtime taking the lock after `listen`, nobody holds it. A second launcher's boot could then switch or roll back while the first server has the DB open. The server process must take `updateLock` BEFORE `markStarted`, and exit `ALREADY_RUNNING_EXIT` (4) if it is busy. It holds the lock for its whole life. The runtime then reuses that lock and does not take a second one.
  - **Task 14 (EasyMed.cmd):**
    - Boot can take about 5 minutes (rollback retries of 60 s × 5). Do not put a 3-minute timeout on the boot step.
    - On `broken`, show a clear message ("version folder missing: run recover.cmd or setup") instead of looping silently.
  - **Task 18 (setup):** the clinic DB must exist in `data\` before the first `boot`. `liveDbMissing` treats an existing state file as install history, and `notifyOnce` can create that file. Setup copies the old `data\` (step 5) before it writes any state or runs boot.
- **After the Task 11 security review (`0f75f9f`) — HARD requirements for later tasks.**
  - **Task 12 — one context, one lock, held for the server's whole life.**
    - At server start, in installed mode, build ONE context with `makeContext({ root, lock: updateLock() })`.
    - `await ctx.lock.acquire()` BEFORE `markStarted`/`openDb`. If it is `busy`, exit `ALREADY_RUNNING_EXIT` (4) without touching the state or the DB. On `error`/`FOREIGN`, start with updates paused, as flows' lock_failed does.
    - Hand that same context to `startUpdaterRuntime`, and never create a second lock in the process. Two lock objects in one process conflict, and every check would then return `already_running` for good.
    - Inside the server, `acquire()` does not serialise anything, so `checkAndStage`, `maybeSwitchInWindow` and `notifyOnce` must run one at a time. The runtime's `busy` guard does this.
    - Without these, a second launcher can switch while the server has the DB open. The reviewer proved that path to data loss (probe `cr11/p4-server-no-lock.mjs`).
  - **Task 13 (update-cli):** call `process.exit(exitCodeFor(result))` explicitly at the end of every command, so a lingering socket never keeps the lock held.
  - **Task 14 (EasyMed.cmd):**
    - Boot can exceed 5 minutes (6 rollback tries with 5 × 60 s waits). Put no timer on it.
    - Exit 7 (`INSTALL_BROKEN_EXIT`): show "the installed version is missing: run recover.cmd or setup" and wait for a key.
    - Exit 4 from the server never triggers a rollback.
- **Tasks 12 and 18 — install history (Task 11, round 3).** Setup (Task 18) writes `state.installed = { version, at }` once the data has been copied. `hasHistory(L)` in flows.js must also count `installed`; add it in Task 12 together with the start check. Without it, an install that only ever ran checks and never switched has no history. If its DB then disappeared, the server would create an empty DB with a first-run admin. Task 12's start check reuses `hasHistory` together with `liveDbMissing` and its own 0-pages test.
- **state.js comment:** `notified` moved to `data\update-memo.json` (memo.js). Update the stale comment in state.js the next time that file is touched.
- **Task 14 — launcher files become required (Task 15).** `scripts/build-bundle.mjs` has a `WARN_ONLY` set holding `install/EasyMed.cmd` and `install/recover.cmd`, so a build warns instead of failing while they don't exist. When Task 14 creates them, delete `WARN_ONLY` and its branch in `main()`: both files are hard `MUST_HAVE` again.
- **Task 15 as built.** Besides the plan's `EXCLUDE`, the bundle refuses a `FORBIDDEN` list at any depth:
  - `.env*`, `*.key`, `*.log`, `*.db-wal|shm|journal`, `*.db`, `*.sqlite*`, `*.bak`, `*.p12`, `*.pfx`;
  - every `*.pem` except `server/updater/release-public-key.pem`;
  - `.claude/` and any `lis-forwarder` / `LIS Forwarder` folder.

  After packing, `tar -tzf` re-checks every entry (`isForbiddenEntry`) and deletes the tarball on a match. Task 16's release check and Task 17's CI may rely on this.
- **Task 12 — a lost lock (Task 11, round 5).**
  - `updateLock({ onLost })` calls `onLost` once if the lock's worker thread dies unexpectedly; `lock.held` then turns false.
  - The server runtime passes an `onLost` that logs and pauses updates for the rest of the process's life.
  - Every destructive step checks `lock.held` first and skips with a log line when it is false: the window switch (exit 75), any rollback or restore, and staging.
  - A busy lock with `code: 'SILENT'` is still `reason: 'busy'`, so exit 4 applies to it as well.
- **Task 12 — a SQLite binding that fails to load must count as "never started" (Task 13; corrected in Task 11 round 5).**
  - better-sqlite3 13 loads its native `.node` file at the first `new Database()`, not at import. A static import alone therefore proves nothing.
  - `server/index.js` must force the binding to load BEFORE `markStarted`. Open `new Database(':memory:')` once and close it, or use db-copy.js's loader probe. If that throws, exit with a non-75, non-4 code before `markStarted`. The pending switch then counts as "never started", and `update-cli crashed` rolls it back by re-pointing the junction only. The updater loads SQLite lazily (Task 11 round 5) and needs no database for that.
  - Never let the first real SQLite load happen after `markStarted`. That would look like "started", and the rollback would need a restore, which cannot run without SQLite (`sqlite_unavailable`, waits).
  - `server/update-cli.js` must not import anything that loads better-sqlite3 at import time, such as `server/db`.
- **Task 13 as built.** `server/update-cli.js` exports `run(argv, { ctx, env })`, and `main()` ends with `process.exit(code)`. The codes are:
  - `exitCodeFor(result)` for boot, crashed, recover and check;
  - 0 for status;
  - 2 for bad usage;
  - 0 for an unexpected throw, logged with `[updater]`.

  The CLI takes no lock of its own.
- **Task 18 — the first version needs `.staged-ok` (Task 14).** The launcher's fallback (`:findcli` in `EasyMed.cmd` and `recover.cmd`) and the updater (`isUsableVersionDir`) accept a `versions\<v>` folder only if it holds `.staged-ok` with the bundle's sha256. Setup must install the first version through `stageRelease`, which writes the marker, or write the same marker itself. Otherwise a missing `current` sends the launcher straight to "the installed version is missing".
- **Task 14 as built.**
  - `EasyMed.cmd`:
    - 75 goes to `:boot`; the server or the CLI returning 4, 6 or 7 goes to `:already` / `:nodata` / `:broken`, which stop without a loop;
    - the result of `crashed` is checked too;
    - `chcp 65001` for the Russian message;
    - `timeout.exe` by its full path;
    - "newest version" means `dir /o-d`, the folder with `.staged-ok` and `server\update-cli.js` modified most recently.
  - `recover.cmd` handles exit 4 and the case of no installed version.
- **Task 12 as built (merged `536e700`). Known limits for RELEASING.md (Task 19):**
  - If the new version's HTTP listen fails with exit 3 (port 9000 busy), the "updated" Telegram message and the prune of old version folders do not happen on that run. They happen on the next successful start.
  - A lock lost inside the CLI (`lock_lost`) shows the same "EasyMed is already running" screen as a real second copy.
- **Task 18 as built (merged `7ca8463`, security-approved after 4 rounds). The plan's Task 18 code and tests no longer match; the code is the reference.**
  - **Kit:** `npm run build:setup` → `dist\chilla-setup\` (marker `.chilla-setup-kit`; `--out` refuses folders it did not make). `setup.cmd` downloads Node 24.24.0 to %TEMP%, checks its SHA256 and `--version`, and runs `setup.mjs` with it. Nothing is written into the install folder before the checks.
  - **Install folder:** default `C:\EasyMed-Chilla`. Allowed name characters: Latin letters, digits, space, `. _ - ( )`. A new or empty folder gets restricted permissions (icacls: SYSTEM, Administrators, the user's SID) and the mark file `.chilla-root`. An existing non-empty folder without the mark is refused. The folder may not be, contain, or sit inside the old EasyMed folder.
  - **Steps:** 1 checks, 2 program, 3 Telegram, 4 firewall, 5 data (choose the old folder; no default), 6 autostart and proxy questions (explicit y/n), 7 stop the old EasyMed, copy `data\`, apply the answers, 8 start and health check.
  - **Stopping the old EasyMed:** only the node.exe on port 9000 that has `<old>\data\easymed.db` open (Windows Restart Manager). Setup stops before the kill if another program also holds the database. It refuses to stop an EasyMed Chilla, and refuses when another Chilla install with data exists. After the copy, `state.installed = { version, at, source:{path, fingerprint}, sha256 }`.
  - **Existing install with history:** setup never downloads onto it. A broken `current` is re-linked by `server/updater/relink.js` (shared with `healCurrent`): exactly the version last known to run, never older or newer; none while a switch is pending or when the history is damaged. If that version's folder is gone, setup offers to download exactly that version by tag (`fetchReleaseByTag`).
  - **Firewall:** rule for `<root>\runtime\node.exe`, TCP 9000 (app), 8001 (public site) and 2575 (LIS), all remote addresses and all profiles. Owner's decision: tablets may be on Wi-Fi, another subnet, or a network Windows calls Public.
  - **Known limits for RELEASING.md (Task 19):**
    - An install without `.chilla-root` (the mark deleted, or made by hand) is refused by setup. Recovery: create an empty `.chilla-root` in the install folder by hand, then run setup again.
    - Another Windows account on the same PC could pre-create a marked folder with its own `runtime\node.exe`. The clinic PC is expected to have one account.
    - A stopped Chilla install outside `C:\EasyMed-Chilla` and outside the search roots is not found by the second-install check.
    - Restart Manager can briefly list an antivirus as holding the database: setup retries for about 10 s, then stops; run it again.
    - Antivirus may block PowerShell `-EncodedCommand` with `Add-Type`. Setup then fails closed: "cannot list programs", or it asks.
    - setup.log, `data.setup-tmp`, and how to move a leftover `data\` away by hand.
  - **Follow-up (minor, for the final review):** `runRecover` calls `healCurrent(ctx, s)` with the state read before `rollbackPending`. When the rollback returns no reason (`kind:'none'`) and `current` is missing, the stale pending makes `relinkPick` answer `pending_switch`, so recover says "broken / call the developer" where it could re-link. Fix: re-read the state before `healCurrent` in that path. It is conservative, so no data is at risk.
- **After Task 19 (merged `fb61984`): open follow-ups for the final review.** None of them blocks a release, and none can lose data.
  - **Rollback, damaged database, "copies not checked"** (apply.js `liveDamaged` catch). When the copies were made but the fingerprint after the copy cannot be read, the result has no `aside`. `stopForData` then tells the owner "Its copies could not be made" although they exist, and the next run makes a second set. Fix: return `aside` on that branch, and/or accept an existing `rs.aside` when `copiesMatch` succeeds. Probe: `cr12/p30-followups.mjs` case B.
  - **EBUSY/EPERM handling.** These read errors map to `db_in_use` only at apply.js:974. At :1018, :1061 and in restoreDb's `expect` they still count towards `giveUp`. The :974 wording should also say "cannot be read (access denied or held unshared)", not "in use". The `boot_gave_up` text ("if it starts, X keeps…") is misleading when X cannot start (`rollback_in_progress`).
  - **`runRecover` stale state** (noted after Task 18): `healCurrent(ctx, s)` uses the state read before `rollbackPending`. Re-read it first.
  - **Setup's `installed.source` fingerprint** is still size:mtime. Same-tick writes are missed. It only drives a warning or question and overwrites nothing.
  - **Tests:**
    - `public/js/admin/__tests__/license-view.test.mjs:183` waits a fixed 150 ms and failed once under full CPU load.
    - A setup-core first-run test once saw "cannot reach http://127.0.0.1:…" from the fake GitHub. Not reproduced in about 34,000 cycles.
    - The safe-ports preload rewrites `listen(0)` to the wildcard address, while `listenOnTestPort` binds 127.0.0.1. On Windows these can share a port across processes. No failure seen.
  - **Not needed:** an updater older than 2e81837 drops `pending.restore.asides`. No such updater will exist in the field: release 1.0.0 already contains 2e81837.
- **As built after the final review (merged into `06151ca` on `integ`; change 5 into `a016418`).** The code is the reference. `docs/RELEASING.md` describes all of it (branch `docs-release`).
  - **Blocker: the update tool did nothing through `current` (`3b8c01b`).** The launchers start `current\server\update-cli.js`. Node resolves the junction in `import.meta.url` but not in `process.argv[1]`, so the "run directly?" check said "imported": no switch, no rollback, and `recover.cmd` changed nothing. `server/updater/run-directly.js` (`isRunDirectly`) now compares real paths, case-insensitively on Windows. `install/setup/setup.mjs` uses it too.
    - Verified (`server/update-cli.junction.test.js`): the real file started through a junction, by an absolute path and by the launcher's relative path, runs its command; a different letter case still runs (Windows); an import does not run; setup.mjs and update-cli.js both decide with `isRunDirectly`.
    - RELEASING.md §2.1 makes it a rule of the release contract: every release's `update-cli.js` must run when started through `current`.
  - **CI: smoke test, two jobs, pinned actions (`3b127ed`, `f81eb39`; merged `1dd8522`).**
    - `scripts/smoke-bundle.mjs <tarball>` (`npm run smoke:bundle`) installs the built bundle in a temp root as setup does for a new folder (`stageRelease` with the committed keys, or for a planned key change the keys of the tag before it: "Re-review fixes" below; `pointCurrent`), then runs it as `EasyMed.cmd` does, through `current`: `status` must print the status JSON with `current` = the version, `boot` must exit 0 with `boot: none`, and `server\index.js` must answer `/api/health` in installed mode with the update lock held. Every node runs under `scripts/smoke-port-fence.cjs`, which moves the lock port 47219 to a free port and refuses every other clinic port (9000, 8001, 2575, 47218) and anything not loopback, in every thread.
    - `release.yml`: job `test` (tag on `main`, tag = `package.json`, `npm ci --ignore-scripts`, `npm test` with one retry; read-only token, no secret), then job `release` (`needs: test`; the only job with `environment: release` and `contents: write`): build and sign, smoke test, publish. Node 24.24.0. `actions/checkout` and `actions/setup-node` pinned to full commit shas; `persist-credentials: false` on both checkouts.
    - Verified: `scripts/smoke-port-fence.test.mjs` (the fence refuses forbidden ports, moves mapped ones and keeps to loopback in every thread; `lock.js` under the fence holds the mapped port and a second lock sees it held; it never maps onto a forbidden port) and `scripts/release-workflow.test.js` (pinned shas, no persisted token, the clinic's Node; read-only by default, the secret and the write only in `release`; tests, then build, smoke test, and only then publish). Run on `d7f5e17`, the smoke test failed at `status` (it printed nothing): it would have caught the junction blocker.
    - Open points: the fence moves wildcard binds to 127.0.0.1, so the real `0.0.0.0` bind is not exercised. Its netstat check is Windows-only. The local Node is 24.14.0, while CI uses 24.24.0 (`--node <node.exe>` runs the bundle with another one).
  - **Offline recovery key and remote key changes (`eed389a`, final-review I4).** The clinic accepts a release signed by either public key its version carries: `server/updater/release-public-key.pem` (CI) and `server/updater/recovery-public-key.pem` (private half only on the owner's USB sticks). `trustedKeys()` builds the ring; `verifyManifest` takes one key or a ring and returns `signedBy`; update.log and setup.log name the key. `npm run keygen:recovery` makes the pair once (`--private <file>` straight onto the stick; `--fingerprint <file>` checks a stick without showing the key). A key change ships a new release key only when the release names it by fingerprint (`--new-release-key`, `new_release_key` in `release.config.json`). A recovery release (`--recovery-key <file>`) is built and signed on the owner's PC and uploaded by hand: `"sign_with": "recovery"` makes CI refuse the tag. `release.mjs`, `build-bundle` and `make-setup` refuse while the recovery public key is missing. Nothing is committed for it yet: the owner makes it before the first release (Task 20, Step 3a). The signed payload keys and `canonical()` are unchanged; the golden tests pass.
    - Verified: `server/updater/trusted-keys.test.js` (either key accepted and named, a third key and a tampered payload refused, one signature only, no recovery file = release key only, unusable files left out and logged, a private key never trusted, recovery-only ring, no key = `no_key`, `makeContext` logs which key verified, an update check stages a recovery-signed release); `scripts/build-bundle.test.js` (both public keys ship and no private key; no release without the recovery key; a key change only when named exactly, in the flag or the config, and the two must agree; refused when the secret already holds the new key; the recovery key never through `CHILLA_RELEASE_KEY`; a recovery release by hand only, never in CI; after it, the next CI release with the new key is accepted and the lost key is not); `scripts/release-check.test.js`, `scripts/release-keygen.test.js` (never overwrites, never inside the repo, never prints a private key, `--fingerprint`), `scripts/make-setup.test.js` (the kit carries both keys byte for byte; no kit without the recovery key), `install/setup/setup-core.test.js` (the kit installs a recovery-signed release and setup.log names the key).
    - Open points: a recovery-only ring (the release key file of a version missing or damaged) still accepts recovery-signed releases, kept on purpose as a way back. A planned key change is checked against the repo only: the old release key, the one the clinic trusts, is no longer in the repo, so the build checks the signature only with the key that signed it. Since the re-review fixes (below), CI's smoke test checks it with the keys of the tag before it. The recovery key file has no passphrase.
  - **Flush before `.staged-ok` (`730c51f`).** `stageRelease` fsyncs every unpacked file (opened `r+`, 4 at a time; a read-only file made writable for the flush and put back), then writes `.staged-ok` and fsyncs it, then the folder (not on Windows), before the move into `versions\`. A failed flush gives `flush_failed` and stages nothing. Since the re-review fixes (below) it starts no download back-off.
    - Verified (`server/updater/apply.test.js`): every file is flushed before the mark is written, then the mark; a file that cannot be flushed gives `flush_failed`, with no `.staged-ok` anywhere and nothing in `versions`; a read-only file is flushed and stays read-only.
  - **Launcher fallback to another version's update tool (`ccb85db`; merged `92d28c6`).** When `current`'s `update-cli.js` ends with none of its codes (EasyMed.cmd: 0 4 6 7, and 75 since change 5; recover.cmd: 0 4 6 7 8), the launchers run the same command with another installed version's tool: plain `X.Y.Z` folders with `.staged-ok` and `server\update-cli.js`, never the failed one, `pending.from` first, then newest first. `EASYMED_TOOL_FAILED=<code>` tells that tool why; it logs it and tells the owner once a day per version (`tool_failed:<v>`). After 3 `crashed` steps in a row with no working tool, `EasyMed.cmd` stops with a Russian and English message and a key (exit 7).
    - Verified: `install/launcher.test.js` runs the real launchers in scratch installs. Run D: 1.0.3 staged without `updater\memo.js`; 1.0.1's tool (the switch's `from`, ahead of a newer, bad 1.0.4) rolls it back each time, and after 3 tries 1.0.3 is bad and 1.0.1 runs. The normal path is unchanged. A confirmed version whose own tool broke later still runs. No tool at all: tried each time, then the bounded stop; the only version: the same stop. Run E: `recover.cmd` while 1.0.3's tool cannot load, 1.0.1's tool undoes the switch and marks 1.0.3 bad; with no tool, `recover.cmd` never says "Start EasyMed again". Static checks: CRLF, the same version list in both launchers, `:other` accepts exactly the tool's codes; the order of the version list. `server/update-cli.test.js`: `EASYMED_TOOL_FAILED` is logged and sent once a day, and anything but a code is ignored.
    - Open points: a broken tool is marked bad only after 3 tries (each a switch, so a database copy), and that path reuses exit 7. `NOTOOL` counts only at `crashed`. The fallback may use a newer version's tool, or one marked bad.
  - **Sample data and the contract's company details (`b80d41a`, `ce81b92`; merged `06151ca`).** The sample patients, import templates and document previews now carry obviously fake names and phone numbers. The contract's company details moved out of the code into `doc_settings` (migration 113: seven `TEXT NOT NULL DEFAULT ''` columns, additive only), entered once in Settings → Компания, section «Реквизиты для договора» (`public/js/admin/views/documents-settings.js`); `public/js/shared/contract-print.js` prints a blank line for every empty value. Staff read them after login; only admin updates them; `get_clinic_by_slug` does not carry them.
    - Verified: `server/db/migrations/113.test.js` (empty by default; a clinic set up before keeps its data; the previous version's write still works), `server/routes/company-requisites.test.js` (admin saves and reads back; a receptionist reads but cannot change; nothing without login), `public/js/admin/__tests__/company-requisites.test.mjs` and `public/js/shared/contract-print.test.js` (loaded and saved by the form; printed from the patient card; blank lines when not entered or when the read fails; inserted as text, not markup; no genitive form prints a line, not the nominative), `server/services/rpc/clinic.test.js`.
    - Clinic day: someone must enter the details before contracts are printed (Task 22; RELEASING.md §6.5, step 7). The docs carry no real company details, and never will.
  - **Final-review findings for the docs.**
    - I2, the release contract: RELEASING.md §2.1 (what a release must never change: the entry paths through `current`, the exit codes, `EASYMED_ROOT` and `EASYMED_DATA_DIR`, lock port 47219, `.staged-ok`, the state file read by older and newer tools, both public key paths, the manifest `kind`/`v` and asset names, the repo name, the launchers' items), §2.2 (what may change: dependencies with prebuilt binaries only, extra payload keys) and §2.3 (a newer Node or launcher needs a setup rerun; each installed version refuses a bundle over 150 MB, today's is about 4.5 MB).
    - I1a, the manual escape: RELEASING.md §8, "The update tool itself fails", runs another version's tool by its own path with `EASYMED_ROOT` set (with or without the trailing backslash; `layout()` resolves it, but quotes inside the value break it).
    - The recovery key is on the first-release checklist: RELEASING.md §1 and Task 20, Step 3a.
  - **Change 5: a confirmed version that keeps crashing fetches a fix, a lasting rate limit is reported, `recover.cmd` in UTF-8 (`42cca84`, `9cb6255`, `9f9b439`, `6c344c2`; merged `a016418`).**
    - `flows.js` `restartAfterCrash` → `crashFix`. On the 3rd crash within 60 minutes of a confirmed version (no pending switch; any code but 3, 4 and 6), one look at GitHub's latest release:
      - at most once an hour per version (memo `crashFix { version, at }`, written before asking: no memo, no look), and not before `nextCheckAt`;
      - a hard 10-minute limit (`CRASH_FIX_TIMEOUT_MS`) over the look-up and the download: `fetchWithin` aborts every request, and `stageRelease` then removes its stage folder. The look-up's own timeout is cut to what is left; a cut look-up that times out is `time_limit` (`6c344c2`). A bundle verified in time is unpacked to the end;
      - staged through `stageRelease` (every trusted key, `version_mismatch`, `not_newer`, `min_from`, size, sha256); the bad list and "newer than current" are checked before any download, so never an older or the same version;
      - no look without a key, with an unreadable state, a pending switch, or a newer not-bad version staged already (the plain message). The server's download back-off, `lastCheckAt` and `checkTimeouts` are left alone.

      A staged fix gives `fix_staged`; `exitCodeFor` returns 75. `EasyMed.cmd` `:fixed` prints `EasyMed stopped (code N) and keeps stopping. A newer version was downloaded and checked: switching to it now...` and goes to `boot` without the 10 s wait. 75 joined the launcher's own codes (0 4 6 7 75), so `:other` never runs for it. `boot` switches as for any staged version: the database copy, then confirm or the usual rollback. The crash-loop message says what the look found and is sent once a day per version and outcome (`crash_loop:<v>`, `:staged:<y>`, `:none`, `:bad:<y>`, `:failed:[<y>:]<reason>`); within the hour after a look nothing more is sent.
    - `rateLimited()`: memo `rateLimited { since, last }`. Rate limits (API or download, the server's check or `crashFix`) no more than 3 h apart are one streak; any other outcome ends it (`clearRateLimit`). After 4 h: `net:rate_limited` once a day (`Chilla: GitHub has refused update checks for <N> hours (rate limit): ...`). The back-off to GitHub's reset time is unchanged.
    - `recover.cmd` sets `chcp 65001` right after `setlocal`, as `EasyMed.cmd` does (`9f9b439`). Before, it ran in the console's own code page, so the Russian database message its tool can print, and the pause prompt, could be garbled.
    - The normal path makes no new GitHub call: `boot` and the server start ask nobody, and `crashed` asks only in a crash loop. The smoke fence (no network) is not affected.
    - Verified: `server/updater/flows.test.js` (the 3rd crash in an hour looks, stages and gives 75, `crashed` never switches and the server's check times stay; `boot` switches with the database copy and a fix that dies before it confirms is rolled back with the copy put back; the hour is per version, so a fix that confirms and then crash-loops looks at once; no look for crashes over an hour apart, a busy port or another EasyMed; "none yet" told once a day and asked again only after an hour, an older or the same release never staged; never a release that failed here, has an invalid signature or needs a newer version first; no internet and a rate limit say why, the rate limit recorded and not asked again before it lifts; the hard limit stops a stalled download or a GitHub that never answers and leaves nothing; no look while a newer version is staged or without a key; rate limits only logged under 4 h, one message a day after 4 h, a gap over 3 h starts a new streak, any other answer ends it, rate-limited downloads count and staging ends the streak). `install/launcher.test.js` runs the real `EasyMed.cmd` against a fake GitHub on 127.0.0.1 with a throwaway key: two ordinary restarts with the 10 s wait, then the `:fixed` line, no fallback, one API call and one tarball, `current` = the fix with a pending switch and its database copy, nothing left in `update-tmp`. Static: `:fixed` comes before the `NOTOOL` check, both launchers run `chcp 65001` right after `setlocal`, `:other` accepts exactly the tool's codes. `server/update-cli.test.js`: `crashed` exits 75 once a fix is staged, 0 before.
    - Open points: any crash loop of a confirmed version starts the look, exit 5 too, where a newer release may not help; if the cause is the PC or the data, the fix fails the same way and is rolled back, then marked bad after its tries. Unpacking a bundle verified in time may run past the 10-minute limit. Also from the code: the look ignores the server's download back-off, so during a crash loop a bundle that failed earlier may be fetched again once an hour.
    - RELEASING.md: §1.3, §1.4 (the crash rows, the rate-limit row and paragraph), §2.1 (`crashed` exit 75), §8 (exit 75, the window, step 4, the hang note, "A confirmed version that keeps crashing"), §10.
  - **Re-review fixes (branch `rereview-fixes`, from `ab91530`: `cebc373`, `c7798bc`, `ebef109`, `c1b77e5`, then the docs).** The re-review of `ab91530` found the update system ready for 1.0.0, with one Important finding and some Minor ones. The code is the reference.
    - **Important: CI's smoke test refused a planned key change (`cebc373`).** It verified every bundle with the repo's ring (`makeContext({root}).publicKey`: the new release key and the recovery key). A planned key change (RELEASING.md §4.5 A) is signed with the OLD key from the CI secret, so the smoke test got `bad_signature` and stopped before publishing, although the clinic (old key + recovery key) would accept it; the tag number was used up.
      - Step 1 of the smoke test is now `scripts/smoke-stage.mjs` (`stageForSmoke`, `smokeKeys`; `localDownload` moved there). With `new_release_key` set and no `sign_with`, it verifies with the keys of the newest tag `vX.Y.Z` below the version, reachable from HEAD (`git tag --merged HEAD`), whose `release-public-key.pem` is not the new key: that tag's release key and recovery key (`git show <tag>:<pem>`). A tag that already ships the new key is passed over: an earlier try of the same key change whose run failed. A normal release and a recovery release (§4.5 B, path B) verify with the committed keys, as before: a recovery release is signed with the recovery key, which never changes in the same release. `smoke-bundle.mjs` logs `smoke: signature checked with <which keys>`.
      - Why git in the script, not a `--trust <pem>` that release.yml passes: the choice of the old key stays in tested JS, works the same in CI and by hand, and the smoke step needs no network or token (it runs under the port fence). The release job already checks out every tag (`fetch-depth: 0`). Why "the newest earlier tag whose key is not the new one", not simply the tag before: after any failed key-change run, the tag before already ships the new key, so every later try would fail the same way, and only a recovery release could get the key change out.
      - Verified: `scripts/smoke-stage.test.js` (real git repos with annotated tags, throwaway keys, built for real): built in CI mode (`GITHUB_ACTIONS=true`) with the old key, the repo ring gives `bad_signature` (the bug) and `stageForSmoke` stages it with v1.3.0's keys, a tag on a branch never merged ignored; a second try after a failed run passes over the used-up tag; a secret holding a key the clinic does not trust is now refused (`bad_signature`), where the build alone lets it through; no earlier tag with another key: refused with the reason; a normal and a recovery release verify with the committed keys, no git needed; an unreadable `release.config.json` is a reason; `smoke-bundle.mjs` stages only through `stageForSmoke`, imported after the fence, and the release job fetches every tag. By hand, the real `smoke-bundle.mjs` in a scratch copy of the branch with throwaway keys and two tags: the key change built in CI mode with the old key ends `smoke: FAILED: stageRelease refused the bundle: bad_signature` with ab91530's script and `smoke: OK` with this one; signed by a third key it fails `bad_signature`; the next normal release `smoke: OK`.
      - Open point: git cannot tell a published tag from one whose run failed. If a key change was published, the secret was never replaced, and the same new key is named again, the smoke test passes and the clinic refuses the release (`bad_signature`) and stays where it is (RELEASING.md §10).
    - **M1: prune counted bad versions among the ones it keeps (`c7798bc`).** When 1.0.6 confirmed, it removed the good 1.0.3 and kept the bad 1.0.4, leaving fewer good versions for `recover.cmd` and the launchers' fallback tool. `prune` now keeps current and the two newest older versions that are not in `state.bad`; older bad ones are removed. Current, a pending switch's from/to and the `current` link's target stay, bad or not, as before.
      - Verified (`server/updater/apply.test.js`): 1.0.1 to 1.0.6 with 1.0.4 bad and 1.0.6 current keeps 1.0.3, 1.0.5 and 1.0.6 (before: 1.0.4 instead of 1.0.3); two bad older ones are both removed; a bad current and a bad pending from/to are kept.
    - **M5: `update-cli check` never passed `force` (`ebef109`).** `force` skips the 10-minute gap (`checkGate`) and the wait of the download back-off (`downloadBackoff`). GitHub's rate limit (`nextCheckAt`) still holds, and a download that fails still counts in the back-off. Safe: only a person runs `check` (no launcher does), and only while EasyMed is closed (it takes the update lock).
      - Verified (`server/update-cli.test.js`): under a rate limit `check` prints `waiting` and asks nothing; asked a minute ago and inside a download back-off, it asks, stages, and the back-off is cleared.
    - **M4: crashFix reported `time_limit` for a stage's own failure (`c1b77e5`).** After `stageRelease` failed with the deadline fired, it said `time_limit` whatever the reason. It now does so only for a download the limit aborted (`download_[manifest_](network|timeout)`, what `fetchWithin`'s abort gives); any other reason (`flush_failed`, `disk_space`, `bad_hash` ...) is reported as it is.
      - Verified (`server/updater/flows.test.js`): a bundle verified in time whose flush outlasts the limit and then fails gives `flush_failed` in the result, in update.log and in the message; the stalled download still gives `time_limit`.
    - **M6: `flush_failed` started the download back-off (`c1b77e5`).** It is this PC's disk, not the bundle. Like `disk_space` (`BEFORE_BUNDLE`), it now starts no back-off (`LOCAL_AFTER_BUNDLE`) and leaves an existing back-off record as it is; the next check tries again.
      - Verified (`server/updater/flows.test.js`): no back-off keys and no "Next try after"; the next check 10 minutes later downloads again, and stages once the flush works; an existing record is neither counted up nor cleared.
      - Open points: while the flush keeps failing, each check (every 15 minutes) downloads the bundle again, about 4.5 MB. `download_disk` (the download cannot be written) is local too but still starts the back-off: not changed.
    - **M3, open: some refusals of a tag show only after the approval.** "Build and sign" runs in the `release` job, after `test` and after the approval step, so a tag without the recovery pem, or with `"sign_with": "recovery"` in CI, fails only then and uses up its number. `npm run release` catches these before it tags. RELEASING.md §10.
    - RELEASING.md: §1.2 (step 6 and the keys for a planned key change; the hand-run uses its checkout's keys), §1.3 (a stage's own reason past the limit), §1.4 (the back-off row; `time_limit` in the crash row), §4.5 A step 4, §5 (kept on disk; `check`), §8 (the time-limit line), §10 (unpacking past the limit, the planned key change, M3).
