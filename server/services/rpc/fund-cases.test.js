// server/services/rpc/fund-cases.test.js
// FUND_CASES_V1 — правила случаев фондов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import {
  fundCaseCreate, fundCaseAttach, fundCaseReuseDoc, fundCaseRemoveDoc, fundCaseSetStage, fundCaseBoard, fundCaseGet,
} from './fund-cases.js';

const FM = { id: 1, role: 'fund_manager' };
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'fm','x','fund_manager','Менеджер'),(2,'cc','x','callcenter','Оператор'),(3,'d','x','doctor','Врач'),(9,'adm','x','admin','Админ')").run();
  db.prepare("INSERT INTO patients (id, full_name, phone, mrn) VALUES (1,'Каримов Азиз','+998900000021','P-1'),(2,'Другой Пациент','+998907776655','P-2')").run();
  return db;
}
const attach = (db, caseId, key, name = key + '.pdf') => fundCaseAttach(db, {
  case_id: caseId, doc_key: key, file_name: name, file_path: `fund-cases/${caseId}/${key}/${name}`, file_size: 100, content_type: 'application/pdf',
}, FM);

test('создание: этап «Новый», событие в истории', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf', note: 'по звонку' }, FM);
  assert.equal(c.stage, 'new');
  assert.equal(c.fund, 'vaqf');
  assert.equal(db.prepare("SELECT kind FROM fund_case_events WHERE case_id=?").get(c.id).kind, 'created');
});

test('создание: неизвестный фонд и чужой пациент отклоняются', () => {
  const db = seed();
  assert.throws(() => fundCaseCreate(db, { patient_id: 1, fund: 'other' }, FM), /fund/);
  assert.throws(() => fundCaseCreate(db, { patient_id: 999, fund: 'vaqf' }, FM), /patient/);
});

test('доступ: менеджер фондов и админ — да; колл-центр и врач — нет', () => {
  const db = seed();
  assert.ok(fundCaseCreate(db, { patient_id: 1, fund: 'saxovat' }, { id: 9, role: 'admin' }).case.id);
  for (const u of [{ id: 2, role: 'callcenter' }, { id: 3, role: 'doctor' }]) {
    assert.throws(() => fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, u), /not allowed/);
    assert.throws(() => fundCaseBoard(db, {}, u), /not allowed/);
  }
});

test('документ не из списка фонда отклоняется', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  assert.throws(() => attach(db, c.id, 'vaqf_certificate'), /not required/);
});

test('путь файла обязан лежать в папке этого случая и слота', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.throws(() => fundCaseAttach(db, { case_id: c.id, doc_key: 'passport', file_name: 'p.pdf', file_path: 'patients/2/docs/p.pdf' }, FM), /file_path/);
});

test('повторная загрузка в слот заменяет: один текущий файл, старый в истории', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.equal(attach(db, c.id, 'passport', 'old.pdf').replaced, false);
  assert.equal(attach(db, c.id, 'passport', 'new.pdf').replaced, true);
  const rows = db.prepare("SELECT file_name, replaced_at FROM fund_case_documents WHERE case_id=? ORDER BY id").all(c.id);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].replaced_at, 'старый помечен заменённым');
  assert.equal(rows[1].replaced_at, null);
  const kinds = db.prepare("SELECT kind FROM fund_case_events WHERE case_id=? ORDER BY id").all(c.id).map((r) => r.kind);
  assert.deepEqual(kinds, ['created', 'doc_added', 'doc_replaced']);
});

test('«Документы готовы» запрещено, пока не хватает документов; список недостающих по-русски', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'saxovat' }, FM);
  attach(db, c.id, 'passport'); attach(db, c.id, 'xulosa');
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM),
    (e) => e.status === 400 && /^Не хватает документов: /.test(e.message) && /Решение махалли/.test(e.message) && /Yo'llanma/.test(e.message));
  // FUND_STAGES_V2 — госпитализация, выписка и отправка в фонд тоже требуют всех документов.
  // «Отправлено в фонд» руками — тоже только с полным комплектом. «Госпитализацию»
  // и «Выписан» руками не поставить вовсе (FUND_INPATIENT_V1,
  // fund-cases-inpatient.test.js), поэтому здесь их нет.
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'sent' }, FM), /Не хватает/, 'sent');
  // Старых ключей больше нет.
  for (const stage of ['treatment', 'done']) {
    assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage }, FM), /stage/, stage);
  }
  attach(db, c.id, 'mahalla_decision'); attach(db, c.id, 'order');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM).case.stage, 'ready');
});

test('«Отказ», «Сбор документов» и откат назад разрешены всегда', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'collecting' }, FM).case.stage, 'collecting');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'rejected' }, FM).case.stage, 'rejected');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'new' }, FM).case.stage, 'new');
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'paid' }, FM), /stage/);
});

