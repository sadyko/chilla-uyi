// ACCOMMODATION_PAID_V1 — карточка должна показывать, сколько уже ОПЛАЧЕНО.
//
// До сих пор она знала только два состояния: «всего в стационаре» и «к оплате».
// Выставленные сутки в «к оплате» уже не попадали, но и отдельной строкой не
// показывались — и на восьмой день лежания карточка не отвечала на первый же
// вопрос кассира и родственника: «а сколько за койку уже заплачено?».
//
// «Выставлено» и «оплачено» — РАЗНЫЕ вещи: счёт может висеть неоплаченным или
// оплаченным частично, и показывать его как оплату значит обещать деньги,
// которых в кассе нет.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient } from './inpatient.js';
import { billAccommodation, accommodationState } from './accommodation.js';

const NURSE = { id: 2, role: 'nurse', full_name: 'Медсестра' };

function seed({ daysAgo = 1, rate = 250000 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Медсестра')").run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const wid = db.prepare("INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('П1','daily',?)").run(rate).lastInsertRowid;
  const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'B-1','free')").run(wid).lastInsertRowid;
  const adm = admitPatient(db, { patient_id: pid, bed_id: bid }, NURSE).admission;
  db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + daysAgo + ' days', adm.id);
  return { db, adm, pid };
}
const stay = (db, id, days) =>
  db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + days + ' days', id);

// Выставляет открытую строку в счёт с заданным статусом оплаты.
function invoiceIt(db, admId, pid, { status = 'paid', paid = null } = {}) {
  const line = db.prepare(
    "SELECT * FROM admission_services WHERE admission_id = ? AND invoice_item_id IS NULL ORDER BY id DESC LIMIT 1").get(admId);
  const invId = db.prepare(
    "INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status) VALUES (?,?,?,?,?,?)")
    .run('INV-' + line.id, pid, line.total, line.total, paid === null ? line.total : paid, status).lastInsertRowid;
  const itemId = db.prepare(
    "INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total) VALUES (?,?,?,?,?)")
    .run(invId, 'Проживание', line.quantity, line.unit_price, line.total).lastInsertRowid;
  db.prepare('UPDATE admission_services SET invoice_item_id = ? WHERE id = ?').run(itemId, line.id);
  return line;
}

test('оплаченные сутки показываются отдельно от неоплаченных', () => {
  const { db, adm, pid } = seed({ daysAgo: 1 });
  billAccommodation(db, { admission_id: adm.id }, NURSE);
  invoiceIt(db, adm.id, pid, { status: 'paid' });          // 1 сутки оплачены

  stay(db, adm.id, 3);
  billAccommodation(db, { admission_id: adm.id }, NURSE);
  invoiceIt(db, adm.id, pid, { status: 'unpaid', paid: 0 });   // ещё 2 суток выставлены, но не оплачены

  stay(db, adm.id, 5);                                      // и ещё 2 суток набежало
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);

  assert.equal(st.stay_units, 5, 'всего в стационаре');
  assert.equal(st.paid.units, 1, 'оплачено суток');
  assert.equal(st.paid.total, 250000);
  assert.equal(st.awaiting.units, 2, 'выставлено, но не оплачено');
  assert.equal(st.awaiting.total, 500000);
  assert.equal(st.invoiced.units, 3, 'выставлено всего = оплачено + ждёт оплаты');
  assert.equal(st.current.units, 2, 'к оплате осталось');
  db.close();
});

test('частично оплаченный счёт не считается оплаченным', () => {
  const { db, adm, pid } = seed({ daysAgo: 2 });
  billAccommodation(db, { admission_id: adm.id }, NURSE);
  invoiceIt(db, adm.id, pid, { status: 'partial', paid: 100000 });   // 2 суток, внесли часть

  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.paid.units, 0, 'пока счёт не закрыт — не оплачено');
  assert.equal(st.awaiting.units, 2);
  assert.equal(st.awaiting.total, 500000);
  db.close();
});

test('пока ничего не выставляли — оплачено ноль, всё к оплате', () => {
  const { db, adm } = seed({ daysAgo: 3 });
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.paid.units, 0);
  assert.equal(st.paid.total, 0);
  assert.equal(st.awaiting.units, 0);
  assert.equal(st.current.units, 3);
  db.close();
});

test('внесённое, но не выставленное — это ещё не «выставлено»', () => {
  const { db, adm } = seed({ daysAgo: 2 });
  billAccommodation(db, { admission_id: adm.id }, NURSE);   // строка есть, счёта нет
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.invoiced.units, 0);
  assert.equal(st.paid.units, 0);
  assert.equal(st.awaiting.units, 0);
  assert.ok(st.billed, 'но в смете она уже стоит');
  assert.equal(st.billed.units, 2);
  db.close();
});

test('весь срок оплачен — к оплате ноль', () => {
  const { db, adm, pid } = seed({ daysAgo: 4 });
  billAccommodation(db, { admission_id: adm.id }, NURSE);
  invoiceIt(db, adm.id, pid, { status: 'paid' });
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.paid.units, 4);
  assert.equal(st.paid.total, 1000000);
  assert.equal(st.current.units, 0, 'новых суток пока нет');
  db.close();
});
