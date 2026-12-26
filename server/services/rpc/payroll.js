// PAYROLL_V1 — «Финансы → Зарплата»: начисление по месяцам, выплаты, условия.
//
// Месяц ('YYYY-MM') — строка payroll_months и по строке payroll_lines на
// сотрудника. Пока месяц черновик, «Начислено» не хранится: оно считается из
// частей строки и курса месяца при каждом чтении. «Подтвердить месяц» записывает
// owed каждой строки и курс месяца — и дальше правка курса задним числом или
// новый гонорар деньги месяца не меняют. «Открыть снова» возвращает черновик.
//
// Части строки — те же цифры, что видит врач и отчёты, а не своя формула:
//   Оклад      — users.salary_fixed (в валюте оклада) при «Оклад» и «Оклад + KPI»;
//   Услуги     — doctorSalaryDetail(id, месяц).total (сумы) по правилу кабинета
//                врача (consultation.js computeSalary): «Процент» и не задан —
//                всегда; «Оклад + KPI» — только с KPI «за услуги»; «Оклад» — никогда;
//   KPI продаж — KPI к выплате из salesKpiReport за месяц (сумы), по id
//                сотрудника; врачу — никогда: кабинет врача KPI продаж не
//                показывает (врач — по признаку кабинета: is_doctor, роль
//                «doctor» или специальность, consultation.js);
//   Премия, Удержание, примечание — вводит финансист (в валюте оклада);
//                «Заполнить» их не трогает.
// Начислено = Оклад + Услуги + KPI продаж + Премия − Удержание; у оклада в $
// сумовые части делятся на курс месяца — курс покупки OFB последнего дня месяца
// (для текущего месяца — сегодняшний). Курса нет, а сумовые части есть — «нет
// курса», и подтвердить месяц нельзя.
//
// Кто в месяце: работающие с типом оплаты; кроме них — у кого Услуги или KPI
// продаж (уже по правилу типа) не ноль, выплата за месяц или введённые руками
// Премия / Удержание / примечание. «Подтвердить» пересчитывает части и сверяет
// их с записанными: разошлось — «Заполнить» снова.
//
// Журнал (payroll_log, PAYROLL_LOG_V1): каждое изменение — условия, строка месяца,
// «Заполнить» / «Подтвердить» / «Открыть снова», выплата — пишется с тем, кто его
// сделал, в той же транзакции. Финансист ведёт и свою зарплату: журнал это видит.
//
// Выплата — операция fin_entries (kind 'payout') со статьёй Аванс / Заработная
// плата / Поощрение, месяцем и сотрудником; из Кассы, с Карты или из Банка.
// «Выплачено» — выплаты с этим payroll_month в валюте оклада; выплата в другой
// валюте переводится по курсу, записанному на ней самой. «Выдать зарплату» в
// «Операциях» (SALARY_DISPENSE_V1) — те же выплаты нескольким сотрудникам разом,
// тем же путём (payoutPath).

import {
  RpcError, requireFin, requireStart, checkDay, categoryIdByCode, insertEntry, round2, MAX_MONEY, CURRENCIES, getStartDay,
  DryRun, withDryRun,
} from '../finance/ledger.js';
import { SALARY_TYPES, SALARY_CURRENCIES, parseKpiLinks, readKpiLinks, hasServiceKpi } from '../finance/salary-terms.js';
import { salaryTerms, sameJson, writePayrollLog } from '../finance/payroll-log.js';
import { today } from '../domain/day.js';
import { rateFor } from './fx-rates.js';
import { doctorSalaryDetail, runReport } from './reports.js';
import { salesKpiReport } from './sales-kpi.js';
import { entryChecks } from './finance.js';   // SALARY_DISPENSE_V1 — проверка «Операций»
import { parseRate } from '../../../public/js/shared/fx.js';

export { RpcError };

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

const PAYOUT_CODES = { advance: 'payout_advance', salary: 'payout_salary', bonus: 'payout_bonus' };
const TYPE_BY_CODE = { payout_advance: 'advance', payout_salary: 'salary', payout_bonus: 'bonus' };

// Отчёты, из которых берутся части строки, стерегут свой экран сами (раздел
// «Отчёты»). Сюда вызывающий уже прошёл requireFin, а нужны только суммы по
// сотрудникам — поэтому отчёт спрашивается от имени программы, а не человека:
// финансисту, у которого в «Ролях» сняли «Отчёты», «Заполнить» не должно отказывать.
const REPORT_ACTOR = { id: 0, role: 'admin', extra_roles: [] };

// ---- месяц ------------------------------------------------------------------------

const curMonth = (db) => today(db).slice(0, 7);

function addMonth(m, k) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1 + k, 1)).toISOString().slice(0, 7);
}

function lastDay(m) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}

/** Месяц из аргументов: 'YYYY-MM', не позже текущего; пусто — текущий. */
function monthArg(db, v) {
  const cur = curMonth(db);
  if (v === undefined || v === null || v === '') return cur;
  if (typeof v !== 'string' || !YM.test(v)) throw new RpcError('Месяц — в виде ГГГГ-ММ.', 400);
  if (v > cur) throw new RpcError('Этот месяц ещё не наступил.', 400);
  return v;
}

