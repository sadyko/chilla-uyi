// APP_VERSION_V1 — «Версия X»: the running version is the `version` in the code
// folder's own package.json (installed, the code runs from versions\<v>\).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODE_ROOT } from '../../data-dir.js';
import { APP_VERSION, readVersion, appVersion } from './app-version.js';

const PKG = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8')).version;

function codeRootWith(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-version-'));
  if (text != null) fs.writeFileSync(path.join(dir, 'package.json'), text);
  return dir;
}

test('the version is read from the code folder package.json, once, at load', () => {
  assert.equal(typeof PKG, 'string');
  assert.equal(APP_VERSION, PKG);
  assert.equal(readVersion(), PKG);
});

test('app_version answers { version } and ignores args and the caller', () => {
  assert.deepEqual(appVersion({}, {}, { id: 1, role: 'admin' }), { version: PKG });
  assert.deepEqual(appVersion({}, { version: '0.0.1' }, { id: 7, role: 'cashier' }), { version: PKG });
});

test('another code folder: its own package.json, never the data folder', () => {
  const dir = codeRootWith(JSON.stringify({ name: 'x', version: ' 9.8.7 ' }));
  try { assert.equal(readVersion(dir), '9.8.7'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no package.json, broken JSON or no version string: null, no crash', () => {
  for (const text of [null, '{ not json', JSON.stringify({ name: 'x' }), JSON.stringify({ version: 130 }), JSON.stringify({ version: '  ' })]) {
    const dir = codeRootWith(text);
    try { assert.equal(readVersion(dir), null, String(text)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
