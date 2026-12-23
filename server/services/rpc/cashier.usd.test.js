// USD_PAY_V1 — ящик: сумы и доллары отдельно. Сдача сумами уменьшает сумы,
// доллары копятся отдельно, изъять больше долларов, чем лежит, нельзя.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment } from './billing.js';
import { cashShiftSummary, cashMove, shiftReport, autoCloseStaleShifts, closeCashShift } from './cashier.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const mk = (total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + Math.random(), total, total).lastInsertRowid;
  return { db, mk };
}

test('сдача сумами уменьшает сумы, доллары — отдельно', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(500000), amount: 500000, method: 'cash' }, CASHIER);
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_drawer, 400000);   // 500 000 − 100 000 сдачи
  assert.equal(s.expected_usd, 100);
  assert.equal(s.totals.usd, 1100000);        // в итог оплат — зачтённые сумы
  assert.equal(s.totals.total, 1600000);
});

test('изъять доллары: не больше, чем лежит; сумовый ящик не трогает', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1200000), method: 'usd', usd: 100, rate: 12000 }, CASHIER);
  assert.throws(() => cashMove(db, { kind: 'out', amount: 150, currency: 'USD', article: 'Инкассация' }, CASHIER), /\$100/);
  cashMove(db, { kind: 'out', amount: 60, currency: 'USD', article: 'Инкассация' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_usd, 40);
  assert.equal(s.expected_drawer, 0);
  assert.equal(s.usd_out, 60);
  assert.throws(() => cashMove(db, { kind: 'in', amount: 5, currency: 'EUR' }, CASHIER), /валют/);
});

test('X-отчёт видит доллары, закрытие смены пишет expected_usd', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1200000), method: 'usd', usd: 100, rate: 12000 }, CASHIER);
  const r = shiftReport(db, {}, CASHIER);
  assert.equal(r.expected_usd, 100);
  assert.equal(r.payments[0].usd_amount, 100);
  db.prepare("UPDATE cash_shifts SET opened_at = '2000-01-01T08:00:00Z'").run();
  autoCloseStaleShifts(db);
  assert.equal(db.prepare('SELECT expected_usd FROM cash_shifts').get().expected_usd, 100);
});

test('ручное закрытие смены пишет expected_usd', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const sh = db.prepare('SELECT id FROM cash_shifts').get();
  closeCashShift(db, { shift_id: sh.id, counted_amount: 0 }, CASHIER);
  const c = db.prepare('SELECT expected_amount, expected_usd FROM cash_shifts').get();
  assert.equal(c.expected_usd, 100);
  assert.equal(c.expected_amount, -100000);
});

test('«Внести» долларов прибавляет к $ ящику; «Изъять» сумов — за вычетом сдачи', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(500000), amount: 500000, method: 'cash' }, CASHIER);
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  cashMove(db, { kind: 'in', amount: 50, currency: 'USD' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_usd, 150);
  assert.equal(s.expected_drawer, 400000);   // 500 000 − 100 000 сдачи
  assert.throws(() => cashMove(db, { kind: 'out', amount: 400001 }, CASHIER), /400000/);
  cashMove(db, { kind: 'out', amount: 400000 }, CASHIER);
  assert.equal(cashShiftSummary(db, {}, CASHIER).expected_drawer, 0);
});

test('доллары в движении — только целые: 10.004 и 0.001 отказаны, 10 принят', () => {
  const { db } = seed();
  cashShiftSummary(db, {}, CASHIER);   // смена открывается сама
  assert.throws(() => cashMove(db, { kind: 'in', amount: 10.004, currency: 'USD' }, CASHIER), /целое/);
  assert.throws(() => cashMove(db, { kind: 'in', amount: 0.001, currency: 'USD' }, CASHIER), /целое/);
  cashMove(db, { kind: 'in', amount: 10, currency: 'USD' }, CASHIER);
  assert.equal(cashShiftSummary(db, {}, CASHIER).expected_usd, 10);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM cash_movements').get().c, 1);
});
