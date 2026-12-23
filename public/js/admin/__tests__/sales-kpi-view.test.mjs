// SALES_KPI_V1 — «KPI менеджеров» (sales-kpi-report.js).
//
// The view imports ui.js/i18n.js, which touch `document` at import time — no
// view in this app can be imported under plain Node (confirmed against the
// closest sibling, website-report.js, before writing this: `node -e
// "import('./public/js/admin/views/website-report.js')"` fails the same way,
// "document is not defined"). Every existing view test in this directory is
// therefore a SOURCE-LEVEL pin (see wizard-templates.test.mjs,
// reports-hub-callcenter.test.mjs) rather than a behavioural unit test — this
// one follows the same shape, pinning the pieces the brief called out:
// generic column/row rendering (not hardcoded to today's 11 columns), the
// RPC name, the totals-row builder used for the Excel export, and the
// «(без автора)» muted styling.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'sales-kpi-report.js'), 'utf8');

test('вызывает правильный RPC', () => {
  assert.match(src, /rpc\('sales_kpi_report',\s*\{\s*from:\s*state\.from/);
});

test('таблица рендерится generically — по d.columns / d.rows, без хардкода конкретных колонок', () => {
  assert.match(src, /d\.columns\.map\(\(c, i\) => h\('th'/, 'заголовки — из columns как есть');
  assert.match(src, /d\.rows\.map\(\(r\) => \{/, 'строки — из rows как есть');
  // Ячейка форматируется по typeof, а не по номеру колонки — так будущая
  // колонка с сервера подхватится сама.
  assert.match(src, /isNum\s*=\s*typeof v === 'number'/);
  assert.match(src, /v\.toLocaleString\('ru-RU'\)/, 'разделитель разрядов пробелом (ru-RU locale)');
});

test('строка «(без автора)» визуально приглушена', () => {
  assert.match(src, /NO_AUTHOR_NAME\s*=\s*'\(без автора\)'/);
  assert.match(src, /r\[0\]\s*===\s*NO_AUTHOR_NAME/);
  assert.match(src, /opacity:\s*'0\.6'/);
});

test('KPI-плитки берут totals.money / totals.money_new / totals.kpi_amount', () => {
  assert.match(src, /kpiTile\('Получено денег',\s*num\(d\.totals\.money\)\)/);
  assert.match(src, /kpiTile\('в т\.ч\. новые пациенты',\s*num\(d\.totals\.money_new\)\)/);
  assert.match(src, /kpiTile\('KPI к выплате',\s*num\(d\.totals\.kpi_amount\)\)/);
});

test('выгрузка в Excel: lazy import того же vendor xlsx, что и у reports-hub.js', () => {
  assert.match(src, /await import\('\.\.\/\.\.\/vendor\/xlsx-0\.20\.3\.mjs'\)/);
  assert.match(src, /aoa_to_sheet\(aoa\)/);
  assert.match(src, /XLSX\.writeFile\(wb, `KPI менеджеров \$\{d\.from\}—\$\{d\.to\}\.xlsx`\)/);
});

test('пресеты периода: сегодня / 7 дней / этот месяц / прошлый месяц', () => {
  for (const label of ['Сегодня', '7 дней', 'Этот месяц', 'Прошлый месяц']) {
    assert.ok(src.includes(`'${label}'`), `пресет «${label}» должен быть объявлен`);
  }
});

// buildTotalsAoaRow — единственная чистая функция в файле (не трогает DOM),
// экспортирована именно ради юнит-теста. Она не импортируется здесь напрямую:
// sales-kpi-report.js импортирует ui.js/i18n.js на верхнем уровне, а те трогают
// `document` в момент импорта (см. комментарий в шапке файла) — импорт упал бы
// раньше, чем управление дошло бы до самой функции. Поэтому — закрепление её
// контракта по исходнику: подпись по ЛЕЙБЛУ колонки, а не по индексу (сервер
// может переставить колонки местами), и что она вообще экспортирована.
test('buildTotalsAoaRow объявлена как чистая функция и матчит колонки по подписи, не по индексу', () => {
  assert.match(src, /export function buildTotalsAoaRow\(data\)/);
  assert.match(src, /cols\.map\(\(label, i\) => \{/, 'проходит по d.columns, а не по фиксированному списку индексов');
  assert.match(src, /const key = TOTALS_BY_LABEL\[label\];/, 'колонка находится по своей подписи');
  assert.match(src, /'Получено денег \(их пациенты\)':\s*'money'/);
  assert.match(src, /'в т\.ч\. новые пациенты периода':\s*'money_new'/);
  assert.match(src, /'KPI к выплате':\s*'kpi_amount'/);
  assert.match(src, /buildTotalsAoaRow\(d\)/, 'и реально используется при сборке aoa для выгрузки');
});
