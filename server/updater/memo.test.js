import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readMemo, updateMemo } from './memo.js';
import { removeStaleTemps } from './util.js';
import { tmpDir } from './testkit.js';

const onWindows = process.platform === 'win32';

test('readMemo: a missing file is an empty memo; a damaged one too (logged); one that cannot be read is null', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'update-memo.json');
  const logs = [];
  const log = (m) => logs.push(m);
  assert.deepEqual(readMemo(file, log), {});
  assert.deepEqual(logs, []);
  for (const junk of ['{"notified":', '[1,2]', 'null', '']) {
    fs.writeFileSync(file, junk);
    assert.deepEqual(readMemo(file, log), {}, JSON.stringify(junk));
  }
  assert.ok(logs.every((l) => /update-memo\.json is damaged/.test(l)) && logs.length === 4);
  fs.writeFileSync(file, '\uFEFF{"a":1}');
  assert.deepEqual(readMemo(file, log), { a: 1 }, 'a BOM is fine');
  fs.rmSync(file);
  fs.mkdirSync(file);   // EISDIR: cannot be read
  assert.equal(readMemo(file, log), null);
  assert.match(logs.at(-1), /update-memo\.json cannot be read \(EISDIR\)/);
});

test('updateMemo: read, change, atomic write; no temp file left; a damaged memo is started again', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'data', 'update-memo.json');
  assert.equal(updateMemo(file, (m) => { m.a = 1; }), true, 'the folder is made');
  assert.equal(updateMemo(file, (m) => { m.b = m.a + 1; }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1, b: 2 });
  fs.writeFileSync(file, 'not json');
  assert.equal(updateMemo(file, (m) => { m.c = 3; }), true);
  assert.deepEqual(readMemo(file), { c: 3 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['update-memo.json']);
});

test('updateMemo never throws: an unreadable memo, a change that throws, a memo that cannot be replaced', { skip: !onWindows && 'read-only files block rename only on Windows' }, () => {
  const dir = tmpDir();
  const file = path.join(dir, 'update-memo.json');
  const logs = [];
  const log = (m) => logs.push(m);
  assert.equal(updateMemo(file, (m) => { m.a = 1; }, log), true);
  assert.equal(updateMemo(file, () => { throw new Error('boom'); }, log), false);
  assert.deepEqual(readMemo(file), { a: 1 }, 'nothing written');
  fs.chmodSync(file, 0o444);
  try {
    assert.equal(updateMemo(file, (m) => { m.a = 2; }, log), false);
    assert.deepEqual(readMemo(file), { a: 1 });
    assert.ok(logs.some((l) => /cannot write update-memo\.json \(EPERM\)/.test(l)), logs.join('\n'));
    assert.deepEqual(fs.readdirSync(dir), ['update-memo.json'], 'its temp file is removed');
  } finally { fs.chmodSync(file, 0o644); }
  fs.rmSync(file);
  fs.mkdirSync(file);
  let called = false;
  assert.equal(updateMemo(file, () => { called = true; }, log), false);
  assert.equal(called, false, 'nothing is changed on a memo that cannot be read');
});

/** Files in dir, each with an mtime ageMs ago; a name ending in / is a folder. */
function plant(dir, ageMs, names) {
  const when = new Date(Date.now() - ageMs);
  for (const n of names) {
    const f = path.join(dir, n.replace(/\/$/, ''));
    if (n.endsWith('/')) fs.mkdirSync(f); else fs.writeFileSync(f, 'x');
    fs.utimesSync(f, when, when);
  }
}

test('a memo write removes its own temp files older than an hour (a power cut), and nothing else', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'update-memo.json');
  const HOUR = 60 * 60 * 1000;
  plant(dir, 2 * HOUR, ['update-memo.json.4242-0a1b2c3d.tmp', 'update-memo.json.7.tmp',
    'update-memo.json.bak', 'update-memo.json.tmp', 'other.tmp', 'update-state.json.4242.tmp', 'easymed.db',
    'update-memo.json.dir.tmp/']);
  plant(dir, 5 * 60 * 1000, ['update-memo.json.99-ffffffff.tmp']);   // a write in progress elsewhere
  assert.equal(updateMemo(file, (m) => { m.a = 1; }), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['easymed.db', 'other.tmp', 'update-memo.json', 'update-memo.json.99-ffffffff.tmp',
    'update-memo.json.bak', 'update-memo.json.dir.tmp', 'update-memo.json.tmp', 'update-state.json.4242.tmp']);
  assert.deepEqual(readMemo(file), { a: 1 });
});

test('removeStaleTemps: only <basename>.<something>.tmp files of that one file; errors are ignored', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'update-state.json');
  const HOUR = 60 * 60 * 1000;
  plant(dir, 3 * HOUR, ['update-state.json.123.tmp', 'update-state.json.123.tmp.bak', 'xupdate-state.json.1.tmp', 'update-memo.json.1.tmp']);
  assert.equal(removeStaleTemps(file), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['update-memo.json.1.tmp', 'update-state.json.123.tmp.bak', 'xupdate-state.json.1.tmp']);
  assert.equal(removeStaleTemps(path.join(dir, 'missing', 'update-state.json')), 0, 'a folder that is not there');
  assert.equal(removeStaleTemps(file, { maxAgeMs: 4 * HOUR }), 0);
});
