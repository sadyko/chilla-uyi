// WALLET_PAY_V1 — оплата счёта с депозита пациента.
//
// Способ «Кошелёк» сервер умел с самого начала: billing.js его принимает,
// проверяет остаток и списывает. А кассир его не видел НИ РАЗУ — и не из-за
// прав или настройки, а потому что окно оплаты спрашивало остаток по
// patient_id, которого в списке счетов не было. Запрос уходил с пустым
// параметром, сервер отвечал отказом, окно молча считало остаток нулём и
// прятало кнопку. Депозит принимали, а потратить его было нельзя.
//
// Поэтому проверяется не «в ответе есть колонка», а вся цепочка: из того, что
// отдаёт список счетов, должен быть достижим остаток кошелька — и им должен
// закрываться счёт.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { RPC } from './index.js';

const cashier = { id: 2, role: 'cashier', full_name: 'Кассир', extra_roles: [] };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)')
    .run(2, 'cash', 'x', 'Кассир', 'cashier');
  const p = db.prepare(
    "INSERT INTO patients (full_name, mrn, phone) VALUES ('Dilshod Dilshod','P-1','998900000021') RETURNING id").get();
  const inv = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status)
     VALUES ('INV-1', ?, 80000, 0, 80000, 0, 'unpaid') RETURNING id`).get(p.id);
  db.prepare(
    `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total)
     VALUES (?, 'X-ray', 1, 80000, 80000)`).run(inv.id);
  // Депозит уже принят кассой — ровно та ситуация из жалобы.
  db.prepare(
    "INSERT INTO patient_deposits (patient_id, amount, method, status) VALUES (?, 1000000, 'cash', 'received')")
    .run(p.id);
  return { db, patientId: p.id, invoiceId: inv.id };
}

const rowsOf = (r) => (Array.isArray(r) ? r : (r.rows || r.invoices || []));

test('в списке счетов есть пациент, по которому спрашивают кошелёк', () => {
  const { db, patientId } = seed();
  const row = rowsOf(RPC.cashier_invoices(db, {}, cashier)).find((r) => r.invoice_number === 'INV-1');
  assert.ok(row, 'счёт должен быть в списке');
  assert.equal(row.patient_id, patientId,
    'без patient_id окно оплаты не может спросить остаток депозита');
  db.close();
});

// Та самая цепочка, которая была разорвана: список счетов → остаток кошелька.
test('из строки счёта достижим остаток кошелька пациента', () => {
  const { db } = seed();
  const row = rowsOf(RPC.cashier_invoices(db, {}, cashier)).find((r) => r.invoice_number === 'INV-1');
  const bal = RPC.deposit_balance(db, { patient_id: row.patient_id }, cashier);
  assert.equal(bal.balance, 1000000, 'окно показывает эту цифру и по ней решает, давать ли «Кошелёк»');
  db.close();
});

// Пустой patient_id — это отказ, а не нулевой остаток. Окно ловило отказ в
// catch и трактовало как «денег нет»: ошибка выглядела как пустой кошелёк.
test('запрос остатка без пациента — именно отказ', () => {
  const { db } = seed();
  assert.throws(() => RPC.deposit_balance(db, {}, cashier), /patient_id/);
  db.close();
});

test('счёт закрывается кошельком, и остаток уменьшается', () => {
  const { db, invoiceId, patientId } = seed();
  RPC.record_payment(db, { invoice_id: invoiceId, amount: 80000, method: 'wallet' }, cashier);

  const inv = db.prepare('SELECT paid_amount, status FROM invoices WHERE id = ?').get(invoiceId);
  assert.equal(inv.paid_amount, 80000);
  assert.equal(inv.status, 'paid');
  assert.equal(RPC.deposit_balance(db, { patient_id: patientId }, cashier).balance, 920000);
  db.close();
});

// Кошелёк — не новые деньги: их клиника получила, когда принимала депозит.
// Иначе одна и та же тысяча попала бы в выручку дважды.
test('оплата кошельком не считается приходом второй раз', () => {
  const { db, invoiceId } = seed();
  RPC.record_payment(db, { invoice_id: invoiceId, amount: 80000, method: 'wallet' }, cashier);
  const pay = db.prepare("SELECT method FROM payments WHERE invoice_id = ?").get(invoiceId);
  assert.equal(pay.method, 'wallet', 'способ должен сохраниться как «кошелёк», а не как наличные');
  db.close();
});

test('больше, чем лежит на кошельке, списать нельзя', () => {
  const { db, invoiceId, patientId } = seed();
  db.prepare('UPDATE patient_deposits SET amount = 50000 WHERE patient_id = ?').run(patientId);
  assert.throws(
    () => RPC.record_payment(db, { invoice_id: invoiceId, amount: 80000, method: 'wallet' }, cashier),
    /На кошельке только/);
  db.close();
});
