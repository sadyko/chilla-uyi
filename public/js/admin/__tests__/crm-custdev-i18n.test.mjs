// EASYMED_REVIEW crm-marketing-medreps-8 — «CRM · Заявки» и «Cust Dev» на en и uz.
//
// tr() ищет надпись только в словаре и неизвестную пропускает как есть: из 152
// русских надписей crm.js у 111 не было en/uz, у custdev.js — 51 из 71, и
// интерфейс на английском и узбекском показывал «CRM · Заявки», «Новая заявка»,
// «Записать на дату», «Не обзвонён»… по-русски. Тосты в tr() не заворачивались
// вовсе, а склеенные строки («Номер 5 уже занят…») не совпали бы ни с одним
// ключом. Теперь: у каждой русской надписи этих экранов есть en и uz; тост и
// textContent проходят через tr()/fmt(); надпись с подстановкой — ключ с {поле}.
// Исходник читаем, а не импортируем: без DOM виды не загружаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..', '..');
const dict = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const FILES = ['public/js/admin/views/crm.js', 'public/js/admin/views/custdev.js'];
const CYR = /[А-Яа-яЁё]/;

// Код без комментариев (позиции сохраняются) и строковые литералы с их местом.
function scan(src) {
  const code = src.split('');
  const lits = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') code[i++] = ' '; continue; }
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      for (; i < end; i++) if (src[i] !== '\n') code[i] = ' ';
      continue;
    }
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
      lits.push({ start: i, end: j + 1, value: s, line: src.slice(0, i).split('\n').length });
      i = j + 1; continue;
    }
    i++;
  }
  return { code: code.join(''), lits };
}

