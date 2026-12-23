import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { makeInstall, makeRelease, fakeGithub, keys, tmpDir, writeVersionTree } from './testkit.js';
import {
  stageRelease, switchTo, rollbackPending, markStarted, confirmPending, prune, newestStaged, cleanTmp,
  isUsableVersionDir, readNotes, STAGED_MARK, MAX_START_ATTEMPTS, MAX_STARTED_ATTEMPTS, MAX_RESTORE_FAILURES, RESTORE_FAILURE_GAP_MS,
  STALE_STAGE_MS, MAX_STAGE_MS, MAX_BUNDLE_BYTES, bundleTimeoutMs, setFlushForTests,
} from './apply.js';
import { snapshotDb, restoreDb, fingerprint, setFingerprintReadForTests } from './db-copy.js';
import { readCurrent } from './junction.js';
import { readState, writeState } from './state.js';
import { unpackAsync } from './tar.js';
import { downloadToFile } from './github.js';
import { MAX_MANIFEST_BYTES } from './manifest.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const { publicKey, privateKey } = keys();
const quiet = () => {};
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const onWindows = process.platform === 'win32';
const DEFAULTS = { pending: null, bad: [], last: null, notified: {} };
const MB = 1024 * 1024;
const WHEN = new Date(2026, 11, 21, 7, 31);
const eperm = (msg = 'EPERM: operation not permitted') => Object.assign(new Error(msg), { code: 'EPERM' });

