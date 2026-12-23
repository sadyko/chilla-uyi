import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { updateLock, UPDATE_LOCK_PORT, LOCK_BANNER } from './lock.js';
import { freeTestPort, listenOnTestPort } from './testkit.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('the production lock port is 47219 (tests never bind it)', () => {
  assert.equal(UPDATE_LOCK_PORT, 47219);
});

test('freeTestPort never hands out a port the clinic uses', async () => {
  for (let i = 0; i < 20; i++) {
    const p = await freeTestPort();
    assert.ok(![9000, 8001, 2575, 47218, 47219].includes(p), `port ${p}`);
    assert.ok(p > 0 && p < 65536);
  }
});

test('one holder at a time; acquire is idempotent for the holder; release frees it', async () => {
  const port = await freeTestPort();
  const a = updateLock({ port, retries: 0 });
  const b = updateLock({ port, retries: 0 });
  try {
    assert.equal(a.held, false, 'nothing is bound before acquire');
    assert.equal(a.port, port, 'for messages');
    assert.deepEqual(await a.acquire(), { ok: true });
    assert.equal(a.held, true);
    assert.deepEqual(await a.acquire(), { ok: true }, 'the holder may ask again');
    const busy = await b.acquire();
    assert.equal(busy.ok, false);
    assert.equal(busy.reason, 'busy');
    assert.equal(b.held, false);
    await a.release();
    assert.equal(a.held, false);
    assert.deepEqual(await b.acquire(), { ok: true });
  } finally {
    await a.release();
    await b.release();
  }
});

test('a busy lock is asked again a few times before it counts as busy', async () => {
  const port = await freeTestPort();
  const a = updateLock({ port, retries: 0 });
  const b = updateLock({ port, retries: 5, retryMs: 30 });
  try {
    await a.acquire();
    setTimeout(() => { a.release(); }, 40);   // the other holder is just exiting
    assert.deepEqual(await b.acquire(), { ok: true });
  } finally {
    await a.release();
    await b.release();
  }
});

test('the lock only listens on 127.0.0.1, answers anyone who connects with its banner and closes', async () => {
  const port = await freeTestPort();
  const a = updateLock({ port, retries: 0 });
  try {
    await a.acquire();
    const got = await new Promise((resolve, reject) => {
      let text = '';
      const s = net.connect({ port, host: '127.0.0.1' });
      s.on('error', reject);
      s.on('data', (d) => { text += d; });
      s.on('close', () => resolve(text));
    });
    assert.equal(got, LOCK_BANNER);
    assert.equal(LOCK_BANNER, 'EASYMED-UPDATE-LOCK 1\n');
  } finally { await a.release(); }
});

/** A stand-in for another program on the port: `onConn(socket, n, server)` decides what it does (n counts from 1). */
async function otherProgram(onConn) {
  const sockets = new Set();
  let conns = 0;
  const server = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); conns += 1; onConn(s, conns, server); });
  const port = await listenOnTestPort(server);
  return {
    port,
    get conns() { return conns; },
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => { if (server.listening) server.close(() => resolve()); else resolve(); });
    },
  };
}

