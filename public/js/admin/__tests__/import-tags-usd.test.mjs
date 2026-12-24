// USD_PAY_V1 — модуль, подключённый с двумя разными «?v=», браузер грузит дважды:
// два экземпляра, два состояния (так settings-hub.js жил под mrep2 и fx1 одновременно).
// Для модулей, которых касается ветка долларов, все подключения обязаны быть одним адресом.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // public/js
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'vendor' || e.name === '__tests__' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

const WATCHED = ['admin/views/cashier-desk.js', 'admin/views/reports-hub.js', 'admin/views/settings-hub.js',
  'admin/views/fx-window.js', 'admin/views/receipt-print.js', 'admin/views/patient-card.js',
  'admin/views/medreps.js', 'shared/fx.js'];   // FX_DESK_V1 — fx-window.js: касса и «Финансы» под одним адресом
// shared/payment-methods.js сюда не входит: reports-export.js давно держит его под pm1, а касса под wc1 —
// это прежняя двойная загрузка, ветка долларов её не трогает (метки не меняем, чтобы не двигать адреса порознь).

test('каждый наблюдаемый модуль подключён везде одним и тем же адресом', () => {
  const seen = new Map();   // модуль -> Map(адрес -> [кто подключает])
  const RE = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+?\.m?js(?:\?v=[\w.-]+)?)['"]/g;
  for (const file of walk(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(RE)) {
      const [spec, tag] = m[1].split('?');
      const target = path.relative(ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/');
      if (!WATCHED.includes(target)) continue;
      const by = seen.get(target) || new Map();
      const key = tag || '(без метки)';
      by.set(key, [...(by.get(key) || []), path.relative(ROOT, file).split(path.sep).join('/')]);
      seen.set(target, by);
    }
  }
  const bad = [];
  for (const [mod, by] of seen) {
    if (by.size > 1) bad.push(mod + ' -> ' + [...by].map(([k, v]) => k + ' (' + v.join(', ') + ')').join(' | '));
  }
  assert.ok(seen.size >= 5, 'найдены подключения наблюдаемых модулей: ' + seen.size);
  assert.deepEqual(bad, [], 'разные адреса одного модуля:\n' + bad.join('\n'));
});
