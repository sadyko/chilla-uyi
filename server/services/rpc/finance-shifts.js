// FIN_SHIFT_V1 — «Финансы → Сверка смен» (спека §5).
//
// Финансист пересчитывает кассу при кассире в конце его дня. Сверка смены — это
// одна транзакция: посчитанные сумы и доллары, подтверждённые карта, эквайринг и
// перечисление, остаток на размен — и проводки смены в fin_entries (kind='shift'),
// все датой рабочего дня смены (местный день opened_at).
//
// Что проводится (спека §5, таблица «Confirm»):
//   • оплаты по счетам услуг и по счетам депозитов — отдельно, под «Оплаты
//     пациентов» и «Депозиты пациентов»: наличные минус сдача сумами (Касса сум),
//     доллары (Касса $), карта (Карта), эквайринг и перечисление (Банк);
//   • каждое движение кассы, кроме внутренних (Инкассация, Трансфер в
//     казначейство, Размен из казначейства), — под своей статьёй;
//   • посчитано − ожидалось, сумы и доллары — «Недостача / излишек кассы»;
//   • подтверждено − ожидалось по безналу — «Расхождение по безналу».
// Кошелёк не проводится: новых денег он не приносит.
//
// Отсюда тождество (тест): проведённая Касса сум смены = посчитано − старт смены
// + внутренние «Изъять» − внутренние «Внести»; то же для $ (старта нет); Карта =
// подтверждённая карта; Банк = эквайринг + перечисление. Остаток в ящике — тоже
// Касса, поэтому смены, что держат деньги на размен, Кассу не удваивают.
//
// Повторная сверка исправляет первую: прежние проводки отменяются, новые
// пишутся. Закрытая смена потом не меняется: новые оплаты, возвраты и движения
// всегда ложатся в открытую смену того, кто их записал.

import {
  RpcError, requireFin, requireStart, isDay, ruDay, round2, categoryIdByCode, insertEntry, voidEntries, MAX_MONEY,
} from '../finance/ledger.js';
import { tillCategoryFor } from '../finance/till-map.js';
import { drawerFor, autoCloseStaleShifts } from './cashier.js';
import { localDate } from '../domain/day.js';
import { rateFor } from './fx-rates.js';
import { USD_MAX } from '../../../public/js/shared/fx.js';

// Статьи кассы для окна кассира живут в cashier.js (их читает кассир); здесь
// только повторены для реестра RPC — одна строка импорта в index.js.
export { tillCategories } from './cashier.js';

const DAY = localDate('s.opened_at');
const SHIFT_SELECT = `
  SELECT s.*, ${DAY} AS day, u.full_name AS cashier_name, u.username AS cashier_username,
         r.full_name AS reconciled_by_name
    FROM cash_shifts s
    LEFT JOIN users u ON u.id = s.cashier_id
    LEFT JOIN users r ON r.id = s.reconciled_by`;

// Счёт депозита: на него ссылается депозит, или его номер — номер депозита (DEP-…).
const DEPOSIT_INVOICE = `(EXISTS (SELECT 1 FROM patient_deposits d WHERE d.invoice_id = p.invoice_id)
   OR EXISTS (SELECT 1 FROM invoices i JOIN patient_deposits d2 ON d2.deposit_number = i.invoice_number
               WHERE i.id = p.invoice_id))`;

const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const nowIso = (db) => db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;

/** 'open' | 'pending' | 'confirmed' | 'empty'. NULL статус закрытой смены — ждёт сверки. */
export function shiftStatus(s) {
  if (s.status === 'open') return 'open';
  if (s.recon_status === 'confirmed') return s.reconciled_by == null ? 'empty' : 'confirmed';
  return 'pending';
}

// ---- деньги смены ---------------------------------------------------------------

const blank = () => ({ cash: 0, change: 0, usd: 0, card: 0, acquiring: 0, transfer: 0, wallet: 0 });

