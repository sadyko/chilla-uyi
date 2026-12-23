import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fakeGithub, tmpDir } from './testkit.js';
import { pickRelease, fetchLatestRelease, fetchReleaseByTag, downloadToFile, assetNames, TLS_CERT_CODES } from './github.js';

const REPO = 'sadyko/chilla-uyi';
const API = 'https://api.invalid';      // only ever given to a stub fetchImpl: never contacted
const DL = 'https://dl.invalid/x.bin';  // the same
const good = {
  tag_name: 'v1.3.0', draft: false, prerelease: false,
  assets: [
    { name: 'chilla-1.3.0.tar.gz', browser_download_url: 'https://x/t' },
    { name: 'chilla-1.3.0.manifest.json', browser_download_url: 'https://x/m' },
  ],
};
const TLS = [
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID', 'CERT_UNTRUSTED', 'ERR_TLS_CERT_ALTNAME_INVALID',
];

// ---- helpers ----

/** p's value, or a failure when p is still pending after ms (the old bug: a promise that never settled). */
async function within(ms, p) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

/** A loopback HTTP server running handler. close() also drops open sockets. */
async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** Sends `count` single bytes, one every gapMs, then ends. */
function trickle(count, gapMs) {
  return (req, res) => {
    res.writeHead(200, { 'Content-Length': count });
    let sent = 0;
    const iv = setInterval(() => {
      res.write(Buffer.from([sent % 256]));
      if (++sent === count) { clearInterval(iv); res.end(); }
    }, gapMs);
    res.on('close', () => clearInterval(iv));
  };
}

/** What fetch() rejects with: the message is always "fetch failed", the reason is in cause. */
const fetchFailed = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) });

/** A reply as fetch() resolves it; https unless `url` says otherwise. */
const stubReply = (over = {}) => ({ ok: true, status: 200, url: DL, headers: new Headers(), body: null, ...over });

/** A body that only counts cancel() calls (and refuses, like a locked stream). */
function cancelSpy() {
  const b = { cancelled: 0, cancel() { b.cancelled++; return Promise.reject(new Error('locked')); } };
  return b;
}

/**
 * Wraps fs.promises.open and fs.promises.rm for one test. `events` records open / close / rm
 * in order; wrap(fh) may replace the handle's methods.
 */
function spyFs(wrap = () => {}) {
  const realOpen = fs.promises.open;
  const realRm = fs.promises.rm;
  const events = [];
  fs.promises.open = async (...args) => {
    const fh = await realOpen(...args);
    events.push('open');
    const close = fh.close.bind(fh);
    fh.close = async () => { await close(); events.push('close'); };
    wrap(fh);
    return fh;
  };
  fs.promises.rm = async (...args) => { events.push('rm'); return realRm(...args); };
  return { events, restore() { fs.promises.open = realOpen; fs.promises.rm = realRm; } };
}

/** downloadToFile with test defaults (a cap, a deadline, loopback http allowed). */
const dl = (url, dest, opts = {}) => downloadToFile(url, dest, { maxBytes: 1e6, timeoutMs: 5000, allowHttp: true, ...opts });

/** Both lookups through one stub fetchImpl. */
async function both(fetchImpl, dest, opts = {}) {
  return [
    await fetchLatestRelease({ repo: REPO, apiBase: API, fetchImpl, ...opts }),
    await dl(DL, dest, { fetchImpl, ...opts }),
  ];
}

// ---- pickRelease ----

test('assetNames are chilla-<v>.tar.gz and chilla-<v>.manifest.json', () => {
  assert.deepEqual(assetNames('1.3.0'), { tar: 'chilla-1.3.0.tar.gz', manifest: 'chilla-1.3.0.manifest.json' });
});

test('pickRelease finds both assets of a vX.Y.Z release', () => {
  assert.deepEqual(pickRelease(good), { ok: true, release: { version: '1.3.0', tarUrl: 'https://x/t', manifestUrl: 'https://x/m' } });
});

