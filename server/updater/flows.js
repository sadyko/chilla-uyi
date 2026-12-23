import fs from 'node:fs';
import path from 'node:path';
import { fetchLatestRelease } from './github.js';
import {
  cleanTmp, stageRelease, switchTo, rollbackPending, isUsableVersionDir, newestStaged, MAX_START_ATTEMPTS, STAGED_MARK,
} from './apply.js';
import { readCurrent, pointCurrent, listVersions } from './junction.js';
import { readState, updateState, stateDamaged } from './state.js';
import { relinkPick, relinkProblem, relinkAdvice } from './relink.js';
import { readMemo, updateMemo } from './memo.js';
import { liveInUse, sqliteProblem } from './db-copy.js';
import { compareVersions, isPlainVersion } from './versions.js';
import { inMorningWindow, localDay } from './schedule.js';
import { mb, why, without, defaultFreeBytes, removeStaleTemps } from './util.js';
import {
  PORT_BUSY_EXIT, UPDATE_APPLIED_EXIT, ALREADY_RUNNING_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT,
} from './exit-codes.js';

// UPDATER_V1 — when to call apply.js. Who calls what:
//   EasyMed.cmd -> update-cli.js boot      runBoot      before the server starts: the ONLY place that switches
//   EasyMed.cmd -> update-cli.js crashed   runCrashed   after the server exited with anything but 75; for a
//                                                       confirmed version that keeps crashing, also one
//                                                       time-limited look for a fix, at most once an hour (crashFix)
//   recover.cmd -> update-cli.js recover   runRecover   one version back, by hand
//   server runtime, every 15 min           checkAndStage  asks GitHub and downloads (the only other place is crashFix)
//   server runtime, every minute           maybeSwitchInWindow  07:30-08:00: stop and exit 75 (never switches)
// Every entry point takes the single-instance lock first (ctx.lock; the server runtime holds
// it for its whole life, so asking again there is a no-op), and every destructive step
// checks ctx.lock.held right before it (lockLost: a lock whose worker died skips the step with
// { action:'lock_lost' }). Nothing here throws to its
// caller, and nothing may harm the running clinic: a state file that cannot be read means
// "do nothing destructive"; every failure is logged and reported to the owner at most once a
// day per kind (notifyOnce). Messages carry versions, reason codes and file basenames only:
// never tokens, paths with user names, database contents or patient data.
// Two files: data\update-state.json (state.js) holds what decides what runs: pending, bad,
// last, attempts, the download back-off, lastCheckAt / nextCheckAt, windowRestartDay. It is
// written only with the lock held. data\update-memo.json (memo.js) holds bookkeeping whose
// loss costs at most a repeated message or one more try: the once-a-day marks, the crashed
// counters (rollbackRetries, crashes), checkTimeouts, the rate-limit streak (rateLimited), the
// crash fix's last look (crashFix) and the switch back-off (nextSwitchAt).
// exitCodeFor(result) turns a result into update-cli's exit code for EasyMed.cmd.

export const MIN_CHECK_GAP_MS = 10 * 60 * 1000;          // GitHub is asked at most this often (60 requests/hour allowed)
export const BOOT_ROLLBACK_RETRIES = 5;                  // runBoot: a rollback that must wait is tried again this many times
export const BOOT_RETRY_WAIT_MS = 60 * 1000;             // ... this far apart
export const DOWNLOAD_BACKOFF_FIRST_MS = 2 * 3600 * 1000; // after a failed bundle download: 2 h, 4 h, 8 h, ...
export const DOWNLOAD_BACKOFF_MAX_MS = 24 * 3600 * 1000;  // ... at most 24 h
export const RATE_LIMIT_MIN_MS = 60 * 1000;              // GitHub's reset time is clamped to [now + 1 min, now + 2 h]:
export const RATE_LIMIT_MAX_MS = 2 * 3600 * 1000;        // it comes from GitHub's clock, and clinic clocks are often wrong
export const RATE_LIMIT_NOTIFY_MS = 4 * 3600 * 1000;     // rate-limited answers in a row for this long: one message a day
export const RATE_LIMIT_GAP_MS = 3 * 3600 * 1000;        // ... "in a row": no more than this apart (the 2 h back-off + a check)
export const ASIDES_MAX_BYTES = 2 * 1024 * 1024 * 1024;  // rolled-back-* copies above this (or above 10 % of the free
export const ASIDES_MAX_FREE_SHARE = 0.1;                // space) get one message a day; they are never deleted
export const REPEATS_BEFORE_NOTIFY = 2;                  // timeouts / waiting rollbacks: reported once they repeat
export const SWITCH_BACKOFF_MS = 3600 * 1000;            // boot: a switch that failed is not tried again for 1 h
export const STOP_ALL_TIMEOUT_MS = 30 * 1000;            // the morning window: stopAll() gets this long, then exit 75 anyway
export const CRASHES_BEFORE_NOTIFY = 3;                  // a confirmed version that crashed this often ...
export const CRASH_WINDOW_MS = 60 * 60 * 1000;           // ... within this long (slow crashes too): one message per version a day
export const CRASH_FIX_GAP_MS = 60 * 60 * 1000;          // ... and GitHub is asked for a fix at most once an hour (crashFix)
export const CRASH_FIX_TIMEOUT_MS = 10 * 60 * 1000;      // ... with 10 minutes for the look-up and the download together
export const STAGED_UNAPPLIED_MS = 3 * 24 * 3600 * 1000; // a newer version staged this long and not applied: one message a day

// rollbackPending reasons that mean "not now, try again" (apply.js decision table)
const RETRY_REASONS = new Set(['db_in_use', 'no_space', 'restore_failed', 'state_write_failed', 'repoint_failed']);
// stageRelease reasons that come before the bundle is downloaded: nothing big was fetched, no back-off
const BEFORE_BUNDLE = new Set([
  'bad_version', 'malformed', 'no_key', 'bad_installed', 'bad_signature', 'not_newer', 'min_from',
  'version_mismatch', 'too_large', 'disk_space',
]);
// ... and after it, the ones of this PC's disk, not of the bundle: no back-off either, as for disk_space
// (the next check fetches the bundle again)
const LOCAL_AFTER_BUNDLE = new Set(['flush_failed']);
const NETWORKISH = new Set(['network', 'tls', 'timeout']);
// what stageRelease returns when crashFix's limit aborted its download (fetchWithin: the downloader
// sees the abort as network, or as its own timeout)
const ABORTED_DOWNLOAD = /^download_(manifest_)?(network|timeout)$/;

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const base = (p) => (p ? path.basename(String(p)) : '');
const iso = (ms) => new Date(ms).toISOString();
const timeOf = (x) => {
  const t = typeof x === 'string' ? Date.parse(x) : NaN;
  return Number.isFinite(t) ? t : null;
};
const hhmm = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** "14:00" when ms is today by the context's clock, else "2026-12-23 14:00". */
const whenText = (ms, today) => (localDay(new Date(ms)) === localDay(today) ? hhmm(ms) : `${localDay(new Date(ms))} ${hhmm(ms)}`);

const freeBytesOf = (ctx) => (typeof ctx.freeBytes === 'function' ? ctx.freeBytes(ctx.L.root) : defaultFreeBytes(ctx.L.root));
/** Options for apply.js that only a test context overrides. */
const applyOpts = (ctx) => (typeof ctx.freeBytes === 'function' ? { freeBytes: ctx.freeBytes } : {});

/** A time that is still ahead, and not absurdly far (the clock went back): ms, else null. */
function stillAhead(x, now, maxAhead) {
  const t = timeOf(x);
  if (t === null || t <= now) return null;
  return t - now <= maxAhead + 60 * 1000 ? t : null;
}

// ------------------------------------------------------------------ state, memo, lock, owner

/** readState: { s }, or { s:null, code } when it cannot be read (logged): the caller then does nothing destructive. */
function loadState(ctx, label) {
  try { return { s: readState(ctx.L.stateFile, ctx.log) }; } catch (e) {
    ctx.log(`${label}: cannot read update-state.json (${why(e)}) - nothing changed, will try again`);
    return { s: null, code: String((e && e.code) || 'error') };
  }
}
const stateOrNull = (ctx, label) => loadState(ctx, label).s;

/** updateState; false (logged) when it cannot be written. Only with the lock held. */
function change(ctx, fn, what) {
  try { updateState(ctx.L.stateFile, fn, ctx.log); return true; } catch (e) {
    ctx.log(`cannot write update-state.json (${what}): ${why(e)}`);
    return false;
  }
}

/** The memo (memo.js): {} if missing or damaged, null if it cannot be read. */
const memoOf = (ctx) => readMemo(ctx.L.memoFile, ctx.log);
/** updateMemo: true if written; never throws. */
const remember = (ctx, fn) => updateMemo(ctx.L.memoFile, fn, ctx.log);
/** Remove a memo key, writing only when it is there. */
function forget(ctx, key) {
  const m = memoOf(ctx);
  if (m && m[key] !== undefined) remember(ctx, (x) => { delete x[key]; });
}

/**
 * Send `text` unless `key` was already sent today. The once-a-day mark is in
 * data\update-memo.json, never update-state.json, and it is written BEFORE sending: a memo
 * that cannot be read or written means the message is only logged, so a launcher that loops
 * every 10 seconds never turns into a message storm. A send that fails takes its mark back.
 * urgent: a message the launcher does not repeat (it stops and waits for a person, or it is
 * said once because what it reports is recorded and does not happen again): sent even when
 * the memo cannot be used.
 * Returns true if sent. Never throws.
 */
export async function notifyOnce(ctx, key, text, { urgent = false } = {}) {
  const day = localDay(ctx.now());
  const m = memoOf(ctx);
  if (m && isObj(m.notified) && m.notified[key] === day) return false;
  let already = false;
  const marked = !!m && remember(ctx, (x) => {
    const n = isObj(x.notified) ? x.notified : {};
    if (n[key] === day) already = true;   // another process sent it meanwhile
    x.notified = Object.fromEntries(Object.entries(n).filter(([, d]) => d === day));
    x.notified[key] = day;
  });
  if (already) return false;
  if (!marked) {
    if (!urgent) {
      ctx.log(`telegram: not sent (${key}) - data\\update-memo.json cannot be used, so it could not be sent only once a day`);
      return false;
    }
    ctx.log(`telegram: sending ${key} without the once-a-day check (data\\update-memo.json cannot be used)`);
  }
  let sent = false;
  try { sent = (await ctx.notify(text)) === true; } catch { sent = false; }
  if (!sent && marked) remember(ctx, (x) => { if (isObj(x.notified) && x.notified[key] === day) delete x.notified[key]; });
  return sent;
}

