import path from 'node:path';
import { isPlainVersion, compareVersions } from '../server/updater/versions.js';
import { keyFingerprint, readPublicKeyFile } from '../server/updater/release-key.js';

// UPDATER_V1 — the pure part of `npm run release`, tested on its own. The key rules here are
// shared with scripts/build-bundle.mjs (CI) and scripts/make-setup.mjs.

/**
 * release.config.json's min_from (the oldest version that may update to this release) against
 * the version released: null when they fit, else the reason. A release below min_from would
 * strand every clinic that installs it: setup installs a first release whatever its min_from,
 * and every later release with this min_from then refuses to update it.
 */
export function minFromProblem(version, minFrom) {
  if (!isPlainVersion(minFrom)) return `release.config.json needs "min_from": "X.Y.Z" (got "${minFrom ?? ''}")`;
  if (compareVersions(version, minFrom) < 0) {
    return `${version} is lower than min_from ${minFrom} in release.config.json: a clinic that installs ${version} could `
      + `never update to a later release (each one accepts only ${minFrom} or newer). Release ${minFrom} or newer, or, if `
      + `${version} is right, lower min_from to ${version} or below in release.config.json (min_from must never be higher `
      + 'than the version released)';
  }
  return null;
}

/** null when the release may go ahead, else the reason in plain words. */
export function releaseProblem({ requested, current, minFrom, branch, dirty, behind }) {
  if (!isPlainVersion(requested)) return `give the new version as X.Y.Z, e.g. npm run release -- 1.3.0 (got "${requested ?? ''}")`;
  if (compareVersions(requested, current) <= 0) return `${requested} is not newer than the current ${current}`;
  const low = minFromProblem(requested, minFrom);
  if (low) return low;
  if (branch !== 'main') return `releases are made from main (you are on ${branch})`;
  if (dirty) return 'commit or stash your changes first (git status is not clean)';
  if (behind > 0) return `origin/main has ${behind} commit(s) you do not have - git pull first`;
  return null;
}

function rewrite(text, change) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const obj = JSON.parse(text);
  change(obj);
  return JSON.stringify(obj, null, 2).replace(/\n/g, nl) + nl;
}

export function bumpPackageJson(text, version) {
  return rewrite(text, (p) => { p.version = version; });
}

export function bumpLock(text, version) {
  return rewrite(text, (l) => {
    l.version = version;
    if (l.packages && l.packages['']) l.packages[''].version = version;
  });
}

// ---------------------------------------------------------------- the release keys
// Every release carries two PUBLIC keys, and the clinic accepts a release signed by either:
//   server/updater/release-public-key.pem   the release key (CI signs with CHILLA_RELEASE_KEY)
//   server/updater/recovery-public-key.pem  the offline recovery key (signs by hand, never in CI)
// A release that ships a release key other than the one signing it is a KEY CHANGE. It is
// refused unless the release names the new key exactly (new_release_key in release.config.json,
// or build-bundle --new-release-key): its fingerprint, sha256 of the key's SPKI bytes.

export const RELEASE_PEM = 'server/updater/release-public-key.pem';
export const RECOVERY_PEM = 'server/updater/recovery-public-key.pem';
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;

/** Both committed public keys of a repo: { release, recovery }, each as readPublicKeyFile gives it. */
export function readRepoKeys(repo) {
  const at = (rel) => readPublicKeyFile(path.join(repo, ...rel.split('/')));
  return { release: at(RELEASE_PEM), recovery: at(RECOVERY_PEM) };
}

/** null when both public keys can ship (present, public, Ed25519, two different keys), else the reason. */
export function keyFilesProblem({ release, recovery } = {}) {
  if (!release || release.missing) return `${RELEASE_PEM} is missing - make the release key once with node scripts/release-keygen.mjs`;
  if (release.problem) return `${RELEASE_PEM} ${release.problem}: it must hold the release PUBLIC key only`;
  if (!recovery || recovery.missing) {
    return `${RECOVERY_PEM} is missing. Every release and setup kit must carry the offline recovery key: make it once with `
      + 'npm run keygen:recovery, put its private file on the USB stick, commit the .pem (docs/RELEASING.md, the recovery key)';
  }
  if (recovery.problem) return `${RECOVERY_PEM} ${recovery.problem}: it must hold the recovery PUBLIC key only`;
  if (release.key.equals(recovery.key)) return `${RECOVERY_PEM} is the same key as ${RELEASE_PEM}: the recovery key must be a key pair of its own`;
  return null;
}

/** A fingerprint as the owner types it: 64 hex digits, case and spaces ignored. null when it is not one. */
export function normalizeFingerprint(text) {
  if (typeof text !== 'string') return null;
  const t = text.replace(/\s+/g, '').toLowerCase();
  return FINGERPRINT_RE.test(t) ? t : null;
}

/**
 * The key change named for a release (the value of new_release_key / --new-release-key) against
 * the release key it ships. null when it names exactly that key, else the reason.
 */
export function newKeyProblem(named, releaseKey) {
  const fp = normalizeFingerprint(named);
  if (!fp) return `new_release_key must be the 64 hex digit fingerprint of the new release key (got "${named ?? ''}")`;
  const shipped = keyFingerprint(releaseKey);
  if (fp !== shipped) {
    return `new_release_key ${fp} does not name the release key this release ships: ${RELEASE_PEM} is ${shipped}. `
      + 'Name the new key exactly (release-keygen printed its fingerprint), or put the intended .pem back';
  }
  return null;
}

