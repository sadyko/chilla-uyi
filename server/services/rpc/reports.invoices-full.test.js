// «Отчёты → Счета» (invoices_full): долг и итоги по живым счетам, плательщик — счёта.
//
// INVOICES_FULL_VOID_V1 — отменённый ('void') и возвращённый ('refunded') счёт остаётся
// строкой со своим статусом, но в суммы не входит (VOID_STATUSES, shared/invoice-status.js):
// «Остаток / долг» у него не max(total − paid, 0), а денежные клетки пусты, и строка
// «Итого» на экране отчётов (reportTotals) их не складывает. Дашборд при этом долга не
// показывает — и «Счета» с ним теперь сходятся.
//
// INVOICES_FULL_PAYER_V1 — «Кто платит» — плательщик СЧЁТА (invoices.payer_id), а не
// карточки пациента: по счёту же режет фильтр покрытия этого отчёта, по нему считают
// «Отчёт владельца» и «Тип покрытия» / «Плательщик» в «Общей выручке».
//
// Настоящими путями: счёт визита, «Отменить счёт», депозит из окна кассы и его возврат,
// оплата наличными. Имена выдуманы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { cashDeposit, refundDeposit } from './deposits.js';
import { createInvoiceForVisit, recordPayment } from './billing.js';
import { voidInvoice } from './cashier.js';
import { dashboardSummary } from './dashboard.js';
import { runReport } from './reports.js';
import { reportTotals } from '../../../public/js/admin/views/report-totals.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const ADMIN = { id: 2, role: 'admin', extra_roles: [], full_name: 'Админ Тестов' };
const COMPANY = 'ООО Пример Завод';
const MONEY = ['Сумма без скидки', 'Скидка', 'Итого', 'Оплачено', 'Остаток / долг'];

function seed() {
  const db = openDb(':memory:'); migrate(db);
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'k', 'x', 'Кассир Тестов', 'cashier');
  ins.run(2, 'a', 'x', 'Админ Тестов', 'admin');
  const payer = db.prepare("INSERT INTO payers (name, kind) VALUES (?, 'corporate')").run(COMPANY).lastInsertRowid;
  // Карточка пациента 10 приписана к заводу; пациент 11 — без плательщика.
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id, payer_id) VALUES (10, 'Тестова Анна', 'MRN-10', 1, ?)").run(payer);
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id) VALUES (11, 'Пробов Пётр', 'MRN-11', 1)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (100, 'Консультация', 100000, 0)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (101, 'Рентген', 250000, 0)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (102, 'Анализ крови', 30000, 0)").run();
  return { db, payer };
}

function serviceInvoice(db, patientId, serviceId, payerId = null) {
  const price = db.prepare('SELECT price FROM services WHERE id = ?').get(serviceId).price;
  const visitId = db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date, status) VALUES (?, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'arrived')")
    .run(patientId).lastInsertRowid;
  const vsId = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (?, ?, 1, ?, ?, 'added')")
    .run(visitId, serviceId, price, price).lastInsertRowid;
  return createInvoiceForVisit(db, { visit_id: visitId, visit_service_ids: [vsId], payer_id: payerId }, CASHIER).invoice;
}

const invoicesFull = (db, extra = {}) => runReport(db, { kind: 'invoices_full', from: today(db), to: today(db), ...extra }, ADMIN);
const cell = (r, row, name) => { const i = r.columns.indexOf(name); assert.ok(i >= 0, 'нет колонки ' + name); return row[i]; };
const rowOf = (r, number) => {
  const row = r.rows.find((x) => cell(r, x, '№ счёта') === number);
  assert.ok(row, 'нет строки ' + number);
  return row;
};

// Строка «Итого» ровно как на экране отчётов (reports-hub.js): колонка числовая, если
// первое непустое значение — число; складываются только числа.
function hubTotals(r) {
  const isNum = r.columns.map((_, ci) => {
    const probe = r.rows.find((x) => x[ci] != null && x[ci] !== '');
    return typeof (probe && probe[ci]) === 'number';
  });
  const t = reportTotals(r.columns.map((c) => ({ label: c })), r.rows, (x, _c, ci) => x[ci], (_c, ci) => isNum[ci]);
  return Object.fromEntries(r.columns.map((c, i) => [c, t[i]]));
}