/** Оплаты смены по способам, раздельно: счета услуг (svc) и счета депозитов (dep). */
function shiftMoney(db, shiftId) {
  const out = { svc: blank(), dep: blank(), count: 0 };
  const rows = db.prepare(`
    SELECT p.method, CASE WHEN ${DEPOSIT_INVOICE} THEN 1 ELSE 0 END AS dep,
           COALESCE(SUM(p.amount), 0) AS amount, COALESCE(SUM(p.change_uzs), 0) AS change_uzs,
           COALESCE(SUM(p.usd_amount), 0) AS usd, COUNT(*) AS n
      FROM payments p WHERE p.shift_id = ?
     GROUP BY p.method, dep`).all(shiftId);
  for (const r of rows) {
    const g = r.dep ? out.dep : out.svc;
    out.count += r.n;
    if (r.method === 'usd') { g.usd += r.usd; g.change += r.change_uzs; }
    else if (Object.prototype.hasOwnProperty.call(g, r.method)) g[r.method] += r.amount;
  }
  for (const g of [out.svc, out.dep]) for (const k of Object.keys(g)) g[k] = round2(g[k]);
  return out;
}

/** Движения кассы смены со статьёй; строка без статьи (предыдущая версия) — через tillCategoryFor. */
function shiftMovements(db, shiftId) {
  const cats = new Map(db.prepare('SELECT id, name, internal FROM fin_categories').all().map((c) => [c.id, c]));
  return db.prepare(`
    SELECT id, kind, amount, currency, article, note, category_id, created_at
      FROM cash_movements WHERE shift_id = ? ORDER BY id`).all(shiftId).map((m) => {
    const id = m.category_id != null ? m.category_id : tillCategoryFor(m.article, m.kind);
    const c = cats.get(id) || null;
    return {
      id: m.id, kind: m.kind, amount: round2(Number(m.amount) || 0), currency: m.currency || 'UZS',
      article: m.article || '', note: m.note || '', created_at: m.created_at,
      category_id: id, category_name: c ? c.name : null, internal: !!(c && c.internal === 1),
      mapped: m.category_id == null,
    };
  });
}

/** Внутренние движения смены (инкассация, казначейство, размен) по сторонам и валютам. */
function internalOf(movements) {
  const t = { out_uzs: 0, in_uzs: 0, out_usd: 0, in_usd: 0 };
  for (const mv of movements) {
    if (!mv.internal) continue;
    const k = (mv.kind === 'out' ? 'out_' : 'in_') + (mv.currency === 'USD' ? 'usd' : 'uzs');
    t[k] = round2(t[k] + mv.amount);
  }
  return t;
}

function expectedOf(db, shift) {
  const d = drawerFor(db, shift);
  const m = shiftMoney(db, shift.id);
  const movements = shiftMovements(db, shift.id);
  const internal = internalOf(movements);
  const sum = (k) => round2(m.svc[k] + m.dep[k]);
  const float = round2(Number(shift.opening_float) || 0);
  const acquiring = sum('acquiring');
  const transfer = sum('transfer');
  return {
    d, m, movements, internal,
    expected: {
      uzs: d.uzs,
      usd: d.usd,
      cash_uzs: round2(d.uzs - float - internal.in_uzs + internal.out_uzs),
      cash_usd: round2(d.usd - internal.in_usd + internal.out_usd),
      card: sum('card'),
      acquiring,
      transfer,
      bank: round2(acquiring + transfer),
      opening_float: float,
    },
  };
}

/**
 * Ожидаемые деньги одной смены — одно правило для списка, окна сверки, проводок
 * сверки и «Остатков» (LEDGER, fin_balances.unreconciled).
 *   uzs, usd — что должно лежать в ящике: старт + наличные − сдача сумами с
 *     долларов ± все движения кассы; доллары ± долларовые движения;
 *   cash_uzs, cash_usd — что смена добавит в Кассу, если посчитано = ожидалось:
 *     без старта (он уже в Кассе) и без внутренних движений (инкассация,
 *     казначейство, размен только перекладывают деньги внутри Кассы);
 *   card; acquiring, transfer и bank = их сумма; opening_float — старт.
 * Кошелёк — не новые деньги, его здесь нет.
 */
export function shiftExpected(db, shift) {
  return expectedOf(db, shift).expected;
}

