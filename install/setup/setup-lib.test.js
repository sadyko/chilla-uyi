import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pidListeningOn, startupEntryMatches, isOldStarter, starterCmd, starterRoot, firewallRuleArgs, firewallRuleMatches,
  icaclsArgs, parseWhoamiUser, looksLikeBotToken, looksLikeChatId, candidateDirs, isLabForwarderEntry, replayFloor, validRoot,
  drivePath, pathsOverlap, samePath, maskProxy, proxyHasCredentials, looksLikeSqlite, isSetupOwnFile, parseProcesses,
  splitCommandLine, chillaRootOf, judgeOldProcess, parseAutostarts, autostartMentions, selfAndParents, unknownMigrations,
  startupRuns, describeProcess, psArgs, parseDbHolders, otherChillaDirs, isChillaInstall, ROOT_MARK,
  PS_PROCESSES, PS_EXPLORER_OWNERS, PS_SET_USER_ENV, PS_ELEVATED_NETSH, PS_DB_HOLDERS, PS_AUTOSTARTS, AUTOSTART_PARTS,
} from './setup-lib.mjs';
import { compareVersions } from '../../server/updater/versions.js';

const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
  '  TCP    0.0.0.0:9000           0.0.0.0:0              LISTENING       4242',
  '  TCP    192.168.1.5:9000       192.168.1.7:51000      ESTABLISHED     4242',
  '  TCP    0.0.0.0:19000          0.0.0.0:0              LISTENING       77',
  '  UDP    0.0.0.0:9000           *:*                                    55',
].join('\r\n');

test('pidListeningOn finds the program listening on a port, not on a longer one (netstat -ano, UDP rows too)', () => {
  assert.equal(pidListeningOn(NETSTAT, 9000), 4242);
  assert.equal(pidListeningOn(NETSTAT, 8001), null);
});

test('pidListeningOn also reads an IPv6 listener ([::]:port) and ignores junk', () => {
  assert.equal(pidListeningOn('  TCP    [::]:9000              [::]:0                 LISTENING       31', 9000), 31);
  assert.equal(pidListeningOn('', 9000), null);
  assert.equal(pidListeningOn(null, 9000), null);
  assert.equal(pidListeningOn('  UDP    0.0.0.0:9000           *:*                                    55', 9000), null);
});

test('old autostart entries: the clear starter (start-easymed) and anything that mentions the old folder', () => {
  assert.equal(startupEntryMatches({ name: 'a.cmd', bytes: Buffer.from('call start-easymed.bat') }, null), true);
  assert.equal(startupEntryMatches({ name: 'b.lnk', bytes: Buffer.from('C:\\Program Files\\easymed.uz\\x', 'utf16le') }, 'C:\\Program Files\\easymed.uz'), true);
  assert.equal(startupEntryMatches({ name: 'c.lnk', bytes: Buffer.from('Telegram.exe', 'utf16le') }, 'C:\\Program Files\\easymed.uz'), false);
  assert.equal(isOldStarter(Buffer.from('C:\\x\\start-easymed.bat', 'utf16le')), true);
  assert.equal(isOldStarter(Buffer.from('C:\\Program Files\\easymed.uz\\tools\\backup.cmd', 'utf16le')), false);
  assert.equal(startupRuns(Buffer.from('\0C:\\Old\\EasyMed\\tools\\backup.cmd\0', 'utf16le'), 'C:\\old\\easymed'), 'C:\\Old\\EasyMed\\tools\\backup.cmd');
  assert.equal(startupRuns(Buffer.from('x'), null), null);
});

