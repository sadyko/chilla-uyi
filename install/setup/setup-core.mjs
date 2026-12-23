import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  APP_PORT, PORTS, DB_PARTS, FIREWALL_RULE, ROOT_MARK, pidListeningOn, isOldInstall, candidateDirs, startupEntryMatches,
  isOldStarter, isLabForwarderEntry, startupRuns, starterCmd, starterRoot, runtimeNode, firewallRuleMatches, chillaRootOf,
  judgeOldProcess, autostartMentions, AUTOSTART_PARTS, looksLikeBotToken, looksLikeChatId, replayFloor, validRoot, drivePath,
  otherChillaDirs, pathsOverlap, samePath, describeProcess, selfAndParents, maskProxy, proxyHasCredentials,
  looksLikeSqlite, isSetupOwnFile, unknownMigrations,
} from './setup-lib.mjs';

// UPDATER_V1 — the one-time setup of the self-updating Chilla install, step by step.
// setup.mjs (the kit's entry) wires in the real updater, the console, the Windows commands
// and the network; the tests wire in fakes.
//
// Order: every check and every question comes while the old EasyMed still runs. Only then
// is it stopped, its data copied, the autostart and proxy answers applied, and the new
// EasyMed started: the clinic is without EasyMed only for the copy and the first start.
//
// Install folder rules:
//  - Never an EasyMed program folder, never inside one, never overlapping an old EasyMed
//    folder; never a second Chilla next to one that runs or that this user's Startup starts.
//  - setup.cmd writes nothing into it: the first thing written is the folder itself, and a
//    NEW (or empty) folder gets its own permissions (icacls) at once, then the mark
//    .chilla-root. An existing folder that is not empty and has no mark is never used.
//  - Never a second install next to another Chilla that has clinic data.
// Clinic data rules:
//  - The old EasyMed folder is only read, never written, moved or deleted.
//  - The process setup stops is identified first (program file and command line): only a
//    node.exe running server\index.js from the chosen old folder, never EasyMed Chilla; and
//    Windows' Restart Manager must show that this PID has the chosen data\easymed.db open
//    (when it cannot say, the person compares the times). Asked again just before taskkill.
//  - An old folder another Chilla already got its data from is never copied again.
//  - The old data\ is copied into <root>\data.setup-tmp (plain file copies: easymed.db and
//    its -wal/-shm/-journal with everything else, while the old EasyMed is stopped), checked
//    (every size, sha256 of the database files, nothing changed meanwhile, SQLite header),
//    flushed to disk, and only then renamed to <root>\data in ONE step.
//  - An existing data\easymed.db is never overwritten, an existing data\ never merged into,
//    and a database setup placed earlier is never replaced by a new copy.
//  - Nothing is written into data\ before the copy is in place: update-state.json with
//    `installed` (version, time, the copy's sha256, where it came from) and the owner's
//    Telegram settings travel inside the renamed folder.
// No SQLite here: the kit ships no node_modules, so better-sqlite3 is never needed.
// Program rules: a fresh folder gets its first version through stageRelease (signature,
// size, sha256, .staged-ok). A folder with a history is relinked by the updater's own rule
// (relink.js: exactly the version that ran last, never older, never newer); when that
// version's folder is gone, setup offers to fetch EXACTLY that version (signed, through
// stageRelease). Newer versions come only through the updater's switchTo (database copy,
// pending entry).

export const TELEGRAM_API = 'https://api.telegram.org';
export const STAGING = 'data.setup-tmp';
export const STARTER = 'EasyMed-Chilla.cmd';
export const SETUP_LOG = 'setup.log';
// What runSetup needs from the updater (server\updater\*.js; in the kit updater\*.js).
export const UPDATER_API = [
  'layout', 'fetchLatestRelease', 'stageRelease', 'isUsableVersionDir', 'pointCurrent', 'readCurrent', 'listVersions',
  'readState', 'updateState', 'readUpdateConfig', 'writeUpdateConfig', 'notify', 'makeLogger', 'tarCommand', 'compareVersions',
  'relinkPick', 'relinkProblem', 'relinkAdvice', 'stateDamaged', 'fetchReleaseByTag',
];
const MARK_TEXT = 'Made by EasyMed Chilla setup. Setup uses an existing install folder only while this file is in it.\r\n';
const MB = 1024 * 1024;
const COPY_MARGIN = 200 * MB;
const STOP_WAIT_TRIES = 10;
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const PROXY_HINT = 'If this clinic reaches the internet only through a proxy, see README.txt (HTTPS_PROXY).';
// The parts of the old database whose size and time show that the old EasyMed ran again
// after the copy (not -shm: merely opening the database changes it).
const SOURCE_PARTS = ['', '-wal', '-journal'];
// The copied database files flushed to disk before they are put in place.
const SYNC_PARTS = ['', '-wal', '-journal'];

export class SetupStop extends Error {
  constructor(message) { super(message); this.name = 'SetupStop'; }
}
const stop = (msg) => { throw new SetupStop(msg); };
const why = (e) => (e && (e.code || e.message)) || String(e);
const mb = (n) => Math.round(n / MB);
const notThere = (e) => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const pad = (n) => String(n).padStart(2, '0');
const when = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (e) {
    if (notThere(e)) return null;
    throw e;
  }
}

function readHead(file, n = 16) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = fs.readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}

async function sha256(file) {
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

function fsyncFile(file) {
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function defaultFreeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return null; }
}

const proxyOf = (env) => (env && (env.HTTPS_PROXY || env.https_proxy)) || '';
const currentUser = (env) => (env && env.USERNAME ? `${env.USERDOMAIN ? env.USERDOMAIN + '\\' : ''}${env.USERNAME}` : null);
const realOrSelf = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * The whole setup. Never throws on a stop, never exits: returns
 *   { ok:true, version, copied, started, warnings }   or   { ok:false, stopped: <message for the person>, warnings }.
 * warnings: what the person must still do by hand (also shown at the end).
 * @param {object} o
 * @param {string} o.root           the install folder, e.g. C:\EasyMed-Chilla
 * @param {object} o.updater        the UPDATER_API functions
 * @param {string} o.repo, o.apiBase, o.publicKey   where releases come from (setup.mjs: config.js and release-key.js)
 * @param {boolean} [o.allowHttp]   TESTS ONLY (fakeGithub is http); setup.mjs never sets it
 * @param {Function} [o.fetchImpl]  GitHub and Telegram
 * @param {object} o.ui             { say(text), step(n, title), ask(question) -> answer,
 *                                  yes(question, {required, def}) -> boolean (def: the answer to Enter, default no) }
 * @param {object} o.sys            Windows (may be async): netstat(), processes() -> [{pid,name,exe,cmd,started}] | null,
 *                                  dbHolders(file) -> [pid] (who has it open, Restart Manager) | null (cannot say),
 *                                  kill(pid), firewallRules() -> netsh text, addFirewallRule(root), saveUserEnv(name, value),
 *                                  restrictNewRoot(root), loggedInUsers() -> ['DOMAIN\\user'] | null,
 *                                  otherAutostarts() -> { entries: [{where,name,text,show}], unchecked: ['run'|'tasks'|'startup'] },
 *                                  nodeVersion(exe), startLauncher(root),
 *                                  waitHealthy(), sleep(ms)
 * @param {object} [o.env]          USERNAME, USERDOMAIN, HTTPS_PROXY
 * @param {string[]} [o.searchRoots] folders whose children may be an old EasyMed (or another Chilla)
 * @param {string[]} [o.knownRoots] other places a Chilla may be installed (setup.mjs: C:\EasyMed-Chilla)
 * @param {string|null} o.startupDir the Windows Startup folder of this user
 * @param {string} [o.nodeFrom], [o.nodeVersion]  a node.exe setup.cmd downloaded and checked, to put into runtime\
 * @param {number} [o.selfPid]      this process (it may run from <root>\runtime\node.exe)
 * @param {Function} [o.now], [o.freeBytes], [o.copyFile] (tests)
 * @param {string} [o.telegramApi]
 */
export async function runSetup(o) {
  let c;
  try {
    c = context(o);
  } catch (e) {
    if (e instanceof SetupStop) return { ok: false, stopped: e.message, warnings: [] };
    throw e;
  }
  try {
    await checks(c);
    const version = await installProgram(c);
    const telegram = await askTelegram(c);
    await firewall(c);
    const data = await clinicData(c, version);
    const plan = await planAutostart(c, data.oldRoot || null);
    const copied = await switchOver(c, data, version, telegram, plan);
    const started = await start(c, copied);
    closing(c);
    return { ok: true, version, copied, started, warnings: c.warnings };
  } catch (e) {
    const msg = e instanceof SetupStop ? e.message : `unexpected error: ${(e && e.stack) || e}`;
    c.log('setup stopped: ' + (e instanceof SetupStop ? e.message : why(e)));
    const note = c.oldStopped && !c.dataPlaced
      ? '\nSetup stopped the old EasyMed: start it again the old way (start-easymed.bat) until setup is run again.' : '';
    closing(c);
    return { ok: false, stopped: msg + note, warnings: c.warnings };
  }
}

