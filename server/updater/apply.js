import fs from 'node:fs';
import path from 'node:path';
import { verifyManifest, verifyTarball, MAX_MANIFEST_BYTES } from './manifest.js';
import { downloadToFile } from './github.js';
import { unpackAsync } from './tar.js';
import { readCurrent, pointCurrent, listVersions } from './junction.js';
import { readState, writeState } from './state.js';
import { compareVersions, isPlainVersion } from './versions.js';
import {
  snapshotDb, restoreDb, exclusiveLock, inspectLive, checkCopy, fingerprint, sameFingerprint,
  copyAside, copiesMatch, copyOrphans, orphansMatch, ORPHAN_SUFFIX,
} from './db-copy.js';
import { MB, mb, why, without, defaultFreeBytes } from './util.js';

// UPDATER_V1 — the steps that change an installed folder. Each is small and
// tested on its own; flows.js decides when to call them.
// Data rules: nothing unverified ever reaches versions\. A state file that cannot
// be read means "do nothing destructive". The live database (data\easymed.db and its
// -wal/-journal) is never renamed, moved or deleted: copies are taken and put back
// through SQLite's backup API (db-copy.js), and the database a rollback replaces is
// kept as data\backups\rolled-back-<v>-<stamp>.db (never removed). A live file SQLite
// cannot read is never changed automatically: it is copied byte for byte, and the
// rollback stops (live_damaged) for a person.
export const MAX_BUNDLE_BYTES = 150 * 1024 * 1024;
export const KEEP_VERSIONS = 3;   // current + the two newest older ones that are not bad (prune)
export const KEEP_BACKUPS = 3;
// Written into a version folder (the verified tarball's sha256) as the last step before
// the folder gets its name; isUsableVersionDir requires it. Setup writes it too.
export const STAGED_MARK = '.staged-ok';
// A version that never got as far as markStarted this many times is marked bad.
export const MAX_START_ATTEMPTS = 3;
// A version that started (markStarted) but never confirmed is marked bad on its 2nd such
// rollback; both kinds of try count in the same state.attempts[v].
export const MAX_STARTED_ATTEMPTS = 2;
// A rollback whose restore failed this many times (pending.restore.failures) gives up, if
// the live database is readable: back on `from` with it kept as it is, `to` marked bad.
// A missing, empty or damaged live database is never given up on.
export const MAX_RESTORE_FAILURES = 3;
// At most one restore failure is counted per this long (pending.restore.lastFailureAt), so a
// brief problem (antivirus, a locked file) cannot use up the tries in a few quick restarts.
export const RESTORE_FAILURE_GAP_MS = 10 * 60 * 1000;
// A stage in flight writes its PID to stage-*/alive and touches that file every
// HEARTBEAT_MS, however long a slow download takes. A stage-* folder is kept while it
// or its alive was touched within STALE_STAGE_MS, or while the PID in alive runs and
// alive is younger than MAX_STAGE_MS (Windows reuses PIDs). Anything else is a leftover.
export const HEARTBEAT_MS = 60 * 1000;
export const STALE_STAGE_MS = 15 * 60 * 1000;
const MANIFEST_TIMEOUT_MS = 30 * 1000;
const BUNDLE_IDLE_TIMEOUT_MS = 60 * 1000;
const MIN_BUNDLE_TIMEOUT_MS = 10 * 60 * 1000;
const MIN_BYTES_PER_SECOND = 20 * 1024;
// Disk space: a stage holds the tarball, the unpacked tree and a rename of it (measured
// peak 3.9 x the tarball). A switch needs room for three database copies (switchTo);
// a rollback for its aside and the restore (rollbackLocked).
const STAGE_SPACE_FACTOR = 5;
const STAGE_SPACE_MARGIN = 200 * MB;
const DB_SPACE_MARGIN = 100 * MB;
const ROLLBACK_LOCK = 'rollback.lock';
const LEFTOVER_MS = 24 * 3600 * 1000;

/** Whole-download limit for a bundle of `size` bytes: 10 min, or longer at 20 KB/s. */
export function bundleTimeoutMs(size) {
  return Math.max(MIN_BUNDLE_TIMEOUT_MS, Math.ceil(size / MIN_BYTES_PER_SECOND) * 1000);
}
// The longest a stage can take: the largest bundle at 20 KB/s, plus manifest, unpack and
// margin (about 2 h 38 min). Past this, a running PID in stage-*\alive is a reused one.
export const MAX_STAGE_MS = bundleTimeoutMs(MAX_BUNDLE_BYTES) + 30 * 60 * 1000;

const noop = () => {};
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const notThere = (e) => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const samePath = (a, b) => {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** Does p exist? Only ENOENT/ENOTDIR mean "no"; any other error is thrown (cannot tell). */
function lexists(p, fsImpl = fs) {
  try { fsImpl.lstatSync(p); return true; } catch (e) {
    if (notThere(e)) return false;
    throw e;
  }
}

/** Size of p, null if it does not exist; other errors are thrown. */
function sizeOf(p, fsImpl = fs) {
  try { return fsImpl.lstatSync(p).size; } catch (e) {
    if (notThere(e)) return null;
    throw e;
  }
}

/**
 * 'usable' | 'broken' for versions\<v>, or throws when it cannot be looked at.
 * Usable: server\index.js, package.json of `version`, and STAGED_MARK holding a sha256.
 */
function versionDirState(dir, version, { needMark = true } = {}) {
  const read = (p) => {
    try { return fs.readFileSync(p, 'utf8'); } catch (e) {
      if (notThere(e)) return null;
      throw e;
    }
  };
  if (!lexists(path.join(dir, 'server', 'index.js'))) return 'broken';
  const pkg = read(path.join(dir, 'package.json'));
  if (pkg === null) return 'broken';
  try { if (JSON.parse(pkg).version !== version) return 'broken'; } catch { return 'broken'; }
  if (!needMark) return 'usable';
  const mark = read(path.join(dir, STAGED_MARK));
  return mark !== null && /^[0-9a-f]{64}\s*$/.test(mark) ? 'usable' : 'broken';
}

/** A complete, verified version folder (see versionDirState). False when it cannot be looked at. */
export function isUsableVersionDir(dir, version) {
  try { return versionDirState(dir, version) === 'usable'; } catch { return false; }
}

/** Where the `current` link leads, even when it dangles; null if there is no link. */
function currentTarget(L) {
  try { return fs.realpathSync(L.current); } catch { /* dangling or missing */ }
  try { return path.resolve(path.dirname(L.current), String(fs.readlinkSync(L.current))); } catch { return null; }
}

function isCurrentTarget(L, dir) {
  const t = currentTarget(L);
  if (!t) return false;
  if (samePath(t, dir)) return true;
  try { return samePath(t, fs.realpathSync(dir)); } catch { return false; }
}

function pidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }   // EPERM: it exists
}

/**
 * A stage-* folder that may still be in use: it or its alive was touched within staleMs
 * (skipped when staleMs is 0), or the PID in alive runs and alive is younger than
 * MAX_STAGE_MS (an older one is a reused PID).
 */
function stageInFlight(dir, staleMs, now) {
  let newest = fs.statSync(dir).mtimeMs;
  let aliveAt = null;
  let pid = null;
  try {
    const alive = path.join(dir, 'alive');
    aliveAt = fs.statSync(alive).mtimeMs;
    newest = Math.max(newest, aliveAt);
    const text = fs.readFileSync(alive, 'utf8').trim();
    if (/^\d{1,10}$/.test(text)) pid = Number(text);
  } catch { /* no heartbeat file: the folder's own mtime decides */ }
  if (staleMs > 0 && now() - newest < staleMs) return true;
  return aliveAt !== null && now() - aliveAt < MAX_STAGE_MS && pidRunning(pid);
}

/** stage-*\alive: the PID, touched every `everyMs` until the stage ends (unref'd: never keeps the process up). */
async function startHeartbeat(stageDir, everyMs) {
  const alive = path.join(stageDir, 'alive');
  await fs.promises.writeFile(alive, String(process.pid));
  const timer = setInterval(() => {
    const t = new Date();
    try { fs.utimesSync(alive, t, t); } catch { /* the folder is going away */ }
  }, everyMs);
  timer.unref();
  return timer;
}

/**
 * Leftovers of an interrupted download or unpack. Never touches current or a finished version.
 * Removes update-tmp\stage-* folders that are not in flight (see stageInFlight). A caller
 * that holds the update lock may pass staleMs: 0: only the age test is skipped, a running
 * PID with an alive younger than MAX_STAGE_MS still keeps its folder. Also removes
 * versions\*.tmp folders.
 */
export function cleanTmp(L, { staleMs = STALE_STAGE_MS, now = Date.now } = {}) {
  let entries = [];
  try { entries = fs.readdirSync(L.tmpDir, { withFileTypes: true }); } catch { /* none */ }
  for (const d of entries) {
    if (!d.isDirectory() || !d.name.startsWith('stage-')) continue;
    const dir = path.join(L.tmpDir, d.name);
    try {
      if (stageInFlight(dir, staleMs, now)) continue;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch { /* next time */ }
  }
  try { fs.rmdirSync(L.tmpDir); } catch { /* not empty, or not there */ }
  let names = [];
  try { names = fs.readdirSync(L.versionsDir, { withFileTypes: true }); } catch { /* none */ }
  for (const d of names) {
    if (!d.isDirectory() || !d.name.endsWith('.tmp')) continue;
    const dir = path.join(L.versionsDir, d.name);
    if (isCurrentTarget(L, dir)) continue;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch { /* next time */ }
  }
}

/** Per-call folder: two stages never share a file (carry-forward (b)). */
async function makeStageDir(L) {
  for (let i = 0; ; i += 1) {
    await fs.promises.mkdir(L.tmpDir, { recursive: true });
    try {
      return await fs.promises.mkdtemp(path.join(L.tmpDir, 'stage-'));
    } catch (e) {
      // update-tmp was removed by a stage that just finished: make it again
      if (e.code !== 'ENOENT' || i >= 2) throw e;
    }
  }
}

/** Every symlink, junction or other non-file, non-folder entry under root (lstat: links are not followed). */
async function findLinks(root) {
  const top = await fs.promises.lstat(root);
  if (top.isSymbolicLink() || !top.isDirectory()) return [root];
  const found = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    const names = await fs.promises.readdir(dir);
    const stats = await Promise.all(names.map((n) => fs.promises.lstat(path.join(dir, n))));
    names.forEach((n, i) => {
      const p = path.join(dir, n);
      if (stats[i].isSymbolicLink()) found.push(p);
      else if (stats[i].isDirectory()) stack.push(p);
      else if (!stats[i].isFile()) found.push(p);
    });
  }
  return found;
}

