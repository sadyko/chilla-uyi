// PATIENT_CONTRACTS_V1 (mig 111) — договоры пациента.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Алиева Мадина'),(2,'Каримова Нигора')").run();
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('111: таблица договоров на месте', () => {
  const db = fresh();
  const cols = columns(db, 'patient_contracts');
  for (const c of ['id', 'patient_id', 'contract_no', 'signed_at', 'period_from', 'period_to', 'amount', 'full_name',
    'passport_number', 'passport_issued_by', 'national_id', 'address', 'phone', 'created_by', 'created_at']) {
    assert.ok(cols.includes(c), 'нет колонки ' + c);
  }
  db.close();
});

test('111: номер договора сквозной и не повторяется; у пациента может быть несколько договоров', () => {
  const db = fresh();
  const ins = db.prepare("INSERT INTO patient_contracts (patient_id, contract_no, signed_at) VALUES (?, ?, '2026-11-16')");
  ins.run(1, 1);
  ins.run(1, 2);
  ins.run(2, 3);
  assert.throws(() => ins.run(2, 3), /UNIQUE/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_contracts WHERE patient_id = 1').get().n, 2);
  db.close();
});

test('111: договор без пациента не создать; пустые поля и время проставляются сами', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO patient_contracts (patient_id, contract_no, signed_at) VALUES (99, 1, '2026-11-16')").run(), /FOREIGN KEY/);
  db.prepare("INSERT INTO patient_contracts (patient_id, contract_no, signed_at) VALUES (1, 1, '2026-11-16')").run();
  const r = db.prepare('SELECT * FROM patient_contracts').get();
  assert.equal(r.period_from, null);
  assert.equal(r.amount, null);
  assert.equal(r.passport_number, '');
  assert.match(r.created_at, /^\d{4}-\d{2}-\d{2}T/);
  db.close();
});