function context(o) {
  const u = o.updater || {};
  const missing = UPDATER_API.filter((k) => typeof u[k] !== 'function');
  if (missing.length) throw new TypeError('runSetup: the updater lacks ' + missing.join(', '));
  if (!validRoot(o.root)) {
    stop(`"${o.root}" cannot be the install folder: give a folder like C:\\EasyMed-Chilla. Its folder names may use only `
      + 'Latin letters (A-Z), digits, spaces and . _ - ( ) (no other letters, no & ^ % !), and a name may not be . or .. or end in a space or a dot.');
  }
  const c = {
    u,
    L: u.layout(o.root),
    repo: o.repo,
    apiBase: o.apiBase,
    // a key ring (release-key.js trustedKeys) tells setup.log which key verified the release
    publicKey: o.publicKey && typeof o.publicKey.withLog === 'function' ? o.publicKey.withLog((m) => c.log('setup: ' + m)) : o.publicKey,
    allowHttp: o.allowHttp === true,
    fetchImpl: o.fetchImpl || globalThis.fetch,
    telegramApi: o.telegramApi || TELEGRAM_API,
    ui: o.ui,
    sys: o.sys,
    env: o.env || {},
    searchRoots: o.searchRoots || [],
    knownRoots: o.knownRoots || [],
    startupDir: o.startupDir || null,
    nodeFrom: o.nodeFrom || null,
    nodeVersion: o.nodeVersion || null,
    selfPid: o.selfPid ?? process.pid,
    now: o.now || (() => new Date()),
    freeBytes: o.freeBytes || defaultFreeBytes,
    copyFile: o.copyFile || fs.copyFileSync,
    candidates: [],
    otherChillas: [],
    early: [],
    file: null,
    oldStopped: false,
    dataPlaced: false,
    rerunSource: null,   // a rerun: installed.source (where setup copied the data from before)
    staleKept: false,    // a rerun after going back to the old EasyMed: the person kept Chilla's data as it is
    warnings: [],
  };
  // setup's own log is beside data\, never in it. Until the install folder exists (it is
  // made only after every check), lines wait here: makeLogger would create the folder.
  c.log = (m) => { if (c.file) c.file(m); else c.early.push(m); };
  return c;
}

const say = (c, text) => c.ui.say(text);
const warn = (c, text) => { c.warnings.push(text); say(c, 'WARNING: ' + text); };
// notify() never throws and never shows the token: a failure is logged as its reason only
const telegramOpts = (c) => ({ fetchImpl: c.fetchImpl, apiBase: c.telegramApi, onFail: (r) => c.log('telegram: ' + r) });

function closing(c) {
  if (!c.warnings.length) return;
  const bar = '!'.repeat(72);
  say(c, `\n${bar}\nIMPORTANT - still to do by hand:`);
  for (const w of c.warnings) say(c, ` - ${w}`);
  say(c, bar);
}

async function listener(c) {
  return pidListeningOn(await c.sys.netstat(), APP_PORT);
}

/** The running programs, or null when Windows does not say. */
async function processes(c) {
  let list = null;
  try { list = await c.sys.processes(); } catch { list = null; }
  return Array.isArray(list) ? list : null;
}
const findProc = (list, pid) => (list || []).find((p) => p.pid === pid) || null;
const sameProc = (p, a) => Boolean(p && a) && p.pid === a.pid && samePath(p.exe, a.exe) && p.cmd === a.cmd;
const isOurs = (c, proc) => Boolean(proc && proc.exe && samePath(proc.exe, runtimeNode(c.L.root)));

/** Does anything of this install run: its node.exe, or a cmd.exe in its EasyMed.cmd or recover.cmd? Unknown = yes. */
async function chillaBusy(c) {
  const list = await processes(c);
  if (!list) return true;
  const launchers = ['EasyMed.cmd', 'recover.cmd'].map((f) => path.join(c.L.root, f).toLowerCase());
  return list.some((p) => p.pid !== c.selfPid
    && (isOurs(c, p) || launchers.some((l) => String(p.cmd || '').toLowerCase().includes(l))));
}

// ------------------------------------------------------------------ 1. checks

async function reachable(c, url) {
  try {
    const r = await c.fetchImpl(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'easymed-chilla-setup' } });
    try { if (r.body && typeof r.body.cancel === 'function') await r.body.cancel(); } catch { /* already read */ }
    return r.status < 500;
  } catch {
    return false;
  }
}

async function checks(c) {
  c.ui.step(1, 'Checks');
  try {
    c.u.tarCommand();
  } catch (e) {
    // the updater unpacks every release with System32 tar.exe (tar.js): without it this PC cannot update
    stop(`cannot update on this PC: ${e.message}. EasyMed unpacks every update with it. Nothing was changed.`);
  }
  if (!c.publicKey) stop('updater\\release-public-key.pem is missing from this setup folder. Nothing was changed.');
  await preflight(c);
  await wentBackToOld(c);
  const proxy = proxyOf(c.env);
  if (proxy) say(c, `Internet through the proxy ${maskProxy(proxy)} (HTTPS_PROXY).`);
  for (const url of [c.apiBase, c.telegramApi]) {
    if (!(await reachable(c, url))) {
      stop(`cannot reach ${url}. Check the internet connection. `
        + (proxy ? `The proxy ${maskProxy(proxy)} is used: check it.` : PROXY_HINT) + ' Nothing was changed.');
    }
  }
  say(c, 'Internet: OK. Release key: OK. tar.exe: OK.');
  await makeRoot(c);
}

/** Everything about this PC that must be right before the first byte is written. Reads only. */
async function preflight(c) {
  const { L } = c;
  // Elevated as another account: the Startup folder, the permissions and the proxy would be that account's.
  const me = currentUser(c.env);
  let users = null;
  try { users = await c.sys.loggedInUsers(); } catch { users = null; }
  if (me && Array.isArray(users) && users.length && !users.some((x) => String(x).toLowerCase() === me.toLowerCase())) {
    stop(`setup runs as the Windows user ${me}, but ${users.join(', ')} is logged in on this PC. Setup sets EasyMed up for `
      + `the user it runs as (the Startup folder, the folder permissions, the proxy): close this window and double-click `
      + `setup.cmd as ${users[0]}, without "Run as administrator" under another account. Nothing was changed.`);
  }
  if (!me || !Array.isArray(users) || !users.length) say(c, 'Note: setup could not check which Windows user is logged in on this PC.');

  // Never into a program folder: an old EasyMed folder (or anything inside one) would get our files.
  for (const d of selfAndParents(L.root)) {
    if (lstatOrNull(path.join(d, 'server', 'index.js'))) {
      stop(`${L.root} ${samePath(d, L.root) ? 'is' : `is inside ${d}, which is`} an EasyMed program folder (it holds `
        + 'server\\index.js). Setup never installs into one: give a new folder such as C:\\EasyMed-Chilla. Nothing was changed.');
    }
  }
  c.candidates = candidateDirs({ roots: c.searchRoots, skip: [L.root] });
  const real = realOrSelf(L.root);
  for (const d of c.candidates) {
    if (pathsOverlap(d, L.root) || pathsOverlap(realOrSelf(d), real)) {
      stop(`the install folder ${L.root} and the old EasyMed folder ${d} overlap (one is inside the other). Give a new `
        + 'folder such as C:\\EasyMed-Chilla. Nothing was changed.');
    }
  }
  // An existing folder is used only when setup made it (its mark) or it is empty.
  const st = lstatOrNull(L.root);
  if (st && (!st.isDirectory() || st.isSymbolicLink())) stop(`${L.root} is not a plain folder. Nothing was changed.`);
  if (st && !lstatOrNull(path.join(L.root, ROOT_MARK))) {
    let names;
    try { names = fs.readdirSync(L.root); } catch (e) { stop(`cannot look into ${L.root} (${why(e)}). Nothing was changed.`); }
    if (names.length) {
      stop(`${L.root} exists and was not made by setup (it has no ${ROOT_MARK}): choose a new or empty folder. Nothing was changed.`);
    }
  }

  // One EasyMed Chilla per PC: two would fight over port 9000, the analyzers and the clinic's data.
  c.otherChillas = otherChillaDirs({ root: L.root, known: c.knownRoots, roots: c.searchRoots });
  for (const d of c.otherChillas) {
    if (lstatOrNull(path.join(d, 'data', 'easymed.db'))) {
      stop(`EasyMed Chilla is already installed in ${d}, with clinic data (data\\easymed.db). Setup does not set up a second `
        + `install next to it: to set that one up again, run setup and give ${d} as the install folder. Nothing was changed.`);
    }
  }
  const procs = await processes(c);
  if (!procs) {
    stop('setup cannot list the programs running on this PC (Windows PowerShell did not answer). Check that Windows PowerShell '
      + 'opens from the Start menu (it may be blocked by a company policy or an antivirus), then run setup again. Nothing was changed.');
  }
  for (const p of procs) {
    if (p.pid === c.selfPid) continue;
    const other = chillaRootOf(p);
    if (other && !samePath(other, L.root)) {
      stop(`EasyMed Chilla from ${other} is running on this PC (${describeProcess(p)}). Setup does not set up a second `
        + `EasyMed Chilla next to it. To set that one up again, run setup and give ${other} as the install folder. Nothing was changed.`);
    }
  }
  if (c.startupDir) {
    let text = null;
    try { text = fs.readFileSync(path.join(c.startupDir, STARTER), 'utf8'); } catch { /* none */ }
    const other = starterRoot(text);
    if (other && !samePath(other, L.root)
      && (lstatOrNull(path.join(other, 'data', 'easymed.db')) || lstatOrNull(path.join(other, 'data', 'update-state.json')))) {
      stop(`this Windows user already starts EasyMed Chilla from ${other} (Startup\\${STARTER}), and that folder has clinic `
        + `data. Setup does not set up a second install: run setup again and give ${other} as the install folder. Nothing was changed.`);
    }
  }
}

/**
 * Is `pid` (on port 9000) this install's own EasyMed? Its node.exe (isOurs), or, when Windows
 * does not show which program it is (elevated, another user's), a process that has this
 * install's data\easymed.db open (Restart Manager).
 */
async function isThisInstall(c, pid, proc) {
  if (!pid) return false;
  if (proc && isOurs(c, proc)) return true;
  if (!lstatOrNull(c.L.dbFile)) return false;
  const holders = await holdersOf(c, c.L.dbFile);
  return Boolean(holders && holders.includes(pid));
}

/**
 * Is `pid` on port 9000 the old EasyMed whose data setup copied (`src`: installed.source)?
 * By what it runs (judgeOldProcess), or because it has that database open (Restart Manager).
 */
