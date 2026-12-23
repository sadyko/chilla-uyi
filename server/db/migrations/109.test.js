// PATIENT_PASSPORT_V1 (mig 109) — паспорт пациента в карте.
//
// Договор с пациентом заполняется его паспортом (серия и номер, кем и когда
// выдан). До этого поле «Паспорт / документ №» в регистрации заполнялось, а
// колонки под него не было — слой записи молча выбрасывал значение.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all();

test('109: у пациента есть серия/номер паспорта и кем выдан; пусто по умолчанию', () => {
  const db = openDb(':memory:'); migrate(db);
  const cols = columns(db, 'patients');
  for (const name of ['passport_number', 'passport_issued_by']) {
    const c = cols.find((x) => x.name === name);
    assert.ok(c, 'нет колонки ' + name);
    assert.equal(c.type, 'TEXT');
    assert.equal(c.notnull, 1, name + ' — NOT NULL, как остальные текстовые поля карты');
    assert.equal(c.dflt_value, "''", name + ' — по умолчанию пустая строка, а не NULL');
  }
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1, 'Алиева Мадина')").run();
  const row = db.prepare('SELECT passport_number, passport_issued_by FROM patients WHERE id = 1').get();
  assert.deepEqual(row, { passport_number: '', passport_issued_by: '' });
  db.close();
});
