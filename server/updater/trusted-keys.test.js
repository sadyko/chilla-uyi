// The clinic side of the offline recovery key: a release is accepted when it is signed by the
// release key OR the recovery key the installed version carries, and by nothing else.
// Throwaway keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { makePayload, signManifest, verifyManifest } from './manifest.js';
import {
  trustedKeys, keyRing, keyFingerprint, readPublicKeyFile, releasePublicKey, PUBLIC_KEY_FILE, RECOVERY_KEY_FILE,
} from './release-key.js';
import { makeContext } from './context.js';
import { checkAndStage } from './flows.js';
import { tmpDir, keys, makeInstall, makeRelease, fakeGithub, testContext, freeTestPort } from './testkit.js';

const RELEASE = keys();
const RECOVERY = keys();
const THIRD = keys();
const pub = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
const priv = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' });
const SHA = 'a'.repeat(64);
const payload = (over = {}) => ({
  ...makePayload({ version: '1.3.0', minFrom: '1.0.0', sha256: SHA, size: 10, createdAt: '2026-12-21T00:00:00Z', notes: 'n' }),
  ...over,
});
const signed = (k, p = payload()) => JSON.stringify(signManifest(p, k.privateKey));

/** An updater folder with the given .pem files: { release, recovery } as PEM text (absent: no file). */
function keyDir(files = {}) {
  const d = tmpDir('chilla-keys-');
  if (files.release !== undefined) fs.writeFileSync(path.join(d, 'release-public-key.pem'), files.release);
  if (files.recovery !== undefined) fs.writeFileSync(path.join(d, 'recovery-public-key.pem'), files.recovery);
  return d;
}
const both = () => trustedKeys({ dir: keyDir({ release: pub(RELEASE), recovery: pub(RECOVERY) }) });
const at = (ring, raw, installedVersion = '1.2.0') => verifyManifest(raw, { publicKey: ring, installedVersion });

test('a manifest signed with the release key is accepted, and says so', () => {
  const r = at(both(), signed(RELEASE));
  assert.equal(r.ok, true);
  assert.equal(r.signedBy, 'release');
  assert.equal(r.payload.version, '1.3.0');
});

test('a manifest signed with the recovery key is accepted, and says so', () => {
  const r = at(both(), signed(RECOVERY));
  assert.equal(r.ok, true);
  assert.equal(r.signedBy, 'recovery');
});

test('a manifest signed with any third key is refused', () => {
  assert.deepEqual(at(both(), signed(THIRD)), { ok: false, reason: 'bad_signature' });
  assert.deepEqual(at(both(), signed(keys())), { ok: false, reason: 'bad_signature' });
});

test('a tampered payload is refused under either key', () => {
  for (const k of [RELEASE, RECOVERY]) {
    for (const change of [(p) => { p.version = '9.9.9'; }, (p) => { p.sha256 = 'b'.repeat(64); }, (p) => { p.min_from = '0.0.1'; },
      (p) => { p.notes = 'other'; }, (p) => { p.extra = 1; }]) {
      const doc = JSON.parse(signed(k));
      change(doc.payload);
      assert.deepEqual(at(both(), JSON.stringify(doc)), { ok: false, reason: 'bad_signature' });
    }
  }
});

test('one signature is checked: a release signature spliced onto a recovery-signed payload is refused', () => {
  const a = JSON.parse(signed(RELEASE, payload({ version: '1.3.0' })));
  const b = JSON.parse(signed(RECOVERY, payload({ version: '1.4.0' })));
  assert.equal(at(both(), JSON.stringify({ payload: b.payload, sig: a.sig })).reason, 'bad_signature');
  assert.equal(at(both(), JSON.stringify({ payload: a.payload, sig: b.sig })).reason, 'bad_signature');
});

test('no recovery-public-key.pem (a version from before the recovery key): the release key only, nothing logged', () => {
  const logs = [];
  const ring = trustedKeys({ dir: keyDir({ release: pub(RELEASE) }), log: (m) => logs.push(m) });
  assert.deepEqual(ring.keys.map((k) => k.name), ['release']);
  assert.deepEqual(logs, []);
  assert.equal(at(ring, signed(RELEASE)).signedBy, 'release');
  assert.equal(at(ring, signed(RECOVERY)).reason, 'bad_signature');
});