function rowOut(s, expected, blockedBy = null) {
  const done = s.recon_status === 'confirmed';
  const v = (x) => (done ? x : null);
  return {
    id: s.id,
    cashier_id: s.cashier_id,
    cashier_name: s.cashier_name || s.cashier_username || null,
    day: s.day,
    opened_at: s.opened_at,
    closed_at: s.closed_at,
    status: shiftStatus(s),
    opening_float: round2(Number(s.opening_float) || 0),
    expected,
    counted_uzs: v(s.counted_amount),
    counted_usd: v(s.counted_usd),
    over_short: v(s.over_short),
    over_short_usd: v(s.over_short_usd),
    card: v(s.card_amount),
    acquiring: v(s.acquiring_amount),
    transfer: v(s.transfer_amount),
    carry_uzs: v(s.carry_uzs),
    carried_to_shift_id: s.carried_to_shift_id || null,
    reconciled_by: s.reconciled_by || null,
    reconciled_by_name: s.reconciled_by_name || null,
    reconciled_at: s.reconciled_at || null,
    recon_note: s.recon_note || '',
    blocked_by: blockedBy,
  };
}

const shiftById = (db, id) => db.prepare(SHIFT_SELECT + ' WHERE s.id = ?').get(id);

// ---- остаток на размен ----------------------------------------------------------

const nextOf = (db, s) => db.prepare('SELECT * FROM cash_shifts WHERE cashier_id = ? AND id > ? ORDER BY id LIMIT 1').get(s.cashier_id, s.id);
// «Пустая»: сверена сама (reconciled_by пуст) — её старт и есть её остаток.
const autoEmpty = (n) => n.recon_status === 'confirmed' && n.reconciled_by == null;

/**
 * Куда уходит остаток смены s: через «Пустые» смены за ней (они его только
 * передают) — в первую смену после них (end) или никуда (end = null).
 * end сверил человек — остаток запирается: его деньги уже посчитаны там.
 */
function carryChain(db, s) {
  const chain = [];
  let n = nextOf(db, s);
  while (n && autoEmpty(n)) { chain.push(n); n = nextOf(db, n); }
  return { chain, end: n || null };
}
const carryLocked = (end) => !!(end && end.recon_status === 'confirmed');

/**
 * Остаток смены s (carry сум) — старт следующей смены того же кассира. «Пустые»
 * смены по пути получают его стартом и остатком и передают дальше. Первая
 * смена за ними не сверена — ставится сразу (и в её ожидаемое, если она уже
 * закрыта); сверена человеком — менять нельзя (strict: отказ). Следующей нет —
 * её откроет ensureOpenShift / open_cash_shift (cashier.js) и возьмёт остаток сама.
 */
function passCarry(db, s, carry, { strict, base }) {
  const c = round2(carry);
  const { chain, end } = carryChain(db, s);
  if (carryLocked(end)) {
    const was = base != null ? base : round2(Number(end.opening_float) || 0);
    if (c !== round2(was)) {
      if (strict) throw new RpcError('Следующая смена уже сверена: остаток менять нельзя.', 400);
      return;
    }
  }
  const link = db.prepare('UPDATE cash_shifts SET carried_to_shift_id = ? WHERE id = ?');
  let prev = s;
  for (const e of chain) {
    if (!carryLocked(end)) {
      db.prepare(`UPDATE cash_shifts SET opening_float = ?, counted_amount = ?, expected_amount = ?, carry_uzs = ?
                   WHERE id = ?`).run(c, c, c, c, e.id);
    }
    link.run(e.id, prev.id);
    prev = e;
  }
  if (!end) {
    link.run(null, prev.id);
    return;
  }
  const next = end;
  if (!carryLocked(next) && round2(Number(next.opening_float) || 0) !== c) {
    const delta = round2(carry - (Number(next.opening_float) || 0));
    // Закрытая и не сверенная следующая смена: её ожидаемое сдвигается вместе со
    // стартом. Посчитано = ожидалось (полночь) — сдвигается и посчитано.
    db.prepare(`
      UPDATE cash_shifts
         SET opening_float = ?,
             expected_amount = CASE WHEN status = 'closed' AND expected_amount IS NOT NULL
                                    THEN round(expected_amount + ?, 2) ELSE expected_amount END,
             counted_amount  = CASE WHEN status = 'closed' AND counted_amount IS NOT NULL AND COALESCE(over_short, 0) = 0
                                    THEN round(counted_amount + ?, 2) ELSE counted_amount END,
             over_short      = CASE WHEN status = 'closed' AND counted_amount IS NOT NULL AND COALESCE(over_short, 0) <> 0
                                    THEN round(counted_amount - (expected_amount + ?), 2) ELSE over_short END
       WHERE id = ?`).run(c, delta, delta, delta, next.id);
  }
  link.run(next.id, prev.id);
}

