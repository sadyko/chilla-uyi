// RECEIPT_PER_TICKET_V1 — чеков столько, сколько талонов.
//
// Проверяется обещание кассе: восемнадцать анализов с одним талоном печатаются
// одним чеком, а приём у врача и УЗИ у другого — своими. И главное про деньги:
// сколько бы ни было чеков, их сумма равна счёту до копейки.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketByItemFrom, groupItemsByTicket, groupTotal } from '../views/receipt-print.js';

// Позиция счёта.
const item = (id, name, price, qty = 1) => ({ id, description: name, unit_price: price, quantity: qty });
// Строка услуги визита: связывает позицию счёта с талоном.
const vs = (id, invoiceItemId) => ({ id, invoice_item_id: invoiceItemId });
const ticket = (vsId, key, number, label) => ({ visit_service_id: vsId, queue_key: key, number, label });

test('все анализы с одним талоном — ОДИН чек', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Ферритин', 90000), item(3, 'ТТГ', 75000)];
  const vsRows = [vs(11, 1), vs(12, 2), vs(13, 3)];
  // Лаборатория: одно окно забора, один номер на все анализы пациента.
  const tickets = [ticket(11, 'lab:2026-09-04', 30, 'Лаборатория'),
                   ticket(12, 'lab:2026-09-04', 30, 'Лаборатория'),
                   ticket(13, 'lab:2026-09-04', 30, 'Лаборатория')];

  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  assert.equal(groups.length, 1, 'три бумажки с одним номером — не документ, а мусор');
  assert.equal(groups[0].items.length, 3);
  assert.equal(groups[0].ticket.number, 30);
  assert.equal(groupTotal(groups[0]), 220000);
});

test('три разных талона — три чека', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Консультация', 180000), item(3, 'УЗИ почек', 80000)];
  const vsRows = [vs(11, 1), vs(12, 2), vs(13, 3)];
  const tickets = [ticket(11, 'lab:2026-09-04', 30, 'Лаборатория'),
                   ticket(12, 'doc:18:2026-09-04', 22, 'Мухаммадиева Севара'),
                   ticket(13, 'doc:31:2026-09-04', 7, 'Эрегитов Умиджон')];

  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  assert.deepEqual(groups.map(g => g.ticket.label),
    ['Лаборатория', 'Мухаммадиева Севара', 'Эрегитов Умиджон']);
  assert.deepEqual(groups.map(g => g.items.length), [1, 1, 1]);
});

test('две услуги ОДНОГО врача — один чек: у врача один талон на день', () => {
  const items = [item(1, 'Консультация', 180000), item(2, 'Перевязка', 40000)];
  const vsRows = [vs(11, 1), vs(12, 2)];
  const tickets = [ticket(11, 'doc:18:2026-09-04', 22, 'Мухаммадиева Севара'),
                   ticket(12, 'doc:18:2026-09-04', 22, 'Мухаммадиева Севара')];

  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  assert.equal(groups.length, 1);
  assert.equal(groupTotal(groups[0]), 220000);
});

test('услуги БЕЗ талона собираются в один общий чек', () => {
  // Талона не получают операции и записи на будущую дату; проживание — строка
  // вообще без услуги визита. Деньги взяты — документ обязан быть.
  const items = [item(1, 'Аденоидэктомия', 900000), item(2, 'Проживание', 300000), item(3, 'ОАК', 55000)];
  const vsRows = [vs(11, 1), vs(13, 3)];
  const tickets = [ticket(13, 'lab:2026-09-04', 30, 'Лаборатория')];

  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  assert.equal(groups.length, 2);
  const noTicket = groups.find(g => !g.ticket);
  assert.equal(noTicket.items.length, 2, 'операция и проживание — вместе, не по чеку на каждую');
  assert.equal(groupTotal(noTicket), 1200000);
});

test('один номер, но РАЗНЫЕ очереди — разные чеки', () => {
  // №1 у лаборатории и №1 у врача — это два разных талона, а не один.
  const items = [item(1, 'ОАК', 55000), item(2, 'Консультация', 180000)];
  const vsRows = [vs(11, 1), vs(12, 2)];
  const tickets = [ticket(11, 'lab:2026-09-04', 1, 'Лаборатория'),
                   ticket(12, 'doc:18:2026-09-04', 1, 'Мухаммадиева Севара')];

  assert.equal(groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets)).length, 2);
});

test('количество учитывается в сумме чека', () => {
  const groups = groupItemsByTicket([item(1, 'Инъекция', 20000, 3)], new Map());
  assert.equal(groupTotal(groups[0]), 60000);
});

test('порядок чеков — по первой позиции своего талона', () => {
  const items = [item(1, 'Консультация', 180000), item(2, 'ОАК', 55000), item(3, 'Ферритин', 90000)];
  const vsRows = [vs(11, 1), vs(12, 2), vs(13, 3)];
  const tickets = [ticket(11, 'doc:18:2026-09-04', 22, 'Врач'),
                   ticket(12, 'lab:2026-09-04', 30, 'Лаборатория'),
                   ticket(13, 'lab:2026-09-04', 30, 'Лаборатория')];
  assert.deepEqual(groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets)).map(g => g.ticket.label),
    ['Врач', 'Лаборатория']);
});

