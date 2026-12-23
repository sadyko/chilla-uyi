import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { makeInstall, makeRelease, fakeGithub, fakeLock, testContext, keys } from './updater/testkit.js';
import { run, recoverReport, NODATA_TEXT } from './update-cli.js';
import { readCurrent } from './updater/junction.js';
import { runBoot, NOT_PUT_BACK } from './updater/flows.js';
import { markStarted } from './updater/apply.js';
import { readState, writeState } from './updater/state.js';
import {
  RECOVER_NOT_DONE_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT, ALREADY_RUNNING_EXIT, UPDATE_APPLIED_EXIT,
} from './updater/exit-codes.js';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function withDb(L) {
  const db = new Database(L.dbFile);
  db.exec('CREATE TABLE t (a); INSERT INTO t VALUES (1);');
  db.close();
}

/** Run the CLI quietly: returns { code, out }. */
async function cli(argv, o) {
  const out = [];
  const orig = console.log;
  console.log = (...a) => { out.push(a.join(' ')); };
  try { return { code: await run(argv, o), out: out.join('\n') }; } finally { console.log = orig; }
}

test('boot with no release on GitHub exits 0', async () => {
  const gh = await fakeGithub();
  try {
    const L = makeInstall();
    withDb(L);
    const logs = [];
    const ctx = testContext({ L, apiBase: gh.base, logs, lock: fakeLock() });
    const { code } = await cli(['boot'], { ctx });
    assert.equal(code, 0);
    assert.equal(readCurrent(L), '1.0.0');
    assert.ok(logs.some((l) => l.startsWith('boot: ')));
  } finally { await gh.close(); }
});

test('boot while the lock is busy exits 4 and touches nothing', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.0.0' });
  withDb(L);
  const busy = { held: false, acquire: async () => ({ ok: false, reason: 'busy', code: 'BUSY' }), release: async () => {} };
  const ctx = testContext({ L, lock: busy });
  const { code } = await cli(['boot'], { ctx });
  assert.equal(code, 4);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(fs.existsSync(L.stateFile), false);
});

test('crashed 3 (port busy) does not roll back and exits 0', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  const ctx = testContext({ L });
  const { code } = await cli(['crashed', '3'], { ctx });
  assert.equal(code, 0);
  assert.equal(readCurrent(L), '1.1.0');
});

test('crashed exits 75 (boot at once) when a confirmed version that keeps crashing got a fix staged; 0 before that', async () => {
  const { publicKey, privateKey } = keys();
  const gh = await fakeGithub();
  try {
    gh.publish(makeRelease({ version: '1.0.1', privateKey }));
    const L = makeInstall();
    withDb(L);
    writeState(L.stateFile, { pending: null, bad: [], last: null, notified: {}, installed: { version: '1.0.0', at: '2026-12-01T08:00:00.000Z' } });
    const ctx = testContext({ L, apiBase: gh.base, publicKey });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await cli(['crashed', '1'], { ctx })).code);
    assert.deepEqual(codes, [0, 0, UPDATE_APPLIED_EXIT]);
    assert.equal(readCurrent(L), '1.0.0', 'crashed never switches: boot does');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.0.1', '.staged-ok')), true);
  } finally { await gh.close(); }
});

test('recover with an older version switches to it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  const ctx = testContext({ L });
  const { code, out } = await cli(['recover'], { ctx });
  assert.equal(code, 0);
  assert.equal(readCurrent(L), '1.0.0');
  assert.match(out, /now runs 1\.0\.0 \(was 1\.1\.0\)/);
});

test('recover that undoes an unconfirmed update names the version now running, not the failed one', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.0.0' });
  withDb(L);
  const ctx = testContext({ L });
  const b = await runBoot(ctx);
  assert.deepEqual([b.action, b.to], ['switched', '1.1.0']);
  assert.deepEqual(markStarted({ L, running: '1.1.0' }), { ok: true });
  const { code, out } = await cli(['recover'], { ctx });
  assert.equal(code, 0);
  assert.equal(readCurrent(L), '1.0.0');
  assert.match(out, /now runs 1\.0\.0: the unfinished update to 1\.1\.0 was undone/);
  assert.doesNotMatch(out, /now runs 1\.1\.0/);
});

