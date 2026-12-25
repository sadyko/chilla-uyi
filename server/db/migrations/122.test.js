// EASYMED_REVIEW final-fix (F1) — миграция 122: отмена депозита без пациента.
//
// Депозит без пациента (CASH_DEPOSIT_V1, миграция 119) нельзя было отменить: «Изъять»
// депозитных статей не берёт, а внесение оставалось в списке «без пациента», и его можно
// было прикрепить к пациенту на всю сумму. Отмена (rpc/deposits.js cash_deposit_cancel)
// пишет изъятие той же суммы и помечает внесение: cash_movements.cancelled_by_movement_id
// → строка изъятия. Только добавление: пустая колонка, ссылка, ни CHECK, ни триггера.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { readableColumns } from '../schema-registry.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILE = '122_cash_deposit_cancel.sql';

function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig122-'));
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

test('122: колонка cancelled_by_movement_id — пустая, без значения по умолчанию, ссылка на строку кассы', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(FILE), 'миграция записана');
  const c = db.prepare('PRAGMA table_info(cash_movements)').all().find((x) => x.name === 'cancelled_by_movement_id');
  assert.ok(c, 'колонка есть');
  assert.equal(c.notnull, 0, 'допускает NULL — 1.2.0 её не пишет');
  assert.equal(c.dflt_value, null);
  const fk = db.prepare('PRAGMA foreign_key_list(cash_movements)').all().find((r) => r.from === 'cancelled_by_movement_id');
  assert.deepEqual([fk.table, fk.to], ['cash_movements', 'id']);
  // Реестр /api/db её не отдаёт: строки кассы пишет только RPC.
  assert.ok(!readableColumns('cash_movements').includes('cancelled_by_movement_id'));
  db.close();
});

test('122: только ALTER TABLE cash_movements ADD COLUMN — ни пересборки, ни CHECK, ни триггера', () => {
  const sql = fs.readFileSync(path.join(DIR, FILE), 'utf8').replace(/--[^\n]*/g, '');
  const stmts = sql.split(';').map((s) => s.trim()).filter(Boolean);
  assert.deepEqual(stmts, ['ALTER TABLE cash_movements ADD COLUMN cancelled_by_movement_id INTEGER REFERENCES cash_movements(id)']);
});

test('122: база 1.2.0 (115) со строками кассы доводится до конца; строки целы; 1.2.0 пишет «Внести» как раньше', () => {
  const db = openDb(':memory:');
  migrateOnly(db, (f) => Number(f.slice(0, 3)) <= 115);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1, 'k', 'x', 'Кассир Тестов', 'cashier')").run();
  db.prepare("INSERT INTO cash_shifts (id, cashier_id, opening_float, status) VALUES (1, 1, 0, 'open')").run();
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency) VALUES (1, 'in', 15000, 'Прочее', '', 1, 'UZS')").run();
  migrate(db);
  assert.deepEqual(db.prepare('SELECT kind, amount, article, cancelled_by_movement_id FROM cash_movements').all(),
    [{ kind: 'in', amount: 15000, article: 'Прочее', cancelled_by_movement_id: null }]);
  // «Внести» 1.2.0 (bc7634c cashier.js) — своим списком колонок.
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(1, 'out', 5000, 'Прочее', '', 1, 'UZS');
  assert.equal(db.prepare("SELECT cancelled_by_movement_id c FROM cash_movements WHERE kind = 'out'").get().c, null);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
