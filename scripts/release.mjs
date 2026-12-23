#!/usr/bin/env node
// UPDATER_V1 — npm run release -- 1.3.0
// Checks, shows RELEASE_NOTES.md, asks, then: version bump commit, tag v1.3.0,
// push both. GitHub Actions (release.yml) builds, signs and publishes; the clinic
// installs it at its next start or 07:30-08:00. See docs/RELEASING.md.
// A key change (docs/RELEASING.md, the release key), never by accident:
//   npm run release -- 1.4.0 --new-release-key <fingerprint>
//     a planned change: the committed release-public-key.pem is a NEW key, named exactly by
//     its fingerprint. CI signs with the OLD key (the secret is replaced only afterwards).
//   npm run release -- 1.4.0 --new-release-key <fingerprint> --recovery-key E:\chilla-recovery.key
//     a recovery release: built and signed HERE with the offline recovery key, then uploaded by
//     hand. release.config.json says "sign_with": "recovery", so CI refuses the tag and
//     publishes nothing.
// Each release rewrites release.config.json's new_release_key / sign_with: a key change
// never carries over to the next release.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  releaseProblem, bumpPackageJson, bumpLock, parseReleaseArgs, readRepoKeys, keyFilesProblem, newKeyProblem,
  normalizeFingerprint, signingProblem, withKeyChange,
} from './release-check.mjs';
import { buildBundle } from './build-bundle.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
const stop = (msg) => { console.error('Not released: ' + msg); process.exit(1); };

/** The public half of the recovery key file, for the checks before anything changes. Never printed. */
function recoverySigner(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return stop(`cannot read ${file} (${(e && e.code) || 'error'}): is the USB stick in?`); }
  try { return createPublicKey(createPrivateKey(text)); } catch { return stop(`${file} does not hold a private key`); }
}

async function main() {
  const args = parseReleaseArgs(process.argv.slice(2));
  if (args.problem) stop(args.problem);
  const { requested } = args;
  const pkgFile = path.join(REPO, 'package.json');
  const lockFile = path.join(REPO, 'package-lock.json');
  const cfgFile = path.join(REPO, 'release.config.json');
  const current = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version;
  let minFrom;
  try { minFrom = JSON.parse(fs.readFileSync(cfgFile, 'utf8')).min_from; } catch { minFrom = undefined; }
  git('fetch', 'origin', 'main');
  const [, behind] = git('rev-list', '--left-right', '--count', 'HEAD...origin/main').split(/\s+/).map(Number);
  const problem = releaseProblem({
    requested, current, minFrom,
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
    behind,
  });
  if (problem) stop(problem);

  // The keys this release ships, and the key change if one is named (CI checks it all again).
  const keys = readRepoKeys(REPO);
  const keysBad = keyFilesProblem(keys);
  if (keysBad) stop(keysBad);
  const newReleaseKey = args.newReleaseKey ? normalizeFingerprint(args.newReleaseKey) : null;
  if (args.newReleaseKey) {
    const bad = newKeyProblem(args.newReleaseKey, keys.release.key);
    if (bad) stop(bad);
  }
  const withRecovery = Boolean(args.recoveryKeyFile);
  if (withRecovery) {
    const bad = signingProblem({
      signer: recoverySigner(args.recoveryKeyFile), release: keys.release.key, recovery: keys.recovery.key,
      newReleaseKey, withRecovery: true, inCI: false,
    });
    if (bad) stop(bad);
  }

  const notesFile = path.join(REPO, 'RELEASE_NOTES.md');
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : '';
  console.log(`\nRelease ${current} -> ${requested}. Notes sent with it (RELEASE_NOTES.md):\n`);
  console.log(notes ? notes.split('\n').map((l) => '  | ' + l).join('\n') : '  (none)');
  if (newReleaseKey) {
    console.log(`\nKEY CHANGE: this release ships a NEW release key, ${newReleaseKey}.`);
    console.log(withRecovery
      ? 'It is built and signed HERE with the recovery key; you upload it by hand. CI refuses this tag and publishes nothing.'
      : 'CI signs it with the OLD key: do NOT replace the CHILLA_RELEASE_KEY secret until the clinic has installed it.');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('\nPublish to the clinic? (y/N) ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'y' && answer !== 'yes') { console.log('Nothing changed.'); return; }

  const before = new Map([pkgFile, lockFile, cfgFile].map((f) => [f, fs.readFileSync(f, 'utf8')]));
  fs.writeFileSync(pkgFile, bumpPackageJson(before.get(pkgFile), requested));
  fs.writeFileSync(lockFile, bumpLock(before.get(lockFile), requested));
  fs.writeFileSync(cfgFile, withKeyChange(before.get(cfgFile), { newReleaseKey, withRecovery }));

  let built = null;
  if (withRecovery) {
    // Built before anything is committed: a refusal leaves the repo as it was.
    try {
      built = buildBundle({ repo: REPO, outDir: path.join(REPO, 'dist'), env: {}, recoveryKeyFile: args.recoveryKeyFile, newReleaseKey });
    } catch (e) {
      for (const [f, text] of before) fs.writeFileSync(f, text);
      stop(`${e.message}. Nothing was committed.`);
    }
    console.log(`Built and signed with the recovery key: ${path.relative(REPO, built.tarPath)}, ${path.relative(REPO, built.manifestPath)}`);
  }

  const label = !newReleaseKey ? `Release ${requested}`
    : withRecovery ? `Release ${requested} (signed with the recovery key; new release key ${newReleaseKey})`
      : `Release ${requested} (new release key ${newReleaseKey})`;
  git('add', 'package.json', 'package-lock.json', 'release.config.json');
  git('commit', '-m', label);
  git('tag', '-a', `v${requested}`, '-m', label);
  git('push', 'origin', 'main');
  git('push', 'origin', `v${requested}`);
  if (!withRecovery) {
    console.log(`\nTagged v${requested} and pushed. Follow the build: gh run watch -R sadyko/chilla-uyi`);
    return;
  }
  console.log(`\nTagged v${requested} and pushed. CI refuses this tag on purpose and publishes nothing`
    + ' (if it waits for your approval, reject it). Upload your own build:\n');
  console.log(`  gh release create v${requested} "${built.tarPath}" "${built.manifestPath}" -R sadyko/chilla-uyi `
    + `--title "Chilla ${requested}" ${notes ? `--notes-file "${notesFile}"` : `--notes "Release ${requested}"`} --verify-tag --latest`);
  console.log('\nThen put the USB stick back in the drawer.');
}

// Only as the entry script: importing this file (a test, a tool) never releases anything.
const same = (x, y) => (process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y);
if (process.argv[1] && same(path.resolve(process.argv[1]), path.resolve(fileURLToPath(import.meta.url)))) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
