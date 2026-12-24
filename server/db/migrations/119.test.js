// CASH_DEPOSIT_V1 — миграция 119: депозит из окна кассы без пациента. Только
// добавления: две системные статьи («Депозит без пациента», «Депозит прикреплён к
// пациенту») и пустая колонка cash_movements.attached_deposit_id со своим индексом.
// Статьи программа находит по system_code, а не по id: на базе, где финансист уже
// завёл свои статьи (1.3.0-кандидат на 116–118), явный id 47 занял бы чужую строку.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { tillCategories } from '../../services/rpc/cashier.js';
import { categoryIdByCode } from '../../services/finance/ledger.js';
import { finCategorySave } from '../../services/rpc/finance.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const col = (db, t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);

// Прогнать только миграции, имя которых пропускает keep (приём 116.test.js).
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig119-'));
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
const upTo = (db, last) => migrateOnly(db, (x) => x <= last);
const SYSTEM = (db) => db.prepare(`SELECT id, name, report_line, system_code, internal, till_in, till_out, active
                                     FROM fin_categories WHERE system_code IN ('deposit_unassigned', 'deposit_attached') ORDER BY id`).all();

test('119: две системные статьи — строка отчёта «только движение денег», не внутренние, не в списке кассира', () => {
  const db = upTo(openDb(':memory:'), '119_cash_deposit.sql');
  assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE name = '119_cash_deposit.sql'").get());
  assert.deepEqual(SYSTEM(db), [
    { id: 47, name: 'Депозит без пациента', report_line: 'none', system_code: 'deposit_unassigned', internal: 0, till_in: 0, till_out: 0, active: 1 },
    { id: 48, name: 'Депозит прикреплён к пациенту', report_line: 'none', system_code: 'deposit_attached', internal: 0, till_in: 0, till_out: 0, active: 1 },
  ], 'на чистой базе — следующие id после посева 116');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fin_categories').get().n, 48);
  const cats = tillCategories(db, {}, { id: 1, role: 'cashier', extra_roles: [] });
  assert.ok(![...cats.in, ...cats.out].some((c) => c.id === 47 || c.id === 48), 'обычное «Внести / Изъять» их не предлагает');
  // Системную статью финансист не переделывает: строку отчёта и галочки кассы не меняют.
  const fin = { id: 1, role: 'finance', extra_roles: [] };
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1, 'f', 'x', 'Финансист Тестов', 'finance')").run();
  assert.throws(() => finCategorySave(db, { id: 47, name: 'Депозит без пациента', report_line: 'other_income', active: true, till_in: true, till_out: false }, fin),
    (e) => e.status === 400);
  db.close();
});

test('119: колонка attached_deposit_id — пустая, ссылка на депозит, индекс для списка «без пациента»', () => {
  const db = upTo(openDb(':memory:'), '119_cash_deposit.sql');
  const c = col(db, 'cash_movements', 'attached_deposit_id');
  assert.ok(c, 'колонка есть');
  assert.equal(c.notnull, 0);
  assert.equal(c.dflt_value, null);
  const fk = db.prepare("SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list('cash_movements')").all()
    .find((r) => r.from === 'attached_deposit_id');
  assert.deepEqual({ ...fk }, { from: 'attached_deposit_id', table: 'patient_deposits', to: 'id' });
  const idx = db.prepare("SELECT name FROM pragma_index_info('idx_cash_movements_deposit')").all().map((r) => r.name);
  assert.deepEqual(idx, ['category_id', 'attached_deposit_id']);
  // Ни триггеров, ни CHECK на cash_movements миграция не добавила.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'cash_movements'").get().n, 0);
  db.close();
});

test('119 на базе 1.3.0-кандидата (118) со своими статьями: чужие id и имя не мешают, статьи находятся по коду', () => {
  const db = upTo(openDb(':memory:'), '118_payroll_log.sql');
  // Финансист уже завёл статьи: они заняли id 47 и 48, а одна — даже имя системной.
  const add = db.prepare("INSERT INTO fin_categories (name, report_line, active, till_in, till_out) VALUES (?, 'admin', 1, 0, 1)");
  const mine = add.run('Обучение персонала').lastInsertRowid;
  const clash = add.run('Депозит без пациента').lastInsertRowid;
  assert.deepEqual([mine, clash], [47, 48]);
  upTo(db, '119_cash_deposit.sql');
  assert.equal(db.prepare('SELECT name FROM fin_categories WHERE id = 47').get().name, 'Обучение персонала', 'чужая статья не тронута');
  assert.equal(db.prepare('SELECT system_code FROM fin_categories WHERE id = 48').get().system_code, null);
  const sys = SYSTEM(db);
  assert.deepEqual(sys.map((r) => [r.system_code, r.name]), [
    ['deposit_unassigned', 'Депозит без пациента (касса)'],
    ['deposit_attached', 'Депозит прикреплён к пациенту'],
  ], 'имя занято — у системной своё, миграция не падает');
  assert.ok(sys.every((r) => r.id > 48));
  assert.equal(categoryIdByCode(db, 'deposit_unassigned'), sys[0].id);
  assert.equal(categoryIdByCode(db, 'deposit_attached'), sys[1].id);
  db.close();
});