/** День, чей курс — курс месяца: последний день месяца, у текущего — сегодня. */
function rateDayOf(db, m) {
  return m === curMonth(db) ? today(db) : lastDay(m);
}

/** Курс месяца и день, с которого он на самом деле (rateFor переносит последний известный). */
function liveRate(db, m) {
  const r = rateFor(db, rateDayOf(db, m));
  return r ? { rate: r.buy, from: r.day } : { rate: null, from: null };
}

const monthRow = (db, m) => db.prepare('SELECT * FROM payroll_months WHERE month = ?').get(m);

// ---- суммы строки ----------------------------------------------------------------------

/** Начислено в валюте оклада; null и noRate — когда $ оклад, сумовые части есть, а курса нет. */
function owedOf(l, rate) {
  const uzsParts = (l.service_fees_uzs || 0) + (l.sales_kpi_uzs || 0);
  const own = (l.fixed_amount || 0) + (l.bonus || 0) - (l.deduction || 0);
  if (l.currency !== 'USD') return { owed: round2(own + uzsParts), noRate: false };
  if (uzsParts === 0) return { owed: round2(own), noRate: false };
  if (!rate) return { owed: null, noRate: true };
  return { owed: round2(own + uzsParts / rate), noRate: false };
}

/** Выплачено в валюте оклада: выплата в другой валюте — по своему курсу. */
function paidIn(cur, payouts) {
  let sum = 0;
  let noRate = false;
  for (const p of payouts) {
    if (p.currency === cur) sum += p.amount;
    else if (!p.rate) noRate = true;
    else sum += cur === 'UZS' ? p.amount * p.rate : p.amount / p.rate;
  }
  return { paid: noRate ? null : round2(sum), noRate };
}

function payoutsOf(db, m) {
  return db.prepare(`
    SELECT e.id, e.day, e.employee_id, u.full_name, c.system_code, e.account, e.currency, e.amount, e.rate, e.note
      FROM fin_entries e
      LEFT JOIN users u ON u.id = e.employee_id
      LEFT JOIN fin_categories c ON c.id = e.category_id
     WHERE e.kind = 'payout' AND e.payroll_month = ? AND e.voided_at IS NULL
     ORDER BY e.day DESC, e.id DESC
  `).all(m);
}

const termsOf = (u) => ({
  id: u.id, full_name: u.full_name, role: u.role, active: !!u.is_active,
  salary_type: u.salary_type || '', salary_fixed: u.salary_fixed || 0, salary_currency: u.salary_currency || 'UZS',
  salary_percent: u.salary_percent || 0, kpi_links: readKpiLinks(u.kpi_links),
});

const USER_COLS = 'id, full_name, role, is_active, salary_type, salary_fixed, salary_currency, salary_percent, kpi_links, is_doctor, specialty';

