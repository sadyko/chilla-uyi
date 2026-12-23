// FUND_SET_FUND_V1 — смена фонда у ошибочно заведённого случая.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { fundCaseCreate, fundCaseAttach, fundCaseSetStage, fundCaseSetFund, fundCaseBoard, fundCaseGet } from './fund-cases.js';

const FM = { id: 1, role: 'fund_manager' };
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'fm','x','fund_manager','Менеджер'),(3,'d','x','doctor','Врач')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент')").run();
  return db;
}
const attach = (db, id, key) => fundCaseAttach(db, { case_id: id, doc_key: key, file_name: key + '.pdf', file_path: `fund-cases/${id}/${key}/${key}.pdf` }, FM);
const stageOf = (db, id) => db.prepare('SELECT fund, stage FROM fund_cases WHERE id = ?').get(id);

test('в «Новый»/«Сбор документов» фонд меняется всегда, документы остаются', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  attach(db, c.id, 'passport');
  const r = fundCaseSetFund(db, { case_id: c.id, fund: 'vaqf' }, FM);
  assert.equal(r.case.fund, 'vaqf');
  assert.deepEqual(fundCaseGet(db, { case_id: c.id }, FM).missing, ['xulosa', 'vaqf_certificate', 'order']);
});

test('на «Документы готовы» и дальше — только если у нового фонда всё приложено', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  for (const k of ['passport', 'xulosa', 'order']) attach(db, c.id, k);
  fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM);
  assert.throws(() => fundCaseSetFund(db, { case_id: c.id, fund: 'vaqf' }, FM),
    (e) => e.status === 400 && /Сертификат VAQF/.test(e.message) && /Сбор документов/.test(e.message));
  assert.deepEqual(stageOf(db, c.id), { fund: 'gov_insurance', stage: 'ready' }, 'отказ ничего не меняет');
});

test('с полным комплектом нового фонда смена на позднем этапе проходит', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  for (const k of ['passport', 'xulosa', 'vaqf_certificate', 'order']) attach(db, c.id, k);
  fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM);
  assert.equal(fundCaseSetFund(db, { case_id: c.id, fund: 'gov_insurance' }, FM).case.fund, 'gov_insurance');
});

test('лишний документ после смены фонда не считается: «3/3», а не «4/3»', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  for (const k of ['passport', 'xulosa', 'vaqf_certificate', 'order']) attach(db, c.id, k);
  fundCaseSetFund(db, { case_id: c.id, fund: 'gov_insurance' }, FM);
  const row = fundCaseBoard(db, {}, FM).rows.find((r) => r.id === c.id);
  assert.equal(row.docs_have, 3);
  assert.equal(row.docs_need, 3);
});

test('смена фонда пишется в историю по-русски', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  fundCaseSetFund(db, { case_id: c.id, fund: 'saxovat' }, FM);
  const ev = fundCaseGet(db, { case_id: c.id }, FM).events.find((e) => e.kind === 'fund');
  assert.ok(ev, 'есть событие fund');
  assert.match(ev.detail, /Государственное страхование → Saxovat va ko'mak/);
});

test('тот же фонд, неизвестный фонд и чужая роль — отказ', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.throws(() => fundCaseSetFund(db, { case_id: c.id, fund: 'vaqf' }, FM), /уже/);
  assert.throws(() => fundCaseSetFund(db, { case_id: c.id, fund: 'other' }, FM), /fund/);
  assert.throws(() => fundCaseSetFund(db, { case_id: c.id, fund: 'saxovat' }, { id: 3, role: 'doctor' }), /not allowed/);
});
