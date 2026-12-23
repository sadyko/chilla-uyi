import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { makeInstall, testContext, freeTestPort, listenOnTestPort, tmpDir } from './testkit.js';
import { runBoot, runCrashed, exitCodeFor } from './flows.js';
import { markStarted } from './apply.js';
import { readCurrent } from './junction.js';
import { readState, writeState } from './state.js';
import { readMemo } from './memo.js';
import { updateLock } from './lock.js';
import { setSqliteLoaderForTests } from './db-copy.js';
import {
  confirmAfterStart, confirmStart, prepareStart, selfHealthy, serverContext, serverLock, startDataProblem, startUpdaterRuntime,
  closeServer, CONFIRM_TRIES,
} from './runtime.js';
import { ALREADY_RUNNING_EXIT, NOT_CONFIRMED_EXIT, DATA_MISSING_EXIT, UPDATE_APPLIED_EXIT } from './exit-codes.js';

const DEFAULTS = { pending: null, bad: [], last: null, notified: {} };
const CONFIRMED = { ...DEFAULTS, last: { ok: true, from: '0.9.0', to: '1.0.0', at: '2026-12-01T07:40:00.000Z' } };
const ROOT_ENV = { EASYMED_ROOT: 'C:\\EasyMed-Chilla' };   // only its presence matters: nothing is read from it
const IN_WINDOW = () => new Date(2026, 11, 22, 7, 45);
const NO_SQLITE = () => { throw Object.assign(new Error('The specified module could not be found.'), { code: 'ERR_DLOPEN_FAILED' }); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const memoOf = (L) => readMemo(L.memoFile);

async function waitUntil(cond, ms = 5000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await sleep(5);
  }
}

/** A clinic-like database in WAL mode, as the server leaves it. */
function seed(file, notes = ['live']) {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, note TEXT)');
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    for (const n of notes) ins.run(n);
  } finally { db.close(); }
}
/** A hot -journal over a new file (a copy cut midway): SQLite's own recovery leaves 0 pages. */
function halfCopied(dbFile) {
  const half = path.join(tmpDir(), 'half.db');
  const h = new Database(half);
  h.pragma('cache_size = 1');   // spill pages into the file inside the transaction
  h.exec('BEGIN; CREATE TABLE x (y)');
  const ins = h.prepare('INSERT INTO x VALUES (?)');
  for (let i = 0; i < 200; i += 1) ins.run('z'.repeat(500));
  fs.copyFileSync(half, dbFile);
  fs.copyFileSync(half + '-journal', dbFile + '-journal');
  h.exec('ROLLBACK'); h.close();
}
function notes(file) {
  const db = new Database(file, { fileMustExist: true, readonly: true });
  try { return db.prepare('SELECT note FROM visits ORDER BY id').all().map((r) => r.note); } finally { db.close(); }
}

/** Files under data\ (but the logs) with size and mtime: "nothing in data was touched". */
function dataSnapshot(L) {
  const out = {};
  const walk = (dir) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.name !== 'update.log') { const st = fs.statSync(p); out[path.relative(L.dataDir, p)] = `${st.size}:${st.mtimeMs}`; }
    }
  };
  walk(L.dataDir);
  return out;
}

/**
 * 1.0.0 -> 1.1.0 switched at boot, as EasyMed.cmd leaves it before starting the server. ctx is
 * the server's: `lock` (default fakeLock) is the lock under test; boot ran with its own.
 */
async function switched({ versions = ['1.0.0', '1.1.0'], current = '1.0.0', lock } = {}) {
  const L = makeInstall({ versions, current });
  fs.writeFileSync(path.join(L.versionsDir, '1.1.0', 'RELEASE_NOTES.md'), 'Faster queue screen.\n');
  seed(L.dbFile);
  const r = await runBoot(testContext({ L }));
  assert.equal(r.action, 'switched', JSON.stringify(r));
  const messages = [];
  const logs = [];
  const ctx = testContext({ L, messages, logs, ...(lock ? { lock } : {}) });
  return { L, ctx, messages, logs };
}

/** lock.acquire() with its worker caught, so that a test can make it die (as lock.test.js does). */
async function acquireCatching(lock) {
  let worker = null;
  const realUnref = Worker.prototype.unref;
  Worker.prototype.unref = function unref() { worker = this; return realUnref.call(this); };
  try { assert.deepEqual(await lock.acquire(), { ok: true }); } finally { Worker.prototype.unref = realUnref; }
  assert.ok(worker, 'the worker was caught');
  return worker;
}

// ---------------------------------------------------------------- the start, in the server's order

