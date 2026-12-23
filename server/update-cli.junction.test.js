// The launcher starts the update tool through the `current` junction
// (current\server\update-cli.js). Node resolves the junction in import.meta.url
// but not in process.argv[1], so a plain path comparison decides "not run
// directly" and the tool silently does nothing: no switch, no rollback, ever.
// These tests start the real files through a real junction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function viaJunction(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-junction-'));
  const link = path.join(dir, 'current');
  fs.symlinkSync(repo, link, 'junction');
  t.after(() => { fs.unlinkSync(link); fs.rmSync(dir, { recursive: true, force: true }); });
  return link;
}

function run(file, args, cwd) {
  const env = { ...process.env };
  delete env.EASYMED_ROOT;
  delete env.EASYMED_DATA_DIR;
  return spawnSync(process.execPath, [file, ...args], { cwd, env, encoding: 'utf8', timeout: 30000 });
}

test('update-cli started through a junction runs its command', (t) => {
  const link = viaJunction(t);
  const r = run(path.join(link, 'server', 'update-cli.js'), ['status'], path.dirname(link));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /EASYMED_ROOT is not set/);
});

test('update-cli started through a junction by a relative path, as the launcher does', (t) => {
  const link = viaJunction(t);
  const r = run(path.join('current', 'server', 'update-cli.js'), ['status'], path.dirname(link));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /EASYMED_ROOT is not set/);
});

test('update-cli started in a different letter case still runs', { skip: process.platform !== 'win32' }, (t) => {
  const link = viaJunction(t);
  const r = run(path.join(link.toUpperCase(), 'server', 'update-cli.js'), ['status'], path.dirname(link));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /EASYMED_ROOT is not set/);
});

test('update-cli imported as a module does not run', async () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `await import(${JSON.stringify(new URL('./update-cli.js', import.meta.url).href)}); console.log('imported');`],
  { encoding: 'utf8', timeout: 30000, env: { ...process.env, EASYMED_ROOT: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'imported');
});

// setup.mjs is never started here: run directly, it installs for real. Its
// check is the same function, tested on its own below.
test('isRunDirectly: a path through a junction is the file itself', async (t) => {
  const { isRunDirectly } = await import('./updater/run-directly.js');
  const link = viaJunction(t);
  const self = new URL('./update-cli.js', import.meta.url).href;
  assert.equal(isRunDirectly(path.join(link, 'server', 'update-cli.js'), self), true);
  assert.equal(isRunDirectly(path.join(repo, 'server', 'update-cli.js'), self), true);
  assert.equal(isRunDirectly(path.join(link, 'server', 'index.js'), self), false);
  assert.equal(isRunDirectly(undefined, self), false);
  assert.equal(isRunDirectly(path.join(link, 'server', 'no-such-file.js'), self), false);
});

test('setup.mjs and update-cli.js decide "run directly" with isRunDirectly', () => {
  for (const f of ['server/update-cli.js', 'install/setup/setup.mjs']) {
    const src = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.match(src, /import \{ isRunDirectly \} from '\.\/updater\/run-directly\.js';/, f);
    assert.match(src, /^if \(isRunDirectly\(process\.argv\[1\], import\.meta\.url\)\)/m, f);
    assert.doesNotMatch(src, /path\.resolve\(process\.argv\[1\]\) ===/, f);
  }
});
