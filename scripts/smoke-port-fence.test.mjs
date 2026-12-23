// Tests for the SMOKE_BUNDLE_V1 port fence (scripts/smoke-port-fence.cjs). It is a safety
// device: these tests never try a clinic port to see it refused. They forbid a free test port
// of their own (SMOKE_FENCE_FORBID) and check the clinic list as data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freeTestPort, tmpDir } from '../server/updater/testkit.js';

const FENCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'smoke-port-fence.cjs');

// What runs under the fence: the listen and connect forms the server and lock.js use, in the
// main thread and in worker threads (one with execArgv: [] as lock.js starts it, one inheriting).
const CHILD = `
import net from 'node:net';
import { Worker } from 'node:worker_threads';
const P = JSON.parse(process.env.FENCE_TEST_PORTS);
const out = {};
const listen = (args) => new Promise((resolve) => {
  const s = net.createServer((c) => c.end('hi'));
  s.once('error', (e) => resolve({ error: e.code, s }));
  s.listen(...args, () => resolve({ port: s.address().port, host: s.address().address, s }));
});
const connect = (args) => new Promise((resolve) => {
  const c = net.connect(...args);
  let got = '';
  c.on('data', (d) => { got += d; });
  c.once('error', (e) => resolve({ error: e.code }));
  c.once('end', () => resolve({ got }));
});
const inWorker = (execArgv, mapped) => new Promise((resolve) => {
  const src = "const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');"
    + "const net = process.getBuiltinModule('node:net');"
    + "const a = net.createServer(); a.once('error', (e) => {"
    + "  const b = net.createServer(); b.listen({ port: workerData.mapped, host: '127.0.0.1', exclusive: true }, () => {"
    + "    parentPort.postMessage({ forbidden: e.code, mapped: b.address().port }); b.close(); });"
    + "}); a.listen({ port: workerData.forbidden, host: '127.0.0.1', exclusive: true });";
  const w = new Worker(src, { eval: true, ...(execArgv ? { execArgv } : {}), workerData: { forbidden: P.forbid, mapped } });
  w.once('message', resolve);
  w.once('error', (e) => resolve({ error: String(e) }));
});

const f1 = await listen([P.forbid, '127.0.0.1']);
out.listenForbidden = f1.error || 'bound ' + f1.port;
const f2 = await listen([{ port: P.forbid, host: '0.0.0.0' }]);
out.listenForbiddenOptions = f2.error || 'bound ' + f2.port;
const m = await listen([P.mapFrom, '0.0.0.0']);
out.mapped = m.port;
out.mappedHost = m.host;
// a source port of the test range: left to Windows it may be 2575, 8001 or 9000 on this PC
out.connectMapped = (await connect([{ port: P.mapFrom, host: '127.0.0.1', localAddress: '127.0.0.1', localPort: P.src }])).got || 'failed';
out.connectForbidden = (await connect([{ port: P.forbid, host: '127.0.0.1' }])).error;
out.connectOutside = (await connect([443, '192.0.2.1'])).error;
const w = await listen([{ port: P.wild }]);
out.wildcardHost = w.host;
out.workerEmpty = await inWorker([], P.mapFrom2);
out.workerInherit = await inWorker(null, P.mapFrom3);
for (const x of [m, w]) x.s.close();
console.log(JSON.stringify(out));
`;

