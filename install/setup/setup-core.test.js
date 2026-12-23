// UPDATER_V1 — setup-core.mjs, run whole in temp folders with fakes: fakeGithub for the
// releases, a synthetic old EasyMed (random bytes behind a SQLite header, no clinic data),
// a fetch that refuses every outside address, and Windows runners that only record what
// they were asked (no firewall, no icacls, no Restart Manager, no Startup folder outside the
// temp folder, no environment change, no process is killed or started). Other Chilla
// installs (knownRoots) are temp folders too, never C:\EasyMed-Chilla.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import * as paths from '../../server/updater/paths.js';
import * as github from '../../server/updater/github.js';
import * as apply from '../../server/updater/apply.js';
import * as junction from '../../server/updater/junction.js';
import * as state from '../../server/updater/state.js';
import * as config from '../../server/updater/config.js';
import * as notifyMod from '../../server/updater/notify.js';
import * as logMod from '../../server/updater/log.js';
import * as tar from '../../server/updater/tar.js';
import * as versions from '../../server/updater/versions.js';
import * as relinkMod from '../../server/updater/relink.js';
import { makePayload, signManifest } from '../../server/updater/manifest.js';
import { fakeGithub, keys, tmpDir, writeVersionTree } from '../../server/updater/testkit.js';
import { runSetup, STAGING, STARTER, SETUP_LOG, UPDATER_API } from './setup-core.mjs';
import { starterCmd, ROOT_MARK, describeProcess } from './setup-lib.mjs';

const UPDATER = { ...paths, ...github, ...apply, ...junction, ...state, ...config, ...notifyMod, ...logMod, ...tar, ...versions, ...relinkMod };
const { publicKey, privateKey } = keys();
const TOKEN = '123456789:' + 'A'.repeat(35);
const CHAT = '987654321';
const ENV = { USERNAME: 'clinic', USERDOMAIN: 'PC1' };
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SQLITE_HEAD = Buffer.from('SQLite format 3\0', 'latin1');

/** A release like CI makes it, with the launcher files the real bundle carries (and `extra` files). */
function kitRelease({ version, minFrom = '1.0.0', launcher = 'rem launcher', extra = {} }) {
  const src = tmpDir('chilla-kitsrc-');
  writeVersionTree(src, version);
  const files = { 'install/EasyMed.cmd': `@echo off\r\n${launcher} ${version}\r\n`, 'install/recover.cmd': `@echo off\r\nrem recover ${version}\r\n`, ...extra };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), text);
  }
  const out = tmpDir('chilla-kitrel-');
  const list = path.join(out, 'list.txt');
  fs.writeFileSync(list, ['server/index.js', 'package.json', ...Object.keys(files)].join('\n') + '\n');
  const names = github.assetNames(version);
  const tarPath = path.join(out, names.tar);
  tar.packFiles({ cwd: src, listFile: list, outFile: tarPath });
  const bytes = fs.readFileSync(tarPath);
  const payload = makePayload({
    version, minFrom, size: bytes.length, createdAt: '2026-12-21T00:00:00Z',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const manifestPath = path.join(out, names.manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(signManifest(payload, privateKey)));
  return { tarPath, manifestPath, payload };
}

/** An old (pre-updater) EasyMed folder: server\index.js and a data\ with synthetic files only. */
function fakeOldEasyMed(parent, name = 'easymed.uz') {
  const root = path.join(parent, name);
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(root, 'server'), { recursive: true });
  fs.writeFileSync(path.join(root, 'server', 'index.js'), '// old\n');
  fs.writeFileSync(path.join(root, 'start-easymed.bat'), 'node server\\index.js\r\n');
  fs.mkdirSync(path.join(data, 'storage', 'website'), { recursive: true });
  fs.writeFileSync(path.join(data, 'easymed.db'), Buffer.concat([SQLITE_HEAD, randomBytes(8192)]));
  fs.writeFileSync(path.join(data, 'easymed.db-wal'), randomBytes(2048));
  fs.writeFileSync(path.join(data, 'easymed.db-shm'), randomBytes(32768));
  fs.writeFileSync(path.join(data, '.telegram-key'), randomBytes(32));
  fs.writeFileSync(path.join(data, 'storage', 'website', 'logo.png'), randomBytes(500));
  return { root, data };
}

/** Every file under dir: name, size, mtime, sha256 - to show a folder was not changed. */
function treeDigest(dir) {
  const out = [];
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, d.name);
      const p = path.join(dir, r);
      if (d.isSymbolicLink()) { out.push(`${r} -> ${fs.readlinkSync(p)}`); continue; }
      if (d.isDirectory()) { out.push(`${r}/`); walk(r); continue; }
      const st = fs.statSync(p);
      out.push(`${r}:${st.size}:${st.mtimeMs}:${sha(p)}`);
    }
  };
  walk('');
  return out.sort();
}

/** fetch for setup: the local fakeGithub passes, api.telegram.org is answered here, nothing else goes out. */
function router(gh, sent) {
  return async (url, opts = {}) => {
    const u = String(url);
    if (gh && u.startsWith(gh.base)) return fetch(u, opts);
    if (u.startsWith('https://api.telegram.org')) {
      if (u.includes('/sendMessage')) sent.push({ url: u, text: JSON.parse(opts.body).text });
      return new Response('{"ok":true}', { status: 200 });
    }
    throw new Error('test: no outside network (' + u + ')');
  };
}

/** Answers by question text, each used once. yes() takes true/false. An unexpected question throws. */
function scriptedUi(script) {
  const left = [...script];
  const said = [];
  const asked = [];
  const required = [];
  const defaults = [];
  const answer = (q) => {
    asked.push(q);
    const i = left.findIndex(([re]) => re.test(q));
    if (i < 0) throw new Error('unexpected question: ' + q);
    return left.splice(i, 1)[0][1];
  };
  return {
    left, said, asked, required, defaults,
    text: () => said.join('\n'),
    say: (t) => { said.push(String(t)); },
    step: (n, t) => { said.push(`=== ${n}. ${t}`); },
    ask: async (q) => answer(q),
    yes: async (q, opts = {}) => { if (opts.required) required.push(q); if (opts.def === true) defaults.push(q); return answer(q) === true; },
  };
}

/** netsh advfirewall firewall show rule name=EasyMed-Chilla verbose, for one rule. */
const SHOW_RULE = (program) => [
  '', 'Rule Name:                            EasyMed-Chilla', '----------------------------------------------------------------------',
  'Enabled:                              Yes', 'Direction:                            In', 'Protocol:                             TCP',
  'LocalPort:                            9000,8001,2575', `Program:                              ${program}`,
  'Action:                               Allow', '',
].join('\r\n');

// holdsDb: the fake Restart Manager reports it as having the chosen (old) easymed.db open
const oldProc = (pid, over = {}) => ({ pid, name: 'node.exe', exe: NODE, cmd: 'node  server\\index.js', started: '2026-12-22T07:30:00.000Z', holdsDb: true, ...over });
const chillaProc = (pid, root) => {
  const exe = path.join(root, 'runtime', 'node.exe');
  return { pid, name: 'node.exe', exe, cmd: `"${exe}" --use-system-ca "current\\server\\index.js"`, holdsOurDb: true };
};

/** Windows, recorded: who listens on 9000 (w.listener), the processes (w.procs), the firewall rules (w.rules), ... */
function fakeSys(w, { stubborn = false, healthy = true, aclOk = true, users = ['PC1\\clinic'], onKill, onStart, afterKill } = {}) {
  return {
    netstat: () => (w.listener ? `  TCP    0.0.0.0:9000           0.0.0.0:0              LISTENING       ${w.listener}\r\n` : ''),
    processes: () => (w.procsFail ? null : Object.values(w.procs)),
    // Restart Manager: by default every old EasyMed process (holdsDb) has the asked database open
    // (holdsOurDb: this install's own data\easymed.db instead)
    dbHolders: (file) => {
      w.holderCalls.push(file);
      if (w.dbHolders) return w.dbHolders(file);
      const ours = path.resolve(file).toLowerCase() === path.resolve(w.L.dbFile).toLowerCase();
      return Object.values(w.procs).filter((p) => (ours ? p.holdsOurDb : p.holdsDb)).map((p) => p.pid);
    },
    kill: (pid) => {
      w.events.push(['kill', pid]);
      if (onKill) onKill();
      if (!stubborn) {
        delete w.procs[pid];
        if (w.listener === pid) w.listener = null;
      }
      if (afterKill) afterKill();
      return true;
    },
    firewallRules: () => w.rules.map(SHOW_RULE).join(''),
    addFirewallRule: (root) => { w.events.push(['firewall', root]); w.rules.push(path.join(root, 'runtime', 'node.exe')); },
    saveUserEnv: (name, value) => { w.events.push(['setenv', name, value]); return true; },
    restrictNewRoot: (root) => { w.events.push(['acl', root]); return aclOk; },
    loggedInUsers: () => users,
    otherAutostarts: () => (w.otherAutostarts ? w.otherAutostarts() : { entries: w.autostarts, unchecked: w.unchecked }),
    nodeVersion: (file) => { w.versionCalls.push(path.basename(file)); return w.nodeVersionOf ? w.nodeVersionOf(file) : 'v24.24.0'; },
    startLauncher: (root) => {
      w.events.push(['start', root]);
      if (onStart) onStart();
      else w.chillaRuns(7000);
    },
    waitHealthy: () => healthy,
    sleep: async (ms) => { w.sleeps.push(ms); },
  };
}

/** A temp "PC": the install folder, a Desktop with an old EasyMed, a Startup folder, fakeGithub. */
async function world({ release = '1.0.0', old = true, minFrom = '1.0.0', extra } = {}) {
  const base = tmpDir('chilla-setup-');
  const desktop = path.join(base, 'Desktop');
  fs.mkdirSync(desktop);
  const w = {
    base,
    root: path.join(base, 'EasyMed-Chilla'),
    desktop,
    startupDir: path.join(base, 'Startup'),
    old: old ? fakeOldEasyMed(desktop) : null,
    gh: await fakeGithub(),
    sent: [],
    events: [],
    listener: null,
    procs: {},
    rules: [],
    autostarts: [],
    unchecked: [],
    otherAutostarts: null,
    holderCalls: [],
    versionCalls: [],
    sleeps: [],
    dbHolders: null,
    // what setup.cmd hands over on a first run: a node.exe it downloaded and checked
    fakeNode: path.join(base, 'node-download', 'node.exe'),
  };
  fs.mkdirSync(path.dirname(w.fakeNode));
  fs.writeFileSync(w.fakeNode, 'the node binary');
  w.L = paths.layout(w.root);
  // an install folder setup made before (its mark), for tests that put things into it first
  w.mark = () => { fs.mkdirSync(w.root, { recursive: true }); fs.writeFileSync(path.join(w.root, ROOT_MARK), 'x'); };
  w.publish = (version, opts = {}) => { w.rel = kitRelease({ version, minFrom, extra, ...opts }); w.gh.publish(w.rel); };
  if (release) w.publish(release);
  w.oldRuns = (pid = 4242, over = {}) => { w.listener = pid; w.procs[pid] = oldProc(pid, over); };
  w.chillaRuns = (pid, root = w.root) => { w.listener = pid; w.procs[pid] = chillaProc(pid, root); };
  w.reset = () => { w.listener = null; w.procs = {}; w.events.length = 0; w.holderCalls.length = 0; w.versionCalls.length = 0; w.sleeps.length = 0; };
  // like setup.cmd: --node-from only while <root>\runtime\node.exe is not there yet
  w.run = (ui, sys, extraOpts = {}) => runSetup({
    root: w.root, updater: UPDATER, repo: config.REPO, apiBase: w.gh.base, publicKey, allowHttp: true,
    fetchImpl: router(w.gh, w.sent), ui, sys, searchRoots: [w.desktop], startupDir: w.startupDir,
    ...(fs.existsSync(path.join(w.root, 'runtime', 'node.exe')) ? {} : { nodeFrom: w.fakeNode, nodeVersion: 'v24.24.0' }),
    now: () => new Date('2026-12-22T09:00:00Z'), ...extraOpts, env: { ...ENV, ...(extraOpts.env || {}) },
  });
  w.downloads = () => w.gh.state.requests.filter((r) => r.startsWith('/dl/'));
  // what setup asked GitHub for, past step 1's "can it be reached" request for /
  w.lookups = () => w.gh.state.requests.filter((r) => r !== '/');
  return w;
}

/** The answers of a first run that copies the data (the old EasyMed running as PID 4242) and starts EasyMed. */
const FIRST_RUN = () => [
  [/bot token/, TOKEN], [/chat id/, CHAT],
  [/Open TCP 9000, 8001, 2575/, true],
  [/Old EasyMed folder/, '1'],
  [/old EasyMed is running: node\.exe \(PID 4242\)/, true],
  [/Start EasyMed automatically/, true],
];
const NOT_RUNNING = () => FIRST_RUN().filter(([re]) => !/running/.test(String(re)));
/** A run that answers no to Telegram and the firewall, picks the old folder and adds no starter. */
const QUIET = () => [[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/Start EasyMed automatically/, false]];

