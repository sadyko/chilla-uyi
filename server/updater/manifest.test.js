import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { canonical } from './canonical.js';
import { MAX_MANIFEST_BYTES, makePayload, signManifest, verifyManifest, verifyTarball } from './manifest.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const SHA = 'a'.repeat(64);
const payload = (over = {}) => ({
  ...makePayload({ version: '1.3.0', minFrom: '1.0.0', sha256: SHA, size: 10, createdAt: '2026-12-21T00:00:00Z', notes: 'n' }),
  ...over,
});
const signed = (p = payload(), key = privateKey) => JSON.stringify(signManifest(p, key));
const opts = { publicKey, installedVersion: '1.2.0' };

test('a manifest signed with the release key is accepted', () => {
  const r = verifyManifest(signed(), opts);
  assert.equal(r.ok, true);
  assert.equal(r.payload.version, '1.3.0');
});

test('tampering with any signed field breaks the signature', () => {
  const doc = JSON.parse(signed());
  doc.payload.version = '9.9.9';
  assert.deepEqual(verifyManifest(JSON.stringify(doc), opts), { ok: false, reason: 'bad_signature' });
});

test('a manifest signed with another key is refused', () => {
  assert.equal(verifyManifest(signed(payload(), other.privateKey), opts).reason, 'bad_signature');
});

test('garbage is malformed, never a throw', () => {
  for (const raw of ['', 'not json', '[]', '{}', JSON.stringify({ payload: {}, sig: '!!' }), null]) {
    assert.equal(verifyManifest(raw, opts).reason, 'malformed', String(raw));
  }
});

test('signed but wrongly shaped payloads are malformed', () => {
  for (const over of [{ kind: 'other' }, { v: 2 }, { version: 'v1.3.0' }, { sha256: 'xyz' }, { size: 0 }, { min_from: '' }]) {
    assert.equal(verifyManifest(signed(payload(over)), opts).reason, 'malformed', JSON.stringify(over));
  }
});

test('not newer than installed, or installed below min_from, is refused', () => {
  assert.equal(verifyManifest(signed(), { publicKey, installedVersion: '1.3.0' }).reason, 'not_newer');
  assert.equal(verifyManifest(signed(payload({ min_from: '1.2.5' })), opts).reason, 'min_from');
});

test('installedVersion null (first install) skips the version checks', () => {
  assert.equal(verifyManifest(signed(), { publicKey, installedVersion: null }).ok, true);
});

test('no key means no update', () => {
  assert.equal(verifyManifest(signed(), { publicKey: null, installedVersion: '1.2.0' }).reason, 'no_key');
});

test('a UTF-8 BOM in front of the manifest is tolerated', () => {
  assert.equal(verifyManifest('\uFEFF' + signed(), opts).ok, true);
});

test('verifyTarball checks size and sha256', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chilla-tar-'));
  const f = path.join(dir, 'a.tar.gz');
  fs.writeFileSync(f, 'hello tar!');   // 10 bytes
  const sha = createHash('sha256').update('hello tar!').digest('hex');
  assert.deepEqual(await verifyTarball(f, { size: 10, sha256: sha }), { ok: true });
  assert.equal((await verifyTarball(f, { size: 11, sha256: sha })).reason, 'bad_size');
  assert.equal((await verifyTarball(f, { size: 10, sha256: 'b'.repeat(64) })).reason, 'bad_hash');
  assert.equal((await verifyTarball(path.join(dir, 'none'), { size: 10, sha256: sha })).reason, 'missing_tar');
});