test('a start after a switch: lock, markStarted, confirm before serving; once healthy "updated" with the notes, then prune', async () => {
  const { L, ctx, messages } = await switched({ versions: ['0.8.0', '0.9.0', '1.0.0', '1.1.0'] });
  assert.deepEqual(await prepareStart(ctx, { running: '1.1.0' }), { ok: true, locked: true, started: true });
  assert.ok(readState(L.stateFile).pending.startedAt, 'markStarted: from now on a rollback restores the copy');
  const c = await confirmStart(ctx, { running: '1.1.0' });
  assert.deepEqual(c, { ok: true, confirmed: { from: '1.0.0', to: '1.1.0' } });
  assert.equal(readState(L.stateFile).pending, null, 'final before anything was served');
  assert.equal(readState(L.stateFile).last.ok, true);
  assert.deepEqual(messages, [], 'the owner hears once it answers');

  assert.deepEqual(await confirmAfterStart(ctx, { port: 0, confirmed: c.confirmed, healthy: async () => true }),
    { action: 'confirmed', from: '1.0.0', to: '1.1.0' });
  assert.deepEqual(messages, ['Chilla: 1.0.0 → 1.1.0 updated.\n\nFaster queue screen.']);
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['0.9.0', '1.0.0', '1.1.0'], 'pruned: current + the two before it');
  assert.deepEqual(await confirmAfterStart(ctx, { port: 0, confirmed: null, healthy: async () => true }), { action: 'nothing_pending' });
});

test('unhealthy after the confirm: a monitor only - told once, never rolled back or pruned', async () => {
  const { L, ctx, messages } = await switched({ versions: ['0.8.0', '0.9.0', '1.0.0', '1.1.0'] });
  await prepareStart(ctx, { running: '1.1.0' });
  const c = await confirmStart(ctx, { running: '1.1.0' });
  const r = await confirmAfterStart(ctx, { port: 23456, confirmed: c.confirmed, healthy: async () => false });
  assert.deepEqual(r, { action: 'unhealthy', from: '1.0.0', to: '1.1.0' });
  assert.equal(readState(L.stateFile).pending, null, 'still confirmed: no restore can follow');
  assert.equal(readCurrent(L), '1.1.0');
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla: 1\.0\.0 → 1\.1\.0 was installed, but EasyMed 1\.1\.0 does not answer its own health check \(http:\/\/127\.0\.0\.1:23456\/api\/health\)\. It is not rolled back by itself/);
  assert.match(messages[0], /recover\.cmd goes back one version\.$/);
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['0.8.0', '0.9.0', '1.0.0', '1.1.0'], 'nothing pruned');
  assert.equal((await runCrashed(ctx, 1)).action, 'restart', 'a later crash is an ordinary restart');
  assert.deepEqual([readCurrent(L), notes(L.dbFile)], ['1.1.0', ['live']]);
});

test('selfHealthy asks /api/health on this PC', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); return; }
    res.writeHead(404); res.end();
  });
  const port = await listenOnTestPort(srv);
  try {
    assert.equal(await selfHealthy(port, { tries: 1 }), true);
  } finally { await new Promise((r) => srv.close(r)); }
  assert.equal(await selfHealthy(port, { tries: 2, waitMs: 10 }), false, 'nobody there');
});

test('a start with nothing pending writes nothing and serves', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const before = { state: fs.readFileSync(L.stateFile, 'utf8'), data: dataSnapshot(L) };
  const ctx = testContext({ L });
  assert.deepEqual(await prepareStart(ctx, { running: '1.0.0' }), { ok: true, locked: true });
  assert.deepEqual(await confirmStart(ctx, { running: '1.0.0' }), { ok: true, confirmed: null });
  assert.equal(fs.readFileSync(L.stateFile, 'utf8'), before.state);
  assert.deepEqual(dataSnapshot(L), before.data);
});

// ---------------------------------------------------------------- the lock

test('another EasyMed holds the lock: exit 4 before anything - not the state, not the database', async () => {
  const port = await freeTestPort();
  const holder = updateLock({ port, retries: 0 });   // the first EasyMed's server
  const { L, ctx, messages } = await switched({ lock: serverLock({ port, retries: 0, log: () => {} }) });
  const before = { state: fs.readFileSync(L.stateFile, 'utf8'), data: dataSnapshot(L) };
  assert.deepEqual(await holder.acquire(), { ok: true });
  try {
    const r = await prepareStart(ctx, { running: '1.1.0' });
    assert.deepEqual(r, { ok: false, exit: ALREADY_RUNNING_EXIT, reason: 'already_running' });
    assert.equal(fs.readFileSync(L.stateFile, 'utf8'), before.state, 'markStarted did not run');
    assert.deepEqual(dataSnapshot(L), before.data);
    assert.deepEqual(messages, []);
  } finally { await holder.release(); await ctx.lock.release(); }
});

