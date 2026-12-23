#!/usr/bin/env node
// SMOKE_BUNDLE_V1 — run a BUILT bundle the way the clinic runs it, before CI publishes it
// (.github/workflows/release.yml). Never shipped.
//   node scripts/smoke-bundle.mjs dist/chilla-<v>.tar.gz [--node <node.exe>]
// chilla-<v>.manifest.json must lie next to the tarball. In a new temp install root:
//   1. stageRelease, as setup does for a fresh folder (install/setup/setup-core.mjs firstVersion;
//      scripts/smoke-stage.mjs): the manifest signature against the keys of the clinic that
//      installs it (smokeKeys: this repo's two public keys; for a planned key change, the keys of
//      the tag before it, as the bundle is signed with the OLD release key), size, sha256,
//      unpacking with System32 tar.exe, no links, the version inside, .staged-ok; then
//      pointCurrent makes the `current` junction.
//   2. As EasyMed.cmd does: cwd = the root, EASYMED_ROOT=<root>\, EASYMED_DATA_DIR=<root>\data,
//      relative paths through the junction:
//        <node> --use-system-ca current\server\update-cli.js status  the status JSON, current = <v>
//        <node> --use-system-ca current\server\update-cli.js boot    exit 0, "boot: none"
//        <node> --use-system-ca current\server\index.js              installed mode: the update lock
//          is held, /api/health says { ok:true }, the updater runtime watches; then this script
//          stops it (its own child, by PID).
// Ports: a real EasyMed may run on this PC (9000, 8001, 2575, the lab forwarder's 47218, the
// update lock 47219). PORT, SITE_PORT and LIS_PORT get free ports of 20000-46999. The update lock
// cannot be moved, and must not be in production, so every node here runs under
// scripts/smoke-port-fence.cjs: in every thread, 47219 is moved to a free port, any other clinic
// port and anything not loopback is refused, and every listen and connect is logged. The run
// fails if the log shows a refusal or a clinic port, or (Windows) if netstat shows the server's
// PID on one. The temp root's data folder is only ever touched by the programs under test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);   // its release.config.json, public keys and tags decide which keys verify
const FENCE = path.join(HERE, 'smoke-port-fence.cjs');
const LOCK_PORT = 47219;   // server/updater/lock.js UPDATE_LOCK_PORT
const PORT_LOW = 20000;
const PORT_HIGH = 46999;   // above a low Windows dynamic range, below 47218/47219, no fetch-blocked port
const HEALTH_WAIT_MS = 90 * 1000;
const CLI_TIMEOUT_MS = 60 * 1000;

const say = (line) => console.log('smoke: ' + line);
class Failed extends Error {}
const fail = (why) => { throw new Failed(why); };

// the fence log lives beside the install root, never in its data folder
const work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chilla-smoke-')));
const fenceLog = path.join(work, 'fence.log');
process.env.SMOKE_FENCE_LOG = fenceLog;
delete process.env.SMOKE_PORT_MAP;
delete process.env.SMOKE_FENCE_FORBID;
const { CLINIC_PORTS } = createRequire(import.meta.url)(FENCE);   // this process is fenced too
const FORBIDDEN = new Set(CLINIC_PORTS);

// imported after the fence: nothing in them may bind or connect before it is in place
const { layout } = await import('../server/updater/paths.js');
const { makeLogger } = await import('../server/updater/log.js');
const { stageForSmoke } = await import('./smoke-stage.mjs');
const { pointCurrent, readCurrent, removeCurrentLink } = await import('../server/updater/junction.js');
const { assetNames } = await import('../server/updater/github.js');

function args() {
  const a = process.argv.slice(2);
  const out = { tar: null, node: process.execPath };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--node') out.node = path.resolve(a[++i] || '');
    else if (!out.tar) out.tar = path.resolve(a[i]);
    else fail(`unexpected argument ${a[i]}`);
  }
  if (!out.tar) fail('usage: node scripts/smoke-bundle.mjs dist/chilla-<v>.tar.gz [--node <node.exe>]');
  return out;
}

