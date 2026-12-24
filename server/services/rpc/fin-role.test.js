// FIN_ROLE_V1 — роль «Финансист» (finance) существует, есть во всех списках
// ролей и НЕ читает таблицы пациентов: её экраны — курс, отчёты, а с шагом 2 —
// деньги клиники. Читает только то, что оболочка программы грузит при входе.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VALID_ROLES, FIN_ROLES, hasAnyRole } from '../roles.js';
import { canRead } from '../../db/schema-registry.js';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';

test('finance — допустимая роль; FIN_ROLES = админ и финансист', () => {
  assert.ok(VALID_ROLES.includes('finance'));
  assert.deepEqual(FIN_ROLES, ['admin', 'finance']);
});

test('доп. роль finance считается', () => {
  assert.equal(hasAnyRole({ role: 'cashier', extra_roles: ['finance'] }, FIN_ROLES), true);
  assert.equal(hasAnyRole({ role: 'cashier', extra_roles: [] }, FIN_ROLES), false);
});

// То, что admin.js и его помощники читают через /api/db у ЛЮБОГО вошедшего:
// users и role_permissions (applyActorPermissions), doc_settings и doc_branding
// (loadDocBrandingAsync), companies (notifications.js), user_branches и branches
// (branch-context.js; branches ещё и фильтр филиалов в «Отчётах»).
const SHELL = ['users', 'role_permissions', 'doc_settings', 'doc_branding', 'companies', 'user_branches', 'branches'];
const PATIENT_TABLES = ['patients', 'visits', 'lab_results', 'patient_vitals', 'admission_prescriptions', 'patient_conditions', 'invoices', 'payments'];

test('finance читает то, что оболочка грузит при входе', () => {
  for (const t of SHELL) assert.ok(canRead(t, ['finance']), 'должен читать ' + t);
});

test('finance не читает таблицы пациентов', () => {
  for (const t of PATIENT_TABLES) assert.equal(canRead(t, ['finance']), false, 'не должен читать ' + t);
});

// Решение владельца (2026-12-24): в денежных отчётах «Отчётов» финансист видит ФИО,
// карту (МРН) и телефон пациента — как кассир. Медицинских данных он не видит, и
// таблицы пациентов через /api/db ему по-прежнему закрыты.
test('finance: отчёт «Счета» показывает ФИО, МРН и телефон пациента; таблицы пациентов закрыты', () => {
  const db = openDb(':memory:'); migrate(db);
  const pid = db.prepare(`INSERT INTO patients (full_name, mrn, phone, gender, branch_id, created_at)
                          VALUES ('Пациент Отчёта', 'P-26-77', '+998900000077', 'female', 1, '2026-08-05T09:00:00Z')`).run().lastInsertRowid;
  db.prepare(`INSERT INTO invoices (invoice_number, patient_id, total_amount, paid_amount, status, created_at)
              VALUES ('INV-FIN-1', ?, 100000, 0, 'unpaid', '2026-08-05T09:30:00Z')`).run(pid);

  const r = getRpc('run_report')(db, { kind: 'invoices_full', from: '2026-08-01', to: '2026-08-31' },
    { id: 6, role: 'finance', extra_roles: [] });
  const col = (name) => r.columns.indexOf(name);
  const row = r.rows.find((x) => x[col('№ счёта')] === 'INV-FIN-1');
  assert.ok(row, 'счёт пациента есть в отчёте');
  assert.equal(row[col('Пациент')], 'Пациент Отчёта');
  assert.equal(row[col('МРН')], 'P-26-77');
  assert.equal(row[col('Телефон')], '+998900000077');

  for (const t of PATIENT_TABLES) assert.equal(canRead(t, ['finance']), false, 'не должен читать ' + t);
  db.close();
});

// Решение владельца открывает ФИО только в денежных отчётах. Старые виды
// run_report — голые выборки из таблиц («visits» — дата, пациент, врач, тип и
// статус визита; «patients» — список карт), и они отдают только то, что
// вызывающий прочёл бы сам через /api/db. Финансист этих таблиц не читает.
test('finance: run_report «visits» и «patients» — 403, «Счета» с ФИО пациента — как прежде', () => {
  const db = openDb(':memory:'); migrate(db);
  const pid = db.prepare(`INSERT INTO patients (full_name, mrn, phone, gender, branch_id, created_at)
                          VALUES ('Пациент Визита', 'P-26-78', '+998900000078', 'male', 1, '2026-08-05T09:00:00Z')`).run().lastInsertRowid;
  db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date, status) VALUES (?, 1, '2026-08-05T09:10:00Z', 'scheduled')").run(pid);
  db.prepare(`INSERT INTO invoices (invoice_number, patient_id, total_amount, paid_amount, status, created_at)
              VALUES ('INV-FIN-2', ?, 50000, 0, 'unpaid', '2026-08-05T09:30:00Z')`).run(pid);
  const FIN = { id: 6, role: 'finance', extra_roles: [] };
  const range = { from: '2026-08-01', to: '2026-08-31' };
  const refused = (e) => e.status === 403 && e.message === 'Раздел «Отчёты» вам не выдан.';

  for (const kind of ['visits', 'patients']) {
    assert.throws(() => getRpc('run_report')(db, { kind, ...range }, FIN), refused, kind);
  }
  // и остальные старые выборки: их таблиц финансист через /api/db тоже не читает
  for (const kind of ['payments', 'invoices', 'services', 'stock_movements']) {
    assert.throws(() => getRpc('run_report')(db, { kind, ...range }, FIN), refused, kind);
  }

  const r = getRpc('run_report')(db, { kind: 'invoices_full', ...range }, FIN);
  const row = r.rows.find((x) => x[r.columns.indexOf('№ счёта')] === 'INV-FIN-2');
  assert.ok(row, 'счёт пациента есть в отчёте');
  assert.equal(row[r.columns.indexOf('Пациент')], 'Пациент Визита');
  db.close();
});