test('pickRelease refuses drafts, odd tags, missing assets and junk', () => {
  assert.equal(pickRelease({ ...good, draft: true }).reason, 'no_release');
  assert.equal(pickRelease({ ...good, prerelease: true }).reason, 'no_release');
  assert.equal(pickRelease({ ...good, tag_name: 'chilla-1' }).reason, 'bad_tag');
  assert.equal(pickRelease({ ...good, assets: good.assets.slice(0, 1) }).reason, 'missing_assets');
  assert.equal(pickRelease(null).reason, 'bad_reply');
});

test('pickRelease: a tag without v is fine, a leading zero is not; only the two named assets count', () => {
  assert.deepEqual(pickRelease({ ...good, tag_name: '1.3.0' }), pickRelease(good));
  assert.equal(pickRelease({ ...good, tag_name: 'v01.3.0' }).reason, 'bad_tag');
  const extra = {
    ...good,
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://x/n' },
      ...good.assets,
      { name: 'chilla-1.2.0.tar.gz', browser_download_url: 'https://x/old' },
    ],
  };
  assert.deepEqual(pickRelease(extra), pickRelease(good));
  const otherVersion = { ...good, assets: [good.assets[0], { name: 'chilla-1.2.0.manifest.json', browser_download_url: 'https://x/m' }] };
  assert.equal(pickRelease(otherVersion).reason, 'missing_assets');
  const notAString = { ...good, assets: [good.assets[0], { name: 'chilla-1.3.0.manifest.json', browser_download_url: { href: 'https://x/m' } }] };
  assert.equal(pickRelease(notAString).reason, 'missing_assets');
});

// ---- fetchLatestRelease and downloadToFile against a local server ----

test('fetchLatestRelease: 404 is "no release", 500 is an http error', async () => {
  const gh = await fakeGithub();
  try {
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base, allowHttp: true })).reason, 'no_release');
    gh.state.status = 500;
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base, allowHttp: true })).reason, 'http_500');
  } finally { await gh.close(); }
});

