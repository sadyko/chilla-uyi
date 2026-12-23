import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { readState, writeState, updateState, stateDamaged } from './state.js';

const DEFAULTS = { pending: null, bad: [], last: null, notified: {} };

test('missing or broken state reads as defaults', () => {
  const f = path.join(tmpDir(), 'state.json');
  assert.deepEqual(readState(f), DEFAULTS);
  fs.writeFileSync(f, 'garbage');
  assert.deepEqual(readState(f), DEFAULTS);
  fs.writeFileSync(f, '[1,2]');
  assert.deepEqual(readState(f), DEFAULTS);
});

test('write then read round-trips, without a BOM and without temp files left', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  writeState(f, { ...DEFAULTS, pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', healthy: false }, bad: ['0.9.0'] });
  const back = readState(f);
  assert.equal(back.pending.to, '1.1.0');
  assert.deepEqual(back.bad, ['0.9.0']);
  assert.notEqual(fs.readFileSync(f)[0], 0xef, 'no BOM');
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('a BOM written by another tool is tolerated', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f, '\uFEFF{"bad":["1.0.1"]}');
  assert.deepEqual(readState(f).bad, ['1.0.1']);
});

test('updateState applies a change and saves it', () => {
  const f = path.join(tmpDir(), 'state.json');
  updateState(f, (s) => { s.bad.push('2.0.0'); });
  assert.deepEqual(readState(f).bad, ['2.0.0']);
});

const good = (f) => writeState(f, { ...DEFAULTS, bad: ['1.2.3'] });

test('a NUL-filled main file recovers from .bak', () => {
  const f = path.join(tmpDir(), 'state.json');
  good(f);
  good(f);   // second write leaves a .bak of the first
  fs.writeFileSync(f, Buffer.alloc(64));
  const msgs = [];
  assert.deepEqual(readState(f, (m) => msgs.push(m)).bad, ['1.2.3']);
  assert.ok(msgs.length > 0, 'corruption is logged');
});

test('a truncated main file recovers from .bak', () => {
  const f = path.join(tmpDir(), 'state.json');
  good(f);
  good(f);
  fs.writeFileSync(f, '{"bad":["1.2');
  assert.deepEqual(readState(f).bad, ['1.2.3']);
});

test('both files unusable gives defaults', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f, 'x');
  fs.writeFileSync(f + '.bak', 'y');
  assert.deepEqual(readState(f), DEFAULTS);
});

test('stateDamaged tells a lost history (damaged files) from an empty one (no files)', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  assert.equal(stateDamaged(f), false, 'no file at all: a fresh install');
  fs.writeFileSync(f, 'x');
  assert.equal(stateDamaged(f), true, 'damaged, no .bak');
  fs.writeFileSync(f + '.bak', 'y');
  assert.equal(stateDamaged(f), true, 'both damaged');
  writeState(f + '.bak', { pending: null, bad: [], last: null, notified: {} });
  assert.equal(stateDamaged(f), false, 'the .bak is good: readState uses it');
  fs.rmSync(f);
  fs.writeFileSync(f + '.bak', '');
  assert.equal(stateDamaged(f), true, 'main missing, .bak damaged');
  writeState(f, { pending: null, bad: [], last: null, notified: {} });
  assert.equal(stateDamaged(f), false);
});