test('«Счета»: отменённый счёт и возвращённый депозит — без долга и вне «Итого»', () => {
  const { db } = seed();
  const cancelled = serviceInvoice(db, 11, 101);                       // 250 000 → «Отменить счёт»
  voidInvoice(db, { invoice_id: cancelled.id }, CASHIER);
  const dep = cashDeposit(db, { patient_id: 11, amount: 100000, currency: 'UZS' }, CASHIER).deposit;
  refundDeposit(db, { deposit_id: dep.id }, CASHIER);                  // DEP → 'refunded'
  const owed = serviceInvoice(db, 11, 102);                            // 30 000, не оплачен
  const paid = serviceInvoice(db, 11, 100);                            // 100 000, оплачен наличными
  recordPayment(db, { invoice_id: paid.id, amount: 100000, method: 'cash' }, CASHIER);

  assert.equal(dashboardSummary(db, { period: 'today' }, ADMIN).outstanding_amount, 30000, 'дашборд: долг — только живой счёт');

  const r = invoicesFull(db);
  assert.equal(r.rows.length, 4, 'отменённые строки остаются в списке');

  const t = hubTotals(r);
  assert.deepEqual(MONEY.map((m) => [m, t[m]]), [
    ['Сумма без скидки', 130000],   // выставлено — живые счета: 30 000 + 100 000
    ['Скидка', 0],
    ['Итого', 130000],
    ['Оплачено', 100000],
    ['Остаток / долг', 30000],      // = долг дашборда
  ]);

  const v = rowOf(r, cancelled.invoice_number);
  assert.equal(cell(r, v, 'Статус'), 'Отменён');
  for (const m of MONEY) assert.notEqual(typeof cell(r, v, m), 'number', 'отменённый счёт, «' + m + '» — не в суммах');

  const d = rowOf(r, dep.deposit_number);
  assert.equal(cell(r, d, 'Статус'), 'Возврат');
  for (const m of MONEY) assert.notEqual(typeof cell(r, d, m), 'number', 'возвращённый депозит, «' + m + '» — не в суммах');

  assert.equal(cell(r, rowOf(r, owed.invoice_number), 'Остаток / долг'), 30000);
  assert.equal(cell(r, rowOf(r, paid.invoice_number), 'Остаток / долг'), 0);
  db.close();
});

test('«Счета»: только отменённые счета — долга и «Итого» нет вовсе', () => {
  const { db } = seed();
  const cancelled = serviceInvoice(db, 11, 101);
  voidInvoice(db, { invoice_id: cancelled.id }, CASHIER);
  const r = invoicesFull(db);
  assert.equal(r.rows.length, 1);
  const t = hubTotals(r);
  for (const m of MONEY) assert.ok(t[m] == null || t[m] === 0, '«' + m + '»: итога нет, было ' + t[m]);
  db.close();
});

test('«Кто платит» — плательщик счёта: карточка у завода, счёт оплачивает сам пациент', () => {
  const { db } = seed();
  const self = serviceInvoice(db, 10, 100);                    // счёт без плательщика
  assert.equal(db.prepare('SELECT payer_id FROM invoices WHERE id = ?').get(self.id).payer_id, null);

  const all = invoicesFull(db);
  assert.equal(cell(all, rowOf(all, self.invoice_number), 'Кто платит'), 'Пациент');

  const selfOnly = invoicesFull(db, { payer_kinds: ['self'] });
  assert.deepEqual(selfOnly.rows.map((x) => [cell(selfOnly, x, '№ счёта'), cell(selfOnly, x, 'Кто платит')]),
    [[self.invoice_number, 'Пациент']]);
  assert.equal(invoicesFull(db, { payer_kinds: ['corporate'] }).rows.length, 0);

  // «Общая выручка» говорит о том же счёте то же самое.
  const tr = runReport(db, { kind: 'total_revenue', from: today(db), to: today(db) }, ADMIN);
  const line = tr.rows.find((x) => cell(tr, x, '№ счёта') === self.invoice_number);
  assert.equal(cell(tr, line, 'Тип покрытия'), 'Сам пациент');
  assert.equal(cell(tr, line, 'Плательщик'), '');
  db.close();
});

test('«Кто платит» — плательщик счёта: счёт выставлен заводу', () => {
  const { db, payer } = seed();
  const corp = serviceInvoice(db, 11, 100, payer);             // карточка без плательщика, счёт — заводу
  const all = invoicesFull(db);
  assert.equal(cell(all, rowOf(all, corp.invoice_number), 'Кто платит'), COMPANY);

  const corpOnly = invoicesFull(db, { payer_kinds: ['corporate'] });
  assert.deepEqual(corpOnly.rows.map((x) => cell(corpOnly, x, 'Кто платит')), [COMPANY]);
  assert.equal(invoicesFull(db, { payer_kinds: ['self'] }).rows.length, 0);

  const tr = runReport(db, { kind: 'total_revenue', from: today(db), to: today(db) }, ADMIN);
  const line = tr.rows.find((x) => cell(tr, x, '№ счёта') === corp.invoice_number);
  assert.equal(cell(tr, line, 'Тип покрытия'), 'Корпоративный');
  assert.equal(cell(tr, line, 'Плательщик'), COMPANY);
  db.close();
});
