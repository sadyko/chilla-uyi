import fs from 'node:fs';
import { isPlainVersion } from './versions.js';

// UPDATER_V1 — the public repo's latest release, read anonymously (60 requests
// per hour per IP; the updater uses at most 5). No token: a clinic PC never holds
// GitHub credentials. Trust comes from the signature, not from GitHub.
const UA = 'easymed-chilla-updater';

export function assetNames(version) {
  return { tar: `chilla-${version}.tar.gz`, manifest: `chilla-${version}.manifest.json` };
}

/** GitHub's release JSON -> { version, tarUrl, manifestUrl }. Never throws. */
export function pickRelease(body) {
  if (!body || typeof body !== 'object') return { ok: false, reason: 'bad_reply' };
  if (body.draft || body.prerelease) return { ok: false, reason: 'no_release' };
  const tag = String(body.tag_name || '');
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  if (!isPlainVersion(version)) return { ok: false, reason: 'bad_tag' };
  const names = assetNames(version);
  const assets = Array.isArray(body.assets) ? body.assets : [];
  const find = (n) => assets.find((a) => a && a.name === n && typeof a.browser_download_url === 'string');
  const tar = find(names.tar);
  const manifest = find(names.manifest);
  if (!tar || !manifest) return { ok: false, reason: 'missing_assets' };
  return { ok: true, release: { version, tarUrl: tar.browser_download_url, manifestUrl: manifest.browser_download_url } };
}

const MAX_API_BYTES = 1024 * 1024; // a real release JSON is a few KB
const IDLE_TIMEOUT_MS = 60 * 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;  // a longer Node timer fires at once

// The certificate check failed. Usually a proxy or antivirus that shows its own
// certificate, or a PC clock that is far off. Reported as 'tls', not 'network'.
export const TLS_CERT_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID', 'CERT_UNTRUSTED', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const LOOPBACK = new Set(['127.0.0.1', '[::1]', '::1', 'localhost']);

// Final URL (after redirects) must be https. The signature + sha256 are the real
// guard, so hosts are not allow-listed; this only refuses a downgrade to http.
// allowHttp exists for tests against a local fake server and is never set in
// production. Even then only a loopback host may be http.
function insecure(res, url, allowHttp) {
  let u;
  try { u = new URL(res.url || url); } catch { return true; }
  if (u.protocol === 'https:') return false;
  return !(allowHttp && u.protocol === 'http:' && LOOPBACK.has(u.hostname));
}

