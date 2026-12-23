import fs from 'node:fs';
import path from 'node:path';
import { makeContext } from './context.js';
import { updateLock, UPDATE_LOCK_PORT } from './lock.js';
import { takeLock, checkAndStage, maybeSwitchInWindow, notifyOnce, hasHistory, SQLITE_MISSING } from './flows.js';
import { markStarted, confirmPending, prune, readNotes } from './apply.js';
import { sqliteProblem, peekLive, liveInUse } from './db-copy.js';
import { readCurrent } from './junction.js';
import { readState } from './state.js';
import { why } from './util.js';
import { ALREADY_RUNNING_EXIT, NOT_CONFIRMED_EXIT, DATA_MISSING_EXIT } from './exit-codes.js';

// UPDATER_V1 — the part of the updater that lives inside the running server (server/index.js).
// Only in an installed folder: EasyMed.cmd sets EASYMED_ROOT, and only it does. `npm start` in a
// dev folder never takes the lock, never asks GitHub and never exits for an update.
// The server's order in installed mode (spec Revision 1; plan carry-forward, Task 12):
//   1. serverContext(): ONE context and ONE update lock for the server's whole life
//   2. prepareStart(), before anything opens the database:
//        the lock (another EasyMed holds it -> ALREADY_RUNNING_EXIT; it cannot be bound at all
//          -> the clinic starts with updates paused) -> SQLite loaded (else NOT_CONFIRMED_EXIT
//          before markStarted: a pending switch then counts as never started) -> with no lock
//          only: the database held open by another connection (another EasyMed ->
//          ALREADY_RUNNING_EXIT) -> the database (missing, empty or damaged while the install has
//          a history, damaged always -> the owner told, DATA_MISSING_EXIT, never a new empty one)
//          -> markStarted (not ok -> NOT_CONFIRMED_EXIT)
//   3. openDb, migrate, bootstrapAdmin (server/index.js)
//   4. confirmStart(): confirmPending BEFORE anything is served or sent (LIS, the bots, the
//      timers, HTTP); retried for about 10 s, then NOT_CONFIRMED_EXIT (nothing was served, so
//      the launcher's rollback may restore the copy)
//   5. HTTP listen; once it listens: the timers and jobs, LIS and the bots (so a second server
//      whose port is taken never starts them beside the first), then
//   6. startUpdaterRuntime(): confirmAfterStart (a monitor only: "updated" + prune, or "does not
//      answer its health check"; never a restore), checkAndStage 2 min after start and every
//      15 min, maybeSwitchInWindow every minute (07:30-08:00: stop everything, exit 75; the
//      launcher's boot switches). One task at a time; nothing after the lock is lost.

export const FIRST_CHECK_MS = 2 * 60 * 1000;
export const CHECK_EVERY_MS = 15 * 60 * 1000;
export const WINDOW_EVERY_MS = 60 * 1000;
export const CONFIRM_TRIES = 10;          // confirmStart: about 10 s of tries ...
export const CONFIRM_WAIT_MS = 1000;      // ... this far apart
// confirmPending reasons that may pass in a moment (antivirus holding update-state.json, the
// `current` link being looked at); anything else means "the launcher must roll back first"
const CONFIRM_RETRY = new Set(['state_unreadable', 'state_write_failed', 'not_linked']);

