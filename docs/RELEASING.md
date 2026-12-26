# Releasing Chilla, and the clinic install

Chilla's EasyMed updates itself from the GitHub Releases of `sadyko/chilla-uyi`.
You release from your own PC. You set up the clinic PC once, on site.
Design: `docs/superpowers/specs/2026-12-21-chilla-github-updates-design.md`.

Contents:

1. Publish a new version
2. Rules
3. Database changes
4. The release key and the recovery key
5. The clinic folder
6. One-time setup at the clinic
7. Proxy
8. Troubleshooting
9. Manual restore from `data\backups`
10. Known limits

Version numbers below (`1.2.0`, `1.3.0`) are examples.

## 1. Publish a new version

1. Make the change on `main` and commit it. Run `npm test`. CI runs it too
   (with one retry) and publishes nothing if it fails.
2. Write a few lines for the clinic in `RELEASE_NOTES.md` and commit them.
   Replace them every release. They are public: they become the GitHub release
   text. Your Telegram "updated" message also carries their first 1000
   characters.
3. Run `npm run release -- 1.3.0`. Plain `npm run release 1.3.0` also works with
   npm 7 and later (checked with npm 11.9).
   Or double-click `Publish.cmd` in the repo folder and type the number: it
   runs the same script.
4. Watch CI (section 1.2).
5. Wait for the Telegram message from the clinic (sections 1.3 and 1.4).

**Before the first release**, once:

1. Make the offline recovery key and commit its public half (section 4.4).
   Until `server/updater/recovery-public-key.pem` is committed,
   `npm run release`, CI and `npm run build:setup` all refuse.
2. Set up the GitHub environment `release` and its secret (section 4.2).

**The first release is `1.0.0`.** `package.json` says `0.1.0`, and
`release.config.json` has `"min_from": "1.0.0"`. A version below `min_from` is
refused (section 1.1), so run `npm run release -- 1.0.0`.

### 1.1 What `npm run release` does (`scripts/release.mjs`)

First it runs `git fetch origin main`. Then it refuses with
`Not released: <reason>` unless all of these hold:

- the version is a plain `X.Y.Z` (each part 0 to 9999, no leading zeros);
- it is newer than the version in `package.json`;
- it is not below `min_from` in `release.config.json`;
- you are on `main`;
- `git status` is clean;
- your `main` is not behind `origin/main`;
- both public keys are committed: `server/updater/release-public-key.pem` and
  `server/updater/recovery-public-key.pem`, each a public Ed25519 key, and not
  the same key. Without the recovery key it says
  `Not released: server/updater/recovery-public-key.pem is missing. Every release and setup kit must carry the offline recovery key: ...`
  (section 4.4).

It does not run the tests.

A key change takes options (section 4.5): `--new-release-key <fingerprint>`,
and for a recovery release also `--recovery-key <file>`. It checks them too,
before it asks anything.

It then prints the notes (for a key change also a `KEY CHANGE: ...` line) and
asks `Publish to the clinic? (y/N)`. Any answer but `y` or `yes` prints
`Nothing changed.` and stops.

On `y` it:

1. writes the version into `package.json` and `package-lock.json`, and
   rewrites `release.config.json`: `new_release_key` for a key change,
   `"sign_with": "recovery"` for a recovery release, and neither otherwise, so
   a key change never carries over to the next release;
2. commits the three files as `Release 1.3.0` (a key change says so in the
   message);
3. makes the annotated tag `v1.3.0`;
4. pushes `main`, then the tag.

A recovery release is built and signed on your PC before step 2 (section 4.5,
B).

**`min_from`** is the oldest installed version that may update to this release.
It goes into the signed manifest. A clinic that runs an older version refuses
the release with `could not prepare update <v> (min_from)`.

- A version below `min_from` is refused with
  `Not released: <v> is lower than min_from <m> in release.config.json: a clinic that installs <v> could never update to a later release (each one accepts only <m> or newer). ...`
  The same rule covers a `min_from` raised above the version you release. CI's
  bundle step checks it again (section 1.2).
- **Never raise `min_from` above the version the clinic runs.** Check `current`
  with `status` (section 5) first. A clinic below `min_from` refuses every
  release that carries it.

### 1.2 CI (`.github/workflows/release.yml`)

A pushed `v*` tag starts the `Release` workflow on `windows-latest`, with Node
24.24.0, the same as the clinic's `runtime\node.exe`. It has two jobs:

- `test` checks the tag and runs the tests. Its token can only read, and it has
  no secret.
- `release` starts only after `test` has passed. It is the only job that uses
  the GitHub environment `release`, which holds the signing secret, and the
  only one whose token may write (`contents: write`, to create the release). If
  you set a required reviewer there (section 4.2), the run waits at this job,
  after the tests, until you approve it. Open the run in the browser, click
  "Review deployments", then approve.

The steps of `test`:

1. Refuse a tag whose commit is not on `main`.
2. Refuse a tag that differs from `package.json`'s version.
3. `npm ci --ignore-scripts`.
4. `npm test`. On a failure it warns `npm test failed once - retrying` and runs
   once more. If a release went out after that warning, read the test log.

The steps of `release`, on a fresh checkout of the same commit:

5. "Build and sign": `npm ci --ignore-scripts`, then
   `node scripts/build-bundle.mjs --out dist`. It builds
   `chilla-1.3.0.tar.gz` from an allow-list, with both public keys, and signs
   `chilla-1.3.0.manifest.json` with `CHILLA_RELEASE_KEY`. Every refusal
   starts with `build-bundle:`. It:
   - leaves forbidden files out (keys, logs, databases, `.env*`, `.claude/`,
     any LIS Forwarder folder, every `.pem` but the two public keys) without a
     word, and refuses a tarball that still carries one;
   - refuses while `server/updater/recovery-public-key.pem` is missing
     (section 4.4);
   - refuses a signing key that is not the committed release key, unless the
     release is a key change (section 4.5);
   - refuses the recovery key in `CHILLA_RELEASE_KEY`, and a release marked
     `"sign_with": "recovery"`: that one you build and upload by hand (section
     4.5 B);
   - refuses a normal release whose signature does not verify with the
     committed release key;
   - takes `min_from` from `release.config.json` and refuses a version below
     it, the same rule as `npm run release`. That catches a tag pushed by hand:
     `build-bundle: <v> is lower than min_from <m> in release.config.json: ...`.
6. "Smoke-test the built bundle":
   `node scripts/smoke-bundle.mjs dist/chilla-1.3.0.tar.gz`. It installs the
   bundle it just built into a temp folder, the way setup does for a new
   folder. `stageRelease` checks the signature with the keys the clinic
   trusts, then the size and the sha256. Those are the committed public keys,
   except for a planned key change (section 4.5 A): it is signed with the old
   release key, which is no longer in the repo, so the smoke test takes the
   keys of the release before it from git (below). It unpacks with Windows'
   `tar.exe`, and `current` becomes a junction to `versions\1.3.0`. Then it
   runs the bundle the way `EasyMed.cmd` does, through `current`:
   - `update-cli.js status` must print the status JSON with `current` 1.3.0;
   - `update-cli.js boot` must exit 0 with `boot: none`;
   - `server\index.js` must answer `/api/health` in installed mode, with the
     update lock held.

   Then it stops that server. On any failure the run ends with
   `smoke: FAILED: <why>`, and nothing is published.

   **The keys for a planned key change.** When `release.config.json` has
   `new_release_key` and no `sign_with`, the smoke test takes the newest tag
   `vX.Y.Z` below this version, in the history of the tagged commit, whose
   `release-public-key.pem` is not the new key. It checks the signature with
   that tag's release key and recovery key. A tag that already ships the new
   key is passed over: it is an earlier try of the same key change whose run
   failed and published nothing. The release job checks out every tag
   (`fetch-depth: 0`). The log names the tag:
   `smoke: signature checked with the keys of v1.3.0, the release before this key change: its release key <fingerprint> and its recovery key`.
   If the secret holds neither of those keys, the run ends with
   `smoke: FAILED: stageRelease refused the bundle: bad_signature`. Without
   such a tag it ends with
   `smoke: FAILED: new_release_key is set (a planned key change), but no tag vX.Y.Z below <v> ...`.
   A recovery release (section 4.5 B) is checked with the committed keys: it is
   signed with the recovery key, which never changes in the same release.
7. `gh release create v1.3.0` with both files, titled `Chilla 1.3.0`, with
   `RELEASE_NOTES.md` as the text (`Release 1.3.0` if the notes are empty).

**The "latest" rule.** The clinic only ever looks at the release GitHub marks as
"Latest". CI marks a release Latest only if its tag is the highest plain
`vX.Y.Z` tag. Otherwise it passes `--latest=false`, so a hotfix to an older
line never hides a newer release.

**Pinned actions.** The workflow runs only `actions/checkout` and
`actions/setup-node`. Each is pinned to a full commit sha, with its tag as a
comment (`actions/checkout@<sha> # v4`). A tag can be moved to other code; a sha
cannot. To update one, look up the commit of the new tag on GitHub, and change
the sha and the comment together. Both checkouts use
`persist-credentials: false`, so no token stays in `.git/config` for the code
the jobs run.

Commands:

```
gh run list -R sadyko/chilla-uyi --workflow release.yml --limit 5
gh run watch -R sadyko/chilla-uyi --exit-status
gh run view <run id> -R sadyko/chilla-uyi --log-failed
gh release view v1.3.0 -R sadyko/chilla-uyi --json assets --jq ".assets[].name"
```

The last command must list `chilla-1.3.0.tar.gz` and
`chilla-1.3.0.manifest.json`.

**Smoke-test a release by hand.** On a Windows PC with the repo, put
`chilla-1.3.0.tar.gz` and `chilla-1.3.0.manifest.json` in one folder. For a
published release:

```
gh release download v1.3.0 -R sadyko/chilla-uyi -D %TEMP%\chilla-1.3.0
npm run smoke:bundle -- %TEMP%\chilla-1.3.0\chilla-1.3.0.tar.gz
```

- It can run next to a running EasyMed. It never uses ports 9000, 8001, 2575,
  47218 or 47219: for its own test it moves the update lock to a free port.
- It deletes its temp folder when it ends.
- It runs the bundle with the `node` it was started with. CI uses 24.24.0,
  the clinic's. To test with exactly that one, add
  `--node <a node.exe 24.24.0>` after the tarball.
- It moves every listen on all addresses (`0.0.0.0`) to `127.0.0.1`, so it
  does not show that other PCs can reach EasyMed.
- It checks the signature with the keys of the checkout it runs in, and for a
  key change with that checkout's `release.config.json` and tags. Run it on
  the commit of that release (`git checkout v1.3.0`, afterwards
  `git checkout main`). A later checkout may carry another release key.

**A failed run uses up the number**, a failed smoke test too. The tag exists
and `package.json` says 1.3.0. Read the log, fix, commit, and release `1.3.1`.
Never re-tag.

### 1.3 How the clinic installs it