/** A version folder as stageRelease leaves it (with .staged-ok), without the current link, in a folder setup made. */
function addVersion(L, v) {
  fs.mkdirSync(L.root, { recursive: true });
  fs.writeFileSync(path.join(L.root, ROOT_MARK), 'x');
  const dir = path.join(L.versionsDir, v);
  writeVersionTree(dir, v);
  fs.writeFileSync(path.join(dir, apply.STAGED_MARK), 'b'.repeat(64) + '\n');
  fs.mkdirSync(path.join(dir, 'install'), { recursive: true });
  for (const f of ['EasyMed.cmd', 'recover.cmd']) fs.writeFileSync(path.join(dir, 'install', f), `rem ${f} ${v}\r\n`);
}

// ------------------------------------------------------------------ the whole setup

test('a fresh install: every question first, then stop, copy in one step, autostart, start', async () => {
  const w = await world();
  try {
    const { L } = w;
    fs.mkdirSync(w.startupDir);
    fs.writeFileSync(path.join(w.startupDir, 'easymed.cmd'), 'cd /d C:\\x\r\ncall start-easymed.bat\r\n');
    fs.writeFileSync(path.join(w.startupDir, 'LIS-New.lnk'), Buffer.from(`${w.old.root}\\LIS Forwarder\\START.bat`, 'utf16le'));
    fs.writeFileSync(path.join(w.startupDir, 'Telegram.lnk'), Buffer.from('C:\\Telegram\\Telegram.exe', 'utf16le'));
    const oldBefore = treeDigest(w.old.root);
    w.oldRuns(4242);
    let atKill = null;
    let atStart = null;
    const ui = scriptedUi([...FIRST_RUN(), [/"easymed\.cmd" in the Startup folder starts the old EasyMed/, true]]);
    const sys = fakeSys(w, {
      onKill: () => {
        atKill = {
          data: fs.existsSync(L.dataDir), state: fs.existsSync(L.stateFile), current: junction.readCurrent(L),
          questionsLeft: ui.left.length, startupEntry: fs.existsSync(path.join(w.startupDir, 'easymed.cmd')),
          starter: fs.existsSync(path.join(w.startupDir, STARTER)),
        };
      },
      onStart: () => {
        atStart = { db: fs.existsSync(L.dbFile), state: state.readState(L.stateFile), config: config.readUpdateConfig(L.configFile) };
        w.chillaRuns(7000);
      },
    });
    const r = await w.run(ui, sys);
    assert.deepEqual(r, { ok: true, version: '1.0.0', copied: true, started: true, warnings: [] }, ui.text());
    assert.deepEqual(ui.left, []);

    // the program: through stageRelease, signature checked, .staged-ok holds the tarball's sha256
    assert.equal(junction.readCurrent(L), '1.0.0');
    const mark = fs.readFileSync(path.join(L.versionsDir, '1.0.0', apply.STAGED_MARK), 'utf8').trim();
    assert.equal(mark, w.rel.payload.sha256);
    assert.equal(apply.isUsableVersionDir(path.join(L.versionsDir, '1.0.0'), '1.0.0'), true);
    assert.equal(fs.readFileSync(path.join(L.root, 'EasyMed.cmd'), 'utf8'), '@echo off\r\nrem launcher 1.0.0\r\n');
    assert.ok(fs.existsSync(path.join(L.root, 'recover.cmd')));

    // the data: every file, byte for byte; the old folder untouched; nothing left over
    for (const f of ['easymed.db', 'easymed.db-wal', 'easymed.db-shm', '.telegram-key', path.join('storage', 'website', 'logo.png')]) {
      assert.equal(sha(path.join(L.dataDir, f)), sha(path.join(w.old.data, f)), f);
    }
    assert.deepEqual(treeDigest(w.old.root), oldBefore);
    assert.equal(fs.existsSync(path.join(L.root, STAGING)), false);

    // the order: every question was answered before the old EasyMed was stopped; the autostart
    // answers were applied only after the copy; the launcher (the first boot) started with the
    // database, the history and Telegram in place
    assert.deepEqual(atKill, { data: false, state: false, current: '1.0.0', questionsLeft: 0, startupEntry: true, starter: false });
    assert.equal(atStart.db, true);
    assert.deepEqual(atStart.state.installed, {
      version: '1.0.0', at: '2026-12-22T09:00:00.000Z', sha256: sha(path.join(w.old.data, 'easymed.db')),
      source: { path: w.old.data, fingerprint: atStart.state.installed.source.fingerprint },
    });
    assert.match(atStart.state.installed.source.fingerprint, /^\d+:[\d.]+\|\d+:[\d.]+\|$/);
    assert.equal(atStart.state.pending, null);
    assert.deepEqual(atStart.config.telegram, { token: TOKEN, chatId: CHAT });
    assert.deepEqual(w.events, [['acl', L.root], ['firewall', L.root], ['kill', 4242], ['start', L.root]]);

    // the autostart questions need a y or n (no default)
    assert.equal(ui.required.length, 2);
    assert.ok(ui.required.some((q) => /"easymed\.cmd" in the Startup folder/.test(q)));
    assert.ok(ui.required.some((q) => /Start EasyMed automatically/.test(q)));

    // Telegram: the test message and "installed"; the token is in no log
    assert.deepEqual(w.sent.map((m) => m.text), ['Chilla: setup is running.', `Chilla: installed 1.0.0 in ${L.root}.`]);
    assert.ok(!fs.readFileSync(path.join(L.root, SETUP_LOG), 'utf8').includes(TOKEN));
    assert.ok(!fs.readFileSync(L.logFile, 'utf8').includes(TOKEN));
    assert.match(fs.readFileSync(L.logFile, 'utf8'), /setup: installed 1\.0\.0; clinic data copied/);

    // autostart: the old entry moved aside, the lab forwarder and the rest kept, the starter written
    assert.equal(fs.readFileSync(path.join(w.startupDir, STARTER), 'utf8'), starterCmd(L.root));
    assert.ok(fs.existsSync(path.join(L.root, 'old-startup', 'easymed.cmd')));
    assert.deepEqual(fs.readdirSync(w.startupDir).sort(), [STARTER, 'LIS-New.lnk', 'Telegram.lnk'].sort());
    assert.match(ui.text(), /Kept LIS-New\.lnk: it starts the lab analyzer forwarder/);
    assert.match(ui.text(), /database last changed \d{4}-\d\d-\d\d \d\d:\d\d, its -wal/);
  } finally { await w.gh.close(); }
});

test('a second run changes nothing: no download, no copy, no question past Telegram, the database stays as it is', async () => {
  const w = await world();
  try {
    const { L } = w;
    w.oldRuns(4242);
    assert.equal((await w.run(scriptedUi(FIRST_RUN()), fakeSys(w))).ok, true);
    const dbBefore = sha(L.dbFile);
    const stateBefore = fs.readFileSync(L.stateFile, 'utf8');
    const lookups = w.lookups().length;
    const oldBefore = treeDigest(w.old.root);
    w.reset();
    w.chillaRuns(5555);   // the new EasyMed runs now
    const ui = scriptedUi([[/Telegram is already set up/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.deepEqual(r, { ok: true, version: '1.0.0', copied: false, started: false, warnings: [] }, ui.text());
    assert.deepEqual(ui.left, []);
    assert.equal(w.lookups().length, lookups, 'GitHub is not asked for a release again');
    assert.equal(sha(L.dbFile), dbBefore);
    assert.equal(fs.readFileSync(L.stateFile, 'utf8'), stateBefore);
    assert.deepEqual(treeDigest(w.old.root), oldBefore);
    assert.deepEqual(w.events, [], 'no icacls, nothing killed, nothing started, no firewall change');
    assert.match(ui.text(), /Already installed: 1\.0\.0/);
    assert.match(ui.text(), /already has its clinic database \(put in place by setup on 2026-12-22T09:00:00\.000Z\)/);
    assert.match(ui.text(), /EasyMed already starts with Windows/);
    assert.match(ui.text(), /EasyMed Chilla is already running \(PID 5555\)/);
  } finally { await w.gh.close(); }
});

test('the launchers are replaced only when nothing of this install runs, listening or not (M11)', async () => {
  const w = await world();
  try {
    const { L } = w;
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    const launcher = path.join(L.root, 'EasyMed.cmd');
    const older = '@echo off\r\nrem an older launcher\r\n';
    const again = () => scriptedUi([[/Telegram is already set up/, false]]);
    const node = path.join(L.root, 'runtime', 'node.exe');
    for (const [name, procs] of [
      ['listening', () => w.chillaRuns(5555)],
      ['between restarts', () => { w.procs[6000] = { pid: 6000, name: 'node.exe', exe: node, cmd: `"${node}" "current\\server\\update-cli.js" crashed 1` }; }],
      ['cmd.exe in EasyMed.cmd', () => { w.procs[6001] = { pid: 6001, name: 'cmd.exe', exe: 'C:\\Windows\\System32\\cmd.exe', cmd: `C:\\Windows\\system32\\cmd.exe /c ""${launcher}" "` }; }],
      ['unknown', () => { w.procsFail = true; }],
    ]) {
      w.reset();
      fs.writeFileSync(launcher, older);
      procs();
      const ui = again();
      const r = await w.run(ui, fakeSys(w));
      w.procsFail = false;
      assert.equal(fs.readFileSync(launcher, 'utf8'), older, name);
      if (name !== 'unknown') assert.match(ui.text(), /EasyMed\.cmd differs from the one in 1\.0\.0, but EasyMed Chilla is running from this folder/, name);
      else assert.match(r.stopped, /cannot list the programs running on this PC/);
    }
    w.reset();
    assert.equal((await w.run(again(), fakeSys(w))).ok, true);
    assert.equal(fs.readFileSync(launcher, 'utf8'), '@echo off\r\nrem launcher 1.0.0\r\n');
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ checks: the install folder, the PC

test('the install folder must be a folder below a drive', async () => {
  const w = await world();
  try {
    for (const root of ['C:', 'C:\\', 'EasyMed']) {
      const r = await runSetup({ updater: UPDATER, ui: scriptedUi([]), sys: fakeSys(w), root });
      assert.equal(r.ok, false);
      assert.match(r.stopped, /cannot be the install folder/);
    }
  } finally { await w.gh.close(); }
});

test('the install folder is never the old EasyMed folder, inside it, or around it: nothing is written (I6)', async () => {
  const w = await world();
  try {
    const oldBefore = treeDigest(w.old.root);
    const cases = [
      [w.old.root, /is an EasyMed program folder \(it holds server\\index\.js\)/],
      [path.join(w.old.data, 'EasyMed-Chilla'), /is inside .*easymed\.uz, which is an EasyMed program folder/],
      [path.join(w.old.root, 'server', 'x'), /is inside .*easymed\.uz\\server\\x, which|is inside .*easymed\.uz, which is/],
      [w.desktop, /the install folder .*Desktop and the old EasyMed folder .*easymed\.uz overlap/],
    ];
    for (const [root, re] of cases) {
      w.reset();
      w.oldRuns(4242);
      const r = await w.run(scriptedUi([]), fakeSys(w), { root });
      assert.equal(r.ok, false, root);
      assert.match(r.stopped, re, root);
      assert.deepEqual(w.events, [], root);
      assert.deepEqual(treeDigest(w.old.root), oldBefore, root);
      assert.deepEqual(w.lookups(), [], root);
    }
    assert.equal(fs.existsSync(path.join(w.old.data, 'EasyMed-Chilla')), false);
  } finally { await w.gh.close(); }
});

test('setup run as another Windows user than the one logged in: stopped before anything (M6)', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi([]), fakeSys(w, { users: ['PC1\\reception'] }), { env: { USERNAME: 'admin2' } });
    assert.match(r.stopped, /setup runs as the Windows user PC1\\admin2, but PC1\\reception is logged in/);
    assert.equal(fs.existsSync(w.root), false);
    assert.deepEqual(w.events, []);
  } finally { await w.gh.close(); }
});

test('a NEW install folder gets its own permissions first, then its mark; when icacls fails it is removed again (I4, M4)', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi([]), fakeSys(w, { aclOk: false }));
    assert.match(r.stopped, /could not set who may change .*EasyMed-Chilla \(icacls failed\)\. Setup removed the new, empty folder/);
    assert.equal(fs.existsSync(w.root), false);
    assert.deepEqual(w.events, [['acl', w.root]]);
    assert.deepEqual(w.lookups(), []);
    // an existing EMPTY folder counts as new: icacls, then the mark; a failing icacls leaves it as it was
    fs.mkdirSync(w.root);
    w.reset();
    const r2 = await w.run(scriptedUi([]), fakeSys(w, { aclOk: false }));
    assert.match(r2.stopped, /could not set who may change .*\(icacls failed\)\. Nothing was changed\./);
    assert.deepEqual(fs.readdirSync(w.root), [], 'still there, still empty');
    w.reset();
    const r3 = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r3.ok, true, r3.stopped);
    assert.deepEqual(w.events[0], ['acl', w.root]);
    assert.ok(fs.existsSync(path.join(w.root, ROOT_MARK)));
    assert.match(fs.readFileSync(path.join(w.root, ROOT_MARK), 'utf8'), /Made by EasyMed Chilla setup/);
    // a folder setup made (its mark): no icacls again
    w.reset();
    const r4 = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Start EasyMed automatically/, false]]), fakeSys(w));
    assert.equal(r4.ok, true, r4.stopped);
    assert.ok(!w.events.some((e) => e[0] === 'acl'));
  } finally { await w.gh.close(); }
});