const samePath = (a, b) => {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

// ------------------------------------------------------------------ one context, one lock

/**
 * The server's update lock: an updateLock() whose loss (its worker thread died: lock.js onLost)
 * pauses updates for the rest of this process's life. `lost` is { at, detail } from then on;
 * acquire() then refuses ({ reason:'error', code:'LOST' }) instead of listening again, so no
 * flow can take it back behind the runtime's back. opts: updateLock's (tests: retries, silentMs).
 */
export function serverLock({ port = UPDATE_LOCK_PORT, log = (line) => console.error('[updater] ' + line), ...opts } = {}) {
  let lost = null;
  const say = (line) => { try { log(line); } catch { /* logging never breaks the lock */ } };
  const inner = updateLock({
    ...opts,
    port,
    log: say,
    onLost: (info) => {
      lost = { at: new Date().toISOString(), detail: String((info && info.detail) || 'unknown') };
      say('updates are paused until EasyMed is restarted: this server no longer holds the update lock, '
        + 'so it stages, restarts for an update and prunes nothing more');
    },
  });
  return {
    get port() { return inner.port; },
    get held() { return inner.held; },
    get lost() { return lost; },
    async acquire() {
      if (lost) return { ok: false, reason: 'error', code: 'LOST', detail: `the update lock was lost at ${lost.at} (${lost.detail})` };
      return inner.acquire();
    },
    release: () => inner.release(),
  };
}

/**
 * ONE context for the whole server process, with ONE serverLock: built once at start and
 * handed to prepareStart, confirmStart and startUpdaterRuntime. Never build a second one in
 * the process: two lock objects conflict, and every flow would then say already_running.
 * Nothing is bound until prepareStart takes the lock.
 */
export function serverContext({ root, echo = true, fetchImpl, now } = {}) {
  let log = null;
  const lock = serverLock({ log: (line) => (log ? log(line) : console.error('[updater] ' + line)) });
  const ctx = makeContext({ root, lock, echo, fetchImpl, now });
  log = ctx.log;
  return ctx;
}

// ------------------------------------------------------------------ before openDb

const DATA_STOP_KEY = 'stop_data:data_missing';   // flows.js stopForData(ctx, 'data_missing')
const DATA_TEXT = {
  missing: 'missing',
  empty: 'empty (0 bytes)',
  no_pages: 'empty (SQLite sees no pages in it)',
  damaged: 'not a readable database (SQLite: not a database, or damaged)',
};

/**
 * The server's own start check, before openDb could create a new empty database (and a
 * first-run admin) where the clinic's data should be. dbFile: the file the server opens.
 *   'missing' | 'empty' (0 bytes) | 'no_pages' (SQLite sees 0 pages: the same test as
 *   apply.js readable(), e.g. a hot -journal over a new file that SQLite rolls back)
 *     ... while this install has a history (flows.js hasHistory: a switch, setup's install,
 *     or before-* / rolled-back-* copies in data\backups); a fresh folder may start empty
 *   'damaged' (SQLite says NOTADB / CORRUPT on open), history or not: never start on it
 *   null: go on (also when the file cannot be looked at: openDb reports that itself)
 * peek: db-copy.js peekLive (tests replace it).
 */
export function startDataProblem({ L, dbFile = L.dbFile, peek = peekLive }) {
  let size;
  try { size = fs.statSync(dbFile).size; } catch (e) {
    if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) return null;
    size = null;
  }
  if (size === null) return hasHistory(L) ? 'missing' : null;
  if (size === 0) return hasHistory(L) ? 'empty' : null;
  let p;
  try { p = peek(dbFile); } catch { return null; }
  if (!p) return null;
  if (p.state === 'damaged') return 'damaged';
  if (p.state === 'absent') return hasHistory(L) ? 'missing' : null;   // gone since it was looked at
  if (p.state === 'ok' && !(p.pages > 0)) return hasHistory(L) ? 'no_pages' : null;
  return null;
}

/** A pending switch is recorded (or update-state.json cannot be read: cannot tell). */
function pendingOrUnknown(L) {
  try { return !!readState(L.stateFile).pending; } catch { return true; }
}