1. **While EasyMed runs, it downloads the release.** It asks GitHub 2 minutes
   after it starts, then every 15 minutes (never more often than every 10
   minutes). It downloads a newer release, checks it (signature first, then
   size and sha256), and unpacks it into `versions\1.3.0\`. It flushes every
   unpacked file to disk before it writes `.staged-ok`, the mark that the
   folder is complete, so a power cut never leaves a marked folder with
   missing files. Staff notice nothing.
2. **The switch only happens when no server runs.** That is either:
   - the next start of EasyMed (the PC restarts, or someone starts
     `EasyMed.cmd` again); or
   - between 07:30 and 08:00, if the PC stayed on. EasyMed stops and the
     launcher switches. This happens at most once a day. Staff lose the
     connection for a while: stopping alone may take up to 30 seconds, then
     the database is copied and the new version runs its migrations.
3. **Before the switch, the database is copied** to
   `data\backups\before-1.3.0-<yyyymmdd-hhmm>.db`.
4. **The new version confirms itself before it serves anyone.** It starts,
   runs its migrations, and confirms. Only then does it accept HTTP, lab
   results and Telegram. Once it listens, it checks its own health once (3
   tries, 2 seconds apart). If it answers, you get "updated".

So a release published during the day usually arrives the next morning. A PC
that was off downloads it after its next start and switches at the start after
that, or at 07:30.

**A confirmed version that keeps crashing still gets a fix.** Such a version
may never run the 2 minutes it waits before its first look at GitHub. So when
it stops 3 times within 60 minutes (any code but 3, 4 and 6, with no switch
pending), the launcher's crash step (`update-cli.js crashed`) looks on GitHub
for a newer release itself:

- at most once an hour per version, and not before GitHub's rate limit lifts;
- with 10 minutes for the look-up and the download together. At the limit it
  stops and keeps nothing. A bundle that was downloaded and checked in time may
  finish unpacking a little later. If that then fails, the message gives that
  failure's own reason (for example `flush_failed`), not `time_limit`;
- with the same checks as the server's own update: the signature (either key),
  `min_from`, the size and sha256, and never a version in `bad`. It never takes
  an older or the same version.

If it finds one and prepares it, the launcher starts it at once, without the
10-second wait. The switch is the usual one (steps 3 and 4): the database copy
first, then the new version confirms itself, or it is rolled back if it does
not finish starting. If nothing newer is published, the launcher keeps
restarting the crashing version. Telegram: section 1.4. What to do: section 8,
"A confirmed version that keeps crashing".

### 1.4 Telegram messages

They come from your owner bot (`data\update.json`), not the clinic's patient
bot. Most are sent at most once a day per kind. Version numbers are examples.

Normal:

| Message | Meaning |
|---|---|
| `Chilla: 1.2.0 → 1.3.0 updated.` (then the release notes) | Done. |
| `Chilla: could not prepare update 1.3.0 (<reason>). Still on 1.2.0.` (maybe `Next try after <time>.`) | The download or a check failed, e.g. `bad_signature` (signed by neither key this version trusts), `bad_hash`, `min_from`, `disk_space`, `too_large` (the bundle is over 150 MB, section 2.3) or `flush_failed` (the unpacked files could not be flushed to disk). The clinic keeps running 1.2.0. After a failure once the bundle itself was being fetched (its download, size, sha256 or unpack), it tries again by itself, waiting 2 h, then 4 h, and so on up to 24 h. `disk_space` and `flush_failed` are this PC's disk, not the bundle: there is no wait, and the next check (every 15 minutes) tries again. For `flush_failed` that downloads the bundle again each time. `update-cli.js check` never waits (section 5). |
| `Chilla: version 1.3.0 is ready but has not been applied: restart the PC, or leave it on between 07:30 and 08:00. Still on 1.2.0.` | It was staged more than 3 days ago and never switched. |

The new version failed to start, and was rolled back automatically:

| Message | Meaning |
|---|---|
| `Chilla: 1.3.0 did not finish starting; returned to 1.2.0. The database was put back from the copy made just before the update; the database 1.3.0 left is kept as data\backups\rolled-back-1.3.0-<stamp>.db. 1.3.0 will be tried once more at the next start.` | It got as far as opening the database, then stopped before it confirmed. Nobody worked in it. "The next start" needs nobody: the launcher starts again by itself about 10 seconds later and tries 1.3.0 again. The second time, the text ends `1.3.0 will not be tried again.` and 1.3.0 is marked bad. If the rollback had to be tried again after the database changed, it kept a copy at each try and names them all: `... the database 1.3.0 left is kept as data\backups\rolled-back-1.3.0-<stamp>.db (the first copy, with what 1.3.0 wrote), and as it was at later tries as data\backups\rolled-back-1.3.0-<stamp>-2.db.` Section 9. |
| `Chilla: the update to 1.3.0 could not be applied, back on 1.2.0 (it stopped before it started; try 1 of 3). The database is kept as it is.` | It exited before it opened the database. The next try follows by itself, about 10 seconds later. After the third try, 1.3.0 is marked bad (`1.3.0 will not be tried again.`). The message may add a likely cause: SQLite could not be loaded. |
| `Chilla: the update to 1.3.0 could not be applied, back on 1.2.0 (the program folder link could not be made). The database is kept as it is.` | Windows refused to repoint `current`. This is not the release's fault. |
| `Chilla URGENT: 1.3.0 did not finish starting; returned to 1.2.0, but the database could NOT be put back from the copy made before the update (<reason>). It is kept as 1.3.0 left it; ...` | The copy from before the update was missing or unreadable (`no_copy`, `bad_backup`), or putting it back failed 3 times (`restore_gave_up`). 1.3.0 is marked bad. Check that the clinic's data is complete. The `...` names the copy the rollback kept (`a copy of it: data\backups\rolled-back-1.3.0-<stamp>.db`), or every copy when it was tried more than once: `copies of it from each try: data\backups\<first> (the first, with what 1.3.0 wrote), data\backups\<later>`. See section 9. |
| `Chilla: the update to 1.3.0 keeps failing and cannot be rolled back: <cause> (<reason>).` | The rollback has to wait, e.g. `the database is in use by another program (db_in_use)`. Sent once it repeats. Close whatever holds the database, or run `recover.cmd` (section 8). |
| The same, ending `Gave up for now after 6 tries; starting 1.3.0 as it is - if it starts, 1.3.0 keeps whatever it changed in the database.` | **The rollback is not guaranteed.** At a start, the launcher tries the rollback 6 times, a minute apart. Then it gives up for now and starts the current version (usually 1.3.0) as it is. If 1.3.0 starts, it confirms itself, and the copy from before the update is never put back. |
| `Chilla URGENT: 1.3.0 did not finish starting, and the version before it (1.2.0) is no longer on disk, so it cannot be rolled back. 1.3.0 is started as it is.` | Nothing could be undone. |

After the switch was confirmed (nothing is rolled back automatically then):

| Message | Meaning |
|---|---|
| `Chilla: 1.2.0 → 1.3.0 was installed, but EasyMed 1.3.0 does not answer its own health check (http://127.0.0.1:9000/api/health). ...` | It failed the one check right after it started listening. Check that EasyMed opens. `recover.cmd` goes back one version. |
| `Chilla: EasyMed 1.3.0 keeps crashing on start (exit <code>): 3 times within 60 minutes. The launcher keeps restarting it. See data\update.log; recover.cmd goes back one version.` | It did not look for a fix (section 1.3), usually because updates are off (no release key) or a newer version is staged already (the next start switches to it). `data\update.log` says why. `recover.cmd` goes back one version. |
| `Chilla: EasyMed 1.3.0 keeps crashing on start (exit <code>): 3 times within 60 minutes. It looked for a fixed release: found 1.3.1 (signature checked) and switches to it now. If 1.3.1 does not finish starting, it goes back to 1.3.0 by itself.` | It prepared 1.3.1, and the launcher switches to it at once. Next comes `Chilla: 1.3.0 → 1.3.1 updated.`, or one of the rollback messages above. |
| `Chilla: EasyMed 1.3.0 keeps crashing on start (exit <code>): 3 times within 60 minutes. It looked for a fixed release: none yet (the latest on GitHub is 1.3.0). ...` | No newer release is published. Publish a fix: it is fetched at the next look. Or run `recover.cmd` (section 8). |
| `... It looked for a fixed release: the latest on GitHub, 1.3.1, already failed here, so it is not tried again. ...` | The latest release is in `bad` at this clinic. Publish a higher version. |
| `... It looked for a fixed release, but could not get one: <why> (<reason>). ...` or `... It looked for a fixed release: found 1.3.1, but could not prepare it: <why> (<reason>). ...` | `<reason>` and `<why>`: `network` (no internet connection), `tls` (HTTPS to GitHub is blocked or inspected on this PC), `timeout` (GitHub did not answer in time), `rate_limited` (GitHub's rate limit), `time_limit` (it did not finish within 10 minutes, so it was stopped and nothing was kept; a bundle downloaded and checked in time that fails after that gives its own reason, e.g. `flush_failed`), `bad_signature`, `min_from`, `disk_space`, `bad_hash` and `bad_size` (the download is damaged). A failed download has `download_` or `download_manifest_` in front, e.g. `download_network`. Any other reason says `see data\update.log`. It looks again at the time given. |

A look that got no fix (the last three rows) ends with
`It looks again after <time> if it still crashes.`, then the first row's
`The launcher keeps restarting it. See data\update.log; recover.cmd goes back one version.`
`<time>` is `HH:MM`, with the date in front when it is not today. Each of these
messages is sent once a day per version and outcome: another version found, or
another reason, is a new message.

From `recover.cmd` (someone ran it by hand; section 8):

| Message | Meaning |
|---|---|
| `Chilla: returned by hand from 1.3.0 to 1.2.0 (recover.cmd). Database kept as it is. 1.3.0 will not be installed again; a newer release will be.` | The switch was confirmed, so the database stays as 1.3.0 left it. |
| `Chilla: 1.3.0 did not finish starting; returned by hand (recover.cmd) to 1.2.0. The database was put back from the copy made just before the update; the database 1.3.0 left is kept as data\backups\rolled-back-1.3.0-<stamp>.db. 1.3.0 will not be installed again; a newer release will be.` | An unconfirmed switch was undone. 1.3.0 had opened the database, so the copy was put back. As in the automatic row above, a rollback tried more than once names every copy it kept, the first first. |
| `Chilla: the update to 1.3.0 could not be applied, back on 1.2.0. The database is kept as it is. 1.3.0 will not be installed again; a newer release will be.` | An unconfirmed switch was undone. 1.3.0 never opened the database, so only `current` moved back. |
| `Chilla URGENT: 1.3.0 did not finish starting; returned by hand (recover.cmd) to 1.2.0, but the database could NOT be put back from the copy made before the update (<reason>). ...` | As the automatic URGENT row above. Section 9. |

The launcher used another version's update tool (section 8, "The update tool
itself fails"):

| Message | Meaning |
|---|---|
| `Chilla: the update tool of EasyMed 1.3.0 failed (exit 1), so the launcher used the one of version 1.2.0 for "crashed". A file of 1.3.0 may be missing or damaged: see the EasyMed window and data\update.log.` | `node.exe` could not run 1.3.0's `server\update-cli.js`, so `EasyMed.cmd` or `recover.cmd` ran the same command (`boot`, `crashed` or `recover`) with 1.2.0's. That tool did the work: for example it undid an unconfirmed switch to 1.3.0, and then sends that rollback's own message. Sent at most once a day per version. |

The PC or the network:

| Message | Meaning |
|---|---|
| `Chilla: EasyMed cannot start - port 9000 is used by another program or blocked by Windows.` | Not the release's fault: nothing is rolled back. |
| `Chilla: the lab analyzer port (LIS, TCP 2575) is not open, so results from the analyzers are not received. ...` | Another program holds 2575 (`netstat -ano \| findstr :2575`). Restart EasyMed once it is free. |
| `Chilla: cannot reach GitHub over HTTPS (tls): ...` | Antivirus HTTPS scanning, a proxy, or a wrong PC clock. |
| `Chilla: checking for updates keeps timing out: ...` / `Chilla: cannot check for updates (<reason>). ...` | Slow or blocked internet. With no internet at all there is no message, only `data\update.log`. |
| `Chilla: GitHub has refused update checks for <N> hours (rate limit): other computers that share this internet connection may use up its hourly limit. EasyMed keeps trying by itself. Still on 1.2.0.` | GitHub has refused every question for 4 hours or more (below). Updates wait meanwhile. Sent once a day while it lasts. |
| `Chilla: could not switch to 1.3.0 (...). Still on 1.2.0. Next try at the first start after <time>.` | The switch at start failed: `not enough disk space for the database copy`, or another cause in `data\update.log`. A variant says `data\easymed.db is open in another program`. |
| `Chilla: the program folder link was broken and has been repaired (now 1.2.0).` | `current` was missing, and the launcher linked it again. |
| `Chilla: the database copies kept after rollbacks (data\backups\rolled-back-*, N files) use X MB; ...` | Section 9. |
| `Chilla: the updater cannot take its lock (TCP port 47219 on 127.0.0.1: <cause>). Updates and rollbacks are paused until it can. ...` | Another program listens on 47219, or Windows reserved the port. EasyMed still starts and serves, but updates **and rollbacks** are paused. An unconfirmed update is not rolled back meanwhile, and the server may confirm it as it starts. The message names the command to find the cause (`netstat -ano \| findstr :47219`, or `netsh int ipv4 show excludedportrange protocol=tcp`). |

**GitHub's rate limit.** GitHub allows 60 questions an hour per internet
address, and other computers behind the same address count too. When GitHub
refuses, the clinic asks nothing more until GitHub's reset time (at least 1
minute, at most 2 hours ahead). A single refusal sends no message: it is only
written to `data\update.log` (`GitHub rate limit: next check after <time>`,
with `(rate-limited for <n> minutes)` once it repeats). Refusals in a row, each
no more than 3 hours after the one before, count as one stretch. Both the
server's check and the crash step's look (section 1.3) count, and so does a
refused download. Any other outcome of a question to GitHub ends the stretch,
an answer or a network error alike. Once a stretch has lasted 4 hours, the
message above is sent, once a day.

EasyMed is stopped and needs a person:

| Message | Meaning |
|---|---|
| `Chilla URGENT: EasyMed is stopped - data\easymed.db is missing. Nothing was started, so no empty database was created. ...` (or `is empty.`) | The launcher found it before it started the server. It never starts on a missing or empty database, and never makes an empty one in its place. Section 9. |
| `Chilla URGENT: EasyMed is stopped - data\easymed.db is <missing / empty (0 bytes) / empty (SQLite sees no pages in it) / not a readable database (SQLite: not a database, or damaged)> (found by EasyMed 1.3.0 as it started). It was not opened, so no new empty database was made in its place. ...` | The server found it as it started, before it opened the file. Section 9. |
| `Chilla: another EasyMed launcher, or another program, holds port 47219 (127.0.0.1) and does not answer. EasyMed treats it as already running: it does not start a second time and does not update. ...` | **EasyMed does not start.** The window shows `EasyMed is already running. Close this window.` (exit 4). If no other EasyMed is open, find the program with `netstat -ano \| findstr :47219`. |
| `Chilla URGENT: the rollback of 1.3.0 stopped - data\easymed.db cannot be read as a database. ...` | Neither version starts. The message names the byte copies in `data\backups`. Section 9. |
| `Chilla URGENT: EasyMed cannot start: data\update-state.json cannot be read ...` | Usually antivirus or permissions. |
| `Chilla URGENT: the SQLite module cannot be loaded (...)` | Antivirus quarantined or locked `better_sqlite3.node`. |
| `Chilla URGENT: the program folder link (current) is broken and ... Run setup again: it can fetch exactly version 1.2.0.` (or `Call the developer: ...`) | Section 8, exit 7. |
| `Chilla URGENT: the update to 1.3.0 could not be rolled back (<reason>). See data\update.log.` | Read the log. |

From setup: `Chilla: setup is running.` (the test message) and
`Chilla: installed 1.3.0 in C:\EasyMed-Chilla.`

## 2. Rules

- **Versions only go up.** They are plain `X.Y.Z`. A version that failed at the
  clinic is marked bad there and never installed again. Fix it and release a
  higher number.
- **Never move or delete a tag** once it is pushed. A failed run uses up the
  number too.
- **The repo is public.** No tokens, passwords, keys, chat ids or patient data,
  ever: not in code, commits, issues or `RELEASE_NOTES.md`. `data/` is
  gitignored. The bundle build leaves keys, logs and databases out of the
  bundle, and refuses a tarball that still carries one. That does not keep them
  out of the repo: do not rely on it.
- **Never change `canonical()`** (`server/updater/canonical.js`) **or the keys
  of the manifest payload** (`kind`, `v`, `version`, `min_from`, `sha256`,
  `size`, `created_at`, `notes`): never rename, remove or retype one. Installed
  clinics verify with their own copy of that code: any change to the signed
  bytes makes every clinic refuse every update. The golden-bytes tests in
  `canonical.test.js` and `manifest.test.js` guard this. If they fail, revert
  your change; do not update the test. Adding a key is fine (section 2.2).
- **Keep the release contract** (section 2.1).

### 2.1 What a release must never change

Some files at the clinic come from setup and are never replaced by an update:
`EasyMed.cmd`, `recover.cmd` and `runtime\node.exe` (Node 24.24.0). And across
a switch, the old and the new version must agree: one version's update tool
undoes or finishes what another started, and the launchers may run any
installed version's tool (section 8, "The update tool itself fails"). So every
release keeps all of this exactly as it is:

- **The entry paths, run through `current`.** The launchers start
  `current\server\index.js` and `current\server\update-cli.js` by these
  relative paths, as `runtime\node.exe --use-system-ca <file> [command]`, from
  the install folder. A release cannot add Node options.
- **`update-cli.js` must run when it is started through `current`.** Node
  resolves the junction in `import.meta.url` but not in `process.argv[1]`.
  Until 3b8c01b the tool compared the two as written, decided it was only
  imported, and did nothing: no switch, no rollback, and a `recover.cmd` that
  changed nothing. `isRunDirectly` (`server/updater/run-directly.js`) compares
  real paths. Keep it, or anything that does the same. CI's smoke test (section
  1.2) starts the bundle through `current` and refuses a release that breaks
  this.
