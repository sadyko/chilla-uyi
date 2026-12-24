// FIN_SHIFT_V1 (mig 117) — сверка смен: у кассовой смены появляются статус
// сверки, посчитанные деньги, подтверждённый безнал и остаток на размен.
//
// Только добавления: предыдущая версия (1.2.0) обязана работать на базе после
// 117 — открывать смену сама, двигать кассу одной строкой article, закрывать
// смену в полночь и показывать X-отчёт. Поэтому её случаи ниже прогоняют SQL
// самой 1.2.0 (bc7634c cashier.js), а не сегодняшние RPC: иначе тест проверял
// бы новую программу, а не прежнюю.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const col = (db, t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);

// Прогнать только миграции, имя которых пропускает keep (приём 115.test.js).
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig117-'));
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

const before117 = () => migrateOnly(openDb(':memory:'), (x) => x < '117');
const apply117 = (db) => migrateOnly(db, (x) => x <= '117_shift_recon.sql');
const fresh117 = () => apply117(openDb(':memory:'));

const NEW_COLS = ['recon_status', 'counted_usd', 'over_short_usd', 'card_amount', 'acquiring_amount',
  'transfer_amount', 'carry_uzs', 'carried_to_shift_id', 'reconciled_by', 'reconciled_at', 'recon_note'];

test('117: тесты доводят базу ровно до 117', () => {
  const db = fresh117();
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations WHERE name >= '117' ORDER BY name").all().map((r) => r.name),
    ['117_shift_recon.sql']);
  db.close();
});

test('117: новые колонки cash_shifts, умолчания и CHECK статуса сверки', () => {
  const db = fresh117();
  for (const c of NEW_COLS) assert.ok(col(db, 'cash_shifts', c), 'cash_shifts.' + c);
  const carry = col(db, 'cash_shifts', 'carry_uzs');
  assert.equal(carry.notnull, 1);
  assert.equal(carry.dflt_value, '0');
  const note = col(db, 'cash_shifts', 'recon_note');
  assert.equal(note.notnull, 1);
  assert.equal(note.dflt_value, "''");
  assert.equal(col(db, 'cash_shifts', 'recon_status').notnull, 0, 'NULL — смена, закрытая предыдущей версией');

  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  const id = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  const s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(id);
  assert.equal(s.recon_status, null);
  assert.equal(s.carry_uzs, 0);
  assert.equal(s.recon_note, '');
  for (const v of ['pending', 'confirmed']) {
    db.prepare('UPDATE cash_shifts SET recon_status = ? WHERE id = ?').run(v, id);
  }
  assert.throws(() => db.prepare("UPDATE cash_shifts SET recon_status = 'done' WHERE id = ?").run(id), /CHECK/);
  db.close();
});

test('117: индексы для сверки — оплаты по смене и депозит по номеру', () => {
  const db = fresh117();
  const idx = (t) => db.prepare(`PRAGMA index_list(${t})`).all().map((r) => r.name);
  assert.ok(idx('payments').includes('idx_payments_shift'));
  assert.ok(idx('patient_deposits').includes('idx_patient_deposits_number'));
  const cols = (n) => db.prepare(`PRAGMA index_info(${n})`).all().map((r) => r.name);
  assert.deepEqual(cols('idx_payments_shift'), ['shift_id']);
  assert.deepEqual(cols('idx_patient_deposits_number'), ['deposit_number']);
  db.close();
});

test('117: на старой базе закрытые смены остаются с пустым статусом сверки, деньги не тронуты', () => {
  const db = before117();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, counted_amount, expected_amount, over_short, closed_at)
              VALUES (1, 50000, 'closed', 250000, 250000, 0, '2026-12-01T19:00:00Z')`).run();
  db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run();
  const was = db.prepare('SELECT id, opening_float, status, counted_amount, expected_amount, over_short FROM cash_shifts ORDER BY id').all();
  apply117(db);
  const now = db.prepare('SELECT id, opening_float, status, counted_amount, expected_amount, over_short FROM cash_shifts ORDER BY id').all();
  assert.deepEqual(now, was);
  for (const r of db.prepare('SELECT * FROM cash_shifts').all()) {
    assert.equal(r.recon_status, null);
    assert.equal(r.carry_uzs, 0);
    assert.equal(r.carried_to_shift_id, null);
    assert.equal(r.reconciled_by, null);
  }
  db.close();
});

// ---- предыдущая версия на базе после 117 -----------------------------------------

// 1.2.0's own SQL (bc7634c cashier.js), the previous version on this DB
const V120 = {
  openShiftOf: "SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1",
  ensureOpen: `
      INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
      VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)')
    `,
  stale: `
    SELECT * FROM cash_shifts
    WHERE status = 'open'
      AND date(opened_at, 'localtime') < date('now', 'localtime')
  `,
  autoClose: `
        UPDATE cash_shifts
        SET status = 'closed',
            closed_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime(date(opened_at, 'localtime'), '+1 day', 'utc')),
            counted_amount = ?,
            expected_amount = ?,
            expected_usd = ?,
            over_short = 0,
            notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' · ' || ? END
        WHERE id = ? AND status = 'open'
      `,
  close: `
      UPDATE cash_shifts
      SET status = 'closed',
          closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
          counted_amount = ?,
          expected_amount = ?,
          expected_usd = ?,
          over_short = ?,
          notes = ?
      WHERE id = ?
    `,
  drawerPayments: `
    SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount END), 0)     AS cash,
           COALESCE(SUM(CASE WHEN method='usd'  THEN change_uzs END), 0) AS change_uzs,
           COALESCE(SUM(CASE WHEN method='usd'  THEN usd_amount END), 0) AS usd
      FROM payments WHERE shift_id = ?
  `,
  drawerMoves: `
    SELECT COALESCE(SUM(CASE WHEN kind='in'  AND currency='UZS' THEN amount END), 0) AS cash_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='UZS' THEN amount END), 0) AS cash_out,
           COALESCE(SUM(CASE WHEN kind='in'  AND currency='USD' THEN amount END), 0) AS usd_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='USD' THEN amount END), 0) AS usd_out
      FROM cash_movements WHERE shift_id = ?
  `,
  cashMove: `
      INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
  movementById: 'SELECT * FROM cash_movements WHERE id = ?',
  totals: 'SELECT method, COALESCE(SUM(amount),0) s, COUNT(*) n FROM payments WHERE shift_id=? GROUP BY method',
  reportPayments: `
    SELECT p.paid_at, p.amount, p.method, p.usd_amount, p.fx_rate, p.change_uzs,
           i.invoice_number AS invoice, pt.full_name AS patient
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
     WHERE p.shift_id = ?
     ORDER BY p.paid_at DESC
  `,
  reportMovements: 'SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY id DESC',
  cashierName: 'SELECT full_name FROM users WHERE id = ?',
};

