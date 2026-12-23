// BABY_HOURLY_V1 — описание и арифметика почасового листа наблюдения ребёнка.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROWS, SHEET_HOURS, SHEET_START_HOUR, hourLabel, hourClock, sheetDayOf, sheetDayOfSlot, slotsOfSheetDay,
  slotOf, slotKey, isFutureSlot, cleanHourly, cellText, isRowBad,
} from './baby-hourly.js';

test('строки листа — как на бумаге, в том же порядке', () => {
  assert.deepEqual(ROWS.map((r) => [r.key, r.type]), [
    ['weight_g', 'number'],     // Вес ребёнка
    ['breast', 'mark'],         // Кормление грудью — галочка
    ['formula_ml', 'number'],   // Кормление смесью — мл
    ['temp_c', 'number'],       // Температура
    ['bilirubin', 'number'],    // Билирубин
    ['urine', 'mark'],          // Моча
    ['stool', 'mark'],          // Стул
    ['bath', 'mark'],           // Купание
    ['diaper', 'mark'],         // Памперс заменён
    ['photolamp', 'mark'],      // Фотолампа
  ]);
  for (const r of ROWS) assert.ok(r.label, 'у строки ' + r.key + ' нет подписи');
});

test('часы идут как на бумаге: 8 … 24, затем 1 … 7', () => {
  assert.equal(SHEET_START_HOUR, 8);
  assert.equal(SHEET_HOURS.length, 24);
  assert.deepEqual(SHEET_HOURS.slice(0, 3), [8, 9, 10]);
  assert.deepEqual(SHEET_HOURS.slice(15, 18), [23, 0, 1]);
  assert.equal(SHEET_HOURS[23], 7);
  assert.deepEqual(SHEET_HOURS.map(hourLabel).slice(14, 19), ['22', '23', '24', '1', '2']);
  assert.equal(hourClock(8), '08:00');
  assert.equal(hourClock(0), '00:00');
  assert.equal(hourClock(23), '23:00');
});

test('сутки листа начинаются в 08:00: до восьми утра — ещё вчерашний лист', () => {
  assert.equal(sheetDayOf(new Date(2026, 10, 7, 7, 59)), '2026-11-06');
  assert.equal(sheetDayOf(new Date(2026, 10, 7, 8, 0)), '2026-11-07');
  assert.equal(sheetDayOf(new Date(2026, 10, 7, 23, 30)), '2026-11-07');
  assert.equal(sheetDayOf(new Date(2026, 10, 1, 3, 0)), '2026-10-31', 'через границу месяца');
});

test('запись хранит настоящий день и час; лист сам находит её сутки', () => {
  assert.deepEqual(slotOf(new Date(2026, 10, 7, 1, 40)), { obs_date: '2026-11-07', hour: 1 });
  assert.equal(sheetDayOfSlot('2026-11-07', 1), '2026-11-06', 'час ночи седьмого — на листе шестого');
  assert.equal(sheetDayOfSlot('2026-11-07', 7), '2026-11-06');
  assert.equal(sheetDayOfSlot('2026-11-07', 8), '2026-11-07');
  assert.equal(sheetDayOfSlot('2026-11-06', 23), '2026-11-06');
  assert.equal(sheetDayOfSlot('2026-11-01', 0), '2026-10-31');
});

test('клетки суток листа: с 08:00 этого дня до 07:00 следующего', () => {
  const slots = slotsOfSheetDay('2026-11-06');
  assert.equal(slots.length, 24);
  assert.deepEqual(slots[0], { obs_date: '2026-11-06', hour: 8 });
  assert.deepEqual(slots[15], { obs_date: '2026-11-06', hour: 23 });
  assert.deepEqual(slots[16], { obs_date: '2026-11-07', hour: 0 });
  assert.deepEqual(slots[23], { obs_date: '2026-11-07', hour: 7 });
  // Каждая клетка возвращается на свой лист.
  for (const s of slots) assert.equal(sheetDayOfSlot(s.obs_date, s.hour), '2026-11-06');
  assert.deepEqual(slotsOfSheetDay('2026-12-31')[16], { obs_date: '2027-01-01', hour: 0 }, 'через границу года');
  assert.equal(slotKey('2026-11-06', 8), '2026-11-06|8');
});

