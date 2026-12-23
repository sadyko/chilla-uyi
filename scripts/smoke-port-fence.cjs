// SMOKE_BUNDLE_V1 — the port fence of scripts/smoke-bundle.mjs. Test-only, never shipped
// (scripts/ is not in the bundle). Loaded with `node --require <this file>`; CommonJS, because
// a Worker started with { eval: true } runs --require preloads but not --import ones.
//
// Why: the smoke test starts the built server in installed mode on a PC where a real EasyMed
// may run. PORT, SITE_PORT and LIS_PORT move the app, the website and LIS, but the update lock
// is fixed at 127.0.0.1:47219 (server/updater/lock.js), and it must stay fixed in production.
// So, in EVERY thread of the process (this file adds itself to each new Worker's execArgv; the
// lock listens in a worker thread):
//   - a TCP listen or connect on a clinic port (CLINIC_PORTS) never reaches the operating
//     system: a port named in SMOKE_PORT_MAP ({"47219": 31234}) is moved there, any other one
//     is refused (listen: EACCES, connect: ECONNREFUSED);
//   - a connect to anything but loopback is refused: the smoke test has no business online;
//   - a wildcard listen (0.0.0.0, ::, no host) binds 127.0.0.1 only;
//   - every listen, bound port, connect (and its source port), worker and refusal is one JSON
//     line in SMOKE_FENCE_LOG.
// SMOKE_FENCE_FORBID (comma-separated ports) adds ports to refuse: for the fence's own tests,
// which must never try a clinic port to see it refused.
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const wt = require('node:worker_threads');

const CLINIC_PORTS = Object.freeze([9000, 8001, 2575, 47218, 47219]);
const WILDCARD = new Set(['', '0.0.0.0', '::', '[::]']);

function numbers(text) {
  return String(text || '').split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).map(Number);
}

const FORBIDDEN = new Set([...CLINIC_PORTS, ...numbers(process.env.SMOKE_FENCE_FORBID)]);

/** SMOKE_PORT_MAP as from -> to. A target that is itself forbidden is dropped (then `from` is refused). */
function portMap() {
  const m = new Map();
  let raw = {};
  try { raw = JSON.parse(process.env.SMOKE_PORT_MAP || '{}'); } catch { /* none */ }
  for (const [from, to] of Object.entries(raw || {})) {
    const f = Number(from);
    const t = Number(to);
    if (Number.isInteger(f) && Number.isInteger(t) && t > 0 && t < 65536 && !FORBIDDEN.has(t)) m.set(f, t);
  }
  return m;
}

const MAP = portMap();
const LOG = process.env.SMOKE_FENCE_LOG || '';

function record(entry) {
  if (!LOG) return;
  try { fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, thread: wt.threadId, ...entry }) + '\n'); } catch { /* never breaks the program */ }
}

const isLoopback = (h) => h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h)
  || /^::ffff:127\.\d+\.\d+\.\d+$/i.test(h);
const portOf = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : null);

function fenceError(code, syscall, port, why) {
  return Object.assign(new Error(`${syscall} ${code} ${port}: ${why} (smoke-port-fence)`), { code, syscall, port });
}

// ------------------------------------------------------------------ listen

/** server.listen's arguments as { opts, cb }; null for a pipe or a handle (no TCP port). */
function parseListen(args) {
  const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : undefined;
  const rest = cb ? args.slice(0, -1) : args.slice();
  const a0 = rest[0];
  if (a0 !== null && typeof a0 === 'object') {
    if (a0.path !== undefined || a0.fd !== undefined || a0.handle !== undefined || typeof a0.on === 'function' || '_handle' in a0) return null;
    return { opts: { ...a0 }, cb };
  }
  if (typeof a0 === 'string' && portOf(a0) === null) return null;   // a pipe path
  const opts = {};
  if (a0 !== undefined && a0 !== null) opts.port = Number(a0);
  if (typeof rest[1] === 'string') {
    opts.host = rest[1];
    if (typeof rest[2] === 'number') opts.backlog = rest[2];
  } else if (typeof rest[1] === 'number') {
    opts.backlog = rest[1];
  }
  return { opts, cb };
}

