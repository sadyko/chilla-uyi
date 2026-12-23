import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { why, removeStaleTemps } from './util.js';

// UPDATER_V1 — data\update-memo.json: bookkeeping whose loss is harmless, kept apart from
// update-state.json so that writing it can never harm the switch, rollback or bad lists:
//   notified        { "<key>": "YYYY-MM-DD" }  once-a-day Telegram dedupe (today's keys only)
//   rollbackRetries { to, count }              crashed: a rollback that had to wait, in a row
//   crashes         { version, at: [iso] }     crashed: recent crashes of a confirmed version
//   nextSwitchAt    { to, at }                 boot: no switch to `to` before `at` (a failed one)
//   checkTimeouts   n                          check: GitHub timeouts in a row
//   rateLimited     { since, last }            check, crashed: GitHub rate limits in a row (flows.js rateLimited)
//   crashFix        { version, at }            crashed: the last look for a fix of a crash loop (once an hour)
// Losing an update (two processes, a power cut) costs at most a repeated message or one more
// try. Written atomically (temp file + rename), without fsync. Nothing here ever throws.

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const TRIES = 10;   // as update-state.json: an antivirus scan can hold the file for a moment
const noop = () => {};
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pause = (i) => 50 + (i % 3) * 25;   // as state.js: about 0.7 s over all tries

/**
 * The memo: {} when the file is missing, or damaged (logged; the next write replaces it);
 * null when it cannot be read (EISDIR, EPERM after a few tries...): then nothing can be
 * deduplicated, and the caller decides what that means.
 */
export function readMemo(file, log = noop) {
  let raw;
  for (let i = 1; ; i += 1) {
    try { raw = fs.readFileSync(file, 'utf8'); break; } catch (e) {
      if (e && e.code === 'ENOENT') return {};
      if (!RETRY_CODES.has(e && e.code) || i >= TRIES) {
        log(`update-memo.json cannot be read (${why(e)})`);
        return null;
      }
      sleepSync(pause(i));
    }
  }
  try {
    const v = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (isObj(v)) return v;
  } catch { /* damaged */ }
  log('update-memo.json is damaged - it is started again (only message bookkeeping is lost)');
  return {};
}

function writeMemo(file, memo, log) {
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    removeStaleTemps(file);   // left by a power cut; never throws
    fs.writeFileSync(tmp, JSON.stringify(memo, null, 2) + '\n');
    for (let i = 1; ; i += 1) {
      try { fs.renameSync(tmp, file); return true; } catch (e) {
        if (!RETRY_CODES.has(e && e.code) || i >= TRIES) throw e;
        sleepSync(pause(i));
      }
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    log(`cannot write update-memo.json (${why(e)})`);
    return false;
  }
}

/**
 * Read the memo, let fn change it in place, write it back. True if written. False (logged)
 * when it cannot be read (fn is not called), when fn throws, or when it cannot be written.
 */
export function updateMemo(file, fn, log = noop) {
  const memo = readMemo(file, log);
  if (!memo) return false;
  try { fn(memo); } catch (e) {
    log(`update-memo.json not changed (${why(e)})`);
    return false;
  }
  return writeMemo(file, memo, log);
}