test('будущий час отличаем от текущего и прошедших', () => {
  const now = new Date(2026, 10, 6, 14, 20);
  assert.equal(isFutureSlot('2026-11-06', 14, now), false, 'текущий час открыт');
  assert.equal(isFutureSlot('2026-11-06', 13, now), false);
  assert.equal(isFutureSlot('2026-11-06', 15, now), true);
  assert.equal(isFutureSlot('2026-11-07', 0, now), true);
  assert.equal(isFutureSlot('2026-11-05', 23, now), false);
});

test('проверка значений: числа — числами, галочки — только поставленные', () => {
  const { data, error } = cleanHourly({
    weight_g: '3250', breast: true, formula_ml: 30, temp_c: '36,6', bilirubin: '210.5',
    urine: true, stool: false, bath: null, diaper: true, photolamp: undefined,
    extra: 'лишнее', notes: 'x',
  });
  assert.equal(error, null);
  assert.deepEqual(data, { weight_g: 3250, breast: true, formula_ml: 30, temp_c: 36.6, bilirubin: 210.5, urine: true, diaper: true });
});

test('пустое и пробелы — не значение', () => {
  assert.deepEqual(cleanHourly({ weight_g: '', temp_c: '  ', formula_ml: null }), { data: {}, error: null });
  assert.deepEqual(cleanHourly(null), { data: {}, error: null });
  assert.deepEqual(cleanHourly('строка'), { data: {}, error: null });
});

test('опечатки отсекаются: границы, целые, не-числа, не-галочки', () => {
  const err = (input) => cleanHourly(input).error;
  assert.deepEqual(err({ temp_c: 366 }), { code: 'range', field: 'Температура, °C', min: 30, max: 43 });
  assert.deepEqual(err({ weight_g: 32 }), { code: 'range', field: 'Вес ребёнка, г', min: 300, max: 20000 });
  assert.deepEqual(err({ formula_ml: 0 }), { code: 'range', field: 'Кормление смесью, мл', min: 1, max: 500 });
  assert.deepEqual(err({ bilirubin: 5000 }), { code: 'range', field: 'Билирубин, мкмоль/л', min: 0, max: 1000 });
  assert.equal(err({ weight_g: 3250.5 }).code, 'integer');
  assert.equal(err({ formula_ml: '30.5' }).code, 'integer');
  assert.equal(err({ temp_c: 'тепло' }).code, 'number');
  assert.equal(err({ temp_c: {} }).code, 'number');
  assert.deepEqual(err({ urine: 'да' }), { code: 'mark', field: 'Моча' });
  assert.equal(cleanHourly({ temp_c: 366 }).data, null, 'при отказе данных нет');
  // Границы включительно.
  assert.equal(err({ temp_c: 30, weight_g: 300, formula_ml: 500, bilirubin: 0 }), null);
});

test('что стоит в клетке листа', () => {
  const row = (key) => ROWS.find((r) => r.key === key);
  const d = { weight_g: 3250, breast: true, formula_ml: 30, temp_c: 37, bilirubin: 210.5 };
  assert.equal(cellText(row('weight_g'), d), '3250');
  assert.equal(cellText(row('breast'), d), '✓');
  assert.equal(cellText(row('formula_ml'), d), '30');
  assert.equal(cellText(row('temp_c'), d), '37.0', 'температура — с десятой');
  assert.equal(cellText(row('bilirubin'), d), '210.5');
  assert.equal(cellText(row('urine'), d), '', 'не отмечено — пусто');
  assert.equal(cellText(row('temp_c'), {}), '');
  assert.equal(cellText(row('temp_c'), null), '');
});

test('подсвечивается только температура вне нормы новорождённого', () => {
  const row = (key) => ROWS.find((r) => r.key === key);
  assert.equal(isRowBad(row('temp_c'), { temp_c: 37.9 }), true);
  assert.equal(isRowBad(row('temp_c'), { temp_c: 36.2 }), true);
  assert.equal(isRowBad(row('temp_c'), { temp_c: 36.6 }), false);
  assert.equal(isRowBad(row('temp_c'), {}), false);
  assert.equal(isRowBad(row('bilirubin'), { bilirubin: 900 }), false, 'норма билирубина зависит от возраста в часах');
  assert.equal(isRowBad(row('weight_g'), { weight_g: 900 }), false);
});