// ------------------------------------------------------------------ recover: what the screen says (review item 3)

function realDb(file) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec('CREATE TABLE IF NOT EXISTS t (a); INSERT INTO t VALUES (1);');
  db.close();
}

/** Switched 1.0.0 -> 1.1.0, started (startedAt) and never confirmed, with a real copy from before. */
function startedSwitch() {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  realDb(L.dbFile);
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const backup = 'before-1.1.0-20261221-0900.db';
  fs.copyFileSync(L.dbFile, path.join(L.backupsDir, backup));
  writeState(L.stateFile, {
    pending: { from: '1.0.0', to: '1.1.0', backup, at: '2026-12-21T09:00:00Z', startedAt: '2026-12-21T09:00:05Z' },
    bad: [], last: null, notified: {},
  });
  return L;
}
const NO_OLDER = /There is no older version on this PC/;

test('recover with the live database damaged: EasyMed.cmd\'s database message, nothing changed, exit 6 (probe 1)', async () => {
  const L = startedSwitch();
  for (const ext of ['-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
  fs.writeFileSync(L.dbFile, Buffer.alloc(8192, 0x41));
  const { code, out } = await cli(['recover'], { ctx: testContext({ L }) });
  assert.equal(code, DATA_MISSING_EXIT);
  assert.equal(out, `\n${NODATA_TEXT}\nNothing was changed.`);
  assert.equal(readState(L.stateFile).pending.to, '1.1.0', 'still pending');
  assert.equal(readCurrent(L), '1.1.0');
});

test('recover while another program has the database open: it must wait, nothing changed, exit 8 (probe 2)', async () => {
  const L = startedSwitch();
  const holder = new Database(L.dbFile);
  try {
    holder.prepare('SELECT * FROM t').all();
    const { code, out } = await cli(['recover'], { ctx: testContext({ L }) });
    assert.equal(code, RECOVER_NOT_DONE_EXIT);
    assert.equal(out, '\nThe unfinished update to 1.1.0 cannot be undone right now (another program has data\\easymed.db open). '
      + 'Nothing was changed. Close every EasyMed window and any program that has data\\easymed.db open, then run recover.cmd again.');
    assert.equal(readState(L.stateFile).pending.to, '1.1.0');
    assert.equal(readCurrent(L), '1.1.0');
  } finally { holder.close(); }
});

test('recover without free disk space for the rollback: it must wait, exit 8', async () => {
  const L = startedSwitch();
  const { code, out } = await cli(['recover'], { ctx: testContext({ L, freeBytes: () => 0 }) });
  assert.equal(code, RECOVER_NOT_DONE_EXIT);
  assert.match(out, /^\nThe unfinished update to 1\.1\.0 cannot be undone right now \(there is not enough free disk space\)\. Nothing was changed\. .* Free some disk space first\.$/);
  assert.equal(readCurrent(L), '1.1.0');
});

test('recover that undoes a started update whose copy is gone: says the copy could NOT be put back (docs re-review N5)', async () => {
  const L = startedSwitch();
  fs.rmSync(path.join(L.backupsDir, 'before-1.1.0-20261221-0900.db'));
  const messages = [];
  const { code, out } = await cli(['recover'], { ctx: testContext({ L, messages }) });
  assert.equal(code, 0);
  assert.equal(out, '\nEasyMed now runs 1.0.0: the unfinished update to 1.1.0 was undone. The copy of the database from before the update '
    + 'could NOT be put back: check the data before staff work (docs/RELEASING.md section 9).');
  assert.equal(readCurrent(L), '1.0.0');
  assert.ok(messages.some((m) => /could NOT be put back from the copy made before the update \(no_copy\)/.test(m)), messages.join('\n'));
  assert.deepEqual(NOT_PUT_BACK, ['no_copy', 'bad_backup', 'restore_gave_up']);
});

test('recover with update-state.json unreadable: says so, exit 8 (probe 4)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  realDb(L.dbFile);
  fs.mkdirSync(L.stateFile);   // a folder where the file should be
  const { code, out } = await cli(['recover'], { ctx: testContext({ L }) });
  assert.equal(code, RECOVER_NOT_DONE_EXIT);
  assert.equal(out, '\nupdate-state.json cannot be read, so nothing was changed. Call the developer.');
  assert.equal(readCurrent(L), '1.1.0');
});

test('recover with no older version: the only result that says so, exit 0', async () => {
  const L = makeInstall({ versions: ['1.0.0'], current: '1.0.0' });
  withDb(L);
  const { code, out } = await cli(['recover'], { ctx: testContext({ L }) });
  assert.equal(code, 0);
  assert.equal(out, '\nThere is no older version on this PC to go back to.');
});

test('recover while EasyMed runs, and after losing the lock midway: nothing changed, exit 4', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  const busy = { held: false, acquire: async () => ({ ok: false, reason: 'busy', code: 'BUSY' }), release: async () => {} };
  let r = await cli(['recover'], { ctx: testContext({ L, lock: busy }) });
  assert.deepEqual([r.code, r.out], [ALREADY_RUNNING_EXIT, '\nEasyMed (or its updater) is still running, so nothing was changed.']);
  const lost = { held: false, acquire: async () => ({ ok: true }), release: async () => {} };
  r = await cli(['recover'], { ctx: testContext({ L, lock: lost }) });
  assert.deepEqual([r.code, r.out], [ALREADY_RUNNING_EXIT, '\nThe updater lost its lock midway, so nothing was changed.']);
  assert.equal(readCurrent(L), '1.1.0');
});

