// EASYMED_REVIEW inventory-procurement-6 — отчёт «Закупки», колонка «Поставщик / примечание».
//
// «Принять» (receive_stock_lines) хранит поставщика в stock_movements.supplier_id, а
// примечание пишет пустым. Отчёт брал только sm.note, поэтому у каждого прихода через
// «Принять» колонка поставщика была пустой, а приход по заказу показывал «PO PO-…»
// без поставщика. Теперь колонка — имя поставщика (своё у движения, иначе поставщик
// заказа) и, если есть, примечание через « · ». Колонок по-прежнему шесть.
//
// Настоящими путями: «Принять», приём заказа, импорт из Excel. Имена выдуманы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { receiveStockLines, receivePurchaseOrder, importProductsExcel } from './procurement.js';
import { runReport } from './reports.js';

const ADMIN = { id: 2, role: 'admin', extra_roles: [], full_name: 'Админ Тестов' };
const FROM = '2026-08-01', TO = '2026-08-31';
const SUP = 'Поставщик / примечание';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2, 'a', 'x', 'Админ Тестов', 'admin')").run();
  const supA = db.prepare("INSERT INTO suppliers (name) VALUES ('ООО Пример-Фарм')").run().lastInsertRowid;
  const supB = db.prepare("INSERT INTO suppliers (name) VALUES ('ООО Тест-Снаб')").run().lastInsertRowid;
  const cath = db.prepare("INSERT INTO products (name, unit, base_unit, on_hand, avg_cost, active) VALUES ('Катетер тест', 'шт', 'шт', 0, 0, 1)").run().lastInsertRowid;
  const gauze = db.prepare("INSERT INTO products (name, unit, base_unit, on_hand, avg_cost, active) VALUES ('Марля тест', 'шт', 'шт', 0, 0, 1)").run().lastInsertRowid;
  return { db, supA, supB, cath, gauze };
}

// Все приходы — в один день августа, чтобы период отчёта был постоянным.
const pinDates = (db) => db.prepare("UPDATE stock_movements SET created_at = '2026-08-10T09:00:00Z'").run();
const rowsOf = (db) => {
  const r = runReport(db, { kind: 'procurement', from: FROM, to: TO }, ADMIN);
  assert.deepEqual(r.columns, ['Дата', 'Товар', SUP, 'Количество', 'Цена за ед.', 'Сумма'], 'шесть колонок, как раньше');
  return r.rows;
};

test('-6: «Принять» с поставщиком — поставщик в колонке «Поставщик / примечание»', () => {
  const { db, supA, cath } = seed();
  receiveStockLines(db, { lines: [{ product_id: cath, qty: 3, unit: 'base', unit_cost: 7000, supplier_id: supA }] }, ADMIN);
  pinDates(db);
  assert.deepEqual(rowsOf(db), [['2026-08-10', 'Катетер тест', 'ООО Пример-Фарм', 3, 7000, 21000]]);
});

test('-6: поставщик и примечание вместе; без поставщика — только примечание или пусто', () => {
  const { db, supA, cath, gauze } = seed();
  receiveStockLines(db, { lines: [{ product_id: cath, qty: 1, unit: 'base', unit_cost: 100, supplier_id: supA }], note: 'срочная поставка' }, ADMIN);
  receiveStockLines(db, { lines: [{ product_id: gauze, qty: 2, unit: 'base', unit_cost: 50 }], note: 'от соседей' }, ADMIN);
  receiveStockLines(db, { lines: [{ product_id: gauze, qty: 4, unit: 'base', unit_cost: 50 }] }, ADMIN);
  pinDates(db);
  const rows = rowsOf(db);
  assert.equal(rows.length, 3);
  const cell = (qty, product) => rows.find((r) => r[3] === qty && r[1] === product)[2];
  assert.equal(cell(1, 'Катетер тест'), 'ООО Пример-Фарм · срочная поставка');
  assert.equal(cell(2, 'Марля тест'), 'от соседей');
  assert.equal(cell(4, 'Марля тест'), '');
});

test('-6: приход по заказу — поставщик заказа и номер заказа', () => {
  const { db, supB, cath } = seed();
  const po = db.prepare("INSERT INTO purchase_orders (po_number, supplier_id) VALUES ('PO-77', ?)").run(supB).lastInsertRowid;
  db.prepare('INSERT INTO purchase_order_items (po_id, product_id, qty_ordered, unit_cost) VALUES (?,?,?,?)').run(po, cath, 5, 2000);
  receivePurchaseOrder(db, { po_id: po }, ADMIN);
  pinDates(db);
  assert.deepEqual(rowsOf(db), [['2026-08-10', 'Катетер тест', 'ООО Тест-Снаб · PO PO-77', 5, 2000, 10000]]);
});

test('-6: импорт из Excel — как раньше, примечание «Импорт из Excel»', () => {
  const { db } = seed();
  importProductsExcel(db, { rows: [{ name: 'Бинт тест', unit: 'шт', qty: 2, unit_cost: 300, supplier: 'ООО Тест-Снаб' }] }, ADMIN);
  pinDates(db);
  assert.deepEqual(rowsOf(db), [['2026-08-10', 'Бинт тест', 'Импорт из Excel', 2, 300, 600]]);
});