/** notifyOnce for a stop the launcher does not repeat (see urgent above). */
const notifyUrgent = (ctx, key, text) => notifyOnce(ctx, key, text, { urgent: true });

/**
 * null when the lock is held; else the result to return (nothing has been done):
 * already_running (the banner: another EasyMed), already_running { silent:true } (the port
 * accepts but never answers: treated as another EasyMed, the owner is told once a day), or
 * lock_failed { code } (another program, or the port cannot be listened on).
 * Exported for the server's start (runtime.js prepareStart), which takes the lock once for
 * its whole life.
 */
export async function takeLock(ctx, label) {
  let r;
  try { r = await ctx.lock.acquire(); } catch (e) { r = { ok: false, reason: 'error', code: 'error', detail: why(e) }; }
  if (r && r.ok) return null;
  const port = ctx.lock && Number.isInteger(ctx.lock.port) ? ctx.lock.port : 'unknown';
  if (r && r.reason === 'busy' && r.code === 'SILENT') {
    // It accepted and said nothing: a holder starved of CPU, or another program. Fail closed
    // (as busy: nothing done, EasyMed.cmd says "already running"), and tell the owner.
    ctx.log(`${label}: the update lock's port accepts connections but does not answer - treated as another EasyMed, nothing done`);
    await notifyOnce(ctx, 'lock_silent', `Chilla: another EasyMed launcher, or another program, holds port ${port} (127.0.0.1) `
      + 'and does not answer. EasyMed treats it as already running: it does not start a second time and does not update. '
      + `If no other EasyMed is open, find that program with: netstat -ano | findstr :${port}`);
    return { action: 'already_running', silent: true };
  }
  if (r && r.reason === 'busy') {
    ctx.log(`${label}: another EasyMed (server or updater) holds the update lock - nothing done`);
    return { action: 'already_running' };
  }
  const code = (r && r.code) || 'error';
  ctx.log(`${label}: cannot take the update lock (${code}${r && r.detail ? ': ' + r.detail : ''}) - nothing done`);
  // through the memo only: without the lock, update-state.json is never written
  await notifyOnce(ctx, 'lock_failed', `Chilla: the updater cannot take its lock (TCP port ${port} on 127.0.0.1: `
    + (code === 'FOREIGN' ? 'another program listens on it' : code) + '). Updates and rollbacks are paused until it can. '
    + (code === 'FOREIGN' ? `Find that program with: netstat -ano | findstr :${port}`
      : 'Windows may have reserved the port (netsh int ipv4 show excludedportrange protocol=tcp).'));
  return { action: 'lock_failed', code };
}

/**
 * Right before a destructive step (staging, the window restart, a switch, a rollback, a
 * repoint by hand): is the lock still ours? Its worker thread can die (lock.js onLost; held
 * turns false), and a server keeps it for days. Not held: logged, and the step is skipped
 * with { action:'lock_lost' } (exitCodeFor -> ALREADY_RUNNING_EXIT: the launcher starts
 * nothing more without it). null: go on.
 */
function lockLost(ctx, label, extra = {}) {
  if (ctx.lock && ctx.lock.held === true) return null;
  ctx.log(`${label}: the update lock is no longer held - skipped, nothing changed`);
  return { action: 'lock_lost', ...extra };
}

/**
 * update-state.json cannot be read: nothing is done, the server's start refuses too
 * (markStarted), and the launcher goes round boot -> start -> crashed. Once a day.
 */
async function stateUnreadable(ctx, code, extra = {}) {
  // The text says URGENT (EasyMed does not start), but it is sent through the memo, not with
  // urgent: the launcher retries every 10 seconds, so it would repeat on every pass.
  await notifyOnce(ctx, 'state_unreadable', 'Chilla URGENT: EasyMed cannot start: data\\update-state.json cannot be read'
    + (code ? ` (${code})` : '') + '. Nothing is changed until it can. Check that antivirus or permissions do not block it '
    + '(see data\\update.log).');
  return { action: 'state_unreadable', ...extra };
}

/**
 * update-cli's exit code for a flow result: ALREADY_RUNNING_EXIT (EasyMed.cmd says
 * "already running" and exits; also lock_lost: the lock went away midway, so nothing more
 * is started without it), DATA_MISSING_EXIT (EasyMed.cmd shows the database message
 * and waits for a key, no loop), INSTALL_BROKEN_EXIT (no usable version could be linked:
 * EasyMed.cmd shows that message and waits), UPDATE_APPLIED_EXIT for crashed's fix_staged
 * (EasyMed.cmd goes to :boot at once, without its 10 s wait: boot switches to the fix), else 0
 * (go on and start the server).
 */
export function exitCodeFor(result) {
  const a = result && result.action;
  if (a === 'already_running' || a === 'lock_lost') return ALREADY_RUNNING_EXIT;
  if (a === 'stop_data') return DATA_MISSING_EXIT;
  if (a === 'broken') return INSTALL_BROKEN_EXIT;
  if (a === 'fix_staged') return UPDATE_APPLIED_EXIT;   // crashed staged a fix: EasyMed.cmd goes to :boot at once
  return 0;
}

// ------------------------------------------------------------------ the database

/**
 * Has this install a history that a missing database would lose: update-state.json records
 * a switch (last, pending or bad) or setup's install (installed), or data\backups holds
 * before-* / rolled-back-* copies?
 * The bare existence of update-state.json does not count (a check or a dedupe write can
 * create it in a fresh folder); one that exists but cannot be read does (cannot tell).
 * Exported for the server's start check (runtime.js startDataProblem).
 */
export function hasHistory(L) {
  let s;
  try { s = readState(L.stateFile); } catch { return true; }
  // installed: setup's { version, at } once the clinic's data was copied in (Task 18): an
  // install that only ever ran checks has a history from then on too
  if (s.last || s.pending || s.bad.length || s.installed) return true;
  try { return fs.readdirSync(L.backupsDir).some((n) => /^(before-|rolled-back-)/i.test(n)); } catch { return false; }
}

/**
 * data\easymed.db is missing or 0 bytes while this install has a history (hasHistory):
 * starting would create an empty database with a first-run admin over the clinic's data. A
 * file that cannot be looked at counts as present (the server's own start check decides then).
 * @returns {null | 'missing' | 'empty'}
 */
export function liveDbMissing(L) {
  let size;
  try { size = fs.statSync(L.dbFile).size; } catch (e) {
    if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) return null;
    size = null;
  }
  if (size > 0) return null;
  if (!hasHistory(L)) return null;
  return size === null ? 'missing' : 'empty';
}

/**
 * better-sqlite3 cannot be loaded (db-copy sqlite(): an antivirus quarantined or locks
 * better_sqlite3.node, or it is damaged): what needs the database waits. Once a day through the
 * memo (it comes back on every pass of the launcher); one key for the rollback and the switch,
 * and no other message beside it (crashed's "keeps failing", boot's "gave up").
 */
export const SQLITE_MISSING = 'sqlite_unavailable';   // also the server's start (runtime.js prepareStart)
async function sqliteMissing(ctx, cause, what) {
  await notifyOnce(ctx, SQLITE_MISSING, `Chilla URGENT: the SQLite module cannot be loaded (${cause || 'unknown'}); ${what} `
    + 'Check that antivirus has not quarantined or locked better_sqlite3.node (see data\\update.log).');
}

/** Neither version may start: EasyMed.cmd shows the database message (exitCodeFor -> DATA_MISSING_EXIT). */
async function stopForData(ctx, reason, extra = {}) {
  let text;
  if (reason === 'live_damaged') {
    text = `Chilla URGENT: the rollback of ${extra.to} stopped - data\\easymed.db cannot be read as a database. `
      + 'Nothing was changed and EasyMed is stopped (neither version starts). '
      + (extra.aside ? `Byte-for-byte copies of it: data\\backups\\${extra.aside}. ` : 'Its copies could not be made (see data\\update.log). ')
      + (extra.backup ? `The copy from before the update: data\\backups\\${extra.backup}. ` : '')
      + 'Restore by hand (docs/RELEASING.md).';
  } else if (extra.code === DATA_MISSING_EXIT) {
    text = 'Chilla URGENT: EasyMed is stopped - the server found data\\easymed.db missing, empty or damaged. '
      + 'Copies are in data\\backups. Restore by hand (docs/RELEASING.md).';
  } else {
    text = `Chilla URGENT: EasyMed is stopped - data\\easymed.db is ${extra.detail || 'missing'}. `
      + 'Nothing was started, so no empty database was created. Copies are in data\\backups. Restore by hand (docs/RELEASING.md).';
  }
  ctx.log(`STOP: ${reason}${extra.detail ? ' (' + extra.detail + ')' : ''} - EasyMed must not start; it needs a person`);
  await notifyUrgent(ctx, `stop_data:${reason}`, text);
  return { action: 'stop_data', reason, ...extra };
}

/** data\backups\rolled-back-*: never deleted automatically, so the owner hears when they grow. */
async function checkAsides(ctx) {
  const { L } = ctx;
  let names = [];
  try { names = fs.readdirSync(L.backupsDir, { withFileTypes: true }).filter((d) => d.isFile() && /^rolled-back-/i.test(d.name)).map((d) => d.name); } catch { return; }
  let total = 0;
  for (const n of names) { try { total += fs.statSync(path.join(L.backupsDir, n)).size; } catch { /* gone */ } }
  if (!total) return;
  const free = freeBytesOf(ctx);
  const tooBig = total > ASIDES_MAX_BYTES || (Number.isFinite(free) && total > ASIDES_MAX_FREE_SHARE * free);
  if (!tooBig) return;
  ctx.log(`data\\backups\\rolled-back-* use ${mb(total)} MB (${names.length} files)` + (Number.isFinite(free) ? `; ${mb(free)} MB free` : ''));
  await notifyOnce(ctx, 'asides_space', `Chilla: the database copies kept after rollbacks (data\\backups\\rolled-back-*, ${names.length} files) `
    + `use ${mb(total)} MB` + (Number.isFinite(free) ? `; ${mb(free)} MB is free on the disk` : '')
    + '. They are never deleted automatically: copy what you need elsewhere, then delete them by hand.');
}

