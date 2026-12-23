import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

// UPDATER_V1 — copies of the clinic database through SQLite's own backup API.
// The live database files are never renamed, moved, truncated or deleted here: a
// snapshot or a byte copy only reads them, and a restore writes into the main file as
// one SQLite transaction (a kill midway leaves it as it was, after SQLite's recovery).
// The functions that copy or restore never throw; they return { ok, reason, detail, code }.
// better-sqlite3 is loaded on first use (sqlite()), never at import: when its native file
// cannot be loaded (an antivirus quarantines or locks the unsigned better_sqlite3.node, or it
// is damaged), everything that imports this file still loads, a rollback that touches no
// database still runs, and every function here fails with code SQLITE_UNAVAILABLE (nothing
// written; restoreDb says restore_failed, never bad_backup).

const noop = () => {};
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const SIDE_FILES = ['-wal', '-journal'];
const PARTS = ['', ...SIDE_FILES];
// Pages per backup step for a snapshot: the whole database in one step, so a writer that
// commits meanwhile cannot make the copy start over and over.
const SNAPSHOT_STEP_PAGES = 1 << 30;
export const SNAPSHOT_DEADLINE_MS = 10 * 60 * 1000;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const why = (e) => (e && (e.code ? `${e.code}: ${e.message}` : e.message)) || String(e);
const codeOf = (e) => String((e && e.code) || '');
const isFull = (e) => /^(SQLITE_FULL|ENOSPC)/.test(codeOf(e)) || /disk is full|ENOSPC/i.test(String(e && e.message));
const isBusy = (e) => /^SQLITE_(BUSY|LOCKED)/.test(codeOf(e));
/** SQLite says the file is not a database, or a damaged one. BUSY, CANTOPEN, I/O errors are not damage. */
const isDamage = (e) => /^SQLITE_(NOTADB|CORRUPT)/.test(codeOf(e));
const absent = (e) => e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

const requireHere = createRequire(import.meta.url);
const realLoader = () => requireHere('better-sqlite3');
let loader = realLoader;
let Sqlite = null;   // cached once it works; a failure is not (the file may come back)

/**
 * The better-sqlite3 class, loaded on first use and checked with an in-memory open (it loads
 * its native file only then). Throws Error { code:'SQLITE_UNAVAILABLE', cause } when either fails.
 */
export function sqlite() {
  if (Sqlite) return Sqlite;
  try {
    const D = loader();
    new D(':memory:').close();
    Sqlite = D;
    return D;
  } catch (e) {
    throw Object.assign(new Error(`the SQLite module cannot be loaded (${why(e)})`), { code: 'SQLITE_UNAVAILABLE', cause: e });
  }
}

/** null when SQLite can be used; else { code:'SQLITE_UNAVAILABLE', cause: the loader's error code, detail: for the log }. */
export function sqliteProblem() {
  try { sqlite(); return null; } catch (e) {
    return { code: 'SQLITE_UNAVAILABLE', cause: causeOf(e), detail: e.message };
  }
}

/** Tests only: load better-sqlite3 through `fn` (null: the real module). Returns the undo. */
export function setSqliteLoaderForTests(fn) {
  const before = { loader, Sqlite };
  loader = fn || realLoader;
  Sqlite = null;
  return () => { loader = before.loader; Sqlite = before.Sqlite; };
}

/** The loader's own error code (ERR_DLOPEN_FAILED, MODULE_NOT_FOUND...) - what a message may show. */
const causeOf = (e) => String((e && e.cause && e.cause.code) || (e && e.cause ? 'error' : codeOf(e)) || 'error');
const unavailable = (e) => codeOf(e) === 'SQLITE_UNAVAILABLE';
const open = (file, opts) => new (sqlite())(file, opts);

function closeQuietly(db) {
  if (!db) return;
  try { db.close(); } catch { /* already closed */ }
}

function lexists(p) {
  try { fs.lstatSync(p); return true; } catch (e) {
    if (absent(e)) return false;
    throw e;
  }
}

function renameRetrySync(src, dest, tries = 10) {
  for (let i = 1; ; i += 1) {
    try { fs.renameSync(src, dest); return; } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= tries) throw e;
      sleepSync(50 * i);   // antivirus still has the fresh file open
    }
  }
}

function fsyncFile(file) {
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** schema_migrations as one comparable string, or null if the table does not exist. */
function migrationRows(db) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!has) return null;
  return JSON.stringify(db.prepare('SELECT * FROM schema_migrations ORDER BY 1').all());
}

