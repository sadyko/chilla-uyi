import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeInstall, tmpDir, writeVersionTree } from './testkit.js';
import { readCurrent, pointCurrent, removeCurrentLink, listVersions } from './junction.js';

test('readCurrent names the version current points at', () => {
  assert.equal(readCurrent(makeInstall()), '1.0.0');
});

test('pointCurrent moves the junction and never touches the version folders', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  pointCurrent(L, '1.1.0');
  assert.equal(readCurrent(L), '1.1.0');
  assert.ok(fs.existsSync(path.join(L.current, 'package.json')), 'current leads into 1.1.0');
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')), '1.0.0 intact');
  pointCurrent(L, '1.0.0');
  assert.equal(readCurrent(L), '1.0.0');
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.1.0', 'server', 'index.js')), '1.1.0 intact');
});

test('pointCurrent refuses a folder that is not a version, and leaves current alone', () => {
  const L = makeInstall();
  assert.throws(() => pointCurrent(L, '9.9.9'), /not a version folder/);
  assert.equal(readCurrent(L), '1.0.0');
});

test('removeCurrentLink removes only the link', () => {
  const L = makeInstall();
  removeCurrentLink(L);
  assert.equal(readCurrent(L), null);
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.0.0', 'server', 'index.js')));
  removeCurrentLink(L);   // a second call is a no-op
});

test('listVersions: newest first, only X.Y.Z folders', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.10.0', '1.2.0'] });
  fs.mkdirSync(path.join(L.versionsDir, '1.3.0.tmp'));
  fs.mkdirSync(path.join(L.versionsDir, 'junk'));
  assert.deepEqual(listVersions(L), ['1.10.0', '1.2.0', '1.0.0']);
});

test('a dangling junction reads as null', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  pointCurrent(L, '1.1.0');
  fs.rmSync(path.join(L.versionsDir, '1.1.0'), { recursive: true });
  assert.equal(readCurrent(L), null);
});

test('a junction leading outside versions\\ reads as null', () => {
  const L = makeInstall();
  const outside = path.join(tmpDir(), '2.0.0');
  writeVersionTree(outside, '2.0.0');
  removeCurrentLink(L);
  fs.symlinkSync(outside, L.current, 'junction');
  assert.equal(readCurrent(L), null);
});

test('a missing current reads as null, and pointCurrent works then', () => {
  const L = makeInstall();
  removeCurrentLink(L);
  assert.equal(readCurrent(L), null);
  pointCurrent(L, '1.0.0');
  assert.equal(readCurrent(L), '1.0.0');
});

test('a real non-empty current FOLDER is never deleted', () => {
  const L = makeInstall();
  removeCurrentLink(L);
  fs.mkdirSync(L.current);
  fs.writeFileSync(path.join(L.current, 'precious.txt'), 'keep');
  assert.throws(() => removeCurrentLink(L));
  assert.throws(() => pointCurrent(L, '1.0.0'));
  assert.equal(fs.readFileSync(path.join(L.current, 'precious.txt'), 'utf8'), 'keep');
});

test('pointCurrent restores the old link when creating the new one fails', () => {
  const L = makeInstall({ versions: ['1.0.0', '1.1.0'] });
  let calls = 0;
  const failing = {
    ...fs,
    existsSync: fs.existsSync, readlinkSync: fs.readlinkSync, unlinkSync: fs.unlinkSync, rmdirSync: fs.rmdirSync,
    symlinkSync(t, l, type) { calls += 1; if (calls === 1) throw new Error('boom'); return fs.symlinkSync(t, l, type); },
  };
  assert.throws(() => pointCurrent(L, '1.1.0', failing), /boom/);
  assert.equal(readCurrent(L), '1.0.0');
});