test('паспорт из прошлого случая того же пациента переносится; чужого — нет', () => {
  const db = seed();
  const { case: old } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  const { document: pass } = attach(db, old.id, 'passport');
  const { case: fresh } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  const { document } = fundCaseReuseDoc(db, { case_id: fresh.id, from_document_id: pass.id }, FM);
  assert.equal(document.case_id, fresh.id);
  assert.equal(document.file_path, pass.file_path, 'тот же файл, без повторной загрузки');
  const { case: other } = fundCaseCreate(db, { patient_id: 2, fund: 'vaqf' }, FM);
  assert.throws(() => fundCaseReuseDoc(db, { case_id: other.id, from_document_id: pass.id }, FM), /same patient/);
});

test('доска: прогресс документов и фильтры по фонду и поиску', () => {
  const db = seed();
  const { case: a } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  attach(db, a.id, 'passport'); attach(db, a.id, 'passport', 'again.pdf');
  fundCaseCreate(db, { patient_id: 2, fund: 'saxovat' }, FM);
  const all = fundCaseBoard(db, {}, FM).rows;
  assert.equal(all.length, 2);
  const ra = all.find((r) => r.id === a.id);
  assert.equal(ra.docs_have, 1, 'замена не считается вторым документом');
  assert.equal(ra.docs_need, 4);
  assert.equal(ra.patient_name, 'Каримов Азиз');
  assert.equal(fundCaseBoard(db, { fund: 'saxovat' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, { search: '0000021' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, { search: 'P-2' }, FM).rows[0].patient_name, 'Другой Пациент');
});

test('доска: период по дате создания случая (местные сутки)', () => {
  const db = seed();
  const { case: a } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  db.prepare("UPDATE fund_cases SET created_at = '2026-09-01T07:00:00Z' WHERE id = ?").run(a.id);
  fundCaseCreate(db, { patient_id: 2, fund: 'vaqf' }, FM);
  assert.equal(fundCaseBoard(db, { from: '2026-09-01', to: '2026-09-30' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, {}, FM).rows.length, 2, 'без периода — все');
  assert.throws(() => fundCaseBoard(db, { from: 'вчера' }, FM), /from/);
});

test('карточка случая: документы, недостающие, история, кандидаты на перенос', () => {
  const db = seed();
  const { case: old } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  attach(db, old.id, 'passport');
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  attach(db, c.id, 'xulosa');
  const g = fundCaseGet(db, { case_id: c.id }, FM);
  assert.equal(g.case.patient_name, 'Каримов Азиз');
  assert.deepEqual(g.docs.map((d) => d.doc_key), ['xulosa']);
  assert.deepEqual(g.missing, ['passport', 'order']);
  assert.ok(g.events.length >= 2);
  assert.deepEqual(g.reusable.map((r) => r.doc_key), ['passport']);
  assert.throws(() => fundCaseGet(db, { case_id: 999 }, FM), /not found/);
});

test('доска: поиск без учёта регистра кириллицы и по цифрам форматированного телефона', () => {
  const db = seed();
  db.prepare("INSERT INTO patients (id, full_name, phone, mrn) VALUES (3,'Сидоров Пётр','+998 90 000 00 21','P-3')").run();
  fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  fundCaseCreate(db, { patient_id: 3, fund: 'vaqf' }, FM);
  assert.equal(fundCaseBoard(db, { search: 'каримов' }, FM).rows.length, 1, 'строчная кириллица находит заглавную');
  const r = fundCaseBoard(db, { search: '900000021' }, FM).rows;
  assert.ok(r.some((x) => x.patient_name === 'Сидоров Пётр'), 'телефон с пробелами найден по цифрам');
});

test('прикрепление: голый префикс пути без имени файла отклоняется', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  for (const p of [`fund-cases/${c.id}/passport/`, `fund-cases/${c.id}/passport/a/b.pdf`]) {
    assert.throws(() => fundCaseAttach(db, { case_id: c.id, doc_key: 'passport', file_name: 'p.pdf', file_path: p }, FM), /file_path/);
  }
});

// FUND_DOC_REMOVE_V1 — убрать ошибочно приложенный документ.
//
// Нужно для случая, когда правильного файла под рукой ещё нет: приложили
// паспорт вместо направления — слот должен вернуться в «Не приложен», а не
// держать неверный документ до тех пор, пока найдётся замена.

const CASE = (db, fund = 'gov_insurance') => fundCaseCreate(db, { patient_id: 1, fund }, FM).case;

test('удаление освобождает слот и пишется в историю', () => {
  const db = seed();
  const c = CASE(db);
  const { document } = attach(db, c.id, 'passport');

  const r = fundCaseRemoveDoc(db, { case_id: c.id, document_id: document.id }, FM);

  assert.equal(r.removed, true);
  assert.equal(r.doc_key, 'passport');
  const g = fundCaseGet(db, { case_id: c.id }, FM);
  assert.ok(!g.docs.some((d) => d.doc_key === 'passport'), 'документа в случае больше нет');
  assert.ok(g.missing.includes('passport'), 'слот снова считается незаполненным');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fund_case_events WHERE case_id=? AND kind='doc_removed'").get(c.id).n, 1);
});

// Мягкое удаление: строка остаётся, файл в хранилище не трогается — ту же
// запись мог перенести к себе соседний случай того же пациента.
test('удаление мягкое: строка и файл остаются в базе', () => {
  const db = seed();
  const c = CASE(db);
  const { document } = attach(db, c.id, 'passport');
  fundCaseRemoveDoc(db, { case_id: c.id, document_id: document.id }, FM);

  const row = db.prepare('SELECT * FROM fund_case_documents WHERE id=?').get(document.id);
  assert.ok(row, 'строка не удалена физически');
  assert.ok(row.removed_at, 'проставлена отметка удаления');
  assert.equal(row.replaced_at, null, 'это НЕ замена — отличать важно при сверке с фондом');
  assert.ok(row.file_path, 'путь к файлу сохранён');
});

// Главное правило. Иначе случай останется стоять на этапе, который ТРЕБУЕТ
// документов, уже без них — и обещание проверки окажется ложью ровно там, где
// на него полагаются: при сверке с фондом.
test('на этапе, требующем документов, удалять нельзя', () => {
  const db = seed();
  const c = CASE(db);
  const docs = [];
  for (const k of ['passport', 'xulosa', 'order']) docs.push(attach(db, c.id, k).document);
  fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM);

  assert.throws(() => fundCaseRemoveDoc(db, { case_id: c.id, document_id: docs[0].id }, FM),
    /Документы готовы|верните случай/i);

  // Возврат назад разрешён всегда — это крюк в один щелчок, а не тупик.
  fundCaseSetStage(db, { case_id: c.id, stage: 'collecting' }, FM);
  fundCaseRemoveDoc(db, { case_id: c.id, document_id: docs[0].id }, FM);
  assert.ok(fundCaseGet(db, { case_id: c.id }, FM).missing.includes('passport'));
});

test('чужой документ и повторное удаление отклоняются', () => {
  const db = seed();
  const a = CASE(db);
  const other = fundCaseCreate(db, { patient_id: 2, fund: 'gov_insurance' }, FM).case;
  const docA = attach(db, a.id, 'passport').document;
  const docB = attach(db, other.id, 'passport').document;

  assert.throws(() => fundCaseRemoveDoc(db, { case_id: a.id, document_id: docB.id }, FM), /another case/i);
  fundCaseRemoveDoc(db, { case_id: a.id, document_id: docA.id }, FM);
  assert.throws(() => fundCaseRemoveDoc(db, { case_id: a.id, document_id: docA.id }, FM), /already gone/i);
});

// Удалённый документ не должен предлагаться «взять из прошлого случая»:
// перенести к себе уже убранный файл значит вернуть ошибку через чёрный ход.
test('удалённый документ не предлагается другому случаю пациента', () => {
  const db = seed();
  const a = CASE(db);
  const doc = attach(db, a.id, 'passport').document;
  fundCaseRemoveDoc(db, { case_id: a.id, document_id: doc.id }, FM);

  const b = CASE(db, 'vaqf');
  const g = fundCaseGet(db, { case_id: b.id }, FM);
  assert.ok(!g.reusable.some((r) => r.doc_key === 'passport'), 'удалённое не предлагается к переносу');
});

// FUND_INPATIENT_V1 — из «Госпитализации» и «Выписан» назад ходу НЕТ: эти
// этапы ставит стационар. Совет «верните случай на Сбор документов» был бы там
// тупиком — сотрудник пошёл бы его выполнять и получил второй отказ.
test('на автоматических этапах отказ советует «Заменить», а не возврат назад', () => {
  const db = seed();
  const c = CASE(db);
  const docs = [];
  for (const k of ['passport', 'xulosa', 'order']) docs.push(attach(db, c.id, k).document);
  fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM);
  db.prepare("UPDATE fund_cases SET stage='hospitalized' WHERE id=?").run(c.id);

  assert.throws(() => fundCaseRemoveDoc(db, { case_id: c.id, document_id: docs[0].id }, FM),
    (e) => /Заменить/.test(e.message) && !/Сбор документов/.test(e.message));
});

// Смена фонда меняет СОСТАВ требуемых документов: сертификат VAQF в
// «Государственном страховании» больше не нужен, но остаётся приложенным.
// Убрать его должно быть можно — иначе в случае навсегда висит документ,
// который к нему уже не относится.
test('документ, переставший требоваться после смены фонда, удаляется', () => {
  const db = seed();
  const c = CASE(db, 'vaqf');
  const cert = attach(db, c.id, 'vaqf_certificate').document;
  // Фонд сменили: 'vaqf_certificate' больше не в requiredDocs случая.
  db.prepare("UPDATE fund_cases SET fund='gov_insurance' WHERE id=?").run(c.id);

  const r = fundCaseRemoveDoc(db, { case_id: c.id, document_id: cert.id }, FM);

  assert.equal(r.removed, true);
  assert.equal(db.prepare('SELECT removed_at FROM fund_case_documents WHERE id=?').get(cert.id).removed_at !== null, true);
});
