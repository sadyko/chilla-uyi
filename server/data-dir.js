import path from 'node:path';
import { fileURLToPath } from 'node:url';

// UPDATER_V1 — the folder holding server/ and public/ (this file is server/data-dir.js).
export const CODE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Where the clinic's data lives. In an installed layout EasyMed.cmd sets
 * EASYMED_DATA_DIR to <install>\data, shared by every version under versions\.
 * A pair of surrounding double quotes (cmd `set X="C:\x"` keeps them) is stripped.
 * Unset:
 *  - code runs from <install>\versions\<v> (Node resolves the `current` junction):
 *    <install>\data, never <v>\data, so a forgotten variable cannot start a new
 *    empty clinic that prune() would later delete;
 *  - otherwise (npm start in a dev folder): <code root>\data, exactly as before.
 * Every server file takes the data folder from here — never from its own path.
 */
export function getDataDir(env = process.env, codeRoot = CODE_ROOT) {
  let v = env.EASYMED_DATA_DIR ? String(env.EASYMED_DATA_DIR).trim() : '';
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).trim();
  if (v) return path.resolve(v);
  if (path.basename(path.dirname(codeRoot)).toLowerCase() === 'versions') {
    return path.resolve(codeRoot, '..', '..', 'data');
  }
  return path.join(codeRoot, 'data');
}