// ------------------------------------------------------------------ rollback results

function summary(rb) {
  const orphans = [].concat(rb.orphans || []).filter(Boolean).map(base);
  return {
    from: rb.from,
    to: rb.to,
    restored: !!rb.restored,
    ...(rb.reason ? { reason: rb.reason } : {}),
    ...(rb.attempts ? { attempts: rb.attempts } : {}),
    ...(rb.markedBad ? { markedBad: true } : {}),
    ...(rb.aside ? { aside: base(rb.aside) } : {}),
    ...(Array.isArray(rb.asides) && rb.asides.length ? { asides: rb.asides.map(base) } : {}),
    ...(orphans.length ? { orphans } : {}),
    ...(rb.sqlite ? { sqlite: String(rb.sqlite) } : {}),
    ...(rb.stateSaved === false ? { stateSaved: false } : {}),
  };
}

const RETRY_TAIL = {
  restore_failed: 'the backup copy cannot be read or put back',
  db_in_use: 'the database is in use by another program',
  no_space: 'there is not enough disk space',
  state_write_failed: 'data\\update-state.json cannot be written',
  repoint_failed: 'the program folder link cannot be changed',
};
const retryText = (to, reason) => `Chilla: the update to ${to} keeps failing and cannot be rolled back: `
  + `${RETRY_TAIL[reason] || 'see data\\update.log'} (${reason}).`;

// The owner's message after a rollback that happened (rolledBack:true), by reason ('restored'
// when the database copy was put back): (sum, w) -> [dedupe key, text]. w: { how, again }.
// sum.sqlite: the rollback found the SQLite module unloadable (its loader's error code); the
// server loads SQLite before markStarted, so that is the likely reason `to` never started
// (never_linked has its own cause, and boot reports SQLite in its own message then).
const sqliteCause = (s) => (s.reason === 'never_started' && s.sqlite
  ? ` The likely cause: the SQLite module cannot be loaded (${s.sqlite}) - check that antivirus has not quarantined or locked better_sqlite3.node.`
  : '');
const notApplied = (s, w) => [`not_applied:${s.from}:${s.to}:${s.attempts || 0}`,
  `Chilla: the update to ${s.to} could not be applied, back on ${s.from}`
    + (s.reason === 'never_linked' ? ' (the program folder link could not be made).'
      : (w.byHand ? '.' : ` (it stopped before it started; try ${s.attempts || 1} of ${MAX_START_ATTEMPTS}).`))
    + sqliteCause(s) + ' The database is kept as it is.' + w.again];
// The copies of the database the rollback kept (apply.js: asides, the first first, when a try
// again took more than one; else aside): [first, later...], file names.
const keptCopies = (s) => (s.asides && s.asides.length ? s.asides : (s.aside ? [s.aside] : []));
const inBackups = (names) => names.map((n) => `data\\backups\\${n}`).join(', ');
// The rollback reasons where the copy from before the update was needed but NOT put back
// (keptDb below; update-cli's recover line says so too). never_linked / never_started needed none.
export const NOT_PUT_BACK = ['no_copy', 'bad_backup', 'restore_gave_up'];
const keptDb = (s, w) => {
  const [first, ...later] = keptCopies(s);
  return [`kept_db:${s.to}:${s.reason}`,
    `Chilla URGENT: ${s.to} did not finish starting; ${w.how} to ${s.from}, `
      + `but the database could NOT be put back from the copy made before the update (${s.reason}). `
      + `It is kept as ${s.to} left it`
      + (!first ? '' : later.length ? `; copies of it from each try: ${inBackups([first])} (the first, with what ${s.to} wrote), ${inBackups(later)}`
        : `; a copy of it: ${inBackups([first])}`)
      + `. ${s.to} will not be tried again. Check that the clinic's data is complete.`];
};
// "the database `to` left is kept as <first>": with more copies (tried again after the database
// changed), the first is the one with what `to` wrote; the later ones are as it was at later tries.
const keptAs = (s) => {
  const [first, ...later] = keptCopies(s);
  if (!first) return '';
  return `; the database ${s.to} left is kept as ${inBackups([first])}`
    + (later.length ? ` (the first copy, with what ${s.to} wrote), and as it was at later tries as ${inBackups(later)}` : '');
};
const ROLLED_BACK_TEXT = {
  restored: (s, w) => [`rolled_back:${s.from}:${s.to}:${s.attempts || 0}`,
    `Chilla: ${s.to} did not finish starting; ${w.how} to ${s.from}. `
      + 'The database was put back from the copy made just before the update'
      + keptAs(s)
      + (s.orphans ? `; copies of its loose -wal/-journal: ${s.orphans.join(', ')}` : '') + '.'
      + (w.again || ` ${s.to} will be tried once more at the next start.`)],
  never_linked: notApplied,
  never_started: notApplied,
  ...Object.fromEntries(NOT_PUT_BACK.map((r) => [r, keptDb])),
};
const otherRolledBack = (s) => [`rolled_back:${s.from}:${s.to}:${s.reason || 'other'}`,
  `Chilla: ${s.to} was rolled back to ${s.from} (${s.reason || 'unknown'}).`];

// ... and after one that could not happen (not a retry reason), by reason.
const FAILED_TEXT = {
  from_missing: (from, to) => `Chilla URGENT: ${to} did not finish starting, and the version before it (${from}) is no longer on disk, `
    + `so it cannot be rolled back. ${to} is started as it is.`,
};
const otherFailed = (from, to, reason) => `Chilla URGENT: the update to ${to} could not be rolled back (${reason}). See data\\update.log.`;

/**
 * Log + owner message for a rollbackPending result. Returns
 *   { kind:'done', summary }   rolled back (current is `from`)
 *   { kind:'none' }            nothing was pending any more
 *   { kind:'stop', result }    live_damaged: stop_data
 *   { kind:'retry', result }   a retry reason: not reported here (the caller decides)
 *   { kind:'unreadable', result } | { kind:'failed', result }  (from_missing, anything new)
 * p: the pending entry as read before the rollback.
 */
async function handleRollback(ctx, rb, p, { byHand = false } = {}) {
  const from = rb.from || p.from;
  const to = rb.to || p.to;
  if (rb.rolledBack) {
    const sum = summary({ ...rb, from, to });
    forget(ctx, 'rollbackRetries');
    const w = {
      byHand,
      how: byHand ? 'returned by hand (recover.cmd)' : 'returned',
      again: byHand ? ` ${to} will not be installed again; a newer release will be.` : (sum.markedBad ? ` ${to} will not be tried again.` : ''),
    };
    const [key, text] = (ROLLED_BACK_TEXT[sum.restored ? 'restored' : sum.reason] || otherRolledBack)(sum, w);
    // A recorded rollback is said once (nothing is pending afterwards): urgent, so a memo that
    // cannot be written does not drop it. One that could not be recorded (stateSaved false) runs
    // again on every pass of the launcher, so it stays once-a-day only; recover.cmd never loops.
    await notifyOnce(ctx, key, text, { urgent: byHand || sum.stateSaved !== false });
    if (sum.stateSaved === false) ctx.log(`rollback ${to} -> ${from}: done, but update-state.json could not be written; the next run finishes it`);
    return { kind: 'done', summary: sum };
  }
  if (!rb.reason) return { kind: 'none' };
  if (rb.reason === 'live_damaged') {
    const result = await stopForData(ctx, 'live_damaged', { from, to, aside: base(rb.aside) || null, backup: base(p.backup) || null });
    return { kind: 'stop', result };
  }
  if (rb.reason === 'state_unreadable') return { kind: 'unreadable', result: await stateUnreadable(ctx, null) };
  if (rb.reason === 'sqlite_unavailable') {
    // Waits like a retry reason, but has its own message (the only one: see SQLITE_MISSING), so
    // it also carries boot_gave_up's warning: after its retries boot starts current (`to`) as it
    // is, and if SQLite loads only then, `to` confirms and keeps what it did to the database.
    await sqliteMissing(ctx, rb.detail, `rollback needs the database and is waiting. Nothing was changed: ${to} stays as it is `
      + `and is rolled back to ${from} as soon as SQLite loads. If SQLite loads only after a start has given up waiting, `
      + `${to} starts as it is and keeps whatever it changed in the database.`);
    return { kind: 'retry', result: { action: 'retry', reason: rb.reason, from, to } };
  }
  if (RETRY_REASONS.has(rb.reason)) return { kind: 'retry', result: { action: 'retry', reason: rb.reason, from, to } };
  ctx.log(`rollback ${to} -> ${from} is not possible: ${rb.reason}`);
  // Not urgent: nothing is done, pending stays, so every crash of the new version comes back here.
  await notifyOnce(ctx, `rollback_failed:${to}:${rb.reason}`, (FAILED_TEXT[rb.reason] || otherFailed)(from, to, rb.reason));
  return { kind: 'failed', result: { action: 'rollback_failed', reason: rb.reason, from, to } };
}

// ------------------------------------------------------------------ current

async function notifyRepaired(ctx, v) {
  await notifyOnce(ctx, 'current_repaired', `Chilla: the program folder link was broken and has been repaired (now ${v}).`);
}

/**
 * current is missing or dangling: point it at a usable, not-bad version:
 *   1. the first of `prefer` that is usable (a pending switch that cannot be rolled back
 *      starts its `to` "as it is");
 *   2. else relink.js's rule, shared with setup: exactly the version the history last saw
 *      running (state.last, else state.installed), never an older or a newer one; with no
 *      history, the only usable version. A staged version that never ran is never linked
 *      without its database copy and pending switch (it comes in through switchTo).
 * Nothing that may be linked: an urgent message (boot then exits INSTALL_BROKEN_EXIT and
 * waits); { ok:false, fetch } names the version setup can fetch exactly.
 */
