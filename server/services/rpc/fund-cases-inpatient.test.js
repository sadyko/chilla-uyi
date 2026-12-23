// FUND_INPATIENT_V1 — «Госпитализация» и «Выписан» ставит стационар, а не человек.
//
// Регистратор кладёт пациента в стационар — все его случаи фонда в «Документы
// готовы» переходят в «Госпитализация» и запоминают поступление. Выписка этого
// поступления переводит их в «Выписан». Руками в эти два этапа случай не
// поставить: иначе доска фондов разошлась бы с тем, кто на самом деле лежит.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { admitPatient, dischargePatient } from './inpatient.js';
import { fundCaseCreate, fundCaseSetStage, fundCaseGet } from './fund-cases.js';

const FM = { id: 2, role: 'fund_manager' };
const registrar = { id: 7, role: 'registrar' };
const cashier = { id: 9, role: 'cashier' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (2,'fm','x','fund_manager'),(7,'reg','x','registrar'),(9,'cash','x','cashier'),(1,'adm','x','admin')").run();
  const p1 = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Пациент Один',1)").run().lastInsertRowid;
  const p2 = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Пациент Два',1)").run().lastInsertRowid;
  const ward = db.prepare("INSERT INTO wards (name) VALUES ('Общая')").run().lastInsertRowid;
  const bed1 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-1', ?, 'free')").run(ward).lastInsertRowid;
  const bed2 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-2', ?, 'free')").run(ward).lastInsertRowid;
  return { db, p1, p2, bed1, bed2 };
}

// Случай, у которого собраны ВСЕ документы фонда, на этапе «Документы готовы».
function readyCase(db, patientId, fund = 'gov_insurance') {
  const { case: c } = fundCaseCreate(db, { patient_id: patientId, fund }, FM);
  for (const key of ['passport', 'xulosa', 'order']) {
    db.prepare("INSERT INTO fund_case_documents (case_id, doc_key, file_name, file_path) VALUES (?,?,?,?)")
      .run(c.id, key, key + '.pdf', `fund-cases/${c.id}/${key}/${key}.pdf`);
  }
  fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM);
  return c.id;
}
const caseRow = (db, id) => db.prepare('SELECT stage, admission_id FROM fund_cases WHERE id = ?').get(id);

test('поступление в стационар переводит ВСЕ готовые случаи пациента в «Госпитализация»', () => {
  const { db, p1, bed1 } = seed();
  const a = readyCase(db, p1);
  const b = readyCase(db, p1);
  const { admission } = admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  for (const id of [a, b]) {
    assert.deepEqual(caseRow(db, id), { stage: 'hospitalized', admission_id: admission.id });
  }
});

test('случай с неполными документами при поступлении остаётся на месте', () => {
  const { db, p1, bed1 } = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: p1, fund: 'vaqf' }, FM);
  fundCaseSetStage(db, { case_id: c.id, stage: 'collecting' }, FM);
  admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  assert.deepEqual(caseRow(db, c.id), { stage: 'collecting', admission_id: null });
});

test('поступление одного пациента не трогает случаи другого', () => {
  const { db, p1, p2, bed1 } = seed();
  const other = readyCase(db, p2);
  admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  assert.equal(caseRow(db, other).stage, 'ready');
});

test('выписка из стационара переводит случаи этого поступления в «Выписан»', () => {
  const { db, p1, bed1 } = seed();
  const a = readyCase(db, p1);
  const { admission } = admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  dischargePatient(db, { admission_id: admission.id }, cashier);
  assert.equal(caseRow(db, a).stage, 'discharged');
});

test('в истории случая видно, что этап поставлен автоматически стационаром', () => {
  const { db, p1, bed1 } = seed();
  const a = readyCase(db, p1);
  const { admission } = admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  dischargePatient(db, { admission_id: admission.id }, cashier);
  const ev = fundCaseGet(db, { case_id: a }, FM).events.filter((e) => e.kind === 'stage').map((e) => e.detail);
  assert.ok(ev.some((d) => /ready → hospitalized/.test(d) && /стационар/i.test(d)), JSON.stringify(ev));
  assert.ok(ev.some((d) => /hospitalized → discharged/.test(d) && /выписк/i.test(d)), JSON.stringify(ev));
});

test('руками в «Госпитализацию» и «Выписан» не поставить — даже админу', () => {
  const { db, p1 } = seed();
  const a = readyCase(db, p1);
  for (const stage of ['hospitalized', 'discharged']) {
    for (const who of [FM, { id: 1, role: 'admin' }]) {
      assert.throws(() => fundCaseSetStage(db, { case_id: a, stage }, who),
        (e) => e.status === 400 && /автоматически/.test(e.message), stage + ' ' + who.role);
    }
  }
  assert.equal(caseRow(db, a).stage, 'ready');
});

test('из «Госпитализации» и «Выписан» руками уйти можно (в фонд, в отказ)', () => {
  const { db, p1, bed1 } = seed();
  const a = readyCase(db, p1);
  const { admission } = admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  dischargePatient(db, { admission_id: admission.id }, cashier);
  assert.equal(caseRow(db, a).stage, 'discharged', 'выход именно из «Выписан»');
  assert.equal(fundCaseSetStage(db, { case_id: a, stage: 'sent' }, FM).case.stage, 'sent');
});

test('из «Госпитализации»/«Выписан» назад в ранние этапы нельзя — доска не разойдётся с палатой', () => {
  const { db, p1, bed1 } = seed();
  const a = readyCase(db, p1);
  admitPatient(db, { patient_id: p1, bed_id: bed1 }, registrar);
  for (const stage of ['new', 'collecting', 'ready']) {
    assert.throws(() => fundCaseSetStage(db, { case_id: a, stage }, FM),
      (e) => e.status === 400 && /стационар/.test(e.message), stage);
  }
  assert.equal(caseRow(db, a).stage, 'hospitalized');
  assert.equal(fundCaseSetStage(db, { case_id: a, stage: 'rejected' }, FM).case.stage, 'rejected', 'в «Отказ» можно');
});
