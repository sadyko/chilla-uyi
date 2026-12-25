// EASYMED_REVIEW clinical-visits-queue-3 — «База пациентов»: баланс, визиты,
// регистратор и последний визит.
//
// Список пациентов звал supabase.rpc('patient_base_aggregates'), а на сервере
// такого RPC не было (501 rpc_not_implemented). Ошибку браузер только писал в
// консоль, поэтому у КАЖДОГО пациента «Баланс» был «0 сум», «Визитов» — 0,
// «Регистратор» — «—», а «Последний визит» — день регистрации. Депозит, принятый
// в кассе, в базе пациентов так и не появлялся.
//
// Баланс — по правилу депозита (deposit_balance: принято − потрачено −
// возвращено) минус то, что пациент ещё должен по СВОИМ открытым счетам. Счёт
// плательщика (страховая, организация) — не долг пациента.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { getRpc } from './index.js';
import { cashDeposit, depositBalance } from './deposits.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const REG = { id: 2, role: 'registrar', extra_roles: [] };
const NURSE = { id: 3, role: 'nurse', extra_roles: [] };
const FIN = { id: 4, role: 'finance', extra_roles: [] };

const plusDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

function seed() {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)');
  u.run(1, 'k', 'x', 'Кассир Тестов', 'cashier');
  u.run(2, 'r', 'x', 'Регистратор Тестова', 'registrar');
  u.run(3, 'n', 'x', 'Сестра Тестова', 'nurse');
  u.run(4, 'f', 'x', 'Финансист Тестов', 'finance');
  db.prepare("INSERT INTO payers (id, name, kind) VALUES (7, 'Страховая Тест', 'insurance')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn, created_by, payer_id) VALUES (10, 'Вымышленова Анна', 'MRN-10', 2, 7)").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (11, 'Придуманов Борис', 'MRN-11')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (12, 'Сочинёнов Виктор', 'MRN-12')").run();
  return db;
}

function visit(db, patientId, day, status = 'scheduled') {
  return db.prepare('INSERT INTO visits (patient_id, visit_date, status) VALUES (?, ?, ?)').run(patientId, day + 'T05:00:00Z', status).lastInsertRowid;
}
function invoice(db, { patientId, total, paid = 0, status = 'unpaid', payerId = null }) {
  return db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status, payer_id)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('INV-T-' + Math.random().toString(36).slice(2, 8), patientId, total, total, paid, status, payerId).lastInsertRowid;
}

test('patient_base_aggregates зарегистрирован (раньше — 501 rpc_not_implemented)', () => {
  assert.equal(typeof getRpc('patient_base_aggregates'), 'function',
    'список пациентов зовёт этот RPC; без него баланс, визиты и регистратор у всех нули');
});

test('баланс, визиты, регистратор, плательщик и последний визит — по каждому пациенту', () => {
  const db = seed();
  const rpc = getRpc('patient_base_aggregates');
  assert.ok(rpc, 'RPC есть');
  const t = today(db);

  // 10: депозит 500 000 из окна кассы, свой счёт 100 000 оплачен на 30 000,
  // счёт страховой 900 000 (не долг пациента), отменённый счёт 50 000.
  cashDeposit(db, { patient_id: 10, amount: 500000, currency: 'UZS' }, CASHIER);
  invoice(db, { patientId: 10, total: 100000, paid: 30000, status: 'partial' });
  invoice(db, { patientId: 10, total: 900000, payerId: 7 });
  invoice(db, { patientId: 10, total: 50000, status: 'void' });
  // визиты: два прошедших, один отменённый и один записанный вперёд
  visit(db, 10, plusDays(t, -30));
  visit(db, 10, plusDays(t, -2), 'arrived');
  visit(db, 10, plusDays(t, -1), 'cancelled');
  visit(db, 10, plusDays(t, 5));
  // 11: только долг, визитов нет
  invoice(db, { patientId: 11, total: 120000, status: 'debt' });

  const rows = rpc(db, { p_ids: [10, 11, 12] }, REG);
  const by = Object.fromEntries(rows.map((r) => [r.patient_id, r]));

  assert.equal(depositBalance(db, { patient_id: 10 }, REG).balance, 500000, 'депозит на карточке');
  assert.equal(by[10].balance, 430000, 'депозит 500 000 минус долг по своему счёту 70 000');
  assert.equal(by[10].visit_count, 2, 'отменённый и записанный вперёд визиты не считаются');
  assert.equal(by[10].last_visit, plusDays(t, -2), 'последний состоявшийся визит, местный день');
  assert.equal(by[10].registrar, 'Регистратор Тестова');
  assert.equal(by[10].insurer, 'Страховая Тест');
  assert.equal(by[10].payer_type, 'insurance');

  assert.equal(by[11].balance, -120000, 'долг без депозита — минус');
  assert.equal(by[11].visit_count, 0);
  assert.equal(by[11].last_visit, null, 'визитов не было — дня регистрации здесь нет');

  assert.deepEqual([by[12].balance, by[12].visit_count, by[12].registrar], [0, 0, '']);
  db.close();
});

test('роли: кто читает пациентов — читает и итоги; финансист — нет; ввод проверяется', () => {
  const db = seed();
  const rpc = getRpc('patient_base_aggregates');
  assert.ok(rpc, 'RPC есть');
  assert.equal(rpc(db, { p_ids: [10] }, NURSE).length, 1);
  assert.equal(rpc(db, { p_ids: [10] }, CASHIER).length, 1);
  assert.throws(() => rpc(db, { p_ids: [10] }, FIN), (e) => e.status === 403);
  assert.throws(() => rpc(db, { p_ids: 'x' }, REG), (e) => e.status === 400);
  assert.throws(() => rpc(db, { p_ids: [0] }, REG), (e) => e.status === 400);
  assert.deepEqual(rpc(db, { p_ids: [] }, REG), []);
  assert.deepEqual(rpc(db, { p_ids: [999] }, REG), [], 'чужой или несуществующий id — просто нет строки');
  db.close();
});
