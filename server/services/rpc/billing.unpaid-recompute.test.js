// UNPAID_RECOMPUTE_V1 — «Убрать» и «Заменить услугу» в НЕОПЛАЧЕННОМ счёте
// пересчитывают его так же, как create_invoice_for_visit считает новый.
//
// 1) Счёт на ноль. Консультация 50 000 + анализ 100 000, скидка 50 000 — к оплате
//    100 000. Пациент отказался от анализа, его убрали: 50 000 − 50 000 = 0, а счёт
//    оставался 'unpaid'. Оплатить его нельзя (record_payment: «balance due is 0»),
//    в долг не поставить, в «Приёме оплат» его нет (total_amount > 0), и консультация
//    навсегда «ожидает оплату» — в очередь её переводит только оплата. Новый счёт на
//    ноль create_invoice_for_visit закрывает сразу (FREE_SERVICE_V1); теперь и эти два пути.
//
// 2) Своя цена врача. create_invoice_for_visit берёт цену через unitPriceFor
//    (DOCTOR_OWN_PRICE_V1): у врача своя цена — она, а не каталог. «Заменить услугу»
//    брало каталог, и строка, уже стоящая в счёте, выставлялась не по той цене.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import {
  createInvoiceForVisit, removeUnpaidService, changeUnpaidService, recordPayment,
} from './billing.js';
import { cashierInvoices } from './cashier.js';

const REG  = { id: 7, role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' };
const CASH = { id: 9, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const DOC  = 2;

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (7,'r','x','Регистратор Тестов','registrar')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (9,'c','x','Кассир Тестов','cashier')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (2,'d','x','Врач Тестов','doctor',1)").run();
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Тестов Пациент')").run().lastInsertRowid;
  // Визит сегодня (по часам клиники) — как в живом случае: пациент у окошка.
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (?, ?, 'scheduled')")
    .run(pid, today(db) + 'T09:00:00Z').lastInsertRowid;
  const svc = (name, price) => db.prepare("INSERT INTO services (name, price, active) VALUES (?, ?, 1)").run(name, price).lastInsertRowid;
  return { db, pid, vid, svc };
}
function line(db, vid, serviceId, price, doctorId = DOC) {
  return db.prepare(`INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status)
                     VALUES (?, ?, ?, 1, ?, ?, 'added')`).run(vid, serviceId, doctorId, price, price).lastInsertRowid;
}
const lineStatus = (db, id) => db.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status;
const invoiceRow = (db, id) => db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
const err = (fn) => { try { fn(); } catch (e) { return e.status + ' ' + e.message; } return null; };
const outstandingIds = (db) => {
  const list = cashierInvoices(db, {}, CASH);
  const rows = Array.isArray(list) ? list : (list.invoices || list.rows || []);
  return rows.filter((r) => r.status !== 'paid').map((r) => r.id);
};

// ---- 1) счёт на ноль после «Убрать» / «Заменить» ----

test('«Убрать»: счёт обнулился скидкой — закрыт, оставшаяся услуга в очереди', () => {
  const { db, vid, svc } = seed();
  const consult = line(db, vid, svc('Консультация', 50000), 50000);
  const analysis = line(db, vid, svc('Анализ', 100000), 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [consult, analysis], discount_amount: 50000 }, REG);
  assert.equal(invoice.total_amount, 100000);
  assert.equal(invoice.status, 'unpaid');

  const r = removeUnpaidService(db, { visit_service_id: analysis }, CASH);

  const inv = invoiceRow(db, invoice.id);
  assert.deepEqual([inv.subtotal, inv.discount_amount, inv.total_amount], [50000, 50000, 0]);
  assert.equal(inv.status, 'paid', 'платить нечего — счёт закрыт, как новый счёт на ноль');
  assert.ok(inv.paid_at, 'у закрытого счёта есть время закрытия');
  assert.equal(r.invoice.status, 'paid', 'ответ RPC показывает тот же счёт');
  assert.equal(lineStatus(db, consult), 'queued', 'консультация не «ожидает оплату» вечно');
  assert.equal(db.prepare('SELECT status FROM visits WHERE id = ?').get(vid).status, 'arrived',
    'тот же приход, что у нового счёта на ноль (CRM_ARRIVAL_PATHS_V1)');
  assert.ok(!outstandingIds(db).includes(invoice.id), 'долгом в «Приёме оплат» не висит');
  assert.match(err(() => recordPayment(db, { invoice_id: invoice.id, amount: 1, method: 'cash' }, CASH)), /balance due is 0/);
  db.close();
});

