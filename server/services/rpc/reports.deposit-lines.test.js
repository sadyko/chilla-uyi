// REPORT_DEPOSIT_LINES_V1 — счёт депозита (DEP-…) не строка выручки в построчных отчётах.
//
// Депозит — выручка в день приёма денег (DEPOSIT_REVENUE_V1): так его считают дашборд,
// «Отчёт кассира» и все отчёты по платежам, а оплату «Кошельком» потом не считают.
// Построчные отчёты («Отчёт владельца», «Общая выручка», «Рефералы», расшифровка
// реферала) считают услуги — строки счетов. Строка «Депозит (предоплата) DEP-…» —
// не услуга: посчитанная там, она удваивала деньги, потраченные потом с кошелька
// (строка DEP + строка услуги), давала рефералу вознаграждение за предоплату и
// оставалась выручкой после полного возврата депозита (счёт 'refunded').
//
// Всё — настоящими путями: депозит из окна кассы, счёт визита, оплата «Кошельком»,
// возврат депозита. Имена выдуманы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { cashDeposit, refundDeposit } from './deposits.js';
import { createInvoiceForVisit, recordPayment } from './billing.js';
import { dashboardSummary } from './dashboard.js';
import { cashierReport } from './cashier-report.js';
import { runReport, ownerReport, referralDetailReport } from './reports.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const ADMIN = { id: 2, role: 'admin', extra_roles: [], full_name: 'Админ Тестов' };
const SOURCE = 'Доктор Направляющий';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'k', 'x', 'Кассир Тестов', 'cashier');
  ins.run(2, 'a', 'x', 'Админ Тестов', 'admin');
  const src = db.prepare("INSERT INTO referral_sources (name, category) VALUES (?, 'Партнёры')").run(SOURCE).lastInsertRowid;
  db.prepare('INSERT INTO referral_rewards (name, percent) VALUES (?, 10)').run(SOURCE);
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id, referral_source_id) VALUES (10, 'Тестова Анна', 'MRN-10', 1, ?)").run(src);
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id) VALUES (11, 'Пробов Пётр', 'MRN-11', 1)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (100, 'Консультация', 100000, 0)").run();
  return db;
}

// Счёт визита за одну консультацию — путь регистратуры/кассы.
function serviceInvoice(db, patientId) {
  const visitId = db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date, status) VALUES (?, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'arrived')")
    .run(patientId).lastInsertRowid;
  const vsId = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (?, 100, 1, 100000, 100000, 'added')")
    .run(visitId).lastInsertRowid;
  return createInvoiceForVisit(db, { visit_id: visitId, visit_service_ids: [vsId] }, CASHIER).invoice.id;
}

const range = (db) => ({ from: today(db), to: today(db) });
const col = (r, name) => { const i = r.columns.indexOf(name); assert.ok(i >= 0, 'нет колонки ' + name); return i; };
const sum = (r, name) => r.rows.reduce((n, row) => n + Number(row[col(r, name)] || 0), 0);

test('депозит 100 000, потом консультация 100 000 «Кошельком»: построчные отчёты — 100 000, как дашборд и кассир', () => {
  const db = seed();
  const dep = cashDeposit(db, { patient_id: 10, amount: 100000, currency: 'UZS' }, CASHIER).deposit;
  const inv = serviceInvoice(db, 10);
  recordPayment(db, { invoice_id: inv, amount: 100000, method: 'wallet' }, CASHIER);
  const args = range(db);

  // Экраны по платежам: деньги пришли один раз — депозитом.
  assert.equal(dashboardSummary(db, { period: 'today' }, ADMIN).current.revenue, 100000);
  assert.equal(cashierReport(db, args, ADMIN).kpi.income, 100000);

  // «Отчёт владельца»: одна услуга на 100 000, депозита в разбивке нет.
  const own = ownerReport(db, args, ADMIN);
  assert.equal(own.kpis.revenue, 100000, 'выручка не удвоена строкой DEP');
  assert.equal(own.kpis.count, 1, 'одна строка — консультация');
  assert.deepEqual(own.byGroup, [{ name: 'Консультация', value: 100000 }]);
  assert.equal(own.byPayer.reduce((n, p) => n + p.value, 0), 100000);
  assert.equal(own.byDepartment.reduce((n, p) => n + p.value, 0), 100000);
  assert.equal(own.monthly.reduce((n, m) => n + m.value, 0), 100000);

  // «Общая выручка»: одна строка — консультация, строки DEP нет.
  const tr = runReport(db, { kind: 'total_revenue', ...args }, ADMIN);
  assert.deepEqual(tr.rows.map((r) => r[col(tr, '№ счёта')]), [db.prepare('SELECT invoice_number n FROM invoices WHERE id = ?').get(inv).n]);
  assert.ok(!tr.rows.some((r) => r[col(tr, '№ счёта')] === dep.deposit_number), 'счёт депозита — не строка выручки');
  assert.equal(sum(tr, 'После скидки'), 100000);
  assert.equal(sum(tr, 'Выплата реферала'), 10000);
  db.close();
});

