#!/usr/bin/env node
// UPDATER_V1 — entry for EasyMed.cmd and recover.cmd:
//   update-cli.js boot            before the server starts (start-up update)
//   update-cli.js crashed <code>  after the server exited with anything but 75
//   update-cli.js recover         recover.cmd: one version back
//   update-cli.js check | status  for people (check asks GitHub now: checkAndStage with force)
// Exit code: flows.js's exitCodeFor(result) (4 already running, 6 database missing, 7 install
// broken, 75 from crashed when it staged a fix for a confirmed version that keeps crashing, so
// EasyMed.cmd goes to boot at once, else 0 so EasyMed.cmd goes on to start the server); 2 for bad usage; 0 for an
// unexpected error (logged with [updater]). recover: recoverReport's code (8 when it did not
// go back, so recover.cmd does not say "start EasyMed again"). Needs EASYMED_ROOT, which only EasyMed.cmd and
// recover.cmd set. Every command but status goes through a flows function, which takes the
// update lock itself; main() always ends with process.exit so a lingering socket cannot keep it.
// The launchers test these codes literally, and run the same command with another installed
// version's update-cli.js when this one ends with any other (their :other; EASYMED_TOOL_FAILED
// then holds the code): every release's update-cli.js must keep to these codes and commands,
// and must still read the update-state.json of a newer version (docs/RELEASING.md section 2).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeContext } from './updater/context.js';
import { layout } from './updater/paths.js';
import {
  runBoot, runCrashed, runRecover, checkAndStage, exitCodeFor, brokenText, notifyOnce, NOT_PUT_BACK,
} from './updater/flows.js';
import { readCurrent, listVersions } from './updater/junction.js';
import { readState } from './updater/state.js';
import { isPlainVersion } from './updater/versions.js';
import { RECOVER_NOT_DONE_EXIT } from './updater/exit-codes.js';
import { isRunDirectly } from './updater/run-directly.js';

const USAGE = 'usage: update-cli.js boot | crashed <exit code> | recover | check | status';

