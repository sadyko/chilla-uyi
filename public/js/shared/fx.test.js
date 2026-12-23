// USD_PAY_V1 — правила долларов: что принимаем, как считаем, как делим остаток.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRate, parseUsd, usdValue, splitDollarTender, formatUsd, formatRate, payPlan, leftoverForced, usdPaymentsNote } from './fx.js';

test('parseRate: пробелы, запятая, до двух знаков, границы', () => {
  assert.equal(parseRate('12 000'), 12000);
  assert.equal(parseRate('12065,5'), 12065.5);
  assert.equal(parseRate('12065.55'), 12065.55);
  assert.equal(parseRate(12000), 12000);
  assert.equal(parseRate('12065.555'), null);
  assert.equal(parseRate('999'), null);
  assert.equal(parseRate('100001'), null);
  assert.equal(parseRate(''), null);
  assert.equal(parseRate('abc'), null);
});

test('parseUsd: только целые доллары от 1 до 100 000', () => {
  assert.equal(parseUsd('100'), 100);
  assert.equal(parseUsd('1 500'), 1500);
  assert.equal(parseUsd(100), 100);
  assert.equal(parseUsd('0'), null);
  assert.equal(parseUsd('10.5'), null);
  assert.equal(parseUsd(10.5), null);
  assert.equal(parseUsd('100001'), null);
});

test('usdValue: целые сумы', () => {
  assert.equal(usdValue(100, 12000), 1200000);
  assert.equal(usdValue(3, 12065.55), 36197);
});

test('splitDollarTender: без остатка — все доллары в счёт', () => {
  assert.deepEqual(splitDollarTender({ usd: 100, rate: 12000, due: 1500000 }),
    { value: 1200000, credited: 1200000, excess: 0, usdToBill: 100, usdToDeposit: 0 });
});

test('splitDollarTender: лишнее — сдача или депозит, доллары делятся без потерь', () => {
  const r = splitDollarTender({ usd: 100, rate: 12000, due: 1100000 });
  assert.equal(r.credited, 1100000);
  assert.equal(r.excess, 100000);
  assert.equal(r.usdToBill, 91.67);
  assert.equal(r.usdToDeposit, 8.33);
  assert.equal(Math.round((r.usdToBill + r.usdToDeposit) * 100) / 100, 100);
});

test('splitDollarTender: счёт уже закрыт — всё лишнее', () => {
  const r = splitDollarTender({ usd: 10, rate: 12000, due: 0 });
  assert.equal(r.credited, 0); assert.equal(r.excess, 120000);
  assert.equal(r.usdToBill, 0); assert.equal(r.usdToDeposit, 10);
});

test('formatUsd и formatRate', () => {
  assert.equal(formatUsd(1925), '$1 925');
  assert.equal(formatUsd(91.67), '$91.67');
  assert.equal(formatUsd(-8.3), '−$8.30');
  assert.equal(formatRate(12000), '12 000');
  assert.equal(formatRate(12065.5), '12 065,50');
});

test('payPlan: окно знает то же, что сервер', () => {
  const p = payPlan({ balance: 1100000, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] });
  assert.equal(p.credited, 1100000);
  assert.equal(p.excess, 100000);
  assert.equal(p.needLeftover, true);
  assert.equal(p.forcedChange, false);
  assert.equal(p.overpaidOther, false);
  assert.deepEqual(p.usd, { value: 1200000, credited: 1100000, excess: 100000, usdToBill: 91.67, usdToDeposit: 8.33 });
  const q = payPlan({ balance: 1500000, tenders: [{ method: 'card', amount: 500000 }, { method: 'usd', usd: 100, rate: 12000 }] });
  assert.equal(q.excess, 200000);
  assert.equal(q.credited, 1500000);
  const n = payPlan({ balance: 100000, tenders: [{ method: 'cash', amount: 150000 }] });
  assert.equal(n.overpaidOther, true);
  const z = payPlan({ balance: 100000, tenders: [{ method: 'usd', usd: null, rate: 12000 }] });
  assert.equal(z.usd, null);
  assert.equal(z.credited, 0);
});

test('payPlan: выбор «сдача / депозит» не нужен, когда депозит копеечный', () => {
  // остаток меньше 1 сума
  const a = payPlan({ balance: 1199999.6, tenders: [{ method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }] });
  assert.equal(a.needLeftover, false);
  assert.equal(a.forcedChange, true);
  assert.equal(a.leftover, 'change');
  assert.equal(a.usdToDeposit, 0);
  // 50 сум на депозит — это $0.00
  const b = payPlan({ balance: 1199950, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] });
  assert.equal(b.needLeftover, false);
  assert.equal(b.leftover, 'change');
  // без лишнего выбора нет
  const c = payPlan({ balance: 1200000, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] });
  assert.equal(c.excess, 0);
  assert.equal(c.needLeftover, false);
  assert.equal(c.leftover, null);
});

test('payPlan: другие способы закрыли счёт — доллары не нужны', () => {
  const p = payPlan({ balance: 100000, tenders: [{ method: 'cash', amount: 100000 }, { method: 'usd', usd: 5, rate: 12000 }] });
  assert.equal(p.usdUseless, true);
  assert.equal(p.credited, 100000);
});

test('leftoverForced: то же правило для сервера и окна', () => {
  assert.equal(leftoverForced({ excess: 0, usdToDeposit: 0 }), false);
  assert.equal(leftoverForced({ excess: 0.4, usdToDeposit: 0.5 }), true);
  assert.equal(leftoverForced({ excess: 50, usdToDeposit: 0 }), true);
  assert.equal(leftoverForced({ excess: 100000, usdToDeposit: 8.33 }), false);
});

// Перепечатка чека: строка про доллары собирается из записанных платежей —
// теми же цифрами, что сервер записал при оплате (usd_amount, fx_rate, change_uzs).
const L = { cash: 'Наличные', card: 'Карта', usd: 'Доллары' };
const sp = (s) => s.replace(/\u00a0/g, ' ');
test('usdPaymentsNote: получено, курс, сумы и сдача', () => {
  const pays = [{ method: 'usd', amount: 1100000, usd_amount: 100, fx_rate: 12000, change_uzs: 100000 }];
  assert.equal(sp(usdPaymentsNote(pays, L)), 'Получено $100 по курсу 12 000 = 1 200 000 сум, сдача 100 000 сум');
});
test('usdPaymentsNote: остальные способы идут первыми, без сдачи строки про сдачу нет', () => {
  const pays = [
    { method: 'usd', amount: 600000, usd_amount: 50, fx_rate: 12000, change_uzs: 0 },
    { method: 'card', amount: 400000, usd_amount: null, fx_rate: null, change_uzs: 0 },
  ];
  assert.equal(sp(usdPaymentsNote(pays, L)), 'Карта 400 000 сум + Получено $50 по курсу 12 000 = 600 000 сум');
});
test('usdPaymentsNote: без долларов, с возвратом и пустым списком — пусто', () => {
  assert.equal(usdPaymentsNote([{ method: 'cash', amount: 5000 }], L), '');
  assert.equal(usdPaymentsNote([], L), '');
  assert.equal(usdPaymentsNote(null, L), '');
  assert.equal(usdPaymentsNote([{ method: 'cash', amount: -5000 }], L), '', 'возврат — не платёж');
});