/** n distinct ports of PORT_LOW..PORT_HIGH that were free on 127.0.0.1 a moment ago. */
async function freePorts(n) {
  const got = [];
  for (let tries = 0; got.length < n; tries++) {
    if (tries > 200) fail('no free port found in 20000-46999');
    const p = PORT_LOW + Math.floor(Math.random() * (PORT_HIGH - PORT_LOW + 1));
    if (FORBIDDEN.has(p) || got.includes(p)) continue;
    const s = net.createServer();
    const ok = await new Promise((resolve) => {
      s.once('error', () => resolve(false));
      s.listen({ port: p, host: '127.0.0.1', exclusive: true }, () => resolve(true));
    });
    if (ok) {
      await new Promise((resolve) => s.close(resolve));
      got.push(p);
    }
  }
  return got;
}

/** Child output for a failure message: the first-run admin password of the temp database is left out. */
function shown(text) {
  return String(text || '').split(/\r?\n/).map((l) => (/password/i.test(l) ? '  (a line about a password, not shown)' : l)).join('\n').trim();
}

/** The TCP rows netstat shows for pid: [{ local, remote, state }] with numeric ports. Windows only. */
function netstatRows(pid) {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'NETSTAT.EXE');
  const text = execFileSync(exe, ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    + execFileSync(exe, ['-ano', '-p', 'TCPv6'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const portOf = (addr) => Number(addr.slice(addr.lastIndexOf(':') + 1));
  return text.split(/\r?\n/).map((l) => l.trim().split(/\s+/))
    .filter((c) => c.length === 5 && /^TCP$/i.test(c[0]) && Number(c[4]) === pid)
    .map((c) => ({ local: c[1], localPort: portOf(c[1]), remote: c[2], remotePort: portOf(c[2]), state: c[3] }));
}

/**
 * GET /api/health, or null. From a source port of PORT_LOW..PORT_HIGH: left to Windows, a source
 * port comes from its dynamic range, which on this PC (1024-14999) holds 2575, 8001 and 9000.
 */
function health(port) {
  let localPort;
  do { localPort = PORT_LOW + Math.floor(Math.random() * (PORT_HIGH - PORT_LOW + 1)); } while (FORBIDDEN.has(localPort));
  return new Promise((resolve) => {
    const req = http.get({
      host: '127.0.0.1', port, path: '/api/health', localAddress: '127.0.0.1', localPort, agent: false, timeout: 3000,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(body) : { status: res.statusCode }); } catch { resolve({ status: res.statusCode }); }
      });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));   // not up yet, or that source port was taken: the next try picks another
  });
}