/** A clinic-like database: schema_migrations as migrate.js makes it, and a visits table. */
function seed(file, { notes = [], migrations = ['001_init.sql'] } = {}) {
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')));
      CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, note TEXT)`);
    for (const m of migrations) db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)').run(m);
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    db.transaction(() => { for (const n of notes) ins.run(n); })();
  } finally { db.close(); }
}
function notes(file) {
  const db = new Database(file, { fileMustExist: true });
  try { return db.prepare('SELECT note FROM visits ORDER BY id').all().map((r) => r.note); } finally { db.close(); }
}
function quickCheck(file) {
  const db = new Database(file, { fileMustExist: true });
  try { return db.pragma('quick_check', { simple: true }); } finally { db.close(); }
}
const asides = (L) => (fs.existsSync(L.backupsDir) ? fs.readdirSync(L.backupsDir).filter((n) => /^rolled-back-.*\.db$/.test(n)).sort() : []);
const pendingOf = (L) => readState(L.stateFile).pending;
/**
 * Two writes in one clock tick: NTFS stamps a write with the system time, which moves in
 * ticks of up to ~16 ms, so a commit soon after another leaves the mtime as it was. Sets the
 * mtime of easymed.db and its -wal (when there) to `at`, in whole seconds (exact).
 */
function sameTick(file, at = new Date(2026, 11, 21, 7, 35)) {
  for (const ext of ['', '-wal']) if (fs.existsSync(file + ext)) fs.utimesSync(file + ext, at, at);
}
/** Everything a fingerprint looked at before the content: sizes, mtimes, the first 4096 bytes. */
const outside = (fp) => JSON.stringify([fp.main && [fp.main.size, fp.main.mtimeMs], fp.wal && [fp.wal.size, fp.wal.mtimeMs], fp.head]);
const orphanFiles = (L) => (fs.existsSync(L.backupsDir) ? fs.readdirSync(L.backupsDir).filter((n) => /^rolled-back-.*-orphan$/.test(n)).sort() : []);

// Writes rows in WAL mode and exits without closing: the rows exist only in the -wal.
const CRASH_WRITER = `
const Database = require('better-sqlite3');
const [file, n, note] = process.argv.slice(1);
const db = new Database(file);
db.pragma('journal_mode = WAL');
db.pragma('wal_autocheckpoint = 0');
const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
for (let i = 0; i < Number(n); i++) ins.run(note + ' ' + i);
process.exit(0);
`;
function crashWrite(file, n, note) {
  const r = spawnSync(process.execPath, ['-e', CRASH_WRITER, file, String(n), note], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.statSync(file + '-wal').size > 0, 'the rows are in the -wal only');
}

/**
 * 1.0.0 -> 1.1.0 switched at WHEN with the database holding `before`; 1.1.0 passed
 * markStarted, wrote `after` and a migration, and died before confirmPending.
 */
async function startedSwitch({ before = ['morning visit'], after = ['written by 1.1.0'] } = {}) {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: before });
  const sw = await switchTo({ L, to: '1.1.0', now: () => WHEN, log: quiet });
  assert.deepEqual(markStarted({ L, running: '1.1.0', log: quiet }), { ok: true });
  seed(L.dbFile, { notes: after, migrations: ['002_new.sql'] });
  return { L, sw };
}

async function published(version, { signWith = privateKey } = {}) {
  const gh = await fakeGithub();
  const rel = makeRelease({ version, privateKey: signWith });
  gh.publish(rel);
  const [tar, man] = gh.state.latest.assets;
  return { gh, rel, release: { version, tarUrl: tar.browser_download_url, manifestUrl: man.browser_download_url } };
}

// fakeGithub is plain http on 127.0.0.1, so these tests opt in with allowHttp (production never does).
const stage = (L, release, extra = {}) => stageRelease({
  L, release, installedVersion: '1.0.0', publicKey, log: quiet, allowHttp: true, ...extra,
});
const tarRequested = (gh) => gh.state.requests.some((u) => u.endsWith('.tar.gz'));

// ---------------------------------------------------------------- stageRelease

test('stageRelease downloads, verifies and unpacks into versions\\<v> with its .staged-ok, without switching', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  try {
    const r = await stage(L, release);
    assert.equal(r.ok, true, JSON.stringify(r));
    const dir = path.join(L.versionsDir, '1.1.0');
    assert.ok(isUsableVersionDir(dir, '1.1.0'));
    assert.equal(fs.readFileSync(path.join(dir, STAGED_MARK), 'utf8').trim(), rel.payload.sha256);
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(fs.existsSync(L.tmpDir), false, 'downloads cleaned up');
  } finally { await gh.close(); }
});

test('a version folder without .staged-ok is not usable: it is downloaded and staged again', async () => {
  const L = makeInstall();
  const dir = path.join(L.versionsDir, '1.1.0');
  writeVersionTree(dir, '1.1.0');   // complete-looking, but nothing says it was verified
  assert.equal(isUsableVersionDir(dir, '1.1.0'), false);
  assert.equal(newestStaged(L, '1.0.0', []), null);
  const { gh, rel, release } = await published('1.1.0');
  try {
    assert.equal((await stage(L, release)).ok, true);
    assert.equal(tarRequested(gh), true, 'the "staged earlier" shortcut needs .staged-ok');
    assert.equal(fs.readFileSync(path.join(dir, STAGED_MARK), 'utf8').trim(), rel.payload.sha256);
  } finally { await gh.close(); }
});

test('a bundle signed with a foreign key is refused and nothing is unpacked', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0', { signWith: keys().privateKey });
  try {
    const r = await stage(L, release);
    assert.deepEqual([r.ok, r.reason], [false, 'bad_signature']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(tarRequested(gh), false, 'the bundle is not even downloaded');
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('a tarball changed after signing (same size, other bytes) is refused by its hash', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  const bytes = fs.readFileSync(rel.tarPath);
  bytes[bytes.length >> 1] ^= 0xff;
  fs.writeFileSync(rel.tarPath, bytes);
  assert.equal(fs.statSync(rel.tarPath).size, rel.payload.size);
  try {
    const r = await stage(L, release);
    assert.deepEqual([r.ok, r.reason], [false, 'bad_hash']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('disk space: 5 x the signed size + 200 MB is needed before the bundle is downloaded', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  const need = rel.payload.size * 5 + 200 * MB;
  try {
    const r = await stage(L, release, { freeBytes: () => need - 1 });
    assert.equal(r.reason, 'disk_space');
    assert.match(r.detail, /MB free, \d+ MB needed/);
    assert.equal(tarRequested(gh), false);
    assert.equal((await stage(L, release, { freeBytes: () => need })).ok, true);
  } finally { await gh.close(); }
});

test('without allowHttp (the production default) an http download is refused', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    const r = await stageRelease({ L, release, installedVersion: '1.0.0', publicKey, log: quiet });
    assert.deepEqual([r.ok, r.reason], [false, 'download_manifest_insecure_redirect']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
  } finally { await gh.close(); }
});

test('the manifest download is capped at MAX_MANIFEST_BYTES', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const huge = Buffer.alloc(MAX_MANIFEST_BYTES + 1, 0x20);
  const fetchImpl = async (url, opts) => (String(url).endsWith('.manifest.json') ? new Response(huge, { status: 200 }) : fetch(url, opts));
  try {
    const r = await stage(L, release, { fetchImpl });
    assert.deepEqual([r.ok, r.reason], [false, 'download_manifest_too_large']);
    assert.equal(tarRequested(gh), false);
  } finally { await gh.close(); }
});

test('bundleTimeoutMs: at least 10 minutes, else the time at 20 KB/s', () => {
  assert.equal(bundleTimeoutMs(1), 10 * 60 * 1000);
  assert.equal(bundleTimeoutMs(20480 * 600), 10 * 60 * 1000);
  assert.equal(bundleTimeoutMs(20480 * 600 + 1), 601 * 1000);
  assert.equal(bundleTimeoutMs(MAX_BUNDLE_BYTES), 7680 * 1000);   // 150 MB: 2 h 8 min
});

test('downloads get their caps and timeouts; a failed download passes reason, detail and retryAt through', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  const calls = [];
  const spy = async (url, dest, opts) => {
    const { fetchImpl, ...rest } = opts;
    calls.push({ url, dest, ...rest });
    return downloadToFile(url, dest, opts);
  };
  try {
    assert.equal((await stage(L, release, { downloadImpl: spy })).ok, true);
    assert.deepEqual(calls.map(({ url, dest, ...o }) => o), [
      { maxBytes: MAX_MANIFEST_BYTES, timeoutMs: 30000, allowHttp: true },
      { maxBytes: rel.payload.size, timeoutMs: bundleTimeoutMs(rel.payload.size), idleTimeoutMs: 60000, allowHttp: true },
    ]);
    assert.ok(path.dirname(calls[0].dest).startsWith(path.join(L.tmpDir, 'stage-')));

    const failManifest = async () => ({ ok: false, reason: 'timeout' });
    assert.deepEqual(await stage(L, release, { downloadImpl: failManifest }),
      { ok: false, reason: 'download_manifest_timeout' });
    const M = makeInstall();
    const limited = async (url, dest, opts) => (url.endsWith('.tar.gz')
      ? { ok: false, reason: 'rate_limited', detail: 'HTTP 403', retryAt: 1798000000000 }
      : downloadToFile(url, dest, opts));
    assert.deepEqual(await stage(M, release, { downloadImpl: limited }),
      { ok: false, reason: 'download_rate_limited', detail: 'HTTP 403', retryAt: 1798000000000 });
    assert.equal(fs.existsSync(M.tmpDir), false);
  } finally { await gh.close(); }
});

test('a stage in flight keeps stage-*\\alive (its PID) fresh during a slow download, so cleanTmp leaves it alone', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  let seen = null;
  const slowFetch = async (url, opts) => {
    if (String(url).endsWith('.tar.gz')) {
      const [name] = fs.readdirSync(L.tmpDir).filter((n) => n.startsWith('stage-'));
      const dir = path.join(L.tmpDir, name);
      const alive = path.join(dir, 'alive');
      const old = new Date(Date.now() - 2 * STALE_STAGE_MS);
      fs.utimesSync(alive, old, old);
      fs.utimesSync(dir, old, old);
      await new Promise((resolve) => setTimeout(resolve, 250));
      seen = { pid: fs.readFileSync(alive, 'utf8'), touched: fs.statSync(alive).mtimeMs > old.getTime() + STALE_STAGE_MS };
      cleanTmp(L);   // another updater's start-up clean-up, in the middle of the download
      seen.kept = fs.existsSync(alive);
    }
    return fetch(url, opts);
  };
  try {
    const r = await stage(L, release, { fetchImpl: slowFetch, heartbeatMs: 20 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(seen, { pid: String(process.pid), touched: true, kept: true });
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('a release whose name and signed version differ is refused before the bundle is downloaded', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    const r = await stage(L, { ...release, version: '1.2.0' });
    assert.deepEqual([r.ok, r.reason], [false, 'version_mismatch']);
    assert.equal(tarRequested(gh), false);
    assert.deepEqual(fs.readdirSync(L.versionsDir), ['1.0.0']);
  } finally { await gh.close(); }
});

test('a release version that is not plain X.Y.Z is refused without any request', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    for (const version of ['..\\..\\data', '1.1', '', undefined]) {
      const r = await stage(L, { ...release, version });
      assert.deepEqual([r.ok, r.reason], [false, 'bad_version']);
    }
    assert.deepEqual(gh.state.requests, []);
  } finally { await gh.close(); }
});

test('a version staged earlier is not downloaded again (the manifest is still checked)', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    assert.equal((await stage(L, release)).ok, true);
    gh.state.requests.length = 0;
    assert.deepEqual(await stage(L, release), { ok: true, version: '1.1.0' });
    assert.equal(tarRequested(gh), false);
    assert.equal(gh.state.requests.length, 1, 'manifest only');
  } finally { await gh.close(); }
});

test('a symlink or junction inside the unpacked bundle is refused; the link target is untouched', async () => {
  const L = makeInstall();
  const sentinel = path.join(L.dataDir, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'clinic data');
  const { gh, release } = await published('1.1.0');
  const plantLink = async (tarPath, destDir) => {
    await unpackAsync(tarPath, destDir);
    fs.symlinkSync(L.dataDir, path.join(destDir, 'server', 'data'), 'junction');
  };
  const lines = [];
  try {
    const r = await stage(L, release, { unpackImpl: plantLink, log: (m) => lines.push(m) });
    assert.deepEqual([r.ok, r.reason], [false, 'link_in_bundle']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'clinic data', 'cleanup never follows the link');
    assert.equal(fs.existsSync(L.tmpDir), false);
    assert.ok(lines.some((l) => l.includes('link')), lines.join('\n'));
  } finally { await gh.close(); }
});

test('an unpacked package.json with another version than the signed one is refused', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const otherVersion = async (tarPath, destDir) => {
    await unpackAsync(tarPath, destDir);
    fs.writeFileSync(path.join(destDir, 'package.json'), JSON.stringify({ version: '9.9.9' }));
  };
  try {
    const r = await stage(L, release, { unpackImpl: otherVersion });
    assert.deepEqual([r.ok, r.reason], [false, 'bad_bundle']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

// ---------------------------------------------------------------- stageRelease: durable before the mark (R1)

/** Every flush stageRelease asks for, in order: [kind, path inside the unpacked folder, was the mark there]. */
function recordFlushes(t, { fail = null } = {}) {
  const seen = [];
  const undo = setFlushForTests(async (p, real, kind) => {
    const at = p.indexOf('1.1.0.tmp');   // the unpacked folder inside update-tmp\stage-*
    const top = at >= 0 ? p.slice(0, at + '1.1.0.tmp'.length) : null;
    seen.push([kind, top ? path.relative(top, p).replace(/\\/g, '/') : p, !!top && fs.existsSync(path.join(top, STAGED_MARK))]);
    if (fail && fail(p)) throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    return real();
  });
  t.after(undo);
  return seen;
}
/** Files under dir, relative with forward slashes. */
function filesUnder(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk : (x) => out.push(x))(path.join(d, e.name)); };
  walk(dir);
  return out.map((f) => path.relative(dir, f).replace(/\\/g, '/')).sort();
}

test('stageRelease flushes every unpacked file to disk before .staged-ok is written, then the mark itself', async (t) => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const seen = recordFlushes(t);
  try {
    const r = await stage(L, release);
    assert.equal(r.ok, true, JSON.stringify(r));
    const staged = filesUnder(path.join(L.versionsDir, '1.1.0'));
    const markAt = seen.findIndex(([kind, rel]) => kind === 'file' && rel === STAGED_MARK);
    assert.ok(markAt > 0, JSON.stringify(seen));
    const before = seen.slice(0, markAt);
    // every file of the staged folder but the mark was flushed, each while the mark did not exist yet
    assert.deepEqual(before.filter(([kind]) => kind === 'file').map(([, rel]) => rel).sort(), staged.filter((f) => f !== STAGED_MARK));
    assert.ok(before.every(([, , marked]) => !marked), JSON.stringify(before));
    // the mark was flushed after it was written, then its folder (a no-op on Windows), then versions\
    assert.equal(seen[markAt][2], true);
    assert.deepEqual(seen.slice(markAt + 1).map(([kind]) => kind), ['dir', 'dir']);
    assert.equal(seen.at(-1)[1], L.versionsDir);
  } finally { await gh.close(); }
});

test('a file that cannot be flushed: flush_failed, no .staged-ok anywhere, nothing in versions', async (t) => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const seen = recordFlushes(t, { fail: (p) => p.endsWith(path.join('server', 'index.js')) });
  try {
    const r = await stage(L, release);
    assert.deepEqual([r.ok, r.reason], [false, 'flush_failed'], JSON.stringify(r));
    assert.match(r.detail, /EIO/);
    assert.equal(seen.some(([, rel]) => rel === STAGED_MARK), false, 'the mark is never written');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('a read-only unpacked file is flushed too (made writable for it) and stays read-only', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const readOnly = async (tarPath, destDir) => {
    await unpackAsync(tarPath, destDir);
    fs.chmodSync(path.join(destDir, 'server', 'index.js'), 0o444);
  };
  const file = path.join(L.versionsDir, '1.1.0', 'server', 'index.js');
  try {
    const r = await stage(L, release, { unpackImpl: readOnly });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.statSync(file).mode & 0o200, 0, 'still read-only');
  } finally {
    try { fs.chmodSync(file, 0o644); } catch { /* not staged */ }
    await gh.close();
  }
});

test('a failed unpack leaves nothing in versions', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  const halfThenFail = async (tarPath, destDir) => {
    writeVersionTree(destDir, '1.1.0');
    throw new Error('tar: disk full');
  };
  try {
    const r = await stage(L, release, { unpackImpl: halfThenFail });
    assert.deepEqual([r.ok, r.reason], [false, 'unpack_failed']);
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0')), false);
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('two concurrent stageRelease calls for one version never unpack bytes they did not hash', async () => {
  const L = makeInstall();
  const { gh, rel, release } = await published('1.1.0');
  const genuine = fs.readFileSync(rel.tarPath);
  const forged = Buffer.from(genuine);
  forged[forged.length - 1] ^= 0xff;   // same size, other bytes
  const forgingFetch = async (url, opts) => (String(url).endsWith('.tar.gz')
    ? new Response(forged, { status: 200, headers: { 'Content-Length': String(forged.length) } })
    : fetch(url, opts));
  const hashedAtUnpack = [];
  let second = null;
  // The first call has downloaded and hashed its tarball. Before it unpacks, a second
  // call for the same version runs from start to end and downloads forged bytes.
  const unpackFirst = async (tarPath, destDir) => {
    second = await stage(L, release, { fetchImpl: forgingFetch });
    hashedAtUnpack.push(sha(tarPath));
    await unpackAsync(tarPath, destDir);
  };
  try {
    const first = await stage(L, release, { unpackImpl: unpackFirst });
    assert.deepEqual([second.ok, second.reason], [false, 'bad_hash']);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(hashedAtUnpack, [rel.payload.sha256], 'the first call unpacked exactly the bytes it verified');
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('two concurrent stageRelease calls for one version both succeed and stage it once', async () => {
  const L = makeInstall();
  const { gh, release } = await published('1.1.0');
  try {
    const rs = await Promise.all([stage(L, release), stage(L, release)]);
    assert.deepEqual(rs, [{ ok: true, version: '1.1.0' }, { ok: true, version: '1.1.0' }]);
    assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.0.0', '1.1.0']);
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
    assert.equal(fs.existsSync(L.tmpDir), false);
  } finally { await gh.close(); }
});

test('a broken leftover versions\\<v> is replaced, but never one that current points at', async () => {
  const { gh, release } = await published('1.1.0');
  try {
    const L = makeInstall();
    fs.mkdirSync(path.join(L.versionsDir, '1.1.0'));
    fs.writeFileSync(path.join(L.versionsDir, '1.1.0', 'junk.txt'), 'half a copy');
    assert.equal((await stage(L, release)).ok, true);
    assert.ok(isUsableVersionDir(path.join(L.versionsDir, '1.1.0'), '1.1.0'));
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0', 'junk.txt')), false);
    assert.equal(fs.existsSync(L.tmpDir), false);

    // A broken install whose current link leads to a broken versions\1.1.0 (setup passes installedVersion null).
    const M = makeInstall();
    const broken = path.join(M.versionsDir, '1.1.0');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, 'keep.txt'), 'in use');
    fs.rmdirSync(M.current);
    fs.symlinkSync(broken, M.current, 'junction');
    const r = await stage(M, release, { installedVersion: null });
    assert.deepEqual([r.ok, r.reason], [false, 'in_use']);
    assert.equal(fs.readFileSync(path.join(broken, 'keep.txt'), 'utf8'), 'in use');
  } finally { await gh.close(); }
});

test('a broken leftover versions\\<v> named by a pending switch, or with an unreadable state, is never replaced', async () => {
  const { gh, release } = await published('1.1.0');
  const leftover = (L) => {
    const dir = path.join(L.versionsDir, '1.1.0');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'leave me');
    return dir;
  };
  try {
    const L = makeInstall();
    const dir = leftover(L);
    writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });
    const r = await stage(L, release);
    assert.deepEqual([r.ok, r.reason], [false, 'in_use']);
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'leave me');
    assert.equal(fs.existsSync(L.tmpDir), false);

    const M = makeInstall();
    const dirM = leftover(M);
    fs.mkdirSync(M.stateFile);   // EISDIR on read
    const lines = [];
    const rM = await stage(M, release, { log: (m) => lines.push(m) });
    assert.deepEqual([rM.ok, rM.reason], [false, 'in_use']);
    assert.equal(fs.readFileSync(path.join(dirM, 'keep.txt'), 'utf8'), 'leave me');
    assert.ok(lines.some((l) => l.includes('update-state.json')), lines.join('\n'));
  } finally { await gh.close(); }
});

// ---------------------------------------------------------------- switchTo

test('switchTo snapshots the database, records the pending switch (copy by file name) and moves current', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['before the update'] });
  const r = await switchTo({ L, to: '1.1.0', now: () => WHEN, log: quiet });
  assert.equal(readCurrent(L), '1.1.0');
  assert.equal(r.backup, path.join(L.backupsDir, 'before-1.1.0-20261221-0731.db'));
  assert.deepEqual(notes(r.backup), ['before the update']);
  assert.equal(quickCheck(r.backup), 'ok');
  assert.deepEqual(pendingOf(L), { from: '1.0.0', to: '1.1.0', backup: 'before-1.1.0-20261221-0731.db', at: WHEN.toISOString() });
  assert.deepEqual(fs.readdirSync(L.backupsDir), ['before-1.1.0-20261221-0731.db'], 'no temp left');
});

test('switchTo reserves its copy\'s name: an existing copy, or an .unused twin, is never reused', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  fs.writeFileSync(path.join(L.backupsDir, 'before-1.1.0-20261221-0731.db.unused'), 'set aside earlier');
  const r = await switchTo({ L, to: '1.1.0', now: () => WHEN, log: quiet });
  assert.equal(path.basename(r.backup), 'before-1.1.0-20261221-0731-2.db');

  // Two switches in flight at once (never in production: boot holds the lock) take two names.
  const M = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(M.dbFile, { notes: Array.from({ length: 500 }, (_, i) => 'row ' + i) });
  const slowCopy = (dest) => snapshotDb(M.dbFile, dest, { progress: () => 1 });
  const names = [];
  const spy = async (dest) => { names.push(path.basename(dest)); return slowCopy(dest); };
  const rs = await Promise.allSettled([
    switchTo({ L: M, to: '1.1.0', backupDb: spy, now: () => WHEN, log: quiet }),
    switchTo({ L: M, to: '1.1.0', backupDb: spy, now: () => WHEN, log: quiet }),
  ]);
  assert.deepEqual(names, ['before-1.1.0-20261221-0731.db', 'before-1.1.0-20261221-0731-2.db']);
  assert.deepEqual(rs.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(quickCheck(path.join(M.backupsDir, pendingOf(M).backup)), 'ok');
});

test('switchTo: a failed database copy changes nothing, whether it throws or reports it', async () => {
  for (const failing of [
    async (dest) => { fs.writeFileSync(dest, 'half'); throw new Error('disk full'); },
    async (dest) => { fs.writeFileSync(dest, 'half'); return { ok: false, reason: 'copy_failed', detail: 'I/O error' }; },
  ]) {
    const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
    seed(L.dbFile, { notes: ['x'] });
    await assert.rejects(switchTo({ L, to: '1.1.0', backupDb: failing, log: quiet }));
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(pendingOf(L), null);
    assert.deepEqual(fs.readdirSync(L.backupsDir), [], 'no half copy left');
  }
});

test('switchTo: no_space unless 3 x (database + -wal) + 100 MB is free (its copy, a later aside and restore), and when the copy runs out of room', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  const dbBytes = fs.statSync(L.dbFile).size + (fs.existsSync(L.dbFile + '-wal') ? fs.statSync(L.dbFile + '-wal').size : 0);
  let copies = 0;
  const counting = async (dest) => { copies += 1; return snapshotDb(L.dbFile, dest); };
  await assert.rejects(
    switchTo({ L, to: '1.1.0', backupDb: counting, freeBytes: () => 3 * dbBytes + 100 * MB - 1, log: quiet }),
    (e) => e.code === 'no_space',
  );
  assert.equal(copies, 0);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(pendingOf(L), null);
  assert.equal(fs.existsSync(L.backupsDir), false);

  const full = async (dest) => { fs.writeFileSync(dest, 'part'); return { ok: false, reason: 'no_space', detail: 'database or disk is full' }; };
  await assert.rejects(switchTo({ L, to: '1.1.0', backupDb: full, log: quiet }), (e) => e.code === 'no_space');
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(pendingOf(L), null);
  assert.deepEqual(fs.readdirSync(L.backupsDir), []);

  const sw = await switchTo({ L, to: '1.1.0', backupDb: counting, freeBytes: () => 3 * dbBytes + 100 * MB, log: quiet });
  assert.deepEqual([copies, readCurrent(L), sw.to], [1, '1.1.0', '1.1.0'], 'exactly enough');
});

test('switchTo: an unreadable state file changes nothing (no copy, no switch)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  fs.mkdirSync(L.stateFile);   // reading it fails with EISDIR: not "missing"
  let copies = 0;
  await assert.rejects(switchTo({ L, to: '1.1.0', backupDb: async () => { copies += 1; }, log: quiet }));
  assert.equal(copies, 0);
  assert.equal(readCurrent(L), '1.0.0');
});

test('switchTo refuses while another switch is pending, a bad version, and a version without .staged-ok', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
  const pending = { from: '1.0.0', to: '1.2.0', backup: null, at: 'x' };
  writeState(L.stateFile, { ...DEFAULTS, pending });
  await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet }), /pending|confirmed/);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(pendingOf(L), pending);
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.1.0'] });
  await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet }), /bad/);
  fs.rmSync(path.join(L.versionsDir, '1.2.0', STAGED_MARK));
  await assert.rejects(switchTo({ L, to: '1.2.0', log: quiet }), /not staged/);
  assert.equal(readCurrent(L), '1.0.0');
});

test('switchTo: if the pending switch cannot be recorded, current is not moved and its own copy is removed', { skip: !onWindows && 'read-only files block rename only on Windows' }, async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  writeState(L.stateFile, DEFAULTS);
  fs.mkdirSync(L.backupsDir);
  fs.writeFileSync(path.join(L.backupsDir, 'before-1.0.0-20261201-0730.db'), 'an older copy');
  fs.chmodSync(L.stateFile, 0o444);   // rename over it fails: writeState throws after its retries
  try {
    for (let i = 0; i < 2; i++) {   // every boot tries again: no copy may pile up
      await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet }));
      assert.equal(readCurrent(L), '1.0.0');
      assert.equal(pendingOf(L), null);
    }
    assert.deepEqual(fs.readdirSync(L.backupsDir), ['before-1.0.0-20261201-0730.db'], 'only the copy this switch reserved is removed');
    assert.deepEqual(notes(L.dbFile), ['x'], 'the live database is untouched');
  } finally {
    for (const f of [L.stateFile, L.stateFile + '.bak']) { try { fs.chmodSync(f, 0o644); } catch { /* not there */ } }
  }
});

test('switchTo: if the new link cannot be made, current stays and no pending switch is left', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  const fsImpl = {
    ...fs,
    symlinkSync(target, p, type) {
      if (String(target).endsWith('1.1.0')) throw eperm();
      return fs.symlinkSync(target, p, type);
    },
  };
  const lines = [];
  await assert.rejects(switchTo({ L, to: '1.1.0', log: (m) => lines.push(m), fsImpl }), /EPERM/);
  assert.equal(readCurrent(L), '1.0.0');
  assert.equal(pendingOf(L), null);
  assert.ok(lines.some((l) => /failed/.test(l) && l.includes('still on 1.0.0')), lines.join('\n'));
});

test('switchTo: if current cannot even be put back, the switch is marked never-linked; the rollback only repoints and keeps later work', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['at 07:30'] });
  const fsImpl = { ...fs, symlinkSync() { throw eperm(); } };
  await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet, fsImpl }));
  assert.equal(readCurrent(L), null);
  const p = pendingOf(L);
  assert.deepEqual([p.from, p.to, p.backup, p.neverLinked], ['1.0.0', '1.1.0', null, true]);

  seed(L.dbFile, { notes: ['a day of work by 1.0.0'] });
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual(r, { rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_linked', attempts: 1 });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['at 07:30', 'a day of work by 1.0.0']);
  assert.deepEqual(asides(L), [], 'nothing set aside: nothing replaced');
  const s = readState(L.stateFile);
  assert.equal(s.pending, null);
  assert.deepEqual(s.bad, [], 'one junction error says nothing about the release');
  assert.deepEqual(s.attempts, { '1.1.0': 1 });
});

test('switchTo: if the never-linked mark cannot be written, the copy is hidden as .unused; the rollback never restores', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['at 07:30'] });
  let stateWrites = 0;
  const fsImpl = {
    ...fs,
    symlinkSync() { throw eperm(); },
    renameSync(a, b) {   // the pending entry is written; the mark after it is not
      if (path.resolve(b) === path.resolve(L.stateFile) && ++stateWrites > 1) throw eperm();
      return fs.renameSync(a, b);
    },
  };
  const lines = [];
  await assert.rejects(switchTo({ L, to: '1.1.0', log: (m) => lines.push(m), fsImpl }));
  const p = pendingOf(L);
  assert.equal(p.neverLinked, undefined, 'the mark was not written');
  const backup = path.join(L.backupsDir, p.backup);
  assert.equal(fs.existsSync(backup), false);
  assert.deepEqual(notes(backup + '.unused'), ['at 07:30'], 'the copy is kept, under a name a rollback never uses');
  assert.ok(lines.some((l) => l.includes('.unused')), lines.join('\n'));

  seed(L.dbFile, { notes: ['a day of work by 1.0.0'] });
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual(r, { rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_started', attempts: 1 });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['at 07:30', 'a day of work by 1.0.0']);
  const s = readState(L.stateFile);
  assert.deepEqual(s.bad, []);
  assert.equal(s.pending, null);
});

// ---------------------------------------------------------------- rollbackPending

test('rollbackPending (started, never confirmed): copy restored into the same live file, the replaced one kept aside, the try counted', async () => {
  const { L } = await startedSwitch();
  const ino = fs.statSync(L.dbFile).ino;
  const r = await rollbackPending({ L, now: () => new Date(2026, 11, 21, 7, 40), log: quiet });
  assert.deepEqual(r, {
    rolledBack: true, from: '1.0.0', to: '1.1.0', restored: true,
    aside: path.join(L.backupsDir, 'rolled-back-1.1.0-20261221-0740.db'), attempts: 1,
  });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.equal(quickCheck(L.dbFile), 'ok');
  assert.equal(fs.statSync(L.dbFile).ino, ino, 'the live database was never renamed or replaced');
  assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0'], 'what the failed version left is kept');
  const s = readState(L.stateFile);
  assert.equal(s.pending, null);
  assert.deepEqual([s.bad, s.attempts], [[], { '1.1.0': 1 }], 'one started try: not bad yet');
  assert.deepEqual([s.last.ok, s.last.reason, s.last.aside], [false, 'started but never confirmed', 'rolled-back-1.1.0-20261221-0740.db']);
  assert.deepEqual(fs.readdirSync(L.backupsDir).filter((n) => /tmp|journal|-wal|-shm/.test(n)), [], 'no temp files left');
});

test(`a version that started and never confirmed is marked bad on its ${MAX_STARTED_ATTEMPTS}nd such rollback; never-started tries count in the same total`, async () => {
  assert.equal(MAX_STARTED_ATTEMPTS, 2);
  const { L } = await startedSwitch();
  assert.equal((await rollbackPending({ L, log: quiet })).attempts, 1);
  await switchTo({ L, to: '1.1.0', now: () => new Date(2026, 11, 21, 8, 0), log: quiet });
  assert.ok(markStarted({ L, running: '1.1.0', log: quiet }).ok);
  seed(L.dbFile, { notes: ['second try'] });
  const r = await rollbackPending({ L, now: () => new Date(2026, 11, 21, 8, 5), log: quiet });
  assert.deepEqual([r.restored, r.attempts, r.markedBad], [true, 2, true]);
  let s = readState(L.stateFile);
  assert.deepEqual([s.bad, s.attempts, s.last.reason], [['1.1.0'], {}, 'started but never confirmed (2 tries)']);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet }), /bad/);

  // one never-started try, then one started try: bad
  const M = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(M.dbFile, { notes: ['x'] });
  await switchTo({ L: M, to: '1.1.0', now: () => WHEN, log: quiet });
  assert.equal((await rollbackPending({ L: M, log: quiet })).reason, 'never_started');
  await switchTo({ L: M, to: '1.1.0', now: () => new Date(2026, 11, 21, 8, 0), log: quiet });
  assert.ok(markStarted({ L: M, running: '1.1.0', log: quiet }).ok);
  const rM = await rollbackPending({ L: M, log: quiet });
  assert.deepEqual([rM.restored, rM.attempts, rM.markedBad], [true, 2, true]);
  s = readState(M.stateFile);
  assert.deepEqual(s.bad, ['1.1.0']);
});

/** Records every fs call that would change easymed.db, -wal or -journal (copying FROM them is reading). */
function watchLiveFiles() {
  const touched = [];
  const LIVE = /easymed\.db(-wal|-journal)?$/;
  const watch = (obj, names, label) => names.map((n) => {
    const orig = obj[n];
    obj[n] = function (...args) {
      const [a, b] = args.map(String);
      const hit = n === 'ftruncateSync' || n === 'ftruncate' ? true
        : n === 'copyFileSync' ? LIVE.test(b)
        : n === 'openSync' ? LIVE.test(a) && !/^r$/.test(String(args[1] ?? 'r'))
          : args.slice(0, 2).some((x) => LIVE.test(String(x)));
      if (hit) touched.push(`${label}${n} ${a} ${b || ''}`);
      return orig.apply(this, args);
    };
    return () => { obj[n] = orig; };
  });
  const undo = [
    ...watch(fs, ['renameSync', 'rmSync', 'unlinkSync', 'copyFileSync', 'truncateSync', 'ftruncateSync', 'writeFileSync', 'openSync'], 'fs.'),
    ...watch(fs.promises, ['rename', 'rm', 'unlink', 'copyFile', 'truncate', 'writeFile', 'open'], 'fs.promises.'),
    ...watch(fs, ['ftruncate'], 'fs.'),
  ];
  return { touched, stop() { for (const u of undo) u(); } };
}

test('a rollback never renames, deletes, truncates, opens for writing or copies over easymed.db, -wal or -journal: normal, orphan and damaged paths (P1)', async () => {
  const { L } = await startedSwitch();
  const { L: M } = await startedSwitch();   // side files without their main file
  fs.rmSync(M.dbFile);
  fs.writeFileSync(M.dbFile + '-journal', Buffer.alloc(4000, 0x42));
  const { L: N } = await startedSwitch();   // a live file SQLite cannot read
  const fd = fs.openSync(N.dbFile, 'r+');
  fs.writeSync(fd, Buffer.alloc(100, 0x41), 0, 100, 0);
  fs.closeSync(fd);
  const lines = [];
  const w = watchLiveFiles();
  try {
    assert.deepEqual([(await rollbackPending({ L, log: quiet })).restored], [true]);
    const rM = await rollbackPending({ L: M, log: (m) => lines.push(m) });
    assert.deepEqual([rM.restored, !!rM.orphans], [true, true], lines.join('\n'));
    const rN = await rollbackPending({ L: N, log: (m) => lines.push(m) });
    assert.deepEqual([rN.rolledBack, rN.reason], [false, 'live_damaged']);
  } finally { w.stop(); }
  assert.match(lines.join('\n'), /byte-for-byte copies/);
  assert.deepEqual(w.touched, []);
  assert.deepEqual(notes(M.dbFile), ['morning visit']);
});

test('rollbackPending: a -wal the crashed new version left is in the copy kept aside; the restore gives exactly the backup', async () => {
  const { L } = await startedSwitch({ after: [] });
  crashWrite(L.dbFile, 25, 'only in the wal');
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  const kept = notes(r.aside);
  assert.equal(kept.length, 26);
  assert.equal(kept[25], 'only in the wal 24');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.equal(quickCheck(L.dbFile), 'ok');
  assert.equal(quickCheck(r.aside), 'ok');
});

/**
 * Run rollbackPending in a child process and SIGKILL it once the restore has copied
 * `share` of the pages (it then waits 200 ms per step). Returns the rollback a second
 * process tried meanwhile.
 */
async function killMidRestore(L, share = 0.6) {
  const dir = tmpDir();
  const marker = path.join(dir, 'marker.txt');
  const child = path.join(dir, 'child.mjs');
  const url = (f) => JSON.stringify(pathToFileURL(path.join(HERE, f)).href);
  fs.writeFileSync(child, `