async function healCurrent(ctx, s, { prefer = [] } = {}) {
  const { L, log } = ctx;
  const usable = listVersions(L).filter((v) => isUsableVersionDir(path.join(L.versionsDir, v), v));
  const broken = async (detail, r = null) => {
    const advice = r ? relinkAdvice(r) : 'Run setup again, or call the developer.';
    log(`current is missing or broken and ${detail} - ${advice}`);
    await notifyUrgent(ctx, 'current_broken', `Chilla URGENT: the program folder link (current) is broken and ${detail}. ${advice}`);
    const out = { ok: false };
    if (r && r.reason === 'known_missing') out.fetch = r.known;
    return out;
  };
  let pick = prefer.find((v) => usable.includes(v) && !s.bad.includes(v)) || null;
  if (!pick) {
    let damaged;
    try { damaged = stateDamaged(L.stateFile); } catch { damaged = true; }
    const r = relinkPick({ usable, state: s, stateOk: !damaged });
    if (!r.version) return broken(relinkProblem(r), r);
    pick = r.version;
  }
  try { pointCurrent(L, pick); } catch (e) { return broken(`it cannot be pointed at ${pick} (${why(e)})`); }
  if (readCurrent(L) !== pick) return broken(`pointing it at ${pick} did not take`);
  log(`current was missing or broken - pointed it at ${pick}`);
  await notifyRepaired(ctx, pick);
  return { ok: true, version: pick };
}

/** What the launcher window says when nothing could be linked (boot and recover). */
export function brokenText(r) {
  return r && r.fetch
    ? `The folder of EasyMed version ${r.fetch} is missing or incomplete. Run setup again: it can fetch exactly version ${r.fetch}.`
    : 'No EasyMed version on this PC can be started safely. Call the developer.';
}

// ------------------------------------------------------------------ boot

/**
 * A pending switch whose last run died before confirming (pending.restore or startedAt),
 * or that never got linked: rollbackPending, and on a retry reason wait BOOT_RETRY_WAIT_MS
 * and try again, up to BOOT_ROLLBACK_RETRIES times. Then the launcher starts current as it
 * is, and the owner is told (its own key: crashed's "keeps failing" never hides it).
 * NOTE (plan follow-up after Task 9 round 7): starting current after the retries can let `to`
 * start and confirm when startedAt is set but the rollback recorded nothing yet (an early
 * no_space or db_in_use): `to` then keeps what it did to the database. That is accepted only
 * because the owner is notified right here.
 * Returns { rollback } to go on booting, or { final } to return.
 */
async function bootRollback(ctx, p) {
  const { L, log } = ctx;
  for (let tries = 0; ; tries += 1) {
    const lost = lockLost(ctx, 'boot: rollback', { from: p.from, to: p.to });   // every try: a minute passes between them
    if (lost) return { final: lost };
    const rb = await rollbackPending({ L, log, now: ctx.now, ...applyOpts(ctx) });
    const h = await handleRollback(ctx, rb, p);
    if (h.kind === 'done') return { rollback: h.summary };
    if (h.kind === 'none') return { rollback: null };
    if (h.kind === 'failed') return { final: { ...h.result, action: 'start_current' } };
    if (h.kind !== 'retry') return { final: h.result };
    if (tries >= BOOT_ROLLBACK_RETRIES) {
      const cur = readCurrent(L);
      log(`boot: the rollback of ${p.to} still cannot run (${rb.reason}) after ${tries + 1} tries - starting ${cur || 'current'} as it is`);
      if (rb.reason !== SQLITE_MISSING) await notifyOnce(ctx, `boot_gave_up:${p.to}`, retryText(p.to, rb.reason)
        + ` Gave up for now after ${tries + 1} tries; starting ${cur || 'the current version'} as it is`
        + (cur === p.to ? ` - if it starts, ${p.to} keeps whatever it changed in the database` : '') + '.');
      return { final: { action: 'start_current', reason: rb.reason, from: p.from, to: p.to, tries: tries + 1 } };
    }
    log(`boot: the rollback of ${p.to} must wait (${rb.reason}); trying again in ${BOOT_RETRY_WAIT_MS / 1000} s (${tries + 1} of ${BOOT_ROLLBACK_RETRIES})`);
    await ctx.sleep(BOOT_RETRY_WAIT_MS);
  }
}

/**
 * A pending switch could not be rolled back: the launcher starts current as it is. If current
 * is missing (the launcher would fail on MODULE_NOT_FOUND), it is repaired first, preferring
 * the pending `to`; nothing usable -> broken. A missing or empty database -> stop_data.
 */
async function startCurrent(ctx, result) {
  const { L } = ctx;
  let out = result;
  if (!readCurrent(L)) {
    const st = loadState(ctx, 'boot');
    if (!st.s) return stateUnreadable(ctx, st.code);
    const h = await healCurrent(ctx, st.s, { prefer: [result.to] });
    if (!h.ok) return { action: 'broken', ...(h.fetch ? { fetch: h.fetch } : {}), rollback: without(result, 'action') };
    out = { ...result, repaired: h.version };
  }
  const gone = liveDbMissing(L);
  if (gone) return stopForData(ctx, 'data_missing', { detail: gone, rollback: without(out, 'action') });
  return out;
}

/** A switch to v that failed less than SWITCH_BACKOFF_MS ago (memo nextSwitchAt): until when, else null. */
function switchWait(ctx, v, t) {
  const m = memoOf(ctx);
  const at = m && isObj(m.nextSwitchAt) && m.nextSwitchAt.to === v ? m.nextSwitchAt.at : null;
  return stillAhead(at, t, SWITCH_BACKOFF_MS);
}

/** runBoot's last step: switchTo(v), unless it failed within the hour or the database is open elsewhere. */
async function switchAtBoot(ctx, v, installed, out) {
  const { L, log } = ctx;
  const t = ctx.now().getTime();
  const wait = switchWait(ctx, v, t);
  if (wait) {
    log(`boot: the switch to ${v} failed less than an hour ago - starting ${installed}; next try after ${iso(wait)}`);
    return { action: 'switch_waiting', to: v, until: iso(wait), version: installed, ...out };
  }
  // The database copy before the switch (and the check below) need SQLite: without it, no switch.
  const sq = sqliteProblem();
  if (sq) {
    log(`boot: ${sq.detail} - not switching to ${v} (its database copy needs it), nothing changed`);
    await sqliteMissing(ctx, sq.cause, `switching to ${v} needs the database and is waiting. Nothing was changed; still on ${installed}.`);
    return { action: 'switch_failed', to: v, reason: SQLITE_MISSING, now: installed, ...out };
  }
  // Defence in depth: the launcher runs boot only with no server up, but a server started
  // another way may have the database open: switching under it would lose its work.
  if (liveInUse(L.dbFile)) {
    log(`boot: data\\easymed.db is open in another program (another EasyMed?) - not switching to ${v}, nothing changed`);
    await notifyOnce(ctx, `switch:${v}:db_in_use`, `Chilla: could not switch to ${v}: data\\easymed.db is open in another program `
      + `(is another EasyMed running?). Nothing was changed; still on ${installed}.`);
    return { action: 'switch_failed', to: v, reason: 'db_in_use', now: installed, ...out };
  }
  const lost = lockLost(ctx, 'boot: switch', { to: v, now: installed, ...out });
  if (lost) return lost;
  try {
    const sw = await switchTo({ L, to: v, backupDb: ctx.backupDb || null, now: ctx.now, log, ...applyOpts(ctx) });
    forget(ctx, 'nextSwitchAt');
    return { action: 'switched', from: sw.from, to: sw.to, backup: base(sw.backup) || null, ...out };
  } catch (e) {
    const reason = e && e.code === 'no_space' ? 'no_space' : 'switch_failed';
    const next = t + SWITCH_BACKOFF_MS;
    remember(ctx, (m) => { m.nextSwitchAt = { to: v, at: iso(next) }; });
    log(`boot: could not switch to ${v} (${why(e)}); not tried again before ${iso(next)}`);
    await notifyOnce(ctx, `switch:${v}:${reason}`, `Chilla: could not switch to ${v} (`
      + (reason === 'no_space' ? 'not enough disk space for the database copy' : 'see data\\update.log') + `). Still on ${installed}. `
      + `Next try at the first start after ${whenText(next, ctx.now())}.`);
    if (!readCurrent(L) && !lockLost(ctx, 'boot: relink after the failed switch')) {
      // switchTo could not put current back: its pending entry says neverLinked, so this only repoints
      const st = stateOrNull(ctx, 'boot');
      if (st && st.pending) {
        const h = await handleRollback(ctx, await rollbackPending({ L, log, now: ctx.now, ...applyOpts(ctx) }), st.pending);
        if (h.kind === 'stop') return h.result;
      }
    }
    return { action: 'switch_failed', to: v, reason, now: readCurrent(L), ...out };
  }
}

/**
 * EasyMed.cmd, before the server starts (no server has the database open). Never asks
 * GitHub, never downloads: it switches only to a version checkAndStage already staged.
 * Order: lock -> leftovers of interrupted stages -> state -> rolled-back-* size report ->
 *   pending switch: never tried yet (no startedAt/restore, current is `to`) -> start it;
 *                   otherwise rollbackPending first (retries, see bootRollback)
 *   -> current missing: repair it -> database missing/empty -> stop
 *   -> newest staged, not-bad version: not within an hour of a failed switch to it, not
 *      while another program has the database open, then switchTo (database copy,
 *      pending, current).
 * A missing or empty database (liveDbMissing) stops every path that would start a server
 * (start_pending, start_current, none, switched), so nothing ever creates an empty one.
 * Results ({ action, ... }; `rollback` / `repaired` say what happened on the way):
 *   already_running { silent? } | lock_failed                       nothing done
 *   lock_lost                                                       the lock went away midway: the rollback or switch it
 *                                                                   guards was skipped (exitCodeFor -> ALREADY_RUNNING_EXIT)
 *   state_unreadable                                                nothing done; the owner is told once a day
 *   stop_data { reason:'live_damaged'|'data_missing', ... }         neither version may start
 *   start_pending { from, to }                                      `to`'s first try: start it
 *   start_current { reason, from, to, tries?, repaired? }           a rollback could not run: start current as it is
 *                                                                   (repaired first if it was missing)
 *   broken                                                          no usable version to link (INSTALL_BROKEN_EXIT)
 *   none { version }                                                nothing to switch to: start current
 *   switched { from, to, backup }                                   start the new version
 *   switch_waiting { to, until, version }                           a switch to `to` failed within the hour: start `version`
 *   switch_failed { to, reason:'no_space'|'switch_failed'|'db_in_use', now }  still on `now`
 */