/** The fence log: refusals, clinic ports, unfenced workers; and the lines worth printing. */
function readFence(roles) {
  let lines = [];
  try { lines = fs.readFileSync(fenceLog, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch (e) {
    fail(`the fence log cannot be read (${e.message})`);
  }
  const bad = [];
  const fenced = new Set(lines.filter((l) => l.op === 'fence').map((l) => `${l.pid}:${l.thread}`));
  for (const l of lines) {
    if (l.refused) bad.push(`refused: ${JSON.stringify(l)}`);
    const used = l.op === 'bound' ? l.port : (l.to ?? l.port);
    if (['listen', 'bound', 'connect', 'connected'].includes(l.op) && FORBIDDEN.has(used)) bad.push(`clinic port used: ${JSON.stringify(l)}`);
    if (l.op === 'connected' && FORBIDDEN.has(l.local)) bad.push(`clinic source port used: ${JSON.stringify(l)}`);
    if (l.op === 'worker' && !fenced.has(`${l.pid}:${l.id}`)) bad.push(`a worker ran without the fence: ${JSON.stringify(l)}`);
  }
  for (const pid of roles.keys()) {
    if (!fenced.has(`${pid}:0`)) bad.push(`${roles.get(pid)} (pid ${pid}) ran without the fence`);
  }
  const summary = [];
  for (const [pid, role] of roles) {
    const mine = lines.filter((l) => l.pid === pid);
    const bound = mine.filter((l) => l.op === 'bound').map((l) => `${l.host}:${l.port}${l.thread ? ` (worker ${l.thread})` : ''}`);
    const moved = mine.filter((l) => l.to !== undefined).map((l) => `${l.op} ${l.port}->${l.to}`);
    const conn = mine.filter((l) => l.op === 'connected').map((l) => `${l.to ?? l.port} from ${l.local}`);
    summary.push(`${role} (pid ${pid}): bound ${[...new Set(bound)].join(', ') || 'nothing'}`
      + (moved.length ? `; moved by the fence: ${[...new Set(moved)].join(', ')}` : '')
      + `; ${conn.length} connection(s)${conn.length ? ` (to port from source port: ${[...new Set(conn)].join(', ')})` : ''}`);
  }
  return { bad, summary, count: lines.length };
}

async function main() {
  const o = args();
  const m = path.basename(o.tar).match(/^chilla-(\d+\.\d+\.\d+)\.tar\.gz$/);
  if (!m) fail(`${o.tar} is not named chilla-<X.Y.Z>.tar.gz`);
  const v = m[1];
  const manifest = path.join(path.dirname(o.tar), assetNames(v).manifest);
  for (const f of [o.tar, manifest, o.node]) if (!fs.existsSync(f)) fail(`${f} is missing`);

  const root = path.join(work, 'EasyMed-Chilla');
  fs.mkdirSync(root);
  const L = layout(root);
  const roles = new Map([[process.pid, 'smoke-bundle']]);
  const [appPort, sitePort, lisPort, lockPort] = await freePorts(4);
  say(`node ${spawnSync(o.node, ['--version'], { encoding: 'utf8' }).stdout.trim()} (${o.node})`);
  say(`install root ${root}`);
  say(`ports: app ${appPort}, website ${sitePort}, LIS ${lisPort}, update lock ${LOCK_PORT} -> ${lockPort} (fence)`);

  // 1. what setup does for a fresh folder (update.log in the temp root, as at the clinic)
  const log = makeLogger(L.logFile, { echo: true });
  const st = await stageForSmoke({ repo: REPO, L, version: v, tarPath: o.tar, manifestPath: manifest, log });
  if (st.problem) fail(st.problem);
  say(`signature checked with ${st.said}`);
  if (!st.ok) fail(`stageRelease refused the bundle: ${st.reason}${st.detail ? ` (${st.detail})` : ''}`);
  pointCurrent(L, st.version);
  if (readCurrent(L) !== v) fail(`current does not lead to versions\\${v}`);
  say(`staged and linked: versions\\${v} (signature, sha256, unpack, .staged-ok), current -> ${v}`);

  // 2. as EasyMed.cmd
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(EASYMED_|SMOKE_)/i.test(k) || ['PORT', 'SITE_PORT', 'LIS_PORT', 'LIS_ENABLED', 'LIS_ALLOW_IPS', 'NODE_OPTIONS'].includes(k.toUpperCase())) delete env[k];
  }
  Object.assign(env, {
    EASYMED_ROOT: root + path.sep,
    EASYMED_DATA_DIR: L.dataDir,
    PORT: String(appPort), SITE_PORT: String(sitePort), LIS_PORT: String(lisPort),
    FX_FETCH: '0',   // FX_RATE_V1 — смоук не ходит на ofb.uz
    SMOKE_FENCE_LOG: fenceLog,
    SMOKE_PORT_MAP: JSON.stringify({ [LOCK_PORT]: lockPort }),
  });
  const pre = ['--use-system-ca', '--require', FENCE];
  const cli = path.join('current', 'server', 'update-cli.js');
  const runCli = (cmd) => {
    const r = spawnSync(o.node, [...pre, cli, cmd], { cwd: root, env, encoding: 'utf8', timeout: CLI_TIMEOUT_MS, windowsHide: true });
    if (r.pid) roles.set(r.pid, `update-cli ${cmd}`);
    if (r.error) fail(`update-cli.js ${cmd}: ${r.error.message}`);
    return r;
  };

  const s = runCli('status');
  let status = null;
  try { status = JSON.parse(s.stdout); } catch { /* checked below */ }
  if (s.status !== 0 || !status || status.current !== v || !Array.isArray(status.versions) || !status.versions.includes(v)) {
    fail(`update-cli.js status (exit ${s.status}) did not print the status JSON with current ${v}:\n${shown(s.stdout)}\n${shown(s.stderr)}`);
  }
  say(`update-cli.js status: current ${status.current}, versions ${status.versions.join(', ')}`);

  const b = runCli('boot');
  const bootLine = /\[updater\] boot: (\{.*\})/.exec(b.stdout);
  let boot = null;
  try { boot = bootLine && JSON.parse(bootLine[1]); } catch { /* checked below */ }
  if (b.status !== 0 || !boot || boot.action !== 'none') {
    fail(`update-cli.js boot (exit ${b.status}) did not say "boot: none":\n${shown(b.stdout)}\n${shown(b.stderr)}`);
  }
  say(`update-cli.js boot: exit 0, ${JSON.stringify(boot)}`);

  const child = spawn(o.node, [...pre, path.join('current', 'server', 'index.js')], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  roles.set(child.pid, 'server');
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let exited = null;
  const gone = new Promise((resolve) => child.once('exit', (code, signal) => { exited = { code, signal }; resolve(); }));
  try {
    const until = Date.now() + HEALTH_WAIT_MS;
    let h = null;
    while (!exited && Date.now() < until) {
      h = await health(appPort);
      if (h && h.ok === true) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (exited) fail(`the server exited (code ${exited.code}) before it answered /api/health:\n${shown(out)}`);
    if (!(h && h.ok === true)) fail(`the server did not answer /api/health within ${HEALTH_WAIT_MS / 1000} s:\n${shown(out)}`);
    say(`server pid ${child.pid}: /api/health -> ${JSON.stringify(h)}`);
    // the runtime line is written in the same listen callback as the banner: give the pipe a moment
    for (let i = 0; i < 20 && !/\[updater\] runtime: watching for updates/.test(out); i++) await new Promise((r) => setTimeout(r, 250));
    if (!/\[updater\] runtime: watching for updates \(running /.test(out)) fail(`the server is not in installed mode (no updater runtime):\n${shown(out)}`);
    if (/update lock cannot be taken/.test(out)) fail(`the server could not take the update lock:\n${shown(out)}`);
    say('installed mode: update lock taken, updater runtime watching');
    if (process.platform === 'win32') {
      const rows = netstatRows(child.pid);
      const clinic = rows.filter((r) => FORBIDDEN.has(r.localPort) || FORBIDDEN.has(r.remotePort));
      if (clinic.length) fail(`netstat shows the server on a clinic port: ${JSON.stringify(clinic)}`);
      const listening = [...new Set(rows.filter((r) => /^LISTEN/i.test(r.state)).map((r) => r.localPort))].sort((x, y) => x - y);
      for (const p of [appPort, sitePort, lisPort, lockPort]) {
        if (!listening.includes(p)) fail(`netstat does not show the server listening on ${p} (it listens on ${listening.join(', ')})`);
      }
      say(`netstat, pid ${child.pid}: listening on ${rows.filter((r) => /^LISTEN/i.test(r.state)).map((r) => r.local).join(', ')}; `
        + `no clinic port among its ${rows.length} TCP row(s)`);
    }
  } finally {
    if (!exited) {
      child.kill();   // our own child, by PID
      await Promise.race([gone, new Promise((r) => setTimeout(r, 10000))]);
    }
  }
  if (!exited) fail(`the server (pid ${child.pid}) did not stop`);
  say(`server stopped (pid ${child.pid})`);

  const fence = readFence(roles);
  for (const line of fence.summary) say('fence: ' + line);
  if (fence.bad.length) fail(`the port fence saw ${fence.bad.length} problem(s):\n${fence.bad.join('\n')}`);
  say(`fence: ${fence.count} log lines, no refusal, no clinic port (${[...FORBIDDEN].join(', ')})`);
}

let code = 0;
try {
  await main();
  say('OK');
} catch (e) {
  code = 1;
  console.error('smoke: FAILED: ' + (e instanceof Failed ? e.message : (e && e.stack) || e));
} finally {
  try { removeCurrentLink(layout(path.join(work, 'EasyMed-Chilla'))); } catch { /* none, or rm below */ }
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) {
    console.error(`smoke: could not remove ${work} (${e.code || e.message})`);
  }
}
process.exit(code);