/**
 * May `signer` sign a release that ships `release` and `recovery`? null when it may, else the reason.
 * @param {object} o
 * @param {import('node:crypto').KeyObject} o.signer    the public half of the signing key
 * @param {import('node:crypto').KeyObject} o.release   the release key the bundle ships
 * @param {import('node:crypto').KeyObject} o.recovery  the recovery key the bundle ships
 * @param {string|null} [o.newReleaseKey]  the key change named for this release (fingerprint), or null
 * @param {boolean} [o.withRecovery]       signing with the offline recovery key (--recovery-key)
 * @param {boolean} [o.inCI]               running in CI (GitHub Actions)
 * Default: the signing key must be the shipped release key (as before the recovery key existed).
 * A key change (signer is not the shipped release key) must name the shipped release key exactly:
 *  - signed with the OLD release key: a planned change, CI can sign it;
 *  - signed with the recovery key: a recovery release, built by hand, never in CI.
 */
export function signingProblem({ signer, release, recovery, newReleaseKey = null, withRecovery = false, inCI = false }) {
  const fp = (k) => keyFingerprint(k);
  if (newReleaseKey !== null && newReleaseKey !== undefined) {
    const bad = newKeyProblem(newReleaseKey, release);
    if (bad) return bad;
  }
  const named = newReleaseKey !== null && newReleaseKey !== undefined;
  if (withRecovery) {
    if (inCI) return 'the recovery key never signs in CI: a recovery release is built and signed on the owner\'s PC, then uploaded by hand';
    if (!signer.equals(recovery)) {
      return `the --recovery-key file is not the recovery key: its public key is ${fp(signer)}, ${RECOVERY_PEM} is ${fp(recovery)}`;
    }
    if (!named) {
      return 'a release signed with the recovery key must name the release key it ships: new_release_key '
        + `(npm run release -- X.Y.Z --new-release-key <fingerprint> --recovery-key <file>). ${RELEASE_PEM} is ${fp(release)}`;
    }
    return null;
  }
  if (signer.equals(recovery)) {
    return 'the signing key is the RECOVERY key. It must never be in CHILLA_RELEASE_KEY, a GitHub secret or CI: remove it '
      + 'from there, and sign a recovery release on your own PC with --recovery-key (docs/RELEASING.md, the recovery key)';
  }
  if (signer.equals(release)) {
    if (named) {
      return `new_release_key is set, but the signing key already is ${RELEASE_PEM}: this is not a key change. A key change is `
        + 'signed with the OLD release key (replace the CHILLA_RELEASE_KEY secret only after the clinic installed it) or with '
        + 'the recovery key. For a normal release, release without --new-release-key';
    }
    return null;
  }
  if (!named) {
    return `the signing key does not match ${RELEASE_PEM} (it is ${fp(release)}; the signing key is ${fp(signer)}). `
      + 'If this release changes the release key on purpose, name the new key exactly with new_release_key '
      + '(npm run release -- X.Y.Z --new-release-key <fingerprint>); see docs/RELEASING.md, a key change';
  }
  return null;
}

/** release.config.json's key-change fields: { newReleaseKey, withRecovery, problem }. */
export function keyChangeConfig(cfg = {}) {
  const out = { newReleaseKey: null, withRecovery: false, problem: null };
  if (cfg.new_release_key !== undefined) {
    out.newReleaseKey = normalizeFingerprint(cfg.new_release_key);
    if (!out.newReleaseKey) out.problem = `release.config.json new_release_key must be a 64 hex digit key fingerprint (got "${cfg.new_release_key}")`;
  }
  if (cfg.sign_with !== undefined) {
    if (cfg.sign_with === 'recovery') out.withRecovery = true;
    else out.problem = `release.config.json sign_with may only be "recovery" (got "${cfg.sign_with}")`;
  }
  return out;
}

/**
 * release.config.json for the next release: new_release_key and sign_with set exactly as given,
 * dropped when not (a key change never carries over to the next release). Keeps min_from,
 * any other field and the line endings.
 */
export function withKeyChange(text, { newReleaseKey = null, withRecovery = false } = {}) {
  return rewrite(text, (c) => {
    delete c.new_release_key;
    delete c.sign_with;
    if (newReleaseKey) c.new_release_key = newReleaseKey;
    if (withRecovery) c.sign_with = 'recovery';
  });
}

/**
 * npm run release arguments: <X.Y.Z> [--new-release-key <fingerprint>] [--recovery-key <file>].
 * @returns {{requested?:string, newReleaseKey:string|null, recoveryKeyFile:string|null, problem:string|null}}
 */
export function parseReleaseArgs(argv) {
  const out = { requested: undefined, newReleaseKey: null, recoveryKeyFile: null, problem: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--new-release-key' || a === '--recovery-key') {
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) { out.problem = `${a} needs a value`; return out; }
      if (a === '--new-release-key') out.newReleaseKey = v; else out.recoveryKeyFile = v;
      i += 1;
    } else if (a.startsWith('--')) {
      out.problem = `unknown option ${a} (npm run release -- X.Y.Z [--new-release-key <fingerprint>] [--recovery-key <file>])`;
      return out;
    } else if (out.requested === undefined) {
      out.requested = a;
    } else {
      out.problem = `one version only (got ${out.requested} and ${a})`;
      return out;
    }
  }
  if (out.recoveryKeyFile && !out.newReleaseKey) {
    out.problem = 'a release signed with the recovery key changes the release key: give --new-release-key <fingerprint> too';
  }
  return out;
}