test('реферал получает вознаграждение за услугу, а не за предоплату', () => {
  const db = seed();
  cashDeposit(db, { patient_id: 10, amount: 100000, currency: 'UZS' }, CASHIER);
  const inv = serviceInvoice(db, 10);
  recordPayment(db, { invoice_id: inv, amount: 100000, method: 'wallet' }, CASHIER);
  const args = range(db);

  const refs = runReport(db, { kind: 'referrals', ...args }, ADMIN);
  assert.equal(refs.rows.length, 1);
  const [source, , , count, amount, pct, reward] = refs.rows[0];
  assert.deepEqual([source, count, amount, pct, reward], [SOURCE, 1, 100000, 10, 10000]);

  // Расшифровка сходится со строкой сводки.
  const det = referralDetailReport(db, { source: SOURCE, ...args });
  assert.equal(det.services_count, 1);
  assert.equal(det.total, 10000);
  assert.deepEqual(det.rows.map((r) => r[4]), ['Консультация']);
  db.close();
});

test('депозит без трат: в построчных отчётах услуг нет — строки DEP там тоже нет', () => {
  const db = seed();
  cashDeposit(db, { patient_id: 10, amount: 70000, currency: 'UZS' }, CASHIER);
  const args = range(db);
  assert.equal(dashboardSummary(db, { period: 'today' }, ADMIN).current.revenue, 70000, 'выручка дня приёма — по платежам');
  const own = ownerReport(db, args, ADMIN);
  assert.deepEqual([own.kpis.revenue, own.kpis.count, own.byGroup.length], [0, 0, 0]);
  assert.equal(runReport(db, { kind: 'total_revenue', ...args }, ADMIN).rows.length, 0);
  assert.equal(runReport(db, { kind: 'referrals', ...args }, ADMIN).rows.length, 0);
  db.close();
});

test('депозит, возвращённый полностью: ни в «Отчёте владельца», ни в «Общей выручке»', () => {
  const db = seed();
  const dep = cashDeposit(db, { patient_id: 11, amount: 50000, currency: 'UZS' }, CASHIER).deposit;
  refundDeposit(db, { deposit_id: dep.id }, CASHIER);
  assert.equal(db.prepare('SELECT status FROM invoices WHERE id = ?').get(dep.invoice_id).status, 'refunded');
  const args = range(db);

  assert.equal(dashboardSummary(db, { period: 'today' }, ADMIN).current.revenue, 0);
  assert.equal(cashierReport(db, args, ADMIN).kpi.income, 0);
  const own = ownerReport(db, args, ADMIN);
  assert.deepEqual([own.kpis.revenue, own.kpis.count], [0, 0], 'возвращённые деньги — не выручка');
  assert.equal(runReport(db, { kind: 'total_revenue', ...args }, ADMIN).rows.length, 0);
  db.close();
});

// Запасной признак счёта депозита — его номер (как DEPOSIT_INVOICE в finance-shifts.js):
// счёт DEP-…, у депозита которого связь invoice_id не записана.
test('счёт с номером депозита без связи invoice_id тоже не строка выручки', () => {
  const db = seed();
  const dep = cashDeposit(db, { patient_id: 11, amount: 40000, currency: 'UZS' }, CASHIER).deposit;
  db.prepare('UPDATE patient_deposits SET invoice_id = NULL WHERE id = ?').run(dep.id);
  const args = range(db);
  assert.equal(ownerReport(db, args, ADMIN).kpis.revenue, 0);
  assert.equal(runReport(db, { kind: 'total_revenue', ...args }, ADMIN).rows.length, 0);
  db.close();
});
