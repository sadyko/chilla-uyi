// Server-side cash-shift RPCs (cash register / drawer reconciliation).
// All money math (expected drawer, over/short) is computed here from DB
// rows — client-supplied amounts are never trusted. Every handler runs its
// DB work inside db.transaction(...)() for atomicity.

import { isLocalToday, localDate, today } from '../domain/day.js';
import { outstandingWhere } from '../domain/money.js';
import { assertTransition } from '../domain/lifecycle.js';
import { hasAnyRole } from '../roles.js';
import { USD_MAX } from '../../../public/js/shared/fx.js';   // USD_PAY_V1
import { countsAsInflow, inflowSql } from '../../../public/js/shared/payment-methods.js';   // DEPOSIT_REVENUE_V1
import { tillCategoryFor } from '../finance/till-map.js';   // FIN_SHIFT_V1 — текст старого экрана → статья

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const SHIFT_ROLES = ['admin', 'cashier'];
// Upper bound on any single money input. Guards round2() from overflowing a
// huge-but-finite value (e.g. 1e308) to Infinity, which would poison a shift's
// stored expected/over_short and any report that SUMs across shifts.
const MAX_MONEY = 1e12;

function requireRole(user, allowed) {
  // MULTI_ROLE_SERVER_V1 — extras count too, not the primary role alone.
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// A money amount the cashier declares (float / counted): finite, >= 0, capped.
function isValidMoney(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_MONEY;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

// SHIFT_AUTOCLOSE_V1 — смена живёт один календарный день (00:00–00:00).
// Любая смена, открытая до сегодняшней локальной даты, закрывается автоматически:
// counted = expected (пересчёта не было, недостача не фиксируется), closed_at =
// локальная полночь после дня открытия (в UTC). Вызывается лениво из шифтовых
// RPC и периодически из server/index.js — работает и если сервер был выключен
// в полночь: закрытие произойдёт при первом же обращении утром.
export function autoCloseStaleShifts(db) {
  const stale = db.prepare(`
    SELECT * FROM cash_shifts
    WHERE status = 'open'
      AND date(opened_at, 'localtime') < date('now', 'localtime')
  `).all();
  const run = db.transaction(() => {
    for (const shift of stale) {
      const d = drawerFor(db, shift);   // USD_PAY_V1
      const expected = d.uzs;
      db.prepare(`
        UPDATE cash_shifts
        SET status = 'closed',
            closed_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime(date(opened_at, 'localtime'), '+1 day', 'utc')),
            counted_amount = ?,
            expected_amount = ?,
            expected_usd = ?,
            over_short = 0,
            recon_status = 'pending',
            notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' · ' || ? END
        WHERE id = ? AND status = 'open'
      `).run(expected, expected, d.usd, 'Закрыта автоматически (конец дня 00:00)', 'Закрыта автоматически (конец дня 00:00)', shift.id);
    }
    return stale.length;
  });
  return { closed: run() };
}

// SHIFT_AUTO_V2 — касса полностью автоматическая: если у кассира нет открытой
// смены (новая смена = новый день), она открывается сама.
// Кассир не видит ни «Открыть смену», ни «Закрыть смену» — день закрывается
// в полночь (autoCloseStaleShifts), день начинается с первого обращения.
//
// FIN_SHIFT_V1 — старт новой смены = остаток на размен (carry_uzs), который
// финансист оставил в ящике на сверке ПОСЛЕДНЕЙ смены этого кассира. Берётся
// один раз (carried_to_shift_id) и только у самой последней смены кассира: если
// за сверенной сменой уже есть другая, остаток при сверке ушёл в неё сразу
// (finance-shifts.js). Несверенная последняя смена остатка не даёт — старт 0,
// а сверка потом поставит его в эту смену.
// Сверенная последняя смена кассира, чей остаток ещё никуда не ушёл.
function waitingCarry(db, cashierId) {
  return db.prepare(`
    SELECT s.id, s.carry_uzs FROM cash_shifts s
     WHERE s.cashier_id = ? AND s.recon_status = 'confirmed' AND s.carried_to_shift_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM cash_shifts n WHERE n.cashier_id = s.cashier_id AND n.id > s.id)
     ORDER BY s.id DESC LIMIT 1`).get(cashierId);
}
// 300000 → «300 000», 1500.5 → «1 500,50»
function groupSum(v) {
  const [i, f] = round2(v).toFixed(2).split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (f === '00' ? '' : ',' + f);
}

export function ensureOpenShift(db, user) {
  autoCloseStaleShifts(db);
  let shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
  if (!shift) {
    const open = db.transaction(() => {
      const prev = waitingCarry(db, user.id);
      const float = prev ? round2(Number(prev.carry_uzs) || 0) : 0;
      const info = db.prepare(`
        INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
        VALUES (?, ?, 'open', 'Открыта автоматически (начало дня)')
      `).run(user.id, float);
      if (prev) db.prepare('UPDATE cash_shifts SET carried_to_shift_id = ? WHERE id = ?').run(info.lastInsertRowid, prev.id);
      return db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(info.lastInsertRowid);
    });
    shift = open();
  }
  return shift;
}

export function openCashShift(db, args, user) {
  requireRole(user, SHIFT_ROLES);

  const rawFloat = args && args.opening_float !== undefined ? args.opening_float : 0;
  if (!isValidMoney(rawFloat)) {
    throw new RpcError('opening_float must be a finite number between 0 and 1e12.', 400);
  }
  const openingFloat = round2(rawFloat);

  const rawBranch = args && args.branch_id;
  const branchId = isPositiveInt(rawBranch) ? rawBranch : null;

  autoCloseStaleShifts(db);   // SHIFT_AUTOCLOSE_V1 — вчерашняя смена не блокирует новую
  const run = db.transaction(() => {
    const existing = db.prepare("SELECT id FROM cash_shifts WHERE cashier_id=? AND status='open'").get(user.id);
    if (existing) {
      throw new RpcError('You already have an open shift.', 400);
    }

    // FIN_SHIFT_V1 — в ящике ждёт остаток на размен со сверки: смена открывается с
    // ним, как и автооткрытие. Вписан другой старт — отказ: иначе остаток пропал бы
    // из ожидаемого и вернулся бы недостачей и излишком.
    const prev = waitingCarry(db, user.id);
    const carry = prev ? round2(Number(prev.carry_uzs) || 0) : 0;
    let float = openingFloat;
    if (carry > 0) {
      const typed = args && args.opening_float !== undefined && args.opening_float !== null;
      if (typed && openingFloat !== carry) {
        throw new RpcError(`В кассе оставлено на размен ${groupSum(carry)} сум — смена открывается с этой суммой.`, 400);
      }
      float = carry;
    }

    const info = db.prepare(`
      INSERT INTO cash_shifts (cashier_id, branch_id, opening_float, status)
      VALUES (?, ?, ?, 'open')
    `).run(user.id, branchId, float);
    if (prev) db.prepare('UPDATE cash_shifts SET carried_to_shift_id = ? WHERE id = ?').run(info.lastInsertRowid, prev.id);

    const shift = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(info.lastInsertRowid);
    return { shift };
  });

  return run();
}

export function closeCashShift(db, args, user) {
  requireRole(user, SHIFT_ROLES);
  autoCloseStaleShifts(db);   // SHIFT_AUTOCLOSE_V1

  const shiftId = args && args.shift_id;
  if (!isPositiveInt(shiftId)) {
    throw new RpcError('shift_id must be a positive integer.', 400);
  }

  const rawCounted = args && args.counted_amount;
  if (!isValidMoney(rawCounted)) {
    throw new RpcError('counted_amount must be a finite number between 0 and 1e12.', 400);
  }
  const countedAmount = round2(rawCounted);

  const rawNotes = args && args.notes !== undefined ? args.notes : '';
  const notes = (typeof rawNotes === 'string' ? rawNotes : String(rawNotes)).slice(0, 500);

  const run = db.transaction(() => {
    const shift = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(shiftId);
    if (!shift) {
      throw new RpcError('shift not found.', 400);
    }
    if (shift.status !== 'open') {
      throw new RpcError('shift is already closed.', 400);
    }
    if (user.role !== 'admin' && shift.cashier_id !== user.id) {
      throw new RpcError('You may only close your own shift.', 403);
    }

    const d = drawerFor(db, shift);   // USD_PAY_V1
    const expected = d.uzs;
    const overShort = round2(countedAmount - expected);

    db.prepare(`
      UPDATE cash_shifts
      SET status = 'closed',
          closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
          counted_amount = ?,
          expected_amount = ?,
          expected_usd = ?,
          over_short = ?,
          recon_status = 'pending',
          notes = ?
      WHERE id = ?
    `).run(countedAmount, expected, d.usd, overShort, notes, shiftId);

    return { shift: db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(shiftId) };
  });

  return run();
}

// SUM of drawer movements («Внести»/«Изъять») for a shift.
// USD_PAY_V1 — движения считаются по валюте: старые строки миграция 114 сделала
// сумовыми ('UZS'), долларовые (currency 'USD') хранят amount в долларах.
function movementTotals(db, shiftId) {
  const r = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN kind='in'  AND currency='UZS' THEN amount END), 0) AS cash_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='UZS' THEN amount END), 0) AS cash_out,
           COALESCE(SUM(CASE WHEN kind='in'  AND currency='USD' THEN amount END), 0) AS usd_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='USD' THEN amount END), 0) AS usd_out
      FROM cash_movements WHERE shift_id = ?
  `).get(shiftId);
  return { cash_in: round2(r.cash_in), cash_out: round2(r.cash_out), usd_in: round2(r.usd_in), usd_out: round2(r.usd_out) };
}

// USD_PAY_V1 — что ДОЛЖНО лежать в ящике, сумы и доллары отдельно. Одна формула
// на весь модуль: раньше «старт + наличные + внесения − изъятия» была переписана
// пять раз, а сдачу сумами с долларовой оплаты пришлось бы вычитать в каждом.
//   сумы    = старт + наличные платежи − сдача сумами + внесения − изъятия (UZS)
//   доллары = доллары принятых платежей + внесения − изъятия (USD)
// Возвраты долларовых платежей — строки 'cash' (billing.js), они уже в «наличных».
export function drawerFor(db, shift) {
  const p = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount END), 0)     AS cash,
           COALESCE(SUM(CASE WHEN method='usd'  THEN change_uzs END), 0) AS change_uzs,
           COALESCE(SUM(CASE WHEN method='usd'  THEN usd_amount END), 0) AS usd
      FROM payments WHERE shift_id = ?
  `).get(shift.id);
  const m = movementTotals(db, shift.id);
  return {
    uzs: round2(Number(shift.opening_float || 0) + p.cash - p.change_uzs + m.cash_in - m.cash_out),
    usd: round2(p.usd + m.usd_in - m.usd_out),
    change_uzs: round2(p.change_uzs),
    usd_received: round2(p.usd),
    moves: m,
  };
}

