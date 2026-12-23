// USD_PAY_V1 — оплата долларами: сервер сам считает сумы, сдачу и депозит.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment, recordPaymentSplit, refundPayment } from './billing.js';
import { depositBalance, refundDeposit } from './deposits.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };

function seed(total = 1100000) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
                          VALUES ('INV-26-00001', 10, ?, ?, 0, 'unpaid')`).run(total, total).lastInsertRowid;
  return { db, inv };
}
const pays = (db, inv) => db.prepare('SELECT amount, method, usd_amount, fx_rate, change_uzs FROM payments WHERE invoice_id = ? ORDER BY id').all(inv);

test('доллары со сдачей сумами: в счёт — остаток, сдача записана', () => {
  const { db, inv } = seed();
  const r = recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  assert.equal(r.invoice.status, 'paid');
  assert.equal(r.invoice.paid_amount, 1100000);
  assert.deepEqual(pays(db, inv), [{ amount: 1100000, method: 'usd', usd_amount: 100, fx_rate: 12000, change_uzs: 100000 }]);
});

test('доллары меньше счёта: частичная оплата, без сдачи', () => {
  const { db, inv } = seed(1500000);
  const r = recordPaymentSplit(db, { invoice_id: inv, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] }, CASHIER);
  assert.equal(r.invoice.paid_amount, 1200000);
  assert.equal(pays(db, inv)[0].change_uzs, 0);
});

test('доллары + карта: лишнее только из долларов', () => {
  const { db, inv } = seed(1500000);
  recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'card', amount: 500000 }, { method: 'usd', usd: 100, rate: 12000, leftover: 'change' }] }, CASHIER);
  const p = pays(db, inv);
  assert.equal(p[0].amount, 500000);
  assert.deepEqual(p[1], { amount: 1000000, method: 'usd', usd_amount: 100, fx_rate: 12000, change_uzs: 200000 });
});

test('лишнее на депозит: два платежа, доллары делятся ровно, баланс пополнен', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const bill = pays(db, inv);
  assert.deepEqual(bill, [{ amount: 1100000, method: 'usd', usd_amount: 91.67, fx_rate: 12000, change_uzs: 0 }]);
  const dep = db.prepare("SELECT * FROM patient_deposits WHERE patient_id = 10").get();
  assert.equal(dep.status, 'received'); assert.equal(dep.method, 'usd'); assert.equal(dep.amount, 100000);
  assert.match(dep.notes, /INV-26-00001/);
  const depPay = db.prepare('SELECT amount, method, usd_amount FROM payments WHERE invoice_id = ?').get(dep.invoice_id);
  assert.deepEqual(depPay, { amount: 100000, method: 'usd', usd_amount: 8.33 });
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 100000);
});

test('отказы: нет выбора при лишнем, плохие доллары и курс, две строки долларов', () => {
  const { db, inv } = seed();
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000 }, CASHIER), /Сдача сумами/);
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 10.5, rate: 12000 }, CASHIER), /доллар/);
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 10, rate: 50 }, CASHIER), /курс/);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'usd', usd: 10, rate: 12000 }, { method: 'usd', usd: 10, rate: 12000 }] }, CASHIER), /одной строки/);
  assert.equal(pays(db, inv).length, 0, 'ничего не записано');
});

test('сумма платежей = paid_amount при любом раскладе', () => {
  const { db, inv } = seed(1234567);
  recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'cash', amount: 34567 }, { method: 'usd', usd: 100, rate: 12065.5, leftover: 'change' }] }, CASHIER);
  const sum = db.prepare('SELECT SUM(amount) s FROM payments WHERE invoice_id = ?').get(inv).s;
  assert.equal(sum, db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv).paid_amount);
});

test('возврат долларового платежа — сумами из кассы', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const pid = db.prepare('SELECT id FROM payments WHERE invoice_id = ?').get(inv).id;
  refundPayment(db, { payment_id: pid, amount: 100000 }, CASHIER);
  const ref = db.prepare('SELECT amount, method, usd_amount FROM payments WHERE amount < 0').get();
  assert.deepEqual(ref, { amount: -100000, method: 'cash', usd_amount: null });
});

test('возврат депозита, принятого в долларах, — сумами', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const dep = db.prepare('SELECT id FROM patient_deposits').get();
  refundDeposit(db, { deposit_id: dep.id }, CASHIER);
  assert.equal(db.prepare('SELECT method FROM payments WHERE amount < 0').get().method, 'cash');
});

// Лишнее в несколько сум на депозит дало бы счёт DEP на 50 сум с платежом $0.
// Как и «меньше 1 сума»: такой остаток — сдача, депозит не заводится.
test('депозит на 50 сум при курсе 12 000 — это сдача: счёта DEP нет', () => {
  const { db, inv } = seed(1199950);
  const depBefore = db.prepare('SELECT COUNT(*) n FROM invoices').get().n;
  const r = recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  assert.equal(r.invoice.status, 'paid');
  assert.deepEqual(pays(db, inv), [{ amount: 1199950, method: 'usd', usd_amount: 100, fx_rate: 12000, change_uzs: 50 }]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n, depBefore, 'счёт DEP не создан');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_deposits').get().n, 0);
  assert.equal(r.usd.leftover, 'change');
  assert.equal(r.usd.usdToDeposit, 0);
  db.close();
});
