import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { tmpDir } from './testkit.js';
import { createHash } from 'node:crypto';
import {
  snapshotDb, restoreDb, exclusiveLock, inspectLive, liveInUse, checkCopy, fingerprint, sameFingerprint,
  copyAside, copiesMatch, copyOrphans, orphansMatch, ORPHAN_SUFFIX, sqliteProblem, setSqliteLoaderForTests,
  setFingerprintReadForTests,
} from './db-copy.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const quiet = () => {};

/** A clinic-like database: schema_migrations as migrate.js makes it, and a visits table. */
function seed(file, { notes = ['a', 'b'], migrations = ['001_init.sql'], wal = true } = {}) {
  const db = new Database(file);
  try {
    if (wal) db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')));
      CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, note TEXT)`);
    for (const m of migrations) db.prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)').run(m);
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    for (const n of notes) ins.run(n);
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

/**
 * Two writes in one clock tick: NTFS stamps a write with the system time, which moves in
 * ticks of up to ~16 ms, so a second commit soon after the first leaves the mtime as it was.
 * Sets the mtime of the main file and the -wal (when there) to `at`, in whole seconds (exact).
 */
function sameTick(file, at = new Date(2026, 11, 21, 7, 35)) {
  for (const ext of ['', '-wal']) if (fs.existsSync(file + ext)) fs.utimesSync(file + ext, at, at);
}
/** Everything fingerprint looked at before the content: sizes, mtimes, the first 4096 bytes. */
const outside = (fp) => JSON.stringify([fp.main && [fp.main.size, fp.main.mtimeMs], fp.wal && [fp.wal.size, fp.wal.mtimeMs], fp.head]);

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

test('snapshotDb copies a database whose -wal a crash left behind, rows of the -wal included', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['morning'] });
  crashWrite(live, 40, 'after the crash');
  const dest = path.join(dir, 'copy.db');
  const r = await snapshotDb(live, dest, { log: quiet });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.bytes, fs.statSync(dest).size);
  assert.equal(quickCheck(dest), 'ok');
  const got = notes(dest);
  assert.equal(got.length, 41);
  assert.equal(got[40], 'after the crash 39');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('copy.db')), ['copy.db'], 'no temp, no -wal/-shm next to the copy');
  const ro = new Database(dest, { readonly: true, fileMustExist: true });
  try { assert.equal(ro.pragma('journal_mode', { simple: true }), 'delete'); } finally { ro.close(); }
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('copy.db')), ['copy.db'], 'a read-only open leaves nothing behind');
});

test('snapshotDb never throws: missing source, not a database, a full disk; its temp file is removed', async () => {
  const dir = tmpDir();
  const dest = path.join(dir, 'copy.db');
  const missing = await snapshotDb(path.join(dir, 'nope.db'), dest, { log: quiet });
  assert.deepEqual([missing.ok, missing.reason], [false, 'open_failed']);

  const junk = path.join(dir, 'junk.db');
  fs.writeFileSync(junk, Buffer.alloc(8192, 0x41));
  const notDb = await snapshotDb(junk, dest, { log: quiet });
  assert.deepEqual([notDb.ok, notDb.reason], [false, 'open_failed']);

  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: Array.from({ length: 2000 }, (_, i) => 'x'.repeat(200) + i) });
  const full = await snapshotDb(live, dest, {
    log: quiet,
    progress() { throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }); },
  });
  assert.deepEqual([full.ok, full.reason], [false, 'no_space']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['easymed.db', 'junk.db'], 'no copy, no temp');
});

test('two snapshots into one name never share a temp file: both complete, the result is whole', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: Array.from({ length: 3000 }, (_, i) => 'v' + i) });
  const dest = path.join(dir, 'copy.db');
  const slow = { log: quiet, progress: () => 5 };
  const [a, b] = await Promise.all([snapshotDb(live, dest, slow), snapshotDb(live, dest, slow)]);
  assert.equal(a.ok && b.ok, true, JSON.stringify([a, b]));
  assert.equal(quickCheck(dest), 'ok');
  assert.equal(notes(dest).length, 3000);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
});

test('restoreDb puts the copy back into the same live file, rows and migrations as in the copy', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['before the update'] });
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  seed(live, { notes: ['written by the new version'], migrations: ['002_new.sql'] });
  const ino = fs.statSync(live).ino;
  const r = await restoreDb(backup, live, { log: quiet });
  assert.deepEqual(r, { ok: true });
  assert.equal(fs.statSync(live).ino, ino, 'the live file was written in place, never replaced');
  assert.deepEqual(notes(live), ['before the update']);
  assert.deepEqual(notes(live), notes(backup));
  assert.equal(quickCheck(live), 'ok');
  const db = new Database(live);
  try {
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal', 'still a WAL database');
    assert.deepEqual(db.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map((x) => x.name), ['001_init.sql']);
  } finally { db.close(); }
});

test('restoreDb into a live database with a crashed -wal gives exactly the copy', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['kept'] });
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  crashWrite(live, 30, 'migration rows');
  assert.deepEqual(await restoreDb(backup, live, { log: quiet }), { ok: true });
  assert.deepEqual(notes(live), ['kept']);
  assert.equal(quickCheck(live), 'ok');
});

test('restoreDb refuses a damaged copy and leaves the live database alone', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['today'] });
  const before = notes(live);
  for (const content of [Buffer.alloc(8192, 0x41), Buffer.alloc(0)]) {
    const backup = path.join(dir, 'bad.db');
    fs.writeFileSync(backup, content);
    const r = await restoreDb(backup, live, { log: quiet });
    assert.deepEqual([r.ok, r.reason], [false, 'bad_backup']);
  }
  const gone = await restoreDb(path.join(dir, 'missing.db'), live, { log: quiet });
  assert.deepEqual([gone.ok, gone.reason], [false, 'bad_backup']);
  assert.deepEqual(notes(live), before);
});

test('restoreDb: busy while another connection has the live database open; nothing changed', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['old'] });
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  seed(live, { notes: ['new'] });
  const server = new Database(live);   // a server still running, idle
  server.prepare('SELECT COUNT(*) FROM visits').get();
  let r;
  try { r = await restoreDb(backup, live, { log: quiet }); } finally { server.close(); }
  assert.deepEqual([r.ok, r.reason], [false, 'busy']);
  assert.deepEqual(notes(live), ['old', 'new']);
  assert.deepEqual(await restoreDb(backup, live, { log: quiet }), { ok: true });
  assert.deepEqual(notes(live), ['old']);
});

test('restoreDb: a locked live database is "busy", never a silent no-op (better-sqlite3 reports 0 pages then)', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['old'], wal: false });   // rollback-journal mode: an idle open is not visible
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  seed(live, { notes: ['new'], wal: false });
  const writer = new Database(live);
  // locked before restoreDb looks: its own exclusive check says busy
  writer.exec('BEGIN IMMEDIATE');
  let r;
  try { r = await restoreDb(backup, live, { log: quiet }); } finally { writer.exec('ROLLBACK'); }
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'busy', 'SQLITE_BUSY']);
  assert.deepEqual(notes(live), ['old', 'new']);
  // locked after that check, before the first backup step: 0 pages copied, still busy
  const pending = restoreDb(backup, live, { log: quiet });
  writer.exec('BEGIN IMMEDIATE');
  try { r = await pending; } finally { writer.exec('ROLLBACK'); writer.close(); }
  assert.deepEqual([r.ok, r.reason], [false, 'busy']);
  assert.match(r.detail, /0 of \d+ pages/);
  assert.deepEqual(notes(live), ['old', 'new']);
});

test('exclusiveLock: a second holder is refused until the first lets go; no journal file comes and goes', () => {
  const file = path.join(tmpDir(), 'rollback.lock');
  const a = exclusiveLock(file);
  assert.equal(a.ok, true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['rollback.lock'], 'journal_mode MEMORY: no rollback.lock-journal while held');
  const b = exclusiveLock(file);
  assert.deepEqual([b.ok, b.reason], [false, 'busy']);
  a.release();
  const c = exclusiveLock(file);
  assert.equal(c.ok, true);
  c.release();
});

const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ls = (dir) => fs.readdirSync(dir).sort();
function journalMode(file) {
  const db = new Database(file, { fileMustExist: true });
  try { return db.pragma('journal_mode', { simple: true }); } finally { db.close(); }
}
function damagePage(file, page) {
  const raw = fs.readFileSync(file);
  raw.fill(0x5a, 4096 * page, 4096 * (page + 1));
  const fd = fs.openSync(file, 'r+');
  try { fs.writeSync(fd, raw, 0, raw.length, 0); } finally { fs.closeSync(fd); }
}
const many = (n) => Array.from({ length: n }, (_, i) => `row ${i} ` + 'y'.repeat(300));

test('inspectLive: absent, ok (with its mode), busy, damaged (NOTADB, quick_check), error (CANTOPEN)', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  assert.deepEqual(inspectLive(live), { state: 'absent' });
  seed(live, { notes: many(300) });
  const ok = inspectLive(live);
  assert.deepEqual([ok.state, ok.mode], ['ok', 'wal']);
  assert.ok(ok.pages > 5);
  const other = new Database(live);   // idle, WAL
  other.prepare('SELECT 1').get();
  try { assert.equal(inspectLive(live).state, 'busy'); } finally { other.close(); }
  damagePage(live, 5);
  const d = inspectLive(live);
  assert.equal(d.state, 'damaged');
  assert.match(d.detail, /^quick_check: /);
  const junk = path.join(dir, 'junk.db');
  fs.writeFileSync(junk, Buffer.alloc(9000, 0x41));
  assert.deepEqual([inspectLive(junk).state, inspectLive(junk).code], ['damaged', 'SQLITE_NOTADB']);
  const folder = path.join(dir, 'folder.db');
  fs.mkdirSync(folder);
  const e = inspectLive(folder);
  assert.equal(e.state, 'error');
  assert.match(e.code, /^SQLITE_CANTOPEN/);
  const plain = path.join(dir, 'plain.db');
  seed(plain, { wal: false });
  assert.deepEqual(inspectLive(plain), { state: 'ok', mode: 'delete', pages: 4 });
  const empty = path.join(dir, 'empty.db');
  fs.writeFileSync(empty, '');
  assert.deepEqual(inspectLive(empty), { state: 'ok', mode: 'delete', pages: 0 }, 'a 0-byte file is an empty database');
  assert.equal(fs.statSync(empty).size, 0);
});

test('liveInUse: true only while another connection has the database open; no quick_check, nothing written', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  assert.equal(liveInUse(live), false, 'absent');
  seed(live, { notes: many(300) });
  const fp = fingerprint(live);
  assert.equal(liveInUse(live), false, 'idle, nobody has it open');
  const other = new Database(live);   // idle, WAL: a running server
  other.prepare('SELECT 1').get();
  try { assert.equal(liveInUse(live), true); } finally { other.close(); }
  assert.equal(liveInUse(live), false);
  assert.equal(sameFingerprint(fp, fingerprint(live)), true);
  assert.deepEqual(ls(dir), ['easymed.db']);
  damagePage(live, 5);
  assert.equal(liveInUse(live), false, 'a damaged page is not read: the check stays cheap');
  assert.equal(inspectLive(live).state, 'damaged');
});

test('inspectLive writes nothing to an idle database: same fingerprint and bytes, no -wal/-shm left; a commit changes the fingerprint', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['a'] });
  const fp = fingerprint(live);
  const bytes = sha(live);
  assert.deepEqual([fp.wal, /^[0-9a-f]{64}$/.test(fp.head), fp.main.size], [null, true, fs.statSync(live).size]);
  for (let i = 0; i < 3; i += 1) assert.equal(inspectLive(live).state, 'ok');
  assert.equal(sameFingerprint(fp, fingerprint(live)), true);
  assert.equal(sha(live), bytes);
  assert.deepEqual(ls(dir), ['easymed.db']);
  seed(live, { notes: ['b'] });
  assert.equal(sameFingerprint(fp, fingerprint(live)), false);
  assert.equal(sameFingerprint(fp, null), false);
  assert.deepEqual(fingerprint(path.join(dir, 'none.db')), { main: null, wal: null, head: null });
});

test('fingerprint: a commit in the same clock tick (every size, mtime and the first 4096 bytes kept) still changes it', () => {
  const dir = tmpDir();
  // closed after each write (setup, a DB tool): checkpointed into the file, no -wal before or after
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['a'] });
  sameTick(live);
  const fp = fingerprint(live);
  seed(live, { notes: ['b'] });
  sameTick(live);
  const now = fingerprint(live);
  assert.equal(outside(now), outside(fp), 'only the content differs');
  assert.equal(now.wal, null);
  assert.equal(sameFingerprint(fp, now), false);
  assert.equal(sameFingerprint(now, fingerprint(live)), true, 'nothing written since: the same');
  const recordedByAnOlderUpdater = { ...now, main: { size: now.main.size, mtimeMs: now.main.mtimeMs } };
  assert.equal(sameFingerprint(recordedByAnOlderUpdater, fingerprint(live)), false, 'without its sha256 it never matches: taken again');

  // a connection that stays open (a running server): after a checkpoint the -wal is written
  // again from its start, in place, so its size stays as it was
  const open = path.join(dir, 'open.db');
  seed(open, { notes: ['a'] });
  const db = new Database(open);
  try {
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    ins.run('b');
    db.pragma('wal_checkpoint(PASSIVE)');
    sameTick(open);
    const before = fingerprint(open);
    ins.run('c');
    sameTick(open);
    const after = fingerprint(open);
    assert.ok(before.wal && before.wal.size > 0, 'the -wal is there');
    assert.equal(outside(after), outside(before), 'only the content of the -wal differs');
    assert.equal(sameFingerprint(before, after), false);
  } finally { db.close(); }
});

test('fingerprint: a commit while it reads, into bytes it has already read (the -wal written again in place), never matches', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['a'] });
  const db = new Database(live);   // a running server: after a checkpoint the next commit writes the -wal again from its start
  let undo = null;
  try {
    const ins = db.prepare('INSERT INTO visits (note) VALUES (?)');
    ins.run('b');
    db.pragma('wal_checkpoint(PASSIVE)');
    sameTick(live);
    const before = fingerprint(live);
    const wal = fs.statSync(live + '-wal').size;
    // the commit lands when the -wal has been read to its end: the read saw the bytes from before it
    undo = setFingerprintReadForTests((file, read) => {
      const sum = read();
      if (file === live + '-wal') ins.run('c');
      return sum;
    });
    const during = fingerprint(live);
    undo(); undo = null;
    assert.equal(fs.statSync(live + '-wal').size, wal, 'written in place: the size of the -wal is kept');
    assert.equal(sameFingerprint(before, during), false, 'the -wal moved while it was read');
    assert.equal(sameFingerprint(during, fingerprint(live)), false, 'nor does it match what is there now');
    assert.equal(sameFingerprint(before, fingerprint(live)), false);
    const now = fingerprint(live);
    assert.equal(sameFingerprint(now, fingerprint(live)), true, 'nothing written since: the same');
  } finally {
    if (undo) undo();
    db.close();
  }
});

test('fingerprint: the last connection closing while it reads (its -wal checkpointed into the file and removed) never matches the look from before it opened', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['a'] });   // closed: no -wal
  sameTick(live);
  const closed = fingerprint(live);
  assert.equal(closed.wal, null);
  const db = new Database(live);
  let undo = null;
  try {
    db.prepare('INSERT INTO visits (note) VALUES (?)').run('b');   // in the -wal only; the file is as it was
    assert.ok(fs.statSync(live + '-wal').size > 0);
    // it closes right after the file was read: the read saw the file from before the checkpoint,
    // and the -wal is gone when it is looked at
    undo = setFingerprintReadForTests((file, read) => {
      const sum = read();
      if (file === live && db.open) db.close();
      return sum;
    });
    const during = fingerprint(live);
    undo(); undo = null;
    assert.equal(fs.existsSync(live + '-wal'), false, 'the -wal was removed on close');
    assert.equal(sameFingerprint(closed, during), false, 'the file moved while it was read');
    assert.equal(sameFingerprint(closed, fingerprint(live)), false, 'the row is there now');
  } finally {
    if (undo) undo();
    if (db.open) db.close();
  }
});

test('inspectLive after a crash: SQLite checkpoints the -wal once (its normal recovery); from then on the fingerprint is stable, a snapshot included', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['morning'] });
  crashWrite(live, 40, 'after the crash');
  assert.equal(inspectLive(live).state, 'ok');
  assert.equal(fs.existsSync(live + '-wal'), false, 'checkpointed into the file on close');
  const fp = fingerprint(live);
  assert.equal(notes(live).length, 41);
  assert.equal((await snapshotDb(live, path.join(dir, 'aside.db'), { log: quiet })).ok, true);
  assert.equal(inspectLive(live).state, 'ok');
  assert.equal(sameFingerprint(fp, fingerprint(live)), true);
});

test('checkCopy: ok with its page count; damaged for not-a-database, an empty file or a failed quick_check; a missing file is not "damaged"', () => {
  const dir = tmpDir();
  const good = path.join(dir, 'good.db');
  seed(good, { notes: many(300), wal: false });   // as snapshotDb leaves every copy
  const ok = checkCopy(good);
  assert.equal(ok.ok, true);
  assert.ok(ok.pages > 5);
  for (const [name, make] of [['junk.db', (f) => fs.writeFileSync(f, Buffer.alloc(8192, 0x41))], ['empty.db', (f) => fs.writeFileSync(f, '')],
    ['page.db', (f) => { fs.copyFileSync(good, f); damagePage(f, 5); }]]) {
    const f = path.join(dir, name);
    make(f);
    const r = checkCopy(f);
    assert.deepEqual([r.ok, r.damaged, r.busy], [false, true, false], name + ' ' + r.detail);
  }
  const gone = checkCopy(path.join(dir, 'gone.db'));
  assert.deepEqual([gone.ok, gone.damaged], [false, false]);
  assert.match(gone.code, /^SQLITE_CANTOPEN/);
  assert.deepEqual(ls(dir).filter((n) => /-wal|-shm|-journal/.test(n)), [], 'a read-only check leaves nothing');
});

test('snapshotDb: check_failed only for damage of its copy; any other error opening its temp copy again is copy_failed (a retry)', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['x'] });
  const dest = path.join(dir, 'copy.db');
  const sqliteError = (code, msg) => Object.assign(new Error(msg), { code });
  const cases = [
    [() => { throw sqliteError('SQLITE_CANTOPEN', 'unable to open database file'); }, 'copy_failed', 'SQLITE_CANTOPEN'],
    [() => { throw sqliteError('EPERM', 'operation not permitted'); }, 'copy_failed', 'EPERM'],
    [() => { throw sqliteError('SQLITE_IOERR_READ', 'disk I/O error'); }, 'copy_failed', 'SQLITE_IOERR_READ'],
    [() => { throw sqliteError('SQLITE_BUSY', 'database is locked'); }, 'copy_failed', 'SQLITE_BUSY'],
    [() => { throw sqliteError('SQLITE_FULL', 'database or disk is full'); }, 'no_space', 'SQLITE_FULL'],
    [() => { throw sqliteError('SQLITE_NOTADB', 'file is not a database'); }, 'check_failed', 'SQLITE_NOTADB'],
    [() => { throw sqliteError('SQLITE_CORRUPT', 'database disk image is malformed'); }, 'check_failed', 'SQLITE_CORRUPT'],
    [() => ({ pragma: (q) => (q.startsWith('quick_check') ? '*** in database main *** Page 3: btree damaged' : 'delete'), close() {} }), 'check_failed', ''],
  ];
  for (const [openCopy, reason, code] of cases) {
    const r = await snapshotDb(live, dest, { log: quiet, openCopy });
    assert.deepEqual([r.ok, r.reason, r.code], [false, reason, code], reason + ' ' + code);
    assert.deepEqual(ls(dir), ['easymed.db', 'easymed.db-shm', 'easymed.db-wal'].filter((n) => fs.existsSync(path.join(dir, n))), 'no copy, no temp');
  }
  assert.equal((await snapshotDb(live, dest, { log: quiet })).ok, true, 'and without the injected error it works');
});

test('snapshotDb gives up at its deadline (copy_failed, detail "deadline") and leaves no temp file', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: many(500) });
  let t = 0;
  const r = await snapshotDb(live, path.join(dir, 'copy.db'), { log: quiet, deadlineMs: 1000, now: () => (t += 600), progress: () => 1 });
  assert.deepEqual([r.ok, r.reason, r.detail, r.code], [false, 'copy_failed', 'deadline', 'DEADLINE']);
  assert.deepEqual(ls(dir), ['easymed.db']);
  // the default: one step for the whole database, far inside the deadline
  const ok = await snapshotDb(live, path.join(dir, 'copy.db'), { log: quiet });
  assert.equal(ok.ok, true);
  assert.equal(notes(path.join(dir, 'copy.db')).length, 500);
});

test('copyAside: checked byte-for-byte copies of the main file, -wal and -journal; copiesMatch tells when live differs', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  fs.writeFileSync(live, Buffer.alloc(9000, 0x41));
  fs.writeFileSync(live + '-wal', Buffer.alloc(5000, 0x42));
  fs.writeFileSync(live + '-journal', Buffer.alloc(3000, 0x43));
  const aside = path.join(dir, 'backups-rolled-back.db');
  copyAside(live, aside);
  for (const ext of ['', '-wal', '-journal']) assert.equal(sha(aside + ext), sha(live + ext), ext);
  assert.equal(copiesMatch(live, aside), true);
  assert.deepEqual(ls(dir).filter((n) => n.includes('.tmp-')), []);
  fs.appendFileSync(live + '-wal', 'x');
  assert.equal(copiesMatch(live, aside), false);
  fs.rmSync(live + '-wal');
  assert.equal(copiesMatch(live, aside), false, 'a part that is gone on one side only');
  assert.throws(() => copyAside(path.join(dir, 'none.db'), path.join(dir, 'other.db')), /ENOENT|not there/);
});

test('copyAside: cut before the main file is done - no <aside>, no <aside>-wal, no temp files (copies stay under the temp name until all are checked)', () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  fs.writeFileSync(live, Buffer.alloc(9000, 0x41));
  fs.writeFileSync(live + '-wal', Buffer.alloc(5000, 0x42));
  const aside = path.join(dir, 'aside.db');
  const real = fs.renameSync;
  fs.renameSync = (a, b) => {
    if (String(b) === aside) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    return real(a, b);
  };
  try { assert.throws(() => copyAside(live, aside), /EIO/); } finally { fs.renameSync = real; }
  // the -wal had been renamed into place already: it is the checked copy, never a stray one
  assert.deepEqual(ls(dir), ['aside.db-wal', 'easymed.db', 'easymed.db-wal']);
  assert.equal(sha(aside + '-wal'), sha(live + '-wal'));

  const dir2 = tmpDir();
  const live2 = path.join(dir2, 'easymed.db');
  fs.writeFileSync(live2, Buffer.alloc(9000, 0x41));
  fs.writeFileSync(live2 + '-wal', Buffer.alloc(5000, 0x42));
  const realCopy = fs.copyFileSync;
  fs.copyFileSync = (a, b, m) => {
    if (/aside\.db\.tmp-[0-9a-f]+$/.test(String(b))) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return realCopy(a, b, m);
  };
  try { assert.throws(() => copyAside(live2, path.join(dir2, 'aside.db')), /ENOSPC/); } finally { fs.copyFileSync = realCopy; }
  assert.deepEqual(ls(dir2), ['easymed.db', 'easymed.db-wal'], 'nothing named after the aside, no temp files');

  // a copy that does not come out byte for byte the same is refused before anything gets the aside's name
  const dir3 = tmpDir();
  const live3 = path.join(dir3, 'easymed.db');
  fs.writeFileSync(live3, Buffer.alloc(9000, 0x41));
  fs.copyFileSync = (a, b, m) => { realCopy(a, b, m); if (/\.tmp-[0-9a-f]+$/.test(String(b))) fs.appendFileSync(b, 'x'); };
  try { assert.throws(() => copyAside(live3, path.join(dir3, 'aside.db')), /does not match/); } finally { fs.copyFileSync = realCopy; }
  assert.deepEqual(ls(dir3), ['easymed.db']);
});

test('restoreDb into a 0-byte, a missing or a rollback-journal live file leaves it in WAL mode', async () => {
  const dir = tmpDir();
  const backup = path.join(dir, 'before.db');
  seed(backup, { notes: ['copy'], wal: false });
  for (const prep of ['empty', 'missing', 'delete-mode']) {
    const live = path.join(dir, `${prep}.db`);
    if (prep === 'empty') fs.writeFileSync(live, '');
    if (prep === 'delete-mode') seed(live, { notes: ['other'], wal: false });
    assert.deepEqual(await restoreDb(backup, live, { log: quiet }), { ok: true }, prep);
    assert.deepEqual(notes(live), ['copy'], prep);
    assert.equal(journalMode(live), 'wal', prep);
    assert.equal(quickCheck(live), 'ok');
  }
});

test('restoreDb with expect: a live database that changed since it was looked at is busy, nothing copied', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['old'] });
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  const fp = fingerprint(live);
  seed(live, { notes: ['committed after the look'] });
  const r = await restoreDb(backup, live, { log: quiet, expect: fp });
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'busy', 'CHANGED']);
  assert.deepEqual(notes(live), ['old', 'committed after the look']);
  assert.deepEqual(await restoreDb(backup, live, { log: quiet, expect: fingerprint(live) }), { ok: true });
  assert.deepEqual(notes(live), ['old']);
  const missing = path.join(dir, 'missing.db');
  assert.deepEqual(await restoreDb(backup, missing, { log: quiet, expect: fingerprint(missing) }), { ok: true }, 'a missing file matches its own fingerprint');
});

test('restoreDb with expect: a commit in the same clock tick as the look (sizes, mtimes, first 4096 bytes kept) is still a change: nothing is overwritten', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  seed(live, { notes: ['old'] });
  const backup = path.join(dir, 'before.db');
  assert.equal((await snapshotDb(live, backup, { log: quiet })).ok, true);
  sameTick(live);
  const fp = fingerprint(live);
  seed(live, { notes: ['committed in the same tick'] });
  sameTick(live);
  assert.equal(outside(fingerprint(live)), outside(fp), 'only the content differs');
  const r = await restoreDb(backup, live, { log: quiet, expect: fp });
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'busy', 'CHANGED']);
  assert.deepEqual(notes(live), ['old', 'committed in the same tick'], 'the row is still there');
});

test('restoreDb leaves checking the copy to checkCopy: a damaged page in the copy is caught only after it was written (check_failed)', async () => {
  const dir = tmpDir();
  const backup = path.join(dir, 'before.db');
  seed(backup, { notes: many(300), wal: false });
  damagePage(backup, 5);
  assert.equal(checkCopy(backup).damaged, true, 'which is why the rollback runs checkCopy first');
  const live = path.join(dir, 'easymed.db');
  const r = await restoreDb(backup, live, { log: quiet });
  assert.deepEqual([r.ok, r.reason], [false, 'check_failed']);
});

test('copyOrphans: checked copies of a -wal / -journal as <stem>.wal-orphan / .journal-orphan, no main file; no SQLite open of any name pairs with them', () => {
  assert.deepEqual(ORPHAN_SUFFIX, { '-wal': '.wal-orphan', '-journal': '.journal-orphan' });
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  // a real -wal (rows only there) whose main file is gone
  seed(live, { notes: ['in the main file'] });
  const keep = new Database(live);
  keep.pragma('wal_autocheckpoint = 0');
  keep.prepare('INSERT INTO visits (note) VALUES (?)').run('only in the -wal');
  fs.copyFileSync(live + '-wal', live + '.walcopy');
  keep.close();
  fs.rmSync(live);
  fs.renameSync(live + '.walcopy', live + '-wal');
  fs.writeFileSync(live + '-journal', Buffer.alloc(3000, 0x43));
  const wal = fs.readFileSync(live + '-wal');
  const stem = path.join(dir, 'rolled-back-1.1.0-20261221-0740');
  const files = copyOrphans(live, stem);
  assert.deepEqual(files, [stem + '.wal-orphan', stem + '.journal-orphan']);
  assert.deepEqual(ls(dir), ['easymed.db-journal', 'easymed.db-wal', 'rolled-back-1.1.0-20261221-0740.journal-orphan', 'rolled-back-1.1.0-20261221-0740.wal-orphan'],
    'no main file, no temp files');
  assert.deepEqual(fs.readFileSync(stem + '.wal-orphan'), wal);
  assert.equal(orphansMatch(live, files), true);

  // whatever SQLite is pointed at - each copy, or a new database under a nearby name (it
  // creates the file; <stem>.orphan would pair with <stem>.orphan-wal and delete it) - they stay
  const was = files.map(sha);
  const nearby = [stem, stem + '.orphan', stem + '.db', stem + '.wal', stem + '.journal'];
  for (const name of [...files, ...nearby]) {
    for (const readonly of [true, false]) {
      let db = null;
      try {
        db = new Database(name, { readonly });
        db.prepare('SELECT name FROM sqlite_master').all();
      } catch { /* not a database, or not there */ } finally { if (db) db.close(); }
    }
  }
  assert.deepEqual(files.map(sha), was, 'byte for byte as copied');
  for (const extra of nearby) for (const ext of ['', '-wal', '-shm', '-journal']) fs.rmSync(extra + ext, { force: true });

  fs.appendFileSync(live + '-journal', 'x');
  assert.equal(orphansMatch(live, files), false, 'the -journal changed');
  assert.equal(orphansMatch(live, files.slice(0, 1)), false, 'a side file without its copy');
  fs.rmSync(live + '-journal');
  assert.equal(orphansMatch(live, files), false, 'a copy without its side file');
  assert.equal(orphansMatch(live, files.slice(0, 1)), true);
  assert.deepEqual(copyOrphans(live, path.join(dir, 'w')), [path.join(dir, 'w.wal-orphan')], 'only what is there');
  assert.throws(() => copyOrphans(path.join(dir, 'nothing.db'), path.join(dir, 'y')), /no -wal or -journal/);
  assert.throws(() => copyAside(live, path.join(dir, 'x.db')), /not there/, 'copyAside still needs the main file');

  // cut before a copy is renamed: no temp file is left
  const cut = path.join(dir, 'cut');
  const real = fs.renameSync;
  fs.renameSync = (a, b) => {
    if (String(b).startsWith(cut)) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    return real(a, b);
  };
  try { assert.throws(() => copyOrphans(live, cut), /EIO/); } finally { fs.renameSync = real; }
  assert.deepEqual(ls(dir).filter((n) => n.includes('.tmp-') || n.startsWith('cut') || n.startsWith('y')), []);
  // its temp names are the kind prune removes after a day
  const realCopy = fs.copyFileSync;
  const seen = [];
  fs.copyFileSync = (a, b, m) => { seen.push(path.basename(String(b))); return realCopy(a, b, m); };
  try { copyOrphans(live, path.join(dir, 'z')); } finally { fs.copyFileSync = realCopy; }
  assert.match(seen[0], /^z\.db\.tmp-[0-9a-f]{12}-wal$/);
  // a copy that does not come out byte for byte the same is refused, nothing gets an orphan name
  fs.copyFileSync = (a, b, m) => { realCopy(a, b, m); if (/\.tmp-[0-9a-f]+-wal$/.test(String(b))) fs.appendFileSync(b, 'x'); };
  try { assert.throws(() => copyOrphans(live, path.join(dir, 'bad')), /does not match/); } finally { fs.copyFileSync = realCopy; }
  assert.deepEqual(ls(dir).filter((n) => n.includes('.tmp-') || n.startsWith('bad')), []);
});

// ------------------------------------------------------------ the SQLite module cannot be loaded

const dlopenFailed = () => { throw Object.assign(new Error('The specified module could not be found. \\\\?\\C:\\x\\better_sqlite3.node'), { code: 'ERR_DLOPEN_FAILED' }); };

test('the SQLite module that cannot be loaded: every function fails safe, nothing is written; it is tried again on the next use', async () => {
  const dir = tmpDir();
  const live = path.join(dir, 'easymed.db');
  const copy = path.join(dir, 'copy.db');
  seed(live, { notes: ['live'] });
  seed(copy, { notes: ['copy'] });
  const before = fs.readFileSync(live);
  let loads = 0;
  const undo = setSqliteLoaderForTests(() => { loads += 1; return dlopenFailed(); });
  try {
    assert.deepEqual(sqliteProblem(), { code: 'SQLITE_UNAVAILABLE', cause: 'ERR_DLOPEN_FAILED', detail: sqliteProblem().detail });
    assert.match(sqliteProblem().detail, /^the SQLite module cannot be loaded \(ERR_DLOPEN_FAILED: The specified module/);
    assert.ok(loads >= 2, 'a failure is not cached: an antivirus may let the file go');
    const lock = exclusiveLock(path.join(dir, 'rollback.lock'));
    assert.deepEqual([lock.ok, lock.reason, lock.code, lock.cause], [false, 'unavailable', 'SQLITE_UNAVAILABLE', 'ERR_DLOPEN_FAILED']);
    assert.deepEqual([inspectLive(live).state, inspectLive(live).code], ['error', 'SQLITE_UNAVAILABLE']);
    assert.equal(liveInUse(live), true, 'cannot tell: counted as in use, so nothing switches under it');
    const cc = checkCopy(copy);
    assert.deepEqual([cc.ok, cc.damaged, cc.code], [false, false, 'SQLITE_UNAVAILABLE'], 'not damage');
    const snap = await snapshotDb(live, path.join(dir, 'snap.db'), { log: quiet });
    assert.deepEqual([snap.ok, snap.reason, snap.code], [false, 'open_failed', 'SQLITE_UNAVAILABLE']);
    assert.equal(fs.existsSync(path.join(dir, 'snap.db')), false);
    const rs = await restoreDb(copy, live, { log: quiet });
    assert.deepEqual([rs.ok, rs.reason, rs.code], [false, 'restore_failed', 'SQLITE_UNAVAILABLE'], 'never bad_backup: the copy is fine');
    assert.deepEqual(fs.readFileSync(live), before, 'live untouched');
  } finally { undo(); }
  assert.equal(sqliteProblem(), null, 'the real module again');
  assert.equal(liveInUse(live), false);
  assert.deepEqual(notes(live), ['live']);
});

test('a module that loads but whose native file does not (better-sqlite3 loads it on the first open) is unavailable too', () => {
  const undo = setSqliteLoaderForTests(() => function Database() { dlopenFailed(); });
  try {
    const p = sqliteProblem();
    assert.deepEqual([p.code, p.cause], ['SQLITE_UNAVAILABLE', 'ERR_DLOPEN_FAILED']);
  } finally { undo(); }
});

test('db-copy.js, apply.js and flows.js load without better-sqlite3; the first use says SQLITE_UNAVAILABLE', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const url = (f) => JSON.stringify(pathToFileURL(path.join(here, f)).href);
  const code = `import { registerHooks } from 'node:module';
registerHooks({ resolve(spec, context, next) {
  if (spec === 'better-sqlite3') throw Object.assign(new Error("Cannot find module 'better-sqlite3'"), { code: 'MODULE_NOT_FOUND' });
  return next(spec, context);
} });
await import(${url('flows.js')});
await import(${url('apply.js')});
const { sqliteProblem } = await import(${url('db-copy.js')});
const p = sqliteProblem();
console.log(JSON.stringify([p.code, p.cause]));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '["SQLITE_UNAVAILABLE","MODULE_NOT_FOUND"]');
});