test('recover that cannot take the lock: nothing changed, exit 8', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  const foreign = { held: false, acquire: async () => ({ ok: false, reason: 'error', code: 'FOREIGN' }), release: async () => {} };
  const { code, out } = await cli(['recover'], { ctx: testContext({ L, lock: foreign }) });
  assert.equal(code, RECOVER_NOT_DONE_EXIT);
  assert.equal(out, '\nrecover.cmd cannot take the updater\'s lock (FOREIGN), so nothing was changed. See data\\update.log.');
});

test('recover with the program link missing and no version that may be linked: the broken text, exit 7', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  fs.rmSync(L.current, { recursive: true, force: true });
  fs.rmSync(path.join(L.versionsDir, '1.1.0'), { recursive: true });
  fs.rmSync(path.join(L.versionsDir, '1.0.0'), { recursive: true });
  const { code, out } = await cli(['recover'], { ctx: testContext({ L }) });
  assert.equal(code, INSTALL_BROKEN_EXIT);
  assert.match(out, /^\nNo EasyMed version on this PC can be started safely\. Call the developer\.$/);
});

test('an unexpected error in recover: never "no older version", exit 8', async () => {
  const L = makeInstall({ versions: ['1.0.0'], current: '1.0.0' });
  withDb(L);
  const ctx = { ...testContext({ L }), log: () => { throw new Error('the log is gone'); } };
  const errs = [];
  const orig = console.error;
  console.error = (m) => errs.push(m);
  try {
    const { code, out } = await cli(['recover'], { ctx });
    assert.equal(code, RECOVER_NOT_DONE_EXIT);
    assert.equal(out, '\nrecover.cmd could not finish: unexpected error. See data\\update.log.');
  } finally { console.error = orig; }
  assert.ok(errs.some((m) => m.startsWith('[updater]')));
});

