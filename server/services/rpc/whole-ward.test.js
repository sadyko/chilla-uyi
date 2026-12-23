// WHOLE_WARD_V1 — пациент забирает палату себе одному.
//
// Клиника берёт одну цену за койку в общей палате и ДРУГУЮ, когда палату
// занимают целиком. Это отдельный тариф, а не число коек × цену койки: палата
// на две койки по 410 000 «целиком» может стоить 600 000.
//
// Проверяется не «флаг сохранился», а три обещания, каждое из которых стоит
// денег или скандала у стойки:
//   • счёт считается по тарифу «целиком»;
//   • в занятую целиком палату НИКОГО больше не кладут — за это и платят;
//   • нельзя занять целиком палату, в которой уже кто-то лежит.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient, dischargePatient } from './inpatient.js';
import { computeAccommodation } from './accommodation.js';

const nurse = { id: 2, role: 'nurse', full_name: 'Медсестра' };
const cashier = { id: 3, role: 'cashier', full_name: 'Кассир' };

function seed({ perBed = 410000, whole = 600000, mode = 'daily', beds = 2 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Мед')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (3,'c','x','cashier','Кас')").run();
  const wid = db.prepare(
    `INSERT INTO wards (name, billing_mode, price_per_day, price_whole_day, price_per_hour, price_whole_hour)
     VALUES ('202', ?, ?, ?, ?, ?)`)
    .run(mode, mode === 'daily' ? perBed : 0, mode === 'daily' ? whole : 0,
         mode === 'hourly' ? perBed : 0, mode === 'hourly' ? whole : 0).lastInsertRowid;
  const bedIds = [];
  for (let i = 1; i <= beds; i++) {
    bedIds.push(db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,?,'free')").run(wid, String(i)).lastInsertRowid);
  }
  const pat = (name) => db.prepare('INSERT INTO patients (full_name) VALUES (?)').run(name).lastInsertRowid;
  return { db, wid, bedIds, pat };
}

const stayDays = (db, id, n) =>
  db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + n + ' days', id);
const admissionOf = (db, id) => db.prepare('SELECT * FROM admissions WHERE id = ?').get(id);

test('обычное поступление считается по койке', () => {
  const { db, bedIds, pat } = seed();
  const { admission } = admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0] }, nurse);
  stayDays(db, admission.id, 1);

  const a = computeAccommodation(db, admissionOf(db, admission.id));
  assert.equal(a.rate, 410000);
  assert.equal(a.wholeWard, false);
  db.close();
});

test('палата целиком считается по своему тарифу, а не по числу коек', () => {
  const { db, bedIds, pat } = seed({ perBed: 410000, whole: 600000, beds: 2 });
  const { admission } = admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse);
  stayDays(db, admission.id, 1);

  const a = computeAccommodation(db, admissionOf(db, admission.id));
  assert.equal(a.rate, 600000, 'не 820 000 и не 410 000 — отдельный тариф палаты');
  assert.equal(a.wholeWard, true);
  db.close();
});

// За это и платят: палата занята целиком — значит целиком.
test('в занятую целиком палату больше никого не кладут', () => {
  const { db, bedIds, pat } = seed();
  admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse);

  assert.throws(
    () => admitPatient(db, { patient_id: pat('Второй'), bed_id: bedIds[1] }, nurse),
    /целиком/i);
  db.close();
});

test('нельзя занять целиком палату, где уже кто-то лежит', () => {
  const { db, bedIds, pat } = seed();
  admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0] }, nurse);

  assert.throws(
    () => admitPatient(db, { patient_id: pat('Второй'), bed_id: bedIds[1], whole_ward: true }, nurse),
    /не свободна|занят/i);
  db.close();
});

// Положить на всю палату, не зная её цены, — значит выставить счёт наугад.
test('без тарифа «целиком» палату целиком не занять', () => {
  const { db, bedIds, pat } = seed({ perBed: 410000, whole: 0 });

  assert.throws(
    () => admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse),
    /тариф|цена/i);
  db.close();
});

test('после выписки палата снова свободна для всех', () => {
  const { db, bedIds, pat } = seed();
  const { admission } = admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse);
  dischargePatient(db, { admission_id: admission.id }, cashier);

  const second = admitPatient(db, { patient_id: pat('Второй'), bed_id: bedIds[1] }, nurse);
  assert.ok(second.admission.id, 'выписали — палата снова общая');
  db.close();
});

test('обычное поступление в свободную палату по-прежнему проходит', () => {
  const { db, bedIds, pat } = seed();
  admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0] }, nurse);
  const second = admitPatient(db, { patient_id: pat('Второй'), bed_id: bedIds[1] }, nurse);
  assert.ok(second.admission.id, 'две койки — два пациента, как и было');
  db.close();
});

test('почасовая палата целиком берёт часовой тариф', () => {
  const { db, bedIds, pat } = seed({ mode: 'hourly', perBed: 50000, whole: 70000 });
  const { admission } = admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse);

  const a = computeAccommodation(db, admissionOf(db, admission.id));
  assert.equal(a.mode, 'hourly');
  assert.equal(a.rate, 70000);
  db.close();
});

test('выписка считает по тому же тарифу, что и смета', () => {
  const { db, bedIds, pat } = seed({ perBed: 410000, whole: 600000 });
  const { admission } = admitPatient(db, { patient_id: pat('Первый'), bed_id: bedIds[0], whole_ward: true }, nurse);
  stayDays(db, admission.id, 1);

  const quoted = computeAccommodation(db, admissionOf(db, admission.id)).rate;
  const res = dischargePatient(db, { admission_id: admission.id }, cashier);
  assert.equal(res.rate, quoted, 'смета и выписка не должны расходиться в цене');
  assert.equal(res.rate, 600000);
  db.close();
});
