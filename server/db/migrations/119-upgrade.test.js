// CASH_DEPOSIT_V1 upgrade — база 1.2.0 (миграция 115) с данными доводится до 119
// одним запуском, как при обновлении клиники. После:
//   — данные 1.2.0 не тронуты (только добавленная колонка — пустая);
//   — новая программа пишет депозит без пациента и прикрепляет его;
//   — 1.2.0 после отката работает на этих строках своим же SQL (bc7634c cashier.js,
//     как в 116-118-upgrade.test.js): её ящик сходится, внесение и изъятие видны
//     обычными строками «Внесение» / «Изъятие» со своим текстом статьи.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { cashDeposit, cashDepositAttach, cashDepositsUnassigned, depositBalance } from '../../services/rpc/deposits.js';
import { shiftReport } from '../../services/rpc/cashier.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig119u-'));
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

// 1.2.0's own SQL (bc7634c cashier.js) — the previous version on this DB
const V120 = {
  openShiftOf: "SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1",
  ensureOpen: `
      INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
      VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)')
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
  reportMovements: 'SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY id DESC',
  pay: `
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
};
function drawer120(db, shiftId) {
  const s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(shiftId);
  const p = db.prepare(V120.drawerPayments).get(shiftId);
  const m = db.prepare(V120.drawerMoves).get(shiftId);
  return { uzs: Number(s.opening_float || 0) + p.cash - p.change_uzs + m.cash_in - m.cash_out, usd: p.usd + m.usd_in - m.usd_out };
}

const CASHIER = { id: 3, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const CASHIER2 = { id: 5, role: 'cashier', extra_roles: [], full_name: 'Кассир Второй' };
const OLD_TABLES = ['users', 'cash_shifts', 'payments', 'cash_movements', 'invoices', 'patient_deposits'];

test('115 → 119 одним запуском: данные 1.2.0 не тронуты; депозит без пациента и прикрепление работают; 1.2.0 после отката сводит ящик', () => {
  const db = migrateOnly(openDb(':memory:'), (x) => x < '116');
  assert.equal(db.prepare('SELECT MAX(name) n FROM schema_migrations').get().n, '115_finance_role.sql');

  // ---- 1.2.0 на своей базе ----------------------------------------------------------
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin'), (3,'k','x','Кассир Тестов','cashier'), (5,'k2','x','Кассир Второй','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Тестов Тест')").run();
  const t = db.prepare(V120.ensureOpen).run(3).lastInsertRowid;
  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, paid_amount, status) VALUES ('INV-1', 10, 70000, 70000, 'paid')").run().lastInsertRowid;
  db.prepare(V120.pay).run(inv, 70000, 'cash', 3, t, '');
  db.prepare(V120.cashMove).run(t, 'in', 15000, 'Прочее', '', 3, 'UZS');

  const wasCols = Object.fromEntries(OLD_TABLES.map((tb) => [tb, cols(db, tb)]));
  const snap = () => Object.fromEntries(OLD_TABLES.map((tb) =>
    [tb, db.prepare(`SELECT ${wasCols[tb].join(', ')} FROM ${tb} ORDER BY id`).all()]));
  const was = snap();

  // ---- обновление: 116–119 одним запуском ---------------------------------------------
  migrateOnly(db, (x) => x <= '119_cash_deposit.sql');
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations WHERE name >= '116' ORDER BY name").all().map((r) => r.name),
    ['116_finance_ledger.sql', '117_shift_recon.sql', '118_payroll_log.sql', '119_cash_deposit.sql']);
  const now = snap();
  for (const tb of OLD_TABLES) assert.deepEqual(now[tb], was[tb], tb + ': данные 1.2.0 не тронуты');
  assert.deepEqual(db.prepare('SELECT attached_deposit_id FROM cash_movements').all(), [{ attached_deposit_id: null }]);
  // Новая программа работает на базе, доведённой до конца (сервер прогоняет миграции при
  // старте): дальше — и миграции после 119 (122 — отмена депозита без пациента, F1).
  migrate(db);
  const after = snap();
  for (const tb of OLD_TABLES) assert.deepEqual(after[tb], was[tb], tb + ': данные 1.2.0 не тронуты и после 119');

  // ---- новая программа: без пациента, потом прикрепить --------------------------------
  const { movement: m } = cashDeposit(db, { amount: 200000, note: 'без карточки' }, CASHIER);
  assert.equal(m.shift_id, t, 'та же открытая смена 1.2.0');
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 70000 + 15000 + 200000);
  const r = cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER2);
  const t2 = r.movement.shift_id;
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 200000);
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows, []);

  // ---- откат на 1.2.0: её же SQL на этих строках ----------------------------------------
  assert.deepEqual(drawer120(db, t), { uzs: 70000 + 15000 + 200000, usd: 0 }, 'внесение без пациента — обычное внесение');
  assert.deepEqual(drawer120(db, t2), { uzs: 0, usd: 0 }, 'прикрепление: оплата + изъятие = 0');
  const moves = db.prepare(V120.reportMovements).all(t2);
  assert.deepEqual(moves.map((x) => [x.kind, x.amount, x.article]), [['out', 200000, 'Депозит прикреплён к пациенту']]);
  assert.deepEqual(db.prepare(V120.reportMovements).all(t).map((x) => [x.kind, x.article]), [['in', 'Депозит без пациента'], ['in', 'Прочее']]);
  // 1.2.0 пишет своё «Внести» — без статьи и без новой колонки.
  const mv = db.prepare(V120.cashMove).run(t, 'in', 5000, 'Прочее', '', 3, 'UZS').lastInsertRowid;
  assert.deepEqual(db.prepare('SELECT category_id, attached_deposit_id FROM cash_movements WHERE id = ?').get(mv), { category_id: null, attached_deposit_id: null });
  assert.equal(drawer120(db, t).uzs, 70000 + 15000 + 200000 + 5000);
  // Новая программа после возврата: строка 1.2.0 в список «без пациента» не попадает.
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows, []);
  db.close();
});