test('recoverReport: every action runRecover can return has its own true line; only nothing says "no older version"', () => {
  const cases = [
    [{ action: 'recovered', from: '1.1.0', to: '1.0.0', now: '1.0.0' }, 0, 'EasyMed now runs 1.0.0 (was 1.1.0).'],
    [{ action: 'rolled_back', from: '1.0.0', to: '1.1.0', now: '1.0.0' }, 0, 'EasyMed now runs 1.0.0: the unfinished update to 1.1.0 was undone.'],
    // the copy from before the update put back, or none needed (the new version never ran): just undone
    ...[{ restored: true }, { restored: false, reason: 'never_started' }, { restored: false, reason: 'never_linked' }].map((x) => [
      { action: 'rolled_back', from: '1.0.0', to: '1.1.0', now: '1.0.0', ...x }, 0, 'EasyMed now runs 1.0.0: the unfinished update to 1.1.0 was undone.']),
    // needed but NOT put back (flows.js keptDb: URGENT "could NOT be put back")
    ...['no_copy', 'bad_backup', 'restore_gave_up'].map((reason) => [
      { action: 'rolled_back', from: '1.0.0', to: '1.1.0', now: '1.0.0', restored: false, reason }, 0,
      'EasyMed now runs 1.0.0: the unfinished update to 1.1.0 was undone. The copy of the database from before the update could NOT '
        + 'be put back: check the data before staff work (docs/RELEASING.md section 9).']),
    [{ action: 'repaired', now: '1.0.0' }, 0, 'The program folder link was repaired: EasyMed runs 1.0.0.'],
    [{ action: 'nothing', now: '1.0.0' }, 0, 'There is no older version on this PC to go back to.'],
    [{ action: 'broken', fetch: '1.2.0' }, 7, 'The folder of EasyMed version 1.2.0 is missing or incomplete. Run setup again: it can fetch exactly version 1.2.0.'],
    [{ action: 'broken' }, 7, 'No EasyMed version on this PC can be started safely. Call the developer.'],
    [{ action: 'stop_data', reason: 'live_damaged', from: '1.0.0', to: '1.1.0' }, 6, `${NODATA_TEXT}\nNothing was changed.`],
    [{ action: 'already_running' }, 4, 'EasyMed (or its updater) is still running, so nothing was changed.'],
    [{ action: 'already_running', silent: true }, 4, 'EasyMed (or its updater) is still running, so nothing was changed.'],
    [{ action: 'lock_lost', from: '1.0.0', to: '1.1.0' }, 4, 'The updater lost its lock midway, so nothing was changed.'],
    [{ action: 'lock_failed', code: 'EACCES' }, 8, 'recover.cmd cannot take the updater\'s lock (EACCES), so nothing was changed. See data\\update.log.'],
    [{ action: 'state_unreadable' }, 8, 'update-state.json cannot be read, so nothing was changed. Call the developer.'],
    ...[['db_in_use', 'another program has data\\easymed.db open'], ['sqlite_unavailable', 'the SQLite module cannot be loaded'],
      ['restore_failed', 'the copy from before the update could not be put back'], ['state_write_failed', 'data\\update-state.json cannot be written']]
      .map(([reason, plain]) => [{ action: 'retry', reason, from: '1.0.0', to: '1.1.0' }, 8, `The unfinished update to 1.1.0 cannot be undone right now (${plain}). `
        + 'Nothing was changed. Close every EasyMed window and any program that has data\\easymed.db open, then run recover.cmd again.']),
    [{ action: 'retry', reason: 'no_space', from: '1.0.0', to: '1.1.0' }, 8, 'The unfinished update to 1.1.0 cannot be undone right now (there is not enough free disk space). '
      + 'Nothing was changed. Close every EasyMed window and any program that has data\\easymed.db open, then run recover.cmd again. Free some disk space first.'],
    [{ action: 'retry', reason: 'repoint_failed', from: '1.0.0', to: '1.1.0' }, 8, 'The unfinished update to 1.1.0 is not fully undone: the program link could not '
      + 'be moved back to 1.0.0. Close every EasyMed window, then run recover.cmd again: it finishes this step.'],
    [{ action: 'rollback_failed', reason: 'from_missing', from: '1.0.0', to: '1.1.0' }, 8,
      'The unfinished update to 1.1.0 cannot be undone (the version before it, 1.0.0, is no longer on this PC). Nothing was changed. Call the developer.'],
    [{ action: 'rollback_failed', reason: 'odd_new_reason', from: '1.0.0', to: '1.1.0' }, 8,
      'The unfinished update to 1.1.0 cannot be undone (odd_new_reason). Nothing was changed. Call the developer.'],
    [{ action: 'recover_failed', reason: 'state_write_failed', now: '1.1.0' }, 8, 'Going back failed (data\\update-state.json cannot be written); nothing was changed.'],
    [{ action: 'recover_failed', reason: 'repoint_failed', now: '1.1.0' }, 8, 'Going back failed (the program link cannot be moved); nothing was changed.'],
    [{ action: 'something_new' }, 8, 'recover.cmd could not finish: something_new. See data\\update.log.'],
    [null, 8, 'recover.cmd could not finish: no result. See data\\update.log.'],
  ];
  for (const [r, code, text] of cases) {
    assert.deepEqual(recoverReport(r), { text, code }, JSON.stringify(r));
    if (!r || r.action !== 'nothing') assert.doesNotMatch(text, NO_OLDER, JSON.stringify(r));
  }
});

