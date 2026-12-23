// LAB_ACCESS_V1 — кто работает с лотком «Необработанные» и «Анализаторами».
// Один список ролей на сервер и экран: иначе экран показывал медсестре кнопки,
// которые сервер ей отказывал (403 в консоли на каждом входе в «Лабораторию»),
// а сервер не видел дополнительных ролей сотрудника.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LAB_INBOX_ROLES, LAB_DEVICE_ROLES, holdsAnyRole } from './lab-access.js';

test('лоток — админ, лаборатория, регистратура; приборы — админ и лаборатория', () => {
  assert.deepEqual([...LAB_INBOX_ROLES].sort(), ['admin', 'lab', 'registrar']);
  assert.deepEqual([...LAB_DEVICE_ROLES].sort(), ['admin', 'lab']);
});

test('дополнительная роль считается наравне с основной', () => {
  assert.equal(holdsAnyRole({ role: 'nurse' }, LAB_INBOX_ROLES), false);
  assert.equal(holdsAnyRole({ role: 'nurse', extra_roles: ['lab'] }, LAB_INBOX_ROLES), true);
  assert.equal(holdsAnyRole({ role: 'registrar' }, LAB_DEVICE_ROLES), false);
  assert.equal(holdsAnyRole({ role: 'lab' }, LAB_DEVICE_ROLES), true);
});

test('нет пользователя или роли — нет доступа', () => {
  assert.equal(holdsAnyRole(null, LAB_INBOX_ROLES), false);
  assert.equal(holdsAnyRole({}, LAB_INBOX_ROLES), false);
  assert.equal(holdsAnyRole({ role: 'nurse', extra_roles: 'lab' }, LAB_INBOX_ROLES), false, 'не массив — не считается');
});
