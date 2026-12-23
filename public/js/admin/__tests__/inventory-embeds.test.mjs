// PROCUREMENT_LISTS_V1 — «Закупки»: (1) каждый литеральный .select(...) в
// inventory*.js проходит через настоящий компилятор /api/db; (2) счётчик строк
// документов считает по показанным документам, а не по первым N строкам таблицы.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, CompileError } from '../../../../server/db/query-compiler.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views');
const files = fs.readdirSync(dir).filter((f) => /^inventory.*\.js$/.test(f));
const ADMIN = { id: 1, role: 'admin' };

// Всё, что стоит между .from('t') и ближайшим ';' — одна цепочка запроса;
// в ней ищем .select('..') / ".." / `..` с литералом без ${}. Селекты из
// переменных (select(cols)) пропускаются — они собираются в рантайме.
function selects(src) {
  const out = [];
  const re = /\.from\(\s*['"]([a-z_]+)['"]\s*\)([^;]*)/g;
  let m;
  while ((m = re.exec(src))) {
    const sm = /\.select\(\s*(['"`])((?:(?!\1).)*)\1/s.exec(m[2]);
    if (sm && !sm[2].includes('${')) out.push({ table: m[1], columns: sm[2] });
  }
  return out;
}

test('inventory views: every literal select compiles', () => {
  let n = 0;
  for (const f of files) {
    for (const { table, columns } of selects(fs.readFileSync(path.join(dir, f), 'utf8'))) {
      n++;
      try { compile({ table, op: 'select', columns }, ADMIN); }
      catch (e) {
        if (e instanceof CompileError) assert.fail(`${f}: ${table}.select('${columns}') -> ${e.message}`);
        throw e;
      }
    }
  }
  assert.ok(n > 10, 'expected to find the inventory selects, got ' + n);
});

test('compiler rejects a child embed (the bug this guards)', () => {
  assert.throws(() => compile({ table: 'purchase_orders', op: 'select', columns: 'id, purchase_order_items(id)' }, ADMIN), CompileError);
});

test('countLines counts lines of the SHOWN documents, newest included', async () => {
  const src = fs.readFileSync(path.join(dir, 'inventory-docs.js'), 'utf8').replace(/\r\n/g, '\n');
  const fn = /async function countLines[\s\S]*?\n}\n/.exec(src);
  assert.ok(fn, 'countLines not found');
  // 300 заказов × 100 строк, строки лежат по порядку id (как в таблице без ORDER BY)
  const rows = [];
  for (let po = 1; po <= 300; po++) for (let i = 0; i < 100; i++) rows.push({ po_id: po });
  const calls = [];
  const supabase = { from(table) {
    const q = { f: null, lim: Infinity,
      select() { return q; },
      in(k, ids) { q.f = { k, ids }; return q; },
      limit(n) { q.lim = n; return q; },
      then(res) {
        calls.push(q.f);
        let r = rows; if (q.f) r = r.filter((x) => q.f.ids.includes(x[q.f.k]));
        res({ data: r.slice(0, q.lim), error: null });
      } };
    return q;
  } };
  const countLines = new Function('supabase', fn[0] + '\nreturn countLines;')(supabase);
  const shown = []; for (let id = 300; id > 100; id--) shown.push(id);   // 200 новейших
  const by = await countLines('purchase_order_items', 'po_id', shown);
  assert.equal(by.get(300), 100);
  assert.equal(by.get(101), 100);
  assert.equal(by.size, 200);
  assert.ok(calls[0] && calls[0].ids.length === 200, 'query must be filtered by the shown ids');
  assert.equal((await countLines('purchase_order_items', 'po_id', [])).size, 0);
  assert.equal(calls.length, 1, 'no query for an empty list');
});
