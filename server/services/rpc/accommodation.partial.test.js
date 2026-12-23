// ACCOMMODATION_PARTIAL_V1 — сколько суток вносить в счёт, решает касса.
//
// Пациент не всегда закрывает весь срок сразу: «сегодня заплачу за три дня,
// остальное потом» — обычный разговор у окошка. Раньше кнопка вносила ВЕСЬ
// остаток, и оплатить часть было нельзя: приходилось выставлять всё и держать
// счёт неоплаченным, из-за чего долг рос на бумаге быстрее, чем на деле.
//
// Теперь количество суток — аргумент. По умолчанию, как и раньше, весь остаток.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient } from './inpatient.js';
import { billAccommodation, accommodationState } from './accommodation.js';

const NURSE = { id: 2, role: 'nurse', full_name: 'Медсестра' };
const RATE = 250000;

function seed({ daysAgo = 5 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Медсестра')").run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const wid = db.prepare("INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('П1','daily',?)").run(RATE).lastInsertRowid;
  const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'B-1','free')").run(wid).lastInsertRowid;
  const adm = admitPatient(db, { patient_id: pid, bed_id: bid }, NURSE).admission;
  db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + daysAgo + ' days', adm.id);
  return { db, adm, pid };
}
const openLine = (db, id) =>
  db.prepare("SELECT * FROM admission_services WHERE admission_id = ? AND invoice_item_id IS NULL ORDER BY id DESC LIMIT 1").get(id);
function invoiceIt(db, admId, pid) {
  const line = openLine(db, admId);
  const invId = db.prepare("INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status) VALUES (?,?,?,?,?,'paid')")
    .run('INV-' + line.id, pid, line.total, line.total, line.total).lastInsertRowid;
  const itemId = db.prepare("INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total) VALUES (?,?,?,?,?)")
    .run(invId, 'Проживание', line.quantity, line.unit_price, line.total).lastInsertRowid;
  db.prepare('UPDATE admission_services SET invoice_item_id = ? WHERE id = ?').run(itemId, line.id);
  return line;
}

test('можно внести ЧАСТЬ суток, а не весь остаток', () => {
  const { db, adm } = seed({ daysAgo: 5 });          // лежит 5 суток
  const out = billAccommodation(db, { admission_id: adm.id, units: 2 }, NURSE);
  assert.equal(out.line.quantity, 2);
  assert.equal(out.line.total, 2 * RATE);
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.stay_units, 5);
  assert.equal(st.billed.units, 2, 'в смете двое суток');
  db.close();
});

test('без указания — по-прежнему весь остаток', () => {
  const { db, adm } = seed({ daysAgo: 5 });
  const out = billAccommodation(db, { admission_id: adm.id }, NURSE);
  assert.equal(out.line.quantity, 5);
  assert.equal(out.line.total, 5 * RATE);
  db.close();
});

test('оплатили часть — остальное можно внести позже', () => {
  const { db, adm, pid } = seed({ daysAgo: 5 });
  billAccommodation(db, { admission_id: adm.id, units: 2 }, NURSE);
  invoiceIt(db, adm.id, pid);                        // 2 суток оплачены

  let st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.paid.units, 2);
  assert.equal(st.current.units, 3, 'осталось трое суток');

  billAccommodation(db, { admission_id: adm.id, units: 1 }, NURSE);
  st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.billed.units, 1, 'внесли ещё одни сутки');
  assert.equal(st.paid.units, 2, 'оплаченное не тронуто');
  db.close();
});

// ACCOMMODATION_PREPAID_V1 — правило изменено НАМЕРЕННО.
//
// Раньше здесь стоял отказ: внести можно было только прожитые сутки. Но
// родственники приходят в первый день и платят сразу за неделю, и касса не
// могла принять эти деньги как проживание. Теперь вперёд платить можно, а
// ограничение осталось только от описки — «500» вместо «5»
// (см. accommodation.prepaid.test.js).
test('вперёд внести можно, но не бесконечно', () => {
  const { db, adm, pid } = seed({ daysAgo: 3 });
  billAccommodation(db, { admission_id: adm.id, units: 2 }, NURSE);
  invoiceIt(db, adm.id, pid);

  const { line } = billAccommodation(db, { admission_id: adm.id, units: 5 }, NURSE);
  assert.equal(line.quantity, 5, 'пять суток вперёд принимаются');

  assert.throws(() => billAccommodation(db, { admission_id: adm.id, units: 5000 }, NURSE), /вперёд/i);
  db.close();
});

test('ноль и отрицательное количество отвергаются', () => {
  const { db, adm } = seed({ daysAgo: 3 });
  for (const bad of [0, -1, 2.5, 'x']) {
    assert.throws(() => billAccommodation(db, { admission_id: adm.id, units: bad }, NURSE), /units|суток/i, String(bad));
  }
  db.close();
});

test('повторный вызов с другим числом переписывает открытую строку, а не плодит', () => {
  const { db, adm } = seed({ daysAgo: 5 });
  billAccommodation(db, { admission_id: adm.id, units: 2 }, NURSE);
  billAccommodation(db, { admission_id: adm.id, units: 4 }, NURSE);
  const lines = db.prepare('SELECT * FROM admission_services WHERE admission_id = ?').all(adm.id);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].quantity, 4);
  assert.equal(lines[0].total, 4 * RATE);
  db.close();
});

test('скидка применяется к выбранному числу суток', () => {
  const { db, adm } = seed({ daysAgo: 5 });
  db.prepare('UPDATE admissions SET accommodation_discount_percent = 50 WHERE id = ?').run(adm.id);
  const out = billAccommodation(db, { admission_id: adm.id, units: 2 }, NURSE);
  assert.equal(out.line.quantity, 2);
  assert.equal(out.line.total, 2 * RATE * 0.5);
  db.close();
});
