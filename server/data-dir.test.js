import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, CODE_ROOT } from './data-dir.js';

test('without EASYMED_DATA_DIR the data folder is <code root>/data, as before', () => {
  assert.equal(getDataDir({}, path.resolve('C:\\dev\\easymed')), path.join(path.resolve('C:\\dev\\easymed'), 'data'));
  assert.ok(fs.existsSync(path.join(CODE_ROOT, 'server', 'data-dir.js')));
});

test('EASYMED_DATA_DIR wins, resolved to an absolute path', () => {
  assert.equal(getDataDir({ EASYMED_DATA_DIR: 'C:\\EasyMed-Chilla\\data' }), path.resolve('C:\\EasyMed-Chilla\\data'));
});

test('a blank EASYMED_DATA_DIR is ignored', () => {
  const root = path.resolve('C:\\dev\\easymed');
  assert.equal(getDataDir({ EASYMED_DATA_DIR: '   ' }, root), path.join(root, 'data'));
});

test('surrounding spaces and a trailing backslash are normalised', () => {
  assert.equal(getDataDir({ EASYMED_DATA_DIR: ' C:\\x\\ ' }), path.resolve('C:\\x'));
});

test('one pair of surrounding double quotes is stripped (cmd: set X="C:\\x")', () => {
  assert.equal(getDataDir({ EASYMED_DATA_DIR: ' "C:\\x\\" ' }), path.resolve('C:\\x'));
});

test('unset inside <install>\\versions\\<v> gives <install>\\data, not <v>\\data', () => {
  const install = path.resolve('C:\\EasyMed-Chilla');
  assert.equal(getDataDir({}, path.join(install, 'versions', '1.0.0')), path.join(install, 'data'));
  assert.equal(getDataDir({}, path.join(install, 'Versions', '1.0.0')), path.join(install, 'data'));
});

test('unset outside a versions folder gives <root>\\data', () => {
  const root = path.resolve('C:\\dev\\easymed');
  assert.equal(getDataDir({}, root), path.join(root, 'data'));
});

test('no server file builds a data path from its own folder (use getDataDir)', () => {
  const offenders = [];
  const re = /\b(?:join|resolve)\s*\([^)]*?['"`](?:\.{1,2}[\/\\])*data(?:['"`]|[\/\\])/s;
  // Allowed: data-dir.js itself, and updater/paths.js — it builds the installed
  // layout from an install root it is given (EASYMED_ROOT), never from its own folder.
  const allowed = new Set([
    path.join(CODE_ROOT, 'server', 'data-dir.js'),
    path.join(CODE_ROOT, 'server', 'updater', 'paths.js'),
  ]);
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (d.name !== 'node_modules') walk(p); continue; }
      if (!/\.(c|m)?js$/.test(d.name) || /\.test\.(c|m)?js$/.test(d.name) || allowed.has(p)) continue;
      if (re.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(CODE_ROOT, p));
    }
  };
  walk(path.join(CODE_ROOT, 'server'));
  assert.deepEqual(offenders, []);
});
