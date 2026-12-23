import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — the pure parts of the one-time setup (setup-core.mjs), tested on their own,
// and the exact Windows commands setup.mjs runs (tests check their text; nothing here runs them).
// No imports from the updater: in the kit this file sits beside updater\, in the repo it
// does not, so anything the updater knows (version order) is passed in.
export const DEFAULT_ROOT = 'C:\\EasyMed-Chilla';
export const FIREWALL_RULE = 'EasyMed-Chilla';
export const APP_PORT = 9000;
export const PORTS = [APP_PORT, 8001, 2575];   // app, public site, LIS (analyzers)
// The clinic database and its SQLite side files, in the order they are looked at.
export const DB_PARTS = ['', '-wal', '-shm', '-journal'];
// Written into the install folder right after its permissions are set: an existing folder
// without it (and not empty) was not made by setup and is never used.
export const ROOT_MARK = '.chilla-root';
const PLAIN = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
export const isPlainVersion = (v) => typeof v === 'string' && PLAIN.test(v);
const win = path.win32;
const lower = (p) => win.resolve(String(p)).toLowerCase();

/** PID listening on `port` in `netstat -ano` output (IPv4 or [::]), or null. */
export function pidListeningOn(netstatText, port) {
  for (const line of String(netstatText ?? '').split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f[0] === 'TCP' && f[3] === 'LISTENING' && f[1] && f[1].endsWith(':' + port)) return Number(f[4]);
  }
  return null;
}

export function isOldInstall(dir, exists = fs.existsSync) {
  return exists(win.join(dir, 'server', 'index.js')) && exists(win.join(dir, 'data', 'easymed.db'));
}

/** Child folders of `roots` that hold an old EasyMed (server\index.js + data\easymed.db). */
export function candidateDirs({ roots, readdir = (d) => fs.readdirSync(d), exists = fs.existsSync, skip = [] }) {
  const skipped = new Set(skip.map(lower));
  const out = [];
  for (const r of roots) {
    let names = [];
    try { names = readdir(r); } catch { continue; }
    for (const n of names) {
      const d = win.join(r, n);
      if (!skipped.has(lower(d)) && isOldInstall(d, exists)) out.push(d);
    }
  }
  return out;
}

/** dir and its parents, up to the drive root. */
export function selfAndParents(dir) {
  const out = [];
  let d = win.resolve(String(dir));
  for (;;) {
    out.push(d);
    const up = win.dirname(d);
    if (up === d) return out;
    d = up;
  }
}

const textOf = (bytes) => (bytes.toString('utf8') + '\n' + bytes.toString('utf16le')).toLowerCase();

/** A Startup-folder entry that is clearly the old EasyMed's own starter: it runs start-easymed(.bat). */
export function isOldStarter(bytes) {
  return textOf(bytes).includes('start-easymed');
}

/** A Startup-folder entry that starts the old EasyMed (.cmd/.bat text or a .lnk's UTF-16 target). */
export function startupEntryMatches({ bytes }, oldRoot) {
  const hay = textOf(bytes);
  return hay.includes('start-easymed') || Boolean(oldRoot && hay.includes(String(oldRoot).toLowerCase()));
}

/**
 * The lab analyzer forwarder's autostart (LIS-New.lnk, the older LIS-Forwarder.lnk, or a
 * link into a "LIS Forwarder" folder). It is a separate program that must keep starting,
 * even when it lives inside the old EasyMed folder: setup never offers to move it.
 */
export function isLabForwarderEntry(name, bytes) {
  if (/^lis[- _]?(new|forwarder)\b/i.test(String(name))) return true;
  return /lis[- _]?forwarder/.test(textOf(bytes));
}

