import { isPlainVersion } from './versions.js';

// UPDATER_V1 — the one rule for linking a missing `current` again, shared by the updater
// (flows.js healCurrent: boot, recover) and the one-time setup (install/setup/setup-core.mjs).
//
// The database has been migrated by the version that last ran on it. Linking any other
// version without the updater's switchTo (database copy, pending entry) would run older
// code on a newer database, or newer code with no way back. So:
//   known = the version the update history last saw running: state.last (ok ? to : from),
//           else state.installed.version (what setup put in place).
//   a pending switch in the state: none. Which version the database belongs to depends on
//               how far the switch got; only flows.js's own `prefer` path (the pending `to`,
//               started "as it is" when it cannot be rolled back) may link then.
//   known set:  exactly known, if its folder is complete and it is not marked bad; else none
//               (never an older one, never a newer one). Setup can then fetch exactly known.
//   no known:   the state could not be read (readState threw, both update-state.json and its
//               .bak are damaged, or the .bak used is one write behind a switch: state.js
//               stateDamaged) -> none; exactly one complete, not-bad version -> that
//               one (the version setup installed); otherwise -> none.
// Pure: the caller lists the complete version folders (isUsableVersionDir) and reads the state.

/** The version the update history last saw running, or null. */
export function knownVersion(s) {
  if (!s || typeof s !== 'object') return null;
  const l = s.last && typeof s.last === 'object' ? s.last : null;
  if (l) {
    const v = l.ok ? l.to : l.from;
    if (isPlainVersion(v)) return v;
  }
  const i = s.installed && typeof s.installed === 'object' ? s.installed : null;
  return i && isPlainVersion(i.version) ? i.version : null;
}

/**
 * @param {object} o
 * @param {string[]} o.usable   versions whose folders are complete, any order (bad ones included or not)
 * @param {object} o.state      readState's result
 * @param {boolean} [o.stateOk] false: the state could not be read (state.js stateDamaged, or readState threw)
 * @returns {{version:string, known:string|null} | {version:null, known:string|null, reason:string, from?, to?}}
 *   reason: state_unreadable | pending_switch (with from, to) | known_bad | known_missing |
 *   no_history_many | nothing_usable
 */
export function relinkPick({ usable, state, stateOk = true }) {
  const bad = state && Array.isArray(state.bad) ? state.bad : [];
  const ok = [...new Set((usable || []).filter((v) => isPlainVersion(v) && !bad.includes(v)))];
  if (!stateOk) return { version: null, known: null, reason: 'state_unreadable' };
  const p = state && state.pending && typeof state.pending === 'object' ? state.pending : null;
  if (p) return { version: null, known: null, reason: 'pending_switch', from: p.from, to: p.to };
  const known = knownVersion(state);
  if (known) {
    if (bad.includes(known)) return { version: null, known, reason: 'known_bad' };
    return ok.includes(known) ? { version: known, known } : { version: null, known, reason: 'known_missing' };
  }
  if (ok.length === 1) return { version: ok[0], known: null };
  return { version: null, known: null, reason: ok.length ? 'no_history_many' : 'nothing_usable' };
}

/** Why nothing was linked, for logs and messages. */
export function relinkProblem(r) {
  switch (r && r.reason) {
    case 'state_unreadable': return 'update-state.json cannot be read (or only an older copy of it), so it is not known which version ran last';
    case 'pending_switch': return `the update from ${r.from} to ${r.to} is not finished, so it is not known which version the database belongs to`;
    case 'known_bad': return `the version that ran last (${r.known}) is marked as failed`;
    case 'known_missing': return `the folder of the version that ran last (${r.known}) is missing or incomplete`;
    case 'no_history_many': return 'several versions are on disk and the update history does not say which one ran last';
    default: return 'no usable version is on disk';
  }
}

/** What the person should do when nothing could be linked. */
export function relinkAdvice(r) {
  return r && r.reason === 'known_missing'
    ? `Run setup again: it can fetch exactly version ${r.known}.`
    : 'Call the developer: no version can be started safely.';
}
