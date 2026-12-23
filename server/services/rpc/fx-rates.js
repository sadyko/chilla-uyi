// FX_RATE_V1 — курс доллара по дням: хранение, перенос на выходные, RPC.
//
// Курс дня D — строка с самой поздней датой не позже D: суббота и воскресенье
// берут пятничный, как в таблице владельца «Курс OFB». Ручной курс (source
// 'manual') главнее банковского: банк его никогда не перезаписывает.

import { hasAnyRole } from '../roles.js';
import { today } from '../domain/day.js';
import { fetchOfbPage, parseOfbPage, checkRate } from '../fx/ofb.js';
import { parseRate } from '../../../public/js/shared/fx.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function requireAdmin(user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, ['admin'])) throw new RpcError('Your role is not allowed to perform this action.', 403);
}

/** {day, buy, sell, source} последнего курса не позже day, или null. */
export function rateFor(db, day) {
  return db.prepare(`SELECT day, buy, sell, source FROM fx_rates
                      WHERE currency = 'USD' AND day <= ? ORDER BY day DESC LIMIT 1`).get(day) || null;
}

/** Банковский курс под датой страницы; ручной курс того же дня остаётся. */
export function saveOfbRate(db, { day, buy, sell }) {
  const ex = db.prepare("SELECT source FROM fx_rates WHERE day = ? AND currency = 'USD'").get(day);
  if (ex && ex.source === 'manual') return { saved: false };
  db.prepare(`INSERT INTO fx_rates (day, currency, buy, sell, source) VALUES (?, 'USD', ?, ?, 'ofb')
              ON CONFLICT(day, currency) DO UPDATE SET buy = excluded.buy, sell = excluded.sell,
                source = 'ofb', saved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), saved_by = NULL`)
    .run(day, buy, sell ?? null);
  return { saved: true };
}

/** Прочитать страницу банка и сохранить курс. Никогда не бросает: ошибка — в fx_settings.last_error. */
export async function fetchAndStore(db, deps = {}) {
  const todayStr = today(db);
  db.prepare("UPDATE fx_settings SET last_try_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = 1").run();
  try {
    const html = await (deps.fetchPage || fetchOfbPage)(deps);
    const r = parseOfbPage(html);
    if (r.error) throw new Error(r.error);
    const prev = db.prepare("SELECT buy FROM fx_rates WHERE currency = 'USD' AND day < ? ORDER BY day DESC LIMIT 1").get(r.day);
    const bad = checkRate(r, { today: todayStr, previousBuy: prev ? prev.buy : null });
    if (bad) throw new Error(bad);
    const s = saveOfbRate(db, r);
    db.prepare("UPDATE fx_settings SET last_error = '' WHERE id = 1").run();
    return { ok: true, day: r.day, buy: r.buy, sell: r.sell, saved: s.saved };
  } catch (e) {
    const why = String((e && e.message) || e).slice(0, 300);
    db.prepare('UPDATE fx_settings SET last_error = ? WHERE id = 1').run(why);
    return { ok: false, error: why };
  }
}

// ---- RPC --------------------------------------------------------------------

/** Курс на день (по умолчанию сегодня). Курс банка — не секрет: виден любому сотруднику. */
export function fxRateFor(db, args, user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  const a = args || {};
  const day = typeof a.day === 'string' && YMD.test(a.day) ? a.day : today(db);
  const rate = rateFor(db, day);
  return { day, rate, stale: !!rate && rate.day < day };
}

export function fxRatesList(db, _args, user) {
  requireAdmin(user);
  const t = today(db);
  return {
    today: t,
    current: rateFor(db, t),
    settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get(),
    rows: db.prepare(`SELECT r.day, r.buy, r.sell, r.source, r.saved_at, u.full_name AS saved_by_name
                        FROM fx_rates r LEFT JOIN users u ON u.id = r.saved_by
                       WHERE r.currency = 'USD' ORDER BY r.day DESC LIMIT 31`).all(),
  };
}

export function fxRateSet(db, args, user) {
  requireAdmin(user);
  const a = args || {};
  const day = typeof a.day === 'string' ? a.day : '';
  const d = new Date(day + 'T00:00:00Z');
  if (!YMD.test(day) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) {
    throw new RpcError('Дата — существующий день в виде ГГГГ-ММ-ДД.', 400);
  }
  if (day > today(db)) throw new RpcError('Курс на будущий день вписать нельзя.', 400);
  const buy = parseRate(a.buy);
  if (buy === null) throw new RpcError('Курс — число от 1 000 до 100 000, до двух знаков после запятой.', 400);
  db.prepare(`INSERT INTO fx_rates (day, currency, buy, sell, source, saved_by) VALUES (?, 'USD', ?, NULL, 'manual', ?)
              ON CONFLICT(day, currency) DO UPDATE SET buy = excluded.buy, sell = NULL, source = 'manual',
                saved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), saved_by = excluded.saved_by`)
    .run(day, buy, user.id);
  return { rate: rateFor(db, day) };
}

export async function fxFetchNow(db, _args, user, deps = {}) {
  requireAdmin(user);
  return fetchAndStore(db, deps);
}

export function fxSettingsSave(db, args, user) {
  requireAdmin(user);
  const v = args && args.auto_fetch;
  const on = v === true || v === 1 || v === '1';
  db.prepare('UPDATE fx_settings SET auto_fetch = ? WHERE id = 1').run(on ? 1 : 0);
  return { settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get() };
}
