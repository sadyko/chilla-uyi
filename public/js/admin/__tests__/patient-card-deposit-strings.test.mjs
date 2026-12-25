// DEPOSIT_STRINGS_V1 — надписи депозита и «Баланса счёта» в карточке пациента и
// подпись чипа «ДЕПОЗИТЫ» в кассе переведены на en и uz.
//
// У ячейки «Депозит», окна «Баланс счёта» и формы «Внести депозит» не было ни одной
// записи в словаре: по-английски и по-узбекски они оставались русскими. Часть надписей
// к тому же склеивалась с суммой ДО h() («ждёт приёма кассой: » + сумма, подпись чипа +
// сумма), а toast() не переводит сам — такие строки не перевёл бы и словарь.
// Те же проверки словаря, что в cash-deposit-strings.test.mjs; экран по-английски
// рисует patient-card-deposit-en.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';
import { CHIP_NOTE } from '../views/deposit-chip.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const CARD = 'public/js/admin/views/patient-card.js';
const CHIP = 'public/js/admin/views/deposit-chip.js';

// Надпись, как она стоит в коде → файлы. Ключ словаря — она же без краевых пробелов:
// tr() ищет точное совпадение, затем обрезанное и возвращает пробелы на место.
const WHERE = {
  'видят касса и регистратура': [CARD],
  'ждёт приёма кассой: ': [CARD],
  'можно оплатить услуги': [CARD],
  'нет предоплаты': [CARD],
  'Баланс счёта': [CARD],
  'долг': [CARD],
  'оплачено': [CARD],
  'Депозит (предоплата):': [CARD],
  'Баланс счёта · история расчётов': [CARD],
  'Выставлено: ': [CARD],
  'Оплачено: ': [CARD],
  'Долг: ': [CARD],
  'Счетов и оплат пока нет.': [CARD],
  'Отправить в кассу': [CARD],
  'Деньги принимает касса — она же выбирает способ оплаты. Депозит появится в «Приём оплат» и станет балансом пациента после приёма.': [CARD],
  'Введите сумму депозита.': [CARD],
  'Отправляем…': [CARD],
  'Не удалось создать депозит: ': [CARD],
  'Депозит {no} на {sum} сум отправлен в кассу.': [CARD],
  'ждут приёма': [CHIP],
  'принято сегодня': [CHIP],
};
const NEW = Object.keys(WHERE);
const key = (s) => s.trim();
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('надписи депозита и «Баланса счёта» переведены', () => {
  for (const s of NEW) {
    const e = STRINGS[key(s)];
    assert.ok(e, 'нет строки: ' + key(s));
    assert.equal(e.ru, key(s), 'ru должен совпадать с ключом: ' + s);
    assert.ok(e.en && e.uz, 'нет en/uz: ' + s);
    assert.notEqual(e.en, key(s), 'en не переведён: ' + s);
  }
});

test('подписи чипа «ДЕПОЗИТЫ» — те самые ключи словаря', () => {
  for (const v of Object.values(CHIP_NOTE)) assert.ok(STRINGS[v] && STRINGS[v].en && STRINGS[v].uz, 'нет перевода: ' + v);
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of NEW) {
    assert.equal(slots(STRINGS[key(s)].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[key(s)].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый новый ключ определён в словаре один раз', () => {
  for (const s of NEW) {
    const n = source.split(JSON.stringify(key(s)) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + key(s));
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of NEW) {
    const uz = STRINGS[key(s)].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

test('надписи стоят в коде буква в букву', () => {
  for (const s of NEW) {
    for (const file of WHERE[s]) assert.ok(read(file).includes("'" + s + "'"), file + ': нет надписи ' + s);
  }
});

// Склейка до h() / toast() — строка, которой нет в словаре и не будет никогда.
test('подпись и сумма не склеиваются до перевода; toast получает переведённый текст', () => {
  const card = read(CARD);
  assert.doesNotMatch(card, /'(?:· )?ждёт приёма кассой: ' \+/, 'подпись «ждёт приёма кассой» склеена с суммой');
  assert.doesNotMatch(card, /toast\('(?:Введите сумму депозита|Депозит |Не удалось создать депозит)/, 'toast() без tr()');
  assert.match(card, /toast\(tr\('Введите сумму депозита\.'\)/);
  assert.match(card, /toast\(tr\('Не удалось создать депозит: '\) \+/);
  assert.match(card, /tr\('Депозит \{no\} на \{sum\} сум отправлен в кассу\.'\)/);
  assert.match(card, /saveBtn\.textContent = tr\('Отправляем…'\)/);
  assert.match(card, /saveBtn\.textContent = tr\('Отправить в кассу'\)/);
  const desk = read('public/js/admin/views/cashier-desk.js');
  assert.match(desk, /tr\(CHIP_NOTE\[dep\.kind\]\)/, 'подпись чипа переводится до склейки с суммой');
});