test('an existing folder that is not empty and was not made by setup is never used: nothing written (M4)', async () => {
  const w = await world();
  try {
    fs.mkdirSync(path.join(w.root, 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(w.root, 'runtime', 'node.exe'), 'someone else\'s node');
    fs.writeFileSync(path.join(w.root, 'notes.txt'), 'x');
    const before = treeDigest(w.root);
    const r = await w.run(scriptedUi([]), fakeSys(w));
    assert.match(r.stopped, /EasyMed-Chilla exists and was not made by setup \(it has no \.chilla-root\): choose a new or empty folder\. Nothing was changed\./);
    assert.deepEqual(treeDigest(w.root), before);
    assert.deepEqual(w.events, []);
    assert.deepEqual(w.versionCalls, [], 'its node.exe is not even run');
    assert.deepEqual(w.lookups(), []);
    // a file where the folder should be
    fs.rmSync(w.root, { recursive: true });
    fs.writeFileSync(w.root, 'x');
    assert.match((await w.run(scriptedUi([]), fakeSys(w))).stopped, /is not a plain folder\. Nothing was changed/);
  } finally { await w.gh.close(); }
});

test('no node.exe in runtime\\ and none handed over by setup.cmd: a clear stop, not a silent skip', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi([]), fakeSys(w), { nodeFrom: null, nodeVersion: null });
    assert.match(r.stopped, /runtime\\node\.exe is missing, and setup was not given a checked node\.exe\. Start setup by double-clicking setup\.cmd/);
    assert.equal(junction.readCurrent(w.L), null, 'stopped before the program is installed');
    assert.deepEqual(w.downloads(), []);
  } finally { await w.gh.close(); }
});

test('another EasyMed Chilla running, or started by this user, from another folder: no second install (I2, p3)', async () => {
  const w = await world();
  try {
    const other = path.join(w.base, 'Other-Chilla');
    w.chillaRuns(7777, other);
    const r = await w.run(scriptedUi([]), fakeSys(w));
    assert.match(r.stopped, /EasyMed Chilla from .*Other-Chilla is running on this PC \(node\.exe \(PID 7777\)/);
    assert.deepEqual(w.events, []);
    assert.equal(fs.existsSync(w.root), false);

    // not running, but this user's Startup starts it, and it has clinic data
    w.reset();
    fs.mkdirSync(path.join(other, 'data'), { recursive: true });
    fs.writeFileSync(path.join(other, 'data', 'update-state.json'), '{}');
    fs.mkdirSync(w.startupDir);
    fs.writeFileSync(path.join(w.startupDir, STARTER), starterCmd(other));
    const r2 = await w.run(scriptedUi([]), fakeSys(w));
    assert.match(r2.stopped, /this Windows user already starts EasyMed Chilla from .*Other-Chilla \(Startup\\EasyMed-Chilla\.cmd\), and that folder has clinic data/);
    assert.equal(fs.existsSync(w.root), false);
    assert.equal(fs.readFileSync(path.join(w.startupDir, STARTER), 'utf8'), starterCmd(other));

    // a starter for a folder without data: replaced only on an explicit yes
    fs.rmSync(path.join(other, 'data'), { recursive: true });
    w.reset();
    const ui = scriptedUi([...QUIET().filter(([re]) => !/automatically/.test(String(re))), [/starts EasyMed Chilla from .*Other-Chilla \(no clinic data there\)/, true]]);
    const r3 = await w.run(ui, fakeSys(w));
    assert.equal(r3.ok, true, r3.stopped);
    assert.equal(fs.readFileSync(path.join(w.startupDir, STARTER), 'utf8'), starterCmd(w.root));
  } finally { await w.gh.close(); }
});

test('no System32 tar.exe: "cannot update", nothing asked, nothing downloaded, nothing changed', async () => {
  const w = await world();
  try {
    const updater = { ...UPDATER, tarCommand: () => { throw new Error('Windows tar.exe not found at C:\\Windows\\System32\\tar.exe (needs Windows 10 1803 or newer)'); } };
    const r = await w.run(scriptedUi([]), fakeSys(w), { updater });
    assert.equal(r.ok, false);
    assert.match(r.stopped, /^cannot update on this PC: Windows tar\.exe not found/);
    assert.deepEqual(w.gh.state.requests, []);
    assert.equal(fs.existsSync(w.root), false);
  } finally { await w.gh.close(); }
});

test('tar.exe gone by the time of the unpack: still "cannot update", not a crash', async () => {
  const w = await world();
  try {
    const updater = { ...UPDATER, stageRelease: async () => ({ ok: false, reason: 'unpack_failed', detail: 'Windows tar.exe not found at X' }) };
    const r = await w.run(scriptedUi([]), fakeSys(w), { updater });
    assert.equal(r.ok, false);
    assert.match(r.stopped, /^cannot update on this PC: Windows tar\.exe not found at X/);
    assert.equal(junction.readCurrent(w.L), null);
  } finally { await w.gh.close(); }
});

test('no internet: stopped before anything changes, with the proxy hint', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi([]), fakeSys(w), { fetchImpl: async () => { throw new Error('offline'); } });
    assert.equal(r.ok, false);
    assert.match(r.stopped, /cannot reach .*README\.txt \(HTTPS_PROXY\)/);
    assert.equal(fs.existsSync(w.root), false);
    const r2 = await w.run(scriptedUi([]), fakeSys(w), { fetchImpl: async () => { throw new Error('offline'); }, env: { HTTPS_PROXY: 'http://u:pw@10.0.0.1:3128' } });
    assert.match(r2.stopped, /The proxy http:\/\/10\.0\.0\.1:3128 is used: check it\./);
    assert.ok(!r2.stopped.includes('pw'));
  } finally { await w.gh.close(); }
});

test('the release key missing from the kit: stopped, nothing changed', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi([]), fakeSys(w), { publicKey: null });
    assert.match(r.stopped, /release-public-key\.pem is missing/);
    assert.deepEqual(w.gh.state.requests, []);
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ node.exe

test('runtime\\node.exe from setup.cmd\'s checked download: a temp name, --version checked, then moved in (M5)', async () => {
  const w = await world();
  try {
    const from = path.join(w.base, 'node-from', 'node.exe');
    fs.mkdirSync(path.dirname(from));
    fs.writeFileSync(from, 'the node binary');
    const runtime = path.join(w.root, 'runtime');
    // the wrong version: never put in place
    w.nodeVersionOf = () => 'v22.1.0';
    const bad = await w.run(scriptedUi([]), fakeSys(w), { nodeFrom: from, nodeVersion: 'v24.24.0' });
    assert.match(bad.stopped, /the copied node\.exe reports v22\.1\.0, not v24\.24\.0: not put in place/);
    assert.deepEqual(fs.readdirSync(runtime), []);
    // the right one; an existing (older) node.exe is replaced
    fs.writeFileSync(path.join(runtime, 'node.exe'), 'an older node');
    w.nodeVersionOf = null;
    w.reset();
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w), { nodeFrom: from, nodeVersion: 'v24.24.0' });
    assert.equal(r.ok, true, r.stopped);
    assert.equal(fs.readFileSync(path.join(runtime, 'node.exe'), 'utf8'), 'the node binary');
    assert.deepEqual(fs.readdirSync(runtime), ['node.exe']);
    assert.deepEqual(w.versionCalls, ['node.setup-tmp.exe', 'node.exe']);
    // never under a running EasyMed Chilla
    w.reset();
    w.chillaRuns(5555);
    fs.writeFileSync(path.join(runtime, 'node.exe'), 'in use');
    const busy = await w.run(scriptedUi([]), fakeSys(w), { nodeFrom: from, nodeVersion: 'v24.24.0' });
    assert.match(busy.stopped, /its runtime\\node\.exe cannot be replaced now/);
    assert.equal(fs.readFileSync(path.join(runtime, 'node.exe'), 'utf8'), 'in use');
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ the program: no download onto a history (I3)

test('a broken current on an installed folder is linked back, never downloaded: no switch outside switchTo (p4)', async () => {
  const w = await world();
  try {
    const { L } = w;
    w.oldRuns(4242);
    assert.equal((await w.run(scriptedUi(FIRST_RUN()), fakeSys(w))).ok, true);
    junction.removeCurrentLink(L);
    w.publish('1.1.0');
    const lookups = w.lookups().length;
    w.reset();
    const ui = scriptedUi([[/Telegram is already set up/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(junction.readCurrent(L), '1.0.0');
    assert.equal(w.lookups().length, lookups, 'no release lookup, no download');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(state.readState(L.stateFile).pending, null);
    assert.match(ui.text(), /linked it back to 1\.0\.0/);
  } finally { await w.gh.close(); }
});

test('a broken current after a rollback: linked to the version before it, never to the bad one (p5)', async () => {
  const w = await world({ old: false });
  try {
    const { L } = w;
    addVersion(L, '1.0.0');
    addVersion(L, '1.1.0');
    fs.mkdirSync(L.dataDir, { recursive: true });
    fs.writeFileSync(L.dbFile, Buffer.concat([SQLITE_HEAD, Buffer.from('in use')]));
    state.writeState(L.stateFile, {
      pending: null, bad: ['1.1.0'], last: { ok: false, from: '1.0.0', to: '1.1.0', at: 'x', reason: 'rolled back' }, notified: {},
      installed: { version: '1.0.0', at: 'x' },
    });
    w.publish('1.1.0');
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Start EasyMed automatically/, false]]), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(junction.readCurrent(L), '1.0.0');
    assert.deepEqual(w.lookups(), []);
  } finally { await w.gh.close(); }
});

test('no replay: a newer folder in versions\\ is linked back; an older latest release is never fetched', async () => {
  const w = await world({ release: '1.1.0', old: false });
  try {
    addVersion(w.L, '1.2.0');   // current is missing: e.g. the link was deleted
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '']]), fakeSys(w));
    assert.match(r.stopped, /"" is not an old EasyMed folder/);   // stops at the data step: there is no old EasyMed here
    assert.equal(junction.readCurrent(w.L), '1.2.0');
    assert.equal(fs.existsSync(path.join(w.L.versionsDir, '1.1.0')), false);
    assert.deepEqual(w.lookups(), [], 'not even the release is looked up');
  } finally { await w.gh.close(); }
});

const ST = (o) => ({ pending: null, bad: [], last: null, notified: {}, ...o });

