import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildKit, checkKitOut, KIT_FILES, KIT_MARK } from './make-setup.mjs';
import { tmpDir, keys } from '../server/updater/testkit.js';

const UPD = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'server', 'updater');
const pem = (k) => k.export({ type: 'spki', format: 'pem' });

/**
 * A copy of server/updater with throwaway public keys (the repo's recovery key is made by the
 * owner, later). keys: { release, recovery } as PEM text, or null to leave that file out.
 */
function updaterCopy({ release = pem(keys().publicKey), recovery = pem(keys().publicKey), extra = {} } = {}) {
  const d = tmpDir('chilla-kitupd-');
  for (const f of fs.readdirSync(UPD)) if (f.endsWith('.js')) fs.copyFileSync(path.join(UPD, f), path.join(d, f));
  if (release !== null) fs.writeFileSync(path.join(d, 'release-public-key.pem'), release);
  if (recovery !== null) fs.writeFileSync(path.join(d, 'recovery-public-key.pem'), recovery);
  for (const [name, text] of Object.entries(extra)) fs.writeFileSync(path.join(d, name), text);
  return d;
}
const kit = (out, o) => buildKit(out, { updaterDir: updaterCopy(o) });

test('the kit: the setup files, the updater without tests or testkit, both public keys, setup.cmd in CRLF', () => {
  const out = kit(path.join(tmpDir('chilla-kit-'), 'chilla-setup'));
  assert.deepEqual(fs.readdirSync(out).sort(), [...KIT_FILES, KIT_MARK].sort());
  const upd = fs.readdirSync(path.join(out, 'updater'));
  assert.ok(upd.includes('release-public-key.pem'));
  assert.ok(upd.includes('recovery-public-key.pem'));
  assert.ok(upd.includes('apply.js') && upd.includes('db-copy.js'));
  assert.deepEqual(upd.filter((f) => f.endsWith('.test.js') || f === 'testkit.js'), []);
  assert.deepEqual(upd.filter((f) => !f.endsWith('.js') && f !== 'release-public-key.pem' && f !== 'recovery-public-key.pem'), []);
  const cmd = fs.readFileSync(path.join(out, 'setup.cmd'), 'utf8');
  assert.ok(!/[^\r]\n/.test(cmd), 'every line of setup.cmd ends in CRLF');
  assert.match(cmd, /--use-system-ca "%~dp0setup\.mjs" "%ROOT%" %NODEARGS%/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')), { private: true, type: 'module' });
  const readme = fs.readFileSync(path.join(out, 'README.txt'), 'utf8');
  assert.match(readme, /set HTTPS_PROXY=/);
  assert.match(readme, /NODE_USE_ENV_PROXY 1/);
});

test('the kit imports cleanly with no node_modules: nothing it loads needs better-sqlite3', () => {
  const out = kit(path.join(tmpDir('chilla-kit-'), 'chilla-setup'));
  const script = [
    "import { createRequire } from 'node:module';",
    "await import('./updater/apply.js');",
    "await import('./updater/flows.js');",
    "await import('./setup-lib.mjs');",
    "await import('./setup-core.mjs');",
    "await import('./setup.mjs');",   // its main() runs only when it is the entry script
    "const cache = Object.keys(createRequire(process.cwd() + '/').cache);",
    "if (cache.some((k) => /better-sqlite3/i.test(k))) { console.log('better-sqlite3 was loaded'); process.exit(1); }",
    "console.log('imports ok');",
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: out, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.stdout.trim(), 'imports ok');
});

test('--out: an earlier kit is replaced; an absent or empty folder is used', () => {
  const base = tmpDir('chilla-kitout-');
  const out = path.join(base, 'kit');
  kit(out);
  fs.writeFileSync(path.join(out, 'setup.mjs'), 'stale');
  kit(out);   // an earlier kit: replaced whole
  assert.notEqual(fs.readFileSync(path.join(out, 'setup.mjs'), 'utf8'), 'stale');
  fs.mkdirSync(path.join(base, 'empty'));
  assert.equal(checkKitOut(path.join(base, 'empty')), path.join(base, 'empty'));
  assert.equal(checkKitOut(path.join(base, 'absent')), path.join(base, 'absent'));
});

test('--out is refused for a drive root by its path alone (checkKitOut never deletes anything)', () => {
  assert.throws(() => checkKitOut('C:\\'), /is a drive root/);
  assert.throws(() => checkKitOut('\\\\server\\share\\'), /is a drive root/);
});

test('--out: the mark first, then nothing but kit files all the way down (.git, data\\, a database, a link, a stray file)', () => {
  const marked = (d) => fs.writeFileSync(path.join(d, KIT_MARK), '');
  const cases = [
    ['no mark', (d) => { fs.writeFileSync(path.join(d, 'notes.txt'), 'keep me'); }, /was not made by make-setup/],
    ['no mark, data', (d) => { fs.mkdirSync(path.join(d, 'data')); fs.writeFileSync(path.join(d, 'data', 'x.txt'), 'x'); }, /was not made by make-setup/],
    ['git', (d) => { marked(d); fs.mkdirSync(path.join(d, '.git')); }, /\.git, which is not part of a kit/],
    ['data', (d) => { marked(d); fs.mkdirSync(path.join(d, 'data')); }, /data, which is not part of a kit/],
    ['db in updater', (d) => { marked(d); fs.mkdirSync(path.join(d, 'updater')); fs.writeFileSync(path.join(d, 'updater', 'easymed.db-wal'), 'x'); },
      /updater[\\/]easymed\.db-wal, which is not part of a kit/],
    ['a folder in updater', (d) => { marked(d); fs.mkdirSync(path.join(d, 'updater', 'backups'), { recursive: true }); }, /updater[\\/]backups, which is not part of a kit/],
    ['a kit name as a folder', (d) => { marked(d); fs.mkdirSync(path.join(d, 'setup.mjs')); }, /setup\.mjs, which is not part of a kit/],
    ['extra', (d) => { marked(d); fs.writeFileSync(path.join(d, 'notes.txt'), 'keep me'); }, /holds .*notes\.txt, which is not part of a kit/],
    ['link', (d) => { marked(d); fs.symlinkSync(tmpDir('chilla-kitlink-'), path.join(d, 'updater'), 'junction'); }, /updater \(a link or a special file\), which is not part of a kit/],
    ['link in updater', (d) => { marked(d); fs.mkdirSync(path.join(d, 'updater')); fs.symlinkSync(tmpDir('chilla-kitlink-'), path.join(d, 'updater', 'x.js'), 'junction'); },
      /x\.js \(a link or a special file\)/],
  ];
  // an earlier kit's own files are fine
  const ok = tmpDir('chilla-kitout-');
  marked(ok);
  fs.mkdirSync(path.join(ok, 'updater'));
  for (const f of ['apply.js', 'release-public-key.pem', 'recovery-public-key.pem']) fs.writeFileSync(path.join(ok, 'updater', f), 'x');
  for (const f of ['setup.cmd', 'README.txt']) fs.writeFileSync(path.join(ok, f), 'x');
  assert.equal(checkKitOut(ok), ok);
  for (const [name, prep, re] of cases) {
    const d = tmpDir('chilla-kitout-');
    prep(d);
    assert.throws(() => checkKitOut(d), re, name);
  }
  // buildKit goes through the same check: the folder is left as it was
  const d = tmpDir('chilla-kitout-');
  fs.writeFileSync(path.join(d, 'notes.txt'), 'keep me');
  assert.throws(() => buildKit(d), /was not made by make-setup/);
  assert.equal(fs.readFileSync(path.join(d, 'notes.txt'), 'utf8'), 'keep me');
  const file = path.join(tmpDir('chilla-kitout-'), 'a-file');
  fs.writeFileSync(file, 'x');
  assert.throws(() => checkKitOut(file), /is not a plain folder/);
});

test('the kit carries both public keys, byte for byte, and no other key file of the updater folder', () => {
  const release = pem(keys().publicKey);
  const recovery = pem(keys().publicKey);
  const out = kit(path.join(tmpDir('chilla-kit-'), 'chilla-setup'), {
    release, recovery, extra: { 'recovery.key': 'not a kit file', 'recovery-private.pem': 'not a kit file', 'notes.txt': 'x' },
  });
  const upd = path.join(out, 'updater');
  assert.equal(fs.readFileSync(path.join(upd, 'release-public-key.pem'), 'utf8'), release);
  assert.equal(fs.readFileSync(path.join(upd, 'recovery-public-key.pem'), 'utf8'), recovery);
  for (const f of ['recovery.key', 'recovery-private.pem', 'notes.txt']) assert.equal(fs.existsSync(path.join(upd, f)), false, f);
  assert.deepEqual(fs.readdirSync(upd).filter((f) => /\.(pem|key)$/i.test(f)).sort(), ['recovery-public-key.pem', 'release-public-key.pem']);
});

test('no kit without the recovery key, with a private key in a .pem, or with one key twice; the folder is left as it was', () => {
  const priv = keys().privateKey.export({ type: 'pkcs8', format: 'pem' });
  const same = pem(keys().publicKey);
  const cases = [
    [{ recovery: null }, /recovery-public-key\.pem is missing\. Every release and setup kit must carry the offline recovery key: make it once with npm run keygen:recovery/],
    [{ release: null }, /release-public-key\.pem is missing/],
    [{ recovery: priv }, /recovery-public-key\.pem holds a PRIVATE key/],
    [{ release: priv }, /release-public-key\.pem holds a PRIVATE key/],
    [{ recovery: 'PLACEHOLDER' }, /recovery-public-key\.pem is not a public key/],
    [{ release: same, recovery: same }, /is the same key as/],
  ];
  for (const [o, re] of cases) {
    const base = tmpDir('chilla-kitout-');
    const out = path.join(base, 'kit');
    kit(out);   // an earlier kit, still there after the refusal
    const before = fs.readdirSync(path.join(out, 'updater')).sort();
    assert.throws(() => kit(out, o), re, JSON.stringify(Object.keys(o)));
    assert.deepEqual(fs.readdirSync(path.join(out, 'updater')).sort(), before);
  }
});

test('this repo: a kit is built only once the owner has committed the recovery key', (t) => {
  const has = fs.existsSync(path.join(UPD, 'recovery-public-key.pem'));
  const out = path.join(tmpDir('chilla-kit-'), 'chilla-setup');
  if (!has) {
    assert.throws(() => buildKit(out), /recovery-public-key\.pem is missing/);
    t.diagnostic('server/updater/recovery-public-key.pem is not committed yet: make-setup refuses (expected until npm run keygen:recovery)');
    return;
  }
  buildKit(out);
  assert.ok(fs.existsSync(path.join(out, 'updater', 'recovery-public-key.pem')));
});
