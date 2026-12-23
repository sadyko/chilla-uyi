// SVC_DEPARTMENT_COL_V1 — фильтр услуг по отделению.

import { test } from 'node:test';
import assert from 'node:assert';
import { departmentMatches } from '../../shared/service-department.js';

const S = (department_id) => ({ id: 1, department_id });

test('пустой фильтр пропускает всё', () => {
  for (const s of [S(3), S(null), S(undefined)]) {
    assert.strictEqual(departmentMatches(s, ''), true);
  }
});

test('фильтр по отделению оставляет только его услуги', () => {
  assert.strictEqual(departmentMatches(S(3), '3'), true);
  assert.strictEqual(departmentMatches(S(4), '3'), false);
});

// id из <select> приходит строкой, а из базы — числом. Строгое сравнение без
// приведения молча не находило бы вообще ничего.
test('числовой id из базы сходится со строковым из списка', () => {
  assert.strictEqual(departmentMatches({ department_id: 3 }, '3'), true);
  assert.strictEqual(departmentMatches({ department_id: '3' }, '3'), true);
});

// Ради этого случая правило и вынесено: разносят по отделениям именно те
// услуги, у которых его нет.
test('«Без отделения» находит незаполненные и только их', () => {
  assert.strictEqual(departmentMatches(S(null), 'none'), true);
  assert.strictEqual(departmentMatches(S(undefined), 'none'), true);
  assert.strictEqual(departmentMatches(S(3), 'none'), false);
});

test('услуга без отделения не попадает в выборку по конкретному отделению', () => {
  assert.strictEqual(departmentMatches(S(null), '3'), false);
});

test('мусор вместо услуги не роняет фильтр', () => {
  for (const bad of [null, undefined, {}]) {
    assert.strictEqual(departmentMatches(bad, ''), true, JSON.stringify(bad));
    assert.strictEqual(departmentMatches(bad, 'none'), true, 'нет отделения — значит без отделения');
    assert.strictEqual(departmentMatches(bad, '3'), false, JSON.stringify(bad));
  }
});
