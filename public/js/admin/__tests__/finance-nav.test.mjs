// FIN_ROLE_V1 — пункт «Финансы» в меню и что вокруг «Дашборда» поменялось в
// оболочке (admin.js). Сам замок — permissions.js (fin-role-gate.test.mjs); здесь
// — что оболочка его соблюдает и не ведёт людей туда, куда им нельзя.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const admin = read('admin.js');
const navBlock = admin.slice(admin.indexOf('const NAV = ['), admin.indexOf('];', admin.indexOf('const NAV = [')));
const navIds = [...navBlock.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]);

test('«Финансы» — в разделе «Аналитика», сразу после «Дашборда»', () => {
  assert.match(navBlock, /\{ id: 'finance', label: 'Финансы', icon: 'Trend' \}/);
  assert.equal(navIds[navIds.indexOf('dashboard') + 1], 'finance');
  const analytics = navBlock.slice(navBlock.indexOf("{ section: 'Analytics' }"));
  assert.ok(analytics.includes("id: 'finance'"), 'пункт в «Аналитике»');
});

test('маршрут «finance» рисует renderFinance и переживает перезагрузку', () => {
  assert.match(admin, /import \{ renderFinance \}\s+from '\.\/admin\/views\/finance\.js\?v=fin2';/);
  assert.match(admin, /case 'finance':\s+return void await renderFinance\(viewRoot, ctx\);/);
  assert.match(admin, /finance:\s+\['Insights', 'Финансы'\]/, 'CRUMBS: сохранённый маршрут признаётся');
});

test('сохранённый маршрут по-прежнему проверяется замком', () => {
  assert.match(admin, /if \(!isRouteAllowed\(target\)\) target = firstAllowedView\(\);/);
});

test('врач без строки роли больше не получает «Дашборд»', () => {
  const fb = admin.slice(admin.indexOf("setEffectiveFromRole({ name: 'Doctor'"), admin.indexOf('} });', admin.indexOf("setEffectiveFromRole({ name: 'Doctor'")));
  assert.match(fb, /sections: \['patients', 'consultation', 'labs', 'patient-documents'\]/);
  assert.ok(!fb.includes("'dashboard'"));
});

test('счётчик пациентов в меню не спрашивают те, кому пациенты закрыты', () => {
  const nav = admin.slice(admin.indexOf('async function loadNavCounts()'), admin.indexOf('renderSidebar();', admin.indexOf('async function loadNavCounts()')));
  assert.match(nav, /if \(isModuleAllowed\('patients'\)\) \{\s*const pRes = await scopeCid\(supabase\.from\('patients'\)/);
});

test('«Отмена» в регистрации ведёт к пациентам, а не на дашборд', () => {
  const reg = read('admin/views/registration.js');
  assert.match(reg, /onclick: \(\) => onNavigate\('patients'\) \}, 'Отмена'\)/);
  assert.ok(!/onNavigate\('dashboard'\)/.test(reg));
});

test('«Мой дашборд» регистратора идёт через тот же замок', () => {
  const rh = read('admin/views/registrar-header.js');
  assert.match(rh, /\{ id: 'dashboard',\s+label: 'Мой дашборд'/);
  assert.match(rh, /const visibleTabs = \(\) => TABS\.filter\(t => isModuleAllowed\(t\.id\)\);/);
});

test('вкладка «Дашборд» в кабинете врача — своя, замок её не трогает', () => {
  const c = read('admin/views/consultation.js');
  assert.ok(!c.includes("isModuleAllowed('dashboard')"));
  assert.ok(!c.includes('dashboard_summary'));
});

test('роли для «Смотреть как роль» читает только супер-админ; кнопки аккаунта — у всех', () => {
  // FIN_ROLE_V1 — таблицу roles читает только ALL_STAFF: финансист (и медпред) на
  // старте получали бы 403 от /api/db ради переключателя, который им не показан.
  const start = admin.slice(admin.indexOf('function startApp()'), admin.indexOf('\n}\n', admin.indexOf('function startApp()')));
  assert.match(start, /\(state\.user && state\.user\.is_super_admin \? loadRolesForPreview\(\) : Promise\.resolve\(\)\)\.then\(renderAccountControls\);/);
  const calls = [...admin.matchAll(/(?<!function )loadRolesForPreview\(\)/g)].length;
  assert.equal(calls, 1, 'роли читаются в одном месте — за проверкой супер-админа');
  const loader = admin.slice(admin.indexOf('async function loadRolesForPreview()'), admin.indexOf('\n}\n', admin.indexOf('async function loadRolesForPreview()')));
  assert.match(loader, /\.from\('roles'\)/, 'чтение roles живёт только в загрузчике');
  assert.equal([...admin.matchAll(/\.from\('roles'\)/g)].length, 1);
  assert.match(loader, /if \(error\) \{ console\.warn\('\[role preview\] load failed:'/, 'ошибка по-прежнему мягкая');
});

test('«Смотреть как роль»: оба выхода снимают предпросмотр, выбранная роль передаёт свой ключ', () => {
  // FIN_ROLE_V1 — путь живёт только при is_super_admin, которого этот сервер не
  // присылает; тест держит проводку, чтобы она не сломалась незаметно.
  const at = admin.indexOf('function applyPreview(');
  const ap = admin.slice(at, admin.indexOf('\n}\n', at));
  assert.match(ap, /if \(!roleId\) \{\s*setFullAccess\('Super Admin'\);\s*setPreviewRole\(null\);/, '«Super Admin» — предпросмотра нет');
  assert.match(ap, /if \(role\) \{ setEffectiveFromRole\(role\); setPreviewRole\(previewRoleKey\(role\)\); \}/, 'выбранная роль — её ключ');
  assert.match(ap, /else\s+\{ setFullAccess\('Super Admin'\); setPreviewRole\(null\); \}/, 'роль не нашлась — предпросмотра нет');
  assert.equal([...ap.matchAll(/setPreviewRole\(null\)/g)].length, 2);

  const from = admin.indexOf('const PREVIEW_FIN_KEYS');
  const fnAt = admin.indexOf('function previewRoleKey(');
  assert.ok(from > -1 && fnAt > from, 'ключи и previewRoleKey на месте');
  const previewRoleKey = new Function(admin.slice(from, admin.indexOf('\n}\n', fnAt) + 2) + '\nreturn previewRoleKey;')();
  assert.equal(previewRoleKey({ name: 'Финансист' }), 'finance');
  assert.equal(previewRoleKey({ name: ' finance ' }), 'finance');
  assert.equal(previewRoleKey({ name: 'Администратор' }), 'admin');
  assert.equal(previewRoleKey({ name: 'Кассир' }), 'кассир', 'прочие роли правило не пускает');
  assert.ok(previewRoleKey({ name: '' }), 'и безымянная роль — всё равно предпросмотр, не «нет предпросмотра»');

  const note = admin.slice(admin.lastIndexOf('\n\n', from), from);
  assert.match(note, /is_super_admin/, 'рядом сказано, что путь работает только при is_super_admin');
});