/**
 * Installed mode, server/index.js, BEFORE openDb. In this order:
 *   1. the update lock, held from here to the end of the process (flows.js takeLock):
 *      already_running (another EasyMed: its banner, or a port that accepts and never answers,
 *      code SILENT) -> ALREADY_RUNNING_EXIT, nothing else looked at. lock_failed (another
 *      program listens there, or Windows reserved the port): no updater can hold it then (each
 *      one gets the same), so the clinic starts with updates paused (the owner is told once a
 *      day; the runtime's flows try again), and the marks below still run: they are what keeps
 *      a later rollback right.
 *   2. SQLite, loaded now (better-sqlite3 loads its native file at the first open, not at
 *      import): a failure -> NOT_CONFIRMED_EXIT before markStarted, so a pending switch counts
 *      as never started and the launcher's rollback only moves `current` back (it needs no
 *      SQLite then). With no switch pending the owner is told once a day (the key flows.js uses
 *      for SQLite: one SQLite message a day in all).
 *   3. lock_failed only: with no lock to tell, the database does. Another connection holding it
 *      open (db-copy liveInUse: a running server keeps its WAL database open) means another
 *      EasyMed -> ALREADY_RUNNING_EXIT { dbInUse:true }, before markStarted, so a second server
 *      never migrates beside the first. Not asked while the lock is held: it already answered.
 *   4. the database (startDataProblem) -> the owner is told here (urgent; once a day, under the
 *      key boot and crashed use for it: EasyMed.cmd sends a server exit 6 straight to its
 *      database message without `crashed`, and boot's own check sees only a missing or 0-byte
 *      file), then DATA_MISSING_EXIT and EasyMed.cmd waits for a person (no loop).
 *   5. markStarted: not ok (rollback_needed, rollback_in_progress, not_current, state_unreadable,
 *      state_write_failed, no_running) -> NOT_CONFIRMED_EXIT: do not serve.
 * Returns { ok:true, locked, started? } | { ok:false, exit, reason, ... }. Never throws.
 * sqlite / peek / inUse: db-copy.js's (tests replace them).
 */
export async function prepareStart(ctx, {
  running, dbFile = ctx.L.dbFile, sqlite = sqliteProblem, peek = peekLive, inUse = liveInUse,
} = {}) {
  const { L, log } = ctx;
  const label = `start ${running || '(no version)'}`;
  const stop = (exit, reason, extra = {}) => ({ ok: false, exit, reason, ...extra });
  try {
    const locked = await takeLock(ctx, label);
    if (locked && locked.action === 'already_running') {
      return stop(ALREADY_RUNNING_EXIT, 'already_running', locked.silent ? { silent: true } : {});
    }
    if (locked) log(`${label}: the update lock cannot be taken (${locked.code}) - starting with updates paused`);
    if (!samePath(dbFile, L.dbFile)) {
      log(`${label}: WARNING - the server's database ${dbFile} is not the updater's ${L.dbFile} `
        + '(EASYMED_DATA_DIR and EASYMED_ROOT disagree): switch copies and rollbacks use the updater\'s');
    }

    const sq = sqlite();
    if (sq) {
      log(`${label}: ${sq.detail} - not starting (before markStarted, so a pending switch counts as never started)`);
      if (!pendingOrUnknown(L)) {
        await notifyOnce(ctx, SQLITE_MISSING, `Chilla URGENT: the SQLite module cannot be loaded (${sq.cause || 'unknown'}); `
          + `EasyMed ${running} cannot start. Check that antivirus has not quarantined or locked better_sqlite3.node `
          + '(see data\\update.log).');
      }
      return stop(NOT_CONFIRMED_EXIT, 'sqlite_unavailable', { cause: sq.cause });
    }

    if (locked && inUse(dbFile)) {
      log(`${label}: the update lock cannot be taken and another connection has data\\easymed.db open (another EasyMed) `
        + `- not starting (exit ${ALREADY_RUNNING_EXIT})`);
      return stop(ALREADY_RUNNING_EXIT, 'already_running', { dbInUse: true });
    }

    const gone = startDataProblem({ L, dbFile, peek });
    if (gone) {
      log(`STOP: ${label}: data\\easymed.db is ${DATA_TEXT[gone]} - not starting, and no new empty database is made in its place `
        + `(exit ${DATA_MISSING_EXIT}; a person must restore it from data\\backups)`);
      // the key flows.js stopForData uses for data_missing (boot, crashed 6): one such message a
      // day in all, also when the kind changes between starts (SQLite's recovery of a hot
      // -journal turns 0 pages into 0 bytes, which boot then stops on itself)
      try {
        await notifyOnce(ctx, DATA_STOP_KEY, `Chilla URGENT: EasyMed is stopped - data\\easymed.db is ${DATA_TEXT[gone]}`
          + `${running ? ` (found by EasyMed ${running} as it started)` : ''}. It was not opened, so no new empty database was `
          + 'made in its place. Copies are kept in data\\backups. Restore by hand (docs/RELEASING.md).', { urgent: true });
      } catch (e) { log(`telegram: the database message could not be sent (${why(e)})`); }   // still exit 6
      return stop(DATA_MISSING_EXIT, 'data_missing', { detail: gone });
    }

    const m = markStarted({ L, running, log, now: ctx.now });
    if (!m.ok) {
      log(`${label}: not starting (${m.reason}) - exit ${NOT_CONFIRMED_EXIT}`);
      return stop(NOT_CONFIRMED_EXIT, m.reason);
    }
    return { ok: true, locked: !locked, ...(m.nothing ? {} : { started: true }) };
  } catch (e) {   // nothing above throws by design; if it does, do not serve
    log(`${label}: unexpected error before the database was opened (${why(e)}) - exit ${NOT_CONFIRMED_EXIT}`);
    return stop(NOT_CONFIRMED_EXIT, 'error', { detail: why(e) });
  }
}

