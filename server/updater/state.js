import fs from 'node:fs';
import path from 'node:path';
import { isPlainVersion } from './versions.js';

// UPDATER_V1 — data\update-state.json:
//   pending  { from, to, backup, at, startedAt?, restore? } while a switch is unconfirmed (see apply.js)
//   bad      versions that failed here; never staged or applied again
//   last     { ok, from, to, at, reason? } — the latest outcome
//   notified { "<key>": "YYYY-MM-DD" } — once-a-day Telegram dedupe
//   (other keys, e.g. lastCheckAt, are kept as they are)
// Written durably: temp file, fsync, copy of the old good file to .bak, rename.
// If the main file is unreadable (power cut), .bak is used.
const defaults = () => ({ pending: null, bad: [], last: null, notified: {} });
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Only ENOENT is "missing". Other read errors (antivirus lock, EBUSY) are retried
// briefly and then thrown: they must never be mistaken for a missing/damaged file.
function parse(file, { fsImpl = fs, sleep = sleepSync, tries = 10 } = {}) {
  let raw;
  for (let i = 1; ; i += 1) {
    try { raw = fsImpl.readFileSync(file, 'utf8'); break; } catch (e) {
      if (e.code === 'ENOENT') return { missing: true };
      if (!RETRY_CODES.has(e.code) || i >= tries) throw e;
      sleep(50 + (i % 3) * 25);
    }
  }
  try {
    const v = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (isObj(v)) return { value: v };
  } catch { /* fall through */ }
  return { corrupt: true };
}

function normalize(v, log) {
  let pending = isObj(v.pending) ? v.pending : null;
  if (pending && !(isPlainVersion(pending.from) && isPlainVersion(pending.to))) {
    if (log) log('update-state.json: ignoring a pending entry without valid from/to versions');
    pending = null;
  }
  return {
    ...v,
    pending,
    bad: Array.isArray(v.bad) ? v.bad.filter((x) => typeof x === 'string') : [],
    last: isObj(v.last) ? v.last : null,
    notified: isObj(v.notified) ? v.notified : {},
  };
}

export function readState(file, log, opts) {
  const main = parse(file, opts);
  if (main.value) return normalize(main.value, log);
  if (main.corrupt && log) log('update-state.json is damaged; trying update-state.json.bak');
  const bak = parse(file + '.bak', opts);
  if (bak.value) {
    const st = normalize(bak.value, null);
    // .bak is older than the main file: its pending may already be confirmed. Never resurrect it.
    if (isObj(bak.value.pending)) {
      const p = bak.value.pending;
      if (log) log(`state: recovered from .bak - pending dropped (was ${p.from} -> ${p.to})`);
    }
    st.pending = null;
    return st;
  }
  if (log && (main.corrupt || bak.corrupt)) log('update-state.json and its backup are unusable; starting from defaults');
  return defaults();
}

/**
 * Is the update history lost or incomplete, so that relink.js must not guess a version?
 *  - update-state.json and its .bak are both damaged (or one damaged, the other missing):
 *    readState fell back to its defaults;
 *  - update-state.json is not usable and readState used the .bak, but the .bak holds a
 *    pending switch: it is one write behind a switch whose outcome (the version that then
 *    ran and migrated the database) was only in the lost main file. readState drops that
 *    pending entry, so its `last` would name the version from before the switch.
 * Neither file there (a fresh folder) is not damaged. Throws like readState on a persistent read error.
 */
export function stateDamaged(file, opts) {
  const main = parse(file, opts);
  if (main.value) return false;
  const bak = parse(file + '.bak', opts);
  if (bak.value) return Boolean(isObj(bak.value.pending));
  return Boolean(main.corrupt || bak.corrupt);
}

// NOTE: concurrent writers from different processes can still lose updates (read-modify-write
// is not locked). That is why the single-instance lock (plan carry-forward item (a),
// Tasks 11-14) is required.
export function writeState(file, state, { fsImpl = fs, sleep = sleepSync, tries = 10, log = null } = {}) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fsImpl.openSync(tmp, 'w');
  try {
    try {
      fsImpl.writeSync(fd, JSON.stringify(state, null, 2) + '\n');
      fsImpl.fsyncSync(fd);
    } finally {
      fsImpl.closeSync(fd);
    }
  } catch (e) {
    try { fsImpl.unlinkSync(tmp); } catch { /* gone */ }
    throw e;
  }
  // keep the last good file as .bak (only if it parses)
  try { if (parse(file).value) fsImpl.copyFileSync(file, file + '.bak'); } catch { /* best effort */ }
  for (let i = 1; ; i += 1) {
    try {
      fsImpl.renameSync(tmp, file);
      break;
    } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= tries) {
        try { fsImpl.unlinkSync(tmp); } catch { /* gone */ }
        throw e;
      }
      sleep(50 + (i % 3) * 25);
    }
  }
  // Flush the renamed file too (best effort). The rename has already put the new state in
  // place, so a failure here is logged, never thrown: throwing would make the caller act
  // as if the write had not happened.
  for (let i = 1; ; i += 1) {
    try {
      const fd = fsImpl.openSync(file, 'r+');
      try { fsImpl.fsyncSync(fd); } finally { fsImpl.closeSync(fd); }
      return;
    } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= tries) {
        if (log) log(`update-state.json was written, but flushing it to disk failed (${e.code || e.message}); continuing`);
        return;
      }
      sleep(50 + (i % 3) * 25);
    }
  }
}

export function updateState(file, change, log) {
  const s = readState(file, log);
  change(s);
  writeState(file, s);
  return s;
}
