#!/usr/bin/env node
// UPDATER_V1 — build and sign ONE release: dist/chilla-<v>.tar.gz + chilla-<v>.manifest.json.
// Runs in CI (.github/workflows/release.yml); never shipped. The signing key comes
// from CHILLA_RELEASE_KEY (PEM text) or CHILLA_RELEASE_KEY_FILE (a path).
//   node scripts/build-bundle.mjs --out dist
// Every bundle carries BOTH public keys (release-public-key.pem, recovery-public-key.pem): the
// clinic accepts a release signed by either. By default the signing key must be the bundled
// release key, as before. Two deliberate exceptions (docs/RELEASING.md, the release key):
//   --new-release-key <fingerprint>  (or "new_release_key" in release.config.json)
//       a KEY CHANGE: the bundled release key is not the signing key. Refused unless the
//       fingerprint names the bundled release-public-key.pem exactly.
//   --recovery-key <file>  (needs "sign_with": "recovery" in release.config.json)
//       sign with the offline recovery key instead of CHILLA_RELEASE_KEY. Never in CI: the
//       owner builds on their own PC and uploads by hand. Always a key change, so it needs
//       new_release_key too.
// INCLUDE BY ALLOW-LIST: a new top-level folder ships only if added to INCLUDE.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makePayload, signManifest, verifyManifest } from '../server/updater/manifest.js';
import { keyRing } from '../server/updater/release-key.js';
import { packFiles, tarCommand } from '../server/updater/tar.js';
import { isPlainVersion } from '../server/updater/versions.js';
import { assetNames } from '../server/updater/github.js';
import {
  minFromProblem, readRepoKeys, keyFilesProblem, keyChangeConfig, normalizeFingerprint, signingProblem, RELEASE_PEM, RECOVERY_PEM,
} from './release-check.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const INCLUDE = ['server', 'public', 'node_modules', 'install', 'package.json', 'package-lock.json', 'RELEASE_NOTES.md'];
// The bundle is a public download. These never ship, wherever they sit in the tree.
const FORBIDDEN = [
  /(^|\/)\.env($|\.)/i,
  /\.key$/i,
  /\.log$/i,
  /\.db-(wal|shm|journal)$/i,
  /(^|\/)\.claude(\/|$)/i,
  /(^|\/)lis[- _]?forwarder(\/|$)/i,
  /\.(db|sqlite3?|bak|p12|pfx)$/i,   // a stray database copy or a backup in server/ or public/
  /\.pem$/i,                         // keys and certificates, except the two public keys below
];
// The only .pem files that ship. Their content is checked too: a PUBLIC Ed25519 key each.
export const PUBLIC_KEYS = [RELEASE_PEM, RECOVERY_PEM];
const isForbidden = (p) => !PUBLIC_KEYS.includes(p) && FORBIDDEN.some((re) => re.test(p));
const EXCLUDE = [
  /\.test\.(c|m)?js$/,
  /(^|\/)__tests__\//,
  /^server\/updater\/testkit\.js$/,
  /^node_modules\/better-sqlite3\/(deps|src)\//,
  /^node_modules\/better-sqlite3\/prebuilds\/(?!win32-x64\.node$)/,
  /^node_modules\/\.bin\//,
  /^node_modules\/\.package-lock\.json$/,
  /^install\/setup\//,
];
const MUST_HAVE = [
  'server/index.js', 'server/update-cli.js', RELEASE_PEM, RECOVERY_PEM,
  'install/EasyMed.cmd', 'install/recover.cmd', 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
];

export function shouldInclude(rel) {
  const p = rel.replace(/\\/g, '/');
  return INCLUDE.some((i) => p === i || p.startsWith(i + '/')) && !EXCLUDE.some((re) => re.test(p)) && !isForbidden(p);
}

/** True when a tar entry name is something the public bundle must never carry. */
export function isForbiddenEntry(name) {
  const p = name.replace(/\\/g, '/').replace(/^\.\//, '');
  return isForbidden(p);
}

export function collectFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isSymbolicLink()) continue;   // never follow a link out of the tree
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (INCLUDE.some((i) => i === r || i.startsWith(r + '/') || r.startsWith(i + '/'))) walk(path.join(dir, d.name), r);
      } else if (shouldInclude(r)) {
        out.push(r);
      }
    }
  };
  walk(root, '');
  return out.sort();
}

/** A refusal: its message is for the owner, printed as `build-bundle: <message>`. */
export class BuildRefused extends Error {}
const refuse = (msg) => { throw new BuildRefused(msg); };

