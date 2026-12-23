import { layout } from './paths.js';
import { makeLogger } from './log.js';
import { readUpdateConfig, REPO, GITHUB_API } from './config.js';
import { notify } from './notify.js';
import { trustedKeys } from './release-key.js';
import { updateLock, UPDATE_LOCK_PORT } from './lock.js';

// UPDATER_V1 — the real wiring shared by update-cli.js and runtime.js. Tests build the
// same shape with testkit.testContext(), which is the ONLY place allowHttp may be set.
// Where releases come from, the release keys and https are fixed here: passing allowHttp,
// apiBase, repo or publicKey is a programming error and throws.
const FIXED = ['allowHttp', 'apiBase', 'repo', 'publicKey'];
const CHECK_TIMEOUT_MS = 15 * 1000;

/**
 * @param {object} o
 * @param {string} o.root          the install folder (EASYMED_ROOT)
 * @param {Function} [o.backupDb]  (dest) => copy of data\easymed.db; default null = apply.js uses db-copy's snapshotDb
 * @param {Function} [o.fetchImpl] for GitHub and Telegram
 * @param {Function} [o.now]       () => Date
 * @param {number} [o.lockPort]    the single-instance lock (default UPDATE_LOCK_PORT); tests give their own
 * @param {object} [o.lock]        an existing updateLock() to use instead of a new one (the server builds
 *                                 ONE context and ONE lock at start and hands them to the runtime)
 * @param {boolean} [o.echo]       also print log lines to the console (default true)
 * @returns the context flows.js takes:
 *   { L, repo, apiBase, publicKey, fetchImpl, allowHttp:false, now, log, notify(text) -> Promise<boolean>,
 *     backupDb, lock: { acquire, release, held }, sleep(ms), freeBytes: undefined, checkTimeoutMs }
 *   Nothing is bound or sent until a flow runs. notify reads data\update.json each time, never
 *   throws, and logs a failure as "telegram: <reason>" (never the token).
 */
export function makeContext(o = {}) {
  for (const k of FIXED) {
    if (Object.prototype.hasOwnProperty.call(o, k)) {
      throw new TypeError(`makeContext does not take ${k}: production wiring is fixed (tests use testkit.testContext)`);
    }
  }
  const {
    root, backupDb = null, fetchImpl = globalThis.fetch, now = () => new Date(), lockPort = UPDATE_LOCK_PORT, echo = true, lock = null,
  } = o;
  if (!root) throw new TypeError('makeContext needs root (the install folder)');
  if (lock !== null && !(lock && typeof lock.acquire === 'function' && typeof lock.release === 'function')) {
    throw new TypeError('makeContext: lock must be an updateLock() (acquire, release)');
  }
  const L = layout(root);
  const log = makeLogger(L.logFile, { echo });
  return {
    L,
    repo: REPO,
    apiBase: GITHUB_API,
    publicKey: trustedKeys({ log }),   // release + recovery key; update.log says which one verified a release
    fetchImpl,
    allowHttp: false,
    now,
    log,
    backupDb,
    lock: lock || updateLock({ port: lockPort, log }),   // a lost lock goes to update.log too
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    freeBytes: undefined,
    checkTimeoutMs: CHECK_TIMEOUT_MS,
    async notify(text) {
      const cfg = readUpdateConfig(L.configFile);
      return notify(cfg, text, {
        fetchImpl,
        onFail: (reason) => log('telegram: ' + reason + (reason === 'no-config' ? ' (no data\\update.json)' : '')),
      });
    },
  };
}
