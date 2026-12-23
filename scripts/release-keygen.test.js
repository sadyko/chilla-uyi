// The one-time key commands, with temp paths only: never the real %USERPROFILE%\.chilla-release
// and never the repo's own .pem files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeKeyPair, fingerprintOf, defaultFiles, parseKeygenArgs, afterText } from './release-keygen.mjs';
import { keyFingerprint, readPublicKeyFile } from '../server/updater/release-key.js';
import { tmpDir, keys } from '../server/updater/testkit.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const SCRIPT = path.join(HERE, 'release-keygen.mjs');

/** A pretend repo and a pretend USB stick. */
function places() {
  const repo = tmpDir('chilla-kgrepo-');
  fs.mkdirSync(path.join(repo, 'server', 'updater'), { recursive: true });
  const usb = tmpDir('chilla-kgusb-');
  return { repo, usb, pub: path.join(repo, 'server', 'updater', 'recovery-public-key.pem'), priv: path.join(usb, 'chilla-recovery.key') };
}

test('defaults: the recovery key goes to %USERPROFILE%\\.chilla-release\\recovery.key and server/updater/recovery-public-key.pem', () => {
  const home = path.join('C:', 'Users', 'someone');
  assert.deepEqual(defaultFiles('recovery', { home, repo: 'R' }), {
    privateFile: path.join(home, '.chilla-release', 'recovery.key'), publicFile: path.join('R', 'server', 'updater', 'recovery-public-key.pem'),
  });
  assert.deepEqual(defaultFiles('release', { home, repo: 'R' }), {
    privateFile: path.join(home, '.chilla-release', 'release.key'), publicFile: path.join('R', 'server', 'updater', 'release-public-key.pem'),
  });
  // the defaults of the real command point at the real places, so tests never run it without paths
  const real = parseKeygenArgs(['--recovery']);
  assert.equal(real.privateFile, path.join(os.homedir(), '.chilla-release', 'recovery.key'));
  assert.equal(real.publicFile, path.join(REPO, 'server', 'updater', 'recovery-public-key.pem'));
  assert.equal(real.privateGiven, false);
});

test('makeKeyPair writes a working Ed25519 pair: a PKCS8 private file and a public .pem the updater trusts', () => {
  const p = places();
  const r = makeKeyPair({ kind: 'recovery', privateFile: p.priv, publicFile: p.pub, repo: p.repo });
  const pk = createPrivateKey(fs.readFileSync(p.priv, 'utf8'));
  assert.equal(pk.asymmetricKeyType, 'ed25519');
  const pub = readPublicKeyFile(p.pub);
  assert.ok(pub.key.equals(createPublicKey(pk)));
  assert.equal(r.fingerprint, keyFingerprint(pub.key));
  assert.doesNotMatch(fs.readFileSync(p.pub, 'utf8'), /PRIVATE/);
});

test('makeKeyPair never overwrites, and checks both files before it writes either', () => {
  const p = places();
  fs.writeFileSync(p.pub, 'the committed key');
  assert.throws(() => makeKeyPair({ kind: 'recovery', privateFile: p.priv, publicFile: p.pub, repo: p.repo }), /Refusing: .*already exists/);
  assert.equal(fs.existsSync(p.priv), false, 'no private key written');
  assert.equal(fs.readFileSync(p.pub, 'utf8'), 'the committed key');
  const q = places();
  fs.writeFileSync(q.priv, 'the stick already holds a key');
  assert.throws(() => makeKeyPair({ kind: 'recovery', privateFile: q.priv, publicFile: q.pub, repo: q.repo }), /already exists/);
  assert.equal(fs.existsSync(q.pub), false);
  assert.equal(fs.readFileSync(q.priv, 'utf8'), 'the stick already holds a key');
});

test('makeKeyPair refuses a private key inside the repository (it could be committed) and one file for both', () => {
  const p = places();
  for (const inside of [path.join(p.repo, 'recovery.key'), path.join(p.repo, 'server', 'updater', 'x.key'), p.repo.toUpperCase() + path.sep + 'r.key']) {
    if (process.platform !== 'win32' && inside.startsWith(p.repo.toUpperCase())) continue;
    assert.throws(() => makeKeyPair({ kind: 'recovery', privateFile: inside, publicFile: p.pub, repo: p.repo }), /is inside the repository/, inside);
  }
  assert.equal(fs.existsSync(p.pub), false);
  assert.throws(() => makeKeyPair({ kind: 'recovery', privateFile: p.priv, publicFile: p.priv, repo: p.repo }), /cannot be the same file/);
  assert.throws(() => makeKeyPair({ kind: 'other', privateFile: p.priv, publicFile: p.pub, repo: p.repo }), /unknown key kind/);
});

