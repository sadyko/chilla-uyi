// FUND_CASES_V1 — роль «Менеджер по фондам» существует и может завести пациента:
// «Новый случай» открывает ту же форму регистрации, что регистратура, и без
// права на вставку в patients отказал бы ровно той роли, для которой он сделан.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VALID_ROLES } from '../roles.js';
import { REGISTRY } from '../../db/schema-registry.js';

test('fund_manager — допустимая роль', () => {
  assert.ok(VALID_ROLES.includes('fund_manager'));
});

test('fund_manager читает общие справочники и заводит пациентов', () => {
  assert.ok(REGISTRY.patients.read.roles.includes('fund_manager'), 'чтение пациентов (поиск, проверка дубликата)');
  assert.ok(REGISTRY.patients.write.insert.roles.includes('fund_manager'), 'вставка в patients');
  assert.ok(!REGISTRY.patients.write.update.roles.includes('fund_manager'), 'правка чужих карт — не его работа');
});

test('роль есть во всех списках редактора сотрудников', () => {
  for (const f of ['public/js/admin/views/settings-hub.js', 'public/js/admin/views/employees.js', 'public/js/admin/views/section-import-export.js']) {
    assert.match(fs.readFileSync(f, 'utf8'), /fund_manager/, f);
  }
});