export async function runBoot(ctx) {
  const { L, log } = ctx;
  const locked = await takeLock(ctx, 'boot');
  if (locked) return locked;
  try { cleanTmp(L, { staleMs: 0 }); } catch (e) { log(`boot: cannot clean update-tmp (${why(e)})`); }
  // update-state.json's temp files left by a power cut (state.js writes <name>.<pid>.tmp)
  const stale = removeStaleTemps(L.stateFile);
  if (stale) log(`boot: removed ${stale} leftover temp file(s) of update-state.json`);
  const first = loadState(ctx, 'boot');
  if (!first.s) return stateUnreadable(ctx, first.code);
  let s = first.s;
  await checkAsides(ctx);
  const out = {};
  const wasBroken = !readCurrent(L);

  if (s.pending) {
    const p = s.pending;
    if (!p.restore && !p.startedAt && !p.neverLinked && readCurrent(L) === p.to) {
      const miss = liveDbMissing(L);
      if (miss) return stopForData(ctx, 'data_missing', { detail: miss });
      log(`boot: the switch ${p.from} -> ${p.to} has not been tried yet - starting ${p.to}`);
      return { action: 'start_pending', from: p.from, to: p.to };
    }
    const r = await bootRollback(ctx, p);
    if (r.final) return r.final.action === 'start_current' ? startCurrent(ctx, r.final) : r.final;
    if (r.rollback) out.rollback = r.rollback;
    const again = loadState(ctx, 'boot');
    if (!again.s) return stateUnreadable(ctx, again.code, out);
    s = again.s;
    if (s.pending) {
      log(`boot: the switch ${s.pending.from} -> ${s.pending.to} is still recorded - starting current as it is`);
      return startCurrent(ctx, { action: 'start_current', reason: 'still_pending', from: s.pending.from, to: s.pending.to, ...out });
    }
  }

  let installed = readCurrent(L);
  if (!installed) {
    const h = await healCurrent(ctx, s);
    if (!h.ok) return { action: 'broken', ...(h.fetch ? { fetch: h.fetch } : {}), ...out };
    installed = h.version;
    out.repaired = installed;
  } else if (wasBroken) {
    out.repaired = installed;   // the rollback put the link back
    await notifyRepaired(ctx, installed);
  }

  const miss = liveDbMissing(L);
  if (miss) return stopForData(ctx, 'data_missing', { detail: miss, ...out });

  const v = newestStaged(L, installed, s.bad);
  if (!v) {
    log(`boot: starting ${installed}; nothing newer is staged`);
    return { action: 'none', version: installed, ...out };
  }
  return switchAtBoot(ctx, v, installed, out);
}

// ------------------------------------------------------------------ crashed

/**
 * A fetch that gives up at a deadline `ms` from now (real time, as every network timer): each
 * request made through it is aborted then (its signal: the caller's and the deadline's), and
 * so is the body being read (fetch ties it to that signal). A fetchImpl that ignores the signal
 * still has its answer refused at the deadline.
 */
function fetchWithin(fetchImpl, ms) {
  const started = Date.now();
  const deadline = AbortSignal.timeout(Math.max(1, Math.ceil(ms)));
  const fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    if (deadline.aborted) { reject(deadline.reason); return; }
    const onAbort = () => reject(deadline.reason);
    deadline.addEventListener('abort', onAbort, { once: true });
    const signal = opts && opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    Promise.resolve()
      .then(() => fetchImpl(url, { ...opts, signal }))
      .then(resolve, reject)
      .finally(() => deadline.removeEventListener('abort', onAbort));
  });
  return { fetch, deadline, left: () => ms - (Date.now() - started) };
}

/**
 * A confirmed version (no switch pending) that keeps crashing may never live the 2 minutes the
 * server waits before its first check (runtime.js FIRST_CHECK_MS), so a fixed release would
 * never arrive. restartAfterCrash calls this once it counts CRASHES_BEFORE_NOTIFY crashes within
 * CRASH_WINDOW_MS: ONE look at GitHub's latest release, and a download if it is newer.
 *   - At most once per CRASH_FIX_GAP_MS per version (memo crashFix { version, at }, written BEFORE
 *     asking: a memo that cannot be written means no look, so a loop every ~2 minutes never asks
 *     every ~2 minutes; another version is current only after a switch that confirmed). Not before
 *     GitHub's rate limit lifts (state.nextCheckAt); a rate-limited answer is recorded as the
 *     server's check records it (rateLimited), and does count in the hour.
 *   - Time-limited: CRASH_FIX_TIMEOUT_MS (ctx.crashFixTimeoutMs in tests) for the look-up and the
 *     download together. Every request is aborted at the limit (fetchWithin); stageRelease then
 *     fails and removes its own stage folder, so nothing partial is left (versions\<v> only ever
 *     appears whole: verified, flushed, marked, renamed): reason time_limit. Unpacking a bundle
 *     that was downloaded and verified in time is let finish; if it then fails for its own reason
 *     (flush_failed ...), that reason is reported, even past the limit.
 *   - The server's own verified path: stageRelease checks the signature (every trusted key),
 *     version_mismatch, not_newer and min_from, then size and sha256. The bad list and "newer
 *     than current" are checked before anything is downloaded. Never an older or the same
 *     version: a confirmed version is never taken back (its migrations may have run).
 *   - Nothing is asked when a newer, not-bad version is staged already (boot switches to it at
 *     the next start), without a release key, or when update-state.json cannot be read.
 *   - The download back-off, lastCheckAt and checkTimeouts belong to the server's check and are
 *     left alone; the rate-limit streak is shared (rateLimited / clearRateLimit).
 * Returns null when not due (the look within the hour told the owner), else
 *   { kind:'skip', why }   nothing asked
 *   { kind:'staged', version }
 *   { kind:'none', latest, next } | { kind:'bad', version, next }
 *   { kind:'failed', reason, version?, next, limitMs? }  reason: GitHub's or stageRelease's, or time_limit
 *   { kind:'lock_lost', result }
 * next: when the next look may be (ms).
 */
async function crashFix(ctx, v) {
  const { L, log } = ctx;
  const t = ctx.now().getTime();
  const m = memoOf(ctx);
  if (!m) return { kind: 'skip', why: 'memo' };
  // per version: a fix that confirmed and then keeps crashing itself is looked for (and told) at once
  const last = isObj(m.crashFix) && m.crashFix.version === v ? timeOf(m.crashFix.at) : null;
  if (last !== null && last <= t && t - last < CRASH_FIX_GAP_MS) {
    log(`crashed: looked for a fixed release at ${iso(last)}; the next look is after ${iso(last + CRASH_FIX_GAP_MS)}`);
    return null;
  }
  if (!ctx.publicKey) { log('crashed: no release key - updates are off, so no fixed release is looked for'); return { kind: 'skip', why: 'no_key' }; }
  const st = loadState(ctx, 'crashed');
  if (!st.s) return { kind: 'skip', why: 'state_unreadable' };
  const s = st.s;
  if (s.pending) return { kind: 'skip', why: 'pending' };
  const ready = newestStaged(L, v, s.bad);
  if (ready) {
    log(`crashed: ${ready} is staged already - not asking GitHub; the next boot switches to it`);
    return { kind: 'skip', why: 'staged', version: ready };
  }
  const wait = stillAhead(s.nextCheckAt, t, RATE_LIMIT_MAX_MS);
  if (wait) {
    log(`crashed: not looking for a fixed release before ${iso(wait)} (GitHub rate limit)`);
    return { kind: 'failed', reason: 'rate_limited', next: wait };
  }
  if (!remember(ctx, (x) => { x.crashFix = { version: v, at: iso(t) }; })) {
    log('crashed: data\\update-memo.json cannot be written - no fixed release is looked for (it could not be kept to once an hour)');
    return { kind: 'skip', why: 'memo' };
  }
  const next = t + CRASH_FIX_GAP_MS;
  const limitMs = ctx.crashFixTimeoutMs || CRASH_FIX_TIMEOUT_MS;
  log(`crashed: ${v} keeps crashing - looking for a fixed release on GitHub (at most ${Math.round(limitMs / 1000)} s)`);
  const within = fetchWithin(ctx.fetchImpl || globalThis.fetch, limitMs);
  const outOfTime = (version) => {
    log(`crashed: the look for a fixed release did not finish within ${Math.round(limitMs / 1000)} s - stopped, nothing kept`);
    clearRateLimit(ctx);
    return { kind: 'failed', reason: 'time_limit', ...(version ? { version } : {}), next, limitMs };
  };

  // The look-up's own timeout, cut to what is left of the limit. When it was cut, its timeout IS
  // the limit: it and the limit's abort fire at the same moment, and either may come first.
  const lookupMs = ctx.checkTimeoutMs || 15000;
  const cutMs = Math.max(1, Math.min(lookupMs, within.left()));
  const r = await fetchLatestRelease({
    repo: ctx.repo, apiBase: ctx.apiBase, fetchImpl: within.fetch, allowHttp: ctx.allowHttp === true,
    timeoutMs: cutMs,
  });
  if (!r.ok && (within.deadline.aborted || (cutMs < lookupMs && r.reason === 'timeout'))) return outOfTime(null);
  if (!r.ok) {
    log(`crashed: cannot look for a fixed release: ${r.reason}${r.detail ? ` (${r.detail})` : ''}`);
    if (r.reason === 'rate_limited') {
      const rl = await rateLimited(ctx, t, r.retryAt, v);
      return { kind: 'failed', reason: 'rate_limited', next: Math.max(next, timeOf(rl.until) || next) };
    }
    clearRateLimit(ctx);
    return { kind: 'failed', reason: r.reason, next };
  }
  const y = r.release.version;
  if (compareVersions(y, v) <= 0) {
    clearRateLimit(ctx);
    log(`crashed: no fixed release yet: the latest on GitHub is ${y}`);
    return { kind: 'none', latest: y, next };
  }
  if (s.bad.includes(y)) {
    clearRateLimit(ctx);
    log(`crashed: the latest release, ${y}, failed here before - not tried again`);
    return { kind: 'bad', version: y, next };
  }
  const lost = lockLost(ctx, 'crashed: stage', { version: y });
  if (lost) return { kind: 'lock_lost', result: lost };
  const sr = await stageRelease({
    L, release: r.release, installedVersion: v, publicKey: ctx.publicKey, fetchImpl: within.fetch,
    log, allowHttp: ctx.allowHttp === true, ...applyOpts(ctx),
  });
  if (sr.ok) {
    clearRateLimit(ctx);
    log(`crashed: found ${y} and staged it - starting it now`);
    return { kind: 'staged', version: y };
  }
  const reason = String(sr.reason);
  // time_limit only for a request the limit aborted (the downloader then says network or timeout);
  // a stage that failed for its own reason after the limit (flush_failed, disk_space, bad_hash ...) says that
  if (within.deadline.aborted && ABORTED_DOWNLOAD.test(reason)) return outOfTime(y);
  log(`crashed: could not prepare ${y}: ${reason}${sr.detail ? ` (${sr.detail})` : ''}`);
  if (/^download_(manifest_)?rate_limited$/.test(reason)) {
    const rl = await rateLimited(ctx, t, sr.retryAt, v, { version: y });
    return { kind: 'failed', reason, version: y, next: Math.max(next, timeOf(rl.until) || next) };
  }
  clearRateLimit(ctx);
  return { kind: 'failed', reason, version: y, next };
}