// CASH_DEPOSIT_V1 — депозиты без пациента в ящике смены (rpc/deposits.js): внесённые
// («Депозит без пациента», kind 'in') и прикреплённые к пациенту (изъятие «Депозит
// прикреплён к пациенту», kind 'out' — та же сумма ушла оплатой счёта DEP-…). Они
// уже в cash_in / cash_out и usd_in / usd_out; здесь — чтобы X-отчёт и плитки
// показали их своей строкой, а не обычными внесениями и изъятиями.
function depositMoves(db, shiftId) {
  const blank = () => ({ n: 0, uzs: 0, usd: 0 });
  const out = { unassigned: blank(), attached: blank() };
  const rows = db.prepare(`
    SELECT c.system_code AS code, m.currency, COUNT(*) AS n, COALESCE(SUM(m.amount), 0) AS s
      FROM cash_movements m JOIN fin_categories c ON c.id = m.category_id
     WHERE m.shift_id = ?
       AND ((c.system_code = 'deposit_unassigned' AND m.kind = 'in') OR (c.system_code = 'deposit_attached' AND m.kind = 'out'))
     GROUP BY c.system_code, m.currency`).all(shiftId);
  for (const r of rows) {
    const g = r.code === 'deposit_unassigned' ? out.unassigned : out.attached;
    g.n += r.n;
    if (r.currency === 'USD') g.usd = round2(g.usd + r.s);
    else g.uzs = round2(g.uzs + r.s);
  }
  return out;
}