test('the fence refuses forbidden ports, moves mapped ones, keeps to loopback, in every thread', async (t) => {
  const dir = tmpDir('fence-test-');
  const log = path.join(dir, 'fence.log');
  const P = {};
  for (const k of ['forbid', 'mapFrom', 'mapTo', 'mapFrom2', 'mapTo2', 'mapFrom3', 'mapTo3', 'wild', 'src']) {
    let p;
    do { p = await freeTestPort(); } while (Object.values(P).includes(p));
    P[k] = p;
  }
  const r = spawnSync(process.execPath, ['--require', FENCE, '--input-type=module', '-e', CHILD], {
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      FENCE_TEST_PORTS: JSON.stringify(P),
      SMOKE_FENCE_LOG: log,
      SMOKE_FENCE_FORBID: String(P.forbid),
      SMOKE_PORT_MAP: JSON.stringify({ [P.mapFrom]: P.mapTo, [P.mapFrom2]: P.mapTo2, [P.mapFrom3]: P.mapTo3 }),
    },
  });
  t.diagnostic(r.stderr);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.listenForbidden, 'EACCES');
  assert.equal(out.listenForbiddenOptions, 'EACCES');
  assert.equal(out.mapped, P.mapTo);
  assert.equal(out.mappedHost, '127.0.0.1');
  assert.equal(out.connectMapped, 'hi');
  assert.equal(out.connectForbidden, 'ECONNREFUSED');
  assert.equal(out.connectOutside, 'ECONNREFUSED');
  assert.equal(out.wildcardHost, '127.0.0.1');
  assert.deepEqual(out.workerEmpty, { forbidden: 'EACCES', mapped: P.mapTo2 });
  assert.deepEqual(out.workerInherit, { forbidden: 'EACCES', mapped: P.mapTo3 });

  const lines = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const workers = lines.filter((l) => l.op === 'worker').map((l) => l.id);
  const fenced = new Set(lines.filter((l) => l.op === 'fence' && !l.main).map((l) => l.thread));
  assert.equal(workers.length, 2);
  for (const id of workers) assert.ok(fenced.has(id), `worker ${id} ran without the fence`);
  // nothing reached the OS on the forbidden port, and every refusal is written down
  assert.ok(lines.every((l) => !(l.op === 'bound' && l.port === P.forbid)));
  assert.equal(lines.filter((l) => l.refused).length, 6);
  assert.ok(lines.some((l) => l.op === 'connect' && l.host === '192.0.2.1' && l.why === 'not loopback'));
  assert.ok(lines.some((l) => l.op === 'connected' && l.port === P.mapFrom && l.to === P.mapTo && l.local === P.src));
});

// The real lock.js under the fence, at a test port standing in for 47219: its worker binds the
// mapped port, and a second lock's ask (a connect from the main thread) reaches that holder.
const LOCK_CHILD = `
const { updateLock } = await import(process.env.FENCE_TEST_LOCK);
const port = Number(process.env.FENCE_TEST_FROM);
const a = updateLock({ port, retries: 0, silentMs: 5000, log: () => {} });
const b = updateLock({ port, retries: 0, silentMs: 5000, log: () => {} });
const first = await a.acquire();
const second = await b.acquire();
await a.release();
console.log(JSON.stringify({ first, second }));
process.exit(0);
`;

test('lock.js under the fence holds the mapped port, and a second lock sees it held', async (t) => {
  const dir = tmpDir('fence-lock-');
  const log = path.join(dir, 'fence.log');
  const from = await freeTestPort();
  let to;
  do { to = await freeTestPort(); } while (to === from);
  const lockUrl = new URL('../server/updater/lock.js', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--require', FENCE, '--input-type=module', '-e', LOCK_CHILD], {
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      FENCE_TEST_LOCK: lockUrl,
      FENCE_TEST_FROM: String(from),
      SMOKE_FENCE_LOG: log,
      SMOKE_PORT_MAP: JSON.stringify({ [from]: to }),
    },
  });
  t.diagnostic(r.stderr);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.deepEqual(out.first, { ok: true });
  assert.deepEqual(out.second, { ok: false, reason: 'busy', code: 'EADDRINUSE' });
  const lines = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const bound = lines.filter((l) => l.op === 'bound');
  assert.ok(bound.length >= 1 && bound.every((l) => l.port === to && l.thread !== 0), JSON.stringify(bound));
  assert.ok(lines.some((l) => l.op === 'connect' && l.port === from && l.to === to && l.thread === 0));
  assert.ok(lines.every((l) => l.op !== 'bound' || l.port !== from));
});

test('the fence always guards the clinic ports, and never maps onto a forbidden one', () => {
  // read as text: requiring the fence here would fence this test process too
  const src = fs.readFileSync(FENCE, 'utf8');
  const list = src.match(/const CLINIC_PORTS = Object\.freeze\(\[([^\]]*)\]\)/);
  assert.ok(list, 'CLINIC_PORTS not found');
  assert.deepEqual(list[1].split(',').map((s) => Number(s.trim())).sort((a, b) => a - b), [2575, 8001, 9000, 47218, 47219]);
  assert.match(src, /!FORBIDDEN\.has\(t\)/);
});
