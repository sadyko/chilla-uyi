// public/js/admin/__tests__/baby-hourly-strings.test.mjs
// BABY_HOURLY_V1 — строки почасового листа наблюдения переведены на три языка.
//
// Подписи строк листа берутся из самого описания (shared/baby-hourly.js), а не
// из списка в тесте: добавили в лист строку — тест сам потребует перевод.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';
import { ROWS } from '../../shared/baby-hourly.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const viewSource = fs.readFileSync(path.join(HERE, '..', 'views', 'baby-hourly.js'), 'utf8');

// Строки самой карточки, формы и печатного листа.
const VIEW_KEYS = [
  'Почасовое наблюдение ребёнка', 'Ведётся, если у ребёнка есть проблемы.', 'Начать почасовое наблюдение',
  'Записать за час', 'Свернуть', 'Печать', 'Предыдущий день', 'Следующий день',
  'Время', 'Медсестра', 'Дата', 'Час', 'Сохранить', 'Отмена',
  'Проверьте дату и час.', 'Этот час ещё не наступил.', 'Заполните хотя бы одно поле.',
  'Запись сохранена.', 'Запись удалена.', 'Не удалось сохранить', 'Не удалось загрузить', 'Повторить',
  'Проверьте значение: {field} ({min}–{max}).', '{field}: нужно число.', '{field}: нужно целое число.', '{field}: недопустимое значение.',
  'Браузер заблокировал окно печати — разрешите всплывающие окна.',
  'Ф.И.О. ребёнка', 'Дата рождения', 'Ф.И.О. матери', 'Палата',
];

const KEYS = [...new Set([...ROWS.map((r) => r.label), ...VIEW_KEYS])];

test('каждая строка почасового листа переведена на ru / en / uz', () => {
  assert.ok(KEYS.length > 35, 'строк подозрительно мало: ' + KEYS.length);
  for (const k of KEYS) {
    const e = STRINGS[k];
    assert.ok(e, 'нет записи: ' + k);
    assert.equal(e.ru, k, 'ru должен совпадать с ключом: ' + k);
    assert.ok(e.en && e.uz, 'нет en или uz: ' + k);
  }
});

test('каждый ключ определён в словаре ровно один раз', () => {
  for (const k of KEYS) {
    const n = source.split('\n  ' + JSON.stringify(k) + ':').length - 1;
    assert.equal(n, 1, `ключ «${k}» определён ${n} раз`);
  }
});

test('подстановки сохранены во всех языках', () => {
  for (const k of KEYS) {
    const vars = k.match(/\{\w+\}/g) || [];
    for (const lang of ['en', 'uz']) for (const v of vars) {
      assert.ok(STRINGS[k][lang].includes(v), `${lang}: в «${k}» потеряна подстановка ${v}`);
    }
  }
});

// Список выше не должен разойтись с кодом: каждая русская строка-подпись, что
// стоит в карточке в кавычках, обязана быть в нём (или в описании строк листа).
test('все русские подписи из кода карточки есть в списке', () => {
  const code = viewSource.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const literals = [...code.matchAll(/'((?:[^'\\]|\\.)*[А-Яа-яЁё](?:[^'\\]|\\.)*)'/g)].map((m) => m[1].trim());
  assert.ok(literals.length >= 15, 'подписей найдено подозрительно мало: ' + literals.length);
  for (const s of literals) assert.ok(KEYS.includes(s), 'строка из кода не в списке переводов: «' + s + '»');
});

test('узбекские и английские подписи строк листа', () => {
  const uz = (k) => STRINGS[k].uz, en = (k) => STRINGS[k].en;
  assert.equal(uz('Почасовое наблюдение ребёнка'), 'Bolani soatma-soat kuzatish');
  assert.equal(uz('Смена памперса'), 'Pampers almashtirildi');   // как на бумажном листе: «Памперс алмаштирилди»
  assert.equal(uz('Моча'), 'Siydik');
  assert.equal(uz('Стул'), 'Najas');
  assert.equal(uz('Фотолампа'), 'Fotolampa');
  assert.equal(en('Кормление грудью'), 'Breastfeeding');
  assert.equal(en('Кормление смесью, мл'), 'Formula feeding, ml');
  assert.equal(en('Смена памперса'), 'Diaper changed');
});
