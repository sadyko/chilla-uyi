// REPORT_ADDED_BY_INDEX_V1 — миграция 120: индекс visit_services(invoice_item_id).
//
// «Общая выручка», «Рефералы» и «Рентабельность операций» читают для каждой строки
// счёта «Добавил услугу» подзапросом по visit_services.invoice_item_id. Без индекса
// SQLite просматривал ВСЮ таблицу visit_services на каждую строку: отчёт за год на
// базе в 15 000 счетов шёл десятки секунд, и весь сервер (better-sqlite3 синхронен)
// стоял это время.
//
// Только добавление (docs/RELEASING.md §3): индекс не меняет ни одной строки и ни
// одного правила записи — 1.2.0 после отката пишет в visit_services как раньше.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { runReport } from '../../services/rpc/reports.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILE = '120_visit_services_invoice_item_index.sql';

function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig120-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && keep(x))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const indexCols = (db, name) => db.prepare(`PRAGMA index_info(${name})`).all().map((c) => c.name);

test('120: индекс visit_services(invoice_item_id) есть после migrate', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(FILE), 'миграция записана');
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'visit_services'").all().map((r) => r.name);
  assert.ok(idx.includes('idx_visit_services_invoice_item'), 'индексы visit_services: ' + idx.join(', '));
  assert.deepEqual(indexCols(db, 'idx_visit_services_invoice_item'), ['invoice_item_id']);
  db.close();
});

// План настоящего SQL «Общей выручки»: подзапрос «Добавил услугу» ищет по индексу, а
// не просматривает visit_services целиком (было «SCAN vs2»).
test('120: «Общая выручка» — «Добавил услугу» по индексу, без просмотра visit_services', () => {
  const db = openDb(':memory:'); migrate(db);
  const orig = db.prepare.bind(db);
  let captured = null;
  db.prepare = (sql) => { if (/FROM invoice_items ii/.test(sql) && /added_service_by/.test(sql)) captured = sql; return orig(sql); };
  try {
    runReport(db, { kind: 'total_revenue', from: '2026-01-01', to: '2026-12-31' }, { id: 1, role: 'admin' });
  } finally {
    db.prepare = orig;
  }
  assert.ok(captured, 'SQL «Общей выручки» перехвачен');
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + captured).all('2026-01-01', '2026-12-31').map((r) => r.detail);
  assert.ok(!plan.some((d) => /^SCAN vs2\b/.test(d)), 'просмотр visit_services на каждую строку:\n' + plan.join('\n'));
  assert.ok(plan.some((d) => /SEARCH vs2 USING (COVERING )?INDEX idx_visit_services_invoice_item/.test(d)), plan.join('\n'));
  db.close();
});

// Откат на 1.2.0: база 115 + новые миграции → 1.2.0 пишет строку визита и привязывает
// её к счёту своим же SQL; индекс ей не мешает.
test('120: база 1.2.0 (115) доводится до 120, запись строк визита 1.2.0 работает', () => {
  const db = migrateOnly(openDb(':memory:'), (x) => x <= '115_finance_role.sql');
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (1, 'Тестов Тест', 'MRN-1')").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date) VALUES (1, 1, '2026-08-05T09:00:00Z')").run();
  migrate(db);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(FILE));
  const inv = db.prepare("INSERT INTO invoices (invoice_number, visit_id, patient_id, total_amount, status) VALUES ('INV-1', 1, 1, 100, 'unpaid')").run().lastInsertRowid;
  const item = db.prepare("INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total) VALUES (?, 'Услуга', 1, 100, 100)").run(inv).lastInsertRowid;
  const vs = db.prepare("INSERT INTO visit_services (visit_id, quantity, unit_price, total, status) VALUES (1, 1, 100, 100, 'added')").run().lastInsertRowid;
  db.prepare('UPDATE visit_services SET invoice_item_id = ? WHERE id = ?').run(item, vs);
  assert.equal(db.prepare('SELECT id FROM visit_services WHERE invoice_item_id = ?').get(item).id, vs);
  db.close();
});