test('stateDamaged: a damaged main file whose .bak still holds a pending switch is damaged (the .bak is one write behind, review u1)', () => {
  const f = path.join(tmpDir(), 'state.json');
  const behind = { pending: { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' }, bad: [], last: { ok: true, from: '0.9.0', to: '1.0.0', at: 'w' }, notified: {} };
  fs.writeFileSync(f, '{ "pending": null, "last": { "ok": true, "fr');   // a power cut in the middle of the write
  fs.writeFileSync(f + '.bak', JSON.stringify(behind));
  assert.equal(readState(f).pending, null, 'readState drops the pending entry of a .bak ...');
  assert.equal(readState(f).last.to, '1.0.0', '... so its `last` names the version from before the switch');
  assert.equal(stateDamaged(f), true);
  fs.rmSync(f);
  assert.equal(stateDamaged(f), true, 'the main file gone, the same .bak');
  // a .bak without a pending entry is a usable history
  fs.writeFileSync(f, '{x');
  fs.writeFileSync(f + '.bak', JSON.stringify({ ...behind, pending: null }));
  assert.equal(stateDamaged(f), false);
  // a readable main file is used as it is, whatever the .bak holds
  writeState(f, { ...behind, pending: null, last: { ok: true, from: '1.0.0', to: '1.1.0', at: 'z' } });
  fs.writeFileSync(f + '.bak', JSON.stringify(behind));
  assert.equal(stateDamaged(f), false);
});

test('rename is retried on EPERM, then succeeds', () => {
  const f = path.join(tmpDir(), 'state.json');
  let n = 0;
  const fsImpl = { ...fs, renameSync(a, b) { n += 1; if (n < 3) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } return fs.renameSync(a, b); } };
  writeState(f, { ...DEFAULTS, bad: ['3.0.0'] }, { fsImpl, sleep: () => {} });
  assert.equal(n, 3);
  assert.deepEqual(readState(f).bad, ['3.0.0']);
});

test('rename that keeps failing throws and leaves no temp file', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  const fsImpl = { ...fs, renameSync() { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } };
  assert.throws(() => writeState(f, DEFAULTS, { fsImpl, sleep: () => {}, tries: 4 }), /locked/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('unknown keys survive updateState', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f, JSON.stringify({ lastCheckAt: 12345, bad: [] }));
  updateState(f, (s) => { s.bad.push('1.0.1'); });
  const back = readState(f);
  assert.equal(back.lastCheckAt, 12345);
  assert.deepEqual(back.bad, ['1.0.1']);
});

test('a pending entry without valid from/to is dropped and logged', () => {
  const f = path.join(tmpDir(), 'state.json');
  const msgs = [];
  for (const pending of [{}, { from: '1.0.0' }, { from: '1.0.0', to: '../x' }]) {
    fs.writeFileSync(f, JSON.stringify({ pending }));
    assert.equal(readState(f, (m) => msgs.push(m)).pending, null);
  }
  assert.equal(msgs.length, 3);
});

test('a state recovered from .bak never carries pending', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f + '.bak', JSON.stringify({ pending: { from: '1.0.0', to: '1.1.0' }, bad: ['0.9.0'] }));
  fs.writeFileSync(f, Buffer.alloc(32));
  const msgs = [];
  const s = readState(f, (m) => msgs.push(m));
  assert.equal(s.pending, null);
  assert.deepEqual(s.bad, ['0.9.0']);
  assert.ok(msgs.some((m) => m.includes('recovered from .bak - pending dropped (was 1.0.0 -> 1.1.0)')));
});

test('a read error is retried, then thrown, and never falls back to .bak', () => {
  const f = path.join(tmpDir(), 'state.json');
  fs.writeFileSync(f, JSON.stringify({ bad: [] }));
  fs.writeFileSync(f + '.bak', JSON.stringify({ bad: ['9.9.9'] }));
  let reads = 0;
  const fsImpl = { ...fs, readFileSync() { reads += 1; const e = new Error('locked'); e.code = 'EBUSY'; throw e; } };
  assert.throws(() => readState(f, null, { fsImpl, sleep: () => {}, tries: 4 }), /locked/);
  assert.equal(reads, 4);
});

test('after the rename the final file itself is opened and fsynced', () => {
  const f = path.join(tmpDir(), 'state.json');
  const calls = [];
  const fds = new Map();
  const fsImpl = {
    ...fs,
    openSync(p, flags) { const fd = fs.openSync(p, flags); fds.set(fd, path.basename(String(p))); calls.push(`open ${path.basename(String(p))} ${flags}`); return fd; },
    fsyncSync(fd) { calls.push(`fsync ${fds.get(fd)}`); return fs.fsyncSync(fd); },
    renameSync(a, b) { calls.push(`rename -> ${path.basename(String(b))}`); return fs.renameSync(a, b); },
  };
  writeState(f, { ...DEFAULTS, bad: ['4.0.0'] }, { fsImpl });
  const tmp = `state.json.${process.pid}.tmp`;
  assert.deepEqual(calls, [`open ${tmp} w`, `fsync ${tmp}`, 'rename -> state.json', 'open state.json r+', 'fsync state.json']);
  assert.deepEqual(readState(f).bad, ['4.0.0']);
});

test('a failing flush of the renamed file is logged, not thrown: the new state is already in place', () => {
  const f = path.join(tmpDir(), 'state.json');
  let n = 0;
  const fsImpl = { ...fs, fsyncSync(fd) { n += 1; if (n === 2) throw Object.assign(new Error('I/O error'), { code: 'EIO' }); return fs.fsyncSync(fd); } };
  const lines = [];
  writeState(f, { ...DEFAULTS, bad: ['5.0.0'] }, { fsImpl, sleep: () => {}, log: (m) => lines.push(m) });
  assert.deepEqual(readState(f).bad, ['5.0.0']);
  assert.match(lines.join('\n'), /written, but flushing it to disk failed \(EIO\)/);

  let opens = 0;
  const busyOpen = { ...fs, openSync(p, flags) { if (flags === 'r+' && ++opens) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.openSync(p, flags); } };
  writeState(f, { ...DEFAULTS, bad: ['6.0.0'] }, { fsImpl: busyOpen, sleep: () => {}, tries: 3 });   // no log given: still no throw
  assert.equal(opens, 3, 'retried first');
  assert.deepEqual(readState(f).bad, ['6.0.0']);
});

test('the temp file is removed when fsync throws', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  const fsImpl = { ...fs, fsyncSync() { throw new Error('disk full'); } };
  assert.throws(() => writeState(f, DEFAULTS, { fsImpl }), /disk full/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