- **The commands and exit codes** (`server/updater/exit-codes.js`; the
  launchers test the numbers literally):
  - `update-cli.js` keeps `boot`, `crashed <code>`, `recover`, `check` and
    `status`. `boot` ends with 0, 4, 6 or 7, `crashed` with 0, 4, 6, 7 or 75,
    and `recover` with 0, 4, 6, 7 or 8 (2 is bad usage). The launchers take
    any other code for a broken tool and run another version's.
  - `crashed` ends with 75 only to say "a newer version is staged: boot now"
    (section 1.3). `EasyMed.cmd` then goes straight to `boot`, without its
    10-second wait, and `boot` switches. 75 is in the launcher's list of the
    tool's own codes, so it never runs another version's tool for it. Keep
    that meaning in every release. A 75 with nothing staged would restart the
    crashing version at once, with no pause.
  - The server keeps 3, 4, 5, 6 and 75 (section 8).
- **The environment.** The launchers set `EASYMED_ROOT` (the install folder,
  with a trailing backslash) and `EASYMED_DATA_DIR` (`<install folder>\data`).
  `EASYMED_TOOL_FAILED=<code>` is set only while a launcher runs another
  version's update tool in place of a broken one.
- **The lock port:** TCP 47219 on 127.0.0.1 (`server/updater/lock.js`). Every
  version must take the same lock, or two of them could switch at once.
- **`versions\<v>\.staged-ok`:** its name, its content (the bundle's sha256, 64
  hex digits) and that it is written last. The updater accepts no version
  folder without it. The launchers look for it, and for
  `server\update-cli.js`, when they pick another version's tool.
- **`data\update-state.json`.** Every update tool must read the file of an
  older and of a newer version.
  - Add keys; never change what an existing key means.
  - A new key must stay correct after an older tool rewrote the file. Older
    tools keep unknown top-level keys as they are, but rebuild
    `pending.restore` from the sub-keys they know: a newer tool must cope with
    the sub-keys it added being gone.
  - Keep `pending.from`: the launchers read it to try first the tool of the
    version a switch came from.
- **`data\update.json`:** setup writes the owner's Telegram settings there, and
  every version reads them.
- **The public key paths:** `server/updater/release-public-key.pem` and
  `server/updater/recovery-public-key.pem`. Each version trusts the keys it
  carries there (section 4).
- **The manifest and the assets:** `kind` `chilla-release` and `v` 1, as well
  as `canonical()` and the payload keys above; the asset names
  `chilla-<v>.tar.gz` and `chilla-<v>.manifest.json`.
- **The repo name**, `sadyko/chilla-uyi` (`server/updater/config.js`). Every
  installed version asks that repo for its "Latest" release.

### 2.2 What a release may change

- Everything else in `server/`, `public/` and `install/`. A changed
  `EasyMed.cmd` or `recover.cmd` reaches the clinic only by a setup rerun
  (section 2.3).
- **New dependencies, if they need no build step.** CI installs with
  `npm ci --ignore-scripts`, so no install script runs and nothing is
  compiled. A native module must ship its prebuilt Windows x64 binary in its
  npm package, as `better-sqlite3` does.
- **Extra keys in the manifest payload.** Older versions verify the signature
  over every key (`canonical()` sorts them all), then ignore the keys they do
  not know.
- Migrations, by the rules of section 3.

### 2.3 Limits

- **A newer Node or launcher needs a setup rerun.** `runtime\node.exe`,
  `EasyMed.cmd` and `recover.cmd` stay as setup left them. A setup rerun puts
  in the Node of its kit (`NODE_VER` in `install/setup/setup.cmd`) and the
  launchers of the installed version. Change `NODE_VER` and the `node-version`
  in `release.yml` together. Until the clinic has rerun setup, every release
  must still run with Node 24.24.0 and the old launchers.
- **150 MB at most.** Each installed version refuses a bundle over 150 MB
  (`MAX_BUNDLE_BYTES` near the top of `server/updater/apply.js`) with
  `could not prepare update <v> (too_large)`, before it downloads it. Today's
  bundle is about 4.5 MB. A higher limit works only once a version that has it
  is installed.

## 3. Database changes

Migrations (`server/db/migrations/NNN_name.sql`) run forward only, at server
start, in name order, each in its own transaction. `schema_migrations` records
which ones ran.

**When the launcher puts the database back:**

- The new version started (got as far as opening the database) but never
  confirmed. Confirming happens after the migrations and before it serves
  anyone. The launcher restores the copy made just before the switch. Nobody
  worked in the new version, so nothing is lost. This also covers a migration
  that throws: the start fails and the update rolls back by itself.
- The new version stopped before it opened the database. Only `current` moves
  back.

**When the database is never put back:**

- Once a version has confirmed. If you go back after that (`recover.cmd`), the
  previous version runs on the database as the new version left it.
- When the rollback had to wait and the launcher gave up (section 1.4, "Gave up
  for now after 6 tries"). It then starts the new version as it is. If that
  version starts, it confirms, and the copy from before the update is never put
  back.
- When the copy from before the update is missing or unreadable, or putting it
  back failed 3 times (the URGENT `could NOT be put back` row in section 1.4).
  The rollback moves `current` back, but the previous version runs on the
  database as the new version left it.
- While another program holds the updater's lock port (section 1.4,
  `the updater cannot take its lock`). Rollbacks are paused then, and the
  server may confirm the update as it starts.

**Back from 1.2.0 to 1.3.0 (the release that brings «Финансы»).** These two
numbers are the real ones. When «Финансы» reconciles a shift, the cashier may
leave some сум in the till for change. 1.3.0 starts the cashier's next shift
with that money. 1.2.0 does not know about it: every shift it opens starts
from 0, so while the clinic works in 1.2.0 that money is missing from the
expected cash of its shifts. Nothing needs to be done in 1.2.0. After
returning from 1.2.0, reconcile the shifts 1.2.0 closed in
«Финансы → Сверка смен». Their carry is repaired automatically: when
«Сверка смен» or «Остатки денег» is opened, 1.3.0 puts the money left for
change back at the start of the next shift.

1.3.0 can also pay an оклад in dollars («Валюта оклада» $). 1.2.0 does not
know dollar оклады: it shows a dollar оклад as сум. An employee on $500 has
«Оклад (сум)» 500 on the «Сотрудники» card, and a doctor's «Дашборд» says
«500 UZS / month». An оклад saved in 1.2.0 still stays in dollars: if someone
there "corrects" that 500 to 6 300 000, 1.3.0 later owes the employee
$6 300 000. So while the clinic works in 1.2.0, do not change оклады. After
returning to 1.3.x, open «Финансы → Зарплата → Условия» and check the «Оклад»
and «Валюта оклада» of each employee before «Подтвердить месяц». Correct a
wrong оклад there, then press «Заполнить» again.

**Back from 1.3.1 to 1.3.0.** 1.3.1 can cancel a deposit taken without a
patient («Отменить» in «Депозиты без пациента», migration 122). 1.3.0 does not
know about the cancel: in 1.3.0 a deposit cancelled in 1.3.1 is listed again
under «Депозиты без пациента», and it can be attached to a patient. That would
put money on the patient's balance that the clinic no longer holds, and the
patient could then spend it or have it refunded. Before going back with
`recover.cmd`, write down the deposits cancelled in 1.3.1. While the clinic
works in 1.3.0, do not attach them. After returning to 1.3.1 they are cancelled
again by themselves, unless someone attached one in 1.3.0.

**Back from 1.3.2 to 1.3.1.** 1.3.2 adds no migration. A payout from Банк
made in 1.3.2 stays an ordinary Банк expense in 1.3.1's «Операции», «Остатки
денег» and reports, and «Осталось» in «Зарплата» still counts it. Only «Зарплата»
shows it as «bank», in the «Откуда» column and in «История», and 1.3.1 cannot
make new payouts from Банк or several at once. «История» entries written in 1.3.2 also
store the line's currency; 1.3.1 ignores that field.

So every migration must leave the database usable by the previous version:

- **Add, do not change.** Add tables and columns. A new column must allow NULL
  or have a DEFAULT, so the previous version's INSERTs still work.
- **Rename or drop later.** Do not rename or drop a table or column in the same
  release that starts using the new shape. Drop the old one in a later release,
  once no version that needs it can come back. The clinic keeps the two
  versions before the current one, and `recover.cmd` can step back to them.
- **Never touch a released migration file.** Never rename, renumber or edit
  one: `schema_migrations` records file names, so a renamed file runs again.

## 4. The release key and the recovery key

Every release carries two public keys, and the clinic accepts a release signed
by either:

- the **release key**: CI signs every normal release with it;
- the **recovery key**: it stays offline, on USB sticks. It signs, by hand,
  only the release that replaces a lost or leaked release key (section 4.5 B).

### 4.1 Where they are

| Part | Where |
|---|---|
| Release private key | `%USERPROFILE%\.chilla-release\release.key` |
| The same key, for CI | the GitHub secret `CHILLA_RELEASE_KEY`, in the GitHub environment `release` |
| Release public key | `server/updater/release-public-key.pem` (committed; in every release and in the setup kit) |
| Recovery private key | `chilla-recovery.key` on two USB sticks, offline. Never on GitHub, never in CI, never left on a PC |
| Recovery public key | `server/updater/recovery-public-key.pem` (committed; in every release and in the setup kit) |

- `node scripts/release-keygen.mjs` made the release key files once, and
  `npm run keygen:recovery` makes the recovery key files (section 4.4). Both
  refuse to overwrite an existing file.
- Never open, print or paste a private key. Keep an offline copy of
  `release.key`: copy the file, do not open it.
