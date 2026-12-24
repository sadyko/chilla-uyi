// Вкладки «Финансов»: у «Зарплаты» свой значок, не тот же, что у «Операций», и он есть в
// наборе значков оболочки (icons.js): неизвестное имя рисуется пустым кружком.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconHtml } from '../icons.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(HERE, '..', 'views', 'finance.js'), 'utf8');
const TABS = Object.fromEntries([...src.matchAll(/\{ id: '(\w+)', label: '[^']+', icon: '(\w+)'/g)].map((m) => [m[1], m[2]]));
const FALLBACK = iconHtml('НетТакогоЗначка');

test('у «Зарплаты» значок не «Операций»', () => {
  assert.ok(TABS.ops && TABS.payroll, JSON.stringify(TABS));
  assert.notEqual(TABS.payroll, TABS.ops);
});

test('значок каждой вкладки «Финансов» есть в наборе оболочки', () => {
  assert.deepEqual(Object.keys(TABS), ['ops', 'balances', 'categories', 'shifts', 'payroll', 'reports', 'fx']);
  for (const [id, name] of Object.entries(TABS)) assert.notEqual(iconHtml(name), FALLBACK, id + ': ' + name);
});