/**
 * Сверенная смена с остатком, который никуда не ушёл, а за ней уже есть смена:
 * её открыла предыдущая версия (откат) или open_cash_shift со своим стартом.
 * Остаток ставится туда — иначе он пропал бы из ожидаемого и вернулся бы в Кассу
 * недостачей и излишком.
 */
function settleCarries(db) {
  const rows = db.prepare(`
    SELECT s.* FROM cash_shifts s
     WHERE s.recon_status = 'confirmed' AND s.carried_to_shift_id IS NULL AND s.carry_uzs > 0
       AND EXISTS (SELECT 1 FROM cash_shifts n WHERE n.cashier_id = s.cashier_id AND n.id > s.id)
     ORDER BY s.id`).all();
  for (const s of rows) passCarry(db, s, s.carry_uzs, { strict: false });
}

// ---- пустые смены ---------------------------------------------------------------

/**
 * Закрытая смена без оплат и движений сверяется сама: посчитано = старт, ничего
 * не проводится, старт уходит дальше остатком («Пустая»). Только смены от даты
 * начала учёта. Кассир закрыл её с настоящим пересчётом, и он не сошёлся со
 * стартом, — сама она не сверяется: ждёт финансиста.
 */
function settleEmptyShifts(db, startDay) {
  const ids = db.prepare(`
    SELECT s.id FROM cash_shifts s
     WHERE s.status = 'closed' AND COALESCE(s.recon_status, 'pending') <> 'confirmed'
       AND ${DAY} >= ?
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.shift_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM cash_movements m WHERE m.shift_id = s.id)
       AND COALESCE(s.over_short, 0) = 0
       AND (s.counted_amount IS NULL OR round(s.counted_amount, 2) = round(s.opening_float, 2))
     ORDER BY s.id`).all(startDay).map((r) => r.id);
  const at = nowIso(db);
  for (const id of ids) {
    // Перечитываем: остаток предыдущей пустой смены мог только что сдвинуть старт.
    const s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(id);
    const float = round2(Number(s.opening_float) || 0);
    db.prepare(`
      UPDATE cash_shifts
         SET recon_status = 'confirmed', counted_amount = ?, expected_amount = ?, over_short = 0,
             counted_usd = 0, over_short_usd = 0, expected_usd = 0,
             card_amount = 0, acquiring_amount = 0, transfer_amount = 0,
             carry_uzs = ?, reconciled_by = NULL, reconciled_at = ?, recon_note = ?
       WHERE id = ?`).run(float, float, float, at, 'Пустая смена — сверена автоматически', id);
    passCarry(db, s, float, { strict: false });
  }
  return ids.length;
}

/**
 * Правило settleEmptyShifts без записи — для тех, кто только читает (отчёты,
 * «Остатки»). s — строка cash_shifts от даты начала учёта с полем busy (у смены
 * есть оплаты или движения). Закрытая и не сверенная смена без денег, без
 * расхождения, посчитано — пусто или старт, — «Пустая»: её сверят сами.
 */
function settlesEmpty(s) {
  return !s.busy && !Number(s.over_short)
    && (s.counted_amount == null || round2(s.counted_amount) === round2(Number(s.opening_float) || 0));
}

/** 'open' | 'pending' | 'confirmed' | 'empty' — как их покажет «Сверка смен», не сверяя пустые смены. */
export function shiftStateNow(s) {
  if (s.status === 'open') return 'open';
  if (s.recon_status === 'confirmed') return s.reconciled_by == null ? 'empty' : 'confirmed';
  return settlesEmpty(s) ? 'empty' : 'pending';
}

/** Деньги смены ещё не проведены: она ждёт сверки или открыта и в ней уже есть оплаты или движения. */
export function awaitsReconcile(s) {
  const st = shiftStateNow(s);
  return st === 'pending' || (st === 'open' && !!s.busy);
}

