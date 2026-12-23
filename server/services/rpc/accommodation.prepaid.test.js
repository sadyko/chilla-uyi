// ACCOMMODATION_PREPAID_V1 — проживание можно оплатить вперёд.
//
// Раньше внести можно было только те сутки, которые пациент УЖЕ пролежал:
// «Больше остатка внести нельзя». Родственники же приходят в первый день и
// платят сразу за неделю — и касса не могла принять эти деньги как проживание.
//
// Два правила, о которых договорились с клиникой:
//   • цена оплаченных вперёд суток ЗАМОРАЖИВАЕТСЯ — подорожание палаты их не
//     трогает, за это вперёд и платят;
//   • выписался раньше — неиспользованные сутки возвращаются НА КОШЕЛЁК
//     пациента, а не сгорают и не выдаются наличными из кассы.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient, dischargePatient } from './inpatient.js';
import { billAccommodation, computeAccommodation, accommodationState } from './accommodation.js';
import { depositBalance } from './deposits.js';

const nurse = { id: 2, role: 'nurse', full_name: 'Медсестра' };
const cashier = { id: 3, role: 'cashier', full_name: 'Кассир' };

function seed({ rate = 360000, daysAgo = 0 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Мед')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (3,'c','x','cashier','Кас')").run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const wid = db.prepare(
    "INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('201','daily',?)").run(rate).lastInsertRowid;
  const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'1','free')").run(wid).lastInsertRowid;
  const adm = admitPatient(db, { patient_id: pid, bed_id: bid }, nurse).admission;
  if (daysAgo) db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + daysAgo + ' days', adm.id);
  return { db, pid, wid, admId: adm.id };
}
const adm = (db, id) => db.prepare('SELECT * FROM admissions WHERE id = ?').get(id);

// Проводит открытую строку в счёт: только выставленное считается «оплаченным
// вперёд», пока строка открыта — это ещё намерение, а не деньги.
function invoiceOpenLine(db, admId, pid) {
  const line = db.prepare(
    "SELECT * FROM admission_services WHERE admission_id=? AND invoice_item_id IS NULL AND notes LIKE 'ACCOMMODATION%'").get(admId);
  if (!line) return null;
  const inv = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status)
     VALUES ('INV-A', ?, ?, 0, ?, ?, 'paid') RETURNING id`).get(pid, line.total, line.total, line.total);
  const item = db.prepare(
    `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total)
     VALUES (?, 'Проживание', ?, ?, ?) RETURNING id`).get(inv.id, line.quantity, line.unit_price, line.total);
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?,?, 'cash', 3)`).run(inv.id, line.total);
  db.prepare('UPDATE admission_services SET invoice_item_id = ? WHERE id = ?').run(item.id, line.id);
  return inv.id;
}

test('в первый день можно внести сразу пять суток вперёд', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  const { line } = billAccommodation(db, { admission_id: admId, units: 5 }, cashier);

  assert.equal(line.quantity, 5, 'раньше здесь был отказ «больше остатка внести нельзя»');
  assert.equal(line.total, 5 * 360000);
  db.close();
});

test('оплаченные вперёд сутки видны в карточке', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  invoiceOpenLine(db, admId, pid);

  const st = accommodationState(db, { admission_id: admId }, cashier);
  assert.equal(st.prepaid_units, 4, 'лежит 1 сутки, оплачено 5 — вперёд оплачено 4');
  db.close();
});

// Пока оплаченные вперёд сутки не вышли, второй раз за них не берут.
test('пока срок не догнал оплату, повторно вносить нечего', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  invoiceOpenLine(db, admId, pid);

  assert.equal(computeAccommodation(db, adm(db, admId)).units, 0);
  assert.throws(() => billAccommodation(db, { admission_id: admId }, cashier), /уже выставлено/);
  db.close();
});

// За это вперёд и платят: подорожание палаты оплаченных суток не касается.
test('подорожание палаты не трогает уже оплаченные вперёд сутки', () => {
  const { db, admId, wid, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  invoiceOpenLine(db, admId, pid);

  db.prepare('UPDATE wards SET price_per_day = 500000 WHERE id = ?').run(wid);
  const paidLine = db.prepare("SELECT * FROM admission_services WHERE admission_id=? AND notes LIKE 'ACCOMMODATION%'").get(admId);
  assert.equal(paidLine.unit_price, 360000, 'цена оплаченных суток заморожена');
  assert.equal(paidLine.total, 5 * 360000);

  // А новые сутки, когда до них дойдёт, считаются уже по новой цене.
  db.prepare("UPDATE admissions SET admitted_at = datetime('now','-7 days') WHERE id = ?").run(admId);
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 500000);
  db.close();
});

test('выписался раньше — неиспользованные сутки уходят на кошелёк', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  invoiceOpenLine(db, admId, pid);
  assert.equal(depositBalance(db, { patient_id: pid }, cashier).balance, 0);

  // Пролежал одни сутки, оплачено пять.
  dischargePatient(db, { admission_id: admId }, cashier);

  assert.equal(depositBalance(db, { patient_id: pid }, cashier).balance, 4 * 360000,
    'четверо неиспользованных суток возвращаются на кошелёк, а не сгорают');
  db.close();
});

test('возврат идёт по той цене, по которой платили', () => {
  const { db, admId, wid, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  invoiceOpenLine(db, admId, pid);
  db.prepare('UPDATE wards SET price_per_day = 500000 WHERE id = ?').run(wid);

  dischargePatient(db, { admission_id: admId }, cashier);
  assert.equal(depositBalance(db, { patient_id: pid }, cashier).balance, 4 * 360000,
    'вернуть надо ровно то, что взяли, а не по новой цене');
  db.close();
});

// Ничего не переплачено — возвращать нечего, лишней записи на кошельке быть
// не должно.
test('без переплаты кошелёк не трогаем', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 1 }, cashier);
  invoiceOpenLine(db, admId, pid);

  dischargePatient(db, { admission_id: admId }, cashier);
  assert.equal(depositBalance(db, { patient_id: pid }, cashier).balance, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM patient_deposits WHERE patient_id=?').get(pid).c, 0);
  db.close();
});

// Выставленное, но НЕ оплаченное вперёд возвращать нечего: денег не было.
test('невыставленная в счёт строка возвратом не становится', () => {
  const { db, admId, pid } = seed({ rate: 360000 });
  billAccommodation(db, { admission_id: admId, units: 5 }, cashier);
  // счёт не выставляем — строка осталась открытой

  dischargePatient(db, { admission_id: admId }, cashier);
  assert.equal(depositBalance(db, { patient_id: pid }, cashier).balance, 0,
    'вернуть можно только то, что заплатили');
  db.close();
});

test('вперёд нельзя внести бесконечно', () => {
  const { db, admId } = seed({ rate: 360000 });
  assert.throws(() => billAccommodation(db, { admission_id: admId, units: 5000 }, cashier), /вперёд/i);
  db.close();
});
