// public/js/shared/baby-hourly.js
// BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка: описание строк и арифметика.
//
// Когда у ребёнка есть проблемы, сестра ведёт по нему бумажный лист «по часам»:
// столбцы — часы суток (8 … 24, 1 … 7), строки — вес, кормление грудью и смесью,
// температура, билирубин, моча, стул, купание, смена памперса, фотолампа.
//
// Строки листа описаны здесь ОДИН раз (ROWS). По этому описанию карточка рисует
// таблицу и форму, сервер проверяет запрос, печать собирает лист. Поменялась
// строка на бумаге — правится одна запись ниже, без правки экрана, сервера и базы.
//
// Чистые функции без DOM и сети: их зовут карточка, сервер и тесты под Node.
import { ymdLocal, addDays, isOutOfRange } from './baby-sheet.js';

// Сутки листа — с 08:00 до 07:59 следующего утра, как на бумаге (и как в листе
// «7 kunlik kuzatuv»: ночь после дня принадлежит этому дню).
export const SHEET_START_HOUR = 8;
// Часы в порядке столбцов бумажного листа: 8 … 23, затем 0 (на бумаге «24»), 1 … 7.
export const SHEET_HOURS = Array.from({ length: 24 }, (_, i) => (SHEET_START_HOUR + i) % 24);

// Строки листа — в порядке бумажного листа.
//   number — число; min/max отсекают опечатки (36.6 → 366), а не ставят диагноз;
//   mark   — галочка «было в этот час».
export const ROWS = [
  { key: 'weight_g',   type: 'number', label: 'Вес ребёнка, г',       min: 300, max: 20000, integer: true },
  { key: 'breast',     type: 'mark',   label: 'Кормление грудью' },
  { key: 'formula_ml', type: 'number', label: 'Кормление смесью, мл', min: 1,   max: 500,   integer: true },
  { key: 'temp_c',     type: 'number', label: 'Температура, °C',      min: 30,  max: 43,    digits: 1 },
  { key: 'bilirubin',  type: 'number', label: 'Билирубин, мкмоль/л',  min: 0,   max: 1000 },
  { key: 'urine',      type: 'mark',   label: 'Моча' },
  { key: 'stool',      type: 'mark',   label: 'Стул' },
  { key: 'bath',       type: 'mark',   label: 'Купание' },
  { key: 'diaper',     type: 'mark',   label: 'Смена памперса' },
  { key: 'photolamp',  type: 'mark',   label: 'Фотолампа' },
];

export const MARK = '✓';
const pad = (n) => String(n).padStart(2, '0');

// Подпись столбца, как на бумаге: полночь — «24».
export function hourLabel(hour) { return hour === 0 ? '24' : String(hour); }
// Час на часах — для формы: «08:00», «00:00».
export function hourClock(hour) { return pad(hour) + ':00'; }

// Запись хранит НАСТОЯЩИЕ день и час: 01:40 седьмого числа — это 7-е, час 1.
export function slotOf(date) { return { obs_date: ymdLocal(date), hour: date.getHours() }; }
export function slotKey(obsDate, hour) { return obsDate + '|' + hour; }

// На каком листе («сутки листа», дата его столбца «8») лежит клетка.
export function sheetDayOfSlot(obsDate, hour) {
  return hour < SHEET_START_HOUR ? addDays(obsDate, -1) : obsDate;
}
export function sheetDayOf(date) {
  const s = slotOf(date);
  return sheetDayOfSlot(s.obs_date, s.hour);
}

// 24 клетки суток листа — в порядке столбцов.
export function slotsOfSheetDay(sheetDay) {
  const next = addDays(sheetDay, 1);
  return SHEET_HOURS.map((hour) => ({ obs_date: hour < SHEET_START_HOUR ? next : sheetDay, hour }));
}

// Час ещё не наступил? Текущий час открыт для записи.
export function isFutureSlot(obsDate, hour, now) {
  const cur = slotOf(now);
  return obsDate > cur.obs_date || (obsDate === cur.obs_date && hour > cur.hour);
}

// Число из поля ввода: запятую набирают так же часто, как точку.
function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  const s = v.trim().replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Проверить и очистить показатели одного часа.
 * Возвращает { data, error }: data — только известные и заполненные строки
 * (числа — числами, галочки — true); при отказе data = null, а error =
 * { code: 'number' | 'integer' | 'range' | 'mark', field, min?, max? },
 * где field — подпись строки (её переводит тот, кто показывает отказ).
 */
export function cleanHourly(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const data = {};
  for (const row of ROWS) {
    const v = src[row.key];
    if (row.type === 'mark') {
      if (isEmpty(v) || v === false) continue;
      if (v !== true) return { data: null, error: { code: 'mark', field: row.label } };
      data[row.key] = true;
      continue;
    }
    if (isEmpty(v)) continue;
    const n = toNumber(v);
    if (Number.isNaN(n)) return { data: null, error: { code: 'number', field: row.label } };
    if (row.integer && !Number.isInteger(n)) return { data: null, error: { code: 'integer', field: row.label } };
    if (n < row.min || n > row.max) return { data: null, error: { code: 'range', field: row.label, min: row.min, max: row.max } };
    data[row.key] = n;
  }
  return { data, error: null };
}

// Что стоит в клетке листа: число, галочка или пусто.
export function cellText(row, data) {
  const v = data ? data[row.key] : undefined;
  if (v === undefined || v === null) return '';
  if (row.type === 'mark') return v === true ? MARK : '';
  return row.digits != null ? Number(v).toFixed(row.digits) : String(v);
}

// Подсветка клетки. Только температура — по тем же нормам новорождённого, что и
// в листе «7 kunlik kuzatuv». У билирубина норма зависит от возраста в часах,
// и одна граница на все случаи была бы враньём.
export function isRowBad(row, data) {
  if (row.key !== 'temp_c' || !data) return false;
  return isOutOfRange('temp_c', data.temp_c);
}
