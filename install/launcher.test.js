// EasyMed.cmd and recover.cmd, run for real by cmd.exe in a scratch install folder. Setup
// installs them once and no update replaces them, so these runs pin what every later release
// meets at the clinic: above all the fallback (:other) when the update tool of `current`
// cannot be loaded (review finding I1, runs D and E).
//
// Safe by construction: the version folders hold the real update-cli.js and server\updater\
// with the lock port moved to a free test port and GitHub pointed at a dead local port (or, for
// the crash-loop run, at a fake GitHub on 127.0.0.1 with a throwaway release key), and a
// stub server\index.js that binds nothing (it notes that it ran, then exits with a fixed code).
// No data\update.json, so nothing is sent. timeout.exe and pause return at once (no console
// input), so the launcher's 10 s waits take no time here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { tmpDir, freeTestPort, fakeGithub, makeRelease, keys } from '../server/updater/testkit.js';
import { layout } from '../server/updater/paths.js';
import { readCurrent } from '../server/updater/junction.js';
import { readState, writeState } from '../server/updater/state.js';
import { readMemo } from '../server/updater/memo.js';
import { isUsableVersionDir } from '../server/updater/apply.js';
import { UPDATE_LOCK_PORT } from '../server/updater/lock.js';
import { GITHUB_API } from '../server/updater/config.js';
import {
  ALREADY_RUNNING_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT, RECOVER_NOT_DONE_EXIT, UPDATE_APPLIED_EXIT,
} from '../server/updater/exit-codes.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UPDATER = path.join(REPO, 'server', 'updater');
// better-sqlite3 for the tools in the scratch folder (CommonJS require honours NODE_PATH)
const NODE_MODULES = path.resolve(path.dirname(createRequire(import.meta.url).resolve('better-sqlite3')), '..', '..');
const onWindows = process.platform === 'win32';
const skip = !onWindows && 'the launchers are Windows batch files';
const MARK = 'a'.repeat(64) + '\n';
const DEAD_GITHUB = 'https://127.0.0.1:1';

// One copy of this node.exe per test file (a hard link to Program Files is not allowed), hard-linked into each install.
let nodeCopy = null;
function linkNode(dest) {
  if (!nodeCopy) {
    nodeCopy = path.join(tmpDir('chilla-node-'), 'node.exe');
    fs.copyFileSync(process.execPath, nodeCopy);
  }
  try { fs.linkSync(nodeCopy, dest); } catch { fs.copyFileSync(nodeCopy, dest); }
}

/**
 * A scratch install: EasyMed.cmd, recover.cmd, runtime\node.exe (this node.exe), data\easymed.db, and versions\<v> for each entry of `versions`:
 *   { tool: 'real' | 'broken' | 'dead', server: <exit code> | 'broken' }
 * real: update-cli.js and server\updater\ of this repo (lock port and GitHub moved);
 * broken: the same without updater\memo.js (run D: node.exe exits 1, ERR_MODULE_NOT_FOUND);
 * dead: an update-cli.js whose import fails; server 'broken' imports updater\flows.js (as the
 * real server does) and fails the same way. launch.log in the root lists every server start.
 * github: { base, publicKeyPem } puts the real tools on that fake GitHub (loopback http) with that release key.
 */
async function scratch({ versions, current, state = null, github = null }) {
  const L = layout(tmpDir('chilla launch (1) '));   // setup allows spaces and ( ) in the install folder
  const lockPort = await freeTestPort();
  const log = path.join(L.root, 'launch.log');
  for (const f of ['EasyMed.cmd', 'recover.cmd']) fs.copyFileSync(path.join(REPO, 'install', f), path.join(L.root, f));
  fs.mkdirSync(path.join(L.root, 'runtime'));
  linkNode(path.join(L.root, 'runtime', 'node.exe'));
  for (const [v, o] of Object.entries(versions)) {
    const dir = path.join(L.versionsDir, v);
    fs.mkdirSync(path.join(dir, 'server', 'updater'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'easymed-chilla', version: v, type: 'module' }) + '\n');
    fs.writeFileSync(path.join(dir, '.staged-ok'), MARK);
    if (o.tool === 'dead') {
      fs.writeFileSync(path.join(dir, 'server', 'update-cli.js'), "import './updater/no-such-file.js';\n");
    } else {
      copyTool(dir, lockPort, github);
      if (o.tool === 'broken') fs.rmSync(path.join(dir, 'server', 'updater', 'memo.js'));
    }
    fs.writeFileSync(path.join(dir, 'server', 'index.js'), "import fs from 'node:fs';\n"
      + `fs.appendFileSync(${JSON.stringify(log)}, 'server ${v}\\n');\n`
      + (o.server === 'broken' ? "await import('./updater/flows.js');\n" : `process.exit(${Number(o.server)});\n`));
  }
  fs.mkdirSync(L.dataDir, { recursive: true });
  const db = new Database(L.dbFile);
  db.exec('CREATE TABLE visits (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO visits (note) VALUES (\'scratch\');');
  db.close();
  if (state) writeState(L.stateFile, { pending: null, bad: [], last: null, notified: {}, ...state });
  fs.symlinkSync(path.join(L.versionsDir, current), L.current, 'junction');
  return { L, log, lockPort };
}

