// WARD_DECIDES_V1 — койка стоит столько, сколько палата.
//
// Прежде у койки была своя цена, а палата служила запасным вариантом
// («0 = use ward»). Гибкости это не давало, зато давало тихие расхождения:
// форма добавления койки показывала пустое поле цены, его заполняли, и койка
// начинала стоить не то, что палата. На боевой базе палата 304 стоила 400 000
// в сутки, а две её койки молча считались по 360 000 — никто этого не выбирал.
//
// Здесь закрепляется новое правило целиком: цену и режим начисления решает
// палата, а собственные значения койки не влияют ни на что — даже если они
// остались в базе от старых настроек.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient } from './inpatient.js';
import { computeAccommodation } from './accommodation.js';

const NURSE = { id: 2, role: 'nurse', full_name: 'Медсестра' };

function seed({ mode = 'daily', wardDay = 400000, wardHour = 0, daysAgo = 1 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'n','x','nurse','Медсестра')").run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const wid = db.prepare(
    "INSERT INTO wards (name, type, billing_mode, price_per_day, price_per_hour) VALUES ('304','general',?,?,?)")
    .run(mode, wardDay, wardHour).lastInsertRowid;
  const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,'1','free')").run(wid).lastInsertRowid;
  const adm = admitPatient(db, { patient_id: pid, bed_id: bid }, NURSE).admission;
  db.prepare("UPDATE admissions SET admitted_at = datetime('now', ?) WHERE id = ?").run('-' + daysAgo + ' days', adm.id);
  return { db, wid, bid, adm: db.prepare('SELECT * FROM admissions WHERE id = ?').get(adm.id) };
}

test('койка без собственной цены считается по палате', () => {
  const { db, adm } = seed({ wardDay: 400000, daysAgo: 1 });
  const a = computeAccommodation(db, adm);
  assert.equal(a.rate, 400000);
  assert.equal(a.mode, 'daily');
  db.close();
});

// Главное, ради чего правило и меняли.
test('оставшаяся от старых настроек цена койки НЕ применяется', () => {
  const { db, bid, adm } = seed({ wardDay: 400000, daysAgo: 1 });
  // Ровно ситуация палаты 304: у койки в базе лежит 360 000.
  db.prepare('UPDATE beds SET price_per_day = 360000 WHERE id = ?').run(bid);

  assert.equal(computeAccommodation(db, adm).rate, 400000,
    'палата сказала 400 000 — значит 400 000, что бы ни лежало у койки');
  db.close();
});

test('то же и для почасовой палаты', () => {
  const { db, bid, adm } = seed({ mode: 'hourly', wardDay: 0, wardHour: 50000 });
  db.prepare('UPDATE beds SET price_per_hour = 12000 WHERE id = ?').run(bid);

  const a = computeAccommodation(db, adm);
  assert.equal(a.mode, 'hourly');
  assert.equal(a.rate, 50000);
  db.close();
});

// Сколько коек ни заведи — все по цене палаты. Это дословно то, о чём просили.
test('все койки палаты стоят одинаково, сколько бы их ни добавили', () => {
  const { db, wid, adm } = seed({ wardDay: 250000 });
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Второй')").run().lastInsertRowid;
  const rates = [computeAccommodation(db, adm).rate];
  for (const code of ['2', '3', '4', '5']) {
    const bid = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?,?,'free')").run(wid, code).lastInsertRowid;
    const a2 = admitPatient(db, { patient_id: pid, bed_id: bid }, NURSE).admission;
    db.prepare("UPDATE admissions SET admitted_at = datetime('now','-1 days') WHERE id = ?").run(a2.id);
    rates.push(computeAccommodation(db, db.prepare('SELECT * FROM admissions WHERE id = ?').get(a2.id)).rate);
    db.prepare("UPDATE admissions SET status='discharged' WHERE id = ?").run(a2.id);
  }
  assert.deepEqual(rates, [250000, 250000, 250000, 250000, 250000]);
  db.close();
});

test('палата без цены не создаёт начислений', () => {
  const { db, bid, adm } = seed({ wardDay: 0 });
  // Даже если у койки что-то лежит — палата не тарифицирована, брать нечего.
  db.prepare('UPDATE beds SET price_per_day = 999000 WHERE id = ?').run(bid);
  assert.equal(computeAccommodation(db, adm).rate, 0);
  db.close();
});