// DEPOSIT_REVENUE_V1 — «кошелёк» показываем отдельной строкой, но в ИТОГ смены
// не кладём: этих денег кассир при себе не видел, они пришли раньше — когда
// принимали депозит. Иначе на пересчёте смена требовала бы объяснить сумму,
// которой в кассе никогда не было.
function paymentTotals(db, shiftId) {
  const rows = db.prepare('SELECT method, COALESCE(SUM(amount),0) s, COUNT(*) n FROM payments WHERE shift_id=? GROUP BY method').all(shiftId);
  const totals = { cash: 0, card: 0, transfer: 0, acquiring: 0, wallet: 0, usd: 0, total: 0, count: 0 };
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(totals, row.method)) {
      totals[row.method] = round2(row.s);
    }
    if (countsAsInflow(row.method)) {
      totals.total = round2(totals.total + row.s);
      totals.count += row.n;
    }
  }
  return totals;
}

export function cashShiftSummary(db, args, user) {
  requireRole(user, SHIFT_ROLES);
  ensureOpenShift(db, user);   // SHIFT_AUTO_V2 — день открывается сам, «Смена не открыта» не существует

  const shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
  if (!shift) {
    return { shift: null, totals: null, expected_drawer: null };
  }

  const totals = paymentTotals(db, shift.id);
  // Остаток наличных = старт смены + приход наличных (оплаты + внесения) − расход
  // − сдача сумами с долларов (USD_PAY_V1: формула одна, drawerFor).
  const d = drawerFor(db, shift);

  const branch = shift.branch_id
    ? db.prepare('SELECT name FROM branches WHERE id = ?').get(shift.branch_id)
    : db.prepare('SELECT name FROM branches ORDER BY id LIMIT 1').get();
  const dm = depositMoves(db, shift.id);   // CASH_DEPOSIT_V1

  return {
    shift, totals,
    cash_in: d.moves.cash_in,
    cash_out: d.moves.cash_out,
    expected_drawer: d.uzs,
    // USD_PAY_V1 — доллары в ящике и откуда они
    expected_usd: d.usd, usd_received: d.usd_received, change_uzs: d.change_uzs,
    usd_in: d.moves.usd_in, usd_out: d.moves.usd_out,
    deposits_unassigned: dm.unassigned, deposits_attached: dm.attached,
    cashier_name: (db.prepare('SELECT full_name, username FROM users WHERE id = ?').get(shift.cashier_id) || {}).full_name || null,
    branch_name: branch ? branch.name : null,
  };
}

