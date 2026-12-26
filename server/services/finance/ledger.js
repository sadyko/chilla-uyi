// FIN_LEDGER_V1 — общий модуль «Финансов»: кто пускается, дата начала, проверка
// дня операции, запись строки fin_entries и её отмена, проверка без записи (dry_run).
//
// Им пользуются все части модуля (операции, сверка смен, зарплата, отчёты), чтобы
// правило жило в одном месте. insertEntry проверяет только саму строку (сумма,
// место, валюта); правила дела — дата начала, активная статья, нужен ли курс —
// остаются у вызывающего: у сверки смены и у выплаты они разные.
//
// Операцию никогда не удаляют: ошибку отменяют (voidEntries) и вводят заново.

import { hasAnyRole, FIN_ROLES } from '../roles.js';
import { today } from '../domain/day.js';
import { RATE_MAX } from '../../../public/js/shared/fx.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

export const ACCOUNTS = ['cash', 'card', 'bank'];
export const CURRENCIES = ['UZS', 'USD'];
export const DIRECTIONS = ['in', 'out'];
export const KINDS = ['opening', 'income', 'expense', 'transfer', 'payout', 'shift'];

// Потолок одной суммы: тот же, что у кассы (cashier.js MAX_MONEY).
export const MAX_MONEY = 1e12;
// Потолок долларов: по самому высокому курсу они ещё влезают в потолок сумов.
export const MAX_USD = Math.floor(MAX_MONEY / RATE_MAX);

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export const round2 = (n) => Math.round(n * 100) / 100;

/** Существующий день 'YYYY-MM-DD'? */
export function isDay(s) {
  if (typeof s !== 'string' || !YMD.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 'YYYY-MM-DD' → 'DD.MM.YYYY' для текста ошибки. */
export const ruDay = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}`;

/** Только администратор и финансист (с учётом дополнительных ролей). */
export function requireFin(user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, FIN_ROLES)) throw new RpcError('Раздел «Финансы» вам не выдан.', 403);
}

/** Дата начала учёта или null. */
export function getStartDay(db) {
  const r = db.prepare('SELECT start_day FROM fin_settings WHERE id = 1').get();
  return (r && r.start_day) || null;
}

/** Дата начала учёта; без неё любое действие с деньгами — 400. */
export function requireStart(db) {
  const d = getStartDay(db);
  if (!d) throw new RpcError('Сначала задайте дату начала на вкладке «Остатки денег».', 400);
  return d;
}

/** День операции: существующий, не раньше даты начала, не позже сегодня. Возвращает его. */
export function checkDay(db, day) {
  if (!isDay(day)) throw new RpcError('Дата — существующий день в виде ГГГГ-ММ-ДД.', 400);
  const start = requireStart(db);
  if (day < start) throw new RpcError(`Операцию нельзя датировать раньше даты начала (${ruDay(start)}).`, 400);
  if (day > today(db)) throw new RpcError('Операцию нельзя датировать будущим днём.', 400);
  return day;
}

/** id системной статьи по её коду (fin_categories.system_code). Нет такой — ошибка программы. */
export function categoryIdByCode(db, code) {
  const r = db.prepare('SELECT id FROM fin_categories WHERE system_code = ?').get(code);
  if (!r) throw new Error('Нет системной статьи с кодом ' + code);
  return r.id;
}

/**
 * Записать одну строку fin_entries; вернуть её id. Проверяет только строку:
 * место, валюта, направление, вид, сумма > 0 и не выше потолка (сумы — до двух
 * знаков, доллары — целые, доллары только в Кассе), день в виде ГГГГ-ММ-ДД.
 * created_by — user.
 */
export function insertEntry(db, e, user) {
  const {
    day, account, currency, direction, amount, rate = null, kind, category_id = null,
    employee_id = null, supplier_id = null, counterparty = null, note = '',
    transfer_id = null, shift_id = null, payroll_month = null,
  } = e || {};
  if (!isDay(day)) throw new RpcError('Дата — существующий день в виде ГГГГ-ММ-ДД.', 400);
  if (!ACCOUNTS.includes(account)) throw new RpcError('Неизвестное место денег: ' + account, 400);
  if (!CURRENCIES.includes(currency)) throw new RpcError('Неизвестная валюта: ' + currency, 400);
  if (currency === 'USD' && account !== 'cash') throw new RpcError('Доллары бывают только в Кассе.', 400);
  if (!DIRECTIONS.includes(direction)) throw new RpcError('Направление — приход или расход.', 400);
  if (!KINDS.includes(kind)) throw new RpcError('Неизвестный вид операции: ' + kind, 400);
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new RpcError('Сумма — число больше нуля.', 400);
  }
  if (amount > (currency === 'USD' ? MAX_USD : MAX_MONEY)) throw new RpcError('Сумма слишком большая.', 400);
  if (currency === 'USD' && !Number.isInteger(amount)) throw new RpcError('Доллары — целое число.', 400);
  if (currency === 'UZS' && round2(amount) !== amount) throw new RpcError('Сумма в сумах — не больше двух знаков после запятой.', 400);

  const info = db.prepare(`
    INSERT INTO fin_entries (day, account, currency, direction, amount, rate, kind, category_id,
                             employee_id, supplier_id, counterparty, note, transfer_id, shift_id,
                             payroll_month, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(day, account, currency, direction, amount, rate, kind, category_id,
    employee_id, supplier_id, counterparty, note == null ? '' : String(note), transfer_id, shift_id,
    payroll_month, user && user.id != null ? user.id : null);
  return Number(info.lastInsertRowid);
}

// dry_run: та же проверка и та же запись — и откат. Транзакция пишет строки как
// обычно, а в конце бросает DryRun с ответом проверки: всё записанное откатывается.
// Так проверяют «+ Приход» / «+ Расход» / «⇄ Перевод» (finance.js) и, SALARY_DISPENSE_V1,
// «Выдать зарплату» (payroll.js).
export class DryRun extends Error {
  constructor(checks) { super('dry run'); this.result = { dry_run: true, ...checks }; }
}

/** Выполнить транзакцию run; бросила DryRun — запись откатилась, ответ — проверка. */
export function withDryRun(run) {
  try {
    return run();
  } catch (e) {
    if (e instanceof DryRun) return e.result;
    throw e;
  }
}

const VOID_KEYS = ['id', 'transfer_id', 'shift_id'];

/**
 * Отменить живые строки, подходящие ровно под одно из {id}, {transfer_id},
 * {shift_id}. Строки остаются (voided_at/by, void_reason). Возвращает число
 * отменённых; уже отменённые не трогаются.
 */
export function voidEntries(db, where, user, reason) {
  const keys = where && typeof where === 'object' ? Object.keys(where) : [];
  if (keys.length !== 1 || !VOID_KEYS.includes(keys[0])) throw new RpcError('Не указано, что отменить.', 400);
  const key = keys[0];
  const val = where[key];
  if (!Number.isInteger(val) || val <= 0) throw new RpcError('Не указано, что отменить.', 400);
  const info = db.prepare(`
    UPDATE fin_entries
       SET voided_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), voided_by = ?, void_reason = ?
     WHERE ${key} = ? AND voided_at IS NULL
  `).run(user && user.id != null ? user.id : null, String(reason == null ? '' : reason).slice(0, 500), val);
  return info.changes;
}