// ------------------------------------------------------------------ before serving

/**
 * Installed mode, server/index.js, after openDb / migrate / bootstrapAdmin and BEFORE the LIS
 * listener, the bots, the timers and HTTP listen: confirmPending({ running }). running is
 * this server's own package.json version, always (without it a healthy new server whose
 * `current` link vanished would never confirm, and a later crash would restore over its work).
 *   confirmed -> { ok:true, confirmed:{ from, to } }   the switch is final: never a restore now
 *   nothing, or stale (never took effect, dropped) -> { ok:true, confirmed:null }
 *   state_unreadable | state_write_failed | not_linked -> tried again, `tries` times `waitMs`
 *     apart (about 10 s), then { ok:false, exit:NOT_CONFIRMED_EXIT }
 *   anything else (rollback_needed, rollback_in_progress, not_current, not_running_to,
 *     no_running) -> { ok:false, exit:NOT_CONFIRMED_EXIT } at once
 * Nothing has been served when it fails, so the launcher's rollback may restore the copy.
 */
export async function confirmStart(ctx, { running, tries = CONFIRM_TRIES, waitMs = CONFIRM_WAIT_MS, confirm = confirmPending } = {}) {
  const { L, log } = ctx;
  for (let i = 1; ; i += 1) {
    let c;
    try { c = confirm({ L, running, log, now: ctx.now }); } catch (e) { c = { confirmed: false, reason: 'error', detail: why(e) }; }
    if (c && c.confirmed) return { ok: true, confirmed: { from: c.from, to: c.to } };
    if (c && c.nothing) return { ok: true, confirmed: null };
    if (c && c.stale && !c.reason) return { ok: true, confirmed: null, stale: true };
    const reason = (c && c.reason) || 'unknown';
    if (!CONFIRM_RETRY.has(reason) || i >= tries) {
      log(`start ${running}: not serving - the pending switch cannot be confirmed (${reason}`
        + (i > 1 ? `, ${i} tries` : '') + `) - exit ${NOT_CONFIRMED_EXIT}, the launcher rolls it back`);
      return { ok: false, exit: NOT_CONFIRMED_EXIT, reason, tries: i };
    }
    if (i === 1) log(`start ${running}: cannot confirm yet (${reason}) - trying again for about ${Math.round(((tries - 1) * waitMs) / 1000)} s before serving`);
    await ctx.sleep(waitMs);
  }
}

