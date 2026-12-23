// FUND_CASES_V1 (mig 099) — таблицы случаев фондов и права новой роли.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('099 создаёт три таблицы случаев фондов', () => {
  const db = freshDb();
  for (const t of ['fund_cases', 'fund_case_documents', 'fund_case_events']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), t);
  }
  db.close();
});

test('фонд и этап ограничены CHECK — опечатка не ляжет в базу', () => {
  const db = freshDb();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  assert.throws(() => db.prepare("INSERT INTO fund_cases (patient_id, fund) VALUES (1,'other')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO fund_cases (patient_id, fund, stage) VALUES (1,'vaqf','paid')").run(), /CHECK/);
  const id = db.prepare("INSERT INTO fund_cases (patient_id, fund) VALUES (1,'vaqf')").run().lastInsertRowid;
  assert.equal(db.prepare('SELECT stage FROM fund_cases WHERE id=?').get(id).stage, 'new');
  db.close();
});

test('роль fund_manager получает раздел «Фонды» сразу', () => {
  const db = freshDb();
  const row = db.prepare("SELECT permissions FROM role_permissions WHERE role='fund_manager'").get();
  assert.ok(row, 'без строки роль не видит ни одного раздела');
  const p = JSON.parse(row.permissions);
  assert.deepEqual(p.sections, ['funds']);
  assert.equal(p.levels.funds, 'admin');
  db.close();
});