async function isOldEasyMed(c, src, pid, proc) {
  if (!pid || (proc && isOurs(c, proc))) return false;
  if (proc && judgeOldProcess(proc, path.win32.dirname(src.path), { pid }).ok) return true;
  const file = path.join(src.path, 'easymed.db');
  if (!lstatOrNull(file)) return false;
  const holders = await holdersOf(c, file);
  return Boolean(holders && holders.includes(pid));
}

/**
 * Port 9000 held by a program setup cannot rule out as an old EasyMed: one it cannot look at,
 * a node.exe whose command line it cannot see (elevated, or another user's), or a node.exe
 * running some folder's server\index.js (a copy of the old EasyMed elsewhere).
 */
function mayBeOldEasyMed(proc) {
  if (!proc) return true;
  if (!/^node\.exe$/i.test(String(proc.name || ''))) return false;
  if (!proc.exe || !proc.cmd) return true;
  return /(^|[\\/"\s])server[\\/]index\.js/i.test(String(proc.cmd));
}

/**
 * A rerun in a folder setup already put the clinic's data into: did the clinic go back to the
 * old EasyMed since (its database changed after the copy, or it runs on port 9000)? Then
 * Chilla's copy is outdated, and the person decides before anything is written or started:
 * keep Chilla's data as it is (the old database's new fingerprint is recorded, with
 * acceptedAt; step 8 never tells them to close the old EasyMed), or stop with nothing changed.
 */
async function wentBackToOld(c) {
  const { L } = c;
  if (!lstatOrNull(L.dbFile) || !lstatOrNull(L.stateFile)) return;
  const s = readStateOrStop(c, 'Nothing was changed.');
  const src = isObj(s.installed) && isObj(s.installed.source) && typeof s.installed.source.path === 'string' ? s.installed.source : null;
  if (!src) return;
  c.rerunSource = { ...src, at: s.installed.at };
  const now = lstatOrNull(src.path) ? partsFingerprint(src.path, SOURCE_PARTS) : null;
  const changed = now !== null && now !== src.fingerprint;
  const pid = await listener(c);
  const proc = pid ? findProc(await processes(c), pid) : null;
  // this install's own EasyMed (also one setup cannot look at): never the old one
  const ours = pid ? await isThisInstall(c, pid, proc) : false;
  const running = pid && !ours ? await isOldEasyMed(c, src, pid, proc) : false;
  // not this install's, not known to be the old EasyMed, but it may be one: asked as well
  const maybe = Boolean(pid) && !ours && !running && mayBeOldEasyMed(proc);
  if (!changed && !running && !maybe) return;
  const at = s.installed.at;
  const bar = '!'.repeat(72);
  say(c, `\n${bar}`);
  say(c, `The old EasyMed's database changed after setup copied it on ${at}, or the old EasyMed is running again. `
    + `Chilla in ${L.root} still has the copy from ${at}. Anything entered in the old EasyMed since then is NOT in Chilla.`);
  if (changed) {
    say(c, `  - ${path.join(src.path, 'easymed.db')} has changed`
      + (src.acceptedAt ? ` again since ${src.acceptedAt}, when Chilla's data was kept as it was.` : ' since the copy.'));
  }
  if (running) say(c, `  - The old EasyMed runs now on port ${APP_PORT}: ${describeProcess(proc, pid)}.`);
  if (maybe) {
    say(c, `  - Port ${APP_PORT} is used by ${describeProcess(proc, pid)}: it may be the old EasyMed, or a copy of it `
      + '(setup cannot tell for sure).');
  }
  say(c, bar);
  // Opening the old EasyMed only to look something up changes its database's time too, and
  // "n" sends the person off to set up again from it: say when "y" is the safe answer.
  say(c, `If nobody entered anything in the old EasyMed since ${src.acceptedAt || at} (it was only opened, or the program on `
    + `port ${APP_PORT} is EasyMed Chilla itself), answer y: nothing is lost. Answer n only if new work exists in the old `
    + 'EasyMed and none, or less, in Chilla. Either way setup deletes nothing.');
  if (!(await c.ui.yes('Keep Chilla\'s data as it is and leave those newer changes out?', { required: true }))) {
    c.log('setup: the old EasyMed ran again after the copy; the person did not keep Chilla\'s data - nothing changed');
    stop('Setup changed nothing. To set up again from the old EasyMed\'s current data, follow docs/RELEASING.md '
      + 'section \'Set up again after going back\'.');
  }
  const acceptedAt = c.now().toISOString();
  try {
    c.u.updateState(L.stateFile, (x) => {
      if (isObj(x.installed)) x.installed.source = { ...src, fingerprint: now ?? src.fingerprint, acceptedAt };
    }, c.log);
  } catch (e) {
    stop(`could not record your answer in data\\update-state.json (${why(e)}). Nothing else was changed; run setup again.`);
  }
  c.staleKept = true;
  c.log(`setup: the old EasyMed ran again after the copy of ${at}; the person kept Chilla's data as it is (acceptedAt ${acceptedAt})`);
}

/**
 * The install folder: made only now. A NEW one (or an existing EMPTY one) gets its own
 * permissions before anything goes in, then the mark .chilla-root (preflight refused any other).
 */
async function makeRoot(c) {
  const { L } = c;
  const mark = path.join(L.root, ROOT_MARK);
  const st = lstatOrNull(L.root);
  if (st && (!st.isDirectory() || st.isSymbolicLink())) stop(`${L.root} is not a plain folder. Nothing was changed.`);
  const fresh = !st || !lstatOrNull(mark);
  if (fresh) {
    if (st && fs.readdirSync(L.root).length) {
      stop(`${L.root} exists and was not made by setup (it has no ${ROOT_MARK}): choose a new or empty folder. Nothing was changed.`);
    }
    if (!st) fs.mkdirSync(L.root, { recursive: true });
    let ok = false;
    try { ok = (await c.sys.restrictNewRoot(L.root)) === true; } catch { ok = false; }
    if (!ok) {
      if (!st) { try { fs.rmdirSync(L.root); } catch { /* not empty after all: leave it */ } }
      stop(`could not set who may change ${L.root} (icacls failed). `
        + (st ? 'Nothing was changed.' : 'Setup removed the new, empty folder; nothing else was changed.'));
    }
    try { fs.writeFileSync(mark, MARK_TEXT); } catch (e) { stop(`could not write ${mark} (${why(e)}). Run setup again.`); }
    say(c, `${st ? 'Prepared the empty folder' : 'Created'} ${L.root}: only this Windows user, the administrators and Windows itself may change it.`);
  }
  c.file = c.u.makeLogger(path.join(L.root, SETUP_LOG), { echo: false });
  for (const m of c.early.splice(0)) c.file(m);
  if (fresh) c.log(`setup: ${st ? 'prepared the empty folder' : 'created'} ${L.root} with its own permissions`);
}

// ------------------------------------------------------------------ 2. the program

function stageText(st, v) {
  const detail = st.detail ? ` (${st.detail})` : '';
  if (st.reason === 'unpack_failed' && /tar\.exe/i.test(String(st.detail))) {
    return `cannot update on this PC: ${st.detail}. The program was not installed.`;
  }
  if (st.reason === 'bad_signature' || st.reason === 'no_key') {
    return `the download of ${v} is not signed with the Chilla release key - not installed.`;
  }
  return `could not install ${v}: ${st.reason}${detail}. The program was not installed.`;
}

async function nodeVersionOf(c, exe) {
  try { return String((await c.sys.nodeVersion(exe)) || '').trim() || null; } catch { return null; }
}

/** The node.exe setup.cmd downloaded and checked (o.nodeFrom) into runtime\: a temp name, checked, then moved in. */
async function installRuntime(c) {
  const dest = runtimeNode(c.L.root);
  if (!c.nodeFrom) {
    if (lstatOrNull(dest)) return;
    stop(`${dest} is missing, and setup was not given a checked node.exe. Start setup by double-clicking setup.cmd `
      + '(it downloads Node.js and checks it), not setup.mjs.');
  }
  const tmp = path.join(path.dirname(dest), 'node.setup-tmp.exe');   // .exe: it is run (--version) before the move
  if (lstatOrNull(dest) && (await chillaBusy(c))) {
    stop(`EasyMed Chilla is running from ${c.L.root}: its runtime\\node.exe cannot be replaced now. Close the EasyMed `
      + 'window, then run setup again.');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.rmSync(tmp, { force: true });
    fs.copyFileSync(c.nodeFrom, tmp);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* next run */ }
    stop(`could not copy node.exe into ${path.dirname(dest)} (${why(e)}).`);
  }
  const got = await nodeVersionOf(c, tmp);
  if (got !== c.nodeVersion) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* next run */ }
    stop(`the copied node.exe reports ${got || 'nothing'}, not ${c.nodeVersion}: not put in place.`);
  }
  for (let i = 1; ; i += 1) {
    try { fs.renameSync(tmp, dest); break; } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= 10) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* next run */ }
        stop(`could not put node.exe into ${path.dirname(dest)} (${why(e)}). Close every EasyMed window, then run setup again.`);
      }
      await c.sys.sleep(200 * i);
    }
  }
  if ((await nodeVersionOf(c, dest)) !== c.nodeVersion) stop(`${dest} does not report ${c.nodeVersion} after the copy.`);
  c.log(`setup: runtime\\node.exe ${c.nodeVersion}`);
  say(c, `Node.js ${c.nodeVersion}: OK.`);
}