- Every installed version checks releases against its own copies of both
  public keys, in `versions\<v>\server\updater\`, and accepts a signature by
  either. `data\update.log` (and `setup.log`) names the key, e.g.
  `release 1.3.0: signature verified with the release key`.
- A version without `recovery-public-key.pem` trusts the release key only. No
  such version will reach the clinic: neither a release nor a setup kit can be
  built without it.
- A key file that is not a public Ed25519 key (a private key, garbage) is never
  trusted, and `data\update.log` says so:
  `release keys: <file> ... - not trusted`. A version whose release key file is
  missing or damaged still accepts releases signed with the recovery key: that
  is its way back.
- Without `server/updater/recovery-public-key.pem`, `npm run release`, CI and
  `npm run build:setup` refuse:
  `server/updater/recovery-public-key.pem is missing. Every release and setup kit must carry the offline recovery key: ...`

### 4.2 One-time GitHub setup

`release.yml` uses `environment: release` in one job only, `release`, which
starts after the `test` job has passed. The secret must live in that
environment only, never as a repository secret: any workflow can read a
repository secret.

1. **Create the environment.** GitHub → the repo → Settings → Environments →
   New environment → name it `release`.
2. **Limit it to release tags.** Under "Deployment branches and tags", choose
   "Selected branches and tags", then add a rule: type Tag, pattern `v*`.
3. **Add the secret** without opening the key. In cmd:

   ```
   gh secret set CHILLA_RELEASE_KEY --env release -R sadyko/chilla-uyi < "%USERPROFILE%\.chilla-release\release.key"
   gh secret list --env release -R sadyko/chilla-uyi
   gh secret list -R sadyko/chilla-uyi
   ```

   The last command lists repository secrets. `CHILLA_RELEASE_KEY` must not be
   there. If it is, remove it with
   `gh secret delete CHILLA_RELEASE_KEY -R sadyko/chilla-uyi`.
4. **Stop anyone else from releasing.** Anyone with push access can push a `v*`
   tag whose commit carries their own workflow. Do one of these, or both:
   - **A. Required reviewer.** In the `release` environment, under "Required
     reviewers", add yourself. Every release run then waits for your approval
     before its `release` job starts, so you only approve runs whose tests
     passed. GitHub's "Prevent self-review" box means the person who pushed
     the tag cannot approve that run. If you are the only reviewer and you
     push the tags yourself, ticking it blocks your own releases. Then leave it
     off and use B as well.
   - **B. Tag ruleset.** Settings → Rules → Rulesets → New tag ruleset. Set
     Enforcement to Active and target tags by the pattern `v*`. Turn on
     "Restrict creations", "Restrict updates" and "Restrict deletions". Put
     only yourself (the repository admin role) in the bypass list. This also
     enforces "never move or delete a tag" for everyone else.
5. **Workflow permissions (optional).** `release.yml` sets its own token
   permissions (`contents: read`, and `contents: write` in the `release` job
   only), whatever the repository default is. For any other workflow, keep
   Settings → Actions → General → Workflow permissions at "Read repository
   contents and packages permissions".

### 4.3 If a key is lost or leaked

- **Only your local `release.key` is lost**, and the GitHub secret is still
  set. CI still signs, so releases keep working. Put back your offline copy.
  Without one, make a planned key change (section 4.5 A) while the secret
  still works: a secret cannot be set again from a lost file.
- **The release key itself is lost** (no file, no copy, no secret that works),
  **or leaked.** Make a recovery release (section 4.5 B). The clinic trusts the
  recovery key, so nobody has to go there.
- **The recovery key is lost or leaked**, and the release key is fine. Replace
  the recovery key (section 4.4, "A lost or leaked stick").
- **A visit to the clinic** (section 4.6) is needed only when the clinic runs a
  version without `recovery-public-key.pem`, or when the release key and the
  recovery key are both lost or leaked.

### 4.4 The recovery key

Make it once, before the first release. You need two USB sticks. Below, the
first one is `E:`.

1. In the repo, in cmd or PowerShell:

   ```
   node scripts/release-keygen.mjs --recovery --private E:\chilla-recovery.key
   ```

   (`npm run keygen:recovery -- --private …` is the same in cmd. In Windows
   PowerShell npm can lose the `--`, and then `--private` never reaches the
   script: the key lands on the PC instead of the stick.)

   It writes the private key straight onto the stick, and
   `server/updater/recovery-public-key.pem` into the repo. It prints the
   fingerprint of the public key, and never shows the private key. It refuses
   a private file inside the repo, and any file that already exists. Without
   `--private` the private key goes to
   `%USERPROFILE%\.chilla-release\recovery.key`: then move it onto the stick
   and delete it from the PC, as the command tells you.
2. Copy `E:\chilla-recovery.key` onto the second stick. Copy the file, do not
   open it.
3. Check each stick:

   ```
   node scripts/release-keygen.mjs --fingerprint E:\chilla-recovery.key
   ```

   It shows the fingerprint of the public half only. Its last line must be
   `  = server/updater/recovery-public-key.pem`.
4. Write the fingerprint on paper, and keep it with the sticks.
5. Commit the public key:

   ```
   git add server/updater/recovery-public-key.pem
   git commit -m "The offline recovery key"
   ```

6. Build the setup kit again (`npm run build:setup`): the kit carries both
   public keys.

Keep the sticks offline and locked away, in two places. Never put the recovery
key in a GitHub secret, in CI, in a commit, in a cloud folder or in an email.
The build refuses it as the signing key in `CHILLA_RELEASE_KEY`. Once a year,
check that both sticks still read (step 3).

**A lost or leaked stick.** Whoever has the file can sign a release the clinic
accepts. Replace the recovery key:

1. Move `server/updater/recovery-public-key.pem` out of the repo
   (`release-keygen.mjs` refuses to overwrite it).
2. Make a new pair as above, under a new file name (e.g.
   `E:\chilla-recovery-2.key`), on new sticks. Commit the new `.pem`.
3. Release normally: CI signs with the release key, as always. Build the setup
   kit again.

The clinic trusts the old recovery key until it has installed that release.
Never change the recovery key and the release key in the same release.

### 4.5 A key change, done remotely

The clinic trusts only the keys its own version carries. A new release key
reaches it in two steps:

1. **A key-change release** carries the new `release-public-key.pem`. It is
   signed with a key the clinic already trusts: the old release key (A below)
   or the recovery key (B below).
2. Once the clinic has installed it, it trusts the new key. **Later releases
   are signed with the new key.**

Rules:

- The build refuses a release that ships a release key other than the one
  that signs it, unless the release names the new key exactly, by its
  fingerprint: `npm run release -- X.Y.Z --new-release-key <fingerprint>`
  writes it into `release.config.json` as `"new_release_key"`, which CI reads.
  The next release removes it again.
- Keep the key-change release "Latest" until the clinic reports "updated". The
  clinic only looks at Latest. A clinic that never installed the key-change
  release refuses every release signed with the new key (`bad_signature`), and
  then needs a recovery release (B).
- One key change at a time.
- A setup kit trusts only the keys it carries. A kit built with the new key
  cannot fetch exactly an older version signed with the old one (setup step 2
  stops with
  `the download of <v> is not signed with the Chilla release key - not installed.`).
  Keep the old kit until the clinic runs a release signed with a key the new
  kit trusts.

**A. A planned key change** (the old release key still works):

1. Move `server/updater/release-public-key.pem` out of the repo
   (`release-keygen.mjs` refuses to overwrite it). Leave the old `release.key`
   and the secret as they are.
2. Make the new key under a new name, and commit its public half:

   ```
   node scripts/release-keygen.mjs --private "%USERPROFILE%\.chilla-release\release-2.key"
   git add server/updater/release-public-key.pem
   git commit -m "New release key"
   ```

   Note the fingerprint it prints.
3. Check the new private file:
   `node scripts/release-keygen.mjs --fingerprint "%USERPROFILE%\.chilla-release\release-2.key"`
   must end with `  = server/updater/release-public-key.pem`. Nothing else
   checks that you hold the new private key (section 10).
4. Release: `npm run release -- 1.4.0 --new-release-key <fingerprint>`. CI
   signs it with the old key, from the secret. It refuses if the secret already
   holds the new key. Its smoke test checks the signature with the keys of the
   tag before it (the old release key and the recovery key), as the clinic
   will (section 1.2), so it also refuses a secret the clinic does not trust
   (`bad_signature`). If the run fails, fix the cause and release `1.4.1` with
   the same `--new-release-key`: the smoke test passes over the used-up tag
   `v1.4.0`, which already ships the new key.
5. Wait for the clinic's "updated".
6. Only then replace the secret with the new key, and keep an offline copy of
   `release-2.key`:

   ```
   gh secret set CHILLA_RELEASE_KEY --env release -R sadyko/chilla-uyi < "%USERPROFILE%\.chilla-release\release-2.key"
   ```

7. Release normally. Once that release, signed with the new key, is out, build
   the setup kit again.

**B. A recovery release** (the release key is lost or leaked):

1. If it leaked, delete the secret at once, so that CI can no longer sign with
   it:
   `gh secret delete CHILLA_RELEASE_KEY --env release -R sadyko/chilla-uyi`.
2. Make a new release key and commit its public half (A, steps 1 to 3).
3. On a clean `main`, run `npm ci --ignore-scripts`, then `npm test`. The
   bundle is built on your PC, from your `node_modules`.
4. Put the stick in (`E:` below), then:

   ```
   npm run release -- 1.4.0 --new-release-key <fingerprint> --recovery-key E:\chilla-recovery.key
   ```

   It checks that the stick holds the recovery key and that the fingerprint
   names the committed release key. On `y` it writes the version, and
   `"sign_with": "recovery"` with the new key into `release.config.json`. Then
   it builds and signs `dist\chilla-1.4.0.tar.gz` and
   `dist\chilla-1.4.0.manifest.json` before it commits anything: a refusal puts
   the files back. Then it commits, tags and pushes.
5. CI refuses this tag on purpose. Its "Build and sign" step stops with
   `build-bundle: this release is signed by hand with the offline recovery key ...`,
   and nothing is published. If the run asks for your approval, reject it.
6. Smoke-test your build (section 1.2):
   `npm run smoke:bundle -- dist\chilla-1.4.0.tar.gz`. It must end with
   `smoke: OK`. CI did not run it for this build.
7. Upload it with the command `npm run release` printed:

   ```
   gh release create v1.4.0 "<repo>\dist\chilla-1.4.0.tar.gz" "<repo>\dist\chilla-1.4.0.manifest.json" -R sadyko/chilla-uyi --title "Chilla 1.4.0" --notes-file "<repo>\RELEASE_NOTES.md" --verify-tag --latest
   ```

   Then check its assets (section 1.2, `gh release view`).
8. Put the stick back in the drawer.
9. Wait for the clinic's "updated". Its `data\update.log` says
   `release 1.4.0: signature verified with the recovery key`.
10. Only then set the secret to the new key (as in A, step 6), and build the
    setup kit again. The next release is a normal one.

### 4.6 Last resort: a new key by hand at the clinic

Only for a clinic version without `recovery-public-key.pem`, or when the
release key and the recovery key are both lost or leaked. Running setup again
does not help: on an install with a history it keeps the installed version
folders, and they trust only their own keys.

1. Make the new key or keys and commit the `.pem` files (sections 4.4 and
   4.5 A, steps 1 to 3). Set the secret to the new release key (section 4.2,
   step 3, with the new key file).
2. Release a new version. The clinic refuses it with
   `could not prepare update <v> (bad_signature)`. That is expected.
3. At the clinic:
   1. Close the EasyMed window.
   2. Copy the new `release-public-key.pem` (and `recovery-public-key.pem`, if
      it is new too) over the old one in `server\updater\` of every folder
      under `C:\EasyMed-Chilla\versions\`.
   3. Double-click `EasyMed.cmd`. The next check stages the release signed
      with the new key.
4. Build the setup kit again. Keep the old kit until the clinic runs a release
   signed with the new key.

This is not built in and has not been rehearsed. Try it on a test install
first.

## 5. The clinic folder

As setup builds it (the default folder is `C:\EasyMed-Chilla`):

```
C:\EasyMed-Chilla\
  .chilla-root          setup's mark: setup uses an existing folder only while this file is in it
  EasyMed.cmd           the launcher (never replaced by an update)
  recover.cmd           back one version, by hand
  setup.log             setup's own log
  runtime\node.exe      Node 24.24.0
  versions\<v>\         one folder per version: server\ public\ node_modules\ install\ package.json
                        RELEASE_NOTES.md, and .staged-ok (the bundle's sha256, written last,
                        after every file was flushed to disk). server\updater\ holds the two
                        public keys this version trusts (section 4.1)
  current               junction -> versions\<v>
  update-tmp\           downloads in flight (stage-* folders); removed afterwards
  old-startup\          old Startup entries setup moved here (only if it moved any)
  data.setup-tmp\       only while setup copies the clinic data (section 6.9)
  data\                 shared by every version (EASYMED_DATA_DIR)
    easymed.db          the clinic database (+ -wal, -shm)
    storage\, .telegram-key, ...   the rest of the old data\ folder, as copied
    backups\            before-*.db, rolled-back-*, rollback.lock (section 9)
    update.json         your Telegram bot token and chat id: a secret, never copy it anywhere
    update-state.json   pending switch, bad versions, last result, install record (+ .bak)
    update-memo.json    message dedupe and retry counters
    update.log          the updater's log, one line per event (+ update.log.1)
```

- **Kept on disk:** the current version, the two newest older versions that
  are not marked bad, and any newer staged version that is not marked bad. A
  version marked bad never takes the place of a good one, so `recover.cmd` and
  the launchers' fallback (section 8) keep good versions to go back to. The
  current version and the versions of a pending switch stay, bad or not.
  Cleaning up happens only after an update that confirmed and then passed its
  health check, and only while the server holds the updater's lock. It
  removes:
  - the other older version folders (so every older one marked bad), and
    newer staged ones that are marked bad;
  - all but the three newest `before-*.db` copies, and likewise
    `before-*.db.unused`;
  - after a day, what an interrupted copy left in `data\backups`
    (`*.db.tmp-*` files and empty `before-*.db` files).
- **Autostart:** the Startup file is
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EasyMed-Chilla.cmd`.
  It runs `start "EasyMed Chilla" /min "C:\EasyMed-Chilla\EasyMed.cmd"`.
- **Do not edit or delete `update-state.json` or `update-memo.json` by hand.**
  The state file is also how EasyMed tells a lost database from a new install.

**Status at the clinic.** In cmd:

```
cd /d C:\EasyMed-Chilla
set EASYMED_ROOT=%CD%
runtime\node.exe --use-system-ca current\server\update-cli.js status
type data\update.log
```

`status` changes nothing and is safe while EasyMed runs. It prints JSON:

- `current`: the version `current` points at (`null` if the link is missing or
  broken);