test('recover.cmd: "Start EasyMed again" only after exit 0; CRLF; EasyMed.cmd shows the same database line', () => {
  const cmd = fs.readFileSync(path.join(REPO, 'install', 'recover.cmd'), 'latin1');
  assert.equal(cmd.replace(/\r\n/g, '').includes('\n'), false, 'CRLF only');
  for (const n of [DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT, RECOVER_NOT_DONE_EXIT]) assert.ok(cmd.includes(`if "%RC%"=="${n}" goto notdone\r\n`), String(n));
  assert.match(cmd, /recover\r\nset "RC=%ERRORLEVEL%"\r\n/);
  const notdone = cmd.slice(cmd.indexOf('\r\n:notdone\r\n'));
  assert.match(notdone, /^\r\n:notdone\r\necho\.\r\npause\r\nexit \/b %RC%\r\n/);
  assert.ok(cmd.indexOf('echo Start EasyMed again') < cmd.indexOf(':notdone'));
  // any other code but 0 (node.exe crashed, 9009 = node.exe missing) does not say "start again" either (security M4)
  const after8 = cmd.slice(cmd.indexOf('if "%RC%"=="8" goto notdone'));
  assert.ok(after8.indexOf('if not "%RC%"=="0" goto failed\r\n') < after8.indexOf('echo Start EasyMed again'));
  assert.match(cmd, /\r\n:failed\r\necho\.\r\necho recover\.cmd did not finish \(code %RC%\)\. See data\\update\.log\.\r\n:notdone\r\n/);
  const launcher = fs.readFileSync(path.join(REPO, 'install', 'EasyMed.cmd'), 'utf8');
  assert.ok(launcher.includes(`\r\necho ${NODATA_TEXT}\r\n`), 'EasyMed.cmd :nodata says the same');
});

