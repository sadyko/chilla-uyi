// UPDATER_V1 — one-time setup of the self-updating Chilla install. Started by setup.cmd:
//   node --use-system-ca setup.mjs C:\EasyMed-Chilla [--node-from <node.exe> --node-version v24.x.y]
// (--node-from: the node.exe setup.cmd downloaded and checked in %TEMP%; setup puts it into
// runtime\ only after its checks.) Runs only inside the kit (dist\chilla-setup,
// scripts/make-setup.mjs), where .\updater\ exists.
// This file is the thin shell: the console, the Windows commands and the network. The steps
// themselves are setup-core.mjs (tested with fakes in setup-core.test.js); the exact command
// text is setup-lib.mjs (tested in setup-lib.test.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';
import * as paths from './updater/paths.js';
import * as github from './updater/github.js';
import * as apply from './updater/apply.js';
import * as junction from './updater/junction.js';
import * as state from './updater/state.js';
import * as config from './updater/config.js';
import * as notifyMod from './updater/notify.js';
import * as logMod from './updater/log.js';
import * as tar from './updater/tar.js';
import * as versions from './updater/versions.js';
import * as relinkMod from './updater/relink.js';
import { trustedKeys } from './updater/release-key.js';
import { isRunDirectly } from './updater/run-directly.js';
import { runSetup } from './setup-core.mjs';
import {
  DEFAULT_ROOT, APP_PORT, FIREWALL_RULE, firewallRuleArgs, icaclsArgs, parseWhoamiUser, parseProcesses, parseDbHolders,
  parseAutostarts, psArgs, PS_PROCESSES, PS_EXPLORER_OWNERS, PS_SET_USER_ENV, PS_ELEVATED_NETSH, PS_DB_HOLDERS, PS_AUTOSTARTS,
} from './setup-lib.mjs';

// Windows' own programs by full path: a PATH with Git's usr\bin first must not change them.
const SYS32 = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32');
const exe = (name) => path.join(SYS32, name);
const POWERSHELL = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** System32 PowerShell (-EncodedCommand); values reach the script only through environment variables. */
function ps(command, env = {}, opts = {}) {
  return spawnSync(POWERSHELL, psArgs(command), {
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env }, ...opts,
  });
}

const run = (file, args, opts = {}) => spawnSync(file, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });

/** Files of a Startup folder as text (a .lnk keeps its target as UTF-16). */
/** The files in a Startup folder, or null when it exists but cannot be read (none there: []). */
function startupFolderEntries(dir, where) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return e && e.code === 'ENOENT' ? [] : null; }
  const out = [];
  for (const name of names) {
    try {
      const p = path.join(dir, name);
      if (!fs.lstatSync(p).isFile()) continue;
      const b = fs.readFileSync(p);
      out.push({ where, name, text: b.toString('utf8') + '\n' + b.toString('utf16le'), show: null });
    } catch { /* unreadable: skip */ }
  }
  return out;
}

