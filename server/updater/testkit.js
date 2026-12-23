// UPDATER_V1 — fixtures for the updater tests ONLY. Never shipped: build-bundle.mjs
// excludes this file, and make-setup.mjs does not copy it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { layout } from './paths.js';
import http from 'node:http';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { makePayload, signManifest } from './manifest.js';
import { packFiles } from './tar.js';
import { assetNames } from './github.js';
import { STAGED_MARK } from './apply.js';
import { REPO } from './config.js';

const made = [];
process.on('exit', () => {
  // best effort: remove only the folders this process created (junctions are unlinked, not followed)
  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 2 }); } catch { /* leave it */ } }
});

export function tmpDir(prefix = 'chilla-upd-') {
  // TESTKIT_LONG_TMP_V1 — the long name: GitHub's runner has temp under
  // C:\Users\RUNNER~1, and setup rightly refuses a folder name with «~».
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
}

export function keys() {
  return generateKeyPairSync('ed25519');
}

/** A complete-looking version folder. Without markStaged it is NOT usable (isUsableVersionDir needs STAGED_MARK). */
export function writeVersionTree(dir, version, { indexJs = 'console.log("ok");\n' } = {}) {
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'index.js'), indexJs);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'easymed-chilla', version }) + '\n');
}

/** What setup and stageRelease leave in a finished version folder: STAGED_MARK with a sha256. */
export function markStaged(L, ...versions) {
  for (const v of versions) fs.writeFileSync(path.join(L.versionsDir, v, STAGED_MARK), 'a'.repeat(64) + '\n');
}

/**
 * An installed layout in a temp folder: versions\<v> for each version (usable: with
 * STAGED_MARK), current -> `current`.
 */
export function makeInstall({ versions = ['1.0.0'], current = '1.0.0' } = {}) {
  const L = layout(tmpDir());
  for (const v of versions) writeVersionTree(path.join(L.versionsDir, v), v);
  markStaged(L, ...versions);
  fs.mkdirSync(L.dataDir, { recursive: true });
  fs.symlinkSync(path.join(L.versionsDir, current), L.current, 'junction');
  return L;
}

/** chilla-<v>.tar.gz + its signed manifest, like CI makes them. indexJs: the bundle's server\index.js (writeVersionTree's). */
export function makeRelease({ version, privateKey, outDir = tmpDir('chilla-rel-'), minFrom = '1.0.0', notes = '', indexJs }) {
  const src = tmpDir('chilla-src-');
  writeVersionTree(src, version, indexJs === undefined ? {} : { indexJs });
  const names = assetNames(version);
  const list = path.join(outDir, 'list.txt');
  fs.writeFileSync(list, 'server/index.js\npackage.json\n');
  const tarPath = path.join(outDir, names.tar);
  packFiles({ cwd: src, listFile: list, outFile: tarPath });
  const bytes = fs.readFileSync(tarPath);
  const payload = makePayload({
    version, minFrom, notes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    createdAt: '2026-12-21T00:00:00Z',
  });
  const manifestPath = path.join(outDir, names.manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(signManifest(payload, privateKey)));
  return { tarPath, manifestPath, payload };
}

