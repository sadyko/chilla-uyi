// public/js/admin/__tests__/baby-vitals-wiring.test.mjs
// BABY_VITALS_V1 — карточка листа наблюдения подключена к карточке койки и стоит наверху.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const health = read('public', 'js', 'admin', 'views', 'admission-health.js');
const beds = read('public', 'js', 'admin', 'views', 'ward-beds.js');
const admin = read('public', 'js', 'admin.js');
const html = read('public', 'admin.html');

test('экран койки отводит листу место наверху: после панели действий, перед услугами', () => {
  assert.match(beds, /const babySheetEl = h\('div'\);/);
  assert.match(beds, /renderAdmissionHealth\(healthEl, adm\.id, \{ babySheetEl \}\);/);
  const paint = beds.slice(beds.indexOf('function paintRight()'));
  const actions = paint.indexOf('// -- панель действий --');
  const sheet = paint.indexOf('rightEl.appendChild(babySheetEl);');
  const services = paint.indexOf('// -- услуги --');
  const healthAt = paint.indexOf('rightEl.appendChild(healthEl);');
  assert.ok(actions >= 0 && sheet > actions && services > sheet && healthAt > services,
    `порядок: действия ${actions}, лист ${sheet}, услуги ${services}, здоровье ${healthAt}`);
});

test('блок здоровья кладёт лист в отведённое место и прячет его, когда листа нет', () => {
  assert.match(health, /import \{ babyVitalsCard \} from '\.\/baby-vitals\.js\?v=bv1'/);
  assert.match(health, /export function renderAdmissionHealth\(container, admissionId, opts = \{\}\) \{/);
  assert.match(health, /const babySlot = opts\.babySheetEl \|\| null;/);
  assert.match(health, /babySlot\.style\.display = node \? '' : 'none';/);
  assert.match(health, /const babySheet = babyVitalsCard\(d, \{ admissionId, state: st\.baby, repaint: paint, reload \}\);/);
});

test('без отведённого места лист — первая карточка блока, выше предупреждений', () => {
  const paint = health.slice(health.indexOf('function paint()'), health.indexOf('// ---------------- предупреждения'));
  const title = paint.indexOf("class: 'ahx__title'");
  const baby = paint.indexOf('if (babySheet && !placedOnTop) root.appendChild(babySheet);');
  const alerts = paint.indexOf('alertsCard(d)');
  const labs = paint.indexOf('labsCard(d)');
  assert.ok(title >= 0 && baby > title && alerts > baby && labs > alerts,
    `порядок: заголовок ${title}, лист ${baby}, предупреждения ${alerts}, анализы ${labs}`);
});

test('состояние листа живёт в блоке и переживает перерисовку', () => {
  assert.match(health, /baby: \{ page: null, form: null \}/);
});

// HEALTH_TRIM_V1 — обычную карточку показателей (и ещё три рядом с ней) убрали
// из блока по решению клиники; лист ребёнка теперь единственное место, где на
// карточке койки пишут показатели. Блок сам в patient_vitals больше не пишет.
test('обычной карточки показателей в блоке больше нет', () => {
  assert.doesNotMatch(health, /patient_vitals/);
  assert.doesNotMatch(health, /card\('Витальные показатели'/);
});

// Точный номер метки здесь не закрепляем: ward-beds.js правят и по другим
// поводам, и каждый раз метка в admin.js растёт. Важно одно — что браузеру не
// отдадут копии, закэшированные до появления листа. Метка выпуска (fin2,
// import-tags-fin2.test.mjs) тоже новее ahx1/ahx2.
test('метки версий обновлены', () => {
  assert.match(beds, /'\.\/admission-health\.js\?v=ahx3'/);
  assert.match(admin, /'\.\/admin\/views\/ward-beds\.js\?v=(?:ahx\d+|fin2)'/);
  assert.match(html, /css\/admin-views\.css\?v=ahx\d+"/);
  assert.doesNotMatch(html, /css\/admin-views\.css\?v=ahx1"/);
  for (const src of [beds, admin]) assert.doesNotMatch(src, /\?v=ahx[12]'/);
});