/** The path inside oldRoot that a Startup entry (text or .lnk) mentions, for the screen; null if none. */
export function startupRuns(bytes, oldRoot) {
  if (!oldRoot) return null;
  const needle = String(oldRoot).toLowerCase();
  for (const text of [bytes.toString('utf8'), bytes.toString('utf16le')]) {
    const at = text.toLowerCase().indexOf(needle);
    if (at >= 0) return text.slice(at).split(/[\0"\r\n<>|]/)[0].trim();
  }
  return null;
}

export function starterCmd(root) {
  return `@echo off\r\nstart "EasyMed Chilla" /min "${win.join(root, 'EasyMed.cmd')}"\r\n`;
}

/** The install folder a Startup\EasyMed-Chilla.cmd (starterCmd) starts, or null. */
export function starterRoot(text) {
  const m = /start\s+"EasyMed Chilla"\s+\/min\s+"([^"]+)\\EasyMed\.cmd"/i.exec(String(text ?? ''));
  return m ? m[1] : null;
}

export const runtimeNode = (root) => win.join(root, 'runtime', 'node.exe');

/**
 * The netsh arguments of the inbound rule: the three ports, for this install's node.exe only.
 * No remoteip and no profile on purpose (the owner's decision): the clinic's tablets may be on
 * Wi-Fi, on another subnet, or on a network Windows has classed as Public, and must still reach
 * EasyMed. The rule is narrowed by program and ports only.
 */
export function firewallRuleArgs(root) {
  return `advfirewall firewall add rule name=${FIREWALL_RULE} dir=in action=allow protocol=TCP `
    + `localport=${PORTS.join(',')} program="${runtimeNode(root)}" enable=yes`;
}

/**
 * Does `netsh advfirewall firewall show rule name=EasyMed-Chilla verbose` show a rule for
 * this install's node.exe on the three ports? The labels are in the Windows language, so
 * only the values are looked for, within one rule block.
 */
export function firewallRuleMatches(text, root) {
  const prog = runtimeNode(root).toLowerCase();
  const portLists = (block) => block.split(/\r?\n/)
    .map((line) => /:\s*(\d+(?:\s*,\s*\d+)*)\s*$/.exec(line))
    .filter(Boolean)
    .map((m) => new Set(m[1].split(',').map((p) => Number(p.trim()))));
  return String(text ?? '').split(/\r?\n[ \t]*\r?\n/).some((block) => {
    const b = block.toLowerCase();
    return b.split(/\r?\n/).some((line) => line.trim().endsWith(prog))
      && /\btcp\b/.test(b)
      && portLists(b).some((set) => PORTS.every((p) => set.has(p)));
  });
}

const SID = /^S-1-\d+(-\d+)+$/;

/**
 * icacls arguments for a NEW install folder: no inherited entries (C:\ lets every
 * authenticated user change files), full control for SYSTEM, Administrators and this user,
 * named by the account's SID (whoami /user), never by a DOMAIN\name that could mean another account.
 */
export function icaclsArgs(root, sid) {
  if (!SID.test(String(sid || ''))) throw new Error('not an account SID: ' + sid);
  return [String(root), '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*${sid}:(OI)(CI)F`];
}

/** The SID in `whoami /user /fo csv /nh` output ("pc1\clinic","S-1-5-21-..."), or null. */
export function parseWhoamiUser(text) {
  const fields = [...String(text ?? '').matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]);
  const sid = fields.length ? fields[fields.length - 1].trim() : '';
  return SID.test(sid) ? sid : null;
}

// PowerShell, run by setup.mjs with System32's powershell.exe (psArgs). Values never go into
// the command text: they come in through environment variables.
/** powershell.exe arguments for a script: -EncodedCommand (UTF-16LE, base64), so no quote or line break is re-parsed. */
export function psArgs(command) {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(String(command), 'utf16le').toString('base64')];
}
const UTF8_OUT = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ';
export const PS_PROCESSES = UTF8_OUT
  + 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine,'
  + "@{n='Started';e={ if ($_.CreationDate) { $_.CreationDate.ToString('o') } }} | ConvertTo-Json -Compress";
export const PS_EXPLORER_OWNERS = UTF8_OUT
  + "Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\" | ForEach-Object { "
  + "$o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; if ($o.User) { $o.Domain + '\\' + $o.User } }";
