// public/js/admin/__tests__/baby-vitals-strings.test.mjs
// BABY_VITALS_V1 — строки карточки ребёнка переведены на три языка.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

const KEYS = [
  // карточка
  'Витальные показатели', 'Записать показатели',   // ADULT_VITALS_V1 — без «ребёнка»
  // лист
  'Что измеряем', '{n}-й день', 'Днём', 'Ночью', 'дни {a}–{b}', 'Предыдущая неделя', 'Следующая неделя',
  'Температура тела, °C', 'АД, мм рт.ст.', 'ЧДД, /мин', 'SpO₂, %', 'Вес, кг', 'Боль 0–10',
  // графики
  'норма взрослого', 'График показателей пациента',
  // форма
  'День наблюдения', 'АД сист., мм рт.ст.', 'АД диаст., мм рт.ст.', 'Заметка',
  // сообщения
  'Показатели записаны.', 'Запись удалена.',
  'Заполните хотя бы один показатель.', 'Проверьте значение: {field} ({min}–{max}).', 'Проверьте день наблюдения.',
  // отказы сервера, которые видит человек
  'День наблюдения раньше поступления.', 'День наблюдения не может быть в будущем.',
];

test('каждая строка карточки ребёнка переведена на ru / en / uz', () => {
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

test('узбекские подписи листа — с бумажной формы', () => {
  assert.equal(STRINGS['Температура тела, °C'].uz, 'Tana harorati, °C');
  assert.equal(STRINGS['Днём'].uz, 'Kun');
  assert.equal(STRINGS['Ночью'].uz, 'Tun');
  assert.equal(STRINGS['{n}-й день'].uz, '{n}-kun');
  assert.equal(STRINGS['Боль 0–10'].uz, 'Ogʻriq darajasi 0–10');   // EASYMED_REVIEW client-i18n-6 — ʻ, не прямой апостроф
});

test('в словаре не осталось строк от снятой привязки ребёнка к матери', () => {
  for (const k of ['Привязать ребёнка', 'Ребёнок не привязан.', 'Создать карточку ребёнка', 'Сначала привяжите ребёнка.']) {
    assert.equal(STRINGS[k], undefined, 'лишняя строка: ' + k);
  }
});
