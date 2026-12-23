// QUEUE_RESERVATION_CRM_V1 — планирование броней из листа «Даты приёма».
//
// Оператор вводит № очереди прямо в строках листа. Планировщик превращает
// строки в вызовы reserve_queue_number: группирует по врачу+дню (один номер =
// один талон на все услуги этого врача в этот день) и ловит ошибки ДО того,
// как первая бронь ушла на сервер — częściowo созданные брони хуже отказа.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planReservations } from '../views/crm-reserve-plan.js';

const line = (over = {}) => ({
  service_id: 10, name: 'Приём', doctor_id: 3, date: '2026-10-01',
  number: '', needsDoctor: true, reserved: false, ...over,
});

test('строки без номера в брони не попадают', () => {
  const r = planReservations([line(), line({ service_id: 11 })]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.calls, []);
});

test('строка с номером — один вызов брони', () => {
  const r = planReservations([line({ number: '5' })]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.calls, [{ doctor_id: 3, day: '2026-10-01', number: 5, service_ids: [10] }]);
});

test('один врач, один день, один номер — услуги сливаются в ОДИН вызов', () => {
  const r = planReservations([
    line({ number: '5' }),
    line({ service_id: 11, number: '5' }),
  ]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].service_ids, [10, 11]);
});

test('один врач, один день, РАЗНЫЕ номера — ошибка, вызовов нет', () => {
  const r = planReservations([
    line({ number: '5' }),
    line({ service_id: 11, number: '7' }),
  ]);
  assert.equal(r.calls.length, 0);
  assert.match(r.errors.join(' '), /один номер/i);
});

test('разные врачи могут держать одинаковый номер — два вызова', () => {
  const r = planReservations([
    line({ number: '5' }),
    line({ service_id: 11, doctor_id: 4, number: '5' }),
  ]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.calls.length, 2);
});

test('кривой номер — ошибка с именем услуги', () => {
  for (const bad of ['0', '-2', '1.5', 'abc']) {
    const r = planReservations([line({ number: bad, name: 'УЗИ' })]);
    assert.equal(r.calls.length, 0, bad);
    assert.match(r.errors.join(' '), /УЗИ/, bad);
  }
});

test('номер на услуге без врача — ошибка (бронь только консультаций)', () => {
  const r = planReservations([line({ number: '5', needsDoctor: false, name: 'Анализ' })]);
  assert.equal(r.calls.length, 0);
  assert.match(r.errors.join(' '), /Анализ/);
});

test('номер есть, а врач не выбран — ошибка', () => {
  const r = planReservations([line({ number: '5', doctor_id: null, name: 'Приём' })]);
  assert.equal(r.calls.length, 0);
  assert.match(r.errors.join(' '), /врач/i);
});

test('номер есть, а даты нет — ошибка', () => {
  const r = planReservations([line({ number: '5', date: '', name: 'Приём' })]);
  assert.equal(r.calls.length, 0);
  assert.match(r.errors.join(' '), /дат/i);
});

test('уже забронированная строка (повторное сохранение) пропускается', () => {
  const r = planReservations([line({ number: '5', reserved: true })]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.calls, []);
});