const isTimeout = (ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0;
const timerMs = (ms) => Math.min(Math.ceil(ms), MAX_TIMER_MS);

/** "<name>: <real cause>". fetch() always says "fetch failed"; the cause says why. */
function describe(e) {
  try {
    return `${e?.name ?? 'Error'}: ${e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e}`;
  } catch { return 'Error: unknown'; }
}

/** A failure whose reason we already know (cap reached, disk refused). */
class Known extends Error {
  constructor(reason, cause) {
    super(reason);
    this.result = { ok: false, reason };
    if (cause !== undefined) this.result.detail = typeof cause === 'string' ? cause : describe(cause);
  }
}

/** Anything else thrown: one of our timers, a certificate failure, or the network. */
function classify(e, t) {
  if (e instanceof Known) return e.result;
  if (t.signal.aborted) return { ok: false, reason: 'timeout', detail: t.stalled() ? 'stalled' : 'deadline' };
  let code;
  try { code = e?.cause?.code ?? e?.code; } catch { code = undefined; }
  return { ok: false, reason: TLS_CERT_CODES.has(code) ? 'tls' : 'network', detail: describe(e) };
}

/** One header, trimmed, or null. Stub replies may have no headers at all. */
function header(res, name) {
  try {
    const v = res.headers.get(name);
    return typeof v === 'string' ? v.trim() : null;
  } catch { return null; }
}

/**
 * When a 403/429 is GitHub's rate limit, the time (epoch ms) it lifts; else null.
 * x-ratelimit-reset is in epoch seconds; retry-after is seconds or an HTTP date.
 * With both, the later one wins: retrying early only burns another request.
 */
function rateLimitEnd(res) {
  if (res.status !== 403 && res.status !== 429) return null;
  const ends = [];
  const reset = header(res, 'x-ratelimit-reset');
  if (header(res, 'x-ratelimit-remaining') === '0' && reset && /^\d+$/.test(reset)) ends.push(Number(reset) * 1000);
  const after = header(res, 'retry-after');
  if (after && /^\d+$/.test(after)) ends.push(Date.now() + Number(after) * 1000);
  else if (after && Number.isFinite(Date.parse(after))) ends.push(Date.parse(after));
  return ends.length ? Math.max(...ends) : null;
}

/** Lets go of a body we will not read, so the connection is freed at once. */
function discard(res) {
  try {
    const p = res?.body?.cancel?.();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* nothing to free */ }
}

/**
 * Why this reply cannot be used, or null. A refused reply's body is cancelled.
 * notFound: the reason for a 404 (else it is http_404).
 */
function refuse(res, url, { allowHttp, cap, notFound }) {
  if (!res || typeof res !== 'object') return { ok: false, reason: 'network', detail: 'no reply' };
  let why = null;
  if (insecure(res, url, allowHttp)) why = { ok: false, reason: 'insecure_redirect' };
  else if (notFound && res.status === 404) why = { ok: false, reason: notFound };
  else if (!res.ok) {
    const retryAt = rateLimitEnd(res);
    why = retryAt === null ? { ok: false, reason: 'http_' + res.status } : { ok: false, reason: 'rate_limited', retryAt };
  } else {
    const declared = Number(header(res, 'content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > cap) why = { ok: false, reason: 'too_large', detail: `more than ${cap} bytes` };
  }
  if (why) discard(res);
  return why;
}

/** Settles like p, or rejects as soon as signal aborts. Bounds a stub or body that ignores the signal. */
function untilAbort(p, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { Promise.resolve(p).catch(() => {}); reject(signal.reason); return; }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(p).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * The overall deadline, plus a stall timer when idleMs is set. The stall timer runs
 * only while we wait for the network (the reply, then each next chunk), so a slow
 * disk write is not counted as a stall. stop() must be called on every way out.
 */
function timers(timeoutMs, idleMs) {
  const idle = new AbortController();
  const stall = Object.assign(new Error(`no data for ${idleMs} ms`), { name: 'TimeoutError' });
  const deadline = AbortSignal.timeout(timerMs(timeoutMs));
  const signal = idleMs ? AbortSignal.any([deadline, idle.signal]) : deadline;
  let timer = null;
  const stop = () => { clearTimeout(timer); timer = null; };
  return {
    signal,
    stop,
    stalled: () => signal.reason === stall,
    /** p, bounded by the deadline and (while it is pending) by the stall timer. */
    wait(p) {
      stop();
      if (idleMs) timer = setTimeout(() => idle.abort(stall), timerMs(idleMs));
      return untilAbort(p, signal).finally(stop);
    },
  };
}

/** next() / stop() over a web stream (what fetch gives) or any async iterable. */
function chunksOf(body) {
  if (typeof body?.getReader === 'function') {
    const reader = body.getReader();
    return { next: () => reader.read(), stop: () => { reader.cancel().catch(() => {}); } };
  }
  const it = body[Symbol.asyncIterator]();
  return {
    next: () => it.next(),
    stop: () => { try { Promise.resolve(it.return?.()).catch(() => {}); } catch { /* best effort */ } },
  };
}

/** Feeds the body to onChunk (awaited) and returns its size. Past cap: Known('too_large'). */
async function readBody(body, t, cap, onChunk) {
  const chunks = chunksOf(body);
  let bytes = 0;
  let whole = false;
  try {
    for (;;) {
      const { done, value } = await t.wait(chunks.next());
      if (done) break;
      if (!ArrayBuffer.isView(value)) throw new TypeError('the body gave something other than bytes');
      bytes += value.byteLength;
      if (bytes > cap) throw new Known('too_large', `more than ${cap} bytes`);
      await onChunk(value);
    }
    whole = true;
    return bytes;
  } finally {
    if (!whole) chunks.stop();
  }
}

/** Writes all of chunk, however few bytes each write takes. Any failure: Known('disk'). */
async function writeAll(fh, chunk) {
  let at = 0;
  while (at < chunk.byteLength) {
    let n;
    try { ({ bytesWritten: n } = await fh.write(chunk, at, chunk.byteLength - at)); } catch (e) { throw new Known('disk', e); }
    if (!(n > 0)) throw new Known('disk', 'the disk took no bytes');
    at += n;
  }
}

/**
 * The repo's latest release, as pickRelease gives it. Never throws.
 * Options: repo ('owner/name'), apiBase ('https://api.github.com'), fetchImpl (for
 * tests), timeoutMs (default 15000, the whole lookup), allowHttp (tests only: lets
 * a loopback http server through).
 * Returns { ok:true, release:{ version, tarUrl, manifestUrl } } or { ok:false, reason, detail? }:
 * no_timeout | network | tls | timeout | rate_limited (with retryAt, epoch ms) |
 * http_<n> | insecure_redirect | too_large | no_release | bad_reply | bad_tag | missing_assets.
 */
export async function fetchLatestRelease({ repo, apiBase, fetchImpl = globalThis.fetch, timeoutMs = 15000, allowHttp = false } = {}) {
  return fetchReleaseJson(`${apiBase}/repos/${repo}/releases/latest`, { fetchImpl, timeoutMs, allowHttp });
}

/**
 * The release with tag `tag` (e.g. v1.2.0), with the same limits, timeouts and answers as
 * fetchLatestRelease, plus bad_tag when `tag` is not v<plain version> or the release found
 * carries another tag. For setup, which fetches EXACTLY the version a database last ran.
 */
export async function fetchReleaseByTag({ repo, tag, apiBase, fetchImpl = globalThis.fetch, timeoutMs = 15000, allowHttp = false } = {}) {
  const want = String(tag || '');
  if (!want.startsWith('v') || !isPlainVersion(want.slice(1))) return { ok: false, reason: 'bad_tag' };
  const r = await fetchReleaseJson(`${apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(want)}`, { fetchImpl, timeoutMs, allowHttp });
  if (r.ok && r.release.version !== want.slice(1)) return { ok: false, reason: 'bad_tag' };
  return r;
}

async function fetchReleaseJson(url, { fetchImpl, timeoutMs, allowHttp }) {
  if (!isTimeout(timeoutMs)) return { ok: false, reason: 'no_timeout' };
  const t = timers(timeoutMs, 0);
  let text;
  try {
    const res = await t.wait(fetchImpl(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA },
      redirect: 'follow',
      signal: t.signal,
    }));
    const why = refuse(res, url, { allowHttp, cap: MAX_API_BYTES, notFound: 'no_release' });
    if (why) return why;
    if (!res.body) return { ok: false, reason: 'bad_reply' };
    const parts = [];
    await readBody(res.body, t, MAX_API_BYTES, (c) => { parts.push(Buffer.from(c)); });
    text = Buffer.concat(parts).toString('utf8');
  } catch (e) {
    return classify(e, t);
  } finally {
    t.stop();
  }
  let body;
  try { body = JSON.parse(text); } catch { return { ok: false, reason: 'bad_reply' }; }
  return pickRelease(body);
}

/**
 * Streams url into dest. Never throws. On any failure the partial dest file is
 * removed (a dest that could not be opened is left as it was).
 * Options:
 *   maxBytes      REQUIRED, finite, > 0. The manifest download passes
 *                 MAX_MANIFEST_BYTES (manifest.js); the tarball its signed size.
 *   timeoutMs     REQUIRED, finite, > 0. The whole download, start to end.
 *   idleTimeoutMs default 60000. Give up when no bytes come for this long
 *                 (waiting for the reply, or for the next chunk).
 *   allowHttp     tests only: lets a loopback http server through.
 *   fetchImpl     for tests.
 * The final URL after redirects must be https.
 * Returns only after dest is closed: { ok:true, bytes } or { ok:false, reason, detail? }:
 * no_cap | no_timeout | network | tls | timeout (detail 'stalled' or 'deadline') |
 * rate_limited (with retryAt, epoch ms) | http_<n> | insecure_redirect | too_large | disk.
 */
export async function downloadToFile(url, dest, { fetchImpl = globalThis.fetch, maxBytes, timeoutMs, idleTimeoutMs = IDLE_TIMEOUT_MS, allowHttp = false } = {}) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return { ok: false, reason: 'no_cap' };
  if (!isTimeout(timeoutMs) || !isTimeout(idleTimeoutMs)) return { ok: false, reason: 'no_timeout' };
  const t = timers(timeoutMs, idleTimeoutMs);
  let fh = null;
  let result;
  try {
    const res = await t.wait(fetchImpl(url, {
      headers: { 'User-Agent': UA, Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: t.signal,
    }));
    result = refuse(res, url, { allowHttp, cap: maxBytes });
    if (!result && !res.body) result = { ok: false, reason: 'http_' + res.status };
    if (!result) {
      try { fh = await fs.promises.open(dest, 'w'); } catch (e) { discard(res); throw new Known('disk', e); }
      const bytes = await readBody(res.body, t, maxBytes, (c) => writeAll(fh, c));
      result = { ok: true, bytes };
    }
  } catch (e) {
    result = classify(e, t);
  } finally {
    t.stop();
    if (fh) {
      try { await fh.close(); } catch (e) { if (result.ok) result = new Known('disk', e).result; }
    }
  }
  if (!result.ok && fh) {
    // async: a sync rm can block the running server for ~0.6 s while antivirus holds the file
    try { await fs.promises.rm(dest, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* best effort */ }
  }
  return result;
}