// Конец выражения в скобках, начиная с открывающей (строки пропускаем).
function closeParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "'" || c === '"' || c === '`') { i++; while (i < code.length && code[i] !== c) { if (code[i] === '\\') i++; i++; } continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return code.length;
}
// Промежутки вызовов tr(…) и fmt(…): всё внутри них переводится.
function translatedSpans(code) {
  const spans = [];
  for (const m of code.matchAll(/(?<![\w.$])(?:tr|fmt)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    spans.push([open, closeParen(code, open)]);
  }
  return spans;
}
const inside = (spans, pos) => spans.some(([a, b]) => pos > a && pos < b);

const files = FILES.map((f) => {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  const { code, lits } = scan(src);
  return { f, src, code, lits: lits.filter((l) => CYR.test(l.value)), spans: translatedSpans(code) };
});

const entry = (s) => STRINGS[s] || STRINGS[s.trim()];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('crm-marketing-medreps-8: у каждой русской надписи CRM и Cust Dev есть en и uz', () => {
  const missing = [];
  for (const { f, lits } of files) {
    for (const l of lits) {
      const e = entry(l.value);
      if (!(e && e.en && e.uz)) missing.push(`${f}:${l.line} ${JSON.stringify(l.value)}`);
      else if (CYR.test(e.en)) missing.push(`${f}:${l.line} en по-русски: ${JSON.stringify(l.value)}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('crm-marketing-medreps-8: в en и uz те же {поля}, что в ключе', () => {
  const bad = [];
  for (const { lits } of files) {
    for (const l of lits) {
      const key = STRINGS[l.value] ? l.value : l.value.trim();
      const e = STRINGS[key];
      if (!e) continue;
      if (slots(e.en) !== slots(key) || slots(e.uz) !== slots(key)) bad.push(key);
    }
  }
  assert.deepEqual(bad, []);
});

test('crm-marketing-medreps-8: тосты и textContent — через tr()/fmt(), без голого русского текста', () => {
  const bad = [];
  for (const { f, code, lits, spans } of files) {
    const sites = [];
    for (const m of code.matchAll(/(?<![\w.$])toast\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      sites.push([open, closeParen(code, open)]);
    }
    for (const m of code.matchAll(/\.textContent\s*=(?!=)/g)) {
      const end = code.indexOf(';', m.index);
      sites.push([m.index, end < 0 ? code.length : end]);
    }
    for (const [a, b] of sites) {
      for (const l of lits) {
        if (l.start > a && l.start < b && !inside(spans, l.start)) bad.push(`${f}:${l.line} ${JSON.stringify(l.value)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('crm-marketing-medreps-8: русская надпись не склеивается с данными через «+» (ключ с {поле})', () => {
  // 'Номер ' + n + ' уже занят' не совпадёт ни с одним ключом словаря и останется
  // русской; переводится шаблон «Номер {n} уже занят…».
  const bad = [];
  for (const { f, code, lits, spans } of files) {
    for (const l of lits) {
      if (inside(spans, l.start)) continue;
      const before = code.slice(0, l.start).trimEnd().slice(-1);
      const after = code.slice(l.end).trimStart()[0];
      if (before === '+' || after === '+') bad.push(`${f}:${l.line} ${JSON.stringify(l.value)}`);
    }
  }
  assert.deepEqual(bad, []);
});

// Ключи, добавленные этим шагом: формат uz и единственность определения.
const NEW = [
  // crm.js
  'Звонок', 'Сайт', 'Пришёл сам', 'Рекомендация', 'Другое', 'Всё время', 'Эта неделя', 'Свой период',
  'Не удалось загрузить заявки: {e}', 'Поиск по имени или телефону…', 'CRM · Заявки',
  'Обращения в клинику: фиксируйте каждый запрос и превращайте его в пациента.', 'Канбан', 'Отчёт',
  'Новая заявка', 'с', 'начало позже конца', 'Показать ещё {n}', 'Услуга:', 'Записан на:', 'карта',
  'Статус: {s}', 'Сменить статус', 'Забронировать номер очереди', 'Бронь №', 'Сначала зарегистрируйте пациента.',
  '— выберите врача —', '— выберите консультацию —', 'Выберите врача и день, чтобы увидеть занятые номера.',
  'Занятые номера: {list}', 'Свободны все номера.', 'Не удалось получить занятые номера: {e}',
  'Выберите врача.', 'Выберите консультацию.', 'Выберите день.', 'Укажите номер.',
  'Номер {n} уже занят — выберите другой.', 'Бронь не создана: {e}',
  'Забронирован №{n} на {day}. Счёт {inv} — оплата при визите.', 'Пациент:', 'Номер', 'Бронь номера очереди',
  'Номер закрепляется за пациентом; счёт оплачивается при визите.',
  'Заявок пока нет — зафиксируйте первое обращение.', 'Пациент заявки не найден — привязка потеряна.',
  'Пациент уже в базе: {name} — заявка привязана.', 'Из заявки CRM: {note}',
  'Пациент создан, но заявка не обновилась: {e}', 'После регистрации оформим услугу:', 'Зарегистрировать',
  'Пациент зарегистрирован: {name}', 'Пациент не создан: {e}', 'Регистрация пациента', 'Из заявки: {src} · {at}',
  'Карта заводится сразу — дальше выберем врача и дату', '+998 … или без кода',
  'Фамилия Имя — или найдите пациента клиники…', 'пациент клиники', 'Отвязать — ввести имя вручную',
  'Пациенты клиники', 'Не он? Просто продолжайте вводить имя — заявка создастся как новый лид.',
  'Не он? Просто продолжайте вводить номер — заявка создастся как новый лид.',
  'Не он? Заполните остальные поля — заявка создастся как новый лид.',
  'Поиск услуги — начните вводить название…', 'Что нужно пациенту, когда перезвонить…', 'Укажите имя.',
  'Укажите телефон.', 'Услуги заявки не сохранились: {e}',
  'Назначить дату каждой услуге — регистратура подхватит их в эти дни', 'Записать на дату',
  'Добавьте хотя бы одну услугу.', 'Укажите ФИО пациента.', 'Укажите телефон пациента.', 'врач не требуется',
  'Забронировать этот номер очереди у врача (не обязательно)', 'Занятые №: {list}', 'Все номера свободны.',
  'Занятые №: не удалось получить ({e})', 'Дата проставлена всем услугам.', 'Применить ко всем',
  'Сохранить и записать', 'Без даты: {list}', 'Не выбран врач: {list}', 'Бронь №{n} не создана: {e}',
  '№{n} на {day}', 'Записано услуг: {n}. Бронь: {list} — счёт выставлен, оплата при визите.',
  'Записано услуг: {n} — регистратура увидит каждую в свой день.', 'Даты приёма',
  'Назначьте дату каждой услуге и врача там, где он нужен. Регистратура увидит услугу в смете именно в этот день. У консультаций можно заранее забронировать № очереди — счёт выставится сразу, оплата при визите.',
  'Одна дата для всех', 'Создать заявку', 'Заявка обновлена.', 'Заявка зафиксирована.', 'Создана {at}',
  'Найдите пациента клиники или зафиксируйте нового', 'Интересующие услуги', 'Карта пациента →', 'Заявок',
  'Пришло', 'Потеряно', 'Отчёт по заявкам', 'Нет заявок для выгрузки.', 'Дата записи', 'Пациент (MRN)',
  'Не удалось сформировать Excel: {e}',
  // custdev.js
  'Не обзвонён', 'Не дозвонились', 'Доволен', 'Частично доволен', 'Недоволен', 'Вчера', 'Реги', 'Касс',
  'Регистратура', 'Не доволен', 'Не применимо', 'Не оценено', 'Cust Dev · Обзвон пациентов',
  'Пришли и оплатили: спросите про регистратуру, кассу и врача. Карточка появляется на следующий день после оплаты.',
  '× Закрыть',
  'За выбранный период обзванивать некого. Карточка появляется на следующий день после оплаты.', 'и др.',
  'звонил: {name}', 'Оцените все три пункта — или отметьте «Не применимо».', 'Колонка выберется сама по ответам.',
  'Хотя бы одну службу нужно оценить по существу.', 'Загрузка услуг…', 'Не удалось загрузить услуги: {e}',
  'Позиции чека не найдены.', 'без врача', 'Что сказал пациент', 'Отмечено: не дозвонились',
  'Вернуть карточку в «Не обзвонён»', 'Возвращено в «Не обзвонён»', 'Сбросить', 'Визит {day} · {phone} · {sum} сум',
  'телефон не указан', 'Что оплачено', '{pct}% ({yes} из {n})', 'Отчёт по обзвону', 'Всего к обзвону', 'Обзвонено',
  'Довольны регистратурой', 'Довольны кассой', 'Довольны врачом', 'Нечего выгружать.', 'Дата оплаты', 'МРН',
  'Регистратура (оценка)', 'Касса (оценка)', 'Врач (оценка)', 'Кто звонил', 'Не удалось сформировать файл: {e}',
];

test('crm-marketing-medreps-8: новые ключи — ru = ключ, uz латиницей с ʻ и ʼ, по одному определению', () => {
  for (const s of NEW) {
    const e = STRINGS[s];
    assert.ok(e, 'нет строки: ' + s);
    assert.equal(e.ru, s, 'ru = ключ: ' + s);
    assert.ok(!/['`’‘]/.test(e.uz), 'прямой апостроф в uz: ' + e.uz);
    assert.ok(!CYR.test(e.uz), 'кириллица в uz: ' + e.uz);
    assert.ok(!CYR.test(e.en), 'кириллица в en: ' + e.en);
    assert.equal(slots(e.en), slots(s), 'en {поля}: ' + s);
    assert.equal(slots(e.uz), slots(s), 'uz {поля}: ' + s);
    const n = dict.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});
