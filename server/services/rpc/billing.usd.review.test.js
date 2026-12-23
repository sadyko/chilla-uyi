// USD_PAY_V1 — проверки после ревью: форма ответа, мелкий остаток, одна
// транзакция, ящик на пути депозита, возвраты, два отказа, возврат депозита.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment, recordPaymentSplit, refundPayment } from './billing.js';
import { depositBalance, refundDeposit } from './deposits.js';
import { cashShiftSummary } from './cashier.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  let n = 0;
  const mk = (total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + (++n), total, total).lastInsertRowid;
  return { db, mk };
}
const pays = (db, inv) => db.prepare('SELECT id, amount, method, usd_amount, fx_rate, change_uzs FROM payments WHERE invoice_id = ? ORDER BY id').all(inv);
const counts = (db) => ({
  pay: db.prepare('SELECT COUNT(*) c FROM payments').get().c,
  dep: db.prepare('SELECT COUNT(*) c FROM patient_deposits').get().c,
  inv: db.prepare('SELECT COUNT(*) c FROM invoices').get().c,
  shifts: db.prepare('SELECT COUNT(*) c FROM cash_shifts').get().c,
  depctr: JSON.stringify(db.prepare('SELECT * FROM deposit_counters').all()),
});

test('M1: сдача сумами — ответ не делит доллары; депозит — делит', () => {
  const { db, mk } = seed();
  const r = recordPaymentSplit(db, { invoice_id: mk(1500000), tenders: [
    { method: 'cash', amount: 200000 }, { method: 'card', amount: 100000 },
    { method: 'usd', usd: 101, rate: 12065.55, leftover: 'change' }] }, CASHIER);
  assert.equal(r.usd.leftover, 'change');
  assert.equal(r.usd.usdToBill, 101);
  assert.equal(r.usd.usdToDeposit, 0);
  const { db: db2, mk: mk2 } = seed();
  const r2 = recordPayment(db2, { invoice_id: mk2(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  assert.equal(r2.usd.leftover, 'deposit');
  assert.equal(r2.usd.usdToBill, 91.67);
  assert.equal(r2.usd.usdToDeposit, 8.33);
});

test('M2: остаток меньше 1 сума — выбор не нужен, депозит не создаётся', () => {
  const { db, mk } = seed();
  const inv = mk(1199999.6);
  const r = recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000 }, CASHIER);
  assert.equal(r.invoice.status, 'paid');
  assert.equal(pays(db, inv)[0].usd_amount, 100);
  assert.equal(pays(db, inv)[0].change_uzs, 0.4);
  assert.equal(r.usd.leftover, 'change');
  assert.equal(r.usd.usdToDeposit, 0);
  const { db: db2, mk: mk2 } = seed();
  const inv2 = mk2(1199999.6);
  recordPayment(db2, { invoice_id: inv2, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  assert.equal(db2.prepare('SELECT COUNT(*) c FROM patient_deposits').get().c, 0, 'депозита нет');
  assert.equal(db2.prepare('SELECT COUNT(*) c FROM invoices').get().c, 1, 'счёта DEP нет');
  assert.deepEqual(pays(db2, inv2).map((p) => [p.usd_amount, p.change_uzs]), [[100, 0.4]]);
});

test('одна транзакция: сбой записи депозита откатывает и оплату счёта', () => {
  const { db, mk } = seed();
  const inv = mk(1100000);
  const before = counts(db);
  db.exec("CREATE TRIGGER boom BEFORE INSERT ON invoice_items BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER), /boom/);
  assert.deepEqual(counts(db), before);
  assert.equal(db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv).paid_amount, 0);
});

test('ящик на пути депозита: сумы без изменений, доллары один раз, итог смены = сумы долларов', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_drawer, 0);
  assert.equal(s.expected_usd, 100);
  assert.equal(s.totals.usd, 1200000);
  assert.equal(s.totals.total, 1200000);
});

test('возврат платежа со сдачей: предел — зачтённое; частями; сумовый ящик падает, $ нет', () => {
  const { db, mk } = seed();
  const inv = mk(1100000);
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const pid = pays(db, inv)[0].id;
  assert.throws(() => refundPayment(db, { payment_id: pid, amount: 1200000 }, CASHIER), /Максимум/);
  refundPayment(db, { payment_id: pid, amount: 300000 }, CASHIER);
  refundPayment(db, { payment_id: pid }, CASHIER);
  assert.throws(() => refundPayment(db, { payment_id: pid }, CASHIER), /всё возвращено/);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_drawer, -1200000);   // −100 000 сдачи −1 100 000 возвратов
  assert.equal(s.expected_usd, 100);
  assert.equal(db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv).paid_amount, 0);
});

test('два отказа: счёт закрыт другими способами; сумовые части больше остатка', () => {
  const { db, mk } = seed();
  const inv = mk(1100000);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'cash', amount: 1100000 }, { method: 'usd', usd: 10, rate: 12000, leftover: 'change' }] }, CASHIER),
  /Счёт уже закрыт другими способами/);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'cash', amount: 1100001 }, { method: 'usd', usd: 10, rate: 12000, leftover: 'change' }] }, CASHIER),
  /exceeds balance due/);
  assert.equal(pays(db, inv).length, 0);
});

test('возврат долларового депозита: сумма, ящик, второй возврат отказан', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const dep = db.prepare('SELECT id FROM patient_deposits').get();
  refundDeposit(db, { deposit_id: dep.id }, CASHIER);
  const ref = db.prepare('SELECT amount, method, usd_amount FROM payments WHERE amount < 0').get();
  assert.deepEqual(ref, { amount: -100000, method: 'cash', usd_amount: null });
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 0);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_drawer, -100000);
  assert.equal(s.expected_usd, 100);
  assert.throws(() => refundDeposit(db, { deposit_id: dep.id }, CASHIER), /уже возвращён/);
});
