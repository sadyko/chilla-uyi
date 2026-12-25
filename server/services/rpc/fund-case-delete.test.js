// FUND_CASE_DELETE_V1 — мягкое удаление заявки в фонд.
//
// Главное, что здесь закрепляется: удаление и «Отказ» — РАЗНЫЕ вещи. «Отказ»
// это исход (фонд не дал денег), и он считается в статистике. Удаление — это
// «записи не должно было быть». Сведи их вместе, и доля отказов начнёт врать.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { fundCaseCreate, fundCaseBoard, fundCaseGet, fundCaseSetStage } from './fund-cases.js';
import { fundCaseDelete, fundCaseRestore, fundCaseDeletedList } from './fund-case-delete.js';

const admin = { id: 1, role: 'admin' };
const manager = { id: 2, role: 'fund_manager' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'a','x','admin','Админ')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'m','x','fund_manager','Менеджер')").run();
  const pid = db.prepare("INSERT INTO patients (full_name, mrn) VALUES ('Тестов Т.','P-1') RETURNING id").get().id;
  const c = fundCaseCreate(db, { patient_id: pid, fund: 'gov_insurance' }, admin);
  return { db, pid, caseId: c.case.id };
}

test('удалённая заявка исчезает с доски', () => {
  const { db, caseId } = seed();
  assert.equal(fundCaseBoard(db, {}, admin).rows.length, 1);
  fundCaseDelete(db, { case_id: caseId, reason: 'заведена дважды' }, admin);
  assert.equal(fundCaseBoard(db, {}, admin).rows.length, 0);
  db.close();
});

// Через loadCase проходят ВСЕ действия над заявкой, поэтому запрет один.
test('удалённую заявку нельзя открыть и нельзя двигать по этапам', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'тестовый пациент' }, admin);
  assert.throws(() => fundCaseGet(db, { case_id: caseId }, admin), /удалена/i);
  assert.throws(() => fundCaseSetStage(db, { case_id: caseId, stage: 'collecting' }, admin), /удалена/i);
  db.close();
});

// Строка остаётся: у заявки есть история обращения за бюджетными деньгами.
test('строка не удаляется физически — остаётся с автором и причиной', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'дубль заявки' }, admin);
  const row = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(caseId);
  assert.ok(row, 'запись на месте');
  assert.ok(row.deleted_at);
  assert.equal(row.deleted_by, 1);
  assert.equal(row.delete_reason, 'дубль заявки');
  db.close();
});

test('удаление попадает в историю заявки', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'ошибка оператора' }, admin);
  const ev = db.prepare("SELECT * FROM fund_case_events WHERE case_id = ? AND kind = 'deleted'").get(caseId);
  assert.ok(ev, 'событие записано');
  assert.match(ev.detail, /ошибка оператора/);
  assert.equal(ev.user_id, 1);
  db.close();
});

// Мягкое удаление без возврата — это то же физическое, только медленнее.
test('удалённую можно вернуть, и она снова на доске', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'передумал' }, admin);
  fundCaseRestore(db, { case_id: caseId }, admin);
  assert.equal(fundCaseBoard(db, {}, admin).rows.length, 1);
  const row = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(caseId);
  assert.equal(row.deleted_at, null);
  assert.equal(row.delete_reason, '');
  db.close();
});

test('корзина показывает, кто и почему удалил', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'тестовая запись' }, admin);
  const row = fundCaseDeletedList(db, {}, admin).rows[0];
  assert.equal(row.id, caseId);
  assert.equal(row.patient_name, 'Тестов Т.');
  assert.equal(row.deleted_by_name, 'Админ');
  assert.match(row.delete_reason, /тестовая/);
  db.close();
});

// Причина обязательна: через месяц на вопрос «куда делась заявка» должен быть
// ответ в базе, а не в памяти того, кто нажал кнопку.
test('без причины не удаляется', () => {
  const { db, caseId } = seed();
  assert.throws(() => fundCaseDelete(db, { case_id: caseId }, admin), /причин/i);
  assert.throws(() => fundCaseDelete(db, { case_id: caseId, reason: ' ' }, admin), /причин/i);
  assert.equal(fundCaseBoard(db, {}, admin).rows.length, 1, 'заявка на месте');
  db.close();
});

// Менеджер фонда ведёт заявки и ставит «Отказ» — это его работа. Убрать
// заявку целиком — решение другого веса.
test('менеджер фонда удалять не может, и ему сказано почему', () => {
  const { db, caseId } = seed();
  assert.throws(() => fundCaseDelete(db, { case_id: caseId, reason: 'хочу' }, manager), /Отказ/);
  assert.throws(() => fundCaseRestore(db, { case_id: caseId }, manager), /администратор/i);
  db.close();
});

test('дважды удалить нельзя, и невдалённую не вернуть', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'дубль' }, admin);
  assert.throws(() => fundCaseDelete(db, { case_id: caseId, reason: 'ещё раз' }, admin), /уже удалена/);
  fundCaseRestore(db, { case_id: caseId }, admin);
  assert.throws(() => fundCaseRestore(db, { case_id: caseId }, admin), /не удалена/);
  db.close();
});

// «Отказ» остаётся отдельным исходом и в статистике — удаление его не заменяет.
test('«Отказ» и удаление — разные вещи', () => {
  const { db, caseId } = seed();
  fundCaseSetStage(db, { case_id: caseId, stage: 'rejected' }, admin);
  const row = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(caseId);
  assert.equal(row.stage, 'rejected');
  assert.equal(row.deleted_at, null, 'отказ НЕ помечает заявку удалённой');
  db.close();
});

// EASYMED_REVIEW clinical-documents-funds-3 — возврат и его запись в истории — одно
// целое, как у удаления. Не записалось событие — заявка остаётся удалённой, а не
// возвращается молча, без следа «кто вернул».
test('возврат атомарен: не записалась история — заявка остаётся удалённой', () => {
  const { db, caseId } = seed();
  fundCaseDelete(db, { case_id: caseId, reason: 'по ошибке' }, admin);
  db.exec(`CREATE TRIGGER t_no_restore_event BEFORE INSERT ON fund_case_events
           WHEN NEW.kind = 'restored' BEGIN SELECT RAISE(ABORT, 'история недоступна'); END`);
  assert.throws(() => fundCaseRestore(db, { case_id: caseId }, admin), /история недоступна/);
  const row = db.prepare('SELECT deleted_at, delete_reason FROM fund_cases WHERE id = ?').get(caseId);
  assert.ok(row.deleted_at, 'заявка по-прежнему удалена');
  assert.equal(row.delete_reason, 'по ошибке', 'причина удаления на месте');
  assert.equal(fundCaseDeletedList(db, {}, admin).rows.length, 1, 'и по-прежнему в «Удалённых заявках»');
  db.close();
});