// busy для awaitsReconcile — тем же правилом, что у settleEmptyShifts.
const BUSY = `(EXISTS (SELECT 1 FROM payments p WHERE p.shift_id = s.id)
            OR EXISTS (SELECT 1 FROM cash_movements m WHERE m.shift_id = s.id))`;

/** Внутри транзакции: остатки на размен разнесены, пустые смены сверены. */
function settleIn(db, startDay) {
  settleCarries(db);
  settleEmptyShifts(db, startDay);
}

/** Перед любым чтением сверки: вчерашние смены закрыты, остатки разнесены, пустые сверены. */
function settle(db, startDay) {
  autoCloseStaleShifts(db);
  db.transaction(() => settleIn(db, startDay))();
}

// ---- порядок сверки ---------------------------------------------------------------

/**
 * Старшая несверенная закрытая смена того же кассира (от даты начала): её деньги
 * в том же ящике, поэтому её сверяют первой — иначе пересчёт новой смены взял бы
 * их, и сверка старшей провела бы их ещё раз.
 */
function olderPendingOf(db, s, startDay) {
  const r = db.prepare(`
    SELECT s.id FROM cash_shifts s
     WHERE s.cashier_id = ? AND s.id < ? AND s.status = 'closed'
       AND COALESCE(s.recon_status, 'pending') <> 'confirmed' AND ${DAY} >= ?
     ORDER BY s.id LIMIT 1`).get(s.cashier_id, s.id, startDay);
  return r ? r.id : null;
}
/** То же для списка разом: кассир → его старшая несверенная закрытая смена. */
function oldestPendingByCashier(db, startDay) {
  return new Map(db.prepare(`
    SELECT s.cashier_id, MIN(s.id) AS id FROM cash_shifts s
     WHERE s.status = 'closed' AND COALESCE(s.recon_status, 'pending') <> 'confirmed' AND ${DAY} >= ?
     GROUP BY s.cashier_id`).all(startDay).map((r) => [r.cashier_id, r.id]));
}

// ---- список ----------------------------------------------------------------------

function parseDayArg(v, what) {
  if (v === undefined || v === null || v === '') return null;
  if (!isDay(v)) throw new RpcError(what + ' — существующий день в виде ГГГГ-ММ-ДД.', 400);
  return v;
}

/** fin_shifts_list {from?, to?} — смены рабочего дня от даты начала учёта, свежие сверху. */
export function finShiftsList(db, args, user) {
  requireFin(user);
  const start = requireStart(db);
  const a = args || {};
  let from = parseDayArg(a.from, 'Начало периода');
  const to = parseDayArg(a.to, 'Конец периода');
  // По умолчанию — последний месяц: за всё время список растёт без конца.
  if (!from) from = db.prepare("SELECT date('now', 'localtime', '-31 day') d").get().d;
  if (from < start) from = start;
  if (to && to < from) throw new RpcError('Начало периода позже конца.', 400);
  settle(db, start);
  const rows = db.prepare(SHIFT_SELECT + ` WHERE ${DAY} >= ? ${to ? `AND ${DAY} <= ?` : ''}
     ORDER BY s.opened_at DESC, s.id DESC`).all(...(to ? [from, to] : [from]));
  const summary = { open: 0, pending: 0, confirmed: 0, empty: 0 };
  const oldest = oldestPendingByCashier(db, start);
  const shifts = rows.map((s) => {
    const o = oldest.get(s.cashier_id);
    const r = rowOut(s, shiftExpected(db, s), o != null && o < s.id ? o : null);
    summary[r.status] += 1;
    return r;
  });
  return { start_day: start, from, to, shifts, summary };
}

/**
 * Для «Остатков» (LEDGER, fin_balances.unreconciled): смены от даты начала, чьи
 * деньги ещё не проведены, — те же, что отчёты называют в «Не сверены смены»
 * (awaitsReconcile): ждущие сверки и открытые, в которых уже есть оплаты или
 * движения; открытая смена без них денег не держит. И сколько каждая добавит в
 * каждое место, когда её сверят без расхождения (shiftExpected: cash_uzs,
 * cash_usd, card, bank). «Пустая» смена — это 'confirmed' без reconciled_by:
 * settle сверяет её здесь же, денег в ней нет.
 */
