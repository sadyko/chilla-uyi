// EASYMED_REVIEW lab-diagnostics-2 — этикетка пробирки печатается отдельным окном
// того же происхождения (about:blank + document.write, с window.opener). Имя
// пациента стоит и в тексте, и в атрибуте title="…": кавычка в имени не должна
// закрывать атрибут и дописывать свои (onfocus=… выполнился бы с сессией
// лаборатории).
import test from 'node:test';
import assert from 'node:assert/strict';
import { printBarcodeLabel } from '../views/lab-barcode.js';

function printed(opts) {
  let html = '';
  const win = { document: { write: (s) => { html += s; }, close() {} } };
  const saved = globalThis.window;
  globalThis.window = { open: () => win };
  try { printBarcodeLabel(opts); } finally { globalThis.window = saved; }
  return html;
}

test('кавычки в имени пациента не выходят из атрибута title', () => {
  const evil = 'Fake" tabindex="0" autofocus onfocus="opener.alert(document.domain)" x="';
  const html = printed({ code: 'LAB-000123', patientName: evil, mrn: 'P-1', dateStr: '2026-12-24 10:00' });

  const tag = html.match(/<div class="name"[^>]*>/);
  assert.ok(tag, 'строка имени на этикетке');
  // Внутри тега — только class и title, никаких дописанных атрибутов. Атрибуты
  // разбираем как браузер: значение — до следующей настоящей кавычки.
  const attrs = [...tag[0].matchAll(/\s([a-z-]+)(?:="[^"]*")?(?=[\s>])/gi)].map((m) => m[1]);
  assert.deepEqual(attrs, ['class', 'title']);
  assert.doesNotMatch(html, /onfocus="/);
  assert.match(tag[0], /title="Fake&quot; tabindex=&quot;0&quot;/);
});

test('одинарная кавычка тоже экранируется', () => {
  const html = printed({ code: 'LAB-000124', patientName: "O'Brien", mrn: "M'1" });
  assert.match(html, /title="O&#39;Brien"/);
  assert.match(html, />O&#39;Brien</);
  assert.match(html, /ID: M&#39;1/);
});

test('обычное имя печатается как есть', () => {
  const html = printed({ code: 'LAB-000125', patientName: 'Тестова Анна', mrn: 'P-7', dateStr: '2026-12-24 10:00' });
  assert.match(html, /<div class="name" title="Тестова Анна">Тестова Анна<\/div>/);
  assert.match(html, /№ LAB-000125/);
});
