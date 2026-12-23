// server/services/rpc/admission-forms.test.js
// ADMISSION_FORMS_V1 — документы госпитализации: справка ребёнка и чек-лист матери.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admissionForms, saveAdmissionForm } from './admission-forms.js';

const ADMIN = { id: 1, role: 'admin' };
const NURSE = { id: 2, role: 'nurse' };
const CASHIER = { id: 4, role: 'cashier' };
const HELPER = { id: 5, role: 'cashier', extra_roles: ['nurse'] };   // кассир с дополнительной ролью сестры

const MOM = 1, BABY = 2, DAD = 3, BABY2 = 4;
const BABY_ADM = 1, MOM_ADM = 2, BABY2_ADM = 3;

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'n','x','nurse','Каримова Нигора','',1),
    (4,'c','x','cashier','Кассир','',1),(5,'h','x','cashier','Помощник','',1)`).run();
  db.prepare(`INSERT INTO patients (id, mrn, full_name, date_of_birth, gender) VALUES
    (1,'P-MOM','Алиева Мадина Рустамовна','1998-04-02','female'),
    (2,'P-BABY','Алиев Малыш','2026-11-01','male'),
    (3,'P-DAD','Алиев Рустам','1994-01-20','male'),
    (4,'P-BABY2','Юсупова Малышка','2026-11-02','female')`).run();
  const ward = db.prepare("INSERT INTO wards (name) VALUES ('201')").run().lastInsertRowid;
  const bed = db.prepare("INSERT INTO beds (code, ward_id) VALUES ('1', ?)").run(ward).lastInsertRowid;
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status, bed_id, ward_id) VALUES
    (1,2,'therapy','2026-11-06T05:00:00Z','active',?,?),
    (2,1,'therapy','2026-11-06T05:00:00Z','active',NULL,NULL),
    (3,4,'therapy','2026-11-06T06:00:00Z','active',NULL,NULL)`).run(bed, ward);
  return db;
}
// Связь «родитель — ребёнок» лежит меньшим id вперёд (shared/mother-link.js).
const link = (db, parentId, childId) => (parentId < childId
  ? db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent')").run(parentId, childId)
  : db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'child')").run(childId, parentId));

const BABY_DATA = { weight_g: 3250, length_cm: 51, head_cm: 34.5, chest_cm: 33, temp_c: 36.6, bilirubin: 120,
  last_feed_time: '14:30', feed_type: 'breast', last_urine_time: '13:10', last_stool_time: '09:00' };

test('чтение: пока документа нет — пустой список и всё, что система знает сама', () => {
  const db = seed();
  link(db, MOM, BABY);
  const r = admissionForms(db, { admission_id: BABY_ADM }, NURSE);
  assert.deepEqual(r.forms, []);
  assert.equal(r.context.patient_name, 'Алиев Малыш');
  assert.equal(r.context.birth_date, '2026-11-01');
  assert.equal(r.context.gender, 'male');
  assert.equal(r.context.mother_name, 'Алиева Мадина Рустамовна');
  assert.equal(r.context.admitted_at, '2026-11-06T05:00:00Z');
  assert.equal(r.context.discharged_at, null);
  assert.equal(r.context.ward, '201');
  assert.equal(r.context.bed, '1');
});

test('чтение: мать не привязана — имени матери нет; из двух родителей матерью считается женщина', () => {
  const db = seed();
  assert.equal(admissionForms(db, { admission_id: BABY_ADM }, NURSE).context.mother_name, null);
  link(db, DAD, BABY);   // отец привязан первым
  assert.equal(admissionForms(db, { admission_id: BABY_ADM }, NURSE).context.mother_name, 'Алиев Рустам');   // единственный родитель показывается как есть
  link(db, MOM, BABY);
  assert.equal(admissionForms(db, { admission_id: BABY_ADM }, NURSE).context.mother_name, 'Алиева Мадина Рустамовна');
  // У самой матери «матери» нет: ребёнок ей не родитель.
  assert.equal(admissionForms(db, { admission_id: MOM_ADM }, NURSE).context.mother_name, null);
});

test('запись: новый документ получает номер 1 и возвращается разобранным', () => {
  const db = seed();
  const row = saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: BABY_DATA }, NURSE);
  assert.equal(row.kind, 'baby_status');
  assert.equal(row.doc_no, 1);
  assert.equal(row.doc_date, '2026-11-06');
  assert.deepEqual(row.data, BABY_DATA);
  assert.equal(row.created_by_name, 'Каримова Нигора');
  assert.equal(row.updated_by_name, 'Каримова Нигора');
  const read = admissionForms(db, { admission_id: BABY_ADM }, NURSE);
  assert.equal(read.forms.length, 1);
  assert.deepEqual(read.forms[0].data, BABY_DATA);
});

