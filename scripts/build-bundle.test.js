import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldInclude, isForbiddenEntry } from './build-bundle.mjs';

test('the bundle carries the app, its runtime dependencies and the launcher', () => {
  for (const p of [
    'server/index.js', 'server/update-cli.js', 'server/updater/release-public-key.pem', 'public/admin.html',
    'node_modules/express/package.json', 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
    'install/EasyMed.cmd', 'install/recover.cmd', 'package.json', 'package-lock.json', 'RELEASE_NOTES.md',
  ]) assert.equal(shouldInclude(p), true, p);
});

test('the bundle leaves out tests, tools, data, other platforms and the setup kit', () => {
  for (const p of [
    'server/updater/flows.test.js', 'public/js/admin/__tests__/telegram-draft.test.mjs', 'server/updater/testkit.js',
    'node_modules/better-sqlite3/prebuilds/linux-x64.node', 'node_modules/better-sqlite3/deps/sqlite3/sqlite3.c',
    'node_modules/better-sqlite3/src/better_sqlite3.cpp', 'node_modules/.bin/semver.cmd', 'node_modules/.package-lock.json',
    'install/setup/setup.mjs', 'scripts/build-bundle.mjs', 'data/easymed.db', 'docs/RELEASING.md',
    '.github/workflows/release.yml', 'LIS Forwarder/START.bat', 'dist/chilla-1.0.0.tar.gz', 'start-easymed.bat',
  ]) assert.equal(shouldInclude(p), false, p);
});

test('Windows separators are accepted', () => {
  assert.equal(shouldInclude('server\\index.js'), true);
});

test('the bundle is a public download: secrets, logs, live db files and private folders are refused', () => {
  for (const p of [
    '.env', 'server/.env', 'server/.env.local', 'install/.env',
    'server/secret.key', 'install/release.key', 'node_modules/x/private.KEY',
    'server/debug.log', 'public/app.log', 'install/setup.LOG',
    'server/easymed.db-wal', 'install/easymed.db-wal',
    '.claude/settings.json', 'server/.claude/x', 'install/.claude/settings.json',
    'lis-forwarder/START.bat', 'LIS-Forwarder/START.bat', 'LIS-FORWARDER/x', 'server/lis-forwarder/x', 'install\\LIS-Forwarder\\x',
  ]) assert.equal(shouldInclude(p), false, p);
});

test('stray database copies, backups and private keys never ship; the two public keys do', () => {
  for (const p of [
    'server/easymed.db', 'public/backup.sqlite', 'server/x.sqlite3', 'server/old.bak',
    'server/updater/release-private.pem', 'server/tls/cert.pem', 'public/client.p12', 'server/x.PFX',
  ]) {
    assert.equal(shouldInclude(p), false, p);
    assert.equal(isForbiddenEntry(p), true, p);
  }
  assert.equal(shouldInclude('server/updater/release-public-key.pem'), true);
  assert.equal(isForbiddenEntry('server/updater/release-public-key.pem'), false);
  assert.equal(isForbiddenEntry('./server/updater/release-public-key.pem'), false);
  assert.equal(isForbiddenEntry('./server/index.js'), false);
  assert.equal(shouldInclude('server/updater/recovery-public-key.pem'), true);
  assert.equal(isForbiddenEntry('server/updater/recovery-public-key.pem'), false);
  for (const p of [
    'server/updater/recovery.key', 'server/updater/recovery-private.pem', 'server/recovery-public-key.pem',
    'install/recovery-public-key.pem', 'server/updater/recovery-public-key.pem.bak', 'server/updater/old-release-public-key.pem',
  ]) {
    assert.equal(shouldInclude(p), false, p);
    assert.equal(isForbiddenEntry(p), true, p);
  }
});

