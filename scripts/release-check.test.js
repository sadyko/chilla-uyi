import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  releaseProblem, minFromProblem, bumpPackageJson, bumpLock, keyFilesProblem, readRepoKeys, newKeyProblem, normalizeFingerprint,
  keyChangeConfig, withKeyChange, parseReleaseArgs,
} from './release-check.mjs';
import { keys, tmpDir } from '../server/updater/testkit.js';
import { keyFingerprint } from '../server/updater/release-key.js';

const ok = { requested: '1.3.0', current: '1.2.0', minFrom: '1.0.0', branch: 'main', dirty: false, behind: 0 };
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('a clean main and a newer version can be released', () => {
  assert.equal(releaseProblem(ok), null);
});

test('each blocker is named in plain words', () => {
  assert.match(releaseProblem({ ...ok, requested: 'v1.3.0' }), /X\.Y\.Z/);
  assert.match(releaseProblem({ ...ok, requested: '1.2.0' }), /not newer/);
  assert.match(releaseProblem({ ...ok, branch: 'feature' }), /from main/);
  assert.match(releaseProblem({ ...ok, dirty: true }), /commit or stash/);
  assert.match(releaseProblem({ ...ok, behind: 2 }), /git pull/);
});

test('a release below release.config.json min_from is refused: a clinic installed on it could never update (review item 5)', () => {
  const low = releaseProblem({ ...ok, requested: '0.2.0', current: '0.1.0', minFrom: '1.0.0' });
  assert.equal(low, '0.2.0 is lower than min_from 1.0.0 in release.config.json: a clinic that installs 0.2.0 could never update '
    + 'to a later release (each one accepts only 1.0.0 or newer). Release 1.0.0 or newer, or, if 0.2.0 is right, lower min_from '
    + 'to 0.2.0 or below in release.config.json (min_from must never be higher than the version released)');
  // min_from higher than the version released: the same rule, whichever was changed
  assert.match(releaseProblem({ ...ok, requested: '1.3.0', minFrom: '1.4.0' }), /^1\.3\.0 is lower than min_from 1\.4\.0/);
  assert.equal(releaseProblem({ ...ok, requested: '1.0.0', current: '0.1.0', minFrom: '1.0.0' }), null, 'equal is fine');
  assert.equal(releaseProblem({ ...ok, requested: '1.3.0', minFrom: '1.3.0' }), null);
  assert.match(releaseProblem({ ...ok, minFrom: undefined }), /release\.config\.json needs "min_from": "X\.Y\.Z" \(got ""\)/);
  assert.match(releaseProblem({ ...ok, minFrom: 'v1.0' }), /needs "min_from"/);
  assert.equal(minFromProblem('1.10.0', '1.9.0'), null, 'compared as versions, not as text');
  assert.match(minFromProblem('1.9.0', '1.10.0'), /lower than min_from 1\.10\.0/);
});

test('this repo: the next release must be at least release.config.json min_from (package.json is still below it)', () => {
  const minFrom = JSON.parse(fs.readFileSync(path.join(REPO, 'release.config.json'), 'utf8')).min_from;
  const current = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
  assert.equal(minFromProblem(minFrom, minFrom), null);
  if (current === '0.1.0') assert.match(releaseProblem({ ...ok, current, requested: '0.2.0', minFrom }), /lower than min_from/);
});

test('bumpPackageJson changes only the version and keeps line endings', () => {
  assert.equal(bumpPackageJson('{\n  "name": "easymed-chilla",\n  "version": "1.2.0"\n}\n', '1.3.0'),
    '{\n  "name": "easymed-chilla",\n  "version": "1.3.0"\n}\n');
  assert.equal(bumpPackageJson('{\r\n  "version": "1.2.0"\r\n}\r\n', '1.3.0'), '{\r\n  "version": "1.3.0"\r\n}\r\n');
});

test('bumpLock changes the root version only', () => {
  const lock = JSON.parse(bumpLock(JSON.stringify({
    name: 'easymed-chilla', version: '1.2.0', lockfileVersion: 3,
    packages: { '': { name: 'easymed-chilla', version: '1.2.0' }, 'node_modules/x': { version: '9.9.9' } },
  }), '1.3.0'));
  assert.equal(lock.version, '1.3.0');
  assert.equal(lock.packages[''].version, '1.3.0');
  assert.equal(lock.packages['node_modules/x'].version, '9.9.9');
});

// ---------------------------------------------------------------- the release keys (throwaway keys)
const A = keys();
const B = keys();
const pemOf = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });

function repoWith({ release, recovery }) {
  const r = tmpDir('chilla-keysrepo-');
  fs.mkdirSync(path.join(r, 'server', 'updater'), { recursive: true });
  if (release !== undefined) fs.writeFileSync(path.join(r, 'server', 'updater', 'release-public-key.pem'), release);
  if (recovery !== undefined) fs.writeFileSync(path.join(r, 'server', 'updater', 'recovery-public-key.pem'), recovery);
  return r;
}

