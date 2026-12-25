// EASYMED_REVIEW website-admin-9 — «Веб-сайт», «Заявки с сайта», «Отчёт по сайту» и хаб
// «Коммерческие инструменты» на en и uz.
//
// tr() ищет надпись только в словаре и неизвестную пропускает как есть: «Все заявки»,
// «Выгрузка…», карточка «Фотографии в заголовке», описания плиток хаба и подпись ссылки
// «Вызвать такси» на английском и узбекском оставались русскими. Ошибки периода отчёта
// сервер отдавал по-английски («from must not be after to.»), и они вставали в русский
// или узбекский экран как есть. Теперь у каждой русской надписи этих экранов есть en и
// uz, а сервер отдаёт ошибки периода русским ключом словаря.
// Исходник читаем, а не импортируем: без DOM виды не загружаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { getRpc } from '../../../../server/services/rpc/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..', '..');
const FILES = [
  'public/js/admin/views/website-settings.js', 'public/js/admin/views/website-requests.js',
  'public/js/admin/views/website-report.js', 'public/js/admin/views/commercial-tools.js',
];
const CYR = /[А-Яа-яЁё]/;

// Строковые литералы вне комментариев, с номером строки.
function literals(src) {
  const lits = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1, s = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') { s += src[j + 1]; j += 2; continue; }
        if (c === '`' && src[j] === '$' && src[j + 1] === '{') {
          let k = j + 2, depth = 1;
          while (k < n && depth) { if (src[k] === '{') depth++; else if (src[k] === '}') depth--; k++; }
          s += '${…}'; j = k; continue;
        }
        s += src[j++];
      }
      lits.push({ value: s, line: src.slice(0, i).split('\n').length });
      i = j + 1; continue;
    }
    i++;
  }
  return lits;
}

const entry = (s) => STRINGS[s] || STRINGS[s.trim()];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
const russian = FILES.flatMap((f) => literals(fs.readFileSync(path.join(ROOT, f), 'utf8'))
  .filter((l) => CYR.test(l.value)).map((l) => ({ ...l, f })));

// Ошибки периода, которые сервер отдаёт «Отчёту по сайту».
const RANGE_ERRORS = [
  'Дата «по» должна быть в формате ГГГГ-ММ-ДД.',
  'Дата «с» должна быть в формате ГГГГ-ММ-ДД.',
  'Дата «с» не может быть позже даты «по».',
];
// Надписи, которые этот шаг добавил в словарь: их узбекский — с ʻ и ʼ, без прямого апострофа.
const ADDED = [
  'Все заявки', 'Заявок за выбранный период нет.', 'Выгрузка…',
  'Ссылка «Вызвать такси» (Яндекс Go и т. п.)',
  'Фотографий нет — заголовок покажет то, что загружено ниже.', 'Левее', 'Правее', 'Добавить фотографии',
  'Две и больше — заголовок меняет их каждые 5 секунд; одна — стоит неподвижно. Порядок задаётся стрелками, первая показывается первой. Пока список пуст, работают два поля ниже (коллаж). Не забудьте сохранить кнопкой внизу вкладки.',
  'Переднее фото (если список пуст)', 'Второе фото (коллаж)',
  'Содержимое публичного сайта: врачи, отделения, услуги, контакты и часы приёма.',
  'Обращения с сайта: запись на приём, обратный звонок, вопрос.',
  'Токен, что бот выдаёт пациентам, push-уведомления и ежедневный отчёт в группу.',
  'Ссылки в бота',
  'Рекламная ссылка открывает бота и сразу выдаёт прайс или PDF — без «подтвердите номер».',
  'Сайт, заявки с него и Telegram-бот — всё, чем клиника говорит с людьми снаружи',
  'Ни один из коммерческих разделов вам не открыт. Обратитесь к администратору.',
  ...RANGE_ERRORS,
];

test('website-admin-9: у каждой русской надписи экранов сайта и хаба есть en и uz', () => {
  assert.ok(russian.length > 300, 'сканер нашёл надписи: ' + russian.length);
  const missing = [];
  for (const l of russian) {
    const e = entry(l.value);
    if (!(e && e.en && e.uz)) missing.push(`${l.f}:${l.line} ${JSON.stringify(l.value)}`);
    else if (CYR.test(e.en)) missing.push(`${l.f}:${l.line} en по-русски: ${JSON.stringify(l.value)}`);
  }
  assert.deepEqual(missing, []);
});

test('website-admin-9: в en и uz те же {поля}, что в ключе', () => {
  const bad = [];
  for (const l of russian) {
    const key = STRINGS[l.value] ? l.value : l.value.trim();
    const e = STRINGS[key];
    if (e && (slots(e.en) !== slots(key) || slots(e.uz) !== slots(key))) bad.push(key);
  }
  assert.deepEqual(bad, []);
});

test('website-admin-9: новые надписи — en без кириллицы, uz латиницей с ʻ и ʼ', () => {
  const bad = [];
  for (const k of ADDED) {
    const e = STRINGS[k];
    if (!e) { bad.push(`нет в словаре: ${k}`); continue; }
    if (e.ru !== k) bad.push(`ru не совпадает с ключом: ${k}`);
    if (!e.en || CYR.test(e.en)) bad.push(`en: ${k}`);
    if (!e.uz || CYR.test(e.uz) || /['\u2018\u2019`]/.test(e.uz)) bad.push(`uz: ${k} -> ${e.uz}`);
  }
  assert.deepEqual(bad, []);
});

test('website-admin-9: каждая новая надпись заведена в словаре один раз', () => {
  const dict = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
  const twice = ADDED.filter((k) => dict.split('\n').filter((ln) => ln.trimStart().startsWith(JSON.stringify(k) + ':')).length !== 1);
  assert.deepEqual(twice, []);
});

test('website-admin-9: ошибки периода «Отчёта по сайту» — ключи словаря, а не английский текст', () => {
  const db = openDb(':memory:');
  migrate(db);
  const report = getRpc('website_report');
  const admin = { id: 1, role: 'admin', extra_roles: [] };
  const message = (args) => { try { report(db, args, admin); } catch (e) { return e.message; } return null; };
  assert.deepEqual([
    message({ from: '2026-01-01', to: 'garbage' }),
    message({ from: 'not-a-date', to: '2026-01-01' }),
    message({ from: '2026-12-25', to: '2026-12-20' }),
  ], RANGE_ERRORS);
  for (const m of RANGE_ERRORS) assert.ok(STRINGS[m] && STRINGS[m].en && STRINGS[m].uz, m);
});