// The unpacked files are made durable before STAGED_MARK says the folder is complete, and the
// mark itself right after it is written: a power cut just after staging must never leave a
// folder with the mark and damaged files in it (the launchers trust any folder with the mark,
// and run its update tool when the one of `current` fails). A few at a time: a bundle has a
// few thousand files, and staging runs in the background of the running server.
const FLUSH_PARALLEL = 4;
let flushHook = null;

/**
 * Tests only: every flush goes through fn(file, flush, kind) instead (kind 'file' | 'dir';
 * call flush() for the real one). null: the real flush. Returns the undo.
 */
export function setFlushForTests(fn) {
  const before = flushHook;
  flushHook = fn || null;
  return () => { flushHook = before; };
}

/**
 * fsync one file: opened 'r+', because Windows' FlushFileBuffers needs a handle with write
 * access (nothing is written). A read-only file is made writable for it and put back. Throws.
 */
async function syncFile(file) {
  let mode = null;   // a read-only file's mode, put back afterwards
  try {
    let fh;
    try { fh = await fs.promises.open(file, 'r+'); } catch (e) {
      if (!RETRY_CODES.has(e.code)) throw e;
      const st = await fs.promises.stat(file);
      if (st.mode & 0o200) throw e;   // writable: another program holds it (tried again)
      mode = st.mode;
      await fs.promises.chmod(file, mode | 0o200);
      fh = await fs.promises.open(file, 'r+');
    }
    try { await fh.sync(); } finally { await fh.close(); }
  } finally {
    if (mode !== null) await fs.promises.chmod(file, mode);
  }
}

/** A folder's entries, fsync'ed where the system allows it: not on Windows (NTFS journals its names itself). */
async function syncDir(dir) {
  if (process.platform === 'win32') return;
  const fh = await fs.promises.open(dir, 'r');
  try { await fh.sync(); } finally { await fh.close(); }
}

/** One flush, tried again a few times while antivirus holds a fresh file. Throws. */
async function flush(p, kind = 'file') {
  const real = async () => {
    for (let i = 1; ; i += 1) {
      try { return await (kind === 'dir' ? syncDir(p) : syncFile(p)); } catch (e) {
        if (!RETRY_CODES.has(e.code) || i >= 5) throw e;
        await sleep(100 * i);
      }
    }
  };
  return flushHook ? flushHook(p, real, kind) : real();
}

/** Every file under root (findLinks has refused links), FLUSH_PARALLEL at a time, then its folders, deepest first. Throws. */
async function flushTree(root) {
  const files = [];
  const dirs = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    dirs.push(dir);
    for (const d of await fs.promises.readdir(dir, { withFileTypes: true })) {
      (d.isDirectory() ? stack : files).push(path.join(dir, d.name));
    }
  }
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (!failed && next < files.length) {
      const f = files[next++];
      try { await flush(f); } catch (e) { failed = failed || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FLUSH_PARALLEL, files.length) }, worker));
  if (failed) throw failed;
  for (const d of dirs.reverse()) await flush(d, 'dir');
}

/** Remove the links themselves before the folder is deleted (fs.rm does not follow them either). */
function removeLinks(links) {
  for (const p of links) {
    try { fs.unlinkSync(p); } catch {
      try { fs.rmdirSync(p); } catch { /* fs.rm unlinks it */ }
    }
  }
}

function versionInUse(L, v, dir, log) {
  if (readCurrent(L) === v || isCurrentTarget(L, dir)) return true;
  try {
    const p = readState(L.stateFile, log).pending;
    return !!p && (p.from === v || p.to === v);
  } catch (e) {
    log(`stage ${v}: cannot read update-state.json (${why(e)}) - leaving versions\\${v} alone`);
    return true;   // cannot tell: leave it alone
  }
}

/** Rename the verified, unpacked tree into versions\<v>. A folder that cannot be looked at is never moved. */
async function moveIntoVersions(L, src, finalDir, v, stageDir, log) {
  await fs.promises.mkdir(L.versionsDir, { recursive: true });
  for (let i = 1; ; i += 1) {
    if (lexists(finalDir)) {
      if (versionDirState(finalDir, v) === 'usable') return { ok: true, already: true };   // another stage won
      if (versionInUse(L, v, finalDir, log)) return { ok: false, reason: 'in_use' };
      // A broken leftover of v: moved into this stage folder, removed with it.
      await fs.promises.rename(finalDir, path.join(stageDir, `leftover-${i}`));
    }
    try {
      await fs.promises.rename(src, finalDir);
      return { ok: true, already: false };
    } catch (e) {
      if (isUsableVersionDir(finalDir, v)) return { ok: true, already: true };
      if (!RETRY_CODES.has(e.code) || i >= 10) throw e;
      await sleep(100 * i);   // antivirus still scanning the fresh files
    }
  }
}

function downloadFailed(prefix, r) {
  const out = { ok: false, reason: prefix + r.reason };
  if (r.detail !== undefined) out.detail = r.detail;
  if (r.retryAt !== undefined) out.retryAt = r.retryAt;
  return out;
}

/**
 * Download, verify and unpack `release` into versions\<v>. Never switches, never throws.
 * Order: manifest (capped) -> signature and versions -> disk space (5 x the signed size
 * + 200 MB) -> tarball (capped at the signed size) -> size + sha256 -> unpack inside a
 * per-call stage folder -> no links inside -> unpacked package.json version = signed
 * version -> every file flushed to disk (flushTree; else flush_failed) -> STAGED_MARK (the
 * sha256), flushed -> rename into versions\<v>.
 * A failed download gives reason download_manifest_<r> / download_<r>, with the
 * downloader's detail and retryAt (rate_limited) passed through.
 * allowHttp is for tests against a local fake server only; production never sets it.
 * unpackImpl(tarPath, destDir), downloadImpl and heartbeatMs are injectable for tests.
 * @returns {Promise<{ok:true, version:string} | {ok:false, reason:string, detail?:string, retryAt?:number}>}
 */
