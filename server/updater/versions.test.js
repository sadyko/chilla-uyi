import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isPlainVersion, sortVersionsDesc } from './versions.js';

test('compareVersions compares numerically per segment', () => {
  assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
  assert.equal(compareVersions('2.9.0', '2.10.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
});

test('isPlainVersion accepts only X.Y.Z', () => {
  for (const ok of ['0.1.0', '1.2.3', '10.20.30']) assert.equal(isPlainVersion(ok), true, ok);
  for (const bad of ['v1.2.3', '1.2', '1.2.3-rc', '', null, undefined, '1.2.3.4', ' 1.2.3']) {
    assert.equal(isPlainVersion(bad), false, String(bad));
  }
});

test('sortVersionsDesc: newest first, non-versions dropped', () => {
  assert.deepEqual(sortVersionsDesc(['1.0.0', '1.10.0', 'x', '1.2.0', '1.2.0.tmp']), ['1.10.0', '1.2.0', '1.0.0']);
});

test('hardened version rules', () => {
  for (const bad of ['01.2.3', '1.2.3\n', '\uFF11.2.3', '12345.0.0', '1.02.3']) {
    assert.equal(isPlainVersion(bad), false, JSON.stringify(bad));
  }
  assert.equal(compareVersions('10.0.0', '9.99.99'), 1);
  assert.equal(compareVersions('0x10.0.0', '1.0.0'), -1);
  assert.equal(compareVersions('1e3.0.0', '1.0.0'), -1);
  assert.deepEqual(sortVersionsDesc(['1.0.0-bad', '1.0.0.tmp', '1.0.0']), ['1.0.0']);
});