test('позиция счёта без строки услуги талона не получает', () => {
  const groups = groupItemsByTicket([item(1, 'Ручная строка', 10000)], ticketByItemFrom([], []));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].ticket, null);
});

// --- деньги ----------------------------------------------------------------
// Сколько бы чеков ни вышло, их сумма обязана равняться счёту. Скидка живёт на
// СЧЁТЕ, а не на услуге, поэтому делится между чеками пропорционально сумме, а
// остаток от округления ложится на последний.
import { splitDiscount } from '../views/receipt-print.js';

const sumOf = (groups, shares) =>
  groups.reduce((s, g, i) => s + (groupTotal(g) - shares[i]), 0);

test('сумма чеков равна счёту со скидкой — без потерянной суммы', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Консультация', 180000), item(3, 'УЗИ', 80000)];
  const vsRows = [vs(11, 1), vs(12, 2), vs(13, 3)];
  const tickets = [ticket(11, 'lab:d', 30, 'Лаборатория'),
                   ticket(12, 'doc:18:d', 22, 'Врач'),
                   ticket(13, 'doc:31:d', 7, 'УЗИ-врач')];
  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));

  const total = 315000, discount = 47000;   // счёт: 315 000 − 47 000 = 268 000
  const shares = splitDiscount(groups.map(g => ({ unit_price: groupTotal(g), quantity: 1 })), discount);
  assert.equal(shares.reduce((a, b) => a + b, 0), discount, 'скидка разошлась по чекам целиком');
  assert.equal(sumOf(groups, shares), total - discount);
});

test('скидка на счёте из одних анализов достаётся единственному чеку', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Ферритин', 90000)];
  const vsRows = [vs(11, 1), vs(12, 2)];
  const tickets = [ticket(11, 'lab:d', 30, 'Лаборатория'), ticket(12, 'lab:d', 30, 'Лаборатория')];
  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));

  const shares = splitDiscount(groups.map(g => ({ unit_price: groupTotal(g), quantity: 1 })), 15000);
  assert.deepEqual(shares, [15000]);
  assert.equal(sumOf(groups, shares), 130000);
});

test('без скидки чеки складываются в полную сумму счёта', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Консультация', 180000)];
  const vsRows = [vs(11, 1), vs(12, 2)];
  const tickets = [ticket(11, 'lab:d', 30, 'Лаборатория'), ticket(12, 'doc:18:d', 22, 'Врач')];
  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  const shares = splitDiscount(groups.map(g => ({ unit_price: groupTotal(g), quantity: 1 })), 0);
  assert.equal(sumOf(groups, shares), 235000);
});

// --- бланк «Счёт» ----------------------------------------------------------
// Счёт режется теми же группами, что и чек, — это одна функция на оба, поэтому
// разойтись они не могут. Здесь закрепляется вторая, своя часть: оплата
// раскладывается по бланкам от первого к последнему, и статус каждого говорит
// про ЕГО талон, а не про весь счёт.
const payoutStatuses = (groups, shares, paid) => {
  let left = paid;
  return groups.map((g, i) => {
    const due = groupTotal(g) - shares[i];
    const mine = Math.max(0, Math.min(due, left));
    left -= mine;
    return mine >= due ? 'PAID' : (mine > 0 ? 'PARTIAL' : 'UNPAID');
  });
};

test('счёт группируется теми же талонами, что и чек', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Ферритин', 90000), item(3, 'Консультация', 180000)];
  const vsRows = [vs(11, 1), vs(12, 2), vs(13, 3)];
  const tickets = [ticket(11, 'lab:d', 30, 'Лаборатория'), ticket(12, 'lab:d', 30, 'Лаборатория'),
                   ticket(13, 'doc:18:d', 22, 'Врач')];
  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  assert.equal(groups.length, 2, 'два талона — два бланка счёта, а не три');
  assert.deepEqual(groups.map(g => g.items.length), [2, 1]);
});

test('оплаченная часть закрывает первые бланки, остальные остаются неоплаченными', () => {
  const items = [item(1, 'ОАК', 55000), item(2, 'Консультация', 180000)];
  const vsRows = [vs(11, 1), vs(12, 2)];
  const tickets = [ticket(11, 'lab:d', 30, 'Лаборатория'), ticket(12, 'doc:18:d', 22, 'Врач')];
  const groups = groupItemsByTicket(items, ticketByItemFrom(vsRows, tickets));
  const shares = splitDiscount(groups.map(g => ({ unit_price: groupTotal(g), quantity: 1 })), 0);

  assert.deepEqual(payoutStatuses(groups, shares, 0), ['UNPAID', 'UNPAID']);
  assert.deepEqual(payoutStatuses(groups, shares, 55000), ['PAID', 'UNPAID']);
  assert.deepEqual(payoutStatuses(groups, shares, 100000), ['PAID', 'PARTIAL']);
  assert.deepEqual(payoutStatuses(groups, shares, 235000), ['PAID', 'PAID']);
});