/** sha256 of a whole file, read in 1 MB pieces. */
function fileHash(file) {
  const h = createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function headHash(file) {
  const buf = Buffer.alloc(4096);
  const fd = fs.openSync(file, 'r');
  let n;
  try { n = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
  return createHash('sha256').update(buf.subarray(0, n)).digest('hex');
}

const sameBytes = (a, b) => fs.statSync(a).size === fs.statSync(b).size && fileHash(a) === fileHash(b);

let fingerprintRead = null;
/**
 * Tests only: fingerprint reads each whole file through fn(file, read), read() being the real
 * read (the sha256 of the file): to land a write, or an error, while it reads. null: the real
 * read. Returns the undo.
 */
export function setFingerprintReadForTests(fn) {
  const before = fingerprintRead;
  fingerprintRead = fn || null;
  return () => { fingerprintRead = before; };
}
const readForFingerprint = (file) => (fingerprintRead ? fingerprintRead(file, () => fileHash(file)) : fileHash(file));

/**
 * What the live database files look like now: size, mtime and the sha256 of ALL the bytes
 * of the main file and of its -wal, and the sha256 of the first 4096 bytes. A commit between
 * two looks changes bytes of the -wal or of the file, and the sha256 sees every byte; size,
 * mtime and the first 4096 bytes alone do not: a commit that adds no page leaves the sizes,
 * in WAL mode it leaves the first 4096 bytes (the change counter is not bumped), a -wal is
 * written again in place after a checkpoint, and NTFS stamps a write with a clock that moves
 * in ticks of up to ~16 ms, so a commit soon after another keeps the mtime.
 * The files are read one after the other, not in one moment, so a commit while they are read
 * can land in bytes already read (a -wal written again from its start), or the last connection
 * can close (the -wal checkpointed into the file and removed) after the file was read. So both
 * files are looked at (size, mtime) before any reading and again after all of it: if one moved,
 * came or went, its sha256 and the others' are null and the fingerprint never matches
 * (sameFingerprint), which the rollback treats as a change. Limit: a write during the reading,
 * into bytes already read and stamped in the same clock tick as the write the first look saw,
 * keeps every size and mtime and is not seen; before it copies or overwrites anything the
 * rollback looks only after inspectLive found no other connection. A whole read of the
 * database, as the copies themselves do; rollbacks only. Throws if a file cannot be looked at
 * or read (absent is null).
 */
export function fingerprint(livePath) {
  const files = [livePath, livePath + '-wal'];
  const stat = (p) => {
    try {
      const s = fs.lstatSync(p);
      return { size: s.size, mtimeMs: s.mtimeMs };
    } catch (e) {
      if (absent(e)) return null;
      throw e;
    }
  };
  let moved = false;
  const gone = (e) => { if (!absent(e)) throw e; moved = true; return null; };   // went away while it was read
  const first = files.map(stat);
  const sums = files.map((p, i) => {
    if (!first[i]) return null;
    try { return readForFingerprint(p); } catch (e) { return gone(e); }
  });
  let head = null;
  if (first[0]) { try { head = headHash(livePath); } catch (e) { gone(e); } }
  const last = files.map(stat);
  const same = (a, b) => (a === null || b === null ? a === b : a.size === b.size && a.mtimeMs === b.mtimeMs);
  if (!first.every((s, i) => same(s, last[i]))) moved = true;
  const part = (i) => {
    const s = first[i] || last[i];
    return s ? { size: s.size, mtimeMs: s.mtimeMs, sha256: moved ? null : sums[i] } : null;
  };
  return { main: part(0), wal: part(1), head };
}
/**
 * The same files, byte for byte. A part without its sha256 never matches: an older updater
 * recorded it, or the files moved while fingerprint read them (null).
 */
export function sameFingerprint(a, b) {
  const part = (x, y) => (x === null || y === null ? x === y
    : !!x && !!y && x.size === y.size && x.mtimeMs === y.mtimeMs && typeof x.sha256 === 'string' && x.sha256 === y.sha256);
  return !!a && !!b && part(a.main, b.main) && part(a.wal, b.wal) && a.head === b.head;
}

/**
 * Is anyone else using the live database, and can SQLite read it? Takes an exclusive
 * lock (locking_mode EXCLUSIVE + BEGIN EXCLUSIVE): refused while any other connection
 * has a WAL database open, even an idle one. Writes nothing itself, and an idle database
 * keeps its fingerprint. But opening it lets SQLite do the crash recovery any open does:
 * a -wal left by a crash is checkpointed into the file (on close), a hot -journal is
 * rolled back, and a -wal/-journal SQLite cannot use is removed. A rollback therefore
 * takes the fingerprint and the aside after this, never before.
 * Limit: an idle connection to a database in rollback-journal (DELETE) mode holds no
 * lock and cannot be seen.
 *   { state:'absent' } | { state:'ok', mode, pages } (pages 0: an empty database, e.g. a
 *   0-byte file, or one whose hot -journal SQLite has just rolled back) | { state:'busy', detail } |
 *   { state:'damaged', code?, detail } (NOTADB / CORRUPT, or quick_check failed) |
 *   { state:'error', code, detail } (anything else: CANTOPEN, I/O, permissions)
 */
function probeLive(livePath, { quickCheck = false } = {}) {
  try { fs.lstatSync(livePath); } catch (e) {
    if (absent(e)) return { state: 'absent' };
    return { state: 'error', code: codeOf(e), detail: why(e) };
  }
  let db = null;
  try {
    db = open(livePath, { fileMustExist: true, timeout: 0 });
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE');
    let mode;
    try {
      mode = db.pragma('journal_mode', { simple: true });
      if (quickCheck) {
        const qc = db.pragma('quick_check', { simple: true });
        if (qc !== 'ok') return { state: 'damaged', detail: `quick_check: ${qc}` };
      } else {
        db.prepare('SELECT COUNT(*) FROM sqlite_master').get();   // reads the header
      }
    } finally {
      try { db.exec('ROLLBACK'); } catch { /* closing ends it */ }
    }
    // after the transaction (still locked: locking_mode EXCLUSIVE): inside it an empty file counts 1 page
    return { state: 'ok', mode, pages: db.pragma('page_count', { simple: true }) };
  } catch (e) {
    if (isBusy(e)) return { state: 'busy', code: codeOf(e), detail: 'another connection has the database open' };
    if (isDamage(e)) return { state: 'damaged', code: codeOf(e), detail: why(e) };
    return { state: 'error', code: codeOf(e), detail: why(e) };
  } finally {
    closeQuietly(db);
  }
}

/** probeLive with a quick_check: what a rollback needs to know before it touches anything. */
export function inspectLive(livePath) {
  return probeLive(livePath, { quickCheck: true });
}

/**
 * probeLive without the quick_check (only the header is read: cheap for a big database):
 * the server's start check (runtime.js startDataProblem) asks "does SQLite see 0 pages, or
 * a file that is not a database?" before openDb could turn either into a new empty one.
 */
export function peekLive(livePath) {
  return probeLive(livePath);
}

/**
 * Has another connection the live database open (a running server)? The exclusive check of
 * inspectLive without its quick_check: cheap even for a big database (only the header is
 * read). False for a missing, idle, damaged or unopenable file: those are not "in use".
 * Same limit as probeLive: an idle connection in rollback-journal (DELETE) mode is not seen.
 * True when SQLite cannot be loaded: nothing can be told, so nothing may switch under it.
 */
export function liveInUse(livePath) {
  const p = probeLive(livePath);
  return p.state === 'busy' || p.code === 'SQLITE_UNAVAILABLE';   // cannot tell: in use (fail safe)
}

/**
 * A database copy as SQLite sees it (read-only open, quick_check, at least one page).
 * @returns {{ok:true, pages:number} | {ok:false, damaged:boolean, busy:boolean, code:string, detail:string}}
 *   damaged: NOTADB / CORRUPT / quick_check failed / empty. Anything else (CANTOPEN, BUSY,
 *   I/O) may pass: not damaged.
 */
export function checkCopy(file) {
  let db = null;
  try {
    db = open(file, { readonly: true, fileMustExist: true });
    const qc = db.pragma('quick_check', { simple: true });
    if (qc !== 'ok') return { ok: false, damaged: true, busy: false, code: '', detail: `quick_check: ${qc}` };
    const pages = db.pragma('page_count', { simple: true });
    if (!(pages > 0)) return { ok: false, damaged: true, busy: false, code: '', detail: 'the copy is empty' };
    return { ok: true, pages };
  } catch (e) {
    return { ok: false, damaged: isDamage(e), busy: isBusy(e), code: codeOf(e), detail: why(e) };
  } finally {
    closeQuietly(db);
  }
}

/**
 * A complete, checked, standalone copy of the database at srcPath, written to destPath.
 * src is opened normally (fileMustExist), so a -wal left by a crash is read too. The
 * copy is made in a unique temp file next to dest (<dest>.tmp-<hex>), in one backup
 * step (a writer committing meanwhile cannot make it start over), switched to
 * rollback-journal mode (a read-only open then leaves no -wal/-shm behind), checked with
 * PRAGMA quick_check, fsynced and renamed over dest. Gives up after deadlineMs
 * (copy_failed, detail 'deadline'). Never throws. progress (pages per step) and openCopy
 * (opens the temp copy again) are for tests.
 * check_failed means damage only: quick_check of the copy is not 'ok', or SQLite says the
 * copy is NOTADB / CORRUPT. Any other error opening the temp copy again (CANTOPEN, I/O,
 * EPERM, an antivirus holding it) is copy_failed.
 * @returns {Promise<{ok:true, bytes:number} | {ok:false, reason:'open_failed'|'copy_failed'|'check_failed'|'no_space', detail:string, code:string}>}
 */
export async function snapshotDb(srcPath, destPath, {
  log = noop, progress, deadlineMs = SNAPSHOT_DEADLINE_MS, now = Date.now,
  openCopy = (file) => open(file, { fileMustExist: true }),
} = {}) {
  const tmp = `${destPath}.tmp-${randomBytes(6).toString('hex')}`;
  const deadlineAt = now() + deadlineMs;
  let src = null;
  let out = null;
  let done = false;
  const fail = (reason, detail, code = '') => {
    log(`database copy to ${destPath} failed: ${reason} (${detail})`);
    return { ok: false, reason, detail, code };
  };
  const failWith = (reason, e) => fail(isFull(e) ? 'no_space' : reason, e && e.code === 'DEADLINE' ? 'deadline' : why(e), codeOf(e));
  try {
    let pages;
    try {
      src = open(srcPath, { fileMustExist: true });
      src.pragma('schema_version', { simple: true });   // reads the header: "not a database" shows here
      pages = src.pragma('page_count', { simple: true });
    } catch (e) {
      return failWith('open_failed', e);
    }
    if (!(pages > 0)) return fail('open_failed', 'the database is empty');
    const step = (info) => {
      if (now() > deadlineAt) throw Object.assign(new Error('deadline'), { code: 'DEADLINE' });
      return progress ? progress(info) : SNAPSHOT_STEP_PAGES;
    };
    let res;
    try {
      res = await src.backup(tmp, { progress: step });
    } catch (e) {
      return failWith('copy_failed', e);
    }
    // better-sqlite3 reports {totalPages: 0} and copies nothing when the first step is busy
    if (!res || !(res.totalPages > 0)) return fail('copy_failed', 'nothing was copied: the database is locked', 'SQLITE_BUSY');
    closeQuietly(src);
    src = null;
    try {
      out = openCopy(tmp);
      out.pragma('journal_mode = DELETE');
      const qc = out.pragma('quick_check', { simple: true });
      if (qc !== 'ok') return fail('check_failed', `quick_check: ${qc}`);
    } catch (e) {
      return failWith(isDamage(e) ? 'check_failed' : 'copy_failed', e);   // not our temp copy's damage: a retry
    } finally {
      closeQuietly(out);
      out = null;
    }
    try {
      fsyncFile(tmp);
      renameRetrySync(tmp, destPath);
      done = true;
      return { ok: true, bytes: fs.statSync(destPath).size };
    } catch (e) {
      return failWith('copy_failed', e);
    }
  } catch (e) {
    return failWith('copy_failed', e);
  } finally {
    closeQuietly(src);
    closeQuietly(out);
    if (!done) {
      for (const ext of ['', '-journal', '-wal', '-shm']) {
        try { fs.rmSync(tmp + ext, { force: true }); } catch { /* removed by prune later */ }
      }
    }
  }
}

/**
 * Put the copy at backupPath into livePath, in place: the live file stays the same
 * file. The caller checks the copy first (checkCopy: quick_check); this only opens it
 * read-only for its page count and schema_migrations rows. Order: open the copy -> no
 * other connection on live (probeLive; it cannot see an idle connection to a
 * rollback-journal database, which is why the result is always left in WAL mode) ->
 * `expect` (a fingerprint) still matches live, right before the copy starts -> backup
 * into live (one SQLite transaction: a kill midway leaves live as it was, after SQLite's
 * recovery) -> open live, quick_check, same page count and same schema_migrations rows
 * as the copy -> WAL mode if it was new or in another mode. Never throws.
 * `busy`: another process holds live, or live changed (`expect`); nothing changed.
 * progress is passed to better-sqlite3's backup (tests).
 * @returns {Promise<{ok:true} | {ok:false, reason:'bad_backup'|'busy'|'restore_failed'|'check_failed', detail:string, code:string}>}
 */
export async function restoreDb(backupPath, livePath, { log = noop, progress, expect } = {}) {
  let bk = null;
  let live = null;
  const fail = (reason, detail, code = '') => {
    log(`database restore from ${backupPath} failed: ${reason} (${detail})`);
    return { ok: false, reason, detail, code };
  };
  try {
    let pages;
    let rows;
    try {
      bk = open(backupPath, { readonly: true, fileMustExist: true });
      pages = bk.pragma('page_count', { simple: true });
      rows = migrationRows(bk);
    } catch (e) {
      // SQLite itself missing says nothing about the copy: a retry, never bad_backup
      return fail(isBusy(e) ? 'busy' : unavailable(e) ? 'restore_failed' : 'bad_backup', why(e), codeOf(e));
    }
    if (!(pages > 0)) return fail('bad_backup', 'the backup is empty');

    const probe = probeLive(livePath);
    if (probe.state === 'busy') return fail('busy', probe.detail, probe.code);
    if (probe.state === 'damaged' || probe.state === 'error') return fail('restore_failed', probe.detail, probe.code);
    if (expect !== undefined) {
      let now;
      try { now = fingerprint(livePath); } catch (e) { return fail('restore_failed', why(e), codeOf(e)); }
      if (!sameFingerprint(expect, now)) return fail('busy', 'the database changed since it was looked at', 'CHANGED');
    }

    let res;
    try {
      res = await bk.backup(livePath, progress ? { progress } : undefined);
    } catch (e) {
      return fail(isBusy(e) ? 'busy' : 'restore_failed', why(e), codeOf(e));
    }
    // better-sqlite3 resolves {totalPages: 0} without copying anything when live is locked
    if (!res || res.totalPages !== pages) {
      return fail('busy', `${res ? res.totalPages : 0} of ${pages} pages copied: the database is locked`, 'SQLITE_BUSY');
    }

    try {
      live = open(livePath, { fileMustExist: true });
      const qc = live.pragma('quick_check', { simple: true });
      if (qc !== 'ok') return fail('check_failed', `quick_check: ${qc}`);
      const n = live.pragma('page_count', { simple: true });
      if (n !== pages) return fail('check_failed', `${n} pages, the backup has ${pages}`);
      if (migrationRows(live) !== rows) return fail('check_failed', 'schema_migrations differs from the backup');
    } catch (e) {
      return fail(isBusy(e) ? 'busy' : 'check_failed', why(e), codeOf(e));
    }
    try {
      if (live.pragma('journal_mode', { simple: true }) !== 'wal') live.pragma('journal_mode = WAL');
    } catch (e) {
      log(`restored ${livePath}, but could not switch it to WAL mode (${why(e)}); the server does that when it opens it`);
    }
    return { ok: true };
  } catch (e) {
    return fail('restore_failed', why(e), codeOf(e));
  } finally {
    closeQuietly(live);
    closeQuietly(bk);
  }
}

function copyDurable(src, dest) {
  fs.copyFileSync(src, dest);
  fsyncFile(dest);
}

/**
 * Byte-for-byte copies of the live database files (main, -wal, -journal) as <aside>,
 * <aside>-wal, <aside>-journal. All are copied under one temp name (<aside>.tmp-<hex>...),
 * each checked (size + sha256) against the live file, and renamed into place only then,
 * the main file last: <aside> exists only when every part is there. The live files are
 * only read. Throws on failure (temp files removed).
 */
export function copyAside(livePath, asidePath) {
  const tmp = `${asidePath}.tmp-${randomBytes(6).toString('hex')}`;
  const parts = PARTS.filter((ext) => lexists(livePath + ext));
  if (!parts.includes('')) throw Object.assign(new Error(`${livePath} is not there`), { code: 'ENOENT' });
  try {
    for (const ext of parts) copyDurable(livePath + ext, tmp + ext);
    for (const ext of parts) {
      if (!sameBytes(livePath + ext, tmp + ext)) throw new Error(`the copy of ${path.basename(livePath)}${ext} does not match it`);
    }
    for (const ext of parts) if (ext) renameRetrySync(tmp + ext, asidePath + ext);
    renameRetrySync(tmp, asidePath);
  } catch (e) {
    for (const ext of PARTS) { try { fs.rmSync(tmp + ext, { force: true }); } catch { /* prune removes it later */ } }
    throw e;
  }
}

/** Do <aside>, <aside>-wal, <aside>-journal hold exactly the live main, -wal and -journal? */
export function copiesMatch(livePath, asidePath) {
  for (const ext of PARTS) {
    const liveHas = lexists(livePath + ext);
    if (liveHas !== lexists(asidePath + ext)) return false;
    if (liveHas && !sameBytes(livePath + ext, asidePath + ext)) return false;
  }
  return true;
}

/**
 * Where copyOrphans keeps the live -wal / -journal: <stem>.wal-orphan, <stem>.journal-orphan.
 * SQLite only ever pairs a database with <name>-wal / <name>-journal, and deletes a -wal it
 * finds beside an empty or unreadable database (even one it has just created). These names
 * end in neither, so no open of any file pairs with them, and no main file is written.
 */
export const ORPHAN_SUFFIX = { '-wal': '.wal-orphan', '-journal': '.journal-orphan' };

/**
 * Byte-for-byte copies of the live -wal and -journal (given in `exts`, each must exist)
 * as <stem>.wal-orphan / <stem>.journal-orphan, for side files whose main file is missing
 * or empty. Copied under a temp name first (<stem>.db.tmp-<hex>-wal, the kind prune
 * removes after a day), checked (size + sha256), then renamed. The live files are only
 * read. Returns the paths written. Throws on failure (temp files removed).
 */
export function copyOrphans(livePath, stemPath, exts = SIDE_FILES.filter((ext) => lexists(livePath + ext))) {
  if (!exts.length) throw Object.assign(new Error(`${livePath} has no -wal or -journal`), { code: 'ENOENT' });
  const tmp = `${stemPath}.db.tmp-${randomBytes(6).toString('hex')}`;
  try {
    for (const ext of exts) copyDurable(livePath + ext, tmp + ext);
    for (const ext of exts) {
      if (!sameBytes(livePath + ext, tmp + ext)) throw new Error(`the copy of ${path.basename(livePath)}${ext} does not match it`);
    }
    for (const ext of exts) renameRetrySync(tmp + ext, stemPath + ORPHAN_SUFFIX[ext]);
    return exts.map((ext) => stemPath + ORPHAN_SUFFIX[ext]);
  } catch (e) {
    for (const ext of SIDE_FILES) { try { fs.rmSync(tmp + ext, { force: true }); } catch { /* prune removes it later */ } }
    throw e;
  }
}

/**
 * Do the orphan copies at `files` (from copyOrphans) hold exactly the live -wal and
 * -journal: the same ones there, byte for byte?
 */
export function orphansMatch(livePath, files) {
  for (const ext of SIDE_FILES) {
    const copy = files.find((f) => f.endsWith(ORPHAN_SUFFIX[ext]));
    const liveHas = lexists(livePath + ext);
    if (liveHas !== !!(copy && lexists(copy))) return false;
    if (liveHas && !sameBytes(livePath + ext, copy)) return false;
  }
  return true;
}

/**
 * An exclusive lock held through a small SQLite file (journal_mode MEMORY, so no journal
 * file comes and goes; BEGIN EXCLUSIVE). The operating system drops it when the process
 * dies, so a killed holder never leaves it stuck.
 * @returns {{ok:true, release:() => void} | {ok:false, reason:'busy'|'error', detail:string}
 *   | {ok:false, reason:'unavailable', code:'SQLITE_UNAVAILABLE', cause, detail}}
 */
export function exclusiveLock(file) {
  let db = null;
  try {
    db = open(file, { timeout: 0 });
    db.pragma('journal_mode = MEMORY');
    db.exec('BEGIN EXCLUSIVE');
    const held = db;
    return {
      ok: true,
      release() {
        try { held.exec('ROLLBACK'); } catch { /* closing drops it */ }
        closeQuietly(held);
      },
    };
  } catch (e) {
    closeQuietly(db);
    if (unavailable(e)) return { ok: false, reason: 'unavailable', code: 'SQLITE_UNAVAILABLE', cause: causeOf(e), detail: e.message };
    return { ok: false, reason: isBusy(e) ? 'busy' : 'error', detail: why(e) };
  }
}
