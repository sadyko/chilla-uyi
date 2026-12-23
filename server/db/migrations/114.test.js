// USD_PAY_V1 / FX_RATE_V1 — миграция 114: доллары в платежах, валюта движений
// кассы, курс по дням. Только добавления: старые строки обязаны остаться как были.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const col = (db, t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);

function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig114-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && !x.startsWith('114'))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    const db = openDb(':memory:');
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('114: новые колонки и таблицы на месте', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.ok(col(db, 'payments', 'usd_amount'));
  assert.ok(col(db, 'payments', 'fx_rate'));
  const ch = col(db, 'payments', 'change_uzs');
  assert.equal(ch.notnull, 1); assert.equal(ch.dflt_value, '0');
  const cur = col(db, 'cash_movements', 'currency');
  assert.equal(cur.notnull, 1); assert.equal(cur.dflt_value, "'UZS'");
  assert.ok(col(db, 'cash_shifts', 'expected_usd'));
  assert.deepEqual(db.prepare('SELECT auto_fetch, last_error FROM fx_settings WHERE id = 1').get(), { auto_fetch: 1, last_error: '' });
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-23', 12000, 'ofb')").run();
  assert.throws(() => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-23', 12100, 'ofb')").run(), /UNIQUE|PRIMARY/);
  assert.throws(() => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-24', 12100, 'guess')").run(), /CHECK/);
  db.close();
});

test('114: старые движения кассы становятся сумами, старые платежи без долларов', () => {
  const db = beforeMigration();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','К','cashier')").run();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article) VALUES (?, 'out', 5000, 'Инкассация')").run(sh);
  const pat = db.prepare("INSERT INTO patients (full_name) VALUES ('П')").run().lastInsertRowid;
  const inv = db.prepare("INSERT INTO invoices (patient_id, total_amount, status) VALUES (?, 50000, 'paid')").run(pat).lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?, 50000, 'cash', 1)").run(inv);
  migrate(db, DIR);
  assert.equal(db.prepare('SELECT currency FROM cash_movements').get().currency, 'UZS');
  assert.deepEqual(db.prepare('SELECT usd_amount, fx_rate, change_uzs FROM payments').get(), { usd_amount: null, fx_rate: null, change_uzs: 0 });
  db.close();
});