test('an unusable recovery-public-key.pem is left out and logged: the release key still works', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' });
  for (const [text, why] of [
    ['', /is not a public key/], ['PLACEHOLDER - npm run keygen:recovery\n', /is not a public key/],
    [priv(RECOVERY), /holds a PRIVATE key/], [rsa, /is a rsa key, not Ed25519/],
  ]) {
    const logs = [];
    const ring = trustedKeys({ dir: keyDir({ release: pub(RELEASE), recovery: text }), log: (m) => logs.push(m) });
    assert.deepEqual(ring.keys.map((k) => k.name), ['release'], String(why));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^release keys: recovery-public-key\.pem /);
    assert.match(logs[0], why);
    assert.match(logs[0], /not trusted$/);
    assert.equal(at(ring, signed(RECOVERY)).reason, 'bad_signature');
    assert.equal(at(ring, signed(RELEASE)).ok, true);
  }
});

test('a private key is never trusted as the release key either', () => {
  assert.deepEqual(readPublicKeyFile(path.join(keyDir({ release: priv(RELEASE) }), 'release-public-key.pem')), { problem: 'holds a PRIVATE key' });
  assert.equal(trustedKeys({ dir: keyDir({ release: priv(RELEASE) }) }), null);
});

test('no release key but a recovery key: only recovery-signed releases are accepted (the way back for a damaged install)', () => {
  const logs = [];
  const ring = trustedKeys({ dir: keyDir({ recovery: pub(RECOVERY) }), log: (m) => logs.push(m) });
  assert.deepEqual(ring.keys.map((k) => k.name), ['recovery']);
  assert.deepEqual(logs, ['release keys: release-public-key.pem is missing']);
  assert.equal(at(ring, signed(RECOVERY)).signedBy, 'recovery');
  assert.equal(at(ring, signed(RELEASE)).reason, 'bad_signature');
});

test('no usable key at all: null, so updates are off (no_key), as before', () => {
  assert.equal(trustedKeys({ dir: keyDir() }), null);
  assert.equal(trustedKeys({ dir: keyDir({ release: 'x', recovery: 'y' }) }), null);
  assert.equal(at(null, signed(RELEASE)).reason, 'no_key');
  assert.equal(at(keyRing([]), signed(RELEASE)).reason, 'no_key');
});

test('the same key in both files counts once, as the release key, and is logged', () => {
  const logs = [];
  const ring = trustedKeys({ dir: keyDir({ release: pub(RELEASE), recovery: pub(RELEASE) }), log: (m) => logs.push(m) });
  assert.deepEqual(ring.keys.map((k) => k.name), ['release']);
  assert.match(logs[0], /recovery-public-key\.pem is the same key as the release key/);
});

test('the ring tells its log which key verified an accepted release, and only an accepted one', () => {
  const logs = [];
  const ring = both().withLog((m) => logs.push(m));
  assert.equal(at(ring, signed(RECOVERY, payload({ version: '1.4.0' }))).ok, true);
  assert.equal(at(ring, signed(RELEASE, payload({ version: '1.5.0' }))).ok, true);
  assert.equal(at(ring, signed(THIRD)).ok, false);                       // bad_signature
  assert.equal(at(ring, signed(RELEASE), '1.3.0').reason, 'not_newer');   // verified, then refused
  assert.equal(at(ring, signed(RECOVERY, payload({ kind: 'x' }))).reason, 'malformed');
  assert.deepEqual(logs, [
    'release 1.4.0: signature verified with the recovery key',
    'release 1.5.0: signature verified with the release key',
  ]);
});

test('a log that throws never changes the answer', () => {
  const ring = both().withLog(() => { throw new Error('disk full'); });
  assert.equal(at(ring, signed(RECOVERY)).signedBy, 'recovery');
  assert.doesNotThrow(() => trustedKeys({ dir: keyDir({ release: pub(RELEASE), recovery: 'x' }), log: () => { throw new Error('x'); } }));
});

test('a ring is frozen; withLog gives the same keys with another log and leaves the first one alone', () => {
  const a = both();
  const b = a.withLog(() => {});
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.keys) && Object.isFrozen(a.keys[0]));
  assert.equal(a.log, null);
  assert.equal(typeof b.log, 'function');
  assert.deepEqual(b.keys.map((k) => k.name), ['release', 'recovery']);
  assert.ok(b.keys[1].key.equals(RECOVERY.publicKey));
  assert.throws(() => { a.keys.push({ name: 'third', key: THIRD.publicKey }); });
});