// Why crashFix could not get a fix, in plain words (by the reason without download_ / download_manifest_).
const FIX_WHY = {
  network: 'no internet connection',
  tls: 'HTTPS to GitHub is blocked or inspected on this PC',
  timeout: 'GitHub did not answer in time',
  rate_limited: "GitHub's rate limit",
  bad_signature: 'its signature is not valid',
  min_from: 'it cannot be installed over this version',
  disk_space: 'not enough disk space',
  bad_hash: 'the download is damaged',
  bad_size: 'the download is damaged',
};
const duration = (ms) => (ms >= 2 * 60000 ? `${Math.round(ms / 60000)} minutes` : `${Math.ceil(ms / 1000)} seconds`);
const fixWhy = (f) => (f.reason === 'time_limit'
  ? `it did not finish within ${duration(f.limitMs)}, so it was stopped and nothing was kept`
  : FIX_WHY[String(f.reason).replace(/^download_(manifest_)?/, '')] || 'see data\\update.log');

/** The crash-loop message and its once-a-day key: per version, and per outcome of the look for a fix. */
function crashLoopNote(ctx, v, code, recent, fix) {
  let text = `Chilla: EasyMed ${v} keeps crashing on start (exit ${code}): ${recent} times within ${CRASH_WINDOW_MS / 60000} minutes. `;
  const tail = 'The launcher keeps restarting it. See data\\update.log; recover.cmd goes back one version.';
  if (!fix || fix.kind === 'skip') return [`crash_loop:${v}`, text + tail];
  if (fix.kind === 'staged') {
    return [`crash_loop:${v}:staged:${fix.version}`, text + `It looked for a fixed release: found ${fix.version} (signature checked) `
      + `and switches to it now. If ${fix.version} does not finish starting, it goes back to ${v} by itself.`];
  }
  if (fix.kind === 'none') text += `It looked for a fixed release: none yet (the latest on GitHub is ${fix.latest}). `;
  else if (fix.kind === 'bad') text += `It looked for a fixed release: the latest on GitHub, ${fix.version}, already failed here, so it is not tried again. `;
  else {
    text += (fix.version ? `It looked for a fixed release: found ${fix.version}, but could not prepare it: ` : 'It looked for a fixed release, but could not get one: ')
      + `${fixWhy(fix)} (${fix.reason}). `;
  }
  text += `It looks again after ${whenText(fix.next, ctx.now())} if it still crashes. `;
  let key = `crash_loop:${v}:none`;
  if (fix.kind === 'bad') key = `crash_loop:${v}:bad:${fix.version}`;
  else if (fix.kind !== 'none') key = `crash_loop:${v}:failed:` + (fix.version ? `${fix.version}:` : '') + fix.reason;
  return [key, text + tail];
}

/**
 * No switch pending: the launcher restarts current. A confirmed version that crashed
 * CRASHES_BEFORE_NOTIFY times within CRASH_WINDOW_MS (memo `crashes`, per version) gets one
 * look for a fixed release (crashFix, at most once an hour) and is reported once a day per
 * outcome of that look: nothing rolls a confirmed version back by itself. A look that staged a
 * newer version -> fix_staged { code, from, to } (exitCodeFor: UPDATE_APPLIED_EXIT, so EasyMed.cmd
 * goes to :boot at once and boot switches to it as to any staged version: the database copy,
 * then confirm, or a rollback by the usual rules). Else restart { code, fix? }.
 */
async function restartAfterCrash(ctx, code) {
  const v = readCurrent(ctx.L);
  const t = ctx.now().getTime();
  let recent = 0;
  if (v) {
    remember(ctx, (m) => {
      const c = isObj(m.crashes) && m.crashes.version === v && Array.isArray(m.crashes.at) ? m.crashes.at : [];
      const times = c.map(timeOf).filter((x) => x !== null && x <= t && t - x < CRASH_WINDOW_MS).slice(-20);
      times.push(t);
      m.crashes = { version: v, at: times.map(iso) };
      recent = times.length;
    });
  }
  ctx.log(`server stopped with code ${code}; no update is pending - an ordinary restart`
    + (recent > 1 ? ` (${v}: ${recent} stops within ${CRASH_WINDOW_MS / 60000} minutes)` : ''));
  if (recent < CRASHES_BEFORE_NOTIFY) return { action: 'restart', code };
  const fix = await crashFix(ctx, v);
  if (fix && fix.kind === 'lock_lost') return fix.result;
  // not due: the look within the hour already said what it found
  if (fix !== null) await notifyOnce(ctx, ...crashLoopNote(ctx, v, code, recent, fix));
  if (fix && fix.kind === 'staged') return { action: 'fix_staged', code, from: v, to: fix.version };
  return { action: 'restart', code, ...(fix && fix.kind !== 'skip' ? { fix: without(fix, 'next', 'limitMs') } : {}) };
}

/**
 * EasyMed.cmd, after the server exited with anything but 75.
 *   PORT_BUSY_EXIT (3, also EACCES): never a rollback        -> port_busy
 *   ALREADY_RUNNING_EXIT (4): never a rollback               -> restart { code, reason:'already_running' }
 *     (this run holds the lock, so the other EasyMed is gone: boot again)
 *   DATA_MISSING_EXIT (6): never a rollback                  -> stop_data
 *   anything else (NOT_CONFIRMED_EXIT 5 too): with a pending switch, rollbackPending:
 *     rolled_back { from, to, restored, reason?, attempts?, markedBad?, aside?, asides?, orphans?, now }
 *     stop_data { reason:'live_damaged' | 'data_missing' }  (data_missing: rolled back, no database left)
 *     retry { reason, from, to }       logged; the owner hears once a day when it repeats
 *     rollback_failed { reason, from, to }
 *   no pending switch                                        -> restart { code, fix? } (crash loops reported), or
 *     fix_staged { code, from, to }: a confirmed version kept crashing, and a newer release was staged
 *     (restartAfterCrash, crashFix; exitCodeFor -> UPDATE_APPLIED_EXIT: EasyMed.cmd boots at once)
 * Also: already_running | lock_failed (nothing done) | lock_lost (the rollback or the fix's stage skipped) |
 * state_unreadable (nothing done; told once a day).
 * Messages: "returned to X" only when the rollback really happened (rb.rolledBack).
 */
export async function runCrashed(ctx, exitCode) {
  const { L, log } = ctx;
  const code = Number(exitCode);
  const locked = await takeLock(ctx, 'crashed');
  if (locked) return locked;
  if (code === PORT_BUSY_EXIT) {
    log('server stopped: port 9000 is used by another program or blocked by Windows - not a reason to roll back');
    await notifyOnce(ctx, 'port_busy', 'Chilla: EasyMed cannot start - port 9000 is used by another program or blocked by Windows.');
    return { action: 'port_busy' };
  }
  if (code === ALREADY_RUNNING_EXIT) {
    log('server stopped: another EasyMed held its single-instance lock - not a reason to roll back');
    return { action: 'restart', code, reason: 'already_running' };
  }
  if (code === DATA_MISSING_EXIT) {
    log('server stopped: the database is missing, empty or damaged - not a reason to roll back');
    return stopForData(ctx, 'data_missing', { code });
  }
  const st = loadState(ctx, 'crashed');
  if (!st.s) return stateUnreadable(ctx, st.code);
  const s = st.s;
  if (!s.pending) return restartAfterCrash(ctx, code);
  const p = s.pending;
  const lost = lockLost(ctx, 'crashed: rollback', { from: p.from, to: p.to });
  if (lost) return lost;
  log(`server stopped with code ${exitCode} while the switch ${p.from} -> ${p.to} is not confirmed - rolling back`);
  const rb = await rollbackPending({ L, log, now: ctx.now, ...applyOpts(ctx) });
  const h = await handleRollback(ctx, rb, p);
  if (h.kind === 'done') {
    const miss = liveDbMissing(L);
    if (miss) return stopForData(ctx, 'data_missing', { detail: miss, rollback: h.summary });
    return { action: 'rolled_back', ...h.summary, now: readCurrent(L) };
  }
  if (h.kind === 'none') return restartAfterCrash(ctx, code);
  if (h.kind === 'retry') {
    let count = 1;
    remember(ctx, (m) => {
      const r = m.rollbackRetries;
      count = isObj(r) && r.to === p.to && Number.isInteger(r.count) && r.count > 0 ? r.count + 1 : 1;
      m.rollbackRetries = { to: p.to, count };
    });
    log(`rollback of ${p.to} must wait (${rb.reason}); the launcher tries again (${count} in a row)`);
    if (count >= REPEATS_BEFORE_NOTIFY && rb.reason !== SQLITE_MISSING) await notifyOnce(ctx, `rollback_stuck:${p.to}`, retryText(p.to, rb.reason));
  }
  return h.result;
}