import fs from 'node:fs';
import { rollbackPending } from ${url('apply.js')};
import { restoreDb } from ${url('db-copy.js')};
import { layout } from ${url('paths.js')};
const [root, marker, share] = process.argv.slice(2);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let told = false;
await rollbackPending({ L: layout(root), restoreImpl: (b, l, o) => restoreDb(b, l, { ...o, progress({ totalPages, remainingPages }) {
  if (!told && totalPages - remainingPages >= totalPages * Number(share)) { told = true; fs.writeFileSync(marker, 'restoring'); }
  if (told) sleep(200);   // wait to be killed
  return 5;
} }) });
fs.writeFileSync(marker, 'finished');
`);
  const proc = spawn(process.execPath, [child, L.root, marker, String(share)], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((resolve) => proc.on('exit', resolve));
  const t0 = Date.now();
  while (!(fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === 'restoring')) {
    assert.ok(Date.now() - t0 < 30000, 'the child never reached the middle of the restore: ' + stderr);
    assert.equal(proc.exitCode, null, 'the child ended early: ' + stderr);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // While it restores, a second rollback (another process) does nothing.
  const meanwhile = await rollbackPending({ L, log: quiet });
  proc.kill('SIGKILL');
  await exited;
  assert.notEqual(fs.readFileSync(marker, 'utf8'), 'finished');
  return meanwhile;
}

test('rollbackPending: killed in the middle of a slow restore, the live database is unchanged; a rerun completes it', { timeout: 60000 }, async () => {
  const many = Array.from({ length: 3000 }, (_, i) => `visit ${i} ` + 'x'.repeat(600));
  const { L } = await startedSwitch({ before: many });
  const before = notes(L.dbFile);   // the 3000 rows + what 1.1.0 wrote
  const meanwhile = await killMidRestore(L);
  assert.deepEqual([meanwhile.rolledBack, meanwhile.reason], [false, 'db_in_use']);

  assert.equal(quickCheck(L.dbFile), 'ok');
  assert.deepEqual(notes(L.dbFile), before, 'a restore cut midway changed nothing');
  assert.equal(readCurrent(L), '1.1.0');
  const p = pendingOf(L);
  assert.equal(p.restore.aside, asides(L)[0]);
  assert.equal(asides(L).length, 1);

  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.deepEqual(notes(L.dbFile), many);
  assert.equal(quickCheck(L.dbFile), 'ok');
  assert.equal(asides(L).length, 1, 'the rerun kept the same aside (the live database still has its fingerprint)');
  assert.deepEqual(notes(r.aside), before);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(readState(L.stateFile).attempts, { '1.1.0': 1 });
});

test('rollbackPending: killed while restoring into a missing or a 0-byte live file - the rerun completes it', { timeout: 120000 }, async () => {
  const many = Array.from({ length: 6000 }, (_, i) => `visit ${i} ` + 'x'.repeat(600));
  for (const [kind, share] of [['missing', 0.3], ['missing', 0.9], ['empty', 0.9]]) {
    const { L } = await startedSwitch({ before: many });
    if (kind === 'missing') fs.rmSync(L.dbFile); else overwriteInPlace(L.dbFile, Buffer.alloc(0));
    fs.rmSync(L.dbFile + '-wal', { force: true });
    await killMidRestore(L, share);
    assert.equal(readCurrent(L), '1.1.0');
    assert.ok(pendingOf(L).restore, 'still pending');
    const r = await rollbackPending({ L, log: quiet });
    assert.deepEqual([r.rolledBack, r.restored, r.aside], [true, true, undefined], `${kind} ${share}`);
    assert.deepEqual(notes(L.dbFile), many);
    assert.equal(quickCheck(L.dbFile), 'ok');
    assert.equal(fs.existsSync(L.dbFile + '-journal'), false);
    assert.equal(readCurrent(L), '1.0.0');
  }
});

test('rollbackPending: a write into the live database right before the restore (after the last look) is never lost - db_in_use (r11)', async () => {
  const { L } = await startedSwitch();
  let once = true;
  const restoreImpl = async (b, l, o) => {
    if (once) {
      once = false;
      const other = new Database(l);   // a DB tool, a zombie, a second launcher
      other.prepare('INSERT INTO visits (note) VALUES (?)').run('COMMITTED IN THE GAP');
      other.close();
    }
    return restoreDb(b, l, o);
  };
  const r1 = await rollbackPending({ L, log: quiet, restoreImpl });
  assert.deepEqual([r1.rolledBack, r1.reason], [false, 'db_in_use']);
  assert.match(r1.detail, /changed since it was looked at/);
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0', 'COMMITTED IN THE GAP']);
  const r2 = await rollbackPending({ L, log: quiet, restoreImpl });
  assert.deepEqual([r2.rolledBack, r2.restored], [true, true]);
  assert.deepEqual(notes(r2.aside), ['morning visit', 'written by 1.1.0', 'COMMITTED IN THE GAP']);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending: a failed restore is counted and retried, busy is not; the aside is reused only while the live database keeps its fingerprint', async () => {
  const { L } = await startedSwitch();
  const cases = [
    [{ ok: false, reason: 'restore_failed', detail: 'I/O error' }, 'restore_failed', 1],
    [{ ok: false, reason: 'busy', detail: 'locked' }, 'db_in_use', 1],
  ];
  for (const [fail, reason, failures] of cases) {
    const r = await rollbackPending({ L, log: quiet, restoreImpl: async () => fail });
    assert.deepEqual([r.rolledBack, r.reason, r.from, r.to], [false, reason, '1.0.0', '1.1.0']);
    assert.match(r.detail, /I\/O error|locked/);
    assert.equal(readCurrent(L), '1.1.0');
    assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
    assert.deepEqual(readState(L.stateFile).bad, []);
    assert.equal(asides(L).length, 1);
    const rs = pendingOf(L).restore;
    assert.deepEqual([rs.aside, rs.failures], [asides(L)[0], failures]);
    assert.ok(rs.live && rs.live.main.size > 0 && /^[0-9a-f]{64}$/.test(rs.live.head), 'the fingerprint of the live database is kept with the aside');
  }
  let snapshots = 0;
  const counting = async (...a) => { snapshots += 1; return snapshotDb(...a); };
  const r = await rollbackPending({ L, log: quiet, snapshotImpl: counting });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.equal(snapshots, 0, 'the live database is unchanged: the aside made by the first call is used');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0']);
});

test('rollbackPending: another connection has the database open - db_in_use before any aside; the row it commits then is in the aside of the rerun (r1)', async () => {
  const { L } = await startedSwitch();
  const other = new Database(L.dbFile);   // a second process, idle
  other.prepare('SELECT COUNT(*) FROM visits').get();
  let r;
  try {
    r = await rollbackPending({ L, log: quiet });
    assert.deepEqual([r.rolledBack, r.reason], [false, 'db_in_use']);
    assert.deepEqual(asides(L), [], 'nothing was copied');
    assert.equal(pendingOf(L).restore, undefined, 'nothing was recorded');
    other.prepare('INSERT INTO visits (note) VALUES (?)').run('LAB RESULT ACKED AFTER THE FIRST TRY');
  } finally { other.close(); }
  r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0', 'LAB RESULT ACKED AFTER THE FIRST TRY']);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending: the live database changed after its aside was taken - a NEW aside under a new name, the old one kept', async () => {
  const { L } = await startedSwitch();
  const t = new Date(2026, 11, 21, 7, 40);
  const r1 = await rollbackPending({ L, now: () => t, log: quiet, restoreImpl: async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' }) });
  assert.equal(r1.reason, 'restore_failed');
  const first = pendingOf(L).restore.aside;
  assert.equal(first, 'rolled-back-1.1.0-20261221-0740.db');
  seed(L.dbFile, { notes: ['written after the first aside'] });   // e.g. a second process that was not seen
  const lines = [];
  const r2 = await rollbackPending({ L, now: () => t, log: (m) => lines.push(m), restoreImpl: async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' }) });
  assert.deepEqual([r2.reason, r2.failures, r2.counted], ['restore_failed', 1, false], 'within 10 minutes of the first: not counted');
  const rs = pendingOf(L).restore;
  assert.equal(rs.aside, 'rolled-back-1.1.0-20261221-0740-2.db', 'a new free name');
  assert.deepEqual(asides(L), [first, rs.aside].sort());
  assert.deepEqual(notes(path.join(L.backupsDir, first)), ['morning visit', 'written by 1.1.0'], 'the old aside is kept as it was');
  assert.deepEqual(notes(path.join(L.backupsDir, rs.aside)), ['morning visit', 'written by 1.1.0', 'written after the first aside']);
  const r3 = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r3.restored, path.basename(r3.aside)], [true, rs.aside]);
  assert.deepEqual(asides(L).length, 2);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending: the database changed while it was being copied aside - db_in_use; that copy is kept and the rerun takes a new one', async () => {
  const { L } = await startedSwitch();
  const writesMeanwhile = async (src, dest, o) => {
    const r = await snapshotDb(src, dest, o);
    seed(L.dbFile, { notes: ['committed during the copy'] });
    return r;
  };
  const t = new Date(2026, 11, 21, 7, 40);
  const r1 = await rollbackPending({ L, now: () => t, log: quiet, snapshotImpl: writesMeanwhile });
  assert.deepEqual([r1.rolledBack, r1.reason], [false, 'db_in_use']);
  assert.match(r1.detail, /changed while it was copied/);
  assert.deepEqual(asides(L), ['rolled-back-1.1.0-20261221-0740.db']);
  assert.equal(pendingOf(L).restore.live, undefined, 'that copy is not recorded as the aside');
  const r2 = await rollbackPending({ L, now: () => t, log: quiet });
  assert.deepEqual([r2.restored, path.basename(r2.aside)], [true, 'rolled-back-1.1.0-20261221-0740-2.db']);
  assert.deepEqual(notes(r2.aside), ['morning visit', 'written by 1.1.0', 'committed during the copy']);
  assert.equal(asides(L).length, 2, 'the first copy is never removed');
});

test('rollbackPending: a leftover <aside>-wal (or -journal) without its <aside> is never paired with a new copy: a new name is taken (r3)', async () => {
  for (const ext of ['-wal', '-journal']) {
    const { L } = await startedSwitch();
    const name = 'rolled-back-1.1.0-20261221-0740.db';
    const s = readState(L.stateFile);
    s.pending.restore = { aside: name, at: 'x', failures: 0 };   // an earlier try was cut while copying
    writeState(L.stateFile, s);
    fs.writeFileSync(path.join(L.backupsDir, name + ext), 'left by a cut copy');
    const r = await rollbackPending({ L, now: () => new Date(2026, 11, 21, 7, 40), log: quiet });
    assert.deepEqual([r.restored, path.basename(r.aside)], [true, 'rolled-back-1.1.0-20261221-0740-2.db'], ext);
    assert.equal(fs.readFileSync(path.join(L.backupsDir, name + ext), 'utf8'), 'left by a cut copy', 'never removed');
    assert.equal(fs.existsSync(path.join(L.backupsDir, name)), false);
    assert.equal(quickCheck(r.aside), 'ok');
    assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0']);
  }
});

test('rollbackPending: a snapshot that says NOTADB / CORRUPT / check_failed is live_damaged (byte copies); BUSY is db_in_use, CANTOPEN a counted failure (no copies)', async () => {
  const { L } = await startedSwitch();
  const r1 = await rollbackPending({ L, log: quiet, snapshotImpl: async () => ({ ok: false, reason: 'copy_failed', detail: 'SQLITE_BUSY: database is locked', code: 'SQLITE_BUSY' }) });
  assert.deepEqual([r1.rolledBack, r1.reason], [false, 'db_in_use']);
  assert.deepEqual(asides(L), []);
  assert.equal(pendingOf(L).restore.failures, 0, 'busy is not counted');
  const r1b = await rollbackPending({ L, log: quiet, snapshotImpl: async () => ({ ok: false, reason: 'open_failed', detail: 'SQLITE_LOCKED: database table is locked' }) });
  assert.deepEqual([r1b.reason, asides(L)], ['db_in_use', []], 'the code is also read from the detail');
  const r2 = await rollbackPending({ L, log: quiet, snapshotImpl: async () => ({ ok: false, reason: 'open_failed', detail: 'SQLITE_CANTOPEN: unable to open database file', code: 'SQLITE_CANTOPEN' }) });
  assert.deepEqual([r2.rolledBack, r2.reason, r2.failures], [false, 'restore_failed', 1]);
  assert.deepEqual(asides(L), [], 'no byte copies for CANTOPEN');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
  for (const [reason, code] of [['open_failed', 'SQLITE_NOTADB'], ['copy_failed', 'SQLITE_CORRUPT'], ['check_failed', '']]) {
    const { L: M } = await startedSwitch();
    const was = sha(M.dbFile);
    const r = await rollbackPending({ L: M, log: quiet, snapshotImpl: async () => ({ ok: false, reason, detail: code || 'quick_check: row 3 missing', code }) });
    assert.deepEqual([r.rolledBack, r.reason, sha(r.aside)], [false, 'live_damaged', was], reason);
    assert.deepEqual([pendingOf(M).restore.damaged, readCurrent(M)], [true, '1.1.0']);
    assert.deepEqual(notes(M.dbFile), ['morning visit', 'written by 1.1.0'], 'live untouched');
    assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0'], 'byte copies of it');
    const again = await rollbackPending({ L: M, log: quiet });   // the snapshot works now: the usual restore
    assert.deepEqual([again.restored, asides(M).length], [true, 2]);
    assert.deepEqual(notes(M.dbFile), ['morning visit']);
  }
});

test('rollbackPending: an error reopening the temp copy of a healthy database (CANTOPEN, EPERM, I/O) is a counted restore_failed, never live_damaged (r15a)', async () => {
  const errs = [
    Object.assign(new Error('unable to open database file'), { code: 'SQLITE_CANTOPEN' }),
    Object.assign(new Error('operation not permitted'), { code: 'EPERM' }),
    Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' }),
  ];
  for (const err of errs) {
    const { L } = await startedSwitch();
    const lines = [];
    const snapshotImpl = (src, dest, o) => snapshotDb(src, dest, { ...o, openCopy: () => { throw err; } });
    const r = await rollbackPending({ L, log: (m) => lines.push(m), snapshotImpl });
    assert.deepEqual([r.rolledBack, r.reason, r.failures], [false, 'restore_failed', 1], err.code);
    assert.match(r.detail, new RegExp(err.code));
    assert.equal(pendingOf(L).restore.damaged, undefined);
    assert.deepEqual([asides(L), readCurrent(L)], [[], '1.1.0'], 'no aside, no byte copies');
    assert.doesNotMatch(lines.join('\n'), /WARNING|cannot be read as a database/);
    assert.deepEqual(fs.readdirSync(L.backupsDir).filter((n) => n.includes('.tmp-')), [], 'its temp copy is removed');
    const again = await rollbackPending({ L, now: () => new Date(WHEN.getTime() + 11 * 60000), log: quiet });
    assert.deepEqual([again.rolledBack, again.restored], [true, true], 'the next run restores');
    assert.deepEqual(notes(L.dbFile), ['morning visit']);
  }
  // an older snapshotImpl result: check_failed carrying a non-damage SQLite code is counted too
  const { L: M } = await startedSwitch();
  const rM = await rollbackPending({ L: M, log: quiet, snapshotImpl: async () => ({ ok: false, reason: 'check_failed', detail: 'SQLITE_CANTOPEN: unable to open database file', code: 'SQLITE_CANTOPEN' }) });
  assert.deepEqual([rM.reason, rM.failures, pendingOf(M).restore.damaged], ['restore_failed', 1, undefined]);
  // quick_check of the copy failing, or NOTADB on reopening it, is damage
  for (const openCopy of [
    () => ({ pragma: (q) => (q.startsWith('quick_check') ? 'row 3 missing from index' : 'delete'), close() {} }),
    () => { throw Object.assign(new Error('file is not a database'), { code: 'SQLITE_NOTADB' }); },
  ]) {
    const { L: N } = await startedSwitch();
    const rN = await rollbackPending({ L: N, log: quiet, snapshotImpl: (src, dest, o) => snapshotDb(src, dest, { ...o, openCopy }) });
    assert.deepEqual([rN.reason, pendingOf(N).restore.damaged], ['live_damaged', true]);
  }
});

test('rollbackPending: cut between the restore and the repoint, the rerun makes no second aside and ends the same', async () => {
  const { L } = await startedSwitch();
  const noLink = { ...fs, symlinkSync(target, p, type) { if (String(target).endsWith('1.0.0')) throw eperm(); return fs.symlinkSync(target, p, type); } };
  const r = await rollbackPending({ L, log: quiet, fsImpl: noLink });
  assert.deepEqual([r.rolledBack, r.reason, r.restored], [false, 'repoint_failed', true]);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.ok(pendingOf(L).restore, 'still pending, with the restore recorded');

  assert.deepEqual(markStarted({ L, running: '1.1.0', log: quiet }), { ok: false, reason: 'rollback_in_progress' });
  assert.deepEqual(confirmPending({ L, running: '1.1.0', log: quiet }), { confirmed: false, reason: 'rollback_in_progress' });

  let snapshots = 0;
  const counting = async (...a) => { snapshots += 1; return snapshotDb(...a); };
  const r2 = await rollbackPending({ L, log: quiet, snapshotImpl: counting });
  assert.deepEqual([r2.rolledBack, r2.restored], [true, true]);
  assert.equal(snapshots, 0);
  assert.equal(asides(L).length, 1);
  assert.deepEqual(notes(r2.aside), ['morning visit', 'written by 1.1.0']);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.equal(readCurrent(L), '1.0.0');
  const s = readState(L.stateFile);
  assert.deepEqual([s.pending, s.bad, s.attempts], [null, [], { '1.1.0': 1 }]);
});

test('rollbackPending: if the restore cannot be recorded first, nothing is copied or changed', async () => {
  const { L } = await startedSwitch();
  const noStateWrite = { ...fs, renameSync(a, b) { if (path.resolve(b) === path.resolve(L.stateFile)) throw eperm(); return fs.renameSync(a, b); } };
  let snapshots = 0;
  const r = await rollbackPending({ L, log: quiet, fsImpl: noStateWrite, snapshotImpl: async () => { snapshots += 1; return { ok: true }; } });
  assert.deepEqual([r.rolledBack, r.reason], [false, 'state_write_failed']);
  assert.equal(snapshots, 0);
  assert.equal(pendingOf(L).restore, undefined);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
});

test('rollbackPending: no_space for the aside (too little free, or the copy runs out) changes nothing', async () => {
  const { L } = await startedSwitch();
  const r = await rollbackPending({ L, log: quiet, freeBytes: () => 50 * MB });
  assert.deepEqual([r.rolledBack, r.reason], [false, 'no_space']);
  assert.equal(pendingOf(L).restore, undefined, 'checked before anything is recorded');

  const r2 = await rollbackPending({ L, log: quiet, snapshotImpl: async () => ({ ok: false, reason: 'no_space', detail: 'database or disk is full' }) });
  assert.deepEqual([r2.rolledBack, r2.reason], [false, 'no_space']);
  assert.deepEqual(asides(L), []);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
  assert.deepEqual(readState(L.stateFile).bad, []);

  const r3 = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r3.rolledBack, r3.restored], [true, true]);
});

test('rollbackPending: two at once never corrupt the database; one restores, the other is told to retry', async () => {
  const { L } = await startedSwitch({ before: Array.from({ length: 1500 }, (_, i) => 'v' + i) });
  const slow = (b, l, o) => restoreDb(b, l, { ...o, progress: () => 2 });
  let restores = 0;
  const counting = async (...a) => { restores += 1; return slow(...a); };
  const [a, b] = await Promise.all([
    rollbackPending({ L, log: quiet, restoreImpl: counting }),
    rollbackPending({ L, log: quiet, restoreImpl: counting }),
  ]);
  assert.deepEqual([a.rolledBack, a.restored], [true, true]);
  assert.deepEqual([b.rolledBack, b.reason], [false, 'db_in_use']);
  assert.equal(restores, 1);
  assert.equal(quickCheck(L.dbFile), 'ok');
  assert.equal(notes(L.dbFile).length, 1500);
  assert.equal(asides(L).length, 1);
  assert.deepEqual(await rollbackPending({ L, log: quiet }), { rolledBack: false });
});

test('rollbackPending: the rollback lock - a second rollback is told to retry even while the first has no database open', async () => {
  const { L } = await startedSwitch();
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const held = (src, dest, o) => gate.then(() => snapshotDb(src, dest, o));   // the first waits, the database closed
  const first = rollbackPending({ L, log: quiet, snapshotImpl: held });
  await new Promise((resolve) => setTimeout(resolve, 20));
  let restores = 0;
  const second = await rollbackPending({ L, log: quiet, restoreImpl: async () => { restores += 1; return { ok: true }; } });
  assert.deepEqual([second.rolledBack, second.reason, restores], [false, 'db_in_use', 0]);
  open();
  const r = await first;
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.equal(asides(L).length, 1);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

/** Overwrite a file's bytes in place (same file, as a disk error or another program would). */
function overwriteInPlace(file, bytes) {
  const fd = fs.openSync(file, 'r+');
  try { fs.ftruncateSync(fd, 0); fs.writeSync(fd, bytes, 0, bytes.length, 0); } finally { fs.closeSync(fd); }
}
function journalMode(file) {
  const db = new Database(file, { fileMustExist: true });
  try { return db.pragma('journal_mode', { simple: true }); } finally { db.close(); }
}

test('rollbackPending: a live file that is not a database is never changed - checked byte copies, live_damaged, the switch kept so nothing starts', async () => {
  const { L } = await startedSwitch();
  const garbage = Buffer.alloc(9000, 0x41);
  overwriteInPlace(L.dbFile, garbage);
  fs.writeFileSync(L.dbFile + '-journal', Buffer.alloc(3000, 0));   // a -journal SQLite leaves alone
  const lines = [];
  const t = new Date(2026, 11, 21, 7, 40);
  const r = await rollbackPending({ L, now: () => t, log: (m) => lines.push(m) });
  assert.deepEqual(r, {
    rolledBack: false, reason: 'live_damaged', detail: 'SQLITE_NOTADB', from: '1.0.0', to: '1.1.0',
    aside: path.join(L.backupsDir, 'rolled-back-1.1.0-20261221-0740.db'),
  });
  assert.deepEqual(fs.readFileSync(L.dbFile), garbage, 'the live file is left exactly as it was');
  assert.deepEqual(fs.readFileSync(L.dbFile + '-journal'), Buffer.alloc(3000, 0));
  assert.deepEqual(fs.readFileSync(r.aside), garbage);
  assert.deepEqual(fs.readFileSync(r.aside + '-journal'), Buffer.alloc(3000, 0));
  assert.match(lines.join('\n'), /WARNING easymed\.db cannot be read as a database \(SQLITE_NOTADB\); byte-for-byte copies .* kept \(checked\)/);
  const p = pendingOf(L);
  assert.deepEqual([p.to, p.restore.damaged, p.restore.aside, readCurrent(L)], ['1.1.0', true, path.basename(r.aside), '1.1.0']);
  for (const running of ['1.1.0', '1.0.0']) {
    assert.deepEqual(markStarted({ L, running, log: quiet }), { ok: false, reason: 'rollback_in_progress' }, running);
  }
  // rerun, still damaged: the same answer, no new copies, never a give-up
  for (let i = 1; i <= 4; i += 1) {
    const ri = await rollbackPending({ L, now: () => new Date(t.getTime() + i * 3600e3), log: quiet });
    assert.deepEqual([ri.reason, ri.aside], ['live_damaged', r.aside]);
  }
  assert.equal(asides(L).length, 1);
  assert.deepEqual(readState(L.stateFile).bad, []);
  // a person puts a readable database back: the rollback continues as usual, the copies stay
  fs.rmSync(L.dbFile + '-journal');
  overwriteInPlace(L.dbFile, Buffer.alloc(0));
  seed(L.dbFile, { notes: ['put back by hand'] });
  const r2 = await rollbackPending({ L, now: () => t, log: quiet });
  assert.deepEqual([r2.rolledBack, r2.restored], [true, true]);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.deepEqual(notes(r2.aside), ['put back by hand']);
  assert.deepEqual(fs.readFileSync(r.aside), garbage, 'the byte copies are kept');
  assert.equal(asides(L).length, 2);
});

test('rollbackPending: a damaged page (quick_check fails) is live_damaged too; the copies are taken again only when they no longer match', async () => {
  const { L } = await startedSwitch({ before: Array.from({ length: 400 }, (_, i) => 'row ' + i + ' ' + 'y'.repeat(300)) });
  const raw = fs.readFileSync(L.dbFile);
  raw.fill(0x5a, 4096 * 5, 4096 * 6);   // a page in the middle: the file opens, quick_check fails
  overwriteInPlace(L.dbFile, raw);
  const damaged = sha(L.dbFile);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.reason], [false, 'live_damaged']);
  assert.match(r.detail, /quick_check/);
  assert.deepEqual([sha(r.aside), sha(L.dbFile)], [damaged, damaged]);
  overwriteInPlace(L.dbFile, Buffer.concat([raw, Buffer.alloc(4096, 0x5a)]));   // it changed (still damaged)
  const r2 = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r2.reason, asides(L).length], ['live_damaged', 2]);
  assert.notEqual(r2.aside, r.aside);
  assert.equal(sha(r.aside), damaged, 'the first copies stay');
  assert.equal(sha(r2.aside), sha(L.dbFile));
});

test('rollbackPending: live_damaged when the copies cannot be made says so, keeps the switch, changes nothing', async () => {
  const { L } = await startedSwitch();
  overwriteInPlace(L.dbFile, Buffer.alloc(9000, 0x41));
  const r = await rollbackPending({ L, log: quiet, freeBytes: () => 10 * MB });
  assert.deepEqual([r.rolledBack, r.reason, r.aside], [false, 'live_damaged', undefined]);
  assert.match(r.detail, /no room for copies/);
  assert.equal(pendingOf(L).restore.damaged, true);
  assert.deepEqual(asides(L), []);
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: false, reason: 'rollback_in_progress' });
});

/** An error reading a file, as Windows gives it: EIO (a disk error), EBUSY (a program holds it without sharing), EPERM. */
const readError = (code, file) => Object.assign(new Error(`${code}: cannot read '${file}'`), { code });
/** Runs fn while every whole read of a live file by fingerprint fails with `code`. */
async function unreadable(code, fn) {
  const undo = setFingerprintReadForTests((file) => { throw readError(code, file); });
  try { return await fn(); } finally { undo(); }
}

test('rollbackPending: a damaged live file that fingerprint cannot read (EIO, EBUSY) is still live_damaged - copies not made, not counted, nothing starts', async () => {
  for (const code of ['EIO', 'EBUSY']) {
    const { L } = await startedSwitch();
    const garbage = Buffer.alloc(9000, 0x41);
    overwriteInPlace(L.dbFile, garbage);
    const lines = [];
    const r = await unreadable(code, () => rollbackPending({ L, log: (m) => lines.push(m) }));
    assert.deepEqual([r.rolledBack, r.reason, r.aside], [false, 'live_damaged', undefined], `${code}: ${lines.join('\n')}`);
    assert.match(r.detail, new RegExp(`^SQLITE_NOTADB; copies not made \\(${code}: `), code);
    assert.match(lines.join('\n'), /WARNING easymed\.db cannot be read as a database \(SQLITE_NOTADB\); its byte-for-byte copies could not be made/, code);
    const p = pendingOf(L);
    assert.deepEqual([p.restore.damaged, p.restore.failures, p.restore.live], [true, 0, undefined], `${code}: kept, not counted`);
    assert.deepEqual(asides(L), [], code);
    assert.deepEqual(fs.readFileSync(L.dbFile), garbage, `${code}: the live file is left exactly as it was`);
    for (const running of ['1.1.0', '1.0.0']) {
      assert.deepEqual(markStarted({ L, running, log: quiet }), { ok: false, reason: 'rollback_in_progress' }, `${code} ${running}`);
    }
  }
});

test('rollbackPending: the 3rd counted failure finds live damaged, and fingerprint cannot read it: live_damaged, not an uncounted restore_failed', async () => {
  const { L, sw } = await startedSwitch();
  const s = readState(L.stateFile);
  s.pending.restore = { aside: null, at: WHEN.toISOString(), failures: 2, lastFailureAt: WHEN.toISOString() };
  writeState(L.stateFile, s);
  const garbage = Buffer.alloc(9000, 0x41);
  const copy = path.join(L.backupsDir, path.basename(sw.backup));
  // looking at the copy fails (counted, the 3rd) - and by then a disk error has damaged the live file
  const fsImpl = { ...fs, lstatSync(p, ...a) {
    if (path.resolve(String(p)) === path.resolve(copy)) { overwriteInPlace(L.dbFile, garbage); throw readError('EIO', p); }
    return fs.lstatSync(p, ...a);
  } };
  const lines = [];
  const r = await unreadable('EIO', () => rollbackPending({ L, fsImpl, now: () => new Date(WHEN.getTime() + 3600e3), log: (m) => lines.push(m) }));
  assert.deepEqual([r.rolledBack, r.reason, r.aside], [false, 'live_damaged', undefined], lines.join('\n'));
  assert.match(r.detail, /^SQLITE_NOTADB; copies not made \(EIO: /);
  const p = pendingOf(L);
  assert.deepEqual([p.restore.damaged, p.restore.failures], [true, 3]);
  assert.deepEqual(fs.readFileSync(L.dbFile), garbage);
  assert.equal(readCurrent(L), '1.1.0', 'nothing repointed');
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: false, reason: 'rollback_in_progress' });
});

test('rollbackPending: busy or CANTOPEN is never live_damaged', async () => {
  const { L: M } = await startedSwitch();
  const other = new Database(M.dbFile);
  other.prepare('SELECT 1').get();
  try {
    const rM = await rollbackPending({ L: M, log: quiet });
    assert.deepEqual([rM.reason, asides(M)], ['db_in_use', []]);
  } finally { other.close(); }
  assert.deepEqual(notes(M.dbFile), ['morning visit', 'written by 1.1.0']);

  // cannot open (a folder where the file should be): counted, nothing copied
  const { L: N } = await startedSwitch();
  const real = N.dbFile;
  const dirL = { ...N, dbFile: path.join(N.dataDir, 'not-a-file.db') };
  fs.mkdirSync(dirL.dbFile);
  const rN = await rollbackPending({ L: dirL, log: quiet });
  assert.deepEqual([rN.rolledBack, rN.reason, rN.failures], [false, 'restore_failed', 1]);
  assert.deepEqual(asides(N), []);
  assert.equal(fs.statSync(dirL.dbFile).isDirectory(), true);
  assert.deepEqual(notes(real), ['morning visit', 'written by 1.1.0']);
});

test('rollbackPending: a 0-byte live file, or one that is empty after SQLite rolls back its hot -journal, is restored straight into (r13)', async () => {
  const { L } = await startedSwitch();
  overwriteInPlace(L.dbFile, Buffer.alloc(0));
  fs.rmSync(L.dbFile + '-wal', { force: true });
  const ino = fs.statSync(L.dbFile).ino;
  const lines = [];
  const r = await rollbackPending({ L, log: (m) => lines.push(m) });
  assert.deepEqual([r.rolledBack, r.restored, r.aside, r.attempts], [true, true, undefined, 1], lines.join('\n'));
  assert.match(lines.join('\n'), /easymed\.db is empty; nothing to keep aside/);
  assert.deepEqual(asides(L), []);
  assert.equal(fs.statSync(L.dbFile).ino, ino);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.equal(journalMode(L.dbFile), 'wal');

  // a hot -journal over an empty database (a restore into a new file, cut): SQLite's own
  // recovery leaves 0 pages, so it is empty too (its -journal is kept as orphans first)
  const { L: M } = await startedSwitch();
  fs.rmSync(M.dbFile);
  const half = path.join(tmpDir(), 'half.db');
  const h = new Database(half);
  h.pragma('cache_size = 1');   // spill pages into the file inside the transaction
  h.exec('BEGIN; CREATE TABLE x (y)');
  const ins = h.prepare('INSERT INTO x VALUES (?)');
  for (let i = 0; i < 200; i += 1) ins.run('z'.repeat(500));
  fs.copyFileSync(half, M.dbFile);
  fs.copyFileSync(half + '-journal', M.dbFile + '-journal');
  h.exec('ROLLBACK'); h.close();
  assert.ok(fs.statSync(M.dbFile).size > 0 && fs.statSync(M.dbFile + '-journal').size > 0);
  const r2 = await rollbackPending({ L: M, log: quiet });
  assert.deepEqual([r2.rolledBack, r2.restored], [true, true]);
  assert.deepEqual(notes(M.dbFile), ['morning visit']);
});

test('rollbackPending: a -wal or -journal without its main file is copied aside (checked) before the restore, under names SQLite never pairs (r12b, r16)', async () => {
  for (const kind of ['missing, -wal', 'empty, -wal', 'missing, -journal']) {
    const { L } = await startedSwitch();
    const keep = new Database(L.dbFile);
    keep.pragma('wal_autocheckpoint = 0');
    keep.prepare('INSERT INTO visits (note) VALUES (?)').run('ONLY IN THE WAL');
    const wal = fs.readFileSync(L.dbFile + '-wal');
    keep.close();
    if (kind.startsWith('missing')) fs.rmSync(L.dbFile); else overwriteInPlace(L.dbFile, Buffer.alloc(0));
    const side = kind.endsWith('-wal') ? '-wal' : '-journal';
    const bytes = side === '-wal' ? wal : Buffer.alloc(3000, 0x43);
    fs.rmSync(L.dbFile + '-wal', { force: true });
    fs.writeFileSync(L.dbFile + side, bytes);
    const t0 = new Date(2026, 11, 21, 7, 40);
    const r = await rollbackPending({ L, now: () => t0, log: quiet });
    assert.deepEqual([r.rolledBack, r.restored, r.aside], [true, true, undefined], kind);
    const name = `rolled-back-1.1.0-20261221-0740.${side.slice(1)}-orphan`;
    assert.deepEqual(r.orphans, [path.join(L.backupsDir, name)], kind);
    assert.deepEqual(fs.readFileSync(r.orphans[0]), bytes, 'the side file byte for byte');
    assert.deepEqual([asides(L), orphanFiles(L)], [[], [name]], 'no main file beside it');
    assert.deepEqual(readState(L.stateFile).last.orphans, [name]);
    assert.deepEqual(notes(L.dbFile), ['morning visit']);
    assert.equal(fs.existsSync(L.dbFile + side), false, 'the orphan side file never got into the restored database');

    // r16: opening every rolled-back-* file (and a new database under the stem) leaves the copy as it is
    const was = sha(r.orphans[0]);
    const stem = r.orphans[0].slice(0, -('.' + side.slice(1) + '-orphan').length);
    const names = fs.readdirSync(L.backupsDir).filter((n) => n.startsWith('rolled-back-')).map((n) => path.join(L.backupsDir, n));
    for (const file of [...names, stem, stem + '.db', stem + '.orphan']) {
      for (const readonly of [true, false]) {
        let db = null;
        try {
          db = new Database(file, { readonly });
          db.prepare('SELECT name FROM sqlite_master').all();
        } catch { /* not a database, or not there */ } finally { if (db) db.close(); }
      }
    }
    assert.equal(sha(r.orphans[0]), was, kind + ': still byte for byte after every open');
  }
});

test('rollbackPending: side files copied once stay the only copy while they match; a damaged live database wins over a bad copy', async () => {
  const { L } = await startedSwitch();
  fs.rmSync(L.dbFile);
  fs.writeFileSync(L.dbFile + '-journal', Buffer.alloc(3000, 0x43));
  const broken = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
  const r1 = await rollbackPending({ L, log: quiet, restoreImpl: broken });
  assert.equal(r1.reason, 'restore_failed');
  const names = pendingOf(L).restore.orphans;
  assert.deepEqual([names.length, orphanFiles(L)], [1, names]);
  await rollbackPending({ L, log: quiet, restoreImpl: broken });
  assert.deepEqual([pendingOf(L).restore.orphans, orphanFiles(L)], [names, names], 'not copied again');
  fs.appendFileSync(L.dbFile + '-journal', 'x');
  await rollbackPending({ L, log: quiet, restoreImpl: broken });
  assert.equal(orphanFiles(L).length, 2, 'changed: copied again under a new name');
  assert.ok(orphanFiles(L).includes(names[0]), 'the older copy is kept');
  fs.rmSync(path.join(L.backupsDir, pendingOf(L).restore.orphans[0]));
  await rollbackPending({ L, log: quiet, restoreImpl: broken });
  const again = path.join(L.backupsDir, pendingOf(L).restore.orphans[0]);
  assert.deepEqual([orphanFiles(L).length, sha(again)], [2, sha(L.dbFile + '-journal')], 'a recorded copy that is gone: copied again');
  // the recorded copy and the side file both gone: the result names no copy that is not there
  fs.rmSync(again);
  fs.rmSync(L.dbFile + '-journal');
  const done = await rollbackPending({ L, log: quiet });
  assert.deepEqual([done.restored, done.orphans, readState(L.stateFile).last.orphans], [true, undefined, undefined]);

  const { L: M, sw } = await startedSwitch();
  overwriteInPlace(M.dbFile, Buffer.alloc(9000, 0x41));
  fs.writeFileSync(sw.backup, Buffer.alloc(8192, 0x41));
  const rM = await rollbackPending({ L: M, log: quiet });
  assert.deepEqual([rM.rolledBack, rM.reason], [false, 'live_damaged'], 'never started on the damaged file');
  assert.equal(readCurrent(M), '1.1.0');
});

test('rollbackPending (never started): no restore, not marked bad, the try is counted; the third time it is bad', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['at 07:30'] });
  for (let i = 1; i <= MAX_START_ATTEMPTS; i += 1) {
    await switchTo({ L, to: '1.1.0', now: () => WHEN, log: quiet });
    seed(L.dbFile, { notes: [`work by 1.0.0, day ${i}`] });   // never reached markStarted: whatever is there stays
    const r = await rollbackPending({ L, log: quiet });
    const s = readState(L.stateFile);
    assert.equal(readCurrent(L), '1.0.0');
    assert.equal(s.pending, null);
    if (i < MAX_START_ATTEMPTS) {
      assert.deepEqual(r, { rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_started', attempts: i });
      assert.deepEqual([s.bad, s.attempts, s.last.reason], [[], { '1.1.0': i }, 'did not start']);
    } else {
      assert.deepEqual(r, { rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_started', attempts: 3, markedBad: true });
      assert.deepEqual([s.bad, s.attempts, s.last.reason], [['1.1.0'], {}, 'could not start (3 tries)']);
    }
  }
  assert.deepEqual(notes(L.dbFile), ['at 07:30', 'work by 1.0.0, day 1', 'work by 1.0.0, day 2', 'work by 1.0.0, day 3']);
  assert.deepEqual(asides(L), []);
  await assert.rejects(switchTo({ L, to: '1.1.0', log: quiet }), /bad/);
});

test('rollbackPending: killed inside pointCurrent (current missing, never started) - repoint only, never a restore (P7a)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['at 07:30'] });
  await switchTo({ L, to: '1.1.0', log: quiet });
  fs.rmdirSync(L.current);   // the kill came between removing the old link and making the new one
  seed(L.dbFile, { notes: ['kept'] });
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored, r.reason], [true, false, 'never_started']);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['at 07:30', 'kept']);
  assert.deepEqual(readState(L.stateFile).bad, []);
});

test('rollbackPending: current already back on the old version and never started - not marked bad (P7b)', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  seed(path.join(L.backupsDir, 'before-1.1.0-20261221-0731.db'), { notes: ['old'] });
  seed(L.dbFile, { notes: ['old', 'saved by 1.0.0 after the copy'] });
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: 'before-1.1.0-20261221-0731.db', at: 'x' } });
  return rollbackPending({ L, log: quiet }).then((r) => {
    assert.deepEqual([r.rolledBack, r.restored, r.reason], [true, false, 'never_started']);
    assert.deepEqual(notes(L.dbFile), ['old', 'saved by 1.0.0 after the copy']);
    assert.deepEqual(readState(L.stateFile).bad, []);
  });
});

test('rollbackPending does nothing without a pending switch, and nothing when the state cannot be read', async () => {
  assert.deepEqual(await rollbackPending({ L: makeInstall(), log: quiet }), { rolledBack: false });
  const { L } = await startedSwitch();
  fs.rmSync(L.stateFile);
  fs.mkdirSync(L.stateFile);   // EISDIR on read
  assert.deepEqual(await rollbackPending({ L, log: quiet }), { rolledBack: false, reason: 'state_unreadable' });
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
});

test('rollbackPending: if the old version folder is gone nothing is changed', async () => {
  const { L } = await startedSwitch();
  fs.rmSync(path.join(L.versionsDir, '1.0.0'), { recursive: true });
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.reason], [false, 'from_missing']);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0']);
  assert.equal(pendingOf(L).to, '1.1.0');
});

test('rollbackPending: a copy that cannot be looked at (lstat EPERM) changes nothing, and the next call restores it', async () => {
  const { L, sw } = await startedSwitch();
  const denied = { ...fs, lstatSync(p, o) { if (path.resolve(String(p)) === path.resolve(sw.backup)) throw eperm(); return fs.lstatSync(p, o); } };
  const lines = [];
  const r = await rollbackPending({ L, log: (m) => lines.push(m), fsImpl: denied });
  assert.deepEqual([r.rolledBack, r.reason, r.failures], [false, 'restore_failed', 1]);
  assert.doesNotMatch(lines.join('\n'), /missing/);
  assert.equal(readCurrent(L), '1.1.0');
  assert.deepEqual(readState(L.stateFile).bad, []);
  assert.deepEqual([pendingOf(L).restore.failures, asides(L)], [1, []], 'counted; nothing copied');
  const r2 = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r2.rolledBack, r2.restored], [true, true]);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending restores only a copy in data\\backups: a legacy absolute path there is accepted, one elsewhere never', async () => {
  const { L, sw } = await startedSwitch();
  const s = readState(L.stateFile);
  s.pending.backup = sw.backup;   // the round-4 format
  writeState(L.stateFile, s);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);

  const { L: M } = await startedSwitch();
  const elsewhere = path.join(tmpDir(), 'before-1.1.0-20261221-0731.db');
  seed(elsewhere, { notes: ['NOT A BACKUP OF THIS CLINIC'] });
  for (const ref of [elsewhere, '..\\before-1.1.0-20261221-0731.db', 'manual.db']) {
    const t = readState(M.stateFile);
    t.pending.backup = ref;
    writeState(M.stateFile, t);
    const rM = await rollbackPending({ L: M, log: quiet });
    assert.deepEqual([rM.rolledBack, rM.restored, rM.reason], [true, false, 'no_copy'], ref);
    assert.deepEqual(notes(M.dbFile), ['morning visit', 'written by 1.1.0']);
    assert.deepEqual(readState(M.stateFile).bad, ['1.1.0'], 'it started and failed');
    // put the switch back for the next case
    const u = readState(M.stateFile);
    u.bad = [];
    u.pending = { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' };
    writeState(M.stateFile, u);
    fs.rmdirSync(M.current);
    fs.symlinkSync(path.join(M.versionsDir, '1.1.0'), M.current, 'junction');
  }
});

test('rollbackPending: a damaged database copy is bad_backup - back on the old version with the live database kept, nothing copied (r7)', async () => {
  const { L, sw } = await startedSwitch();
  const raw = fs.readFileSync(sw.backup);
  raw.fill(0x5a, 4096 * 1, 4096 * 2);   // page 2 of the copy
  fs.writeFileSync(sw.backup, raw);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored, r.reason, r.from, r.to], [true, false, 'bad_backup', '1.0.0', '1.1.0']);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0'], 'the live database is kept as it is');
  assert.deepEqual(asides(L), []);
  const s = readState(L.stateFile);
  assert.deepEqual([s.pending, s.bad], [null, ['1.1.0']]);
  assert.match(s.last.reason, /damaged/);
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: true, nothing: true }, 'the old version can start');

  // not a database at all
  const { L: M, sw: swM } = await startedSwitch();
  fs.writeFileSync(swM.backup, Buffer.alloc(8192, 0x41));
  const rM = await rollbackPending({ L: M, log: quiet });
  assert.deepEqual([rM.rolledBack, rM.reason], [true, 'bad_backup']);
  assert.deepEqual(notes(M.dbFile), ['morning visit', 'written by 1.1.0']);
});

test(`rollbackPending: after ${MAX_RESTORE_FAILURES} counted failures it gives up - back on the old version, live database kept, the new one bad; db_in_use is never counted`, async () => {
  assert.equal(MAX_RESTORE_FAILURES, 3);
  assert.equal(RESTORE_FAILURE_GAP_MS, 10 * 60 * 1000);
  const { L } = await startedSwitch();
  const broken = async () => ({ ok: false, reason: 'check_failed', detail: '3 pages, the backup has 4' });
  const busy = async () => ({ ok: false, reason: 'busy', detail: 'locked' });
  const at = (min) => () => new Date(WHEN.getTime() + min * 60000);
  assert.deepEqual((await rollbackPending({ L, now: at(10), log: quiet, restoreImpl: broken })).failures, 1);
  for (let i = 0; i < 4; i += 1) assert.equal((await rollbackPending({ L, now: at(30), log: quiet, restoreImpl: busy })).reason, 'db_in_use');
  assert.deepEqual((await rollbackPending({ L, now: at(25), log: quiet, restoreImpl: broken })).failures, 2);
  assert.equal(readCurrent(L), '1.1.0');
  const lines = [];
  const r = await rollbackPending({ L, now: at(40), log: (m) => lines.push(m), restoreImpl: broken });
  assert.deepEqual(r, {
    rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'restore_gave_up',
    aside: path.join(L.backupsDir, asides(L)[0]),
  });
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0'], 'kept as it is');
  const s = readState(L.stateFile);
  assert.deepEqual([s.pending, s.bad, s.last.reason], [null, ['1.1.0'], 'the database could not be restored (3 tries)']);
  assert.deepEqual(asides(L).length, 1);
  assert.match(lines.join('\n'), /try 3 of 3/);
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: true, nothing: true });

  // a give-up whose repoint failed is finished by the next run without trying again
  const { L: M } = await startedSwitch();
  const t = readState(M.stateFile);
  t.pending.restore = { aside: null, at: 'x', failures: 3 };
  writeState(M.stateFile, t);
  let restores = 0;
  const rM = await rollbackPending({ L: M, log: quiet, restoreImpl: async () => { restores += 1; return { ok: true }; } });
  assert.deepEqual([rM.rolledBack, rM.reason, restores], [true, 'restore_gave_up', 0]);
});

test('rollbackPending: failures less than 10 minutes after the last counted one are returned but not counted', async () => {
  const { L } = await startedSwitch();
  const broken = async () => ({ ok: false, reason: 'restore_failed', detail: 'EBUSY (antivirus)' });
  const at = (min) => () => new Date(WHEN.getTime() + min * 60000);
  const r1 = await rollbackPending({ L, now: at(0), log: quiet, restoreImpl: broken });
  assert.deepEqual([r1.reason, r1.failures, r1.counted], ['restore_failed', 1, undefined]);
  const lastFailureAt = pendingOf(L).restore.lastFailureAt;
  assert.equal(lastFailureAt, at(0)().toISOString());
  for (const min of [1, 5, 9.9]) {
    const r = await rollbackPending({ L, now: at(min), log: quiet, restoreImpl: broken });
    assert.deepEqual([r.reason, r.failures, r.counted], ['restore_failed', 1, false], String(min));
  }
  assert.equal(pendingOf(L).restore.lastFailureAt, lastFailureAt);
  assert.equal((await rollbackPending({ L, now: at(10), log: quiet, restoreImpl: broken })).failures, 2);
  assert.equal((await rollbackPending({ L, now: at(15), log: quiet, restoreImpl: broken })).counted, false);
  assert.equal(readCurrent(L), '1.1.0', 'five quick failures did not give up');
  assert.equal((await rollbackPending({ L, now: at(21), log: quiet, restoreImpl: broken })).reason, 'restore_gave_up');
});

test('rollbackPending: the third counted failure looks at live again - busy is db_in_use, damaged is live_damaged, never a give-up', async () => {
  const at = (min) => () => new Date(WHEN.getTime() + min * 60000);
  const broken = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
  for (const kind of ['busy', 'damaged']) {
    const { L } = await startedSwitch();
    await rollbackPending({ L, now: at(0), log: quiet, restoreImpl: broken });
    await rollbackPending({ L, now: at(11), log: quiet, restoreImpl: broken });
    let holder = null;
    const third = async () => {
      if (kind === 'busy') { holder = new Database(L.dbFile); holder.exec('BEGIN EXCLUSIVE'); }
      else overwriteInPlace(L.dbFile, Buffer.alloc(9000, 0x41));
      return { ok: false, reason: 'restore_failed', detail: 'I/O error' };
    };
    let r;
    try { r = await rollbackPending({ L, now: at(22), log: quiet, restoreImpl: third }); } finally {
      if (holder) { holder.exec('ROLLBACK'); holder.close(); }
    }
    assert.deepEqual([r.rolledBack, r.reason], [false, kind === 'busy' ? 'db_in_use' : 'live_damaged'], kind);
    assert.deepEqual([readCurrent(L), readState(L.stateFile).bad, pendingOf(L).restore.failures], ['1.1.0', [], 3], kind);
    if (kind === 'damaged') {
      assert.equal(pendingOf(L).restore.damaged, true);
      assert.equal(sha(r.aside), sha(L.dbFile), 'byte copies of the damaged file');
    } else {
      const again = await rollbackPending({ L, now: at(23), log: quiet, restoreImpl: broken });
      assert.equal(again.reason, 'restore_gave_up', 'readable once the other connection let go');
    }
  }
});

test('rollbackPending never gives up on a missing or empty live database: the restore is tried again', async () => {
  for (const kind of ['missing', 'empty']) {
    const { L } = await startedSwitch();
    if (kind === 'missing') fs.rmSync(L.dbFile); else overwriteInPlace(L.dbFile, Buffer.alloc(0));
    const broken = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
    const at = (min) => () => new Date(WHEN.getTime() + min * 60000);
    let r;
    for (let i = 0; i < 5; i += 1) r = await rollbackPending({ L, now: at(i * 11), log: quiet, restoreImpl: broken });
    assert.deepEqual([r.rolledBack, r.reason, r.failures], [false, 'restore_failed', 5], kind);
    assert.equal(readCurrent(L), '1.1.0');
    const ok = await rollbackPending({ L, now: at(60), log: quiet });
    assert.deepEqual([ok.rolledBack, ok.restored], [true, true], kind);
    assert.deepEqual(notes(L.dbFile), ['morning visit']);
  }
});

test('rollbackPending: free space must be (db + -wal) x 2 + 100 MB; a kept aside needs no room again', async () => {
  const { L } = await startedSwitch();
  const dbBytes = fs.statSync(L.dbFile).size + (fs.existsSync(L.dbFile + '-wal') ? fs.statSync(L.dbFile + '-wal').size : 0);
  const need = 2 * dbBytes + 100 * MB;
  const r1 = await rollbackPending({ L, log: quiet, freeBytes: () => need - 1 });
  assert.deepEqual([r1.rolledBack, r1.reason], [false, 'no_space']);
  assert.equal(pendingOf(L).restore, undefined, 'checked before anything is recorded');
  const r2 = await rollbackPending({ L, log: quiet, freeBytes: () => need, restoreImpl: async () => ({ ok: false, reason: 'restore_failed', detail: 'x' }) });
  assert.deepEqual([r2.reason, asides(L).length], ['restore_failed', 1], 'exactly enough');
  const r3 = await rollbackPending({ L, log: quiet, freeBytes: () => dbBytes + 100 * MB });
  assert.deepEqual([r3.rolledBack, r3.restored, asides(L).length], [true, true, 1], 'the aside already exists: only the restore needs room');
});

test('rollbackPending: restored, then current could not be moved - the rerun only repoints (no second aside, no second restore)', async () => {
  const { L } = await startedSwitch();
  const noLink = { ...fs, symlinkSync(target, p, type) { if (String(target).endsWith('1.0.0')) throw eperm(); return fs.symlinkSync(target, p, type); } };
  assert.equal((await rollbackPending({ L, log: quiet, fsImpl: noLink })).reason, 'repoint_failed');
  assert.ok(pendingOf(L).restore.restored, 'the restore is noted');
  let restores = 0;
  const r = await rollbackPending({ L, log: quiet, restoreImpl: async (...a) => { restores += 1; return restoreDb(...a); } });
  assert.deepEqual([r.rolledBack, r.restored, restores, asides(L).length], [true, true, 0, 1]);
  // but if the database changed meanwhile, it is set aside and restored again
  const { L: M } = await startedSwitch();
  assert.equal((await rollbackPending({ L: M, log: quiet, fsImpl: noLink })).reason, 'repoint_failed');
  seed(M.dbFile, { notes: ['written after the restore'] });
  const rM = await rollbackPending({ L: M, log: quiet, restoreImpl: async (...a) => { restores += 1; return restoreDb(...a); } });
  assert.deepEqual([rM.restored, restores, asides(M).length], [true, 1, 2]);
  assert.deepEqual(notes(rM.aside), ['morning visit', 'written after the restore']);
  assert.deepEqual(notes(M.dbFile), ['morning visit']);
});

test('rollbackPending: restored, current not moved, then a write in the same clock tick as the restore (sizes, mtimes, first 4096 bytes kept) - set aside and restored again', async () => {
  const { L } = await startedSwitch();
  const noLink = { ...fs, symlinkSync(target, p, type) { if (String(target).endsWith('1.0.0')) throw eperm(); return fs.symlinkSync(target, p, type); } };
  const restoreThenTick = async (...a) => { const r = await restoreDb(...a); sameTick(L.dbFile); return r; };
  assert.equal((await rollbackPending({ L, log: quiet, fsImpl: noLink, restoreImpl: restoreThenTick })).reason, 'repoint_failed');
  const restored = pendingOf(L).restore.restored;
  seed(L.dbFile, { notes: ['written after the restore'] });
  sameTick(L.dbFile);
  assert.equal(outside(fingerprint(L.dbFile)), outside(restored), 'only the content differs');
  let restores = 0;
  const r = await rollbackPending({ L, log: quiet, restoreImpl: async (...a) => { restores += 1; return restoreDb(...a); } });
  assert.deepEqual([r.rolledBack, r.restored, restores, asides(L).length], [true, true, 1, 2]);
  assert.deepEqual(notes(r.aside), ['morning visit', 'written after the restore']);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending: restored by an earlier try, then a program holds easymed.db unshared (EBUSY, EPERM on reading it): db_in_use, not counted, nothing changed', async () => {
  for (const code of ['EBUSY', 'EPERM']) {
    const { L } = await startedSwitch();
    const noLink = { ...fs, symlinkSync(target, p, type) { if (String(target).endsWith('1.0.0')) throw eperm(); return fs.symlinkSync(target, p, type); } };
    assert.equal((await rollbackPending({ L, log: quiet, fsImpl: noLink })).reason, 'repoint_failed', code);
    const before = pendingOf(L).restore;
    const lines = [];
    const r = await unreadable(code, () => rollbackPending({ L, log: (m) => lines.push(m) }));
    assert.deepEqual([r.rolledBack, r.reason], [false, 'db_in_use'], `${code}: ${lines.join('\n')}`);
    assert.match(r.detail, new RegExp(`^easymed\\.db cannot be read now \\(${code}: `), code);
    assert.deepEqual(pendingOf(L).restore, before, `${code}: not counted, nothing recorded`);
    assert.deepEqual([readCurrent(L), asides(L).length, notes(L.dbFile)], ['1.1.0', 1, ['morning visit']], code);
    const done = await rollbackPending({ L, log: quiet });   // once it can be read: only the repoint is left
    assert.deepEqual([done.rolledBack, done.restored, readCurrent(L), asides(L).length], [true, true, '1.0.0', 1], code);
  }
});

test('rollbackPending: a row written between two tries in the same clock tick as the first look (sizes, mtimes, first 4096 bytes kept) is never lost - a new aside, the first one kept', async () => {
  const { L } = await startedSwitch();
  sameTick(L.dbFile);
  const failing = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
  assert.equal((await rollbackPending({ L, log: quiet, restoreImpl: failing })).reason, 'restore_failed');
  const first = pendingOf(L).restore;
  assert.deepEqual(notes(path.join(L.backupsDir, first.aside)), ['morning visit', 'written by 1.1.0']);
  seed(L.dbFile, { notes: ['entered between the tries'] });
  sameTick(L.dbFile);
  assert.equal(outside(fingerprint(L.dbFile)), outside(first.live), 'only the content differs');
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.notEqual(path.basename(r.aside), first.aside, 'not the aside taken before the row was written');
  assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0', 'entered between the tries']);
  assert.deepEqual(notes(path.join(L.backupsDir, first.aside)), ['morning visit', 'written by 1.1.0'], 'the first aside is kept as it was');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('rollbackPending: restored, current not moved, then written to - the try again keeps a second aside, and every aside is named, the first first (it holds what the failed version wrote); also from an older updater\'s record', async () => {
  for (const older of [false, true]) {
    const tag = older ? 'recorded by an older updater (aside only)' : 'recorded by this one';
    const { L } = await startedSwitch();
    const noLink = { ...fs, symlinkSync(target, p, type) { if (String(target).endsWith('1.0.0')) throw eperm(); return fs.symlinkSync(target, p, type); } };
    assert.equal((await rollbackPending({ L, log: quiet, fsImpl: noLink })).reason, 'repoint_failed', tag);
    const [first] = asides(L);
    assert.deepEqual(pendingOf(L).restore.asides, [first], tag);
    if (older) {
      const s = readState(L.stateFile);
      delete s.pending.restore.asides;
      writeState(L.stateFile, s);
    }
    seed(L.dbFile, { notes: ['written after the restore'] });
    const lines = [];
    const r = await rollbackPending({ L, log: (m) => lines.push(m) });
    assert.deepEqual([r.rolledBack, r.restored, asides(L).length], [true, true, 2], tag);
    const second = path.basename(r.aside);
    assert.notEqual(second, first, tag);
    assert.deepEqual(r.asides, [first, second].map((n) => path.join(L.backupsDir, n)), `${tag}: every aside, the first first`);
    assert.deepEqual(notes(r.asides[0]), ['morning visit', 'written by 1.1.0'], `${tag}: the first holds what 1.1.0 wrote`);
    assert.deepEqual(notes(r.asides[1]), ['morning visit', 'written after the restore'], `${tag}: the second, the copy put back and what came after it`);
    const last = readState(L.stateFile).last;
    assert.deepEqual([last.aside, last.asides], [second, [first, second]], tag);
    assert.ok(lines.some((l) => l.includes(`(the one 1.1.0 left is kept as ${first}; copies from later tries: ${second})`)), `${tag}: ${lines.join('\n')}`);
    assert.deepEqual(notes(L.dbFile), ['morning visit'], tag);
  }
});

test('rollbackPending: gave up after a try again could not finish its new aside - the first aside is still named (in the result and state.last)', async () => {
  const { L } = await startedSwitch();
  const at = (min) => () => new Date(WHEN.getTime() + min * 60000);
  const failing = async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' });
  const noCopy = async () => ({ ok: false, reason: 'copy_failed', detail: 'disk I/O error', code: 'SQLITE_IOERR' });
  assert.equal((await rollbackPending({ L, log: quiet, now: at(10), restoreImpl: failing })).failures, 1);
  const [first] = asides(L);
  seed(L.dbFile, { notes: ['entered between the tries'] });   // changed: the next try takes a new aside
  assert.equal((await rollbackPending({ L, log: quiet, now: at(30), snapshotImpl: noCopy })).failures, 2);
  assert.notEqual(pendingOf(L).restore.aside, first, 'a new name, the copy not made');
  const r = await rollbackPending({ L, log: quiet, now: at(50), snapshotImpl: noCopy });
  assert.deepEqual([r.rolledBack, r.restored, r.reason, r.aside], [true, false, 'restore_gave_up', undefined]);
  assert.deepEqual(r.asides, [path.join(L.backupsDir, first)]);
  assert.deepEqual(asides(L), [first]);
  assert.deepEqual(notes(r.asides[0]), ['morning visit', 'written by 1.1.0']);
  const last = readState(L.stateFile).last;
  assert.deepEqual([last.aside, last.asides], [undefined, [first]]);
  assert.deepEqual(notes(L.dbFile), ['morning visit', 'written by 1.1.0', 'entered between the tries'], 'kept as it is');
});

// ---------------------------------------------------------------- markStarted / confirmPending

test('markStarted records startedAt only for the version being switched to, while current is it', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0'] });
  seed(L.dbFile, { notes: ['x'] });
  assert.deepEqual(markStarted({ L, log: quiet }), { ok: false, reason: 'no_running' });
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: true, nothing: true });
  await switchTo({ L, to: '1.1.0', log: quiet });
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: true, nothing: true });
  assert.deepEqual(markStarted({ L, running: '1.2.0', log: quiet }), { ok: true, nothing: true });
  assert.equal(pendingOf(L).startedAt, undefined);

  const t1 = new Date(2026, 11, 21, 7, 32);
  assert.deepEqual(markStarted({ L, running: '1.1.0', now: () => t1, log: quiet }), { ok: true });
  assert.equal(pendingOf(L).startedAt, t1.toISOString());
  assert.deepEqual(markStarted({ L, running: '1.1.0', now: () => new Date(), log: quiet }), { ok: true });
  assert.equal(pendingOf(L).startedAt, t1.toISOString(), 'the first start is kept');

  const M = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(M.dbFile, { notes: ['x'] });
  await switchTo({ L: M, to: '1.1.0', log: quiet });
  fs.rmdirSync(M.current);
  fs.symlinkSync(path.join(M.versionsDir, '1.0.0'), M.current, 'junction');
  assert.deepEqual(markStarted({ L: M, running: '1.1.0', log: quiet }), { ok: false, reason: 'not_current' });
  fs.rmdirSync(M.current);
  assert.deepEqual(markStarted({ L: M, running: '1.1.0', log: quiet }), { ok: false, reason: 'not_current' });
  fs.symlinkSync(path.join(M.versionsDir, '1.1.0'), M.current, 'junction');
  const noWrite = { ...fs, renameSync(a, b) { if (path.resolve(b) === path.resolve(M.stateFile)) throw eperm(); return fs.renameSync(a, b); } };
  assert.deepEqual(markStarted({ L: M, running: '1.1.0', log: quiet, fsImpl: noWrite }), { ok: false, reason: 'state_write_failed' });
  fs.rmSync(M.stateFile);
  fs.mkdirSync(M.stateFile);
  assert.deepEqual(markStarted({ L: M, running: '1.1.0', log: quiet }), { ok: false, reason: 'state_unreadable' });
});

test('confirmPending confirms only running === to with current === to, and clears the start count', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['x'] });
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, nothing: true });
  const s0 = readState(L.stateFile);
  s0.attempts = { '1.1.0': 2 };
  writeState(L.stateFile, s0);
  await switchTo({ L, to: '1.1.0', log: quiet });
  assert.deepEqual(confirmPending({ L, log: quiet }), { confirmed: false, reason: 'no_running' });
  assert.deepEqual(confirmPending({ L, running: '1.2.0', log: quiet }), { confirmed: false, reason: 'not_running_to' });
  assert.ok(markStarted({ L, running: '1.1.0', log: quiet }).ok);
  assert.deepEqual(confirmPending({ L, running: '1.1.0', log: quiet }), { confirmed: true, from: '1.0.0', to: '1.1.0' });
  const s = readState(L.stateFile);
  assert.deepEqual([s.pending, s.last.ok, s.attempts], [null, true, {}]);
});

test('confirmPending with running = from while current = to never confirms (P6a); the switch stays restorable', async () => {
  const { L } = await startedSwitch();
  const before = pendingOf(L);
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'not_current' });
  assert.deepEqual(pendingOf(L), before);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
});

test('confirmPending: a link that vanished is not_linked, never a confirmation; nothing was served, so the rollback restores', async () => {
  const { L } = await startedSwitch();
  fs.rmdirSync(L.current);
  assert.deepEqual(confirmPending({ L, running: '1.1.0', log: quiet }), { confirmed: false, reason: 'not_linked' });
  assert.ok(pendingOf(L).startedAt);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('confirmPending: a confirmation that cannot be written is a retry reason; the server must not serve, so a later rollback may restore (P6b)', async () => {
  const { L } = await startedSwitch();
  const noWrite = { ...fs, renameSync(a, b) { if (path.resolve(b) === path.resolve(L.stateFile)) throw eperm(); return fs.renameSync(a, b); } };
  assert.deepEqual(confirmPending({ L, running: '1.1.0', log: quiet, fsImpl: noWrite }), { confirmed: false, reason: 'state_write_failed' });
  assert.ok(pendingOf(L).startedAt, 'still pending');
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
});

test('confirmPending: the old version running from current drops a switch that never started (not bad); one that had started is rollback_needed', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x' } });
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, stale: true });
  assert.deepEqual([pendingOf(L), readState(L.stateFile).bad], [null, []]);

  for (const extra of [{ startedAt: 'y' }, { restore: { aside: null, at: 'z', failures: 0 } }]) {
    const pending = { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', ...extra };
    writeState(L.stateFile, { ...DEFAULTS, pending });
    assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'rollback_needed' });
    const s = readState(L.stateFile);
    assert.deepEqual([s.pending, s.bad], [pending, []], 'kept for the rollback');
  }
});

test('confirmPending: current put back on the old version by hand after the new one started - not served; the rollback then restores the copy (r2)', async () => {
  const { L } = await startedSwitch();
  fs.rmdirSync(L.current);
  fs.symlinkSync(path.join(L.versionsDir, '1.0.0'), L.current, 'junction');
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: false, reason: 'rollback_needed' }, 'never opens the database 1.1.0 migrated');
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'rollback_needed' });
  assert.ok(pendingOf(L).startedAt);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
  assert.deepEqual(notes(r.aside), ['morning visit', 'written by 1.1.0']);
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, nothing: true });
});

test('the old version with current missing after the new one started (r10b): not_linked, the entry kept as it is (never marked neverLinked), the rollback restores', async () => {
  const { L } = await startedSwitch();
  fs.rmdirSync(L.current);
  const before = pendingOf(L);
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: false, reason: 'rollback_needed' });
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'not_linked' });
  assert.deepEqual(pendingOf(L), before);
  const r = await rollbackPending({ L, log: quiet });
  assert.deepEqual([r.rolledBack, r.restored], [true, true]);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(L.dbFile), ['morning visit']);
});

test('markStarted: while a restore is in progress no version starts, the old one included', async () => {
  const { L } = await startedSwitch();
  await rollbackPending({ L, log: quiet, restoreImpl: async () => ({ ok: false, reason: 'restore_failed', detail: 'I/O error' }) });
  assert.ok(pendingOf(L).restore);
  for (const running of ['1.1.0', '1.0.0', '1.2.0']) {
    assert.deepEqual(markStarted({ L, running, log: quiet }), { ok: false, reason: 'rollback_in_progress' }, running);
  }
  fs.rmdirSync(L.current);
  fs.symlinkSync(path.join(L.versionsDir, '1.0.0'), L.current, 'junction');
  assert.deepEqual(markStarted({ L, running: '1.0.0', log: quiet }), { ok: false, reason: 'rollback_in_progress' }, 'whatever current is');
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'rollback_needed' });
});

test('markStarted: a failing flush after the state rename still starts (r6): the start is recorded, nothing is marked bad', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  seed(L.dbFile, { notes: ['morning'] });
  await switchTo({ L, to: '1.1.0', log: quiet });
  const flushFails = {
    ...fs,
    openSync(p, flags, mode) {
      if (path.resolve(String(p)) === path.resolve(L.stateFile) && flags === 'r+') throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return fs.openSync(p, flags, mode);
    },
  };
  const lines = [];
  assert.deepEqual(markStarted({ L, running: '1.1.0', log: (m) => lines.push(m), fsImpl: flushFails }), { ok: true });
  assert.ok(pendingOf(L).startedAt);
  assert.match(lines.join('\n'), /flushing it to disk failed/);
  assert.deepEqual(confirmPending({ L, running: '1.1.0', log: quiet, fsImpl: flushFails }), { confirmed: true, from: '1.0.0', to: '1.1.0' });
  assert.deepEqual(readState(L.stateFile).bad, []);
});

test('confirmPending: a stale entry while the old version runs with current missing is never restored over its work', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  seed(path.join(L.backupsDir, 'before-1.1.0-20261221-0731.db'), { notes: ['at 07:30'] });
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: 'before-1.1.0-20261221-0731.db', at: 'x' } });
  fs.rmdirSync(L.current);   // the 1.0.0 server started, then the link vanished
  const lines = [];
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: (m) => lines.push(m) }), { confirmed: false, reason: 'not_linked' });
  assert.match(lines.join('\n'), /never took effect/);
  const p = pendingOf(L);
  assert.deepEqual([p.from, p.to, p.backup, p.neverLinked], ['1.0.0', '1.1.0', null, true], 'kept, so the launcher relinks 1.0.0');

  seed(L.dbFile, { notes: ['staff work on 1.0.0'] });
  const rb = await rollbackPending({ L, log: quiet });
  assert.deepEqual(rb, { rolledBack: true, from: '1.0.0', to: '1.1.0', restored: false, reason: 'never_linked', attempts: 1 });
  assert.deepEqual(notes(L.dbFile), ['staff work on 1.0.0']);
  assert.equal(readCurrent(L), '1.0.0');
  assert.deepEqual(notes(path.join(L.backupsDir, 'before-1.1.0-20261221-0731.db')), ['at 07:30'], 'the copy is kept');
});

test('confirmPending reports an unreadable state file instead of throwing', () => {
  const L = makeInstall();
  fs.mkdirSync(L.stateFile);
  assert.deepEqual(confirmPending({ L, running: '1.0.0', log: quiet }), { confirmed: false, reason: 'state_unreadable' });
});

// ---------------------------------------------------------------- prune

test('prune keeps current, the two before it, and staged newer versions; drops bad ones', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0'], current: '1.3.0' });
  writeState(L.stateFile, { pending: null, bad: ['1.5.0'], last: null, notified: {} });
  const removed = await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.1.0', '1.2.0', '1.3.0', '1.4.0']);
  assert.deepEqual(removed.versions.sort(), ['1.0.0', '1.5.0']);
});

test('prune keeps the two newest older versions that are NOT bad: a bad one never takes the place of a good one (re-review M1)', async () => {
  // 1.0.6 confirmed; 1.0.4 failed here (bad). Before: 1.0.5 and the bad 1.0.4 kept, the good 1.0.3 removed.
  const L = makeInstall({ versions: ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6'], current: '1.0.6' });
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.0.4'] });
  const removed = await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.0.3', '1.0.5', '1.0.6']);
  assert.deepEqual(removed.versions.sort(), ['1.0.1', '1.0.2', '1.0.4']);

  // every bad one: only current is left of them, with the good older ones
  const M = makeInstall({ versions: ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5'], current: '1.0.5' });
  writeState(M.stateFile, { ...DEFAULTS, bad: ['1.0.4', '1.0.3'] });
  await prune({ L: M, log: quiet });
  assert.deepEqual(fs.readdirSync(M.versionsDir).sort(), ['1.0.1', '1.0.2', '1.0.5']);
});

test('prune: a bad version is still kept while current is it, or a pending switch names it', async () => {
  // current itself is in bad, whatever put it there: never removed
  const L = makeInstall({ versions: ['1.0.1', '1.0.2', '1.0.3', '1.0.4'], current: '1.0.4' });
  writeState(L.stateFile, { ...DEFAULTS, bad: ['1.0.4', '1.0.3'] });
  await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.0.1', '1.0.2', '1.0.4']);

  // a pending switch from a bad version, and to a bad one (a rollback still to come needs both)
  const M = makeInstall({ versions: ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6'], current: '1.0.6' });
  writeState(M.stateFile, { ...DEFAULTS, bad: ['1.0.2', '1.0.6'], pending: { from: '1.0.2', to: '1.0.6', backup: null, at: 'x' } });
  await prune({ L: M, log: quiet });
  assert.deepEqual(fs.readdirSync(M.versionsDir).sort(), ['1.0.2', '1.0.4', '1.0.5', '1.0.6']);
});

test('prune keeps the 3 newest before-*.db backups by the stamp in their names, and nothing else is touched', async () => {
  const L = makeInstall();
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const names = ['before-1.0.1-20261219-0730.db', 'before-1.0.2-20261220-0730.db', 'before-1.0.3-20261221-0730.db',
    'before-1.0.3-20261221-0730-2.db', 'before-1.0.4-20261222-0730.db'];
  names.forEach((n, i) => {
    const f = path.join(L.backupsDir, n);
    fs.writeFileSync(f, String(i));
    const t = new Date(2026, 0, 10 - i);   // mtimes in the opposite order (copied by hand, antivirus restore, ...)
    fs.utimesSync(f, t, t);
  });
  fs.writeFileSync(path.join(L.backupsDir, 'manual.db'), 'keep');
  fs.writeFileSync(path.join(L.backupsDir, 'rolled-back-1.0.9-20261221-0001.db'), 'keep');
  await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [
    'before-1.0.3-20261221-0730-2.db', 'before-1.0.3-20261221-0730.db', 'before-1.0.4-20261222-0730.db', 'manual.db',
    'rolled-back-1.0.9-20261221-0001.db',
  ].sort());
});

test('prune never removes current, the pending from/to versions or the pending backup (named by file name)', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0'], current: '1.4.0' });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const names = [];
  for (let i = 1; i <= 5; i++) {
    const f = path.join(L.backupsDir, `before-1.4.0-20261221-000${i}.db`);
    fs.writeFileSync(f, String(i));
    names.push(path.basename(f));
  }
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.4.0', backup: names[0], at: 'x' } });
  await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.versionsDir).sort(), ['1.0.0', '1.2.0', '1.3.0', '1.4.0']);
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [names[0], names[2], names[3], names[4]]);
});

test('prune keeps the 3 newest before-*.db.unused files, and never the one a pending switch names', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const names = [];
  for (let i = 1; i <= 5; i++) {
    const f = path.join(L.backupsDir, `before-1.1.0-20261221-000${i}.db.unused`);
    fs.writeFileSync(f, String(i));
    names.push(path.basename(f));
  }
  writeState(L.stateFile, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: 'before-1.1.0-20261221-0001.db', at: 'x' } });
  await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [names[0], names[2], names[3], names[4]]);
});

test('prune removes, after a day, what killed copies left: temp files and empty placeholders', async () => {
  const L = makeInstall();
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  const put = (n, body, t) => { const f = path.join(L.backupsDir, n); fs.writeFileSync(f, body); if (t) fs.utimesSync(f, t, t); };
  put('before-1.1.0-20261219-0730.db.tmp-0123456789ab', 'half', old);
  put('before-1.1.0-20261219-0730.db.tmp-0123456789ab-journal', 'j', old);
  put('rolled-back-1.1.0-20261219-0740.db.tmp-ba9876543210', 'half', old);
  put('before-1.1.0-20261219-0731.db', '', old);
  put('before-1.2.0-20261221-0730.db.tmp-00000000000f', 'in flight');   // fresh: kept
  put('before-1.2.0-20261221-0731.db', '');                              // fresh: kept
  put('rolled-back-1.1.0-20261219-0740.db', 'kept forever', old);
  const removed = await prune({ L, log: quiet });
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [
    'before-1.2.0-20261221-0730.db.tmp-00000000000f', 'before-1.2.0-20261221-0731.db', 'rolled-back-1.1.0-20261219-0740.db',
  ]);
  assert.equal(removed.backups.length, 4);
});

test('prune never removes the orphan copies (rolled-back-*.wal-orphan / .journal-orphan), however old; their temp leftovers go after a day', async () => {
  const L = makeInstall({ versions: ['1.0.0'] });
  fs.mkdirSync(L.backupsDir, { recursive: true });
  const keep = ['rolled-back-1.1.0-20261101-0700.wal-orphan', 'rolled-back-1.1.0-20261101-0700.journal-orphan', 'rolled-back-1.1.0-20261101-0700.db'];
  const tmp = 'rolled-back-1.1.0-20261101-0700.db.tmp-0123456789ab-wal';
  const old = new Date(2026, 9, 1);
  for (const n of [...keep, tmp]) {
    fs.writeFileSync(path.join(L.backupsDir, n), n.endsWith('.db') ? '' : 'x');
    fs.utimesSync(path.join(L.backupsDir, n), old, old);
  }
  const removed = await prune({ L, log: quiet, now: () => WHEN.getTime() });
  assert.deepEqual(removed.backups, [tmp]);
  assert.deepEqual(fs.readdirSync(L.backupsDir).sort(), [...keep].sort());
});

test('prune removes nothing when the state cannot be read or current is broken', async () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0'], current: '1.4.0' });
  fs.mkdirSync(L.stateFile);
  await prune({ L, log: quiet });
  assert.equal(fs.readdirSync(L.versionsDir).length, 5);

  const M = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0'], current: '1.4.0' });
  fs.rmdirSync(M.current);
  await prune({ L: M, log: quiet });
  assert.equal(fs.readdirSync(M.versionsDir).length, 5);
});

// ---------------------------------------------------------------- the rest

test('newestStaged picks the newest usable, not-bad version above installed', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'] });
  fs.rmSync(path.join(L.versionsDir, '1.3.0', STAGED_MARK));   // never finished staging
  assert.equal(newestStaged(L, '1.0.0', []), '1.2.0');
  assert.equal(newestStaged(L, '1.0.0', ['1.2.0']), '1.1.0');
  assert.equal(newestStaged(L, '1.2.0', []), null);
});

test('cleanTmp removes stale stage folders and versions\\*.tmp, never a stage in flight or a finished version', () => {
  const L = makeInstall();
  const stale = path.join(L.tmpDir, 'stage-old111');
  fs.mkdirSync(path.join(stale, '1.1.0.tmp', 'server'), { recursive: true });
  fs.writeFileSync(path.join(stale, 'chilla-1.1.0.tar.gz'), 'partial');
  const old = new Date(Date.now() - STALE_STAGE_MS - 60 * 1000);
  fs.utimesSync(stale, old, old);
  const live = path.join(L.tmpDir, 'stage-live22');
  fs.mkdirSync(live);
  fs.writeFileSync(path.join(live, 'chilla-1.2.0.tar.gz'), 'downloading');
  fs.mkdirSync(path.join(L.versionsDir, '1.1.0.tmp'));
  cleanTmp(L);
  assert.equal(fs.existsSync(stale), false);
  assert.ok(fs.existsSync(path.join(live, 'chilla-1.2.0.tar.gz')), 'another stage in flight is left alone');
  assert.equal(fs.existsSync(path.join(L.versionsDir, '1.1.0.tmp')), false);
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')));
  cleanTmp(L, { staleMs: 0 });   // a caller that holds the update lock: everything is a leftover
  assert.equal(fs.existsSync(L.tmpDir), false);
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')));
});

test('cleanTmp judges a stage folder by its heartbeat and by its PID', () => {
  const L = makeInstall();
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;   // has exited
  const old = new Date(Date.now() - STALE_STAGE_MS - 60 * 1000);
  const stageFolder = (name, pid, aliveTime) => {
    const dir = path.join(L.tmpDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chilla-1.1.0.tar.gz'), 'partial');
    const alive = path.join(dir, 'alive');
    fs.writeFileSync(alive, String(pid));
    fs.utimesSync(alive, aliveTime, aliveTime);
    fs.utimesSync(dir, old, old);   // a growing download never touches its folder
    return dir;
  };
  const slow = stageFolder('stage-slow11', deadPid, new Date());   // heartbeat fresh
  const dead = stageFolder('stage-dead22', deadPid, old);          // crashed long ago
  const running = stageFolder('stage-run333', process.pid, old);   // heartbeat late, but its process runs
  const ancient = new Date(Date.now() - MAX_STAGE_MS - 60 * 1000);
  const reused = stageFolder('stage-reuse4', process.pid, ancient); // older than any stage: a reused PID
  cleanTmp(L);
  assert.ok(fs.existsSync(slow), 'fresh heartbeat: kept');
  assert.equal(fs.existsSync(dead), false, 'old heartbeat, dead PID: removed');
  assert.ok(fs.existsSync(running), 'running PID: kept');
  assert.equal(fs.existsSync(reused), false, 'running PID, but alive older than MAX_STAGE_MS: removed');
  assert.ok(MAX_STAGE_MS > bundleTimeoutMs(MAX_BUNDLE_BYTES), 'longer than the slowest allowed download');
  cleanTmp(L, { staleMs: 0 });
  assert.equal(fs.existsSync(slow), false, 'staleMs 0 skips the age test');
  assert.ok(fs.existsSync(running), 'a running PID is kept even then');
});

test('cleanTmp never removes a versions\\*.tmp folder that current points at', () => {
  const L = makeInstall();
  const odd = path.join(L.versionsDir, '1.1.0.tmp');
  writeVersionTree(odd, '1.1.0');
  fs.rmdirSync(L.current);
  fs.symlinkSync(odd, L.current, 'junction');
  cleanTmp(L, { staleMs: 0 });
  assert.ok(fs.existsSync(path.join(odd, 'server', 'index.js')));
});

test('readNotes reads RELEASE_NOTES.md of a version, capped at 1000 characters', () => {
  const L = makeInstall();
  assert.equal(readNotes(L, '1.0.0'), '');
  fs.writeFileSync(path.join(L.versionsDir, '1.0.0', 'RELEASE_NOTES.md'), '  ' + 'x'.repeat(1500) + '\n');
  assert.equal(readNotes(L, '1.0.0').length, 1000);
  assert.equal(readNotes(L, '..\\1.0.0'), '');
});
