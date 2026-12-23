// SALES_KPI_V1 — «Отчёты → KPI менеджеров продаж».
//
// Деньги менеджера — то, что касса РЕАЛЬНО получила за период по пациентам,
// которых он завёл (patients.created_by), без кошелька (двойной счёт), без
// отменённых счетов, с ЧИСТЫМИ возвратами (не спрятанными фильтром amount>0).

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { salesKpiReport, RpcError } from './sales-kpi.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const DOCTOR = { id: 4, role: 'doctor', extra_roles: [] };

const FROM = '2025-01-01';
const TO = '2025-01-31';

function grant(db, role, level) {
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES (?, ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(role, JSON.stringify({ sections: ['reports-hub'], levels: { 'reports-hub': level } }));
}

// Менеджер А: 5% KPI, реально приносит деньги. Менеджер Б: 0% (ставки нет),
// зато добавляет строки услуг — должен попасть в таблицу без выплаты.
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent)
              VALUES (1,'admin','x','Админ','admin','',0)`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent)
              VALUES (2,'mgra','x','Менеджер А','registrar','percentage',5)`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent)
              VALUES (3,'mgrb','x','Менеджер Б','callcenter','',0)`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role)
              VALUES (4,'doc','x','Доктор Д','doctor')`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role)
              VALUES (9,'cash','x','Кассир К','cashier')`).run();

  // --- пациенты -------------------------------------------------------------
  // 101: заведён менеджером А ДО периода — деньги по нему считаются, но НЕ как money_new.
  db.prepare(`INSERT INTO patients (id, full_name, mrn, created_by, created_at)
              VALUES (101,'Пациент Старый','P-101',2,'2024-12-01T10:00:00Z')`).run();
  // 102: заведён менеджером А ВНУТРИ периода — считается и в money, и в money_new.
  db.prepare(`INSERT INTO patients (id, full_name, mrn, created_by, created_at)
              VALUES (102,'Пациент Новый','P-102',2,'2025-01-15T10:00:00Z')`).run();
  // 103: без автора (NULL) — деньги по нему уходят в «(без автора)».
  db.prepare(`INSERT INTO patients (id, full_name, mrn, created_by, created_at)
              VALUES (103,'Пациент Ничей','P-103',NULL,'2025-01-10T10:00:00Z')`).run();

  const inv = (id, patient, status) => db.prepare(`
    INSERT INTO invoices (id, invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_by, created_at)
    VALUES (?, ?, ?, 1, 0, 0, 0, ?, 2, '2025-01-01T00:00:00Z')
  `).run(id, 'INV-' + id, patient, status);
  const pay = (invoiceId, amount, method, paidAt) => db.prepare(`
    INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,?,9,?)
  `).run(invoiceId, amount, method, paidAt);

  // inv1: старый пациент, обычная оплата в периоде — 200000 в money, НЕ в money_new.
  inv(1, 101, 'paid');
  pay(1, 200000, 'cash', '2025-01-05T09:00:00Z');

  // inv2: новый пациент, оплата в периоде — 150000 в money И money_new.
  inv(2, 102, 'paid');
  pay(2, 150000, 'card', '2025-01-16T09:00:00Z');

  // inv3: кошелёк — не считается вовсе (иначе задвоили бы приём депозита).
  inv(3, 101, 'paid');
  pay(3, 50000, 'wallet', '2025-01-06T09:00:00Z');

  // inv4: отменённый счёт — платёж по нему не считается.
  inv(4, 101, 'void');
  pay(4, 999999, 'cash', '2025-01-07T09:00:00Z');

  // inv5: возврат нетто — 100000 - 30000 = 70000, оба ряда в периоде.
  inv(5, 101, 'paid');
  pay(5, 100000, 'cash', '2025-01-08T09:00:00Z');
  pay(5, -30000, 'cash', '2025-01-08T15:00:00Z');

  // inv6: платёж ВНЕ периода — не считается.
  inv(6, 101, 'paid');
  pay(6, 80000, 'cash', '2024-12-20T09:00:00Z');

  // inv7: пациент без автора — деньги в «(без автора)».
  inv(7, 103, 'paid');
  pay(7, 40000, 'cash', '2025-01-12T09:00:00Z');

  // --- crm_requests -----------------------------------------------------------
  const crm = (createdBy, createdAt) => db.prepare(`
    INSERT INTO crm_requests (full_name, phone, source, status, created_by, created_at)
    VALUES ('Заявка','+998900000000','call','in_process',?,?)
  `).run(createdBy, createdAt);
  crm(2, '2025-01-02T10:00:00Z');
  crm(2, '2025-01-03T10:00:00Z');
  crm(2, '2025-01-04T10:00:00Z');
  crm(3, '2025-01-05T10:00:00Z');
  crm(3, '2025-01-06T10:00:00Z');
  crm(2, '2024-12-25T10:00:00Z'); // вне периода — не должна попасть в счёт

  // --- visit_services (менеджер Б добавляет строки услуг) ---------------------
  const visitId = db.prepare(`
    INSERT INTO visits (patient_id, doctor_id, branch_id, visit_date, status)
    VALUES (102, 4, 1, '2025-01-16', 'arrived')
  `).run().lastInsertRowid;

  // Строка, привязанная к ОПЛАЧЕННОМУ счёту (inv2) — попадает в svc_paid.
  const iiId = db.prepare(`
    INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total)
    VALUES (2, 'Консультация', 1, 20000, 20000)
  `).run().lastInsertRowid;
  db.prepare(`
    INSERT INTO visit_services (visit_id, doctor_id, quantity, unit_price, total, created_by, invoice_item_id, created_at)
    VALUES (?, 4, 1, 20000, 20000, 3, ?, '2025-01-16T09:00:00Z')
  `).run(visitId, iiId);

  // Строка без привязки к счёту — попадает только в svc_lines/svc_listed.
  db.prepare(`
    INSERT INTO visit_services (visit_id, doctor_id, quantity, unit_price, total, created_by, created_at)
    VALUES (?, 4, 1, 30000, 30000, 3, '2025-01-17T09:00:00Z')
  `).run(visitId);

  // Строка ВНЕ периода — не должна попасть ни в один счётчик.
  db.prepare(`
    INSERT INTO visit_services (visit_id, doctor_id, quantity, unit_price, total, created_by, created_at)
    VALUES (?, 4, 1, 15000, 15000, 3, '2024-12-15T09:00:00Z')
  `).run(visitId);

  return db;
}

function byName(r, name) { return r.rows.find((row) => row[0] === name); }

test('деньги менеджера А: нетто с учётом возврата, без кошелька/void/вне периода', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const row = byName(r, 'Менеджер А');
  assert.ok(row, 'менеджер А должен быть в таблице');
  // money = 200000 (старый) + 150000 (новый) + 70000 (100000-30000 нетто) = 420000
  assert.equal(row[4], 420000, 'money');
  // money_new = только новый пациент 102
  assert.equal(row[5], 150000, 'money_new');
  // paying_patients = 2 различных пациента (101, 102)
  assert.equal(row[3], 2, 'paying_patients');
  // crm = 3 заявки в периоде (четвёртая — вне периода, не считается)
  assert.equal(row[1], 3, 'crm');
  // patients_added = только пациент 102 (заведён внутри периода)
  assert.equal(row[2], 1, 'patients_added');
  db.close();
});

test('KPI к выплате = 5% от money менеджера А', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const row = byName(r, 'Менеджер А');
  assert.equal(row[9], 5, 'kpi_pct');
  assert.equal(row[10], Math.round(420000 * 0.05), 'kpi_amount');
  db.close();
});

test('менеджер Б без ставки: услуги посчитаны, KPI = 0', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const row = byName(r, 'Менеджер Б');
  assert.ok(row, 'менеджер Б должен быть в таблице — у него есть заявки и услуги');
  assert.equal(row[6], 2, 'svc_lines — третья строка вне периода не считается');
  assert.equal(row[7], 50000, 'svc_listed = 20000 + 30000');
  assert.equal(row[8], 20000, 'svc_paid = только строка на оплаченном счёте');
  assert.equal(row[9], 0, 'kpi_pct без ставки — 0');
  assert.equal(row[10], 0, 'kpi_amount — 0');
  db.close();
});

test('«(без автора)» существует, содержит деньги NULL-пациента и стоит последней', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const last = r.rows[r.rows.length - 1];
  assert.equal(last[0], '(без автора)');
  assert.equal(last[4], 40000, 'money NULL-пациента');
  assert.equal(last[9], 0, 'kpi_pct всегда 0');
  assert.equal(last[10], 0, 'kpi_amount всегда 0');
  db.close();
});

test('строки отсортированы по money DESC, «(без автора)» — после всех', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const moneys = r.rows.map((row) => row[4]);
  for (let i = 1; i < moneys.length - 1; i++) {
    assert.ok(moneys[i - 1] >= moneys[i], 'убывающий порядок по money (кроме хвоста)');
  }
  assert.equal(r.rows[r.rows.length - 1][0], '(без автора)');
  db.close();
});

test('totals суммируют money/money_new/kpi_amount по всем строкам', () => {
  const db = seed();
  const r = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
  const sum = (i) => r.rows.reduce((s, row) => s + row[i], 0);
  assert.equal(r.totals.money, sum(4));
  assert.equal(r.totals.money_new, sum(5));
  assert.equal(r.totals.kpi_amount, sum(10));
  assert.equal(r.totals.money, 460000);
  db.close();
});

test('период по умолчанию — с первого числа текущего местного месяца по сегодня', () => {
  const db = seed();
  const r = salesKpiReport(db, {}, ADMIN);
  const t = today(db);
  assert.equal(r.from, t.slice(0, 7) + '-01');
  assert.equal(r.to, t);
  db.close();
});

test('мусорная дата — 400', () => {
  const db = seed();
  assert.throws(() => salesKpiReport(db, { from: 'вчера', to: TO }, ADMIN), RpcError);
  assert.throws(() => salesKpiReport(db, { from: TO, to: FROM }, ADMIN), RpcError, 'from > to запрещено');
  db.close();
});

test('доступ: доктор без гранта отклонён, с грантом на reports-hub — пускает, admin — всегда', () => {
  const db = seed();
  assert.throws(() => salesKpiReport(db, { from: FROM, to: TO }, DOCTOR), RpcError);
  grant(db, 'doctor', 'viewer');
  assert.doesNotThrow(() => salesKpiReport(db, { from: FROM, to: TO }, DOCTOR));
  assert.doesNotThrow(() => salesKpiReport(db, { from: FROM, to: TO }, ADMIN));
  db.close();
});