/**
 * The repo's update tool into dir\server, with the lock port and GitHub moved off the clinic's.
 * github { base, publicKeyPem }: GitHub is that fake on 127.0.0.1 (plain http, which only a test may
 * allow), and releases are verified with that throwaway public key instead of the release key.
 */
function copyTool(dir, lockPort, github = null) {
  fs.copyFileSync(path.join(REPO, 'server', 'update-cli.js'), path.join(dir, 'server', 'update-cli.js'));
  for (const f of fs.readdirSync(UPDATER)) {
    if (f.endsWith('.test.js') || f === 'testkit.js') continue;
    let text = fs.readFileSync(path.join(UPDATER, f), 'utf8');
    if (f === 'lock.js') text = moved(text, `UPDATE_LOCK_PORT = ${UPDATE_LOCK_PORT};`, `UPDATE_LOCK_PORT = ${lockPort};`);
    if (f === 'config.js') text = moved(text, `GITHUB_API = '${GITHUB_API}';`, `GITHUB_API = '${github ? github.base : DEAD_GITHUB}';`);
    if (github && f === 'context.js') text = moved(text, '    allowHttp: false,\n', '    allowHttp: true,\n');
    if (github && f === 'release-public-key.pem') text = github.publicKeyPem;
    fs.writeFileSync(path.join(dir, 'server', 'updater', f), text);
  }
}
function moved(text, from, to) {
  assert.equal(text.split(from).length, 2, `exactly one "${from}"`);
  return text.replace(from, to);
}

/** Run a launcher of the scratch install: { code, out, err, servers, log (update.log) }. */
function launch({ L, log }, file) {
  const env = { ...process.env, NODE_PATH: NODE_MODULES };
  for (const k of Object.keys(env)) if (/^(EASYMED_|NODE_TEST|NODE_OPTIONS$|PORT$|SITE_PORT$|LIS_)/i.test(k)) delete env[k];
  const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${path.join(L.root, file)}""`], {
    cwd: L.root, env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000,
  });
  assert.equal(r.error, undefined, String(r.error));
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  return { code: r.status, out: r.stdout, err: r.stderr, servers: read(log).split('\n').filter(Boolean), log: read(L.logFile) };
}

/** launch() without blocking this process: for a run whose fake GitHub lives in this process. */
function launchAsync({ L, log }, file) {
  const env = { ...process.env, NODE_PATH: NODE_MODULES };
  for (const k of Object.keys(env)) if (/^(EASYMED_|NODE_TEST|NODE_OPTIONS$|PORT$|SITE_PORT$|LIS_)/i.test(k)) delete env[k];
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${path.join(L.root, file)}""`], {
      cwd: L.root, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 240000);   // our own child, by its handle
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
      resolve({ code, out, err, servers: read(log).split('\n').filter(Boolean), log: read(L.logFile) });
    });
  });
}

const count = (text, s) => text.split(s).length - 1;
const TRYING = (v) => `The update tool of this version failed (code 1). Trying the one of version ${v} instead...`;
const NOTOOL_EN = 'The EasyMed update tool fails in every installed version (code 1), so EasyMed is stopped.';
const NOTOOL_RU = 'Программа обновления EasyMed не запускается ни в одной установленной версии';
const CONFIRMED = { last: { ok: true, from: '1.0.0', to: '1.0.1', at: '2026-12-20T08:00:00.000Z' }, installed: { version: '1.0.0', at: '2026-12-01T08:00:00.000Z' } };

