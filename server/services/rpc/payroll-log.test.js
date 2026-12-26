// PAYROLL_LOG_V1 — журнал зарплаты. Владелец решил: финансист ведёт и свою
// зарплату, как любую другую, но каждое изменение записано с тем, кто его
// сделал. Здесь: каждое действие пишет ровно одну строку с верными «до» и
// «после»; отказ не пишет ничего; своя зарплата — разрешена, записана и помечена.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { userRoutes } from '../../routes/users.js';
import { voidEntries } from '../finance/ledger.js';
import {
  payrollFill, payrollLineSave, payrollConfirm, payrollReopen, payrollPayoutCreate, payrollTermsSet, payrollLogList,
} from './payroll.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FIN = { id: 2, role: 'finance', extra_roles: [] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };

const addMonth = (m, k) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1 + k, 1)).toISOString().slice(0, 7);
};
const lastDay = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};

function seed() {
  const db = openDb(':memory:'); migrate(db);
  const PM = addMonth(today(db).slice(0, 7), -1);
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, is_active, salary_type, salary_fixed,
                          salary_currency, salary_percent, kpi_links) VALUES (?, ?, 'x', ?, ?, 1, ?, ?, 'UZS', 0, ?)`);
  u.run(1, 'boss', 'Админ Тестов', 'admin', '', 0, null);
  u.run(2, 'fin', 'Финансист Тестов', 'finance', 'fixed', 4000000, null);
  u.run(3, 'cash', 'Кассир Тестов', 'cashier', '', 0, null);
  u.run(10, 'e10', 'Окладов Тест', 'nurse', 'fixed', 3000000, null);
  u.run(11, 'e11', 'Плюсов Тест', 'nurse', 'fix_plus_kpi', 1000000, '["services"]');
  db.prepare("INSERT INTO fx_rates (day, currency, buy, sell, source) VALUES (?, 'USD', 12000, NULL, 'ofb')").run(lastDay(PM));
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(PM + '-01');
  return { db, PM };
}
const rows = (db) => db.prepare('SELECT * FROM payroll_log ORDER BY id').all()
  .map((r) => ({ ...r, before_json: JSON.parse(r.before_json), after_json: JSON.parse(r.after_json) }));
const count = (db) => db.prepare('SELECT COUNT(*) n FROM payroll_log').get().n;
const fails = (fn) => { try { fn(); } catch (e) { return e.status; } return null; };
const pick = (r) => ({ user_id: r.user_id, employee_id: r.employee_id, month: r.month, action: r.action, before: r.before_json, after: r.after_json });
const TERMS10 = { salary_type: 'fixed', salary_fixed: 3000000, salary_currency: 'UZS', salary_percent: 0, kpi_links: [] };

test('«Условия»: одна строка — пять полей до и после; без перемен и при отказе — ничего', () => {
  const { db } = seed();
  payrollTermsSet(db, { employee_id: 10, salary_fixed: '3 500 000', salary_type: 'fix_plus_kpi', kpi_links: ['services', 'revenue'] }, FIN);
  assert.deepEqual(rows(db).map(pick), [{ user_id: 2, employee_id: 10, month: null, action: 'terms', before: TERMS10,
    after: { salary_type: 'fix_plus_kpi', salary_fixed: 3500000, salary_currency: 'UZS', salary_percent: 0, kpi_links: ['services', 'revenue'] } }]);
  payrollTermsSet(db, { employee_id: 10, salary_fixed: 3500000 }, FIN);
  assert.equal(count(db), 1, 'то же значение — не изменение');
  assert.equal(fails(() => payrollTermsSet(db, { employee_id: 10, salary_fixed: 1, salary_type: 'nonsense' }, FIN)), 400);
  assert.equal(fails(() => payrollTermsSet(db, { employee_id: 10, salary_fixed: 1 }, CASHIER)), 403);
  assert.equal(count(db), 1, 'отказ — ни строки');
  assert.equal(db.prepare('SELECT salary_fixed FROM users WHERE id = 10').get().salary_fixed, 3500000);
  db.close();
});

test('строка месяца: одна строка — Премия, Удержание, примечание до и после; отказ — ничего', () => {
  const { db, PM } = seed();
  payrollFill(db, { month: PM }, FIN);
  const before = count(db);
  payrollLineSave(db, { month: PM, employee_id: 10, bonus: '150 000', note: 'за ночные' }, FIN);
  // PAYROLL_F5 — и валюта строки с обеих сторон: в ней вписаны Премия и Удержание.
  assert.deepEqual(rows(db).slice(before).map(pick), [{ user_id: 2, employee_id: 10, month: PM, action: 'line',
    before: { bonus: 0, deduction: 0, note: '', currency: 'UZS' }, after: { bonus: 150000, deduction: 0, note: 'за ночные', currency: 'UZS' } }]);
  payrollLineSave(db, { month: PM, employee_id: 10, bonus: 150000 }, FIN);
  assert.equal(count(db), before + 1, 'то же значение — не изменение');
  assert.equal(fails(() => payrollLineSave(db, { month: PM, employee_id: 10, bonus: '1e3' }, FIN)), 400);
  assert.equal(fails(() => payrollLineSave(db, { month: PM, employee_id: 3, bonus: 1 }, FIN)), 400, 'строки нет');
  assert.equal(count(db), before + 1);
  db.close();
});

test('«Заполнить», «Подтвердить», «Открыть снова»: по строке на месяц, у подтверждения — начислено и курс; отказ — ничего', () => {
  const { db, PM } = seed();
  assert.equal(fails(() => payrollConfirm(db, { month: PM }, FIN)), 400, 'не заполнен');
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: 11, deduction: 100000 }, FIN);
  payrollConfirm(db, { month: PM }, FIN);
  assert.equal(fails(() => payrollFill(db, { month: PM }, FIN)), 400, 'подтверждён');
  assert.equal(fails(() => payrollConfirm(db, { month: PM }, FIN)), 400, 'уже подтверждён');
  payrollReopen(db, { month: PM }, ADMIN);
  assert.equal(fails(() => payrollReopen(db, { month: PM }, FIN)), 400, 'не подтверждён');
  db.prepare('UPDATE users SET salary_fixed = 3100000 WHERE id = 10').run();
  assert.equal(fails(() => payrollConfirm(db, { month: PM }, FIN)), 409, 'начисления изменились');
  const owed = { UZS: 3000000 + 1000000 - 100000 + 4000000, USD: 0 };
  assert.deepEqual(rows(db).filter((r) => r.action !== 'line').map(pick), [
    { user_id: 2, employee_id: null, month: PM, action: 'fill', before: null, after: { lines: 3 } },
    { user_id: 2, employee_id: null, month: PM, action: 'confirm', before: null, after: { rate: 12000, owed } },
    { user_id: 1, employee_id: null, month: PM, action: 'reopen', before: { rate: 12000, owed }, after: null },
  ]);
  db.close();
});

test('выплата: одна строка — id операции, тип, сумма, валюта, место; отказ — ничего', () => {
  const { db, PM } = seed();
  const { id } = payrollPayoutCreate(db, { employee_id: 10, month: PM, type: 'advance', account: 'card', currency: 'UZS',
    amount: '500 000', day: lastDay(PM) }, FIN);
  assert.deepEqual(rows(db).map(pick), [{ user_id: 2, employee_id: 10, month: PM, action: 'payout', before: null,
    after: { id, type: 'advance', amount: 500000, currency: 'UZS', account: 'card' } }]);
  assert.equal(fails(() => payrollPayoutCreate(db, { employee_id: 10, month: PM, type: 'advance', account: 'safe', currency: 'UZS', amount: 1, day: lastDay(PM) }, FIN)), 400);
  assert.equal(fails(() => payrollPayoutCreate(db, { employee_id: 10, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: -1, day: lastDay(PM) }, FIN)), 400);
  assert.equal(count(db), 1);
  // и отмена выплаты (ledger.js voidEntries — тот же путь, что fin_entry_void) — строкой «void»
  voidEntries(db, { id }, FIN, 'не та карта');
  assert.deepEqual(pick(rows(db)[1]), { user_id: 2, employee_id: 10, month: PM, action: 'void',
    before: { id, type: 'advance', amount: 500000, currency: 'UZS', account: 'card' }, after: { reason: 'не та карта' } });
  db.close();
});

function callRouter(router, method, url, body, user) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, user, headers: {}, sessionId: 'test' };
    const res = {
      statusCode: 200,
      set() { return this; },
      status(c) { this.statusCode = c; return this; },
      json(o) { resolve({ status: this.statusCode, json: o }); return this; },
    };
    router(req, res, (err) => reject(err || new Error('маршрут не найден: ' + method + ' ' + url)));
  });
}

test('карточка сотрудника (PATCH /api/users/:id): оклад и условия — одна строка «card»; прочее и отказ — ничего', async () => {
  const { db } = seed();
  const router = userRoutes(db);
  let r = await callRouter(router, 'PATCH', '/10', { salary_fixed: 3200000, salary_currency: 'USD', phone: '+998900000001' }, ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(rows(db).map(pick), [{ user_id: 1, employee_id: 10, month: null, action: 'card', before: TERMS10,
    after: { ...TERMS10, salary_fixed: 3200000, salary_currency: 'USD' } }]);
  r = await callRouter(router, 'PATCH', '/10', { phone: '+998900000002' }, ADMIN);
  assert.equal(r.status, 200);
  r = await callRouter(router, 'PATCH', '/10', { salary_fixed: 3200000 }, ADMIN);
  assert.equal(r.status, 200);
  r = await callRouter(router, 'PATCH', '/10', { salary_fixed: 1, salary_currency: 'EUR' }, ADMIN);
  assert.equal(r.status, 400);
  assert.equal(count(db), 1, 'не зарплата, то же значение и отказ — ни строки');
  db.close();
});

test('своя зарплата: финансисту можно — записано и помечено «свою»', () => {
  const { db, PM } = seed();
  payrollTermsSet(db, { employee_id: 2, salary_fixed: 5000000 }, FIN);
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: 2, bonus: 1000000 }, FIN);
  payrollPayoutCreate(db, { employee_id: 2, month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 6000000, day: lastDay(PM) }, FIN);
  payrollTermsSet(db, { employee_id: 10, salary_fixed: 3100000 }, FIN);
  const list = payrollLogList(db, {}, FIN);
  assert.deepEqual(list.rows.map((r) => [r.action, r.employee_id, r.self]),
    [['terms', 10, false], ['payout', 2, true], ['line', 2, true], ['fill', null, false], ['terms', 2, true]], 'новые сверху');
  const mine = list.rows.find((r) => r.action === 'terms' && r.employee_id === 2);
  assert.deepEqual({ who: mine.user_name, about: mine.employee_name, before: mine.before.salary_fixed, after: mine.after.salary_fixed },
    { who: 'Финансист Тестов', about: 'Финансист Тестов', before: 4000000, after: 5000000 });
  assert.match(mine.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  db.close();
});

// PAYROLL_F5 — line_currency — запасная валюта для правок строки, записанных до 1.3.2
// (в них валюты нет; новые несут свою): список читает её из строки того месяца
// (payroll_lines), а не из карточки — запись журнала не меняется. Строки нет — null.
test('payroll_log_list: line_currency — валюта строки месяца записи; строки нет — null', () => {
  const { db, PM } = seed();
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: 10, deduction: 50 }, FIN);
  payrollTermsSet(db, { employee_id: 10, salary_fixed: 3500000 }, FIN);
  const stored = db.prepare('SELECT before_json, after_json FROM payroll_log ORDER BY id').all();
  const of = (action) => payrollLogList(db, {}, FIN).rows.find((r) => r.action === action);
  assert.equal(of('line').line_currency, 'UZS');
  // Карточка в сумах, строка месяца — в $: валюта — строки.
  db.prepare("UPDATE payroll_lines SET currency = 'USD' WHERE month = ? AND employee_id = 10").run(PM);
  assert.equal(db.prepare('SELECT salary_currency FROM users WHERE id = 10').get().salary_currency, 'UZS');
  assert.equal(of('line').line_currency, 'USD');
  assert.equal(of('terms').line_currency, null, 'у условий месяца нет');
  assert.equal(of('fill').line_currency, null, 'не о сотруднике');
  // Месяц без строки этого сотрудника — null, не валюта карточки.
  db.prepare(`INSERT INTO payroll_log (user_id, employee_id, month, action, before_json, after_json)
              VALUES (2, 10, ?, 'line', '{"bonus":0}', '{"bonus":7}')`).run(addMonth(PM, -1));
  assert.equal(payrollLogList(db, {}, FIN).rows[0].line_currency, null);
  assert.deepEqual(db.prepare('SELECT before_json, after_json FROM payroll_log ORDER BY id').all().slice(0, stored.length), stored,
    'журнал не тронут');
  db.close();
});

// PAYROLL_F5 — валюта, в которой правили строку, записана в самой записи: сменили
// оклад на сумы, финансист обнулил премию в $ и заполнил снова — строка теперь в
// сумах (line_currency), а запись обнуления так и говорит: было $100.
test('правка строки пишет валюту строки до и после; смена валюты потом запись не меняет; без перемен — ничего', () => {
  const { db, PM } = seed();
  payrollTermsSet(db, { employee_id: 10, salary_currency: 'USD', salary_fixed: 300 }, FIN);
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: 10, bonus: 100 }, FIN);
  payrollTermsSet(db, { employee_id: 10, salary_currency: 'UZS', salary_fixed: 3000000 }, FIN);
  assert.equal(fails(() => payrollFill(db, { month: PM }, FIN)), 400, 'премия в старой валюте — сначала обнулить');
  payrollLineSave(db, { month: PM, employee_id: 10, bonus: 0 }, FIN);
  const n = count(db);
  payrollLineSave(db, { month: PM, employee_id: 10, bonus: '0', deduction: 0 }, FIN);
  assert.equal(count(db), n, 'то же значение — не изменение, валюта сама по себе строки не пишет');
  payrollFill(db, { month: PM }, FIN);
  assert.equal(db.prepare('SELECT currency FROM payroll_lines WHERE month = ? AND employee_id = 10').get(PM).currency, 'UZS');
  const lines = rows(db).filter((r) => r.action === 'line').map(pick);
  assert.deepEqual(lines.map((r) => [r.before, r.after]), [
    [{ bonus: 0, deduction: 0, note: '', currency: 'USD' }, { bonus: 100, deduction: 0, note: '', currency: 'USD' }],
    [{ bonus: 100, deduction: 0, note: '', currency: 'USD' }, { bonus: 0, deduction: 0, note: '', currency: 'USD' }],
  ]);
  const zeroed = payrollLogList(db, {}, FIN).rows.find((r) => r.action === 'line');
  assert.deepEqual([zeroed.before.currency, zeroed.after.currency, zeroed.line_currency], ['USD', 'USD', 'UZS']);
  db.close();
});

test('payroll_log_list: только финансы; фильтр по сотруднику; по 200, «Ещё» — before_id', () => {
  const { db } = seed();
  assert.equal(fails(() => payrollLogList(db, {}, CASHIER)), 403);
  assert.equal(fails(() => payrollLogList(db, {}, null)), 401);
  const ins = db.prepare("INSERT INTO payroll_log (user_id, employee_id, action, before_json, after_json) VALUES (2, ?, 'terms', '{}', '{}')");
  for (let i = 0; i < 250; i++) ins.run(i % 2 ? 10 : 11);
  let page = payrollLogList(db, {}, FIN);
  assert.equal(page.rows.length, 200);
  assert.ok(page.rows.every((r, i) => !i || r.id < page.rows[i - 1].id), 'новые сверху');
  assert.equal(page.next_before_id, page.rows[199].id);
  const rest = payrollLogList(db, { before_id: page.next_before_id }, FIN);
  assert.equal(rest.rows.length, 50);
  assert.equal(rest.next_before_id, null, 'дальше нет');
  page = payrollLogList(db, { employee_id: 10 }, FIN);
  assert.equal(page.rows.length, 125);
  assert.ok(page.rows.every((r) => r.employee_id === 10));
  assert.deepEqual(page.employees, [{ id: 11, full_name: 'Плюсов Тест' }, { id: 10, full_name: 'Окладов Тест' }].sort((a, b) => a.full_name.localeCompare(b.full_name, 'ru')),
    'кого выбрать в фильтре — все, о ком есть записи');
  for (const bad of [{ employee_id: 'x' }, { before_id: -1 }, { employee_id: 1.5 }]) {
    assert.equal(fails(() => payrollLogList(db, bad, FIN)), 400, JSON.stringify(bad));
  }
  db.close();
});