// ------------------------------------------------------------------ recover

/**
 * recover.cmd: one version back, by hand.
 *   A pending switch: rollbackPending (the database copy is restored only when `to` started
 *   and never confirmed), and `to` is marked bad so that boot does not switch straight back:
 *     rolled_back { from, to, restored, ..., now }   (from/to: the switch; now: current)
 *   Otherwise current goes to the newest usable, not-bad version below it; the database is
 *   kept as it is; the version left is marked bad; state.last = { ok:false, from: <now>, to: <left> }:
 *     recovered { from: <was>, to: <now>, now }
 *   nothing { now }  no older version | repaired { now } / broken { fetch? }  (current was missing:
 *   healCurrent's rule, relink.js; fetch: the known version setup can fetch exactly)
 *   recover_failed { reason:'state_write_failed'|'repoint_failed', now } | stop_data | retry |
 *   rollback_failed | already_running | lock_failed | lock_lost | state_unreadable
 */
export async function runRecover(ctx) {
  const { L, log } = ctx;
  const locked = await takeLock(ctx, 'recover');
  if (locked) return locked;
  const s = stateOrNull(ctx, 'recover');
  if (!s) return { action: 'state_unreadable' };
  if (s.pending) {
    const p = s.pending;
    const lost = lockLost(ctx, 'recover: rollback', { from: p.from, to: p.to });
    if (lost) return lost;
    const rb = await rollbackPending({ L, log, now: ctx.now, ...applyOpts(ctx) });
    const h = await handleRollback(ctx, rb, p, { byHand: true });
    if (h.kind === 'done') {
      // recover.cmd means "not this version": boot must not switch straight back to it
      change(ctx, (st) => { if (!st.bad.includes(p.to)) st.bad.push(p.to); }, 'recover: mark bad');
      return { action: 'rolled_back', ...h.summary, now: readCurrent(L) };
    }
    if (h.kind !== 'none') return h.result;
  }
  const cur = readCurrent(L);
  if (!cur) {
    const h = await healCurrent(ctx, s);
    if (h.ok) return { action: 'repaired', now: h.version };
    return h.fetch ? { action: 'broken', fetch: h.fetch } : { action: 'broken' };
  }
  const older = listVersions(L).filter((v) => compareVersions(v, cur) < 0 && !s.bad.includes(v)
    && isUsableVersionDir(path.join(L.versionsDir, v), v));
  if (!older.length) {
    log(`recover: no older usable version on disk (current ${cur})`);
    return { action: 'nothing', now: cur };
  }
  const prev = older[0];
  const lost = lockLost(ctx, 'recover', { now: cur });
  if (lost) return lost;
  // state first: cur is marked bad before current moves, so no boot switches straight back to it
  const added = !s.bad.includes(cur);
  const at = ctx.now().toISOString();
  if (!change(ctx, (st) => {
    if (!st.bad.includes(cur)) st.bad.push(cur);
    st.last = { ok: false, from: prev, to: cur, at, reason: 'recover.cmd' };
  }, 'recover')) {
    return { action: 'recover_failed', reason: 'state_write_failed', now: cur };
  }
  try { pointCurrent(L, prev); } catch (e) {
    log(`recover: cannot move current to ${prev} (${why(e)})`);
    if (added) change(ctx, (st) => { st.bad = st.bad.filter((x) => x !== cur); }, 'recover: undo the bad mark');
    return { action: 'recover_failed', reason: 'repoint_failed', now: readCurrent(L) };
  }
  log(`recover: ${cur} -> ${prev} (database kept as it is; ${cur} marked bad)`);
  await notifyUrgent(ctx, `recover:${cur}:${prev}`, `Chilla: returned by hand from ${cur} to ${prev} (recover.cmd). `
    + `Database kept as it is. ${cur} will not be installed again; a newer release will be.`);   // by hand: never loops
  return { action: 'recovered', from: cur, to: prev, now: prev };
}

// ------------------------------------------------------------------ running server: check and stage

/** Not now: GitHub's rate limit (state.nextCheckAt, even when forced), or asked less than MIN_CHECK_GAP_MS ago. */
function checkGate(s, t, force) {
  const wait = stillAhead(s.nextCheckAt, t, RATE_LIMIT_MAX_MS);
  if (wait) return { action: 'waiting', until: iso(wait) };
  if (force) return null;
  const last = timeOf(s.lastCheckAt);
  return last !== null && t >= last && t - last < MIN_CHECK_GAP_MS ? { action: 'throttled', last: s.lastCheckAt } : null;
}

/**
 * GitHub's rate limit (the API, or a download): no question before its reset time, clamped to
 * [t + 1 min, t + 2 h]. One is only logged. Rate-limited answers in a row (memo rateLimited
 * { since, last }: each no more than RATE_LIMIT_GAP_MS after the one before, with no other
 * outcome between: clearRateLimit) that have lasted RATE_LIMIT_NOTIFY_MS get one message a day:
 * a clinic behind a shared internet address could otherwise stop updating for good, unseen.
 */
async function rateLimited(ctx, t, retryAt, installed, extra = {}) {
  const r = Number.isFinite(retryAt) ? retryAt : t;
  const next = Math.min(Math.max(r, t + RATE_LIMIT_MIN_MS), t + RATE_LIMIT_MAX_MS);
  change(ctx, (st) => { st.nextCheckAt = iso(next); }, 'rate limit');
  let since = t;
  remember(ctx, (m) => {
    const x = isObj(m.rateLimited) ? m.rateLimited : {};
    const s0 = timeOf(x.since);
    const l0 = timeOf(x.last);
    // a streak is kept only while it makes sense by this clock (it never went back past it)
    if (s0 !== null && l0 !== null && s0 <= l0 && l0 <= t && t - l0 <= RATE_LIMIT_GAP_MS) since = s0;
    m.rateLimited = { since: iso(since), last: iso(t) };
  });
  const lasted = t - since;
  ctx.log(`GitHub rate limit: next check after ${iso(next)}` + (lasted > 0 ? ` (rate-limited for ${Math.floor(lasted / 60000)} minutes)` : ''));
  if (lasted >= RATE_LIMIT_NOTIFY_MS) {
    await notifyOnce(ctx, 'net:rate_limited', `Chilla: GitHub has refused update checks for ${Math.floor(lasted / 3600000)} hours `
      + '(rate limit): other computers that share this internet connection may use up its hourly limit. '
      + `EasyMed keeps trying by itself. Still on ${installed}.`);
  }
  return { action: 'rate_limited', until: iso(next), ...extra };
}
/** Any outcome of a question to GitHub that is not a rate limit ends the streak. */
const clearRateLimit = (ctx) => forget(ctx, 'rateLimited');

/**
 * Timeouts in a row (memo checkTimeouts), of the API call or of the bundle download. Counted
 * by each timeout; ended only by an outcome that finishes a check (none, bad, already_staged,
 * staged) or by another failure. The API answering before a bundle times out ends nothing,
 * and download_waiting and rate_limited neither count nor end it.
 */
function noteTimeout(ctx) {
  let n = 1;
  remember(ctx, (m) => {
    n = (Number.isInteger(m.checkTimeouts) && m.checkTimeouts > 0 ? m.checkTimeouts : 0) + 1;
    m.checkTimeouts = n;
  });
  return n;
}
const clearTimeouts = (ctx) => forget(ctx, 'checkTimeouts');

/** No internet: log only. tls: once a day. timeout: once a day when it repeats. Anything else: once a day per reason. */
async function reportNetwork(ctx, reason, installed) {
  if (reason !== 'timeout') clearTimeouts(ctx);
  if (reason === 'network') return;
  if (reason === 'tls') {
    await notifyOnce(ctx, 'net:tls', 'Chilla: cannot reach GitHub over HTTPS (tls): this PC blocks or inspects HTTPS, '
      + `perhaps antivirus HTTPS scanning, or its clock is far off. Still on ${installed}.`);
    return;
  }
  if (reason === 'timeout') {
    if (noteTimeout(ctx) >= REPEATS_BEFORE_NOTIFY) {
      await notifyOnce(ctx, 'net:timeout', `Chilla: checking for updates keeps timing out: the internet here is slow or blocked. Still on ${installed}.`);
    }
    return;
  }
  await notifyOnce(ctx, `check:${reason}`, `Chilla: cannot check for updates (${reason}). Still on ${installed}.`);
}

/** The latest release, staged earlier, has waited more than STAGED_UNAPPLIED_MS (its STAGED_MARK's time): once a day. */
async function stagedNotApplied(ctx, v, installed, t) {
  let since;
  try { since = fs.statSync(path.join(ctx.L.versionsDir, v, STAGED_MARK)).mtimeMs; } catch { return; }
  if (!(t - since > STAGED_UNAPPLIED_MS)) return;
  ctx.log(`${v} was staged ${Math.floor((t - since) / (24 * 3600 * 1000))} days ago and is not applied yet (still on ${installed})`);
  await notifyOnce(ctx, `staged_waiting:${v}`, `Chilla: version ${v} is ready but has not been applied: restart the PC, `
    + `or leave it on between 07:30 and 08:00. Still on ${installed}.`);
}

