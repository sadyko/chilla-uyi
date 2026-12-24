// APP_VERSION_V1 — «Версия X»: which version of the program is running.
//
// The answer is the `version` in the code folder's own package.json. Installed,
// the code runs from versions\<v>\, so that file IS the running version; the data
// folder is shared by every version and says nothing about it. Read once, when the
// server loads. Any logged-in role may ask (requireAuth guards /api/rpc);
// /api/health stays { ok: true }, so nothing is told before login.
import fs from 'node:fs';
import path from 'node:path';
import { CODE_ROOT } from '../../data-dir.js';

/** The `version` of <codeRoot>/package.json, or null when it cannot be read. */
export function readVersion(codeRoot = CODE_ROOT) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8')).version;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export const APP_VERSION = readVersion();

export function appVersion(_db, _args, _user) {
  return { version: APP_VERSION };
}