// ---------------------------------------------------------------- signing, the recovery key, key changes
// A tiny repo in a temp folder, built and signed for real (System32 tar) with throwaway keys.
import fs from 'node:fs';
import path from 'node:path';
import { createPublicKey } from 'node:crypto';
import { buildBundle, BuildRefused, isCI, PUBLIC_KEYS } from './build-bundle.mjs';
import { signingProblem } from './release-check.mjs';
import { tmpDir, keys } from '../server/updater/testkit.js';
import { unpack } from '../server/updater/tar.js';
import { trustedKeys, keyFingerprint, keyRing } from '../server/updater/release-key.js';
import { verifyManifest, signManifest } from '../server/updater/manifest.js';
import { execFileSync } from 'node:child_process';
import { tarCommand } from '../server/updater/tar.js';

const pub = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
const priv = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' });
const R_OLD = keys();
const R_NEW = keys();
const V = keys();       // the recovery key
const THIRD = keys();

function fakeRepo({ version = '1.4.0', release = R_OLD, recovery = V, config = {}, recoveryPem } = {}) {
  const repo = tmpDir('chilla-repo-');
  const put = (rel, text) => {
    const f = path.join(repo, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  put('package.json', JSON.stringify({ name: 'easymed-chilla', version }, null, 2) + '\n');
  put('package-lock.json', JSON.stringify({ name: 'easymed-chilla', version, lockfileVersion: 3 }) + '\n');
  put('release.config.json', JSON.stringify({ min_from: '1.0.0', ...config }, null, 2) + '\n');
  put('RELEASE_NOTES.md', `Release ${version}\n`);
  put('server/index.js', 'console.log("ok");\n');
  put('server/update-cli.js', '\n');
  put('server/updater/release-public-key.pem', pub(release));
  if (recoveryPem !== null) put('server/updater/recovery-public-key.pem', recoveryPem ?? pub(recovery));
  put('install/EasyMed.cmd', '@echo off\r\n');
  put('install/recover.cmd', '@echo off\r\n');
  put('node_modules/better-sqlite3/prebuilds/win32-x64.node', 'x');
  // private keys left lying around: none of them may ever be packed
  put('server/updater/release.key', priv(R_OLD));
  put('server/updater/recovery.key', priv(V));
  put('server/updater/recovery-private.pem', priv(V));
  put('install/recovery.pem', priv(V));
  put('server/.env', 'X=1\n');
  return repo;
}

const recoveryFile = (k = V) => {
  const f = path.join(tmpDir('chilla-usb-'), 'chilla-recovery.key');
  fs.writeFileSync(f, priv(k));
  return f;
};
const signedWith = (k) => ({ CHILLA_RELEASE_KEY: priv(k) });
const build = (repo, o = {}) => buildBundle({ repo, outDir: path.join(tmpDir('chilla-dist-'), 'dist'), env: signedWith(R_OLD), ...o });
const refused = (fn, re) => assert.throws(fn, (e) => e instanceof BuildRefused && re.test(e.message) ? true : assert.fail(e.message));
const fp = (k) => keyFingerprint(k.publicKey);

/** What the clinic does: the keys of the version it runs. */
const clinicTrusting = (...ks) => {
  const d = tmpDir('chilla-clinic-');
  fs.writeFileSync(path.join(d, 'release-public-key.pem'), pub(ks[0]));
  if (ks[1]) fs.writeFileSync(path.join(d, 'recovery-public-key.pem'), pub(ks[1]));
  return trustedKeys({ dir: d });
};
const verifyAt = (ring, r, installedVersion = '1.3.0') => verifyManifest(fs.readFileSync(r.manifestPath), { publicKey: ring, installedVersion });
/** Unpack a built bundle: the keys the clinic trusts once it runs this version. */
function installed(r) {
  const d = tmpDir('chilla-ver-');
  unpack({ tarPath: r.tarPath, destDir: d });
  return { dir: d, ring: trustedKeys({ dir: path.join(d, 'server', 'updater') }) };
}

test('a normal release: signed with the release key, ships both public keys and no private key', () => {
  const r = build(fakeRepo());
  assert.equal(r.signedBy, 'release');
  assert.equal(r.keyChange, false);
  const { exe, extra } = tarCommand();
  const names = execFileSync(exe, [...extra, '-tzf', r.tarPath], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter(Boolean);
  for (const k of PUBLIC_KEYS) assert.ok(names.includes(k), k);
  assert.deepEqual(names.filter((n) => /\.(pem|key)$/i.test(n)).sort(), [...PUBLIC_KEYS].sort());
  assert.deepEqual(names.filter((n) => /\.env/.test(n)), []);
  const v = installed(r);
  assert.equal(fs.readFileSync(path.join(v.dir, 'server', 'updater', 'recovery-public-key.pem'), 'utf8'), pub(V));
  for (const f of fs.readdirSync(path.join(v.dir, 'server', 'updater'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(v.dir, 'server', 'updater', f), 'utf8'), /PRIVATE KEY/, f);
  }
  const ok = verifyAt(clinicTrusting(R_OLD, V), r);
  assert.equal(ok.ok, true);
  assert.equal(ok.signedBy, 'release');
  // a clinic on a version from before the recovery key (release key only) accepts it too
  assert.equal(verifyAt(clinicTrusting(R_OLD), r).signedBy, 'release');
});

test('no release without the recovery public key, or with a private key or a placeholder in its place', () => {
  refused(() => build(fakeRepo({ recoveryPem: null })),
    /server\/updater\/recovery-public-key\.pem is missing\. Every release and setup kit must carry the offline recovery key: make it once with npm run keygen:recovery/);
  refused(() => build(fakeRepo({ recoveryPem: priv(V) })), /recovery-public-key\.pem holds a PRIVATE key/);
  refused(() => build(fakeRepo({ recoveryPem: 'PLACEHOLDER: npm run keygen:recovery\n' })), /recovery-public-key\.pem is not a public key/);
  refused(() => build(fakeRepo({ recovery: R_OLD })), /is the same key as server\/updater\/release-public-key\.pem/);
});

test('a bundled release key that is not the signing key is refused, unless the release names it exactly', () => {
  const repo = fakeRepo({ release: R_NEW });   // the new key committed; CI still signs with the old one
  const out = path.join(tmpDir('chilla-dist-'), 'dist');
  refused(() => build(repo, { outDir: out }), new RegExp(`the signing key does not match server/updater/release-public-key\\.pem \\(it is ${fp(R_NEW)}; the signing key is ${fp(R_OLD)}\\)`));
  assert.equal(fs.existsSync(out), false, 'nothing is built');
  refused(() => build(repo, { newReleaseKey: fp(THIRD) }), new RegExp(`new_release_key ${fp(THIRD)} does not name the release key this release ships`));
  refused(() => build(repo, { newReleaseKey: fp(R_OLD) }), /does not name the release key this release ships/);
  refused(() => build(repo, { newReleaseKey: 'abc' }), /must be the 64 hex digit fingerprint/);
  refused(() => build(repo, { newReleaseKey: fp(R_NEW), env: signedWith(V) }), /the signing key is the RECOVERY key/);

  const r = build(repo, { newReleaseKey: fp(R_NEW).toUpperCase() });   // exactly that key (hex case does not matter)
  assert.equal(r.keyChange, true);
  assert.equal(r.signedBy, 'old release');
  // the clinic (old key + recovery) accepts it; the new version trusts the new key from then on
  assert.equal(verifyAt(clinicTrusting(R_OLD, V), r).signedBy, 'release');
  const v = installed(r);
  assert.ok(v.ring.keys[0].key.equals(R_NEW.publicKey));
  assert.ok(v.ring.keys[1].key.equals(V.publicKey));
});

test('the key change can be named in release.config.json (what CI reads); the flag and the file must agree', () => {
  const repo = fakeRepo({ release: R_NEW, config: { new_release_key: fp(R_NEW) } });
  const ci = { ...signedWith(R_OLD), CI: 'true', GITHUB_ACTIONS: 'true' };
  assert.equal(build(repo, { env: ci }).keyChange, true, 'a planned key change is signed in CI with the old key');
  assert.equal(build(repo, { newReleaseKey: fp(R_NEW) }).keyChange, true);
  refused(() => build(repo, { newReleaseKey: fp(THIRD) }), /--new-release-key .* and new_release_key .* in release\.config\.json name different keys/);
  refused(() => build(fakeRepo({ release: R_NEW, config: { new_release_key: 'x' } })), /new_release_key must be a 64 hex digit key fingerprint/);
  refused(() => build(fakeRepo({ config: { sign_with: 'release' } })), /sign_with may only be "recovery"/);
});

test('a key change named while the signing key already is the bundled release key is refused (the secret was replaced too early)', () => {
  const repo = fakeRepo({ release: R_NEW, config: { new_release_key: fp(R_NEW) } });
  refused(() => build(repo, { env: signedWith(R_NEW) }), /new_release_key is set, but the signing key already is server\/updater\/release-public-key\.pem: this is not a key change/);
});

test('the recovery key never comes through CHILLA_RELEASE_KEY', () => {
  refused(() => build(fakeRepo(), { env: signedWith(V) }), /the signing key is the RECOVERY key\. It must never be in CHILLA_RELEASE_KEY/);
});

test('a recovery release: signed by hand with the recovery key, carrying the new release key; never in CI', () => {
  const config = { new_release_key: fp(R_NEW), sign_with: 'recovery' };
  const repo = fakeRepo({ release: R_NEW, config });
  const usb = recoveryFile();
  const ci = { CI: 'true', GITHUB_ACTIONS: 'true', CHILLA_RELEASE_KEY: priv(R_OLD) };
  refused(() => build(repo, { env: ci }), /"sign_with": "recovery" in release\.config\.json\): CI never signs it and publishes nothing/);
  refused(() => build(repo, { env: ci, recoveryKeyFile: usb }), /the recovery key never signs in CI/);
  refused(() => build(repo), /give the recovery key file with --recovery-key <file>/);
  refused(() => build(fakeRepo({ release: R_NEW, config: { new_release_key: fp(R_NEW) } }), { recoveryKeyFile: usb }),
    /--recovery-key needs "sign_with": "recovery" in release\.config\.json/);
  refused(() => build(repo, { recoveryKeyFile: recoveryFile(THIRD) }), /the --recovery-key file is not the recovery key/);
  refused(() => build(repo, { recoveryKeyFile: recoveryFile(R_OLD) }), /the --recovery-key file is not the recovery key/);
  refused(() => build(repo, { recoveryKeyFile: path.join(tmpDir('chilla-usb-'), 'absent.key') }), /cannot read the --recovery-key file .* is the USB stick in\?/);
  refused(() => build(fakeRepo({ release: R_NEW, config: { sign_with: 'recovery' } }), { recoveryKeyFile: usb }),
    /a release signed with the recovery key must name the release key it ships/);

  const r = build(repo, { env: {}, recoveryKeyFile: usb });
  assert.equal(r.signedBy, 'recovery');
  assert.equal(r.keyChange, true);
  const at = verifyAt(clinicTrusting(R_OLD, V), r);
  assert.equal(at.ok, true);
  assert.equal(at.signedBy, 'recovery');
  // a clinic on a version from before the recovery key cannot take it: that needs the site visit
  assert.equal(verifyAt(clinicTrusting(R_OLD), r).reason, 'bad_signature');
});

test('after a recovery release, the next release is signed by the new CI key and accepted; the lost key is not', () => {
  // the clinic runs 1.3.0 (old release key + recovery key); the old key is lost or leaked
  const clinic = clinicTrusting(R_OLD, V);
  const rec = build(fakeRepo({ version: '1.4.0', release: R_NEW, config: { new_release_key: fp(R_NEW), sign_with: 'recovery' } }),
    { env: {}, recoveryKeyFile: recoveryFile() });
  assert.equal(verifyAt(clinic, rec, '1.3.0').signedBy, 'recovery');
  const now = installed(rec).ring;   // the clinic installed 1.4.0: it trusts what 1.4.0 carries
  assert.deepEqual(now.keys.map((k) => k.name), ['release', 'recovery']);

  // the owner sets CHILLA_RELEASE_KEY to the new key; 1.5.0 is a normal CI release again
  const next = build(fakeRepo({ version: '1.5.0', release: R_NEW }), { env: { CI: 'true', ...signedWith(R_NEW) } });
  assert.equal(next.keyChange, false);
  const ok = verifyAt(now, next, '1.4.0');
  assert.equal(ok.ok, true);
  assert.equal(ok.signedBy, 'release');
  // the old (lost or leaked) key is no longer trusted; the recovery key still is
  const old = JSON.parse(fs.readFileSync(next.manifestPath, 'utf8'));
  const byOld = JSON.stringify(signManifest(old.payload, R_OLD.privateKey));
  assert.equal(verifyManifest(byOld, { publicKey: now, installedVersion: '1.4.0' }).reason, 'bad_signature');
  const byRecovery = JSON.stringify(signManifest(old.payload, V.privateKey));
  assert.equal(verifyManifest(byRecovery, { publicKey: now, installedVersion: '1.4.0' }).signedBy, 'recovery');
  // a clinic still on 1.3.0 cannot take 1.5.0: keep 1.4.0 the Latest release until it has installed it
  assert.equal(verifyAt(clinic, next, '1.3.0').reason, 'bad_signature');
});

test('signingProblem: the rules in one table', () => {
  const k = { release: R_NEW.publicKey, recovery: V.publicKey };
  const cases = [
    [{ signer: R_NEW.publicKey }, null],
    [{ signer: R_NEW.publicKey, newReleaseKey: fp(R_NEW) }, /not a key change/],
    [{ signer: R_OLD.publicKey }, /does not match/],
    [{ signer: R_OLD.publicKey, newReleaseKey: fp(R_NEW) }, null],
    [{ signer: R_OLD.publicKey, newReleaseKey: fp(R_NEW), inCI: true }, null],
    [{ signer: R_OLD.publicKey, newReleaseKey: fp(R_OLD) }, /does not name/],
    [{ signer: V.publicKey }, /RECOVERY key/],
    [{ signer: V.publicKey, newReleaseKey: fp(R_NEW) }, /RECOVERY key/],
    [{ signer: V.publicKey, withRecovery: true, newReleaseKey: fp(R_NEW) }, null],
    [{ signer: V.publicKey, withRecovery: true }, /must name the release key it ships/],
    [{ signer: V.publicKey, withRecovery: true, newReleaseKey: fp(R_NEW), inCI: true }, /never signs in CI/],
    [{ signer: THIRD.publicKey, withRecovery: true, newReleaseKey: fp(R_NEW) }, /not the recovery key/],
    [{ signer: THIRD.publicKey, newReleaseKey: fp(R_NEW) }, null],   // the old key: the build cannot know it; the clinic decides
  ];
  for (const [o, want] of cases) {
    const got = signingProblem({ ...k, ...o });
    if (want === null) assert.equal(got, null, JSON.stringify(Object.keys(o)));
    else assert.match(got, want);
  }
});

test('isCI: GitHub Actions and CI=true are CI; nothing set, CI=false or CI=0 are not', () => {
  assert.equal(isCI({ GITHUB_ACTIONS: 'true' }), true);
  assert.equal(isCI({ CI: 'true' }), true);
  assert.equal(isCI({ CI: '1' }), true);
  for (const env of [{}, { CI: '' }, { CI: 'false' }, { CI: '0' }]) assert.equal(isCI(env), false, JSON.stringify(env));
});

test('a manifest from the build verifies under a key ring of the signing key alone (the self-check)', () => {
  const r = build(fakeRepo());
  const own = keyRing([{ name: 'signer', key: createPublicKey(R_OLD.privateKey) }]);
  assert.equal(verifyManifest(fs.readFileSync(r.manifestPath), { publicKey: own, installedVersion: null }).signedBy, 'signer');
});