/** A local stand-in for api.github.com and its download host. */
export async function fakeGithub({ repo = 'sadyko/chilla-uyi' } = {}) {
  // status/headers: the reply of the releases/latest API when status is not 200 (e.g. a rate limit)
  // byTag: every published release, served at releases/tags/<tag> (setup fetches an exact version)
  // stall: download paths (/dl/<name>) answered with their headers and half their bytes, then nothing more
  const state = { latest: null, status: 200, headers: {}, files: new Map(), requests: [], byTag: new Map(), stall: new Set() };
  const server = http.createServer((req, res) => {
    state.requests.push(req.url);
    if (req.url === `/repos/${repo}/releases/latest`) {
      if (state.status !== 200) { res.writeHead(state.status, state.headers || {}); res.end(); return; }
      if (!state.latest) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.latest));
      return;
    }
    const tagPrefix = `/repos/${repo}/releases/tags/`;
    if (req.url.startsWith(tagPrefix)) {
      const rel = state.byTag.get(decodeURIComponent(req.url.slice(tagPrefix.length)));
      if (!rel) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rel));
      return;
    }
    const file = state.files.get(req.url);
    if (!file) { res.writeHead(404); res.end(); return; }
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Length': body.length });
    if (state.stall.has(req.url)) { res.write(body.subarray(0, Math.floor(body.length / 2))); return; }   // close() ends it
    res.end(body);
  });
  await listenOnTestPort(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    state,
    /** Make `rel` (from makeRelease) the latest release. */
    publish(rel) {
      const n = assetNames(rel.payload.version);
      state.files.set(`/dl/${n.tar}`, rel.tarPath);
      state.files.set(`/dl/${n.manifest}`, rel.manifestPath);
      state.latest = {
        tag_name: 'v' + rel.payload.version, draft: false, prerelease: false,
        assets: [
          { name: n.tar, browser_download_url: `${base}/dl/${n.tar}` },
          { name: n.manifest, browser_download_url: `${base}/dl/${n.manifest}` },
        ],
      };
      state.byTag.set(state.latest.tag_name, state.latest);
    },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

// Ports the clinic PC uses (app, site, LIS, the lab forwarder's lock, the updater lock):
// a test never binds them, not even for a moment.
const CLINIC_PORTS = new Set([9000, 8001, 2575, 47218, 47219]);
const TEST_PORT_LOW = 20000;
const TEST_PORT_HIGH = 46999;   // below 47218/47219, above this PC's dynamic range, no fetch-blocked port
const pickTestPort = () => TEST_PORT_LOW + Math.floor(Math.random() * (TEST_PORT_HIGH - TEST_PORT_LOW + 1));

/** server.listen on 127.0.0.1 at a random port from the test range (never port 0: the OS could pick a clinic port). */
export async function listenOnTestPort(server, host = '127.0.0.1') {
  for (let i = 0; ; i += 1) {
    const port = pickTestPort();
    if (CLINIC_PORTS.has(port)) continue;
    const err = await new Promise((resolve) => {
      const onError = (e) => { server.off('listening', onListening); resolve(e); };
      const onListening = () => { server.off('error', onError); resolve(null); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    if (!err) return port;
    if (!['EADDRINUSE', 'EACCES'].includes(err.code) || i >= 50) throw err;
  }
}

/** A port from the test range that was free a moment ago (for an updateLock in a test). */
export async function freeTestPort() {
  const s = net.createServer();
  const port = await listenOnTestPort(s);
  await new Promise((resolve) => s.close(() => resolve()));
  return port;
}

/** A lock stand-in, always held by this process. Tests of locking pass a real updateLock({ port: await freeTestPort() }). */
export function fakeLock() {
  return { held: true, acquire: async () => ({ ok: true }), release: async () => {} };
}

/**
 * A context shaped like context.js makes, pointed at test doubles. Only here is
 * allowHttp set (fakeGithub is plain http on 127.0.0.1). messages collects what
 * notify sent; logs (if given) collects log lines; notify can be replaced.
 */
export function testContext({
  L, apiBase = 'http://127.0.0.1:9', publicKey = null, now = () => new Date(2026, 11, 21, 12, 0),
  messages = [], logs = null, notify = null, backupDb = null, fetchImpl = globalThis.fetch,
  lock = fakeLock(), sleep = async () => {}, freeBytes, checkTimeoutMs = 15000,
} = {}) {
  return {
    L,
    repo: REPO,
    apiBase,
    publicKey,
    fetchImpl,
    allowHttp: true,
    now,
    log: logs ? (m) => { logs.push(m); } : () => {},
    notify: notify || (async (text) => { messages.push(text); return true; }),
    backupDb,
    lock,
    sleep,
    freeBytes,
    checkTimeoutMs,
  };
}
