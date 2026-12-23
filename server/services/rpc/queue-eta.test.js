// QUEUE_ETA_V1 — правила ожидаемого времени входа.
//
// Цифра на доске читается пациентом как обещание, поэтому важнее всего здесь
// не точность (её взять неоткуда: клиника нигде не отмечает время приёма), а
// то, ЧТО именно двигает очередь и кому времени не показывают вовсе.

import test from 'node:test';
import assert from 'node:assert/strict';
import { etaByNumber, clockOf, round5, DEFAULT_MINUTES } from './queue-eta.js';

const T = (number, state, minutes = 30) => ({ number, state, minutes });
const at10 = 10 * 60;   // 10:00

test('ожидающие выстраиваются по своим длительностям', () => {
  const eta = etaByNumber([T(1, 'waiting', 30), T(2, 'waiting', 10), T(3, 'waiting', 30)], at10);
  assert.equal(eta.get(1), '10:00');
  assert.equal(eta.get(2), '10:30');
  assert.equal(eta.get(3), '10:40', 'короткая услуга сдвигает следующего меньше');
});

test('тот, кто в кабинете, времени входа не получает, но двигает очередь', () => {
  const eta = etaByNumber([T(1, 'serving', 30), T(2, 'waiting', 30)], at10);
  assert.equal(eta.has(1), false, 'он уже вошёл — обещать ему нечего');
  assert.equal(eta.get(2), '10:30', 'приём первого учтён целиком');
});

test('неоплаченный талон очередь не задерживает и времени не получает', () => {
  // Врач его не позовёт, пока касса не возьмёт деньги: и место он не держит,
  // и «~14:30» ему показывать нельзя — это обещание приёма, которого не будет.
  const eta = etaByNumber([T(1, 'unpaid', 30), T(2, 'waiting', 30)], at10);
  assert.equal(eta.has(1), false);
  assert.equal(eta.get(2), '10:00', 'неоплаченный не сдвинул второго');
});

test('принятые очередь не двигают', () => {
  const eta = etaByNumber([T(1, 'done', 30), T(2, 'done', 30), T(3, 'waiting', 30)], at10);
  assert.equal(eta.has(1), false);
  assert.equal(eta.get(3), '10:00', 'уже принятые время не съедают');
});

test('очередь считается по НОМЕРАМ, а не по порядку в массиве', () => {
  // Доска рисует строки сгруппированными по состоянию; врач зовёт по номерам.
  const eta = etaByNumber([T(3, 'waiting', 30), T(1, 'waiting', 30), T(2, 'waiting', 30)], at10);
  assert.equal(eta.get(1), '10:00');
  assert.equal(eta.get(2), '10:30');
  assert.equal(eta.get(3), '11:00');
});

test('талон без длительности считается как обычный приём', () => {
  const eta = etaByNumber([T(1, 'waiting', 0), T(2, 'waiting', 30)], at10);
  assert.equal(eta.get(2), clockOf(at10 + DEFAULT_MINUTES));
});

test('пустая и кривая очередь не роняют доску', () => {
  for (const bad of [null, undefined, [], 'нет']) {
    assert.equal(etaByNumber(bad, at10).size, 0);
  }
});

test('время печатается с ведущим нулём', () => {
  assert.equal(clockOf(9 * 60 + 5), '09:05');
  assert.equal(clockOf(0), '00:00');
  assert.equal(clockOf(23 * 60 + 59), '23:59');
});

test('очередь, уехавшая за полночь, заворачивается, а не печатает «25:10»', () => {
  assert.equal(clockOf(25 * 60 + 10), '01:10');
  assert.equal(clockOf(-30), '23:30');
});

test('длинная очередь накапливается без потери минут', () => {
  // 14 человек по 30 минут — ровно то, что стоит к ЛОРу.
  const rows = Array.from({ length: 14 }, (_, i) => T(i + 1, 'waiting', 30));
  const eta = etaByNumber(rows, at10);
  assert.equal(eta.get(1), '10:00');
  assert.equal(eta.get(14), '16:30', '13 приёмов по 30 минут после десяти утра');
  assert.equal(eta.size, 14);
});

// QUEUE_ETA_V1 — округление до пяти минут.
//
// Доска, открытая в 10:32, показывала 10:32 / 11:02 / 11:32. Минуты выглядели
// как результат расчёта, хотя считать их не из чего: вся оценка сложена из
// получасовых блоков. Округляем якорь — сетка становится честной.

test('время входа встаёт на пятиминутную сетку', () => {
  const eta = etaByNumber([T(1, 'waiting', 30), T(2, 'waiting', 30), T(3, 'waiting', 30)], 10 * 60 + 32);
  assert.deepEqual([eta.get(1), eta.get(2), eta.get(3)], ['10:30', '11:00', '11:30']);
});

test('округляем к ближайшему, а не всегда вниз', () => {
  assert.equal(round5(32), 30);
  assert.equal(round5(33), 35);
  assert.equal(round5(35), 35);
  assert.equal(round5(0), 0);
});

test('короткие услуги остаются различимыми, а не схлопываются в одно время', () => {
  // Забор крови — 5 минут. Округляй мы каждое значение отдельно, три подряд
  // идущих талона показали бы одно и то же время.
  const eta = etaByNumber([T(1, 'waiting', 5), T(2, 'waiting', 5), T(3, 'waiting', 5)], 10 * 60 + 32);
  assert.deepEqual([eta.get(1), eta.get(2), eta.get(3)], ['10:30', '10:35', '10:40']);
});

test('нестандартная длительность печатается как есть — врать сеткой не станем', () => {
  // 45 минут у одной услуги в справочнике: 10:30 + 45 = 11:15, и это правда.
  const eta = etaByNumber([T(1, 'waiting', 45), T(2, 'waiting', 30)], 10 * 60 + 32);
  assert.equal(eta.get(2), '11:15');
});
