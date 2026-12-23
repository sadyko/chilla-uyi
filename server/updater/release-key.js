import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPublicKey, KeyObject } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// UPDATER_V1 — the public keys every install verifies releases against. Both ship in every
// version (server/updater/) and in the setup kit (updater\):
//   release-public-key.pem   the Chilla RELEASE key. Its private half exists only as the
//                            CHILLA_RELEASE_KEY GitHub secret and the owner's offline copy
//                            (%USERPROFILE%\.chilla-release\release.key). CI signs with it.
//   recovery-public-key.pem  the offline RECOVERY key. Its private half lives only on the
//                            owner's USB stick: never on GitHub, never in CI. It signs a release
//                            by hand when the release key is lost or leaked (docs/RELEASING.md 4).
// A release is accepted when it is signed by EITHER key. A version built before the recovery
// key existed has no recovery-public-key.pem: it trusts the release key only.
// Never a new keypair without the key-change steps in docs/RELEASING.md 4: an installed
// clinic trusts only the keys its own version carries.
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_KEY_NAME = 'release-public-key.pem';
export const RECOVERY_KEY_NAME = 'recovery-public-key.pem';
export const PUBLIC_KEY_FILE = path.join(HERE, PUBLIC_KEY_NAME);
export const RECOVERY_KEY_FILE = path.join(HERE, RECOVERY_KEY_NAME);

/**
 * One public key file. Never throws.
 * @returns {{key: import('node:crypto').KeyObject} | {missing: true} | {problem: string}}
 *   problem: present but not usable. A PRIVATE key is refused even though Node could derive
 *   the public half from it: such a file must never be trusted, shipped or published.
 */
export function readPublicKeyFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return e && e.code === 'ENOENT' ? { missing: true } : { problem: `cannot be read (${(e && e.code) || 'error'})` };
  }
  if (/PRIVATE KEY/i.test(text)) return { problem: 'holds a PRIVATE key' };
  let key;
  try { key = createPublicKey(text); } catch { return { problem: 'is not a public key' }; }
  if (key.asymmetricKeyType !== 'ed25519') return { problem: `is a ${key.asymmetricKeyType} key, not Ed25519` };
  return { key };
}

/** sha256 of the key's SPKI bytes, 64 lowercase hex: names one public key exactly. */
export function keyFingerprint(key) {
  const pub = key instanceof KeyObject && key.type === 'public' ? key : createPublicKey(key);
  return createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex');
}

/**
 * A key ring for verifyManifest (manifest.js): { keys: [{name, key}], log, withLog(log) }.
 * Frozen. log(text) is told which key verified a release; withLog gives the same keys
 * with another log.
 */
export function keyRing(entries, log = null) {
  const keys = Object.freeze(entries.map(({ name, key }) => Object.freeze({ name, key })));
  return Object.freeze({
    keys,
    log: typeof log === 'function' ? log : null,
    withLog: (next) => keyRing(keys, next),
  });
}

/**
 * The keys this version trusts: release first, then recovery. Read now (a few hundred bytes),
 * never cached. A missing recovery file is the normal state of a version built before it
 * existed: release key only, nothing logged. Any other unusable file is left out and logged.
 * @param {{dir?: string, log?: Function}} [o]  dir: the folder holding the .pem files (tests)
 * @returns a keyRing, or null when neither key can be used (no updates)
 */
export function trustedKeys({ dir = HERE, log = null } = {}) {
  const say = (m) => { if (typeof log === 'function') { try { log(m); } catch { /* logging never stops a check */ } } };
  const entries = [];
  for (const [name, file] of [['release', PUBLIC_KEY_NAME], ['recovery', RECOVERY_KEY_NAME]]) {
    const r = readPublicKeyFile(path.join(dir, file));
    if (r.key) {
      if (entries.some((e) => e.key.equals(r.key))) say(`release keys: ${file} is the same key as the release key`);
      else entries.push({ name, key: r.key });
    } else if (r.problem) {
      say(`release keys: ${file} ${r.problem} - not trusted`);
    } else if (name === 'release') {
      say(`release keys: ${file} is missing`);
    }
  }
  return entries.length ? keyRing(entries, log) : null;
}

let cached;   // undefined = not read yet; null = missing or unusable

/** The release key alone (a KeyObject or null). Verification uses trustedKeys(). */
export function releasePublicKey() {
  if (cached === undefined) cached = readPublicKeyFile(PUBLIC_KEY_FILE).key || null;
  return cached;
}
