// FIN_ROLE_V1 — роль «Финансист» есть во всех списках ролей браузера: в
// «Сотрудники» (кого можно назначить), в «Настройки → Роли» (чью строку можно
// править) и в шаблоне импорта сотрудников. Список ролей сервера — эталон.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VALID_ROLES } from '../../../../server/services/roles.js';

const src = (p) => fs.readFileSync(new URL('../views/' + p, import.meta.url), 'utf8');

test('«Сотрудники»: роль «Финансист» можно назначить', () => {
  assert.match(src('employees.js'), /\['finance', 'Финансист'\]/);
});

test('«Настройки → Роли»: строка «Финансист» и подсказка про дашборд', () => {
  const s = src('settings-hub.js');
  assert.match(s, /\{ key: 'finance',\s+label: 'Финансист' \}/);
  assert.match(s, /Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают\./);
});

test('импорт сотрудников знает ровно роли сервера', () => {
  const m = src('section-import-export.js').match(/const VALID_ROLE_KEYS = (\[[^\]]*\])/);
  assert.ok(m, 'VALID_ROLE_KEYS на месте');
  const keys = JSON.parse(m[1].replace(/'/g, '"'));
  assert.deepEqual([...keys].sort(), [...VALID_ROLES].sort());
});