test('a lock port that accepts and never answers (SILENT) is busy too: exit 4', async () => {
  const sockets = new Set();
  const other = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); });
  const port = await listenOnTestPort(other);
  try {
    const { L, ctx } = await switched({ lock: serverLock({ port, retries: 0, silentMs: 200, log: () => {} }) });
    const state = fs.readFileSync(L.stateFile, 'utf8');
    const r = await prepareStart(ctx, { running: '1.1.0' });
    assert.deepEqual(r, { ok: false, exit: ALREADY_RUNNING_EXIT, reason: 'already_running', silent: true });
    assert.equal(fs.readFileSync(L.stateFile, 'utf8'), state);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => other.close(resolve));
  }
});

test('a lock that cannot be bound at all: the clinic starts with updates paused, the marks still run, the owner is told once', async () => {
  const port = await freeTestPort();
  const { L, ctx, messages, logs } = await switched({ lock: serverLock({ port, host: '192.0.2.1', retries: 0, log: () => {} }) });
  const r = await prepareStart(ctx, { running: '1.1.0' });
  assert.deepEqual(r, { ok: true, locked: false, started: true });
  assert.ok(readState(L.stateFile).pending.startedAt);
  assert.ok(logs.some((l) => /starting with updates paused/.test(l)), logs.join('\n'));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /cannot take its lock .*Updates and rollbacks are paused until it can/);
  assert.equal((await confirmStart(ctx, { running: '1.1.0' })).ok, true);
  const c = { from: '1.0.0', to: '1.1.0' };
  await confirmAfterStart(ctx, { port: 0, confirmed: c, healthy: async () => true });
  assert.ok(logs.some((l) => /prune: skipped - this server does not hold the update lock/.test(l)));
});

test('serverContext: one context with one lock; nothing bound until the start takes it', async () => {
  const ctx = serverContext({ root: tmpDir(), echo: false });
  assert.equal(ctx.lock.held, false);
  assert.equal(ctx.lock.lost, null);
  assert.equal(ctx.allowHttp, false);
  assert.equal(typeof ctx.lock.acquire, 'function');
});

test('a lost lock: logged, acquire refused from then on, the runtime runs no update task again', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const logs = [];
  const lock = serverLock({ port: await freeTestPort(), retries: 0, log: (m) => logs.push(m) });
  const worker = await acquireCatching(lock);
  const ctx = testContext({ L, logs, lock, now: IN_WINDOW });
  const calls = { check: 0, window: 0 };
  const rt = startUpdaterRuntime({
    ctx, port: 0, env: ROOT_ENV, exit: () => { throw new Error('no exit expected'); },
    timing: { firstCheckMs: 1, checkEveryMs: 5, windowEveryMs: 5 },
    flows: { checkAndStage: async () => { calls.check += 1; }, maybeSwitchInWindow: async () => { calls.window += 1; } },
  });
  try {
    await waitUntil(() => calls.check > 1 && calls.window > 1);
    await worker.terminate();   // in real life: out of memory, or a bug in the worker
    await waitUntil(() => lock.lost !== null);
    assert.equal(lock.held, false);
    await sleep(30);
    const seen = { ...calls };
    await sleep(80);
    assert.deepEqual(calls, seen, 'paused for the rest of the run');
    const again = await lock.acquire();
    assert.deepEqual([again.ok, again.reason, again.code], [false, 'error', 'LOST']);
    assert.match(again.detail, /^the update lock was lost at /);
    assert.ok(logs.some((l) => /^lock lost: the lock worker stopped/.test(l)), logs.join('\n'));
    assert.ok(logs.some((l) => /updates are paused until EasyMed is restarted/.test(l)));
    assert.equal(logs.filter((l) => /runtime: updates are paused for the rest of this run/.test(l)).length, 1, 'said once');
    assert.equal(lock.held, false, 'never taken back');
  } finally { rt.stop(); await lock.release(); }
});

// ---------------------------------------------------------------- SQLite

test('SQLite cannot be loaded: exit 5 BEFORE markStarted, so the rollback only moves current back and names the cause', async () => {
  const { L, ctx, messages } = await switched();
  const undo = setSqliteLoaderForTests(NO_SQLITE);
  try {
    const r = await prepareStart(ctx, { running: '1.1.0' });
    assert.deepEqual(r, { ok: false, exit: NOT_CONFIRMED_EXIT, reason: 'sqlite_unavailable', cause: 'ERR_DLOPEN_FAILED' });
    assert.equal(readState(L.stateFile).pending.startedAt, undefined, 'never started');
    assert.deepEqual(messages, [], 'a switch is pending: the launcher reports it');

    const rb = await runCrashed(ctx, NOT_CONFIRMED_EXIT);   // EasyMed.cmd: crashed 5, SQLite still missing
    assert.deepEqual([rb.action, rb.reason, rb.restored, rb.sqlite, rb.now], ['rolled_back', 'never_started', false, 'ERR_DLOPEN_FAILED', '1.0.0']);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /^Chilla: the update to 1\.1\.0 could not be applied, back on 1\.0\.0 \(it stopped before it started; try 1 of 3\)\. /);
    assert.match(messages[0], /The likely cause: the SQLite module cannot be loaded \(ERR_DLOPEN_FAILED\) - check that antivirus has not quarantined or locked better_sqlite3\.node\./);

    // 1.0.0's server then: nothing pending, so the owner hears it from the server, once a day
    assert.equal((await prepareStart(ctx, { running: '1.0.0' })).reason, 'sqlite_unavailable');
    assert.equal((await prepareStart(ctx, { running: '1.0.0' })).reason, 'sqlite_unavailable');
    assert.equal(messages.length, 2);
    assert.match(messages[1], /^Chilla URGENT: the SQLite module cannot be loaded \(ERR_DLOPEN_FAILED\); EasyMed 1\.0\.0 cannot start\. /);
    assert.equal(memoOf(L).notified.sqlite_unavailable, '2026-12-21', 'the key flows.js uses: one SQLite message a day');
  } finally { undo(); }
  assert.deepEqual(notes(L.dbFile), ['live']);
});

