// server/services/rpc/admission-baby.test.js
// BABY_VITALS_V1 — лист наблюдения ребёнка в карточке его койки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { saveBabyVitals, loadBabySheet } from './admission-baby.js';

const ADMIN = { id: 1, role: 'admin' };
const NURSE = { id: 2, role: 'nurse' };
const CASHIER = { id: 4, role: 'cashier' };

// Даты считаем от «сейчас»: сервер сверяет день наблюдения с сегодняшним.
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const ADMITTED = day(-3) + 'T05:00:00Z';
const BABY = 2, MOTHER = 1;

// Госпитализация 1 — младенец (пациент 2), госпитализация 2 — взрослая (пациент 1).
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'n','x','nurse','Каримова Нигора','',1),(4,'c','x','cashier','Кассир','',1)`).run();
  db.prepare(`INSERT INTO patients (id, full_name, date_of_birth, gender) VALUES
    (1,'Алиева Мадина','1998-04-02','female'),(2,'Алиев Малыш',?,'male')`).run(day(-3));
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES
    (1,2,'therapy',?,'active'),(2,1,'therapy',?,'active')`).run(ADMITTED, ADMITTED);
  return db;
}
const adm = (db, id = 1) => db.prepare('SELECT id, patient_id, admitted_at, status FROM admissions WHERE id = ?').get(id);
const vitalsCount = (db) => db.prepare('SELECT COUNT(*) n FROM patient_vitals').get().n;

test('запись: новая клетка листа — в карте пациента этой госпитализации', () => {
  const db = seed();
  const row = saveBabyVitals(db, {
    admission_id: 1, obs_date: day(0), shift: 'day',
    temp_c: 36.6, bp_sys: 70, bp_dia: 45, pulse_bpm: 140, resp_rate: 44, spo2: 98, weight_g: 3250, pain_score: 0,
    notes: '  спит  ',
  }, NURSE);
  assert.equal(row.obs_date, day(0));
  assert.equal(row.shift, 'day');
  assert.equal(row.temp_c, 36.6);
  assert.equal(row.bp_sys, 70);
  assert.equal(row.bp_dia, 45);
  assert.equal(row.pulse_bpm, 140);
  assert.equal(row.resp_rate, 44);
  assert.equal(row.spo2, 98);
  assert.equal(row.weight_kg, 3.25);        // вводят в граммах, хранится в килограммах
  assert.equal(row.pain_score, 0);
  assert.equal(row.notes, 'спит');
  assert.equal(row.recorded_by_name, 'Каримова Нигора');
  assert.equal(db.prepare('SELECT patient_id p FROM patient_vitals WHERE id = ?').get(row.id).p, BABY);
});

test('запись: повторное сохранение клетки заменяет её целиком', () => {
  const db = seed();
  const cell = { admission_id: 1, obs_date: day(0), shift: 'day' };
  saveBabyVitals(db, { ...cell, temp_c: 36.6, pulse_bpm: 140, notes: 'первая' }, NURSE);
  const row = saveBabyVitals(db, { ...cell, temp_c: 37.9 }, ADMIN);
  assert.equal(vitalsCount(db), 1);
  assert.equal(row.temp_c, 37.9);
  assert.equal(row.pulse_bpm, null);        // не передали — значит, очистили
  assert.equal(row.notes, null);
  assert.equal(row.recorded_by_name, 'Админ');
});

test('запись: день и ночь одного дня — разные клетки', () => {
  const db = seed();
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', pulse_bpm: 140 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'night', pulse_bpm: 136 }, NURSE);
  assert.equal(vitalsCount(db), 2);
});

