// PATIENT_CONTRACTS_V1 — сумма прописью для договора.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sumWordsRu, formatSum } from './sum-words.js';

test('единицы, десятки, сотни', () => {
  assert.equal(sumWordsRu(0), 'ноль');
  assert.equal(sumWordsRu(1), 'один');
  assert.equal(sumWordsRu(2), 'два');
  assert.equal(sumWordsRu(11), 'одиннадцать');
  assert.equal(sumWordsRu(19), 'девятнадцать');
  assert.equal(sumWordsRu(20), 'двадцать');
  assert.equal(sumWordsRu(21), 'двадцать один');
  assert.equal(sumWordsRu(99), 'девяносто девять');
  assert.equal(sumWordsRu(100), 'сто');
  assert.equal(sumWordsRu(250), 'двести пятьдесят');
  assert.equal(sumWordsRu(999), 'девятьсот девяносто девять');
});

test('тысячи — женского рода, миллионы и миллиарды — мужского', () => {
  assert.equal(sumWordsRu(1000), 'одна тысяча');
  assert.equal(sumWordsRu(2000), 'две тысячи');
  assert.equal(sumWordsRu(5000), 'пять тысяч');
  assert.equal(sumWordsRu(21000), 'двадцать одна тысяча');
  assert.equal(sumWordsRu(12000), 'двенадцать тысяч');
  assert.equal(sumWordsRu(112000), 'сто двенадцать тысяч');
  assert.equal(sumWordsRu(1500000), 'один миллион пятьсот тысяч');
  assert.equal(sumWordsRu(2000000), 'два миллиона');
  assert.equal(sumWordsRu(5000000), 'пять миллионов');
  assert.equal(sumWordsRu(21000000), 'двадцать один миллион');
  assert.equal(sumWordsRu(3600000), 'три миллиона шестьсот тысяч');
  assert.equal(sumWordsRu(1000000000), 'один миллиард');
  assert.equal(sumWordsRu(1234567), 'один миллион двести тридцать четыре тысячи пятьсот шестьдесят семь');
});

test('копейки и мусор: дробная часть отбрасывается, не-число — пусто', () => {
  assert.equal(sumWordsRu(1500000.7), 'один миллион пятьсот тысяч');
  assert.equal(sumWordsRu('3600000'), 'три миллиона шестьсот тысяч');
  assert.equal(sumWordsRu(-5), '');
  assert.equal(sumWordsRu(NaN), '');
  assert.equal(sumWordsRu(null), '');
  assert.equal(sumWordsRu(1e12), '', 'за пределами триллиона — не пишем');
});

test('сумма с пробелами между тысячами', () => {
  assert.equal(formatSum(1500000), '1 500 000');
  assert.equal(formatSum(999), '999');
  assert.equal(formatSum(0), '0');
  assert.equal(formatSum('3600000.4'), '3 600 000');
  assert.equal(formatSum(null), '');
});