/** Install (or keep, or link back) the program; returns the version current points at. */
async function installProgram(c) {
  c.ui.step(2, 'The program');
  const { L, u } = c;
  await installRuntime(c);
  let current = u.readCurrent(L);
  if (current) {
    say(c, `Already installed: ${current}. Keeping it (it updates itself).`);
    if (!u.isUsableVersionDir(path.join(L.versionsDir, current), current)) {
      say(c, `Warning: versions\\${current} has no .staged-ok: it was not installed by the updater.`);
    }
  } else {
    let s;
    try { s = u.readState(L.stateFile, c.log); } catch (e) {
      stop(`cannot read data\\update-state.json (${why(e)}). Nothing was changed.`);
    }
    if (s.pending) {
      stop(`an update from ${s.pending.from} to ${s.pending.to} is not finished in this folder. Double-click EasyMed.cmd `
        + '(it finishes or undoes it) or recover.cmd. Setup changed nothing.');
    }
    // No replay, and no download onto a history: any version seen here means a database that ran.
    // A damaged history (update-state.json and its .bak both unreadable) is a history too.
    const floor = replayFloor({ versions: u.listVersions(L), state: s, compare: u.compareVersions });
    let damaged;
    try { damaged = u.stateDamaged(L.stateFile); } catch { damaged = true; }
    current = floor || damaged ? await relink(c, s, floor, damaged) : await firstVersion(c);
  }
  await installLaunchers(c, current);
  return current;
}

/**
 * current is missing on a folder with a history: the updater's own rule (relink.js) - exactly
 * the version that ran last on this database, never older, never newer. When that version's
 * folder is gone, setup offers to fetch exactly it.
 */
async function relink(c, s, floor, damaged) {
  const { L, u } = c;
  const usable = u.listVersions(L).filter((v) => u.isUsableVersionDir(path.join(L.versionsDir, v), v));
  const r = u.relinkPick({ usable, state: s, stateOk: !damaged });
  const seen = floor ? ` (this folder has seen EasyMed ${floor})` : '';
  if (!r.version && r.reason === 'known_missing') return fetchKnown(c, r.known);
  if (!r.version) {
    stop(`the program link (current) is missing, and ${u.relinkProblem(r)}${seen}. ${u.relinkAdvice(r)} Nothing was changed.`);
  }
  try { u.pointCurrent(L, r.version); } catch (e) {
    stop(`the program link (current) is missing and cannot be made again (${why(e)}). Double-click recover.cmd. Nothing else was changed.`);
  }
  if (u.readCurrent(L) !== r.version) stop('the program link (current) is missing and does not take. Double-click recover.cmd.');
  c.log(`setup: current was missing; linked it back to ${r.version}${seen}`);
  say(c, `The program link (current) was missing: linked it back to ${r.version}, the version that ran here, already in this `
    + 'folder and checked. Newer versions come through EasyMed\'s own updater.');
  return r.version;
}

/**
 * The version that ran last here (`known`) has no usable folder: download exactly it, signed,
 * through stageRelease, and link it. The same version as the database: no switch, no backup.
 */
async function fetchKnown(c, known) {
  const { L, u } = c;
  say(c, `The program link (current) is missing, and the folder of the version that ran last here (${known}) is missing or incomplete.`);
  if (!(await c.ui.yes(`Download exactly EasyMed ${known} from GitHub (signature checked) and link it? Nothing newer or older is installed.`, { def: true }))) {
    stop(`the program link (current) is missing and versions\\${known} is missing or incomplete. Run setup again to fetch exactly `
      + `${known}, or call the developer. Nothing was changed.`);
  }
  const r = await u.fetchReleaseByTag({ repo: c.repo, tag: 'v' + known, apiBase: c.apiBase, fetchImpl: c.fetchImpl, allowHttp: c.allowHttp });
  if (!r.ok && r.reason === 'no_release') {
    stop(`version ${known}'s folder is gone, and ${c.repo} has no release ${known} to fetch it from. Call the developer. Nothing was changed.`);
  }
  if (!r.ok && r.reason === 'bad_tag') {
    stop(`the release v${known} on GitHub does not hold version ${known}: nothing was installed. Call the developer. Nothing was changed.`);
  }
  if (!r.ok) {
    stop(`version ${known}'s folder is gone; setup needs internet to fetch exactly ${known} (${r.reason}). `
      + `Check the internet connection and run setup again. ${PROXY_HINT} Nothing was changed.`);
  }
  if (r.release.version !== known) stop(`GitHub answered with ${r.release.version}, not ${known}: nothing was installed.`);
  fs.mkdirSync(L.versionsDir, { recursive: true });
  const st = await u.stageRelease({
    L, release: r.release, installedVersion: null, publicKey: c.publicKey, fetchImpl: c.fetchImpl, log: c.log, allowHttp: c.allowHttp,
  });
  if (!st.ok) stop(stageText(st, known));
  if (st.version !== known) stop(`the download holds ${st.version}, not ${known}: not linked.`);
  try { u.pointCurrent(L, known); } catch (e) {
    stop(`${known} was downloaded, but the program link (current) cannot be made (${why(e)}).`);
  }
  if (u.readCurrent(L) !== known) stop(`${known} was downloaded, but the program link (current) does not lead to it.`);
  c.log(`setup: current was missing and versions\\${known} was gone; fetched exactly ${known} and linked it`);
  say(c, `Fetched ${known} again (signature checked) and linked it: the same version as the database, nothing is switched.`);
  return known;
}

/** A fresh folder: the latest release, through stageRelease (signature, size, sha256, .staged-ok). */
async function firstVersion(c) {
  const { L, u } = c;
  const r = await u.fetchLatestRelease({ repo: c.repo, apiBase: c.apiBase, fetchImpl: c.fetchImpl, allowHttp: c.allowHttp });
  if (!r.ok) stop(`cannot read the latest release of ${c.repo} (${r.reason}). Nothing was changed.`);
  const v = r.release.version;
  fs.mkdirSync(L.versionsDir, { recursive: true });
  const st = await u.stageRelease({
    L, release: r.release, installedVersion: null, publicKey: c.publicKey, fetchImpl: c.fetchImpl, log: c.log, allowHttp: c.allowHttp,
  });
  if (!st.ok) stop(stageText(st, v));
  try { u.pointCurrent(L, st.version); } catch (e) {
    stop(`${st.version} was downloaded, but the program link (current) cannot be made (${why(e)}).`);
  }
  if (u.readCurrent(L) !== st.version) stop(`${st.version} was downloaded, but the program link (current) does not lead to it.`);
  say(c, `Installed ${st.version} (signature checked).`);
  return st.version;
}

/** EasyMed.cmd and recover.cmd of `version` into the root: never replaced while anything of this install runs. */
async function installLaunchers(c, version) {
  let busy = null;
  for (const f of ['EasyMed.cmd', 'recover.cmd']) {
    const src = path.join(c.L.versionsDir, version, 'install', f);
    const dest = path.join(c.L.root, f);
    let want;
    try { want = fs.readFileSync(src); } catch (e) {
      stop(`versions\\${version}\\install\\${f} cannot be read (${why(e)}): this version cannot be started.`);
    }
    let have = null;
    try { have = fs.readFileSync(dest); } catch (e) { if (!notThere(e)) stop(`cannot read ${dest} (${why(e)}).`); }
    if (have && have.equals(want)) continue;
    // a running cmd.exe reads its batch file as it goes: a changed file under it runs garbage
    if (have && (busy ??= await chillaBusy(c))) {
      say(c, `${f} differs from the one in ${version}, but EasyMed Chilla is running from this folder: not replaced now. `
        + 'Close EasyMed and run setup again to replace it.');
      continue;
    }
    const tmp = `${dest}.setup-tmp`;
    fs.writeFileSync(tmp, want);
    fs.renameSync(tmp, dest);
    c.log(`setup: ${have ? 'replaced' : 'wrote'} ${f} from ${version}`);
  }
}

// ------------------------------------------------------------------ 3. Telegram

/** The owner's bot: tested now, written into data\update.json together with the data (step 7). */
async function askTelegram(c) {
  c.ui.step(3, 'Telegram reports to you');
  if (c.u.readUpdateConfig(c.L.configFile).telegram && !(await c.ui.yes('Telegram is already set up. Change it?'))) {
    say(c, 'Keeping the Telegram settings.');
    return null;
  }
  const token = String(await c.ui.ask('Your bot token from @BotFather (empty = skip)')).trim();
  if (!token) return null;
  const chatId = String(await c.ui.ask('Your chat id')).trim();
  if (!looksLikeBotToken(token) || !looksLikeChatId(chatId)) {
    say(c, 'That does not look like a bot token and chat id. Skipped: run setup again to set it.');
    return null;
  }
  const ok = await c.u.notify({ telegram: { token, chatId } }, 'Chilla: setup is running.', telegramOpts(c));
  say(c, ok ? 'Test message sent.' : 'Test message NOT sent: check the token and chat id, and that you pressed Start in the bot.');
  say(c, 'The Telegram settings are saved together with the clinic data.');
  return { token, chatId };
}

// ------------------------------------------------------------------ 4. firewall

async function firewall(c) {
  c.ui.step(4, 'Firewall (other clinic PCs and the lab analyzers)');
  const node = runtimeNode(c.L.root);
  const rules = async () => { try { return String((await c.sys.firewallRules()) || ''); } catch { return ''; } };
  const text = await rules();
  if (firewallRuleMatches(text, c.L.root)) {
    say(c, 'Firewall rule already there.');
    return;
  }
  if (text.trim()) {
    say(c, `A firewall rule named ${FIREWALL_RULE} exists, but not for ${node} on TCP ${PORTS.join(', ')}: setup adds one `
      + 'for this install (look at the other one in "Windows Defender Firewall with Advanced Security").');
  }
  if (!(await c.ui.yes(`Open TCP ${PORTS.join(', ')} for ${node} in Windows Firewall? Windows will ask for administrator permission.`))) {
    warn(c, `The firewall was not changed: other clinic PCs and the analyzers may not reach EasyMed. Run setup again to add the rule.`);
    return;
  }
  await c.sys.addFirewallRule(c.L.root);
  if (firewallRuleMatches(await rules(), c.L.root)) say(c, 'Firewall rule added.');
  else warn(c, 'The firewall rule was NOT added: other clinic PCs may not reach EasyMed. Run setup again and accept the Windows prompt.');
}

