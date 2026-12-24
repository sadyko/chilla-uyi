// FIN_ROLE_V1 — «Дашборд» и «Финансы» в браузере: только администратор и
// финансист, с учётом дополнительных ролей. Строка роли из «Настройки → Роли»
// их не открывает и не закрывает.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {};
const P = await import('../permissions.js');
const { FIN_ROLES: SERVER_FIN_ROLES } = await import('../../../../server/services/roles.js');

const asUser = (user) => { window.easymed = { state: { user } }; };
const withRow = (sections) => P.setEffectiveFromRole({ name: 'Роль', permissions: { sections, levels: {} } });
const fin = (id) => [P.isModuleAllowed(id), P.isRouteAllowed(id)];

test('hasFinRole: админ и финансист — основной ролью или дополнительной', () => {
  assert.equal(P.hasFinRole({ role: 'admin', extra_roles: [] }), true);
  assert.equal(P.hasFinRole({ role: 'finance', extra_roles: [] }), true);
  assert.equal(P.hasFinRole({ role: 'cashier', extra_roles: ['finance'] }), true);
  assert.equal(P.hasFinRole({ role: 'nurse', extra_roles: ['admin'] }), true);
  assert.equal(P.hasFinRole({ role: 'cashier', extra_roles: ['registrar'] }), false);
  assert.equal(P.hasFinRole({ role: 'doctor' }), false, 'без extra_roles');
  assert.equal(P.hasFinRole(null), false);
});

test('FIN_ROLES в браузере — та же пара, что на сервере', () => {
  assert.deepEqual(P.FIN_ROLES, SERVER_FIN_ROLES);
});

test('старый ключ «Дашборд» в строке роли больше ничего не открывает', () => {
  asUser({ role: 'registrar', extra_roles: [] });
  withRow(['patients', 'dashboard', 'registration']);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
  assert.equal(P.isModuleAllowed('patients'), true, 'остальная строка работает как прежде');
});

test('финансисту строка роли не нужна: «Дашборд» и «Финансы» открыты и при __no_access__', () => {
  asUser({ role: 'finance', extra_roles: [] });
  withRow([]);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
  assert.equal(P.isModuleAllowed('patients'), false);
});

test('доп. роль «Финансист» у кассира открывает оба экрана', () => {
  asUser({ role: 'cashier', extra_roles: ['finance'] });
  withRow(['cashier', 'reports-hub']);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
});

test('полный доступ (админ) — оба экрана; без вошедшего — ни одного', () => {
  asUser({ role: 'admin', extra_roles: [] });
  P.setFullAccess('Администратор клиники');
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
  window.easymed = {};
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
});

test('«Дашборд» и «Финансы» не предлагаются в «Настройки → Роли»', () => {
  assert.equal(P.NAV_MODULE_KEYS.includes('dashboard'), false);
  assert.equal(P.NAV_MODULE_KEYS.includes('finance'), false);
  assert.ok(P.NAV_MODULE_KEYS.includes('reports-hub'), '«Отчёты» по-прежнему выдаются');
  const offered = P.permissionGroups().flatMap((g) => (g.items || []).map((i) => i.key));
  assert.equal(offered.includes('dashboard'), false);
});

// ---- «Смотреть как роль» (admin.js applyPreview): правило отвечает за роль из предпросмотра

test('предпросмотр «Кассир» у администратора закрывает оба экрана', () => {
  asUser({ role: 'admin', extra_roles: [] });
  try {
    P.setPreviewRole('cashier');
    withRow(['cashier', 'reports-hub']);
    for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
    assert.equal(P.finAllowed(), false);
  } finally { P.setPreviewRole(null); }
});

test('предпросмотр «Финансист» открывает оба экрана и тому, кто сам не финансист', () => {
  asUser({ role: 'cashier', extra_roles: [] });
  try {
    P.setPreviewRole('finance');
    withRow(['reports-hub']);
    for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
    assert.equal(P.finAllowed(), true);
  } finally { P.setPreviewRole(null); }
});

test('после setPreviewRole(null) снова решает сам вошедший', () => {
  asUser({ role: 'admin', extra_roles: [] });
  P.setPreviewRole('cashier');
  assert.deepEqual(fin('dashboard'), [false, false], 'пока идёт предпросмотр кассира');
  P.setPreviewRole(null);
  P.setFullAccess('Super Admin');
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
  asUser({ role: 'cashier', extra_roles: [] });
  P.setPreviewRole('finance');
  assert.deepEqual(fin('finance'), [true, true], 'пока идёт предпросмотр финансиста');
  P.setPreviewRole(null);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
});