function realSys() {
  return {
    netstat: () => run(exe('netstat.exe'), ['-ano']).stdout || '',
    processes: () => {
      const r = ps(PS_PROCESSES);
      return r.status === 0 ? parseProcesses(r.stdout) : null;
    },
    // read only: which processes have this file open (Restart Manager); null when it cannot say
    dbHolders: (file) => {
      const r = ps(PS_DB_HOLDERS, { CHILLA_RM_PATH: file }, { timeout: 120000 });
      return r.status === 0 ? parseDbHolders(r.stdout) : null;
    },
    kill: (pid) => spawnSync(exe('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'inherit' }).status === 0,
    firewallRules: () => {
      const r = run(exe('netsh.exe'), ['advfirewall', 'firewall', 'show', 'rule', `name=${FIREWALL_RULE}`, 'verbose']);
      return r.status === 0 ? r.stdout : '';
    },
    // netsh itself, elevated (Windows asks for administrator permission); no script file anywhere
    addFirewallRule: (root) => { ps(PS_ELEVATED_NETSH, { CHILLA_NETSH_ARGS: firewallRuleArgs(root) }, { stdio: 'inherit' }); },
    // the user's environment (HKCU\Environment), read by programs started after the next log-in
    saveUserEnv: (name, value) => ps(PS_SET_USER_ENV, { CHILLA_ENV_NAME: name, CHILLA_ENV_VALUE: value }).status === 0,
    // this account by its SID (whoami), never by a name that could mean another account
    restrictNewRoot: (root) => {
      const sid = parseWhoamiUser(run(exe('whoami.exe'), ['/user', '/fo', 'csv', '/nh']).stdout);
      return Boolean(sid) && run(exe('icacls.exe'), icaclsArgs(root, sid)).status === 0;
    },
    loggedInUsers: () => {
      const r = ps(PS_EXPLORER_OWNERS);
      return r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : null;
    },
    // read only: who else starts programs when Windows starts (setup changes none of them);
    // a part that cannot be read is named in `unchecked`, and setup tells the person to check it
    otherAutostarts: () => {
      const entries = [];
      const unchecked = [];
      const common = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp');
      const inCommon = startupFolderEntries(common, 'the Startup folder of all users');
      if (inCommon) entries.push(...inCommon); else unchecked.push('startup');
      // the Run keys and the scheduled tasks' actions, whole (quoted paths, Cyrillic), as UTF-8 JSON
      const r = ps(PS_AUTOSTARTS, {}, { timeout: 120000 });
      const got = r.status === 0 ? parseAutostarts(r.stdout) : null;
      if (got) { entries.push(...got.entries); unchecked.push(...got.unchecked); } else unchecked.push('run', 'tasks');
      return { entries, unchecked };
    },
    nodeVersion: (file) => {
      const r = run(file, ['--version'], { timeout: 60000 });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    startLauncher: (root) => {
      const launcher = path.join(root, 'EasyMed.cmd');
      spawn(exe('cmd.exe'), ['/d', '/c', `start "EasyMed Chilla" /min "${launcher}"`], {
        cwd: root, detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
      }).unref();
    },
    waitHealthy: async () => {
      const until = Date.now() + 180000;
      while (Date.now() < until) {
        try {
          const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/health`, { signal: AbortSignal.timeout(3000) });
          if (r.ok) return true;
        } catch { /* not yet */ }
        await new Promise((res) => setTimeout(res, 2000));
      }
      return false;
    },
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  };
}

const YES = /^(y|yes|д|да|ha)$/i;
const NO = /^(n|no|н|нет|yo'?q)$/i;

function consoleUi(rl) {
  return {
    say: (text) => console.log(text),
    step: (n, title) => console.log(`\n=== ${n}. ${title} ===`),
    ask: async (q) => (await rl.question(`${q}: `)).trim(),
    // required: no default, asked again until the answer is y or n; def: what Enter means (default no)
    yes: async (q, { required = false, def = false } = {}) => {
      for (;;) {
        const a = (await rl.question(required ? `${q} (y/n): ` : `${q} (y/n) [${def ? 'y' : 'n'}]: `)).trim();
        if (YES.test(a)) return true;
        if (NO.test(a)) return false;
        if (!required && !a) return def === true;
        if (!required) return false;
        console.log('Please type y or n.');
      }
    },
  };
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

async function main() {
  const argv = process.argv.slice(2);
  // Not path.resolve()d here: "C:" would become the current folder. runSetup checks the raw text.
  const root = argv[0] && !argv[0].startsWith('--') ? argv[0] : DEFAULT_ROOT;
  console.log(`EasyMed Chilla setup -> ${root}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const home = os.homedir();
  let r;
  try {
    r = await runSetup({
      root,
      updater: { ...paths, ...github, ...apply, ...junction, ...state, ...config, ...notifyMod, ...logMod, ...tar, ...versions, ...relinkMod },
      repo: config.REPO,
      apiBase: config.GITHUB_API,
      publicKey: trustedKeys(),   // the kit's release + recovery key; runSetup logs which one verified
      ui: consoleUi(rl),
      sys: realSys(),
      env: process.env,
      nodeFrom: argValue(argv, '--node-from'),
      nodeVersion: argValue(argv, '--node-version'),
      searchRoots: [path.join(home, 'Desktop'), path.join(home, 'OneDrive', 'Desktop'), 'C:\\', 'C:\\Program Files', 'D:\\'],
      knownRoots: [DEFAULT_ROOT],
      startupDir: process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : null,
    });
  } finally {
    rl.close();
  }
  if (!r.ok) {
    console.error(`\nSTOPPED: ${r.stopped}`);
    process.exit(1);
  }
  process.exit(0);
}

if (isRunDirectly(process.argv[1], import.meta.url)) {
  main().catch((e) => { console.error(`\nSTOPPED: ${(e && e.stack) || e}`); process.exit(1); });
}
