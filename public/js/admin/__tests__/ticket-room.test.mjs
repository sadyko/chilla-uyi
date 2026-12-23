// DOCTOR_ROOM_ON_TICKET_V1 — кабинет врача на талоне.
//
// Номер очереди отвечает «когда», кабинет — «куда». Без второго пациент с
// талоном в руке идёт спрашивать дорогу в регистратуру, и очередь, ради
// которой талон и печатают, упирается в окно справок.
//
// Главное правило здесь — ОБРАТНОЕ: нет кабинета — нет и строки. Пустое место
// там, где ждут номер двери, читается как «не пропечаталось», и человек идёт
// выяснять ровно так же, как если бы строки не было вовсе, — только ещё и с
// подозрением, что бумага бракованная. А кабинета может не быть законно: у
// лаборанта и медсестры его нет по смыслу, и у врача он может быть не назначен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketsFor, roomNameOf } from '../views/receipt-print.js';

// Строка visit_services, как её отдаёт вложенный embed doctor_id(rooms(name)).
const vs = (id, roomName) => ({
  id,
  invoice_item_id: id * 10,
  services: { name: 'Консультация кардиолога' },
  doctor_id: roomName === null
    ? { full_name: 'Каххоров С.', specialty: 'Кардиолог', role: 'doctor', rooms: null }
    : { full_name: 'Каххоров С.', specialty: 'Кардиолог', role: 'doctor', rooms: { name: roomName } },
});

const tick = (vsId, number) => ({ visit_service_id: vsId, number, label: 'Каххоров С.', queue_key: 'doc:7:2026-10-23' });

test('назначенный кабинет попадает на талон', () => {
  const out = ticketsFor([vs(1, '101 УЗИ')], [tick(1, 12)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].room, '101 УЗИ');
  assert.equal(out[0].number, 12, 'номер очереди на месте');
});

test('без кабинета поле пустое — бланк не напечатает строку', () => {
  assert.equal(ticketsFor([vs(1, null)], [tick(1, 12)])[0].room, '');
});

// Талон печатают и на анализы, где врача нет вовсе. Раньше здесь падало бы
// обращение к doctor_id.rooms.
test('строка без врача не роняет сбор талонов', () => {
  const lab = { id: 2, invoice_item_id: 20, services: { name: 'Общий анализ крови' } };
  const out = ticketsFor([lab], [tick(2, 5)]);
  assert.equal(out[0].room, '');
  assert.equal(out[0].service, 'Общий анализ крови');
});

// Компилятор запросов отдаёт вложенный embed объектом на «один-к-одному» и
// массивом на «один-ко-многим». Не разобрав второй случай, на талон уехало бы
// '[object Object]' вместо номера двери — и заметили бы это на бумаге.
test('кабинет читается и когда embed приехал массивом', () => {
  assert.equal(roomNameOf({ doctor_id: { rooms: [{ name: '202' }] } }), '202');
  assert.equal(roomNameOf({ doctor_id: { rooms: {} } }), '', 'без имени — пусто, а не "undefined"');
});

test('мусор вместо строки не роняет печать', () => {
  for (const bad of [null, undefined, {}, { doctor_id: null }, { doctor_id: {} }]) {
    assert.equal(roomNameOf(bad), '');
  }
});

test('лишние пробелы в названии кабинета срезаются', () => {
  assert.equal(roomNameOf({ doctor_id: { rooms: { name: '  101 УЗИ ' } } }), '101 УЗИ');
});

// Кабинет не должен менять то, ради чего талон печатают.
test('услуга, номер и ключ очереди остаются прежними', () => {
  const out = ticketsFor([vs(1, '101')], [tick(1, 3)])[0];
  assert.equal(out.service, 'Консультация кардиолога');
  assert.equal(out.label, 'Каххоров С.');
  assert.equal(out.key, 'doc:7:2026-10-23');
});