test('the relink rule is the updater\'s own (relink.js): no version that may be linked stops setup, nothing downloaded (N3, M1)', async () => {
  const cases = [
    // the known one is bad, or no known one and no way to tell
    ['the known one is marked bad', (L) => { addVersion(L, '1.0.0'); addVersion(L, '1.1.0'); state.writeState(L.stateFile, ST({ bad: ['1.1.0'], last: { ok: true, from: '1.0.0', to: '1.1.0', at: 'x' } })); },
      /the version that ran last \(1\.1\.0\) is marked as failed \(this folder has seen EasyMed 1\.1\.0\)\. Call the developer/],
    ['two usable, no history', (L) => { addVersion(L, '1.0.0'); addVersion(L, '1.1.0'); },
      /several versions are on disk and the update history does not say which one ran last .*Call the developer/],
    ['nothing usable, no history', (L) => { addVersion(L, '1.0.0'); fs.rmSync(path.join(L.versionsDir, '1.0.0', apply.STAGED_MARK)); },
      /no usable version is on disk .*Call the developer/],
    ['both state files damaged, one usable version', (L) => { addVersion(L, '1.0.0'); fs.mkdirSync(L.dataDir, { recursive: true }); fs.writeFileSync(L.stateFile, '{ not json'); fs.writeFileSync(L.stateFile + '.bak', ''); },
      /update-state\.json cannot be read \(or only an older copy of it\), so it is not known which version ran last .*Call the developer/],
    ['a damaged main state file, its .bak one write behind (a pending switch; review u1)', (L) => {
      addVersion(L, '1.0.0'); addVersion(L, '1.1.0');
      fs.mkdirSync(L.dataDir, { recursive: true });
      fs.writeFileSync(L.dbFile, Buffer.concat([SQLITE_HEAD, Buffer.from('migrated by 1.1.0')]));
      fs.writeFileSync(L.stateFile, '{ "pending": null, "last": { "ok": true, "fr');
      fs.writeFileSync(L.stateFile + '.bak', JSON.stringify(ST({ pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' }, last: { ok: true, from: '0.9.0', to: '1.0.0', at: 'w' } })));
    }, /update-state\.json cannot be read \(or only an older copy of it\).*Call the developer/],
    ['both state files damaged, nothing in versions\\ (never a first download onto it)', (L) => { addVersion(L, '1.0.0'); fs.rmSync(L.versionsDir, { recursive: true }); fs.mkdirSync(L.dataDir, { recursive: true }); fs.writeFileSync(L.stateFile, 'x'); },
      /update-state\.json cannot be read/],
  ];
  for (const [name, prep, re] of cases) {
    const w = await world({ release: '1.1.0' });
    try {
      prep(w.L);
      const r = await w.run(scriptedUi([]), fakeSys(w));
      assert.match(String(r.stopped), re, name);
      assert.match(r.stopped, /Nothing was changed\.$/, name);
      assert.equal(junction.readCurrent(w.L), null, name);
      assert.deepEqual(w.lookups(), [], `${name}: no lookup, no download`);
    } finally { await w.gh.close(); }
  }
});

test('the known version\'s folder is gone: setup fetches EXACTLY it, signed, and links it - never older, never newer (N3)', async () => {
  // 1.1.0 ran last; its folder is gone; 1.0.0 (older) and 1.2.0 (staged, never run) are on disk; 1.3.0 is the latest release
  const w = await world({ release: null, old: false });
  try {
    const { L } = w;
    w.publish('1.1.0');
    const rel110 = w.rel;
    w.publish('1.3.0');
    addVersion(L, '1.0.0');
    addVersion(L, '1.2.0');
    fs.mkdirSync(path.join(L.versionsDir, '1.1.0', 'server'), { recursive: true });   // an incomplete leftover, no .staged-ok
    fs.writeFileSync(path.join(L.versionsDir, '1.1.0', 'server', 'index.js'), 'half');
    fs.mkdirSync(L.dataDir, { recursive: true });
    fs.writeFileSync(L.dbFile, Buffer.concat([SQLITE_HEAD, Buffer.from('in use')]));
    const dbBefore = sha(L.dbFile);
    state.writeState(L.stateFile, ST({ last: { ok: true, from: '1.0.0', to: '1.1.0', at: 'x' }, installed: { version: '1.0.0', at: 'x' } }));
    const ui = scriptedUi([[/Download exactly EasyMed 1\.1\.0 from GitHub \(signature checked\)/, true], [/bot token/, ''], [/Open TCP/, false], [/Start EasyMed automatically/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(r.version, '1.1.0');
    assert.equal(junction.readCurrent(L), '1.1.0');
    assert.ok(apply.isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'), 'through stageRelease: .staged-ok');
    assert.equal(fs.readFileSync(path.join(L.versionsDir, '1.1.0', apply.STAGED_MARK), 'utf8').trim(), rel110.payload.sha256, 'the signed 1.1.0 tarball');
    assert.equal(fs.readFileSync(path.join(L.versionsDir, '1.1.0', 'server', 'index.js'), 'utf8') === 'half', false, 'the leftover was replaced');
    assert.ok(w.lookups().includes(`/repos/${config.REPO}/releases/tags/v1.1.0`));
    assert.ok(!w.lookups().includes(`/repos/${config.REPO}/releases/latest`), 'never the latest');
    assert.deepEqual(w.downloads().sort(), [`/dl/${github.assetNames('1.1.0').manifest}`, `/dl/${github.assetNames('1.1.0').tar}`].sort());
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.3.0')), false);
    const s = state.readState(L.stateFile);
    assert.equal(s.pending, null, 'no switch');
    assert.equal(fs.existsSync(L.backupsDir), false, 'no backup: the same version as the database');
    assert.equal(sha(L.dbFile), dbBefore);
    assert.deepEqual(ui.defaults.map((q) => /Download exactly/.test(q)), [true], 'asked with "yes" as the default');
    assert.match(ui.text(), /Fetched 1\.1\.0 again \(signature checked\) and linked it/);
  } finally { await w.gh.close(); }
});

test('fetching the known version: "no", no such release, a reply for another version, no internet - each stops, nothing linked (N3)', async () => {
  const prep = (w) => {
    addVersion(w.L, '1.0.0');
    state.writeState(w.L.stateFile, ST({ installed: { version: '1.2.0', at: 'x' } }));
  };
  const runs = [
    ['no', (w) => {}, [/Download exactly EasyMed 1\.2\.0/, false], /versions\\1\.2\.0 is missing or incomplete\. Run setup again to fetch exactly 1\.2\.0, or call the developer/],
    ['no such release', (w) => {}, [/Download exactly/, true], /version 1\.2\.0's folder is gone, and .* has no release 1\.2\.0 to fetch it from\. Call the developer/],
    ['another version under that tag', (w) => { w.publish('1.3.0'); w.gh.state.byTag.set('v1.2.0', w.gh.state.byTag.get('v1.3.0')); }, [/Download exactly/, true],
      /the release v1\.2\.0 on GitHub does not hold version 1\.2\.0: nothing was installed\. Call the developer/],
    ['no internet', (w) => { w.publish('1.2.0'); w.offline = true; }, [/Download exactly/, true],
      /version 1\.2\.0's folder is gone; setup needs internet to fetch exactly 1\.2\.0 \(network\)/],
  ];
  for (const [name, more, answer, re] of runs) {
    const w = await world({ release: '1.0.0', old: false });
    try {
      prep(w);
      more(w);
      const net = router(w.gh, w.sent);
      const fetchImpl = async (url, opts) => {
        if (w.offline && String(url).includes('/releases/tags/')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        return net(url, opts);
      };
      const r = await w.run(scriptedUi([answer]), fakeSys(w), { fetchImpl });
      assert.match(String(r.stopped), re, name);
      assert.equal(junction.readCurrent(w.L), null, name);
      assert.equal(fs.existsSync(path.join(w.L.versionsDir, '1.3.0')), false, name);
      assert.deepEqual(w.downloads(), [], `${name}: nothing downloaded`);
    } finally { await w.gh.close(); }
  }
});

test('an unfinished switch in the state: setup changes nothing', async () => {
  const w = await world();
  try {
    addVersion(w.L, '1.0.0');
    state.writeState(w.L.stateFile, { pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' }, bad: [], last: null, notified: {} });
    const before = fs.readFileSync(w.L.stateFile, 'utf8');
    const r = await w.run(scriptedUi([]), fakeSys(w));
    assert.match(r.stopped, /an update from 1\.0\.0 to 1\.1\.0 is not finished/);
    assert.equal(fs.readFileSync(w.L.stateFile, 'utf8'), before);
    assert.deepEqual(w.lookups(), []);
  } finally { await w.gh.close(); }
});

test('update-state.json that cannot be read: nothing destructive', async () => {
  const w = await world();
  try {
    const updater = { ...UPDATER, readState: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); } };
    const r = await w.run(scriptedUi([]), fakeSys(w), { updater });
    assert.match(r.stopped, /cannot read data\\update-state\.json \(EBUSY\)\. Nothing was changed/);
    assert.deepEqual(w.lookups(), []);
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ firewall (M3)

test('the firewall rule is matched by program and ports, not by its name', async () => {
  const w = await world();
  try {
    w.rules = [path.join(w.root, 'runtime', 'node.exe')];
    const ui = scriptedUi(QUIET().filter(([re]) => !/Open TCP/.test(String(re))));
    assert.equal((await w.run(ui, fakeSys(w))).ok, true);
    assert.match(ui.text(), /Firewall rule already there/);
    assert.ok(!w.events.some((e) => e[0] === 'firewall'));

    // a rule of that name for any program: setup adds its own
    const w2 = await world();
    try {
      w2.rules = ['Any'];
      const ui2 = scriptedUi([...QUIET().filter(([re]) => !/Open TCP/.test(String(re))), [/Open TCP 9000, 8001, 2575 for .*runtime\\node\.exe/, true]]);
      assert.equal((await w2.run(ui2, fakeSys(w2))).ok, true);
      assert.match(ui2.text(), /A firewall rule named EasyMed-Chilla exists, but not for/);
      assert.deepEqual(w2.events.filter((e) => e[0] === 'firewall'), [['firewall', w2.root]]);
    } finally { await w2.gh.close(); }
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ the clinic data

test('an existing data\\easymed.db that setup did not put there is never overwritten: kept only on yes', async () => {
  for (const keep of [false, true]) {
    const w = await world();
    try {
      w.mark();
      fs.mkdirSync(w.L.dataDir, { recursive: true });
      fs.writeFileSync(w.L.dbFile, Buffer.concat([SQLITE_HEAD, Buffer.from('the database already here')]));
      const before = sha(w.L.dbFile);
      const ui = scriptedUi([
        [/bot token/, TOKEN], [/chat id/, CHAT], [/Open TCP/, false],
        [/Keep using this database as it is/, keep], ...(keep ? [[/Start EasyMed automatically/, false]] : []),
      ]);
      const r = await w.run(ui, fakeSys(w));
      assert.equal(sha(w.L.dbFile), before);
      assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
      if (!keep) {
        assert.equal(r.ok, false);
        assert.match(r.stopped, /nothing was copied or changed/);
        assert.equal(fs.existsSync(w.L.stateFile), false, 'no install history for a database nobody confirmed');
        assert.equal(fs.existsSync(w.L.configFile), false);
      } else {
        assert.equal(r.ok, true, ui.text());
        assert.equal(r.copied, false);
        assert.deepEqual(state.readState(w.L.stateFile).installed, { version: '1.0.0', at: '2026-12-22T09:00:00.000Z' });
        assert.deepEqual(config.readUpdateConfig(w.L.configFile).telegram, { token: TOKEN, chatId: CHAT });
      }
    } finally { await w.gh.close(); }
  }
});

test('an empty data\\easymed.db is never copied over', async () => {
  const w = await world();
  try {
    w.mark();
    fs.mkdirSync(w.L.dataDir, { recursive: true });
    fs.writeFileSync(w.L.dbFile, '');
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false]]), fakeSys(w));
    assert.match(r.stopped, /is empty \(0 bytes\)\. Setup never copies over a database file/);
    assert.equal(fs.statSync(w.L.dbFile).size, 0);
  } finally { await w.gh.close(); }
});

test('a data\\ folder without a database is never merged into; only folder names and a count are shown (M9)', async () => {
  for (const [names, re] of [
    [['update.log'], /holds update\.log\).*only the updater's own log and settings/],
    [['Ivanov notes.txt'], /holds 1 other file\).*keep it until you know what it is/],
    [['easymed.db-wal'], /holds easymed\.db-wal but no easymed\.db/],
  ]) {
    const w = await world();
    try {
      w.mark();
      fs.mkdirSync(w.L.dataDir, { recursive: true });
      for (const n of names) fs.writeFileSync(path.join(w.L.dataDir, n), 'x');
      const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false]]), fakeSys(w));
      assert.equal(r.ok, false);
      assert.match(r.stopped, re);
      assert.ok(!r.stopped.includes('Ivanov'));
      assert.deepEqual(fs.readdirSync(w.L.dataDir), names);
      assert.equal(fs.existsSync(path.join(w.root, STAGING)), false);
    } finally { await w.gh.close(); }
  }
});

test('the database setup placed is gone: its own message, never a new copy of the old one (M8)', async () => {
  const w = await world();
  try {
    const { L } = w;
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    // easymed.db gone, the rest of data\ still there
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(L.dbFile + ext, { force: true });
    w.reset();
    const r = await w.run(scriptedUi([[/Telegram is already set up/, false], [/Open TCP/, false]]), fakeSys(w));
    assert.match(r.stopped, /the clinic database setup put into .*data on 2026-12-22T09:00:00\.000Z is gone \(data\\easymed\.db is missing\)\. /);
    assert.ok(r.stopped.endsWith('Put a copy back from data\\backups by hand: docs/RELEASING.md section 9. Do not run recover.cmd for this. '
      + 'There is no copy in data\\backups: call the developer. Do not copy the old EasyMed\'s data again. Nothing was changed.'), r.stopped);
    // with a before-* copy there: no "call the developer"
    fs.mkdirSync(L.backupsDir, { recursive: true });
    fs.writeFileSync(path.join(L.backupsDir, 'before-1.1.0-20261222-0900.db'), 'a copy');
    w.reset();
    let again = await w.run(scriptedUi([[/Telegram is already set up/, false], [/Open TCP/, false]]), fakeSys(w));
    assert.ok(again.stopped.endsWith('Put a copy back from data\\backups by hand: docs/RELEASING.md section 9. Do not run recover.cmd '
      + 'for this. Do not copy the old EasyMed\'s data again. Nothing was changed.'), again.stopped);
    // a switch is pending and its new version started: recover.cmd puts the copy back itself (RELEASING.md section 9, rule 2)
    const s0 = state.readState(L.stateFile);
    state.writeState(L.stateFile, { ...s0, pending: { from: '1.0.0', to: '1.1.0', backup: 'before-1.1.0-20261222-0900.db', at: '2026-12-22T09:00:00Z', startedAt: '2026-12-22T09:00:05Z' } });
    w.reset();
    again = await w.run(scriptedUi([[/Telegram is already set up/, false], [/Open TCP/, false]]), fakeSys(w));
    assert.ok(again.stopped.includes('is only in that database and its copies. A switch is pending: double-click recover.cmd first (it puts '
      + 'the copy from before the update back), then check the data. See docs/RELEASING.md section 9. Do not copy the old EasyMed\'s '
      + 'data again. Nothing was changed.'), again.stopped);
    assert.ok(!again.stopped.includes('Do not run recover.cmd'));
    // pending, but the new version never started: recover.cmd only clears the switch
    fs.rmSync(path.join(L.backupsDir, 'before-1.1.0-20261222-0900.db'));
    state.writeState(L.stateFile, { ...s0, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: '2026-12-22T09:00:00Z' } });
    w.reset();
    again = await w.run(scriptedUi([[/Telegram is already set up/, false], [/Open TCP/, false]]), fakeSys(w));
    assert.ok(again.stopped.includes('A switch is pending, but its new version never started, so recover.cmd puts no copy back: double-click '
      + 'recover.cmd first (it clears the switch), then put a copy back from data\\backups by hand: docs/RELEASING.md section 9. '
      + 'There is no copy in data\\backups: call the developer. Do not copy'), again.stopped);
    state.writeState(L.stateFile, s0);
    assert.equal(fs.existsSync(L.dbFile), false);
    // the whole data\ gone: setup.log still says it copied once
    fs.rmSync(L.dataDir, { recursive: true });
    w.reset();
    const r2 = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false]]), fakeSys(w));
    assert.match(r2.stopped, /the clinic database setup put into .*data is gone/);
    assert.equal(fs.existsSync(L.dataDir), false);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
  } finally { await w.gh.close(); }
});

test('the old EasyMed running: "no" copies nothing and kills nothing; another program on 9000 stops setup', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    const ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.match(r.stopped, /must be stopped so the database is copied safely\. Nothing was copied\.$/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    assert.equal(fs.existsSync(w.L.dataDir), false);

    w.procs[4242] = { pid: 4242, name: 'java.exe', exe: 'C:\\Java\\bin\\java.exe', cmd: 'java -jar x.jar' };
    const r2 = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(r2.stopped, /port 9000 is used by java\.exe \(PID 4242\), not by EasyMed/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('the node.exe on port 9000 runs a program outside the chosen folder: shown, never stopped (I2)', async () => {
  const w = await world();
  try {
    const elsewhere = path.join(w.base, 'Other', 'easymed');
    w.oldRuns(4242, { cmd: `"${NODE}" "${elsewhere}\\server\\index.js"` });
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.ok(r.stopped.includes(`runs ${elsewhere}\\server\\index.js, outside the chosen old folder`), r.stopped);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    // its command line unknown (another user's process): never stopped either
    w.oldRuns(4242, { exe: null, cmd: null });
    const r2 = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(r2.stopped, /cannot see what node\.exe \(PID 4242\) runs/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
  } finally { await w.gh.close(); }
});

test('the old folders are listed with their database times and no default answer; a newer other one stops the copy (I2)', async () => {
  const w = await world();
  try {
    const second = fakeOldEasyMed(w.desktop, 'easymed-copy');
    const old = new Date('2026-01-01T10:00:00Z');
    for (const ext of ['', '-wal']) fs.utimesSync(path.join(second.data, 'easymed.db' + ext), old, old);
    let ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '']]);
    const r = await w.run(ui, fakeSys(w));
    assert.match(r.stopped, /"" is not an old EasyMed folder/);
    assert.match(ui.text(), /1\) .*easymed-copy   \(database last changed 2026-01-01/);
    assert.match(ui.text(), /2\) .*easymed\.uz   \(database last changed/);

    // the older copy chosen: after the stop, the newer one in the other folder stops the copy (default)
    w.reset();
    w.oldRuns(4242);
    ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true],
      [/Start EasyMed automatically/, false], [/changed more recently .* than the one in the chosen folder .*easymed-copy/, false]]);
    const r2 = await w.run(ui, fakeSys(w));
    assert.match(r2.stopped, /nothing was copied: run setup again and choose the folder the clinic works in \(.*easymed\.uz\?\)/);
    assert.match(r2.stopped, /Setup stopped the old EasyMed: start it again the old way/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('the PID is checked again just before taskkill: a changed or vanished program is never killed (M2, p7)', async () => {
  const w = await world();
  try {
    const base = () => [[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/Start EasyMed automatically/, false]];
    // it stops answering on 9000 while the questions wait, but still runs (PID reused or hung)
    let ui = scriptedUi([...base(), [/old EasyMed is running/, true]]);
    const yes = ui.yes;
    ui.yes = async (q, o) => { const a = await yes(q, o); if (/old EasyMed is running/.test(q)) w.listener = null; return a; };
    w.oldRuns(4242);
    const r = await w.run(ui, fakeSys(w));
    assert.match(r.stopped, /no longer answers on port 9000 but is still running/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);

    // another program on 9000 by the time of the stop: looked at and asked again
    w.reset();
    w.oldRuns(4242);
    ui = scriptedUi([...base(), [/old EasyMed is running: node\.exe \(PID 4242\)/, true], [/old EasyMed is running: node\.exe \(PID 5151\).*Stop it now/, false]]);
    const yes2 = ui.yes;
    ui.yes = async (q, o) => {
      const a = await yes2(q, o);
      if (/Start EasyMed automatically/.test(q)) { delete w.procs[4242]; w.oldRuns(5151); }
      return a;
    };
    const r2 = await w.run(ui, fakeSys(w));
    assert.match(r2.stopped, /must be stopped so the database is copied safely/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);

    // it stopped by itself: nothing to kill, the copy goes ahead
    w.reset();
    w.oldRuns(4242);
    ui = scriptedUi([...base(), [/old EasyMed is running/, true]]);
    const yes3 = ui.yes;
    ui.yes = async (q, o) => { const a = await yes3(q, o); if (/Start EasyMed automatically/.test(q)) { w.listener = null; w.procs = {}; } return a; };
    const r3 = await w.run(ui, fakeSys(w));
    assert.equal(r3.ok, true, r3.stopped);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ N1: the EasyMed on 9000 must use the chosen database

test('a live EasyMed from another folder (relative server\\index.js) is never stopped: Restart Manager shows it does not use the chosen database (N1, p11)', async () => {
  const w = await world();
  try {
    const oldBefore = treeDigest(w.old.root);
    // node server\index.js started in another folder: the command line alone cannot tell
    w.oldRuns(4242, { holdsDb: false });
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(r.stopped, /the EasyMed on port 9000 does not use the database in .*easymed\.uz: it is node\.exe \(PID 4242\), C:\\Program Files\\nodejs\\node\.exe, command line: node server\\index\.js, started \d{4}-\d\d-\d\d \d\d:\d\d\. No program has the database in .*easymed\.uz open\./);
    assert.match(r.stopped, /Nothing was stopped and nothing was copied\.$/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    assert.deepEqual(w.holderCalls, [path.join(w.old.data, 'easymed.db')], 'asked about exactly the chosen database');
    assert.equal(fs.existsSync(w.L.dataDir), false);
    assert.deepEqual(treeDigest(w.old.root), oldBefore);
    // the chosen database is open in another program: that one is named
    w.reset();
    w.oldRuns(4242, { holdsDb: false });
    w.procs[3131] = { pid: 3131, name: 'DB Browser for SQLite.exe', exe: 'C:\\Tools\\DB Browser for SQLite.exe', cmd: 'dbb "C:\\scans\\a.db"', holdsDb: true };
    const r2 = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(r2.stopped, /does not use the database in .*: it is node\.exe \(PID 4242\).*The database in .*easymed\.uz is open in DB Browser for SQLite\.exe \(PID 3131\)\. /);
    assert.ok(!/C:\\Tools|scans/.test(r2.stopped), 'the other program by its image name only');
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
  } finally { await w.gh.close(); }
});

test('Restart Manager is asked again just before taskkill: a program that let go of the database is not stopped (N1)', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    const ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, false]]);
    const yes = ui.yes;
    ui.yes = async (q, o) => { const a = await yes(q, o); if (/Start EasyMed automatically/.test(q)) w.procs[4242].holdsDb = false; return a; };
    const r = await w.run(ui, fakeSys(w));
    assert.match(r.stopped, /the EasyMed on port 9000 does not use the database in .*easymed\.uz/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    assert.equal(w.holderCalls.length, 2, 'at the question and before taskkill');
    assert.ok(!r.stopped.includes('start it again the old way'), 'nothing was stopped');
  } finally { await w.gh.close(); }
});

test('Restart Manager cannot answer: the start time and the database times are shown, a required y/n, "n" stops (N1)', async () => {
  for (const answer of [false, true]) {
    const w = await world();
    try {
      w.dbHolders = () => null;
      w.oldRuns(4242);
      const ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'],
        [/Windows cannot tell setup which program has the database in .*easymed\.uz open\. The EasyMed on port 9000 is node\.exe \(PID 4242\).*, started \d{4}-\d\d-\d\d \d\d:\d\d\. The chosen folder's database last changed \d{4}-\d\d-\d\d \d\d:\d\d, its -wal \d{4}.*Is this program the EasyMed of/, answer],
        ...(answer ? [[/old EasyMed is running/, true], [/Start EasyMed automatically/, false]] : [])]);
      const r = await w.run(ui, fakeSys(w));
      assert.ok(ui.required.some((q) => /Windows cannot tell setup/.test(q)), 'y or n, no default');
      assert.equal(ui.asked.filter((q) => /Windows cannot tell setup/.test(q)).length, 1, 'asked once for the same program, not again before taskkill');
      if (!answer) {
        assert.match(r.stopped, /setup stops only the EasyMed whose data it copies.*Nothing was stopped and nothing was copied/);
        assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
      } else {
        assert.equal(r.ok, true, r.stopped);
        assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), [['kill', 4242]]);
      }
    } finally { await w.gh.close(); }
  }
});

test('another program holding the old database too: stopped BEFORE the kill, named by its image name only (N1, review r2)', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    w.procs[5555] = { pid: 5555, name: 'DB Browser.exe', exe: 'C:\\x\\db.exe', cmd: 'db.exe "C:\\scans\\Ivanov.db"', holdsDb: true };
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(r.stopped, /^the database in .*easymed\.uz is open in DB Browser\.exe \(PID 5555\) too, not only in the old EasyMed\..*Nothing was stopped and nothing was copied\.$/);
    assert.ok(!/C:\\x|Ivanov|db\.exe "/.test(r.stopped), 'no program path or command line');
    assert.ok(!r.stopped.includes('start it again the old way'));
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), [], 'the clinic is never left without EasyMed for this');
    assert.equal(w.holderCalls.length, 5, 'looked at 5 times ...');
    assert.deepEqual(w.sleeps, [2000, 2000, 2000, 2000], '... 2 s apart (an antivirus scan lets go)');
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('a holder that lets go within a few seconds (an antivirus scan) does not stop setup, before or after the kill (N1)', async () => {
  for (const when of ['before', 'after']) {
    const w = await world();
    try {
      w.oldRuns(4242);
      w.procs[999] = { pid: 999, name: 'MsMpEng.exe', exe: null, cmd: null };
      let scanning = 0;
      w.dbHolders = () => {
        const base = Object.values(w.procs).filter((p) => p.holdsDb).map((p) => p.pid);
        if (scanning > 0) { scanning -= 1; return [...base, 999]; }
        return base;
      };
      if (when === 'before') scanning = 3;
      const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, false]]),
        fakeSys(w, { afterKill: () => { if (when === 'after') scanning = 3; } }));
      assert.equal(r.ok, true, `${when}: ${r.stopped}`);
      assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), [['kill', 4242]], when);
      assert.ok(w.sleeps.filter((ms) => ms === 2000).length >= 3, when);
    } finally { await w.gh.close(); }
  }
});

