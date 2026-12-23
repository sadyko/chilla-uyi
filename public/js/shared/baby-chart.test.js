// BABY_CHART_V1 — арифметика графиков листа наблюдения ребёнка.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLOTS_PER_DAY, slotOf, dayOfSlot, shiftOfSlot, chartDayCount, seriesPoints, recordedSlots,
  nearestSlot, niceScale, yScale, rangeSide, labelStep,
} from './baby-chart.js';

const ADMIT = '2026-11-03';
const cell = (obs_date, shift, rest) => ({ obs_date, shift, ...rest });

test('место точки на оси времени: два места в день, день раньше ночи', () => {
  assert.equal(SLOTS_PER_DAY, 2);
  assert.equal(slotOf(1, 'day'), 0);
  assert.equal(slotOf(1, 'night'), 1);
  assert.equal(slotOf(4, 'day'), 6);
  assert.equal(slotOf(4, 'night'), 7);
  for (const s of [0, 1, 6, 7, 26]) assert.equal(slotOf(dayOfSlot(s), shiftOfSlot(s)), s);
  assert.equal(shiftOfSlot(7), 'night');
  assert.equal(dayOfSlot(7), 4);
});

test('ось времени: первая неделя целиком, дальше — по сегодня или по последнюю запись', () => {
  assert.equal(chartDayCount([], ADMIT, '2026-11-03'), 7, 'в первый день — вся неделя, как на бумаге');
  assert.equal(chartDayCount([], ADMIT, '2026-11-09'), 7);
  assert.equal(chartDayCount([], ADMIT, '2026-11-12'), 10, 'после недели ось растёт по дню');
  assert.equal(chartDayCount([cell('2026-11-14', 'day', {})], ADMIT, '2026-11-12'), 12, 'запись позже «сегодня» тоже на оси');
  assert.equal(chartDayCount([], ADMIT, '2026-11-01'), 7, 'часы машины раньше поступления — ось не ломается');
});

test('точки показателя: по времени, без пустых и без записей до поступления', () => {
  const sheet = [
    cell('2026-11-04', 'night', { temp_c: 37.9 }),
    cell('2026-11-03', 'day', { temp_c: 36.8 }),
    cell('2026-11-04', 'day', { temp_c: null, pulse_bpm: 140 }),
    cell('2026-11-02', 'night', { temp_c: 36.6 }),   // до поступления — на график не идёт
  ];
  const pts = seriesPoints(sheet, ADMIT, (c) => c.temp_c);
  assert.deepEqual(pts.map((p) => [p.slot, p.day, p.shift, p.value]), [[0, 1, 'day', 36.8], [3, 2, 'night', 37.9]]);
  assert.equal(pts[1].obs_date, '2026-11-04');
  assert.deepEqual(seriesPoints(sheet, ADMIT, (c) => c.spo2), []);
});

test('места с записью — для перекрестия: по одному на клетку, по порядку', () => {
  const sheet = [cell('2026-11-04', 'night', {}), cell('2026-11-03', 'day', {}), cell('2026-11-02', 'day', {})];
  assert.deepEqual(recordedSlots(sheet, ADMIT), [0, 3]);
  assert.deepEqual(recordedSlots([], ADMIT), []);
});

test('ближайшее место с записью', () => {
  assert.equal(nearestSlot([0, 3, 8], -5), 0);
  assert.equal(nearestSlot([0, 3, 8], 1.2), 0);
  assert.equal(nearestSlot([0, 3, 8], 1.8), 3);
  assert.equal(nearestSlot([0, 3, 8], 99), 8);
  assert.equal(nearestSlot([], 2), null);
});

test('круглые деления шкалы', () => {
  assert.deepEqual(niceScale(36.2, 37.8).ticks, [36, 36.5, 37, 37.5, 38]);
  assert.deepEqual(niceScale(90, 170).ticks, [80, 100, 120, 140, 160, 180]);
  assert.deepEqual(niceScale(0, 10).ticks, [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(niceScale(3200, 3300).ticks, [3200, 3220, 3240, 3260, 3280, 3300]);
  // Шкала не раздувается: пульс 136–168 с нормой 100–160 — это 80–180, а не 50–200.
  assert.deepEqual(niceScale(90, 178).ticks, [80, 100, 120, 140, 160, 180]);
  const flat = niceScale(5, 5);
  assert.ok(flat.max > flat.min, 'одно значение — шкала всё равно не нулевой высоты');
  // Деления не разъезжаются из-за двоичных дробей: 36.6 остаётся 36.6.
  for (const t of niceScale(36.55, 36.95).ticks) assert.equal(t, Number(t.toFixed(1)));
});

test('шкала показателя включает норму и не выходит за жёсткие границы', () => {
  const temp = yScale([37.9], { range: { low: 36.5, high: 37.5 }, pad: 0.3 });
  assert.ok(temp.min <= 36.2 && temp.max >= 38.2, JSON.stringify(temp));
  // Без записей шкала строится по норме.
  const emptyTemp = yScale([], { range: { low: 36.5, high: 37.5 }, pad: 0.3 });
  assert.deepEqual(emptyTemp.ticks, [36, 36.5, 37, 37.5, 38]);
  // SpO₂ не бывает выше 100.
  const spo2 = yScale([97, 98], { range: { low: 95 }, pad: 2, ceil: 100 });
  assert.equal(spo2.max, 100);
  assert.ok(spo2.min <= 93);
  assert.ok(spo2.ticks.every((t) => t <= 100));
  // Боль — всегда 0–10.
  assert.deepEqual(yScale([2], { range: { high: 3 }, fixed: [0, 10] }).ticks, [0, 2, 4, 6, 8, 10]);
  // Вес: нормы нет, шкала по данным и не уходит ниже нуля.
  const weight = yScale([3250], { pad: 50, floor: 0 });
  assert.deepEqual([weight.min, weight.max], [3200, 3300]);
  assert.ok(yScale([10], { pad: 50, floor: 0 }).min >= 0);
  // Ни записей, ни нормы — шкалы нет.
  assert.equal(yScale([], { pad: 5, floor: 0 }), null);
});

test('сторона выхода за норму новорождённого', () => {
  assert.equal(rangeSide('temp_c', 37.9), 'high');
  assert.equal(rangeSide('temp_c', 36.0), 'low');
  assert.equal(rangeSide('temp_c', 36.8), null);
  assert.equal(rangeSide('spo2', 93), 'low');
  assert.equal(rangeSide('spo2', 100), null);
  assert.equal(rangeSide('pain_score', 4), 'high');
  assert.equal(rangeSide('weight_g', 100), null, 'у веса нормы нет');
  assert.equal(rangeSide('temp_c', null), null);
});

test('подписи дней прореживаются на длинной оси', () => {
  assert.equal(labelStep(7), 1);
  assert.equal(labelStep(14), 1);
  assert.equal(labelStep(15), 2);
  assert.equal(labelStep(60), 5);
});