export const PS_SET_USER_ENV = "[Environment]::SetEnvironmentVariable($env:CHILLA_ENV_NAME, $env:CHILLA_ENV_VALUE, 'User')";
export const PS_ELEVATED_NETSH = "Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\netsh.exe') "
  + '-ArgumentList $env:CHILLA_NETSH_ARGS -Verb RunAs -Wait';

/**
 * Which processes have the file $env:CHILLA_RM_PATH open: Windows' Restart Manager
 * (rstrtmgr.dll: RmStartSession, RmRegisterResources on that one path, RmGetList, and always
 * RmEndSession). Read-only: the file itself is never opened or read. Prints "pids:<a>,<b>"
 * (empty after the colon: nobody); any failure is a non-zero exit (setup then asks the person).
 */
export const PS_DB_HOLDERS = UTF8_OUT + `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ChillaRm {
  [StructLayout(LayoutKind.Sequential)]
  public struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint handle, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint handle);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint handle, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nServices, string[] services);
  [DllImport("rstrtmgr.dll")]
  static extern int RmGetList(uint handle, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  public static int[] Holders(string file) {
    uint h;
    int rc = RmStartSession(out h, 0, new StringBuilder(64));
    if (rc != 0) throw new Exception("RmStartSession " + rc);
    try {
      rc = RmRegisterResources(h, 1, new string[] { file }, 0, null, 0, null);
      if (rc != 0) throw new Exception("RmRegisterResources " + rc);
      uint needed = 0, count = 0, reasons = 0;
      RM_PROCESS_INFO[] info = null;
      for (int i = 0; i < 5; i++) {
        rc = RmGetList(h, out needed, ref count, info, ref reasons);
        if (rc != 234) break;
        count = needed;
        info = new RM_PROCESS_INFO[needed];
      }
      if (rc != 0) throw new Exception("RmGetList " + rc);
      int[] pids = new int[count];
      for (int i = 0; i < count; i++) pids[i] = info[i].Process.dwProcessId;
      return pids;
    } finally {
      RmEndSession(h);
    }
  }
}
'@
if (-not $env:CHILLA_RM_PATH) { throw 'CHILLA_RM_PATH is not set' }
'pids:' + ((@([ChillaRm]::Holders($env:CHILLA_RM_PATH)) | ForEach-Object { [string]$_ }) -join ',')
`;

/** PS_DB_HOLDERS output -> the PIDs ([] = nobody has the file open), or null when it did not answer. */
export function parseDbHolders(text) {
  const m = /^pids:(\d+(?:,\d+)*)?\s*$/m.exec(String(text ?? ''));
  if (!m) return null;
  return m[1] ? m[1].split(',').map(Number) : [];
}

/**
 * Read only: what starts with Windows besides the user's Startup folder. The Run keys (current
 * user, all users, 32-bit) and every scheduled task's actions (program and arguments), as
 * JSON in UTF-8 (Cyrillic paths and quoted commands with spaces come through whole). A part
 * Windows would not show is named in `errors` ('run', 'tasks'), never dropped in silence: setup
 * then tells the person to check it by hand. A Run key that does not exist is not an error.
 */
export const PS_AUTOSTARTS = UTF8_OUT + `$out = @()
$errs = @()
$skip = @('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider')
foreach ($k in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run')) {
  try {
    $p = Get-ItemProperty -LiteralPath $k -ErrorAction Stop
    if ($p) {
      foreach ($v in $p.PSObject.Properties) {
        if ($skip -notcontains $v.Name) { $out += [pscustomobject]@{ where = $k; name = [string]$v.Name; text = [string]$v.Value } }
      }
    }
  } catch [System.Management.Automation.ItemNotFoundException] {
  } catch { if ($errs -notcontains 'run') { $errs += 'run' } }
}
try {
  foreach ($t in @(Get-ScheduledTask -ErrorAction Stop)) {
    foreach ($a in @($t.Actions)) {
      if ($a.Execute) { $out += [pscustomobject]@{ where = 'scheduled task'; name = [string]($t.TaskPath + $t.TaskName); text = ([string]$a.Execute + ' ' + [string]$a.Arguments).Trim() } }
    }
  }
} catch { $errs += 'tasks' }
ConvertTo-Json -InputObject @{ entries = @($out); errors = @($errs) } -Compress -Depth 4
`;

