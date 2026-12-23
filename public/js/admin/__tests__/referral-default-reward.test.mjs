// REFERRAL_DEFAULT_REWARD_V1 / REFERRAL_REWARD_GROUPS_V1 — вознаграждение врачу
// за направление.
//
// Порядок: карточка сотрудника → ставка стандарта на ГРУППУ услуги → общий
// процент стандарта → ноль. Проверяется именно он: раньше отсутствие ставки на
// услугу давало НОЛЬ, и врач за направление не получал ничего, причём молча.

import test from 'node:test';
import assert from 'node:assert/strict';
import { commissionFor, standardPctFor, rateFor } from '../../shared/referral-reward.js';

const ref = (serviceId, price, typeId) => ({ serviceId, servicePrice: price, serviceTypeId: typeId });
const rate = (service_id, extra) => ({ service_id, ...extra });
// Правило-стандарт: общий процент + ставки по группам услуг.
const std = (percent, groups) => ({ percent, group_rates: groups === undefined ? {} : groups });

// --- главное место расчёта: карточка сотрудника -----------------------------
test('ставка из карточки врача сильнее любого стандарта', () => {
  assert.equal(commissionFor(ref(10, 100000, 3), [rate(10, { percentage: 20 })], std(5, { 3: 50 })), 20000);
});

test('ставка врача 0% — это осознанный ноль, стандарт её не перебивает', () => {
  assert.equal(commissionFor(ref(10, 100000, 3), [rate(10, { percentage: 0 })], std(15)), 0);
});

test('фиксированная сумма и процент в карточке складываются, как прежде', () => {
  assert.equal(commissionFor(ref(10, 100000), [rate(10, { fixed: 7000 })], std(5)), 7000);
  assert.equal(commissionFor(ref(10, 100000), [rate(10, { fixed: 7000, percentage: 10 })], std(5)), 17000);
});

test('ключ pct принимается наравне с percentage', () => {
  // RATES_PCT_ALIAS_V1 — сервер канонизирует percentage -> pct.
  assert.equal(commissionFor(ref(10, 100000), [rate(10, { pct: 30 })], null), 30000);
});

// --- стандарт: сперва группа, потом общий -----------------------------------
test('ставки в карточке нет — платим по ставке ГРУППЫ услуги', () => {
  // Лаборатория (тип 3) — 12%, хотя общий процент правила 5%.
  assert.equal(commissionFor(ref(99, 100000, 3), [], std(5, { 3: 12 })), 12000);
});

test('у группы своей ставки нет — работает общий процент правила', () => {
  assert.equal(commissionFor(ref(99, 100000, 7), [], std(5, { 3: 12 })), 5000);
});

test('ставка группы 0% — явный ноль, а не «не задано»', () => {
  // «За направления в эту группу не платим» должно значить именно это.
  assert.equal(commissionFor(ref(99, 100000, 3), [], std(20, { 3: 0 })), 0);
});

test('у услуги нет группы — общий процент', () => {
  assert.equal(commissionFor(ref(99, 100000, null), [], std(8, { 3: 12 })), 8000);
});

test('ставки по группам читаются и строкой JSON — так они лежат в базе', () => {
  assert.equal(commissionFor(ref(99, 100000, 3), [], { percent: 5, group_rates: '{"3":12}' }), 12000);
  // Испорченный JSON не должен ронять расчёт: работаем по общему проценту.
  assert.equal(commissionFor(ref(99, 100000, 3), [], { percent: 5, group_rates: '{не json' }), 5000);
});

// --- когда платить не из чего ----------------------------------------------
test('стандарта нет — ноль, как и раньше', () => {
  assert.equal(commissionFor(ref(99, 100000, 3), [], null), 0);
  assert.equal(commissionFor(ref(99, 100000, 3), []), 0, 'вызов без стандарта не ломается');
});

test('старая форма стандарта числом ещё понимается', () => {
  assert.equal(commissionFor(ref(99, 100000, 3), [], 7), 7000);
});

test('направление без услуги не оплачивается ни по какому правилу', () => {
  assert.equal(commissionFor({ servicePrice: 100000 }, [], std(20)), 0);
  assert.equal(commissionFor(null, [], std(20)), 0);
});

test('процент считается от цены услуги и округляется', () => {
  assert.equal(commissionFor(ref(99, 33333, 3), [], std(7)), Math.round(33333 * 7 / 100));
});

// --- сама выборка ставки -----------------------------------------------------
test('standardPctFor: группа перекрывает общий, отсутствие правила — ноль', () => {
  assert.equal(standardPctFor(std(5, { 3: 12 }), 3), 12);
  assert.equal(standardPctFor(std(5, { 3: 12 }), 9), 5);
  assert.equal(standardPctFor(null, 3), 0);
});

test('фикс-ставка группы стандарта ({k:"fix"}) платится суммой, а не нулём', () => {
  const standard = { percent: 5, group_rates: JSON.stringify({ 6: { k: 'fix', v: 70000 }, 3: { k: 'pct', v: 20 } }) };
  assert.equal(commissionFor({ serviceId: 1, servicePrice: 400000, serviceTypeId: 6 }, [], standard), 70000);
  assert.equal(commissionFor({ serviceId: 1, servicePrice: 100000, serviceTypeId: 3 }, [], standard), 20000);
  assert.equal(standardPctFor(standard, 6), 0);
});

test('rateFor: ставка, по которой посчитана сумма, — для печати в ведомости', () => {
  const standard = { percent: 5, group_rates: { 6: { k: 'fix', v: 70000 }, 3: 20 } };
  assert.deepEqual(rateFor({ serviceId: 10, servicePrice: 100000, serviceTypeId: 3 }, [], standard), { pct: 20, fixed: 0, source: 'standard' });
  assert.deepEqual(rateFor({ serviceId: 10, servicePrice: 100000, serviceTypeId: 6 }, [], standard), { pct: 0, fixed: 70000, source: 'standard' });
  assert.deepEqual(rateFor({ serviceId: 10, servicePrice: 100000 }, [{ service_id: 10, fixed: 5000, pct: 10 }], standard), { pct: 10, fixed: 5000, source: 'doctor' });
  assert.equal(rateFor({ serviceId: null }, [], standard), null);
});