test('after the stop, a program that keeps the old database open stops the copy (N1)', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    // it opens the database once the old EasyMed is gone (a backup tool started by a watchdog?)
    const sys = fakeSys(w, { afterKill: () => { w.procs[3131] = { pid: 3131, name: 'sqlite3.exe', exe: 'C:\\Tools\\sqlite3.exe', cmd: 'sqlite3', holdsDb: true }; } });
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, false]]), sys);
    assert.match(r.stopped, /the database in .*easymed\.uz is still open in sqlite3\.exe \(PID 3131\)\..*Nothing was copied/);
    assert.ok(!r.stopped.includes('C:\\Tools'));
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), [['kill', 4242]]);
    assert.equal(fs.existsSync(w.L.dataDir), false);
    assert.match(r.stopped, /Setup stopped the old EasyMed: start it again the old way/);
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ N2: another Chilla install

/** Another Chilla install (its launcher, a version, its update history), optionally with a database. */
function fakeChilla(dir, { db = false, source = null } = {}) {
  fs.mkdirSync(path.join(dir, 'versions', '1.0.0'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'EasyMed.cmd'), 'rem\r\n');
  state.writeState(path.join(dir, 'data', 'update-state.json'), ST({ installed: { version: '1.0.0', at: '2026-12-20T10:00:00.000Z', ...(source ? { source: { path: source, fingerprint: 'x' } } : {}) } }));
  if (db) fs.writeFileSync(path.join(dir, 'data', 'easymed.db'), Buffer.concat([SQLITE_HEAD, Buffer.from('chilla A')]));
  return dir;
}

