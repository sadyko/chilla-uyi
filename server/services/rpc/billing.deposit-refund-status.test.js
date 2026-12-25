// DEP_REFUND_STATUS_V1 — счёт депозита (DEP-…) после возврата.
//
// Принятый депозит — это счёт DEP-… на всю сумму, оплаченный в смене. Возврат шёл
// по общей лестнице статусов: полный возврат через «Приём оплат» → «Возврат»
// (refund_payment) давал 'unpaid' (500 000 / 0), частичный — 'partial'; то же
// 'partial' оставлял частичный refund_deposit. Оба статуса значат «клиника этих денег
// ещё не получила», и возвращённый депозит превращался в долг: карточка пациента
// показывала «Баланс счёта 500 000 · долг», «Приём оплат» — неоплаченный DEP-счёт,
// а кассир мог принять по нему деньги ещё раз — выручка росла, баланс депозита нет.
//
// Теперь любой возврат по счёту депозита ставит ему 'refunded' (как полный
// refund_deposit и как строка самого депозита), а оплата по счёту депозита не
// принимается вовсе — и по тем, что старые версии уже оставили 'unpaid'/'partial'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment, recordPaymentSplit, refundPayment } from './billing.js';
import { createDeposit, acceptDeposit, refundDeposit, depositBalance } from './deposits.js';
import { cashierInvoices } from './cashier.js';
import { isOutstanding, invoiceTotals } from '../../../public/js/shared/invoice-status.js';
import { STRINGS } from '../../../public/js/admin/i18n-strings.js';