// This tool's own version: the name of its versions\<v> folder (installed), else null.
const OWN = (() => {
  const v = path.basename(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  return isPlainVersion(v) ? v : null;
})();

/**
 * EasyMed.cmd and recover.cmd set EASYMED_TOOL_FAILED (an exit code) when the update tool of
 * `current` ended with none of its codes (node.exe could not load it: a file missing or
 * damaged) and they run this one in its place. Said in update.log, and to the owner once a
 * day per version: the launcher comes back here on every pass. Never throws.
 */
async function ranInPlace(ctx, cmd, env) {
  const code = String(env.EASYMED_TOOL_FAILED || '');
  if (!/^-?\d{1,10}$/.test(code)) return;
  const cur = readCurrent(ctx.L);
  const what = cur ? `EasyMed ${cur}` : 'the current EasyMed version';
  try {
    ctx.log(`${cmd}: run by the launcher in place of the update tool of ${what}, which exited ${code}`);
    await notifyOnce(ctx, `tool_failed:${cur || 'current'}`, `Chilla: the update tool of ${what} failed (exit ${code}), `
      + `so the launcher used the one of ${OWN ? `version ${OWN}` : 'another version'} for "${cmd}". A file of `
      + `${cur || 'that version'} may be missing or damaged: see the EasyMed window and data\\update.log.`);
  } catch { /* the command itself still runs */ }
}

// EasyMed.cmd's :nodata line, word for word (update-cli.test.js keeps them in step).
export const NODATA_TEXT = 'База данных недоступна или повреждена — программа не запущена. Копии сохранены в data\\backups. Сообщите владельцу.';

// Why a rollback of an unconfirmed update must wait (flows.js handleRollback: retry), in plain words.
const WAIT_REASON = {
  db_in_use: 'another program has data\\easymed.db open',
  no_space: 'there is not enough free disk space',
  sqlite_unavailable: 'the SQLite module cannot be loaded',
  restore_failed: 'the copy from before the update could not be put back',
  state_write_failed: 'data\\update-state.json cannot be written',
};
const FAIL_REASON = {
  from_missing: (r) => `the version before it, ${r.from}, is no longer on this PC`,
  state_write_failed: () => 'data\\update-state.json cannot be written',
  repoint_failed: () => 'the program link cannot be moved',
};
const plain = (table, r) => (table[r.reason] ? (typeof table[r.reason] === 'function' ? table[r.reason](r) : table[r.reason]) : String(r.reason || 'unknown'));

/**
 * What recover.cmd shows for a runRecover result, and its exit code. Every action runRecover
 * can return has its own true line; only `nothing` says there is no older version.
 * @returns {{ text: string, code: number }}
 */
export function recoverReport(r) {
  const a = r && r.action;
  const notDone = (text) => ({ text, code: RECOVER_NOT_DONE_EXIT });
  switch (a) {
    // recovered: from = the version left, to = the older one now linked.
    case 'recovered': return { text: `EasyMed now runs ${r.to} (was ${r.from}).`, code: exitCodeFor(r) };
    // rolled_back: an unconfirmed update was undone, so from = the version now linked, to = the failed one.
    // ... and when its database copy was needed but could not be put back (flows.js NOT_PUT_BACK), that too
    case 'rolled_back': return {
      text: `EasyMed now runs ${r.now || r.from}: the unfinished update to ${r.to} was undone.`
        + (!r.restored && NOT_PUT_BACK.includes(r.reason) ? ' The copy of the database from before the update could NOT be put '
          + 'back: check the data before staff work (docs/RELEASING.md section 9).' : ''),
      code: exitCodeFor(r),
    };
    case 'repaired': return { text: `The program folder link was repaired: EasyMed runs ${r.now}.`, code: exitCodeFor(r) };
    case 'nothing': return { text: 'There is no older version on this PC to go back to.', code: exitCodeFor(r) };
    case 'broken': return { text: brokenText(r), code: exitCodeFor(r) };
    case 'stop_data': return { text: `${NODATA_TEXT}\nNothing was changed.`, code: exitCodeFor(r) };
    case 'already_running': return { text: 'EasyMed (or its updater) is still running, so nothing was changed.', code: exitCodeFor(r) };
    case 'lock_lost': return { text: 'The updater lost its lock midway, so nothing was changed.', code: exitCodeFor(r) };
    case 'lock_failed': return notDone(`recover.cmd cannot take the updater's lock (${r.code || 'error'}), so nothing was changed. See data\\update.log.`);
    case 'state_unreadable': return notDone('update-state.json cannot be read, so nothing was changed. Call the developer.');
    case 'retry':
      if (r.reason === 'repoint_failed') {
        return notDone(`The unfinished update to ${r.to} is not fully undone: the program link could not be moved back to ${r.from}. `
          + 'Close every EasyMed window, then run recover.cmd again: it finishes this step.');
      }
      return notDone(`The unfinished update to ${r.to} cannot be undone right now (${plain(WAIT_REASON, r)}). Nothing was changed. `
        + 'Close every EasyMed window and any program that has data\\easymed.db open, then run recover.cmd again.'
        + (r.reason === 'no_space' ? ' Free some disk space first.' : ''));
    case 'rollback_failed':
      return notDone(`The unfinished update to ${r.to} cannot be undone (${plain(FAIL_REASON, r)}). Nothing was changed. Call the developer.`);
    case 'recover_failed': return notDone(`Going back failed (${plain(FAIL_REASON, r)}); nothing was changed.`);
    default: return notDone(`recover.cmd could not finish: ${a || 'no result'}. See data\\update.log.`);
  }
}

// Imported here, not at the top, so that the database copy is only loaded when a switch needs it.
async function backupFromFile(dbFile, dest, log) {
  const { snapshotDb } = await import('./updater/db-copy.js');
  return snapshotDb(dbFile, dest, { log });
}

/**
 * @param {string[]} argv  the arguments after the script name
 * @param {{ctx?: object, env?: object}} [o]  ctx: a ready context (tests); else one is built from env.EASYMED_ROOT
 * @returns {Promise<number>} the exit code
 */
export async function run(argv, { ctx = null, env = process.env } = {}) {
  const [cmd, arg] = argv;
  try {
    if (!ctx) {
      const root = env.EASYMED_ROOT;
      if (!root) {
        console.log('EASYMED_ROOT is not set: this is not an installed EasyMed folder. Nothing to do.');
        return 0;
      }
      const dbFile = layout(root).dbFile;
      ctx = makeContext({ root, backupDb: (dest) => backupFromFile(dbFile, dest, (m) => ctx.log(m)) });
    }
    await ranInPlace(ctx, cmd, env);
    switch (cmd) {
      case 'boot': {
        const r = await runBoot(ctx);
        ctx.log('boot: ' + JSON.stringify(r));
        if (r.action === 'broken') console.log('\n' + brokenText(r));
        return exitCodeFor(r);
      }
      case 'crashed': {
        const r = await runCrashed(ctx, Number(arg));
        return exitCodeFor(r);
      }
      case 'recover': {
        const r = await runRecover(ctx);
        ctx.log('recover: ' + JSON.stringify(r));
        const { text, code } = recoverReport(r);
        console.log('\n' + text);
        return code;
      }
      case 'check': {
        // a person asking now: not held back by the 10-minute gap or the download back-off, only
        // by GitHub's rate limit (flows.js checkGate); a failed download still counts in the back-off
        const r = await checkAndStage(ctx, { force: true });
        console.log(JSON.stringify(r, null, 2));
        return exitCodeFor(r);
      }
      case 'status':
        console.log(JSON.stringify({ current: readCurrent(ctx.L), versions: listVersions(ctx.L), state: readState(ctx.L.stateFile) }, null, 2));
        return 0;
      default:
        console.log(USAGE);
        return 2;
    }
  } catch (e) {
    console.error('[updater] ' + ((e && e.stack) || e));
    if (cmd === 'recover') {
      console.log('\n' + recoverReport({ action: 'unexpected error' }).text);
      return RECOVER_NOT_DONE_EXIT;
    }
    return 0;
  }
}

async function main() {
  const code = await run(process.argv.slice(2));
  process.exit(code);
}

if (isRunDirectly(process.argv[1], import.meta.url)) {
  main();
}