- `versions`: the version folders;
- `state`: `pending` (a switch that is not confirmed yet), `bad`, `last`
  (`{ ok, from, to, at, reason }`), `installed` (setup's record), and the check
  times.

Without `EASYMED_ROOT` the CLI only says
`EASYMED_ROOT is not set: this is not an installed EasyMed folder. Nothing to do.`
If `current` is missing, or its update tool fails, run
`versions\<v>\server\update-cli.js` instead (section 8, "The update tool
itself fails").

`update-cli.js check` asks GitHub now and stages a newer release. It works only
while EasyMed is closed. A person asks now: it does not wait for the 10 minutes
between checks, nor for the back-off after a failed download (2 h, doubling up
to 24 h; section 1.4). A download that fails still counts in the back-off. Only
GitHub's rate limit holds it back: then it prints `"action": "waiting"` and the
time it lifts (`until`), and asks nothing.

## 6. One-time setup at the clinic

### 6.1 Build the kit

1. On your PC, after the last release: `npm run build:setup`. This makes
   `dist\chilla-setup\`.
   - It holds `setup.cmd`, `setup.mjs`, `setup-core.mjs`, `setup-lib.mjs`,
     `package.json`, `README.txt` and `updater\` (with both public keys). No
     secrets.
   - It refuses while `server/updater/recovery-public-key.pem` is missing
     (section 4.4).
   - `--out <folder>` replaces only an empty folder or an earlier kit.
   - A kit trusts only the keys it carries. After a key change, see section
     4.5 for when to build it again.
2. Copy the folder to a USB stick.

### 6.2 Run it

Copy the kit folder onto the clinic server PC, e.g. the Desktop. Log in as the
Windows user who works on that PC, then double-click `setup.cmd`. Do not use
"Run as administrator" under another account.

The PC needs internet: `api.github.com`, `github.com`, `api.telegram.org`, and
`nodejs.org` during setup. GitHub redirects release downloads to its file
servers. Today those are `objects.githubusercontent.com` and
`release-assets.githubusercontent.com`. EasyMed follows the redirect and has no
host list of its own, so allow whatever GitHub uses. Behind a proxy, see
section 7 first.

**How questions are answered:**

- Questions marked `(y/n):` are required: they ask again until you type `y` or
  `n`.
- Questions marked `(y/n) [n]:` take Enter as the default shown. Any answer
  other than y counts as no.
- `y`, `yes`, `д`, `да` and `ha` count as yes. `n`, `no`, `н`, `нет` and `yo'q`
  count as no.

### 6.3 What setup asks, step by step

**Before step 1 (`setup.cmd`).** It checks for Windows 10 or 11, 64-bit, and
`curl.exe` and `tar.exe` in System32. Then it asks:

- `Install folder [C:\EasyMed-Chilla]:`. Press Enter for the default.

It checks the folder name (section 6.4). If the folder has `.chilla-root` and
its `runtime\node.exe` reports v24.24.0, it uses that one and downloads
nothing. Otherwise it downloads Node.js 24.24.0 to `%TEMP%` and checks its
SHA256 and `--version` (`Node.js: OK`). It writes nothing into the install
folder.

**`=== 1. Checks ===`** It reads everything it needs before it writes
anything. It needs `tar.exe` and the release key. It checks:

- the Windows user;
- the folder rules;
- for another EasyMed Chilla;
- the list of running programs;
- that `api.github.com` and `api.telegram.org` answer.

On a rerun in a folder whose data setup copied, it also checks whether the
clinic went back to the old EasyMed. It counts as that when:

- the old database changed since the copy;
- the old EasyMed runs on port 9000;
- or port 9000 is held by a program that may be the old EasyMed: one setup
  cannot look at, a `node.exe` whose command line it cannot see, or a
  `node.exe` that runs some folder's `server\index.js`
  (`Port 9000 is used by <program>: it may be the old EasyMed, or a copy of it (setup cannot tell for sure).`).

The question can come up although nobody went back. Opening the old EasyMed
only to look something up changes its database's file times, and a program on
port 9000 that setup cannot identify is asked about too. A program that has
this install's own `data\easymed.db` open is this install's EasyMed: setup
knows it even when it runs as administrator (when Windows Restart Manager can
answer), and asks nothing about it.

Then it prints an explanation between two rows of `!`, before it writes or
starts anything:
`The old EasyMed's database changed after setup copied it on <time>, or the old EasyMed is running again. Chilla in C:\EasyMed-Chilla still has the copy from <time>. Anything entered in the old EasyMed since then is NOT in Chilla.`
Under it, a hint:
`If nobody entered anything in the old EasyMed since <time> (it was only opened, or the program on port 9000 is EasyMed Chilla itself), answer y: nothing is lost. Answer n only if new work exists in the old EasyMed and none, or less, in Chilla. Either way setup deletes nothing.`
It asks:

- `Keep Chilla's data as it is and leave those newer changes out? (y/n):`
  Required. Read section 6.7 before you answer.

Then it creates the folder. Only this Windows user, the Administrators and
SYSTEM may change it. It writes `.chilla-root` into it.

**`=== 2. The program ===`**

1. It puts `runtime\node.exe` in place.
2. In a fresh folder it downloads the latest release and checks its signature:
   `Installed 1.3.0 (signature checked).`
3. In a folder that already has a version, it keeps it: `Already installed:
   1.3.0. Keeping it (it updates itself).`
4. If that folder lost its `current` link and the version that ran last is
   missing, it asks:
   - `Download exactly EasyMed <v> from GitHub (signature checked) and link it? Nothing newer or older is installed. (y/n) [y]:`
5. It writes `EasyMed.cmd` and `recover.cmd` from the version into the folder.

**`=== 3. Telegram reports to you ===`**

- `Telegram is already set up. Change it? (y/n) [n]:` This is asked only if it
  is already set.
- `Your bot token from @BotFather (empty = skip):` Optional. Empty changes
  nothing: a first install then sends no reports until setup is run again, and
  a rerun keeps the settings it has.
- `Your chat id:`

If the token or the chat id does not look right, it says
`That does not look like a bot token and chat id. Skipped: run setup again to set it.`
and saves nothing. Otherwise it sends `Chilla: setup is running.` and says
`Test message sent.` or
`Test message NOT sent: check the token and chat id, and that you pressed Start in the bot.`
The settings are saved in step 7, together with the data, even when the test
message failed. If it failed, run setup again with the right values.

**`=== 4. Firewall (other clinic PCs and the lab analyzers) ===`**

- `Open TCP 9000, 8001, 2575 for C:\EasyMed-Chilla\runtime\node.exe in Windows Firewall? Windows will ask for administrator permission. (y/n) [n]:`
  Type `y`, then accept the administrator prompt.

The rule, named `EasyMed-Chilla`, is:

```
netsh advfirewall firewall add rule name=EasyMed-Chilla dir=in action=allow protocol=TCP localport=9000,8001,2575 program="C:\EasyMed-Chilla\runtime\node.exe" enable=yes
```

- Ports: 9000 is the app, 8001 the public website, 2575 LIS (the analyzers).
- It is limited to that `node.exe` (`program=`).
- On purpose, it has no `remoteip` and no profile. It is open to all remote
  addresses on every network type. The clinic's tablets may be on Wi-Fi, on
  another subnet, or on a network Windows calls Public, and must still reach
  EasyMed.
- An old "Allow" rule for the old `node.exe` does not cover this `node.exe`.

**`=== 5. Clinic data ===`** If `data\easymed.db` is not there yet, setup lists
the old EasyMed folders it found, each with its database times. The one the
clinic works in has the newest time. Then it asks:

- `Old EasyMed folder (a number from the list, or the full path):` There is no
  default. An empty or wrong answer is not asked again: setup stops with
  `"<answer>" is not an old EasyMed folder (it needs server\index.js and data\easymed.db). Nothing was copied.`
  Run setup again.

It checks the folder, then whether the old program is newer than the release
(section 6.4). If the old EasyMed runs on port 9000, setup identifies it and
asks:

- `The old EasyMed is running: <program>. After the last questions setup stops it, copies the data and starts the new EasyMed (staff lose the connection for about a minute). Stop it then? (y/n) [n]:`
  Type `y`. `n` stops setup.

If Windows cannot tell which program has the database open, setup asks:

- `... Is this program the EasyMed of <folder>? (y/n):` Required. Compare the
  program's start time with the database's times on the screen.

If setup put `data\easymed.db` there on an earlier run, it says
`This folder already has its clinic database (put in place by setup on <time>). Nothing is copied, nothing is overwritten.`

If `data\easymed.db` is already there but setup did not put it there, it asks:

- `Keep using this database as it is? (Nothing is copied or overwritten either way.) (y/n) [n]:`

**`=== 6. Start with Windows ===`** Questions only: setup applies the answers
in step 7.

- `"<name>" in the Startup folder starts the old EasyMed (...). Move it to C:\EasyMed-Chilla\old-startup, so that only the new EasyMed starts with Windows? (y/n):`
  Required. Asked for each such entry. Type `y`: two EasyMeds would fight over
  port 9000. The lab forwarder's entry is always kept. After a `y` in section
  6.7, the question also says
  `You chose to keep Chilla's data as it is: it is the OLDER copy from <time>, kept on purpose, and whatever was entered in the old EasyMed since then is not in it.`
- `Start EasyMed automatically when this Windows user logs in? (y/n):` Required.
  Type `y`. It is not asked when the Startup entry is already there. If the
  entry starts a Chilla from another folder that has no clinic data, it asks
  instead:
  `<Startup folder>\EasyMed-Chilla.cmd starts EasyMed Chilla from <other> (no clinic data there). Start it from C:\EasyMed-Chilla instead, when this Windows user logs in? (y/n):`
- The proxy question, only if `HTTPS_PROXY` is set (section 7):
  `This setup reaches the internet through the proxy <proxy>. EasyMed needs it too (updates, Telegram). Save HTTPS_PROXY and NODE_USE_ENV_PROXY=1 for this Windows user? (y/n) [n]:`

Setup only reads the other autostart places: the registry Run keys, scheduled
tasks, and the all-users Startup folder. If one of them starts the old EasyMed,
the closing list tells you to remove it by hand.

**`=== 7. Stop the old EasyMed, copy the clinic data ===`** (When the data is
already there, the title is `7. Apply the settings`.)

1. It checks the old EasyMed again, right before it stops it: the same process,
   program file and command line, still holding the chosen database. If the
   program on port 9000 changed, it asks `... Stop it now? ...` again.
2. If another folder's database changed more recently, it asks:
   - `The database in <X> changed more recently (...) than the one in the chosen folder <old> (...): the clinic may be working in <X>. Copy <old> anyway? (y/n) [n]:`
3. It copies the old `data\` into `data.setup-tmp\`, checks the copy, and
   renames it to `data\` in one step. `update-state.json` (the install record)
   and `update.json` (Telegram) travel inside it.
4. It applies the autostart and proxy answers.

**`=== 8. Start EasyMed ===`** Setup prints:

- `If Windows asks whether node.exe may use the network: click ALLOW.`
- `Never click Cancel there: Cancel creates a rule that BLOCKS the other PCs.`

It starts `EasyMed.cmd` minimized and waits up to 3 minutes for
`http://localhost:9000`. It checks that the program answering is this
install's `node.exe`. Then it sends `Chilla: installed <v> in C:\EasyMed-Chilla.`
and prints `Done. EasyMed <v> is running.`

If something already listens on port 9000, setup does not start EasyMed:

- EasyMed Chilla from this folder: `EasyMed Chilla is already running (PID <n>).`
  This includes one running as administrator, when Restart Manager shows it
  has this install's `data\easymed.db` open.
- After setup copied the data in step 7: it stops with
  `port 9000 is in use again: ...` (section 6.4).
- On any rerun in a folder whose data setup copied (not only after a `y` in
  section 6.7), the old EasyMed:
  `The old EasyMed is running (...), so setup did not start EasyMed Chilla and did not stop the old one. Whatever staff enter in the old EasyMed is NOT in Chilla, whose data is the copy from <time>. Setup never closes it for you: close the old EasyMed yourself only once you are sure Chilla's data is the one to keep, then double-click C:\EasyMed-Chilla\EasyMed.cmd.`
- Any other program, on a rerun in a folder whose data setup copied: setup
  cannot rule out that it is the old EasyMed with staff working in it, so it
  never tells you to close it:
  `Port 9000 is used by <program>, so setup did not start EasyMed Chilla. It may be the old EasyMed (or a copy of it), with staff working in it: whatever is entered there is NOT in Chilla, whose data is the copy from <time>. Setup never closes it for you: close it yourself only once you are sure Chilla's data is the one to keep, then double-click C:\EasyMed-Chilla\EasyMed.cmd.`
- Any other program otherwise:
  `Port 9000 is used by <program>: setup did not start EasyMed. Close that program, then double-click C:\EasyMed-Chilla\EasyMed.cmd.`

At the end, anything you still have to do appears under
`IMPORTANT - still to do by hand:`. Do every item.

Running setup again on the same folder is safe (not after going back to the
old EasyMed: see section 6.7, "Set up again after going back"). It keeps the
installed version and the data, and can add what was skipped: Telegram, the
firewall rule, autostart.

### 6.4 When setup refuses

A refusal from the steps starts with `STOPPED:`. Every refusal ends with
`Setup did not finish.`, and most say `Nothing was changed.`

| What it says (start) | Means / do |
|---|---|
| `The install folder may use only Latin letters (A-Z), digits, spaces and . _ - ( ) in its name.` (or `"..." cannot be the install folder: ...`) | `EasyMed.cmd` breaks on `& ^ % !`, and other letters break the Startup file. Use e.g. `C:\EasyMed-Chilla`. |
| `"<folder>" exists and was not made by setup ...` / `... (it has no .chilla-root): choose a new or empty folder.` | Choose a new or empty folder. If it really is this PC's Chilla install and only the mark is gone, see section 10. |
| `... is an EasyMed program folder or inside one ...` / `the install folder ... and the old EasyMed folder ... overlap (one is inside the other).` | Never install into or next to the old program. Give a new folder such as `C:\EasyMed-Chilla`. |
| `EasyMed Chilla is already installed in <X>, with clinic data ...` / `EasyMed Chilla from <X> is running on this PC ...` / `this Windows user already starts EasyMed Chilla from <X> ...` | One Chilla per PC. To set that one up again, run setup and give `<X>` as the install folder. |
| `Setup changed nothing. To set up again from the old EasyMed's current data, follow docs/RELEASING.md section 'Set up again after going back'.` | You answered `n` to `Keep Chilla's data as it is ...?`. Section 6.7. |
| `the clinic database setup put into <root>\data on <time> is gone (data\easymed.db is missing). Everything done in EasyMed Chilla since then is only in that database and its copies. <advice> Do not copy the old EasyMed's data again. Nothing was changed.` | `<advice>` depends on the update state (the three rows below). Never copy the old EasyMed's data over it. |
| ... with `A switch is pending: double-click recover.cmd first (it puts the copy from before the update back), then check the data. See docs/RELEASING.md section 9.` | An unconfirmed update had started. Run `recover.cmd`: it puts the copy from before that update back. Then check the data (section 9). |
| ... with `A switch is pending, but its new version never started, so recover.cmd puts no copy back: double-click recover.cmd first (it clears the switch), then put a copy back from data\backups by hand: docs/RELEASING.md section 9.` | Run `recover.cmd` first to clear the switch (section 9, rule 2), then put a copy back by hand (section 9). |
| ... with `Put a copy back from data\backups by hand: docs/RELEASING.md section 9. Do not run recover.cmd for this.` | No switch is pending, so `recover.cmd` would only go back a version. Put a copy back by hand (section 9). |
| The second or third, ending `There is no copy in data\backups: call the developer.` | `data\backups` holds no `before-*` copy. Call the developer. |
| `<root>\data\easymed.db is empty (0 bytes). Setup never copies over a database file: look at data\backups and restore by hand (docs/RELEASING.md). Nothing was copied.` | Section 9. |
| `port 9000 is used by <name> (PID <n>), not by EasyMed. Close it, then run setup again.` | Another program has the app's port. |
| `setup cannot see what node.exe (PID <n>) runs (it may belong to another Windows user, or run as administrator). Close the old EasyMed by hand: ...` | Close its window, or end `node.exe` in Task Manager (Details tab). Run setup again. |
| `node.exe (PID <n>) runs <path>, outside the chosen old folder <old>: ...` / `node.exe (PID <n>) does not run server\index.js ...` / `node.exe (PID <n>) is EasyMed Chilla from <X>, not the old EasyMed. Setup never stops it.` | The program on port 9000 is not the chosen old EasyMed. Check the folder you chose. |
| `the EasyMed on port 9000 does not use the database in <old>: it is <program> ...` | The EasyMed that is running works in another folder. Choose the folder that EasyMed works in, or close it by hand. Then run setup again. |
| `the database in <old> is open in <program> too, not only in the old EasyMed. ...` (also `... is still open in ...` just before the copy) | Close that program, or end it in Task Manager (Details tab). Run setup again. An antivirus scan can show up here for a moment: setup looks again for about 10 s first. |
| `setup runs as the Windows user <A>, but <B> is logged in on this PC. ...` | Close the window and double-click `setup.cmd` as `<B>`, without "Run as administrator" under another account. Setup sets up the Startup folder, permissions and proxy for the user it runs as. |
| `the old EasyMed is newer than EasyMed Chilla <v>: its database has N change(s) that <v> does not know (...). Publish a Chilla release that has these migrations. Setup stopped before copying, so <root> holds no clinic data yet: delete the folder <root>, then run setup again. Do not start <root>\EasyMed.cmd: with no data it would create a new, empty database.` | Port the migrations into Chilla and release. Then delete the install folder and run setup again. This is the only refusal after which deleting the install folder is right. |
| `cannot reach https://api.github.com ...` (or Telegram) | No internet, or a proxy (section 7). |
| `setup cannot list the programs running on this PC (Windows PowerShell did not answer). ...` | PowerShell is blocked, by policy or antivirus. See section 10. |
| `<root>\data already exists without easymed.db ...` | Move that `data\` away by hand (section 6.9), then run setup again. |
| `the program on port 9000 changed just before setup stopped it (now: ...). Nothing was stopped and nothing was copied: run setup again.` | Step 7 checks the old EasyMed again just before it stops it. Run setup again. |
| `the old EasyMed (PID <n>) did not stop. Close its window by hand, then run setup again. Nothing was copied.` | As it says. |
| `the old EasyMed stopped, but <program> took port 9000 at once ...` | Something restarts the old EasyMed (a watchdog or a scheduled task). Remove it, then run setup again. |
| `port 9000 is in use again: <program>. Setup stopped the old EasyMed and copied its data; if this is the old EasyMed started again, the copy in <root>\data is outdated from now on: ...` | Step 8. The data is in place. Close that program (and whatever starts it), then double-click `EasyMed.cmd`. If it was the old EasyMed and staff worked in it, that work is not in Chilla. |
| `EasyMed did not answer within 3 minutes. Look at the EasyMed window and data\update.log.` | Read the EasyMed window (section 8). |

If setup stopped after it had stopped the old EasyMed but before the data was
in place, it adds:
`Setup stopped the old EasyMed: start it again the old way (start-easymed.bat) until setup is run again.`

**Never start `C:\EasyMed-Chilla\EasyMed.cmd` before setup has copied the
data.** With no install history, EasyMed makes a new, empty database with a
first-run admin. The window then says
`WARNING: no database in <data folder> - a NEW EMPTY database was created.` and
`FIRST RUN - admin account created:`. The next setup run finds a database it
did not put there (section 6.9, "A leftover `data\`").

### 6.5 Checks after setup

1. Log in at `http://localhost:9000`. Patients, the queue and today's visits
   are there.
2. From another clinic PC, open `http://<server address>:9000`. Also open the
   website on `:8001` if the clinic uses it.
3. An analyzer result arrives (LIS, port 2575).
4. Telegram said `Chilla: installed <v> in C:\EasyMed-Chilla.`
5. `status` (section 5) shows `current` and `state.installed`.
6. Remove any desktop shortcut to the old `start-easymed.bat`.
7. **The company details for the patient contract**, before anyone prints a
   contract. The code holds none of them: they live in the clinic database,
   and an admin enters them once. Log in as an admin and open Settings
   (Настройки) → Компания, section «Реквизиты для договора»:
   - Юридическое название, ИНН, Расчётный счёт (Р/с), Банк, Код банка (МФО);
   - the director twice: as signed (Директор — подпись, e.g. «Иванова А.А.»),
     and as it follows «в лице директора» (e.g. «Ивановой А.А.»).

   The contract takes the address and the phone from the fields above that
   section (the letterhead): check them too. Save. Until a field is filled
   in, the contract prints a blank line in its place, for handwriting. Print
   one contract as a check. Never put the real details in the repo, an issue
   or `RELEASE_NOTES.md`.
8. If you can, restart the PC once. EasyMed must start by itself after the
   login.

### 6.6 Back to the old EasyMed if setup goes wrong

**What setup never changes:** the old EasyMed folder (it only reads it and
copies `data\`), the registry Run keys, the scheduled tasks, and the all-users
Startup folder.

**What it may have changed:**

- it stopped the old EasyMed;
- it moved the old Startup entry to `C:\EasyMed-Chilla\old-startup\`;
- it added `EasyMed-Chilla.cmd` to this user's Startup folder. If one was
  there that started a Chilla from another folder (one without clinic data),
  setup asked, then replaced it;
- it added the firewall rule `EasyMed-Chilla`;
- it saved `HTTPS_PROXY` / `NODE_USE_ENV_PROXY` for this user;
- it created everything in `C:\EasyMed-Chilla`.

To go back:

1. Close the EasyMed Chilla window. Its title is "EasyMed Chilla"; it may be
   minimized.
2. Delete
   `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EasyMed-Chilla.cmd`.
3. If setup moved the old Startup entry, move it back from
   `C:\EasyMed-Chilla\old-startup\` into the Startup folder. If a file of that
   name was already in `old-startup\`, setup named the moved one `<name>.2`
   (`.3`, and so on): give it its original name back.
4. Start the old EasyMed the old way (`start-easymed.bat`).

Anything staff entered in EasyMed Chilla since the copy is only in
`C:\EasyMed-Chilla\data`, not in the old folder. Keep that folder.

The firewall rule can stay. It only opens ports for Chilla's own `node.exe`.
Setup saved the proxy variables only because this PC reaches the internet
through that proxy, so they can stay. To remove them, see section 7.

To try Chilla again later, see section 6.7.

### 6.7 Set up again after going back

This is for a clinic that went back to the old EasyMed (section 6.6) after
setup had copied the data. Setup run again on `C:\EasyMed-Chilla` notices it
(section 6.3, step 1) and asks
`Keep Chilla's data as it is and leave those newer changes out? (y/n):`.

**The question can come up although nobody went back.** Two cases:

- Someone only opened the old EasyMed, for example to look something up. That
  changes its database's file times.
- A program on port 9000 that setup cannot identify. It may be the old EasyMed,
  so setup asks. (EasyMed Chilla itself, even run as administrator, is
  recognised by the database it has open, when Windows Restart Manager can
  answer. Then setup asks nothing.)

Under the `!` banner, setup prints a hint:
`If nobody entered anything in the old EasyMed since <time> (it was only opened, or the program on port 9000 is EasyMed Chilla itself), answer y: nothing is lost. Answer n only if new work exists in the old EasyMed and none, or less, in Chilla. Either way setup deletes nothing.`

So: if nothing new was entered in the old EasyMed, answer `y`, and nothing is
lost. Answer `n` only if new work exists in the old EasyMed and none, or less,
in Chilla.

**Neither database may be complete.** New work may exist in both places:

- in Chilla (`C:\EasyMed-Chilla\data`): what staff entered between the copy and
  going back;
- in the old EasyMed: what staff entered since going back.

Find out from the staff what was entered where, then answer.

**`y`: keep Chilla's data.** What was entered in the old EasyMed since the copy
stays out of Chilla: re-enter it by hand.

- Keep the old EasyMed folder untouched until that work is re-entered. Its
  database is the only copy of it.
- Every hour the old EasyMed keeps running adds work to re-enter. Move staff to
  Chilla soon.
- Setup records the answer. It asks again if the old database changes again,
  or while the old EasyMed runs.
- If the old EasyMed runs now, step 8 neither starts Chilla nor stops the old
  one (section 6.3, step 8). Close the old EasyMed yourself once you are sure,
  then double-click `C:\EasyMed-Chilla\EasyMed.cmd`.
- The autostart answers of step 6 (moving the old Startup entry, adding
  Chilla's) take effect at the next login.

**`n`: start over from the old EasyMed's current data.** Setup stops with
`Setup changed nothing. To set up again from the old EasyMed's current data, follow docs/RELEASING.md section 'Set up again after going back'.`

A fresh setup copies only the old EasyMed's data. That is safe only if nobody
entered anything in Chilla between the copy and going back. If they did, that
work exists only in the Chilla folder you move aside below. Then the two
databases must be merged by hand. Work on copies only (section 9, rules 3 and
4), or call the developer.

To start over:

1. Close the EasyMed Chilla window and any `recover.cmd` window. The old
   EasyMed may keep running: setup asks before it stops it.
2. Delete
   `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EasyMed-Chilla.cmd`
   if it is still there. Until setup has copied the data again, nothing may
   start `C:\EasyMed-Chilla\EasyMed.cmd` at login. Setup asks about autostart
   again in step 6.
3. Make the folder `C:\chilla-failed`. Move the whole `C:\EasyMed-Chilla`
   folder into it as it is, e.g. as `C:\chilla-failed\EasyMed-Chilla-<date>`.
   Move it, do not copy it.
   - It must go one level deeper like this. Setup looks for another Chilla in
     `C:\EasyMed-Chilla` and directly in the folders on the Desktop,
     `OneDrive\Desktop`, `C:\`, `C:\Program Files` and `D:\`.
   - Moved to e.g. `C:\EasyMed-Chilla-old`, it would be found, and setup would
     stop with `EasyMed Chilla is already installed in C:\EasyMed-Chilla-old, with clinic data ...`.
4. **Never delete the moved folder or its data.** It holds everything entered
   in Chilla since the copy, and patient data. Keep it on this PC.
5. Never start `EasyMed.cmd` or `recover.cmd` in the moved folder.
6. Run setup (section 6.2) with the default folder `C:\EasyMed-Chilla`. It is a
   fresh install: step 3 asks for the bot token and chat id again (they stayed
   in the moved folder), and step 5 asks for the old EasyMed folder. If the
   first setup added the firewall rule, step 4 says
   `Firewall rule already there.`: the path of `node.exe` is the same.
   Otherwise it asks again.
7. Until setup says `Done.`, do not start `C:\EasyMed-Chilla\EasyMed.cmd`
   (section 6.4).

**Do not delete `C:\EasyMed-Chilla` to start over.** Delete it only when setup
itself says it holds no clinic data yet. That is the stop
`the old EasyMed is newer than EasyMed Chilla <v>: ...` (section 6.4), and only
that one.

### 6.8 Autostart needs a login

The Startup entry runs when this Windows user logs in, not when Windows starts.
A PC that stays at the login screen does not start EasyMed. For an unattended
server PC, set up automatic sign-in for that account.

### 6.9 setup.log, data.setup-tmp, and a leftover data\

- **`setup.log`** is in the install folder, next to `data\`, not inside it. It
  records setup's steps. Telegram failures appear as a reason only, never the
  token.
- **`data.setup-tmp\`** exists only while step 7 copies the data. If the copy
  fails, setup removes it. If setup was killed during the copy (window closed,
  power cut), it can be left behind. The next setup run deletes it before it
  copies again. It holds only copies of the old data, including patient data.
  It is never used, so delete it once `data\` is in place and checked.
- **A leftover `data\`.** Setup copies into a new `data\` only. It stops when
  `data\` holds no `easymed.db`, or only side files (`easymed.db-wal` and so
  on). It also stops when you answer `n` to `Keep using this database as it
  is?`. To move it away by hand:
  1. Close the EasyMed Chilla window. Make sure no `EasyMed.cmd` or
     `recover.cmd` window is open.
  2. Move `C:\EasyMed-Chilla\data` out of the install folder, e.g. to
     `C:\chilla-data-moved-<date>`. Keep it on this PC: it may hold patient
     data.
  3. Run setup again.
  4. Delete the moved folder only once you know what it held.

## 7. Proxy

Node.js does not use the Windows proxy settings or a PAC file. If the clinic
reaches the internet only through a proxy, EasyMed needs `HTTPS_PROXY`, and also
`NODE_USE_ENV_PROXY=1` (that is what makes Node use it).

**During setup:**

1. Open cmd and type `set HTTPS_PROXY=http://<proxy address>:<port>`.
2. In the same window, start `setup.cmd`: drag it into the window and press
   Enter. `setup.cmd` then sets `NODE_USE_ENV_PROXY=1` for itself. Step 1
   prints `Internet through the proxy http://<host>:<port> (HTTPS_PROXY).`
3. Step 6 asks whether to save both variables for this Windows user. They go
   into the user environment (`HKCU\Environment`). EasyMed started by setup
   already uses the proxy. After that, programs started after the next login
   use it.

**Later (change or add):** in cmd, then log off and on again:

```
setx HTTPS_PROXY http://<proxy address>:<port>
setx NODE_USE_ENV_PROXY 1
```

To remove them, delete both in Windows' "Edit environment variables for your
account", then log off and on.

**Credentials.** A proxy URL with `user:password@` is stored in plain text in
`HKCU\Environment`, readable by every program of that user. Setup warns about
this when it asks, and never shows the password on screen. If the proxy can
allow the clinic PC without a password, prefer that. Never put such a URL in the
repo or the release notes.

A proxy or antivirus that inspects HTTPS works only if its root certificate is
in the Windows certificate store: EasyMed starts Node with `--use-system-ca`.
Otherwise the result is the `tls` message.

## 8. Troubleshooting

### No Telegram message after a release

1. Check CI: `gh run list -R sadyko/chilla-uyi --workflow release.yml`.
   - A failed run published nothing.
     `gh run view <run id> -R sadyko/chilla-uyi --log-failed` names the step:
     `Test`, "Build and sign" (`build-bundle: <reason>`) or "Smoke-test the
     built bundle" (`smoke: FAILED: <why>`).
   - A run waiting for review needs your approval. Its `test` job has passed.
2. Check that the release is "Latest" (section 1.2). The clinic never sees any
   other release.
3. Allow time. A PC that stays on downloads within about 15 minutes and switches
   the next morning, 07:30–08:00. A PC that was off needs to be running first.
4. Run `status` and read `data\update.log` at the clinic:
   - `cannot check GitHub: network`: no internet there (this sends no message).
   - `GitHub rate limit`: it waits by itself. A single one sends no message
     either. After 4 hours of them in a row you get
     `Chilla: GitHub has refused update checks for <N> hours (rate limit): ...`,
     once a day (section 1.4).
   - `could not prepare <v>: bad_signature`: signed by neither key this
     version trusts. After a key change, see section 4.5.
   - `telegram: no-config (no data\update.json)`, `telegram: http 401` or
     `telegram: network`: the reports themselves fail. Run setup again to set
     Telegram.
   - The version is in `bad`: it failed there earlier and is never installed
     again. Release a higher number.
5. If the switch was confirmed but HTTP could not listen (exit 3), no "updated"
   message is ever sent for it (section 10).
6. If it hangs, see the last part of this section.

### The launcher window

`EasyMed.cmd` runs in a window titled "EasyMed Chilla".

Exit codes (`server/updater/exit-codes.js`):

| Code | From | Meaning |
|---|---|---|
| 3 | the server | Port 9000 is busy or blocked. An ordinary restart, never a rollback. |
| 4 | the updater or the server | Another EasyMed holds the single-instance lock (TCP 47219 on 127.0.0.1), or that port accepts but does not answer. |
| 5 | the server | Not confirmed: it stopped before it served anyone. |
| 6 | the updater or the server | The database is missing, empty or damaged. |
| 7 | the updater, or `EasyMed.cmd` itself | No usable version can be linked as `current`. From `EasyMed.cmd` itself: no installed version's update tool runs (below). |
| 8 | `recover.cmd` only | It did not go back (it must wait, or it failed). |
| 75 | the server, or the updater's `crashed` | From the server: it stopped for an update (07:30–08:00). From `crashed`: a confirmed version keeps crashing, and a newer version was just prepared (section 1.3). Either way the launcher switches at once. |
| any other, e.g. 1 | `node.exe` running the update tool | The tool could not run: a file of that version is missing or damaged (1 is `ERR_MODULE_NOT_FOUND`), or it crashed. The launcher runs the same command with another version's tool ("The update tool itself fails", below). |

What the window can show:

- **Ordinary stop:** `EasyMed stopped (code <n>). Starting again in 10 seconds...`
  It starts again by itself. Exit 3 (port 9000 busy) also lands here, and never
  rolls anything back.
- **A version that keeps crashing looks for a fix:** at the third stop within
  60 minutes (section 1.3), the window shows
  `[updater] crashed: 1.3.0 keeps crashing - looking for a fixed release on GitHub (at most 600 s)`.
  This look can take up to 10 minutes, and a bundle that was checked in time
  may finish unpacking a little later. It is not a hang. If it prepared a
  newer version, the window shows
  `EasyMed stopped (code <n>) and keeps stopping. A newer version was downloaded and checked: switching to it now...`
  and the launcher switches at once, as at any start. Otherwise it is the
  ordinary stop line above. See "A confirmed version that keeps crashing"
  below.
- **Exit 5, not confirmed:** it looks like an ordinary stop:
  `EasyMed stopped (code 5). Starting again in 10 seconds...`. The server
  stopped before it served anyone: SQLite could not be loaded,
  `update-state.json` could not be read or written, or a pending switch could
  not be confirmed. With a switch pending, the launcher rolls it back first
  (section 1.4). With nothing pending, it repeats every 10 seconds until the
  cause is gone, and from the third stop within 60 minutes it also looks for
  a fix (section 1.3). In `data\update.log`, look for a `not starting` or
  `not serving` line: it names the reason.
- **Exit 4, already running:** `EasyMed is already running. Close this window.`
  (English as written.) Another EasyMed holds the single-instance lock, or its
  port does not answer (section 1.4). Nothing is rolled back. A window opened by
  double-click closes after 10 seconds, or at a key. Started from the Startup
  file or by setup, the window may stay open at a prompt instead (that is how
  Windows' `start` runs a batch file): close it.
- **Exit 6, data missing or damaged:** in Russian:
  `База данных недоступна или повреждена — программа не запущена. Копии сохранены в data\backups. Сообщите владельцу.`
  ("The database is unavailable or damaged — the program was not started.
  Copies are kept in data\backups. Tell the owner.") It waits for a key and
  does not loop. You get an URGENT message. See section 9.
- **Exit 7, install broken:** the updater first prints one of:
  - `The folder of EasyMed version 1.2.0 is missing or incomplete. Run setup again: it can fetch exactly version 1.2.0.`
  - `No EasyMed version on this PC can be started safely. Call the developer.`

  Then the launcher prints:
  `The installed version is missing: run setup again (it can fetch the missing version), or call the developer. EasyMed is not started.`
  - In the first case, run the kit's `setup.cmd` with the same install folder.
    Step 2 offers to download exactly that version and link it. It never
    installs a newer or older one onto this database.
  - In the second case, read `status` and `data\update.log`.
- **The update tool of this version fails:**
  `The update tool of this version failed (code 1). Trying the one of version 1.2.0 instead...`,
  then `The update tool of version 1.2.0 did it (code 0).` and the usual lines.
  If no other tool can run either:
  `No other installed version's update tool could run either.` See "The
  update tool itself fails" below.
- **No update tool runs at all**, after the third stop in a row: in Russian
  `Программа обновления EasyMed не запускается ни в одной установленной версии — EasyMed остановлен. Ошибка показана выше. Сообщите владельцу.`,
  then in English
  `The EasyMed update tool fails in every installed version (code 1), so EasyMed is stopped. The error is shown above. Call the developer.`
  It waits for a key and does not loop (exit 7).
- **`runtime\node.exe is missing. Run setup again.`**

**A rollback that must wait is not a hang.** The start step has no timer. When
a rollback must wait (for example, another program holds the database), the
window shows
`[updater] boot: the rollback of 1.3.0 must wait (db_in_use); trying again in 60 s (1 of 5)`,
then `(2 of 5)` and so on, a minute apart. After the fifth wait (about 5
minutes) the launcher gives up for now and starts the current version as it is
(section 1.4).

### recover.cmd

It shows:

```
This switches EasyMed back to the previous version.
The clinic database is kept as it is.

Close the EasyMed window first, then press any key.
```

Then it does one of two things:

- **A switch is not confirmed yet:** it undoes that switch. It puts the
  pre-switch database copy back only if the new version had opened the
  database; otherwise only `current` moves back. The new version is marked bad.
- **Otherwise:** it points `current` at the newest older version on disk that
  is not bad. The database is kept as it is. The version it left is marked bad.

The version it left is never installed again. A newer release will be.
Telegram: section 1.4, "From `recover.cmd`".

What it prints, its exit code, and what to do (versions are examples):

| Result | It prints | Exit | Do |
|---|---|---|---|
| Undid an unconfirmed update | `EasyMed now runs 1.2.0: the unfinished update to 1.3.0 was undone.` | 0 | Start EasyMed. |
| Undid it, but the copy could not be put back | The same line, then `The copy of the database from before the update could NOT be put back: check the data before staff work (docs/RELEASING.md section 9).` | 0 | The database is as 1.3.0 left it (the copy was missing, unreadable, or failed 3 times). It still says "Start EasyMed again". Check the data (section 9) before staff work in it. |
| Went back one version | `EasyMed now runs 1.2.0 (was 1.3.0).` | 0 | Start EasyMed. |
| `current` was missing and is linked again | `The program folder link was repaired: EasyMed runs 1.2.0.` | 0 | It did not go back. Run `recover.cmd` again if you still want that. |
| Nothing older | `There is no older version on this PC to go back to.` | 0 | Nothing changed. |
| EasyMed still runs | `EasyMed (or its updater) is still running, so nothing was changed.` (or `The updater lost its lock midway, so nothing was changed.`), then `EasyMed is still running. Close its window, then run recover.cmd again.` | 4 | Close every EasyMed window, then run `recover.cmd` again. |
| Database damaged | The Russian database text (as exit 6 above), then `Nothing was changed.` | 6 | Section 9. Do not start EasyMed. "Nothing was changed" means the database and the link: byte-for-byte copies of the damaged file may still have been written to `data\backups`. The URGENT message names them (or says they could not be made). |
| Nothing can be linked | `The folder of EasyMed version 1.2.0 is missing or incomplete. Run setup again: it can fetch exactly version 1.2.0.` or `No EasyMed version on this PC can be started safely. Call the developer.` | 7 | As exit 7 above. |
| The rollback must wait | `The unfinished update to 1.3.0 cannot be undone right now (<why>). Nothing was changed. Close every EasyMed window and any program that has data\easymed.db open, then run recover.cmd again.` With too little disk space it adds `Free some disk space first.` | 8 | Do that, then run `recover.cmd` again. **Do not start EasyMed meanwhile:** its start would try the rollback 6 times, then start 1.3.0 as it is, and 1.3.0 would keep what it changed. |
| The link was not moved back | `The unfinished update to 1.3.0 is not fully undone: the program link could not be moved back to 1.2.0. Close every EasyMed window, then run recover.cmd again: it finishes this step.` | 8 | As it says. |
| The rollback cannot happen | `The unfinished update to 1.3.0 cannot be undone (the version before it, 1.2.0, is no longer on this PC). Nothing was changed. Call the developer.` | 8 | Call the developer. |
| Going back failed | `Going back failed (data\update-state.json cannot be written); nothing was changed.` or `(the program link cannot be moved)` | 8 | Usually antivirus or permissions. Read `data\update.log`. |
| The lock cannot be taken | `recover.cmd cannot take the updater's lock (<code>), so nothing was changed. See data\update.log.` | 8 | Another program holds port 47219 (section 1.4). |
| The state cannot be read | `update-state.json cannot be read, so nothing was changed. Call the developer.` | 8 | Call the developer. |
| Anything else | `recover.cmd could not finish: <result>. See data\update.log.` | 8 | Read `data\update.log`. |
| No version folder at all | `No installed EasyMed version was found in versions\. Run setup again.` | 7 | Run setup again. |
| The update tool of `current` cannot run | `The update tool of this version failed (code 1). Trying the one of version 1.2.0 instead...`, then the line of this table that the other tool printed | that tool's code | As that line says. A file of the version you left may be missing or damaged ("The update tool itself fails", below). |
| `node.exe` crashed or is missing, and no other version's tool could run either | `No other installed version's update tool could run either.` (if one was tried), then `recover.cmd did not finish (code <n>). See data\update.log.` | `<n>` (9009: `runtime\node.exe` is missing; 3: the whole `runtime\` folder is missing) | Read `data\update.log`. If `runtime\node.exe` is missing, run setup again. Otherwise see "The update tool itself fails" below. |

`<why>` is one of: `another program has data\easymed.db open`,
`there is not enough free disk space`, `the SQLite module cannot be loaded`,
`the copy from before the update could not be put back`,
`data\update-state.json cannot be written`.

After exit 0 it ends with
`Start EasyMed again: double-click EasyMed.cmd, or restart the PC.` After any
other code it does not say that: it waits for a key and leaves EasyMed
stopped.

### The update tool itself fails

Each version carries its own update tool, `server\update-cli.js`. If a file of
that version is missing or damaged, `node.exe` cannot load the tool and ends
with a code the tool never uses (1 for `ERR_MODULE_NOT_FOUND`). `EasyMed.cmd`
and `recover.cmd` then run the same command (`boot`, `crashed <code>` or
`recover`) with the tool of another installed version:

- They try only plain `X.Y.Z` folders in `versions\` that hold `.staged-ok`
  and `server\update-cli.js`, never the version whose tool just failed.
- First the version the pending switch came from (`pending.from` in
  `data\update-state.json`): it ran here before, and made that switch. Then the
  others, newest first. The first tool that ends with one of its own codes
  has done the work.

That tool works from `data\update-state.json`, as the broken one would have.
It undoes an unconfirmed switch to the broken version and marks that version
bad after the usual tries (3 when it never started, section 1.4), or lets a
confirmed version run. It writes
`<command>: run by the launcher in place of the update tool of EasyMed 1.3.0, which exited 1`
to `data\update.log`, and tells you once a day (section 1.4).

If no other tool can run either (`No other installed version's update tool could run either.`):

- after `boot`, `EasyMed.cmd` starts the server anyway: the server has its own
  start checks;
- after `crashed`, it starts again in 10 seconds. After the third such stop in
  a row it shows the "No update tool runs at all" text (above), waits for a
  key and exits 7;
- `recover.cmd` ends with `recover.cmd did not finish (code <n>). See data\update.log.`

Read the error above those lines and `data\update.log`, and call the
developer.

**By hand, as a last resort.** When even this cannot help, for example when no
folder qualifies (its `.staged-ok` is gone) or a launcher file is damaged, run
another version's tool by its own path. Close every EasyMed and `recover.cmd`
window first. In cmd:

```
cd /d C:\EasyMed-Chilla
set "EASYMED_ROOT=C:\EasyMed-Chilla\"
set "EASYMED_DATA_DIR=C:\EasyMed-Chilla\data"
runtime\node.exe --use-system-ca versions\1.2.0\server\update-cli.js status
runtime\node.exe --use-system-ca versions\1.2.0\server\update-cli.js recover
```

- `EASYMED_ROOT` is the install folder. With or without the trailing
  backslash is the same: the updater resolves the path, and the launchers set
  it with one. Never put quotes inside the value: `set "EASYMED_ROOT=..."`, not
  `set EASYMED_ROOT="..."`.
- `EASYMED_DATA_DIR` is what the launchers set too. The update tool itself
  takes the data folder from `EASYMED_ROOT`.
- Use the tool of the version `status` shows as `pending.from`. With no switch
  pending, use the newest other version in `versions` that is not in `bad`.
  `status` changes nothing; if one tool cannot print it, try another.
- `recover` prints its result as in the recover.cmd table above, and ends with
  the same code. After code 0, double-click `EasyMed.cmd`.

### A version that hangs at start

The launcher waits on the server with no time limit. A version that hangs
(never listens, never exits) is not detected automatically. You get no message.
Signs: no "updated" message, the window never prints `EasyMed Light is running.`,
and nobody can open EasyMed.

At the clinic:

1. Close the EasyMed window.
2. Double-click `recover.cmd`. It undoes the unconfirmed switch (restoring the
   copy if the version had opened the database) and marks the version bad.
3. Only if it ends with `Start EasyMed again`, double-click `EasyMed.cmd`.
   Otherwise follow the recover.cmd table above.
   - If it said `There is no older version on this PC to go back to.`, do not
     start EasyMed again: the same hanging version would start. Call the
     developer, and release a fix.
4. Fix it and release a higher version.

Restarting `EasyMed.cmd` without `recover.cmd` is not enough:

- If the version had opened the database, the restart rolls back and restores,
  but tries that version once more.
- If it hung earlier, the restart simply starts it again.

The health check runs once per confirmed update: right after the confirming
start begins listening, 3 tries, 2 seconds apart. A version that passed it and
stops answering later sends nothing. It is never rolled back automatically.
`recover.cmd` goes back one version, keeping the database.

**The look for a fix is not a hang.** After the third crash within 60 minutes,
the window shows
`[updater] crashed: 1.3.0 keeps crashing - looking for a fixed release on GitHub (at most 600 s)`
and can wait up to 10 minutes, a little longer while a bundle that was checked
in time is unpacked. Let it finish (next part).

### A confirmed version that keeps crashing

A version that confirmed is never rolled back by itself. If it then stops at
every start, the launcher restarts it every 10 seconds. At the third stop
within 60 minutes, the crash step looks on GitHub for a newer release (section
1.3). The window and `data\update.log` show:

```
[updater] server stopped with code 1; no update is pending - an ordinary restart (1.3.0: 3 stops within 60 minutes)
[updater] crashed: 1.3.0 keeps crashing - looking for a fixed release on GitHub (at most 600 s)
```

Then one of:

- `crashed: found 1.3.1 and staged it - starting it now`, then the window's
  `... switching to it now...`. The launcher switches to 1.3.1 at once, with
  the database copy. If 1.3.1 does not finish starting either, it is rolled
  back to 1.3.0 like any update (section 1.4).
- `crashed: no fixed release yet: the latest on GitHub is 1.3.0`
- `crashed: the latest release, 1.3.1, failed here before - not tried again`
- `crashed: cannot look for a fixed release: <reason>` or
  `crashed: could not prepare 1.3.1: <reason>`
- `crashed: the look for a fixed release did not finish within 600 s - stopped, nothing kept`:
  the limit cut off a request to GitHub. A bundle that was downloaded and
  checked in time and then fails (e.g. `flush_failed`) gives the
  `could not prepare` line above, with that reason.

At later stops within that hour it only writes
`crashed: looked for a fixed release at <time>; the next look is after <time>`.
Before GitHub's rate limit lifts:
`crashed: not looking for a fixed release before <time> (GitHub rate limit)`.
No look at all:
`crashed: no release key - updates are off, so no fixed release is looked for`,
or `crashed: 1.3.1 is staged already - not asking GitHub; the next boot switches to it`.
In `data\update.log` each line starts with its time, without `[updater]`.
Telegram: section 1.4.

What to do:

1. Publish a fix with a higher version (section 1). Nobody needs to be at the
   clinic: while the version keeps crashing, the next look, within the hour,
   fetches it.
2. Run `recover.cmd` at the clinic ("recover.cmd" above: it goes back one
   version, keeps the database, and marks the version it left bad) when:
   - no fix can be published soon;
   - the look cannot get one: updates are off, there is no internet, or the
     reason in the message;
   - the fix does not start either.
3. If the cause is the PC or the clinic's data, not the version, a newer or
   an older version may crash the same way. Read the error above those lines
   in the window and `data\update.log`, and call the developer.

## 9. Manual restore from `data\backups`

The database messages of the launcher and the server point here, and so does
setup's `the clinic database setup put into ... is gone`. That stop says
whether to run `recover.cmd` first (section 6.4); it matches rule 2 below.

What is in `data\backups`:

| File | What it is | Removed automatically? |
|---|---|---|
| `before-<v>-<yyyymmdd-hhmm>.db` | A copy of the database made just before switching to `<v>`. | The three newest are kept (plus the one a pending switch needs). Older ones go after a confirmed, health-checked update (section 5). |
| `before-<v>-<stamp>.db.unused` | A pre-switch copy renamed so that no rollback restores it: `<v>` never ran. | The three newest are kept. |
| `rolled-back-<v>-<stamp>.db` | The database as `<v>` left it, saved by a rollback before the copy was put back. Treat it as possibly holding staff work. A rollback tried again after the database changed keeps one per try (a later time in the name, or `-2`, `-3` ...) and the message names them all: the first is the one with what `<v>` wrote. | **Never.** |
| `rolled-back-<v>-<stamp>.db-wal` / `.db-journal` | With a damaged live database: byte-for-byte copies of `easymed.db` and its side files, under the `.db` name. | **Never.** |
| `rolled-back-<v>-<stamp>.wal-orphan` / `.journal-orphan` | Byte copies of a `-wal` / `-journal` that had no main file beside it. | **Never.** |
| `rollback.lock` | The rollback's own lock. Leave it. | |

At every start, the launcher adds up the `rolled-back-*` files. If they pass
2 GB, or 10 % of the free disk space, you get one message a day:
`Chilla: the database copies kept after rollbacks (...) use X MB ...`. Copy what
you need elsewhere, then delete them by hand.

**The `before-*.db` copies are not regular backups.** They are made only at a
switch to a new version. EasyMed makes no scheduled backups.
Putting one back loses everything entered since that switch. So first try to
save the live database:

1. Close EasyMed. Move the live `easymed.db` and its side files (`-wal`,
   `-shm`, `-journal`, whichever are there) together into a working folder
   (rule 3 below).
2. Work on copies of them, never on the moved files themselves. For example,
   with the `sqlite3` command-line tool, if you have it:
   `sqlite3 <copy of easymed.db> ".recover" > recovered.sql`.
3. Put a `before-*` copy back only when that fails. If unsure, call the
   developer.

### Rules (always)

1. **Close EasyMed first.** No window of `EasyMed.cmd` or `recover.cmd` may be
   open.
2. **Clear a pending switch before you repair anything by hand.** Run `status`.
   If `pending` is not `null`, run `recover.cmd` and check `status` again.
   Otherwise the next start finishes the pending rollback and puts the
   pre-switch copy back over your repair.

   If `recover.cmd` stops with the database message again, the live file is
   damaged and the pending switch stays. Once the live file is readable again,
   the next start finishes the rollback: it saves that file as `rolled-back-…`
   and puts the `before-…` copy back. That copy is what the rollback is for. The
   new version never served anyone, so it holds the clinic's work up to the
   switch.
3. **Never open a file in `data\backups` itself.** Copy it elsewhere first and
   open the copy read-only.
   - Use a working folder on this PC outside `data\`, e.g.
     `C:\chilla-restore\<date>`. It holds patient data.
   - Copy the file together with any file of the same name plus `-wal` or
     `-journal`.
   - Open the copy read-only, for example with `sqlite3 -readonly <file>`.

   Opening a copy whose `-wal` sits beside it lets SQLite delete that `-wal`.
   The original must still be there when that happens.
4. **A `.wal-orphan` or `.journal-orphan` belongs only to the database file it
   came from.** A rollback saves these when the live `easymed.db` was missing or
   empty but its `-wal` / `-journal` was not. SQLite never pairs the `-orphan`
   names with any file, which is why they are saved that way.
   - Use one only next to a copy of that very database file, if it turns up.
     Rename it there to `<main file name>-wal` (or `<main file name>-journal`).
   - **Never pair it with a `before-*` or `rolled-back-*` copy**, or with any
     other database. A `-wal` applied to the wrong database corrupts it.
   - If you do not know which file it came from, leave it and call the
     developer.

### Put a copy back as the live database

1. Close EasyMed. Clear any pending switch (rule 2).
2. Move, do not delete, the current `data\easymed.db` and any `easymed.db-wal`,
   `-shm` and `-journal` into your working folder. Try to save them first (see
   "not regular backups" above).
3. Copy the chosen file into `data\` as `easymed.db`. Do not put a `-wal` beside
   it unless it belongs to that file.
4. Double-click `EasyMed.cmd`. The server checks the file first. A missing,
   empty or damaged file stops it again with the database message.
5. Log in and check the newest patients and visits.

### Records from a `rolled-back-*.db`

Normally it holds only what the failed version's start changed. To recover
records from it:

1. Open a copy read-only (rule 3).
2. Find rows written after the switch. The time is in its name and in
   `data\update.log`.
3. Re-enter them in EasyMed. That is the safe way. Write them into the live
   database with SQL only while EasyMed is closed, and only if you know the
   schema.

When the message names several copies, the rollback was tried again after the
database changed, and kept a copy at each try. Look at each of them, the first
first:

- The first holds what the failed version wrote.
- A later one holds the database as it was at that later try: also what was
  written to it after the first try. If a copy had already been put back by
  then, it is that put-back copy plus what was written to it after that.
- The live database is the copy from before the update, put back once more.
  Rows written after the switch that you find in any of these copies are not
  in it: re-enter them as above.

## 10. Known limits

- **Whoever controls the download can serve an older release or hold back new
  ones.** That could be the GitHub account, or an HTTPS-inspecting proxy whose
  root certificate is in the Windows store. They can serve a genuine but
  superseded release that is still newer than the installed one, or withhold
  new releases. The signed `created_at` is not used to refuse old releases.
  Accepted for v1.
- **Exit 3 after a confirmed switch.** If a new version confirmed and then its
  HTTP listen failed with exit 3 (port 9000 busy), the "updated" message for
  that switch is never sent. `status` shows `last.ok: true`. Old version folders
  and backups are pruned only after the next update that confirms and passes
  its health check.
- **A lost lock looks like a second copy.** If a lock is lost inside the updater
  CLI (`lock_lost`), the window shows the same
  `EasyMed is already running. Close this window.` as a real second copy.
  Start `EasyMed.cmd` again.
- **An install without `.chilla-root` is refused by setup.** This happens if the
  mark was deleted, or the folder was made by hand. If you know the folder is
  this PC's Chilla install, recreate the mark as an empty file, then run setup
  again:

  ```
  type nul > "C:\EasyMed-Chilla\.chilla-root"
  ```
- **Another Windows account.** Another account on the same PC could pre-create a
  marked folder with its own `runtime\node.exe`, which `setup.cmd` would then
  use. The clinic PC is expected to have one account.
- **Second-install check.** A stopped Chilla install outside
  `C:\EasyMed-Chilla` and outside the places setup searches is not found. It
  searches the children of the user's Desktop, `OneDrive\Desktop`, `C:\`,
  `C:\Program Files` and `D:\`. Section 6.7 relies on this when it moves an
  install one level deeper.
- **Antivirus and the database check.** Windows Restart Manager can briefly list
  an antivirus as holding the old database. Setup looks again for about 10 s,
  then stops. Run it again.
- **Antivirus and PowerShell.** Antivirus may block PowerShell
  `-EncodedCommand` with `Add-Type`. Setup then fails closed: it stops with
  `setup cannot list the programs ...`, or it asks you instead of checking
  (`Is this program the EasyMed of ...?`).
- **setup.log, `data.setup-tmp` and a leftover `data\`:** section 6.9.
- **The rollback restores only before the confirm.** A version that confirmed
  and then misbehaves is never rolled back automatically. Use `recover.cmd`
  (database kept as it is). A version that keeps crashing is not rolled back
  either: the launcher only fetches a newer release for it (section 1.3).
- **Any crash loop starts the look for a fix.** Every code but 3, 4 and 6
  counts, exit 5 too (for example SQLite cannot be loaded), where a newer
  release may not help. If the cause is the PC or the clinic's data, the newer
  version may fail the same way. It is then rolled back, and marked bad after
  its tries, like any update that did not finish starting.
- **Unpacking may run past the 10 minutes.** The limit stops every request to
  GitHub, but a bundle that was downloaded and checked in time is unpacked and
  flushed to the end. So the look can take a little longer than 10 minutes. If
  that then fails, the message gives its own reason (e.g. `flush_failed`), not
  `time_limit`.
- **A rollback that must wait gives up at a start.** After 6 tries a minute
  apart, the launcher starts the new version as it is. If it starts, it
  confirms, and the copy from before the update is never put back (section
  1.4).
- **The health check runs once.** Only right after the confirming start
  listens. A version that stops answering later sends no message.
- **The updater's lock port.** If another program holds TCP 47219, updates and
  rollbacks pause, or EasyMed does not start at all (section 1.4).
- **`recover.cmd` can give up too early.** In a rare case right after a
  rollback, `recover.cmd` can say
  `No EasyMed version on this PC can be started safely. Call the developer.`
  even though the link could be repaired. Double-click `EasyMed.cmd` once: its
  start reads the state again and repairs the link.
- **A broken update tool gets the same tries as a broken version.** When a
  version's own update tool cannot run, another version's tool undoes each
  switch to it, but marks it bad only after 3 tries, the same as a version that
  never started. Each try copies the database first.
- **The launchers' fallback trusts any finished version folder.** It may run
  the tool of a version newer than `current` (staged, not switched to yet), or
  of a version marked bad.
- **With no update tool at all, the server still starts** after a failed
  `boot`: it has its own start checks. `EasyMed.cmd` stops only after 3 stops
  in a row with no tool (exit 7, the same code as "install broken"). It counts
  only the `crashed` steps.
- **A planned key change is checked against the git tags, not against what
  was published.** The build checks that the named fingerprint is the
  committed, new `release-public-key.pem`, and that the manifest verifies with
  the key that signed it. CI's smoke test then checks the signature with the
  keys of the newest earlier tag whose release key is not the new one (section
  1.2): the key the clinic trusts. It cannot see which tags were published, so
  it takes every tag that ships the new key for a failed try. If a key change
  was published already, the secret was not replaced, and you name the same
  new key again, the smoke test passes: the clinic refuses that release
  (`bad_signature`) and stays where it is. Replace the secret (section 4.5 A,
  step 6) and release normally. Nothing checks either that you hold the new
  private key: check it with `--fingerprint` (section 4.5 A, step 3). Without
  it, every release after the key change is refused, and only a recovery
  release (section 4.5 B) can fix that.
- **A clinic that misses a key-change release needs a recovery release.** It
  looks only at "Latest". Once a release signed with the new key is Latest, a
  clinic that never installed the key-change release refuses it
  (`bad_signature`).
- **Some refusals of a tag show only after your approval.** "Build and sign"
  runs in the `release` job, after the `test` job and after the approval step
  (if you set one, section 4.2). So a tag it refuses, for example one without
  `server/updater/recovery-public-key.pem` or with `"sign_with": "recovery"`
  in `release.config.json`, fails only once you have approved it, and its
  number is used up. `npm run release` catches these before it tags: it
  refuses a missing or unusable key, and it writes `new_release_key` and
  `sign_with` anew for each release, so none is left over from the one before.
  Release with it, never with a tag pushed by hand. (A recovery release is
  refused in CI on purpose: section 4.5 B, step 5.)
- **A replaced recovery key stays trusted** until the clinic has installed a
  release without it.
- **The recovery key file has no passphrase.** Whoever has a stick can sign a
  release the clinic installs. Keep the sticks locked away.
- **A version whose release key file is missing or damaged** still accepts
  releases signed with the recovery key. That is on purpose: it is the way
  back for such an install.
