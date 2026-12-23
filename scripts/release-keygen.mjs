#!/usr/bin/env node
// UPDATER_V1 — makes a release key pair, ONCE, on the owner's PC. Never prints a private key.
//   node scripts/release-keygen.mjs            the RELEASE key (CI signs with it):
//     %USERPROFILE%\.chilla-release\release.key  PRIVATE: the GitHub secret CHILLA_RELEASE_KEY + an offline copy
//     server/updater/release-public-key.pem      public: committed, ships in every release and setup kit
//   node scripts/release-keygen.mjs --recovery  (npm run keygen:recovery) the offline RECOVERY key:
//     %USERPROFILE%\.chilla-release\recovery.key PRIVATE: moved to a USB stick kept offline; never
//                                                on GitHub, never in CI, deleted from the PC
//     server/updater/recovery-public-key.pem     public: committed, ships in every release and setup kit
//   --private <file>   put the private key there instead (e.g. straight onto the USB stick)
//   --public <file>    put the public key there instead (tests)
//   node scripts/release-keygen.mjs --fingerprint <file>
//     the fingerprint of a public key file, or of the public half of a private key file (the
//     key itself is never shown), and which committed key it is. To check a USB stick.
// Refuses to overwrite either file: a new key orphans every installed clinic unless it comes
// through a key-change release (docs/RELEASING.md, the release key).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { keyFingerprint, readPublicKeyFile } from '../server/updater/release-key.js';
import { RELEASE_PEM, RECOVERY_PEM } from './release-check.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const KINDS = {
  release: { privateName: 'release.key', publicRel: RELEASE_PEM },
  recovery: { privateName: 'recovery.key', publicRel: RECOVERY_PEM },
};

/** The default files of a kind: { privateFile, publicFile }. */
export function defaultFiles(kind, { home = os.homedir(), repo = REPO } = {}) {
  const k = KINDS[kind];
  return { privateFile: path.join(home, '.chilla-release', k.privateName), publicFile: path.join(repo, ...k.publicRel.split('/')) };
}