/** The parts of the autostart check that can fail ('startup': the Startup folder of all users). */
export const AUTOSTART_PARTS = ['run', 'tasks', 'startup'];

/**
 * PS_AUTOSTARTS output -> { entries: [{ where, name, text, show }], unchecked: ['run'|'tasks'] }
 * (the parts Windows would not show), or null when it is not that JSON.
 */
export function parseAutostarts(json) {
  let v;
  try { v = JSON.parse(String(json ?? '').replace(/^\uFEFF/, '').trim()); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !('entries' in v)) return null;
  const list = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
  const entries = list(v.entries).filter((e) => e && typeof e.where === 'string' && typeof e.name === 'string')
    .map((e) => ({ where: e.where, name: e.name, text: String(e.text ?? ''), show: String(e.text ?? '') }));
  const unchecked = [...new Set(list(v.errors).map(String))].filter((k) => AUTOSTART_PARTS.includes(k));
  return { entries, unchecked };
}

/** PS_PROCESSES output -> [{ pid, name, exe, cmd, started }] (null fields when Windows does not show them). */
export function parseProcesses(json) {
  let v;
  try { v = JSON.parse(String(json ?? '').replace(/^\uFEFF/, '').trim() || '[]'); } catch { return null; }
  const list = Array.isArray(v) ? v : [v];
  return list.filter((p) => p && Number.isInteger(p.ProcessId)).map((p) => ({
    pid: p.ProcessId, name: p.Name || null, exe: p.ExecutablePath || null, cmd: p.CommandLine || null,
    started: typeof p.Started === 'string' && p.Started ? p.Started : null,
  }));
}

/** A Windows command line split into arguments (quotes removed). */
export function splitCommandLine(cmd) {
  const out = [];
  let cur = '';
  let quoted = false;
  let any = false;
  for (const ch of String(cmd ?? '')) {
    if (ch === '"') { quoted = !quoted; any = true; continue; }
    if (!quoted && /\s/.test(ch)) {
      if (any || cur) { out.push(cur); cur = ''; any = false; }
      continue;
    }
    cur += ch;
  }
  if (any || cur) out.push(cur);
  return out;
}

const insideOf = (p, dir) => { const x = lower(p); const d = lower(dir); return x === d || x.startsWith(d.endsWith('\\') ? d : d + '\\'); };
/** The same path, Windows-style (any case, . and .. resolved). */
export const samePath = (a, b) => Boolean(a && b) && lower(a) === lower(b);

/** A process for the screen: name, PID, program file and (shortened) command line. */
export function describeProcess(proc, pid) {
  if (!proc) return `an unknown program (PID ${pid})`;
  const cmd = proc.cmd ? String(proc.cmd).replace(/\s+/g, ' ').trim() : '';
  return `${proc.name || 'an unknown program'} (PID ${proc.pid})${proc.exe ? `, ${proc.exe}` : ''}`
    + (cmd ? `, command line: ${cmd.length > 240 ? cmd.slice(0, 240) + '...' : cmd}` : '');
}

/**
 * The install folder of an EasyMed Chilla process, or null: <X>\runtime\node.exe running
 * current\server\index.js or an update-cli.js (EasyMed.cmd, recover.cmd), or any
 * <X>\runtime\node.exe where X holds versions\ and EasyMed.cmd. (The lab forwarder has its
 * own runtime\node.exe, running src\main.js, without either.)
 */
export function chillaRootOf(proc, exists = fs.existsSync) {
  if (!proc || !proc.exe || !/\\runtime\\node\.exe$/i.test(proc.exe)) return null;
  const root = win.dirname(win.dirname(proc.exe));
  if (/(^|[\\/"\s])(current|versions[\\/][^\\/"]+)[\\/]server[\\/](index|update-cli)\.js/i.test(String(proc.cmd || ''))) return root;
  return exists(win.join(root, 'versions')) && exists(win.join(root, 'EasyMed.cmd')) ? root : null;
}