const waitUntil = async (f, ms = 5000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('another program on the port is FOREIGN (an error, not busy) when it answers with other bytes or closes before the banner', async () => {
  // [what it does, how many times it is asked]: a close or reset with no bytes is what a holder
  // letting go also does, so it is FOREIGN only when it happens again on the second ask
  const kinds = {
    'other bytes': [(s) => s.write('SSH-2.0-other\r\n'), 1],
    'another banner': [(s) => s.write('EASYMED-UPDATE-LOCK 2\n'), 1],
    'closes at once': [(s) => s.end(), 2],
    'resets at once': [(s) => s.destroy(), 2],
    'half a banner, then closes': [(s) => s.end(LOCK_BANNER.slice(0, 8)), 1],
  };
  for (const [kind, [onConn, asked]] of Object.entries(kinds)) {
    const other = await otherProgram(onConn);
    try {
      const t0 = Date.now();
      const r = await updateLock({ port: other.port, retries: 0, silentMs: 5000 }).acquire();
      assert.deepEqual([r.ok, r.reason, r.code], [false, 'error', 'FOREIGN'], kind);
      assert.match(r.detail, new RegExp(`another program listens on 127\\.0\\.0\\.1:${other.port}`));
      assert.ok(Date.now() - t0 < 2000, kind);
      assert.equal(other.conns, asked, kind);
    } finally { await other.close(); }
  }
});

test('a holder that lets go while it is asked (a close or reset with no bytes) is not FOREIGN: the lock is taken, or busy', async () => {
  for (const drop of ['close', 'reset']) {
    const leaving = await otherProgram((s, n, server) => {   // the holder exits: its pending connection is dropped
      if (drop === 'close') s.end(); else s.destroy();
      server.close();
    });
    const a = updateLock({ port: leaving.port, retries: 0, silentMs: 5000 });
    try {
      assert.deepEqual(await a.acquire(), { ok: true }, drop);
      assert.equal(a.held, true);
    } finally { await a.release(); await leaving.close(); }
  }
  // dropped once, then the next holder (another EasyMed) answers: busy
  const handedOver = await otherProgram((s, n) => { if (n === 1) s.destroy(); else s.end(LOCK_BANNER); });
  try {
    const r = await updateLock({ port: handedOver.port, retries: 0, silentMs: 5000 }).acquire();
    assert.deepEqual(r, { ok: false, reason: 'busy', code: 'EADDRINUSE' });
    assert.equal(handedOver.conns, 2);
  } finally { await handedOver.close(); }
});

// One hand-over at a time, by a holder in its own process (EasyMed's updaters let go by exiting;
// the 'release' holder releases, then exits). The asker that takes over keeps the lock until
// every other asker has asked once more, and they must get its banner. It must not let go at
// once in this process, which goes on running: that would be a second hand-over inside one ask
// (two drops in a row are FOREIGN by design, lock.js), and a lock worker that stops while its
// process lives on can leave a connection that arrived just then accepted by Windows but never
// answered nor closed until the process exits (an ask waits silentMs on it: SILENT).
test('hand-overs (the holder exits or releases while others keep asking) never give FOREIGN', async () => {
  const url = pathToFileURL(path.join(HERE, 'lock.js')).href;
  const results = {};
  const late = {};   // the asks made after someone took over
  for (const mode of ['exit', 'release']) {
    for (let i = 0; i < 4; i++) {
      const port = await freeTestPort();
      const code = `import { updateLock } from ${JSON.stringify(url)};
const l = updateLock({ port: ${port}, retries: 0 });
await l.acquire(); console.log('held'); setInterval(() => {}, 1000);
setTimeout(async () => { ${mode === 'release' ? 'await l.release();' : ''} process.exit(0); }, ${150 + i * 60});`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
      let alive = true;
      child.on('exit', () => { alive = false; });
      let taker = null;
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('the holder did not start')), 10000);
          child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
        });
        const deadline = Date.now() + 8000;   // only if nobody can take over: the test fails
        const asker = async () => {
          for (;;) {
            if (Date.now() > deadline) throw new Error(`nobody took over from the ${mode} holder: ${JSON.stringify(results)}`);
            const after = taker !== null;
            const l = updateLock({ port, retries: 0, silentMs: 3000 });
            const r = await l.acquire();
            const k = r.ok ? 'ok' : `${r.reason}:${r.code}`;
            results[k] = (results[k] || 0) + 1;
            if (after) late[k] = (late[k] || 0) + 1;
            if (r.ok) { taker = l; return; }
            if (after) return;
          }
        };
        await Promise.all([asker(), asker(), asker(), asker()]);
      } finally {
        if (taker) await taker.release();
        if (alive) child.kill();
      }
    }
  }
  assert.equal(results['error:FOREIGN'], undefined, JSON.stringify(results));
  assert.equal(results['busy:SILENT'], undefined, JSON.stringify(results));
  assert.equal(results.ok, 8, `one asker took over from each holder: ${JSON.stringify(results)}`);
  assert.deepEqual(late, { 'busy:EADDRINUSE': 24 }, 'every other asker then got the banner of the one that took over');
});

/** acquire() with the lock's worker caught, so that a test can make it die. */
async function acquireCatching(lock) {
  let worker = null;
  const realUnref = Worker.prototype.unref;
  Worker.prototype.unref = function unref() { worker = this; return realUnref.call(this); };
  try {
    assert.deepEqual(await lock.acquire(), { ok: true });
  } finally { Worker.prototype.unref = realUnref; }
  assert.ok(worker, 'the worker was caught');
  return worker;
}

test('a lock worker that dies after acquire is noticed: logged, onLost once, held false; it can be taken again', async () => {
  const port = await freeTestPort();
  const logs = [];
  const lost = [];
  const a = updateLock({ port, retries: 0, log: (m) => logs.push(m), onLost: (info) => lost.push(info) });
  try {
    const worker = await acquireCatching(a);
    await worker.terminate();   // in real life: out of memory, or a bug in the worker
    await waitUntil(() => lost.length > 0);
    assert.equal(a.held, false);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].port, port);
    assert.match(lost[0].detail, /the lock worker stopped/);
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`^lock lost: the lock worker stopped \\(exit \\d+\\); port ${port} is no longer held`));
    assert.deepEqual(await a.acquire(), { ok: true }, 'the port is free again: taken back');
    assert.equal(a.held, true);
    await a.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(lost.length, 1, 'release() is not a loss');
    assert.equal(logs.length, 1);
  } finally { await a.release(); }
});

test('a normal release() never calls onLost; an onLost that throws changes nothing', async () => {
  const port = await freeTestPort();
  const lost = [];
  const a = updateLock({ port, retries: 0, log: () => {}, onLost: (info) => lost.push(info) });
  await a.acquire();
  await a.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(lost, []);
  const b = updateLock({ port, retries: 0, log: () => {}, onLost: () => { throw new Error('caller bug'); } });
  const worker = await acquireCatching(b);
  await worker.terminate();
  await waitUntil(() => !b.held);
  assert.deepEqual(await b.acquire(), { ok: true });
  await b.release();
});