test('запись: номера идут подряд в пределах вида документа', () => {
  const db = seed();
  const a = saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } }, NURSE);
  const b = saveAdmissionForm(db, { admission_id: BABY2_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 2900 } }, NURSE);
  const m = saveAdmissionForm(db, { admission_id: MOM_ADM, kind: 'postpartum_check', doc_date: '2026-11-06', data: { complaints: 'no' } }, NURSE);
  assert.deepEqual([a.doc_no, b.doc_no, m.doc_no], [1, 2, 1]);
});

test('запись: повторное сохранение заменяет поля, номер и автор создания остаются', () => {
  const db = seed();
  const first = saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250, feed_type: 'breast' } }, NURSE);
  const second = saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-07', data: { weight_g: 3180 } }, ADMIN);
  assert.equal(second.id, first.id);
  assert.equal(second.doc_no, 1);
  assert.equal(second.doc_date, '2026-11-07');
  assert.deepEqual(second.data, { weight_g: 3180 }, 'убранное из формы поле исчезает и из документа');
  assert.equal(second.created_by_name, 'Каримова Нигора');
  assert.equal(second.updated_by_name, 'Админ');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_forms').get().n, 1);
});

test('запись: значения проверяются описанием бланка, а не верой браузеру', () => {
  const db = seed();
  const save = (data, kind = 'baby_status') => saveAdmissionForm(db, { admission_id: BABY_ADM, kind, doc_date: '2026-11-06', data }, NURSE);
  assert.throws(() => save({ weight_g: 32500 }), /Масса тела.*300.*20000/);
  assert.throws(() => save({ feed_type: 'water' }), /Вид питания/);
  assert.throws(() => save({ last_feed_time: '25:00' }), /Время последнего кормления/);
  assert.throws(() => save({ bp_sys: 120 }, 'postpartum_check'), /АД/);
  // Числа строкой сервер приводит сам, чужие ключи в документ не попадают.
  const row = save({ weight_g: '3250', temp_c: '36,6', evil: '<script>' });
  assert.deepEqual(row.data, { weight_g: 3250, temp_c: 36.6 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_forms').get().n, 1);
});

test('запись: пустой документ не сохраняется', () => {
  const db = seed();
  assert.throws(() => saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: {} }, NURSE), /хотя бы одно поле/);
  assert.throws(() => saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: '' } }, NURSE), /хотя бы одно поле/);
  // И существующий документ пустым не затирается.
  saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } }, NURSE);
  assert.throws(() => saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: {} }, NURSE), /хотя бы одно поле/);
  assert.deepEqual(admissionForms(db, { admission_id: BABY_ADM }, NURSE).forms[0].data, { weight_g: 3250 });
});

test('отказы: вид документа, дата, госпитализация', () => {
  const db = seed();
  const base = { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } };
  assert.throws(() => saveAdmissionForm(db, { ...base, kind: 'discharge_letter' }, NURSE), /kind/);
  assert.throws(() => saveAdmissionForm(db, { ...base, doc_date: '06.11.2026' }, NURSE), /doc_date/);
  assert.throws(() => saveAdmissionForm(db, { ...base, doc_date: '2026-02-30' }, NURSE), /doc_date/);
  assert.throws(() => saveAdmissionForm(db, { ...base, admission_id: 99 }, NURSE), /не найдена/);
  assert.throws(() => saveAdmissionForm(db, { ...base, admission_id: 'x' }, NURSE), /admission_id/);
  assert.throws(() => admissionForms(db, { admission_id: 99 }, NURSE), /не найдена/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_forms').get().n, 0);
});

test('права: тот же круг, что у «Здоровья пациента»; дополнительная роль считается', () => {
  const db = seed();
  const args = { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } };
  assert.throws(() => admissionForms(db, { admission_id: BABY_ADM }, CASHIER), /not allowed/);
  assert.throws(() => saveAdmissionForm(db, args, CASHIER), /not allowed/);
  assert.equal(saveAdmissionForm(db, args, HELPER).doc_no, 1);
  assert.equal(admissionForms(db, { admission_id: BABY_ADM }, ADMIN).forms.length, 1);
});

test('документы одной госпитализации не видны в другой', () => {
  const db = seed();
  saveAdmissionForm(db, { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } }, NURSE);
  assert.deepEqual(admissionForms(db, { admission_id: BABY2_ADM }, NURSE).forms, []);
  assert.equal(admissionForms(db, { admission_id: BABY2_ADM }, NURSE).context.patient_name, 'Юсупова Малышка');
});