/** Ask GitHub: { release } when a newer, not-bad, not-staged version is out; else { result } to return. */
async function lookUp(ctx, installed, s, t) {
  const { L, log } = ctx;
  const r = await fetchLatestRelease({
    repo: ctx.repo, apiBase: ctx.apiBase, fetchImpl: ctx.fetchImpl, allowHttp: ctx.allowHttp === true,
    timeoutMs: ctx.checkTimeoutMs || 15000,
  });
  if (!r.ok) {
    log(`cannot check GitHub: ${r.reason}${r.detail ? ` (${r.detail})` : ''}`);
    if (r.reason === 'rate_limited') return { result: await rateLimited(ctx, t, r.retryAt, installed) };
    clearRateLimit(ctx);
    await reportNetwork(ctx, r.reason, installed);
    return { result: { action: 'check_failed', reason: r.reason } };
  }
  const v = r.release.version;
  // nothing left to download. (A release to download ends neither streak yet: its download may time out or be rate-limited.)
  const done = (result) => { clearTimeouts(ctx); clearRateLimit(ctx); return { result }; };
  if (compareVersions(v, installed) <= 0) return done({ action: 'none', version: installed });
  if (s.bad.includes(v)) return done({ action: 'bad', version: v });
  if (isUsableVersionDir(path.join(L.versionsDir, v), v)) {
    clearTimeouts(ctx);
    clearRateLimit(ctx);
    await stagedNotApplied(ctx, v, installed, t);
    return { result: { action: 'already_staged', version: v } };
  }
  return { release: r.release };
}

const clearBackoff = (ctx) => change(ctx, (x) => { delete x.downloadVersion; delete x.downloadFailures; delete x.nextDownloadAt; }, 'download back-off reset');

/**
 * The download back-off that applies to v (state downloadVersion / downloadFailures /
 * nextDownloadAt). It holds for the version that failed and for any version not newer than
 * it (a release list that flaps back to an older one does not reset it); a NEWER version
 * ends it. { failures, version, held, waiting? }: version is what a new failure records,
 * held: a record is still on disk (success clears it), waiting: the result to return.
 */
function downloadBackoff(ctx, s, v, t, force) {
  const on = isPlainVersion(s.downloadVersion) && Number.isInteger(s.downloadFailures) && s.downloadFailures > 0;
  const any = ['downloadVersion', 'downloadFailures', 'nextDownloadAt'].some((k) => s[k] !== undefined);
  if (!on || compareVersions(v, s.downloadVersion) > 0) {
    if (any) clearBackoff(ctx);
    return { failures: 0, version: v, held: false };
  }
  const bo = { failures: s.downloadFailures, version: s.downloadVersion, held: true };
  const next = force ? null : stillAhead(s.nextDownloadAt, t, DOWNLOAD_BACKOFF_MAX_MS);
  return next ? { ...bo, waiting: { action: 'download_waiting', version: v, until: iso(next) } } : bo;
}

/** stageRelease failed: the download back-off (failures of the bundle only, not flush_failed) and the owner's message. */
async function stageFailed(ctx, st, { v, installed, t, bo }) {
  const reason = String(st.reason);
  ctx.log(`could not prepare ${v}: ${reason}${st.detail ? ` (${st.detail})` : ''}`);
  const net = reason.replace(/^download_(manifest_)?/, '');
  const isDownload = reason !== net;
  if (isDownload && net === 'rate_limited') return await rateLimited(ctx, t, st.retryAt, installed, { version: v });
  clearRateLimit(ctx);
  const out = { action: 'stage_failed', version: v, reason };
  if (!BEFORE_BUNDLE.has(reason) && !LOCAL_AFTER_BUNDLE.has(reason) && !reason.startsWith('download_manifest_')) {
    const n = bo.failures + 1;
    const next = t + Math.min(DOWNLOAD_BACKOFF_FIRST_MS * 2 ** (n - 1), DOWNLOAD_BACKOFF_MAX_MS);
    change(ctx, (x) => { x.downloadVersion = bo.version; x.downloadFailures = n; x.nextDownloadAt = iso(next); }, 'download back-off');
    ctx.log(`next try to download ${v} after ${iso(next)} (${n} failed in a row)`);
    out.failures = n;
    out.nextTryAt = iso(next);
  }
  if (isDownload && NETWORKISH.has(net)) {
    await reportNetwork(ctx, net, installed);   // counts a timeout, ends the streak otherwise
  } else {
    clearTimeouts(ctx);
    await notifyOnce(ctx, `stage:${v}:${reason}`, `Chilla: could not prepare update ${v} (${reason}). Still on ${installed}.`
      + (out.nextTryAt ? ` Next try after ${whenText(timeOf(out.nextTryAt), ctx.now())}.` : ''));
  }
  return out;
}

/**
 * The server runtime, every 15 minutes (and update-cli check): ask GitHub for the latest
 * release and stage it. Never switches. Asks at most every MIN_CHECK_GAP_MS (force: a
 * person's `check` skips that and the download back-off), never before state.nextCheckAt
 * (GitHub's rate limit, clamped).
 * Results: already_running | lock_failed | lock_lost { version } | skip { why:'no_current'|'pending' } | no_key |
 *   state_unreadable | waiting { until } | throttled { last } | rate_limited { until, version? } |
 *   check_failed { reason } | none { version } | bad { version } |
 *   already_staged { version } (staged more than 3 days ago: the owner is told once a day) |
 *   download_waiting { version, until } | staged { version } |
 *   stage_failed { version, reason, failures?, nextTryAt? }
 * State keys: lastCheckAt, nextCheckAt, and the download back-off (downloadBackoff: after a
 * failed bundle download, size, sha256 or unpack 2 h, doubling up to 24 h; ended by success or a
 * newer version. Not after flush_failed: this PC's disk, as disk_space).
 * Memo: checkTimeouts (timeouts in a row), rateLimited (rate limits in a row: see rateLimited).
 */
export async function checkAndStage(ctx, { force = false } = {}) {
  const { L, log } = ctx;
  const locked = await takeLock(ctx, 'check');
  if (locked) return locked;
  const installed = readCurrent(L);
  if (!installed) return { action: 'skip', why: 'no_current' };
  if (!ctx.publicKey) { log('check: no release key - updates are off'); return { action: 'no_key' }; }
  const s = stateOrNull(ctx, 'check');
  if (!s) return { action: 'state_unreadable' };
  if (s.pending) return { action: 'skip', why: 'pending' };
  const t = ctx.now().getTime();
  const gate = checkGate(s, t, force);
  if (gate) return gate;
  change(ctx, (st) => { st.lastCheckAt = iso(t); delete st.nextCheckAt; }, 'check time');

  const look = await lookUp(ctx, installed, s, t);
  if (look.result) return look.result;
  const v = look.release.version;
  const bo = downloadBackoff(ctx, s, v, t, force);
  if (bo.waiting) return bo.waiting;
  const lost = lockLost(ctx, 'check: stage', { version: v });   // after GitHub answered: that took a while
  if (lost) return lost;

  const st = await stageRelease({
    L, release: look.release, installedVersion: installed, publicKey: ctx.publicKey, fetchImpl: ctx.fetchImpl,
    log, allowHttp: ctx.allowHttp === true, ...applyOpts(ctx),
  });
  if (st.ok) {
    clearTimeouts(ctx);
    clearRateLimit(ctx);
    if (bo.held) clearBackoff(ctx);
    return { action: 'staged', version: v };
  }
  return stageFailed(ctx, st, { v, installed, t, bo });
}

// ------------------------------------------------------------------ running server: the morning window

/**
 * stopAll(), but never longer than ms: a close that hangs (a keep-alive socket, a busy
 * database) must not leave the clinic half-stopped on the old version. The timer is not
 * unref'd: with everything closed, it is what keeps the process alive until exit(75).
 */
async function stopWithin(ctx, stopAll, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), ms); });
  const stopped = Promise.resolve()
    .then(() => stopAll())
    .then(() => 'done', (e) => { ctx.log(`morning window: stopping did not finish cleanly (${why(e)}); exiting anyway`); return 'failed'; });
  const r = await Promise.race([stopped, timeout]);
  clearTimeout(timer);
  if (r === 'timeout') ctx.log(`morning window: stopping did not finish within ${ms / 1000} s; exiting anyway`);
}

/**
 * The server runtime, every minute. Between 07:30 and 08:00, with a newer staged, not-bad
 * version and nothing pending: stopAll() (Task 12: HTTP, LIS, the bots, the timers, then
 * the database; at most stopTimeoutMs, STOP_ALL_TIMEOUT_MS), then exit(UPDATE_APPLIED_EXIT).
 * EasyMed.cmd goes to :boot, where runBoot switches with no server running. Never calls
 * switchTo. At most once a day (state.windowRestartDay, written before the restart: if it
 * cannot be, there is no restart), so a switch that boot cannot make never restarts the
 * clinic every minute; not within the hour after a failed switch to it (memo nextSwitchAt).
 * Results: outside_window | already_running | lock_failed | lock_lost { to } | skip { why } | state_unreadable |
 *   nothing_staged | switch_waiting { to, until } | already_today { to } |
 *   restarting { from, to } (after exit was called)
 */
export async function maybeSwitchInWindow(ctx, { stopAll = async () => {}, exit, stopTimeoutMs = STOP_ALL_TIMEOUT_MS } = {}) {
  const { L, log } = ctx;
  if (typeof exit !== 'function') { log('morning window: no exit() given - not switching'); return { action: 'skip', why: 'no_exit' }; }
  if (!inMorningWindow(ctx.now())) return { action: 'outside_window' };
  const locked = await takeLock(ctx, 'window');
  if (locked) return locked;
  const installed = readCurrent(L);
  if (!installed) return { action: 'skip', why: 'no_current' };
  const s = stateOrNull(ctx, 'window');
  if (!s) return { action: 'state_unreadable' };
  if (s.pending) return { action: 'skip', why: 'pending' };
  const v = newestStaged(L, installed, s.bad);
  if (!v) return { action: 'nothing_staged' };
  const wait = switchWait(ctx, v, ctx.now().getTime());
  if (wait) return { action: 'switch_waiting', to: v, until: iso(wait) };
  const day = localDay(ctx.now());
  if (s.windowRestartDay === day) return { action: 'already_today', to: v };
  const lost = lockLost(ctx, 'morning window', { to: v });   // never stop the clinic for boot without the lock
  if (lost) return lost;
  if (!change(ctx, (st) => { st.windowRestartDay = day; }, 'window restart')) return { action: 'skip', why: 'state_write_failed' };
  log(`morning window: ${v} is staged - stopping the server; the launcher switches ${installed} -> ${v} at boot`);
  await stopWithin(ctx, stopAll, stopTimeoutMs);
  exit(UPDATE_APPLIED_EXIT);
  return { action: 'restarting', from: installed, to: v };
}