test('without a log option, a lost lock is told on stderr as "[updater] lock lost: ..."', async () => {
  const port = await freeTestPort();
  const url = pathToFileURL(path.join(HERE, 'lock.js')).href;
  const code = `import { Worker } from 'node:worker_threads';
import { updateLock } from ${JSON.stringify(url)};
let w = null;
const realUnref = Worker.prototype.unref;
Worker.prototype.unref = function unref() { w = this; return realUnref.call(this); };
const l = updateLock({ port: ${port}, retries: 0 });
await l.acquire();
await w.terminate();
await new Promise((resolve) => setTimeout(resolve, 100));
console.log(JSON.stringify({ held: l.held }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '{"held":false}');
  assert.match(r.stderr, new RegExp(`^\\[updater\\] lock lost: the lock worker stopped \\(exit \\d+\\); port ${port} is no longer held`, 'm'));
});

test('a holder that accepts and says nothing is busy (fail closed: code SILENT), after the whole silent wait', async () => {
  const other = await otherProgram(() => { /* keeps the connection open, silent */ });
  try {
    const t0 = Date.now();
    const r = await updateLock({ port: other.port, retries: 0, silentMs: 300 }).acquire();
    assert.deepEqual([r.ok, r.reason, r.code], [false, 'busy', 'SILENT']);
    assert.ok(Date.now() - t0 >= 280, 'it waited the whole silent limit');
  } finally { await other.close(); }
});

test('a genuine holder busy on its main thread still answers the banner at once (from its worker thread)', async () => {
  const port = await freeTestPort();
  const url = pathToFileURL(path.join(HERE, 'lock.js')).href;
  const code = `import { updateLock } from ${JSON.stringify(url)};
const l = updateLock({ port: ${port}, retries: 0 });
console.log(JSON.stringify(await l.acquire()));
process.stdin.once('data', () => {
  console.log('blocking');
  const t = Date.now();
  while (Date.now() - t < 2500) { /* synchronous work: a database copy, a sha256 */ }
  console.log('unblocked');
});
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  const waitFor = (text) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${text}" from the holder: ${out}`)), 10000);
    const check = () => { if (out.includes(text)) { clearTimeout(timer); resolve(); } };
    child.stdout.on('data', (d) => { out += d; check(); });
    child.on('exit', (c) => { clearTimeout(timer); reject(new Error('child exited ' + c)); });
    check();
  });
  try {
    await waitFor('{"ok":true}');
    child.stdin.write('go\n');
    await waitFor('blocking');
    const t0 = Date.now();
    const r = await updateLock({ port, retries: 0, silentMs: 1500 }).acquire();
    const ms = Date.now() - t0;
    assert.deepEqual([r.ok, r.reason, r.code], [false, 'busy', 'EADDRINUSE'], 'the banner came: busy, neither SILENT nor FOREIGN');
    assert.ok(ms < 1000, `answered in ${ms} ms while the holder's main thread was blocked`);
    assert.equal(out.includes('unblocked'), false, 'still blocked when the answer came');
  } finally {
    child.kill();
  }
});

test('the lock never keeps its process alive on its own', async () => {
  const port = await freeTestPort();
  const url = pathToFileURL(path.join(HERE, 'lock.js')).href;
  const code = `import { updateLock } from ${JSON.stringify(url)};
console.log(JSON.stringify(await updateLock({ port: ${port}, retries: 0 }).acquire()));`;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '{"ok":true}');
  assert.ok(Date.now() - t0 < 10000);
});

test('a lock that cannot be bound for another reason is an error, not busy', async () => {
  const a = updateLock({ port: await freeTestPort(), host: '192.0.2.1', retries: 0 });   // TEST-NET: not on this PC
  const r = await a.acquire();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'error');
  assert.equal(typeof r.code, 'string');
  assert.equal(a.held, false);
});

test('the operating system frees the lock when its holder dies', async () => {
  const port = await freeTestPort();
  const url = pathToFileURL(path.join(HERE, 'lock.js')).href;
  const code = `import { updateLock } from ${JSON.stringify(url)};
const l = updateLock({ port: ${port}, retries: 0 });
const r = await l.acquire();
console.log(JSON.stringify(r));
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const line = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) resolve(out.trim()); });
      child.on('exit', (c) => reject(new Error('child exited ' + c)));
    });
    assert.deepEqual(JSON.parse(line), { ok: true });
    const mine = updateLock({ port, retries: 0 });
    assert.equal((await mine.acquire()).reason, 'busy', 'another process holds it');
    const gone = new Promise((resolve) => child.on('exit', resolve));
    child.kill();
    await gone;
    const again = updateLock({ port, retries: 10, retryMs: 50 });
    try {
      assert.deepEqual(await again.acquire(), { ok: true });
    } finally { await again.release(); }
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