test('run D: 1.0.3 is staged without updater\\memo.js - the tool of 1.0.1 (where the switch came from) rolls it back each time; after 3 tries it is bad and 1.0.1 runs', { skip, timeout: 300000 }, async () => {
  // 1.0.4 is staged, newer and bad: newest first would take its tool; the switch's `from` comes first
  const s = await scratch({
    versions: {
      '1.0.0': { tool: 'real', server: ALREADY_RUNNING_EXIT }, '1.0.1': { tool: 'real', server: ALREADY_RUNNING_EXIT },
      '1.0.3': { tool: 'broken', server: 'broken' }, '1.0.4': { tool: 'real', server: ALREADY_RUNNING_EXIT },
    },
    current: '1.0.1',
    state: { ...CONFIRMED, bad: ['1.0.4'] },
  });
  const r = launch(s, 'EasyMed.cmd');
  const all = r.out + r.err;
  assert.equal(r.code, ALREADY_RUNNING_EXIT, all);   // the end: 1.0.1's stub says "already running"
  assert.deepEqual(r.servers, ['server 1.0.3', 'server 1.0.3', 'server 1.0.3', 'server 1.0.1'], all);
  assert.equal(readCurrent(s.L), '1.0.1');
  const st = readState(s.L.stateFile);
  assert.equal(st.pending, null);
  assert.deepEqual([...st.bad].sort(), ['1.0.3', '1.0.4']);
  assert.match(st.last.reason, /could not start \(3 tries\)/);
  assert.equal(count(r.out, TRYING('1.0.1')), 3, r.out);
  assert.equal(count(r.out, 'The update tool of version 1.0.1 did it (code 0).'), 3, r.out);
  assert.equal(count(r.out, 'EasyMed stopped (code 1). Starting again in 10 seconds...'), 3, r.out);
  assert.doesNotMatch(r.out, /version 1\.0\.[04] instead/);
  assert.doesNotMatch(all, /every installed version/);
  // update.log says why another tool ran, and the rollbacks it made
  assert.equal(count(r.log, 'crashed: run by the launcher in place of the update tool of EasyMed 1.0.3, which exited 1'), 3, r.log);
  assert.equal(count(r.log, 'never reached markStarted'), 3, r.log);
  assert.match(r.log, /try 3 of 3, 1\.0\.3 marked bad/);
});

test('the normal path is unchanged: the tool of current works, so no other tool runs and nothing new is printed', { skip, timeout: 120000 }, async () => {
  const s = await scratch({ versions: { '1.0.0': { tool: 'real', server: 4 }, '1.0.1': { tool: 'real', server: 4 } }, current: '1.0.1', state: CONFIRMED });
  const r = launch(s, 'EasyMed.cmd');
  assert.equal(r.code, ALREADY_RUNNING_EXIT, r.out + r.err);
  assert.deepEqual(r.servers, ['server 1.0.1']);
  assert.doesNotMatch(r.out, /update tool/);
  assert.doesNotMatch(r.log, /in place of/);
  assert.match(r.out, /EasyMed is already running\. Close this window\./);
});

