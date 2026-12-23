// SMOKE_BUNDLE_V1 — step 1 of scripts/smoke-bundle.mjs, apart so that tests can run it: what
// setup does for a fresh folder (install/setup/setup-core.mjs firstVersion), from the local
// files. Never shipped. smoke-bundle.mjs imports this only once its port fence is in place:
// nothing here binds or connects (git runs as a child process, on the local repo only).
//
// The signature is checked with the keys of the clinic that installs the bundle (smokeKeys):
//   - a normal release, and a recovery release ("sign_with": "recovery"): the keys this
//     checkout ships (server/updater/*.pem). The clinic's version carries the same release key,
//     and a recovery release is signed with the recovery key, which never changes in the same
//     release as the release key (docs/RELEASING.md 4.4).
//   - a planned key change ("new_release_key" in release.config.json, no "sign_with"): it ships
//     the NEW release key but is signed with the OLD one, which the clinic still trusts and this
//     checkout no longer has. Those keys come from git: the newest tag vX.Y.Z below this version,
//     reachable from HEAD, whose release-public-key.pem is not the new key, with that tag's
//     recovery-public-key.pem. A tag that ships the new key already is passed over: an earlier
//     try of the same key change whose run failed and published nothing (the tag is used up all
//     the same). CI's release job checks out with fetch-depth 0, so every tag is there.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stageRelease } from '../server/updater/apply.js';
import { keyRing, trustedKeys, readPublicKeyFile, keyFingerprint } from '../server/updater/release-key.js';
import { isPlainVersion, compareVersions } from '../server/updater/versions.js';
import { keyChangeConfig, RELEASE_PEM, RECOVERY_PEM } from './release-check.mjs';

const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], {
  encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
});
const firstLine = (e) => String((e && (e.stderr || e.message)) || e).trim().split(/\r?\n/)[0];

/** A file of a tag, or null when the tag does not have it. */
function showAt(repo, tag, rel) {
  try { return git(repo, ['show', `${tag}:${rel}`]); } catch { return null; }
}

/** A public Ed25519 key from PEM text, or null (as readPublicKeyFile: a private key is never one). */
function publicKeyOf(text) {
  if (typeof text !== 'string' || /PRIVATE KEY/i.test(text)) return null;
  try {
    const k = createPublicKey(text);
    return k.asymmetricKeyType === 'ed25519' ? k : null;
  } catch { return null; }
}

/**
 * The keys the smoke test checks the bundle's signature with: those of the clinic that will
 * install it (see the top of this file).
 * @param {object} o
 * @param {string} o.repo       the checkout the bundle was built from (its release.config.json, keys, tags)
 * @param {string} o.version    the bundle's version
 * @param {Function} [o.log]    told which key verified the bundle (as update.log at the clinic)
 * @returns {{ring: object, said: string} | {problem: string}}
 */
export function smokeKeys({ repo, version, log = null }) {
  let config;
  try { config = JSON.parse(fs.readFileSync(path.join(repo, 'release.config.json'), 'utf8')); } catch (e) {
    return { problem: `release.config.json cannot be read (${(e && e.code) || e.message})` };
  }
  const change = keyChangeConfig(config);
  if (change.problem) return { problem: change.problem };
  if (!change.newReleaseKey || change.withRecovery) {
    const ring = trustedKeys({ dir: path.join(repo, 'server', 'updater'), log });
    if (!ring) return { problem: `this repo has no release public key (${RELEASE_PEM})` };
    return {
      ring,
      said: change.withRecovery ? 'the keys this checkout ships (a recovery release: the recovery key)' : 'the keys this checkout ships',
    };
  }

  // a planned key change: the keys of the release before it
  const shipped = readPublicKeyFile(path.join(repo, ...RELEASE_PEM.split('/')));
  if (!shipped.key) return { problem: `${RELEASE_PEM} ${shipped.missing ? 'is missing' : shipped.problem}` };
  let listed;
  try { listed = git(repo, ['tag', '--merged', 'HEAD', '--list', 'v*']); } catch (e) {
    return {
      problem: 'a planned key change (new_release_key) is checked with the keys of the release before it, from the '
        + `git tags, but git cannot list them (${firstLine(e)})`,
    };
  }
  const earlier = listed.split(/\r?\n/).map((t) => t.trim())
    .filter((t) => t.startsWith('v') && isPlainVersion(t.slice(1)) && compareVersions(t.slice(1), version) < 0)
    .sort((a, b) => compareVersions(b.slice(1), a.slice(1)));
  const passed = [];
  for (const tag of earlier) {
    const release = publicKeyOf(showAt(repo, tag, RELEASE_PEM));
    if (!release) continue;   // no usable release key at that tag: look further back
    if (release.equals(shipped.key)) { passed.push(tag); continue; }   // the same key change, tried before
    const recovery = publicKeyOf(showAt(repo, tag, RECOVERY_PEM));
    const entries = [{ name: 'release', key: release }];
    if (recovery && !recovery.equals(release)) entries.push({ name: 'recovery', key: recovery });
    return {
      ring: keyRing(entries, log),
      said: `the keys of ${tag}, the release before this key change: its release key ${keyFingerprint(release)}`
        + (entries.length > 1 ? ' and its recovery key' : '')
        + (passed.length ? ` (passed over ${passed.join(', ')}: already the new key, a try that published nothing)` : ''),
    };
  }
  return {
    problem: `new_release_key is set (a planned key change), but no tag vX.Y.Z below ${version} reachable from HEAD ships a `
      + `release key other than the new one in ${RELEASE_PEM}, so the smoke test cannot tell which key the clinic trusts. `
      + 'Run it in a clone with every tag (CI fetches them all; by hand: git fetch --tags)',
  };
}

/** stageRelease's download step, from the local files: the same size cap, no network. */
export async function localDownload(url, dest, { maxBytes } = {}) {
  let src;
  try { src = fileURLToPath(url); } catch { return { ok: false, reason: 'network', detail: 'not a local file' }; }
  let size;
  try { size = fs.statSync(src).size; } catch (e) { return { ok: false, reason: 'http_404', detail: e.code }; }
  if (!(size <= maxBytes)) return { ok: false, reason: 'too_large', detail: `more than ${maxBytes} bytes` };
  try { await fs.promises.copyFile(src, dest); } catch (e) { return { ok: false, reason: 'disk', detail: e.message }; }
  return { ok: true, bytes: size };
}

/**
 * Stage the built bundle into L.versionsDir as setup does for a fresh folder: the manifest
 * signature against smokeKeys' ring, size, sha256, unpacking, no links, the version inside,
 * .staged-ok. Never switches.
 * @returns {Promise<{problem: string} | ({ok: boolean, version?: string, reason?: string, detail?: string} & {said: string})>}
 */
export async function stageForSmoke({ repo, L, version, tarPath, manifestPath, log = () => {} }) {
  const trust = smokeKeys({ repo, version, log });
  if (trust.problem) return { problem: trust.problem };
  fs.mkdirSync(L.versionsDir, { recursive: true });
  const st = await stageRelease({
    L, release: { version, tarUrl: pathToFileURL(tarPath).href, manifestUrl: pathToFileURL(manifestPath).href },
    installedVersion: null, publicKey: trust.ring, log, downloadImpl: localDownload,
  });
  return { ...st, said: trust.said };
}
