// FIN_LEDGER_V1, FIN_SHIFT_V1, PAYROLL_V1, FIN_REPORTS_V1 — каждый модуль браузера,
// который поменял этот выпуск («Финансы», шаг 2), подключён с меткой ?v=fin2: браузер,
// державший код 1.2.0, берёт новый по новому адресу. Метка у модуля одна на все
// подключения — иначе браузер загрузит его дважды (два экземпляра, два состояния).
// Выпуск меняет модуль — сюда его, и метку в каждом подключении.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // public/js
const PUBLIC = path.dirname(JS);
const TAG = 'fin2';

const CHANGED = [
  'admin/i18n-strings.js', 'admin/i18n.js',
  'admin/views/finance.js', 'admin/views/finance-ops.js', 'admin/views/finance-shifts.js',
  'admin/views/finance-payroll.js', 'admin/views/finance-reports.js',
  'admin/views/cashier-desk.js', 'admin/views/reports-hub.js',
  'admin/views/employees.js', 'admin/views/consultation.js', 'admin/views/doctor-pay.js', 'admin/views/salary-money.js',
  // APP_VERSION_V1 — «Версия X»: новый модуль, «Настройки» и medreps.js, что подключает «Настройки».
  'admin/app-version.js', 'admin/views/settings-hub.js', 'admin/views/medreps.js',
  // LOGIN_LOCKED_V1 — auth.js и два вида, что его подключают (метка в подключении — правка модуля).
  'admin/auth.js', 'admin/views/employee-editor.js', 'admin/views/section-crud.js',
];
// i18n.js и раньше подключали и без метки (ui.js и другие виды): такой адрес браузер
// всё равно сверяет с сервером (NO_STALE_CODE_V1, server/app.js). Метку несёт
// подключение из admin.js.
const UNTAGGED_OK = new Set(['admin/i18n.js']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['vendor', '__tests__', 'node_modules'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

function importsOf() {
  const RE = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+?\.m?js)(?:\?v=([\w.-]+))?['"]/g;
  const seen = new Map();   // модуль -> [{ by, tag }]
  for (const file of walk(JS)) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(RE)) {
      const target = path.relative(JS, path.resolve(path.dirname(file), m[1])).split(path.sep).join('/');
      if (!CHANGED.includes(target)) continue;
      if (!seen.has(target)) seen.set(target, []);
      seen.get(target).push({ by: path.relative(JS, file).split(path.sep).join('/'), tag: m[2] || null });
    }
  }
  return seen;
}

test('admin.html подключает admin.js с меткой выпуска', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  assert.match(html, new RegExp(`<script type="module" src="js/admin\\.js\\?v=${TAG}"></script>`));
});

test('каждый изменённый модуль подключён с ?v=fin2 — везде, где он подключён', () => {
  const seen = importsOf();
  const bad = [];
  for (const mod of CHANGED) {
    const list = seen.get(mod) || [];
    if (!list.some((x) => x.tag === TAG)) bad.push(`${mod}: нет подключения с ?v=${TAG}`);
    for (const x of list) {
      if (x.tag === TAG || (x.tag === null && UNTAGGED_OK.has(mod))) continue;
      bad.push(`${mod} <= ${x.by}: ${x.tag ? '?v=' + x.tag : 'без метки'}`);
    }
  }
  assert.deepEqual(bad, []);
});
