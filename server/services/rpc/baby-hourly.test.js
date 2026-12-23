// server/services/rpc/baby-hourly.test.js
// BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { addDays } from '../../../public/js/shared/baby-sheet.js';
import { babyHourly, saveBabyHourly } from './baby-hourly.js';

const ADMIN = { id: 1, role: 'admin' };
const NURSE = { id: 2, role: 'nurse' };
const NIGHT = { id: 3, role: 'nurse' };
const CASHIER = { id: 4, role: 'cashier' };
const HELPER = { id: 5, role: 'cashier', extra_roles: ['nurse'] };   // кассир с дополнительной ролью сестры

const MOM = 1, BABY = 2, BABY2 = 3;
const BABY_ADM = 1, BABY2_ADM = 2;

// Дни считаем от сегодняшнего: сервер не принимает записи раньше поступления и из будущего.
const TODAY = new Date().toISOString().slice(0, 10);   // по UTC, как считает сервер
const ADMIT_DAY = addDays(TODAY, -2);
const DAY2 = addDays(TODAY, -1);

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'n','x','nurse','Каримова Нигора','',1),(3,'n2','x','nurse','Саидова Демия','',1),
    (4,'c','x','cashier','Кассир','',1),(5,'h','x','cashier','Помощник','',1)`).run();
  db.prepare(`INSERT INTO patients (id, mrn, full_name, date_of_birth, gender) VALUES
    (1,'P-MOM','Алиева Мадина Рустамовна','1998-04-02','female'),
    (2,'P-BABY','Алиев Малыш',?,'male'),
    (3,'P-BABY2','Юсупова Малышка',?,'female')`).run(addDays(TODAY, -5), addDays(TODAY, -4));
  db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent')").run(MOM, BABY);
  const ward = db.prepare("INSERT INTO wards (name) VALUES ('201')").run().lastInsertRowid;
  const bed = db.prepare("INSERT INTO beds (code, ward_id) VALUES ('1', ?)").run(ward).lastInsertRowid;
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status, bed_id, ward_id) VALUES
    (1,2,'therapy',?,'active',?,?),
    (2,3,'therapy',?,'active',NULL,NULL)`).run(ADMIT_DAY + 'T05:00:00Z', bed, ward, ADMIT_DAY + 'T06:00:00Z');
  return db;
}
const rows = (db) => db.prepare('SELECT admission_id, obs_date, hour, data, recorded_by FROM baby_hourly_obs ORDER BY obs_date, hour')
  .all().map((r) => ({ ...r, data: JSON.parse(r.data) }));
const refused = (fn, re, status = 400) => assert.throws(fn, (e) => { assert.match(e.message, re); assert.equal(e.status, status); return true; });

test('чтение: листа ещё нет — пустой список и то, что лист берёт из системы', () => {
  const db = seed();
  const r = babyHourly(db, { admission_id: BABY_ADM }, NURSE);
  assert.deepEqual(r.cells, []);
  assert.equal(r.context.patient_name, 'Алиев Малыш');
  assert.equal(r.context.birth_date, addDays(TODAY, -5));
  assert.equal(r.context.mother_name, 'Алиева Мадина Рустамовна');
  assert.equal(r.context.admitted_at, ADMIT_DAY + 'T05:00:00Z');
  assert.equal(r.context.ward, '201');
  assert.equal(r.context.bed, '1');
  // Мать не привязана — имени нет, остальное на месте.
  assert.equal(babyHourly(db, { admission_id: BABY2_ADM }, NURSE).context.mother_name, null);
});

test('запись часа: сохраняется только то, что знает лист, с автором', () => {
  const db = seed();
  const saved = saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9,
    data: { weight_g: 3250, breast: true, formula_ml: '30', temp_c: '36,6', urine: true, stool: false, extra: 'x' } }, NURSE);
  assert.equal(saved.obs_date, DAY2);
  assert.equal(saved.hour, 9);
  assert.deepEqual(saved.data, { weight_g: 3250, breast: true, formula_ml: 30, temp_c: 36.6, urine: true });
  assert.equal(saved.recorded_by_name, 'Каримова Нигора');
  assert.match(saved.recorded_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(rows(db), [{ admission_id: BABY_ADM, obs_date: DAY2, hour: 9, recorded_by: NURSE.id,
    data: { weight_g: 3250, breast: true, formula_ml: 30, temp_c: 36.6, urine: true } }]);
});

test('повторная запись того же часа заменяет его целиком', () => {
  const db = seed();
  saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: { temp_c: 37.9, urine: true, diaper: true } }, NURSE);
  const again = saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: { temp_c: 36.8, stool: true } }, NIGHT);
  assert.deepEqual(again.data, { temp_c: 36.8, stool: true }, 'снятая галочка исчезла');
  assert.equal(again.recorded_by_name, 'Саидова Демия');
  assert.equal(rows(db).length, 1);
});

