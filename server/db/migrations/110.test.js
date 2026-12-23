// LICENSE_V1 (mig 110) — активация программы: одна строка с кодом установки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };

test('110: таблица license с единственной строкой и случайным кодом установки', () => {
  const db = fresh();
  const rows = db.prepare('SELECT * FROM license').all();
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.id, 1);
  assert.match(r.installation_id, /^[0-9A-F]{8}$/, 'восемь шестнадцатеричных знаков: ' + r.installation_id);
  assert.equal(r.code, null);
  assert.equal(r.valid_until, null);
  assert.equal(r.activated_at, null);
  db.close();
});

test('110: код установки у каждой базы свой', () => {
  const a = fresh(), b = fresh();
  const id = (db) => db.prepare('SELECT installation_id FROM license').get().installation_id;
  assert.notEqual(id(a), id(b));
  a.close(); b.close();
});

test('110: вторую строку не вставить', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO license (id, installation_id) VALUES (2, 'ABCDEF01')").run(), /CHECK|UNIQUE|constraint/i);
  db.close();
});
