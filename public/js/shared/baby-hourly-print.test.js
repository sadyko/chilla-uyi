// BABY_HOURLY_V1 — печать почасового листа наблюдения: одни сутки листа на страницу.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHourlyPrintHtml } from './baby-hourly-print.js';
import { ROWS } from './baby-hourly.js';

const CTX = { patient_name: 'Алиев Малыш', birth_date: '2026-11-01', mother_name: 'Алиева Мадина Рустамовна', ward: '201', bed: '1' };
const CELLS = [
  { obs_date: '2026-11-06', hour: 8,  data: { weight_g: 3250, breast: true, temp_c: 36.6, urine: true, diaper: true }, recorded_by_name: 'Каримова Нигора' },
  { obs_date: '2026-11-06', hour: 9,  data: { formula_ml: 30, stool: true }, recorded_by_name: 'Каримова Нигора' },
  { obs_date: '2026-11-06', hour: 10, data: { temp_c: 37.9, bilirubin: 210, bath: true, photolamp: true }, recorded_by_name: 'Каримова Нигора' },
  { obs_date: '2026-11-07', hour: 1,  data: { breast: true, temp_c: 37 }, recorded_by_name: 'Саидова Демия' },   // ночь — на листе шестого
  { obs_date: '2026-11-07', hour: 9,  data: { formula_ml: 45 }, recorded_by_name: 'Каримова Нигора' },              // уже лист седьмого
  { obs_date: '2026-11-06', hour: 7,  data: { weight_g: 3100 }, recorded_by_name: 'Саидова Демия' },              // ещё лист пятого
];
const build = (over = {}) => buildHourlyPrintHtml({ sheetDay: '2026-11-06', cells: CELLS, context: CTX, clinicName: 'Chilla Uyi', ...over });

const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const text = (html) => decode(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
// Клетки строки таблицы по её ключу: 24 значения в порядке столбцов.
function rowCells(html, key) {
  const m = new RegExp(`<tr data-row="${key}">([\\s\\S]*?)</tr>`).exec(html);
  assert.ok(m, 'нет строки ' + key);
  return [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => decode(x[1]).trim());
}
const COL = (hour) => (hour + 24 - 8) % 24;   // номер столбца для часа

test('шапка листа: ребёнок, мать, палата и сутки листа', () => {
  const t = text(build());
  assert.ok(t.includes('Почасовое наблюдение ребёнка'));
  assert.ok(t.includes('Алиев Малыш'));
  assert.ok(t.includes('01.11.2026'), 'дата рождения');
  assert.ok(t.includes('Алиева Мадина Рустамовна'));
  assert.ok(t.includes('201 · 1'), 'палата и койка');
  assert.ok(t.includes('06.11.2026 — 07.11.2026'), 'сутки листа: с утра шестого до утра седьмого');
  assert.ok(t.includes('Chilla Uyi'));
});

test('столбцы — часы в порядке бумажного листа: 8 … 24, 1 … 7', () => {
  const html = build();
  const m = /<tr data-row="hours">([\s\S]*?)<\/tr>/.exec(html);
  const hours = [...m[1].matchAll(/<th class="hh">(\d+)<\/th>/g)].map((x) => x[1]);
  assert.deepEqual(hours, ['8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '1', '2', '3', '4', '5', '6', '7']);
  // Над часами — их календарные даты: 16 часов шестого и 8 часов седьмого.
  assert.match(html, /<th class="dd" colspan="16">06\.11\.2026<\/th>\s*<th class="dd" colspan="8">07\.11\.2026<\/th>/);
});

test('строки — как на бумаге, значения стоят в своих часах', () => {
  const html = build();
  const order = [...html.matchAll(/<tr data-row="(\w+)">/g)].map((x) => x[1]);
  assert.deepEqual(order, ['hours', ...ROWS.map((r) => r.key), 'nurse']);
  for (const r of ROWS) assert.equal(rowCells(html, r.key).length, 24, r.key);

  const temp = rowCells(html, 'temp_c');
  assert.equal(temp[COL(8)], '36.6');
  assert.equal(temp[COL(10)], '37.9');
  assert.equal(temp[COL(1)], '37.0', 'час ночи седьмого — на этом же листе');
  assert.equal(temp.filter(Boolean).length, 3);

  assert.equal(rowCells(html, 'weight_g')[COL(8)], '3250');
  assert.equal(rowCells(html, 'weight_g')[COL(7)], '', '07:00 шестого — это лист пятого');
  assert.equal(rowCells(html, 'formula_ml')[COL(9)], '30', '09:00 седьмого сюда не попадает');
  assert.equal(rowCells(html, 'bilirubin')[COL(10)], '210');
  for (const [key, hour] of [['breast', 8], ['breast', 1], ['urine', 8], ['stool', 9], ['bath', 10], ['diaper', 8], ['photolamp', 10]]) {
    assert.equal(rowCells(html, key)[COL(hour)], '✓', key + ' в ' + hour);
  }
  assert.equal(rowCells(html, 'urine').filter(Boolean).length, 1);
});

test('строка «Медсестра» — инициалы того, кто записал час', () => {
  const nurse = rowCells(build(), 'nurse');
  assert.equal(nurse[COL(8)], 'К.Н.');
  assert.equal(nurse[COL(1)], 'С.Д.');
  assert.equal(nurse[COL(12)], '');
});

test('пустой лист печатается пустой таблицей — его дописывают от руки', () => {
  const html = build({ cells: [] });
  for (const r of ROWS) assert.deepEqual(rowCells(html, r.key), Array(24).fill(''));
  assert.deepEqual(rowCells(html, 'nurse'), Array(24).fill(''));
});

test('лист альбомный и сам зовёт печать', () => {
  const html = build();
  assert.match(html, /@page\s*\{\s*size:\s*A4 landscape/);
  assert.match(html, /window\.print\(\)/);
  assert.match(html, /^<!doctype html>/);
});

test('логотип клиники вместо названия, когда он есть', () => {
  const withLogo = build({ logoUrl: 'data:image/png;base64,AAAA' });
  assert.match(withLogo, /<img class="logo" src="data:image\/png;base64,AAAA"/);
  assert.doesNotMatch(withLogo, /<div class="clinic">/);
  assert.match(build(), /<div class="clinic">Chilla Uyi<\/div>/);
});

test('имена из базы не ломают разметку', () => {
  const html = build({ context: { ...CTX, patient_name: '<b>Малыш</b> & "Ко"', mother_name: null, bed: null } });
  assert.ok(!html.includes('<b>Малыш</b>'));
  assert.ok(text(html).includes('<b>Малыш</b> & "Ко"'));
  assert.ok(text(html).includes('201'), 'без койки печатается одна палата');
});

test('подписи идут через перевод', () => {
  const html = build({ tr: (s) => '«' + s + '»' });
  const t = text(html);
  for (const s of ['Почасовое наблюдение ребёнка', 'Ф.И.О. ребёнка', 'Дата рождения', 'Ф.И.О. матери', 'Палата', 'Дата', 'Время', 'Медсестра', ...ROWS.map((r) => r.label)]) {
    assert.ok(t.includes('«' + s + '»'), 'нет подписи: ' + s);
  }
});
