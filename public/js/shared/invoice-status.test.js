import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceTotals, isOutstanding, isVoided, OUTSTANDING_STATUSES } from './invoice-status.js';

// Боевой случай, с которого всё началось: карточка Рустамовой (P-26-20640).
// Шапка показывала 727 500, вкладка «Счёт» — 1 462 500. Разница ровно в двух
// отменённых счетах.
const RUSTAMOVA = [
  { invoice_number: 'INV-26-02832', total_amount: 100000, paid_amount: 0, status: 'void' },
  { invoice_number: 'INV-26-04938', total_amount: 635000, paid_amount: 0, status: 'void' },
  { invoice_number: 'INV-26-05135', total_amount: 727500, paid_amount: 0, status: 'unpaid' },
];

test('отменённые счета не попадают ни в долг, ни в выставлено', () => {
  const t = invoiceTotals(RUSTAMOVA);
  assert.equal(t.outstanding, 727500, 'долг — только живой счёт');
  assert.equal(t.billed, 727500, '1 462 500 — это сумма с отменёнными');
  assert.equal(t.paid, 0);
  assert.equal(t.voided, 735000, 'отменённое считаем отдельно, чтобы можно было показать');
});

// Статус 'debt' — не «оплачено», а «заплатит позже». Его потеря уже стоила
// отчётам и дашборду правильных цифр (см. domain/money.js).
test('счёт, отложенный в долг, остаётся долгом', () => {
  assert.ok(isOutstanding('debt'));
  assert.ok(OUTSTANDING_STATUSES.includes('debt'));
  const t = invoiceTotals([{ total_amount: 500000, paid_amount: 200000, status: 'debt' }]);
  assert.equal(t.outstanding, 300000);
  assert.equal(t.billed, 500000, 'выставлен он всё-таки был');
});

test('оплаченный счёт входит в выставлено и оплачено, но не в долг', () => {
  const t = invoiceTotals([{ total_amount: 300000, paid_amount: 300000, status: 'paid' }]);
  assert.deepEqual([t.billed, t.paid, t.outstanding], [300000, 300000, 0]);
});

test('переплата не даёт отрицательного долга', () => {
  const t = invoiceTotals([{ total_amount: 100000, paid_amount: 150000, status: 'partial' }]);
  assert.equal(t.outstanding, 0);
});

test('пустой и отсутствующий список дают нули, а не NaN', () => {
  for (const v of [[], null, undefined]) {
    assert.deepEqual(invoiceTotals(v), { billed: 0, paid: 0, outstanding: 0, voided: 0 });
  }
});

test('void и refunded — оба отменённые', () => {
  assert.ok(isVoided('void'));
  assert.ok(isVoided('refunded'));
  assert.ok(!isVoided('unpaid'));
});