test('a confirmed version that keeps crashing: its 3rd crash looks on a fake GitHub, stages the fix, and the launcher boots into it at once', { skip, timeout: 300000 }, async () => {
  const { publicKey, privateKey } = keys();
  const gh = await fakeGithub();
  try {
    const s = await scratch({
      versions: { '1.0.0': { tool: 'real', server: 1 } },   // confirmed, and it dies at every start
      current: '1.0.0',
      state: { installed: { version: '1.0.0', at: '2026-12-01T08:00:00.000Z' } },
      github: { base: gh.base, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }) },
    });
    // the fix: a signed 1.0.1 whose server notes that it ran, then exits 4 (the launcher stops there)
    gh.publish(makeRelease({
      version: '1.0.1', privateKey, indexJs: `require('fs').appendFileSync(${JSON.stringify(s.log)}, 'server 1.0.1\\n'); process.exit(4);\n`,
    }));
    const r = await launchAsync(s, 'EasyMed.cmd');
    const all = r.out + r.err;
    assert.equal(r.code, ALREADY_RUNNING_EXIT, all);
    assert.deepEqual(r.servers, ['server 1.0.0', 'server 1.0.0', 'server 1.0.0', 'server 1.0.1'], all);
    // two ordinary restarts with their 10 s wait; the third goes straight to boot
    assert.equal(count(r.out, 'EasyMed stopped (code 1). Starting again in 10 seconds...'), 2, r.out);
    assert.equal(count(r.out, 'EasyMed stopped (code 1) and keeps stopping. A newer version was downloaded and checked: switching to it now...'), 1, r.out);
    assert.doesNotMatch(r.out, /update tool of this version failed/, '75 is one of the tool\'s own codes');
    // GitHub asked once, on the 3rd crash; boot switched with a database copy, and 1.0.1 runs unconfirmed
    assert.equal(gh.state.requests.filter((u) => u.endsWith('/releases/latest')).length, 1, gh.state.requests.join('\n'));
    assert.equal(gh.state.requests.filter((u) => u.endsWith('.tar.gz')).length, 1);
    assert.equal(readCurrent(s.L), '1.0.1');
    assert.ok(isUsableVersionDir(path.join(s.L.versionsDir, '1.0.1'), '1.0.1'));
    const st = readState(s.L.stateFile);
    assert.deepEqual([st.pending.from, st.pending.to], ['1.0.0', '1.0.1']);
    assert.ok(fs.existsSync(path.join(s.L.backupsDir, st.pending.backup)), 'the copy from before the switch');
    assert.equal(readMemo(s.L.memoFile).crashFix.version, '1.0.0');
    assert.match(r.log, /crashed: 1\.0\.0 keeps crashing - looking for a fixed release on GitHub \(at most 600 s\)/);
    assert.match(r.log, /release 1\.0\.1: signature verified with the release key/);
    assert.match(r.log, /crashed: found 1\.0\.1 and staged it - starting it now/);
    assert.equal(count(r.log, 'looking for a fixed release'), 1, r.log);
    assert.deepEqual(fs.existsSync(s.L.tmpDir) ? fs.readdirSync(s.L.tmpDir) : [], [], 'no stage folder left');
  } finally { await gh.close(); }
});

test('a confirmed version whose own update tool broke later: the older tool\'s boot sees the confirmed state and lets it run', { skip, timeout: 120000 }, async () => {
  const s = await scratch({
    versions: { '1.0.1': { tool: 'real', server: 4 }, '1.0.3': { tool: 'broken', server: 4 } },
    current: '1.0.3',
    state: { last: { ok: true, from: '1.0.1', to: '1.0.3', at: '2026-12-21T08:00:00.000Z' }, installed: { version: '1.0.1', at: '2026-12-01T08:00:00.000Z' } },
  });
  const before = fs.readFileSync(s.L.stateFile, 'utf8');
  const r = launch(s, 'EasyMed.cmd');
  assert.equal(r.code, ALREADY_RUNNING_EXIT, r.out + r.err);
  assert.deepEqual(r.servers, ['server 1.0.3']);
  assert.equal(readCurrent(s.L), '1.0.3');
  assert.equal(fs.readFileSync(s.L.stateFile, 'utf8'), before, 'the state is not touched');
  assert.equal(count(r.out, TRYING('1.0.1')), 1, r.out);
  assert.match(r.log, /boot: run by the launcher in place of the update tool of EasyMed 1\.0\.3, which exited 1/);
  assert.match(r.log, /boot: starting 1\.0\.3; nothing newer is staged/);
});

test('no installed version\'s tool can run: tried each time, then after the 3rd stop in a row a clear message and a key, no loop', { skip, timeout: 120000 }, async () => {
  const s = await scratch({ versions: { '1.0.1': { tool: 'dead', server: 4 }, '1.0.3': { tool: 'dead', server: 1 } }, current: '1.0.3' });
  const r = launch(s, 'EasyMed.cmd');
  assert.equal(r.code, INSTALL_BROKEN_EXIT, r.out + r.err);
  // boot cannot run either: the server starts as before (it has its own start checks)
  assert.deepEqual(r.servers, ['server 1.0.3', 'server 1.0.3', 'server 1.0.3']);
  assert.equal(count(r.out, TRYING('1.0.1')), 6, r.out);   // boot and crashed, 3 times
  assert.equal(count(r.out, 'No other installed version\'s update tool could run either.'), 6, r.out);
  assert.equal(count(r.out, 'Starting again in 10 seconds'), 2, r.out);
  assert.ok(r.out.includes(NOTOOL_RU) && r.out.includes(NOTOOL_EN), r.out);
  assert.match(r.out, /Press any key/);
  assert.equal(readCurrent(s.L), '1.0.3');
});

