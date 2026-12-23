// TESTKIT_LONG_TMP_V1 — tmpDir() hands out a folder's LONG name.
//
// GitHub's Windows runner keeps temp under C:\Users\RUNNER~1\..., an 8.3 short
// name. Setup refuses an install folder whose path has anything but Latin
// letters, digits and a few signs, so every setup test that built its pretend
// install under the temp folder failed there (66 of them), while passing on a
// PC whose temp path has no short names. Long names make the tests the same on
// every machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpDir } from './testkit.js';

test('tmpDir gives the long name of the folder, never an 8.3 short name', () => {
  const d = tmpDir('chilla-longname-');
  assert.equal(d, fs.realpathSync.native(d));
  assert.doesNotMatch(d, /~\d/, 'no RUNNER~1-style segment');
});
