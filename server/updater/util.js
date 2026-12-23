import fs from 'node:fs';
import path from 'node:path';

// UPDATER_V1 — small helpers shared by apply.js, flows.js and memo.js.

export const MB = 1024 * 1024;

/** Whole megabytes, for log lines and messages. */
export const mb = (n) => Math.round(n / MB);

/** An error's code (or message): what a log line shows. Never a stack. */
export const why = (e) => (e && (e.code || e.message)) || String(e);

/** A shallow copy of o without `keys`. */
export function without(o, ...keys) {
  const r = { ...o };
  for (const k of keys) delete r[k];
  return r;
}

/** Free bytes on the disk that holds dir, or null when it cannot be told. */
export function defaultFreeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return null; }
}

/**
 * Remove the temp files a write of `file` left behind (a power cut between writing the temp
 * file and renaming it): files beside it named exactly `<basename>.<something>.tmp`, older
 * than maxAgeMs by their own time stamp (a write in progress takes milliseconds). Nothing
 * else in the folder is touched. Errors are ignored. Returns how many were removed.
 */
export function removeStaleTemps(file, { maxAgeMs = 60 * 60 * 1000 } = {}) {
  const dir = path.dirname(file);
  const head = path.basename(file) + '.';
  const tail = '.tmp';
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }
  let removed = 0;
  for (const n of names) {
    if (!(n.startsWith(head) && n.endsWith(tail) && n.length > head.length + tail.length)) continue;
    try {
      const f = path.join(dir, n);
      const st = fs.lstatSync(f);
      if (!st.isFile() || !(Date.now() - st.mtimeMs > maxAgeMs)) continue;
      fs.rmSync(f);
      removed += 1;
    } catch { /* gone, or not ours to remove */ }
  }
  return removed;
}
