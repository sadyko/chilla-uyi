// LINE_SELECT_ALL_V1 — общая галочка не должна брать лишнего.

import { test } from 'node:test';
import assert from 'node:assert';
import { selectableLineIds, selectionState, toggleAll } from '../../shared/line-selection.js';

const L = (id, o = {}) => ({ id, billable: 1, invoice_item_id: null, ...o });
const LINES = [L(1), L(2), L(3)];

test('выбираются все невыставленные строки', () => {
  assert.deepStrictEqual(selectableLineIds(LINES), [1, 2, 3]);
});

// Строка уже у кассы: её нельзя ни выбрать, ни снять — у неё и галочки нет.
test('выставленная в счёт строка общей галочкой не берётся', () => {
  assert.deepStrictEqual(selectableLineIds([L(1), L(2, { invoice_item_id: 77 }), L(3)]), [1, 3]);
});

// «В учёте расходов» — решение клиники не брать за это денег. Общая галочка не
// должна затаскивать такие строки в счёт скопом.
test('строка «в учёте расходов» общей галочкой не берётся', () => {
  assert.deepStrictEqual(selectableLineIds([L(1), L(2, { billable: 0 }), L(3)]), [1, 3]);
});

test('состояние галочки: пусто / частично / всё', () => {
  assert.strictEqual(selectionState(LINES, new Set()), 'none');
  assert.strictEqual(selectionState(LINES, new Set([2])), 'some');
  assert.strictEqual(selectionState(LINES, new Set([1, 2, 3])), 'all');
});

// Выбранная, но невыбираемая строка не должна делать состояние «всё».
test('отметка на выставленной строке не считается', () => {
  const lines = [L(1), L(2, { invoice_item_id: 77 })];
  assert.strictEqual(selectionState(lines, new Set([2])), 'none', 'выбрана только невыбираемая');
  assert.strictEqual(selectionState(lines, new Set([1, 2])), 'all', 'выбрано всё, что можно');
});

test('щелчок добирает остаток, а не снимает выбранное', () => {
  assert.deepStrictEqual(toggleAll(LINES, new Set([2])), { add: [1, 2, 3], remove: [] });
});

test('второй щелчок снимает всё', () => {
  assert.deepStrictEqual(toggleAll(LINES, new Set([1, 2, 3])), { add: [], remove: [1, 2, 3] });
});

test('пустой и мусорный список не ломают разбор', () => {
  for (const bad of [null, undefined, [], [null], [{}]]) {
    assert.deepStrictEqual(selectableLineIds(bad), [], JSON.stringify(bad));
    assert.strictEqual(selectionState(bad, new Set()), 'none');
  }
  assert.strictEqual(selectionState(LINES, null), 'none', 'без набора выбранного — ничего не выбрано');
});