const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const inside = (file, dir) => {
  const rel = path.relative(norm(dir), norm(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Make one key pair. Checks everything before it writes anything. Throws with the reason.
 * The private file is created 'wx' (never over an existing file), readable by its owner only
 * where the file system has such modes.
 * @returns {{privateFile, publicFile, fingerprint}}  fingerprint: of the public key
 */
// KEYGEN_DRIVE_ROOT_V1 — create the folder only when it is missing. The private
// key goes straight onto a USB stick, i.e. into the root of a drive (E:\), and on
// Windows Node's recursive mkdir of a drive root fails with EPERM although the
// folder is there.
function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function makeKeyPair({ kind = 'release', privateFile, publicFile, repo = REPO }) {
  if (!KINDS[kind]) throw new Error(`unknown key kind ${kind}`);
  if (!privateFile || !publicFile) throw new Error('makeKeyPair needs privateFile and publicFile');
  privateFile = path.resolve(privateFile);
  publicFile = path.resolve(publicFile);
  if (norm(privateFile) === norm(publicFile)) throw new Error('the private and the public key cannot be the same file');
  if (inside(privateFile, repo)) {
    throw new Error(`Refusing: ${privateFile} is inside the repository (${repo}). A private key must never be where it could be committed.`);
  }
  for (const f of [privateFile, publicFile]) {
    if (fs.existsSync(f)) {
      throw new Error(`Refusing: ${f} already exists. A new key would make every installed clinic refuse updates `
        + '(unless it comes through a key-change release, docs/RELEASING.md). Nothing was written.');
    }
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  ensureDir(path.dirname(privateFile));
  fs.writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
  ensureDir(path.dirname(publicFile));
  fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  return { privateFile, publicFile, fingerprint: keyFingerprint(publicKey) };
}

/**
 * The fingerprint of a public key file, or of the public half of a private key file. Throws
 * with the reason. Never returns or prints key material.
 * @returns {{fingerprint, private: boolean, is: string|null}}  is: the committed .pem it matches
 */
export function fingerprintOf(file, { repo = REPO } = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`cannot read ${file} (${(e && e.code) || 'error'})`); }
  let key;
  const isPrivate = /PRIVATE KEY/i.test(text);
  if (isPrivate) {
    try { key = createPublicKey(createPrivateKey(text)); } catch { throw new Error(`${file} does not hold a usable private key`); }
  } else {
    const r = readPublicKeyFile(file);
    if (!r.key) throw new Error(`${file} ${r.problem || 'is missing'}`);
    key = r.key;
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${file} holds a ${key.asymmetricKeyType} key, not Ed25519`);
  let is = null;
  for (const rel of [RELEASE_PEM, RECOVERY_PEM]) {
    const c = readPublicKeyFile(path.join(repo, ...rel.split('/')));
    if (c.key && c.key.equals(key)) is = rel;
  }
  return { fingerprint: keyFingerprint(key), private: isPrivate, is };
}

/** What the owner is told after makeKeyPair. No key material. */
export function afterText(kind, r, { privateGiven = false } = {}) {
  if (kind === 'recovery') {
    return [
      `Recovery private key: ${r.privateFile}`,
      '  It is NOT a GitHub secret and never goes to CI or GitHub. Copy the file; never open it.',
      privateGiven
        ? '  1. If that is not already the USB stick, copy it onto one now (best: two sticks), then delete it here.'
        : '  1. Copy it onto a USB stick now (best: two sticks).',
      privateGiven
        ? `  2. Nothing of it may stay on this PC's disk: del "${r.privateFile}" if it is on this PC.`
        : `  2. Then delete it from this PC: del "${r.privateFile}"`,
      '  3. Keep the stick offline, in a drawer. To check it later:',
      '       node scripts/release-keygen.mjs --fingerprint <the file on the stick>',
      `Recovery public key:  ${r.publicFile}  (commit this file: every release and setup kit carries it)`,
      `Fingerprint:          ${r.fingerprint}  (write it down with the stick)`,
    ].join('\n');
  }
  return [
    `Private key: ${r.privateFile}`,
    '  -> store it as the GitHub secret CHILLA_RELEASE_KEY (environment "release") and keep an offline copy.',
    `Public key:  ${r.publicFile}  (commit this file)`,
    `Fingerprint: ${r.fingerprint}  (a key change names the new key by it: --new-release-key)`,
  ].join('\n');
}

export const USAGE = 'node scripts/release-keygen.mjs [--recovery] [--private <file>] [--public <file>]\n'
  + '       node scripts/release-keygen.mjs --fingerprint <file>';

/** The command line: { mode:'make', kind, privateFile, publicFile, privateGiven } | { mode:'fingerprint', file } | { problem }. */
export function parseKeygenArgs(argv, opts = {}) {
  let kind = 'release';
  let privateFile = null;
  let publicFile = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--recovery') { kind = 'recovery'; continue; }
    if (a === '--fingerprint' || a === '--private' || a === '--public') {
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) return { problem: `${a} needs a file\n${USAGE}` };
      i += 1;
      if (a === '--fingerprint') {
        if (argv.length !== 2) return { problem: `--fingerprint takes one file and nothing else\n${USAGE}` };
        return { mode: 'fingerprint', file: v };
      }
      if (a === '--private') privateFile = v; else publicFile = v;
      continue;
    }
    return { problem: `unknown argument ${a}\n${USAGE}` };
  }
  const d = defaultFiles(kind, opts);
  return { mode: 'make', kind, privateFile: privateFile || d.privateFile, publicFile: publicFile || d.publicFile, privateGiven: Boolean(privateFile) };
}

function main(argv) {
  const a = parseKeygenArgs(argv);
  try {
    if (a.problem) throw new Error(a.problem);
    if (a.mode === 'fingerprint') {
      const r = fingerprintOf(a.file);
      console.log(`Fingerprint: ${r.fingerprint}`);
      console.log(r.private ? '  (of the public half of this private key; the key itself is not shown)' : '  (a public key)');
      console.log(r.is ? `  = ${r.is}` : `  matches neither ${RELEASE_PEM} nor ${RECOVERY_PEM}`);
      return;
    }
    const r = makeKeyPair({ kind: a.kind, privateFile: a.privateFile, publicFile: a.publicFile });
    console.log(afterText(a.kind, r, { privateGiven: a.privateGiven }));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

const same = (x, y) => (process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y);
if (process.argv[1] && same(path.resolve(process.argv[1]), path.resolve(fileURLToPath(import.meta.url)))) main(process.argv.slice(2));
