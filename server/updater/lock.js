import net from 'node:net';
import { Worker } from 'node:worker_threads';

// UPDATER_V1 — one updater at a time on this PC (plan carry-forward (a)). The running
// server's updater runtime and every update-cli.js command (boot, crashed, recover,
// check) take this lock. It is a TCP listen on 127.0.0.1: the operating system frees it
// the moment its process dies, so a killed holder never leaves it stuck (the same
// pattern as the lab forwarder's src\lock.js on 47218).
// The listening socket lives in a worker thread, which answers everyone who connects with
// LOCK_BANNER and closes: synchronous work on the holder's main thread (a database copy, a
// sha256, a restore, better-sqlite3 queries) never delays the answer. That is how a second
// updater tells "another EasyMed holds the lock" (the banner) from "another program sits on
// the port" (other bytes, or part of the banner). A close or reset with no bytes is also what
// a holder letting go does to a connection it had not answered yet, so it means "listen once
// more, then ask again"; only a second one is another program. One that accepts and says
// nothing counts as busy (fail closed): it may be a holder starved of CPU. A worker that dies
// while it holds the lock is logged ("[updater] lock lost: ...") and reported to onLost.
// Tests must NEVER use this port: they pass their own (testkit.freeTestPort()).
export const UPDATE_LOCK_PORT = 47219;
export const LOCK_BANNER = 'EASYMED-UPDATE-LOCK 1\n';
const HOST = '127.0.0.1';
const SILENT_MS = 30 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The worker: listen, say so, answer every connection with the banner; 'close' stops it.
// process.getBuiltinModule works whether the eval'd source is read as CommonJS or as an ES
// module, and execArgv: [] keeps the parent's flags (--input-type, preloads) out of it.
const WORKER_SOURCE = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const net = process.getBuiltinModule('node:net');
const { port, host, banner } = workerData;
const server = net.createServer((socket) => {
  socket.on('error', () => { /* the other side went away */ });
  socket.setTimeout(2000, () => socket.destroy());
  socket.end(banner);
});
server.once('error', (e) => parentPort.postMessage({ ok: false, code: String((e && e.code) || 'error'), detail: String((e && e.message) || e) }));
server.listen({ port, host, exclusive: true }, () => {
  server.on('error', () => { /* a listening server has nothing to fail on */ });
  parentPort.postMessage({ ok: true });
});
parentPort.on('message', (m) => { if (m === 'close') server.close(() => process.exit(0)); });
`;

/** Start a worker that listens: { ok:true, worker } | { ok:false, code, detail }. */
function listenInWorker(port, host) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(WORKER_SOURCE, { eval: true, execArgv: [], workerData: { port, host, banner: LOCK_BANNER } });
    } catch (e) {
      resolve({ ok: false, code: String((e && e.code) || 'error'), detail: String((e && e.message) || e) });
      return;
    }
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (r.ok) {
        worker.unref();   // the lock never keeps the process alive on its own
        resolve({ ok: true, worker });
      } else {
        worker.terminate().catch(() => {});
        resolve(r);
      }
    };
    worker.on('message', (m) => finish(m && m.ok ? { ok: true } : { ok: false, code: (m && m.code) || 'error', detail: (m && m.detail) || 'error' }));
    worker.on('error', (e) => finish({ ok: false, code: String((e && e.code) || 'error'), detail: String((e && e.message) || e) }));
    worker.on('exit', (c) => finish({ ok: false, code: 'error', detail: `the lock worker stopped (${c})` }));
  });
}

/**
 * Who sits on the port:
 *   'updater'  it answered LOCK_BANNER
 *   'foreign'  it answered other bytes, or part of the banner and then closed / reset
 *   'dropped'  it closed or reset the connection without a byte: a holder letting go (exit,
 *              release) does that to a connection waiting for its answer; so does a program
 *              that drops every connection
 *   'silent'   it accepted and said nothing for silentMs, or connecting failed for another reason
 *              (cannot tell: fail closed)
 *   'gone'     nobody (ECONNREFUSED): the holder has just exited
 */
function whoHolds(port, host, silentMs) {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    let connected = false;
    let timer = null;
    const socket = net.connect({ port, host });
    const finish = (who) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(who);
    };
    timer = setTimeout(() => finish('silent'), silentMs);
    const judge = () => finish(buf.startsWith(LOCK_BANNER) ? 'updater' : buf.length ? 'foreign' : 'dropped');
    socket.setEncoding('latin1');
    socket.on('connect', () => { connected = true; });
    socket.on('data', (d) => {
      buf += d;
      if (buf.length >= LOCK_BANNER.length || !LOCK_BANNER.startsWith(buf)) judge();
    });
    socket.on('end', judge);
    socket.on('close', () => { if (connected) judge(); });
    socket.on('error', (e) => {
      const code = e && e.code;
      if (connected) judge();   // a reset before the whole banner
      else if (code === 'ECONNREFUSED') finish('gone');
      else finish(code === 'ECONNRESET' || code === 'ECONNABORTED' ? 'dropped' : 'silent');
    });
  });
}

/**
 * The single-instance lock. Nothing is bound until acquire().
 *   acquire() -> { ok:true }                              held by this lock object (asking again is fine);
 *                                                          resolves once its worker really listens
 *             -> { ok:false, reason:'busy', code:'EADDRINUSE' }  another updater holds it: EADDRINUSE after
 *                                                          `retries` more tries, `retryMs` apart (a holder
 *                                                          that is just exiting gets a moment), and the
 *                                                          port answered LOCK_BANNER
 *             -> { ok:false, reason:'busy', code:'SILENT', detail }  the port accepted but said nothing for
 *                                                          silentMs (SILENT_MS, 30 s): another launcher or
 *                                                          another program. Busy, so that no caller ever
 *                                                          goes on beside a holder that is only slow
 *             -> { ok:false, reason:'error', code, detail } it cannot be bound for another reason, e.g.
 *                                                          EACCES when Windows reserves the port, or
 *                                                          code 'FOREIGN': another program listens on it
 *                                                          (other bytes, part of the banner, or a close
 *                                                          without a byte on two asks in a row; after the
 *                                                          first one it listens once more, as the holder
 *                                                          may just be letting go).
 *                                                          No updater can be shown to hold it: do nothing
 *                                                          destructive, but this is not "already running"
 *   release() -> frees it (tests, or a clean shutdown; process exit frees it anyway). On Windows
 *                a connection that arrives just as it lets go can be left accepted but never
 *                answered nor closed until this process exits: whoever asked then waits silentMs
 *                and gets SILENT. EasyMed lets go by exiting (update-cli.js ends with
 *                process.exit), which closes it; a test that releases and goes on asking in the
 *                same process meets it (seen under load: lock.test.js hand-overs).
 *   held      -> true while this object holds it (false as soon as its worker is gone)
 *   port      -> the port it uses (for messages)
 * log(line): where "lock lost: ..." goes (default: stderr, as "[updater] lock lost: ...").
 * onLost({ port, detail }): called once when the worker holding the lock stops or fails
 * without release() (out of memory, a bug): the port is free and anyone may take it; never
 * after release(). acquire() may take it back.
 * Never throws.
 */
export function updateLock({
  port = UPDATE_LOCK_PORT, host = HOST, retries = 3, retryMs = 250, silentMs = SILENT_MS,
  log = (line) => console.error('[updater] ' + line), onLost = null,
} = {}) {
  let worker = null;
  let pending = null;
  /** The worker w stopped or failed while it held the lock (release() clears worker first). */
  function lost(w, detail) {
    if (worker !== w) return;
    worker = null;
    try { log(`lock lost: ${detail}; port ${port} is no longer held`); } catch { /* logging never breaks it */ }
    if (typeof onLost === 'function') {
      try { onLost({ port, detail }); } catch { /* the caller's problem, not the lock's */ }
    }
  }
  /** One listen: { ok:true } | { inUse:true } | an error result. */
  async function tryListen() {
    let r;
    try { r = await listenInWorker(port, host); } catch (e) { r = { ok: false, code: 'error', detail: String((e && e.message) || e) }; }
    if (r.ok) {
      const w = r.worker;
      worker = w;
      // it died: the port is free again, and not held
      w.on('error', (e) => lost(w, `the lock worker failed (${String((e && (e.code || e.message)) || e)})`));
      w.on('exit', (c) => lost(w, `the lock worker stopped (exit ${c})`));
      return { ok: true };
    }
    if (r.code === 'EADDRINUSE') return { inUse: true };
    return { ok: false, reason: 'error', code: r.code, detail: r.detail || r.code };
  }
  async function acquireOnce() {
    for (let i = 0; ; i += 1) {
      const r = await tryListen();
      if (!r.inUse) return r;
      if (i >= retries) break;
      await sleep(retryMs);
    }
    const busy = { ok: false, reason: 'busy', code: 'EADDRINUSE' };
    const foreign = { ok: false, reason: 'error', code: 'FOREIGN', detail: `another program listens on ${host}:${port}` };
    const until = Date.now() + silentMs;   // the silent wait covers both asks together
    for (let asked = 1; ; asked += 1) {
      const who = await whoHolds(port, host, Math.max(1, until - Date.now()));
      if (who === 'updater') return busy;
      if (who === 'silent') {
        return { ok: false, reason: 'busy', code: 'SILENT', detail: `${host}:${port} accepts connections but does not answer` };
      }
      if (who === 'foreign' || (who === 'dropped' && asked > 1)) return foreign;
      // 'gone', or a first 'dropped': the holder is letting go just now - listen once more
      const r = await tryListen();
      if (!r.inUse) return r;
      if (who === 'gone') return busy;   // taken in between
      // dropped, and the port is still in use: ask again (a new holder, or the same program)
    }
  }
  return {
    port,
    get held() { return worker !== null; },
    async acquire() {
      if (worker) return { ok: true };
      if (!pending) pending = acquireOnce().finally(() => { pending = null; });
      return pending;
    },
    async release() {
      const w = worker;
      worker = null;
      if (!w) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { w.terminate().then(resolve, resolve); }, 2000);
        w.once('exit', () => { clearTimeout(timer); resolve(); });
        try { w.postMessage('close'); } catch { clearTimeout(timer); w.terminate().then(resolve, resolve); }
      });
    },
  };
}