// ------------------------------------------------------------------ 5. clinic data

/** What <root>\data holds now: { exists, names, main (lstat of easymed.db), sides (side files present) }. */
function lookAtData(L) {
  const st = lstatOrNull(L.dataDir);
  if (!st) return { exists: false, names: [], main: null, sides: [] };
  if (!st.isDirectory() || st.isSymbolicLink()) stop(`${L.dataDir} is not a plain folder. Setup does not touch it; look at it by hand.`);
  const names = fs.readdirSync(L.dataDir);
  const main = lstatOrNull(L.dbFile);
  const sides = DB_PARTS.filter((ext) => ext && lstatOrNull(L.dbFile + ext)).map((ext) => 'easymed.db' + ext);
  return { exists: true, names, main, sides };
}

/** data\ for the screen: folder names and a count of files (file names only for the updater's own files). */
function describeData(L, names) {
  const dirs = [];
  const own = [];
  let files = 0;
  for (const n of names) {
    let st = null;
    try { st = fs.lstatSync(path.join(L.dataDir, n)); } catch { /* gone */ }
    if (st && st.isDirectory()) dirs.push(n);
    else if (isSetupOwnFile(n)) own.push(n);
    else files += 1;
  }
  const parts = [];
  if (own.length) parts.push(own.join(', '));
  if (files) parts.push(`${files} other file${files > 1 ? 's' : ''}`);
  if (dirs.length) parts.push(`the folder${dirs.length > 1 ? 's' : ''} ${dirs.slice(0, 5).join(', ')}${dirs.length > 5 ? ', ...' : ''}`);
  return parts.join(' and ');
}

function readStateOrStop(c, what) {
  try { return c.u.readState(c.L.stateFile, c.log); } catch (e) {
    return stop(`cannot read data\\update-state.json (${why(e)}). ${what}`);
  }
}

/** Did setup put a database into this folder before? { at, pending } (pending: the unfinished switch, or null) or null. */
function placedBefore(c) {
  const s = lstatOrNull(c.L.stateFile) ? readStateOrStop(c, 'Nothing was copied or changed.') : null;
  const pending = s && isObj(s.pending) ? s.pending : null;
  if (s && isObj(s.installed)) return { at: s.installed.at, pending };
  try {
    if (fs.readFileSync(path.join(c.L.root, SETUP_LOG), 'utf8').includes('setup: copied ')) return { at: null, pending };
  } catch { /* no log */ }
  return null;
}

/** Does data\backups hold a before-* copy (a database copy made before a switch)? */
function hasBeforeCopy(L) {
  try { return fs.readdirSync(L.backupsDir).some((n) => /^before-/i.test(n)); } catch { return false; }
}

async function clinicData(c, version) {
  c.ui.step(5, 'Clinic data');
  const { L } = c;
  const here = lookAtData(L);
  if (here.main) return keepExisting(c, version, here.main);
  const before = placedBefore(c);
  if (before) {
    const p = before.pending;
    // apply.js (neverRan): the rollback puts the copy from before the switch back only when the
    // new version started (startedAt) or a restore was begun; else it only moves the link back
    const restores = Boolean(p && (p.restore || (!p.neverLinked && p.startedAt)));
    const noCopy = hasBeforeCopy(L) ? '' : ' There is no copy in data\\backups: call the developer.';
    let advice;
    if (restores) {
      advice = 'A switch is pending: double-click recover.cmd first (it puts the copy from before the update back), then check '
        + 'the data. See docs/RELEASING.md section 9.';
    } else if (p) {
      advice = 'A switch is pending, but its new version never started, so recover.cmd puts no copy back: double-click '
        + 'recover.cmd first (it clears the switch), then put a copy back from data\\backups by hand: docs/RELEASING.md section 9.'
        + noCopy;
    } else {
      advice = 'Put a copy back from data\\backups by hand: docs/RELEASING.md section 9. Do not run recover.cmd for this.' + noCopy;
    }
    stop(`the clinic database setup put into ${L.dataDir}${before.at ? ` on ${before.at}` : ''} is gone (data\\easymed.db is `
      + `missing). Everything done in EasyMed Chilla since then is only in that database and its copies. ${advice} `
      + 'Do not copy the old EasyMed\'s data again. Nothing was changed.');
  }
  if (here.sides.length) {
    stop(`${L.dataDir} holds ${here.sides.join(', ')} but no easymed.db. Setup does not copy a database next to them: `
      + 'look at it by hand (copy that folder elsewhere first). Nothing was copied.');
  }
  if (here.names.length) {
    const own = here.names.every(isSetupOwnFile);
    stop(`${L.dataDir} already exists without easymed.db (it holds ${describeData(L, here.names)}). Setup copies the clinic `
      + 'data only into a new data folder and never mixes two. '
      + (own ? 'It holds only the updater\'s own log and settings: move it elsewhere, then run setup again.'
        : 'Move it elsewhere (keep it until you know what it is), then run setup again.') + ' Nothing was copied.');
  }
  const old = await chooseOldFolder(c);
  checkMigrations(c, old, version);
  const approved = await askToStopOld(c, old);
  return { copy: true, old, oldRoot: old.root, approved };
}

/** size + mtime of easymed.db and side files (null = not there). */
function partsFingerprint(dir, parts = DB_PARTS) {
  return parts.map((ext) => {
    const st = lstatOrNull(path.join(dir, 'easymed.db' + ext));
    return st ? `${st.size}:${st.mtimeMs}` : null;
  }).join('|');
}

/** data\easymed.db is already here: never overwritten. Its install history is recorded if setup did not put it there. */
async function keepExisting(c, version, main) {
  const { L, u } = c;
  const s = readStateOrStop(c, 'Nothing was copied or changed.');
  if (!(main.size > 0)) {
    stop(`${L.dbFile} is empty (0 bytes). Setup never copies over a database file: look at data\\backups and restore by hand `
      + '(docs/RELEASING.md). Nothing was copied.');
  }
  let oldRoot = null;
  if (isObj(s.installed)) {
    say(c, `This folder already has its clinic database (put in place by setup on ${s.installed.at}). Nothing is copied, nothing is overwritten.`);
    const src = isObj(s.installed.source) ? s.installed.source : null;
    if (src && typeof src.path === 'string') {
      oldRoot = path.win32.dirname(src.path);
      if (!c.staleKept && lstatOrNull(src.path) && partsFingerprint(src.path, SOURCE_PARTS) !== src.fingerprint) {
        warn(c, `The old EasyMed's database (${src.path}) has changed since setup copied it on ${s.installed.at}: the old `
          + 'EasyMed was started again. Anything entered there since then is NOT in EasyMed Chilla. Make sure the old EasyMed '
          + 'no longer starts (Startup folder, shortcuts, scheduled tasks), and call the developer if staff worked in it.');
      }
    }
  } else {
    say(c, `This folder already has data\\easymed.db (${mb(main.size)} MB, last changed ${when(main.mtime)}), but setup did not put it there.`);
    say(c, 'It may be a new, EMPTY database that EasyMed made when it was started before setup had copied the clinic data.');
    if (!(await c.ui.yes('Keep using this database as it is? (Nothing is copied or overwritten either way.)'))) {
      stop(`nothing was copied or changed. To copy the old EasyMed's data instead, move ${L.dataDir} elsewhere `
        + '(keep it until you have checked it), then run setup again.');
    }
    try {
      u.updateState(L.stateFile, (x) => { if (!isObj(x.installed)) x.installed = { version, at: c.now().toISOString() }; }, c.log);
    } catch (e) {
      stop(`could not record the install in data\\update-state.json (${why(e)}). Nothing else was changed; run setup again.`);
    }
    c.log(`setup: kept the database already in data\\ (installed ${version})`);
  }
  c.dataPlaced = true;
  return { copy: false, oldRoot };
}

function dbTimes(dir) {
  const t = (ext) => lstatOrNull(path.join(dir, 'data', 'easymed.db' + ext));
  const db = t('');
  const wal = t('-wal');
  return `database last changed ${db ? when(db.mtime) : '?'}${wal ? `, its -wal ${when(wal.mtime)}` : ''}`;
}

async function chooseOldFolder(c) {
  const { L } = c;
  const found = c.candidates;
  if (found.length) {
    say(c, 'Old EasyMed folders found (the one the clinic works in now has the newest time):');
    found.forEach((d, i) => say(c, `  ${i + 1}) ${d}   (${dbTimes(d)})`));
  } else {
    say(c, 'No old EasyMed folder was found in the usual places.');
  }
  let answer = String(await c.ui.ask('Old EasyMed folder (a number from the list, or the full path)')).trim();
  answer = answer.replace(/^"(.*)"$/, '$1').trim();
  if (/^\d+$/.test(answer)) answer = found[Number(answer) - 1] || '';
  if (!answer || !drivePath(answer) || !isOldInstall(answer)) {
    stop(`"${answer}" is not an old EasyMed folder (it needs server\\index.js and data\\easymed.db). Nothing was copied.`);
  }
  const root = path.win32.resolve(answer);
  const data = path.join(root, 'data');
  let real;
  try { real = fs.realpathSync(data); } catch (e) { stop(`cannot open ${data} (${why(e)}). Nothing was copied.`); }
  if (pathsOverlap(real, fs.realpathSync(L.root)) || pathsOverlap(root, L.root)) {
    stop(`the old EasyMed folder ${root} and the install folder ${L.root} overlap. Choose another install folder. Nothing was copied.`);
  }
  if (lstatOrNull(path.join(data, 'update-state.json'))) {
    stop(`${data} holds update-state.json: that is the data folder of a self-updating install, not of an old EasyMed. Nothing was copied.`);
  }
  // Another Chilla already got its data from this folder: the clinic works there now.
  for (const other of c.otherChillas) {
    const file = path.join(other, 'data', 'update-state.json');
    let s = null;
    try { s = lstatOrNull(file) ? c.u.readState(file, () => {}) : null; } catch { s = null; }
    const src = s && isObj(s.installed) && isObj(s.installed.source) ? s.installed.source.path : null;
    if (typeof src === 'string' && samePath(src, data)) {
      stop(`this old folder was already moved to ${other}${s.installed.at ? ` (setup copied its data there on ${s.installed.at})` : ''}. `
        + `Since then the clinic's data lives in ${other}, not in ${root}. Run setup with ${other} as the install folder, `
        + 'or call the developer. Nothing was copied.');
    }
  }
  const db = path.join(data, 'easymed.db');
  let head;
  try { head = readHead(db); } catch (e) { stop(`cannot read ${db} (${why(e)}). Nothing was copied.`); }
  if (!looksLikeSqlite(head)) stop(`${db} is empty or not a SQLite database. Nothing was copied.`);
  return { root, data };
}

