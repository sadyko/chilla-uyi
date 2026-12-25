import test from 'node:test';
import assert from 'node:assert/strict';
import { isSummableHeader, reportTotals } from './report-totals.js';

test('деньги и количества суммируются', () => {
  for (const h of ['Сумма без скидки', 'Оплачено', 'Остаток / долг', 'Total', 'Discount', 'Кол-во', 'Выручка']) {
    assert.equal(isSummableHeader(h), true, h);
  }
});

test('проценты, средние, возраст, годы, id и даты — не суммируются', () => {
  for (const h of ['Скидка, %', 'Процент врача', 'Средний чек', 'Avg', 'Возраст', 'Год', 'ID пациента', 'Дата оплаты', '№ счёта', 'Доля, %']) {
    assert.equal(isSummableHeader(h), false, h);
  }
});

// --- табличная часть: колонки массивом (reports-hub) ---
const COLS = [{ label: 'Пациент' }, { label: 'Сумма' }, { label: 'Скидка, %' }, { label: 'Оплачено' }];
const ROWS = [
  ['Иванов', 100000, 10, 100000],
  ['Петров', 50000, 0, 0],
  ['Сидоров', 30000, 5, 30000],
];
const get = (r, _c, ci) => r[ci];
const numeric = (_c, ci) => ci > 0;

test('итог считается по суммируемым колонкам и пропускает остальные', () => {
  assert.deepEqual(reportTotals(COLS, ROWS, get, numeric), [null, 180000, null, 130000]);
});

test('текстовая колонка итога не получает, даже если заголовок «денежный»', () => {
  const totals = reportTotals(COLS, ROWS, get, () => false);
  assert.deepEqual(totals, [null, null, null, null]);
});

test('пустые и нечисловые ячейки не ломают сумму', () => {
  const rows = [['А', 100, 0, null], ['Б', null, 0, ''], ['В', '—', 0, 50]];
  assert.deepEqual(reportTotals(COLS, rows, get, numeric), [null, 100, null, 50]);
});

test('колонка без единого числа итога не показывает', () => {
  const rows = [['А', null, null, null]];
  assert.deepEqual(reportTotals(COLS, rows, get, numeric), [null, null, null, null]);
});

test('копеечный хвост float не всплывает в итоге', () => {
  const rows = [['А', 0.1, 0, 0], ['Б', 0.2, 0, 0]];
  assert.equal(reportTotals(COLS, rows, get, numeric)[1], 0.3);
});

test('итог берётся по ВСЕМ строкам, а не по показанным', () => {
  const many = Array.from({ length: 500 }, () => ['x', 1000, 0, 0]);
  assert.equal(reportTotals(COLS, many, get, numeric)[1], 500000);
});

// REPORT_TOTALS_V1 — «Ставка» это ставка, а не сумма.
//
// В «Общей выручке» под колонкой «Ставка врача» стоял итог 750: это сложенные
// проценты врачей (0 + 0 + 50 + …). Число выглядело как деньги — жирное, в
// строке «Итого», рядом с настоящими суммами, — но не значило ничего. Правило
// ловило «Доля» и «%», а «Ставку» пропускало.
test('ставки не суммируются — это условие, а не деньги', () => {
  for (const h of ['Ставка врача', 'Ставка налога (%)', 'Ставка']) {
    assert.equal(isSummableHeader(h), false, h);
  }
});

test('«Сумма» и «Доля врача» рядом со «Ставкой» ведут себя как прежде', () => {
  // Колонка «Доля врача» — настоящие деньги, но исторически исключена как
  // «доля»; трогать это правило заодно нельзя, иначе итог изменится молча.
  assert.equal(isSummableHeader('Сумма'), true);
  assert.equal(isSummableHeader('После налога'), true);
  assert.equal(isSummableHeader('Выплата реферала'), true);
  assert.equal(isSummableHeader('% реферала'), false);
});

// REPORT_TOTALS_V1 — цена за единицу не складывается.
//
// В «Общей выручке» под «Цена» и в «Закупках» под «Цена за ед.» стоял итог —
// сумма цен за единицу, которая не значит ничего и выглядит как деньги. Деньги
// там в соседней колонке «Сумма» — её итог остаётся.
test('цена за единицу не суммируется, сумма рядом — суммируется', () => {
  for (const h of ['Цена', 'Цена за ед.', 'Price']) {
    assert.equal(isSummableHeader(h), false, h);
  }
  for (const h of ['Сумма', 'Amount', 'Оценка', 'Количество']) {
    assert.equal(isSummableHeader(h), true, h);
  }
  const cols = [{ label: 'Товар' }, { label: 'Количество' }, { label: 'Цена за ед.' }, { label: 'Сумма' }];
  const rows = [['Шприц', 10, 2000, 20000], ['Бинт', 5, 3000, 15000]];
  assert.deepEqual(reportTotals(cols, rows, get, numeric), [null, 15, null, 35000]);
});

// USD_PAY_V1 — курс не складывается, доллары складываются.
test('курс не складывается, деньги и доллары складываются', () => {
  assert.equal(isSummableHeader('Курс'), false);
  assert.equal(isSummableHeader('Приход, сум'), true);
  assert.equal(isSummableHeader('$'), true);
});
