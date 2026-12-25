// EASYMED_REVIEW client-i18n-6 — узбекский во ВСЁМ словаре пишется одним письмом:
// oʻ/gʻ — знаком ʻ (U+02BB), тутук белгиси — знаком ʼ (U+02BC). 464 значения писали
// прямой апостроф (одно — ‘), пять — оба написания в одной строке («Yo'llanmani
// oʻchirish»), тринадцать — с кириллицей внутри латинского слова («Penitsилlin»,
// «saqlanди», «Smenа»): такое слово не находится поиском и не копируется. Тесты
// надписей проверяли только свои новые ключи — здесь проверяется вся таблица.
//
// EASYMED_REVIEW client-i18n-7 — «Изъять» в кассе по-узбекски было «Xarajat»
// («расход»), а этой кнопкой кассир сдаёт и инкассацию, и деньги в казначейство.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS } from '../i18n-strings.js';

// Весь блок кириллицы U+0400–U+04FF, а не только русский алфавит: «rasmі» писалось
// украинской і (U+0456), которой в А-Яа-яЁё нет.
const CYR = /[\u0400-\u04FF]/;
// Два примера из подсказок договора нарочно цитируют русский текст в «…»: по ним
// видно, как программа склоняет имя директора по-русски.
const QUOTES_RU = new Set([
  'Директор — «в лице директора …»',
  'Подпись: «Иванова А.А.». В начале договора, после «в лице директора»: «Ивановой А.А.».',
]);
const uzRows = () => Object.entries(STRINGS).filter(([, e]) => e && typeof e.uz === 'string');

test('в uz нет прямого апострофа, обратной кавычки и ‘ ’ — только ʻ и ʼ', () => {
  const bad = uzRows().filter(([, e]) => /['`‘’]/.test(e.uz)).map(([k, e]) => `${k} => ${e.uz}`);
  assert.deepEqual(bad, [], bad.length + ' значений');
});

test('после o и g стоит ʻ, в других местах — ʼ', () => {
  const bad = uzRows().filter(([, e]) => /[oOgG]ʼ|(^|[^oOgG])ʻ/.test(e.uz)).map(([k, e]) => `${k} => ${e.uz}`);
  assert.deepEqual(bad, []);
});

test('в uz нет кириллицы (кроме цитат русского текста в «…»)', () => {
  const bad = uzRows().filter(([k, e]) => {
    const text = QUOTES_RU.has(k) ? e.uz.replace(/«[^»]*»/g, '') : e.uz;
    return CYR.test(text);
  }).map(([k, e]) => `${k} => ${e.uz}`);
  assert.deepEqual(bad, []);
});

test('слова, писавшиеся с кириллицей, — латиницей', () => {
  const WANT = {
    'Запланировать возвращение пациента': 'Bemorning qaytishini rejalashtirish',
    'Напр. Пенициллин': 'Mas. Penitsillin',
    'Настройки сохранены только локально: ': 'Sozlamalar faqat mahalliy saqlandi: ',
    'Смена': 'Smena',
    'Medical license on file. We warn before expiry.': 'Tibbiy litsenziya faylda. Muddati tugashidan oldin ogohlantiramiz.',
    'No clinics in this filter.': 'Bu filtrga mos klinikalar yoʻq.',
    'No clinics match this filter.': 'Bu filtrga mos klinikalar yoʻq.',
    'No invoices in this filter.': 'Bu filtrga mos hisob-fakturalar yoʻq.',
    'No requests in this filter.': 'Bu filtrga mos soʻrovlar yoʻq.',
    'Required tube': 'Kerakli probirka',
    'Tube': 'Probirka',
    'Tube colour (lab tests)': 'Probirka rangi (laboratoriya testlari)',
    'Tube reference': 'Probirka maʼlumotnomasi',
    'Cover image (optional)': 'Muqova rasmi (ixtiyoriy)',
  };
  for (const [k, uz] of Object.entries(WANT)) assert.equal(STRINGS[k] && STRINGS[k].uz, uz, k);
});

test('одна строка — одно написание: «Yoʻllanmani oʻchirish»', () => {
  const mixed = uzRows().filter(([, e]) => /['`‘’]/.test(e.uz) && /[ʻʼ]/.test(e.uz)).map(([k]) => k);
  assert.deepEqual(mixed, []);
  const row = uzRows().find(([, e]) => /^Yo.llanmani o.chirish$/.test(e.uz));
  assert.ok(row, 'значение «Yoʻllanmani oʻchirish» есть');
  assert.equal(row[1].uz, 'Yoʻllanmani oʻchirish');
});

test('«Изъять» по-узбекски — «Chiqarish», пара к «Kiritish» у «Внести»', () => {
  assert.equal(STRINGS['Изъять'].uz, 'Chiqarish');
  assert.equal(STRINGS['Внести'].uz, 'Kiritish');
  assert.equal(STRINGS['Изъять'].en, 'Withdraw');
});