/**
 * May setup stop `proc` (the program listening on port 9000) as the old EasyMed of oldRoot?
 * Only a node.exe whose command line it can read, that is not EasyMed Chilla (any folder),
 * that runs server\index.js, and whose absolute paths all lie inside oldRoot.
 * @returns {{ok:true} | {ok:false, why:string}}
 */
export function judgeOldProcess(proc, oldRoot, { pid, exists = fs.existsSync } = {}) {
  if (!proc) return { ok: false, why: `the program on port ${APP_PORT} (PID ${pid}) cannot be looked at (it may have just stopped). Run setup again.` };
  if (!/^node\.exe$/i.test(String(proc.name || ''))) {
    return { ok: false, why: `port ${APP_PORT} is used by ${proc.name || 'an unknown program'} (PID ${proc.pid}), not by EasyMed. Close it, then run setup again.` };
  }
  if (!proc.exe || !proc.cmd) {
    return {
      ok: false,
      why: `setup cannot see what node.exe (PID ${proc.pid}) runs (it may belong to another Windows user, or run as administrator). `
        + 'Close the old EasyMed by hand: close its window, or end node.exe in Task Manager (Details tab). Then run setup again.',
    };
  }
  const chilla = chillaRootOf(proc, exists);
  if (chilla) return { ok: false, why: `node.exe (PID ${proc.pid}) is EasyMed Chilla from ${chilla}, not the old EasyMed. Setup never stops it.` };
  const args = splitCommandLine(proc.cmd).slice(1);
  const abs = args.flatMap((a) => a.match(/[A-Za-z]:[\\/][^"=;]*/g) || []);
  const outside = abs.find((p) => !insideOf(p, oldRoot));
  if (outside) {
    return { ok: false, why: `node.exe (PID ${proc.pid}) runs ${outside}, outside the chosen old folder ${oldRoot}: it is not that EasyMed. If it is, close it by hand, then run setup again.` };
  }
  const script = args.find((a) => !a.startsWith('-'));
  if (!script || !/(^|[\\/])server[\\/]index\.js$/i.test(script)) {
    return { ok: false, why: `node.exe (PID ${proc.pid}) does not run server\\index.js (it runs ${script || 'nothing'}): it is not the old EasyMed. If it is, close it by hand, then run setup again.` };
  }
  return { ok: true };
}

/** Autostart entries (other than the user's Startup folder) that start the old EasyMed. */
export function autostartMentions(entries, oldRoot) {
  const old = oldRoot ? String(oldRoot).toLowerCase() : null;
  return (entries || []).filter((e) => {
    const t = String(e.text || '').toLowerCase();
    if (isLabForwarderEntry(e.name || '', Buffer.from(String(e.text || '')))) return false;
    return t.includes('start-easymed') || Boolean(old && t.includes(old));
  });
}

export function looksLikeBotToken(t) { return /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(String(t || '').trim()); }
export function looksLikeChatId(id) { return /^-?\d{3,20}$/.test(String(id || '').trim()); }

/**
 * The newest version this install folder has seen anywhere: a folder in versions\ (usable
 * or not), and in update-state.json last.from/to, pending.from/to, installed.version and
 * bad (a bad version may have migrated the database before it failed). null: none, a fresh
 * folder. compare = versions.js compareVersions.
 */
export function replayFloor({ versions = [], state = {}, compare }) {
  const s = state || {};
  const seen = [...versions];
  if (s.last) seen.push(s.last.from, s.last.to);
  if (s.pending) seen.push(s.pending.from, s.pending.to);
  if (s.installed) seen.push(s.installed.version);
  if (Array.isArray(s.bad)) seen.push(...s.bad);
  let top = null;
  for (const v of seen) if (isPlainVersion(v) && (top === null || compare(v, top) > 0)) top = v;
  return top;
}

/** An absolute folder below a drive root (never C:\, C:, a relative or UNC path); any characters. */
export function drivePath(p) {
  return /^[A-Za-z]:\\[^\\]/.test(String(p || '')) && win.isAbsolute(String(p));
}

const ROOT_PART = /^[A-Za-z0-9 ._()-]+$/;
/**
 * The install folder: a drive, then folder names of letters A-Z, digits, space and . _ - ( )
 * only, e.g. C:\EasyMed-Chilla. No & ^ % ! (EasyMed.cmd breaks on them) and no other letters
 * (the Startup starter, written as UTF-8, is read by cmd.exe in the OEM code page).
 * No name that is . or .., or ends in a space or a dot (Windows drops those).
 * setup.cmd checks the same characters before anything runs.
 */
export function validRoot(p) {
  const m = /^[A-Za-z]:\\(.+)$/.exec(String(p ?? ''));
  if (!m) return false;
  return m[1].split('\\').every((part) => ROOT_PART.test(part) && part !== '.' && part !== '..' && !/[ .]$/.test(part) && !/^ /.test(part));
}

/** An install folder: a Chilla's launcher, its versions and its update history (children of the search roots). */
export function isChillaInstall(dir, exists = fs.existsSync) {
  return exists(win.join(dir, 'EasyMed.cmd')) && exists(win.join(dir, 'versions'))
    && exists(win.join(dir, 'data', 'update-state.json'));
}

/** Any sign of a Chilla in a folder named on purpose (C:\EasyMed-Chilla): its mark, launcher, versions or history. */
export function looksLikeChilla(dir, exists = fs.existsSync) {
  return [ROOT_MARK, 'EasyMed.cmd', 'versions', win.join('data', 'update-state.json')].some((n) => exists(win.join(dir, n)));
}

/**
 * The other EasyMed Chilla installs on this PC: `known` folders (C:\EasyMed-Chilla) that look
 * like one, and the children of `roots` that are one. Never `root` itself or anything overlapping it.
 */
export function otherChillaDirs({ root, known = [], roots = [], readdir = (d) => fs.readdirSync(d), exists = fs.existsSync }) {
  const out = [];
  const add = (d) => {
    if (insideOf(d, root) || insideOf(root, d) || out.some((x) => samePath(x, d))) return;
    out.push(win.resolve(d));
  };
  for (const d of known) if (looksLikeChilla(d, exists)) add(d);
  for (const r of roots) {
    let names = [];
    try { names = readdir(r); } catch { continue; }
    for (const n of names) {
      const d = win.join(r, n);
      if (isChillaInstall(d, exists)) add(d);
    }
  }
  return out;
}

/** a and b are the same folder, or one is inside the other (Windows: any case). */
export function pathsOverlap(a, b) {
  return insideOf(a, b) || insideOf(b, a);
}

/** A proxy URL for the screen: no user name or password. */
export function maskProxy(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}`;
  } catch {
    return '(set)';
  }
}

/** Does the proxy URL carry a user name or password? */
export function proxyHasCredentials(url) {
  try { const u = new URL(String(url)); return Boolean(u.username || u.password); } catch { return false; }
}

/** The first 16 bytes of every SQLite 3 database file. */
export function looksLikeSqlite(head) {
  return Buffer.isBuffer(head) && head.length >= 16 && head.subarray(0, 16).toString('latin1') === 'SQLite format 3\0';
}

/** Files the updater or an earlier setup run may leave in a data\ folder (its log, memo, Telegram config, state). */
export function isSetupOwnFile(name) {
  return /^(update\.log(\.1)?|update\.json|update-memo\.json(\.[^\\/]+\.tmp)?|update-state\.json(\.bak|\.[^\\/]+\.tmp)?)$/i.test(String(name));
}

/** Migration files the old program has and the release lacks: the old database is newer than the release. */
export function unknownMigrations(oldNames, newNames) {
  const known = new Set(newNames.map((n) => n.toLowerCase()));
  return oldNames.filter((n) => /\.sql$/i.test(n) && !known.has(n.toLowerCase())).sort();
}