const origListen = net.Server.prototype.listen;
if (!origListen.__smokeFence) {
  const listen = function listen(...args) {
    const p = parseListen(args);
    if (!p) return origListen.apply(this, args);
    const asked = p.opts.port === undefined ? 0 : portOf(p.opts.port) ?? Number(p.opts.port);
    const host = WILDCARD.has(String(p.opts.host ?? '')) ? '127.0.0.1' : p.opts.host;
    const entry = { op: 'listen', port: asked, host: p.opts.host ?? null };
    let port = asked;
    if (MAP.has(asked)) {
      port = MAP.get(asked);
      entry.to = port;
    } else if (FORBIDDEN.has(asked)) {
      record({ ...entry, refused: true });
      const err = fenceError('EACCES', 'listen', asked, 'a clinic port');
      process.nextTick(() => this.emit('error', err));
      return this;
    }
    record(entry);
    this.once('listening', () => {
      let a = null;
      try { a = this.address(); } catch { /* closed already */ }
      if (!a || typeof a !== 'object') return;
      if (FORBIDDEN.has(a.port)) {   // only an ephemeral listen can land here
        record({ op: 'bound', port: a.port, host: a.address, refused: true });
        this.close();
        return;
      }
      record({ op: 'bound', port: a.port, host: a.address });
    });
    return origListen.apply(this, [{ ...p.opts, port, host }, ...(p.cb ? [p.cb] : [])]);
  };
  listen.__smokeFence = true;
  net.Server.prototype.listen = listen;
}

// ------------------------------------------------------------------ connect

const origConnect = net.Socket.prototype.connect;
if (!origConnect.__smokeFence) {
  const connect = function connect(...args) {
    // net.connect() hands over an already normalized [options, cb] array; socket.connect()
    // may also be called with (options), (port, host) or (path).
    const a0 = args[0];
    let opts;
    let put;
    if (Array.isArray(a0) && a0[0] !== null && typeof a0[0] === 'object') {
      opts = a0[0];
      put = (port) => { a0[0] = { ...opts, port }; };
    } else if (a0 !== null && typeof a0 === 'object') {
      opts = a0;
      put = (port) => { args[0] = { ...opts, port }; };
    } else if (portOf(a0) !== null) {
      opts = { port: a0, host: typeof args[1] === 'string' ? args[1] : undefined };
      put = (port) => { args[0] = port; };
    } else {
      return origConnect.apply(this, args);   // a pipe path
    }
    if (opts.path !== undefined && opts.path !== null) return origConnect.apply(this, args);
    const asked = portOf(opts.port) ?? Number(opts.port);
    const host = String(opts.host ?? 'localhost');
    const entry = { op: 'connect', port: asked, host };
    let why = null;
    if (!isLoopback(host)) why = 'not loopback';
    else if (MAP.has(asked)) {
      entry.to = MAP.get(asked);
      put(entry.to);
    } else if (FORBIDDEN.has(asked)) why = 'a clinic port';
    if (why) {
      record({ ...entry, refused: true, why });
      const err = fenceError('ECONNREFUSED', 'connect', asked, why);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    record(entry);
    // The source port is the OS's pick from its dynamic range, which on some PCs holds 2575,
    // 8001 and 9000 (here 1024-14999). The caller can pass localPort; the fence can only check.
    this.once('connect', () => {
      const local = this.localPort;
      if (FORBIDDEN.has(local)) {
        record({ op: 'connected', port: asked, ...(entry.to ? { to: entry.to } : {}), local, refused: true, why: 'clinic source port' });
        this.destroy(fenceError('EADDRINUSE', 'connect', local, 'the source port is a clinic port'));
        return;
      }
      record({ op: 'connected', port: asked, ...(entry.to ? { to: entry.to } : {}), local });
    });
    return origConnect.apply(this, args);
  };
  connect.__smokeFence = true;
  net.Socket.prototype.connect = connect;
}

// ------------------------------------------------------------------ worker threads

// A Worker that names its own execArgv (lock.js passes []) would start without this fence:
// add it. One that names none inherits this thread's options, --require included.
const OrigWorker = wt.Worker;
if (!OrigWorker.__smokeFence) {
  class FencedWorker extends OrigWorker {
    constructor(filename, options) {
      const o = options || {};
      const given = Array.isArray(o.execArgv) ? o.execArgv : null;
      const execArgv = given && !given.includes(__filename) ? [...given, '--require', __filename] : o.execArgv;
      super(filename, { ...o, ...(execArgv === undefined ? {} : { execArgv }) });
      record({ op: 'worker', id: this.threadId });
    }
  }
  FencedWorker.__smokeFence = true;
  wt.Worker = FencedWorker;
  require('node:module').syncBuiltinESMExports();   // `import { Worker } from 'node:worker_threads'` sees it too
}

record({ op: 'fence', main: wt.isMainThread });

module.exports = { CLINIC_PORTS };