test('разные часы, дни и дети — отдельные записи; читается только эта госпитализация, по порядку', () => {
  const db = seed();
  const put = (adm, day, hour, data, who = NURSE) => saveBabyHourly(db, { admission_id: adm, obs_date: day, hour, data }, who);
  put(BABY_ADM, DAY2, 23, { diaper: true });
  put(BABY_ADM, DAY2, 8, { temp_c: 36.6 });
  put(BABY_ADM, TODAY, 0, { breast: true }, NIGHT);     // полночь — уже следующий календарный день
  put(BABY_ADM, ADMIT_DAY, 14, { weight_g: 3200 });
  put(BABY2_ADM, DAY2, 8, { temp_c: 37.2 });
  const r = babyHourly(db, { admission_id: BABY_ADM }, ADMIN);
  assert.deepEqual(r.cells.map((c) => [c.obs_date, c.hour]), [[ADMIT_DAY, 14], [DAY2, 8], [DAY2, 23], [TODAY, 0]]);
  assert.deepEqual(r.cells[3].data, { breast: true });
  assert.equal(r.cells[3].recorded_by_name, 'Саидова Демия');
  assert.equal(babyHourly(db, { admission_id: BABY2_ADM }, ADMIN).cells.length, 1);
});

test('пустая запись поверх существующей удаляет её; новую пустую не создать', () => {
  const db = seed();
  refused(() => saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: {} }, NURSE), /Заполните хотя бы одно поле/);
  refused(() => saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: { urine: false, temp_c: '' } }, NURSE), /Заполните хотя бы одно поле/);
  saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: { urine: true } }, NURSE);
  assert.deepEqual(saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: {} }, NURSE),
    { deleted: true, obs_date: DAY2, hour: 9 });
  assert.deepEqual(rows(db), []);
});

test('отказы: значения проверяет и сервер', () => {
  const db = seed();
  const put = (data) => () => saveBabyHourly(db, { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data }, NURSE);
  refused(put({ temp_c: 366 }), /Температура, °C: допустимо 30–43/);
  refused(put({ weight_g: 3250.5 }), /Вес ребёнка, г: нужно целое число/);
  refused(put({ formula_ml: 'много' }), /Кормление смесью, мл: нужно число/);
  refused(put({ urine: 'да' }), /Моча: недопустимое значение/);
  assert.deepEqual(rows(db), [], 'при отказе ничего не записано');
});

test('отказы: день и час', () => {
  const db = seed();
  const put = (obs_date, hour) => () => saveBabyHourly(db, { admission_id: BABY_ADM, obs_date, hour, data: { urine: true } }, NURSE);
  refused(put('06.11.2026', 9), /obs_date/);
  refused(put('2026-02-31', 9), /obs_date/);
  refused(put(undefined, 9), /obs_date/);
  refused(put(DAY2, 24), /hour/);
  refused(put(DAY2, -1), /hour/);
  refused(put(DAY2, 9.5), /hour/);
  refused(put(DAY2, '9'), /hour/);
  refused(put(addDays(ADMIT_DAY, -2), 9), /раньше поступления/);
  refused(put(addDays(TODAY, 2), 9), /в будущем/);
  // Сутки запаса в обе стороны: местный календарь клиники расходится с UTC.
  put(addDays(ADMIT_DAY, -1), 23)();
  put(addDays(TODAY, 1), 0)();
  assert.equal(rows(db).length, 2);
});

test('отказы: госпитализация и права', () => {
  const db = seed();
  const args = { admission_id: BABY_ADM, obs_date: DAY2, hour: 9, data: { urine: true } };
  refused(() => saveBabyHourly(db, { ...args, admission_id: 99 }, NURSE), /не найдена/, 404);
  refused(() => saveBabyHourly(db, { ...args, admission_id: 'x' }, NURSE), /admission_id/);
  refused(() => babyHourly(db, { admission_id: 99 }, NURSE), /не найдена/, 404);
  refused(() => saveBabyHourly(db, args, CASHIER), /not allowed/, 403);
  refused(() => babyHourly(db, { admission_id: BABY_ADM }, CASHIER), /not allowed/, 403);
  refused(() => babyHourly(db, { admission_id: BABY_ADM }, null), /not allowed/, 403);
  // Дополнительная роль сестры даёт доступ.
  saveBabyHourly(db, args, HELPER);
  assert.equal(babyHourly(db, { admission_id: BABY_ADM }, HELPER).cells.length, 1);
});

test('испорченная запись в базе не роняет чтение листа', () => {
  const db = seed();
  db.prepare("INSERT INTO baby_hourly_obs (admission_id, obs_date, hour, data) VALUES (?, ?, 9, 'не json')").run(BABY_ADM, DAY2);
  const r = babyHourly(db, { admission_id: BABY_ADM }, NURSE);
  assert.deepEqual(r.cells[0].data, {});
});