// ------------------------------------------------------------------ after listen

/** Does this PC's own server answer /api/health with { ok:true }? tries times, waitMs apart. */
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

/**
 * Once HTTP listens, after a start that confirmed a switch (confirmStart's `confirmed`). A
 * monitor only: the switch is already final, and nothing here restores or rolls back.
 *   healthy   -> "Chilla: <from> → <to> updated." (+ the release notes), then prune - only
 *                while this server holds the lock, and never after it was lost
 *                -> { action:'confirmed', from, to }
 *   unhealthy -> logged, the owner told (recover.cmd goes back); nothing pruned, so the
 *                version before stays on disk -> { action:'unhealthy', from, to }
 *   no switch confirmed at this start -> { action:'nothing_pending' }
 * Both messages are said once (urgent: a memo that cannot be written does not drop them).
 */
export async function confirmAfterStart(ctx, { port, confirmed = null, healthy = (p) => selfHealthy(p) } = {}) {
  const { L, log } = ctx;
  if (!confirmed) return { action: 'nothing_pending' };
  const { from, to } = confirmed;
  if (!(await healthy(port))) {
    log(`start: ${from} -> ${to} is confirmed, but ${to} does not answer its own health check on port ${port}`);
    await notifyOnce(ctx, `unhealthy:${from}:${to}`, `Chilla: ${from} → ${to} was installed, but EasyMed ${to} does not answer `
      + `its own health check (http://127.0.0.1:${port}/api/health). It is not rolled back by itself (staff may already `
      + 'have saved work in it): check that EasyMed opens. recover.cmd goes back one version.', { urgent: true });
    return { action: 'unhealthy', from, to };
  }
  const notes = readNotes(L, to);
  await notifyOnce(ctx, `updated:${from}:${to}`, `Chilla: ${from} → ${to} updated.` + (notes ? `\n\n${notes}` : ''), { urgent: true });
  if (ctx.lock && ctx.lock.held === true && !ctx.lock.lost) await prune({ L, log });
  else log('prune: skipped - this server does not hold the update lock');
  return { action: 'confirmed', from, to };
}

/**
 * LIS (the analyzers' port) did not open, or closed: results would stop arriving with only a
 * console line. lis: { port, listening() } from server/index.js, or null (LIS_ENABLED=0).
 * Logged, and the owner told once a day. A monitor only: nothing is restarted.
 */
async function reportLis(ctx, lis) {
  if (!lis || typeof lis.listening !== 'function') return;
  let up;
  try { up = lis.listening(); } catch { return; }
  if (up !== false) return;
  ctx.log(`LIS: the analyzer port ${lis.port} is not open - lab results are not being received`);
  await notifyOnce(ctx, 'lis_down', `Chilla: the lab analyzer port (LIS, TCP ${lis.port}) is not open, so results from the `
    + `analyzers are not received. Another program may hold the port (netstat -ano | findstr :${lis.port}); `
    + 'restart EasyMed once it is free.');
}

/**
 * Started from server/index.js inside the HTTP listen callback, after its `if (err) return;`
 * guard (Express 5 calls back with the error too): only once THIS server listens. Returns
 * null without EASYMED_ROOT (a dev folder: no updates, ever), else { stop, ready } (ready:
 * the confirmAfterStart task; stop: the timers, for tests).
 * ctx: the server's one context (serverContext), never a new one. One task at a time (busy):
 * inside the server acquire() serialises nothing, so checkAndStage, maybeSwitchInWindow,
 * confirmAfterStart and their notifyOnce never overlap; a tick that finds one running is skipped.
 * After the lock is lost (ctx.lock.lost) no update task runs again in this process.
 * stopAll: server/index.js's (HTTP, LIS, the bots, the timers, then the database); the window
 * gives it STOP_ALL_TIMEOUT_MS, then exits 75 anyway. exit: process.exit (tests replace it); it
 * is called only by maybeSwitchInWindow, which only does so between 07:30 and 08:00.
 * flows: tests replace checkAndStage / maybeSwitchInWindow / confirmAfterStart.
 */
