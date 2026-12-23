// PATIENT_SEARCH_TOKENS_V1 — поиск по КУСКАМ фамилии и имени.
//
// Раньше поиск был одним ilike('full_name', '%запрос%'), то есть искал запрос
// как НЕПРЕРЫВНУЮ подстроку. «Тес Дем» не находило «Тестов Демобек Синовбек
// Ўғли», хотя оба куска в имени есть — регистратура набирает именно так.
//
// Разбиваем запрос на слова: каждое слово должно найтись где-то в карточке
// (И между словами), но может найтись в ЛЮБОМ поле (ИЛИ между полями).

import { test } from 'node:test';
import assert from 'node:assert';
import { searchTokens, MAX_TOKENS, searchOrTerms } from '../patient-search.js';

test('несколько слов — несколько условий', () => {
  assert.deepStrictEqual(searchTokens('Тес Дем'), ['Тес', 'Дем']);
});

test('лишние пробелы и переносы не создают пустых условий', () => {
  assert.deepStrictEqual(searchTokens('  Тес   \t Дем \n '), ['Тес', 'Дем']);
});

test('пустой запрос — ни одного условия', () => {
  for (const empty of ['', '   ', null, undefined]) {
    assert.deepStrictEqual(searchTokens(empty), [], JSON.stringify(empty));
  }
});

// Один и тот же кусок дважды — это то же самое условие; повтор только
// удлиняет запрос к базе.
test('повторяющиеся слова схлопываются', () => {
  assert.deepStrictEqual(searchTokens('Тес тес ТЕС'), ['Тес']);
});

// Защита от вставленного в поиск абзаца: каждое слово — отдельный OR-блок в SQL.
test('число слов ограничено', () => {
  const many = Array.from({ length: MAX_TOKENS + 8 }, (_, i) => 'w' + i).join(' ');
  assert.equal(searchTokens(many).length, MAX_TOKENS);
});

// % и _ в ilike — подстановочные знаки. Без экранирования «%» находил бы всех.
test('подстановочные знаки экранируются', () => {
  assert.deepStrictEqual(searchTokens('100%'), ['100' + '\\' + '%']);
  assert.deepStrictEqual(searchTokens('a_b'), ['a' + '\\' + '_b']);
});

// --- PHONE_KEY_V1 — поиск по номеру ------------------------------------------
import { phoneSearchKey } from '../patient-search.js';

test('запятая разделяет слова, а не попадает внутрь условия', () => {
  assert.deepStrictEqual(searchTokens('Тестов, Демобек'), ['Тестов', 'Демобек']);
});

// Главное, ради чего ключ и заводился: один номер лежит в базе двумя способами,
// а сотрудник набирает третьим — и всё это должно сходиться к одной строке.
test('номер в любом написании даёт один и тот же ключ поиска', () => {
  for (const t of ['998940000031', '0940000031', '940000031']) {
    assert.strictEqual(phoneSearchKey(t), '940000031', t);
  }
});

test('незаконченный номер ищется с начала ключа', () => {
  assert.strictEqual(phoneSearchKey('94000'), '94000');
  assert.strictEqual(phoneSearchKey('99894000'), '94000', 'код страны отбрасывается и здесь');
});

// Порог в 4 цифры: короче — «совпадает» пол-картотеки, и поиск бесполезен.
test('слишком короткий цифровой запрос номером не считается', () => {
  for (const short of ['123', '99', '9']) assert.strictEqual(phoneSearchKey(short), null, short);
});

test('нецифровой запрос номером не считается', () => {
  for (const t of ['Тестов', 'P-26-99002', '998a1234567', '', '+998 94 000']) {
    assert.strictEqual(phoneSearchKey(t), null, JSON.stringify(t));
  }
});

// PATIENT_SEARCH_ORDER_V1 — правило «где искать слово» одно на все экраны.
//
// Оно было переписано в каждом месте заново, и места разошлись: список
// пациентов умел слова, номер карты и ключ телефона, а окно госпитализации —
// только непрерывный кусок full_name. Там пациенты и «пропадали».

test('слово ищется в имени, номере карты и телефоне', () => {
  assert.deepStrictEqual(searchOrTerms('Тес'), [
    'full_name.ilike.%Тес%',
    'mrn.ilike.%Тес%',
    'phone.ilike.%Тес%',
  ]);
});

// Один номер лежит в базе и как «998910000034», и как «+998 94 000 00 31» —
// по написанию находились только одни, поэтому добавляется поиск по ключу.
test('цифры добавляют поиск по ключу телефона, с начала', () => {
  const terms = searchOrTerms('94000');
  assert.ok(terms.includes('phone_local.like.94000%'), terms.join(' | '));
});

test('фамилия ключом телефона не считается — лишнего условия нет', () => {
  assert.ok(!searchOrTerms('Тестов').some((t) => t.startsWith('phone_local')));
});