const byName = (a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru');

/**
 * Месяц целиком, как его видит экран «Зарплата». Его же строки сотрудников
 * («Начислено», «Выплачено», «Осталось») читает отчёт «Зарплата» (fin_report,
 * FIN_REPORTS_V1): правило одно. Доступ проверяет вызывающий (requireFin).
 */
export function payrollMonthView(db, m) {
  return monthView(db, m);
}
function monthView(db, m) {
  const row = monthRow(db, m);
  const confirmed = !!row && row.status === 'confirmed';
  const live = confirmed ? null : liveRate(db, m);
  const rate = confirmed ? row.rate : live.rate;
  const cur = curMonth(db);
  const users = new Map(db.prepare(`SELECT ${USER_COLS} FROM users`).all().map((u) => [u.id, u]));
  const stored = db.prepare('SELECT * FROM payroll_lines WHERE month = ?').all(m);
  const payouts = payoutsOf(db, m);
  const payoutsBy = new Map();
  for (const p of payouts) {
    if (!payoutsBy.has(p.employee_id)) payoutsBy.set(p.employee_id, []);
    payoutsBy.get(p.employee_id).push(p);
  }

  const lines = [];
  const make = (l, filled) => {
    const u = users.get(l.employee_id) || {};
    const o = confirmed && filled ? { owed: l.owed, noRate: false } : owedOf(l, rate);
    const p = paidIn(l.currency, payoutsBy.get(l.employee_id) || []);
    lines.push({
      employee_id: l.employee_id, full_name: u.full_name || '—', active: !!u.is_active, salary_type: u.salary_type || '',
      filled, currency: l.currency,
      fixed_amount: l.fixed_amount, service_fees_uzs: l.service_fees_uzs, sales_kpi_uzs: l.sales_kpi_uzs,
      bonus: l.bonus, deduction: l.deduction, note: l.note,
      owed: o.owed, owed_no_rate: o.noRate,
      paid: p.paid, paid_no_rate: p.noRate,
      left: o.owed == null || p.paid == null ? null : round2(o.owed - p.paid),
    });
  };
  const withLine = new Set();
  for (const l of stored) { withLine.add(l.employee_id); make(l, true); }
  // Выплата есть, а строки нет (месяц не заполняли или человек появился позже) —
  // показать её всё равно: деньги ушли, их должно быть видно.
  for (const id of payoutsBy.keys()) {
    if (withLine.has(id) || id == null) continue;
    const u = users.get(id) || {};
    make({ employee_id: id, currency: u.salary_currency || 'UZS', fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: 0,
      bonus: 0, deduction: 0, note: '', owed: 0 }, false);
  }
  lines.sort(byName);

  // Итого по валюте. «Осталось» — сумма положительных остатков: переплата одного
  // не уменьшает долг другим, она — отдельной суммой. Строки «нет курса» в суммы
  // не входят — их число отдаётся, чтобы экран это сказал.
  const totals = {};
  for (const c of CURRENCIES) totals[c] = { owed: 0, paid: 0, left: 0, overpaid: 0, no_rate_lines: 0 };
  for (const l of lines) {
    const t = totals[l.currency];
    if (l.owed != null) t.owed = round2(t.owed + l.owed);
    if (l.paid != null) t.paid = round2(t.paid + l.paid);
    if (l.left == null) t.no_rate_lines += 1;
    else if (l.left > 0) t.left = round2(t.left + l.left);
    else if (l.left < 0) t.overpaid = round2(t.overpaid - l.left);
  }

  // «+ Выплата» и «Условия»: все работающие и те отключённые, у кого есть записи месяца.
  const inMonth = new Set(lines.map((l) => l.employee_id));
  const employees = [...users.values()].filter((u) => u.is_active || inMonth.has(u.id)).sort(byName).map(termsOf);

  const confirmer = row && row.confirmed_by
    ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(row.confirmed_by) : null;
  return {
    month: m, current_month: cur, today: today(db),
    prev_month: addMonth(m, -1), next_month: m < cur ? addMonth(m, 1) : null,
    status: row ? row.status : null,
    filled_at: row ? row.filled_at : null,
    confirmed_at: confirmed ? row.confirmed_at : null,
    confirmed_by_name: confirmed && confirmer ? confirmer.full_name : null,
    rate, rate_day: confirmed ? null : rateDayOf(db, m), rate_from: confirmed ? null : live.from, rate_stored: confirmed,
    start_day: getStartDay(db),
    no_rate: lines.some((l) => l.owed_no_rate),
    lines, totals,
    payouts: payouts.map((p) => ({
      id: p.id, day: p.day, employee_id: p.employee_id, full_name: p.full_name || '—',
      type: TYPE_BY_CODE[p.system_code] || null, account: p.account, currency: p.currency,
      amount: p.amount, rate: p.rate, note: p.note,
    })),
    employees,
  };
}

// ---- «Заполнить» -----------------------------------------------------------------------

/** Гонорар за услуги по врачам месяца: id → doctorSalaryDetail().total (только у кого есть строки). */
function feesByDoctor(db, m) {
  const range = { from: m + '-01', to: lastDay(m) };
  const rep = runReport(db, { kind: 'doctor_salaries', ...range }, REPORT_ACTOR);
  const out = new Map();
  for (const id of rep.row_ids || []) {
    if (id == null) continue;
    out.set(id, doctorSalaryDetail(db, { doctor_id: id, ...range }, REPORT_ACTOR).total || 0);
  }
  return out;
}

/** KPI продаж месяца: id сотрудника → KPI к выплате (salesKpiReport.user_ids / kpi_amounts). */
function salesKpiByUser(db, m) {
  const rep = salesKpiReport(db, { from: m + '-01', to: lastDay(m) }, REPORT_ACTOR);
  const out = new Map();
  rep.user_ids.forEach((id, i) => {
    const amount = Number(rep.kpi_amounts[i]) || 0;
    if (id != null && amount) out.set(id, (out.get(id) || 0) + amount);
  });
  return out;
}

/** Врач — по признаку кабинета врача (consultation.js loadDoctorsForDash). */
const isDoctor = (u) => !!u.is_doctor || String(u.role || '').toLowerCase() === 'doctor' || String(u.specialty || '').length > 0;

/** Части строки по условиям сотрудника — правило кабинета врача. */
function partsFor(u, fee, kpi) {
  const t = u.salary_type || '';
  const fixedType = t === 'fixed' || t === 'fix_plus_kpi';
  let fees;
  if (t === 'fixed') fees = 0;
  else if (t === 'fix_plus_kpi') fees = hasServiceKpi(u.kpi_links) ? fee : 0;
  else fees = fee;   // «Процент» или не задан
  return {
    currency: SALARY_CURRENCIES.includes(u.salary_currency) ? u.salary_currency : 'UZS',
    fixed_amount: fixedType ? Number(u.salary_fixed) || 0 : 0,
    service_fees_uzs: round2(fees),
    sales_kpi_uzs: isDoctor(u) ? 0 : round2(kpi),
  };
}

const hasManual = (l) => !!l && !!(l.bonus || l.deduction || String(l.note || '').trim());

/**
 * Части строк месяца — одна функция для «Заполнить» и «Подтвердить»:
 * id → { user, parts } для тех, кто в месяце. existing — строки, что уже записаны
 * (id → строка): введённое руками держит человека в месяце.
 */
function computeParts(db, m, existing) {
  const users = db.prepare(`SELECT ${USER_COLS} FROM users`).all();
  const fees = feesByDoctor(db, m);
  const kpi = salesKpiByUser(db, m);
  const paidTo = new Set(payoutsOf(db, m).map((p) => p.employee_id));
  const out = new Map();
  for (const u of users) {
    const parts = partsFor(u, fees.get(u.id) || 0, kpi.get(u.id) || 0);
    const inMonth = (u.is_active && u.salary_type) || parts.service_fees_uzs !== 0 || parts.sales_kpi_uzs !== 0
      || paidTo.has(u.id) || hasManual(existing.get(u.id));
    if (inMonth) out.set(u.id, { user: u, parts });
  }
  return out;
}

const PART_KEYS = ['currency', 'fixed_amount', 'service_fees_uzs', 'sales_kpi_uzs'];
const linesOf = (db, m) => new Map(db.prepare('SELECT * FROM payroll_lines WHERE month = ?').all(m).map((l) => [l.employee_id, l]));

export function payrollFill(db, args, user) {
  requireFin(user);
  const m = monthArg(db, args && args.month);
  db.transaction(() => {
    const row = monthRow(db, m);
    if (row && row.status === 'confirmed') throw new RpcError('Месяц подтверждён — откройте его снова.', 400);
    if (!row) db.prepare('INSERT INTO payroll_months (month) VALUES (?)').run(m);

    const existing = linesOf(db, m);
    const next = computeParts(db, m, existing);
    // Премия и Удержание вписаны в валюте строки: сменилась валюта оклада — их не
    // перечитать молча в другой. Пусть финансист обнулит их и заполнит снова.
    const switched = [...next.values()]
      .filter(({ user: u, parts }) => { const o = existing.get(u.id); return o && o.currency !== parts.currency && (o.bonus || o.deduction); })
      .map(({ user: u }) => u).sort(byName).map((u) => u.full_name);
    if (switched.length) {
      throw new RpcError(`Валюта оклада изменилась у: ${switched.join(', ')} — Премия и Удержание введены в старой валюте. Обнулите их и нажмите «Заполнить» снова.`, 400);
    }

    const upsert = db.prepare(`
      INSERT INTO payroll_lines (month, employee_id, currency, fixed_amount, service_fees_uzs, sales_kpi_uzs)
      VALUES (@month, @employee_id, @currency, @fixed_amount, @service_fees_uzs, @sales_kpi_uzs)
      ON CONFLICT (month, employee_id) DO UPDATE SET
        currency = excluded.currency, fixed_amount = excluded.fixed_amount,
        service_fees_uzs = excluded.service_fees_uzs, sales_kpi_uzs = excluded.sales_kpi_uzs
    `);
    for (const [id, { parts }] of next) upsert.run({ month: m, employee_id: id, ...parts });
    // Строки тех, кто из месяца выпал (сменили тип, отменили выплату) и без ручных сумм.
    const del = db.prepare('DELETE FROM payroll_lines WHERE month = ? AND employee_id = ?');
    for (const id of existing.keys()) if (!next.has(id)) del.run(m, id);
    db.prepare("UPDATE payroll_months SET filled_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE month = ?").run(m);
    writePayrollLog(db, user, { month: m, action: 'fill', after: { lines: next.size } });
  })();
  return monthView(db, m);
}

/** Начислено месяца по валютам — для журнала подтверждения. */
function owedTotals(pairs) {
  const t = {};
  for (const c of CURRENCIES) t[c] = 0;
  for (const [cur, owed] of pairs) t[cur] = round2(t[cur] + (owed || 0));
  return t;
}

// ---- чтение, правка строки, подтверждение -------------------------------------------------

export function payrollMonthGet(db, args, user) {
  requireFin(user);
  return monthView(db, monthArg(db, args && args.month));
}

/** Премия / удержание: число от 0, сумы до двух знаков. */
function moneyArg(v) {
  const n = amountArg(v);   // тот же строгий разбор, что у выплаты: «0x10», «1e3», «-0» — не числа
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY || round2(n) !== n) {
    throw new RpcError('Премия и удержание — число от 0, не больше двух знаков после запятой.', 400);
  }
  return n;
}