test('«Убрать»: остаток больше нуля — счёт по-прежнему ждёт кассу', () => {
  const { db, vid, svc } = seed();
  const consult = line(db, vid, svc('Консультация', 50000), 50000);
  const analysis = line(db, vid, svc('Анализ', 100000), 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [consult, analysis], discount_amount: 20000 }, REG);

  removeUnpaidService(db, { visit_service_id: analysis }, CASH);

  const inv = invoiceRow(db, invoice.id);
  assert.deepEqual([inv.total_amount, inv.status, inv.paid_at], [30000, 'unpaid', null]);
  assert.equal(lineStatus(db, consult), 'added', 'денег нет — строка ждёт оплату, как раньше');
  assert.equal(db.prepare('SELECT status FROM visits WHERE id = ?').get(vid).status, 'scheduled');
  db.close();
});

test('«Заменить услугу»: новая услуга дешевле скидки — счёт закрыт, строка в очереди', () => {
  const { db, vid, svc } = seed();
  const a = svc('Консультация A', 100000);
  const b = svc('Консультация B', 50000);
  const l = line(db, vid, a, 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [l], discount_amount: 60000 }, REG);
  assert.equal(invoice.total_amount, 40000);

  const r = changeUnpaidService(db, { visit_service_id: l, new_service_id: b }, REG);

  const inv = invoiceRow(db, invoice.id);
  assert.deepEqual([inv.subtotal, inv.discount_amount, inv.total_amount], [50000, 50000, 0]);
  assert.equal(inv.status, 'paid');
  assert.ok(inv.paid_at);
  assert.equal(r.invoice.status, 'paid');
  assert.equal(lineStatus(db, l), 'queued');
  assert.equal(r.line.status, 'queued', 'ответ RPC — строка после закрытия счёта');
  db.close();
});

test('«Заменить услугу»: остаток больше нуля — счёт ждёт кассу', () => {
  const { db, vid, svc } = seed();
  const a = svc('Консультация A', 100000);
  const b = svc('Консультация B', 80000);
  const l = line(db, vid, a, 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [l], discount_amount: 60000 }, REG);

  changeUnpaidService(db, { visit_service_id: l, new_service_id: b }, REG);

  const inv = invoiceRow(db, invoice.id);
  assert.deepEqual([inv.total_amount, inv.status, inv.paid_at], [20000, 'unpaid', null]);
  assert.equal(lineStatus(db, l), 'added');
  db.close();
});

// ---- 2) своя цена врача при «Заменить услугу» ----

function setDoctorPrice(db, doctorId, serviceId, price) {
  db.prepare('UPDATE users SET service_rates = ? WHERE id = ?')
    .run(JSON.stringify([{ service_id: serviceId, pct: 10, price }]), doctorId);
}

test('«Заменить услугу» в счёте: цена — своя цена врача, как при выставлении', () => {
  const { db, vid, svc } = seed();
  const a = svc('Консультация A', 100000);
  const b = svc('Консультация B', 200000);
  setDoctorPrice(db, DOC, b, 300000);
  const l = line(db, vid, a, 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [l] }, REG);

  changeUnpaidService(db, { visit_service_id: l, new_service_id: b }, REG);

  // Контроль: та же услуга у того же врача, выставленная сразу.
  const l2 = line(db, vid, b, 0);
  const direct = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [l2] }, REG).invoice;
  assert.equal(direct.total_amount, 300000);

  const inv = invoiceRow(db, invoice.id);
  assert.equal(inv.total_amount, direct.total_amount, 'замена и прямое выставление — одна цена');
  const item = db.prepare('SELECT unit_price, total FROM invoice_items WHERE invoice_id = ?').get(invoice.id);
  assert.deepEqual([item.unit_price, item.total], [300000, 300000]);
  const vs = db.prepare('SELECT unit_price, total FROM visit_services WHERE id = ?').get(l);
  assert.deepEqual([vs.unit_price, vs.total], [300000, 300000], 'строка визита — то, что выставлено');
  db.close();
});

test('«Заменить услугу» без счёта: строка визита тоже по цене врача', () => {
  const { db, vid, svc } = seed();
  const a = svc('Консультация A', 100000);
  const b = svc('Консультация B', 200000);
  setDoctorPrice(db, DOC, b, 150000);
  const l = line(db, vid, a, 100000);

  const r = changeUnpaidService(db, { visit_service_id: l, new_service_id: b }, REG);

  assert.deepEqual([r.line.unit_price, r.line.total], [150000, 150000]);
  db.close();
});

test('«Заменить услугу»: нет своей цены у врача — цена из каталога', () => {
  const { db, vid, svc } = seed();
  const a = svc('Консультация A', 100000);
  const b = svc('Консультация B', 200000);
  const l = line(db, vid, a, 100000);
  const { invoice } = createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: [l] }, REG);

  changeUnpaidService(db, { visit_service_id: l, new_service_id: b }, REG);

  assert.equal(invoiceRow(db, invoice.id).total_amount, 200000);
  db.close();
});