const REG  = { id: 7, role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' };
const CASH = { id: 9, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const NOT_PAYABLE = 'Это счёт депозита — оплату по нему не принимают. Депозит вносят через «Внести» → «Депозит пациента».';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (7,'r','x','Регистратор Тестов','registrar')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (9,'c','x','Кассир Тестов','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id) VALUES (10, 'Тестов Пациент', 'MRN-10', 1)").run();
  return db;
}
function deposit(db, amount = 500000) {
  const { deposit: d } = createDeposit(db, { patient_id: 10, amount }, REG);
  const dep = acceptDeposit(db, { deposit_id: d.id, method: 'cash' }, CASH).deposit;
  const pay = db.prepare('SELECT id FROM payments WHERE invoice_id = ? AND amount > 0').get(dep.invoice_id);
  return { dep, invoiceId: dep.invoice_id, paymentId: pay.id };
}
const inv = (db, id) => db.prepare('SELECT status, total_amount, paid_amount FROM invoices WHERE id = ?').get(id);
const balance = (db) => depositBalance(db, { patient_id: 10 }, CASH).balance;
const patientInvoices = (db) => db.prepare('SELECT status, total_amount, paid_amount FROM invoices WHERE patient_id = 10').all();
const err = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };

// Счёт депозита после возврата не должен нигде считаться долгом.
function assertNotOwed(db, invoiceId, label) {
  const row = inv(db, invoiceId);
  assert.equal(row.status, 'refunded', label + ': статус счёта депозита');
  assert.ok(!isOutstanding(row.status), label + ': не долг');
  assert.equal(invoiceTotals(patientInvoices(db)).outstanding, 0, label + ': «Баланс счёта» карточки без долга');
  const desk = cashierInvoices(db, {}, CASH);
  const listed = desk.rows.find((r) => r.id === invoiceId);
  assert.ok(!listed || !isOutstanding(listed.status), label + ': в «Приёме оплат» не неоплаченный');
  for (const chip of ['unpaid', 'partial', 'debt']) assert.equal(desk.counts[chip].n, 0, label + ': чип ' + chip);
  // Деньги по нему больше не берут.
  assert.ok(err(() => recordPayment(db, { invoice_id: invoiceId, amount: 1000, method: 'cash' }, CASH)), label + ': record_payment');
}

test('полный возврат DEP-счёта через «Приём оплат» → «Возврат»: счёт «возвращён», не долг', () => {
  const db = seed();
  const { invoiceId, paymentId } = deposit(db, 500000);

  refundPayment(db, { payment_id: paymentId }, CASH);

  assertNotOwed(db, invoiceId, 'refund_payment полный');
  assert.equal(inv(db, invoiceId).paid_amount, 0);
  assert.equal(balance(db), 0);
  db.close();
});

test('частичный refund_deposit: счёт «возвращён», на кошельке остаток, долга нет', () => {
  const db = seed();
  const { dep, invoiceId } = deposit(db, 500000);

  refundDeposit(db, { deposit_id: dep.id, amount: 200000 }, CASH);

  assertNotOwed(db, invoiceId, 'refund_deposit частичный');
  assert.equal(inv(db, invoiceId).paid_amount, 300000, 'paid = принято − возвращено');
  assert.equal(balance(db), 300000, 'остаток на кошельке');
  db.close();
});

test('частичный refund_payment и затем остаток: счёт «возвращён» на каждом шаге', () => {
  const db = seed();
  const { invoiceId, paymentId } = deposit(db, 500000);

  refundPayment(db, { payment_id: paymentId, amount: 100000 }, CASH);
  assertNotOwed(db, invoiceId, 'первый частичный');
  assert.equal(balance(db), 400000);

  refundPayment(db, { payment_id: paymentId }, CASH);   // остаток
  assertNotOwed(db, invoiceId, 'остаток');
  assert.equal(inv(db, invoiceId).paid_amount, 0);
  assert.equal(balance(db), 0);
  db.close();
});

test('потрачен кошельком, остаток возвращён: счёт депозита не показывает долг', () => {
  const db = seed();
  const { dep, invoiceId } = deposit(db, 500000);
  const svc = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
                          VALUES ('INV-26-90001', 10, 200000, 200000, 0, 'unpaid')`).run().lastInsertRowid;
  recordPayment(db, { invoice_id: svc, amount: 200000, method: 'wallet' }, CASH);

  refundDeposit(db, { deposit_id: dep.id, amount: 300000 }, CASH);

  assertNotOwed(db, invoiceId, 'остаток после траты');
  assert.equal(inv(db, svc).status, 'paid', 'счёт услуги не тронут');
  assert.equal(balance(db), 0);
  db.close();
});

test('счёт депозита, оставленный старой версией неоплаченным, оплату не принимает', () => {
  const db = seed();
  const { invoiceId, paymentId } = deposit(db, 500000);
  refundPayment(db, { payment_id: paymentId }, CASH);
  // Так возврат оставлял счёт до этой правки (живая база может его хранить).
  db.prepare("UPDATE invoices SET status = 'unpaid' WHERE id = ?").run(invoiceId);
  const before = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM payments').get();

  assert.deepEqual(err(() => recordPayment(db, { invoice_id: invoiceId, amount: 500000, method: 'cash' }, CASH)), [400, NOT_PAYABLE]);
  assert.deepEqual(err(() => recordPayment(db, { invoice_id: invoiceId, amount: 500000, method: 'wallet' }, CASH)), [400, NOT_PAYABLE]);
  assert.deepEqual(err(() => recordPaymentSplit(db, { invoice_id: invoiceId,
    tenders: [{ method: 'cash', amount: 300000 }, { method: 'card', amount: 200000 }] }, CASH)), [400, NOT_PAYABLE]);
  assert.deepEqual(db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM payments').get(), before, 'платежей не прибавилось');
  assert.equal(balance(db), 0);
  db.close();
});

test('обычный счёт услуги оплачивается и возвращается как раньше', () => {
  const db = seed();
  deposit(db, 500000);
  const svc = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
                          VALUES ('INV-26-90002', 10, 400000, 400000, 0, 'unpaid')`).run().lastInsertRowid;
  recordPayment(db, { invoice_id: svc, amount: 400000, method: 'cash' }, CASH);
  const pay = db.prepare('SELECT id FROM payments WHERE invoice_id = ? AND amount > 0').get(svc).id;
  refundPayment(db, { payment_id: pay, amount: 150000 }, CASH);
  assert.equal(inv(db, svc).status, 'partial', 'у счёта услуги прежняя лестница');
  refundPayment(db, { payment_id: pay }, CASH);
  assert.equal(inv(db, svc).status, 'unpaid');
  assert.equal(balance(db), 500000, 'депозит не тронут');
  db.close();
});

test('отказ переведён: ru, en, uz', () => {
  const e = STRINGS[NOT_PAYABLE];
  assert.ok(e, 'строка в словаре');
  assert.equal(e.ru, NOT_PAYABLE);
  assert.ok(e.en && e.uz, 'en и uz');
  assert.doesNotMatch(e.uz, /['\u0400-\u04FF]/, 'uz без прямого апострофа и кириллицы');
});