// FIN_SHIFT_V1 — статья движения кассы. Новый экран присылает category_id:
// активная статья, отмеченная для этой стороны («в кассе: внести / изъять»).
// В article пишется её имя — его читает предыдущая версия. Старый экран из кэша
// браузера присылает только текст: он переводится в статью тем же правилом, что
// и миграция 116 (tillCategoryFor), а сам текст остаётся как был.
// «Зарплата / аванс» переводится в статью зарплаты, но выдача без сотрудника не видна
// в «Финансы → Зарплата → Выплачено» — её выдали бы второй раз: такой текст — отказ.
const SALARY_CODES = new Set(['payout_advance', 'payout_salary', 'payout_bonus']);
function tillCategoryOf(db, args, kind) {
  const raw = args && args.category_id;
  if (raw === undefined || raw === null || raw === '') {
    const article = args && typeof args.article === 'string' ? args.article.slice(0, 200) : '';
    const categoryId = tillCategoryFor(article, kind);
    const c = db.prepare('SELECT system_code FROM fin_categories WHERE id = ?').get(categoryId);
    if (c && SALARY_CODES.has(c.system_code)) throw new RpcError('Зарплату выдают в «Финансы → Зарплата».', 400);
    return { category_id: categoryId, article };
  }
  if (!isPositiveInt(raw)) throw new RpcError('Выберите статью из списка.', 400);
  const c = db.prepare('SELECT id, name, active, till_in, till_out FROM fin_categories WHERE id = ?').get(raw);
  if (!c) throw new RpcError('Статья не найдена — обновите список.', 400);
  if (!c.active) throw new RpcError(`Статья «${c.name}» отключена — выберите другую.`, 400);
  if (!(kind === 'in' ? c.till_in : c.till_out)) {
    throw new RpcError(`Статья «${c.name}» не для «${kind === 'in' ? 'Внести' : 'Изъять'}».`, 400);
  }
  return { category_id: c.id, article: c.name };
}

// FIN_SHIFT_V1 — статьи кассы для окна «Внести» / «Изъять»: активные, по
// сторонам. Свой RPC, потому что список статей «Финансов» (fin_categories_list)
// кассиру не выдан.
export function tillCategories(db, _args, user) {
  requireRole(user, SHIFT_ROLES);
  const rows = db.prepare(`
    SELECT id, name, till_in, till_out, internal FROM fin_categories
     WHERE active = 1 AND (till_in = 1 OR till_out = 1)
     ORDER BY internal, id`).all();
  const side = (key) => rows.filter((r) => r[key] === 1)
    .map((r) => ({ id: r.id, name: r.name, internal: r.internal === 1 }));
  return { in: side('till_in'), out: side('till_out') };
}