test('the lab forwarder\'s autostart is never taken for the old EasyMed, even inside the old folder', () => {
  const old = 'C:\\Users\\u\\Desktop\\easymed.uz';
  const lnk = { name: 'LIS-New.lnk', bytes: Buffer.from(`${old}\\LIS Forwarder\\START.bat`, 'utf16le') };
  assert.equal(isLabForwarderEntry(lnk.name, lnk.bytes), true);
  assert.equal(isLabForwarderEntry('LIS-Forwarder.lnk', Buffer.from('x')), true);
  assert.equal(isLabForwarderEntry('x.lnk', Buffer.from('C:\\lab\\lis-forwarder\\START.bat', 'utf16le')), true);
  assert.equal(isLabForwarderEntry('easymed.cmd', Buffer.from('call start-easymed.bat')), false);
});

test('the starter opens EasyMed.cmd minimized, and starterRoot reads its folder back', () => {
  const text = starterCmd('C:\\EasyMed-Chilla');
  assert.equal(text, '@echo off\r\nstart "EasyMed Chilla" /min "C:\\EasyMed-Chilla\\EasyMed.cmd"\r\n');
  assert.equal(starterRoot(text), 'C:\\EasyMed-Chilla');
  assert.equal(starterRoot(starterCmd('D:\\Clinic (main)\\EasyMed')), 'D:\\Clinic (main)\\EasyMed');
  assert.equal(starterRoot('@echo off\r\nrem something else\r\n'), null);
  assert.equal(starterRoot(null), null);
});

test('the firewall rule: the three ports for this install\'s node.exe only, no remote address or profile scope (M6: the owner\'s choice)', () => {
  const args = firewallRuleArgs('C:\\EasyMed-Chilla');
  assert.equal(args, 'advfirewall firewall add rule name=EasyMed-Chilla dir=in action=allow protocol=TCP '
    + 'localport=9000,8001,2575 program="C:\\EasyMed-Chilla\\runtime\\node.exe" enable=yes');
  assert.ok(!/remoteip|profile/i.test(args));
});

const SHOW_RULE = (program, ports = '9000,8001,2575') => [
  '',
  'Rule Name:                            EasyMed-Chilla',
  '----------------------------------------------------------------------',
  'Enabled:                              Yes',
  'Direction:                            In',
  'Profiles:                             Domain,Private,Public',
  'LocalIP:                              Any',
  'RemoteIP:                             Any',
  'Protocol:                             TCP',
  `LocalPort:                            ${ports}`,
  'RemotePort:                           Any',
  `Program:                              ${program}`,
  'Action:                               Allow',
  '',
  'Ok.',
  '',
].join('\r\n');

test('firewallRuleMatches: the name alone is not enough, the program and the ports must match', () => {
  assert.equal(firewallRuleMatches(SHOW_RULE('C:\\EasyMed-Chilla\\runtime\\node.exe'), 'C:\\EasyMed-Chilla'), true);
  assert.equal(firewallRuleMatches(SHOW_RULE('c:\\easymed-chilla\\runtime\\node.exe', '2575,8001,9000'), 'C:\\EasyMed-Chilla'), true);
  assert.equal(firewallRuleMatches(SHOW_RULE('Any'), 'C:\\EasyMed-Chilla'), false);
  assert.equal(firewallRuleMatches(SHOW_RULE('D:\\Other\\runtime\\node.exe'), 'C:\\EasyMed-Chilla'), false);
  assert.equal(firewallRuleMatches(SHOW_RULE('C:\\EasyMed-Chilla\\runtime\\node.exe', '9000'), 'C:\\EasyMed-Chilla'), false);
  // two rules of that name, one of them right
  assert.equal(firewallRuleMatches(SHOW_RULE('Any') + SHOW_RULE('C:\\EasyMed-Chilla\\runtime\\node.exe'), 'C:\\EasyMed-Chilla'), true);
  assert.equal(firewallRuleMatches('No rules match the specified criteria.', 'C:\\EasyMed-Chilla'), false);
  assert.equal(firewallRuleMatches('', 'C:\\EasyMed-Chilla'), false);
});