// ---------------------------------------------------------------- no new empty database

test('a missing database where the install has a history: exit 6, nothing created, not marked started', async () => {
  for (const history of ['backup', 'installed', 'rolled-back']) {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    if (history === 'backup') { fs.mkdirSync(L.backupsDir); fs.writeFileSync(path.join(L.backupsDir, 'before-1.1.0-20261221-0740.db'), 'x'); }
    if (history === 'rolled-back') { fs.mkdirSync(L.backupsDir); fs.writeFileSync(path.join(L.backupsDir, 'rolled-back-1.1.0-20261221-0740.db'), 'x'); }
    if (history === 'installed') writeState(L.stateFile, { ...DEFAULTS, installed: { version: '1.0.0', at: '2026-12-20T10:00:00.000Z' } });
    const ctx = testContext({ L });
    const r = await prepareStart(ctx, { running: '1.0.0' });
    assert.deepEqual(r, { ok: false, exit: DATA_MISSING_EXIT, reason: 'data_missing', detail: 'missing' }, history);
    assert.equal(fs.existsSync(L.dbFile), false, history);
  }
});

test('an empty database (0 bytes, or 0 pages after SQLite rolls back a hot -journal) with a history: exit 6; with a switch pending it stays unstarted', async () => {
  const { L, ctx } = await switched();
  fs.writeFileSync(L.dbFile, '');
  fs.rmSync(L.dbFile + '-wal', { force: true });
  fs.rmSync(L.dbFile + '-shm', { force: true });
  const pending = readState(L.stateFile).pending;
  assert.deepEqual(await prepareStart(ctx, { running: '1.1.0' }), { ok: false, exit: DATA_MISSING_EXIT, reason: 'data_missing', detail: 'empty' });
  assert.deepEqual(readState(L.stateFile).pending, pending, 'not marked started');
  assert.equal(fs.statSync(L.dbFile).size, 0, 'not turned into a new database');

  fs.rmSync(L.dbFile);
  halfCopied(L.dbFile);
  assert.ok(fs.statSync(L.dbFile).size > 0, 'not 0 bytes: only SQLite can tell it is empty');
  assert.deepEqual(await prepareStart(ctx, { running: '1.1.0' }), { ok: false, exit: DATA_MISSING_EXIT, reason: 'data_missing', detail: 'no_pages' });
  assert.deepEqual(readState(L.stateFile).pending, pending);
});

test('a file that is not a database: exit 6 even in a fresh folder; a fresh folder may start without one, or with an empty one', () => {
  const L = makeInstall();
  assert.equal(startDataProblem({ L }), null, 'fresh: the server creates its first database');
  fs.writeFileSync(L.dbFile, '');
  assert.equal(startDataProblem({ L }), null, 'fresh and empty: as today');
  fs.writeFileSync(L.dbFile, Buffer.alloc(8192, 'not a database '));
  assert.equal(startDataProblem({ L }), 'damaged');
  const M = makeInstall();
  seed(M.dbFile);
  writeState(M.stateFile, CONFIRMED);
  assert.equal(startDataProblem({ L: M }), null, 'a real database');
  assert.equal(startDataProblem({ L: M, dbFile: path.join(tmpDir(), 'easymed.db') }), 'missing', 'the file the server opens is what counts');
});

