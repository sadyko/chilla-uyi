// "Was this file started by node, or only imported?" for update-cli.js and the
// setup kit's setup.mjs.
//
// The launcher starts the update tool through the `current` junction
// (current\server\update-cli.js). Node resolves the junction in import.meta.url
// (versions\<v>\server\update-cli.js) but not in process.argv[1], so comparing
// the two paths as written says "imported", and the tool silently did nothing:
// no switch, no rollback, no recover. Both sides are compared as real paths, and
// without regard to letter case on Windows.
//
// Part of the frozen contract between releases (docs/RELEASING.md §2): every
// release's update-cli.js must still run when started through `current`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function real(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

/** @param {string|undefined} argv1 process.argv[1]  @param {string} metaUrl import.meta.url of the entry file */
export function isRunDirectly(argv1, metaUrl) {
  if (!argv1) return false;
  const started = real(path.resolve(argv1));
  const self = real(fileURLToPath(metaUrl));
  return process.platform === 'win32' ? started.toLowerCase() === self.toLowerCase() : started === self;
}
