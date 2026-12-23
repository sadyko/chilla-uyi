// MONEY_INPUT_V2 — обёртка над полем ввода. Считалось, что её «в DOM не
// проверить», и поэтому она жила приватной копией внутри cashier-desk.js —
// а карточка пациента осталась без разделителей: поле «Сумма, сум» показывало
// «1000000», где миллион от ста тысяч отличается только счётом нулей.
//
// Проверить её всё-таки можно: обёртка трогает у элемента ровно шесть свойств.
// Поддельного поля хватает, чтобы прогнать через неё настоящий набор цифр.

import test from 'node:test';
import assert from 'node:assert/strict';
import { moneyField, moneyFieldValue } from './money-field.js';

// Минимальное поле ввода: значение, курсор и один слушатель 'input'.
function fakeInput(value = '') {
  return {
    value, type: '', inputMode: '', autocomplete: '',
    selectionStart: value.length,
    _l: [],
    addEventListener(t, fn) { if (t === 'input') this._l.push(fn); },
    setSelectionRange(a) { this.selectionStart = a; },
    // Набор с клавиатуры: символ встаёт под курсор, затем срабатывает 'input'.
    type_(text) {
      for (const ch of String(text)) {
        const at = this.selectionStart;
        this.value = this.value.slice(0, at) + ch + this.value.slice(at);
        this.selectionStart = at + 1;
        for (const fn of this._l) fn();
      }
      return this;
    },
  };
}

test('поле становится текстовым — иначе пробел в него не поставить', () => {
  const inp = moneyField(fakeInput());
  assert.equal(inp.type, 'text', 'в type="number" разделитель тысяч невозможен');
  assert.equal(inp.inputMode, 'numeric', 'цифровая клавиатура на планшете должна остаться');
  assert.equal(inp.autocomplete, 'off');
});

test('миллион читается с первого взгляда, а не пересчётом нулей', () => {
  const inp = moneyField(fakeInput());
  inp.type_('1000000');
  assert.equal(inp.value, '1 000 000');
  assert.equal(moneyFieldValue(inp), 1000000);
});

test('на сервер уходит число, а не строка с пробелами', () => {
  // Number('1 000 000') — это NaN, а NaN || 0 — ноль: экран правильный,
  // депозит нулевой.
  const inp = moneyField(fakeInput());
  inp.type_('750000');
  assert.equal(inp.value, '750 000');
  assert.equal(moneyFieldValue(inp), 750000);
});

test('разделители появляются по ходу набора, а не в конце', () => {
  const inp = moneyField(fakeInput());
  const seen = [];
  for (const ch of '12345') { inp.type_(ch); seen.push(inp.value); }
  assert.deepEqual(seen, ['1', '12', '123', '1 234', '12 345']);
});

test('курсор остаётся в конце — иначе цифры набираются вразнобой', () => {
  const inp = moneyField(fakeInput());
  inp.type_('1000');
  assert.equal(inp.value, '1 000');
  assert.equal(inp.selectionStart, inp.value.length);
});

test('готовое значение форматируется сразу при создании', () => {
  const inp = moneyField(fakeInput('250000'));
  assert.equal(inp.value, '250 000', 'поле возврата открывается с суммой платежа');
});

test('пустое поле остаётся пустым, а не подставляет ноль', () => {
  const inp = moneyField(fakeInput());
  assert.equal(inp.value, '');
  assert.equal(moneyFieldValue(inp), 0);
});

test('буквы и лишние символы в сумму не попадают', () => {
  const inp = moneyField(fakeInput());
  inp.type_('50abc000');
  assert.equal(inp.value, '50 000');
  assert.equal(moneyFieldValue(inp), 50000);
});

test('чтение несуществующего поля не роняет форму', () => {
  assert.equal(moneyFieldValue(null), 0);
  assert.equal(moneyFieldValue(undefined), 0);
});
