// RECEIPT_PER_SERVICE_V1 / PRINT_OPTS_PASSTHROUGH_V1 — чек печатает ПАЦИЕНТА,
// а не образец из настроек.
//
// У оформленных бланков есть запасной путь: нет данных — рисуем демо-образец,
// чтобы в настройках было что показать в предпросмотре. Из-за потерянного по
// дороге `dataList` этот путь срабатывал на РЕАЛЬНОЙ печати, и касса выдавала
// всем пациентам один и тот же чек «ПРИМЕРОВ П. П. · 459 000 сум».
//
// Проверяется поэтому не «функция вернула HTML», а именно это: в чеке стоит имя
// того, кто платил, и ни следа образца.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSheetHtml } from '../../shared/doc-render.js';

const SETTINGS = { clinicName: 'Novo Medics', variant: {}, fontPair: 'system' };

const receipt = (patientName, docNo, items) => ({
  date: '04.09.2026 10:00',
  patientName, mrn: 'P-26-00042', dob: '01.01.1990', sex: 'Мужской',
  cashier: 'Кассир К.', method: 'Наличные', payMethod: 'Наличные',
  docNo, items, subtotal: 100000, discount: 0, total: 100000, paid: 100000,
});

test('чек печатает имя пациента, а не образец из настроек', () => {
  const html = buildSheetHtml({
    type: 'fiscal', s: SETTINGS, idLine: 'INV-1',
    dataList: [receipt('Абдуллаев Шерзод', 'INV-1-1', [{ name: 'УЗИ почек', qty: 1, price: 100000 }])],
  });
  assert.match(html, /Абдуллаев Шерзод/);
  assert.doesNotMatch(html, /ПРИМЕРОВ|Примеров/, 'демо-образец на реальном чеке недопустим');
  assert.doesNotMatch(html, /0094217/, 'номер чека из образца тоже не должен просочиться');
  assert.match(html, /УЗИ почек/);
});

test('на каждую услугу свой чек, все в одном окне печати', () => {
  const html = buildSheetHtml({
    type: 'fiscal', s: SETTINGS, idLine: 'INV-2',
    dataList: [
      receipt('Каримова Демия', 'INV-2-1', [{ name: 'Консультация', qty: 1, price: 60000 }]),
      receipt('Каримова Демия', 'INV-2-2', [{ name: 'ОАК', qty: 1, price: 55000 }]),
    ],
  });
  assert.match(html, /Консультация/);
  assert.match(html, /ОАК/);
  // Термопринтер режет по границе страницы — между чеками обязан быть разрыв.
  assert.match(html, /page-break-after:\s*always/);
});

test('разные пациенты получают РАЗНЫЕ чеки', () => {
  const one = buildSheetHtml({ type: 'fiscal', s: SETTINGS, idLine: 'A',
    dataList: [receipt('Пациент Первый', 'A-1', [{ name: 'Услуга', qty: 1, price: 1000 }])] });
  const two = buildSheetHtml({ type: 'fiscal', s: SETTINGS, idLine: 'B',
    dataList: [receipt('Пациент Второй', 'B-1', [{ name: 'Услуга', qty: 1, price: 1000 }])] });
  assert.match(one, /Пациент Первый/);
  assert.match(two, /Пациент Второй/);
  assert.doesNotMatch(two, /Пациент Первый/, 'чек не должен помнить прошлого пациента');
});

test('образец остаётся ТОЛЬКО для предпросмотра настроек', () => {
  // Без данных вообще — это путь «Настройки → Документы», там демо и нужно.
  const preview = buildSheetHtml({ type: 'fiscal', s: SETTINGS });
  assert.match(preview, /Примеров/, 'в предпросмотре образец уместен и должен остаться');
});
