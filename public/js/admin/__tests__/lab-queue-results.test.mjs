// EASYMED_REVIEW lab-diagnostics-5 — очередь «Лаборатории» читает строки
// lab_results, и из ЭТИХ строк строятся бланк («Бланк», «Отчёт») и окно
// «Проверить и выдать». Без numeric_value/ref_low/ref_high критически НИЗКИЙ
// гемоглобин печатался как H (выше нормы), метка на полоске не рисовалась, а
// норма, сохранённая в самом результате, печаталась «—».
//
// Проверка по исходнику: laboratory.js импортирует ui.js, а тот трогает document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { labFlagFor, labPosFor, labRefText } from '../views/lab-doc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const src = readFileSync(path.join(root, 'public', 'js', 'admin', 'views', 'laboratory.js'), 'utf8');

// Колонки, что очередь берёт из lab_results (запрос с .in('visit_service_id', …)).
function queueColumns() {
  const m = src.match(/from\('lab_results'\)\s*(?:\/\/[^\n]*\n\s*)*\.select\('([^']+)'\)\s*\.in\('visit_service_id'/);
  assert.ok(m, 'запрос результатов очереди найден');
  return m[1].split(',').map((c) => c.trim());
}

test('очередь читает число и границы нормы — по ним бланк ставит флаг и метку', () => {
  const cols = queueColumns();
  for (const c of ['numeric_value', 'ref_low', 'ref_high', 'reference_range']) {
    assert.ok(cols.includes(c), `нет колонки ${c}`);
  }
});

test('критически низкий результат из строки очереди печатается как L, с меткой и нормой', () => {
  const cols = queueColumns();
  // Строка в базе: гемоглобин 52 г/л при норме 120–160, отмечен «Критич.».
  const stored = {
    id: 1, visit_service_id: 7, parameter: 'Гемоглобин', value: '52', numeric_value: 52, unit: 'г/л',
    reference_range: '120–160', ref_low: 120, ref_high: 160, flag: 'critical', notes: '', entered_at: '2026-12-24T08:00:00Z',
    source: 'manual',
  };
  const loaded = Object.fromEntries(cols.filter((c) => c in stored).map((c) => [c, stored[c]]));

  assert.equal(labFlagFor(loaded), 'L', 'ниже нормы — L, а не H');
  assert.notEqual(labPosFor(loaded), null, 'метка на полоске нормы рисуется');
  // Норма, введённая в сам результат (у показателя своей нет), — на бланке и в окне проверки.
  assert.equal(labRefText(null, '', loaded.reference_range, []), '120–160');
});
