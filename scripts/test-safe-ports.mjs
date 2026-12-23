// TEST_SAFE_PORTS_V1
// Test-only preload (never imported by production code), loaded for the whole
// suite via `node --import ./scripts/test-safe-ports.mjs --test`.
//
// Problem: tests call `server.listen(0)`. On a PC whose Windows dynamic TCP
// port range starts low (here 1024-15000) the OS sometimes hands out a port
// that WHATWG fetch (undici) refuses ("bad port"), so the test's own
// `fetch('http://127.0.0.1:<port>')` fails at random.
//
// Fix: patch net.Server.prototype.listen (inherited by http.Server, Express
// `app.listen`, ...). An ephemeral request (port 0 / undefined / absent, no
// path/fd/handle) is replaced by a random port in 20000-47199, which is above
// Windows' dynamic range here and contains no fetch-blocked port. If that port
// is busy (EADDRINUSE) or reserved by Windows (EACCES) we silently retry with
// another one; the error is hidden from user 'error' listeners only while
// retries remain. Callbacks / 'listening' listeners are registered once by the
// first call and fire once when a bind finally succeeds.
import net from 'node:net';

if (!net.Server.prototype.listen.__testSafePorts) {
  const LOW = 20000;
  const HIGH = 47199;   // below 47218 (LIS forwarder lock) and 47219 (update lock)
  const MAX_TRIES = 50;
  const pick = () => LOW + Math.floor(Math.random() * (HIGH - LOW + 1));

  const isEphemeral = (v) => v === 0 || v === '0' || v === undefined || v === null;

  const origListen = net.Server.prototype.listen;

  function listen(...args) {
    let rewrite = null; // (port) => new args, or null when not ephemeral
    const a0 = args[0];
    if (args.length === 0) {
      rewrite = (p) => [p];
    } else if (typeof a0 === 'function') {
      rewrite = (p) => [p, ...args];
    } else if (a0 !== null && typeof a0 === 'object') {
      if (a0.path === undefined && a0.fd === undefined && a0.handle === undefined &&
          typeof a0.on !== 'function' && isEphemeral(a0.port)) {
        rewrite = (p) => [{ ...a0, port: p }, ...args.slice(1)];
      }
    } else if (isEphemeral(a0) && (typeof a0 === 'number' || a0 === '0')) {
      rewrite = (p) => [p, ...args.slice(1)];
    } else if (a0 === undefined || a0 === null) {
      rewrite = (p) => [p, ...args.slice(1)];
    }
    if (!rewrite) return origListen.apply(this, args);

    const server = this;
    let tries = 0;
    const realEmit = server.emit;
    const restore = () => { if (server.emit !== realEmit) server.emit = realEmit; };
    server.emit = function (event, err, ...rest) {
      if (event === 'error' && (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') && ++tries < MAX_TRIES) {
        // Bind failed on our random pick: retry quietly. The user's callback is
        // still registered from the first call, so retry without it.
        const retryArgs = rewrite(pick()).filter((x) => typeof x !== 'function');
        process.nextTick(() => origListen.apply(server, retryArgs));
        return true;
      }
      if (event === 'error' || event === 'listening') restore();
      return realEmit.call(this, event, err, ...rest);
    };
    return origListen.apply(this, rewrite(pick()));
  }
  listen.__testSafePorts = true;
  net.Server.prototype.listen = listen;
}

// TEST_NO_NETWORK_V1
// Тесты не должны ходить в интернет: один забытый RPC (например fx_fetch_now) на
// каждом `npm test` стучался бы на чужой сайт. Оборачиваем fetch: всё, что не на
// loopback, отклоняется. Тест, который ставит свою заглушку в globalThis.fetch,
// просто заменяет обёртку — ему это не мешает.
if (typeof globalThis.fetch === 'function' && !globalThis.fetch.__testNoNetwork) {
  const realFetch = globalThis.fetch;
  const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  const hostOf = (input) => {
    try {
      const raw = typeof input === 'string' ? input : (input && input.url) || String(input);
      return new URL(raw).hostname;
    } catch { return String(input); }
  };
  const guarded = function (input, ...rest) {
    const host = hostOf(input);
    if (!LOOPBACK.has(host.toLowerCase())) {
      return Promise.reject(new Error(`test tried to reach the network: ${host}`));
    }
    return realFetch.call(this, input, ...rest);
  };
  guarded.__testNoNetwork = true;
  globalThis.fetch = guarded;
}
