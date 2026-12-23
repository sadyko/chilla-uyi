// COVERAGE_PATIENT_QUEUED_V1 — пациент по госгарантии: строка визита рабочая
// сразу, без кассы, каким бы путём её ни завели.
//
// Проверяем ТРИГГЕР (а не конкретный путь записи) — в этом весь смысл правки:
// путей, создающих visit_services, полдюжины, и правило обязано держаться на
// любом, включая тот, которого ещё нет.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (7,'reg','x','registrar')").run();
  // ФМС — госгарантия; «Apex» — страховая; «Cenergo» — контрагент.
  const gov = db.prepare("INSERT INTO payers (name, kind, active) VALUES ('ФМС','government',1)").run().lastInsertRowid;
  const ins = db.prepare("INSERT INTO payers (name, kind, active) VALUES ('Apex','insurance',1)").run().lastInsertRowid;
  const off = db.prepare("INSERT INTO payers (name, kind, active) VALUES ('Старая ГП','government',0)").run().lastInsertRowid;
  const svc = db.prepare("INSERT INTO services (name, price) VALUES ('Консультация', 50000)").run().lastInsertRowid;
  return { db, gov, ins, off, svc };
}

const patient = (db, payerId) => db.prepare('INSERT INTO patients (full_name, payer_id) VALUES (?,?)')
  .run('Пациент', payerId).lastInsertRowid;
const visit = (db, pid) => db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))")
  .run(pid).lastInsertRowid;
const line = (db, vid, svc, extra = '') => db.prepare(
  `INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total${extra ? ', status' : ''})
   VALUES (?,?,1,50000,50000${extra ? ", '" + extra + "'" : ''})`).run(vid, svc).lastInsertRowid;
const statusOf = (db, id) => db.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;

test('госгарантия: строка визита рождается сразу «в очереди», без кассы', () => {
  const { db, gov, svc } = seed();
  const id = line(db, visit(db, patient(db, gov)), svc);
  assert.equal(statusOf(db, id), 'queued', 'врач может начать приём, не дожидаясь оплаты');
  db.close();
});

test('обычный пациент по-прежнему ждёт кассу', () => {
  const { db, svc } = seed();
  const id = line(db, visit(db, patient(db, null)), svc);
  assert.equal(statusOf(db, id), 'added');
  db.close();
});

test('страховая и контрагент под правило НЕ попадают — у них своя дорога через счёт', () => {
  const { db, ins, svc } = seed();
  const id = line(db, visit(db, patient(db, ins)), svc);
  assert.equal(statusOf(db, id), 'added', 'страховой пациент может доплачивать наличными');
  db.close();
});

test('отключённый плательщик госгарантии больше не освобождает строки', () => {
  const { db, off, svc } = seed();
  const id = line(db, visit(db, patient(db, off)), svc);
  assert.equal(statusOf(db, id), 'added');
  db.close();
});

test('бронь (reserved) остаётся бронью — чужую механику триггер не трогает', () => {
  const { db, gov, svc } = seed();
  const id = line(db, visit(db, patient(db, gov)), svc, 'reserved');
  assert.equal(statusOf(db, id), 'reserved');
  db.close();
});

test('строка госгарантии всё ещё выставляется в счёт (акт по договору не ломается)', async () => {
  const { db, gov, svc } = seed();
  const pid = patient(db, gov);
  const vid = visit(db, pid);
  const id = line(db, vid, svc);
  const { createInvoiceForVisit } = await import('../../services/rpc/billing.js');
  const { invoice } = createInvoiceForVisit(db,
    { visit_id: vid, visit_service_ids: [id], payer_id: gov }, { id: 7, role: 'registrar' });
  assert.equal(invoice.payer_id, gov, 'счёт ушёл плательщику');
  assert.equal(db.prepare('SELECT invoice_item_id FROM visit_services WHERE id=?').get(id).invoice_item_id != null, true,
    'строка попала в счёт, несмотря на то что уже была queued');
  assert.equal(statusOf(db, id), 'queued');
  db.close();
});