test('another Chilla with clinic data (C:\\EasyMed-Chilla, or a Desktop folder): no second install with a stale copy (N2, p3c)', async () => {
  const w = await world();
  try {
    const A = fakeChilla(path.join(w.base, 'Default-Chilla'), { db: true, source: w.old.data });
    const r = await w.run(scriptedUi([]), fakeSys(w), { knownRoots: [A] });
    assert.match(r.stopped, /EasyMed Chilla is already installed in .*Default-Chilla, with clinic data \(data\\easymed\.db\)\. .*give .*Default-Chilla as the install folder\. Nothing was changed\./);
    assert.equal(fs.existsSync(w.root), false);
    assert.deepEqual(w.events, []);
    // a Chilla among the Desktop folders
    const B = fakeChilla(path.join(w.desktop, 'Chilla-B'), { db: true });
    const r2 = await w.run(scriptedUi([]), fakeSys(w));
    assert.ok(r2.stopped.includes(`EasyMed Chilla is already installed in ${B}`), r2.stopped);
    assert.equal(fs.existsSync(w.root), false);
  } finally { await w.gh.close(); }
});

test('an old folder another Chilla already got its data from is never copied again (N2)', async () => {
  const w = await world();
  try {
    // A lost its database, but its history says where its data came from
    const A = fakeChilla(path.join(w.base, 'Default-Chilla'), { db: false, source: w.old.data });
    w.oldRuns(4242);
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w), { knownRoots: [A] });
    assert.ok(r.stopped.startsWith(`this old folder was already moved to ${A} (setup copied its data there on 2026-12-20T10:00:00.000Z)`), r.stopped);
    assert.match(r.stopped, /Nothing was copied\.$/);
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('the other Chilla installs are looked at too when the newest database is checked after the stop (N2)', async () => {
  const w = await world();
  try {
    const A = fakeChilla(path.join(w.base, 'Default-Chilla'));
    w.oldRuns(4242);
    const ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, false],
      [/The database in .*Default-Chilla changed more recently/, false]]);
    const yes = ui.yes;
    ui.yes = async (q, o) => {
      const a = await yes(q, o);
      // A's database appears (somebody started it) after the checks
      if (/Start EasyMed automatically/.test(q)) {
        fs.writeFileSync(path.join(A, 'data', 'easymed.db'), Buffer.concat([SQLITE_HEAD, Buffer.from('chilla A')]));
        const later = new Date(Date.now() + 60000);
        fs.utimesSync(path.join(A, 'data', 'easymed.db'), later, later);
      }
      return a;
    };
    const r = await w.run(ui, fakeSys(w), { knownRoots: [A] });
    assert.match(r.stopped, /nothing was copied: run setup again and choose the folder the clinic works in \(.*Default-Chilla\?\)/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('the install folder: no & ^ % ! or non-English letters, no "." or ".." names (M2)', async () => {
  const w = await world();
  try {
    for (const root of ['C:\\a&b', 'C:\\a^b', 'C:\\a%b%', 'C:\\a!b', 'C:\\Клиника', 'C:\\x\\..\\y', 'C:\\x.\\y']) {
      const r = await runSetup({ updater: UPDATER, ui: scriptedUi([]), sys: fakeSys(w), root });
      assert.match(r.stopped, /cannot be the install folder: give a folder like C:\\EasyMed-Chilla\. Its folder names may use only Latin letters \(A-Z\), digits, spaces and \. _ - \( \)/, root);
    }
    assert.deepEqual(w.events, []);
  } finally { await w.gh.close(); }
});

test('the old EasyMed does not stop, or something takes port 9000 at once: nothing copied', async () => {
  const w = await world();
  try {
    const answers = () => [[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, false]];
    w.oldRuns(4242);
    const r = await w.run(scriptedUi(answers()), fakeSys(w, { stubborn: true }));
    assert.match(r.stopped, /did not stop\. Close its window by hand/);
    assert.ok(!r.stopped.includes('start it again the old way'), 'it was not stopped: nothing to start again');
    assert.equal(fs.existsSync(w.L.dataDir), false);

    w.reset();
    w.oldRuns(4242);
    const r2 = await w.run(scriptedUi(answers()), fakeSys(w, { afterKill: () => w.oldRuns(4343) }));
    assert.match(r2.stopped, /the old EasyMed stopped, but node\.exe \(PID 4343\).* took port 9000 at once/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
  } finally { await w.gh.close(); }
});

test('an old EasyMed newer than the release (migrations it does not know): nothing stopped, nothing copied (M7)', async () => {
  const w = await world({ extra: { 'server/db/migrations/001_a.sql': '-- a' } });
  try {
    const mig = path.join(w.old.root, 'server', 'db', 'migrations');
    fs.mkdirSync(mig, { recursive: true });
    fs.writeFileSync(path.join(mig, '001_a.sql'), '-- a');
    fs.writeFileSync(path.join(mig, '002_b.sql'), '-- b');
    w.oldRuns(4242);
    const r = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.equal(r.stopped, 'the old EasyMed is newer than EasyMed Chilla 1.0.0: its database has 1 change(s) that 1.0.0 does not know '
      + `(002_b.sql). Publish a Chilla release that has these migrations. Setup stopped before copying, so ${w.root} holds no clinic `
      + `data yet: delete the folder ${w.root}, then run setup again. Do not start ${w.root}\\EasyMed.cmd: with no data it would `
      + 'create a new, empty database.');
    assert.deepEqual(w.events.filter((e) => e[0] === 'kill'), []);
    assert.equal(fs.existsSync(w.L.dataDir), false);
    // what the message says is true: a release with 002_b.sql alone does not help this folder (step 2 kept 1.0.0) ...
    w.publish('1.1.0', { extra: { 'server/db/migrations/001_a.sql': '-- a', 'server/db/migrations/002_b.sql': '-- b' } });
    w.reset();
    w.oldRuns(4242);
    const again = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(w));
    assert.match(again.stopped, /^the old EasyMed is newer than EasyMed Chilla 1\.0\.0/);
    // ... deleting the folder (it has no clinic data) and running setup again does
    assert.equal(fs.existsSync(w.L.dataDir), false);
    fs.rmSync(w.root, { recursive: true });
    w.reset();
    w.oldRuns(4242);
    const fresh = await w.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true],
      [/Start EasyMed automatically/, false]]), fakeSys(w));
    assert.equal(fresh.ok, true, fresh.stopped);
    assert.equal(fresh.version, '1.1.0');
    fs.rmSync(w.root, { recursive: true });
    w.publish('1.0.0', { extra: { 'server/db/migrations/001_a.sql': '-- a' } });
    // the same migrations: copied
    fs.rmSync(path.join(mig, '002_b.sql'));
    w.reset();
    const r2 = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r2.ok, true, r2.stopped);
  } finally { await w.gh.close(); }
});

test('a copy that fails midway leaves no data\\ at all; the next run copies cleanly', async () => {
  const w = await world();
  try {
    const oldBefore = treeDigest(w.old.root);
    let n = 0;
    const copyFile = (a, b, mode) => {
      n += 1;
      if (n === 3) {
        fs.writeFileSync(b, 'half a file');
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return fs.copyFileSync(a, b, mode);
    };
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w), { copyFile });
    assert.match(r.stopped, /the copy failed \(ENOSPC\)\. Nothing was put into .*the old folder is unchanged/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
    assert.equal(fs.existsSync(path.join(w.root, STAGING)), false);
    assert.deepEqual(treeDigest(w.old.root), oldBefore);
    assert.equal(fs.existsSync(path.join(w.startupDir, STARTER)), false, 'the autostart answers are applied only after the copy');

    w.reset();
    const r2 = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r2.ok, true, r2.stopped);
    assert.equal(r2.copied, true);
    assert.equal(sha(w.L.dbFile), sha(path.join(w.old.data, 'easymed.db')));
    assert.equal(state.readState(w.L.stateFile).installed.sha256, sha(w.L.dbFile), 'M1: the copy\'s sha256 is recorded');
  } finally { await w.gh.close(); }
});

test('a staging folder left by a killed setup is replaced, never used', async () => {
  const w = await world();
  try {
    w.mark();
    const staging = path.join(w.root, STAGING);
    fs.mkdirSync(path.join(staging, 'storage'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'easymed.db'), 'a partial copy');
    fs.writeFileSync(path.join(staging, 'storage', 'stray.txt'), 'x');
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(sha(w.L.dbFile), sha(path.join(w.old.data, 'easymed.db')));
    assert.equal(fs.existsSync(path.join(w.L.dataDir, 'storage', 'stray.txt')), false);
  } finally { await w.gh.close(); }
});

test('the old database changing during the copy: nothing is put in place', async () => {
  const w = await world();
  try {
    const copyFile = (a, b, mode) => {
      fs.copyFileSync(a, b, mode);
      if (path.basename(a) === 'easymed.db-wal') fs.appendFileSync(a, 'a write after the copy');   // someone still writes
    };
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w), { copyFile });
    assert.match(r.stopped, /the old database changed while it was copied/);
    assert.equal(fs.existsSync(w.L.dataDir), false);
    assert.equal(fs.existsSync(path.join(w.root, STAGING)), false);
  } finally { await w.gh.close(); }
});

test('refused old folders: not enough space, a link inside, an incomplete copy, an updater\'s data folder, not a database', async () => {
  const cases = [
    ['space', { freeBytes: () => 1000 }, null, /not enough disk space for the copy/],
    ['link', {}, (w) => fs.symlinkSync(tmpDir('chilla-elsewhere-'), path.join(w.old.data, 'storage', 'Ivanov scans'), 'junction'),
      /contains 1 link\(s\) or special file\(s\) \(in the folder storage\)/],
    ['short', { copyFile: (a, b, m) => { fs.copyFileSync(a, b, m); if (/logo\.png$/.test(a)) fs.truncateSync(b, 10); } }, null,
      /a copied file in the folder storage is incomplete/],
    ['state', {}, (w) => fs.writeFileSync(path.join(w.old.data, 'update-state.json'), '{}'), /holds update-state\.json: that is the data folder of a self-updating install/],
    ['notdb', {}, (w) => fs.writeFileSync(path.join(w.old.data, 'easymed.db'), 'PK not a database'), /is empty or not a SQLite database/],
  ];
  for (const [name, extra, prep, re] of cases) {
    const w = await world();
    try {
      if (prep) prep(w);
      const oldBefore = treeDigest(w.old.root);
      const r = await w.run(scriptedUi(QUIET()), fakeSys(w), extra);
      assert.equal(r.ok, false, name);
      assert.match(r.stopped, re, name);
      assert.ok(!/Ivanov|logo\.png/.test(r.stopped), `${name}: no file names on the screen`);
      assert.equal(fs.existsSync(w.L.dataDir), false, name);
      assert.deepEqual(treeDigest(w.old.root), oldBefore, name);
    } finally { await w.gh.close(); }
  }
});

test('plain file copies carry a WAL database whose program was killed (no SQLite in setup)', async () => {
  const w = await world();
  try {
    // a real database in WAL mode, its writer killed like taskkill /F: the rows are only in -wal
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(path.join(w.old.data, 'easymed.db' + ext), { force: true });
    const sqlitePath = createRequire(import.meta.url).resolve('better-sqlite3');
    const script = `const D = require(process.argv[1]); const db = new D(process.argv[2]);
      db.pragma('journal_mode = WAL'); db.pragma('wal_autocheckpoint = 0');
      db.exec('CREATE TABLE visits (id INTEGER PRIMARY KEY, note TEXT)');
      const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
      for (let i = 0; i < 50; i += 1) ins.run('synthetic ' + i);
      process.kill(process.pid, 'SIGKILL');`;
    spawnSync(process.execPath, ['-e', script, sqlitePath, path.join(w.old.data, 'easymed.db')]);
    assert.ok(fs.statSync(path.join(w.old.data, 'easymed.db-wal')).size > 0, 'the writer left its -wal');
    const oldBefore = treeDigest(w.old.root);
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.deepEqual(treeDigest(w.old.root), oldBefore);
    const db = new Database(w.L.dbFile, { readonly: true });
    try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM visits').get().n, 50); } finally { db.close(); }
  } finally { await w.gh.close(); }
});