test('the only version, and its tool cannot run: no other to try, the same bounded stop', { skip, timeout: 120000 }, async () => {
  const s = await scratch({ versions: { '1.0.3': { tool: 'dead', server: 1 } }, current: '1.0.3' });
  const r = launch(s, 'EasyMed.cmd');
  assert.equal(r.code, INSTALL_BROKEN_EXIT, r.out + r.err);
  assert.deepEqual(r.servers, ['server 1.0.3', 'server 1.0.3', 'server 1.0.3']);
  assert.doesNotMatch(r.out, /Trying the one of|could run either/);
  assert.ok(r.out.includes(NOTOOL_EN), r.out);
});

test('run E: recover.cmd while 1.0.3\'s tool cannot be loaded - the tool of 1.0.1 undoes the switch and marks 1.0.3 bad', { skip, timeout: 120000 }, async () => {
  const s = await scratch({
    versions: { '1.0.1': { tool: 'real', server: 4 }, '1.0.3': { tool: 'broken', server: 'broken' } },
    current: '1.0.3',
    state: { ...CONFIRMED, pending: { from: '1.0.1', to: '1.0.3', backup: null, at: '2026-12-23T07:31:00.000Z' } },
  });
  const r = launch(s, 'recover.cmd');
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(readCurrent(s.L), '1.0.1');
  const st = readState(s.L.stateFile);
  assert.equal(st.pending, null);
  assert.deepEqual(st.bad, ['1.0.3']);
  assert.ok(r.out.includes(TRYING('1.0.1')), r.out);
  assert.match(r.out, /EasyMed now runs 1\.0\.1: the unfinished update to 1\.0\.3 was undone\./);
  assert.match(r.out, /Start EasyMed again: double-click EasyMed\.cmd, or restart the PC\./);
  assert.match(r.log, /recover: run by the launcher in place of the update tool of EasyMed 1\.0\.3, which exited 1/);
  assert.deepEqual(r.servers, [], 'recover.cmd starts no server');
});

test('recover.cmd when no version\'s tool can run: "did not finish", never "Start EasyMed again"', { skip, timeout: 120000 }, async () => {
  const s = await scratch({ versions: { '1.0.1': { tool: 'dead', server: 4 }, '1.0.3': { tool: 'dead', server: 4 } }, current: '1.0.3' });
  const r = launch(s, 'recover.cmd');
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.out.includes(TRYING('1.0.1')), r.out);
  assert.match(r.out, /No other installed version's update tool could run either\.\r\n\r\nrecover\.cmd did not finish \(code 1\)\. See data\\update\.log\./);
  assert.doesNotMatch(r.out, /Start EasyMed again/);
});

// ------------------------------------------------------------------ the pieces, without cmd.exe

const launcherText = (f) => fs.readFileSync(path.join(REPO, 'install', f), 'utf8');

/** :other's node.exe -e program, as cmd.exe builds it from the `set "PICK=..."` lines. */
function pickProgram(text) {
  let pick = '';
  for (const line of text.split('\r\n')) {
    const m = line.match(/^set "PICK=(%PICK%)?(.*)"$/);
    if (m && (m[1] || m[2])) pick = (m[1] ? pick : '') + m[2];   // not the `set "PICK="` that clears it
  }
  return pick;
}

