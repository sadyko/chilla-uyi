// LAB_ACCESS_V1 — экран «Лаборатория» не показывает кнопки, которые сервер
// откажет, и не спрашивает счётчик лотка у тех, кому лоток не выдан.
// Проверка по исходнику: laboratory.js импортирует ui.js, а тот трогает document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8');

test('лоток и приборы — по общему списку ролей', () => {
  const src = read('public', 'js', 'admin', 'views', 'laboratory.js');
  assert.match(src, /from '\.\.\/\.\.\/shared\/lab-access\.js'/);
  assert.match(src, /holdsAnyRole\(currentUser\(\), LAB_INBOX_ROLES\)/);
  assert.match(src, /holdsAnyRole\(currentUser\(\), LAB_DEVICE_ROLES\)/);
  // счётчик лотка не запрашивается без права на лоток
  assert.match(src, /async function refreshInbox\(\) \{\s*if \(!canInbox\(\)\) return;/);
});

test('текущий пользователь помнит дополнительные роли', () => {
  const src = read('public', 'js', 'admin', 'auth.js');
  assert.match(src, /extra_roles:\s*Array\.isArray\(u\.extra_roles\)/);
});

test('сервер берёт тот же список и считает дополнительные роли', () => {
  for (const f of ['lab-inbox.js', 'lab-devices.js']) {
    const src = read('server', 'services', 'rpc', f);
    assert.match(src, /public\/js\/shared\/lab-access\.js/);
    assert.doesNotMatch(src, /ROLES\.includes\(user\.role\)/, f + ': только основная роль — прежняя ошибка');
  }
});
