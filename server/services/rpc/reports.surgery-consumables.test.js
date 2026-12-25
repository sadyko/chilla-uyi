// SURGERY_CONSUMABLES_SPLIT_V1 — «Рентабельность операций»: расходники визита — один раз.
//
// «Списание» товара на визит (dispense_item) заводит СВОЮ строку визита (товар) и
// движение склада на неё, а не на строку операции. Поэтому расходники считаются по
// визиту. Раньше вся сумма визита ложилась на КАЖДУЮ операцию этого визита: две
// операции и 200 000 шовного материала давали «Расходники» 200 000 у обеих, «Итого»
// 400 000, а прибыль клиники занижалась на 200 000.
//
// Теперь сумма визита делится поровну между операциями этого визита — всеми его
// живыми (не отменёнными, не возвращёнными) строками операций, а не только теми, что
// попали в выбранный период или фильтр: доля строки не зависит от фильтра, и за всё
// время визит отдаёт свои расходники ровно один раз.
//
// Настоящими путями: «Списание» на визит и счёт визита. Имена выдуманы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { dispenseItem } from './inventory.js';
import { createInvoiceForVisit } from './billing.js';
import { runReport } from './reports.js';
import { reportTotals } from '../../../public/js/admin/views/report-totals.js';

const ADMIN = { id: 2, role: 'admin', extra_roles: [], full_name: 'Админ Тестов' };
const COST = 'Расходники (товары)';
const PROFIT = 'Прибыль клиники';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2, 'a', 'x', 'Админ Тестов', 'admin')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn, branch_id) VALUES (10, 'Тестова Анна', 'MRN-10', 1)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (201, 'Операция A', 1000000, 0)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (202, 'Операция B', 600000, 0)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (203, 'Операция C', 400000, 0)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (204, 'Консультация', 100000, 0)").run();
  // Себестоимость 100 000 за штуку (средняя цена закупки).
  db.prepare("INSERT INTO products (id, name, unit, sale_price, on_hand, avg_cost, active) VALUES (300, 'Шовный материал', 'pcs', 0, 100, 100000, 1)").run();
  return db;
}

const visit = (db) => db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date, status) VALUES (10, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'arrived')")
  .run().lastInsertRowid;
const line = (db, visitId, serviceId) => {
  const price = db.prepare('SELECT price FROM services WHERE id = ?').get(serviceId).price;
  return db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (?, ?, 1, ?, ?, 'added')")
    .run(visitId, serviceId, price, price).lastInsertRowid;
};
const bill = (db, visitId, ids) => createInvoiceForVisit(db, { visit_id: visitId, visit_service_ids: ids }, ADMIN).invoice;

const surgery = (db, from = today(db), to = today(db)) => runReport(db, { kind: 'surgery_profit', from, to }, ADMIN);
const cell = (r, row, name) => row[r.columns.indexOf(name)];
const byOp = (r) => Object.fromEntries(r.rows.map((x) => [cell(r, x, 'Операция'), [cell(r, x, COST), cell(r, x, PROFIT)]]));
function hubTotals(r) {
  const t = reportTotals(r.columns.map((c) => ({ label: c })), r.rows, (x, _c, ci) => x[ci],
    (_c, ci) => r.rows.some((x) => typeof x[ci] === 'number'));
  return Object.fromEntries(r.columns.map((c, i) => [c, t[i]]));
}

test('две операции в одном визите, 200 000 расходников: «Итого» расходников — 200 000, не 400 000', () => {
  const db = seed();
  const v = visit(db);
  const a = line(db, v, 201), b = line(db, v, 202), cons = line(db, v, 204);
  const product = dispenseItem(db, { product_id: 300, quantity: 2, visit_id: v }, ADMIN).visit_service_id;   // 2 × 100 000
  bill(db, v, [a, b, cons, product]);

  const r = surgery(db);
  assert.equal(r.rows.length, 2, 'консультация и товар — не операции');
  const t = hubTotals(r);
  assert.equal(t[COST], 200000, 'расходники визита — один раз');
  assert.equal(t[PROFIT], 1400000, '1 000 000 + 600 000 − 200 000');
  assert.deepEqual(byOp(r), { 'Операция A': [100000, 900000], 'Операция B': [100000, 500000] }, 'поровну между операциями визита');
  db.close();
});

test('одна операция в визите — все расходники визита на ней, как и раньше', () => {
  const db = seed();
  const v = visit(db);
  const a = line(db, v, 201), cons = line(db, v, 204);
  const product = dispenseItem(db, { product_id: 300, quantity: 2, visit_id: v }, ADMIN).visit_service_id;
  bill(db, v, [a, cons, product]);
  assert.deepEqual(byOp(surgery(db)), { 'Операция A': [200000, 800000] });
  db.close();
});

test('три операции: доли в сумме дают расходники визита до тийина', () => {
  const db = seed();
  const v = visit(db);
  const ids = [line(db, v, 201), line(db, v, 202), line(db, v, 203)];
  const product = dispenseItem(db, { product_id: 300, quantity: 2, visit_id: v }, ADMIN).visit_service_id;
  bill(db, v, [...ids, product]);
  const r = surgery(db);
  const shares = r.rows.map((x) => cell(r, x, COST));
  assert.equal(shares.length, 3);
  assert.equal(Math.round(shares.reduce((n, s) => n + s, 0) * 100) / 100, 200000);
  for (const s of shares) assert.ok(Math.abs(s - 200000 / 3) < 0.02, 'поровну: ' + s);
  db.close();
});

test('операции визита в разных периодах: доля строки не зависит от периода, визит считается один раз', () => {
  const db = seed();
  const v = visit(db);
  const a = line(db, v, 201), b = line(db, v, 202);
  const product = dispenseItem(db, { product_id: 300, quantity: 2, visit_id: v }, ADMIN).visit_service_id;
  const first = bill(db, v, [a, product]);
  bill(db, v, [b]);
  // Первый счёт выписан вчера (не оплачен — в отчёте он на дне выставления).
  db.prepare("UPDATE invoices SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day') WHERE id = ?").run(first.id);
  const yday = db.prepare("SELECT date(?, '-1 day') d").get(today(db)).d;

  assert.deepEqual(byOp(surgery(db, yday, yday)), { 'Операция A': [100000, 900000] });
  assert.deepEqual(byOp(surgery(db)), { 'Операция B': [100000, 500000] });
  assert.equal(hubTotals(surgery(db, yday, today(db)))[COST], 200000, 'за оба дня — ровно расходники визита');
  db.close();
});
