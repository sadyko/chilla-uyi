// server/services/rpc/admission-health.test.js
// ADMISSION_HEALTH_V1 — «Здоровье пациента» в карточке койки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admissionHealth, updateAdmissionHealth } from './admission-health.js';

const ADMIN = { id: 1, role: 'admin' };
const NURSE = { id: 2, role: 'nurse' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'n','x','nurse','Сестра','',1),(3,'d','x','doctor','Хирург Иванов','Хирург',1),
    (4,'c','x','cashier','Кассир','',1)`).run();
  db.prepare("INSERT INTO patients (id, full_name, date_of_birth, gender, allergies) VALUES (1,'Пациент А','1980-05-01','male','Пенициллин')").run();
  db.prepare("INSERT INTO admissions (id, patient_id, doctor_id, pathway, admitted_at, status) VALUES (1,1,3,'surgical','2026-10-24T05:00:00Z','active')").run();
  db.prepare("INSERT INTO admissions (id, patient_id, pathway, admission_diagnosis, admitted_at, discharged_at, status) VALUES (2,1,'therapy','Пневмония','2026-03-01T05:00:00Z','2026-03-08T05:00:00Z','discharged')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (1,'ОАК',50000)").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,'2026-10-20T08:00:00Z','arrived'),(2,1,'2026-10-21T08:00:00Z','cancelled')").run();
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id) VALUES (1,1,1)").run();
  db.prepare(`INSERT INTO lab_results (visit_service_id, parameter, value, unit, flag) VALUES
    (1,'Гемоглобин','98','г/л','low'),(1,'Лейкоциты','6.1','10^9/л','normal')`).run();
  db.prepare("INSERT INTO patient_vitals (patient_id, bp_sys, bp_dia, pulse_bpm, recorded_by, recorded_at) VALUES (1,150,95,88,2,'2026-10-25T06:00:00Z')").run();
  db.prepare("INSERT INTO admission_prescriptions (admission_id, patient_id, name, dose, freq, active) VALUES (1,1,'Цефтриаксон','1 г','2 р/д',1)").run();
  return db;
}

test('сводка: пациент, госпитализация, показатели, анализы, история', () => {
  const db = seed();
  const r = admissionHealth(db, { admission_id: 1 }, NURSE);
  assert.equal(r.patient.allergies, 'Пенициллин');
  assert.equal(r.admission.doctor_name, 'Хирург Иванов');
  assert.equal(r.vitals[0].bp_sys, 150);
  assert.equal(r.vitals[0].recorded_by_name, 'Сестра');
  assert.equal(r.prescriptions[0].name, 'Цефтриаксон');
  assert.equal(r.labs.length, 1);
  assert.equal(r.labs[0].n, 2);
  assert.equal(r.labs[0].abnormal, 1);
  assert.equal(r.labs[0].results.length, 2);
  // Отменённый визит в историю не попадает.
  assert.equal(r.visits_total, 1);
  assert.deepEqual(r.visits[0].services, ['ОАК']);
  // Текущая госпитализация не дублируется в «прошлых».
  assert.deepEqual(r.admissions.map((a) => a.id), [2]);
});

test('доступ: медданные — только тем, кто работает у койки', () => {
  const db = seed();
  assert.throws(() => admissionHealth(db, { admission_id: 1 }, { id: 4, role: 'cashier' }), /not allowed/);
  assert.throws(() => admissionHealth(db, { admission_id: 99 }, ADMIN), /не найдена/);
  assert.throws(() => admissionHealth(db, { admission_id: 'x' }, ADMIN), /positive integer/);
});

test('правка: жалобы и диагноз — в госпитализацию, аллергии и группа крови — в карту пациента', () => {
  const db = seed();
  updateAdmissionHealth(db, { admission_id: 1, chief_complaint: ' Боль в животе ', admission_diagnosis: 'K35.8 Аппендицит',
    allergies: 'Пенициллин, йод', blood_type: 'A+' }, NURSE);
  const a = db.prepare('SELECT chief_complaint, admission_diagnosis FROM admissions WHERE id = 1').get();
  assert.deepEqual(a, { chief_complaint: 'Боль в животе', admission_diagnosis: 'K35.8 Аппендицит' });
  const p = db.prepare('SELECT allergies, blood_type, chronic_conditions FROM patients WHERE id = 1').get();
  assert.equal(p.allergies, 'Пенициллин, йод');
  assert.equal(p.blood_type, 'A+');
  assert.equal(p.chronic_conditions, '');   // не передавали — не тронуто
});

test('правка: неверные значения и чужие роли отклоняются', () => {
  const db = seed();
  assert.throws(() => updateAdmissionHealth(db, { admission_id: 1, blood_type: 'Z+' }, ADMIN), /группа крови/);
  assert.throws(() => updateAdmissionHealth(db, { admission_id: 1 }, ADMIN), /Нечего сохранять/);
  assert.throws(() => updateAdmissionHealth(db, { admission_id: 1, allergies: 5 }, ADMIN), /must be a string/);
  assert.throws(() => updateAdmissionHealth(db, { admission_id: 1, allergies: 'x' }, { id: 4, role: 'cashier' }), /not allowed/);
});

// BABY_VITALS_V1
test('лист наблюдения: клетки отдаются отдельно и не попадают в обычные показатели', () => {
  const db = seed();
  assert.deepEqual(admissionHealth(db, { admission_id: 1 }, NURSE).baby_sheet, []);

  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift, recorded_by) VALUES (1, 140, '2026-10-25', 'day', 2)").run();
  const r = admissionHealth(db, { admission_id: 1 }, NURSE);
  assert.deepEqual(r.baby_sheet.map((c) => [c.obs_date, c.shift, c.pulse_bpm, c.recorded_by_name]),
    [['2026-10-25', 'day', 140, 'Сестра']]);
  // Обычная карточка показателей — как была: в ней только обычный замер, хотя
  // клетка листа записана позже него.
  assert.equal(r.vitals.length, 1);
  assert.equal(r.vitals[0].bp_sys, 150);
});