// CASHIER_DESIGN_V2 — «Внести» / «Изъять»: a drawer movement on the caller's
// own open shift. Withdrawals may not overdraw the drawer.
// FIN_SHIFT_V1 — смены нет (новый день, «Закрыть и сверить» в «Финансах») —
// вчерашняя закрывается, своя открывается: «Нет открытой смены» больше нет, и
// движение после полуночи не ложится во вчерашнюю смену.
export function cashMove(db, args, user) {
  requireRole(user, SHIFT_ROLES);

  const kind = args && args.kind;
  if (kind !== 'in' && kind !== 'out') {
    throw new RpcError("kind must be 'in' or 'out'.", 400);
  }
  const rawAmount = args && args.amount;
  if (!isValidMoney(rawAmount) || rawAmount <= 0) {
    throw new RpcError('amount must be a positive finite number (capped at 1e12).', 400);
  }
  const amount = round2(rawAmount);
  // USD_PAY_V1 — валюта движения: сумы по умолчанию, 'USD' — доллары (amount в долларах).
  const currency = args && args.currency !== undefined && args.currency !== null ? args.currency : 'UZS';
  if (currency !== 'UZS' && currency !== 'USD') throw new RpcError('Неизвестная валюта: ' + currency, 400);
  // Доллары — купюры, целые (как и в оплате).
  // Проверяем сумму как прислали, до округления: 10.004 не должно стать $10.
  if (currency === 'USD' && (!Number.isInteger(rawAmount) || rawAmount < 1 || rawAmount > USD_MAX)) {
    throw new RpcError('Доллары — целое число от 1 до 100 000.', 400);
  }
  const note = args && typeof args.note === 'string' ? args.note.slice(0, 500) : '';

  const run = db.transaction(() => {
    const { category_id: categoryId, article } = tillCategoryOf(db, args, kind);
    const shift = ensureOpenShift(db, user);
    if (kind === 'out') {
      const d = drawerFor(db, shift);
      const have = currency === 'USD' ? d.usd : d.uzs;
      if (amount > have) {
        throw new RpcError(currency === 'USD'
          ? `В кассе только $${have} — изъять $${amount} нельзя.`
          : `В кассе только ${have} — изъять ${amount} нельзя.`, 400);
      }
    }
    const info = db.prepare(`
      INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency, category_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(shift.id, kind, amount, article, note, user.id, currency, categoryId);
    return { movement: db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(info.lastInsertRowid) };
  });

  return run();
}

// CASHIER_DESIGN_V2 — data for «X-отчёт» / «Внутренний отчёт» / «История»:
// the shift row + per-method totals + drawer movements + the payment log.
// Defaults to the caller's open shift; admins may pass any shift_id.
export function shiftReport(db, args, user) {
  requireRole(user, SHIFT_ROLES);

  let shift;
  const shiftId = args && args.shift_id;
  if (shiftId !== undefined && shiftId !== null) {
    if (!isPositiveInt(shiftId)) {
      throw new RpcError('shift_id must be a positive integer.', 400);
    }
    shift = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(shiftId);
    if (!shift) {
      throw new RpcError('shift not found.', 400);
    }
    if (user.role !== 'admin' && shift.cashier_id !== user.id) {
      throw new RpcError('You may only view your own shift.', 403);
    }
  } else {
    // FIN_SHIFT_V1 — своя смена: вчерашняя закрывается, нет своей — открывается.
    shift = ensureOpenShift(db, user);
  }

  const totals = paymentTotals(db, shift.id);
  const d = drawerFor(db, shift);   // USD_PAY_V1
  const payments = db.prepare(`
    SELECT p.paid_at, p.amount, p.method, p.usd_amount, p.fx_rate, p.change_uzs,
           i.invoice_number AS invoice, pt.full_name AS patient
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
     WHERE p.shift_id = ?
     ORDER BY p.paid_at DESC
  `).all(shift.id);
  const movements = db.prepare('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY id DESC').all(shift.id);
  const dm = depositMoves(db, shift.id);   // CASH_DEPOSIT_V1

  return {
    shift, totals, payments, movements,
    cash_in: d.moves.cash_in,
    cash_out: d.moves.cash_out,
    expected_drawer: d.uzs,
    expected_usd: d.usd, usd_received: d.usd_received, change_uzs: d.change_uzs,   // USD_PAY_V1
    usd_in: d.moves.usd_in, usd_out: d.moves.usd_out,
    deposits_unassigned: dm.unassigned, deposits_attached: dm.attached,
    cashier_name: (db.prepare('SELECT full_name FROM users WHERE id = ?').get(shift.cashier_id) || {}).full_name || null,
  };
}

// CASHIER_DESIGN_V2 — the «Приём оплат» invoice list, joined server-side:
// patient (name/MRN/phone), doctor (via the visit), first service + item
// count, distinct payment methods, plus per-status aggregates for the chips.
// CASHIER_DAY_VIEW_V1 — «Приём оплат» умеет показывать ПРОШЕДШИЙ день.
//
// Список всегда был жёстко сегодняшним (isLocalToday ниже), и посмотреть, что
// было вчера, из кассы было нельзя вовсе: оставался только X-отчёт по смене,
// где нет ни пациентов, ни услуг, ни номеров счетов. Кассир, которого спросили
// «что вы пробили позавчера по этому человеку», уходил в отчёты.
//
// День выбирается сотрудником и приходит как 'YYYY-MM-DD'. Сегодняшний день и
// отсутствие аргумента — это ОДИН И ТОТ ЖЕ путь, буква в букву прежний: тот
// экран открывают весь день, и рисковать им ради истории нельзя.
//
// Для прошедшего дня правило другое и другим быть обязано. Сегодня неоплаченные
// показываются накопительно (DAY_ZERO_V1) — долг висит, пока его не закроют. За
// 18-е число «накопительно» смысла не имеет: там нужен срез дня — что в этот
// день ВЫСТАВИЛИ и что в этот день ОПЛАТИЛИ.
//
// Статусы при этом ТЕКУЩИЕ, а не «какими были в тот день»: истории смены
// статуса в базе нет, и притворяться, что она есть, было бы враньём в
// документе о деньгах. Счёт, выставленный 18-го и оплаченный 20-го, в срезе за
// 18-е стоит оплаченным — интерфейс говорит об этом прямо.
function invoiceDayFilter(db, args) {
  const raw = args && typeof args.day === 'string' ? args.day.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  // Сегодня и будущее — это обычный экран кассы, а не история.
  return raw < today(db) ? raw : null;
}

export function cashierInvoices(db, args, user) {
  requireRole(user, SHIFT_ROLES);

  const day = invoiceDayFilter(db, args);
  // Один и тот же срез считают и строки, и чипы — разойдись они, счётчик над
  // таблицей показывал бы не то, что в таблице.
  // FREE_SERVICE_V1 повторён здесь намеренно: строки его учитывают, а чипы за
  // сегодня — исторически нет. Трогать сегодняшний путь ради истории нельзя,
  // поэтому ноль-суммы отсекает сам срез дня, и «Показано N из M» в нём сходится.
  const dayWhere = (p) =>
    `(${p}total_amount > 0 AND (${localDate(p + 'created_at')} = date(?)
       OR ${localDate('COALESCE(' + p + 'paid_at, ' + p + 'created_at)')} = date(?)))`;
  const params = day ? [day, day] : [];

  const rows = db.prepare(`
    SELECT i.id, i.invoice_number, i.status, i.subtotal, i.discount_amount,
           i.total_amount, i.paid_amount, i.created_at, i.paid_at,
           -- WALLET_PAY_V1 — окно оплаты спрашивает по нему остаток депозита
           -- (deposit_balance). Без этого поля запрос уходил с пустым
           -- параметром, сервер отвечал отказом, а окно принимало отказ за
           -- нулевой остаток и прятало «Кошелёк» — у ВСЕХ пациентов.
           i.patient_id,
           pt.full_name AS patient_name, pt.mrn AS mrn, pt.phone AS phone,
           -- RECEIPT_PATIENT_ID_V1 — чек предъявляют в лаборатории как талон:
           -- по нему сверяют, ТОТ ли это пациент (ФИО + дата рождения + пол +
           -- номер карты). Без этих полей чек не отличает однофамильцев.
           pt.date_of_birth AS date_of_birth, pt.gender AS gender,
           doc.full_name AS doctor_name,
           -- COVERAGE_SPLIT_V1 — счёт может быть выставлен НЕ пациенту: часть
           -- услуг визита покрывает страховая/организация. Кассир обязан это
           -- видеть, иначе он потребует с пациента чужие деньги.
           i.payer_id AS payer_id, py.name AS payer_name, py.kind AS payer_kind,
           (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS items_count,
           (SELECT ii.description FROM invoice_items ii WHERE ii.invoice_id = i.id ORDER BY ii.id LIMIT 1) AS first_item,
           (SELECT GROUP_CONCAT(DISTINCT p.method) FROM payments p WHERE p.invoice_id = i.id) AS methods
      FROM invoices i
      JOIN patients pt ON pt.id = i.patient_id
      LEFT JOIN visits v ON v.id = i.visit_id
      LEFT JOIN users doc ON doc.id = v.doctor_id
      LEFT JOIN payers py ON py.id = i.payer_id
     -- COVERAGE_SPLIT_V1 — счета, выставленные страховой/организации, в кассу НЕ
     -- попадают: наличных по ним не берут, расчёт идёт по акту и договору.
     -- Иначе кассир видел бы «долг», который пациент не должен и оплатить не может.
     WHERE i.payer_id IS NULL
       -- FREE_SERVICE_V1 — счёт на ноль в кассу не попадает: взять по нему
       -- нечего, он закрыт в момент создания. Бесплатные консультации создавали
       -- по счёту на каждую и засоряли «Приём оплат» строками на 0 сум.
       AND i.total_amount > 0
       AND ${day ? dayWhere('i.') : `(${outstandingWhere('i.status')}                   -- DAY_ZERO_V1: неоплаченные висят, пока не оплачены
        OR (i.status = 'paid' AND ${isLocalToday('COALESCE(i.paid_at, i.created_at)')})
        OR (i.status IN ('void', 'refunded') AND ${isLocalToday('i.created_at')}))`}
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT 500
  `).all(...params);

  const counts = { unpaid: { n: 0, sum: 0 }, debt: { n: 0, sum: 0 }, partial: { n: 0, sum: 0 },
                   paid: { n: 0, sum: 0 }, cancelled: { n: 0, sum: 0 }, all: { n: 0, sum: 0 } };
  // DAY_ZERO_V1 — счётчики чипов по тем же правилам: оплаченные/отменённые
  // считаются только за сегодня, неоплаченные — накопительно.
  // CASHIER_CHIPS_MONEY_V1 — счета считаем ШТУКАМИ, а деньги — деньгами.
  //
  // Раньше каждый чип складывал начисленное (total_amount) и не смотрел на то,
  // сколько по счёту уже внесли. «ДОЛГ» показывал полную стоимость счетов, по
  // которым часть денег давно в кассе (на боевой базе — 16 015 000 «долга» при
  // реальных 11 615 000), а частичные оплаты не попадали никуда: кассир сдавал
  // смену и не мог свести наличные ни с одним числом на экране.
  //
  // Поэтому: в долговых чипах — ОСТАТОК (сколько ещё должны), в «ОПЛАЧЕН» —
  // ПРИНЯТЫЕ ЗА ДЕНЬ ДЕНЬГИ (см. ниже). Счётчик n везде остаётся числом счетов.
  const invoiceScope = day ? dayWhere('') : `(${outstandingWhere()}
       OR (status = 'paid' AND ${isLocalToday('COALESCE(paid_at, created_at)')})
       OR (status IN ('void', 'refunded') AND ${isLocalToday('created_at')}))`;

  for (const r of db.prepare(`
    SELECT status, COUNT(*) n,
           COALESCE(SUM(total_amount),0) billed,
           COALESCE(SUM(total_amount - paid_amount),0) owed
      FROM invoices
     WHERE payer_id IS NULL                                                            -- COVERAGE_SPLIT_V1: чипы считают только кассовые счета
       AND ${invoiceScope}
     GROUP BY status
  `).all(...params)) {
    const key = (r.status === 'void' || r.status === 'refunded') ? 'cancelled' : r.status;
    if (counts[key]) {
      counts[key].n += r.n;
      // «Отменённые» — это НЕ долг: по ним никто ничего не должен. Там
      // показываем стоимость отменённого, иначе чип всегда был бы нулевым.
      counts[key].sum = round2(counts[key].sum + (key === 'cancelled' ? r.billed : r.owed));
    }
    counts.all.n += r.n;
    counts.all.sum = round2(counts.all.sum + r.billed);
  }

  // «ОПЛАЧЕН» — деньги, ПРИНЯТЫЕ за этот день, а не стоимость закрывшихся
  // счетов. Разница появляется в двух местах, и обе стоят кассиру сверки:
  //   • частичная оплата — деньги пришли, счёт остался долгом;
  //   • счёт, закрытый сегодня, но начатый вчерашней предоплатой, — сегодня в
  //     кассу пришла только доплата, а не вся его стоимость.
  // Возвраты уходят в минус тем же запросом: приняли и вернули — в кассе ноль.
  // CASH_RECONCILE_V1 — деньги дня считаются ПО ДНЮ ПЛАТЕЖА и только по нему.
  //
  // Здесь стояло ещё и условие «счёт тоже из этого дня», и из-за него в чип не
  // попадали ровно те деньги, которые кассир держал в руках: оплата вчерашнего
  // долга и возврат по старому счёту. На боевой базе это 7 дней из 47 с
  // расхождением от 150 000 до 500 000 — кассир сдавал смену и не мог свести
  // свой экран с «Отчётом кассира» ни одним числом.
  //
  // Счета плательщиков по-прежнему мимо кассы (COVERAGE_SPLIT_V1): наличных по
  // ним не берут. Возвраты так и остаются минусом — приняли и вернули = ноль.
  const paidScope = day ? `${localDate('p.paid_at')} = date(?)` : isLocalToday('p.paid_at');
  counts.paid.sum = round2(db.prepare(`
    SELECT COALESCE(SUM(p.amount),0) s
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
     WHERE i.payer_id IS NULL
       -- Кошелёк не приход (NON_CASH_INFLOW): деньги пришли, когда клали
       -- депозит, и итог смены их тоже не считает. Чип обязан считать ТЕМ ЖЕ
       -- правилом, иначе экран кассы спорит с X-отчётом по той же смене.
       AND ${inflowSql('p')}
       AND ${paidScope}
  `).get(...(day ? [day] : [])).s);

  return { rows, counts, day: day || today(db), historical: !!day };
}

// CASHIER_DESIGN_V2 — cancel an invoice. Refund-less v1: only an invoice with
// no money on it can be voided (refunds are a follow-up); its not-yet-started
// visit services are unlinked so they can be re-billed.
// INVOICE_DELETE_V1 — убрать отменённый счёт из списка совсем.
//
// Отмена оставляет документ в «Приёме оплат» навсегда: за день набегает два
// десятка отменённых, и вкладка превращается в свалку, где рабочие счета не
// найти. Удаление — это уборка, а не правка денег, поэтому границы жёсткие:
//
//   • ТОЛЬКО главный админ. Касса отменяет (void), но не стирает: тот, кто
//     принимает деньги, не должен уметь убирать следы своих же документов.
//   • ТОЛЬКО status='void'. Оплаченный, неоплаченный, долг и частичный — это
//     живые деньги или обещание денег, их удаление не уборка, а потеря.
//   • ТОЛЬКО без единого платежа. 'refunded' под это правило не попадает
//     никогда: за возвратом стоит движение наличных, а payments кормят итоги
//     смены и X-отчёт — удали строку, и касса перестанет сходиться.
//
// Внешние ключи включены (connection.js: foreign_keys = ON), поэтому порядок
// удаления не косметика, а условие работоспособности: сначала снимаем ссылки
// на строки счёта, потом строки, и только потом сам счёт.
const DELETE_INVOICE_ROLES = ['admin'];

export function deleteInvoice(db, args, user) {
  requireRole(user, DELETE_INVOICE_ROLES);

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('invoice_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) throw new RpcError('invoice not found.', 400);

    if (invoice.status !== 'void') {
      throw new RpcError('Удалить можно только отменённый счёт (Отменён). Этот — «' + invoice.status + '».', 400);
    }
    const pays = db.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(invoiceId);
    if ((pays && pays.n) > 0) {
      throw new RpcError('По счёту есть платежи — он остаётся в истории кассы.', 400);
    }

    // Ссылки на строки этого счёта: услуги визита и стационара продолжают жить,
    // просто перестают быть выставленными (void это уже сделал — повторяем на
    // случай строк, доставшихся от прежних версий).
    db.prepare(`UPDATE visit_services SET invoice_item_id = NULL
                 WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)`).run(invoiceId);
    db.prepare(`UPDATE admission_services SET invoice_item_id = NULL
                 WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)`).run(invoiceId);
    // Госпитализация помнит свой счёт отдельным полем — иначе FK не даст удалить.
    db.prepare('UPDATE admissions SET invoice_id = NULL WHERE invoice_id = ?').run(invoiceId);
    // Журнал правок этого счёта уходит вместе с ним: строки со ссылкой на
    // несуществующий документ FK не переживёт, а с обнулённой ссылкой они
    // ничего не значат.
    db.prepare('DELETE FROM invoice_audit_log WHERE invoice_id = ?').run(invoiceId);

    db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(invoiceId);
    db.prepare('DELETE FROM invoices WHERE id = ?').run(invoiceId);

    // След в журнале сервера: сам документ стёрт, и это единственное место, где
    // потом можно будет узнать, кто и что убрал.
    console.warn('[invoice-delete] ' + (invoice.invoice_number || ('#' + invoiceId))
      + ' на ' + invoice.total_amount + ' удалён пользователем '
      + (user && (user.full_name || user.username || user.id)));

    return { deleted: true, invoice_number: invoice.invoice_number, total: invoice.total_amount };
  });

  return run();
}

export function voidInvoice(db, args, user) {
  requireRole(user, SHIFT_ROLES);

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('invoice_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) {
      throw new RpcError('invoice not found.', 400);
    }
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw new RpcError('Счёт уже отменён.', 400);
    }
    if (invoice.paid_amount > 0) {
      throw new RpcError('По счёту уже приняты деньги — сначала оформите возврат.', 400);
    }

    assertTransition('invoice', invoice.status, 'void');
    db.prepare("UPDATE invoices SET status = 'void' WHERE id = ?").run(invoiceId);

    // SVC_GONE_ON_VOID_V1 — неначатые строки этого счёта не «освобождаются»,
    // а исчезают: полная отмена счёта значит, что запись не состоялась, и
    // возвращённые в 'added' строки продолжали показываться регистратуре в
    // карточке пациента как живые услуги. Границы удаления:
    //   • только 'added'/'queued' — начатая и оказанная работа ('in_progress',
    //     'completed') остаётся историей, 'reserved' — зона QUEUE_RESERVATION,
    //     её судьбу решает свой поток;
    //   • строка с клиническим следом (результаты лаборатории, документы) не
    //     удаляется — lab_results.visit_service_id это NOT NULL FK, да и след
    //     важнее уборки; такая строка лишь освобождается, как раньше;
    //   • номерки очереди удалённых строк уходят вместе с ними — номер
    //     отменённого визита не должен висеть на табло (queue_counters не
    //     трогаем, поэтому нумерация не откатывается, см. queue-monotonic);
    //   • проданный товар возвращается на склад зеркально voidDispense
    //     (inventory.js): plus on_hand и след 'void' в stock_movements —
    //     иначе списанное при продаже исчезало бы бесследно.
    const doomed = db.prepare(`
      SELECT vs.* FROM visit_services vs
       WHERE vs.invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
         AND vs.status IN ('added', 'queued')
         AND NOT EXISTS (SELECT 1 FROM lab_results lr WHERE lr.visit_service_id = vs.id)
         AND NOT EXISTS (SELECT 1 FROM visit_documents vd WHERE vd.visit_service_id = vs.id)
    `).all(invoiceId);
    for (const vs of doomed) {
      if (vs.clinic_item_id != null) {
        db.prepare(`UPDATE products
                       SET on_hand = on_hand + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                     WHERE id = ?`).run(vs.quantity, vs.clinic_item_id);
        db.prepare(`INSERT INTO stock_movements (product_id, kind, qty, reference_type, reference_id, created_by)
                    VALUES (?, 'void', ?, 'visit', ?, ?)`)
          .run(vs.clinic_item_id, vs.quantity, vs.id, user.id);
      }
      db.prepare('DELETE FROM service_queue_tickets WHERE visit_service_id = ?').run(vs.id);
      db.prepare('DELETE FROM visit_services WHERE id = ?').run(vs.id);
    }

    // Free the surviving visit lines for re-billing (started/finished work
    // keeps its link; 'reserved' and lines with clinical traces land here).
    db.prepare(`
      UPDATE visit_services
         SET invoice_item_id = NULL, status = 'added'
       WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
         AND status NOT IN ('in_progress', 'completed')
    `).run(invoiceId);

    // ADM_LINE_RELEASE_V1 — inpatient lines must be released too. Voiding used
    // to touch visit_services only, so an admission's lines kept pointing at the
    // voided invoice: create_invoice_for_admission then refused them as "already
    // invoiced" and remove_admission_line_from_invoice refused them because the
    // invoice was no longer 'unpaid'. The treatment became permanently unbillable.
    db.prepare(`
      UPDATE admission_services
         SET invoice_item_id = NULL, status = 'added'
       WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
    `).run(invoiceId);

    return { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) };
  });

  return run();
}