test('the server refuses the database (damaged, or SQLite sees 0 pages): exactly one urgent message, then exit 6 - EasyMed.cmd calls no `crashed` for it', async () => {
  const notADb = (f) => fs.writeFileSync(f, Buffer.alloc(64 * 1024, 'not a database '));
  // bootSees: boot's own check (liveDbMissing: missing or 0 bytes) stops these before any server
  // starts and says so itself; the server meets them only if the file changed in between
  const kinds = [
    { kind: 'not a database', detail: 'damaged', make: notADb },
    {
      kind: 'header kept, garbage after',
      detail: 'damaged',
      make: (f) => {
        const bytes = Buffer.alloc(64 * 1024, 'not a database ');
        Buffer.from('SQLite format 3\0').copy(bytes, 0);
        fs.writeFileSync(f, bytes);
      },
    },
    { kind: '0 pages', detail: 'no_pages', make: (f) => halfCopied(f) },
    { kind: '0 bytes', detail: 'empty', make: (f) => fs.writeFileSync(f, ''), bootSees: true },
    { kind: 'missing', detail: 'missing', make: () => {}, bootSees: true },
  ];
  for (const { kind, detail, make, bootSees } of kinds) {
    const L = makeInstall();
    writeState(L.stateFile, CONFIRMED);
    make(L.dbFile);
    const messages = [];
    const ctx = testContext({ L, messages });
    if (!bootSees) {
      const boot = await runBoot(ctx);
      assert.equal(exitCodeFor(boot), 0, `${kind}: boot starts the server (${boot.action})`);
      assert.deepEqual(messages, [], `${kind}: boot said nothing`);
    }
    const r = await prepareStart(ctx, { running: '1.0.0' });
    assert.deepEqual(r, { ok: false, exit: DATA_MISSING_EXIT, reason: 'data_missing', detail }, kind);
    assert.equal(messages.length, 1, kind);
    assert.match(messages[0], /^Chilla URGENT: EasyMed is stopped - data\\easymed\.db is .+ \(found by EasyMed 1\.0\.0 as it started\)\. /, kind);
    assert.match(messages[0], /It was not opened, so no new empty database was made in its place\. Copies are kept in data\\backups\. Restore by hand/, kind);
    assert.equal(memoOf(L).notified['stop_data:data_missing'], '2026-12-21', `${kind}: the key boot and crashed use for it`);
    await prepareStart(ctx, { running: '1.0.0' });   // a person restarts the same day (0 pages is 0 bytes by now)
    assert.equal(messages.length, 1, `${kind}: once a day`);
    const again = await runBoot(ctx);   // ... and boot stops on what it can see itself: no second message
    assert.equal(messages.length, 1, `${kind}: one database message a day in all (${again.action})`);
  }

  // urgent: a memo that cannot be used does not drop it (the launcher waits for a key, so no storm)
  const L = makeInstall();
  writeState(L.stateFile, CONFIRMED);
  notADb(L.dbFile);
  fs.mkdirSync(L.memoFile);
  const messages = [];
  assert.equal((await prepareStart(testContext({ L, messages }), { running: '1.0.0' })).exit, DATA_MISSING_EXIT);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /data\\easymed\.db is not a readable database/);
});

test('lock_failed: a database another connection holds open means another EasyMed runs - exit 4, not marked started; with the lock held it is no reason to stop', async () => {
  const port = await freeTestPort();
  const { L, ctx, logs } = await switched({ lock: serverLock({ port, host: '192.0.2.1', retries: 0, log: () => {} }) });
  const other = new Database(L.dbFile);   // the first server: its WAL database stays open
  try {
    other.pragma('journal_mode = WAL');
    other.prepare('SELECT COUNT(*) FROM visits').get();
    const before = readState(L.stateFile).pending;
    const r = await prepareStart(ctx, { running: '1.1.0' });
    assert.deepEqual(r, { ok: false, exit: ALREADY_RUNNING_EXIT, reason: 'already_running', dbInUse: true });
    assert.deepEqual(readState(L.stateFile).pending, before, 'not marked started');
    assert.ok(logs.some((l) => /cannot be taken and another connection has data\\easymed\.db open \(another EasyMed\)/.test(l)), logs.join('\n'));
  } finally { other.close(); }
  // the first server has stopped: the clinic starts (updates paused), the marks run
  assert.deepEqual(await prepareStart(ctx, { running: '1.1.0' }), { ok: true, locked: false, started: true });

  // the lock held as usual: the lock answered, the database is not asked
  const held = await switched();
  const open = new Database(held.L.dbFile);
  try {
    open.pragma('journal_mode = WAL');
    open.prepare('SELECT COUNT(*) FROM visits').get();
    let asked = 0;
    const r = await prepareStart(held.ctx, { running: '1.1.0', inUse: () => { asked += 1; return true; } });
    assert.deepEqual(r, { ok: true, locked: true, started: true });
    assert.equal(asked, 0);
  } finally { open.close(); }
});

// ---------------------------------------------------------------- markStarted / confirmPending refusals