test('fetchReleaseByTag: exactly that tag, from releases/tags/<tag>; anything else is refused', async () => {
  const gh = await fakeGithub();
  try {
    const rel = (v) => ({ payload: { version: v }, tarPath: "unused.tar", manifestPath: "unused.json" });
    gh.publish(rel('1.0.0'));
    gh.publish(rel('1.1.0'));   // the latest
    const r = await fetchReleaseByTag({ repo: REPO, tag: 'v1.0.0', apiBase: gh.base, allowHttp: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.release.version, '1.0.0');
    assert.ok(gh.state.requests.includes(`/repos/${REPO}/releases/tags/v1.0.0`));
    assert.equal((await fetchReleaseByTag({ repo: REPO, tag: 'v1.0.5', apiBase: gh.base, allowHttp: true })).reason, 'no_release');
    for (const tag of ['1.0.0', 'v1.0', 'v1.0.0/../latest', '', undefined]) {
      assert.equal((await fetchReleaseByTag({ repo: REPO, tag, apiBase: gh.base, allowHttp: true })).reason, 'bad_tag', String(tag));
    }
    // a reply for another tag is not taken
    gh.state.byTag.set('v1.0.0', gh.state.byTag.get('v1.1.0'));
    assert.equal((await fetchReleaseByTag({ repo: REPO, tag: 'v1.0.0', apiBase: gh.base, allowHttp: true })).reason, 'bad_tag');
    // the same refusals as the latest lookup: http only with allowHttp
    assert.equal((await fetchReleaseByTag({ repo: REPO, tag: 'v1.1.0', apiBase: gh.base })).ok, false);
  } finally { await gh.close(); }
});

test('a refused connection is "network" and says ECONNREFUSED, for both lookups', async () => {
  // A loopback port we listened on and closed: nobody answers there now.
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${s.address().port}`;
  await new Promise((resolve) => s.close(resolve));
  const dest = path.join(tmpDir(), 'x.bin');
  const a = await fetchLatestRelease({ repo: REPO, apiBase: base, allowHttp: true, timeoutMs: 10000 });
  const b = await dl(`${base}/x.bin`, dest, { timeoutMs: 10000 });
  for (const r of [a, b]) {
    assert.equal(r.reason, 'network', JSON.stringify(r));
    assert.match(r.detail, /ECONNREFUSED/);
  }
  assert.equal(fs.existsSync(dest), false);
});

test('downloadToFile saves the body and enforces the size cap', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.alloc(5000, 7));
  gh.state.files.set('/dl/x.bin', src);
  try {
    const dest = path.join(dir, 'out.bin');
    assert.deepEqual(await downloadToFile(`${gh.base}/dl/x.bin`, dest, { maxBytes: 10000, timeoutMs: 5000, allowHttp: true }), { ok: true, bytes: 5000 });
    assert.equal(fs.statSync(dest).size, 5000);
    assert.equal((await downloadToFile(`${gh.base}/dl/x.bin`, path.join(dir, 's.bin'), { maxBytes: 100, timeoutMs: 5000, allowHttp: true })).reason, 'too_large');
    assert.equal((await downloadToFile(`${gh.base}/dl/none`, path.join(dir, 'n.bin'), { maxBytes: 100, timeoutMs: 5000, allowHttp: true })).reason, 'http_404');
  } finally { await gh.close(); }
});

test('odd but valid timeouts work: a fraction, and one too big for a Node timer', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.alloc(300, 7));
  gh.state.files.set('/dl/x.bin', src);
  try {
    for (const ms of [1500.5, 1e12]) {
      const r = await dl(`${gh.base}/dl/x.bin`, path.join(dir, 'o.bin'), { timeoutMs: ms, idleTimeoutMs: ms });
      assert.deepEqual(r, { ok: true, bytes: 300 }, String(ms));
    }
  } finally { await gh.close(); }
});

test('downloadToFile refuses to run without a finite positive cap', async () => {
  const dir = tmpDir();
  for (const maxBytes of [undefined, 0, -1, Infinity, NaN]) {
    assert.equal((await downloadToFile('https://x/y', path.join(dir, 'a.bin'), { maxBytes, timeoutMs: 1000 })).reason, 'no_cap');
  }
});

test('both lookups refuse to run without a finite positive timeout', async () => {
  const dir = tmpDir();
  let called = 0;
  const fetchImpl = async () => { called++; throw new Error('must not be called'); };
  for (const timeoutMs of [undefined, 0, -1, Infinity, NaN, '5000', null]) {
    const r = await downloadToFile(DL, path.join(dir, 'a.bin'), { fetchImpl, maxBytes: 100, timeoutMs });
    assert.equal(r.reason, 'no_timeout', String(timeoutMs));
  }
  for (const idleTimeoutMs of [0, -1, Infinity, NaN, '300', null]) {
    const r = await downloadToFile(DL, path.join(dir, 'a.bin'), { fetchImpl, maxBytes: 100, timeoutMs: 1000, idleTimeoutMs });
    assert.equal(r.reason, 'no_timeout', String(idleTimeoutMs));
  }
  for (const timeoutMs of [0, -1, Infinity, NaN, '5000', null]) {
    const r = await fetchLatestRelease({ repo: REPO, apiBase: API, fetchImpl, timeoutMs });
    assert.equal(r.reason, 'no_timeout', String(timeoutMs));
  }
  assert.equal(called, 0);
});

test('plain http is refused unless allowHttp is set, for both lookups', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 's.bin'), 'abc');
  gh.state.files.set('/dl/s.bin', path.join(dir, 's.bin'));
  try {
    assert.equal((await downloadToFile(`${gh.base}/dl/s.bin`, path.join(dir, 'o.bin'), { maxBytes: 100, timeoutMs: 5000 })).reason, 'insecure_redirect');
    assert.equal(fs.existsSync(path.join(dir, 'o.bin')), false);
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base })).reason, 'insecure_redirect');
  } finally { await gh.close(); }
});

test('an https request redirected to http is refused, for both lookups', async () => {
  const dir = tmpDir();
  const dest = path.join(dir, 'o.bin');
  const bodies = [];
  const toHttp = async () => { const body = cancelSpy(); bodies.push(body); return stubReply({ url: 'http://evil.invalid/x', body }); };
  for (const r of await both(toHttp, dest, { allowHttp: false })) assert.equal(r.reason, 'insecure_redirect');
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(bodies.map((b) => b.cancelled), [1, 1]);
});

test('allowHttp lets only loopback http through', async () => {
  const dir = tmpDir();
  const dest = path.join(dir, 'o.bin');
  const toPublic = async () => stubReply({ url: 'http://example.com/x', body: cancelSpy() });
  for (const r of await both(toPublic, dest, { allowHttp: true })) assert.equal(r.reason, 'insecure_redirect');
  for (const u of ['http://127.0.0.1:1/x', 'http://localhost:1/x', 'http://[::1]:1/x', 'https://example.com/x']) {
    const fetchImpl = async () => stubReply({ url: u, body: new Response('abc').body });
    assert.deepEqual(await dl(DL, dest, { fetchImpl, allowHttp: true }), { ok: true, bytes: 3 }, u);
  }
});

test('a failed download leaves no partial file', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'big.bin'), Buffer.alloc(5000, 1));
  gh.state.files.set('/dl/big.bin', path.join(dir, 'big.bin'));
  // chunked reply with no Content-Length so the cap trips mid-stream
  const fetchImpl = async (u, o) => {
    const r = await fetch(u, o);
    return { ok: r.ok, status: r.status, url: r.url, headers: new Headers(), body: r.body };
  };
  try {
    const dest = path.join(dir, 'p.bin');
    const r = await downloadToFile(`${gh.base}/dl/big.bin`, dest, { fetchImpl, maxBytes: 100, timeoutMs: 5000, allowHttp: true });
    assert.equal(r.reason, 'too_large');
    assert.equal(fs.existsSync(dest), false);
    const d2 = path.join(dir, 'h.bin');
    assert.equal((await downloadToFile(`${gh.base}/dl/big.bin`, d2, { maxBytes: 100, timeoutMs: 5000, allowHttp: true })).reason, 'too_large');
    assert.equal(fs.existsSync(d2), false);
  } finally { await gh.close(); }
});

test('fetchLatestRelease caps the API reply', async () => {
  const gh = await fakeGithub();
  gh.state.latest = { tag_name: 'v1.0.0', pad: 'x'.repeat(2 * 1024 * 1024) };
  try {
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base, allowHttp: true })).reason, 'too_large');
    const noLen = async (u, o) => { const r = await fetch(u, o); return { ok: r.ok, status: r.status, url: r.url, headers: new Headers(), body: r.body }; };
    assert.equal((await fetchLatestRelease({ repo: REPO, apiBase: gh.base, allowHttp: true, fetchImpl: noLen })).reason, 'too_large');
  } finally { await gh.close(); }
});

// ---- disk ----

test('a dest in a missing folder is "disk" at once, for any body size, and leaves nothing', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  for (const size of [0, 5000]) {
    fs.writeFileSync(path.join(dir, `${size}.bin`), Buffer.alloc(size, 1));
    gh.state.files.set(`/dl/${size}.bin`, path.join(dir, `${size}.bin`));
  }
  try {
    for (const size of [0, 5000]) {
      const missing = path.join(dir, 'no-such-folder');
      const r = await within(5000, dl(`${gh.base}/dl/${size}.bin`, path.join(missing, 'out.bin'), { timeoutMs: 3000 }));
      assert.equal(r.reason, 'disk', JSON.stringify(r));
      assert.equal(fs.existsSync(missing), false);
    }
  } finally { await gh.close(); }
});

test('a dest that is a folder is "disk" at once, and the folder is untouched', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  for (const size of [0, 5000]) {
    fs.writeFileSync(path.join(dir, `${size}.bin`), Buffer.alloc(size, 1));
    gh.state.files.set(`/dl/${size}.bin`, path.join(dir, `${size}.bin`));
  }
  try {
    for (const size of [0, 5000]) {
      const folder = path.join(dir, `folder-${size}`);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'keep.txt'), 'keep');
      const r = await within(5000, dl(`${gh.base}/dl/${size}.bin`, folder, { timeoutMs: 3000 }));
      assert.equal(r.reason, 'disk', JSON.stringify(r));
      assert.equal(fs.statSync(folder).isDirectory(), true);
      assert.deepEqual(fs.readdirSync(folder), ['keep.txt']);
      assert.equal(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8'), 'keep');
    }
  } finally { await gh.close(); }
});

test('a 20 MB download: no listener pile-up, and the file is closed before the result', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  const size = 20 * 1024 * 1024;
  const src = path.join(dir, 'big.bin');
  fs.writeFileSync(src, Buffer.alloc(size, 3));
  gh.state.files.set('/dl/big.bin', src);
  const warnings = [];
  const onWarning = (w) => warnings.push(`${w.name}: ${w.message}`);
  process.on('warning', onWarning);
  const spy = spyFs();
  try {
    const dest = path.join(dir, 'out.bin');
    const r = await within(30000, dl(`${gh.base}/dl/big.bin`, dest, { maxBytes: size, timeoutMs: 30000 }));
    const atResult = [...spy.events];
    assert.deepEqual(r, { ok: true, bytes: size });
    assert.deepEqual(atResult, ['open', 'close']);
    assert.equal(fs.statSync(dest).size, size);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(warnings, []);
  } finally { spy.restore(); process.off('warning', onWarning); await gh.close(); }
});

test('a short write is carried on until the whole chunk is on disk', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251)));
  gh.state.files.set('/dl/x.bin', src);
  let writes = 0;
  const spy = spyFs((fh) => {
    const write = fh.write.bind(fh);
    fh.write = (buf, off, len, pos) => { writes++; return write(buf, off, Math.min(len, 1000), pos); };
  });
  try {
    const dest = path.join(dir, 'out.bin');
    assert.deepEqual(await within(5000, dl(`${gh.base}/dl/x.bin`, dest)), { ok: true, bytes: 5000 });
    assert.ok(writes >= 5, `${writes} writes`);
    assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(src));
  } finally { spy.restore(); await gh.close(); }
});

test('a write or close the disk refuses is "disk": the file is closed, then removed', async () => {
  const gh = await fakeGithub();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'src.bin'), Buffer.alloc(5000, 1));
  gh.state.files.set('/dl/x.bin', path.join(dir, 'src.bin'));
  const cases = {
    ENOSPC: (fh) => { fh.write = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); }; },
    'took no bytes': (fh) => { fh.write = async () => ({ bytesWritten: 0 }); },
    EIO: (fh) => {
      const close = fh.close;
      fh.close = async () => { await close(); throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' }); };
    },
  };
  try {
    for (const [name, wrap] of Object.entries(cases)) {
      const spy = spyFs(wrap);
      try {
        const dest = path.join(dir, 'out.bin');
        const r = await within(5000, dl(`${gh.base}/dl/x.bin`, dest));
        assert.equal(r.reason, 'disk', name);
        assert.match(r.detail, new RegExp(name), name);
        assert.deepEqual(spy.events, ['open', 'close', 'rm'], name);
        assert.equal(fs.existsSync(dest), false, name);
      } finally { spy.restore(); }
    }
  } finally { await gh.close(); }
});

// ---- timeouts ----

test('a body that stalls longer than idleTimeoutMs is "timeout"/"stalled" and leaves no file', async () => {
  const srv = await serve((req, res) => { res.writeHead(200, { 'Content-Length': 1000 }); res.write(Buffer.alloc(10, 1)); });
  const dest = path.join(tmpDir(), 'o.bin');
  try {
    const r = await within(4000, dl(`${srv.base}/x`, dest, { timeoutMs: 10000, idleTimeoutMs: 300 }));
    assert.deepEqual([r.reason, r.detail], ['timeout', 'stalled']);
    assert.equal(fs.existsSync(dest), false);
  } finally { await srv.close(); }
});

test('a server that never replies is "stalled" after idleTimeoutMs', async () => {
  const srv = await serve(() => { /* never answers */ });
  const dest = path.join(tmpDir(), 'o.bin');
  try {
    const r = await within(4000, dl(`${srv.base}/x`, dest, { timeoutMs: 10000, idleTimeoutMs: 300 }));
    assert.deepEqual([r.reason, r.detail], ['timeout', 'stalled']);
    assert.equal(fs.existsSync(dest), false);
  } finally { await srv.close(); }
});

test('a steady trickle past timeoutMs is "timeout"/"deadline" and leaves no file', async () => {
  const srv = await serve(trickle(100, 50));   // 5 s in all, never a gap near idleTimeoutMs
  const dest = path.join(tmpDir(), 'o.bin');
  try {
    const r = await within(4000, dl(`${srv.base}/x`, dest, { timeoutMs: 400, idleTimeoutMs: 1000 }));
    assert.deepEqual([r.reason, r.detail], ['timeout', 'deadline']);
    assert.equal(fs.existsSync(dest), false);
  } finally { await srv.close(); }
});

test('each chunk resets the stall timer: a slow but steady body finishes', async () => {
  const srv = await serve(trickle(10, 60));    // about 600 ms in all, twice idleTimeoutMs
  const dest = path.join(tmpDir(), 'o.bin');
  try {
    assert.deepEqual(await within(4000, dl(`${srv.base}/x`, dest, { timeoutMs: 5000, idleTimeoutMs: 300 })), { ok: true, bytes: 10 });
    assert.deepEqual([...fs.readFileSync(dest)], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  } finally { await srv.close(); }
});

test('fetchLatestRelease: a reply slower than timeoutMs is "timeout"', async () => {
  const srv = await serve(() => { /* never answers */ });
  try {
    const r = await within(4000, fetchLatestRelease({ repo: REPO, apiBase: srv.base, allowHttp: true, timeoutMs: 300 }));
    assert.deepEqual([r.reason, r.detail], ['timeout', 'deadline']);
  } finally { await srv.close(); }
});

test('a body cut off mid-stream is "network" and leaves no file', async () => {
  const srv = await serve((req, res) => {
    res.writeHead(200, { 'Content-Length': 1000 });
    res.write(Buffer.alloc(100, 1), () => setTimeout(() => res.socket.destroy(), 50));
  });
  const dest = path.join(tmpDir(), 'o.bin');
  try {
    const r = await within(4000, dl(`${srv.base}/x`, dest));
    assert.equal(r.reason, 'network', JSON.stringify(r));
    assert.equal(fs.existsSync(dest), false);
  } finally { await srv.close(); }
});

// ---- failure reasons ----

test('a certificate failure is "tls"; another network failure keeps its real cause', async () => {
  assert.deepEqual([...TLS_CERT_CODES].sort(), [...TLS].sort());
  const dest = path.join(tmpDir(), 'a.bin');
  for (const code of TLS) {
    for (const r of await both(async () => { throw fetchFailed(code); }, dest)) {
      assert.deepEqual([r.reason, r.detail], ['tls', `TypeError: ${code}`]);
    }
  }
  for (const r of await both(async () => { throw fetchFailed('ECONNREFUSED'); }, dest)) {
    assert.equal(r.reason, 'network');
    assert.match(r.detail, /ECONNREFUSED/);
  }
  assert.equal(fs.existsSync(dest), false);
});

test('an error while reading the body is classified the same way', async () => {
  const dest = path.join(tmpDir(), 'a.bin');
  const failing = (code) => async () => stubReply({ body: new ReadableStream({ pull(c) { c.error(fetchFailed(code)); } }) });
  for (const r of await both(failing('CERT_HAS_EXPIRED'), dest)) assert.deepEqual([r.reason, r.detail], ['tls', 'TypeError: CERT_HAS_EXPIRED']);
  for (const r of await both(failing('ECONNRESET'), dest)) assert.deepEqual([r.reason, r.detail], ['network', 'TypeError: ECONNRESET']);
  assert.equal(fs.existsSync(dest), false);
});

test('anything thrown is "network" with a string detail, never a throw', async () => {
  const dest = path.join(tmpDir(), 'a.bin');
  const thrown = [null, undefined, 'boom', 42, {}, Object.create(null), Symbol('s'), new Error('plain')];
  for (const [i, e] of thrown.entries()) {
    for (const r of await both(async () => { throw e; }, dest)) {
      assert.equal(r.reason, 'network', `case ${i}`);
      assert.equal(typeof r.detail, 'string', `case ${i}`);
    }
  }
});

test('odd replies and arguments never make either function throw', async () => {
  const dest = path.join(tmpDir(), 'a.bin');
  const odd = [
    async () => undefined,
    async () => null,
    async () => 'reply',
    async () => ({ ok: true, status: 200, url: DL }),                       // no headers, no body
    async () => ({ ok: true, status: 200, url: DL, headers: {}, body: {} }), // headers without get, body not a stream
    async () => ({ ok: true, status: 200, url: 42, headers: new Headers(), body: new Response('x').body }),
    42,                                                                       // fetchImpl not a function
  ];
  for (const fetchImpl of odd) {
    for (const r of await both(fetchImpl, dest)) {
      assert.equal(r.ok, false);
      assert.equal(typeof r.reason, 'string');
    }
  }
  const none = await fetchLatestRelease();
  assert.equal(none.ok, false);
  assert.equal((await downloadToFile()).reason, 'no_cap');
});

test('a rate limit is "rate_limited" with the time it lifts, for both lookups', async () => {
  const dest = path.join(tmpDir(), 'a.bin');
  const replyWith = (status, headers) => async () => new Response(null, { status, headers });
  for (const status of [403, 429]) {
    for (const r of await both(replyWith(status, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' }), dest)) {
      assert.deepEqual(r, { ok: false, reason: 'rate_limited', retryAt: 1800000000 * 1000 });
    }
    const before = Date.now();
    const rs = await both(replyWith(status, { 'retry-after': '120' }), dest);
    const after = Date.now();
    for (const r of rs) {
      assert.equal(r.reason, 'rate_limited');
      assert.ok(r.retryAt >= before + 120000 && r.retryAt <= after + 120000, String(r.retryAt));
    }
    const date = 'Wed, 21 Oct 2026 07:28:00 GMT';
    for (const r of await both(replyWith(status, { 'retry-after': date }), dest)) {
      assert.deepEqual(r, { ok: false, reason: 'rate_limited', retryAt: Date.parse(date) });
    }
    // no usable rate-limit headers: a plain http error
    for (const headers of [{}, { 'x-ratelimit-remaining': '7', 'x-ratelimit-reset': '1800000000' }, { 'x-ratelimit-remaining': '0' }, { 'retry-after': 'soon' }]) {
      for (const r of await both(replyWith(status, headers), dest)) assert.equal(r.reason, `http_${status}`, JSON.stringify(headers));
    }
  }
  // the same headers on another status are not a rate limit
  for (const r of await both(replyWith(500, { 'retry-after': '120' }), dest)) assert.equal(r.reason, 'http_500');
});

test('every early return cancels the unread body', async () => {
  const dest = path.join(tmpDir(), 'a.bin');
  const cases = [
    ['insecure_redirect', { url: 'http://evil.invalid/x' }],
    ['http_500', { ok: false, status: 500 }],
    ['rate_limited', { ok: false, status: 429, headers: new Headers({ 'retry-after': '60' }) }],
    ['too_large', { headers: new Headers({ 'content-length': String(64 * 1024 * 1024) }) }],
  ];
  for (const [reason, over] of cases) {
    const bodies = [];
    const fetchImpl = async () => { const body = cancelSpy(); bodies.push(body); return stubReply({ ...over, body }); };
    for (const r of await both(fetchImpl, dest, { maxBytes: 1000 })) assert.equal(r.reason, reason);
    assert.deepEqual(bodies.map((b) => b.cancelled), [1, 1], reason);
  }
  const bodies = [];
  const notFound = async () => { const body = cancelSpy(); bodies.push(body); return stubReply({ ok: false, status: 404, body }); };
  assert.deepEqual((await both(notFound, dest)).map((r) => r.reason), ['no_release', 'http_404']);
  assert.deepEqual(bodies.map((b) => b.cancelled), [1, 1]);
  // a body without cancel, or whose cancel throws, is no problem
  for (const body of [{}, { cancel() { throw new Error('sync'); } }]) {
    for (const r of await both(async () => stubReply({ ok: false, status: 500, body }), dest)) assert.equal(r.reason, 'http_500');
  }
});
