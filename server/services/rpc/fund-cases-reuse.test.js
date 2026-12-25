// server/services/rpc/fund-cases-reuse.test.js
// EASYMED_REVIEW clinical-documents-funds-8 — «Взять из прошлого случая» переносит
// только ТЕКУЩИЙ документ ЖИВОГО случая.
//
// fundCaseReuseDoc искал исходный документ по одному id: ни замены, ни удаления
// документа, ни удаления самого случая он не проверял. Окно случая, открытое до
// того, как в соседнем случае убрали чужой паспорт, приносило этот паспорт обратно.
// А список кандидатов (fundCaseGet → reusable) предлагал документы из удалённых
// заявок («тестовая заявка», «заведена дважды»).
//
// Имена и файлы выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { fundCaseCreate, fundCaseAttach, fundCaseReuseDoc, fundCaseRemoveDoc, fundCaseGet } from './fund-cases.js';
import { fundCaseDelete, fundCaseRestore } from './fund-case-delete.js';

const FM = { id: 1, role: 'fund_manager' };
const ADMIN = { id: 9, role: 'admin' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'fm','x','fund_manager','Менеджер Тестов'),(9,'adm','x','admin','Админ Тестов')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (1,'Переносова Лола','P-1')").run();
  return db;
}
const attach = (db, caseId, key, name) => fundCaseAttach(db, {
  case_id: caseId, doc_key: key, file_name: name, file_path: `fund-cases/${caseId}/${key}/${name}`, file_size: 100, content_type: 'image/jpeg',
}, FM).document;
const docsOf = (db, caseId) => fundCaseGet(db, { case_id: caseId }, FM).docs.map((d) => d.file_name);

test('удалённый из случая документ перенести нельзя — и из окна, открытого до удаления', () => {
  const db = seed();
  const c1 = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM).case;
  const c2 = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM).case;
  const wrong = attach(db, c1.id, 'passport', 'wrong-person.jpg');
  // Окно случая 2 открыто сейчас: паспорт из случая 1 предлагается к переносу.
  const stale = fundCaseGet(db, { case_id: c2.id }, FM).reusable.find((r) => r.doc_key === 'passport');
  assert.equal(stale.id, wrong.id);
  // Тем временем в случае 1 чужой паспорт убрали.
  fundCaseRemoveDoc(db, { case_id: c1.id, document_id: wrong.id }, FM);

  assert.throws(() => fundCaseReuseDoc(db, { case_id: c2.id, from_document_id: stale.id }, FM),
    (e) => e.status >= 400 && e.status < 500, 'убранный документ не переносится');
  assert.deepEqual(docsOf(db, c2.id), [], 'в случае 2 паспорта нет');
});

test('заменённый документ перенести нельзя: переносится только текущий файл слота', () => {
  const db = seed();
  const c1 = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM).case;
  const c2 = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM).case;
  const old = attach(db, c1.id, 'passport', 'blurry-scan.jpg');
  attach(db, c1.id, 'passport', 'clear-scan.jpg');   // «Заменить»

  assert.throws(() => fundCaseReuseDoc(db, { case_id: c2.id, from_document_id: old.id }, FM),
    (e) => e.status >= 400 && e.status < 500, 'старый скан не переносится');
  assert.deepEqual(docsOf(db, c2.id), []);
  // Текущий файл того же слота переносится как раньше.
  const cur = fundCaseGet(db, { case_id: c2.id }, FM).reusable.find((r) => r.doc_key === 'passport');
  assert.equal(cur.file_name, 'clear-scan.jpg');
  fundCaseReuseDoc(db, { case_id: c2.id, from_document_id: cur.id }, FM);
  assert.deepEqual(docsOf(db, c2.id), ['clear-scan.jpg']);
});

test('документы удалённой заявки не предлагаются и не переносятся; после возврата — снова да', () => {
  const db = seed();
  const test1 = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM).case;
  const doc = attach(db, test1.id, 'passport', 'from-deleted.jpg');
  fundCaseDelete(db, { case_id: test1.id, reason: 'тестовая заявка' }, ADMIN);

  const c2 = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM).case;
  const g = fundCaseGet(db, { case_id: c2.id }, FM);
  assert.deepEqual(g.reusable.map((r) => r.file_name), [], 'из удалённой заявки ничего не предлагается');
  assert.throws(() => fundCaseReuseDoc(db, { case_id: c2.id, from_document_id: doc.id }, FM),
    (e) => e.status >= 400 && e.status < 500, 'и напрямую не переносится');
  assert.deepEqual(docsOf(db, c2.id), []);

  // Администратор вернул заявку — её документы снова доступны соседним случаям.
  fundCaseRestore(db, { case_id: test1.id }, ADMIN);
  assert.deepEqual(fundCaseGet(db, { case_id: c2.id }, FM).reusable.map((r) => r.file_name), ['from-deleted.jpg']);
  fundCaseReuseDoc(db, { case_id: c2.id, from_document_id: doc.id }, FM);
  assert.deepEqual(docsOf(db, c2.id), ['from-deleted.jpg']);
});
