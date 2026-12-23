// Возврат платежа по счёту депозита (refundPayment) не может превысить то, что
// ещё лежит на балансе пациента: потраченное кошельком уже не вернуть наличными.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment, refundPayment } from './billing.js';
import { depositBalance, acceptDeposit, createDeposit } from './deposits.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };
const ADMIN = { id: 2, role: 'admin', full_name: 'Админ' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (2,'a','x','Админ','admin')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  let n = 0;
  const mk = (total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + (++n), total, total).lastInsertRowid;
  return { db, mk };
}
const depPayId = (db) => {
  const dep = db.prepare('SELECT * FROM patient_deposits WHERE status IN (\'received\',\'refunded\')').get();
  return db.prepare('SELECT id FROM payments WHERE invoice_id = ? AND amount > 0').get(dep.invoice_id).id;
};
const bal = (db) => depositBalance(db, { patient_id: 10 }, CASHIER).balance;

test('сум-депозит, часть потрачена кошельком: вернуть можно только остаток', () => {
  const { db, mk } = seed();
  const d = createDeposit(db, { patient_id: 10, amount: 500000 }, ADMIN).deposit;
  acceptDeposit(db, { deposit_id: d.id, method: 'cash' }, CASHIER);
  recordPayment(db, { invoice_id: mk(300000), amount: 300000, method: 'wallet' }, CASHIER);
  assert.equal(bal(db), 200000);
  const pid = depPayId(db);
  assert.throws(() => refundPayment(db, { payment_id: pid, amount: 500000 }, CASHIER), /Депозит уже потрачен.*200000/);
  assert.throws(() => refundPayment(db, { payment_id: pid }, CASHIER), /Депозит уже потрачен/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payments WHERE amount < 0').get().c, 0, 'отказ ничего не записал');
  refundPayment(db, { payment_id: pid, amount: 200000 }, CASHIER);
  assert.equal(bal(db), 0);
  assert.throws(() => refundPayment(db, { payment_id: pid, amount: 1 }, CASHIER), /Депозит уже потрачен/);
});

test('долларовый депозит (остаток оплаты), часть потрачена: тот же предел', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  recordPayment(db, { invoice_id: mk(60000), amount: 60000, method: 'wallet' }, CASHIER);
  assert.equal(bal(db), 40000);
  const pid = depPayId(db);
  assert.throws(() => refundPayment(db, { payment_id: pid, amount: 100000 }, CASHIER), /Депозит уже потрачен.*40000/);
  refundPayment(db, { payment_id: pid, amount: 40000 }, CASHIER);
  assert.equal(bal(db), 0);
});

test('обычный возврат (не депозит) не изменился', () => {
  const { db, mk } = seed();
  const inv = mk(100000);
  recordPayment(db, { invoice_id: inv, amount: 100000, method: 'cash' }, CASHIER);
  const pid = db.prepare('SELECT id FROM payments WHERE invoice_id = ?').get(inv).id;
  refundPayment(db, { payment_id: pid, amount: 100000 }, CASHIER);
  assert.equal(db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv).paid_amount, 0);
});