/** GitHub Actions, or any CI that sets CI. */
export function isCI(env) {
  if (env.GITHUB_ACTIONS === 'true') return true;
  const ci = String(env.CI ?? '').trim().toLowerCase();
  return ci !== '' && ci !== '0' && ci !== 'false';
}

function listTar(tarPath) {
  const { exe, extra } = tarCommand();
  return execFileSync(exe, [...extra, '-tzf', tarPath], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true })
    .split(/\r?\n/).filter(Boolean);
}

/** The private key that signs, from the recovery file or CHILLA_RELEASE_KEY(_FILE). Never printed. */
function signingKey({ env, recoveryKeyFile }) {
  if (recoveryKeyFile) {
    let text;
    try { text = fs.readFileSync(recoveryKeyFile, 'utf8'); } catch (e) {
      refuse(`cannot read the --recovery-key file ${recoveryKeyFile} (${(e && e.code) || 'error'}): is the USB stick in?`);
    }
    try { return createPrivateKey(text); } catch { refuse(`the --recovery-key file ${recoveryKeyFile} does not hold a private key`); }
  }
  const pem = env.CHILLA_RELEASE_KEY
    || (env.CHILLA_RELEASE_KEY_FILE && fs.readFileSync(env.CHILLA_RELEASE_KEY_FILE, 'utf8'));
  if (!pem) refuse('set CHILLA_RELEASE_KEY (PEM text) or CHILLA_RELEASE_KEY_FILE');
  try { return createPrivateKey(pem); } catch { return refuse('CHILLA_RELEASE_KEY does not hold a private key'); }
}

/**
 * Build and sign one release from `repo` into `outDir`. Throws BuildRefused with the reason.
 * @param {object} o
 * @param {string} [o.repo]             the tree to pack (default this repo)
 * @param {string} o.outDir
 * @param {object} [o.env]              CHILLA_RELEASE_KEY / CHILLA_RELEASE_KEY_FILE, CI / GITHUB_ACTIONS
 * @param {string|null} [o.newReleaseKey]   --new-release-key (must agree with release.config.json if both)
 * @param {string|null} [o.recoveryKeyFile] --recovery-key
 * @param {Function} [o.now]
 * @returns {{tarPath, manifestPath, payload, files:number, signedBy:'release'|'recovery'|'old release', keyChange:boolean}}
 */
