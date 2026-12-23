// BABY_VITALS_V1 (mig 106) — лист наблюдения ребёнка.
//
// Клетка листа — строка patient_vitals с днём (obs_date) и сменой (shift);
// обычные замеры живут в той же таблице без них и ничем не ограничены.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Взрослый'),(2,'Ребёнок')").run();
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('106: колонки листа на месте, госпитализация не тронута', () => {
  const db = fresh();
  for (const c of ['pain_score', 'obs_date', 'shift']) assert.ok(columns(db, 'patient_vitals').includes(c), c);
  // Ребёнок — пациент своей госпитализации: отдельной ссылки на него у неё нет.
  assert.ok(!columns(db, 'admissions').includes('baby_patient_id'));
  db.close();
});

test('106: боль — только 0–10, смена — только day/night', () => {
  const db = fresh();
  const ins = db.prepare('INSERT INTO patient_vitals (patient_id, pain_score, obs_date, shift) VALUES (2, ?, ?, ?)');
  ins.run(0, '2026-11-06', 'day');
  ins.run(10, '2026-11-06', 'night');
  assert.throws(() => ins.run(11, '2026-11-07', 'day'), /CHECK/);
  assert.throws(() => ins.run(-1, '2026-11-07', 'day'), /CHECK/);
  assert.throws(() => ins.run(3, '2026-11-07', 'evening'), /CHECK/);
  db.close();
});

test('106: одна запись на клетку листа; обычных замеров — сколько угодно', () => {
  const db = fresh();
  const cell = db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (2, 140, '2026-11-06', 'day')");
  cell.run();
  assert.throws(() => cell.run(), /UNIQUE/);
  // Другая смена того же дня и тот же день у другого пациента — отдельные клетки.
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (2, 136, '2026-11-06', 'night')").run();
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (1, 72, '2026-11-06', 'day')").run();
  // Обычные замеры (obs_date NULL) индексом не ограничены.
  const plain = db.prepare('INSERT INTO patient_vitals (patient_id, pulse_bpm) VALUES (1, 72)');
  plain.run(); plain.run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_vitals').get().n, 5);
  db.close();
});