/** The old program's database must not be newer than the release: every migration it ran must be known to the release. */
function checkMigrations(c, old, version) {
  const list = (dir) => fs.readdirSync(dir).filter((n) => /\.sql$/i.test(n));
  let oldNames;
  try { oldNames = list(path.join(old.root, 'server', 'db', 'migrations')); } catch { return; }
  let newNames = [];
  try { newNames = list(path.join(c.L.versionsDir, version, 'server', 'db', 'migrations')); } catch { /* none: all unknown */ }
  const unknown = unknownMigrations(oldNames, newNames);
  if (unknown.length) {
    stop(`the old EasyMed is newer than EasyMed Chilla ${version}: its database has ${unknown.length} change(s) that ${version} `
      + `does not know (${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ', ...' : ''}). Publish a Chilla release that has `
      + `these migrations. Setup stopped before copying, so ${c.L.root} holds no clinic data yet: delete the folder ${c.L.root}, `
      + `then run setup again. Do not start ${path.join(c.L.root, 'EasyMed.cmd')}: with no data it would create a new, empty database.`);
  }
}

/** Is the old EasyMed running? Then: is it really the chosen folder's, and may setup stop it later (step 7)? */
async function askToStopOld(c, old) {
  const pid = await listener(c);
  if (!pid) {
    say(c, `The old EasyMed is not running (port ${APP_PORT} is free).`);
    return null;
  }
  const proc = findProc(await processes(c), pid);
  const j = judgeOldProcess(proc, old.root, { pid });
  if (!j.ok) stop(`${j.why} Nothing was copied.`);
  const proof = await usesOldDb(c, old, proc);
  if (!(await c.ui.yes(`The old EasyMed is running: ${describeProcess(proc)}. After the last questions setup stops it, `
    + 'copies the data and starts the new EasyMed (staff lose the connection for about a minute). Stop it then?'))) {
    stop('the old EasyMed must be stopped so the database is copied safely. Nothing was copied.');
  }
  return { pid, exe: proc.exe, cmd: proc.cmd, proof };
}

/** Who has `file` open (Restart Manager): the PIDs, or null when Windows cannot say. */
async function holdersOf(c, file) {
  let h = null;
  try { h = await c.sys.dbHolders(file); } catch { h = null; }
  return Array.isArray(h) && h.every(Number.isInteger) ? h : null;
}

const startedText = (proc) => {
  const t = proc && proc.started ? new Date(proc.started) : null;
  return t && !Number.isNaN(t.getTime()) ? `, started ${when(t)}` : '';
};
// Other programs holding the database are named by their image name only: a command line or
// a window title can carry file names. An antivirus scan holds a file for a moment, so other
// holders are looked at again a few times before setup gives up.
const namesOf = (list, pids) => pids.map((p) => `${(findProc(list, p) || {}).name || 'an unknown program'} (PID ${p})`).join(', ');
const HOLD_TRIES = 5;
const HOLD_WAIT_MS = 2000;

/**
 * The PIDs other than `mine` that still have `file` open, after up to HOLD_TRIES looks
 * HOLD_WAIT_MS apart (`first`: the first look). [] = none left. A look Windows cannot answer
 * keeps the previous answer.
 */
async function othersHolding(c, file, first, mine = []) {
  let others = first.filter((p) => !mine.includes(p));
  for (let i = 1; others.length && i < HOLD_TRIES; i += 1) {
    await c.sys.sleep(HOLD_WAIT_MS);
    const h = await holdersOf(c, file);
    if (h) others = h.filter((p) => !mine.includes(p));
  }
  return others;
}

/**
 * Is `proc` (on port 9000) the EasyMed that works in the chosen folder? Its PID must have
 * <old>\data\easymed.db open (Restart Manager), and no other program may hold it too: that
 * is found out here, before the kill, not after it with the clinic already down. When Windows
 * cannot say, the person compares the program's start time with the database's times: a
 * required y/n, "n" stops (asked once per program: `asked` = already answered for this same
 * program). Returns 'held' or 'asked'.
 */
async function usesOldDb(c, old, proc, { asked = false } = {}) {
  const file = path.join(old.data, 'easymed.db');
  const holders = await holdersOf(c, file);
  if (holders && holders.includes(proc.pid)) {
    const others = await othersHolding(c, file, holders, [proc.pid]);
    if (!others.length) return 'held';
    stop(`the database in ${old.root} is open in ${namesOf(await processes(c), others)} too, not only in the old EasyMed. `
      + 'Setup stops the old EasyMed and copies its database only when no other program uses it: close that program '
      + '(or end it in Task Manager, Details tab), then run setup again. Nothing was stopped and nothing was copied.');
  }
  if (holders) {
    const users = holders.length ? ` The database in ${old.root} is open in ${namesOf(await processes(c), holders)}.`
      : ` No program has the database in ${old.root} open.`;
    stop(`the EasyMed on port ${APP_PORT} does not use the database in ${old.root}: it is ${describeProcess(proc)}${startedText(proc)}.${users} `
      + 'Setup stops only the EasyMed whose data it copies: choose the folder that EasyMed works in, or close it by hand, '
      + 'then run setup again. Nothing was stopped and nothing was copied.');
  }
  if (asked) return 'asked';
  c.log('setup: Restart Manager could not say which program has the old database open; the person was asked');
  if (!(await c.ui.yes(`Windows cannot tell setup which program has the database in ${old.root} open. The EasyMed on port ${APP_PORT} `
    + `is ${describeProcess(proc)}${startedText(proc) || ', start time unknown'}. The chosen folder's ${dbTimes(old.root)}. `
    + 'A running EasyMed changes its database while staff work: if that database has not changed since the program started, '
    + `it is probably another EasyMed. Is this program the EasyMed of ${old.root}?`, { required: true }))) {
    stop(`setup stops only the EasyMed whose data it copies. Close the EasyMed on port ${APP_PORT} by hand if it is the old one, `
      + 'or choose the folder it works in, then run setup again. Nothing was stopped and nothing was copied.');
  }
  return 'asked';
}

/** Before the copy: no program may still have the chosen database open (when Windows can say; looked at a few times). */
async function nobodyUsesOldDb(c, old) {
  const file = path.join(old.data, 'easymed.db');
  const holders = await holdersOf(c, file);
  if (!holders) { c.log('setup: Restart Manager could not say whether the old database is still open'); return; }
  const others = await othersHolding(c, file, holders);
  if (others.length) {
    stop(`the database in ${old.root} is still open in ${namesOf(await processes(c), others)}. Setup copies it only `
      + 'when no program uses it: close that program (or end it in Task Manager, Details tab), then run setup again. Nothing was copied.');
  }
}

// ------------------------------------------------------------------ 6. autostart (questions only)

const UNCHECKED_TEXT = {
  run: 'the Run entries in the registry (Task Manager, Startup apps)',
  tasks: 'the scheduled tasks (Task Scheduler)',
  startup: 'the Startup folder of all users',
};

