// BABY_VITALS_V1 — арифметика листа наблюдения ребёнка.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS, SHIFTS, ymdLocal, isYmd, addDays, dayNumber, dateOfDay, defaultCell,
  pageOfDay, daysOfPage, cellKey, babyAge, initialsOf, isOutOfRange,
} from './baby-sheet.js';

test('календарный день — по местному времени', () => {
  assert.equal(ymdLocal(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  assert.equal(ymdLocal(new Date(2026, 10, 6, 0, 0)), '2026-11-06');
});

test('не-дата отвергается', () => {
  assert.equal(isYmd('2026-11-06'), true);
  assert.equal(isYmd('2026-02-31'), false);
  assert.equal(isYmd('06.11.2026'), false);
  assert.equal(isYmd(null), false);
  assert.equal(addDays('nope', 1), null);
  assert.equal(dayNumber('2026-11-06', 'x'), null);
});

test('сдвиг дня, в том числе через границу месяца и года', () => {
  assert.equal(addDays('2026-11-06', 1), '2026-11-07');
  assert.equal(addDays('2026-11-06', -6), '2026-10-31');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('день листа: первый — день поступления', () => {
  assert.equal(dayNumber('2026-11-06', '2026-11-06'), 1);
  assert.equal(dayNumber('2026-11-06', '2026-11-12'), 7);
  assert.equal(dayNumber('2026-11-06', '2026-11-05'), 0);
  assert.equal(dateOfDay('2026-11-06', 1), '2026-11-06');
  assert.equal(dateOfDay('2026-11-06', 8), '2026-11-13');
  assert.equal(dateOfDay('2026-12-29', 5), '2027-01-02');
});

test('клетка «сейчас»: ночь после дня принадлежит этому дню', () => {
  const at = (hh, mm) => new Date(2026, 10, 6, hh, mm);   // 6 ноября, местное время
  assert.deepEqual(defaultCell(at(7, 59)),  { obs_date: '2026-11-05', shift: 'night' });
  assert.deepEqual(defaultCell(at(8, 0)),   { obs_date: '2026-11-06', shift: 'day' });
  assert.deepEqual(defaultCell(at(19, 59)), { obs_date: '2026-11-06', shift: 'day' });
  assert.deepEqual(defaultCell(at(20, 0)),  { obs_date: '2026-11-06', shift: 'night' });
});

test('страницы листа — по семь дней', () => {
  assert.equal(pageOfDay(1), 0);
  assert.equal(pageOfDay(7), 0);
  assert.equal(pageOfDay(8), 1);
  assert.equal(pageOfDay(40), 5);
  assert.equal(pageOfDay(0), 0);
  assert.equal(pageOfDay(-3), 0);
  assert.equal(pageOfDay(null), 0);
  assert.deepEqual(daysOfPage(0), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(daysOfPage(1), [8, 9, 10, 11, 12, 13, 14]);
});

test('ключ клетки и список смен', () => {
  assert.equal(cellKey('2026-11-06', 'night'), '2026-11-06|night');
  assert.deepEqual(SHIFTS, ['day', 'night']);
});

test('возраст ребёнка: до месяца — в днях, дальше — в месяцах', () => {
  assert.deepEqual(babyAge('2026-11-06', '2026-11-06'), { n: 0, unit: 'day' });
  assert.deepEqual(babyAge('2026-11-03', '2026-11-06'), { n: 3, unit: 'day' });
  assert.deepEqual(babyAge('2026-10-07', '2026-11-06'), { n: 30, unit: 'day' });
  assert.deepEqual(babyAge('2026-10-06', '2026-11-06'), { n: 1, unit: 'month' });
  assert.deepEqual(babyAge('2026-01-15', '2026-11-06'), { n: 9, unit: 'month' });
  assert.equal(babyAge('', '2026-11-06'), null);
  assert.equal(babyAge('2026-11-07', '2026-11-06'), null);   // дата рождения в будущем
});

test('инициалы медсестры', () => {
  assert.equal(initialsOf('Каримова Нигора Бахтиёровна'), 'К.Н.');
  assert.equal(initialsOf('admin'), 'A.');
  assert.equal(initialsOf('  '), '');
  assert.equal(initialsOf(null), '');
});

test('подсветка: нормы новорождённого', () => {
  assert.equal(isOutOfRange('temp_c', 36.4), true);
  assert.equal(isOutOfRange('temp_c', 36.5), false);
  assert.equal(isOutOfRange('temp_c', 37.5), false);
  assert.equal(isOutOfRange('temp_c', 37.6), true);
  assert.equal(isOutOfRange('pulse_bpm', 99), true);
  assert.equal(isOutOfRange('pulse_bpm', 100), false);
  assert.equal(isOutOfRange('pulse_bpm', 160), false);
  assert.equal(isOutOfRange('pulse_bpm', 161), true);
  assert.equal(isOutOfRange('resp_rate', 29), true);
  assert.equal(isOutOfRange('resp_rate', 30), false);
  assert.equal(isOutOfRange('resp_rate', 60), false);
  assert.equal(isOutOfRange('resp_rate', 61), true);
  assert.equal(isOutOfRange('spo2', 94), true);
  assert.equal(isOutOfRange('spo2', 95), false);
  assert.equal(isOutOfRange('pain_score', 3), false);
  assert.equal(isOutOfRange('pain_score', 4), true);
  // Давление и вес не подсвечиваются; пустая клетка — тоже.
  assert.equal(isOutOfRange('bp_sys', 300), false);
  assert.equal(isOutOfRange('weight_g', 100), false);
  assert.equal(isOutOfRange('temp_c', null), false);
});

test('границы правдоподобия заданы для каждого поля формы', () => {
  assert.deepEqual(Object.keys(LIMITS),
    ['temp_c', 'bp_sys', 'bp_dia', 'pulse_bpm', 'resp_rate', 'spo2', 'weight_g', 'pain_score']);
  assert.deepEqual(LIMITS.temp_c, { min: 30, max: 43, integer: false });
  assert.deepEqual(LIMITS.weight_g, { min: 300, max: 300000, integer: true });   // ADULT_VITALS_V1 — до 300 кг
  assert.deepEqual(LIMITS.pain_score, { min: 0, max: 10, integer: true });
});
