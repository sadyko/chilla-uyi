// EASYMED_REVIEW (clinical-inpatient) — проживание: счёт, выписка, перевод,
// «Из счёта». Каждый тест повторяет сценарий из ревью и падал до исправления.
//
// Время везде пишем полным ISO с «Z»: datetime('now', …) из SQLite отдаёт
// значение без зоны, и Node прочитал бы его как местное время машины.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient, dischargePatient, transferAdmission, setAdmissionDiscount } from './inpatient.js';
import { billAccommodation, accommodationState } from './accommodation.js';
import { createInvoiceForAdmission, removeAdmissionLineFromInvoice } from './billing.js';

const ADMIN   = { id: 1, role: 'admin', full_name: 'Админ' };
const NURSE   = { id: 2, role: 'nurse', full_name: 'Медсестра' };
const CASHIER = { id: 3, role: 'cashier', full_name: 'Кассир' };

const H = 3600000, D = 24 * H;
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19) + 'Z';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id,username,password_hash,role,full_name) VALUES
    (1,'a','x','admin','Админ'),(2,'n','x','nurse','Медсестра'),(3,'c','x','cashier','Кассир')`).run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Тестов Тест')").run().lastInsertRowid;
  const wardA = db.prepare("INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('Палата 201','daily',200000)").run().lastInsertRowid;
  const wardV = db.prepare("INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('VIP','daily',600000)").run().lastInsertRowid;
  const bedA = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'A1','free')").run(wardA).lastInsertRowid;
  const bedV = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'V1','free')").run(wardV).lastInsertRowid;
  const adm = admitPatient(db, { patient_id: pid, bed_id: bedA }, NURSE).admission;
  return { db, adm, wardA, wardV, bedA, bedV };
}
const setAdmitted = (db, id, msAgo) => db.prepare('UPDATE admissions SET admitted_at = ? WHERE id = ?').run(isoAgo(msAgo), id);
const openAccLines = (db, id) => db.prepare(
  "SELECT * FROM admission_services WHERE admission_id = ? AND notes LIKE 'ACCOMMODATION%' AND invoice_item_id IS NULL ORDER BY id").all(id);
// Касса: всё невыставленное проживание — в один счёт.
const invoiceOpen = (db, id) => createInvoiceForAdmission(db,
  { admission_id: id, admission_service_ids: openAccLines(db, id).map((l) => l.id) }, CASHIER);

// clinical-inpatient-1 — скидка, о которой договорились, доходит до счёта.
test('скидка на проживание попадает в счёт: 3 сут. × 400 000 со скидкой 50% = 600 000', () => {
  const { db, adm, wardA } = seed();
  db.prepare('UPDATE wards SET price_per_day = 400000 WHERE id = ?').run(wardA);
  setAdmitted(db, adm.id, 3 * D + H);
  setAdmissionDiscount(db, { admission_id: adm.id, percent: 50 }, CASHIER);

  assert.equal(accommodationState(db, { admission_id: adm.id }, NURSE).current.net, 600000, 'карточка: к оплате 600 000');
  const { line } = billAccommodation(db, { admission_id: adm.id }, NURSE);
  assert.equal(line.quantity, 3);
  assert.equal(line.total, 600000);

  const { invoice, items } = invoiceOpen(db, adm.id);
  assert.equal(invoice.total_amount, 600000, 'счёт — на ту сумму, что на карточке, а не 1 200 000');
  assert.equal(items.length, 1);
  assert.equal(items[0].quantity, 3);
  assert.equal(items[0].total, 600000);
  assert.equal(items[0].unit_price, 200000, 'цена за сутки — уже со скидкой');
  assert.equal(items[0].description, 'Проживание в палате', 'у позиции есть название');
  db.close();
});

// clinical-inpatient-2 (1) — charge_amount: всё внесённое проживание, а не одна строка.
test('выписка: charge_amount — сумма ВСЕХ строк проживания (посуточные счета)', () => {
  const { db, adm, wardA } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000 WHERE id = ?').run(wardA);
  for (const days of [1, 2, 3]) {
    setAdmitted(db, adm.id, days * D + H);
    billAccommodation(db, { admission_id: adm.id }, NURSE);
    invoiceOpen(db, adm.id);
  }
  const res = dischargePatient(db, { admission_id: adm.id }, NURSE);
  assert.equal(res.admission.charge_amount, 300000, 'три выставленных дня по 100 000');
  db.close();
});

// clinical-inpatient-2 (2) — после выписки срок не растёт.
test('после выписки проживание считается до даты выписки, а не до сегодня', () => {
  const { db, adm, wardA } = seed();
  db.prepare('UPDATE wards SET price_per_day = 300000 WHERE id = ?').run(wardA);
  setAdmitted(db, adm.id, 12 * D + H);
  dischargePatient(db, { admission_id: adm.id }, NURSE);
  // Выписали 10 дней назад: пролежал двое суток.
  db.prepare('UPDATE admissions SET discharged_at = ? WHERE id = ?').run(isoAgo(10 * D), adm.id);

  const st = accommodationState(db, { admission_id: adm.id }, CASHIER);
  assert.equal(st.stay_units, 2, 'срок — от поступления до выписки');
  const { line } = billAccommodation(db, { admission_id: adm.id }, CASHIER);
  assert.equal(line.quantity, 2, 'внесено двое суток, а не 12');
  assert.equal(line.total, 600000);
  db.close();
});

// clinical-inpatient-4 — ночи в прежней палате считаются по её цене.
test('перевод в дорогую палату не переоценивает ночи, проведённые в прежней', () => {
  const { db, adm, bedV } = seed();
  setAdmitted(db, adm.id, 4 * D + H);
  assert.equal(accommodationState(db, { admission_id: adm.id }, NURSE).current.net, 800000, 'до перевода 4 × 200 000');

  transferAdmission(db, { admission_id: adm.id, to_bed_id: bedV }, NURSE);
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.current.units, 4);
  assert.equal(st.current.net, 800000, 'сразу после перевода — те же 800 000');
  const { line } = billAccommodation(db, { admission_id: adm.id }, NURSE);
  assert.equal(line.quantity, 4);
  assert.equal(line.total, 800000, 'а не 4 × 600 000 = 2 400 000');
  assert.equal(line.unit_price, 200000);

  // Сутки ВПЕРЁД — уже по новой палате: 4 × 200 000 + 1 × 600 000.
  const ahead = billAccommodation(db, { admission_id: adm.id, units: 5 }, NURSE).line;
  assert.equal(ahead.quantity, 5);
  assert.equal(ahead.total, 1400000);
  db.close();
});

test('перевод: срок делится по палатам — 4 сут. по 200 000 и 2 сут. по 600 000', () => {
  const { db, adm, bedV } = seed();
  transferAdmission(db, { admission_id: adm.id, to_bed_id: bedV }, NURSE);
  // Поступил 6 сут. 1 ч назад, переведён 2 сут. назад: 4 сут. 1 ч в 201-й, 2 сут. в VIP.
  setAdmitted(db, adm.id, 6 * D + H);
  db.prepare("UPDATE admission_transfers SET transferred_at = ? WHERE admission_id = ? AND kind = 'transfer'").run(isoAgo(2 * D), adm.id);
  setAdmissionDiscount(db, { admission_id: adm.id, percent: 10 }, CASHIER);

  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.current.units, 6);
  assert.equal(st.current.gross, 4 * 200000 + 2 * 600000);
  assert.equal(st.current.net, 1800000, 'скидка 10% от 2 000 000');

  // Касса вносит сначала 4 суток, потом остальное: каждая часть — по своей палате.
  const first = billAccommodation(db, { admission_id: adm.id, units: 4 }, NURSE).line;
  assert.equal(first.total, 720000, '4 × 200 000 − 10%');
  invoiceOpen(db, adm.id);
  const rest = billAccommodation(db, { admission_id: adm.id }, NURSE).line;
  assert.equal(rest.quantity, 2);
  assert.equal(rest.total, 1080000, '2 × 600 000 − 10%');
  assert.match(rest.notes, /VIP/);
  db.close();
});

// clinical-inpatient-6 — «Из счёта» не даёт выставить те же сутки дважды.
test('строку проживания вынули из счёта и обновили — двое суток выставляются один раз', () => {
  const { db, adm, wardA } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000 WHERE id = ?').run(wardA);
  setAdmitted(db, adm.id, 1 * D + H);
  const day1 = billAccommodation(db, { admission_id: adm.id }, NURSE).line;
  invoiceOpen(db, adm.id);
  setAdmitted(db, adm.id, 2 * D + H);
  billAccommodation(db, { admission_id: adm.id }, NURSE);        // открытая строка за 2-е сутки

  removeAdmissionLineFromInvoice(db, { line_id: day1.id }, CASHIER);
  const st = accommodationState(db, { admission_id: adm.id }, NURSE);
  assert.equal(st.current.units, 2);
  assert.equal(st.stale, true, 'карточка предлагает «Обновить»');

  billAccommodation(db, { admission_id: adm.id }, NURSE);        // «Обновить»
  const open = openAccLines(db, adm.id);
  assert.equal(open.length, 1, 'открытая строка проживания одна');
  assert.equal(open[0].quantity, 2);

  const { invoice, items } = invoiceOpen(db, adm.id);
  assert.equal(items.reduce((n, i) => n + i.quantity, 0), 2, 'за 2 суток — 2 суток, а не 3');
  assert.equal(invoice.total_amount, 200000);
  db.close();
});