/** Ask everything about autostart and the proxy now; switchOver applies it after the copy. */
async function planAutostart(c, oldRoot) {
  c.ui.step(6, 'Start with Windows');
  const plan = { move: [], keptOld: [], check: [], others: [], starter: null, noStartupDir: false, proxy: null };
  // read only, and it never stops setup: a part Windows would not show becomes a closing warning
  let found = null;
  try { found = await c.sys.otherAutostarts(); } catch { found = null; }
  let others = [];
  let unchecked = [...AUTOSTART_PARTS];
  if (found && Array.isArray(found.entries)) {
    try {
      others = autostartMentions(found.entries, oldRoot);
      unchecked = Array.isArray(found.unchecked) ? AUTOSTART_PARTS.filter((k) => found.unchecked.includes(k)) : [];
    } catch { others = []; }
  }
  if (unchecked.length) {
    plan.others.push(`Setup could not check ${unchecked.map((k) => UNCHECKED_TEXT[k]).join(', ')}: check by hand that nothing `
      + 'there starts the old EasyMed (start-easymed.bat or its folder), or the old EasyMed starts again with Windows.');
  }
  for (const e of others) {
    plan.others.push(`${e.where}: "${e.name}"${e.show ? ` (${String(e.show).slice(0, 200)})` : ''} also starts the old EasyMed. `
      + 'Setup does not change it: remove it by hand, or the old EasyMed starts again with Windows.');
  }
  const dir = c.startupDir;
  if (!dir) {
    plan.noStartupDir = true;
  } else {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* none yet */ }
    for (const n of names) {
      if (n === STARTER || /^desktop\.ini$/i.test(n)) continue;
      const p = path.join(dir, n);
      let bytes;
      try {
        if (!fs.lstatSync(p).isFile()) continue;
        bytes = fs.readFileSync(p);
      } catch { continue; }
      if (isLabForwarderEntry(n, bytes)) {
        say(c, `Kept ${n}: it starts the lab analyzer forwarder.`);
        continue;
      }
      const runs = startupRuns(bytes, oldRoot);
      if (isOldStarter(bytes)) {
        // after "keep Chilla's data" (wentBackToOld): moving it means leaving the newer data in the old EasyMed
        const kept = c.staleKept ? `You chose to keep Chilla's data as it is: it is the OLDER copy from ${c.rerunSource.at}, kept on `
          + 'purpose, and whatever was entered in the old EasyMed since then is not in it. ' : '';
        if (await c.ui.yes(`"${n}" in the Startup folder starts the old EasyMed${runs ? ` (${runs})` : ' (start-easymed.bat)'}. `
          + kept + `Move it to ${path.join(c.L.root, 'old-startup')}, so that only the new EasyMed starts with Windows?`, { required: true })) {
          plan.move.push(p);
        } else {
          plan.keptOld.push(n);
        }
      } else if (startupEntryMatches({ name: n, bytes }, oldRoot)) {
        say(c, `Kept "${n}": it runs ${runs || 'something'} inside the old EasyMed folder, but it is not the old EasyMed's starter.`);
        plan.check.push(`Check the Startup entry "${n}" by hand: it runs ${runs || 'something'} inside the old EasyMed folder.`);
      }
    }
    const starter = path.join(dir, STARTER);
    let have = null;
    try { have = fs.readFileSync(starter, 'utf8'); } catch { /* none */ }
    if (have === starterCmd(c.L.root)) {
      say(c, `EasyMed already starts with Windows (${starter}).`);
      plan.starter = 'have';
    } else {
      const other = starterRoot(have);   // never one with clinic data: preflight stopped on that
      plan.starter = await c.ui.yes(other
        ? `${starter} starts EasyMed Chilla from ${other} (no clinic data there). Start it from ${c.L.root} instead, when this Windows user logs in?`
        : 'Start EasyMed automatically when this Windows user logs in?', { required: true });
    }
  }
  plan.proxy = await askProxy(c);
  return plan;
}

async function askProxy(c) {
  const proxy = proxyOf(c.env);
  if (!proxy) return null;
  const secret = proxyHasCredentials(proxy)
    ? ' The proxy user name and password are then stored in plain text in this Windows user\'s settings (HKCU\\Environment).' : '';
  const yes = await c.ui.yes(`This setup reaches the internet through the proxy ${maskProxy(proxy)}. EasyMed needs it too (updates, `
    + `Telegram). Save HTTPS_PROXY and NODE_USE_ENV_PROXY=1 for this Windows user?${secret}`);
  return yes ? proxy : false;
}

// ------------------------------------------------------------------ 7. switch over

async function switchOver(c, data, version, telegram, plan) {
  c.ui.step(7, data.copy ? 'Stop the old EasyMed, copy the clinic data' : 'Apply the settings');
  let copied = false;
  if (data.copy) {
    await stopOldEasyMed(c, data.old, data.approved);
    await copyData(c, data.old, version, telegram);
    copied = true;
  } else if (telegram) {
    c.u.writeUpdateConfig(c.L.configFile, telegram);
  }
  await applyAutostart(c, plan);
  return copied;
}

/** Stop the old EasyMed, identified again just before taskkill, and make sure it is gone. */
async function stopOldEasyMed(c, old, approved) {
  const pid = await listener(c);
  if (!pid) {
    if (approved && findProc(await processes(c), approved.pid)) {
      stop(`the old EasyMed (PID ${approved.pid}) no longer answers on port ${APP_PORT} but is still running. Close its window `
        + 'by hand, then run setup again. Nothing was copied.');
    }
    say(c, `The old EasyMed is not running (port ${APP_PORT} is free).`);
    return;
  }
  let ok = approved;
  const proc = findProc(await processes(c), pid);
  if (!ok || !sameProc(proc, ok)) {
    // not the program the person agreed to stop: look at it, and ask again
    const j = judgeOldProcess(proc, old.root, { pid });
    if (!j.ok) stop(`${j.why} Nothing was copied.`);
    const proof = await usesOldDb(c, old, proc);
    if (!(await c.ui.yes(`The old EasyMed is running: ${describeProcess(proc)}. Stop it now? Staff lose the connection until the new one starts (about a minute).`))) {
      stop('the old EasyMed must be stopped so the database is copied safely. Nothing was copied.');
    }
    ok = { pid, exe: proc.exe, cmd: proc.cmd, proof };
  }
  // the same PID, the same program file and command line, right before taskkill
  const again = await listener(c);
  const procAgain = findProc(await processes(c), again);
  if (again !== ok.pid || !sameProc(procAgain, ok)) {
    stop(`the program on port ${APP_PORT} changed just before setup stopped it (now: ${again ? describeProcess(procAgain, again) : 'none'}). `
      + 'Nothing was stopped and nothing was copied: run setup again.');
  }
  // and it still has the chosen database open
  await usesOldDb(c, old, procAgain, { asked: ok.proof === 'asked' });
  c.log(`setup: stopping the old EasyMed (PID ${ok.pid})`);
  await c.sys.kill(ok.pid);
  for (let i = 0; ; i += 1) {
    await c.sys.sleep(1500);
    const list = await processes(c);
    const on = await listener(c);
    if (list && !findProc(list, ok.pid) && on !== ok.pid) {
      if (on) {
        stop(`the old EasyMed stopped, but ${describeProcess(findProc(list, on), on)} took port ${APP_PORT} at once: something `
          + 'starts the old EasyMed again (a watchdog or a scheduled task?). Nothing was copied. Remove what starts it, then run setup again.');
      }
      break;
    }
    if (i >= STOP_WAIT_TRIES) {
      stop(`the old EasyMed (PID ${ok.pid}) did not stop. Close its window by hand, then run setup again. Nothing was copied.`);
    }
  }
  c.oldStopped = true;
  await c.sys.sleep(2000);   // Windows releases its file handles
  say(c, 'The old EasyMed is stopped.');
}

/** Every folder and file under root (lstat: links are listed, never followed). */
function scanTree(root) {
  const dirs = [];
  const files = [];
  const links = [];
  let bytes = 0;
  const walk = (rel) => {
    for (const name of fs.readdirSync(rel ? path.join(root, rel) : root)) {
      const r = rel ? path.join(rel, name) : name;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) {
        links.push(r);   // a symlink or a junction
      } else if (st.isDirectory()) {
        dirs.push(r);
        walk(r);
      } else if (st.isFile()) {
        files.push({ rel: r, size: st.size, mtime: st.mtime });
        bytes += st.size;
      } else {
        links.push(r);   // anything else is not copied either
      }
    }
  };
  walk('');
  return { dirs, files, links, bytes };
}

/** Where a file is, for the screen: its top-level folder, never a file name (they can carry patient names). */
function placeOf(rel) {
  const top = String(rel).split(/[\\/]/);
  return top.length > 1 ? `the folder ${top[0]}` : 'the data folder itself';
}

/** Our own folder of an earlier, interrupted copy (copies only: the old folder is never in it). */
async function removeStaging(c, staging) {
  const st = lstatOrNull(staging);
  if (!st) return;
  if (st.isSymbolicLink()) { fs.unlinkSync(staging); return; }
  await fs.promises.rm(staging, { recursive: true, force: true, maxRetries: 3 });
}

/** Newest change of easymed.db or its -wal in a data folder (ms; 0 = none). */
function lastChange(dataDir) {
  return Math.max(0, ...['', '-wal'].map((ext) => {
    const st = lstatOrNull(path.join(dataDir, 'easymed.db' + ext));
    return st ? st.mtimeMs : 0;
  }));
}

/**
 * Once the old EasyMed is stopped, the folder the clinic works in has the newest database: is it
 * the chosen one? Looked at: the other old EasyMed folders and the other Chilla installs.
 */
async function checkNewest(c, old) {
  const mine = lastChange(old.data);
  const other = [...c.candidates, ...c.otherChillas].find((d) => !samePath(d, old.root) && lastChange(path.join(d, 'data')) > mine);
  if (!other) return;
  const at = (ms) => when(new Date(ms));
  if (!(await c.ui.yes(`The database in ${other} changed more recently (${at(lastChange(path.join(other, 'data')))}) than the `
    + `one in the chosen folder ${old.root} (${at(mine)}): the clinic may be working in ${other}. Copy ${old.root} anyway?`))) {
    stop(`nothing was copied: run setup again and choose the folder the clinic works in (${other}?).`);
  }
  c.log(`setup: ${other} has a newer database than ${old.root}; copying ${old.root} as the person chose`);
}