test('markStarted refuses (rollback needed): exit 5 at once, nothing written', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  writeState(L.stateFile, { ...CONFIRMED, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
  const state = fs.readFileSync(L.stateFile, 'utf8');
  const r = await prepareStart(testContext({ L }), { running: '1.0.0' });
  assert.deepEqual(r, { ok: false, exit: NOT_CONFIRMED_EXIT, reason: 'rollback_needed' });
  assert.equal(fs.readFileSync(L.stateFile, 'utf8'), state);
});

test('confirmStart: a reason that may pass is tried again for about 10 s; one that cannot exits 5 at once', async () => {
  const L = makeInstall();
  const sleeps = [];
  const ctx = { ...testContext({ L }), sleep: async (ms) => { sleeps.push(ms); } };
  let n = 0;
  const flaky = () => { n += 1; return n < 3 ? { confirmed: false, reason: 'state_write_failed' } : { confirmed: true, from: '1.0.0', to: '1.1.0' }; };
  assert.deepEqual(await confirmStart(ctx, { running: '1.1.0', confirm: flaky }), { ok: true, confirmed: { from: '1.0.0', to: '1.1.0' } });
  assert.deepEqual(sleeps, [1000, 1000]);

  for (const reason of ['state_unreadable', 'state_write_failed', 'not_linked']) {
    sleeps.length = 0;
    const r = await confirmStart(ctx, { running: '1.1.0', confirm: () => ({ confirmed: false, reason }) });
    assert.deepEqual(r, { ok: false, exit: NOT_CONFIRMED_EXIT, reason, tries: CONFIRM_TRIES }, reason);
    assert.equal(sleeps.length, CONFIRM_TRIES - 1);
    assert.equal(sleeps.reduce((a, b) => a + b, 0), 9000, 'about 10 s in all');
  }
  for (const reason of ['rollback_needed', 'rollback_in_progress', 'not_current', 'not_running_to', 'no_running']) {
    sleeps.length = 0;
    assert.deepEqual(await confirmStart(ctx, { running: '1.1.0', confirm: () => ({ confirmed: false, reason }) }),
      { ok: false, exit: NOT_CONFIRMED_EXIT, reason, tries: 1 }, reason);
    assert.deepEqual(sleeps, []);
  }
  assert.deepEqual(await confirmStart(ctx, { running: '1.0.0', confirm: () => ({ confirmed: false, stale: true }) }), { ok: true, confirmed: null, stale: true });
  assert.equal((await confirmStart(ctx, { running: '1.0.0', confirm: () => ({ confirmed: false, stale: true, reason: 'state_write_failed' }), tries: 2 })).ok, false);
});

test('confirmStart with an update-state.json that cannot be read: never "nothing pending", exit 5 after the tries', async () => {
  const { L, ctx } = await switched();
  assert.deepEqual(markStarted({ L, running: '1.1.0' }), { ok: true });
  for (const f of [L.stateFile, L.stateFile + '.bak']) fs.rmSync(f, { force: true });
  fs.mkdirSync(L.stateFile);   // EISDIR on every read
  const r = await confirmStart(ctx, { running: '1.1.0', tries: 3, waitMs: 1 });
  assert.deepEqual(r, { ok: false, exit: NOT_CONFIRMED_EXIT, reason: 'state_unreadable', tries: 3 });
});

// ---------------------------------------------------------------- the runtime

test('without EASYMED_ROOT (a dev folder) the updater stays off', () => {
  assert.equal(startUpdaterRuntime({ ctx: null, port: 9000, env: {} }), null);
  assert.throws(() => startUpdaterRuntime({ ctx: null, port: 0, env: ROOT_ENV }), /one context/);
});

test('the morning window: the runtime stops everything and exits 75; it never switches itself', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });   // 1.1.0 staged
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const logs = [];
  const ctx = testContext({ L, logs, now: IN_WINDOW });
  const order = [];
  const exits = [];
  const rt = startUpdaterRuntime({
    ctx, port: 0, env: ROOT_ENV, running: '1.0.0',
    stopAll: async () => { order.push('stopAll'); },
    exit: (code) => { order.push('exit'); exits.push(code); },
    timing: { firstCheckMs: 1e9, checkEveryMs: 1e9, windowEveryMs: 5 },
  });
  try {
    await waitUntil(() => exits.length > 0);
    await sleep(50);
    assert.deepEqual(exits, [UPDATE_APPLIED_EXIT], 'once: the runtime timers were stopped with everything else');
    assert.deepEqual(order, ['stopAll', 'exit']);
    assert.equal(readCurrent(L), '1.0.0', 'the switch is boot\'s');
    assert.equal(readState(L.stateFile).pending, null);
    assert.equal(readState(L.stateFile).windowRestartDay, '2026-12-22');
    assert.ok(logs.some((l) => l === 'runtime: watching for updates (running 1.0.0)'), logs.join('\n'));
  } finally { rt.stop(); }
});