export function unreconciledShifts(db, start = requireStart(db)) {
  settle(db, start);
  const rows = db.prepare(`SELECT s.*, ${DAY} AS day, ${BUSY} AS busy FROM cash_shifts s
     WHERE ${DAY} >= ? AND COALESCE(s.recon_status, 'pending') <> 'confirmed'`).all(start).filter(awaitsReconcile);
  const t = { count: rows.length, open: 0, cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 };
  for (const s of rows) {
    if (s.status === 'open') t.open += 1;
    const e = shiftExpected(db, s);
    for (const k of ['cash_uzs', 'cash_usd', 'card', 'bank']) t[k] = round2(t[k] + e[k]);
  }
  return t;
}

// ---- одна смена ------------------------------------------------------------------

function detail(db, id, start) {
  const s = shiftById(db, id);
  if (!s) throw new RpcError('Смена не найдена.', 404);
  const { d, m, movements, internal, expected } = expectedOf(db, s);
  const totals = { cash: 0, card: 0, transfer: 0, acquiring: 0, wallet: 0, usd: 0, total: 0, count: m.count };
  for (const r of db.prepare('SELECT method, COALESCE(SUM(amount), 0) s FROM payments WHERE shift_id = ? GROUP BY method').all(s.id)) {
    if (Object.prototype.hasOwnProperty.call(totals, r.method)) totals[r.method] = round2(r.s);
    if (r.method !== 'wallet') totals.total = round2(totals.total + r.s);
  }

  // Деньги, что кассир уже принял в смене новее этой: они в том же ящике.
  let newer = null;
  if (s.status !== 'open') {
    let uzs = 0;
    let usd = 0;
    for (const n of db.prepare(`SELECT * FROM cash_shifts WHERE cashier_id = ? AND id > ?
                                 AND COALESCE(recon_status, 'pending') <> 'confirmed'`).all(s.cashier_id, s.id)) {
      const dn = drawerFor(db, n);
      uzs += dn.uzs - (Number(n.opening_float) || 0);
      usd += dn.usd;
    }
    uzs = round2(uzs);
    usd = round2(usd);
    if (uzs !== 0 || usd !== 0) newer = { uzs, usd };
  }
  const next = nextOf(db, s);
  const { end } = carryChain(db, s);
  const rate = rateFor(db, s.day);
  const entries = db.prepare(`
    SELECT e.id, e.day, e.account, e.currency, e.direction, e.amount, e.rate, e.category_id, c.name AS category_name, e.note
      FROM fin_entries e LEFT JOIN fin_categories c ON c.id = e.category_id
     WHERE e.shift_id = ? AND e.voided_at IS NULL ORDER BY e.id`).all(s.id);
  return {
    start_day: start,
    shift: rowOut(s, expected, olderPendingOf(db, s, start)),
    expected,
    drawer: {
      opening_float: round2(Number(s.opening_float) || 0),
      cash: totals.cash, change_uzs: d.change_uzs, usd_received: d.usd_received,
      cash_in: d.moves.cash_in, cash_out: d.moves.cash_out, usd_in: d.moves.usd_in, usd_out: d.moves.usd_out,
    },
    totals,
    internal,
    movements,
    newer_cash: newer,
    next_shift: next ? { id: next.id, status: shiftStatus(next) } : null,
    carry_locked: carryLocked(end),
    rate: rate ? { day: rate.day, buy: rate.buy } : null,
    entries,
  };
}

function shiftIdOf(args) {
  const id = args && args.shift_id;
  if (!isPositiveInt(id)) throw new RpcError('Не указана смена.', 400);
  return id;
}

/** fin_shift_get {shift_id} — ожидаемое, оплаты по способам, движения, сверка, если есть. */
export function finShiftGet(db, args, user) {
  requireFin(user);
  const start = requireStart(db);
  const id = shiftIdOf(args);
  settle(db, start);
  return detail(db, id, start);
}

// ---- сверка ----------------------------------------------------------------------