test('run by a launcher in place of current\'s broken tool (EASYMED_TOOL_FAILED): said in update.log, to the owner once a day; anything but a code is ignored', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  withDb(L);
  const logs = [];
  const messages = [];
  const ctx = testContext({ L, logs, messages });
  for (let i = 0; i < 2; i += 1) assert.equal((await cli(['boot'], { ctx, env: { EASYMED_TOOL_FAILED: '1' } })).code, 0);
  assert.equal(logs.filter((l) => l === 'boot: run by the launcher in place of the update tool of EasyMed 1.1.0, which exited 1').length, 2, logs.join('\n'));
  assert.equal(messages.length, 1, messages.join('\n'));
  assert.match(messages[0], /^Chilla: the update tool of EasyMed 1\.1\.0 failed \(exit 1\), so the launcher used the one of another version for "boot"\. /);
  const before = logs.length;
  for (const env of [{}, { EASYMED_TOOL_FAILED: '' }, { EASYMED_TOOL_FAILED: '1 & calc' }, { EASYMED_TOOL_FAILED: '12345678901' }]) {
    await cli(['crashed', '3'], { ctx, env });
  }
  assert.equal(logs.slice(before).some((l) => l.includes('in place of')), false);
  assert.equal(messages.filter((m) => m.includes('update tool')).length, 1, messages.join('\n'));
  assert.equal(readCurrent(L), '1.1.0');
});

test('check is a person asking now: it skips the 10-minute gap and the download back-off, but never asks before GitHub\'s rate limit lifts (re-review M5)', async () => {
  const { publicKey, privateKey } = keys();
  const gh = await fakeGithub();
  try {
    gh.publish(makeRelease({ version: '1.0.1', privateKey }));
    const L = makeInstall();
    const now = new Date(2026, 11, 21, 12, 0);
    const ctx = testContext({ L, apiBase: gh.base, publicKey, now: () => now });
    const asked = () => gh.state.requests.filter((u) => u.includes('/releases/latest')).length;
    // GitHub's rate limit holds even for a person
    writeState(L.stateFile, { pending: null, bad: [], last: null, notified: {}, nextCheckAt: new Date(now.getTime() + 30 * 60000).toISOString() });
    let r = await cli(['check'], { ctx });
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).action, 'waiting');
    assert.equal(asked(), 0);
    // asked 1 minute ago, and the download of 1.0.1 failed: the server's own check would wait (throttled, then 2 h)
    writeState(L.stateFile, {
      pending: null, bad: [], last: null, notified: {}, lastCheckAt: new Date(now.getTime() - 60000).toISOString(),
      downloadVersion: '1.0.1', downloadFailures: 1, nextDownloadAt: new Date(now.getTime() + 2 * 3600000).toISOString(),
    });
    r = await cli(['check'], { ctx });
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.out), { action: 'staged', version: '1.0.1' });
    assert.equal(asked(), 1);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.0.1', '.staged-ok')), true);
    assert.equal(readState(L.stateFile).downloadFailures, undefined, 'success ends the back-off');
  } finally { await gh.close(); }
});

test('status prints current and versions', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'], current: '1.1.0' });
  const { code, out } = await cli(['status'], { ctx: testContext({ L }) });
  assert.equal(code, 0);
  const j = JSON.parse(out);
  assert.equal(j.current, '1.1.0');
  assert.deepEqual([...j.versions].sort(), ['1.0.0', '1.1.0']);
});

test('bad usage exits 2', async () => {
  const L = makeInstall();
  const { code, out } = await cli(['nope'], { ctx: testContext({ L }) });
  assert.equal(code, 2);
  assert.match(out, /usage:/);
});

test('without EASYMED_ROOT: says so and exits 0', async () => {
  const { code, out } = await cli(['boot'], { env: {} });
  assert.equal(code, 0);
  assert.match(out, /not an installed EasyMed folder/);
});

test('an unexpected throw is logged and exits 0', async () => {
  const L = makeInstall();
  const ctx = testContext({ L, lock: { held: false, acquire: () => { throw new Error('boom'); }, release: async () => {} } });
  const errs = [];
  const orig = console.error;
  console.error = (m) => errs.push(m);
  try {
    const { code } = await cli(['status'], { ctx: { ...ctx, L: null } });
    assert.equal(code, 0);
  } finally { console.error = orig; }
  assert.ok(errs.some((m) => m.startsWith('[updater]')));
});
