// TEXT_MATCH_V1 — правила поиска по длинному списку имён (список врачей и т.п.).

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesQuery, filterByLabel } from './text-match.js';

// Список врачей стационара такого же вида, как тот, что не помещался на экран.
// Имена выдуманы.
const DOCS = [
  { value: '', label: '— Лечащий врач —' },
  { value: '1', label: 'Doctor test' },
  { value: '2', label: 'Тестова Анна' },
  { value: '3', label: 'Врачев Доктор' },
  { value: '4', label: 'Лекарев Намунбек' },
  { value: '5', label: 'Шаблонов Шаблон' },
  { value: '6', label: 'Макетов Макетжон' },
  { value: '7', label: 'Эскизов Эскиз' },
];
const labels = (rows) => rows.map((r) => r.label);

test('пустой запрос показывает весь список', () => {
  assert.equal(filterByLabel(DOCS, '').length, DOCS.length);
  assert.equal(filterByLabel(DOCS, '   ').length, DOCS.length);
});

test('поиск по фамилии', () => {
  assert.deepEqual(labels(filterByLabel(DOCS, 'лек')), ['Лекарев Намунбек']);
});

test('поиск по ИМЕНИ, а не только по фамилии', () => {
  assert.deepEqual(labels(filterByLabel(DOCS, 'намунбек')), ['Лекарев Намунбек']);
});

test('слова в любом порядке — у стойки помнят имя, а в списке первая фамилия', () => {
  assert.deepEqual(labels(filterByLabel(DOCS, 'намунбек лек')), ['Лекарев Намунбек']);
  assert.deepEqual(labels(filterByLabel(DOCS, 'лек нам')), ['Лекарев Намунбек']);
});

test('регистр не важен; латиница ищется так же', () => {
  assert.deepEqual(labels(filterByLabel(DOCS, 'DOCTOR')), ['Doctor test']);
  assert.deepEqual(labels(filterByLabel(DOCS, 'ТЕСТ')), ['Тестова Анна']);
});

test('общая часть даёт несколько попаданий', () => {
  assert.deepEqual(labels(filterByLabel(DOCS, 'шаб')), ['Шаблонов Шаблон']);
  assert.equal(filterByLabel(DOCS, 'ов').length, 4, 'Тестова, Шаблонов, Макетов, Эскизов');
});

test('ничего не найдено — пустой список, а не весь справочник', () => {
  assert.deepEqual(filterByLabel(DOCS, 'жжж'), []);
});

test('матчер: должны совпасть ВСЕ слова', () => {
  assert.equal(matchesQuery('Лекарев Намунбек', 'лек нам'), true);
  assert.equal(matchesQuery('Лекарев Намунбек', 'лек тест'), false);
  assert.equal(matchesQuery(null, 'лек'), false);
  assert.equal(matchesQuery('Лекарев', ''), true);
});

test('пустой/битый вход не роняет', () => {
  assert.deepEqual(filterByLabel(null, 'лек'), []);
  assert.deepEqual(filterByLabel([{ value: '1' }], 'лек'), [], 'элемент без label просто не совпадает');
});
