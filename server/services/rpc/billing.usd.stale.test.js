// USD_PAY_V1 — окно оплаты считает по остатку, который видело при открытии. Если
// счёт за это время изменился, кассир отдал бы сдачу, которой сервер не записал.
// Окно присылает expected_balance — сервер сверяет и ничего не пишет при расхождении.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPaymentSplit } from './billing.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };
function seed(total, paid = 0) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const id = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
    VALUES ('INV-1', 10, ?, ?, ?, 'unpaid')`).run(total, total, paid).lastInsertRowid;
  return { db, id };
}
const rows = (db) => ({
  pay: db.prepare('SELECT COUNT(*) c FROM payments').get().c,
  dep: db.prepare('SELECT COUNT(*) c FROM patient_deposits').get().c,
  paid: db.prepare('SELECT paid_amount p FROM invoices').get().p,
});
const usd = (extra = {}) => [{ method: 'usd', usd: 100, rate: 12000, leftover: 'change', ...extra }];

test('счёт изменился: 409, ничего не записано', () => {
  const { db, id } = seed(1500000);   // окно видело 1 100 000, теперь 1 500 000
  assert.throws(
    () => recordPaymentSplit(db, { invoice_id: id, tenders: usd(), expected_balance: 1100000 }, CASHIER),
    (e) => e.status === 409 && /Счёт изменился — откройте окно оплаты заново\./.test(e.message));
  assert.deepEqual(rows(db), { pay: 0, dep: 0, paid: 0 });
  db.close();
});

test('счёт изменился в другую сторону — тоже отказ', () => {
  const { db, id } = seed(1100000);
  assert.throws(
    () => recordPaymentSplit(db, { invoice_id: id, tenders: usd({ leftover: undefined }), expected_balance: 1500000 }, CASHIER),
    (e) => e.status === 409);
  assert.deepEqual(rows(db), { pay: 0, dep: 0, paid: 0 });
  db.close();
});

test('остаток тот же — принимает (и разница меньше 0.01 не мешает)', () => {
  const { db, id } = seed(1100000);
  const r = recordPaymentSplit(db, { invoice_id: id, tenders: usd(), expected_balance: 1100000.004 }, CASHIER);
  assert.equal(r.usd.excess, 100000);
  assert.equal(rows(db).paid, 1100000);
  db.close();
});

test('частично оплаченный счёт: сверяется остаток, а не итог', () => {
  const { db, id } = seed(1500000, 400000);
  assert.doesNotThrow(() => recordPaymentSplit(db, { invoice_id: id, tenders: usd(), expected_balance: 1100000 }, CASHIER));
  db.close();
});

test('без expected_balance — как раньше', () => {
  const { db, id } = seed(1500000);
  const r = recordPaymentSplit(db, { invoice_id: id, tenders: usd() }, CASHIER);
  assert.equal(r.usd.excess, 0);
  db.close();
});

test('expected_balance не число — отказ 400, ничего не записано', () => {
  const { db, id } = seed(1100000);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: id, tenders: usd(), expected_balance: 'x' }, CASHIER), (e) => e.status === 400);
  assert.deepEqual(rows(db), { pay: 0, dep: 0, paid: 0 });
  db.close();
});

test('record_payment с долларами пробрасывает expected_balance', async () => {
  const { recordPayment } = await import('./billing.js');
  const { db, id } = seed(1500000);
  assert.throws(
    () => recordPayment(db, { invoice_id: id, method: 'usd', usd: 100, rate: 12000, leftover: 'change', expected_balance: 1100000 }, CASHIER),
    (e) => e.status === 409);
  db.close();
});