async function copyData(c, old, version, telegram) {
  const { L } = c;
  const staging = path.join(L.root, STAGING);
  await checkNewest(c, old);
  await nobodyUsesOldDb(c, old);
  await removeStaging(c, staging);
  const before = partsFingerprint(old.data);
  const source = partsFingerprint(old.data, SOURCE_PARTS);
  const plan = scanTree(old.data);
  if (plan.links.length) {
    const where = [...new Set(plan.links.map(placeOf))].join(', ');
    stop(`${old.data} contains ${plan.links.length} link(s) or special file(s) (in ${where}): setup does not follow links. `
      + 'Copy that folder by hand. Nothing was copied.');
  }
  const free = c.freeBytes(L.root);
  const need = plan.bytes + COPY_MARGIN;
  if (Number.isFinite(free) && free < need) {
    stop(`not enough disk space for the copy: ${mb(free)} MB free, ${mb(need)} MB needed. Nothing was copied.`);
  }
  say(c, `Copying ${plan.files.length} files (${mb(plan.bytes)} MB) from ${old.data} ...`);
  const changed = 'the old database changed while it was copied: something still uses it (the old EasyMed started another way?). '
    + `Nothing was put into ${L.dataDir}.`;
  let placed = false;
  let dbSha = null;
  try {
    fs.mkdirSync(staging);   // not recursive: it must not exist
    for (const d of plan.dirs) fs.mkdirSync(path.join(staging, d));
    for (const f of plan.files) {
      const to = path.join(staging, f.rel);
      c.copyFile(path.join(old.data, f.rel), to, fs.constants.COPYFILE_EXCL);
      try { fs.utimesSync(to, f.mtime, f.mtime); } catch { /* keeps the copy's own time */ }
    }
    for (const f of plan.files) {
      if (fs.statSync(path.join(staging, f.rel)).size !== f.size) {
        stop(`a copied file in ${placeOf(f.rel)} is incomplete. Nothing was put into ${L.dataDir}.`);
      }
    }
    // on the disk before anything depends on them (a power cut after the rename keeps a whole database)
    for (const ext of SYNC_PARTS) {
      const p = path.join(staging, 'easymed.db' + ext);
      if (lstatOrNull(p)) fsyncFile(p);
    }
    for (const ext of DB_PARTS) {
      const name = 'easymed.db' + ext;
      const src = path.join(old.data, name);
      if (!lstatOrNull(src)) {
        if (lstatOrNull(path.join(staging, name))) stop(changed);
        continue;
      }
      const [a, b] = await Promise.all([sha256(src), sha256(path.join(staging, name))]);
      if (a !== b) stop(changed);
      if (!ext) dbSha = b;
    }
    if (partsFingerprint(old.data) !== before) stop(changed);
    if (!looksLikeSqlite(readHead(path.join(staging, 'easymed.db')))) stop(`the copied easymed.db is not a SQLite database. Nothing was put into ${L.dataDir}.`);
    // The install history and the owner's Telegram settings go in with the database, in the same rename.
    const installed = { version, at: c.now().toISOString(), sha256: dbSha, source: { path: old.data, fingerprint: source } };
    c.u.updateState(path.join(staging, 'update-state.json'), (s) => { s.installed = installed; }, c.log);
    if (telegram) c.u.writeUpdateConfig(path.join(staging, 'update.json'), telegram);
    await placeData(c, staging);
    placed = true;
    c.dataPlaced = true;
  } catch (e) {
    if (e instanceof SetupStop) throw e;
    stop(`the copy failed (${why(e)}). Nothing was put into ${L.dataDir}; the old folder is unchanged.`);
  } finally {
    if (!placed) {
      try { await removeStaging(c, staging); } catch (e) { c.log(`setup: cannot remove ${STAGING} (${why(e)}); the next run does`); }
    }
  }
  c.u.makeLogger(L.logFile, { echo: false })(`setup: installed ${version}; clinic data copied from the old EasyMed (${plan.files.length} files, ${mb(plan.bytes)} MB)`);
  c.log(`setup: copied ${plan.files.length} files (${plan.bytes} bytes) from ${old.data}`);
  say(c, `Copied ${old.data} to ${L.dataDir}. The old folder was not changed.`);
  if (c.oldStopped) say(c, 'Do not start the old EasyMed again: from now on the new one has the clinic\'s data.');
}

/** The checked copy becomes data\ in one rename. data\ may only be an empty folder here (clinicData checked). */
async function placeData(c, staging) {
  const { L } = c;
  try { fs.rmdirSync(L.dataDir); } catch (e) { if (!notThere(e)) throw e; }   // removes an EMPTY folder only
  for (let i = 1; ; i += 1) {
    if (lstatOrNull(L.dataDir)) stop(`${L.dataDir} appeared while the data was copied (is EasyMed Chilla running?). Nothing was put into it.`);
    try {
      fs.renameSync(staging, L.dataDir);
      return;
    } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= 10) throw e;
      await c.sys.sleep(200 * i);   // antivirus still scanning the fresh copy
    }
  }
}

function moveAside(from, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(from);
  let to = path.join(dir, base);
  for (let i = 2; lstatOrNull(to); i += 1) to = path.join(dir, `${base}.${i}`);
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(from);
  }
  return to;
}

/** The autostart and proxy answers of step 6, now that the data is in place (or was already). */
async function applyAutostart(c, plan) {
  const { L } = c;
  for (const p of plan.move) {
    try { say(c, `Moved ${path.basename(p)} to ${moveAside(p, path.join(L.root, 'old-startup'))}`); } catch (e) {
      warn(c, `Could not move ${p} (${why(e)}): take it out of the Startup folder by hand, or the old EasyMed starts again with Windows.`);
    }
  }
  if (plan.keptOld.length) {
    warn(c, `The old EasyMed's Startup entry ${plan.keptOld.map((n) => `"${n}"`).join(', ')} was kept: after the next restart `
      + `the OLD EasyMed starts too, takes port ${APP_PORT}, and staff would work in the old database. Take it out of ${c.startupDir}.`);
  }
  for (const w of [...plan.check, ...plan.others]) warn(c, w);
  if (plan.noStartupDir) {
    warn(c, `The Startup folder of this user is not known: EasyMed does not start with Windows. Put a shortcut to ${path.join(L.root, 'EasyMed.cmd')} there by hand.`);
  } else if (plan.starter === true) {
    const starter = path.join(c.startupDir, STARTER);
    fs.mkdirSync(c.startupDir, { recursive: true });
    fs.writeFileSync(`${starter}.setup-tmp`, starterCmd(L.root));
    fs.renameSync(`${starter}.setup-tmp`, starter);
    say(c, `Added ${starter}`);
  } else if (plan.starter === false) {
    warn(c, `EasyMed Chilla does NOT start by itself with Windows: after every restart double-click ${path.join(L.root, 'EasyMed.cmd')}, or run setup again to add it.`);
  }
  if (plan.proxy) {
    const ok = (await c.sys.saveUserEnv('HTTPS_PROXY', plan.proxy)) && (await c.sys.saveUserEnv('NODE_USE_ENV_PROXY', '1'));
    if (ok) say(c, 'Proxy saved for this Windows user (programs started after the next log-in use it).');
    else warn(c, 'The proxy was NOT saved: EasyMed will not reach GitHub or Telegram until it is set (README.txt).');
  } else if (plan.proxy === false) {
    warn(c, 'The proxy was not saved: EasyMed will not reach GitHub or Telegram until it is set (README.txt).');
  }
}

// ------------------------------------------------------------------ 8. start

async function start(c, copied) {
  c.ui.step(8, 'Start EasyMed');
  const { L, u } = c;
  const pid = await listener(c);
  if (pid) {
    const proc = findProc(await processes(c), pid);
    if (await isThisInstall(c, pid, proc)) {
      say(c, `EasyMed Chilla is already running (PID ${pid}).`);
      return false;
    }
    if (copied) {
      stop(`port ${APP_PORT} is in use again: ${describeProcess(proc, pid)}. Setup stopped the old EasyMed and copied its data; `
        + `if this is the old EasyMed started again, the copy in ${L.dataDir} is outdated from now on: anything entered in it is `
        + `missing from EasyMed Chilla. Close it (and whatever starts it), then double-click ${path.join(L.root, 'EasyMed.cmd')}.`);
    }
    if (c.rerunSource && await isOldEasyMed(c, c.rerunSource, pid, proc)) {
      // never "close it": staff may be working in it, and Chilla's copy is older (wentBackToOld)
      warn(c, `The old EasyMed is running (${describeProcess(proc, pid)}), so setup did not start EasyMed Chilla and did not `
        + `stop the old one. Whatever staff enter in the old EasyMed is NOT in Chilla, whose data is the copy from `
        + `${c.rerunSource.at}. Setup never closes it for you: close the old EasyMed yourself only once you are sure Chilla's `
        + `data is the one to keep, then double-click ${path.join(L.root, 'EasyMed.cmd')}.`);
      return false;
    }
    if (c.rerunSource) {
      // a rerun: whatever it is, it may be the old EasyMed (setup could not tell), so never "close that program"
      warn(c, `Port ${APP_PORT} is used by ${describeProcess(proc, pid)}, so setup did not start EasyMed Chilla. It may be the old `
        + `EasyMed (or a copy of it), with staff working in it: whatever is entered there is NOT in Chilla, whose data is the `
        + `copy from ${c.rerunSource.at}. Setup never closes it for you: close it yourself only once you are sure Chilla's data `
        + `is the one to keep, then double-click ${path.join(L.root, 'EasyMed.cmd')}.`);
      return false;
    }
    warn(c, `Port ${APP_PORT} is used by ${describeProcess(proc, pid)}: setup did not start EasyMed. Close that program, then `
      + `double-click ${path.join(L.root, 'EasyMed.cmd')}.`);
    return false;
  }
  say(c, 'If Windows asks whether node.exe may use the network: click ALLOW.');
  say(c, 'Never click Cancel there: Cancel creates a rule that BLOCKS the other PCs.');
  await c.sys.startLauncher(L.root);
  say(c, `Waiting for http://localhost:${APP_PORT} ...`);
  if (!(await c.sys.waitHealthy())) {
    stop('EasyMed did not answer within 3 minutes. Look at the EasyMed window and data\\update.log.');
  }
  // {ok:true} is not enough: the program answering must be this install's node.exe
  const on = await listener(c);
  const proc = findProc(await processes(c), on);
  if (!isOurs(c, proc)) {
    stop(`something answers on port ${APP_PORT}, but it is not EasyMed Chilla from ${L.root} (${on ? describeProcess(proc, on) : 'no program listens'}). `
      + `Close it, then double-click ${path.join(L.root, 'EasyMed.cmd')}.`);
  }
  const v = u.readCurrent(L);
  await u.notify(u.readUpdateConfig(L.configFile), `Chilla: installed ${v} in ${L.root}.`, telegramOpts(c));
  say(c, `\nDone. EasyMed ${v} is running.`);
  say(c, `Log in at http://localhost:${APP_PORT} and check that patients, the queue and today's visits are there.`);
  say(c, `Then open http://<this PC address>:${APP_PORT} from another clinic PC.`);
  return true;
}
