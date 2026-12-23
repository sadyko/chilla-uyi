// COVERAGE_QUEUED_V1 — услуга по счёту плательщика встаёт в очередь сразу.
//
// Проверяется обещание лаборатории: пациент по корпоративу или страховке
// доходит до «Забора». Строка переходит в 'queued' только при оплате, а счёт
// плательщика в кассе не оплачивают никогда — из-за этого такой пациент для
// лаборанта не существовал.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit } from './billing.js';

const REG = { id: 7, role: 'registrar' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (7,'r','x','registrar')").run();
  db.prepare("INSERT INTO patients (id, full_name, branch_id) VALUES (1,'Пациент',1)").run();
  db.prepare("INSERT INTO visits (id, patient_id, branch_id, visit_date) VALUES (1,1,1,'2026-09-05T09:00:00Z')").run();
  db.prepare("INSERT INTO services (id, name, price, is_lab) VALUES (10,'ОАК',55000,1)").run();
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (1,'Cenergo','corporate',1)").run();
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (2,'Esado','insurance',1)").run();
  return db;
}
const line = (db) => db.prepare(
  "INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (1,10,1,55000,55000,'added')")
  .run().lastInsertRowid;
const statusOf = (db, id) => db.prepare('SELECT status FROM visit_services WHERE id=?').get(id).status;

test('корпоративный счёт — строка сразу в очереди, а не «ожидает оплату»', () => {
  const db = seed();
  const l = line(db);
  createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [l], payer_id: 1 }, REG);
  assert.equal(statusOf(db, l), 'queued', 'иначе пациент не доходит до «Забора» в лаборатории');
  db.close();
});

test('страховой счёт — так же', () => {
  const db = seed();
  const l = line(db);
  createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [l], payer_id: 2 }, REG);
  assert.equal(statusOf(db, l), 'queued');
  db.close();
});

test('обычный счёт пациента по-прежнему ждёт кассу', () => {
  const db = seed();
  const l = line(db);
  createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [l] }, REG);
  assert.equal(statusOf(db, l), 'added', 'за наличные деньги берут вперёд — это правило не трогали');
  db.close();
});

test('счёт плательщика в «Приём оплат» так и не попадает', () => {
  const db = seed();
  const l = line(db);
  const { invoice } = createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [l], payer_id: 1 }, REG);
  // COVERAGE_SPLIT_V1 — наличных по нему не берут; правка очереди этого не меняет.
  const inv = db.prepare('SELECT payer_id, status FROM invoices WHERE id=?').get(invoice.id);
  assert.equal(inv.payer_id, 1);
  assert.notEqual(inv.status, 'paid', 'счёт остаётся неоплаченным — расчёт по акту');
  db.close();
});

test('уже начатую работу правило не откатывает', () => {
  const db = seed();
  const l = line(db);
  db.prepare("UPDATE visit_services SET status='in_progress' WHERE id=?").run(l);
  createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [l], payer_id: 1 }, REG);
  assert.equal(statusOf(db, l), 'in_progress');
  db.close();
});