test('the morning window: a stopAll that hangs still ends in exit 75 (its timeout); outside the window nothing exits', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, CONFIRMED);
  const exits = [];
  const rt = startUpdaterRuntime({
    ctx: testContext({ L, now: IN_WINDOW }), port: 0, env: ROOT_ENV,
    stopAll: () => new Promise(() => {}),   // a close that never finishes
    exit: (code) => exits.push(code),
    timing: { firstCheckMs: 1e9, checkEveryMs: 1e9, windowEveryMs: 5, stopTimeoutMs: 50 },
  });
  try { await waitUntil(() => exits.length > 0); } finally { rt.stop(); }
  assert.deepEqual(exits, [UPDATE_APPLIED_EXIT]);

  const M = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const out = [];
  const rt2 = startUpdaterRuntime({
    ctx: testContext({ L: M, now: () => new Date(2026, 11, 22, 8, 0) }), port: 0, env: ROOT_ENV,
    exit: (code) => out.push(code), timing: { firstCheckMs: 1e9, checkEveryMs: 1e9, windowEveryMs: 5 },
  });
  try { await sleep(80); } finally { rt2.stop(); }
  assert.deepEqual(out, []);
  assert.equal(readState(M.stateFile).windowRestartDay, undefined);
});

test('the runtime runs one task at a time: a window tick never overlaps a check', async () => {
  const L = makeInstall();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const seen = [];
  let inCheck = false;
  const rt = startUpdaterRuntime({
    ctx: testContext({ L }), port: 0, env: ROOT_ENV,
    timing: { firstCheckMs: 1, checkEveryMs: 1e9, windowEveryMs: 5 },
    flows: {
      checkAndStage: async () => { inCheck = true; seen.push('check'); await gate; inCheck = false; },
      maybeSwitchInWindow: async () => { seen.push(inCheck ? 'OVERLAP' : 'window'); },
    },
  });
  try {
    await waitUntil(() => seen.includes('check'));
    await sleep(60);
    // a tick may come before the first check (the timer lists are Node's, shared by duration);
    // what counts is that none runs while the check does
    const started = seen.indexOf('check');
    assert.deepEqual(seen.slice(started + 1), [], 'window ticks are skipped while the check runs');
    release();
    await waitUntil(() => seen.lastIndexOf('window') > started);
    assert.ok(!seen.includes('OVERLAP'));
  } finally { rt.stop(); }
});

test('the runtime starts with confirmAfterStart for the switch this start confirmed', async () => {
  const L = makeInstall();
  const got = [];
  const rt = startUpdaterRuntime({
    ctx: testContext({ L }), port: 4321, env: ROOT_ENV, confirmed: { from: '1.0.0', to: '1.1.0' },
    timing: { firstCheckMs: 1e9, checkEveryMs: 1e9, windowEveryMs: 1e9 },
    flows: { confirmAfterStart: async (c, o) => { got.push(o); } },
  });
  try { await rt.ready; } finally { rt.stop(); }
  assert.deepEqual(got, [{ port: 4321, confirmed: { from: '1.0.0', to: '1.1.0' } }]);
});

test('LIS that did not open is reported once a day by the runtime (a monitor only)', async () => {
  const L = makeInstall();
  const messages = [];
  const logs = [];
  let checks = 0;
  const rt = startUpdaterRuntime({
    ctx: testContext({ L, messages, logs }), port: 0, env: ROOT_ENV,
    lis: { port: 25750, listening: () => false },
    timing: { firstCheckMs: 1, checkEveryMs: 5, windowEveryMs: 1e9 },
    flows: { checkAndStage: async () => { checks += 1; } },
  });
  try { await waitUntil(() => checks >= 3); } finally { rt.stop(); }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla: the lab analyzer port \(LIS, TCP 25750\) is not open, so results from the analyzers are not received\./);
  assert.ok(logs.some((l) => /LIS: the analyzer port 25750 is not open/.test(l)));

  const quiet = [];
  const rt2 = startUpdaterRuntime({
    ctx: testContext({ L: makeInstall(), messages: quiet }), port: 0, env: ROOT_ENV,
    lis: { port: 25750, listening: () => true },
    timing: { firstCheckMs: 1, checkEveryMs: 5, windowEveryMs: 1e9 },
    flows: { checkAndStage: async () => {} },
  });
  try { await sleep(40); } finally { rt2.stop(); }
  assert.deepEqual(quiet, []);
});

test('closeServer: an http server with an open keep-alive connection closes at once; nothing to close is fine', async () => {
  const srv = http.createServer((req, res) => res.end('x'));
  const port = await listenOnTestPort(srv);
  const agent = new http.Agent({ keepAlive: true });
  await new Promise((resolve, reject) => http.get({ port, host: '127.0.0.1', agent }, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject));
  const t0 = Date.now();
  await closeServer(srv, { graceMs: 3000 });
  assert.ok(Date.now() - t0 < 1000, 'an idle keep-alive connection does not wait for the grace time');
  assert.equal(srv.listening, false);
  agent.destroy();
  await closeServer(null);
  const lis = net.createServer((s) => { s.on('error', () => {}); });
  const lport = await listenOnTestPort(lis);
  const sock = net.connect(lport, '127.0.0.1');
  sock.on('error', () => {});
  await new Promise((resolve) => sock.on('connect', resolve));
  const t1 = Date.now();
  await closeServer(lis, { maxMs: 100 });   // a net.Server waits for its sockets: bounded
  assert.ok(Date.now() - t1 < 1000);
  assert.equal(lis.listening, false, 'no longer accepts');
  sock.destroy();
});