test('icaclsArgs: no inherited entries; SYSTEM, Administrators and this account by its SID (M5; icacls is never run in tests)', () => {
  const sid = 'S-1-5-21-1004336348-1177238915-682003330-1001';
  assert.deepEqual(icaclsArgs('C:\\EasyMed-Chilla', sid), [
    'C:\\EasyMed-Chilla', '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*${sid}:(OI)(CI)F`,
  ]);
  for (const bad of [null, '', 'PC1\\clinic', 'S-1-5-21-x', '*S-1-5-21-1-2', 'S-1-5-21-1 /grant Everyone:F']) {
    assert.throws(() => icaclsArgs('C:\\x', bad), /not an account SID/, String(bad));
  }
  // whoami /user /fo csv /nh: the name (any language) and the SID
  assert.equal(parseWhoamiUser(`"pc1\\clinic","${sid}"\r\n`), sid);
  assert.equal(parseWhoamiUser(`"пк1\\регистратура","${sid}"\r\n`), sid);
  assert.equal(parseWhoamiUser(''), null);
  assert.equal(parseWhoamiUser('"pc1\\clinic","S-1-5-21-x"'), null);
  assert.equal(parseWhoamiUser('ERROR: access denied'), null);
});

test('the PowerShell commands carry no values: names, proxies, paths and netsh arguments come in through the environment', () => {
  assert.match(PS_SET_USER_ENV, /SetEnvironmentVariable\(\$env:CHILLA_ENV_NAME, \$env:CHILLA_ENV_VALUE, 'User'\)/);
  assert.match(PS_ELEVATED_NETSH, /System32\\netsh\.exe'\) -ArgumentList \$env:CHILLA_NETSH_ARGS -Verb RunAs -Wait/);
  assert.match(PS_PROCESSES, /Get-CimInstance Win32_Process .*ProcessId,Name,ExecutablePath,CommandLine,.*CreationDate\.ToString\('o'\).*ConvertTo-Json/);
  assert.match(PS_EXPLORER_OWNERS, /Name='explorer\.exe'.*GetOwner/);
  for (const s of [PS_SET_USER_ENV, PS_ELEVATED_NETSH, PS_PROCESSES, PS_EXPLORER_OWNERS, PS_DB_HOLDERS, PS_AUTOSTARTS]) {
    assert.ok(!/HTTPS_PROXY|9000|easymed\.db|EasyMed-Chilla/i.test(s));
  }
});

test('psArgs: System32 PowerShell gets the script as -EncodedCommand (UTF-16LE base64), quotes and line breaks intact', () => {
  const script = "'a\"b'\n@'\nC:\\Клиника\n'@";
  const args = psArgs(script);
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(args.length, 4);
  assert.equal(Buffer.from(args[3], 'base64').toString('utf16le'), script);
  assert.match(args[3], /^[A-Za-z0-9+/]+=*$/);
});

test('PS_DB_HOLDERS: Restart Manager on one path from the environment, the session always ended; never opens the file (N1)', () => {
  const s = PS_DB_HOLDERS;
  for (const call of ['RmStartSession', 'RmRegisterResources(h, 1, new string[] { file }', 'RmGetList', 'RmEndSession(h)']) assert.ok(s.includes(call), call);
  assert.match(s, /finally \{\s*RmEndSession\(h\);/, 'RmEndSession in finally');
  assert.match(s, /rc != 234/, 'ERROR_MORE_DATA: the list is fetched again with room for it');
  assert.match(s, /\[ChillaRm\]::Holders\(\$env:CHILLA_RM_PATH\)/);
  assert.match(s, /\$ErrorActionPreference = 'Stop'/, 'any failure is a non-zero exit');
  assert.ok(!/Get-Content|Open-|OpenRead|\[IO\.File\]|Test-Path|Get-Item /.test(s), 'nothing opens or reads the database file');
  // its output
  assert.deepEqual(parseDbHolders('pids:4242\r\n'), [4242]);
  assert.deepEqual(parseDbHolders('pids:4242,5151\r\n'), [4242, 5151]);
  assert.deepEqual(parseDbHolders('pids:\r\n'), []);
  assert.equal(parseDbHolders(''), null);
  assert.equal(parseDbHolders('pids:x'), null);
  assert.equal(parseDbHolders(null), null);
});

test('parseProcesses reads the CIM process list (one or many, missing fields as null, the start time)', () => {
  const many = JSON.stringify([
    { ProcessId: 4, Name: 'System', ExecutablePath: null, CommandLine: null, Started: null },
    { ProcessId: 4242, Name: 'node.exe', ExecutablePath: 'C:\\Program Files\\nodejs\\node.exe', CommandLine: 'node  server\\index.js', Started: '2026-12-22T08:01:02.1234567+05:00' },
  ]);
  assert.deepEqual(parseProcesses(many), [
    { pid: 4, name: 'System', exe: null, cmd: null, started: null },
    { pid: 4242, name: 'node.exe', exe: 'C:\\Program Files\\nodejs\\node.exe', cmd: 'node  server\\index.js', started: '2026-12-22T08:01:02.1234567+05:00' },
  ]);
  assert.equal(Date.parse(parseProcesses(many)[1].started), Date.parse('2026-12-22T03:01:02.123Z'));
  assert.deepEqual(parseProcesses('\uFEFF{"ProcessId":7,"Name":"cmd.exe"}'), [{ pid: 7, name: 'cmd.exe', exe: null, cmd: null, started: null }]);
  assert.equal(parseProcesses('not json'), null);
});

test('splitCommandLine splits a Windows command line, quotes removed', () => {
  assert.deepEqual(splitCommandLine('"C:\\Program Files\\nodejs\\node.exe"  server\\index.js'), ['C:\\Program Files\\nodejs\\node.exe', 'server\\index.js']);
  assert.deepEqual(splitCommandLine('node "C:\\a b\\server\\index.js" --x=1'), ['node', 'C:\\a b\\server\\index.js', '--x=1']);
  assert.deepEqual(splitCommandLine(''), []);
});

const OLD = 'C:\\Users\\u\\Desktop\\easymed.uz';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const chilla = (root) => ({ pid: 7777, name: 'node.exe', exe: `${root}\\runtime\\node.exe`, cmd: `"${root}\\runtime\\node.exe" --use-system-ca "current\\server\\index.js"` });

test('chillaRootOf: an EasyMed Chilla process at any root, never the lab forwarder or the old EasyMed', () => {
  assert.equal(chillaRootOf(chilla('D:\\Other Chilla')), 'D:\\Other Chilla');
  assert.equal(chillaRootOf({ ...chilla('C:\\A'), cmd: '"C:\\A\\runtime\\node.exe" versions\\1.2.0\\server\\update-cli.js boot' }), 'C:\\A');
  const lab = { pid: 9, name: 'node.exe', exe: 'C:\\LIS\\runtime\\node.exe', cmd: 'runtime\\node.exe src\\main.js' };
  assert.equal(chillaRootOf(lab, () => false), null);
  assert.equal(chillaRootOf({ ...lab, cmd: 'x' }, (p) => /\\(versions|EasyMed\.cmd)$/.test(p)), 'C:\\LIS');
  assert.equal(chillaRootOf({ pid: 1, name: 'node.exe', exe: NODE, cmd: 'node server\\index.js' }), null);
  assert.equal(chillaRootOf(null), null);
});

test('judgeOldProcess: only a node.exe that runs server\\index.js from the chosen old folder may be stopped', () => {
  const ok = (cmd, exe = NODE) => judgeOldProcess({ pid: 4242, name: 'node.exe', exe, cmd }, OLD, { exists: () => false });
  assert.deepEqual(ok('node  server\\index.js'), { ok: true });
  assert.deepEqual(ok(`"${NODE}" "${OLD}\\server\\index.js"`), { ok: true });
  assert.deepEqual(ok('node server/index.js'), { ok: true });
  // EasyMed Chilla, whatever its folder
  assert.match(judgeOldProcess(chilla('D:\\B'), OLD).why, /EasyMed Chilla from D:\\B, not the old EasyMed\. Setup never stops it/);
  // an absolute path outside the chosen folder is shown
  assert.match(ok('node C:\\Other\\easymed\\server\\index.js').why, /runs C:\\Other\\easymed\\server\\index\.js, outside the chosen old folder/);
  assert.match(ok('node --require=D:\\hook.js server\\index.js').why, /runs D:\\hook\.js, outside/);
  assert.match(ok('node other.js').why, /does not run server\\index\.js \(it runs other\.js\)/);
  assert.match(judgeOldProcess({ pid: 4242, name: 'java.exe', exe: 'C:\\j\\java.exe', cmd: 'java' }, OLD).why, /used by java\.exe \(PID 4242\), not by EasyMed/);
  assert.match(judgeOldProcess({ pid: 4242, name: 'node.exe', exe: null, cmd: null }, OLD).why,
    /cannot see what node\.exe \(PID 4242\) runs .*or run as administrator.*close its window, or end node\.exe in Task Manager \(Details tab\)/);
  assert.match(judgeOldProcess(null, OLD, { pid: 4242 }).why, /PID 4242\) cannot be looked at/);
});

test('describeProcess shows name, PID, program file and command line', () => {
  assert.equal(describeProcess({ pid: 5, name: 'node.exe', exe: NODE, cmd: 'node  server\\index.js' }),
    `node.exe (PID 5), ${NODE}, command line: node server\\index.js`);
  assert.equal(describeProcess(null, 9), 'an unknown program (PID 9)');
});

test('PS_AUTOSTARTS reads the Run keys and the scheduled tasks\' actions as UTF-8 JSON, changing nothing (M3)', () => {
  const s = PS_AUTOSTARTS;
  assert.match(s, /^\[Console\]::OutputEncoding = \[Text\.Encoding\]::UTF8; /);
  for (const k of ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run']) assert.ok(s.includes(`'${k}'`), k);
  assert.match(s, /Get-ItemProperty -LiteralPath \$k/);
  assert.match(s, /'PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider'/);
  assert.match(s, /Get-ScheduledTask[\s\S]*\[string\]\$a\.Execute \+ ' ' \+ \[string\]\$a\.Arguments/);
  assert.ok(!/Set-|New-|Remove-|Register-|Unregister-|Disable-|Enable-|Start-|Stop-/.test(s), 'read only');
  // a part Windows would not show is named, never dropped in silence (review item 3)
  assert.ok(!/catch \{\s*\}/.test(s), 'no empty catch');
  assert.match(s, /Get-ItemProperty -LiteralPath \$k -ErrorAction Stop/);
  assert.match(s, /catch \[System\.Management\.Automation\.ItemNotFoundException\] \{\s*\} catch \{ if \(\$errs -notcontains 'run'\) \{ \$errs \+= 'run' \} \}/, 'a missing Run key is no error; any other is');
  assert.match(s, /Get-ScheduledTask -ErrorAction Stop[\s\S]*\} catch \{ \$errs \+= 'tasks' \}/);
  assert.match(s, /ConvertTo-Json -InputObject @\{ entries = @\(\$out\); errors = @\(\$errs\) \} -Compress -Depth 4/);
});

test('parseAutostarts: the parts Windows would not show come back as unchecked (review item 3)', () => {
  const e = { where: 'scheduled task', name: '\\A', text: 'a.exe' };
  assert.deepEqual(parseAutostarts(JSON.stringify({ entries: [e], errors: [] })), { entries: [{ ...e, show: 'a.exe' }], unchecked: [] });
  assert.deepEqual(parseAutostarts(JSON.stringify({ entries: [], errors: ['tasks'] })).unchecked, ['tasks']);
  assert.deepEqual(parseAutostarts(JSON.stringify({ entries: [], errors: ['run', 'tasks', 'run', 'other'] })).unchecked, ['run', 'tasks']);
  assert.deepEqual(parseAutostarts(JSON.stringify({ entries: e, errors: 'run' })), { entries: [{ ...e, show: 'a.exe' }], unchecked: ['run'] }, 'a lone value is a list of one');
  assert.deepEqual(parseAutostarts('{"entries":null,"errors":null}'), { entries: [], unchecked: [] });
  assert.equal(parseAutostarts('[]'), null, 'the old shape');
  assert.equal(parseAutostarts('{"errors":["run"]}'), null);
  assert.deepEqual(AUTOSTART_PARTS, ['run', 'tasks', 'startup']);
});

test('other autostarts: a quoted command with spaces and a Cyrillic path come through whole; only the old EasyMed\'s are reported (M3)', () => {
  const cyr = 'C:\\Users\\Регистратура\\Desktop\\easymed.uz';
  const spaced = 'C:\\Users\\u\\Desktop\\easy med (old)';
  const json = JSON.stringify({ errors: [], entries: [
    { where: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'OneDrive', text: '"C:\\Users\\u\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background' },
    { where: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Клиника', text: `cmd /c "${cyr}\\start-easymed.bat"` },
    { where: 'scheduled task', name: '\\Backup', text: 'C:\\Backup\\run.cmd' },
    { where: 'scheduled task', name: '\\Old EasyMed', text: `"${spaced}\\runtime\\node.exe" "${spaced}\\server\\index.js"` },
    { where: 'scheduled task', name: '\\Lab', text: `"${spaced}\\LIS Forwarder\\START.bat"` },
  ] });
  const all = parseAutostarts('\uFEFF' + json).entries;
  assert.equal(all.length, 5);
  assert.equal(all[1].text, `cmd /c "${cyr}\\start-easymed.bat"`, 'the Cyrillic path whole');
  assert.equal(all[3].show, `"${spaced}\\runtime\\node.exe" "${spaced}\\server\\index.js"`, 'the quoted command whole, not a fragment');
  assert.deepEqual(autostartMentions(all, cyr).map((e) => e.name), ['Клиника']);
  assert.deepEqual(autostartMentions(all, cyr.toUpperCase()).map((e) => e.name), ['Клиника'], 'any case');
  assert.deepEqual(autostartMentions(all, spaced).map((e) => e.name), ['Клиника', '\\Old EasyMed'], 'start-easymed anywhere, and the old folder; never the lab forwarder');
  assert.equal(parseAutostarts(''), null);
  assert.equal(parseAutostarts('{"where":"x"}'), null);
});

test('bot token and chat id shapes', () => {
  assert.equal(looksLikeBotToken('123456789:' + 'a'.repeat(35)), true);
  assert.equal(looksLikeBotToken('hello'), false);
  assert.equal(looksLikeChatId('123456789'), true);
  assert.equal(looksLikeChatId('-1001234567890'), true);
  assert.equal(looksLikeChatId('@me'), false);
});

test('candidateDirs lists folders that hold an old EasyMed (server + database)', () => {
  const tree = new Set([
    'C:\\x\\easymed.uz\\server\\index.js', 'C:\\x\\easymed.uz\\data\\easymed.db', 'C:\\x\\other\\server\\index.js',
  ]);
  const found = candidateDirs({ roots: ['C:\\x'], readdir: () => ['easymed.uz', 'other', 'missing'], exists: (p) => tree.has(p) });
  assert.deepEqual(found, ['C:\\x\\easymed.uz']);
});

test('candidateDirs skips the install folder (any case) and roots that cannot be read', () => {
  const tree = new Set(['C:\\x\\EasyMed-Chilla\\server\\index.js', 'C:\\x\\EasyMed-Chilla\\data\\easymed.db']);
  const found = candidateDirs({
    roots: ['C:\\x', 'D:\\'],
    readdir: (d) => { if (d === 'D:\\') throw new Error('no drive'); return ['EasyMed-Chilla']; },
    exists: (p) => tree.has(p),
    skip: ['c:\\x\\easymed-chilla'],
  });
  assert.deepEqual(found, []);
});

test('selfAndParents walks up to the drive root', () => {
  assert.deepEqual(selfAndParents('C:\\a\\b'), ['C:\\a\\b', 'C:\\a', 'C:\\']);
});

test('replayFloor: the newest version this folder has seen, anywhere', () => {
  const st = (o) => ({ pending: null, bad: [], last: null, ...o });
  assert.equal(replayFloor({ versions: [], state: st({}), compare: compareVersions }), null);
  assert.equal(replayFloor({ versions: ['1.2.0', '1.0.0'], state: st({}), compare: compareVersions }), '1.2.0');
  assert.equal(replayFloor({ versions: ['1.0.0'], state: st({ last: { ok: true, from: '1.0.0', to: '1.3.0' } }), compare: compareVersions }), '1.3.0');
  assert.equal(replayFloor({ versions: [], state: st({ installed: { version: '2.0.0', at: 'x' } }), compare: compareVersions }), '2.0.0');
  assert.equal(replayFloor({ versions: ['1.0.0'], state: st({ bad: ['1.10.0'] }), compare: compareVersions }), '1.10.0');
  assert.equal(replayFloor({ versions: ['1.0.0'], state: st({ pending: { from: '1.0.0', to: '1.1.0' } }), compare: compareVersions }), '1.1.0');
  // not a plain version: ignored
  assert.equal(replayFloor({ versions: ['junk', '1.0.0.tmp'], state: st({ last: { to: 'x' }, installed: { version: 3 } }), compare: compareVersions }), null);
});

test('validRoot: a drive, then names of A-Z, digits, space and . _ - ( ) only (M2)', () => {
  for (const ok of ['C:\\EasyMed-Chilla', 'D:\\Clinic\\EasyMed', 'C:\\Program Files (x86)\\EasyMed_2', 'e:\\a.b\\c d']) {
    assert.equal(validRoot(ok), true, ok);
  }
  for (const bad of ['C:\\', 'C:', 'EasyMed', '\\\\server\\share\\x', '', null, 'C:\\a&b', 'C:\\a^b', 'C:\\a%b%', 'C:\\a!b',
    'C:\\Клиника', 'C:\\café', 'C:\\a\\..\\b', 'C:\\a\\.\\b', 'C:\\a.\\b', 'C:\\a \\b', 'C:\\ a', 'C:\\a\\', 'C:\\a\\\\b',
    'C:\\a/b', 'C:\\a"b', 'C:\\a;b', 'C:\\a=b', 'C:\\a,b', "C:\\a'b", 'C:\\a\tb']) {
    assert.equal(validRoot(bad), false, String(bad));
  }
});

test('drivePath: the old EasyMed folder may have any name below a drive (Cyrillic, &)', () => {
  assert.equal(drivePath('C:\\Users\\Регистратура\\Desktop\\easymed.uz'), true);
  assert.equal(drivePath('C:\\a&b'), true);
  for (const bad of ['C:\\', 'C:', 'easymed', '\\\\server\\share\\x', '']) assert.equal(drivePath(bad), false, bad);
});

test('otherChillaDirs: C:\\EasyMed-Chilla when it looks like a Chilla, and search-root children that are one; never the root (N2)', () => {
  const tree = new Set([
    'C:\\EasyMed-Chilla\\EasyMed.cmd',
    'C:\\Users\\u\\Desktop\\Chilla2\\EasyMed.cmd', 'C:\\Users\\u\\Desktop\\Chilla2\\versions', 'C:\\Users\\u\\Desktop\\Chilla2\\data\\update-state.json',
    'C:\\Users\\u\\Desktop\\half\\EasyMed.cmd', 'C:\\Users\\u\\Desktop\\half\\versions',
    'C:\\Users\\u\\Desktop\\Mine\\EasyMed.cmd', 'C:\\Users\\u\\Desktop\\Mine\\versions', 'C:\\Users\\u\\Desktop\\Mine\\data\\update-state.json',
  ]);
  const exists = (p) => tree.has(p);
  const readdir = () => ['Chilla2', 'half', 'Mine', 'easymed.uz'];
  const found = otherChillaDirs({ root: 'C:\\Users\\u\\Desktop\\mine', known: ['C:\\EasyMed-Chilla', 'D:\\nothing'], roots: ['C:\\Users\\u\\Desktop'], readdir, exists });
  assert.deepEqual(found, ['C:\\EasyMed-Chilla', 'C:\\Users\\u\\Desktop\\Chilla2']);
  assert.deepEqual(otherChillaDirs({ root: 'c:\\easymed-chilla', known: ['C:\\EasyMed-Chilla'], exists }), [], 'the install folder itself');
  assert.equal(isChillaInstall('C:\\Users\\u\\Desktop\\half', exists), false, 'no update history: not an install with data');
  assert.equal(ROOT_MARK, '.chilla-root');
});

test('pathsOverlap and samePath: Windows paths, any case', () => {
  assert.equal(pathsOverlap('C:\\a\\data', 'c:\\A\\DATA'), true);
  assert.equal(pathsOverlap('C:\\a', 'C:\\a\\data'), true);
  assert.equal(pathsOverlap('C:\\a\\data', 'C:\\a'), true);
  assert.equal(pathsOverlap('C:\\a\\data', 'C:\\ab'), false);
  assert.equal(pathsOverlap('C:\\old\\data', 'C:\\EasyMed-Chilla'), false);
  assert.equal(samePath('C:\\A\\runtime\\node.exe', 'c:\\a\\RUNTIME\\node.exe'), true);
  assert.equal(samePath('C:\\A', null), false);
});

test('maskProxy shows the proxy without a user name or password; proxyHasCredentials sees them', () => {
  assert.equal(maskProxy('http://user:secret@10.0.0.1:3128'), 'http://10.0.0.1:3128');
  assert.equal(maskProxy('http://proxy.local:8080/'), 'http://proxy.local:8080');
  assert.equal(maskProxy('not a url'), '(set)');
  assert.equal(proxyHasCredentials('http://user:secret@10.0.0.1:3128'), true);
  assert.equal(proxyHasCredentials('http://10.0.0.1:3128'), false);
});

test('looksLikeSqlite reads the 16-byte SQLite header', () => {
  assert.equal(looksLikeSqlite(Buffer.from('SQLite format 3\0' + 'x'.repeat(84), 'latin1')), true);
  assert.equal(looksLikeSqlite(Buffer.from('PK\x03\x04 not a database')), false);
  assert.equal(looksLikeSqlite(Buffer.alloc(0)), false);
});

test('isSetupOwnFile: only the updater\'s own small files may sit in data\\ before the copy', () => {
  for (const n of ['update.log', 'update.log.1', 'update.json', 'update-memo.json', 'update-memo.json.123.tmp', 'update-state.json', 'update-state.json.bak']) {
    assert.equal(isSetupOwnFile(n), true, n);
  }
  for (const n of ['easymed.db', 'easymed.db-wal', 'storage', '.telegram-key', 'backups', 'update.json.old']) {
    assert.equal(isSetupOwnFile(n), false, n);
  }
});

test('unknownMigrations: what the old program ran that the release does not know', () => {
  assert.deepEqual(unknownMigrations(['001_a.sql', '002_b.sql'], ['001_a.sql', '002_b.sql', '003_c.sql']), []);
  assert.deepEqual(unknownMigrations(['001_a.sql', '183_new.sql', 'README.md'], ['001_A.sql']), ['183_new.sql']);
});