export async function stageRelease({
  L, release, installedVersion, publicKey, fetchImpl = globalThis.fetch, log = noop,
  freeBytes = defaultFreeBytes, allowHttp = false, unpackImpl = unpackAsync,
  downloadImpl = downloadToFile, heartbeatMs = HEARTBEAT_MS,
}) {
  const v = release && release.version;
  if (!isPlainVersion(v)) return { ok: false, reason: 'bad_version' };
  const finalDir = path.join(L.versionsDir, v);
  let stageDir = null;
  let heartbeat = null;
  try {
    stageDir = await makeStageDir(L);
    heartbeat = await startHeartbeat(stageDir, heartbeatMs);
    const manPath = path.join(stageDir, `chilla-${v}.manifest.json`);
    const dlm = await downloadImpl(release.manifestUrl, manPath, {
      fetchImpl, maxBytes: MAX_MANIFEST_BYTES, timeoutMs: MANIFEST_TIMEOUT_MS, allowHttp,
    });
    if (!dlm.ok) return downloadFailed('download_manifest_', dlm);
    const vm = verifyManifest(await fs.promises.readFile(manPath), { publicKey, installedVersion });
    if (!vm.ok) return { ok: false, reason: vm.reason };
    const p = vm.payload;
    if (p.version !== v) return { ok: false, reason: 'version_mismatch' };
    if (isUsableVersionDir(finalDir, v)) return { ok: true, version: v };   // staged earlier (STAGED_MARK is there)
    if (p.size > MAX_BUNDLE_BYTES) return { ok: false, reason: 'too_large' };
    const free = freeBytes(L.root);
    const need = p.size * STAGE_SPACE_FACTOR + STAGE_SPACE_MARGIN;
    if (Number.isFinite(free) && free < need) {
      return { ok: false, reason: 'disk_space', detail: `${mb(free)} MB free, ${mb(need)} MB needed` };
    }

    const tarPath = path.join(stageDir, `chilla-${v}.tar.gz`);
    const dlt = await downloadImpl(release.tarUrl, tarPath, {
      fetchImpl, maxBytes: p.size, timeoutMs: bundleTimeoutMs(p.size), idleTimeoutMs: BUNDLE_IDLE_TIMEOUT_MS, allowHttp,
    });
    if (!dlt.ok) return downloadFailed('download_', dlt);
    const vt = await verifyTarball(tarPath, p);
    if (!vt.ok) return { ok: false, reason: vt.reason, detail: vt.detail };

    const unpacked = path.join(stageDir, `${v}.tmp`);
    try {
      await unpackImpl(tarPath, unpacked);
    } catch (e) {
      return { ok: false, reason: 'unpack_failed', detail: e && e.message };
    }
    const links = await findLinks(unpacked);
    if (links.length) {
      removeLinks(links);
      const first = path.relative(unpacked, links[0]) || '.';
      log(`refused ${v}: the bundle contains a link (${first})`);
      return { ok: false, reason: 'link_in_bundle', detail: first };
    }
    if (versionDirState(unpacked, v, { needMark: false }) !== 'usable') return { ok: false, reason: 'bad_bundle' };
    // every check passed: the files on disk first, then the mark, flushed too
    try { await flushTree(unpacked); } catch (e) { return { ok: false, reason: 'flush_failed', detail: why(e) }; }
    const mark = path.join(unpacked, STAGED_MARK);
    await fs.promises.writeFile(mark, p.sha256 + '\n');
    await flush(mark);
    await flush(unpacked, 'dir');
    const placed = await moveIntoVersions(L, unpacked, finalDir, v, stageDir, log);
    if (!placed.ok) return placed;
    if (!placed.already) { try { await flush(L.versionsDir, 'dir'); } catch { /* staged; only its new name may wait */ } }   // not on Windows
    log(placed.already ? `${v} was staged by another check meanwhile` : `staged ${v}`);
    return { ok: true, version: v };
  } catch (e) {
    return { ok: false, reason: 'error', detail: e && e.message };
  } finally {
    clearInterval(heartbeat);
    if (stageDir) {
      try { await fs.promises.rm(stageDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* cleanTmp, later */ }
    }
    try { await fs.promises.rmdir(L.tmpDir); } catch { /* another stage in flight, or leftovers */ }
  }
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

const nameAt = (dir, stem, ext, i) => path.join(dir, (i === 1 ? stem : `${stem}-${i}`) + ext);

/** <dir>\<stem><ext>, or <stem>-2<ext>, ... : never an existing file (nor its side files). */
function freeName(dir, stem, ext, sides = ['']) {
  for (let i = 1; ; i += 1) {
    const p = nameAt(dir, stem, ext, i);
    if (!sides.some((s) => lexists(p + s))) return p;
  }
}

/** Like freeName, but the file is created ('wx') so that no other caller can take the name. */
function reserveName(dir, stem, ext, sides = ['']) {
  for (let i = 1; i < 1000; i += 1) {
    const p = nameAt(dir, stem, ext, i);
    if (sides.some((s) => lexists(p + s))) continue;
    try { fs.closeSync(fs.openSync(p, 'wx')); return p; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`no free name for ${stem}${ext}`);
}

const noSpace = (msg) => Object.assign(new Error('no_space: ' + msg), { code: 'no_space' });

/**
 * Database snapshot -> pending switch on disk -> repoint current.
 * Must run only while no server has the database open (the launcher's boot step, with
 * the single-instance lock held): `to` must start from exactly this copy.
 * backupDb(dest) writes a complete standalone copy into dest; default snapshotDb of
 * data\easymed.db. It may throw or return {ok:false, reason}. dest is reserved first
 * (created with 'wx'): two switches never share a name.
 * Needs free space >= 3 x (database + -wal) + 100 MB (this copy, the aside and the restore
 * of a later rollback), else throws an Error with code
 * 'no_space' and nothing is changed.
 * Throws on failure, and then current and update-state.json still say `from`, with
 * no pending switch; a copy made before the pending switch could be recorded is removed
 * again (current never moved, so nothing could restore it). One exception, logged: if
 * current itself cannot be put back, the pending entry is kept so that rollbackPending
 * returns to `from`, marked { backup: null, neverLinked: true }: `to` never ran, so that
 * rollback must never put the database copy back.
 * pending: { from, to, backup: <file name in data\backups> | null, at }.
 * fsImpl is passed to pointCurrent and writeState (tests).
 * @returns {Promise<{from:string, to:string, backup:string|null}>} backup: full path of the copy
 */
export async function switchTo({
  L, to, backupDb = null, now = () => new Date(), log = noop, fsImpl = fs, freeBytes = defaultFreeBytes,
}) {
  const refuse = (msg) => { log(`switch to ${to} refused: ${msg}`); return new Error(msg); };
  const from = readCurrent(L);
  if (!from) throw refuse('current is missing or broken');
  if (!isPlainVersion(to) || !isUsableVersionDir(path.join(L.versionsDir, to), to)) throw refuse('version not staged: ' + to);
  if (to === from) throw refuse(`already running ${to}`);
  let s;
  try { s = readState(L.stateFile, log); } catch (e) { throw refuse(`cannot read update-state.json (${why(e)})`); }
  if (s.pending) throw refuse(`the switch to ${s.pending.to} is not confirmed yet`);
  if (s.bad.includes(to)) throw refuse(`${to} is marked bad`);

  // 1. database copy
  const when = now();
  let dbBytes;
  try {
    dbBytes = sizeOf(L.dbFile);
    if (dbBytes !== null) dbBytes += sizeOf(L.dbFile + '-wal') || 0;
  } catch (e) { throw refuse(`cannot look at the database (${why(e)})`); }
  let backup = null;
  if (dbBytes !== null) {
    const free = freeBytes(L.root);
    const need = 3 * dbBytes + DB_SPACE_MARGIN;
    if (Number.isFinite(free) && free < need) {
      log(`switch to ${to} cancelled: ${mb(free)} MB free, ${mb(need)} MB needed for the database copy; still on ${from}`);
      throw noSpace(`${mb(free)} MB free, ${mb(need)} MB needed`);
    }
    try {
      fs.mkdirSync(L.backupsDir, { recursive: true });
      backup = reserveName(L.backupsDir, `before-${to}-${stamp(when)}`, '.db', ['', '.unused']);
      const copy = backupDb || ((dest) => snapshotDb(L.dbFile, dest, { log }));
      const r = await copy(backup);
      if (r && r.ok === false) {
        throw r.reason === 'no_space' ? noSpace(r.detail || 'the copy did not fit') : new Error(`database copy failed: ${r.reason} (${r.detail})`);
      }
      if (!(fs.statSync(backup).size > 0)) throw new Error('the database copy is empty');
    } catch (e) {
      if (backup) { try { fs.rmSync(backup, { force: true }); } catch { /* pruned later */ } }
      log(`switch to ${to} cancelled: database copy failed (${e && e.message}); still on ${from}`);
      throw e;
    }
  }

  // 2. pending switch on disk (state read again: the copy took a while)
  try {
    s = readState(L.stateFile, log);
    if (s.pending) throw new Error(`a switch to ${s.pending.to} was recorded meanwhile`);
    s.pending = { from, to, backup: backup && path.basename(backup), at: when.toISOString() };
    writeState(L.stateFile, s, { fsImpl, log });
  } catch (e) {
    // Current never moved, so `to` never ran and no rollback could ever want this copy: it is
    // removed (our own file in data\backups, never the live database), so that a boot that
    // keeps failing here does not leave a copy behind each time.
    let gone = false;
    if (backup) { try { fs.rmSync(backup, { force: true }); gone = true; } catch { /* prune removes it later */ } }
    log(`switch to ${to} cancelled: cannot record it in update-state.json (${why(e)}); still on ${from}`
      + (backup ? (gone ? `; its database copy ${path.basename(backup)} was removed` : `; its database copy ${path.basename(backup)} could not be removed`) : ''));
    throw e;
  }

  // 3. current
  try {
    pointCurrent(L, to, fsImpl);
  } catch (e) {
    // pointCurrent has tried to put the old link back. Make sure, then undo the pending entry.
    if (readCurrent(L) !== from) { try { pointCurrent(L, from, fsImpl); } catch { /* reported below */ } }
    if (readCurrent(L) === from) {
      s.pending = null;
      try { writeState(L.stateFile, s, { fsImpl, log }); } catch (e2) {
        log(`switch to ${to}: cannot remove the pending entry (${why(e2)}); ${to} never started, so no rollback restores anything`);
      }
      log(`switch to ${to} failed (${why(e)}); still on ${from}`);
    } else {
      // No current at all. Keep the pending entry so the launcher returns to `from`, but
      // mark it: `to` never ran, so the rollback must only repoint, never restore the copy.
      markNeverLinked(L, s, fsImpl, log, `switch to ${to}`);
      log(`switch to ${to} failed (${why(e)}) and current could not be put back; the next start returns to ${from} and keeps the database as it is`);
    }
    throw e;
  }
  log(`switched ${from} -> ${to}` + (backup ? ` (backup ${path.basename(backup)})` : ''));
  return { from, to, backup };
}

const BACKUP_NAME = /^before-.+\.db$/i;
const ASIDE_NAME = /^rolled-back-\d+\.\d+\.\d+-[\d-]+\.db$/;
const ORPHAN_NAME = /^rolled-back-\d+\.\d+\.\d+-[\d-]+\.(wal|journal)-orphan$/;

/**
 * pending.backup -> the file in data\backups, or a reason it is not usable. The state
 * holds a file name; a legacy absolute path is accepted only inside data\backups.
 */
function resolveBackup(L, ref) {
  if (!ref) return { file: null, why: 'no database copy was made for this switch' };
  const s = String(ref);
  let file;
  if (path.isAbsolute(s)) {
    if (!samePath(path.dirname(s), L.backupsDir)) return { file: null, why: 'the recorded database copy is not in data\\backups' };
    file = path.resolve(s);
  } else {
    if (path.basename(s) !== s) return { file: null, why: 'the recorded database copy is not a plain file name' };
    file = path.join(L.backupsDir, s);
  }
  if (!BACKUP_NAME.test(path.basename(file))) return { file: null, why: 'the recorded database copy is not a before-*.db file' };
  return { file };
}

/**
 * Keep the pending switch, but make sure no rollback restores its copy: write it as
 * { backup: null, neverLinked: true }. If that cannot be written, rename the copy (a
 * file in data\backups, never the live database) to <backup>.unused instead.
 * Returns true if the mark was written.
 */
function markNeverLinked(L, s, fsImpl, log, label) {
  const { file: backup } = resolveBackup(L, s.pending.backup);
  s.pending = { ...s.pending, backup: null, neverLinked: true };
  try {
    writeState(L.stateFile, s, { fsImpl, log });
    return true;
  } catch (e) {
    let hidden = false;
    if (backup) {
      try { fsImpl.renameSync(backup, backup + '.unused'); hidden = true; } catch { /* reported below */ }
    }
    log(`${label}: cannot mark the pending entry (${why(e)})` + (hidden
      ? `; database copy renamed to ${path.basename(backup)}.unused so that it is never restored`
      : (backup ? '; the database copy could not be hidden either' : '')));
    return false;
  }
}

/**
 * What the recorded copy is:
 *   { kind:'ok', file, size }  a non-empty data\backups\before-*.db: restore it
 *   { kind:'none', why }       none recorded, not in data\backups, gone, hidden as .unused, or empty
 *   { kind:'error', error }    cannot be looked at now (anything but ENOENT/ENOTDIR): try again later
 */
function inspectBackup(L, ref, fsImpl) {
  const r = resolveBackup(L, ref);
  if (!r.file) return { kind: 'none', why: r.why };
  const f = r.file;
  let st;
  try { st = fsImpl.lstatSync(f); } catch (e) {
    if (!notThere(e)) return { kind: 'error', file: f, error: e };
    return { kind: 'none', why: `database copy ${path.basename(f)} is missing` };
  }
  if (st.isFile() && st.size > 0) return { kind: 'ok', file: f, size: st.size };
  return { kind: 'none', why: `database copy ${path.basename(f)} is empty` };
}

const startTries = (s, v) => (isObj(s.attempts) && Number.isInteger(s.attempts[v]) && s.attempts[v] > 0 ? s.attempts[v] : 0);

function withAttempts(s, v, n) {
  if (!isObj(s.attempts) && n <= 0) return;
  const a = isObj(s.attempts) ? { ...s.attempts } : {};
  if (n > 0) a[v] = n; else delete a[v];
  s.attempts = a;
}

const DB_PARTS = ['', '-wal', '-journal'];
const HEX64 = /^[0-9a-f]{64}$/;
const isPart = (x) => x === null || (isObj(x) && Number.isFinite(x.size) && Number.isFinite(x.mtimeMs));
const isFingerprint = (x) => isObj(x) && isPart(x.main) && isPart(x.wal) && (x.head === null || HEX64.test(String(x.head)));
const sqliteCode = (r) => String((r && r.code) || (String((r && r.detail) || '').match(/^SQLITE_[A-Z_]+/) || [''])[0]);
const errText = (e) => (e && e.message) || why(e);
/** A database SQLite can read and that holds something: the only kind a rollback gives up on and keeps. */
const readable = (li) => li.state === 'ok' && li.pages > 0;

/**
 * pending.restore as an earlier run left it, cleaned up:
 *   { aside: <file name in data\backups> | null, at, failures,
 *     asides?: every aside name this rollback has used, the first first and <aside> last (a
 *       try again after the database changed takes a new aside: the first one is the one
 *       that holds what `to` wrote; an older updater recorded <aside> only),
 *     lastFailureAt?: when the last counted failure was,
 *     live?: fingerprint of easymed.db when <aside> was taken,
 *     damaged?: easymed.db cannot be read by SQLite; <aside> holds byte-for-byte copies of it,
 *     orphans?: file names (<stem>.wal-orphan / .journal-orphan) of the byte copies of a
 *       -wal/-journal found without their main file,
 *     restored?: fingerprint of easymed.db right after the restore }
 */
function readRestore(p, when) {
  if (!p.restore) return { aside: null, at: when.toISOString(), failures: 0 };
  const r = isObj(p.restore) ? p.restore : {};
  const name = (x) => (typeof x === 'string' && ASIDE_NAME.test(x) ? x : null);
  const rs = {
    aside: name(r.aside),
    at: typeof r.at === 'string' ? r.at : when.toISOString(),
    failures: Number.isInteger(r.failures) && r.failures > 0 ? r.failures : 0,
  };
  const names = (Array.isArray(r.asides) ? r.asides : []).map(name).filter(Boolean);
  if (rs.aside) names.push(rs.aside);
  if (names.length) rs.asides = [...new Set(names)];
  if (typeof r.lastFailureAt === 'string' && Number.isFinite(Date.parse(r.lastFailureAt))) rs.lastFailureAt = r.lastFailureAt;
  if (isFingerprint(r.live)) rs.live = r.live;
  if (r.damaged === true) rs.damaged = true;
  if (Array.isArray(r.orphans) && r.orphans.length && r.orphans.every((x) => typeof x === 'string' && ORPHAN_NAME.test(x))) {
    rs.orphans = [...r.orphans];
  }
  if (isFingerprint(r.restored)) rs.restored = r.restored;
  return rs;
}

/**
 * Undo a switch the new server never confirmed. Called by the launcher, only while no
 * server has the database open. Never throws; async. The live database files are never
 * renamed, moved, truncated or deleted: they are copied aside, and the copy taken before
 * the switch is written back into the same file through SQLite.
 * "repoint" = current back to `from`. "mark bad" = `to` added to state.bad and its
 * state.attempts cleared. Every row that repoints also clears pending and records
 * state.last. Results carry { from, to } whenever a switch is pending.
 * "readable" = inspectLive says ok and the database has at least one page.
 *
 *   situation                               what rollbackPending does / returns
 *   --------------------------------------  ---------------------------------------------------------
 *   no pending switch                       { rolledBack:false }
 *   update-state.json unreadable            { rolledBack:false, reason:'state_unreadable' }, nothing done
 *   another rollback runs (lock held)       { rolledBack:false, reason:'db_in_use' }, nothing done
 *   the SQLite module cannot be loaded      a switch that never ran (the neverLinked row below) is rolled back
 *     (db-copy sqlite(): quarantined,         as usual without the rollback lock (it touches no database; every
 *     locked or damaged native file)          caller holds the update lock), its result with sqlite: the loader's
 *                                             error code (the likely reason it never started); any other: { rolledBack:false,
 *                                             reason:'sqlite_unavailable', detail: the loader's error code },
 *                                             nothing done, not counted
 *   the rollback lock cannot be taken, or   { rolledBack:false, reason:'restore_failed', detail }, nothing done;
 *     an error outside the restore steps      not counted
 *   `from` is not on disk                   { rolledBack:false, reason:'from_missing' }, nothing done
 *   neverLinked, or no startedAt, and no    repoint only, database kept as it is; state.attempts[to] + 1,
 *     restore begun (no pending.restore)    mark bad at MAX_START_ATTEMPTS (3) ('could not start (3 tries)').
 *                                           { rolledBack:true, restored:false, reason:'never_linked'|'never_started', attempts, markedBad? }
 *   startedAt set, or a restore begun       (rows in the order they are checked; db_in_use, no_space and
 *                                           state_write_failed can come at any step)
 *     restore done, only the repoint left   (pending.restore.restored matches easymed.db) the "restored" row
 *     another connection has easymed.db     { rolledBack:false, reason:'db_in_use', detail } - easymed.db is
 *       open, it changed while it was         unchanged; not counted (pending.restore may be written; an aside
 *       copied or before the restore, or      taken while it changed is kept and a new one is taken next time)
 *       the copy is locked; or, with the
 *       restore done, easymed.db cannot be
 *       read (EBUSY / EPERM: a program holds
 *       it unshared)
 *     live is damaged: NOTADB / CORRUPT on  byte-for-byte copies of easymed.db, -wal, -journal are kept (checked;
 *       open, quick_check failed, or the     taken again only if they no longer match), WARNING logged, nothing
 *       snapshot of it says NOTADB /         else done. pending is KEPT with pending.restore.damaged, so neither
 *       CORRUPT, or its quick_check failed   version starts (markStarted: rollback_in_progress). Never gives up:
 *       (never BUSY, CANTOPEN or I/O, nor    a person must look. A rerun that finds it readable restores as usual.
 *       an error opening the temp copy).
 *       Checked before the copy: wins over
 *       no_copy/bad_backup                  { rolledBack:false, reason:'live_damaged', detail, aside? } (no aside:
 *                                           the copies could not be made - no room, or a read error such as EIO /
 *                                           EBUSY, also from fingerprint - detail says why)
 *     3 counted failures and live readable  repoint, mark bad, database kept as it is
 *                                           { rolledBack:true, restored:false, reason:'restore_gave_up', aside?, asides? }
 *     no usable copy recorded (none, not    repoint, mark bad, database kept as it is (also when easymed.db is
 *       data\backups\before-*.db, missing,  missing or empty: the planned DATA_MISSING_EXIT start check is meant
 *       hidden as .unused, empty)           to refuse that)
 *                                           { rolledBack:true, restored:false, reason:'no_copy', aside?, asides? }
 *     the copy fails quick_check / is not   repoint, mark bad, database kept as it is
 *       a database (checkCopy)              { rolledBack:true, restored:false, reason:'bad_backup', aside?, asides? }
 *     not enough free space (checked first, { rolledBack:false, reason:'no_space', detail } - the database and the
 *       or the aside ran out of room)         asides are unchanged (pending.restore may be written); not counted
 *     pending.restore cannot be written     { rolledBack:false, reason:'state_write_failed', detail }; not counted
 *     anything else (copy cannot be looked  { rolledBack:false, reason:'restore_failed', detail, failures, counted? } -
 *       at or read, live cannot be opened     counted in pending.restore.failures, at most one per
 *       (CANTOPEN, I/O), aside or restore     RESTORE_FAILURE_GAP_MS (10 min; the others say counted:false and
 *       failed, the restore's check failed)   write nothing). The 3rd counted failure looks at live again: busy ->
 *                                             db_in_use, damaged -> live_damaged, readable -> 'restore_gave_up';
 *                                             missing, empty or not openable -> restore_failed again (it never
 *                                             gives up then). stateSaved:false if the count could not be written
 *     restored                              repoint; state.attempts[to] + 1, mark bad at MAX_STARTED_ATTEMPTS (2)
 *                                           ('started but never confirmed (2 tries)').
 *                                           { rolledBack:true, restored:true, aside?, asides?, orphans?, attempts, markedBad? }
 *   any row that repoints, when current     { rolledBack:false, reason:'repoint_failed', restored, detail } - try again
 *     cannot be moved
 *   any row that repoints, when the final   its own result plus stateSaved:false (the next run finishes it)
 *     state write fails
 * (aside: full path of the copy of the database this rollback replaced, when one is kept;
 * asides: when the rollback was tried again after the database changed and took more copies,
 * the full paths of all of them still in data\backups, the first first - it holds what `to`
 * wrote; the later ones hold the database as it was at a later try (after a restore: the
 * copy put back and what was written to it since); state.last.aside / .asides: their names;
 * orphans: full paths of the byte copies (<stem>.wal-orphan / .journal-orphan) of a -wal /
 * -journal that had no main file; state.last.orphans has their file names.)
 *
 * Restore steps. Progress is on disk in pending.restore, so a rerun continues it:
 *   1. Side files without their main file (easymed.db missing or 0 bytes, -wal or
 *      -journal not empty): byte-for-byte copies (checked) as rolled-back-<to>-<stamp>.wal-orphan
 *      / .journal-orphan, named in pending.restore.orphans; no main file beside them, so
 *      no SQLite open ever pairs them and deletes them,
 *      before SQLite opens anything (it would remove them). Not taken again while they match.
 *   2. inspectLive(easymed.db): exclusive lock + quick_check; damaged -> the live_damaged row;
 *      3 counted failures and readable -> 'restore_gave_up'. It writes nothing itself (SQLite's
 *      own crash recovery on open may checkpoint a -wal or roll back a hot -journal, as any
 *      open does; so the fingerprint is taken after it). Busy -> 'db_in_use' before anything
 *      is written. Limit: an idle connection to a database in rollback-journal (DELETE) mode
 *      holds no lock and is not seen; the fingerprint checks after the aside and right
 *      before the restore (restoreDb `expect`) narrow the gap.
 *   3. The copy: lstat (cannot be looked at -> counted), then checkCopy (quick_check).
 *   4. Live cannot be opened -> counted. Missing or empty live (0 bytes, or 0 pages after
 *      SQLite's open): nothing to keep aside, restore straight into it (free space: the copy
 *      + 100 MB).
 *   5. Free space >= (db + -wal + -journal) for the aside (0 when a matching aside is kept)
 *      + the larger of that and the copy (the restore) + 100 MB; else 'no_space'.
 *   6. pending.restore { aside, at, failures } is written before anything is copied.
 *   7. The aside. The one an earlier run took is kept and used if easymed.db still has the
 *      fingerprint recorded with it. Otherwise a NEW aside under a new free name (none of
 *      <aside>, -wal, -journal exists), added to pending.restore.asides; an older aside is
 *      never removed, and stays named there. snapshotDb;
 *      BUSY/LOCKED -> 'db_in_use'; NOTADB / CORRUPT, or check_failed from quick_check ->
 *      the live_damaged row; CANTOPEN, I/O and other errors (also on reopening the temp
 *      copy) are counted. Live changed while copied -> 'db_in_use'.
 *      Then pending.restore.live is written.
 *   8. restoreDb(copy, easymed.db, expect: the fingerprint): busy or changed -> 'db_in_use'.
 *      Then pending.restore.restored is written (best effort), so a rerun after
 *      'repoint_failed' only repoints.
 *   9. Repoint, then ONE state write (attempts or bad, pending cleared, last).
 * fsImpl is used for pointCurrent, writeState and looking at the backup (tests);
 * snapshotImpl / restoreImpl / freeBytes are injectable (tests).
 */
export async function rollbackPending({
  L, log = noop, now = () => new Date(), fsImpl = fs,
  snapshotImpl = snapshotDb, restoreImpl = restoreDb, freeBytes = defaultFreeBytes,
}) {
  let s;
  try { s = readState(L.stateFile, log); } catch (e) {
    log(`rollback: cannot read update-state.json (${why(e)}) - nothing changed, will try again`);
    return { rolledBack: false, reason: 'state_unreadable' };
  }
  if (!s.pending) return { rolledBack: false };
  const ids = { from: s.pending.from, to: s.pending.to };
  try { fs.mkdirSync(L.backupsDir, { recursive: true }); } catch { /* the lock reports it */ }
  const lock = exclusiveLock(path.join(L.backupsDir, ROLLBACK_LOCK));
  if (!lock.ok && lock.code === 'SQLITE_UNAVAILABLE') {
    const label = `rollback ${ids.to} -> ${ids.from}`;
    if (!neverRan(s.pending)) {
      log(`${label}: ${lock.detail}; putting the database back needs it - nothing changed, will try again`);
      return { rolledBack: false, reason: 'sqlite_unavailable', detail: lock.cause, ...ids };
    }
    // The rollback lock is a SQLite file, so it cannot be taken; it only keeps two rollbacks
    // apart, which the update lock every caller holds (flows.js takeLock) already does.
    log(`${label}: ${lock.detail}; ${ids.to} never ran, so only current moves back `
      + '(no database is touched) - going on without the rollback lock');
    try {
      return await rollbackLocked({ L, log, now, fsImpl, snapshotImpl, restoreImpl, freeBytes, sqliteCause: lock.cause });
    } catch (e) {
      log(`${label}: ${why(e)} - will try again`);
      return { rolledBack: false, reason: 'restore_failed', detail: why(e), ...ids };
    }
  }
  if (!lock.ok) {
    log(`rollback ${ids.to} -> ${ids.from}: ` + (lock.reason === 'busy'
      ? 'another rollback is running - nothing changed, will try again'
      : `cannot take the rollback lock (${lock.detail}) - nothing changed, will try again`));
    return { rolledBack: false, reason: lock.reason === 'busy' ? 'db_in_use' : 'restore_failed', ...(lock.reason === 'busy' ? {} : { detail: lock.detail }), ...ids };
  }
  try {
    return await rollbackLocked({ L, log, now, fsImpl, snapshotImpl, restoreImpl, freeBytes });
  } catch (e) {
    log(`rollback ${ids.to} -> ${ids.from}: ${why(e)} - will try again`);
    return { rolledBack: false, reason: 'restore_failed', detail: why(e), ...ids };
  } finally {
    lock.release();
  }
}

/** `to` never got as far as markStarted (or was never linked), and no restore was begun: nothing to undo but current. */
const neverRan = (p) => !p.restore && (p.neverLinked || !p.startedAt);

/** sqliteCause: set when SQLite cannot be loaded (no rollback lock): only the never-ran row may run. */
async function rollbackLocked({ L, log, now, fsImpl, snapshotImpl, restoreImpl, freeBytes, sqliteCause = null }) {
  let s;
  try { s = readState(L.stateFile, log); } catch (e) {   // read again: another rollback may have finished
    log(`rollback: cannot read update-state.json (${why(e)}) - nothing changed, will try again`);
    return { rolledBack: false, reason: 'state_unreadable' };
  }
  const p = s.pending;
  if (!p) return { rolledBack: false };
  const ids = { from: p.from, to: p.to };
  const label = `rollback ${p.to} -> ${p.from}`;
  if (!lexists(path.join(L.versionsDir, p.from, 'server', 'index.js'), fsImpl)) {
    log(`${label}: ${p.from} is not on disk - nothing changed`);
    return { rolledBack: false, reason: 'from_missing', ...ids };
  }
  const when = now();
  const repoint = (restored) => {
    if (readCurrent(L) === p.from) return null;
    try { pointCurrent(L, p.from, fsImpl); return null; } catch (e) {
      log(`${label}: cannot move current (${why(e)})` + (restored ? '; the database is already restored' : '') + ' - will try again');
      return { rolledBack: false, reason: 'repoint_failed', restored, detail: why(e), ...ids };
    }
  };
  const save = () => {
    try { writeState(L.stateFile, s, { fsImpl, log }); return {}; } catch (e) {
      log(`${label}: cannot write update-state.json (${why(e)}); the next start finishes it`);
      return { stateSaved: false };
    }
  };

  // `to` never got as far as markStarted: nothing it did needs undoing.
  if (neverRan(p)) {
    const failed = repoint(false);
    if (failed) return failed;
    const reason = p.neverLinked ? 'never_linked' : 'never_started';
    const attempts = startTries(s, p.to) + 1;
    const gaveUp = attempts >= MAX_START_ATTEMPTS;
    if (gaveUp && !s.bad.includes(p.to)) s.bad.push(p.to);
    withAttempts(s, p.to, gaveUp ? 0 : attempts);
    s.pending = null;
    s.last = {
      ok: false, from: p.from, to: p.to, at: when.toISOString(),
      reason: gaveUp ? `could not start (${MAX_START_ATTEMPTS} tries)`
        : (p.neverLinked ? 'the link to the new version could not be made' : 'did not start'),
    };
    const saved = save();
    log(`switch to ${p.to} never started (${p.neverLinked ? 'the link could not be made' : 'it never reached markStarted'}); `
      + `back on ${p.from}, database kept as it is; try ${attempts} of ${MAX_START_ATTEMPTS}` + (gaveUp ? `, ${p.to} marked bad` : ''));
    // sqlite: SQLite could not be loaded just now (the loader's error code), so the server most
    // likely stopped for the same reason (server/index.js loads it before markStarted): the
    // owner's message names it (flows.js notApplied).
    return {
      rolledBack: true, ...ids, restored: false, reason, attempts, ...(gaveUp ? { markedBad: true } : {}),
      ...(sqliteCause !== null ? { sqlite: sqliteCause } : {}), ...saved,
    };
  }

  // `to` started (it may have migrated the database) and never confirmed: restore.
  if (sqliteCause !== null) {   // the state changed since rollbackPending looked: never without SQLite
    log(`${label}: the SQLite module cannot be loaded; putting the database back needs it - nothing changed, will try again`);
    return { rolledBack: false, reason: 'sqlite_unavailable', detail: sqliteCause, ...ids };
  }
  const live = L.dbFile;
  const liveName = path.basename(live);
  const copyName = path.basename(String(p.backup || 'the database copy'));
  let rs = readRestore(p, when);
  const inBackups = (name) => (name ? path.join(L.backupsDir, name) : null);
  /** The aside this rollback took and recorded, if it is still there. */
  const keptAside = () => {
    const a = inBackups(rs.aside);
    return a && rs.live && lexists(a) ? a : null;
  };
  /** The orphan copies this rollback took and recorded, if all of them are still there. */
  const keptOrphans = () => {
    if (!rs.orphans) return null;
    const files = rs.orphans.map(inBackups);
    return files.every((o) => lexists(o)) ? files : null;
  };
  /**
   * aside: the aside of the last try, if kept; asides: every aside of this rollback still in
   * data\backups, the first first, when that is more than `aside` (a copy is renamed into its
   * name only once it is whole, so one that is there is complete).
   */
  const kept = () => {
    const a = keptAside();
    const o = keptOrphans();
    const all = (rs.asides || []).map(inBackups).filter((f) => lexists(f));
    const more = all.length > 1 || (all.length === 1 && all[0] !== a);
    return { ...(a ? { aside: a } : {}), ...(more ? { asides: all } : {}), ...(o ? { orphans: o } : {}) };
  };
  /** The asides kept, file names, for state.last: aside and asides as in kept(). */
  const lastAsides = (k) => ({
    ...(k.aside ? { aside: path.basename(k.aside) } : {}),
    ...(k.asides ? { asides: k.asides.map((a) => path.basename(a)) } : {}),
  });
  /** rs with a new aside name: added to rs.asides, never in place of an earlier one. */
  const withNewAside = (r) => {
    const name = path.basename(freeName(L.backupsDir, `rolled-back-${p.to}-${stamp(when)}`, '.db', DB_PARTS));
    return { ...r, aside: name, asides: [...new Set([...(r.asides || []), name])] };
  };
  const partBytes = () => {
    let n = 0;
    for (const ext of DB_PARTS) n += sizeOf(live + ext) || 0;
    return n;
  };
  const record = () => {   // throws
    s.pending = { ...p, restore: rs };
    writeState(L.stateFile, s, { fsImpl, log });
  };
  const recordOr = (what) => {
    try { record(); return null; } catch (e) {
      log(`${label}: cannot record ${what} in update-state.json (${why(e)}) - will try again`);
      return { rolledBack: false, reason: 'state_write_failed', detail: why(e), ...ids };
    }
  };
  const inUse = (detail, tail = 'nothing changed') => {
    log(`${label}: ${detail} - ${tail}, will try again`);
    return { rolledBack: false, reason: 'db_in_use', detail, ...ids };
  };
  const noRoom = (detail) => {
    log(`${label}: ${detail} - nothing changed, will try again`);
    return { rolledBack: false, reason: 'no_space', detail, ...ids };
  };
  const roomFor = (bytes) => {
    const free = freeBytes(L.root);
    const need = bytes + DB_SPACE_MARGIN;
    return Number.isFinite(free) && free < need ? `${mb(free)} MB free, ${mb(need)} MB needed` : null;
  };
  // Back on `from` without restoring: the database is kept as it is and `to` is bad.
  const keepDatabase = (reason, lastReason) => {
    const failed = repoint(false);
    if (failed) return failed;
    const k = kept();
    if (!s.bad.includes(p.to)) s.bad.push(p.to);
    withAttempts(s, p.to, 0);
    s.pending = null;
    s.last = { ok: false, from: p.from, to: p.to, at: when.toISOString(), reason: lastReason, ...lastAsides(k) };
    const saved = save();
    log(`rolled back ${p.to} -> ${p.from} without restoring the database (${lastReason}); ${p.to} marked bad`);
    return {
      rolledBack: true, ...ids, restored: false, reason, ...(k.aside ? { aside: k.aside } : {}), ...(k.asides ? { asides: k.asides } : {}), ...saved,
    };
  };
  // The live file cannot be read by SQLite: keep checked byte copies, change nothing else,
  // keep the switch pending (nothing starts) and leave it to a person. Never gives up.
  const liveDamaged = (detail) => {
    const warn = (more) => log(`${label}: WARNING ${liveName} cannot be read as a database (${detail}); ${more}. `
      + `Nothing is started and nothing is changed - it needs a person (the copy taken before the switch is ${copyName})`);
    const have = rs.damaged ? keptAside() : null;
    let match = false;
    try { match = !!have && copiesMatch(live, have); } catch { /* cannot be compared now: copies are taken again */ }
    if (match) {
      warn(`its byte-for-byte copies are kept as ${path.basename(have)}`);
      return { rolledBack: false, reason: 'live_damaged', detail, aside: have, ...ids };
    }
    rs = { ...withNewAside(without(rs, 'live', 'restored')), damaged: true };
    const stop = recordOr(`that ${liveName} is damaged`);
    if (stop) return stop;
    const a = inBackups(rs.aside);
    const short = roomFor(partBytes());
    if (short) {
      warn(`no room for byte-for-byte copies of it (${short})`);
      return { rolledBack: false, reason: 'live_damaged', detail: `${detail}; no room for copies (${short})`, ...ids };
    }
    // fingerprint reads every byte: a read error (EIO, or EBUSY from a program that holds a file
    // unshared) means the copies are not made, and it stays live_damaged (recorded above)
    let fp;
    let same;
    let copied = false;
    try {
      fp = fingerprint(live);
      copyAside(live, a);
      copied = true;
      same = sameFingerprint(fp, fingerprint(live));
    } catch (e) {
      warn(copied ? `its byte-for-byte copies (${path.basename(a)}) could not be checked (${errText(e)})`
        : `its byte-for-byte copies could not be made (${errText(e)})`);
      return { rolledBack: false, reason: 'live_damaged', detail: `${detail}; copies ${copied ? 'not checked' : 'not made'} (${errText(e)})`, ...ids };
    }
    if (!same) {
      return inUse(`${liveName} changed while it was copied`, `the copy stays as ${path.basename(a)} and a new one is taken`);
    }
    rs = { ...rs, live: fp };
    const stop2 = recordOr(`the copies of the damaged ${liveName}`);
    if (stop2) return stop2;
    warn(`byte-for-byte copies of easymed.db, -wal and -journal are kept (checked) as ${path.basename(a)}`);
    return { rolledBack: false, reason: 'live_damaged', detail, aside: a, ...ids };
  };
  const giveUp = () => {
    log(`${label}: the restore failed ${rs.failures} times; ${liveName} is readable and is kept as it is`);
    return keepDatabase('restore_gave_up', `the database could not be restored (${MAX_RESTORE_FAILURES} tries)`);
  };
  // A failure that counts towards MAX_RESTORE_FAILURES, at most one per RESTORE_FAILURE_GAP_MS.
  const fail = (detail) => {
    const last = rs.lastFailureAt ? Date.parse(rs.lastFailureAt) : NaN;
    if (Number.isFinite(last) && Math.abs(when.getTime() - last) < RESTORE_FAILURE_GAP_MS) {
      log(`${label}: ${detail} - not counted (the last counted failure was less than ${RESTORE_FAILURE_GAP_MS / 60000} minutes ago; ${rs.failures} of ${MAX_RESTORE_FAILURES}), will try again`);
      return { rolledBack: false, reason: 'restore_failed', detail, failures: rs.failures, counted: false, ...ids };
    }
    rs = { ...rs, failures: rs.failures + 1, lastFailureAt: when.toISOString() };
    log(`${label}: ${detail} - try ${rs.failures} of ${MAX_RESTORE_FAILURES}`);
    try { record(); } catch (e) {
      log(`${label}: cannot record the failure in update-state.json (${why(e)}) - will try again`);
      return { rolledBack: false, reason: 'restore_failed', detail, failures: rs.failures, stateSaved: false, ...ids };
    }
    if (rs.failures >= MAX_RESTORE_FAILURES) {
      const li = inspectLive(live);
      if (li.state === 'busy') return inUse(`another process has ${liveName} open`);
      if (li.state === 'damaged') return liveDamaged(li.code || li.detail);
      if (readable(li)) return giveUp();
      log(`${label}: ${liveName} is ${li.state === 'ok' ? 'empty' : (li.state === 'absent' ? 'missing' : 'not readable')} - not giving up on the restore, it needs a person`);
    }
    return { rolledBack: false, reason: 'restore_failed', detail, failures: rs.failures, ...ids };
  };
  const succeed = () => {
    const failed = repoint(true);
    if (failed) return failed;
    const k = kept();
    const attempts = startTries(s, p.to) + 1;
    const markedBad = attempts >= MAX_STARTED_ATTEMPTS;
    if (markedBad && !s.bad.includes(p.to)) s.bad.push(p.to);
    withAttempts(s, p.to, markedBad ? 0 : attempts);
    s.pending = null;
    s.last = {
      ok: false, from: p.from, to: p.to, at: when.toISOString(),
      reason: markedBad ? `started but never confirmed (${MAX_STARTED_ATTEMPTS} tries)` : 'started but never confirmed',
      ...lastAsides(k),
      ...(k.orphans ? { orphans: k.orphans.map((o) => path.basename(o)) } : {}),
    };
    const saved = save();
    const [first, ...later] = (k.asides || (k.aside ? [k.aside] : [])).map((a) => path.basename(a));
    log(`rolled back ${p.to} -> ${p.from}, database restored from ${copyName}`
      + (first ? ` (the one ${p.to} left is kept as ${first}` + (later.length ? `; copies from later tries: ${later.join(', ')}` : '') + ')' : '')
      + `; try ${attempts} of ${MAX_STARTED_ATTEMPTS}` + (markedBad ? `, ${p.to} marked bad` : ''));
    return { rolledBack: true, ...ids, restored: true, ...k, attempts, ...(markedBad ? { markedBad: true } : {}), ...saved };
  };

  try {
    if (rs.restored) {
      // before inspectLive: a program holding easymed.db unshared shows here first, as a read error
      let look;
      try { look = fingerprint(live); } catch (e) {
        if (e && (e.code === 'EBUSY' || e.code === 'EPERM')) return inUse(`${liveName} cannot be read now (${errText(e)})`);
        throw e;
      }
      if (sameFingerprint(rs.restored, look)) {
        log(`${label}: ${liveName} was restored by an earlier try; moving current`);
        return succeed();
      }
    }

    // 1. side files without their main file: copied before SQLite opens anything
    const mainSize = sizeOf(live);
    const orphanBytes = (sizeOf(live + '-wal') || 0) + (sizeOf(live + '-journal') || 0);
    if (!mainSize && orphanBytes > 0) {
      const have = keptOrphans();
      if (!(have && orphansMatch(live, have))) {
        const short = roomFor(orphanBytes);
        if (short) return noRoom(short);
        const exts = Object.keys(ORPHAN_SUFFIX).filter((ext) => sizeOf(live + ext) !== null);
        const stem = freeName(L.backupsDir, `rolled-back-${p.to}-${stamp(when)}`, '', Object.values(ORPHAN_SUFFIX));
        rs = { ...rs, orphans: exts.map((ext) => path.basename(stem) + ORPHAN_SUFFIX[ext]) };
        const stop = recordOr('the copies of the side files');
        if (stop) return stop;
        try { copyOrphans(live, stem, exts); } catch (e) {
          if (e && e.code === 'ENOSPC') return noRoom(`no room for the side files (${errText(e)})`);
          return fail(`cannot copy the -wal/-journal of ${liveName} aside (${errText(e)})`);
        }
        log(`${label}: ${liveName} is ${mainSize === null ? 'missing' : 'empty'} but has a -wal/-journal; byte-for-byte copies kept as ${rs.orphans.join(', ')} `
          + '(no main file beside them: copy them elsewhere and rename them before opening them with SQLite)');
      }
    }

    // 2. in use? readable? (writes nothing itself). A damaged file is never started on.
    const li = inspectLive(live);
    if (li.state === 'busy') return inUse(`another process has ${liveName} open`);
    if (li.state === 'damaged') return liveDamaged(li.code || li.detail);
    if (rs.failures >= MAX_RESTORE_FAILURES && readable(li)) return giveUp();

    // 3. the copy
    const b = inspectBackup(L, p.backup, fsImpl);
    if (b.kind === 'error') return fail(`cannot look at ${path.basename(b.file)} (${why(b.error)})`);
    if (b.kind === 'none') return keepDatabase('no_copy', `no usable database copy: ${b.why}`);
    const bc = checkCopy(b.file);
    if (!bc.ok && bc.damaged) return keepDatabase('bad_backup', `the database copy ${path.basename(b.file)} is damaged (${bc.detail})`);
    if (!bc.ok && bc.busy) return inUse(`${path.basename(b.file)} is locked by another process`);
    if (!bc.ok) return fail(`cannot read ${path.basename(b.file)} (${bc.detail})`);

    // 4. what live is
    if (li.state === 'error') return fail(`cannot open ${liveName} (${li.detail})`);
    let fp = fingerprint(live);
    if (!readable(li)) {
      // missing, or a database with no pages: nothing to keep aside, restore straight into it
      const short = roomFor(b.size);
      if (short) return noRoom(short);
      rs = without(rs, 'damaged');
      const stop = recordOr('the restore');
      if (stop) return stop;
      log(`${label}: ${liveName} is ${li.state === 'absent' ? 'missing' : 'empty'}; nothing to keep aside, restoring into it`);
    } else {
      const a0 = keptAside();
      const reuse = !!a0 && !rs.damaged && sameFingerprint(rs.live, fp);

      // 5. space: the aside + the restore + margin
      const liveBytes = partBytes();
      const short = roomFor((reuse ? 0 : liveBytes) + Math.max(liveBytes, b.size));
      if (short) return noRoom(short);

      // 6. the restore is on disk before anything is copied
      if (!reuse) {
        const a = inBackups(rs.aside);
        if (rs.damaged) log(`${label}: ${liveName} is readable again; its byte-for-byte copies stay as ${rs.aside}`);
        if (!a || DB_PARTS.some((ext) => lexists(a + ext))) rs = withNewAside(rs);   // never pair or overwrite an older aside
        rs = without(rs, 'live', 'damaged');
      }
      const stop = recordOr('the restore');
      if (stop) return stop;

      // 7. the database being replaced is kept aside (copied: the live files stay where they are)
      if (!reuse) {
        const a = inBackups(rs.aside);
        const snap = await snapshotImpl(live, a, { log });
        if (!snap.ok) {
          const code = sqliteCode(snap);
          if (snap.reason === 'no_space') return noRoom(`no room to keep ${liveName} aside (${snap.detail})`);
          if (/^SQLITE_(BUSY|LOCKED)/.test(code)) return inUse(`${liveName} is locked by another process (${snap.detail})`);
          // damage: SQLite says NOTADB / CORRUPT, or quick_check of the copy failed (check_failed
          // without a code). check_failed with any other code (CANTOPEN, I/O) is counted.
          if (/^SQLITE_(NOTADB|CORRUPT)/.test(code) || (snap.reason === 'check_failed' && !code)) {
            return liveDamaged(`its copy failed: ${snap.reason}: ${snap.detail}`);
          }
          return fail(`cannot keep ${liveName} aside (${snap.reason}: ${snap.detail})`);
        }
        if (!sameFingerprint(fp, fingerprint(live))) {
          return inUse(`${liveName} changed while it was copied`, `the copy stays as ${path.basename(a)} and a new one is taken`);
        }
        rs = { ...rs, live: fp };
        const stop2 = recordOr('the copy kept aside');
        if (stop2) return stop2;
      }
      fp = rs.live;
    }

    // 8. the copy goes back into the live file, if live is still what was looked at
    const r = await restoreImpl(b.file, live, { log, expect: fp });
    if (!r.ok) {
      if (r.reason === 'busy') return inUse(`cannot restore ${path.basename(b.file)}: ${r.detail}`, `${liveName} is unchanged`);
      return fail(`cannot restore ${path.basename(b.file)} (${r.reason}: ${r.detail})`);
    }
    try {
      rs = { ...rs, restored: fingerprint(live) };
      record();
    } catch (e) {
      log(`${label}: restored, but cannot note that in update-state.json (${why(e)})`);
    }
  } catch (e) {
    return fail(`unexpected error (${why(e)})`);
  }

  // 9. current, then one state write
  return succeed();
}

/**
 * The server is starting: call BEFORE openDb, whatever version it is. If a switch to
 * `running` is pending, records pending.startedAt: from then on a rollback restores the
 * database copy (this version may migrate it). Never throws.
 *   { ok:true }                 recorded (or recorded by an earlier start)
 *   { ok:true, nothing:true }   no pending switch to `running`: start normally
 *   { ok:false, reason }        do not start: 'no_running' | 'state_unreadable' |
 *                               'rollback_in_progress' (a rollback of the pending switch has
 *                               begun, whichever version is starting: the launcher must
 *                               finish it first) | 'rollback_needed' (running is `from` while
 *                               `to` had started: the database copy must be restored first) |
 *                               'not_current' (current is not `running`) |
 *                               'state_write_failed'
 */
export function markStarted({ L, running, log = noop, now = () => new Date(), fsImpl = fs }) {
  if (!isPlainVersion(running)) return { ok: false, reason: 'no_running' };
  let s;
  try { s = readState(L.stateFile, log); } catch (e) {
    log(`start: cannot read update-state.json (${why(e)})`);
    return { ok: false, reason: 'state_unreadable' };
  }
  const p = s.pending;
  if (p && p.restore) {
    log(`start ${running}: a rollback of the switch ${p.from} -> ${p.to} has begun - it must finish first`);
    return { ok: false, reason: 'rollback_in_progress' };
  }
  if (p && running === p.from && p.startedAt) {
    log(`start ${running}: ${p.to} had started and was never confirmed - the launcher must restore the database copy first`);
    return { ok: false, reason: 'rollback_needed' };
  }
  if (!p || p.to !== running) return { ok: true, nothing: true };
  const cur = readCurrent(L);
  if (cur !== running) {
    log(`start ${running}: current is ${cur || 'missing'}, not ${running}`);
    return { ok: false, reason: 'not_current' };
  }
  if (p.startedAt) return { ok: true };
  s.pending = { ...p, startedAt: now().toISOString() };
  try { writeState(L.stateFile, s, { fsImpl, log }); } catch (e) {
    log(`start ${running}: cannot write update-state.json (${why(e)})`);
    return { ok: false, reason: 'state_write_failed' };
  }
  log(`${running} is starting; the switch from ${p.from} is not confirmed yet`);
  return { ok: true };
}

/**
 * The server is about to serve: call after openDb/migrate and BEFORE the LIS listener,
 * the bots and HTTP listen. Unless this returns confirmed:true or nothing:true, the
 * server must not serve: try again briefly, then exit. Never throws.
 * running (required): the version this server runs (its own package.json).
 *   { confirmed:true, from, to }       running === to and current === to: the switch is final
 *   { confirmed:false, nothing:true }  no pending switch
 *   { confirmed:false, stale:true }    running === from and current === from, and `to` never
 *                                      started (no startedAt, no restore begun): the switch
 *                                      never took effect. Dropped; `to` is not marked bad.
 *   { confirmed:false, reason }        'no_running' | 'state_unreadable' | 'state_write_failed' |
 *                                      'rollback_needed' (running === from and current === from,
 *                                      but `to` had started or a restore has begun: the entry is
 *                                      kept, the launcher's rollbackPending restores the copy) |
 *                                      'rollback_in_progress' (a restore has begun) |
 *                                      'not_linked' (current is missing; with running === from and
 *                                      `to` never started the entry is marked neverLinked, so no
 *                                      rollback restores the copy over this server's work; if `to` had
 *                                      started it is kept as it is, for the rollback to restore) | 'not_current' (current is another
 *                                      version) | 'not_running_to' (running is neither from nor to)
 */
export function confirmPending({ L, running, log = noop, now = () => new Date(), fsImpl = fs }) {
  if (!isPlainVersion(running)) return { confirmed: false, reason: 'no_running' };
  let s;
  try { s = readState(L.stateFile, log); } catch (e) {
    log(`confirm: cannot read update-state.json (${why(e)}) - will try again`);
    return { confirmed: false, reason: 'state_unreadable' };
  }
  const p = s.pending;
  if (!p) return { confirmed: false, nothing: true };
  const cur = readCurrent(L);
  const write = () => {
    try { writeState(L.stateFile, s, { fsImpl, log }); return true; } catch (e) {
      log(`confirm: cannot write update-state.json (${why(e)}) - will try again`);
      return false;
    }
  };

  if (running === p.from && cur === p.from) {
    if (p.startedAt || p.restore) {
      // `to` ran (and may have migrated the database) but current is back on `from`
      // without a finished rollback: the copy must still be restored. Not serving.
      log(`confirm ${running}: ${p.to} had started and its rollback has not finished - not serving, the launcher restores the database copy`);
      return { confirmed: false, reason: 'rollback_needed' };
    }
    // The switch never took effect (`to` never started): nothing to undo.
    s.pending = null;
    if (!write()) return { confirmed: false, stale: true, reason: 'state_write_failed' };
    log(`switch to ${p.to} never took effect; running ${cur}`);
    return { confirmed: false, stale: true };
  }
  if (p.restore) {
    log(`confirm ${running}: a rollback of the switch to ${p.to} has begun - the launcher must finish it`);
    return { confirmed: false, reason: 'rollback_in_progress' };
  }
  if (running === p.from) {
    if (cur === null && p.startedAt) {
      // `to` ran: the copy must still be restored. Kept as it is for the launcher.
      log(`confirm ${running}: current is missing and ${p.to} had started - not serving, kept for the launcher's rollback`);
      return { confirmed: false, reason: 'not_linked' };
    }
    if (cur === null) {
      // Keep it, so the launcher relinks `from`; marked so that no rollback restores the
      // copy over this server's work.
      log(`confirm: the switch to ${p.to} never took effect (this server runs ${p.from}) and current is missing - kept for the launcher to relink ${p.from}; the database copy will not be restored`);
      if (!p.neverLinked && !markNeverLinked(L, s, fsImpl, log, 'confirm')) return { confirmed: false, reason: 'state_write_failed' };
      return { confirmed: false, reason: 'not_linked' };
    }
    log(`confirm ${running}: current is ${cur} - not serving`);
    return { confirmed: false, reason: 'not_current' };
  }
  if (running !== p.to) {
    log(`confirm ${running}: the pending switch is ${p.from} -> ${p.to} - not serving`);
    return { confirmed: false, reason: 'not_running_to' };
  }
  if (cur === null) {
    log(`confirm ${running}: current is missing - not serving, kept for the launcher`);
    return { confirmed: false, reason: 'not_linked' };
  }
  if (cur !== p.to) {
    log(`confirm ${running}: current is ${cur} - not serving`);
    return { confirmed: false, reason: 'not_current' };
  }
  s.pending = null;
  withAttempts(s, p.to, 0);
  s.last = { ok: true, from: p.from, to: p.to, at: now().toISOString() };
  if (!write()) return { confirmed: false, reason: 'state_write_failed' };
  log(`confirmed ${p.to}`);
  return { confirmed: true, from: p.from, to: p.to };
}

/** server\index.js first, so a folder that cannot be deleted completely is never "usable" again. */
async function removeVersionDir(dir) {
  await fs.promises.rm(path.join(dir, 'server', 'index.js'), { force: true });
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 2 });
}

/**
 * Keep current + the 2 newest older versions that are not bad (a version in state.bad never
 * takes the place of a good one: the launchers' fallback tool and recover.cmd go back to a
 * good one), newer staged (not bad) versions, and a pending switch's from/to, bad or not;
 * keep the 3 newest before-*.db backups (by the stamp in the name) and a
 * pending switch's backup, and likewise the 3 newest before-*.db.unused. Also removes,
 * after a day, what a killed copy left in data\backups (*.tmp-<hex> files, empty
 * before-*.db placeholders). rolled-back-*.db (asides) and rolled-back-*.wal-orphan /
 * .journal-orphan (the only copies of side files a restore replaced) are never removed.
 * Nothing is removed if current is broken or the state cannot be read. Never throws.
 * @returns {Promise<{versions:string[], backups:string[]}>}
 */
export async function prune({ L, log = noop, now = Date.now }) {
  const removed = { versions: [], backups: [] };
  const cur = readCurrent(L);
  if (!cur) { log('prune: current is missing or broken - nothing removed'); return removed; }
  let s;
  try { s = readState(L.stateFile, log); } catch (e) {
    log(`prune: cannot read update-state.json (${why(e)}) - nothing removed`);
    return removed;
  }
  const keep = new Set([cur]);
  const all = listVersions(L);
  for (const v of all) {
    if (keep.size >= KEEP_VERSIONS) break;
    if (compareVersions(v, cur) < 0 && !s.bad.includes(v)) keep.add(v);   // an older bad one is removed below
  }
  if (s.pending) { keep.add(s.pending.from); keep.add(s.pending.to); }
  for (const v of all) {
    if (keep.has(v)) continue;
    if (compareVersions(v, cur) > 0 && !s.bad.includes(v)) continue;   // staged, waiting for the window
    const dir = path.join(L.versionsDir, v);
    if (isCurrentTarget(L, dir)) continue;
    try { await removeVersionDir(dir); removed.versions.push(v); log(`removed old version ${v}`); } catch { /* next time */ }
  }
  const keepBackup = s.pending ? resolveBackup(L, s.pending.backup).file : null;
  await removeLeftovers(L, keepBackup, removed, now);
  await pruneBackups(L, /^before-.+\.db$/i, keepBackup, removed);
  await pruneBackups(L, /^before-.+\.db\.unused$/i, keepBackup && keepBackup + '.unused', removed);
  return removed;
}

const STAMP_IN_NAME = /-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(?:-(\d+))?\.db(?:\.unused)?$/i;

/** When a backup was made: the stamp in its name (a -2, -3 suffix is later), else its mtime. */
function backupTime(dir, name) {
  const m = STAMP_IN_NAME.exec(name);
  if (m) {
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
    if (Number.isFinite(t)) return t + (m[6] ? Number(m[6]) : 1);
  }
  return fs.statSync(path.join(dir, name)).mtimeMs;
}

/** Keep the KEEP_BACKUPS newest files in data\backups matching re, and never `keepFile`. */
async function pruneBackups(L, re, keepFile, removed) {
  let files = [];
  try {
    files = fs.readdirSync(L.backupsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && re.test(d.name))
      .map((d) => ({ n: d.name, t: backupTime(L.backupsDir, d.name) }))
      .sort((a, b) => b.t - a.t);
  } catch { /* no backups yet */ }
  for (const b of files.slice(KEEP_BACKUPS)) {
    const f = path.join(L.backupsDir, b.n);
    if (keepFile && samePath(f, keepFile)) continue;
    try { await fs.promises.rm(f, { force: true }); removed.backups.push(b.n); } catch { /* next time */ }
  }
}

/** Files a killed copy left behind, older than a day: <name>.tmp-<hex>[-journal|-wal|-shm], empty before-*.db. */
async function removeLeftovers(L, keepFile, removed, now) {
  let entries = [];
  try { entries = fs.readdirSync(L.backupsDir, { withFileTypes: true }); } catch { return; }
  for (const d of entries) {
    if (!d.isFile()) continue;
    const f = path.join(L.backupsDir, d.name);
    try {
      const st = fs.statSync(f);
      if (now() - st.mtimeMs < LEFTOVER_MS) continue;
      const tmp = /\.db\.tmp-[0-9a-f]{12}(?:-journal|-wal|-shm)?$/i.test(d.name);
      const placeholder = /^before-.+\.db$/i.test(d.name) && st.size === 0 && !(keepFile && samePath(f, keepFile));
      if (!tmp && !placeholder) continue;
      await fs.promises.rm(f, { force: true });
      removed.backups.push(d.name);
    } catch { /* next time */ }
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
  if (!isPlainVersion(version)) return '';
  try { return fs.readFileSync(path.join(L.versionsDir, version, 'RELEASE_NOTES.md'), 'utf8').trim().slice(0, 1000); } catch { return ''; }
}
