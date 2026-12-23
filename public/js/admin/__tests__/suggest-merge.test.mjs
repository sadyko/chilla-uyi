// REFERRAL_SOURCE_SPECIALTY_V1 — слияние подсказок и нормализация свободного
// текста для полей типа 'suggest'. «Кардиолог» / «кардиолог» / «Кардиолог  » —
// одна подсказка и одно сохранённое написание, не три.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSuggestions, normalizeFreeText } from '../views/suggest-merge.js';

test('слияние: дубликаты без учёта регистра, остаётся первое написание', () => {
  const out = mergeSuggestions([['Кардиолог', 'Невролог'], ['кардиолог', 'ЛОР']]);
  assert.deepEqual(out, ['Кардиолог', 'ЛОР', 'Невролог']);
});

test('слияние: пустое и пробельное отбрасывается, значения подрезаются', () => {
  const out = mergeSuggestions([['  Невролог  ', '', '   ', null, undefined]]);
  assert.deepEqual(out, ['Невролог']);
});

test('слияние: сортировка по-русски', () => {
  const out = mergeSuggestions([['Уролог', 'Гинеколог', 'Офтальмолог']]);
  assert.deepEqual(out, ['Гинеколог', 'Офтальмолог', 'Уролог']);
});

test('нормализация: trim и схлопывание внутренних пробелов', () => {
  assert.equal(normalizeFreeText('  Врач   УЗИ  '), 'Врач УЗИ');
});

test('нормализация: пустота — это null, не пустая строка', () => {
  assert.equal(normalizeFreeText(''), null);
  assert.equal(normalizeFreeText('   '), null);
  assert.equal(normalizeFreeText(null), null);
  assert.equal(normalizeFreeText(undefined), null);
});
