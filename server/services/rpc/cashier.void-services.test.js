// SVC_GONE_ON_VOID_V1 — полная отмена счёта убирает неначатые услуги из
// карточки пациента совсем, а не возвращает их в «добавлено».
//
// Регистратура отменяет счёт целиком, когда запись не состоялась: пациент
// передумал, оформили не то. Прежнее поведение (строки возвращались в
// 'added') оставляло в карточке «услуги», которых никогда не было, — и они
// продолжали показываться регистратуре как живой список. Начатая и оказанная
// работа ('in_progress'/'completed') остаётся историей; строки с клиническим
// следом (результаты лаборатории, документы) удалять нельзя — они лишь
// освобождаются, как раньше. Бронь ('reserved') — зона QUEUE_RESERVATION,
// её поведение здесь не меняется.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit } from './billing.js';
import { voidInvoice } from './cashier.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (7,'registrar1','x','registrar')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (9,'cashier1','x','cashier')").run();
  const pid = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('P',1)").run().lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date) VALUES (?,1,'2026-09-19T09:00:00Z')").run(pid).lastInsertRowid;
  const s1 = db.prepare("INSERT INTO services (name, price) VALUES ('Consult', 50000)").run().lastInsertRowid;
  const s2 = db.prepare("INSERT INTO services (name, price) VALUES ('X-ray', 30000)").run().lastInsertRowid;
  const vs1 = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total) VALUES (?,?,1,50000,50000)").run(vid, s1).lastInsertRowid;
  const vs2 = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total) VALUES (?,?,2,30000,60000)").run(vid, s2).lastInsertRowid;
  return { db, pid, vid, s1, s2, vs1, vs2 };
}

const registrar = { id: 7, role: 'registrar' };
const cashier = { id: 9, role: 'cashier' };
const line = (db, id) => db.prepare('SELECT * FROM visit_services WHERE id = ?').get(id);

test('полная отмена счёта удаляет неначатые строки визита', () => {
  const { db, vid, vs1, vs2 } = seed();
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs1, vs2] }, registrar);
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  assert.equal(line(db, vs1), undefined, 'added-строка исчезла из карточки');
  assert.equal(line(db, vs2), undefined, 'вторая строка тоже');
  assert.equal(db.prepare('SELECT status FROM invoices WHERE id = ?').get(invoice.id).status, 'void');
});

test('начатая и оказанная работа переживает отмену счёта', () => {
  const { db, vid, vs1, vs2 } = seed();
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs1, vs2] }, registrar);
  db.prepare("UPDATE visit_services SET status = 'in_progress' WHERE id = ?").run(vs1);
  db.prepare("UPDATE visit_services SET status = 'completed' WHERE id = ?").run(vs2);
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  assert.ok(line(db, vs1), 'in_progress остаётся');
  assert.ok(line(db, vs2), 'completed остаётся');
});

test('queued-строка удаляется вместе со своим номерком очереди', () => {
  const { db, vid, s1, vs1 } = seed();
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs1] }, registrar);
  db.prepare("UPDATE visit_services SET status = 'queued' WHERE id = ?").run(vs1);
  db.prepare('INSERT INTO service_queue_tickets (visit_service_id, visit_id, service_id, number, queue_key) VALUES (?,?,?,1,\'k\')')
    .run(vs1, vid, s1);
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  assert.equal(line(db, vs1), undefined, 'queued-строка исчезла');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM service_queue_tickets WHERE visit_service_id = ?').get(vs1).n, 0,
    'номерок отменённого визита не висит в очереди');
});

test('проданный товар возвращается на склад при отмене счёта', () => {
  const { db, vid, s1 } = seed();
  const prodId = db.prepare("INSERT INTO products (name, on_hand) VALUES ('Бинт', 10)").run().lastInsertRowid;
  // Продажа уже списала 3 со склада (dispense) — осталось 7.
  db.prepare('UPDATE products SET on_hand = 7 WHERE id = ?').run(prodId);
  const vsSale = db.prepare(`INSERT INTO visit_services (visit_id, service_id, clinic_item_id, quantity, unit_price, total)
                             VALUES (?,?,?,3,1000,3000)`).run(vid, s1, prodId).lastInsertRowid;
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsSale] }, registrar);
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  assert.equal(line(db, vsSale), undefined, 'строка продажи исчезла');
  assert.equal(db.prepare('SELECT on_hand FROM products WHERE id = ?').get(prodId).on_hand, 10, 'товар вернулся на склад');
  const move = db.prepare("SELECT * FROM stock_movements WHERE product_id = ? AND kind = 'void'").get(prodId);
  assert.ok(move, 'возврат оставил след в движениях склада');
  assert.equal(move.qty, 3);
});

test('строка с результатом лаборатории не удаляется, а освобождается', () => {
  const { db, vid, vs1 } = seed();
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs1] }, registrar);
  db.prepare("INSERT INTO lab_results (visit_service_id, value) VALUES (?, '5.1')").run(vs1);
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  const row = line(db, vs1);
  assert.ok(row, 'строка с клиническим следом остаётся');
  assert.equal(row.invoice_item_id, null, 'но от отменённого счёта отвязана');
});

test('строки чужих счетов и невыставленные строки не трогаются', () => {
  const { db, vid, vs1, vs2 } = seed();
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vs1] }, registrar);
  // vs2 остаётся невыставленной строкой того же визита.
  voidInvoice(db, { invoice_id: invoice.id }, cashier);
  assert.equal(line(db, vs1), undefined);
  assert.ok(line(db, vs2), 'невыставленная строка живёт своей жизнью');
});