test('a single KeyObject still works as before, named the release key', () => {
  const r = at(RELEASE.publicKey, signed(RELEASE));
  assert.equal(r.ok, true);
  assert.equal(r.signedBy, 'release');
  assert.equal(at(RELEASE.publicKey, signed(RECOVERY)).reason, 'bad_signature');
});

test('the ring and the single key refuse the same garbage in the same words', () => {
  for (const raw of ['', 'not json', '[]', '{}', JSON.stringify({ payload: {}, sig: '!!' }), null]) {
    assert.deepEqual(at(both(), raw), at(RELEASE.publicKey, raw), String(raw));
  }
  for (const [installedVersion, p] of [['1.3.0', payload()], ['1.2.0', payload({ min_from: '1.2.5' })], ['bad', payload()]]) {
    assert.deepEqual(at(both(), signed(RELEASE, p), installedVersion), at(RELEASE.publicKey, signed(RELEASE, p), installedVersion));
  }
});

test('keyFingerprint: 64 hex digits, the same for a key, its PEM and its private half; different keys differ', () => {
  const f = keyFingerprint(RELEASE.publicKey);
  assert.match(f, /^[0-9a-f]{64}$/);
  assert.equal(keyFingerprint(pub(RELEASE)), f);
  assert.equal(keyFingerprint(RELEASE.privateKey), f);
  assert.notEqual(keyFingerprint(RECOVERY.publicKey), f);
});

test('this repo: the committed recovery key, once the owner made it, is Ed25519 and not the release key', (t) => {
  assert.equal(path.basename(RECOVERY_KEY_FILE), 'recovery-public-key.pem');
  assert.equal(path.dirname(RECOVERY_KEY_FILE), path.dirname(PUBLIC_KEY_FILE));
  const r = readPublicKeyFile(RECOVERY_KEY_FILE);
  if (r.missing) {
    t.diagnostic('server/updater/recovery-public-key.pem is not committed yet (npm run keygen:recovery): releases and kits are refused until it is');
    return;
  }
  assert.ok(r.key, r.problem);
  assert.equal(r.key.asymmetricKeyType, 'ed25519');
  assert.equal(r.key.equals(releasePublicKey()), false);
});

test('makeContext trusts the keys of its own version and logs to update.log which one verified', async () => {
  const ctx = makeContext({ root: tmpDir(), lockPort: await freeTestPort(), echo: false });
  assert.ok(ctx.publicKey && Array.isArray(ctx.publicKey.keys));
  assert.equal(ctx.publicKey.keys[0].name, 'release');
  assert.ok(ctx.publicKey.keys[0].key.equals(releasePublicKey()));
  assert.equal(typeof ctx.publicKey.log, 'function');
  assert.deepEqual(ctx.publicKey.keys.map((k) => k.name), fs.existsSync(RECOVERY_KEY_FILE) ? ['release', 'recovery'] : ['release']);
});

test('the update check stages a recovery-signed release, and update.log says the recovery key verified it', async () => {
  const L = makeInstall({ versions: ['1.2.0'], current: '1.2.0' });
  const gh = await fakeGithub();
  try {
    const logs = [];
    const ring = both();
    const ctx = testContext({ L, apiBase: gh.base, logs });
    ctx.publicKey = ring.withLog(ctx.log);
    gh.publish(makeRelease({ version: '1.3.0', privateKey: RECOVERY.privateKey }));
    const r = await checkAndStage(ctx, { force: true });
    assert.deepEqual(r, { action: 'staged', version: '1.3.0' });
    assert.ok(logs.includes('release 1.3.0: signature verified with the recovery key'), logs.join('\n'));

    gh.publish(makeRelease({ version: '1.4.0', privateKey: THIRD.privateKey }));
    const bad = await checkAndStage(ctx, { force: true });
    assert.equal(bad.action, 'stage_failed');
    assert.equal(bad.reason, 'bad_signature');
    assert.equal(fs.existsSync(path.join(L.versionsDir, '1.4.0')), false);
  } finally { await gh.close(); }
});
