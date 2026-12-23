import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildBundle } from './build-bundle.mjs';
import { stageForSmoke, smokeKeys, localDownload } from './smoke-stage.mjs';
import { stageRelease, STAGED_MARK } from '../server/updater/apply.js';
import { trustedKeys, keyFingerprint } from '../server/updater/release-key.js';
import { verifyManifest } from '../server/updater/manifest.js';
import { layout } from '../server/updater/paths.js';
import { tmpDir, keys } from '../server/updater/testkit.js';

// CI's smoke test (scripts/smoke-bundle.mjs, step 1: scripts/smoke-stage.mjs) must check a bundle
// with the keys of the clinic that installs it. Tiny repos in temp folders, built and signed for
// real (System32 tar) with throwaway keys, some with a git history of release tags.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pub = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
const priv = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' });
const fp = (k) => keyFingerprint(k.publicKey);
const OLD = keys();     // the release key the clinic trusts
const NEW = keys();     // the release key a key change ships
const REC = keys();     // the recovery key
const THIRD = keys();

// git for the fixtures only, away from this PC's own git settings (signing, hooks, line endings)
const emptyConfig = path.join(tmpDir('chilla-gitcfg-'), 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const GIT_ENV = {
  ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig, GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { env: GIT_ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

function put(repo, rel, text) {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}

/** The working tree of one release: what build-bundle needs, with these keys and this config. */
function writeTree(repo, { version, release, recovery = REC, config = {} }) {
  put(repo, 'package.json', JSON.stringify({ name: 'easymed-chilla', version }, null, 2) + '\n');
  put(repo, 'package-lock.json', JSON.stringify({ name: 'easymed-chilla', version, lockfileVersion: 3 }) + '\n');
  put(repo, 'release.config.json', JSON.stringify({ min_from: '1.0.0', ...config }, null, 2) + '\n');
  put(repo, 'RELEASE_NOTES.md', `Release ${version}\n`);
  put(repo, 'server/index.js', 'console.log("ok");\n');
  put(repo, 'server/update-cli.js', '\n');
  put(repo, 'server/updater/release-public-key.pem', pub(release));
  put(repo, 'server/updater/recovery-public-key.pem', pub(recovery));
  put(repo, 'install/EasyMed.cmd', '@echo off\r\n');
  put(repo, 'install/recover.cmd', '@echo off\r\n');
  put(repo, 'node_modules/better-sqlite3/prebuilds/win32-x64.node', 'x');
}

/** A repo with one commit and one annotated tag per release, as npm run release makes them; HEAD on the last. */
function repoWithTags(releases) {
  const repo = tmpDir('chilla-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  for (const r of releases) {
    writeTree(repo, r);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `Release ${r.version}`);
    git(repo, 'tag', '-a', `v${r.version}`, '-m', `Release ${r.version}`);
  }
  return repo;
}

const CI = (k) => ({ GITHUB_ACTIONS: 'true', CI: 'true', CHILLA_RELEASE_KEY: priv(k) });
const build = (repo, o = {}) => buildBundle({ repo, outDir: path.join(tmpDir('chilla-dist-'), 'dist'), ...o });
/** smoke-bundle's step 1 in a fresh temp install root: { st, L, logs }. */
async function smokeStage(repo, r) {
  const L = layout(tmpDir('chilla-smoke-'));
  const logs = [];
  const st = await stageForSmoke({
    repo, L, version: r.payload.version, tarPath: r.tarPath, manifestPath: r.manifestPath, log: (m) => logs.push(m),
  });
  return { st, L, logs };
}
const clinicTrusting = (...ks) => {
  const d = tmpDir('chilla-clinic-');
  fs.writeFileSync(path.join(d, 'release-public-key.pem'), pub(ks[0]));
  if (ks[1]) fs.writeFileSync(path.join(d, 'recovery-public-key.pem'), pub(ks[1]));
  return trustedKeys({ dir: d });
};

const KEY_CHANGE = { new_release_key: fp(NEW) };

test('a planned key change, signed in CI with the old key: the smoke test checks it with the keys of the release before it, and stages it', async () => {
  const repo = repoWithTags([
    { version: '1.3.0', release: OLD },
    { version: '1.4.0', release: NEW, config: KEY_CHANGE },
  ]);
  // a tag that is not on this line (a branch never merged) is not "the release before it"
  git(repo, 'checkout', '-q', '-b', 'side', 'v1.3.0');
  writeTree(repo, { version: '1.3.9', release: THIRD });
  git(repo, 'commit', '-q', '-am', 'side');
  git(repo, 'tag', '-a', 'v1.3.9', '-m', 'side');
  git(repo, 'checkout', '-q', 'v1.4.0');

  const r = build(repo, { env: CI(OLD) });
  assert.equal(r.keyChange, true);
  assert.equal(r.signedBy, 'old release');
  // the clinic, on 1.3.0 (old key + recovery key), accepts it
  assert.equal(verifyManifest(fs.readFileSync(r.manifestPath), { publicKey: clinicTrusting(OLD, REC), installedVersion: '1.3.0' }).signedBy, 'release');

  // the bug: checked with the keys this checkout ships (new key + recovery key), CI stopped before publishing
  const L0 = layout(tmpDir('chilla-smoke-'));
  fs.mkdirSync(L0.versionsDir, { recursive: true });
  const before = await stageRelease({
    L: L0, release: { version: '1.4.0', tarUrl: pathToFileURL(r.tarPath).href, manifestUrl: pathToFileURL(r.manifestPath).href },
    installedVersion: null, publicKey: trustedKeys({ dir: path.join(repo, 'server', 'updater') }), downloadImpl: localDownload,
  });
  assert.deepEqual([before.ok, before.reason], [false, 'bad_signature']);

  const { st, L, logs } = await smokeStage(repo, r);
  assert.equal(st.ok, true, JSON.stringify(st));
  assert.equal(st.version, '1.4.0');
  assert.equal(st.said, `the keys of v1.3.0, the release before this key change: its release key ${fp(OLD)} and its recovery key`);
  assert.ok(logs.includes('release 1.4.0: signature verified with the release key'), logs.join('\n'));
  assert.ok(fs.existsSync(path.join(L.versionsDir, '1.4.0', STAGED_MARK)));
  // ... and the version it staged trusts the new key from then on
  assert.ok(trustedKeys({ dir: path.join(L.versionsDir, '1.4.0', 'server', 'updater') }).keys[0].key.equals(NEW.publicKey));
});

test('a key change tried again after a failed run: the tag that already ships the new key is passed over', async () => {
  // v1.4.0 carried the key change, but its run failed (nothing published): 1.4.1 is the next try
  const repo = repoWithTags([
    { version: '1.3.0', release: OLD },
    { version: '1.4.0', release: NEW, config: KEY_CHANGE },
    { version: '1.4.1', release: NEW, config: KEY_CHANGE },
  ]);
  const r = build(repo, { env: CI(OLD) });
  const { st } = await smokeStage(repo, r);
  assert.equal(st.ok, true, JSON.stringify(st));
  assert.match(st.said, /^the keys of v1\.3\.0, .* \(passed over v1\.4\.0: already the new key, a try that published nothing\)$/);
});

test('a planned key change whose secret no longer holds the old key: the smoke test refuses it before anything is published', async () => {
  const repo = repoWithTags([
    { version: '1.3.0', release: OLD },
    { version: '1.4.0', release: NEW, config: KEY_CHANGE },
  ]);
  const r = build(repo, { env: CI(THIRD) });   // the build alone cannot know the old key: it lets this through
  assert.equal(r.keyChange, true);
  const { st, L } = await smokeStage(repo, r);
  assert.deepEqual([st.ok, st.reason], [false, 'bad_signature']);
  assert.deepEqual(fs.readdirSync(L.versionsDir), []);
});

test('a planned key change with no earlier tag that ships another release key is refused with the reason', async () => {
  const only = repoWithTags([{ version: '1.4.0', release: NEW, config: KEY_CHANGE }]);
  const r = build(only, { env: CI(OLD) });
  const { st } = await smokeStage(only, r);
  assert.match(st.problem, /^new_release_key is set \(a planned key change\), but no tag vX\.Y\.Z below 1\.4\.0 reachable from HEAD ships a release key other than the new one/);
  assert.equal(st.ok, undefined, 'nothing staged');
});

test('a normal release and a recovery release are checked with the keys this checkout ships, as before (no git needed)', async () => {
  // not a git repo at all
  const normal = tmpDir('chilla-repo-');
  writeTree(normal, { version: '1.4.0', release: OLD });
  const n = await smokeStage(normal, build(normal, { env: CI(OLD) }));
  assert.equal(n.st.ok, true, JSON.stringify(n.st));
  assert.equal(n.st.said, 'the keys this checkout ships');

  // the recovery release (docs/RELEASING.md 4.5 B): built and smoke-tested by hand on the owner's PC
  const rec = tmpDir('chilla-repo-');
  writeTree(rec, { version: '1.4.0', release: NEW, config: { ...KEY_CHANGE, sign_with: 'recovery' } });
  const usb = path.join(tmpDir('chilla-usb-'), 'chilla-recovery.key');
  fs.writeFileSync(usb, priv(REC));
  const built = build(rec, { env: {}, recoveryKeyFile: usb });
  assert.equal(built.signedBy, 'recovery');
  const b = await smokeStage(rec, built);
  assert.equal(b.st.ok, true, JSON.stringify(b.st));
  assert.equal(b.st.said, 'the keys this checkout ships (a recovery release: the recovery key)');
  assert.ok(b.logs.includes('release 1.4.0: signature verified with the recovery key'), b.logs.join('\n'));

  // a normal release signed with another key is still refused
  const other = tmpDir('chilla-repo-');
  writeTree(other, { version: '1.4.0', release: OLD });
  const signed = build(other, { env: CI(OLD) });
  writeTree(other, { version: '1.4.0', release: THIRD });   // the checkout's key is not the one that signed
  assert.equal((await smokeStage(other, signed)).st.reason, 'bad_signature');
});

test('smokeKeys: an unreadable release.config.json or a bad key-change field is a reason, never a guess', () => {
  const repo = tmpDir('chilla-repo-');
  writeTree(repo, { version: '1.4.0', release: OLD });
  fs.writeFileSync(path.join(repo, 'release.config.json'), '{');
  assert.match(smokeKeys({ repo, version: '1.4.0' }).problem, /^release\.config\.json cannot be read/);
  fs.writeFileSync(path.join(repo, 'release.config.json'), JSON.stringify({ min_from: '1.0.0', new_release_key: 'x' }));
  assert.match(smokeKeys({ repo, version: '1.4.0' }).problem, /new_release_key must be a 64 hex digit key fingerprint/);
});

test('smoke-bundle.mjs stages through stageForSmoke with this repo, and the release job fetches every tag', () => {
  const src = fs.readFileSync(path.join(HERE, 'smoke-bundle.mjs'), 'utf8');
  assert.match(src, /const REPO = path\.dirname\(HERE\);/);
  assert.match(src, /await stageForSmoke\(\{ repo: REPO, L, version: v, tarPath: o\.tar, manifestPath: manifest, log \}\)/);
  assert.doesNotMatch(src, /stageRelease\(/, 'no other staging');
  assert.ok(src.indexOf("await import('./smoke-stage.mjs')") > src.indexOf('createRequire(import.meta.url)(FENCE)'), 'imported after the fence');
  const wf = fs.readFileSync(path.join(HERE, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  const job = wf.slice(wf.indexOf('\n  release:'));
  assert.match(job.slice(0, job.indexOf('Smoke-test the built bundle')), /fetch-depth: 0/);
});
