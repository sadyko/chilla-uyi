import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  makeInstall, makeRelease, fakeGithub, keys, testContext, freeTestPort, listenOnTestPort, tmpDir, writeVersionTree, markStaged,
} from './testkit.js';
import {
  runBoot, runCrashed, runRecover, checkAndStage, maybeSwitchInWindow, notifyOnce, exitCodeFor, liveDbMissing, hasHistory,
  BOOT_RETRY_WAIT_MS, BOOT_ROLLBACK_RETRIES, MIN_CHECK_GAP_MS, SWITCH_BACKOFF_MS, STOP_ALL_TIMEOUT_MS, CRASH_WINDOW_MS,
  STAGED_UNAPPLIED_MS, brokenText,
} from './flows.js';
import { makeContext } from './context.js';
import {
  markStarted, confirmPending, rollbackPending, isUsableVersionDir, setFlushForTests, STAGED_MARK, MAX_START_ATTEMPTS,
} from './apply.js';
import { readCurrent, pointCurrent } from './junction.js';
import { readState, writeState } from './state.js';
import { readMemo } from './memo.js';
import { setSqliteLoaderForTests } from './db-copy.js';
import { updateLock } from './lock.js';
import { REPO, GITHUB_API } from './config.js';
import {
  PORT_BUSY_EXIT, UPDATE_APPLIED_EXIT, ALREADY_RUNNING_EXIT, NOT_CONFIRMED_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT,
} from './exit-codes.js';

const { publicKey, privateKey } = keys();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DEFAULTS = { pending: null, bad: [], last: null, notified: {} };
const CONFIRMED = { ...DEFAULTS, last: { ok: true, from: '0.9.0', to: '1.0.0', at: '2026-12-01T07:40:00.000Z' } };
const onWindows = process.platform === 'win32';
const READ_ONLY = { skip: !onWindows && 'read-only files block rename only on Windows' };
const memoOf = (L) => readMemo(L.memoFile);

/** Make a file read-only (on Windows a rename over it fails: it cannot be written); returns the undo. */
function readOnly(file) {
  fs.chmodSync(file, 0o444);
  return () => { for (const f of [file, file + '.bak']) { try { fs.chmodSync(f, 0o644); } catch { /* not there */ } } };
}

/** A settable clock for ctx.now. */
function clock(d) {
  let t = d;
  const f = () => t;
  f.set = (x) => { t = x; };
  f.add = (ms) => { t = new Date(t.getTime() + ms); };
  return f;
}