test('closeServer: a request still running when the window stops HTTP finishes within the grace time; one that hangs is cut after it', async () => {
  let arrived = null;
  const reached = new Promise((resolve) => { arrived = resolve; });
  const srv = http.createServer((req, res) => {
    arrived(req.url);
    if (req.url === '/slow') setTimeout(() => res.end('saved'), 300);   // e.g. a visit being saved
    // '/hang': never answered
  });
  const port = await listenOnTestPort(srv);
  const agent = new http.Agent({ keepAlive: true });
  const get = (p) => new Promise((resolve) => {
    http.get({ port, host: '127.0.0.1', path: p, agent }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', (e) => resolve({ error: e.code || e.message }));
    }).on('error', (e) => resolve({ error: e.code || e.message }));
  });
  try {
    const slow = get('/slow');
    assert.equal(await reached, '/slow');
    const t0 = Date.now();
    const closing = closeServer(srv, { graceMs: 3000 });
    assert.deepEqual(await slow, { status: 200, body: 'saved' }, 'answered, not cut');
    await closing;
    const took = Date.now() - t0;
    assert.ok(took >= 250 && took < 2000, `closed once it was answered (${took} ms), well before the grace time`);
    assert.equal(srv.listening, false);
  } finally { agent.destroy(); }

  let arrived2 = null;
  const reached2 = new Promise((resolve) => { arrived2 = resolve; });
  const srv2 = http.createServer((req) => { arrived2(req.url); });   // never answers
  const port2 = await listenOnTestPort(srv2);
  const hang = new Promise((resolve) => {
    http.get({ port: port2, host: '127.0.0.1', path: '/hang' }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); })
      .on('error', (e) => resolve({ error: e.code || e.message }));
  });
  assert.equal(await reached2, '/hang');
  const t1 = Date.now();
  await closeServer(srv2, { graceMs: 200 });
  const took = Date.now() - t1;
  assert.ok(took >= 150 && took < 1500, `cut after the grace time (${took} ms)`);
  assert.ok((await hang).error, 'the hanging request was cut');
});

test('server/index.js keeps the installed-mode order: one context, start checks before openDb, confirm before anything writes or sends', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.js'), 'utf8');
  const at = (s) => {
    const i = src.indexOf(s);
    assert.ok(i >= 0, `index.js has ${s}`);
    return i;
  };
  const count = (s) => src.split(s).length - 1;
  assert.equal(count('serverContext('), 1, 'ONE context (and lock) per process');
  assert.equal(count('updateLock('), 0, 'never a second lock');
  assert.equal(count('makeContext('), 0);
  assert.match(src, /process\.env\.EASYMED_ROOT \? serverContext\(/, 'only in installed mode');
  assert.ok(at('prepareStart(') < at('openDb(DB_PATH)'), 'lock, SQLite, data check and markStarted before openDb');
  assert.ok(at('fs.mkdirSync(DATA_DIR') > at('prepareStart('));
  const confirm = at('confirmStart(');
  assert.ok(confirm > at('migrate(db)') && confirm > at('bootstrapAdmin(db)'));
  for (const listener of ['createApp(db, { license: false }).listen(', 'createSiteApp(db).listen(']) {
    assert.ok(at(listener) > confirm, `${listener} only after the confirm`);
  }
  const guard = "createApp(db, { license: false }).listen(PORT, '0.0.0.0', (err) => {\n  if (err) return;";
  const listen = at(guard) + guard.length;
  const callbackEnd = at("server.on('error'");
  // every timer, job, LIS and bot: only inside the listen callback, after its error guard (and
  // so after the confirm): a second server whose port is taken starts none of them
  for (const job of ['autoCloseStaleShifts(db)', 'pruneSessions();', 'pruneWebsite();', 'startDailyReportJob(db)', 'startLisServer(db',
    'startTelegramBot(db)', 'startPartnerBot(db)']) {
    const where = [];
    for (let i = src.indexOf(job); i >= 0; i = src.indexOf(job, i + 1)) where.push(i);
    assert.ok(where.length > 0, `index.js has ${job}`);
    for (const i of where) assert.ok(i > listen && i < callbackEnd, `${job} only once HTTP listens`);
  }
  const runtime = at('startUpdaterRuntime(');
  assert.equal(count('startUpdaterRuntime('), 1);
  assert.ok(runtime > listen && runtime < callbackEnd, 'inside the listen callback, after its error guard');
  assert.ok(runtime > at('startLisServer(db'), 'after LIS started: it watches it');
});

test('exitCodeFor: a lost lock is never "go on"', () => {
  assert.equal(exitCodeFor({ action: 'lock_lost' }), ALREADY_RUNNING_EXIT);
});