test('EasyMed.cmd and recover.cmd: CRLF, the same version list, and :other accepts exactly the update tool\'s own codes', () => {
  const cmd = launcherText('EasyMed.cmd');
  const rec = launcherText('recover.cmd');
  for (const t of [cmd, rec]) assert.equal(t.replace(/\r\n/g, '').includes('\n'), false, 'CRLF only');
  assert.ok(pickProgram(cmd).length > 200);
  assert.equal(pickProgram(rec), pickProgram(cmd));
  const codes = (t) => [...t.matchAll(/for %%C in \(([\d ]+)\) do if "%RC%"=="%%C"/g)].map((m) => m[1]);
  assert.deepEqual(codes(cmd), Array(2).fill(['0', ALREADY_RUNNING_EXIT, INSTALL_BROKEN_EXIT, DATA_MISSING_EXIT, UPDATE_APPLIED_EXIT].map(Number).sort().join(' ')));
  assert.deepEqual(codes(rec), Array(2).fill(['0', ALREADY_RUNNING_EXIT, DATA_MISSING_EXIT, INSTALL_BROKEN_EXIT, RECOVER_NOT_DONE_EXIT].map(Number).sort().join(' ')));
  // the tool of current first, then :other, at every place a tool runs
  assert.equal(count(cmd, '"%NODE%" --use-system-ca "%CLI%" boot\r\nset "RC=%ERRORLEVEL%"\r\ncall :other boot\r\n'), 1);
  assert.equal(count(cmd, '"%NODE%" --use-system-ca "%CLI%" crashed %CODE%\r\nset "RC=%ERRORLEVEL%"\r\ncall :other crashed %CODE% || set /a NOTOOL+=1\r\n'), 1);
  assert.equal(count(rec, ' recover\r\nset "RC=%ERRORLEVEL%"\r\ncall :other recover\r\n'), 1);
  assert.match(cmd, /if %NOTOOL% GEQ 3 goto notool\r\necho\.\r\necho EasyMed stopped \(code %CODE%\)\. Starting again in 10 seconds\.\.\.\r\n/);
  // crashed 75 (a fix was staged): straight to boot, before the NOTOOL count and the 10 s wait
  assert.equal(count(cmd, 'if "%RC%"=="7" goto broken\r\nif "%RC%"=="75" goto fixed\r\nif %NOTOOL% GEQ 3 goto notool\r\n'), 1);
  assert.match(cmd, /\r\n:fixed\r\necho\.\r\necho EasyMed stopped \(code %CODE%\) and keeps stopping\. [^\r\n]*\r\ngoto boot\r\n/);
  // both set the console to UTF-8 at once (the Russian lines; pause's prompt on a Russian Windows)
  for (const t of [cmd, rec]) assert.equal(count(t, '\r\nsetlocal\r\nchcp 65001 >nul\r\n'), 1);
});

/** Run :other's version list in a folder laid out like an install: the lines it prints. */
function pick(root, cli) {
  const r = spawnSync(process.execPath, ['-e', pickProgram(launcherText('EasyMed.cmd')), cli], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

test(':other\'s version list: the pending switch\'s `from` first, then newest first; never the failed one, a folder without .staged-ok or update-cli.js, or a name that is not X.Y.Z', { skip: !onWindows && 'junctions' }, () => {
  const L = layout(tmpDir('chilla pick (1) '));
  const add = (v, { mark = true, cli = true } = {}) => {
    const dir = path.join(L.versionsDir, v, 'server');
    fs.mkdirSync(dir, { recursive: true });
    if (cli) fs.writeFileSync(path.join(dir, 'update-cli.js'), '');
    if (mark) fs.writeFileSync(path.join(L.versionsDir, v, '.staged-ok'), MARK);
  };
  for (const v of ['1.0.1', '1.0.3', '1.0.10', '1.0.2', '0.9.0']) add(v);
  add('1.1.0', { mark: false });
  add('1.2.0', { cli: false });
  add('1.0.9 & calc');
  add('latest');
  fs.mkdirSync(L.dataDir);
  fs.symlinkSync(path.join(L.versionsDir, '1.0.3'), L.current, 'junction');
  const cli = 'current\\server\\update-cli.js';
  // no state: newest first, without current's own folder
  assert.deepEqual(pick(L.root, cli), ['1.0.10', '1.0.2', '1.0.1', '0.9.0']);
  writeState(L.stateFile, { pending: { from: '1.0.1', to: '1.0.3', backup: null, at: '2026-12-23T07:31:00Z' }, bad: [], last: null, notified: {} });
  assert.deepEqual(pick(L.root, cli), ['1.0.1', '1.0.10', '1.0.2', '0.9.0']);
  // a tool picked by :findcli (current missing) is left out by its own folder
  assert.deepEqual(pick(L.root, 'versions\\1.0.10\\server\\update-cli.js'), ['1.0.1', '1.0.3', '1.0.2', '0.9.0']);
  // a damaged state file: newest first, still
  fs.writeFileSync(L.stateFile, '{ "pending": ');
  assert.deepEqual(pick(L.root, cli), ['1.0.10', '1.0.2', '1.0.1', '0.9.0']);
  // a pending `from` that is not there (or not usable) changes nothing
  writeState(L.stateFile, { pending: { from: '1.1.0', to: '1.0.3', backup: null, at: '2026-12-23T07:31:00Z' }, bad: [], last: null, notified: {} });
  assert.deepEqual(pick(L.root, cli), ['1.0.10', '1.0.2', '1.0.1', '0.9.0']);
  fs.unlinkSync(L.current);
});
