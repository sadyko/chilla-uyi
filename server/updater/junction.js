import fs from 'node:fs';
import path from 'node:path';
import { isPlainVersion, sortVersionsDesc } from './versions.js';

// UPDATER_V1 — `current` is a directory junction to versions\<v>. Node creates
// and removes junctions without elevation (verified by the easymed reference,
// docs/plans/2026-08-24-node-native-updates.md there).

const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * The version `current` points at, or null. Null unless ALL hold: current is a
 * link that resolves, it resolves directly inside L.versionsDir, the folder name
 * is a plain X.Y.Z, and server\index.js exists in it. (A dangling junction, or one
 * leading outside versions\, is "no current".)
 */
export function readCurrent(L) {
  try {
    const real = fs.realpathSync(L.current);
    const realVersions = fs.realpathSync(L.versionsDir);
    if (norm(path.dirname(real)) !== norm(realVersions)) return null;
    const v = path.basename(real);
    if (!isPlainVersion(v)) return null;
    if (!fs.existsSync(path.join(real, 'server', 'index.js'))) return null;
    return v;
  } catch {
    return null;
  }
}

/** Remove the junction itself. NEVER recursive: that could walk into a version folder.
 *  A real, non-empty folder named `current` makes this throw and is left intact. */
export function removeCurrentLink(L, fsImpl = fs) {
  try {
    fsImpl.unlinkSync(L.current);
    return;
  } catch (e) {
    if (e.code === 'ENOENT') return;
    if (e.code !== 'EPERM' && e.code !== 'EISDIR') throw e;
  }
  fsImpl.rmdirSync(L.current);   // removes a junction; throws ENOTEMPTY on a real folder
}

/** Remove-then-create (Windows cannot rename over a junction). If creating the new
 *  link fails, the old link is put back (best effort) and the error is rethrown. */
export function pointCurrent(L, version, fsImpl = fs) {
  const target = path.join(L.versionsDir, String(version));
  if (!isPlainVersion(version) || !fsImpl.existsSync(path.join(target, 'server', 'index.js'))) {
    throw new Error('not a version folder: ' + target);
  }
  let oldTarget = null;
  try { oldTarget = String(fsImpl.readlinkSync(L.current)); } catch { /* none */ }
  removeCurrentLink(L, fsImpl);
  try {
    fsImpl.symlinkSync(target, L.current, 'junction');
  } catch (e) {
    if (oldTarget) {
      try { fsImpl.symlinkSync(oldTarget, L.current, 'junction'); } catch { /* best effort */ }
    }
    throw e;
  }
}

/** Folder names under versions\ that are plain X.Y.Z, newest first. */
export function listVersions(L) {
  let names = [];
  try {
    names = fs.readdirSync(L.versionsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* no versions folder yet */ }
  return sortVersionsDesc(names);
}