/** id сотрудника — целое число, как его шлёт экран: true, [5], «5x» — не id (Number() сделал бы из них 1 и 5). */
function employeeIdArg(v) {
  if (!Number.isInteger(v)) throw new RpcError('Сотрудник не найден.', 400);
  return v;
}

/** Примечание: текст; пусто или null — пустое; объект, массив, число — отказ. */
function noteArg(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new RpcError('Примечание — текст.', 400);
  return v.slice(0, 500);
}

export function payrollLineSave(db, args, user) {
  requireFin(user);
  const a = args || {};
  const m = monthArg(db, a.month);
  const row = monthRow(db, m);
  if (row && row.status === 'confirmed') throw new RpcError('Месяц подтверждён — откройте его снова.', 400);
  const id = employeeIdArg(a.employee_id);
  const line = row ? db.prepare('SELECT * FROM payroll_lines WHERE month = ? AND employee_id = ?').get(m, id) : null;
  if (!line) throw new RpcError('Сначала нажмите «Заполнить».', 400);
  const set = {};
  if (a.bonus !== undefined) set.bonus = moneyArg(a.bonus);
  if (a.deduction !== undefined) set.deduction = moneyArg(a.deduction);
  if (a.note !== undefined) set.note = noteArg(a.note);
  const keys = Object.keys(set);
  // PAYROLL_F5 — с валютой строки: Премия и Удержание вписаны в ней, а строка может
  // потом сменить валюту («Заполнить» после смены оклада) — запись должна помнить свою.
  // Здесь валюта не меняется, до и после она одна: правки без перемен строки не пишут.
  const manual = (l) => ({ bonus: l.bonus, deduction: l.deduction, note: l.note, currency: l.currency });
  if (keys.length) {
    db.transaction(() => {
      db.prepare(`UPDATE payroll_lines SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id: line.id });
      const after = manual(db.prepare('SELECT * FROM payroll_lines WHERE id = ?').get(line.id));
      const before = manual(line);
      if (!sameJson(before, after)) writePayrollLog(db, user, { employee_id: id, month: m, action: 'line', before, after });
    })();
  }
  return monthView(db, m);
}

export function payrollConfirm(db, args, user) {
  requireFin(user);
  const m = monthArg(db, args && args.month);
  db.transaction(() => {
    const row = monthRow(db, m);
    if (!row) throw new RpcError('Сначала нажмите «Заполнить».', 400);
    if (row.status === 'confirmed') throw new RpcError('Месяц уже подтверждён.', 400);
    // Подтверждается то, что финансист видел после «Заполнить»: части пересчитаны
    // заново и сверены с записанными — новый гонорар, правка оклада или валюты,
    // KPI, кто в месяце. Разошлось — пусть заполнит снова и проверит.
    const stored = linesOf(db, m);
    const now = computeParts(db, m, stored);
    const same = now.size === stored.size && [...now].every(([id, { parts }]) => {
      const l = stored.get(id);
      return !!l && PART_KEYS.every((k) => l[k] === parts[k]);
    });
    if (!same) throw new RpcError('Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.', 409);
    const { rate } = liveRate(db, m);
    const setOwed = db.prepare('UPDATE payroll_lines SET owed = ? WHERE id = ?');
    const owed = [];
    for (const l of stored.values()) {
      const o = owedOf(l, rate);
      if (o.noRate) throw new RpcError('Нет курса доллара за месяц.', 400);
      setOwed.run(o.owed, l.id);
      owed.push([l.currency, o.owed]);
    }
    // §7: «нет курса» в любой строке держит месяц — и в «Выплачено»: выплата в
    // другой валюте без своего курса (оклад сменил валюту после неё).
    if (monthView(db, m).lines.some((l) => l.paid_no_rate)) {
      throw new RpcError('Есть строки с «нет курса» — проверьте выплаты и курс месяца.', 400);
    }
    db.prepare(`UPDATE payroll_months SET status = 'confirmed', rate = ?, confirmed_by = ?,
                  confirmed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE month = ?`).run(rate, user.id, m);
    writePayrollLog(db, user, { month: m, action: 'confirm', after: { rate, owed: owedTotals(owed) } });
  })();
  return monthView(db, m);
}

export function payrollReopen(db, args, user) {
  requireFin(user);
  const m = monthArg(db, args && args.month);
  db.transaction(() => {
    const row = monthRow(db, m);
    if (!row || row.status !== 'confirmed') throw new RpcError('Месяц не подтверждён.', 400);
    const owed = db.prepare('SELECT currency, owed FROM payroll_lines WHERE month = ?').all(m).map((l) => [l.currency, l.owed]);
    writePayrollLog(db, user, { month: m, action: 'reopen', before: { rate: row.rate, owed: owedTotals(owed) } });
    db.prepare('UPDATE payroll_lines SET owed = NULL WHERE month = ?').run(m);
    db.prepare(`UPDATE payroll_months SET status = 'draft', rate = NULL, confirmed_by = NULL, confirmed_at = NULL
                 WHERE month = ?`).run(m);
  })();
  return monthView(db, m);
}

// ---- выплата ---------------------------------------------------------------------------

function amountArg(v) {
  if (typeof v === 'string') {
    const s = v.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  return typeof v === 'number' ? v : NaN;
}

const employeeOf = (db, v) => {
  const id = employeeIdArg(v);
  const u = id > 0 ? db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) : null;
  if (!u) throw new RpcError('Сотрудник не найден.', 404);
  return u;
};

// SALARY_DISPENSE_V1 — Банк тоже (решение владельца 2026-12-24).
const PAYOUT_ACCOUNTS = ['cash', 'card', 'bank'];

/**
 * SALARY_DISPENSE_V1 — путь выплаты, один для «+ Выплата» (payroll_payout_create)
 * и «Выдать зарплату» (payroll_payouts_create): правила не копируются.
 * Проверяет общие поля — месяц, вид, примечание, место, валюта, день, курс
 * (вписанный или курс дня) — и отдаёт { month, currency, pay }. pay(emp, amount)
 * — одна выплата сотруднику: нужен ли курс — по его валюте оклада, строка
 * fin_entries, запись журнала; только внутри транзакции вызывающего. Возвращает
 * записанную строку. Порядок отказов у одной выплаты — прежний: нужен курс,
 * доллары не из Кассы, сумма.
 */
function payoutPath(db, a, user) {
  const month = monthArg(db, a.month);
  const code = typeof a.type === 'string' && Object.hasOwn(PAYOUT_CODES, a.type) ? PAYOUT_CODES[a.type] : null;
  if (!code) throw new RpcError('Тип выплаты — аванс, заработная плата или поощрение.', 400);
  const note = noteArg(a.note);
  if (!PAYOUT_ACCOUNTS.includes(a.account)) throw new RpcError('Зарплату выплачивают из Кассы, с Карты или из Банка.', 400);
  const currency = a.currency == null || a.currency === '' ? 'UZS' : a.currency;
  if (!CURRENCIES.includes(currency)) throw new RpcError('Неизвестная валюта: ' + currency, 400);
  const day = checkDay(db, a.day);
  const typed = a.rate !== undefined && a.rate !== null && a.rate !== '';
  const rate = typed ? parseRate(a.rate) : (rateFor(db, day)?.buy ?? null);
  if (typed && rate === null) throw new RpcError('Курс — число от 1 000 до 100 000, до двух знаков после запятой.', 400);
  // §4: курс обязателен у долларов. Доллары — только из Кассы: это правило строки
  // (insertEntry держит его и дальше), но оба зависят лишь от общих полей — и
  // проверяются здесь, до первой строки: отказ «Выдать зарплату» не должен
  // называть сотрудника, он не про него.
  if (rate == null && currency === 'USD') throw new RpcError('Нужен курс доллара: укажите его.', 400);
  if (currency === 'USD' && a.account !== 'cash') throw new RpcError('Доллары бывают только в Кассе.', 400);
  const categoryId = categoryIdByCode(db, code);

  const pay = (emp, amount) => {
    if (!db.inTransaction) throw new Error('payoutPath.pay — только внутри транзакции');
    // Валюта оклада — строки месяца, если месяц заполнен, иначе карточки.
    const line = db.prepare('SELECT currency FROM payroll_lines WHERE month = ? AND employee_id = ?').get(month, emp.id);
    const salaryCur = line ? line.currency : (emp.salary_currency || 'UZS');
    // §4: и у выплаты не в валюте оклада — это уже про сотрудника.
    if (rate == null && currency !== salaryCur) throw new RpcError('Нужен курс доллара: укажите его.', 400);
    const id = insertEntry(db, {
      day, account: a.account, currency, direction: 'out', amount: amountArg(amount), rate,
      kind: 'payout', category_id: categoryId, employee_id: emp.id, payroll_month: month, note,
    }, user);
    const e = db.prepare('SELECT id, direction, amount, currency, account FROM fin_entries WHERE id = ?').get(id);
    writePayrollLog(db, user, { employee_id: emp.id, month, action: 'payout',
      after: { id, type: a.type, amount: e.amount, currency: e.currency, account: e.account } });
    return e;
  };
  return { month, currency, pay };
}

export function payrollPayoutCreate(db, args, user) {
  requireFin(user);
  const a = args || {};
  requireStart(db);
  const emp = employeeOf(db, a.employee_id);
  const path = payoutPath(db, a, user);
  const e = db.transaction(() => path.pay(emp, a.amount))();
  return { id: e.id, month: path.month };
}

// ---- «Выдать зарплату» (SALARY_DISPENSE_V1) ------------------------------------------------

// Число 200 стоит и в тексте отказа буквой, нарочно: текст — ключ перевода
// (i18n-strings.js), ключ из шаблонной строки словарь бы не нашёл. Меняя одно — меняйте и другое.
const BATCH_MAX = 200;

/** Отказ строки пакета — «кто: причина», с тем же статусом; ошибка программы — как есть. */
const refusedFor = (who, e) => (e instanceof RpcError ? new RpcError(`${who}: ${e.message}`, e.status) : e);

// SALARY_DISPENSE_V1 — номер запроса «Выплатить» (request_id). Ответ потерялся (связь
// оборвалась после записи) — окно шлёт те же выплаты с тем же номером, и сервер отдаёт
// записанный ответ, ничего не записывая второй раз. Помнит только удачные записи,
// последние 500 и не дольше часа, в памяти процесса: перезапуск сервера их забывает.
// Своя память у каждой базы (в тестах их много; у сервера одна). Номер помнится за тем,
// кто его прислал (ключ «id человека:номер»): чужой такой же номер — новый запрос и не
// затирает запомненное. И за теми полями, с которыми пришёл: тот же номер с другими
// полями — 409, ничего не записано.
const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
const REQUEST_MAX = 500;
const REQUEST_TTL_MS = 60 * 60 * 1000;
const doneRequests = new WeakMap();   // db → Map(«user:request_id» → { at, args, result })

/** JSON с ключами по алфавиту, без undefined: те же поля в другом порядке — та же строка. */
function stableJson(v) {
  const norm = (x) => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      return Object.fromEntries(Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => [k, norm(x[k])]));
    }
    return x;
  };
  return JSON.stringify(norm(v));
}
/** Отпечаток выплат запроса: все поля, кроме самого номера и dry_run. */
const requestArgsOf = (a) => stableJson({ ...a, request_id: undefined, dry_run: undefined });

/** Необязательный номер запроса: нет (undefined/null) — null; иначе 8–100 знаков [A-Za-z0-9_-]. */
function requestIdArg(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !REQUEST_ID.test(v)) throw new RpcError('Неверный номер запроса.', 400);
  return v;
}

/** Память номеров этой базы, без устаревших (старше часа). Map хранит порядок записи. */
function requestsOf(db) {
  let done = doneRequests.get(db);
  if (!done) { done = new Map(); doneRequests.set(db, done); }
  const old = Date.now() - REQUEST_TTL_MS;
  for (const [id, x] of done) { if (x.at > old) break; done.delete(id); }
  return done;
}

function rememberRequest(db, key, args, result) {
  const done = requestsOf(db);
  done.delete(key);
  done.set(key, { at: Date.now(), args, result: structuredClone(result) });
  while (done.size > REQUEST_MAX) done.delete(done.keys().next().value);
}

/**
 * «Финансы → Операции → Выдать зарплату»: выплаты нескольким сотрудникам разом.
 * Общие вид, место, валюта, месяц, день, курс и примечание; у каждого своя сумма:
 * rows = [{ employee_id, amount }], от 1 до 200. Каждая выплата — путём «+ Выплата»
 * (payoutPath) со своей записью журнала. Всё или ничего: одна транзакция, отказ
 * любой строки откатывает все и начинается с имени — «ФИО»: причина (у
 * неизвестного id имени нет — «Строка N: …»). Отказ общего поля — без имени: он
 * не про строку. Поощрение — только во вкладке «Зарплата» (решение владельца).
 * Ответ — { ids, month, count, total, currency, negative }; negative — места,
 * ушедшие в минус, как у fin_entry_create (finance.js entryChecks). dry_run: true
 * — всё записать, проверить и откатить; ответ — ответ проверки fin_entry_create.
 * request_id (SALARY_DISPENSE_V1, необязательный) — номер запроса: тот же номер с теми
 * же полями ещё раз — тот же ответ без новой записи; с другими полями — 409 (см.
 * requestIdArg). Проверке (dry_run) номер не нужен: она ничего не пишет и не запоминается.
 */
export function payrollPayoutsCreate(db, args, user) {
  requireFin(user);
  const a = args || {};
  const requestId = requestIdArg(a.request_id);
  const dry = a.dry_run === true;
  const requestKey = requestId && !dry ? `${user.id}:${requestId}` : null;
  const requestArgs = requestKey ? requestArgsOf(a) : null;
  if (requestKey) {
    const done = requestsOf(db).get(requestKey);
    if (done) {
      if (done.args !== requestArgs) throw new RpcError('Неверный номер запроса.', 409);
      return structuredClone(done.result);
    }
  }
  requireStart(db);
  if (a.type === 'bonus') throw new RpcError('Поощрение выплачивают только на вкладке «Зарплата».', 400);
  const rows = Array.isArray(a.rows) ? a.rows : [];
  if (!rows.length) throw new RpcError('Выберите хотя бы одного сотрудника.', 400);
  if (rows.length > BATCH_MAX) throw new RpcError('За один раз — не больше 200 сотрудников.', 400);
  const path = payoutPath(db, a, user);

  const run = db.transaction(() => {
    const seen = new Set();
    const entries = [];
    rows.forEach((r, i) => {
      const row = r && typeof r === 'object' ? r : {};
      let emp;
      try { emp = employeeOf(db, row.employee_id); } catch (e) { throw refusedFor(`Строка ${i + 1}`, e); }
      const who = emp.full_name ? `«${emp.full_name}»` : `Строка ${i + 1}`;
      try {
        // Дважды один человек — почти наверняка ошибка выбора, а не две выплаты.
        if (seen.has(emp.id)) throw new RpcError('Сотрудник в списке дважды.', 400);
        seen.add(emp.id);
        entries.push(path.pay(emp, row.amount));
      } catch (e) { throw refusedFor(who, e); }
    });
    const checks = entryChecks(db, entries);
    if (a.dry_run === true) throw new DryRun(checks);
    return {
      ids: entries.map((e) => e.id), month: path.month, count: entries.length,
      total: entries.reduce((s, e) => round2(s + e.amount), 0), currency: path.currency,
      negative: checks.negative,
    };
  });
  const result = withDryRun(run);
  // Выплаты уже записаны (транзакция закрыта): сбой памяти номеров не должен сделать из удачи
  // отказ — окно отпустило бы номер, и попытка с новым номером заплатила бы второй раз.
  if (requestKey) {
    try { rememberRequest(db, requestKey, requestArgs, result); }
    catch (e) { console.error('[payroll_payouts_create] номер запроса не запомнен:', e && e.message); }
  }
  return result;
}

// ---- «Условия» ---------------------------------------------------------------------------

/** Пять полей условий оплаты — и только они; остальное карточки правит администратор. */
export function payrollTermsSet(db, args, user) {
  requireFin(user);
  const a = args || {};
  const emp = employeeOf(db, a.employee_id);
  const f = {};
  if (a.salary_type !== undefined) {
    if (!SALARY_TYPES.includes(a.salary_type)) throw new RpcError('Неизвестный тип зарплаты.', 400);
    f.salary_type = a.salary_type;
  }
  if (a.salary_fixed !== undefined) {
    const n = amountArg(typeof a.salary_fixed === 'string' && a.salary_fixed.trim() === '' ? '0' : a.salary_fixed);
    if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY) throw new RpcError('Оклад — неотрицательное число.', 400);
    f.salary_fixed = n;
  }
  if (a.salary_currency !== undefined) {
    if (!SALARY_CURRENCIES.includes(a.salary_currency)) throw new RpcError('Валюта оклада — сумы или доллары.', 400);
    f.salary_currency = a.salary_currency;
  }
  // Доллары выдают целыми купюрами: оклад в $ — целое. Сверяется то, что станет в
  // карточке: присланное поверх записанного (сумовый 1500.5 и потом только «$» — тоже отказ).
  if (f.salary_fixed !== undefined || f.salary_currency !== undefined) {
    const cur = f.salary_currency !== undefined ? f.salary_currency : emp.salary_currency;
    const fixed = f.salary_fixed !== undefined ? f.salary_fixed : Number(emp.salary_fixed) || 0;
    if (cur === 'USD' && !Number.isInteger(fixed)) throw new RpcError('Оклад в долларах — целым числом.', 400);
  }
  if (a.salary_percent !== undefined) {
    const n = amountArg(typeof a.salary_percent === 'string' && a.salary_percent.trim() === '' ? '0' : a.salary_percent);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new RpcError('Процент — число от 0 до 100.', 400);
    f.salary_percent = n;
  }
  if (a.kpi_links !== undefined) {
    const links = parseKpiLinks(a.kpi_links);
    if (!links) throw new RpcError('Неизвестный KPI.', 400);
    f.kpi_links = JSON.stringify(links);
  }
  const keys = Object.keys(f);
  if (keys.length) {
    db.transaction(() => {
      db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = @${k}`).join(', ')},
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = @id`).run({ ...f, id: emp.id });
      const before = salaryTerms(emp);
      const after = salaryTerms(db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(emp.id));
      if (!sameJson(before, after)) writePayrollLog(db, user, { employee_id: emp.id, action: 'terms', before, after });
    })();
  }
  const t = termsOf(db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(emp.id));
  return { employee: { id: t.id, full_name: t.full_name, salary_type: t.salary_type, salary_fixed: t.salary_fixed,
    salary_currency: t.salary_currency, salary_percent: t.salary_percent, kpi_links: t.kpi_links } };
}

// ---- «История» -----------------------------------------------------------------------------

const LOG_PAGE = 200;

/** Необязательный id фильтра: целое больше нуля или пусто. */
function optId(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw new RpcError('Неверный фильтр истории.', 400);
  return n;
}

/**
 * Журнал зарплаты, новые сверху, по 200: { rows, next_before_id, employees }.
 * employee_id — только о ком; before_id — следующая страница («Ещё»).
 * self — человек менял свою зарплату. line_currency (PAYROLL_F5) — валюта строки
 * этого сотрудника за месяц записи (payroll_lines), null — строки нет: правки
 * строки до 1.3.2 писали премию и удержание без валюты, «История» показывает их
 * в ней (новые записи несут свою — before.currency / after.currency). Это валюта
 * строки сейчас: сменили её потом — старая запись покажет новую.
 */
export function payrollLogList(db, args, user) {
  requireFin(user);
  const a = args || {};
  const emp = optId(a.employee_id);
  const before = optId(a.before_id);
  const got = db.prepare(`
    SELECT l.id, l.at, l.user_id, u.full_name AS user_name, l.employee_id, e.full_name AS employee_name,
           l.month, l.action, l.before_json, l.after_json, pl.currency AS line_currency
      FROM payroll_log l
      LEFT JOIN users u ON u.id = l.user_id
      LEFT JOIN users e ON e.id = l.employee_id
      LEFT JOIN payroll_lines pl ON pl.month = l.month AND pl.employee_id = l.employee_id
     WHERE (@emp IS NULL OR l.employee_id = @emp) AND (@before IS NULL OR l.id < @before)
     ORDER BY l.id DESC
     LIMIT ${LOG_PAGE + 1}
  `).all({ emp, before });
  const page = got.slice(0, LOG_PAGE);
  const parse = (j) => (j == null ? null : JSON.parse(j));
  const employees = db.prepare(`
    SELECT DISTINCT e.id, e.full_name FROM payroll_log l JOIN users e ON e.id = l.employee_id
  `).all().sort(byName);
  return {
    rows: page.map((r) => ({
      id: r.id, at: r.at, user_id: r.user_id, user_name: r.user_name || null,
      employee_id: r.employee_id, employee_name: r.employee_name || null, month: r.month, action: r.action,
      before: parse(r.before_json), after: parse(r.after_json),
      self: r.user_id != null && r.user_id === r.employee_id,
      line_currency: r.line_currency || null,
    })),
    next_before_id: got.length > LOG_PAGE ? page[page.length - 1].id : null,
    employees,
  };
}