test('запись: пустое сохранение удаляет клетку, а пустую новую не создаёт', () => {
  const db = seed();
  const cell = { admission_id: 1, obs_date: day(0), shift: 'day' };
  saveBabyVitals(db, { ...cell, temp_c: 36.6 }, NURSE);
  assert.deepEqual(saveBabyVitals(db, cell, NURSE), { deleted: true, obs_date: day(0), shift: 'day' });
  assert.equal(vitalsCount(db), 0);
  assert.throws(() => saveBabyVitals(db, { ...cell, shift: 'night' }, NURSE), /хотя бы один показатель/);
  // Заметка без показателей клеткой не считается.
  assert.throws(() => saveBabyVitals(db, { ...cell, shift: 'night', notes: 'спит' }, NURSE), /хотя бы один показатель/);
  assert.equal(vitalsCount(db), 0);
});

test('запись: отказы', () => {
  const db = seed();
  const base = { admission_id: 1, obs_date: day(0), shift: 'day', temp_c: 36.6 };
  assert.throws(() => saveBabyVitals(db, base, CASHIER), /not allowed/);
  assert.throws(() => saveBabyVitals(db, { ...base, admission_id: 99 }, NURSE), /Госпитализация не найдена/);
  assert.throws(() => saveBabyVitals(db, { ...base, admission_id: 'x' }, NURSE), /positive integer/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: '06.11.2026' }, NURSE), /YYYY-MM-DD/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: '2026-02-31' }, NURSE), /YYYY-MM-DD/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: day(-10) }, NURSE), /раньше поступления/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: day(3) }, NURSE), /в будущем/);
  assert.throws(() => saveBabyVitals(db, { ...base, shift: 'evening' }, NURSE), /shift/);
  assert.throws(() => saveBabyVitals(db, { ...base, temp_c: 366 }, NURSE), /temp_c/);          // опечатка: 36.6 без точки
  assert.throws(() => saveBabyVitals(db, { ...base, temp_c: '36.6' }, NURSE), /must be a number/);
  assert.throws(() => saveBabyVitals(db, { ...base, pulse_bpm: 140.5 }, NURSE), /whole number/);
  assert.throws(() => saveBabyVitals(db, { ...base, pain_score: 11 }, NURSE), /pain_score/);
  assert.throws(() => saveBabyVitals(db, { ...base, weight_g: 3.25 }, NURSE), /whole number/);   // граммы, не килограммы
  assert.throws(() => saveBabyVitals(db, { ...base, notes: 'x'.repeat(2001) }, NURSE), /too long/);
  assert.throws(() => saveBabyVitals(db, { ...base, notes: 5 }, NURSE), /must be a string/);
  assert.equal(vitalsCount(db), 0);
});

test('лист: только клетки этой госпитализации, по порядку дней и смен', () => {
  const db = seed();
  assert.deepEqual(loadBabySheet(db, adm(db)), []);

  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'night', pulse_bpm: 136 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', pulse_bpm: 140 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(-1), shift: 'night', pulse_bpm: 150 }, NURSE);
  // В лист не попадают: обычный замер (не клетка) и клетка давней госпитализации.
  db.prepare('INSERT INTO patient_vitals (patient_id, pulse_bpm) VALUES (?, 120)').run(BABY);
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (?, 130, '2020-01-01', 'day')").run(BABY);

  const sheet = loadBabySheet(db, adm(db));
  assert.deepEqual(sheet.map((c) => [c.obs_date, c.shift, c.pulse_bpm]),
    [[day(-1), 'night', 150], [day(0), 'day', 140], [day(0), 'night', 136]]);
  assert.equal(sheet[0].recorded_by_name, 'Каримова Нигора');
});

test('лист у каждого пациента свой', () => {
  const db = seed();
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', pulse_bpm: 140 }, NURSE);
  // Возраст сервер не проверяет: клетка пишется пациенту той госпитализации, которую назвали.
  saveBabyVitals(db, { admission_id: 2, obs_date: day(0), shift: 'day', pulse_bpm: 72 }, NURSE);
  assert.deepEqual(loadBabySheet(db, adm(db, 1)).map((c) => c.pulse_bpm), [140]);
  assert.deepEqual(loadBabySheet(db, adm(db, 2)).map((c) => c.pulse_bpm), [72]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_vitals WHERE patient_id = ?').get(MOTHER).n, 1);
});