export function buildBundle({ repo = REPO, outDir, env = process.env, newReleaseKey = null, recoveryKeyFile = null, now = () => new Date() }) {
  const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  if (!isPlainVersion(version)) refuse(`package.json version "${version}" is not X.Y.Z`);
  const config = JSON.parse(fs.readFileSync(path.join(repo, 'release.config.json'), 'utf8'));
  const minFrom = config.min_from;
  // the same rule as npm run release (release-check.mjs), for a tag pushed by hand
  const low = minFromProblem(version, minFrom);
  if (low) refuse(low);

  // The keys, before anything is packed: both public keys present and public, the key change
  // named exactly, the recovery key only by hand.
  const keys = readRepoKeys(repo);
  const keysBad = keyFilesProblem(keys);
  if (keysBad) refuse(keysBad);
  const change = keyChangeConfig(config);
  if (change.problem) refuse(change.problem);
  let named = change.newReleaseKey;
  if (newReleaseKey !== null && newReleaseKey !== undefined) {
    const flag = normalizeFingerprint(newReleaseKey);
    if (!flag) refuse(`--new-release-key must be the 64 hex digit fingerprint of the new release key (got "${newReleaseKey}")`);
    if (named && named !== flag) refuse(`--new-release-key ${flag} and new_release_key ${named} in release.config.json name different keys`);
    named = flag;
  }
  const inCI = isCI(env);
  if (change.withRecovery && !recoveryKeyFile) {
    refuse(inCI
      ? 'this release is signed by hand with the offline recovery key ("sign_with": "recovery" in release.config.json): CI never '
        + 'signs it and publishes nothing. The owner uploads their own build (docs/RELEASING.md, a recovery release)'
      : '"sign_with": "recovery" in release.config.json: give the recovery key file with --recovery-key <file>');
  }
  if (recoveryKeyFile && !change.withRecovery) {
    refuse('--recovery-key needs "sign_with": "recovery" in release.config.json, so that CI never signs this release too '
      + '(npm run release -- X.Y.Z --new-release-key <fingerprint> --recovery-key <file> writes it)');
  }
  const withRecovery = Boolean(recoveryKeyFile);
  if (withRecovery && inCI) refuse('the recovery key never signs in CI: build a recovery release on your own PC');
  const privateKey = signingKey({ env, recoveryKeyFile: withRecovery ? recoveryKeyFile : null });
  if (privateKey.asymmetricKeyType !== 'ed25519') refuse(`the signing key is ${privateKey.asymmetricKeyType}, not Ed25519`);
  const signer = createPublicKey(privateKey);
  const signBad = signingProblem({ signer, release: keys.release.key, recovery: keys.recovery.key, newReleaseKey: named, withRecovery, inCI });
  if (signBad) refuse(signBad);

  const files = collectFiles(repo);
  for (const f of MUST_HAVE) {
    if (files.includes(f)) continue;
    refuse(`${f} is missing from the bundle`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const names = assetNames(version);
  const listFile = path.join(outDir, `files-${version}.txt`);
  fs.writeFileSync(listFile, files.join('\n') + '\n');
  const tarPath = path.join(outDir, names.tar);
  fs.rmSync(tarPath, { force: true });
  packFiles({ cwd: repo, listFile, outFile: tarPath });
  fs.rmSync(listFile);

  // Second look at what was really packed: nothing private may be in a public download.
  const packed = listTar(tarPath).map((n) => n.replace(/\\/g, '/').replace(/^\.\//, ''));
  const bad = packed.filter(isForbiddenEntry);
  const absent = PUBLIC_KEYS.filter((k) => !packed.includes(k));
  if (bad.length || absent.length) {
    fs.rmSync(tarPath, { force: true });
    refuse(bad.length ? `the tarball carries ${bad.length} forbidden file(s), e.g. ${bad[0]}` : `the tarball lacks ${absent[0]}`);
  }

  const bytes = fs.readFileSync(tarPath);
  const notesFile = path.join(repo, 'RELEASE_NOTES.md');
  const payload = makePayload({
    version, minFrom,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    createdAt: now().toISOString(),
    notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '',
  });
  const doc = signManifest(payload, privateKey);
  const json = JSON.stringify(doc);

  // What the clinic will check, caught here before anything is published. Normal and recovery
  // releases verify with the keys they ship (as the release AFTER them will be checked);
  // a planned key change is signed by the OLD release key, which the bundle no longer ships.
  const keyChange = Boolean(named);
  const expected = withRecovery ? 'recovery' : keyChange ? null : 'release';
  const own = verifyManifest(json, { publicKey: keyRing([{ name: 'signer', key: signer }]), installedVersion: null });
  if (!own.ok) refuse(`the manifest does not verify with its own signing key (${own.reason})`);
  if (expected) {
    const shipped = keyRing([{ name: 'release', key: keys.release.key }, { name: 'recovery', key: keys.recovery.key }]);
    const check = verifyManifest(json, { publicKey: shipped, installedVersion: null });
    if (!check.ok || check.signedBy !== expected) {
      refuse(`the signature does not verify with ${expected === 'release' ? RELEASE_PEM : RECOVERY_PEM} (${check.reason || check.signedBy})`);
    }
  }

  const manifestPath = path.join(outDir, names.manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(doc, null, 2) + '\n');
  return { tarPath, manifestPath, payload, files: files.length, signedBy: expected || 'old release', keyChange };
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  const v = argv[i + 1];
  if (!v || v.startsWith('--')) throw new BuildRefused(`${name} needs a value`);
  return v;
}

function main(argv) {
  const known = new Set(['--out', '--new-release-key', '--recovery-key']);
  try {
    for (let i = 0; i < argv.length; i += 2) {
      if (!known.has(argv[i])) throw new BuildRefused(`unknown option ${argv[i]} (--out <dir> [--new-release-key <fingerprint>] [--recovery-key <file>])`);
    }
    const outDir = path.resolve(REPO, argValue(argv, '--out') || 'dist');
    const r = buildBundle({
      outDir, env: process.env, newReleaseKey: argValue(argv, '--new-release-key'), recoveryKeyFile: argValue(argv, '--recovery-key'),
    });
    console.log(`${path.basename(r.tarPath)}: ${r.files} files, ${(r.payload.size / 1048576).toFixed(1)} MB, sha256 ${r.payload.sha256}`);
    console.log(`${path.basename(r.manifestPath)}: signed with the ${r.signedBy} key, min_from ${r.payload.min_from}`
      + (r.keyChange ? `; ships a NEW release key (${RELEASE_PEM})` : ''));
  } catch (e) {
    if (!(e instanceof BuildRefused)) throw e;
    console.error('build-bundle: ' + e.message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main(process.argv.slice(2));