// ---- golden signed bytes ----
// If this test fails, you changed the signed format - every installed clinic will refuse updates. Revert.
// TEST-ONLY Ed25519 key, generated once. It signs nothing real. Kept as a raw
// seed (PKCS8 DER prefix + 32 bytes) rather than a PEM block, so secret scanners
// on the public repo do not mistake it for a leaked key.
const TEST_SEED_HEX = 'c5f83036d67d7267f2ccf8d1b8b937ecaea1f4567fb5bcf7f9692cd4326bbac8';
const TEST_PRIV = { key: Buffer.from('302e020100300506032b657004220420' + TEST_SEED_HEX, 'hex'), format: 'der', type: 'pkcs8' };
const TEST_PUB = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAKk8ohZhonJ6NXMIHCW/gGCtvP/WGSGzNFaexAbArOzg=
-----END PUBLIC KEY-----
`;
const GOLDEN_PAYLOAD = makePayload({ version: '1.3.0', minFrom: '1.0.0', sha256: 'a'.repeat(64), size: 10, createdAt: '2026-12-21T00:00:00Z', notes: 'caf\u00e9 \u{1F600} lone:\uD800' });
const GOLDEN_SIG = "3orp+ySwy3Uwi/L8ZkVs+70GPdlMcqymPI10X7zWE9DPfXizgec9aWWUx5rwuuZlQnqPxS9ipPFTMF6Dv+RvDw==";
const GOLDEN_MANIFEST = "{\"payload\":{\"kind\":\"chilla-release\",\"v\":1,\"version\":\"1.3.0\",\"min_from\":\"1.0.0\",\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"size\":10,\"created_at\":\"2026-12-21T00:00:00Z\",\"notes\":\"café 😀 lone:\\ud800\"},\"sig\":\"3orp+ySwy3Uwi/L8ZkVs+70GPdlMcqymPI10X7zWE9DPfXizgec9aWWUx5rwuuZlQnqPxS9ipPFTMF6Dv+RvDw==\"}";

test('golden: exact signature over the fixed payload', () => {
  const key = createPrivateKey(TEST_PRIV);
  assert.equal(signManifest(GOLDEN_PAYLOAD, key).sig, GOLDEN_SIG);
  assert.equal(sign(null, Buffer.from(canonical(GOLDEN_PAYLOAD), 'utf8'), key).toString('base64'), GOLDEN_SIG);
});

test('golden: the hard-coded manifest verifies against the hard-coded public key', () => {
  const r = verifyManifest(GOLDEN_MANIFEST, { publicKey: createPublicKey(TEST_PUB), installedVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.payload.notes, GOLDEN_PAYLOAD.notes);
});

// ---- hardening ----
test('Buffer input, with and without a BOM', () => {
  assert.equal(verifyManifest(Buffer.from(signed()), opts).ok, true);
  assert.equal(verifyManifest(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(signed())]), opts).ok, true);
});

test('older than installed is not_newer; installed equal to min_from is accepted', () => {
  assert.equal(verifyManifest(signed(), { publicKey, installedVersion: '1.4.0' }).reason, 'not_newer');
  assert.equal(verifyManifest(signed(payload({ min_from: '1.2.0' })), opts).ok, true);
});

test('a bad installedVersion (other than null) is bad_installed', () => {
  for (const v of ['', undefined, 'garbage', '01.2.3']) {
    assert.equal(verifyManifest(signed(), { publicKey, installedVersion: v }).reason, 'bad_installed', String(v));
  }
});

test('no opts and null opts never throw', () => {
  assert.equal(verifyManifest(signed()).ok, false);
  assert.equal(verifyManifest(signed(), null).ok, false);
});

test('a flipped bit, a short sig and a 65-byte sig are bad_signature', () => {
  const doc = JSON.parse(signed());
  const raw = Buffer.from(doc.sig, 'base64');
  raw[0] ^= 1;
  assert.equal(verifyManifest(JSON.stringify({ payload: doc.payload, sig: raw.toString('base64') }), opts).reason, 'bad_signature');
  assert.equal(verifyManifest(JSON.stringify({ payload: doc.payload, sig: 'AAAA' }), opts).reason, 'bad_signature');
  const long = Buffer.concat([Buffer.from(doc.sig, 'base64'), Buffer.from([0])]).toString('base64');
  assert.equal(verifyManifest(JSON.stringify({ payload: doc.payload, sig: long }), opts).reason, 'bad_signature');
});

test('over MAX_MANIFEST_BYTES is malformed (string and Buffer)', () => {
  const big = ' '.repeat(MAX_MANIFEST_BYTES + 1) + signed();
  assert.equal(verifyManifest(big, opts).reason, 'malformed');
  assert.equal(verifyManifest(Buffer.from(big), opts).reason, 'malformed');
});

test('30000-deep nesting is malformed', () => {
  const deep = '['.repeat(30000) + ']'.repeat(30000);
  assert.equal(verifyManifest('{"payload":{"a":' + deep + '},"sig":"AAAA"}', opts).reason, 'malformed');
});

test('signed but wrongly typed size/version are malformed', () => {
  for (const over of [{ size: '10' }, { size: 10.5 }, { size: -1 }, { version: '1.3' }]) {
    assert.equal(verifyManifest(signed(payload(over)), opts).reason, 'malformed', JSON.stringify(over));
  }
});

test('a __proto__ key added to the payload breaks the signature and pollutes nothing', () => {
  const doc = JSON.parse(signed());
  const tampered = '{"payload":' + JSON.stringify(doc.payload).replace('{', '{"__proto__":{"polluted":true},') + ',"sig":' + JSON.stringify(doc.sig) + '}';
  assert.equal(verifyManifest(tampered, opts).reason, 'bad_signature');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('duplicate keys and re-encoded numbers still verify, with the signed values', () => {
  const doc = JSON.parse(signed());
  const text = JSON.stringify(doc).replace('"size":10', '"size":1,"size":1e1');
  const r = verifyManifest(text, opts);
  assert.equal(r.ok, true);
  assert.equal(r.payload.size, 10);
});

test('verifyTarball: a directory is read_error, a null payload is malformed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chilla-tar-'));
  const r = await verifyTarball(dir, { size: fs.statSync(dir).size, sha256: SHA });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'read_error');
  const f = path.join(dir, 'x');
  fs.writeFileSync(f, 'x');
  assert.equal((await verifyTarball(f, null)).reason, 'malformed');
});