export function startUpdaterRuntime({
  ctx = null, port, running = null, confirmed = null, stopAll = async () => {}, lis = null,
  env = process.env, timing = {}, exit = (code) => process.exit(code), flows = {},
} = {}) {
  if (!env.EASYMED_ROOT) return null;
  if (!ctx) throw new TypeError('startUpdaterRuntime needs the server\'s one context (serverContext): never a second lock in the process');
  const { log } = ctx;
  const impl = { checkAndStage, maybeSwitchInWindow, confirmAfterStart, ...flows };
  let busy = false;
  let pausedSaid = false;
  const paused = () => {
    if (!(ctx.lock && ctx.lock.lost)) return false;
    if (!pausedSaid) { pausedSaid = true; log('runtime: updates are paused for the rest of this run (the update lock was lost)'); }
    return true;
  };
  const guarded = (name, fn) => async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { log(`runtime: ${name} failed (${why(e)})`); } finally { busy = false; }
  };
  const timers = [];
  const stopTimers = () => { for (const t of timers.splice(0)) clearTimeout(t); };   // clearTimeout clears intervals too

  const check = guarded('check', async () => {
    if (!paused()) await impl.checkAndStage(ctx);
    await reportLis(ctx, lis);
  });
  const windowTick = guarded('window', async () => {
    if (paused()) return;
    await impl.maybeSwitchInWindow(ctx, {
      stopAll: async () => { stopTimers(); await stopAll(); },
      exit,
      ...(timing.stopTimeoutMs ? { stopTimeoutMs: timing.stopTimeoutMs } : {}),
    });
  });
  const ready = guarded('confirm', () => impl.confirmAfterStart(ctx, { port, confirmed }))();

  timers.push(
    setTimeout(check, timing.firstCheckMs ?? FIRST_CHECK_MS),
    setInterval(check, timing.checkEveryMs ?? CHECK_EVERY_MS),
    setInterval(windowTick, timing.windowEveryMs ?? WINDOW_EVERY_MS),
  );
  // never what keeps the process alive: HTTP does that, and after stopAll the window's own
  // timeout does, until exit(75)
  for (const t of timers) t.unref();
  log(`runtime: watching for updates (running ${running || readCurrent(ctx.L) || 'unknown version'})`);
  return { stop: stopTimers, ready };
}

/**
 * server.close() with a grace time, for stopAll (the morning window gives it STOP_ALL_TIMEOUT_MS
 * in all; HTTP and the website close side by side). New connections are refused at once. An
 * http.Server's idle keep-alive connections are closed at once and then every 100 ms
 * (closeIdleConnections), so a connection closes as soon as its request is answered; a request
 * still running after graceMs is cut (closeAllConnections). Resolves once the server has
 * closed, or after maxMs at the latest. A net.Server (LIS) has no idle/busy list: it stops
 * accepting, and its open connections are left to the exit (pass maxMs).
 */
export function closeServer(srv, { graceMs = 5000, maxMs = graceMs + 2000 } = {}) {
  if (!srv) return Promise.resolve();
  const call = (name) => { try { if (typeof srv[name] === 'function') srv[name](); } catch { /* closing anyway */ } };
  return new Promise((resolve) => {
    let sweep = null;
    let cut = null;
    let end = null;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearInterval(sweep); clearTimeout(cut); clearTimeout(end);
      resolve();
    };
    try { srv.close(done); } catch { done(); return; }
    if (finished) return;   // closed at once: nothing to wait for
    call('closeIdleConnections');
    sweep = setInterval(() => call('closeIdleConnections'), 100);
    cut = setTimeout(() => call('closeAllConnections'), graceMs);
    end = setTimeout(done, maxMs);
  });
}
