// UNPAID_PRODUCT_LINE_V1 — строка визита с выданным товаром (clinic_item_id) в
// «Убрать» (remove_unpaid_service) и «Заменить услугу» (change_unpaid_service).
//
// Товар списывается со склада в момент выдачи (dispense_item: on_hand − qty, движение
// 'dispense'). «Убрать» удаляло строку и её неоплаченный счёт, но склад не возвращало:
// три бинта пропадали — не в счёте, не на полке, и ни одно движение этого не объясняет.
// void_dispense и void_invoice товар возвращают. «Заменить услугой» оставляло строке
// clinic_item_id, добавляло service_id, а товар так и оставался списанным.
// Теперь «Убрать» возвращает товар зеркально void_dispense, а замену товара услугой
// сервер не делает.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit, removeUnpaidService, changeUnpaidService } from './billing.js';
import { dispenseItem } from './inventory.js';
import { STRINGS } from '../../../public/js/admin/i18n-strings.js';

const NURSE = { id: 3, role: 'nurse', extra_roles: [], full_name: 'Сестра Тестова' };
const REG   = { id: 7, role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' };
const CASH  = { id: 9, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const NOT_A_SERVICE = 'Это товар со склада — его не заменяют услугой. Уберите строку (товар вернётся на склад) и добавьте услугу.';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  for (const u of [NURSE, REG, CASH]) {
    db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, 'x', ?, ?)")
      .run(u.id, 'u' + u.id, u.full_name, u.role);
  }
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Тестов Пациент')").run();
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (10, strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run().lastInsertRowid;
  const pid = db.prepare("INSERT INTO products (name, unit, sale_price, on_hand, active) VALUES ('Бинт', 'шт', 15000, 10, 1)").run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO services (name, price, active) VALUES ('Перевязка', 80000, 1)").run().lastInsertRowid;
  return { db, vid, pid, sid };
}
const onHand = (db, pid) => db.prepare('SELECT on_hand FROM products WHERE id = ?').get(pid).on_hand;
const moves = (db, pid) => db.prepare('SELECT kind, qty, reference_id FROM stock_movements WHERE product_id = ? ORDER BY id').all(pid);
const err = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };

test('«Убрать» выданный товар со счётом: счёт удалён, товар вернулся на склад с движением void', () => {
  const { db, vid, pid } = seed();
  const vsId = dispenseItem(db, { product_id: pid, quantity: 3, visit_id: vid }, NURSE).visit_service_id;
  assert.equal(onHand(db, pid), 7);
  createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsId] }, REG);

  const r = removeUnpaidService(db, { visit_service_id: vsId }, CASH);

  assert.deepEqual([r.removed, r.invoice_deleted], [true, true]);
  assert.equal(onHand(db, pid), 10, '3 бинта снова на полке');
  assert.deepEqual(moves(db, pid), [
    { kind: 'dispense', qty: -3, reference_id: vsId },
    { kind: 'void', qty: 3, reference_id: vsId },
  ], 'движение объясняет возврат');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM visit_services').get().n, 0);
  db.close();
});

test('«Убрать» выданный товар без счёта: товар вернулся', () => {
  const { db, vid, pid } = seed();
  const vsId = dispenseItem(db, { product_id: pid, quantity: 2, visit_id: vid }, NURSE).visit_service_id;
  assert.equal(onHand(db, pid), 8);

  removeUnpaidService(db, { visit_service_id: vsId }, REG);

  assert.equal(onHand(db, pid), 10);
  assert.deepEqual(moves(db, pid).map((m) => [m.kind, m.qty]), [['dispense', -2], ['void', 2]]);
  db.close();
});

test('«Убрать» товар из счёта с услугой: счёт пересчитан, товар вернулся, услуга осталась', () => {
  const { db, vid, pid, sid } = seed();
  const vsProd = dispenseItem(db, { product_id: pid, quantity: 3, visit_id: vid }, NURSE).visit_service_id;
  const vsSvc = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                            VALUES (?, ?, 1, 80000, 80000, 'added')`).run(vid, sid).lastInsertRowid;
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsProd, vsSvc] }, REG);
  assert.equal(invoice.total_amount, 125000);

  const r = removeUnpaidService(db, { visit_service_id: vsProd }, CASH);

  assert.equal(r.invoice_deleted, false);
  assert.equal(r.invoice.total_amount, 80000);
  assert.equal(onHand(db, pid), 10);
  db.close();
});

test('«Убрать» услугу склад не трогает', () => {
  const { db, vid, pid, sid } = seed();
  const vsSvc = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                            VALUES (?, ?, 1, 80000, 80000, 'added')`).run(vid, sid).lastInsertRowid;
  removeUnpaidService(db, { visit_service_id: vsSvc }, REG);
  assert.equal(onHand(db, pid), 10);
  assert.deepEqual(moves(db, pid), []);
  db.close();
});

test('«Заменить услугу» на строке с товаром — отказ, строка и склад как были', () => {
  const { db, vid, pid, sid } = seed();
  const vsId = dispenseItem(db, { product_id: pid, quantity: 3, visit_id: vid }, NURSE).visit_service_id;
  createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [vsId] }, REG);
  const before = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
  const invBefore = db.prepare('SELECT * FROM invoices').all();

  assert.deepEqual(err(() => changeUnpaidService(db, { visit_service_id: vsId, new_service_id: sid }, REG)), [400, NOT_A_SERVICE]);

  assert.deepEqual(db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId), before);
  assert.deepEqual(db.prepare('SELECT * FROM invoices').all(), invBefore);
  assert.equal(onHand(db, pid), 7, 'склад не изменился');
  db.close();
});

test('отказ замены переведён: ru, en, uz', () => {
  const e = STRINGS[NOT_A_SERVICE];
  assert.ok(e, 'строка в словаре');
  assert.equal(e.ru, NOT_A_SERVICE);
  assert.ok(e.en && e.uz, 'en и uz');
  assert.doesNotMatch(e.uz, /['\u0400-\u04FF]/, 'uz без прямого апострофа и кириллицы');
});
