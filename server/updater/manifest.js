import fs from 'node:fs';
import { createHash, sign, verify, KeyObject } from 'node:crypto';
import { canonical } from './canonical.js';
import { compareVersions, isPlainVersion } from './versions.js';

// UPDATER_V1 — chilla-X.Y.Z.manifest.json: { payload, sig }.
// sig = base64 Ed25519 over canonical(payload). Signed by scripts/build-bundle.mjs
// in CI with CHILLA_RELEASE_KEY, or by hand with the offline recovery key; verified
// here with the keys this version carries (release-key.js trustedKeys: the release key,
// then the recovery key). NOTHING in the payload is trusted before the signature check.
export const MANIFEST_KIND = 'chilla-release';
export const MANIFEST_V = 1;
export const MAX_MANIFEST_BYTES = 64 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const malformed = { ok: false, reason: 'malformed' };

export function makePayload({ version, minFrom, sha256, size, createdAt, notes = '' }) {
  return {
    kind: MANIFEST_KIND,
    v: MANIFEST_V,
    version,
    min_from: minFrom,
    sha256,
    size,
    created_at: createdAt,
    notes: String(notes).slice(0, 1000),
  };
}

export function signManifest(payload, privateKey) {
  const sig = sign(null, Buffer.from(canonical(payload), 'utf8'), privateKey).toString('base64');
  return { payload, sig };
}

/**
 * Never throws.
 * @param {string|Buffer|null} raw manifest file contents
 * @param {{publicKey: import('node:crypto').KeyObject|object|null, installedVersion: string|null}} opts
 *   publicKey: one KeyObject (named 'release'), or a key ring from release-key.js
 *   (trustedKeys / keyRing): the signature must verify with one of exactly its keys. A ring's
 *   log, if any, is told which key verified an accepted manifest.
 *   installedVersion exactly null = first install: skip the newer/min_from checks.
 *   Any other non-version value (undefined, '', 'garbage') is 'bad_installed'.
 * @returns {{ok:true, payload:object, signedBy:string} | {ok:false, reason:'malformed'|'no_key'|'bad_installed'|'bad_signature'|'not_newer'|'min_from'}}
 *   signedBy: the name of the key that verified it ('release' or 'recovery').
 */
export function verifyManifest(raw, opts = {}) {
  try {
    return verifyManifestUnsafe(raw, opts ?? {});
  } catch {
    return malformed;
  }
}

function verifyManifestUnsafe(raw, { publicKey, installedVersion }) {
  if (Buffer.isBuffer(raw) && raw.length > MAX_MANIFEST_BYTES) return malformed;
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) return malformed;
  let doc;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return malformed; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return malformed;
  const { payload, sig } = doc;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return malformed;
  if (typeof sig !== 'string' || !BASE64_RE.test(sig)) return malformed;
  if (!publicKey) return { ok: false, reason: 'no_key' };
  const keys = keysOf(publicKey);
  if (!keys.length) return { ok: false, reason: 'no_key' };
  if (installedVersion !== null && !isPlainVersion(installedVersion)) return { ok: false, reason: 'bad_installed' };

  // One signature, the same signed bytes for every key: valid under one of exactly these keys.
  let signedBy = null;
  try {
    const bytes = Buffer.from(canonical(payload), 'utf8');
    const sigBytes = Buffer.from(sig, 'base64');
    for (const { name, key } of keys) {
      if (verify(null, bytes, key, sigBytes)) { signedBy = name; break; }
    }
  } catch {
    return malformed;
  }
  if (!signedBy) return { ok: false, reason: 'bad_signature' };

  if (payload.kind !== MANIFEST_KIND || payload.v !== MANIFEST_V) return malformed;
  if (!isPlainVersion(payload.version) || !isPlainVersion(payload.min_from)) return malformed;
  if (typeof payload.sha256 !== 'string' || !SHA256_RE.test(payload.sha256)) return malformed;
  if (!Number.isInteger(payload.size) || payload.size <= 0) return malformed;

  if (installedVersion !== null) {
    if (compareVersions(payload.version, installedVersion) <= 0) return { ok: false, reason: 'not_newer' };
    if (compareVersions(installedVersion, payload.min_from) < 0) return { ok: false, reason: 'min_from' };
  }
  if (typeof publicKey.log === 'function') {
    try { publicKey.log(`release ${payload.version}: signature verified with the ${signedBy} key`); } catch { /* never stops a check */ }
  }
  return { ok: true, payload, signedBy };
}

/** [{name, key}] of a key ring; anything else is one key, the release key (as before rings). */
function keysOf(publicKey) {
  if (!(publicKey instanceof KeyObject) && typeof publicKey === 'object' && Array.isArray(publicKey.keys)) return publicKey.keys;
  return [{ name: 'release', key: publicKey }];
}

/** Size, then a streamed sha256 (never reads the whole bundle into memory). Never throws. */
export async function verifyTarball(tarPath, payload) {
  if (!payload || typeof payload !== 'object') return malformed;
  let st;
  try { st = fs.statSync(tarPath); } catch (err) { return readFailure(err); }
  if (st.size !== payload.size) return { ok: false, reason: 'bad_size' };
  try {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(tarPath)) hash.update(chunk);
    if (hash.digest('hex') !== payload.sha256) return { ok: false, reason: 'bad_hash' };
  } catch (err) {
    return readFailure(err);
  }
  return { ok: true };
}

function readFailure(err) {
  if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing_tar' };
  return { ok: false, reason: 'read_error', detail: err && err.code };
}