// drawerFor 1.2.0: сумы = старт + наличные − сдача + внесения − изъятия; доллары отдельно.
function drawer120(db, shift) {
  const p = db.prepare(V120.drawerPayments).get(shift.id);
  const m = db.prepare(V120.drawerMoves).get(shift.id);
  return { uzs: Number(shift.opening_float || 0) + p.cash - p.change_uzs + m.cash_in - m.cash_out, usd: p.usd + m.usd_in - m.usd_out };
}
function ensureOpen120(db, uid) {
  let s = db.prepare(V120.openShiftOf).get(uid);
  if (!s) s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(db.prepare(V120.ensureOpen).run(uid).lastInsertRowid);
  return s;
}

function seedCashier(db) {
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Тестов Тест')").run();
}

test('117: 1.2.0 открывает смену, двигает кассу одной строкой article и печатает X-отчёт', () => {
  const db = fresh117();
  seedCashier(db);
  const shift = ensureOpen120(db, 1);
  assert.equal(shift.status, 'open');
  assert.equal(shift.recon_status, null);

  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, paid_amount, status) VALUES ('INV-1', 10, 100000, 100000, 'paid')").run().lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id) VALUES (?, 100000, 'cash', 1, ?)").run(inv, shift.id);
  const mv = db.prepare(V120.cashMove).run(shift.id, 'out', 20000, 'Инкассация', '', 1, 'UZS').lastInsertRowid;
  const row = db.prepare(V120.movementById).get(mv);
  assert.equal(row.article, 'Инкассация');
  assert.equal(row.category_id, null, '1.2.0 статьи не знает');

  assert.equal(drawer120(db, shift).uzs, 80000);
  assert.equal(db.prepare(V120.totals).all(shift.id).length, 1);
  assert.equal(db.prepare(V120.reportPayments).all(shift.id).length, 1);
  assert.equal(db.prepare(V120.reportMovements).all(shift.id).length, 1);
  assert.equal(db.prepare(V120.cashierName).get(1).full_name, 'Кассир Тестов');
  db.close();
});

test('117: 1.2.0 закрывает вчерашнюю смену в полночь и смену кнопкой — статус сверки пуст', () => {
  const db = fresh117();
  seedCashier(db);
  db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at)
              VALUES (1, 30000, 'open', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')))`).run();
  const stale = db.prepare(V120.stale).all();
  assert.equal(stale.length, 1);
  for (const s of stale) {
    const d = drawer120(db, s);
    db.prepare(V120.autoClose).run(d.uzs, d.uzs, d.usd, 'Закрыта автоматически (конец дня 00:00)', 'Закрыта автоматически (конец дня 00:00)', s.id);
  }
  const closed = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(stale[0].id);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.counted_amount, 30000);
  assert.equal(closed.recon_status, null, 'закрыта предыдущей версией — считается ждущей сверки');

  const today = ensureOpen120(db, 1);
  const d = drawer120(db, today);
  db.prepare(V120.close).run(0, d.uzs, d.usd, 0 - d.uzs, '', today.id);
  const t = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(today.id);
  assert.equal(t.status, 'closed');
  assert.equal(t.recon_status, null);
  assert.equal(t.carry_uzs, 0);
  db.close();
});

test('117: остаток на размен для 1.2.0 — обычный старт смены', () => {
  const db = fresh117();
  seedCashier(db);
  // Остаток, перенесённый новой версией, лежит в opening_float — прежняя читает его как старт.
  const id = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 150000, 'open')").run().lastInsertRowid;
  const s = ensureOpen120(db, 1);
  assert.equal(s.id, id);
  assert.equal(drawer120(db, s).uzs, 150000);
  db.close();
});
