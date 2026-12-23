// REPORT_COVERAGE_FILTER_V1 — что фильтр «Тип покрытия» отправляет на сервер.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COVERAGE_OPTIONS, coverageArg } from '../views/report-coverage.js';

const ALL = COVERAGE_OPTIONS.map((o) => o.id);

test('четыре вида покрытия — те же ключи, что понимает сервер', () => {
  assert.deepEqual(ALL, ['self', 'government', 'insurance', 'corporate']);
  for (const o of COVERAGE_OPTIONS) assert.ok(o.label && typeof o.label === 'string');
});

test('выбраны все — фильтра нет, отправляем пустой список', () => {
  assert.deepEqual(coverageArg(new Set(ALL)), { ok: true, payer_kinds: [] });
});

test('настоящее подмножество уходит как есть, в порядке опций', () => {
  assert.deepEqual(coverageArg(new Set(['corporate', 'self'])), { ok: true, payer_kinds: ['self', 'corporate'] });
});

test('не выбрано ничего — это ошибка ввода, а не «всё»', () => {
  const r = coverageArg(new Set());
  assert.equal(r.ok, false);
  assert.match(r.error, /покрыти/i);
});