// ------------------------------------------------------------------ the old EasyMed must not come back (I1)

test('autostart answered "no": loud closing warnings; the answers are y/n with no default (I1 a, p1)', async () => {
  const w = await world();
  try {
    fs.mkdirSync(w.startupDir);
    fs.writeFileSync(path.join(w.startupDir, 'easymed.cmd'), `cd /d ${w.desktop}\\easymed.uz\r\ncall start-easymed.bat\r\n`);
    const ui = scriptedUi([...QUIET(), [/"easymed\.cmd" in the Startup folder starts the old EasyMed/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.ok(fs.existsSync(path.join(w.startupDir, 'easymed.cmd')));
    assert.equal(fs.existsSync(path.join(w.startupDir, STARTER)), false);
    assert.equal(ui.required.length, 2);
    assert.ok(r.warnings.some((t) => /Startup entry "easymed\.cmd" was kept: after the next restart the OLD EasyMed starts too/.test(t)));
    assert.ok(r.warnings.some((t) => /does NOT start by itself with Windows/.test(t)));
    assert.match(ui.text(), /IMPORTANT - still to do by hand:/);
  } finally { await w.gh.close(); }
});

test('a Startup entry inside the old folder that is not its starter: shown and kept, never offered for moving (M12)', async () => {
  const w = await world();
  try {
    fs.mkdirSync(w.startupDir);
    const backup = Buffer.from(`\0${w.old.root}\\tools\\backup.cmd\0`, 'utf16le');
    fs.writeFileSync(path.join(w.startupDir, 'backup.lnk'), backup);
    const ui = scriptedUi(QUIET());   // no question about it
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.ok(fs.existsSync(path.join(w.startupDir, 'backup.lnk')));
    assert.ok(ui.text().includes(`Kept "backup.lnk": it runs ${w.old.root}\\tools\\backup.cmd inside the old EasyMed folder`));
    assert.ok(r.warnings.some((t) => /Check the Startup entry "backup\.lnk" by hand/.test(t)));
  } finally { await w.gh.close(); }
});

test('a rerun still knows the old folder from installed.source: its Startup entries are recognised (M8)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    fs.writeFileSync(path.join(w.startupDir, 'backup.lnk'), Buffer.from(`\0${w.old.root}\\tools\\backup.cmd\0`, 'utf16le'));
    w.reset();
    const ui = scriptedUi([[/Telegram is already set up/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.ok(ui.text().includes(`Kept "backup.lnk": it runs ${w.old.root}\\tools\\backup.cmd inside the old EasyMed folder`), ui.text());
  } finally { await w.gh.close(); }
});

test('port 9000 busy again at the start after the copy: stopped, the process named, the copy called outdated (I1 b, p2)', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    const ui = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true], [/Start EasyMed automatically/, true]]);
    const r = await w.run(ui, fakeSys(w, { afterKill: () => {} }), {
      freeBytes: () => { setImmediate(() => w.oldRuns(4545)); return 1e12; },   // the old EasyMed comes back during the copy
    });
    assert.equal(r.ok, false);
    assert.match(r.stopped, /port 9000 is in use again: node\.exe \(PID 4545\).*the copy in .*data is outdated from now on/);
    assert.ok(!w.events.some((e) => e[0] === 'start'));
  } finally { await w.gh.close(); }
});

test('the program answering /api/health must be this install\'s node.exe (I1 c)', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w, { onStart: () => w.oldRuns(8888) }));
    assert.match(r.stopped, /something answers on port 9000, but it is not EasyMed Chilla from .*EasyMed-Chilla \(node\.exe \(PID 8888\)/);
    assert.ok(fs.existsSync(w.L.dbFile), 'the data stays in place');
  } finally { await w.gh.close(); }
});

const KEEP = /^Keep Chilla's data as it is and leave those newer changes out\?$/;
const WENT_BACK = (w) => `The old EasyMed's database changed after setup copied it on 2026-12-22T09:00:00.000Z, or the old EasyMed is running `
  + `again. Chilla in ${w.root} still has the copy from 2026-12-22T09:00:00.000Z. Anything entered in the old EasyMed since then is NOT in Chilla.`;
const SAFE_ANSWER = (since) => `If nobody entered anything in the old EasyMed since ${since} (it was only opened, or the program on `
  + 'port 9000 is EasyMed Chilla itself), answer y: nothing is lost. Answer n only if new work exists in the old EasyMed and none, '
  + 'or less, in Chilla. Either way setup deletes nothing.';
const NOTHING_CHANGED = 'Setup changed nothing. To set up again from the old EasyMed\'s current data, follow docs/RELEASING.md section '
  + '\'Set up again after going back\'.';

/** Everything a rerun could change: the install folder (but setup's own log) and the Startup folder. */
function installDigest(w) {
  const files = (dir) => (fs.existsSync(dir) ? treeDigest(dir).filter((e) => !e.startsWith(`${SETUP_LOG}:`)) : null);
  return JSON.stringify({ root: files(w.root), startup: files(w.startupDir) });
}

test('the copy\'s source is recorded; a rerun with the old database unchanged and the old EasyMed not running asks nothing (I1 d)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    const src = state.readState(w.L.stateFile).installed.source;
    assert.equal(src.path, w.old.data);
    w.reset();
    const r = await w.run(scriptedUi([[/Telegram is already set up/, false]]), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.deepEqual(r.warnings, []);
  } finally { await w.gh.close(); }
});

test('a rerun after going back to the old EasyMed (its database changed): asked first, "n" stops with nothing changed (review 1)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    fs.appendFileSync(path.join(w.old.data, 'easymed.db-wal'), 'the old EasyMed ran again');
    w.reset();
    const before = installDigest(w);
    const requests = w.gh.state.requests.length;
    const ui = scriptedUi([[KEEP, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.stopped, NOTHING_CHANGED);
    assert.deepEqual(ui.required, [ui.asked[0]], 'a required y/n, no default, and the first question');
    assert.deepEqual(ui.defaults, []);
    assert.ok(ui.said.includes(WENT_BACK(w)), ui.text());
    assert.ok(ui.said.some((t) => t.includes(`${path.join(w.old.data, 'easymed.db')} has changed since the copy.`)), ui.text());
    // under the banner, before the question: when "y" is the safe answer (docs re-review N1)
    const hint = ui.said.indexOf(SAFE_ANSWER('2026-12-22T09:00:00.000Z'));
    assert.ok(hint > ui.said.indexOf(WENT_BACK(w)), ui.text());
    assert.equal(ui.said[hint - 1], '!'.repeat(72), 'right under the closing bar');
    assert.equal(installDigest(w), before, 'nothing written');
    assert.deepEqual(w.events, [], 'nothing started, stopped or opened');
    assert.equal(w.gh.state.requests.length, requests, 'nothing fetched');
  } finally { await w.gh.close(); }
});

test('a rerun after going back to the old EasyMed: "y" records the new fingerprint with acceptedAt and asks again only after a new change (review 1)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    const first = state.readState(w.L.stateFile).installed;
    fs.appendFileSync(path.join(w.old.data, 'easymed.db-wal'), 'the old EasyMed ran again');
    w.reset();
    let r = await w.run(scriptedUi([[KEEP, true], [/Telegram is already set up/, false]]), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    const kept = state.readState(w.L.stateFile).installed;
    assert.equal(kept.at, first.at, 'still the copy of the first run');
    assert.equal(kept.sha256, first.sha256);
    assert.equal(kept.source.path, w.old.data);
    assert.notEqual(kept.source.fingerprint, first.source.fingerprint);
    assert.equal(kept.source.acceptedAt, '2026-12-22T09:00:00.000Z');
    assert.deepEqual(r.warnings.filter((t) => /has changed since setup copied it/.test(t)), [], 'asked, so not warned again');
    // the same old database: not asked again
    w.reset();
    r = await w.run(scriptedUi([[/Telegram is already set up/, false]]), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    // a new change: asked again, and told when Chilla's data was kept
    fs.appendFileSync(path.join(w.old.data, 'easymed.db-wal'), 'and again');
    w.reset();
    const ui = scriptedUi([[KEEP, false]]);
    r = await w.run(ui, fakeSys(w));
    assert.equal(r.stopped, NOTHING_CHANGED);
    assert.ok(ui.said.some((t) => t.endsWith('has changed again since 2026-12-22T09:00:00.000Z, when Chilla\'s data was kept as it was.')), ui.text());
    assert.ok(ui.said.includes(SAFE_ANSWER(state.readState(w.L.stateFile).installed.source.acceptedAt)), ui.text());
  } finally { await w.gh.close(); }
});

test('a rerun with the old EasyMed running again (section 6.6): asked first; "y" never tells them to close it, "n" changes nothing (review 1)', async () => {
  for (const how of ['by what it runs', 'by the database it has open']) {
    for (const keep of [false, true]) {
      const w = await world();
      try {
        const ui1 = scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/Start EasyMed automatically/, true]]);
        assert.equal((await w.run(ui1, fakeSys(w))).ok, true);
        // back to the old EasyMed: the Startup entry taken out, the old EasyMed started again (its database not written yet)
        fs.rmSync(path.join(w.startupDir, 'EasyMed-Chilla.cmd'));
        w.reset();
        if (how === 'by what it runs') w.oldRuns(4242);
        else w.oldRuns(4242, { cmd: 'node "D:\\elsewhere\\server\\index.js"' });   // judgeOldProcess says no; Restart Manager says it holds the database
        const before = installDigest(w);
        const ui = scriptedUi([[KEEP, keep], [/bot token/, ''], [/Open TCP/, false], [/Start EasyMed automatically/, false]]);
        const r = await w.run(ui, fakeSys(w));
        assert.ok(ui.said.includes(WENT_BACK(w)), `${how} ${keep}: ${ui.text()}`);
        assert.ok(ui.said.some((t) => /^  - The old EasyMed runs now on port 9000: node\.exe \(PID 4242\)/.test(t)), how);
        assert.equal(ui.asked[0].match(KEEP) !== null, true, how);
        assert.deepEqual(w.events.filter((e) => e[0] === 'kill' || e[0] === 'start'), [], `${how} ${keep}: never stopped, never started`);
        if (!keep) {
          assert.equal(r.stopped, NOTHING_CHANGED, how);
          assert.equal(installDigest(w), before, how);
          continue;
        }
        assert.equal(r.ok, true, r.stopped);
        assert.equal(r.started, false);
        assert.equal(state.readState(w.L.stateFile).installed.source.acceptedAt, '2026-12-22T09:00:00.000Z');
        const step8 = r.warnings.filter((t) => /^The old EasyMed is running/.test(t));
        assert.deepEqual(step8, [`The old EasyMed is running (${describeProcess(w.procs[4242])}), so setup did not start EasyMed Chilla and did not `
          + 'stop the old one. Whatever staff enter in the old EasyMed is NOT in Chilla, whose data is the copy from '
          + '2026-12-22T09:00:00.000Z. Setup never closes it for you: close the old EasyMed yourself only once you are sure Chilla\'s '
          + `data is the one to keep, then double-click ${path.join(w.root, 'EasyMed.cmd')}.`], how);
        assert.ok(!r.warnings.some((t) => /Close that program|has changed since setup copied it/.test(t)), r.warnings.join('\n'));
      } finally { await w.gh.close(); }
    }
  }
});

const MAYBE_OLD = (w, proc) => `Port 9000 is used by ${describeProcess(proc, proc.pid)}, so setup did not start EasyMed Chilla. It may be the old `
  + 'EasyMed (or a copy of it), with staff working in it: whatever is entered there is NOT in Chilla, whose data is the '
  + `copy from 2026-12-22T09:00:00.000Z. Setup never closes it for you: close it yourself only once you are sure Chilla's data `
  + `is the one to keep, then double-click ${path.join(w.root, 'EasyMed.cmd')}.`;

