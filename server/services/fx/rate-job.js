// FX_RATE_V1 — фоновое чтение курса. Построено как telegram/daily-report-job.js:
// частая дешёвая проверка «пора ли» (чистая функция shouldTry), а отметки —
// в базе, поэтому перезапуск сервера ничего не дублирует.
//
// Днём (08:00–20:00) не чаще раза в час, пока за сегодня курса нет: максимум
// 12 запросов в день. В выходной банк показывает пятницу — сегодняшнего курса не
// будет, и задача так и будет пробовать раз в час; это дёшево и безвредно.

import { today } from '../domain/day.js';
import { fetchAndStore } from '../rpc/fx-rates.js';

const CHECK_MS = 30 * 60 * 1000;
const GAP_MS = 60 * 60 * 1000;

export function shouldTry({ autoFetch, nowHour, hasToday, lastTryAt, nowMs }) {
  if (!autoFetch || hasToday) return false;
  if (nowHour < 8 || nowHour >= 20) return false;
  const last = lastTryAt ? Date.parse(lastTryAt) : NaN;
  // отметка из будущего (часы переставили) не должна блокировать задачу
  return !(Number.isFinite(last) && nowMs >= last && nowMs - last < GAP_MS);
}

function localHourNow(db) {
  const r = db.prepare("SELECT CAST(strftime('%H', 'now', 'localtime') AS INTEGER) h").get();
  return r ? r.h : new Date().getHours();
}

export async function runRateJobOnce(db, deps = {}) {
  const s = db.prepare('SELECT * FROM fx_settings WHERE id = 1').get();
  const todayStr = today(db);
  const ok = shouldTry({
    autoFetch: !!s && s.auto_fetch === 1,
    nowHour: deps.nowHour ?? localHourNow(db),
    hasToday: !!db.prepare("SELECT 1 FROM fx_rates WHERE currency = 'USD' AND day = ?").get(todayStr),
    lastTryAt: s && s.last_try_at,
    nowMs: deps.nowMs ?? Date.now(),
  });
  if (!ok) return { tried: false };
  return { tried: true, ...(await fetchAndStore(db, deps)) };
}

export function startRateJob(db) {
  const tick = () => {
    runRateJobOnce(db).then((r) => {
      if (!r || !r.tried) return;
      if (!r.ok) console.log('[fx-rate]', `не получен: ${r.error}`);
      else if (r.saved) console.log('[fx-rate]', `курс ${r.buy} на ${r.day}`);
      else console.log('[fx-rate]', `курс на ${r.day} уже есть (вручную)`);
    }).catch((e) => console.warn('[fx-rate]', (e && e.message) || e));
  };
  const first = setTimeout(tick, 10 * 1000); first.unref?.();
  const every = setInterval(tick, CHECK_MS); every.unref?.();
  return [first, every];
}
