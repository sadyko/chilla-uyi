#!/usr/bin/env node
// UPDATER_V1 — builds dist/chilla-setup/, the folder taken to the clinic:
//   setup.cmd  setup.mjs  setup-core.mjs  setup-lib.mjs  package.json (type: module)  README.txt
//   updater/   the updater modules + release-public-key.pem + recovery-public-key.pem, so even
//              the very first install is signature-checked (by either key)
// No node_modules: nothing the kit imports loads better-sqlite3 (db-copy.js loads it only
// on first use, and setup copies the database as plain files).
// Rebuild it after any release-key or recovery-key change. It holds no secrets: it refuses a
// .pem that holds a private key, and both public keys must be there.
//   node scripts/make-setup.mjs [--out <folder>]      (default dist/chilla-setup)
// --out is replaced only when it is absent, empty, or an earlier kit: .chilla-setup-kit first,
// then nothing but kit files all the way down (updater\ only *.js and the public keys, no
// links); never a drive root.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_KEY_NAME, RECOVERY_KEY_NAME, readPublicKeyFile } from '../server/updater/release-key.js';
import { keyFilesProblem } from './release-check.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(REPO, 'install', 'setup');
const UPD = path.join(REPO, 'server', 'updater');
export const KIT_FILES = ['setup.cmd', 'setup.mjs', 'setup-core.mjs', 'setup-lib.mjs', 'package.json', 'README.txt', 'updater'];

export const README = [
  'EasyMed Chilla - one-time setup',
  '',
  '1. Copy this folder to the clinic server PC (any place, e.g. the Desktop).',
  '2. Double-click setup.cmd and answer its questions.',
  '3. When Windows asks whether node.exe may use the network: Allow (never Cancel).',
  '',
  'After setup EasyMed starts with Windows and installs new versions by itself.',
  'Setup never changes the old EasyMed folder: it copies its data\\ folder.',
  '',
  'If this clinic reaches the internet only through a proxy',
  '(Node.js does not use the Windows proxy settings or a PAC file):',
  '  1. Open cmd and type:',
  '       set HTTPS_PROXY=http://<proxy address>:<port>',
  '  2. In the same window, start setup.cmd (drag it into the window, press Enter).',
  '     Setup then offers to save HTTPS_PROXY and NODE_USE_ENV_PROXY=1 for this',
  '     Windows user, so that EasyMed uses the proxy too. By hand instead:',
  '       setx HTTPS_PROXY http://<proxy address>:<port>',
  '       setx NODE_USE_ENV_PROXY 1',
  '     then log off and on again.',
  '',
].join('\r\n');

// Written into every kit: only a folder carrying it (and nothing but kit files) is ever replaced.
export const KIT_MARK = '.chilla-setup-kit';

const KEY_FILES = [PUBLIC_KEY_NAME, RECOVERY_KEY_NAME];
const isUpdaterFile = (name) => /^[A-Za-z0-9_.-]+\.js$/.test(name) || KEY_FILES.includes(name);

/**
 * The first thing in an earlier kit that a kit does not hold, or null. Top level: KIT_MARK and
 * KIT_FILES only, plain files, and updater\ a plain folder of *.js files and the public keys only.
 * Links and special files are never part of a kit (and never followed).
 */
function notKitContent(dir) {
  const odd = (e, p) => (e.isSymbolicLink() || (!e.isDirectory() && !e.isFile()) ? `${p} (a link or a special file)` : p);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name === 'updater') {
      if (e.isSymbolicLink() || !e.isDirectory()) return odd(e, p);
      for (const u of fs.readdirSync(p, { withFileTypes: true })) {
        if (u.isSymbolicLink() || !u.isFile() || !isUpdaterFile(u.name)) return odd(u, path.join(p, u.name));
      }
      continue;
    }
    if (e.isSymbolicLink() || !e.isFile() || !(e.name === KIT_MARK || KIT_FILES.includes(e.name))) return odd(e, p);
  }
  return null;
}

/**
 * May buildKit replace `out`? Only a folder that is absent, empty, or an earlier kit: KIT_MARK
 * first, then nothing but kit files all the way down (notKitContent). Never a drive root.
 * Throws with the reason; returns the absolute path.
 */
export function checkKitOut(out) {
  const abs = path.resolve(String(out || ''));
  if (path.dirname(abs) === abs) throw new Error(`--out ${abs} is a drive root: give a folder for the kit.`);
  let st;
  try { st = fs.lstatSync(abs); } catch (e) {
    if (e.code === 'ENOENT') return abs;
    throw e;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`--out ${abs} is not a plain folder: not replaced.`);
  const names = fs.readdirSync(abs);
  if (!names.length) return abs;
  if (!names.includes(KIT_MARK)) throw new Error(`--out ${abs} is not empty and was not made by make-setup (no ${KIT_MARK}): not replaced.`);
  const bad = notKitContent(abs);
  if (bad) throw new Error(`--out ${abs} holds ${bad}, which is not part of a kit: not replaced.`);
  return abs;
}

/**
 * @param {string} out
 * @param {{updaterDir?: string}} [o]  where the updater modules and both public keys come from
 *   (default server/updater; tests give a copy with throwaway keys)
 */
export function buildKit(out, { updaterDir = UPD } = {}) {
  out = checkKitOut(out);
  // both public keys, checked before anything is replaced: a kit trusts exactly these two
  const keyBad = keyFilesProblem({
    release: readPublicKeyFile(path.join(updaterDir, PUBLIC_KEY_NAME)),
    recovery: readPublicKeyFile(path.join(updaterDir, RECOVERY_KEY_NAME)),
  });
  if (keyBad) throw new Error(keyBad + '.');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'updater'), { recursive: true });
  fs.writeFileSync(path.join(out, KIT_MARK), 'Made by scripts/make-setup.mjs. The next build replaces this whole folder.\r\n');

  // cmd.exe needs CRLF whatever the working copy has.
  fs.writeFileSync(path.join(out, 'setup.cmd'), fs.readFileSync(path.join(SRC, 'setup.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));
  for (const f of ['setup.mjs', 'setup-core.mjs', 'setup-lib.mjs']) fs.copyFileSync(path.join(SRC, f), path.join(out, f));
  fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2) + '\n');

  for (const f of fs.readdirSync(updaterDir)) {
    const keep = (f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'testkit.js') || KEY_FILES.includes(f);
    if (keep) fs.copyFileSync(path.join(updaterDir, f), path.join(out, 'updater', f));
  }
  fs.writeFileSync(path.join(out, 'README.txt'), README);
  return out;
}

function main(argv) {
  const i = argv.indexOf('--out');
  const out = i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : path.join(REPO, 'dist', 'chilla-setup');
  try {
    buildKit(out);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  console.log('Built ' + out);
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(path.resolve(process.argv[1]), path.resolve(fileURLToPath(import.meta.url)))) main(process.argv.slice(2));