/** A clinic-like database in WAL mode, as the server leaves it. */
function seed(file, { notes = [], migrations = ['001_init.sql'] } = {}) {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, note TEXT)`);
    for (const m of migrations) db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)').run(m);
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    for (const n of notes) ins.run(n);
  } finally { db.close(); }
}
function notes(file) {
  const db = new Database(file, { fileMustExist: true, readonly: true });
  try { return db.prepare('SELECT note FROM visits ORDER BY id').all().map((r) => r.note); } finally { db.close(); }
}
const pendingOf = (L) => readState(L.stateFile).pending;
const tarRequests = (gh) => gh.state.requests.filter((u) => u.endsWith('.tar.gz')).length;
const apiRequests = (gh) => gh.state.requests.filter((u) => u.includes('/releases/latest')).length;
const hooks = () => {
  const h = { stopped: 0, exits: [] };
  h.stopAll = async () => { h.stopped += 1; };
  h.exit = (code) => { h.exits.push(code); };
  return h;
};

/** Files under data\ (but the log) with size and mtime: "nothing in data was touched". */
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

/** 1.0.0 -> `to` switched at boot; `to` passed markStarted and wrote rows and a migration. */
async function startedSwitch(ctx, to = '1.1.0', after = ['written by ' + to]) {
  const r = await runBoot(ctx);
  assert.equal(r.action, 'switched');
  assert.equal(r.to, to);
  assert.deepEqual(markStarted({ L: ctx.L, running: to }), { ok: true });
  seed(ctx.L.dbFile, { notes: after, migrations: ['002_new.sql'] });
  return r;
}

// ---------------------------------------------------------------- basics

test('exit codes and what update-cli exits with', () => {
  assert.deepEqual([UPDATE_APPLIED_EXIT, PORT_BUSY_EXIT, ALREADY_RUNNING_EXIT, NOT_CONFIRMED_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT],
    [75, 3, 4, 5, 6, 7]);
  assert.equal(exitCodeFor({ action: 'already_running' }), ALREADY_RUNNING_EXIT);
  assert.equal(exitCodeFor({ action: 'lock_lost' }), ALREADY_RUNNING_EXIT, 'nothing more starts without the lock');
  assert.equal(exitCodeFor({ action: 'stop_data', reason: 'live_damaged' }), DATA_MISSING_EXIT);
  assert.equal(exitCodeFor({ action: 'broken' }), INSTALL_BROKEN_EXIT);
  assert.equal(exitCodeFor({ action: 'fix_staged', code: 1, from: '1.0.0', to: '1.0.1' }), UPDATE_APPLIED_EXIT, 'crashed staged a fix: boot at once');
  for (const action of ['switched', 'none', 'rolled_back', 'lock_failed', 'state_unreadable', 'retry', 'switch_failed', 'switch_waiting', 'restart']) {
    assert.equal(exitCodeFor({ action }), 0, action);
  }
  assert.equal(exitCodeFor(undefined), 0);
});

test('makeInstall versions are usable: they carry STAGED_MARK', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
  assert.match(fs.readFileSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK), 'utf8'), /^[0-9a-f]{64}\s*$/);
});

test('notifyOnce sends a key once a day and marks only what was really sent', async () => {
  const L = makeInstall();
  const sent = [];
  let up = false;
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const ctx = testContext({ L, now: c, notify: async (t) => { sent.push(t); return up; } });
  assert.equal(await notifyOnce(ctx, 'k', 'zero'), false, 'Telegram down: not marked');
  up = true;
  assert.equal(await notifyOnce(ctx, 'k', 'one'), true);
  assert.equal(await notifyOnce(ctx, 'k', 'two'), false);
  assert.equal(await notifyOnce(ctx, 'other', 'x'), true);
  c.set(new Date(2026, 11, 22, 9, 0));
  assert.equal(await notifyOnce(ctx, 'k', 'three'), true);
  assert.deepEqual(sent, ['zero', 'one', 'x', 'three']);
  assert.deepEqual(memoOf(L).notified, { k: '2026-12-22' }, 'older days are dropped');
  assert.equal(fs.existsSync(L.stateFile), false, 'the marks are in update-memo.json, never update-state.json');
});

test('notifyOnce with a memo that cannot be read or written: only logged (no storm when the launcher loops); urgent ones go out', async () => {
  const L = makeInstall();
  fs.mkdirSync(L.memoFile);   // EISDIR: it cannot be read
  const messages = [];
  const logs = [];
  const ctx = testContext({ L, messages, logs });
  assert.equal(await notifyOnce(ctx, 'k', 'x'), false);
  assert.deepEqual(messages, []);
  assert.ok(logs.some((l) => /telegram: not sent \(k\) - data\\update-memo\.json cannot be used/.test(l)));
  assert.equal(await notifyOnce(ctx, 'stop', 'urgent', { urgent: true }), true);
  assert.deepEqual(messages, ['urgent']);
  assert.ok(logs.some((l) => /sending stop without the once-a-day check/.test(l)));
  fs.mkdirSync(L.stateFile);   // update-state.json does not matter to it
  assert.equal(await notifyOnce(ctx, 'stop', 'urgent', { urgent: true }), true);
});

test('notifyOnce with a read-only memo: nothing sent, so a loop cannot repeat it', READ_ONLY, async () => {
  const L = makeInstall();
  const messages = [];
  const ctx = testContext({ L, messages });
  assert.equal(await notifyOnce(ctx, 'a', 'first'), true);
  const undo = readOnly(L.memoFile);
  try {
    for (let i = 0; i < 3; i++) assert.equal(await notifyOnce(ctx, 'b', 'second'), false);
    assert.equal(await notifyOnce(ctx, 'a', 'first'), false, 'still deduplicated: it can be read');
  } finally { undo(); }
  assert.deepEqual(messages, ['first']);
});

test('makeContext: a lost update lock (its worker died) is written to data\\update.log', async () => {
  const ctx = makeContext({ root: tmpDir(), lockPort: await freeTestPort(), echo: false });
  let worker = null;
  const realUnref = Worker.prototype.unref;
  Worker.prototype.unref = function unref() { worker = this; return realUnref.call(this); };
  try { assert.deepEqual(await ctx.lock.acquire(), { ok: true }); } finally { Worker.prototype.unref = realUnref; }
  await worker.terminate();
  for (let i = 0; i < 200 && ctx.lock.held; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(ctx.lock.held, false);
  assert.match(fs.readFileSync(ctx.L.logFile, 'utf8'), /lock lost: the lock worker stopped \(exit \d+\); port \d+ is no longer held/);
});

test('makeContext: fixed production wiring, nothing bound until a flow runs, Telegram failures logged without the token', async () => {
  const root = tmpDir();
  for (const k of ['allowHttp', 'apiBase', 'repo', 'publicKey']) {
    assert.throws(() => makeContext({ root, [k]: k === 'allowHttp' ? true : 'x' }), new RegExp(k));
  }
  const port = await freeTestPort();
  const ctx = makeContext({ root, lockPort: port, echo: false });
  assert.equal(ctx.allowHttp, false);
  assert.equal(ctx.apiBase, GITHUB_API);
  assert.equal(ctx.repo, REPO);
  assert.equal(ctx.lock.held, false);
  assert.equal(await ctx.notify('hello'), false);
  assert.match(fs.readFileSync(ctx.L.logFile, 'utf8'), /telegram: no-config/);

  fs.writeFileSync(ctx.L.configFile, JSON.stringify({ telegram: { token: 'SECRET-TOKEN-123', chat_id: '42' } }));
  const urls = [];
  const ctx2 = makeContext({ root, lockPort: port, echo: false, fetchImpl: async (u) => { urls.push(u); return { ok: false, status: 401 }; } });
  assert.equal(await ctx2.notify('hello'), false);
  assert.equal(urls.length, 1);
  const log = fs.readFileSync(ctx.L.logFile, 'utf8');
  assert.match(log, /telegram: http 401/);
  assert.doesNotMatch(log, /SECRET-TOKEN-123/);
  assert.equal(typeof ctx2.sleep, 'function');
});

test('makeContext takes an existing lock (the server makes ONE at start and hands it on); anything else is refused', async () => {
  const root = tmpDir();
  const lock = updateLock({ port: await freeTestPort() });
  assert.equal(makeContext({ root, lock, echo: false }).lock, lock);
  assert.throws(() => makeContext({ root, lock: { held: true }, echo: false }), /lock must be an updateLock/);
});

// ---------------------------------------------------------------- the single-instance lock

test('a second updater while the lock is held changes nothing: not state, not current, not data', async () => {
  const port = await freeTestPort();
  const other = updateLock({ port, retries: 0 });   // the first EasyMed
  assert.deepEqual(await other.acquire(), { ok: true });
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });   // 1.1.0 staged: a boot would switch
  seed(L.dbFile, { notes: ['live'] });
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
  fs.mkdirSync(path.join(L.tmpDir, 'stage-abc123'), { recursive: true });   // a stage of the first EasyMed
  const before = { state: fs.readFileSync(L.stateFile, 'utf8'), current: readCurrent(L), data: dataSnapshot(L) };
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.2.0', privateKey }));
  const messages = [];
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, lock: updateLock({ port, retries: 0 }) });
  try {
    const results = [
      await runBoot(ctx), await runCrashed(ctx, 1), await runCrashed(ctx, PORT_BUSY_EXIT), await runRecover(ctx),
      await checkAndStage(ctx), await checkAndStage(ctx, { force: true }),
      await maybeSwitchInWindow({ ...ctx, now: () => new Date(2026, 11, 22, 7, 45) }, hooks()),
    ];
    for (const r of results) {
      assert.deepEqual(r, { action: 'already_running' });
      assert.equal(exitCodeFor(r), ALREADY_RUNNING_EXIT);
    }
    assert.equal(fs.readFileSync(L.stateFile, 'utf8'), before.state);
    assert.equal(readCurrent(L), before.current);
    assert.deepEqual(dataSnapshot(L), before.data);
    assert.ok(fs.existsSync(path.join(L.tmpDir, 'stage-abc123')), 'cleanTmp did not run');
    assert.equal(gh.state.requests.length, 0);
    assert.deepEqual(messages, []);

    await other.release();   // the first EasyMed has exited
    assert.equal((await runRecover(ctx)).action, 'rolled_back');
    assert.equal(ctx.lock.held, true);
  } finally {
    await other.release();
    await ctx.lock.release();
    await gh.close();
  }
});

test('a lock that cannot be bound (Windows reserved the port) does nothing destructive and tells the owner once a day', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const port = await freeTestPort();
  const ctx = testContext({ L, messages, lock: updateLock({ port, host: '192.0.2.1', retries: 0 }) });
  const r = await runBoot(ctx);
  assert.equal(r.action, 'lock_failed');
  assert.equal(exitCodeFor(r), 0, 'not "already running": the launcher goes on');
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(pendingOf(L), null, 'no switch');
  assert.equal((await runCrashed(ctx, 1)).action, 'lock_failed');
  assert.equal(messages.length, 1);
  assert.ok(messages[0].includes(`cannot take its lock (TCP port ${port} on 127.0.0.1: `), messages[0]);
  assert.doesNotMatch(messages[0], /47219/);
  assert.match(messages[0], /Updates and rollbacks are paused until it can/);
  assert.doesNotMatch(messages[0], /still starts/);
});

test('without the lock nothing writes update-state.json: lock_failed is deduplicated in the memo only', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const before = fs.readFileSync(L.stateFile, 'utf8');
  const messages = [];
  const ctx = testContext({ L, messages, lock: updateLock({ port: await freeTestPort(), host: '192.0.2.1', retries: 0 }) });
  for (const run of [() => runBoot(ctx), () => runCrashed(ctx, 1), () => runCrashed(ctx, PORT_BUSY_EXIT), () => runRecover(ctx)]) {
    assert.equal((await run()).action, 'lock_failed');
  }
  assert.equal(fs.readFileSync(L.stateFile, 'utf8'), before);
  assert.equal(messages.length, 1);
  assert.equal(memoOf(L).notified.lock_failed, '2026-12-21');
});

test('another program on the lock port: lock_failed (FOREIGN), never "already running"; the message says how to find it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const other = net.createServer((s) => { s.on('error', () => {}); s.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
  const port = await listenOnTestPort(other);
  const messages = [];
  try {
    const r = await runBoot(testContext({ L, messages, lock: updateLock({ port, retries: 0, silentMs: 300 }) }));
    assert.deepEqual(r, { action: 'lock_failed', code: 'FOREIGN' });
    assert.equal(exitCodeFor(r), 0, 'EasyMed still starts; updates are paused');
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(pendingOf(L), null);
    assert.ok(messages[0].includes(`TCP port ${port} on 127.0.0.1: another program listens on it`), messages[0]);
    assert.ok(messages[0].includes(`netstat -ano | findstr :${port}`));
  } finally { await new Promise((resolve) => other.close(resolve)); }
});

test('a holder on the lock port that says nothing is "already running" (fail closed), and the owner hears once a day', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const sockets = new Set();
  const other = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); });   // accepts, never answers
  const port = await listenOnTestPort(other);
  const messages = [];
  const ctx = testContext({ L, messages, lock: updateLock({ port, retries: 0, silentMs: 200 }) });
  try {
    const r = await runBoot(ctx);
    assert.deepEqual(r, { action: 'already_running', silent: true });
    assert.equal(exitCodeFor(r), ALREADY_RUNNING_EXIT, 'never goes on beside a holder that may only be slow');
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(pendingOf(L), null);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes(`another EasyMed launcher, or another program, holds port ${port}`), messages[0]);
    assert.ok(messages[0].includes(`netstat -ano | findstr :${port}`));
    await runCrashed(ctx, 1);
    assert.equal(messages.length, 1, 'once a day');
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => other.close(resolve));
  }
});

test('a lock lost midway (its worker died after acquire): every destructive step is skipped with lock_lost, nothing changed', async () => {
  // acquire() answered, then the lock's worker died: held is false (lock.js onLost)
  const gone = { held: false, port: 23456, acquire: async () => ({ ok: true }), release: async () => {} };
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });   // 1.1.0 staged
  seed(L.dbFile, { notes: ['live'] });
  writeState(L.stateFile, CONFIRMED);
  const logs = [];
  const ctx = testContext({ L, logs, lock: gone });
  const snap = () => ({ state: fs.readFileSync(L.stateFile, 'utf8'), current: readCurrent(L), data: dataSnapshot(L) });

  let before = snap();
  const sw = await runBoot(ctx);
  assert.deepEqual(sw, { action: 'lock_lost', to: '1.1.0', now: '1.0.0' }, 'no switch');
  assert.equal(exitCodeFor(sw), ALREADY_RUNNING_EXIT, 'the launcher starts nothing without the lock');
  const h = hooks();
  assert.deepEqual(await maybeSwitchInWindow({ ...ctx, now: () => new Date(2026, 11, 22, 7, 45) }, h), { action: 'lock_lost', to: '1.1.0' });
  assert.deepEqual([h.stopped, h.exits], [0, []], 'the clinic is not stopped');
  assert.deepEqual(snap(), before);

  pointCurrent(L, '1.1.0');
  writeState(L.stateFile, { ...CONFIRMED, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
  before = snap();
  for (const r of [await runBoot(ctx), await runCrashed(ctx, 1), await runRecover(ctx)]) {
    assert.deepEqual(r, { action: 'lock_lost', from: '1.0.0', to: '1.1.0' }, 'no rollback');
  }
  assert.deepEqual(snap(), before);
  writeState(L.stateFile, CONFIRMED);
  before = snap();
  assert.deepEqual(await runRecover(ctx), { action: 'lock_lost', now: '1.1.0' }, 'no repoint by hand');
  assert.deepEqual(snap(), before);

  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.2.0', privateKey }));
  try {
    const r = await checkAndStage({ ...ctx, apiBase: gh.base, publicKey });
    assert.deepEqual(r, { action: 'lock_lost', version: '1.2.0' });
    assert.equal(tarRequests(gh), 0, 'nothing downloaded');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.2.0')), false);
    // a crash loop of the confirmed 1.1.0: its look for a fix finds 1.2.0, but stages nothing without the lock
    let crash;
    for (let i = 0; i < 3; i++) crash = await runCrashed({ ...ctx, apiBase: gh.base, publicKey }, 1);
    assert.deepEqual(crash, { action: 'lock_lost', version: '1.2.0' });
    assert.equal(exitCodeFor(crash), ALREADY_RUNNING_EXIT);
    assert.equal(tarRequests(gh), 0, 'nothing downloaded');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.2.0')), false);
  } finally { await gh.close(); }
  assert.ok(logs.some((l) => /: the update lock is no longer held - skipped, nothing changed$/.test(l)), logs.join('\n'));
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['live']);
});

// ---------------------------------------------------------------- staging (server runtime)

test('checkAndStage downloads and unpacks a newer release and never switches', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const c = clock(new Date(2026, 11, 21, 14, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, now: c });
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.1.0' });
    assert.equal(readCurrent(L), '1.0.0');
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
    assert.equal(pendingOf(L), null);
    c.add(MIN_CHECK_GAP_MS);
    assert.deepEqual(await checkAndStage(ctx), { action: 'already_staged', version: '1.1.0' });
    assert.equal(tarRequests(gh), 1);
  } finally { await gh.close(); }
});

test('checkAndStage asks GitHub at most every 10 minutes unless forced; no key, no current or a pending switch: nothing', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.0', privateKey }));
  const c = clock(new Date(2026, 11, 21, 14, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, now: c });
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'none', version: '1.0.0' });
    c.add(5 * MIN);
    assert.equal((await checkAndStage(ctx)).action, 'throttled');
    assert.equal(apiRequests(gh), 1);
    assert.deepEqual(await checkAndStage(ctx, { force: true }), { action: 'none', version: '1.0.0' });
    assert.equal(apiRequests(gh), 2);
    c.add(MIN_CHECK_GAP_MS);
    assert.equal((await checkAndStage(ctx)).action, 'none');
    assert.equal(apiRequests(gh), 3);
    c.set(new Date(2026, 11, 20, 9, 0));   // the clock went back a day: a lastCheckAt "in the future" does not block
    assert.equal((await checkAndStage(ctx)).action, 'none');

    assert.deepEqual(await checkAndStage(testContext({ L, apiBase: gh.base, publicKey: null })), { action: 'no_key' });
    writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });
    assert.deepEqual(await checkAndStage(ctx, { force: true }), { action: 'skip', why: 'pending' });
    fs.rmdirSync(L.current);
    assert.deepEqual(await checkAndStage(ctx, { force: true }), { action: 'skip', why: 'no_current' });
    assert.equal(apiRequests(gh), 4);
  } finally { await gh.close(); }
});

test('a bad version is not staged again', async () => {
  const L = makeInstall();
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.1.0'] });
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  try {
    assert.deepEqual(await checkAndStage(testContext({ L, apiBase: gh.base, publicKey })), { action: 'bad', version: '1.1.0' });
    assert.equal(tarRequests(gh), 0);
  } finally { await gh.close(); }
});

test('GitHub errors: http once a day, tls once a day, timeouts once a day when they repeat, no network only logged', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.state.status = 500;
  const messages = [];
  const logs = [];
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const step = () => c.add(MIN_CHECK_GAP_MS);
  try {
    const http = testContext({ L, apiBase: gh.base, publicKey, messages, logs, now: c });
    assert.deepEqual(await checkAndStage(http), { action: 'check_failed', reason: 'http_500' });
    step();
    assert.equal((await checkAndStage(http)).reason, 'http_500');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /cannot check for updates \(http_500\)\. Still on 1\.0\.0/);

    step();
    const offline = testContext({ L, publicKey, messages, logs, now: c });   // http://127.0.0.1:9: refused before any connection
    assert.deepEqual(await checkAndStage(offline), { action: 'check_failed', reason: 'network' });
    assert.equal(messages.length, 1, 'no internet: no Telegram either');
    assert.ok(logs.some((l) => /cannot check GitHub: network/.test(l)));

    const tlsError = () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('self-signed'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }); };
    const tls = testContext({ L, apiBase: 'https://api.github.invalid', publicKey, messages, now: c, fetchImpl: async () => tlsError() });
    for (let i = 0; i < 2; i++) {
      step();
      assert.deepEqual(await checkAndStage(tls), { action: 'check_failed', reason: 'tls' });
    }
    assert.equal(messages.length, 2);
    assert.match(messages[1], /blocks or inspects HTTPS, perhaps antivirus HTTPS scanning/);

    const hang = testContext({ L, apiBase: 'https://api.github.invalid', publicKey, messages, now: c, checkTimeoutMs: 30, fetchImpl: () => new Promise(() => {}) });
    step();
    assert.deepEqual(await checkAndStage(hang), { action: 'check_failed', reason: 'timeout' });
    assert.equal(messages.length, 2, 'one timeout is only logged');
    step();
    assert.equal((await checkAndStage(hang)).reason, 'timeout');
    assert.equal(messages.length, 3);
    assert.match(messages[2], /keeps timing out/);
    step();
    await checkAndStage(hang);
    assert.equal(messages.length, 3, 'once a day');
    assert.equal(memoOf(L).checkTimeouts, 3);
    assert.equal(readState(L.stateFile).checkTimeouts, undefined, 'a counter for messages: in the memo');
    gh.state.status = 200;
    gh.publish(makeRelease({ version: '1.0.0', privateKey }));
    step();
    assert.equal((await checkAndStage(http)).action, 'none');
    assert.equal(memoOf(L).checkTimeouts, undefined, 'a good answer ends the streak');
  } finally { await gh.close(); }
});

test('bundle downloads that keep timing out are told on the 2nd in a row, though GitHub\'s API answers each time', async () => {
  const realSetTimeout = globalThis.setTimeout;
  // only the 60 s stall timer of the bundle download (apply.js BUNDLE_IDLE_TIMEOUT_MS) is shortened
  globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms === 60 * 1000 ? 30 : ms, ...a);
  const gh = await fakeGithub();
  try {
    gh.publish(makeRelease({ version: '1.1.0', privateKey }));
    const L = makeInstall();
    const messages = [];
    const c = clock(new Date(2026, 11, 21, 9, 0));
    const fetchImpl = (url, opts) => (String(url).endsWith('.tar.gz') ? new Promise(() => {}) : globalThis.fetch(url, opts));
    const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, fetchImpl, now: c });
    const out = [];
    for (let i = 0; i < 4; i++) {
      const r = await checkAndStage(ctx, { force: i % 2 === 1 });   // a person's check every other time
      out.push(`${r.action}:${r.reason || ''}`);
      if (i === 1) assert.equal(messages.length, 1, 'the 2nd timeout in a row');
      c.add(3 * HOUR);
    }
    assert.deepEqual(out, ['stage_failed:download_timeout', 'stage_failed:download_timeout', 'download_waiting:', 'stage_failed:download_timeout']);
    assert.equal(messages.length, 1, 'once a day');
    assert.match(messages[0], /^Chilla: checking for updates keeps timing out: the internet here is slow or blocked\. Still on 1\.0\.0\./);
    assert.equal(memoOf(L).checkTimeouts, 3, 'download_waiting neither counts nor ends the streak');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    await gh.close();
  }
});

test('a rate limit sets nextCheckAt, clamped to [1 min, 2 h] from now; one that does not last 4 hours is only logged', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const t0 = c().getTime();
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  try {
    gh.state.status = 403;
    gh.state.headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(t0 / 1000) + 10 * 3600) };
    assert.deepEqual(await checkAndStage(ctx), { action: 'rate_limited', until: new Date(t0 + 2 * HOUR).toISOString() });
    assert.equal(readState(L.stateFile).nextCheckAt, new Date(t0 + 2 * HOUR).toISOString());
    c.add(30 * MIN);
    assert.deepEqual(await checkAndStage(ctx, { force: true }), { action: 'waiting', until: new Date(t0 + 2 * HOUR).toISOString() });
    assert.equal(apiRequests(gh), 1, 'not asked while waiting, even when forced');

    c.set(new Date(t0 + 2 * HOUR + MIN));
    gh.state.headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' };   // GitHub's clock says "long ago"
    const t1 = c().getTime();
    assert.deepEqual(await checkAndStage(ctx), { action: 'rate_limited', until: new Date(t1 + MIN).toISOString() });
    assert.equal(apiRequests(gh), 2);
    assert.deepEqual(messages, [], 'rate-limited for 2 hours: only logged');
    assert.deepEqual(memoOf(L).rateLimited, { since: new Date(t0).toISOString(), last: new Date(t1).toISOString() }, 'a streak, in the memo');
    assert.equal(readState(L.stateFile).rateLimited, undefined);

    c.set(new Date(t0 - 24 * HOUR));   // the clock went back: a nextCheckAt a day ahead is not believed
    gh.state.status = 200;
    gh.publish(makeRelease({ version: '1.0.0', privateKey }));
    assert.equal((await checkAndStage(ctx)).action, 'none');
    assert.equal(readState(L.stateFile).nextCheckAt, undefined);
    assert.equal(memoOf(L).rateLimited, undefined, 'an answer ends the streak');
  } finally { await gh.close(); }
});

const RATE_TEXT = (h) => `Chilla: GitHub has refused update checks for ${h} hours (rate limit): other computers that share this internet `
  + 'connection may use up its hourly limit. EasyMed keeps trying by itself. Still on 1.0.0.';

test('rate limits in a row for 4 hours get one message a day; a gap of over 3 hours starts a new streak, any other answer ends it', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 8, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  const limited = () => {
    gh.state.status = 403;
    gh.state.headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(c().getTime() / 1000) + 10 * 3600) };
  };
  try {
    limited();
    for (let i = 0; i < 2; i++) {
      assert.equal((await checkAndStage(ctx)).action, 'rate_limited');
      c.add(2 * HOUR);   // the clamped back-off: the next check is due exactly then
    }
    assert.deepEqual(messages, [], '08:00 and 10:00: only logged');
    assert.equal((await checkAndStage(ctx)).action, 'rate_limited');   // 12:00: 4 hours after the first
    assert.deepEqual(messages, [RATE_TEXT(4)]);
    for (let i = 0; i < 6; i++) {   // 14:00 ... 24:00
      c.add(2 * HOUR);
      assert.equal((await checkAndStage(ctx)).action, 'rate_limited');
    }
    assert.equal(c().getDate(), 22);
    assert.deepEqual(messages, [RATE_TEXT(4), RATE_TEXT(16)], 'once a day');
    assert.equal(apiRequests(gh), 9, 'the back-off is kept: one question per 2 hours');

    c.add(3 * HOUR + MIN);   // the PC was off: a gap of over 3 hours is not "in a row"
    assert.equal((await checkAndStage(ctx)).action, 'rate_limited');
    assert.deepEqual(memoOf(L).rateLimited, { since: c().toISOString(), last: c().toISOString() });

    gh.state.status = 500;   // a failure that is not a rate limit ends it too
    c.add(2 * HOUR);
    assert.equal((await checkAndStage(ctx)).reason, 'http_500');
    assert.equal(memoOf(L).rateLimited, undefined);
    limited();
    for (let i = 0; i < 2; i++) { c.add(2 * HOUR); await checkAndStage(ctx); }
    gh.state.status = 200;
    gh.publish(makeRelease({ version: '1.0.0', privateKey }));
    c.add(2 * HOUR);
    assert.equal((await checkAndStage(ctx)).action, 'none');
    assert.equal(memoOf(L).rateLimited, undefined, 'an answer ends the streak');
    assert.deepEqual(messages.filter((m) => /rate limit/.test(m)), [RATE_TEXT(4), RATE_TEXT(16)]);
  } finally { await gh.close(); }
});

test('rate-limited bundle downloads count too, though GitHub\'s API answers each time; staging ends the streak', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const L = makeInstall();
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 8, 0));
  let limit = true;
  const fetchImpl = (url, opts) => (limit && String(url).endsWith('.tar.gz')
    ? Promise.resolve(new Response(null, { status: 429, headers: { 'retry-after': '3600' } }))
    : globalThis.fetch(url, opts));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, fetchImpl, now: c });
  try {
    for (let i = 0; i < 3; i++) {
      const r = await checkAndStage(ctx);
      assert.deepEqual([r.action, r.version], ['rate_limited', '1.1.0']);
      if (i < 2) assert.deepEqual(messages, []);
      c.add(2 * HOUR);
    }
    assert.equal(apiRequests(gh), 3, 'the API answered every time');
    assert.deepEqual(messages, [RATE_TEXT(4)]);
    assert.equal(readState(L.stateFile).downloadFailures, undefined, 'a rate limit is no failed download: no back-off of its own');
    limit = false;
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.1.0' });
    assert.equal(memoOf(L).rateLimited, undefined);
  } finally { await gh.close(); }
});

test('a failed bundle download waits 2 h, doubling up to 24 h, per version; a newer version or success resets it', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  const rel = makeRelease({ version: '1.1.0', privateKey });
  gh.publish(rel);
  gh.state.files.delete('/dl/chilla-1.1.0.tar.gz');   // the bundle cannot be fetched
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  const at = (h) => new Date(c().getTime() + h * HOUR).toISOString();
  try {
    let r = await checkAndStage(ctx);
    assert.deepEqual(r, { action: 'stage_failed', version: '1.1.0', reason: 'download_http_404', failures: 1, nextTryAt: at(2) });
    const s = readState(L.stateFile);
    assert.deepEqual([s.downloadVersion, s.downloadFailures, s.nextDownloadAt], ['1.1.0', 1, at(2)]);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /could not prepare update 1\.1\.0 \(download_http_404\)\. Still on 1\.0\.0\. Next try after 14:00/);

    c.add(30 * MIN);
    assert.equal((await checkAndStage(ctx)).action, 'download_waiting');
    assert.equal(tarRequests(gh), 1, 'the bundle is not asked for while waiting');

    const days = new Set([c().getDate()]);
    for (const hours of [4, 8, 16, 24, 24]) {
      c.set(new Date(timeOfIso(readState(L.stateFile).nextDownloadAt) + MIN));
      days.add(c().getDate());
      r = await checkAndStage(ctx);
      assert.equal(r.action, 'stage_failed');
      assert.equal(r.nextTryAt, at(hours));
    }
    assert.equal(readState(L.stateFile).downloadFailures, 6);
    assert.equal(days.size, 3);
    assert.equal(messages.length, days.size, 'once a day');
    assert.match(messages.at(-1), /Next try after \d{4}-\d{2}-\d{2} \d{2}:\d{2}\.$/, 'another day: with its date');

    // a person's `check` does not wait
    c.add(10 * MIN);
    gh.state.files.set('/dl/chilla-1.1.0.tar.gz', rel.tarPath);
    assert.deepEqual(await checkAndStage(ctx, { force: true }), { action: 'staged', version: '1.1.0' });
    const ok = readState(L.stateFile);
    assert.deepEqual([ok.downloadVersion, ok.downloadFailures, ok.nextDownloadAt], [undefined, undefined, undefined]);

    // a newer version is tried at once, whatever the back-off of the older one
    const L2 = makeInstall();
    const ctx2 = testContext({ L: L2, apiBase: gh.base, publicKey, now: c });
    writeState(L2.stateFile, { ...DEFAULTS, downloadVersion: '1.0.5', downloadFailures: 3, nextDownloadAt: at(10) });
    assert.deepEqual(await checkAndStage(ctx2), { action: 'staged', version: '1.1.0' });
  } finally { await gh.close(); }
});
const timeOfIso = (s) => Date.parse(s);

test('a bad signature is refused with nothing unpacked, reported once a day, and needs no back-off', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey: keys().privateKey }));
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'stage_failed', version: '1.1.0', reason: 'bad_signature' });
    c.add(MIN_CHECK_GAP_MS);
    assert.equal((await checkAndStage(ctx)).reason, 'bad_signature');
    assert.equal(tarRequests(gh), 0);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(messages.length, 1);
    assert.equal(readState(L.stateFile).downloadFailures, undefined);
  } finally { await gh.close(); }
});

test('a flush that fails is this PC\'s disk, not the bundle: no download back-off, as for disk_space; the next check tries again (re-review M6)', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  let failing = true;
  const undo = setFlushForTests(async (p, real) => {
    if (failing) throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    return real();
  });
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'stage_failed', version: '1.1.0', reason: 'flush_failed' });
    const s = readState(L.stateFile);
    assert.deepEqual([s.downloadVersion, s.downloadFailures, s.nextDownloadAt], [undefined, undefined, undefined]);
    assert.deepEqual(messages, ['Chilla: could not prepare update 1.1.0 (flush_failed). Still on 1.0.0.'], 'no "Next try after"');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);

    c.add(MIN_CHECK_GAP_MS);
    assert.equal((await checkAndStage(ctx)).reason, 'flush_failed', 'the next check does not wait');
    assert.equal(tarRequests(gh), 2);
    assert.equal(messages.length, 1, 'once a day');
    failing = false;
    c.add(MIN_CHECK_GAP_MS);
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.1.0' });

    // a back-off from an earlier bundle failure is neither counted up nor reset by it
    const M = makeInstall();
    const at = (h) => new Date(c().getTime() + h * HOUR).toISOString();
    writeState(M.stateFile, { ...DEFAULTS, downloadVersion: '1.1.0', downloadFailures: 2, nextDownloadAt: at(-1) });
    failing = true;
    const ctx2 = testContext({ L: M, apiBase: gh.base, publicKey, now: c });
    assert.deepEqual(await checkAndStage(ctx2), { action: 'stage_failed', version: '1.1.0', reason: 'flush_failed' });
    const s2 = readState(M.stateFile);
    assert.deepEqual([s2.downloadVersion, s2.downloadFailures, s2.nextDownloadAt], ['1.1.0', 2, at(-1)]);
  } finally {
    undo();
    await gh.close();
  }
});

test('the download back-off of a version holds for an older one too; only a newer version ends it', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  const c = clock(new Date(2026, 11, 21, 12, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, now: c });
  const at = (h) => new Date(c().getTime() + h * HOUR).toISOString();
  writeState(L.stateFile, { ...DEFAULTS, downloadVersion: '1.2.0', downloadFailures: 2, nextDownloadAt: at(3) });
  try {
    const older = makeRelease({ version: '1.1.0', privateKey });
    gh.publish(older);   // the latest went back (1.2.0 was withdrawn)
    assert.deepEqual(await checkAndStage(ctx), { action: 'download_waiting', version: '1.1.0', until: at(3) });
    assert.equal(tarRequests(gh), 0);
    gh.state.files.delete('/dl/chilla-1.1.0.tar.gz');
    const r = await checkAndStage(ctx, { force: true });   // a person's check: tried, and it fails
    assert.deepEqual([r.action, r.failures, r.nextTryAt], ['stage_failed', 3, at(8)]);
    const s = readState(L.stateFile);
    assert.deepEqual([s.downloadVersion, s.downloadFailures], ['1.2.0', 3], 'still the back-off of 1.2.0');
    c.add(MIN_CHECK_GAP_MS);
    gh.publish(makeRelease({ version: '1.3.0', privateKey }));
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.3.0' });
    const ok = readState(L.stateFile);
    assert.deepEqual([ok.downloadVersion, ok.downloadFailures, ok.nextDownloadAt], [undefined, undefined, undefined]);
  } finally { await gh.close(); }
});

test('a newer version staged more than 3 days ago and still not applied: one message a day', async () => {
  const L = makeInstall();
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 14, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  try {
    assert.equal((await checkAndStage(ctx)).action, 'staged');
    const when = c();
    fs.utimesSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK), when, when);   // staged "now" by the test clock
    c.add(STAGED_UNAPPLIED_MS - HOUR);
    assert.equal((await checkAndStage(ctx)).action, 'already_staged');
    assert.deepEqual(messages, []);
    c.add(2 * HOUR);
    assert.deepEqual(await checkAndStage(ctx), { action: 'already_staged', version: '1.1.0' });
    assert.deepEqual(messages, ['Chilla: version 1.1.0 is ready but has not been applied: restart the PC, '
      + 'or leave it on between 07:30 and 08:00. Still on 1.0.0.']);
    c.add(MIN_CHECK_GAP_MS);
    await checkAndStage(ctx);
    assert.equal(messages.length, 1, 'once a day');
    c.add(24 * HOUR);
    await checkAndStage(ctx);
    assert.equal(messages.length, 2);
  } finally { await gh.close(); }
});

// ---------------------------------------------------------------- the morning window

test('the morning window stops the server and exits 75 without switching; once a day; never with a switch pending', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const c = clock(new Date(2026, 11, 21, 14, 0));
  const ctx = testContext({ L, now: c });
  const h = hooks();
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'outside_window' });
  c.set(new Date(2026, 11, 22, 7, 29));
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'outside_window' });
  c.set(new Date(2026, 11, 22, 7, 30));
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'restarting', from: '1.0.0', to: '1.1.0' });
  assert.deepEqual([h.stopped, h.exits], [1, [UPDATE_APPLIED_EXIT]]);
  assert.equal(readCurrent(L), '1.0.0', 'switching is left to boot');
  assert.equal(pendingOf(L), null);
  // boot could not switch (say, no disk space): the server runs 1.0.0 again; no restart every minute
  c.set(new Date(2026, 11, 22, 7, 31));
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'already_today', to: '1.1.0' });
  assert.deepEqual(h.exits, [UPDATE_APPLIED_EXIT]);
  c.set(new Date(2026, 11, 23, 7, 59));
  assert.equal((await maybeSwitchInWindow(ctx, h)).action, 'restarting');
  c.set(new Date(2026, 11, 24, 8, 0));
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'outside_window' });

  c.set(new Date(2026, 11, 24, 7, 40));
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'skip', why: 'pending' });
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.1.0'] });
  assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'nothing_staged' });
  assert.equal(h.exits.length, 2);

  // stopAll failing does not keep the old server half-stopped: it exits all the same
  const L2 = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const exits = [];
  const r = await maybeSwitchInWindow(testContext({ L: L2, now: c }), { stopAll: async () => { throw new Error('boom'); }, exit: (x) => exits.push(x) });
  assert.equal(r.action, 'restarting');
  assert.deepEqual(exits, [UPDATE_APPLIED_EXIT]);
});

test('the morning window: a stopAll that never settles still ends in exit 75 after its time limit', async () => {
  assert.equal(STOP_ALL_TIMEOUT_MS, 30 * 1000);
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const logs = [];
  const exits = [];
  const t0 = Date.now();
  const r = await maybeSwitchInWindow(testContext({ L, logs, now: () => new Date(2026, 11, 22, 7, 40) }),
    { stopAll: () => new Promise(() => {}), exit: (x) => exits.push(x), stopTimeoutMs: 50 });
  assert.deepEqual(r, { action: 'restarting', from: '1.0.0', to: '1.1.0' });
  assert.deepEqual(exits, [UPDATE_APPLIED_EXIT]);
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(logs.some((l) => /stopping did not finish within 0\.05 s; exiting anyway/.test(l)), logs.join('\n'));
  // one that throws before it returns a promise: the same
  const L2 = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  const exits2 = [];
  const r2 = await maybeSwitchInWindow(testContext({ L: L2, now: () => new Date(2026, 11, 22, 7, 40) }),
    { stopAll: () => { throw new Error('sync boom'); }, exit: (x) => exits2.push(x) });
  assert.equal(r2.action, 'restarting');
  assert.deepEqual(exits2, [UPDATE_APPLIED_EXIT]);
});

test('the morning window never restarts when it cannot write windowRestartDay (a read-only update-state.json)', READ_ONLY, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, CONFIRMED);
  const h = hooks();
  const undo = readOnly(L.stateFile);
  let r;
  try { r = await maybeSwitchInWindow(testContext({ L, now: () => new Date(2026, 11, 22, 7, 45) }), h); } finally { undo(); }
  assert.deepEqual(r, { action: 'skip', why: 'state_write_failed' });
  assert.deepEqual([h.stopped, h.exits], [0, []]);
});

// ---------------------------------------------------------------- boot

test('boot switches to a staged version with a database copy, and never asks GitHub', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['morning visit'] });
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.2.0', privateKey }));   // newer, but not staged: boot never downloads
  const ctx = testContext({ L, apiBase: gh.base, publicKey });
  try {
    const r = await runBoot(ctx);
    assert.equal(r.action, 'switched');
    assert.deepEqual([r.from, r.to], ['1.0.0', '1.1.0']);
    assert.match(r.backup, /^before-1\.1\.0-\d{8}-\d{4}\.db$/);
    assert.equal(readCurrent(L), '1.1.0');
    assert.deepEqual(notes(path.join(L.backupsDir, r.backup)), ['morning visit']);
    const p = pendingOf(L);
    assert.deepEqual([p.from, p.to, p.backup], ['1.0.0', '1.1.0', r.backup]);
    assert.equal(gh.state.requests.length, 0);
  } finally { await gh.close(); }
});

test('boot with nothing staged starts current and asks nobody, however often it runs', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const ctx = testContext({ L, apiBase: gh.base, publicKey });
  try {
    for (let i = 0; i < 5; i++) assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
    assert.equal(gh.state.requests.length, 0);
  } finally { await gh.close(); }
});

test('boot removes leftovers of interrupted stages (it holds the lock)', async () => {
  const L = makeInstall();
  const left = path.join(L.tmpDir, 'stage-x1y2z3');
  fs.mkdirSync(left, { recursive: true });
  fs.writeFileSync(path.join(left, 'chilla-1.1.0.tar.gz'), 'partial');
  fs.mkdirSync(path.join(L.versionsDir, '1.1.0.tmp'));
  await runBoot(testContext({ L }));
  assert.equal(fs.existsSync(left), false);
  assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0.tmp')), false);
});

test('the whole cycle: stage, window restart, switch at boot, crash before confirm, restore, one retry, bad, next release', async () => {
  const L = makeInstall();
  seed(L.dbFile, { notes: ['morning visit'] });
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.1.0', privateKey }));
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 14, 0));
  const ctx = testContext({ L, apiBase: gh.base, publicKey, messages, now: c });
  const h = hooks();
  try {
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.1.0' });
    assert.equal((await maybeSwitchInWindow(ctx, h)).action, 'outside_window');
    c.set(new Date(2026, 11, 22, 7, 40));
    assert.equal((await maybeSwitchInWindow(ctx, h)).action, 'restarting');
    assert.deepEqual(h.exits, [UPDATE_APPLIED_EXIT]);
    assert.equal(readCurrent(L), '1.0.0');

    // EasyMed.cmd :boot -> switch; 1.1.0 starts, migrates, dies before it serves
    await startedSwitch(ctx);
    const crash = await runCrashed(ctx, 1);
    assert.equal(crash.action, 'rolled_back');
    assert.deepEqual([crash.from, crash.to, crash.restored, crash.attempts, crash.now], ['1.0.0', '1.1.0', true, 1, '1.0.0']);
    assert.match(crash.aside, /^rolled-back-1\.1\.0-.*\.db$/);
    assert.equal(exitCodeFor(crash), 0);
    assert.equal(readCurrent(L), '1.0.0');
    assert.deepEqual(notes(L.dbFile), ['morning visit'], 'the database is the copy from before the update');
    assert.match(messages.at(-1), /1\.1\.0 did not finish starting; returned to 1\.0\.0\. The database was put back/);
    assert.ok(messages.at(-1).includes(crash.aside));
    assert.match(messages.at(-1), /tried once more/);

    // tried once more, fails again: marked bad
    await startedSwitch(ctx);
    const crash2 = await runCrashed(ctx, NOT_CONFIRMED_EXIT);
    assert.deepEqual([crash2.action, crash2.restored, crash2.markedBad], ['rolled_back', true, true]);
    assert.match(messages.at(-1), /1\.1\.0 will not be tried again/);
    assert.deepEqual(readState(L.stateFile).bad, ['1.1.0']);
    assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
    c.add(HOUR);
    assert.deepEqual(await checkAndStage(ctx), { action: 'bad', version: '1.1.0' });

    // the fix
    gh.publish(makeRelease({ version: '1.2.0', privateKey }));
    c.add(HOUR);
    assert.deepEqual(await checkAndStage(ctx), { action: 'staged', version: '1.2.0' });
    const r = await runBoot(ctx);
    assert.deepEqual([r.action, r.from, r.to], ['switched', '1.0.0', '1.2.0']);
    assert.equal(apiRequests(gh), 3, 'only checkAndStage asked GitHub');
  } finally { await gh.close(); }
});

test('boot rolls back first when the last run started but never confirmed (a power cut), then retries it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  // no `crashed`: the power went off
  const r = await runBoot(ctx);
  assert.equal(r.action, 'switched', 'restored, then 1.1.0 gets its second try');
  assert.deepEqual([r.rollback.restored, r.rollback.attempts, r.rollback.from, r.rollback.to], [true, 1, '1.0.0', '1.1.0']);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(path.join(L.backupsDir, r.backup)), ['before'], 'the new copy is of the restored database');
  assert.match(messages[0], /1\.1\.0 did not finish starting; returned to 1\.0\.0/);
});

test('boot starts a pending switch that was never tried, as it is', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const ctx = testContext({ L });
  assert.equal((await runBoot(ctx)).action, 'switched');
  const state = fs.readFileSync(L.stateFile, 'utf8');
  assert.deepEqual(await runBoot(ctx), { action: 'start_pending', from: '1.0.0', to: '1.1.0' });
  assert.equal(fs.readFileSync(L.stateFile, 'utf8'), state);
  assert.equal(readCurrent(L), '1.1.0');
});

test('boot waits 60 s and tries a rollback again while the database is in use, and goes on once it is free', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const sleeps = [];
  let holder = null;
  const ctx = testContext({ L, sleep: async (ms) => { sleeps.push(ms); if (sleeps.length === 2) holder.close(); } });
  await startedSwitch(ctx);
  holder = new Database(L.dbFile);   // another program has it open
  holder.prepare('SELECT COUNT(*) FROM visits').get();
  try {
    const r = await runBoot(ctx);
    assert.deepEqual(sleeps, [BOOT_RETRY_WAIT_MS, BOOT_RETRY_WAIT_MS]);
    assert.equal(BOOT_RETRY_WAIT_MS, 60 * 1000);
    assert.equal(r.rollback.restored, true);
    assert.deepEqual(notes(L.dbFile), ['before']);
  } finally { if (holder.open) holder.close(); }
});

test('boot gives up after 5 retries, starts current as it is and tells the owner once a day', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const sleeps = [];
  const messages = [];
  const ctx = testContext({ L, messages, sleep: async (ms) => { sleeps.push(ms); } });
  await startedSwitch(ctx);
  const holder = new Database(L.dbFile);
  holder.prepare('SELECT COUNT(*) FROM visits').get();
  try {
    const r = await runBoot(ctx);
    assert.deepEqual(r, { action: 'start_current', reason: 'db_in_use', from: '1.0.0', to: '1.1.0', tries: BOOT_ROLLBACK_RETRIES + 1 });
    assert.equal(sleeps.length, BOOT_ROLLBACK_RETRIES);
    assert.equal(exitCodeFor(r), 0);
    assert.equal(readCurrent(L), '1.1.0');
    assert.ok(pendingOf(L), 'the switch stays pending');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /the update to 1\.1\.0 keeps failing and cannot be rolled back: the database is in use/);
    assert.match(messages[0], /starting 1\.1\.0 as it is - if it starts, 1\.1\.0 keeps whatever it changed/);
    await runBoot(ctx);
    assert.equal(messages.length, 1, 'once a day');
  } finally { holder.close(); }
});

test('a rollback whose restore keeps failing is reported once a day', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  fs.mkdirSync(path.join(L.backupsDir, 'rollback.lock'));   // the rollback lock cannot be opened: restore_failed
  const r = await runBoot(ctx);
  assert.deepEqual([r.action, r.reason], ['start_current', 'restore_failed']);
  assert.match(messages[0], /keeps failing and cannot be rolled back: the backup copy cannot be read or put back \(restore_failed\)/);
  assert.match(messages[0], /Gave up for now after 6 tries/);
  // crashed, again and again: its own message once it repeats (the boot one has its own key), then once a day
  assert.deepEqual(await runCrashed(ctx, 1), { action: 'retry', reason: 'restore_failed', from: '1.0.0', to: '1.1.0' });
  assert.equal(messages.length, 1);
  for (let i = 0; i < 3; i++) assert.equal((await runCrashed(ctx, 1)).action, 'retry');
  assert.equal(messages.length, 2);
  assert.doesNotMatch(messages[1], /Gave up/);
  assert.deepEqual(memoOf(L).rollbackRetries, { to: '1.1.0', count: 4 });
  // and if the database is gone meanwhile, boot does not start anything on nothing
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
  const gone = await runBoot(ctx);
  assert.deepEqual([gone.action, gone.reason, gone.rollback.reason], ['stop_data', 'data_missing', 'restore_failed']);
});

test('a damaged live database stops everything for a person: urgent message, nothing started', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  const sw = await startedSwitch(ctx);
  for (const ext of ['-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
  fs.writeFileSync(L.dbFile, Buffer.alloc(8192, 0x41));   // not SQLite any more
  const r = await runBoot(ctx);
  assert.equal(r.action, 'stop_data');
  assert.equal(r.reason, 'live_damaged');
  assert.equal(exitCodeFor(r), DATA_MISSING_EXIT);
  assert.match(r.aside, /^rolled-back-1\.1\.0-/);
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(pendingOf(L), 'kept: neither version starts');
  assert.match(messages[0], /^Chilla URGENT: the rollback of 1\.1\.0 stopped - data\\easymed\.db cannot be read as a database/);
  assert.ok(messages[0].includes(r.aside) && messages[0].includes(sw.backup));
  const again = await runCrashed(ctx, 1);
  assert.deepEqual([again.action, again.reason], ['stop_data', 'live_damaged']);
  assert.equal(messages.length, 1);
  assert.equal(fs.readFileSync(L.dbFile).length, 8192, 'the damaged file itself is never changed');
});

test('a missing or empty database stops boot when the install has a history; a fresh folder starts', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const ctx = testContext({ L, messages });
  assert.equal(liveDbMissing(L), 'missing');
  const r = await runBoot(ctx);
  assert.deepEqual(r, { action: 'stop_data', reason: 'data_missing', detail: 'missing' });
  assert.equal(exitCodeFor(r), DATA_MISSING_EXIT);
  assert.equal(readCurrent(L), '1.0.0', 'no switch without a database');
  assert.equal(pendingOf(L), null);
  assert.match(messages[0], /^Chilla URGENT: EasyMed is stopped - data\\easymed\.db is missing/);
  fs.writeFileSync(L.dbFile, '');
  assert.deepEqual(await runBoot(ctx), { action: 'stop_data', reason: 'data_missing', detail: 'empty' });

  const F = makeInstall();   // a brand-new folder: no state, no backups
  assert.equal(liveDbMissing(F), null);
  assert.deepEqual(await runBoot(testContext({ L: F })), { action: 'none', version: '1.0.0' });
  const B = makeInstall();
  fs.mkdirSync(B.backupsDir);
  fs.writeFileSync(path.join(B.backupsDir, 'before-1.0.0-20261201-0730.db'), 'x');
  assert.equal(liveDbMissing(B), 'missing');
});

test('a state file that cannot be read: nothing destructive anywhere', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  fs.mkdirSync(L.stateFile);   // EISDIR: readState throws
  const h = hooks();
  const ctx = testContext({ L, publicKey, now: () => new Date(2026, 11, 22, 7, 40) });
  for (const r of [await runBoot(ctx), await runCrashed(ctx, 1), await runRecover(ctx), await checkAndStage(ctx), await maybeSwitchInWindow(ctx, h)]) {
    assert.deepEqual(r, { action: 'state_unreadable' });
  }
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(h.exits, []);
  assert.equal(fs.existsSync(L.backupsDir), false, 'no database copy was taken');
});

test('rolled-back copies above 10 % of the free space (or 2 GB) get one message a day at boot', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  fs.mkdirSync(L.backupsDir);
  fs.writeFileSync(path.join(L.backupsDir, 'rolled-back-1.1.0-20261221-0740.db'), Buffer.alloc(1024 * 1024));
  fs.writeFileSync(path.join(L.backupsDir, 'rolled-back-1.1.0-20261221-0740.db-wal'), Buffer.alloc(1024 * 1024));
  const messages = [];
  let free = 1024 * 1024 * 1024;
  const ctx = testContext({ L, messages, freeBytes: () => free });
  await runBoot(ctx);
  assert.deepEqual(messages, [], '2 MB of 1 GB free is fine');
  free = 10 * 1024 * 1024;
  await runBoot(ctx);
  await runBoot(ctx);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /rolled-back-\*, 2 files\) use 2 MB; 10 MB is free.*never deleted automatically/);
});

test('boot never switches while another program has the database open (a server started another way)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, CONFIRMED);
  seed(L.dbFile, { notes: ['live'] });
  const state = fs.readFileSync(L.stateFile, 'utf8');
  const server = new Database(L.dbFile);   // a running server: WAL, idle between requests
  server.prepare('SELECT COUNT(*) FROM visits').get();
  const messages = [];
  const ctx = testContext({ L, messages });
  try {
    const r = await runBoot(ctx);
    assert.deepEqual(r, { action: 'switch_failed', to: '1.1.0', reason: 'db_in_use', now: '1.0.0' });
    assert.equal(exitCodeFor(r), 0);
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(fs.readFileSync(L.stateFile, 'utf8'), state, 'nothing recorded');
    assert.equal(fs.existsSync(L.backupsDir), false, 'no database copy');
    assert.match(messages[0], /could not switch to 1\.1\.0: data\\easymed\.db is open in another program/);
    await runBoot(ctx);
    assert.equal(messages.length, 1, 'once a day');
    assert.equal(memoOf(L).nextSwitchAt, undefined, 'no back-off: nothing was tried');
  } finally { server.close(); }
  assert.equal((await runBoot(ctx)).action, 'switched', 'once it is closed');
});

test('a read-only update-state.json: boot leaves no database copies, tries the switch once an hour, tells the owner once', READ_ONLY, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['live'] });
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 7, 40));
  const ctx = testContext({ L, messages, now: c });
  const h = hooks();
  const undo = readOnly(L.stateFile);
  try {
    assert.deepEqual(await runBoot(ctx), { action: 'switch_failed', to: '1.1.0', reason: 'switch_failed', now: '1.0.0' });
    c.add(10 * MIN);
    const until = new Date(2026, 11, 21, 8, 40).toISOString();
    assert.deepEqual(await runBoot(ctx), { action: 'switch_waiting', to: '1.1.0', until, version: '1.0.0' });
    assert.deepEqual(await maybeSwitchInWindow(ctx, h), { action: 'switch_waiting', to: '1.1.0', until }, 'no restart for nothing');
    c.add(SWITCH_BACKOFF_MS);
    assert.equal((await runBoot(ctx)).action, 'switch_failed', 'tried again after the hour');
  } finally { undo(); }
  assert.deepEqual(fs.readdirSync(L.backupsDir).filter((n) => /^before-/.test(n)), [], 'no copy left behind');
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(h.exits, []);
  assert.deepEqual(messages, ['Chilla: could not switch to 1.1.0 (see data\\update.log). Still on 1.0.0. Next try at the first start after 08:40.']);
  c.add(SWITCH_BACKOFF_MS);
  assert.equal((await runBoot(ctx)).action, 'switched', 'writable again');
  assert.equal(memoOf(L).nextSwitchAt, undefined, 'a switch that worked ends the back-off');
});

test('a read-only update-state.json and a busy port in a loop: one message, not one per pass', READ_ONLY, async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const ctx = testContext({ L, messages });
  const undo = readOnly(L.stateFile);
  try {
    for (let i = 0; i < 5; i++) assert.deepEqual(await runCrashed(ctx, PORT_BUSY_EXIT), { action: 'port_busy' });
  } finally { undo(); }
  assert.equal(messages.length, 1);
});

test('an unreadable update-state.json: boot and crashed tell the owner once a day that EasyMed cannot start', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  fs.mkdirSync(L.stateFile);   // EISDIR, as a lasting EPERM would
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const ctx = testContext({ L, messages, now: c });
  for (let i = 0; i < 10; i++) {   // the launcher: boot -> the server refuses (5) -> crashed -> boot ...
    assert.deepEqual(await runBoot(ctx), { action: 'state_unreadable' });
    assert.deepEqual(await runCrashed(ctx, NOT_CONFIRMED_EXIT), { action: 'state_unreadable' });
    c.add(MIN);
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla URGENT: EasyMed cannot start: data\\update-state\.json cannot be read \(EISDIR\)\. Nothing is changed/);
  c.add(24 * HOUR);
  await runCrashed(ctx, 1);
  assert.equal(messages.length, 2, 'again the next day');
  assert.equal(readCurrent(L), '1.0.0');
});

test('a fresh folder stays fresh: a busy port or a message never make it "have a history" (hasHistory)', async () => {
  const L = makeInstall();
  const messages = [];
  const ctx = testContext({ L, messages });
  assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
  assert.deepEqual(await runCrashed(ctx, PORT_BUSY_EXIT), { action: 'port_busy' });
  assert.equal(messages.length, 1);
  assert.equal(fs.existsSync(L.stateFile), false);
  assert.equal(hasHistory(L), false);
  assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' }, 'not data_missing: there never was a database');
  writeState(L.stateFile, { ...DEFAULTS, lastCheckAt: '2026-12-21T10:00:00.000Z', notified: { x: '2026-12-21' } });
  assert.equal(hasHistory(L), false, 'update-state.json by itself is no history');
  for (const st of [CONFIRMED, { ...DEFAULTS, bad: ['1.1.0'] }, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } },
    { ...DEFAULTS, installed: { version: '1.0.0', at: '2026-12-20T10:00:00.000Z' } }]) {   // installed: setup copied the data in
    writeState(L.stateFile, st);
    assert.equal(hasHistory(L), true, JSON.stringify(st));
  }
  writeState(L.stateFile, DEFAULTS);
  fs.mkdirSync(L.backupsDir);
  fs.writeFileSync(path.join(L.backupsDir, 'rolled-back-1.1.0-20261201-0740.db'), 'x');
  assert.equal(hasHistory(L), true);
  fs.rmSync(L.backupsDir, { recursive: true });
  for (const f of [L.stateFile, L.stateFile + '.bak']) fs.rmSync(f, { force: true });
  fs.mkdirSync(L.stateFile);
  assert.equal(hasHistory(L), true, 'one that cannot be read: cannot tell, so careful');
});

test('boot removes update-state.json temp files left by a power cut (older than an hour), and nothing else', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const at = (ms) => new Date(Date.now() - ms);
  const files = { 'update-state.json.4242.tmp': at(2 * HOUR), 'update-state.json.77.tmp': at(MIN), 'update-state.json.bak': at(2 * HOUR), 'keep.tmp': at(2 * HOUR) };
  for (const [n, t] of Object.entries(files)) {
    const f = path.join(L.dataDir, n);
    fs.writeFileSync(f, 'x');
    fs.utimesSync(f, t, t);
  }
  assert.equal((await runBoot(testContext({ L }))).action, 'none');
  const left = fs.readdirSync(L.dataDir);
  assert.equal(left.includes('update-state.json.4242.tmp'), false);
  for (const n of ['update-state.json.77.tmp', 'update-state.json.bak', 'keep.tmp', 'easymed.db']) assert.ok(left.includes(n), n);
});

test('boot: a rollback done but not recorded (read-only state) starts current as it is (still_pending)', READ_ONLY, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  writeState(L.stateFile, { ...CONFIRMED, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });   // never started; current is 1.0.0
  const undo = readOnly(L.stateFile);
  let r;
  try { r = await runBoot(testContext({ L })); } finally { undo(); }
  assert.deepEqual(r, {
    action: 'start_current', reason: 'still_pending', from: '1.0.0', to: '1.1.0',
    rollback: { from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_started', attempts: 1, stateSaved: false },
  });
  assert.equal(exitCodeFor(r), 0);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['kept']);
});

test('the boot give-up warning has its own key: crashed\'s "keeps failing" message never hides it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const messages = [];
  const ctx = testContext({ L, messages, now: c });
  await startedSwitch(ctx);
  const holder = new Database(L.dbFile);   // another program keeps the database open
  holder.prepare('SELECT 1').get();
  const warned = (list) => list.filter((m) => /keeps whatever it changed in the database/.test(m)).length;
  try {
    await runCrashed(ctx, 1);
    await runBoot(ctx);
    await runCrashed(ctx, 1);
    assert.equal(warned(messages), 1);
    const day1 = messages.length;
    c.set(new Date(2026, 11, 22, 9, 0));
    await runCrashed(ctx, 1);   // the next day crashed's message goes out first ...
    await runBoot(ctx);         // ... and the boot warning still does
    assert.equal(warned(messages.slice(day1)), 1);
  } finally { holder.close(); }
});

// ---------------------------------------------------------------- repairing `current`

test('repair (1 of 3): a switch that left current missing is rolled back through rollbackPending', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', neverLinked: true } });
  fs.rmdirSync(L.current);
  const messages = [];
  const r = await runBoot(testContext({ L, messages }));
  assert.equal(r.rollback.reason, 'never_linked');
  assert.equal(r.repaired, '1.0.0');
  assert.equal(r.action, 'switched', 'then 1.1.0 is tried again (1 of 3 tries used)');
  assert.deepEqual(notes(L.dbFile), ['kept']);
  assert.ok(messages.some((m) => /the update to 1\.1\.0 could not be applied, back on 1\.0\.0 \(the program folder link could not be made\)/.test(m)));
  assert.ok(messages.some((m) => m === 'Chilla: the program folder link was broken and has been repaired (now 1.0.0).'));
});

test('repair (2 of 3): no pending switch - exactly the version that ran last; a staged one comes through switchTo', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'] });
  seed(L.dbFile, { notes: ['live'] });
  fs.rmSync(path.join(L.versionsDir, '1.3.0', STAGED_MARK));   // not usable
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.2.0'], last: { ok: true, from: '1.0.0', to: '1.0.0', at: 'x' } });
  // current dangles: its folder is gone
  fs.rmdirSync(L.current);
  writeVersionTree(path.join(L.versionsDir, '9.9.9'), '9.9.9');
  fs.symlinkSync(path.join(L.versionsDir, '9.9.9'), L.current, 'junction');
  fs.rmSync(path.join(L.versionsDir, '9.9.9'), { recursive: true });
  assert.equal(readCurrent(L), null);
  const messages = [];
  const ctx = testContext({ L, messages });
  const r = await runBoot(ctx);
  assert.equal(r.repaired, '1.0.0', 'the version last known to run, not the staged 1.1.0');
  assert.deepEqual([r.action, r.from, r.to], ['switched', '1.0.0', '1.1.0'], '1.1.0 comes in with a database copy and a pending switch');
  assert.ok(r.backup);
  assert.deepEqual(messages, ['Chilla: the program folder link was broken and has been repaired (now 1.0.0).']);

  // no state.last: the version setup installed (state.installed) is the known one
  const K = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'], current: '1.2.0' });
  seed(K.dbFile);
  fs.rmSync(path.join(K.versionsDir, '1.0.0', STAGED_MARK));   // not usable
  writeState(K.stateFile, { ...DEFAULTS, bad: ['1.3.0'], installed: { version: '1.1.0', at: 'x' } });
  fs.rmdirSync(K.current);
  const kr = await runBoot(testContext({ L: K }));
  assert.equal(kr.repaired, '1.1.0', 'the installed version, not 1.2.0 (never ran), not 1.3.0 (bad)');
  assert.deepEqual([kr.action, kr.from, kr.to], ['switched', '1.1.0', '1.2.0'], 'the newer usable one comes in through switchTo');

  // no known version and several usable ones: nothing is guessed (an old one on a newer database, or a never-run one)
  const N = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'], current: '1.2.0' });
  seed(N.dbFile);
  fs.rmSync(path.join(N.versionsDir, '1.0.0', STAGED_MARK));
  writeState(N.stateFile, { ...DEFAULTS, bad: ['1.3.0'] });
  fs.rmdirSync(N.current);
  const nm = [];
  assert.deepEqual(await runBoot(testContext({ L: N, messages: nm })), { action: 'broken' });
  assert.equal(fs.existsSync(N.current), false);
  assert.match(nm[0], /current\) is broken and several versions are on disk and the update history does not say which one ran last\. Call the developer/);

  // and the repair message once a day
  const M = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(M.dbFile);
  writeState(M.stateFile, { ...DEFAULTS, bad: ['1.1.0'] });
  const mm = [];
  const mctx = testContext({ L: M, messages: mm });
  for (let i = 0; i < 2; i++) {
    fs.rmdirSync(M.current);
    assert.deepEqual(await runBoot(mctx), { action: 'none', version: '1.0.0', repaired: '1.0.0' });
    assert.equal(readCurrent(M), '1.0.0');
  }
  assert.equal(mm.length, 1);
});

test('repair (3 of 3): nothing usable on disk - tell the owner to call the developer', async () => {
  const L = makeInstall({ versions: ['1.0.0'] });
  fs.rmSync(path.join(L.versionsDir, '1.0.0', STAGED_MARK));
  fs.rmdirSync(L.current);
  const messages = [];
  const r = await runBoot(testContext({ L, messages }));
  assert.deepEqual(r, { action: 'broken' });
  assert.equal(fs.existsSync(L.current), false);
  assert.match(messages[0], /program folder link \(current\) is broken and no usable version is on disk\. Call the developer/);
});

test('repair never links an older or a newer version than the known one: setup can fetch exactly it', async () => {
  // the version that ran last (1.1.0) is gone; an older (1.0.0) and a never-run newer one (1.2.0) are on disk
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
  seed(L.dbFile, { notes: ['live'] });
  writeState(L.stateFile, { ...DEFAULTS, last: { ok: true, from: '1.0.0', to: '1.1.0', at: 'x' } });
  fs.rmSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK));
  fs.rmdirSync(L.current);
  const messages = [];
  const r = await runBoot(testContext({ L, messages }));
  assert.deepEqual(r, { action: 'broken', fetch: '1.1.0' });
  assert.equal(fs.existsSync(L.current), false, 'nothing linked');
  assert.equal(readState(L.stateFile).pending, null, 'no switch started');
  assert.deepEqual(fs.existsSync(L.backupsDir) ? fs.readdirSync(L.backupsDir) : [], [], 'no backup taken');
  assert.deepEqual(notes(L.dbFile), ['live']);
  assert.match(messages[0], /the folder of the version that ran last \(1\.1\.0\) is missing or incomplete\. Run setup again: it can fetch exactly version 1\.1\.0\./);
  assert.equal(brokenText(r), 'The folder of EasyMed version 1.1.0 is missing or incomplete. Run setup again: it can fetch exactly version 1.1.0.');
  assert.equal(brokenText({ action: 'broken' }), 'No EasyMed version on this PC can be started safely. Call the developer.');

  // after a rollback the known one is `from`; the version setup installed counts when there is no history
  for (const [state, want] of [
    [{ last: { ok: false, from: '1.1.0', to: '1.2.0', at: 'x' } }, '1.1.0'],
    [{ installed: { version: '1.1.0', at: 'x' } }, '1.1.0'],
  ]) {
    const M = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
    writeState(M.stateFile, { ...DEFAULTS, ...state });
    fs.rmSync(path.join(M.versionsDir, '1.1.0', STAGED_MARK));
    fs.rmdirSync(M.current);
    assert.deepEqual(await runBoot(testContext({ L: M })), { action: 'broken', fetch: want }, JSON.stringify(state));
    assert.deepEqual(await runRecover(testContext({ L: M })), { action: 'broken', fetch: want });
  }
});

test('repair with an unreadable history links nothing, even a single usable version', async () => {
  const L = makeInstall({ versions: ['1.0.0'] });
  fs.writeFileSync(L.stateFile, '{ not json');
  fs.writeFileSync(L.stateFile + '.bak', '');
  fs.rmdirSync(L.current);
  const messages = [];
  assert.deepEqual(await runBoot(testContext({ L, messages })), { action: 'broken' });
  assert.equal(fs.existsSync(L.current), false);
  assert.match(messages[0], /update-state\.json cannot be read \(or only an older copy of it\), so it is not known which version ran last\. Call the developer/);
});

test('repair with a damaged main state file and a .bak one write behind (a pending switch): nothing is linked (review u1)', async () => {
  // main said "1.1.0 ran" (and 1.1.0 migrated the database); the .bak is the write before: pending 1.0.0 -> 1.1.0
  for (const usable110 of [true, false]) {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
    seed(L.dbFile, { notes: ['migrated by 1.1.0'] });
    fs.writeFileSync(L.stateFile, '{ "pending": null, "last": { "ok": true, "fr');   // damaged by a power cut
    fs.writeFileSync(L.stateFile + '.bak', JSON.stringify({ pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' }, bad: [], last: { ok: true, from: '0.9.0', to: '1.0.0', at: 'w' }, notified: {} }));
    if (!usable110) fs.rmSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK));
    fs.rmdirSync(L.current);
    const messages = [];
    const r = await runBoot(testContext({ L, messages }));
    assert.deepEqual(r, { action: 'broken' }, `1.1.0 usable: ${usable110}`);
    assert.equal(fs.existsSync(L.current), false, 'never 1.0.0 on a database 1.1.0 migrated');
    assert.deepEqual(notes(L.dbFile), ['migrated by 1.1.0']);
    assert.match(messages[0], /update-state\.json cannot be read \(or only an older copy of it\).*Call the developer/);
    assert.deepEqual(await runRecover(testContext({ L })), { action: 'broken' });
    assert.equal(fs.existsSync(L.current), false);
  }
});

test('repair with no history and a single usable version links it; a newer staged one comes in through switchTo', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
  seed(L.dbFile, { notes: ['live'] });
  for (const v of ['1.1.0']) fs.rmSync(path.join(L.versionsDir, v, STAGED_MARK));
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.2.0'] });
  fs.rmdirSync(L.current);
  const messages = [];
  const r = await runBoot(testContext({ L, messages }));
  assert.deepEqual(r, { action: 'none', version: '1.0.0', repaired: '1.0.0' }, '1.1.0 not usable, 1.2.0 bad: only 1.0.0 is left');
  assert.deepEqual(messages, ['Chilla: the program folder link was broken and has been repaired (now 1.0.0).']);
  // with no state file at all (a fresh install) the only usable one is linked too
  const F = makeInstall({ versions: ['1.0.0'] });
  fs.rmdirSync(F.current);
  assert.deepEqual(await runBoot(testContext({ L: F })), { action: 'none', version: '1.0.0', repaired: '1.0.0' });
});

test('start_current never leaves current missing: it is repaired first (the pending `to`), else broken', async () => {
  // a) the version before the update is gone (from_missing): `to` is started as it is
  {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile);
    writeState(L.stateFile, { ...DEFAULTS, pending: { from: '0.9.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
    fs.rmdirSync(L.current);
    const messages = [];
    const r = await runBoot(testContext({ L, messages }));
    assert.deepEqual(r, { action: 'start_current', reason: 'from_missing', from: '0.9.0', to: '1.1.0', repaired: '1.1.0' });
    assert.equal(readCurrent(L), '1.1.0');
    assert.deepEqual(markStarted({ L, running: '1.1.0' }), { ok: true }, 'the launcher can start it');
    assert.match(messages[0], /the version before it \(0\.9\.0\) is no longer on disk/);
  }
  // b) the rollback still cannot run after the retries, and current is gone
  {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile);
    const ctx = testContext({ L });
    await startedSwitch(ctx);
    const holder = new Database(L.dbFile);
    holder.prepare('SELECT COUNT(*) FROM visits').get();
    try {
      fs.rmdirSync(L.current);
      const r = await runBoot(ctx);
      assert.deepEqual(r, { action: 'start_current', reason: 'db_in_use', from: '1.0.0', to: '1.1.0', tries: BOOT_ROLLBACK_RETRIES + 1, repaired: '1.1.0' });
      assert.equal(readCurrent(L), '1.1.0');
    } finally { holder.close(); }
  }
  // c) the pending `to` is not usable: nothing else is linked either (it may have started and migrated the database)
  {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile);
    writeState(L.stateFile, { ...DEFAULTS, installed: { version: '1.0.0', at: 'w' }, pending: { from: '0.9.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
    fs.rmSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK));
    fs.rmdirSync(L.current);
    const messages = [];
    const r = await runBoot(testContext({ L, messages }));
    assert.deepEqual(r, { action: 'broken', rollback: { reason: 'from_missing', from: '0.9.0', to: '1.1.0' } });
    assert.equal(fs.existsSync(L.current), false, 'not the installed 1.0.0');
    assert.ok(messages.some((m) => /current\) is broken and the update from 0\.9\.0 to 1\.1\.0 is not finished, so it is not known which version the database belongs to\. Call the developer/.test(m)), messages.join('\n'));
  }
  // d) nothing usable to link
  {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile);
    writeState(L.stateFile, { ...DEFAULTS, pending: { from: '0.9.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' } });
    for (const v of ['1.0.0', '1.1.0']) fs.rmSync(path.join(L.versionsDir, v, STAGED_MARK));
    fs.rmdirSync(L.current);
    const messages = [];
    const r = await runBoot(testContext({ L, messages }));
    assert.deepEqual(r, { action: 'broken', rollback: { reason: 'from_missing', from: '0.9.0', to: '1.1.0' } });
    assert.ok(messages.some((m) => /current\) is broken and the update from 0\.9\.0 to 1\.1\.0 is not finished.*Call the developer/.test(m)));
  }
});

test('a switch that throws with current gone is rolled back at once, in the same boot', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  const messages = [];
  const realSymlink = fs.symlinkSync;
  let fails = 3;   // the new link, putting the old one back, and switchTo's own retry of the old one
  fs.symlinkSync = (...args) => {
    if (fails > 0) { fails -= 1; throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' }); }
    return realSymlink(...args);
  };
  let r;
  try { r = await runBoot(testContext({ L, messages })); } finally { fs.symlinkSync = realSymlink; }
  assert.equal(fails, 0);
  assert.deepEqual(r, { action: 'switch_failed', to: '1.1.0', reason: 'switch_failed', now: '1.0.0' });
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(pendingOf(L), null, 'the never-linked entry was rolled back');
  assert.deepEqual(notes(L.dbFile), ['kept']);
  assert.match(messages[0], /could not switch to 1\.1\.0 \(see data\\update\.log\)\. Still on 1\.0\.0/);
  assert.match(messages[1], /the update to 1\.1\.0 could not be applied, back on 1\.0\.0 \(the program folder link could not be made\)/);
});

test('a never-tried pending switch is not started on a missing database', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  assert.equal((await runBoot(ctx)).action, 'switched');
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
  const r = await runBoot(ctx);
  assert.deepEqual(r, { action: 'stop_data', reason: 'data_missing', detail: 'missing' });
  assert.equal(exitCodeFor(r), DATA_MISSING_EXIT);
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(pendingOf(L), 'kept for a person');
  assert.equal(fs.existsSync(L.dbFile), false);
  assert.match(messages[0], /^Chilla URGENT: EasyMed is stopped - data\\easymed\.db is missing/);
});

// ---------------------------------------------------------------- crashed

test('a busy port and an exit of 6 never roll back', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  assert.deepEqual(await runCrashed(ctx, PORT_BUSY_EXIT), { action: 'port_busy' });
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(pendingOf(L));
  assert.equal(messages[0], 'Chilla: EasyMed cannot start - port 9000 is used by another program or blocked by Windows.');
  await runCrashed(ctx, PORT_BUSY_EXIT);
  assert.equal(messages.length, 1, 'once a day');

  const r = await runCrashed(ctx, DATA_MISSING_EXIT);
  assert.deepEqual(r, { action: 'stop_data', reason: 'data_missing', code: DATA_MISSING_EXIT });
  assert.equal(exitCodeFor(r), DATA_MISSING_EXIT);
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(pendingOf(L));
  assert.match(messages[1], /^Chilla URGENT: EasyMed is stopped - the server found data\\easymed\.db missing, empty or damaged/);
});

test('an exit of 6 with an unreadable state and memo still sends the urgent message (the launcher stops, so it cannot repeat)', async () => {
  const L = makeInstall();
  fs.mkdirSync(L.stateFile);   // EISDIR: readState throws
  fs.mkdirSync(L.memoFile);    // ... and the memo cannot be read either
  const messages = [];
  const logs = [];
  const r = await runCrashed(testContext({ L, messages, logs }), DATA_MISSING_EXIT);
  assert.deepEqual(r, { action: 'stop_data', reason: 'data_missing', code: DATA_MISSING_EXIT });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla URGENT: EasyMed is stopped/);
  assert.ok(logs.some((l) => /without the once-a-day check/.test(l)));
});

test('a crash with nothing pending is an ordinary restart', async () => {
  const L = makeInstall();
  const messages = [];
  assert.deepEqual(await runCrashed(testContext({ L, messages }), 1), { action: 'restart', code: 1 });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(messages, []);
});

test('a version that dies before markStarted: "could not be applied", database untouched, bad after 3 tries', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  for (let i = 1; i <= MAX_START_ATTEMPTS; i++) {
    assert.equal((await runBoot(ctx)).action, 'switched');
    const r = await runCrashed(ctx, 1);
    assert.deepEqual([r.action, r.restored, r.reason, r.attempts, r.now], ['rolled_back', false, 'never_started', i, '1.0.0']);
    assert.match(messages.at(-1), /^Chilla: the update to 1\.1\.0 could not be applied, back on 1\.0\.0/);
    assert.doesNotMatch(messages.at(-1), /failed to start|returned to/);
  }
  assert.match(messages.at(-1), /will not be tried again/);
  assert.equal(messages.length, MAX_START_ATTEMPTS);
  assert.deepEqual(notes(L.dbFile), ['kept']);
  assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
});

test('the owner is told of every copy a rollback kept, the first first: it holds what the failed version wrote', async () => {
  const rollbackText = (messages) => messages.filter((m) => /did not finish starting/.test(m));
  {
    // put back, but current could not be moved; then written to: the try again keeps a second copy
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile, { notes: ['before'] });
    const messages = [];
    const ctx = testContext({ L, messages });
    await startedSwitch(ctx);
    const noLink = { ...fs, symlinkSync(target, p, type) {
      if (String(target).endsWith('1.0.0')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return fs.symlinkSync(target, p, type);
    } };
    assert.equal((await rollbackPending({ L, fsImpl: noLink, now: ctx.now })).reason, 'repoint_failed');
    const first = pendingOf(L).restore.aside;
    seed(L.dbFile, { notes: ['written after the restore'] });
    const r = await runCrashed(ctx, 1);
    assert.deepEqual([r.action, r.restored, r.now], ['rolled_back', true, '1.0.0']);
    assert.deepEqual(r.asides, [first, r.aside]);
    assert.deepEqual(notes(path.join(L.backupsDir, first)), ['before', 'written by 1.1.0']);
    assert.deepEqual(rollbackText(messages), ['Chilla: 1.1.0 did not finish starting; returned to 1.0.0. '
      + 'The database was put back from the copy made just before the update; the database 1.1.0 left is kept as '
      + `data\\backups\\${first} (the first copy, with what 1.1.0 wrote), and as it was at later tries as data\\backups\\${r.aside}. `
      + '1.1.0 will be tried once more at the next start.']);
  }
  {
    // two tries that each kept a copy (written to between them), then the copy from before the update is gone
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile, { notes: ['before'] });
    const messages = [];
    const ctx = testContext({ L, messages });
    const sw = await startedSwitch(ctx);
    const failing = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
    const earlier = (h) => () => new Date(ctx.now().getTime() - h * HOUR);
    assert.equal((await rollbackPending({ L, restoreImpl: failing, now: earlier(2) })).reason, 'restore_failed');
    const first = pendingOf(L).restore.aside;
    seed(L.dbFile, { notes: ['entered between the tries'] });
    assert.equal((await rollbackPending({ L, restoreImpl: failing, now: earlier(1) })).reason, 'restore_failed');
    const second = pendingOf(L).restore.aside;
    assert.notEqual(second, first);
    fs.rmSync(path.join(L.backupsDir, sw.backup));
    const r = await runCrashed(ctx, 1);
    assert.deepEqual([r.action, r.restored, r.reason, r.aside, r.asides], ['rolled_back', false, 'no_copy', second, [first, second]]);
    assert.deepEqual(rollbackText(messages), ['Chilla URGENT: 1.1.0 did not finish starting; returned to 1.0.0, '
      + 'but the database could NOT be put back from the copy made before the update (no_copy). It is kept as 1.1.0 left it; '
      + `copies of it from each try: data\\backups\\${first} (the first, with what 1.1.0 wrote), data\\backups\\${second}. `
      + "1.1.0 will not be tried again. Check that the clinic's data is complete."]);
  }
});

test('a rollback that could not put the database back is urgent; with no database left it stops', async () => {
  for (const kind of ['no_copy', 'bad_backup']) {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile, { notes: ['before'] });
    const messages = [];
    const ctx = testContext({ L, messages });
    const sw = await startedSwitch(ctx);
    const copy = path.join(L.backupsDir, sw.backup);
    if (kind === 'no_copy') fs.rmSync(copy);
    else fs.writeFileSync(copy, Buffer.alloc(8192, 0x42));
    const r = await runCrashed(ctx, 1);
    assert.deepEqual([r.action, r.restored, r.reason, r.now], ['rolled_back', false, kind, '1.0.0'], kind);
    assert.deepEqual(notes(L.dbFile), ['before', 'written by 1.1.0'], 'kept as 1.1.0 left it');
    assert.match(messages[0], new RegExp(`^Chilla URGENT: 1\\.1\\.0 did not finish starting; returned to 1\\.0\\.0, but the database could NOT be put back .*\\(${kind}\\)`));
    assert.deepEqual(readState(L.stateFile).bad, ['1.1.0']);
  }

  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  const sw = await startedSwitch(ctx);
  fs.rmSync(path.join(L.backupsDir, sw.backup));
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
  const r = await runCrashed(ctx, 1);
  assert.deepEqual([r.action, r.reason, r.detail, r.rollback.reason], ['stop_data', 'data_missing', 'missing', 'no_copy']);
  assert.equal(exitCodeFor(r), DATA_MISSING_EXIT);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(fs.existsSync(L.dbFile), false, 'no empty database is created');
});

test('crashed: a rollback that must wait is logged, and reported once a day only when it repeats', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const logs = [];
  const ctx = testContext({ L, messages, logs });
  await startedSwitch(ctx);
  const holder = new Database(L.dbFile);
  holder.prepare('SELECT COUNT(*) FROM visits').get();
  try {
    assert.deepEqual(await runCrashed(ctx, 1), { action: 'retry', reason: 'db_in_use', from: '1.0.0', to: '1.1.0' });
    assert.deepEqual(messages, []);
    assert.ok(logs.some((l) => /must wait \(db_in_use\)/.test(l)));
    await runCrashed(ctx, 1);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /cannot be rolled back: the database is in use by another program \(db_in_use\)/);
    await runCrashed(ctx, 1);
    assert.equal(messages.length, 1);
  } finally { holder.close(); }
  const done = await runCrashed(ctx, 1);
  assert.equal(done.action, 'rolled_back');
  assert.equal(readState(L.stateFile).rollbackRetries, undefined, 'the count ends with the rollback');
});

test('an exit of 4 (another EasyMed held the lock) never rolls back: the launcher boots again', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  const state = fs.readFileSync(L.stateFile, 'utf8');
  const r = await runCrashed(ctx, ALREADY_RUNNING_EXIT);
  assert.deepEqual(r, { action: 'restart', code: ALREADY_RUNNING_EXIT, reason: 'already_running' });
  assert.equal(exitCodeFor(r), 0);
  assert.equal(fs.readFileSync(L.stateFile, 'utf8'), state, 'not rolled back');
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(messages, []);
  assert.equal(memoOf(L).crashes, undefined, 'not counted as a crash');
});

// ---------------------------------------------------------------- the SQLite module cannot be loaded

const NO_SQLITE = () => { throw Object.assign(new Error('The specified module could not be found.'), { code: 'ERR_DLOPEN_FAILED' }); };
/** fn() while better_sqlite3.node cannot be loaded (quarantined, locked, damaged). */
async function withoutSqlite(fn) {
  const undo = setSqliteLoaderForTests(NO_SQLITE);
  try { return await fn(); } finally { undo(); }
}
const SQLITE_WAITING = /^Chilla URGENT: the SQLite module cannot be loaded \(ERR_DLOPEN_FAILED\); /;

test('no SQLite module: a switch that never started is still rolled back (only current moves), with the usual message', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  const messages = [];
  const logs = [];
  const ctx = testContext({ L, messages, logs });
  assert.equal((await runBoot(ctx)).action, 'switched');   // 1.1.0's server then dies before markStarted
  const r = await withoutSqlite(() => runCrashed(ctx, 1));
  assert.deepEqual([r.action, r.reason, r.restored, r.attempts, r.now], ['rolled_back', 'never_started', false, 1, '1.0.0']);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(readState(L.stateFile).pending, null);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla: the update to 1\.1\.0 could not be applied, back on 1\.0\.0 \(it stopped before it started; try 1 of 3\)\./);
  assert.equal(r.sqlite, 'ERR_DLOPEN_FAILED');
  assert.match(messages[0], /\. The likely cause: the SQLite module cannot be loaded \(ERR_DLOPEN_FAILED\) - check that antivirus has not quarantined or locked better_sqlite3\.node\. The database is kept as it is\./);
  assert.ok(logs.some((l) => /SQLite module cannot be loaded .*without the rollback lock/.test(l)), logs.join('\n'));
  assert.deepEqual(notes(L.dbFile), ['kept']);
});

test('no SQLite module at boot: a never-linked switch is rolled back, then the staged version is not switched to', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  writeState(L.stateFile, { ...CONFIRMED, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', neverLinked: true } });
  const messages = [];
  const ctx = testContext({ L, messages });
  const r = await withoutSqlite(() => runBoot(ctx));
  assert.deepEqual([r.action, r.to, r.reason, r.now], ['switch_failed', '1.1.0', 'sqlite_unavailable', '1.0.0']);
  assert.deepEqual([r.rollback.reason, r.rollback.restored], ['never_linked', false]);
  assert.equal(exitCodeFor(r), 0, 'the launcher starts current');
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(readState(L.stateFile).pending, null);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /could not be applied, back on 1\.0\.0 \(the program folder link could not be made\)/);
  assert.doesNotMatch(messages[0], /likely cause/, 'the link was the cause; SQLite has its own message below');
  assert.match(messages[1], SQLITE_WAITING);
});

test('no SQLite module: a switch that started is NOT rolled back - pending kept, nothing touched, one urgent message; it rolls back once SQLite loads', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const messages = [];
  const logs = [];
  const ctx = testContext({ L, messages, logs });
  await startedSwitch(ctx);
  const pending = readState(L.stateFile).pending;
  const backups = fs.readdirSync(L.backupsDir).sort();
  const retry = { action: 'retry', reason: 'sqlite_unavailable', from: '1.0.0', to: '1.1.0' };
  assert.deepEqual(await withoutSqlite(() => runCrashed(ctx, 1)), retry);
  assert.deepEqual(await withoutSqlite(() => runCrashed(ctx, 1)), retry);
  const b = await withoutSqlite(() => runBoot(ctx));   // the boot retries, then starts current as it is
  assert.deepEqual([b.action, b.reason, b.tries], ['start_current', 'sqlite_unavailable', BOOT_ROLLBACK_RETRIES + 1]);
  assert.equal(messages.length, 1, 'one message: no "keeps failing" or "gave up" besides it');
  assert.match(messages[0], new RegExp(SQLITE_WAITING.source + 'rollback needs the database and is waiting\\. Nothing was changed: 1\\.1\\.0 stays as it is'));
  // boot gave up and starts 1.1.0 as it is: the one message keeps boot_gave_up's warning
  assert.match(messages[0], /If SQLite loads only after a start has given up waiting, 1\.1\.0 starts as it is and keeps whatever it changed in the database\./);
  assert.deepEqual(readState(L.stateFile).pending, pending, 'pending kept as it was');
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), backups, 'no aside, no copy, the copy from before the switch kept');
  assert.deepEqual(notes(L.dbFile), ['before', 'written by 1.1.0'], 'the database is untouched');
  assert.ok(logs.some((l) => /SQLite module cannot be loaded .*nothing changed/.test(l)), logs.join('\n'));

  const ok = await runCrashed(ctx, 1);   // SQLite loads again
  assert.deepEqual([ok.action, ok.restored, ok.now], ['rolled_back', true, '1.0.0']);
  assert.deepEqual(notes(L.dbFile), ['before']);
});

test('no SQLite module: a staged version is not switched to (no copy, no pending), once a day; it switches once SQLite loads', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  const r = await withoutSqlite(() => runBoot(ctx));
  assert.deepEqual(r, { action: 'switch_failed', to: '1.1.0', reason: 'sqlite_unavailable', now: '1.0.0' });
  assert.equal(exitCodeFor(r), 0);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(readState(L.stateFile).pending, null);
  const copies = () => { try { return fs.readdirSync(L.backupsDir).filter((n) => /^before-/.test(n)); } catch { return []; } };
  assert.deepEqual(copies(), []);
  assert.equal(messages.length, 1);
  assert.match(messages[0], new RegExp(SQLITE_WAITING.source + 'switching to 1\\.1\\.0 needs the database and is waiting\\. Nothing was changed; still on 1\\.0\\.0\\.'));
  await withoutSqlite(() => runBoot(ctx));
  assert.equal(messages.length, 1, 'once a day');
  assert.equal((await runBoot(ctx)).action, 'switched');
  assert.equal(copies().length, 1);
});

test('a memo that cannot be written never drops the one-shot rollback message: sent exactly once (urgent)', READ_ONLY, async () => {
  for (const memo of ['writable', 'read-only']) {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile, { notes: ['before'] });
    const messages = [];
    const logs = [];
    const ctx = testContext({ L, messages, logs });
    const sw = await startedSwitch(ctx);
    fs.rmSync(path.join(L.backupsDir, sw.backup));   // the copy made before the switch is gone
    fs.writeFileSync(L.memoFile, '{}\n');
    const undo = memo === 'read-only' ? readOnly(L.memoFile) : () => {};
    let r; let b;
    try {
      r = await runCrashed(ctx, 1);
      b = await runBoot(ctx);   // the rollback is recorded: nothing pending, nothing said again
    } finally { undo(); }
    assert.deepEqual([r.action, r.reason, r.now], ['rolled_back', 'no_copy', '1.0.0'], memo);
    assert.equal(b.action, 'none', memo);
    assert.equal(messages.length, 1, memo);
    assert.match(messages[0], /^Chilla URGENT: 1\.1\.0 did not finish starting; returned to 1\.0\.0, but the database could NOT be put back/);
    assert.equal(logs.some((l) => /telegram: not sent/.test(l)), false, memo);
  }
});

test('a rollback that is done but not recorded repeats every pass: its message stays once a day (no storm)', READ_ONLY, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['kept'] });
  writeState(L.stateFile, { ...CONFIRMED, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });   // never started
  fs.writeFileSync(L.memoFile, '{}\n');
  const messages = [];
  const ctx = testContext({ L, messages });
  const undoState = readOnly(L.stateFile);
  const undoMemo = readOnly(L.memoFile);
  try {
    for (let i = 0; i < 3; i++) assert.equal((await runBoot(ctx)).reason, 'still_pending');
  } finally { undoState(); undoMemo(); }
  assert.deepEqual(messages, [], 'neither file can be written: only logged');
});

test('a confirmed version that keeps crashing: 3 crashes within an hour get one message a day, with the exit code', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const ctx = testContext({ L, messages, now: c });
  await runCrashed(ctx, 1);
  c.add(MIN);
  await runCrashed(ctx, 1);
  c.add(CRASH_WINDOW_MS + MIN);   // a quiet spell: the first two are too old
  assert.deepEqual(await runCrashed(ctx, 1), { action: 'restart', code: 1 });
  c.add(MIN);
  await runCrashed(ctx, 1);
  assert.deepEqual(messages, []);
  c.add(MIN);
  await runCrashed(ctx, 134);   // Node's abort / out of memory on Windows
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Chilla: EasyMed 1\.0\.0 keeps crashing on start \(exit 134\): 3 times within 60 minutes\. /);
  for (let i = 0; i < 5; i++) { c.add(MIN); await runCrashed(ctx, 1); }
  assert.equal(messages.length, 1, 'once a day');
  c.set(new Date(2026, 11, 22, 9, 0));
  for (let i = 0; i < 3; i++) { c.add(MIN); await runCrashed(ctx, 1); }
  assert.equal(messages.length, 2);
  assert.equal(readCurrent(L), '1.0.0', 'a confirmed version is never rolled back by itself');
  assert.equal(readState(L.stateFile).crashes, undefined, 'the counts are in the memo');
});

test('slow crashes count too: crashes at 0, 20 and 40 minutes give one message', async () => {
  const L = makeInstall();
  seed(L.dbFile);
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const ctx = testContext({ L, messages, now: c });
  assert.equal(CRASH_WINDOW_MS, HOUR);
  for (let i = 0; i < 3; i++) {
    if (i) c.add(20 * MIN);
    assert.deepEqual(await runCrashed(ctx, 1), { action: 'restart', code: 1 });
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /keeps crashing on start \(exit 1\): 3 times within 60 minutes/);
  c.add(20 * MIN);
  await runCrashed(ctx, 1);
  assert.equal(messages.length, 1, 'one message per version per day');
});

// ---------------------------------------------------------------- crashed: a fix for a confirmed version that keeps crashing

/** A confirmed 1.0.0 with a database, a settable clock (09:00) and a context on gh (else on a dead port). */
function crashingInstall({ versions = ['1.0.0'], gh = null, ...o } = {}) {
  const L = makeInstall({ versions, current: '1.0.0' });
  seed(L.dbFile, { notes: ['live'] });
  writeState(L.stateFile, CONFIRMED);
  const messages = [];
  const logs = [];
  const c = clock(new Date(2026, 11, 21, 9, 0));
  const ctx = testContext({ L, ...(gh ? { apiBase: gh.base } : {}), publicKey, messages, logs, now: c, ...o });
  return { L, ctx, c, messages, logs };
}
/** n crashes of current (exit 1), a minute apart; the last result. */
async function crashLoop(ctx, c, n = 3) {
  let r;
  for (let i = 0; i < n; i++) {
    if (i) c.add(MIN);
    r = await runCrashed(ctx, 1);
  }
  return r;
}
const CRASHING = 'Chilla: EasyMed 1.0.0 keeps crashing on start (exit 1): 3 times within 60 minutes. ';
const RESTARTING = 'The launcher keeps restarting it. See data\\update.log; recover.cmd goes back one version.';

test('a confirmed version that keeps crashing looks for a fix on its 3rd crash in an hour; boot switches to it at once, and the usual rules apply to it', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  const { L, ctx, c, messages, logs } = crashingInstall({ gh });
  try {
    assert.deepEqual(await crashLoop(ctx, c, 2), { action: 'restart', code: 1 });
    assert.deepEqual(gh.state.requests, [], 'two crashes: GitHub is not asked');
    c.add(MIN);
    const r = await runCrashed(ctx, 1);
    assert.deepEqual(r, { action: 'fix_staged', code: 1, from: '1.0.0', to: '1.0.1' });
    assert.equal(exitCodeFor(r), UPDATE_APPLIED_EXIT, 'EasyMed.cmd goes to boot at once');
    assert.deepEqual([apiRequests(gh), tarRequests(gh)], [1, 1]);
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.0.1'), '1.0.1'));
    assert.deepEqual([readCurrent(L), pendingOf(L)], ['1.0.0', null], 'crashed never switches');
    assert.deepEqual(messages, [CRASHING + 'It looked for a fixed release: found 1.0.1 (signature checked) and switches to it now. '
      + 'If 1.0.1 does not finish starting, it goes back to 1.0.0 by itself.']);
    assert.ok(logs.some((l) => /^crashed: 1\.0\.0 keeps crashing - looking for a fixed release on GitHub \(at most 600 s\)$/.test(l)), logs.join('\n'));
    assert.equal(memoOf(L).crashFix.at, c().toISOString());
    assert.equal(readState(L.stateFile).lastCheckAt, undefined, 'the server\'s own check times are left alone');

    const requests = gh.state.requests.length;
    const b = await runBoot(ctx);   // a staged version like any other: the database copy, then the switch
    assert.deepEqual([b.action, b.from, b.to], ['switched', '1.0.0', '1.0.1']);
    assert.ok(fs.existsSync(path.join(L.backupsDir, b.backup)));
    assert.equal(gh.state.requests.length, requests, 'boot asks nobody');
    // 1.0.1 dies before it confirms: rolled back to 1.0.0 as any update (it opened the database: the copy is put back)
    assert.deepEqual(markStarted({ L, running: '1.0.1' }), { ok: true });
    seed(L.dbFile, { notes: ['written by 1.0.1'] });
    const rb = await runCrashed(ctx, 1);
    assert.deepEqual([rb.action, rb.restored, rb.now], ['rolled_back', true, '1.0.0']);
    assert.deepEqual(notes(L.dbFile), ['live']);
    assert.equal(gh.state.requests.length, requests, 'a rollback asks nobody either');
  } finally { await gh.close(); }
});

test('a fix that confirms and then keeps crashing itself is looked for, and told, at once: the hour is per version', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  const { L, ctx, c, messages } = crashingInstall({ gh });
  try {
    assert.equal((await crashLoop(ctx, c)).action, 'fix_staged');
    assert.equal((await runBoot(ctx)).action, 'switched');
    assert.deepEqual(markStarted({ L, running: '1.0.1' }), { ok: true });
    assert.equal(confirmPending({ L, running: '1.0.1' }).confirmed, true);
    c.add(MIN);
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'none', latest: '1.0.1' });
    assert.equal(apiRequests(gh), 2);
    assert.equal(messages.length, 2);
    assert.match(messages[1], /^Chilla: EasyMed 1\.0\.1 keeps crashing on start \(exit 1\): 3 times within 60 minutes\. It looked for a fixed release: none yet \(the latest on GitHub is 1\.0\.1\)\./);
    assert.equal(readCurrent(L), '1.0.1', 'a confirmed version is never taken back by itself');
  } finally { await gh.close(); }
});

test('no look for a fix without a crash loop: crashes over an hour apart, a busy port or another EasyMed never ask GitHub', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  const { ctx, c, messages } = crashingInstall({ gh });
  try {
    for (let i = 0; i < 6; i++) {
      assert.deepEqual(await runCrashed(ctx, 1), { action: 'restart', code: 1 });
      c.add(31 * MIN);   // never 3 within 60 minutes
    }
    for (const code of [PORT_BUSY_EXIT, ALREADY_RUNNING_EXIT, PORT_BUSY_EXIT, ALREADY_RUNNING_EXIT]) {
      c.add(MIN);
      await runCrashed(ctx, code);
    }
    assert.deepEqual(gh.state.requests, []);
    assert.equal(messages.filter((m) => /crashing/.test(m)).length, 0);
  } finally { await gh.close(); }
});

test('a look that finds no newer release: told once a day, asked again only after an hour; an older or the same release is never staged', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '0.9.0', privateKey }));   // the latest went back
  const { L, ctx, c, messages } = crashingInstall({ versions: ['0.9.0', '1.0.0'], gh });
  try {
    assert.deepEqual(await crashLoop(ctx, c), { action: 'restart', code: 1, fix: { kind: 'none', latest: '0.9.0' } });
    assert.deepEqual([apiRequests(gh), tarRequests(gh)], [1, 0]);
    assert.deepEqual(messages, [CRASHING + 'It looked for a fixed release: none yet (the latest on GitHub is 0.9.0). '
      + 'It looks again after 10:02 if it still crashes. ' + RESTARTING]);
    for (let i = 0; i < 11; i++) {   // 09:07 ... 09:57: due again only at 10:02
      c.add(5 * MIN);
      assert.deepEqual(await runCrashed(ctx, 1), { action: 'restart', code: 1 });
    }
    assert.equal(apiRequests(gh), 1);
    assert.equal(messages.length, 1);
    gh.publish(makeRelease({ version: '1.0.0', privateKey }));   // the same version
    c.add(5 * MIN);
    assert.deepEqual((await runCrashed(ctx, 1)).fix, { kind: 'none', latest: '1.0.0' });
    assert.deepEqual([apiRequests(gh), tarRequests(gh)], [2, 0]);
    assert.equal(messages.length, 1, 'the same outcome: once a day');
    assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' }, 'never back to 0.9.0, which is on disk');
    assert.equal(readCurrent(L), '1.0.0');
    c.set(new Date(2026, 11, 22, 9, 0));
    assert.equal((await crashLoop(ctx, c)).fix.kind, 'none');
    assert.equal(messages.length, 2, 'the next day: told again');
  } finally { await gh.close(); }
});

test('a look for a fix never stages a release that failed here, one whose signature is not valid, or one that needs a newer version first', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  const { L, ctx, c, messages } = crashingInstall({ gh });
  writeState(L.stateFile, { ...CONFIRMED, bad: ['1.0.1'] });
  const hourLater = () => c.add(HOUR - 2 * MIN);   // crashLoop takes 2 minutes: the next look is due on its 3rd crash
  try {
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'bad', version: '1.0.1' });
    assert.equal(messages.at(-1), CRASHING + 'It looked for a fixed release: the latest on GitHub, 1.0.1, already failed here, '
      + 'so it is not tried again. It looks again after 10:02 if it still crashes. ' + RESTARTING);

    hourLater();
    gh.publish(makeRelease({ version: '1.0.2', privateKey: keys().privateKey }));   // not our key
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'bad_signature', version: '1.0.2' });
    assert.equal(messages.at(-1), CRASHING + 'It looked for a fixed release: found 1.0.2, but could not prepare it: '
      + 'its signature is not valid (bad_signature). It looks again after 11:02 if it still crashes. ' + RESTARTING);

    hourLater();
    gh.publish(makeRelease({ version: '1.0.3', privateKey, minFrom: '1.0.2' }));
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'min_from', version: '1.0.3' });
    assert.match(messages.at(-1), /found 1\.0\.3, but could not prepare it: it cannot be installed over this version \(min_from\)\./);

    assert.equal(tarRequests(gh), 0, 'each refused before its bundle');
    assert.equal(messages.length, 3);
    assert.deepEqual(fs.readdirSync(L.versionsDir), ['1.0.0']);
    assert.equal(readCurrent(L), '1.0.0');
  } finally { await gh.close(); }
});

test('a look that cannot get a fix says why: no internet, or GitHub\'s rate limit (recorded, and not asked again before it lifts)', async () => {
  {
    const { ctx, c, messages } = crashingInstall();   // http://127.0.0.1:9: refused before any connection
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'network' });
    assert.deepEqual(messages, [CRASHING + 'It looked for a fixed release, but could not get one: no internet connection (network). '
      + 'It looks again after 10:02 if it still crashes. ' + RESTARTING]);
  }
  const gh = await fakeGithub();
  const { L, ctx, c, messages } = crashingInstall({ gh });
  gh.state.status = 403;
  gh.state.headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(c().getTime() / 1000) + 10 * 3600) };
  try {
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'rate_limited' });
    assert.equal(readState(L.stateFile).nextCheckAt, new Date(2026, 11, 21, 11, 2).toISOString(), 'as the server\'s check records it');
    assert.equal(memoOf(L).rateLimited.since, c().toISOString());
    assert.deepEqual(messages, [CRASHING + 'It looked for a fixed release, but could not get one: GitHub\'s rate limit (rate_limited). '
      + 'It looks again after 11:02 if it still crashes. ' + RESTARTING]);
    c.add(HOUR - 2 * MIN);
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'rate_limited' }, '10:02: due, but GitHub\'s limit holds');
    assert.equal(apiRequests(gh), 1, 'not asked');
    assert.equal(messages.length, 1);
    c.set(new Date(2026, 11, 21, 11, 3));
    gh.state.status = 200;
    gh.publish(makeRelease({ version: '1.0.0', privateKey }));
    assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'none', latest: '1.0.0' }, 'after 11:02: asked');
    assert.equal(apiRequests(gh), 2);
    assert.equal(memoOf(L).rateLimited, undefined, 'an answer ends the rate-limit streak');
  } finally { await gh.close(); }
});

test('the look for a fix has a hard time limit: a download that stalls, or a GitHub that never answers, is stopped and leaves nothing behind', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  gh.state.stall.add('/dl/chilla-1.0.1.tar.gz');
  try {
    const { L, ctx, c, messages } = crashingInstall({ gh });
    ctx.crashFixTimeoutMs = 1500;
    await crashLoop(ctx, c, 2);
    c.add(MIN);
    const started = Date.now();
    const r = await runCrashed(ctx, 1);
    const took = Date.now() - started;
    assert.deepEqual(r, { action: 'restart', code: 1, fix: { kind: 'failed', reason: 'time_limit', version: '1.0.1' } });
    assert.ok(took >= 1400 && took < 15000, `took ${took} ms`);
    assert.equal(tarRequests(gh), 1, 'the bundle download had begun');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.0.1')), false);
    assert.deepEqual(fs.existsSync(L.tmpDir) ? fs.readdirSync(L.tmpDir) : [], [], 'no stage folder is left');
    assert.equal(messages[0], CRASHING + 'It looked for a fixed release: found 1.0.1, but could not prepare it: it did not finish '
      + 'within 2 seconds, so it was stopped and nothing was kept (time_limit). It looks again after 10:02 if it still crashes. ' + RESTARTING);
    assert.equal(readState(L.stateFile).downloadFailures, undefined, 'the server\'s download back-off is its own');
  } finally { await gh.close(); }

  // the API itself never answers, and ignores the abort: refused at the limit all the same
  const hang = (url, opts) => (String(url).includes('/releases/latest') ? new Promise(() => {}) : globalThis.fetch(url, opts));
  const { ctx, c } = crashingInstall({ fetchImpl: hang, apiBase: 'https://api.github.invalid' });
  ctx.crashFixTimeoutMs = 300;
  const started = Date.now();
  assert.deepEqual((await crashLoop(ctx, c)).fix, { kind: 'failed', reason: 'time_limit' });
  assert.ok(Date.now() - started < 10000);
});

test('a bundle verified in time that then fails for its own reason after the limit: that reason is told, not time_limit (re-review M4)', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.1', privateKey }));
  const { L, ctx, c, messages, logs } = crashingInstall({ gh });
  ctx.crashFixTimeoutMs = 800;
  // the download and its checks finish at once; flushing the unpacked files outlasts the limit, then fails
  let past = null;
  const undo = setFlushForTests(async () => {
    past = past || new Promise((resolve) => { setTimeout(resolve, 1300); });
    await past;
    throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
  });
  try {
    const r = await crashLoop(ctx, c);
    assert.deepEqual(r, { action: 'restart', code: 1, fix: { kind: 'failed', reason: 'flush_failed', version: '1.0.1' } });
    assert.equal(tarRequests(gh), 1);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.0.1')), false);
    assert.deepEqual(fs.existsSync(L.tmpDir) ? fs.readdirSync(L.tmpDir) : [], [], 'no stage folder is left');
    assert.ok(!logs.some((l) => /did not finish within/.test(l)), logs.join('\n'));
    assert.ok(logs.some((l) => /^crashed: could not prepare 1\.0\.1: flush_failed \(/.test(l)), logs.join('\n'));
    assert.deepEqual(messages, [CRASHING + 'It looked for a fixed release: found 1.0.1, but could not prepare it: see data\\update.log '
      + '(flush_failed). It looks again after 10:02 if it still crashes. ' + RESTARTING]);
  } finally {
    undo();
    await gh.close();
  }
});

test('no look for a fix while a newer version is staged already (boot switches to it), or without a release key: the plain message', async () => {
  const gh = await fakeGithub();
  gh.publish(makeRelease({ version: '1.0.2', privateKey }));
  try {
    const staged = crashingInstall({ versions: ['1.0.0', '1.0.1'], gh });
    assert.deepEqual(await crashLoop(staged.ctx, staged.c), { action: 'restart', code: 1 });
    assert.deepEqual(staged.messages, [CRASHING + RESTARTING]);
    assert.ok(staged.logs.some((l) => /1\.0\.1 is staged already - not asking GitHub/.test(l)));
    const noKey = crashingInstall({ gh, publicKey: null });
    assert.deepEqual(await crashLoop(noKey.ctx, noKey.c), { action: 'restart', code: 1 });
    assert.deepEqual(noKey.messages, [CRASHING + RESTARTING]);
    assert.deepEqual(gh.state.requests, []);
  } finally { await gh.close(); }
});

test('crashed: the version before the update is gone - rollback_failed, urgent once a day, the new one stays', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile);
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  fs.rmSync(path.join(L.versionsDir, '1.0.0'), { recursive: true });
  const r = await runCrashed(ctx, 1);
  assert.deepEqual(r, { action: 'rollback_failed', reason: 'from_missing', from: '1.0.0', to: '1.1.0' });
  assert.equal(exitCodeFor(r), 0);
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(pendingOf(L));
  assert.match(messages[0], /^Chilla URGENT: 1\.1\.0 did not finish starting, and the version before it \(1\.0\.0\) is no longer on disk/);
  await runCrashed(ctx, 1);
  assert.equal(messages.length, 1, 'once a day');
});

// ---------------------------------------------------------------- recover

test('recover goes back one version, keeps the database, and boot does not switch straight back', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  seed(L.dbFile, { notes: ['live'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  const r = await runRecover(ctx);
  assert.deepEqual(r, { action: 'recovered', from: '1.1.0', to: '1.0.0', now: '1.0.0' });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['live']);
  const s = readState(L.stateFile);
  assert.deepEqual(s.bad, ['1.1.0']);
  assert.deepEqual([s.last.ok, s.last.from, s.last.to, s.last.reason], [false, '1.0.0', '1.1.0', 'recover.cmd']);
  assert.match(messages[0], /returned by hand from 1\.1\.0 to 1\.0\.0 \(recover\.cmd\)\. Database kept as it is/);
  assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
  assert.deepEqual(await runRecover(ctx), { action: 'nothing', now: '1.0.0' });
});

test('recover with an unconfirmed switch rolls it back and marks it bad', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before'] });
  const messages = [];
  const ctx = testContext({ L, messages });
  await startedSwitch(ctx);
  const r = await runRecover(ctx);
  assert.deepEqual([r.action, r.from, r.to, r.restored, r.now], ['rolled_back', '1.0.0', '1.1.0', true, '1.0.0']);
  assert.deepEqual(notes(L.dbFile), ['before']);
  assert.deepEqual(readState(L.stateFile).bad, ['1.1.0']);
  assert.match(messages[0], /returned by hand \(recover\.cmd\) to 1\.0\.0.*will not be installed again/);
  assert.deepEqual(await runBoot(ctx), { action: 'none', version: '1.0.0' });
});

test('recover with a broken current repairs it, and never crashes on it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, { ...DEFAULTS, installed: { version: '1.0.0', at: 'x' } });
  fs.rmdirSync(L.current);
  assert.deepEqual(await runRecover(testContext({ L })), { action: 'repaired', now: '1.0.0' }, 'no state.last: the one setup installed');
  const G = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.rmdirSync(G.current);
  assert.deepEqual(await runRecover(testContext({ L: G })), { action: 'broken' }, 'no history and two versions: no guess');
  assert.equal(fs.existsSync(G.current), false);
  const E = makeInstall();
  fs.rmSync(path.join(E.versionsDir, '1.0.0', STAGED_MARK));
  fs.rmdirSync(E.current);
  assert.deepEqual(await runRecover(testContext({ L: E })), { action: 'broken' });
});

test('recover skips versions that are not usable or are bad', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'], current: '1.3.0' });
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.2.0'] });
  fs.rmSync(path.join(L.versionsDir, '1.1.0', STAGED_MARK));
  markStaged(L, '1.0.0');
  assert.deepEqual(await runRecover(testContext({ L })), { action: 'recovered', from: '1.3.0', to: '1.0.0', now: '1.0.0' });
});

test('recover that cannot record its step changes nothing (recover_failed state_write_failed)', READ_ONLY, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  writeState(L.stateFile, CONFIRMED);
  const undo = readOnly(L.stateFile);
  let r;
  try { r = await runRecover(testContext({ L })); } finally { undo(); }
  assert.deepEqual(r, { action: 'recover_failed', reason: 'state_write_failed', now: '1.1.0' });
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(readState(L.stateFile).bad, []);
});

test('recover that cannot move current takes its bad mark back (recover_failed repoint_failed)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  const messages = [];
  const realSymlink = fs.symlinkSync;
  let fails = 1;   // the new link; putting the old one back works
  fs.symlinkSync = (...args) => {
    if (fails > 0) { fails -= 1; throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' }); }
    return realSymlink(...args);
  };
  let r;
  try { r = await runRecover(testContext({ L, messages })); } finally { fs.symlinkSync = realSymlink; }
  assert.deepEqual(r, { action: 'recover_failed', reason: 'repoint_failed', now: '1.1.0' });
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(readState(L.stateFile).bad, [], 'the bad mark is taken back');
  assert.deepEqual(messages, []);
});
