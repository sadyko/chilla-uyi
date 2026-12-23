// PRINT_CUT_PER_SHEET_V1 — термопринтер режет после каждого талона.
//
// Три оформленных бланка склеивались строками, то есть в печать уходили ТРИ
// полных документа с тремя <body>. Браузер оставляет только первый, остальные
// выбрасывает вместе с разрывом страницы на них — выходила одна сплошная лента
// и один рез в самом конце. Проверяется поэтому не «HTML собрался», а строение
// документа: один <body>, N страниц, разрыв между ними.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSheetHtml } from '../../shared/doc-render.js';

const S = { clinicName: 'Novo Medics', variant: {}, fontPair: 'system' };
const sheet = (name, no) => ({
  date: '04.09.2026 10:00', patientName: 'Пациент П.', mrn: 'P-1',
  cashier: 'Кассир К.', method: 'Наличные', payMethod: 'Наличные', docNo: no,
  items: [{ name, qty: 1, price: 1000 }], subtotal: 1000, discount: 0, total: 1000, paid: 1000,
});
const build = (n) => buildSheetHtml({
  type: 'fiscal', s: S, idLine: 'INV',
  dataList: Array.from({ length: n }, (_, i) => sheet('Услуга ' + (i + 1), 'INV-' + (i + 1))),
});
const count = (html, re) => (html.match(re) || []).length;

test('на печать уходит ОДИН документ, а не склейка из нескольких', () => {
  const html = build(3);
  assert.equal(count(html, /<!DOCTYPE/gi), 1, 'второй <!DOCTYPE браузер выбросит вместе с разрывом');
  assert.equal(count(html, /<body/gi), 1);
  assert.equal(count(html, /<\/html>/gi), 1);
});

test('три талона — три страницы, значит три отреза', () => {
  const html = build(3);
  assert.equal(count(html, /class="sheet-page"/g), 3);
  // Разрыв стоит на каждой странице, кроме последней: ей он выгнал бы из
  // принтера пустой бланк, а рез в конце печати происходит и так.
  assert.match(html, /\.sheet-page\{ break-after:page; page-break-after:always; \}/);
  assert.match(html, /\.sheet-page:last-child\{ break-after:auto; page-break-after:auto; \}/);
});

test('один талон — одна страница и никаких лишних бланков', () => {
  const html = build(1);
  assert.equal(count(html, /class="sheet-page"/g), 1);
  assert.equal(count(html, /<body/gi), 1);
});

test('содержимое всех бланков на месте', () => {
  const html = build(3);
  for (const n of ['Услуга 1', 'Услуга 2', 'Услуга 3']) assert.match(html, new RegExp(n));
});

test('ширина ленты и оформление бланка действуют на КАЖДУЮ страницу', () => {
  const html = build(2);
  assert.match(html, /@page\{ size:58mm auto/, 'формат ленты остаётся');
  assert.match(html, /body,\.sheet-page\{/, 'иначе второй чек потерял бы поля и кегль');
});