function money(v, what, { min = 0, decimals = 2 } = {}) {
  const ok = typeof v === 'number' && Number.isFinite(v) && v >= min && Math.abs(v) <= MAX_MONEY
    && (decimals === 0 ? Number.isInteger(v) : round2(v) === v);
  if (!ok) {
    throw new RpcError(decimals === 0
      ? `${what} — целое число от 0.`
      : `${what} — число${min === 0 ? ' от 0' : ''}, не больше двух знаков после запятой.`, 400);
  }
  return v;
}

/**
 * fin_shift_reconcile {shift_id, counted_uzs, counted_usd, card, acquiring,
 * transfer, carry_uzs, note, close?, expected?} — сверить смену (одна транзакция).
 * close: true — «Закрыть и сверить» открытой смены; без него открытая смена — отказ.
 * card / acquiring / transfer не прислали — подтверждено то, что ожидалось.
 * expected — {uzs, usd, card, acquiring, transfer}, что показывало окно (экран
 * присылает всегда): не совпало с нынешним — 409, окно открывают заново.
 * Старшая несверенная смена того же кассира — сначала она.
 */
export function finShiftReconcile(db, args, user) {
  requireFin(user);
  const start = requireStart(db);
  const a = args || {};
  const id = shiftIdOf(a);
  const countedUzs = money(a.counted_uzs, 'Посчитано сумов');
  const countedUsd = money(a.counted_usd, 'Посчитано долларов', { decimals: 0 });
  if (countedUsd > USD_MAX) throw new RpcError('Посчитано долларов — не больше 100 000.', 400);
  const confirmed = {};
  for (const [k, what] of [['card', 'Карта'], ['acquiring', 'Эквайринг'], ['transfer', 'Перечисление']]) {
    confirmed[k] = a[k] === undefined || a[k] === null ? null : money(a[k], what, { min: -MAX_MONEY });
  }
  const carry = a.carry_uzs === undefined || a.carry_uzs === null ? 0 : money(a.carry_uzs, 'Оставить в кассе на размен');
  if (carry > countedUzs) throw new RpcError('Оставить в кассе можно не больше, чем посчитано сумов.', 400);
  const note = typeof a.note === 'string' ? a.note.slice(0, 500) : '';
  const shown = a.expected === undefined || a.expected === null ? null : a.expected;

  autoCloseStaleShifts(db);
  const run = db.transaction(() => {
    settleIn(db, start);
    let s = shiftById(db, id);
    if (!s) throw new RpcError('Смена не найдена.', 404);
    if (s.day < start) {
      throw new RpcError(`Смена раньше даты начала учёта (${ruDay(start)}) — её не сверяют.`, 400);
    }
    const older = olderPendingOf(db, s, start);
    if (older) throw new RpcError(`Сначала сверьте смену №${older} — её деньги в том же ящике.`, 400);
    // Окно присылает ожидаемое, которое показывало: пока его держали открытым,
    // в смену могли прийти оплаты — тогда посчитано сравнивалось бы не с тем.
    if (shown) {
      const now = shiftExpected(db, s);
      const same = typeof shown === 'object' && ['uzs', 'usd', 'card', 'acquiring', 'transfer']
        .every((k) => typeof shown[k] === 'number' && round2(shown[k]) === round2(now[k]));
      if (!same) throw new RpcError('Пока окно было открыто, в смене появились новые оплаты — откройте её заново.', 409);
    }
    const wasConfirmed = s.recon_status === 'confirmed';
    const prevCarry = wasConfirmed ? round2(Number(s.carry_uzs) || 0) : null;

    if (s.status === 'open') {
      if (a.close !== true) throw new RpcError('Сначала закройте смену.', 400);
      // «Закрыть и сверить»: смена закрывается здесь же; следующее действие
      // кассира откроет новую (ensureOpenShift) с этим остатком.
      const d0 = drawerFor(db, s);
      const why = 'Закрыта при сверке (Финансы)';
      db.prepare(`
        UPDATE cash_shifts
           SET status = 'closed', closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
               counted_amount = ?, expected_amount = ?, expected_usd = ?, over_short = ?,
               recon_status = 'pending',
               notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' · ' || ? END
         WHERE id = ? AND status = 'open'`).run(countedUzs, d0.uzs, d0.usd, round2(countedUzs - d0.uzs), why, why, s.id);
      s = shiftById(db, id);
    }

    passCarry(db, s, carry, { strict: true, base: prevCarry });

    const { m, movements: allMoves, expected } = expectedOf(db, s);
    const card = confirmed.card == null ? expected.card : confirmed.card;
    const acquiring = confirmed.acquiring == null ? expected.acquiring : confirmed.acquiring;
    const transfer = confirmed.transfer == null ? expected.transfer : confirmed.transfer;
    const movements = allMoves.filter((mv) => !mv.internal);

    const usdTotal = Math.round(m.svc.usd + m.dep.usd);
    const usdSvc = Math.round(m.svc.usd);
    const usdDep = usdTotal - usdSvc;   // доллары делятся счёт/депозит дробно — в $ проводятся целыми
    const usdDiff = Math.round(countedUsd - expected.usd);
    const needsRate = usdTotal !== 0 || usdSvc !== 0 || usdDiff !== 0 || movements.some((mv) => mv.currency === 'USD');
    const rateRow = rateFor(db, s.day);
    const rate = rateRow ? rateRow.buy : null;
    if (needsRate && !rate) {
      throw new RpcError(`Нет курса доллара на ${ruDay(s.day)} — задайте его на вкладке «Курс доллара».`, 400);
    }

    voidEntries(db, { shift_id: s.id }, user, 'Смена сверена заново');

    const no = 'Смена №' + s.id;
    const post = (account, currency, signed, categoryId, what) => {
      const amount = currency === 'USD' ? Math.round(Math.abs(signed)) : round2(Math.abs(signed));
      if (!amount) return;
      insertEntry(db, {
        day: s.day, account, currency, direction: signed > 0 ? 'in' : 'out', amount, rate,
        kind: 'shift', category_id: categoryId, note: no + ' · ' + what, shift_id: s.id,
      }, user);
    };
    const groups = [
      [m.svc, categoryIdByCode(db, 'patient_payments'), usdSvc],
      [m.dep, categoryIdByCode(db, 'patient_deposits'), usdDep],
    ];
    for (const [g, cat, usd] of groups) {
      post('cash', 'UZS', g.cash - g.change, cat, 'наличные');
      post('cash', 'USD', usd, cat, 'доллары');
      post('card', 'UZS', g.card, cat, 'карта');
      post('bank', 'UZS', g.acquiring, cat, 'эквайринг');
      post('bank', 'UZS', g.transfer, cat, 'перечисление');
    }
    for (const mv of movements) {
      post('cash', mv.currency, mv.kind === 'in' ? mv.amount : -mv.amount, mv.category_id,
        [mv.article, mv.note].filter(Boolean).join(' — ') || (mv.kind === 'in' ? 'внесение' : 'изъятие'));
    }
    const overShort = categoryIdByCode(db, 'cash_over_short');
    const diffUzs = round2(countedUzs - expected.uzs);
    post('cash', 'UZS', diffUzs, overShort, diffUzs > 0 ? 'излишек' : 'недостача');
    post('cash', 'USD', usdDiff, overShort, usdDiff > 0 ? 'излишек $' : 'недостача $');
    const noncash = categoryIdByCode(db, 'noncash_diff');
    post('card', 'UZS', round2(card - expected.card), noncash, 'карта');
    post('bank', 'UZS', round2(acquiring - expected.acquiring), noncash, 'эквайринг');
    post('bank', 'UZS', round2(transfer - expected.transfer), noncash, 'перечисление');

    db.prepare(`
      UPDATE cash_shifts
         SET counted_amount = ?, counted_usd = ?, over_short = ?, over_short_usd = ?,
             expected_amount = ?, expected_usd = ?,
             card_amount = ?, acquiring_amount = ?, transfer_amount = ?, carry_uzs = ?,
             reconciled_by = ?, reconciled_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), recon_note = ?,
             recon_status = 'confirmed'
       WHERE id = ?`).run(countedUzs, countedUsd, diffUzs, usdDiff, expected.uzs, expected.usd,
      card, acquiring, transfer, round2(carry), user.id, note, s.id);
  });
  run();
  return detail(db, id, start);
}
