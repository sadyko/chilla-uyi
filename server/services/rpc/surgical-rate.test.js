// SURGICAL_RATE_V1 — хирургическое проживание по единому тарифу.
//
// Клиника берёт с хирургического пациента одну и ту же цену за сутки, в какой
// бы палате он ни лежал. Терапевтические поступления считаются по-прежнему —
// по цене палаты.
//
// Тариф живёт настройкой, а не константой: цены меняются, и менять их должна
// клиника. Ноль значит «не задан» — тогда считаем по палате, как раньше.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient, dischargePatient } from './inpatient.js';
import { computeAccommodation } from './accommodation.js';

const nurse = { id: 2, role: 'nurse', full_name: 'Медсестра' };
const cashier = { id: 3, role: 'cashier', full_name: 'Кассир' };

function seed({ wardDay = 410000, surgical = 200000, pathway = 'surgical', wholeDay = 0 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Мед')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (3,'c','x','cashier','Кас')").run();
  db.prepare('UPDATE inpatient_settings SET surgical_price_per_day = ? WHERE id = 1').run(surgical);
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const wid = db.prepare(
    "INSERT INTO wards (name, billing_mode, price_per_day, price_whole_day) VALUES ('201','daily',?,?)")
    .run(wardDay, wholeDay).lastInsertRowid;
  const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'1','free')").run(wid).lastInsertRowid;
  const a = admitPatient(db, { patient_id: pid, bed_id: bid, pathway,
    whole_ward: wholeDay > 0 }, nurse).admission;
  db.prepare("UPDATE admissions SET admitted_at = datetime('now','-1 days') WHERE id = ?").run(a.id);
  return { db, wid, bid, admId: a.id };
}
const adm = (db, id) => db.prepare('SELECT * FROM admissions WHERE id = ?').get(id);

test('хирургический пациент считается по тарифу, а не по палате', () => {
  const { db, admId } = seed({ wardDay: 410000, surgical: 200000 });
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 200000);
  db.close();
});

// «В какой бы палате ни лежал» — это и есть смысл слова «единый».
test('тариф один и тот же в дорогой и дешёвой палате', () => {
  for (const wardDay of [250000, 410000, 999000]) {
    const { db, admId } = seed({ wardDay, surgical: 200000 });
    assert.equal(computeAccommodation(db, adm(db, admId)).rate, 200000, 'палата по ' + wardDay);
    db.close();
  }
});

test('терапевтическое поступление считается по палате, как и раньше', () => {
  const { db, admId } = seed({ wardDay: 410000, surgical: 200000, pathway: 'therapy' });
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 410000);
  db.close();
});

// Ноль — «тариф не задан», а не «бесплатно». Иначе включение функции состояло
// бы в том, чтобы не забыть ввести цену, а забывчивость обнуляла бы счета.
test('незаданный тариф возвращает к цене палаты', () => {
  const { db, admId } = seed({ wardDay: 410000, surgical: 0 });
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 410000);
  db.close();
});

// Палату целиком выбирают осознанно, с ценой на экране: этот выбор старше.
test('палата целиком старше хирургического тарифа', () => {
  const { db, admId } = seed({ wardDay: 410000, surgical: 200000, wholeDay: 600000 });
  const c = computeAccommodation(db, adm(db, admId));
  assert.equal(c.rate, 600000);
  assert.equal(c.wholeWard, true);
  db.close();
});

test('выписка считает по тому же тарифу, что и смета', () => {
  const { db, admId } = seed({ wardDay: 410000, surgical: 200000 });
  const quoted = computeAccommodation(db, adm(db, admId)).rate;
  const res = dischargePatient(db, { admission_id: admId }, cashier);
  assert.equal(res.rate, quoted, 'смета и выписка не должны расходиться');
  assert.equal(res.rate, 200000);
  db.close();
});

// Тариф меняют в настройках, а не в коде.
test('смена тарифа в настройках меняет расчёт', () => {
  const { db, admId } = seed({ surgical: 200000 });
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 200000);

  db.prepare('UPDATE inpatient_settings SET surgical_price_per_day = 250000 WHERE id = 1').run();
  assert.equal(computeAccommodation(db, adm(db, admId)).rate, 250000);
  db.close();
});
