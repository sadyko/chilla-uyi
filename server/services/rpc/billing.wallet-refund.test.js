// WALLET_REFUND_V1 — возврат счёта, оплаченного С КОШЕЛЬКА.
//
// Пациент не приносил наличных: он закрыл счёт своим же депозитным балансом.
// Значит и вернуть ему нужно НА БАЛАНС, а не из ящика.
//
// refundPayment уменьшал «Оплачено» по счёту и на этом останавливался: списание
// с кошелька (строка patient_deposits со статусом 'spent') не отменялось. Деньги
// просто исчезали — со счёта сняты, на баланс не вернулись, в кассе их тоже нет,
// и недостача не видна нигде: ящик сходится, потому что кошелёк в него и не
// попадает. Обнаружилось бы это только жалобой пациента.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit, recordPayment, refundPayment } from './billing.js';
import { createDeposit, acceptDeposit, depositBalance } from './deposits.js';
import { openCashShift, cashShiftSummary } from './cashier.js';

const REG  = { id: 7, role: 'registrar', full_name: 'Каримова' };
const CASH = { id: 9, role: 'cashier',   full_name: 'Кассирова' };

function seed({ price = 300000 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (7,'r','x','Каримова','registrar')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (9,'c','x','Кассирова','cashier')").run();
  const pid = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Жалилова Зарифа',1)").run().lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date) VALUES (?,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run(pid).lastInsertRowid;
  const sid = db.prepare("INSERT INTO services (name, price) VALUES ('Консультация', ?)").run(price).lastInsertRowid;
  const vs = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                         VALUES (?,?,1,?,?,'added')`).run(vid, sid, price, price).lastInsertRowid;
  openCashShift(db, { opening_float: 0 }, CASH);
  return { db, pid, vid, vs };
}
function topUp(db, pid, amount) {
  const { deposit } = createDeposit(db, { patient_id: pid, amount }, REG);
  acceptDeposit(db, { deposit_id: deposit.id, method: 'cash' }, CASH);
}
const invoiceFor = (db, vid, vs) => createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs] }, REG).invoice;
const balance = (db, pid) => depositBalance(db, { patient_id: pid }, CASH).balance;
const positivePayment = (db, invId, method) =>
  db.prepare('SELECT id FROM payments WHERE invoice_id = ? AND method = ? AND amount > 0').get(invId, method);

test('возврат счёта, оплаченного кошельком, возвращает деньги НА КОШЕЛЁК', () => {
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 750000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);
  assert.equal(balance(db, pid), 450000, 'после оплаты');

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'wallet').id, reason: 'услуга не оказана' }, CASH);

  assert.equal(balance(db, pid), 750000, 'баланс обязан вернуться к тому, что был до оплаты');
  assert.equal(db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv.id).paid_amount, 0);
  db.close();
});

test('частичный возврат возвращает ровно свою часть', () => {
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 750000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'wallet').id, amount: 100000 }, CASH);
  assert.equal(balance(db, pid), 550000, '450 000 + 100 000');
  db.close();
});

test('возврат НАЛИЧНОГО платежа кошелёк не трогает', () => {
  // Деньги пришли из кармана — туда же и возвращаются, баланс тут ни при чём.
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 750000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'cash' }, CASH);

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'cash').id }, CASH);
  assert.equal(balance(db, pid), 750000, 'кошелёк не изменился');
  db.close();
});

test('возврат на кошелёк не выдаёт наличных из ящика', () => {
  // Это не выдача денег на руки: смена не должна сойтись короче.
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 750000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);
  const before = cashShiftSummary(db, {}, CASH).expected_drawer;

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'wallet').id }, CASH);
  assert.equal(cashShiftSummary(db, {}, CASH).expected_drawer, before);
  db.close();
});

test('вернувшиеся деньги можно потратить снова', () => {
  // Балансом дело не ограничивается: важно, что WALLET_PAY_V1 их увидит и
  // разрешит списать — иначе «вернули» останется только цифрой на экране.
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 300000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);
  assert.equal(balance(db, pid), 0);

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'wallet').id }, CASH);
  assert.equal(balance(db, pid), 300000);

  // Тот же счёт закрываем снова — теперь уже возвращёнными деньгами.
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);
  assert.equal(db.prepare('SELECT status FROM invoices WHERE id = ?').get(inv.id).status, 'paid');
  assert.equal(balance(db, pid), 0);
  db.close();
});

test('двойной возврат не удваивает возвращённое', () => {
  // refundPayment уже не даёт вернуть больше, чем было оплачено; проверяем, что
  // и кошелёк от повторной попытки не распухает.
  const { db, pid, vid, vs } = seed({ price: 300000 });
  topUp(db, pid, 750000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'wallet' }, CASH);
  const payId = positivePayment(db, inv.id, 'wallet').id;

  refundPayment(db, { payment_id: payId }, CASH);
  assert.throws(() => refundPayment(db, { payment_id: payId }, CASH), /возвращено/i);
  assert.equal(balance(db, pid), 750000, 'ровно один возврат');
  db.close();
});

// WALLET_REFUND_V1 — возврат по счёту САМОГО ДЕПОЗИТА обычной кнопкой кассы.
//
// У депозита есть своя кнопка «Возврат», которая гасит и платёж, и строку
// депозита. Но счёт депозита виден в «Приём оплат» как обычный счёт, и возврат
// оттуда знал только про платежи: строка оставалась 'received', и баланс
// показывал деньги, которые пациенту уже отдали наличными. Так в живой базе
// оказались DEP-26-00007 и DEP-26-00008.

function depositInvoice(db, pid, amount) {
  const { deposit } = createDeposit(db, { patient_id: pid, amount }, REG);
  acceptDeposit(db, { deposit_id: deposit.id, method: 'cash' }, CASH);
  const row = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(deposit.id);
  return { deposit: row, payment: db.prepare('SELECT id FROM payments WHERE invoice_id = ? AND amount > 0').get(row.invoice_id) };
}

test('возврат счёта депозита из кассы гасит и строку депозита', () => {
  const { db, pid } = seed();
  const { deposit, payment } = depositInvoice(db, pid, 8000000);
  assert.equal(balance(db, pid), 8000000);

  refundPayment(db, { payment_id: payment.id }, CASH);

  const after = db.prepare('SELECT status, refund_amount FROM patient_deposits WHERE id = ?').get(deposit.id);
  assert.equal(after.status, 'refunded', 'иначе баланс покажет уже отданные деньги');
  assert.equal(after.refund_amount, 8000000);
  assert.equal(balance(db, pid), 0);
  db.close();
});

test('частичный возврат депозита оставляет на балансе остаток', () => {
  const { db, pid } = seed();
  const { deposit, payment } = depositInvoice(db, pid, 8000000);

  refundPayment(db, { payment_id: payment.id, amount: 3000000 }, CASH);

  const after = db.prepare('SELECT status, refund_amount FROM patient_deposits WHERE id = ?').get(deposit.id);
  assert.equal(after.refund_amount, 3000000);
  assert.equal(balance(db, pid), 5000000, '8 000 000 − 3 000 000');
  db.close();
});

test('два частичных возврата накапливаются, а не перезаписываются', () => {
  const { db, pid } = seed();
  const { deposit, payment } = depositInvoice(db, pid, 8000000);

  refundPayment(db, { payment_id: payment.id, amount: 3000000 }, CASH);
  refundPayment(db, { payment_id: payment.id, amount: 2000000 }, CASH);

  assert.equal(db.prepare('SELECT refund_amount FROM patient_deposits WHERE id = ?').get(deposit.id).refund_amount, 5000000);
  assert.equal(balance(db, pid), 3000000);
  db.close();
});

test('возврат обычного счёта услуги депозитов не касается', () => {
  // Защита от слишком широкого поиска: гасить нужно строку ЭТОГО счёта, а не
  // первый попавшийся депозит пациента.
  const { db, pid, vid, vs } = seed({ price: 300000 });
  const { deposit } = depositInvoice(db, pid, 8000000);
  const inv = invoiceFor(db, vid, vs);
  recordPayment(db, { invoice_id: inv.id, amount: 300000, method: 'cash' }, CASH);

  refundPayment(db, { payment_id: positivePayment(db, inv.id, 'cash').id }, CASH);

  assert.equal(db.prepare('SELECT status FROM patient_deposits WHERE id = ?').get(deposit.id).status, 'received',
    'депозит не должен закрыться из-за возврата по другому счёту');
  assert.equal(balance(db, pid), 8000000);
  db.close();
});
