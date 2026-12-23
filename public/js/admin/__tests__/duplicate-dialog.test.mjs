// PATIENT_DUP_NAMES_V1 — окно «Возможный дубликат пациента».
// Все окна почти во весь экран (MODAL_FULLSCREEN_V1), а тело окна — grid: его
// строки растягиваются на всю высоту, и жёлтая подсказка в две строки вырастала
// в пустой жёлтый прямоугольник на полэкрана. Строки здесь — по содержимому.
// Проверка по исходнику: registration.js импортирует ui.js, а тот трогает document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const src = readFileSync(path.join(root, 'public', 'js', 'admin', 'views', 'registration.js'), 'utf8');

test('тело окна дублей не растягивает подсказку на всю высоту', () => {
  const start = src.indexOf('export function openDuplicatePatientDialog');
  assert.ok(start > 0);
  const fn = src.slice(start, start + 6000);
  assert.match(fn, /h\('div', \{ class: 'modal-body', style: \{ alignContent: 'start' \} \}/);
});