test('keyFilesProblem: both public keys must be there, public, Ed25519 and different', () => {
  assert.equal(keyFilesProblem(readRepoKeys(repoWith({ release: pemOf(A), recovery: pemOf(B) }))), null);
  assert.match(keyFilesProblem(readRepoKeys(repoWith({ release: pemOf(A) }))),
    /^server\/updater\/recovery-public-key\.pem is missing\. Every release and setup kit must carry the offline recovery key: make it once with npm run keygen:recovery/);
  assert.match(keyFilesProblem(readRepoKeys(repoWith({ recovery: pemOf(B) }))), /^server\/updater\/release-public-key\.pem is missing/);
  assert.match(keyFilesProblem(readRepoKeys(repoWith({ release: pemOf(A), recovery: A.privateKey.export({ type: 'pkcs8', format: 'pem' }) }))),
    /recovery-public-key\.pem holds a PRIVATE key: it must hold the recovery PUBLIC key only/);
  assert.match(keyFilesProblem(readRepoKeys(repoWith({ release: 'x', recovery: pemOf(B) }))), /release-public-key\.pem is not a public key/);
  assert.match(keyFilesProblem(readRepoKeys(repoWith({ release: pemOf(A), recovery: pemOf(A) }))), /is the same key as/);
  assert.match(keyFilesProblem(), /release-public-key\.pem is missing/);
});

test('this repo: until the owner commits the recovery key, a release is refused with the command that makes it', () => {
  const k = readRepoKeys(REPO);
  assert.ok(k.release.key, 'the release public key is committed');
  if (k.recovery.missing) assert.match(keyFilesProblem(k), /npm run keygen:recovery/);
  else assert.equal(keyFilesProblem(k), null);
});

test('newKeyProblem: the key change must name the shipped release key exactly', () => {
  const fa = keyFingerprint(A.publicKey);
  assert.equal(newKeyProblem(fa, A.publicKey), null);
  assert.equal(newKeyProblem(fa.toUpperCase(), A.publicKey), null);
  assert.equal(newKeyProblem(fa.replace(/(.{16})/g, '$1 '), A.publicKey), null, 'spaces are ignored');
  assert.match(newKeyProblem(keyFingerprint(B.publicKey), A.publicKey), new RegExp(`does not name the release key this release ships: server/updater/release-public-key\\.pem is ${fa}`));
  assert.match(newKeyProblem(fa.slice(0, 63), A.publicKey), /64 hex digit fingerprint/);
  assert.match(newKeyProblem('', A.publicKey), /64 hex digit fingerprint/);
  assert.match(newKeyProblem(undefined, A.publicKey), /got ""/);
  assert.equal(normalizeFingerprint(42), null);
});

test('keyChangeConfig: release.config.json without key fields is a normal release', () => {
  assert.deepEqual(keyChangeConfig({ min_from: '1.0.0' }), { newReleaseKey: null, withRecovery: false, problem: null });
  const fa = keyFingerprint(A.publicKey);
  assert.deepEqual(keyChangeConfig({ new_release_key: fa.toUpperCase(), sign_with: 'recovery' }), { newReleaseKey: fa, withRecovery: true, problem: null });
  assert.match(keyChangeConfig({ new_release_key: 'nope' }).problem, /new_release_key must be/);
  assert.match(keyChangeConfig({ sign_with: 'ci' }).problem, /sign_with may only be "recovery"/);
  assert.match(keyChangeConfig({ new_release_key: 7 }).problem, /new_release_key must be/);
});

test('withKeyChange: the fields are set exactly as given and dropped otherwise; min_from and line endings stay', () => {
  const fa = keyFingerprint(A.publicKey);
  const plain = '{\n  "min_from": "1.0.0"\n}\n';
  assert.equal(withKeyChange(plain, {}), plain, 'a normal release leaves the file as it is');
  const changed = withKeyChange(plain, { newReleaseKey: fa, withRecovery: true });
  assert.deepEqual(JSON.parse(changed), { min_from: '1.0.0', new_release_key: fa, sign_with: 'recovery' });
  assert.equal(withKeyChange(changed, {}), plain, 'the next release drops them');
  assert.deepEqual(JSON.parse(withKeyChange(changed, { newReleaseKey: fa })), { min_from: '1.0.0', new_release_key: fa });
  assert.equal(withKeyChange('{\r\n  "min_from": "1.0.0"\r\n}\r\n', {}), '{\r\n  "min_from": "1.0.0"\r\n}\r\n');
  assert.equal(withKeyChange(fs.readFileSync(path.join(REPO, 'release.config.json'), 'utf8'), {}),
    fs.readFileSync(path.join(REPO, 'release.config.json'), 'utf8'), 'this repo: a normal release does not touch release.config.json');
});

test('parseReleaseArgs: the version, and the key-change options only as a pair for the recovery key', () => {
  assert.deepEqual(parseReleaseArgs(['1.3.0']), { requested: '1.3.0', newReleaseKey: null, recoveryKeyFile: null, problem: null });
  assert.deepEqual(parseReleaseArgs([]), { requested: undefined, newReleaseKey: null, recoveryKeyFile: null, problem: null });
  assert.deepEqual(parseReleaseArgs(['1.4.0', '--new-release-key', 'ab']), { requested: '1.4.0', newReleaseKey: 'ab', recoveryKeyFile: null, problem: null });
  assert.deepEqual(parseReleaseArgs(['--recovery-key', 'E:\\r.key', '--new-release-key', 'ab', '1.4.0']),
    { requested: '1.4.0', newReleaseKey: 'ab', recoveryKeyFile: 'E:\\r.key', problem: null });
  assert.match(parseReleaseArgs(['1.4.0', '--recovery-key', 'E:\\r.key']).problem, /give --new-release-key <fingerprint> too/);
  assert.match(parseReleaseArgs(['1.4.0', '--new-release-key']).problem, /--new-release-key needs a value/);
  assert.match(parseReleaseArgs(['1.4.0', '--new-release-key', '--recovery-key', 'x']).problem, /needs a value/);
  assert.match(parseReleaseArgs(['1.4.0', '--force']).problem, /unknown option --force/);
  assert.match(parseReleaseArgs(['1.4.0', '1.5.0']).problem, /one version only/);
});