test('a rerun with port 9000 held by a program setup cannot rule out as the old EasyMed: asked too, and never "close that program" (security M1, w6, w7)', async () => {
  const cases = [
    // w6: the old EasyMed runs elevated (no command line to see) and Restart Manager cannot say
    ['elevated, Restart Manager cannot say', (w) => { w.procs[4242] = { pid: 4242, name: 'node.exe', exe: null, cmd: null, holdsDb: true }; w.dbHolders = () => null; }],
    // w7: staff run a copy of the old EasyMed from another folder (its own database)
    ['a copy elsewhere', (w) => { w.procs[4242] = { pid: 4242, name: 'node.exe', exe: NODE, cmd: 'node "D:\\copy\\easymed.uz\\server\\index.js"', holdsDb: false }; }],
  ];
  for (const [name, set] of cases) {
    for (const keep of [false, true]) {
      const w = await world();
      try {
        assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
        w.reset();
        w.listener = 4242;
        set(w);
        const proc = w.procs[4242];
        const before = installDigest(w);
        const ui = scriptedUi([[KEEP, keep], [/Telegram is already set up/, false], [/Start EasyMed automatically/, false]]);
        const r = await w.run(ui, fakeSys(w));
        assert.match(ui.asked[0], KEEP, name);
        assert.ok(ui.said.includes(WENT_BACK(w)), `${name}: ${ui.text()}`);
        assert.ok(ui.said.includes(`  - Port 9000 is used by ${describeProcess(proc, 4242)}: it may be the old EasyMed, or a copy of it `
          + '(setup cannot tell for sure).'), `${name}: ${ui.text()}`);
        assert.deepEqual(w.events.filter((e) => e[0] === 'kill' || e[0] === 'start'), [], name);
        if (!keep) {
          assert.equal(r.stopped, NOTHING_CHANGED, name);
          assert.equal(installDigest(w), before, name);
          continue;
        }
        assert.equal(r.ok, true, `${name}: ${r.stopped}`);
        assert.equal(r.started, false);
        assert.deepEqual(r.warnings.filter((t) => t.startsWith('Port 9000 is used by')), [MAYBE_OLD(w, proc)], name);
        assert.ok(!r.warnings.some((t) => /Close that program/.test(t)), r.warnings.join('\n'));
      } finally { await w.gh.close(); }
    }
  }
});

test('a rerun with this install\'s own EasyMed on port 9000, elevated (no command line): known by its database, never asked (docs re-review N1)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    w.reset();
    w.listener = 7000;
    w.procs[7000] = { pid: 7000, name: 'node.exe', exe: null, cmd: null, holdsOurDb: true };
    const ui = scriptedUi([[/Telegram is already set up/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.ok(!ui.asked.some((q) => KEEP.test(q)), 'not asked');
    assert.ok(!ui.said.some((t) => /old EasyMed's database changed|may be the old EasyMed/.test(t)), ui.text());
    assert.ok(ui.said.includes('EasyMed Chilla is already running (PID 7000).'), ui.text());
    assert.deepEqual(r.warnings, []);
    assert.equal(state.readState(w.L.stateFile).installed.source.acceptedAt, undefined);
    assert.ok(w.holderCalls.some((f) => f === w.L.dbFile), 'Restart Manager was asked about this install\'s database');
    // the same program, but Restart Manager cannot say: it may be the old EasyMed, so asked (y is the safe answer)
    w.reset();
    w.listener = 7000;
    w.procs[7000] = { pid: 7000, name: 'node.exe', exe: null, cmd: null, holdsOurDb: true };
    w.dbHolders = () => null;
    const ui2 = scriptedUi([[KEEP, true], [/Telegram is already set up/, false]]);
    assert.equal((await w.run(ui2, fakeSys(w))).ok, true);
    assert.ok(ui2.said.includes(SAFE_ANSWER('2026-12-22T09:00:00.000Z')), ui2.text());
  } finally { await w.gh.close(); }
});

test('a rerun with port 9000 held by another program: not asked, but step 8 still never says "close that program" (security M1)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    w.reset();
    w.listener = 5150;
    w.procs[5150] = { pid: 5150, name: 'httpd.exe', exe: 'C:\\Apache\\bin\\httpd.exe', cmd: 'httpd -k runservice' };
    const r = await w.run(scriptedUi([[/Telegram is already set up/, false]]), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.deepEqual(r.warnings, [MAYBE_OLD(w, w.procs[5150])]);
    // a first run (nothing copied before) keeps the plain advice
    const fresh = await world();
    try {
      fresh.listener = 5150;
      fresh.procs[5150] = w.procs[5150];
      const r2 = await fresh.run(scriptedUi([[/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1']]), fakeSys(fresh));
      assert.match(r2.stopped, /port 9000 is used by httpd\.exe \(PID 5150\), not by EasyMed/);
    } finally { await fresh.gh.close(); }
  } finally { await w.gh.close(); }
});

test('after keeping Chilla\'s data, the question about the old starter says that data is the older copy, kept on purpose (security M3, w9)', async () => {
  const w = await world();
  try {
    assert.equal((await w.run(scriptedUi(NOT_RUNNING()), fakeSys(w))).ok, true);
    // back to the old EasyMed: its starter is in Startup again, and it runs
    fs.writeFileSync(path.join(w.startupDir, 'easymed.cmd'), `cd /d ${w.old.root}\r\ncall start-easymed.bat\r\n`);
    w.reset();
    w.oldRuns(4242);
    const MOVE = /^"easymed\.cmd" in the Startup folder starts the old EasyMed/;
    const ui = scriptedUi([[KEEP, true], [/Telegram is already set up/, false], [MOVE, false], [/Start EasyMed automatically/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    const q = ui.asked.find((x) => MOVE.test(x));
    assert.ok(q.includes('. You chose to keep Chilla\'s data as it is: it is the OLDER copy from 2026-12-22T09:00:00.000Z, kept on '
      + 'purpose, and whatever was entered in the old EasyMed since then is not in it. Move it to '), q);
    assert.ok(ui.required.includes(q));
    assert.ok(fs.existsSync(path.join(w.startupDir, 'easymed.cmd')), 'kept, as answered');
    // without that choice the question stays as it was
    const w2 = await world();
    try {
      fs.mkdirSync(w2.startupDir, { recursive: true });
      fs.writeFileSync(path.join(w2.startupDir, 'easymed.cmd'), `cd /d ${w2.old.root}\r\ncall start-easymed.bat\r\n`);
      const ui2 = scriptedUi([...NOT_RUNNING(), [MOVE, true]]);
      assert.equal((await w2.run(ui2, fakeSys(w2))).ok, true);
      assert.ok(!ui2.asked.find((x) => MOVE.test(x)).includes('You chose to keep'));
    } finally { await w2.gh.close(); }
  } finally { await w.gh.close(); }
});

test('other autostarts of the old EasyMed (Run keys, scheduled tasks, all users) are reported, not changed (I1 e)', async () => {
  const w = await world();
  try {
    w.autostarts = [
      { where: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'EasyMed', text: `cmd /c "${w.old.root}\\start-easymed.bat"`, show: `cmd /c "${w.old.root}\\start-easymed.bat"` },
      { where: 'scheduled task', name: '\\Backup', text: 'C:\\Backup\\run.cmd', show: 'C:\\Backup\\run.cmd' },
    ];
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(r.warnings.filter((t) => /also starts the old EasyMed/.test(t)).length, 1);
    assert.ok(r.warnings.some((t) => t.startsWith('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run: "EasyMed"')));
    assert.ok(!r.warnings.some((t) => /could not check/.test(t)));
  } finally { await w.gh.close(); }
});

test('a part of the autostart check Windows would not show: a closing warning to check it by hand, never a stop (review item 3)', async () => {
  const cases = [
    ['scheduled tasks only', (w) => { w.unchecked = ['tasks']; }, /^Setup could not check the scheduled tasks \(Task Scheduler\): check by hand that nothing there starts the old EasyMed/],
    ['the Run keys and the all-users Startup folder', (w) => { w.unchecked = ['startup', 'run']; },
      /^Setup could not check the Run entries in the registry \(Task Manager, Startup apps\), the Startup folder of all users: check by hand/],
    ['it throws', (w) => { w.otherAutostarts = () => { throw new Error('powershell gone'); }; },
      /^Setup could not check the Run entries in the registry \(Task Manager, Startup apps\), the scheduled tasks \(Task Scheduler\), the Startup folder of all users: check by hand/],
    ['the old shape (a bare list)', (w) => { w.otherAutostarts = () => []; }, /^Setup could not check the Run entries .*the scheduled tasks .*the Startup folder of all users/],
  ];
  for (const [name, set, want] of cases) {
    const w = await world();
    try {
      set(w);
      w.autostarts = [{ where: 'scheduled task', name: '\\Old', text: `${w.old.root}\\start-easymed.bat`, show: `${w.old.root}\\start-easymed.bat` }];
      const r = await w.run(scriptedUi(QUIET()), fakeSys(w));
      assert.equal(r.ok, true, `${name}: ${r.stopped}`);
      const msgs = r.warnings.filter((t) => /could not check/.test(t));
      assert.equal(msgs.length, 1, name);
      assert.match(msgs[0], want, name);
      assert.match(msgs[0], /or the old EasyMed starts again with Windows\.$/, name);
      // what was read is still reported
      if (!w.otherAutostarts) assert.equal(r.warnings.filter((t) => /"\\Old".*also starts the old EasyMed/.test(t)).length, 1, name);
    } finally { await w.gh.close(); }
  }
});

// ------------------------------------------------------------------ Telegram, proxy

test('a token or chat id of the wrong shape is not saved', async () => {
  const w = await world();
  try {
    const ui = scriptedUi([[/bot token/, 'hello'], [/chat id/, '@me'], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/Start EasyMed automatically/, false]]);
    const r = await w.run(ui, fakeSys(w));
    assert.equal(r.ok, true, r.stopped);
    assert.equal(config.readUpdateConfig(w.L.configFile).telegram, null);
    assert.deepEqual(w.sent, []);
  } finally { await w.gh.close(); }
});

test('behind a proxy: asked before the copy, saved after it, the password never shown (M4)', async () => {
  const w = await world();
  try {
    w.oldRuns(4242);
    const env = { HTTPS_PROXY: 'http://clinic:s3cret@10.0.0.1:3128', NODE_USE_ENV_PROXY: '1' };
    let atKill = null;
    const ui = scriptedUi([
      [/bot token/, ''], [/Open TCP/, false], [/Old EasyMed folder/, '1'], [/old EasyMed is running/, true],
      [/through the proxy http:\/\/10\.0\.0\.1:3128\. EasyMed needs it too.*stored in plain text/, true], [/Start EasyMed automatically/, false],
    ]);
    const r = await w.run(ui, fakeSys(w, { onKill: () => { atKill = { left: ui.left.length, setenv: w.events.filter((e) => e[0] === 'setenv').length }; } }), { env });
    assert.equal(r.ok, true, r.stopped);
    assert.deepEqual(atKill, { left: 0, setenv: 0 }, 'asked before the stop, applied after the copy');
    assert.deepEqual(w.events.filter((e) => e[0] === 'setenv'), [
      ['setenv', 'HTTPS_PROXY', env.HTTPS_PROXY], ['setenv', 'NODE_USE_ENV_PROXY', '1'],
    ]);
    assert.ok(!ui.text().includes('s3cret') && !ui.asked.join('\n').includes('s3cret'));
    assert.ok(!fs.readFileSync(path.join(w.root, SETUP_LOG), 'utf8').includes('s3cret'));
  } finally { await w.gh.close(); }
});

test('EasyMed does not answer after the start: reported, the data stays in place', async () => {
  const w = await world();
  try {
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w, { healthy: false }));
    assert.match(r.stopped, /did not answer within 3 minutes/);
    assert.ok(!r.stopped.includes('start it again the old way'));
    assert.ok(fs.existsSync(w.L.dbFile));
  } finally { await w.gh.close(); }
});

test('runSetup needs every updater function it uses', async () => {
  await assert.rejects(() => runSetup({ root: 'C:\\x', updater: {} }), /the updater lacks layout/);
  assert.ok(UPDATER_API.every((k) => typeof UPDATER[k] === 'function'));
});

// ------------------------------------------------------------------ the kit's two keys (release + offline recovery)

test('the kit trusts its release key and its recovery key: a recovery-signed release installs, and setup.log says which key', async () => {
  const { keyRing } = await import('../../server/updater/release-key.js');
  const otherRelease = keys().publicKey;
  // kitRelease signs with this file's privateKey: here that is the kit's RECOVERY key
  const kitKeys = keyRing([{ name: 'release', key: otherRelease }, { name: 'recovery', key: publicKey }]);
  const w = await world();
  try {
    const r = await w.run(scriptedUi(QUIET()), fakeSys(w), { publicKey: kitKeys });
    assert.equal(r.ok, true, r.stopped);
    assert.equal(junction.readCurrent(w.L), '1.0.0');
    assert.match(fs.readFileSync(path.join(w.root, SETUP_LOG), 'utf8'), /setup: release 1\.0\.0: signature verified with the recovery key/);
  } finally { await w.gh.close(); }

  // signed with neither of the kit's keys: nothing is installed
  const w2 = await world();
  try {
    const neither = keyRing([{ name: 'release', key: otherRelease }, { name: 'recovery', key: keys().publicKey }]);
    const r = await w2.run(scriptedUi(QUIET()), fakeSys(w2), { publicKey: neither });
    assert.equal(r.ok, false);
    assert.match(r.stopped, /not signed with the Chilla release key/);
    assert.equal(junction.readCurrent(w2.L), null);
  } finally { await w2.gh.close(); }
});
