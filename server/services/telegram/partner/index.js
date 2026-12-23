// TELEGRAM_PARTNER_BOT_V1 — цикл опроса бота партнёров.
//
// Устроен как пациентский (../index.js) и живёт рядом с ним в том же
// процессе, но со своим токеном, своим offset и своей таблицей настроек —
// пациентский бот не меняется ни строкой. То же обязательство: цикл ловит ВСЕ
// ошибки, Telegram без интернета не должен мешать регистратуре.

import { getUpdates, TelegramError } from '../api.js';
import { readPartnerRow, getPartnerToken } from './settings.js';
import { handlePartnerUpdate } from './flow.js';
import { runReferralScan } from './notify.js';

const OFFSET_KEY = 'partner_updates_offset';
const POLL_TIMEOUT = 25;
const IDLE_RECHECK_MS = 5000;
const SCAN_INTERVAL_MS = 30000;

let running = false;
let stopping = false;

function readState(db, key, dflt = '') {
  const r = db.prepare('SELECT value FROM telegram_state WHERE key = ?').get(key);
  return r ? r.value : dflt;
}
function writeState(db, key, value) {
  db.prepare(`INSERT INTO telegram_state (key, value, updated_at)
              VALUES (?,?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(key, String(value));
}

function botConfig(db) {
  const row = readPartnerRow(db);
  if (!row || !row.enabled) return null;
  let token = '';
  try { token = getPartnerToken(db); } catch (e) {
    console.warn('[partner-bot] token unreadable:', e.message);
    return null;
  }
  return token ? { token } : null;
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

let wakeIdle = null;
function idleSleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { wakeIdle = null; resolve(); }, ms);
    if (t.unref) t.unref();
    wakeIdle = () => { clearTimeout(t); wakeIdle = null; resolve(); };
  });
}

// Настройки будят цикл сразу после сохранения токена.
export function wakePartnerBot() { if (wakeIdle) wakeIdle(); }
export function isPartnerBotRunning() { return running; }

export function startPartnerBot(db, { pollTimeout = POLL_TIMEOUT } = {}) {
  if (running) return;
  running = true;
  stopping = false;
  loop(db, pollTimeout).catch((e) => {
    console.error('[partner-bot] poller stopped by an uncaught error:', (e && e.stack) || e);
    running = false;
  });
  console.log('[partner-bot] poller started');
}

export function stopPartnerBot() { stopping = true; wakePartnerBot(); }

async function loop(db, pollTimeout) {
  let backoff = 1000;
  let lastScan = 0;
  while (!stopping) {
    const cfg = botConfig(db);
    if (!cfg) { await idleSleep(IDLE_RECHECK_MS); continue; }

    // Рассылка — в том же цикле, а не отдельным таймером (как push.js).
    if (Date.now() - lastScan > SCAN_INTERVAL_MS) {
      lastScan = Date.now();
      try { await runReferralScan(db, cfg.token); }
      catch (e) { console.warn('[partner-bot] referral scan:', (e && e.message) || e); }
    }

    try {
      const offset = Number(readState(db, OFFSET_KEY, '0')) || 0;
      // Длинный опрос короче интервала рассылки — иначе уведомления ждали бы
      // конца каждого 25-секундного опроса и уходили реже, чем обещано.
      const updates = await getUpdates(cfg.token, { offset, timeout: Math.min(pollTimeout, 20) });
      backoff = 1000;
      for (const u of updates) {
        writeState(db, OFFSET_KEY, u.update_id + 1);
        try { await handlePartnerUpdate(db, cfg.token, u); }
        catch (e) { console.warn('[partner-bot] update', u.update_id, 'not handled:', (e && e.message) || e); }
      }
    } catch (e) {
      const unauthorized = e instanceof TelegramError && e.status === 401;
      console.warn('[partner-bot] poll:', (e && e.message) || e);
      await sleep(unauthorized ? 60000 : backoff);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
  running = false;
  console.log('[partner-bot] poller stopped');
}
