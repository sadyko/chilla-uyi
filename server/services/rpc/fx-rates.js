// FX_RATE_V1 — курс доллара по дням: хранение, перенос на выходные, RPC.
//
// Курс дня D — строка с самой поздней датой не позже D: суббота и воскресенье
// берут пятничный, как в таблице владельца «Курс OFB». Ручной курс (source
// 'manual') главнее банковского: банк его никогда не перезаписывает.
//
// FX_DESK_V1 — курс правят администратор и финансист (FIN_ROLES, с учётом
// дополнительных ролей); смотреть месяц курса может и кассир — окно «Курс
// доллара» открывается и из кассы. fx_rate_for открыт любому вошедшему.

import { hasAnyRole, FIN_ROLES } from '../roles.js';
import { today } from '../domain/day.js';
import { fetchOfbPage, parseOfbPage, checkRate } from '../fx/ofb.js';
import { parseRate } from '../../../public/js/shared/fx.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

const RATE_VIEWERS = [...FIN_ROLES, 'cashier'];   // FX_DESK_V1

function requireRole(user, allowed) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, allowed)) throw new RpcError('Раздел «Финансы» вам не выдан.', 403);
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
  requireRole(user, FIN_ROLES);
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
  requireRole(user, FIN_ROLES);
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
  requireRole(user, FIN_ROLES);
  return fetchAndStore(db, deps);
}

export function fxSettingsSave(db, args, user) {
  requireRole(user, FIN_ROLES);
  const v = args && args.auto_fetch;
  const on = v === true || v === 1 || v === '1';
  db.prepare('UPDATE fx_settings SET auto_fetch = ? WHERE id = 1').run(on ? 1 : 0);
  return { settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get() };
}

// ---- FX_DESK_V1 — окно «Курс доллара»: месяц по дням ---------------------------

const YM = /^(\d{4})-(\d{2})$/;
const pad2 = (n) => String(n).padStart(2, '0');

function lastDayOf(y, m) {
  if (m === 2) return (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + delta;
  return Math.floor(i / 12) + '-' + pad2((i % 12) + 1);
}

/**
 * Месяц курса для окна «Курс доллара», свежие дни сверху. День без своей строки
 * берёт последний курс до него (carried_from — его дата); день раньше первого
 * курса — пустой. Текущий месяц кончается сегодняшним днём. prev_month — null,
 * если раньше этого месяца курсов нет; next_month — null у текущего месяца.
 * saved_by_name — кто вписал курс («вручную · <имя>»): только у дня со своей
 * строкой; у перенесённого и пустого дня, у курса банка — null.
 * deps.today — «сегодня» для тестов (как deps у fxFetchNow): запись в RPC
 * (index.js) передаёт только три аргумента, из запроса его не подменить.
 */
export function fxRatesMonth(db, args, user, deps = {}) {
  requireRole(user, RATE_VIEWERS);
  const t = deps.today || today(db);
  const current = t.slice(0, 7);
  const a = args || {};
  const month = a.month == null || a.month === '' ? current : a.month;
  const mm = typeof month === 'string' ? YM.exec(month) : null;
  if (!mm || Number(mm[2]) < 1 || Number(mm[2]) > 12) throw new RpcError('Месяц — в виде ГГГГ-ММ.', 400);
  if (month > current) throw new RpcError('Этот месяц ещё не наступил.', 400);

  const first = month + '-01';
  const last = month === current ? Number(t.slice(8, 10)) : lastDayOf(Number(mm[1]), Number(mm[2]));
  const own = new Map(db.prepare(`SELECT r.day, r.buy, r.sell, r.source, u.full_name AS saved_by_name
                                    FROM fx_rates r LEFT JOIN users u ON u.id = r.saved_by
                                   WHERE r.currency = 'USD' AND r.day BETWEEN ? AND ?`)
    .all(first, month + '-' + pad2(last)).map((r) => [r.day, r]));
  let carry = db.prepare(`SELECT day, buy, sell, source FROM fx_rates
                           WHERE currency = 'USD' AND day < ? ORDER BY day DESC LIMIT 1`).get(first) || null;
  const hasEarlier = !!carry;

  const days = [];
  for (let d = 1; d <= last; d++) {
    const day = month + '-' + pad2(d);
    const r = own.get(day);
    if (r) {
      carry = r;
      days.push({ day, buy: r.buy, sell: r.sell, source: r.source, carried_from: null, saved_by_name: r.saved_by_name ?? null });
    } else if (carry) {
      days.push({ day, buy: carry.buy, sell: carry.sell, source: carry.source, carried_from: carry.day, saved_by_name: null });
    } else {
      days.push({ day, buy: null, sell: null, source: null, carried_from: null, saved_by_name: null });
    }
  }
  days.reverse();

  return {
    month,
    days,
    prev_month: hasEarlier ? shiftMonth(month, -1) : null,
    next_month: month === current ? null : shiftMonth(month, 1),
    today: t,
    settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get(),
  };
}