test('the command never prints the private key, and tells the owner to take it offline', () => {
  const p = places();
  const r = spawnSync(process.execPath, [SCRIPT, '--recovery', '--private', p.priv, '--public', p.pub], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout + r.stderr;
  const pem = fs.readFileSync(p.priv, 'utf8');
  const der = createPrivateKey(pem).export({ type: 'pkcs8', format: 'der' });
  assert.doesNotMatch(out, /PRIVATE KEY/);
  for (const line of pem.split(/\r?\n/).filter((l) => l && !l.startsWith('-----'))) assert.ok(!out.includes(line), 'a line of the private PEM');
  assert.ok(!out.includes(der.subarray(16).toString('base64')), 'the seed, base64');
  assert.ok(!out.includes(der.subarray(16).toString('hex')), 'the seed, hex');
  assert.match(out, /NOT a GitHub secret and never goes to CI/);
  assert.match(out, /USB stick/);
  assert.match(out, /delete it/);
  assert.match(out, /commit this file/);
  assert.ok(out.includes(keyFingerprint(readPublicKeyFile(p.pub).key)), 'the fingerprint is printed');

  const again = spawnSync(process.execPath, [SCRIPT, '--recovery', '--private', p.priv, '--public', p.pub], { encoding: 'utf8', timeout: 30000 });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /Refusing: .*already exists/);
  assert.equal(fs.readFileSync(p.priv, 'utf8'), pem, 'the key on the stick is untouched');
});

test('--fingerprint: of a public file, or of the public half of a private file, without showing the key', () => {
  const p = places();
  makeKeyPair({ kind: 'recovery', privateFile: p.priv, publicFile: p.pub, repo: p.repo });
  const want = keyFingerprint(readPublicKeyFile(p.pub).key);
  assert.deepEqual(fingerprintOf(p.pub, { repo: p.repo }), { fingerprint: want, private: false, is: 'server/updater/recovery-public-key.pem' });
  assert.deepEqual(fingerprintOf(p.priv, { repo: p.repo }), { fingerprint: want, private: true, is: 'server/updater/recovery-public-key.pem' });
  const other = path.join(p.usb, 'other.pem');
  fs.writeFileSync(other, keys().publicKey.export({ type: 'spki', format: 'pem' }));
  assert.equal(fingerprintOf(other, { repo: p.repo }).is, null);
  assert.throws(() => fingerprintOf(path.join(p.usb, 'absent.key')), /cannot read/);
  fs.writeFileSync(other, 'garbage');
  assert.throws(() => fingerprintOf(other), /is not a public key/);

  const r = spawnSync(process.execPath, [SCRIPT, '--fingerprint', p.priv], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(want));
  assert.match(r.stdout, /the key itself is not shown/);
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE KEY/);
  const seed = createPrivateKey(fs.readFileSync(p.priv, 'utf8')).export({ type: 'pkcs8', format: 'der' }).subarray(16);
  assert.ok(!r.stdout.includes(seed.toString('hex')) && !r.stdout.includes(seed.toString('base64')));
});

test('parseKeygenArgs: unknown or incomplete arguments are refused before anything is made', () => {
  assert.match(parseKeygenArgs(['--recover']).problem, /unknown argument --recover/);
  assert.match(parseKeygenArgs(['--recovery', '--private']).problem, /--private needs a file/);
  assert.match(parseKeygenArgs(['--fingerprint']).problem, /needs a file/);
  assert.match(parseKeygenArgs(['--fingerprint', 'a', '--recovery']).problem, /one file and nothing else/);
  assert.deepEqual(parseKeygenArgs(['--fingerprint', 'a.pem']), { mode: 'fingerprint', file: 'a.pem' });
  const r = parseKeygenArgs(['--recovery', '--private', 'E:\\chilla-recovery.key']);
  assert.equal(r.privateFile, 'E:\\chilla-recovery.key');
  assert.equal(r.privateGiven, true);
  const bad = spawnSync(process.execPath, [SCRIPT, '--recover'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown argument/);
});

test('afterText: the release key goes to the GitHub secret; the recovery key never does', () => {
  const r = { privateFile: 'P', publicFile: 'Q', fingerprint: 'f'.repeat(64) };
  assert.match(afterText('release', r), /GitHub secret CHILLA_RELEASE_KEY/);
  const rec = afterText('recovery', r);
  assert.match(rec, /NOT a GitHub secret/);
  assert.match(rec, /del "P"/);
  assert.match(afterText('recovery', r, { privateGiven: true }), /If that is not already the USB stick/);
});

// KEYGEN_DRIVE_ROOT_V1 — the owner writes the key straight onto a USB stick, so
// its folder is the root of a drive (E:\). On Windows, Node's recursive mkdir of
// a drive root fails with EPERM even though the folder is there, and the very
// first real run stopped: «EPERM: operation not permitted, mkdir 'E:\'». Here
// mkdir of an existing folder fails the same way; the key must still be written.
test('makeKeyPair writes onto the root of a drive: it does not mkdir a folder that exists', () => {
  const p = places();
  const realMkdir = fs.mkdirSync;
  fs.mkdirSync = (dir, opts) => {
    if (fs.existsSync(dir)) { const e = new Error(`EPERM: operation not permitted, mkdir '${dir}'`); e.code = 'EPERM'; throw e; }
    return realMkdir(dir, opts);
  };
  let r;
  try { r = makeKeyPair({ kind: 'recovery', privateFile: p.priv, publicFile: p.pub, repo: p.repo }); }
  finally { fs.mkdirSync = realMkdir; }
  assert.ok(fs.existsSync(p.priv) && fs.existsSync(p.pub));
  assert.equal(r.fingerprint, keyFingerprint(readPublicKeyFile(p.pub).key));
});

test('makeKeyPair still creates a missing folder for the key', () => {
  const p = places();
  const priv = path.join(p.usb, 'chilla', 'keys', 'chilla-recovery.key');
  makeKeyPair({ kind: 'recovery', privateFile: priv, publicFile: p.pub, repo: p.repo });
  assert.ok(fs.existsSync(priv));
});
