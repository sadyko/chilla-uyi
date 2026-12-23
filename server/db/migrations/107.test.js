// ADMISSION_FORMS_V1 (mig 107) — документы госпитализации.
//
// Один документ каждого вида на госпитализацию; номер документа — сквозной в
// пределах своего вида, как в бумажном журнале.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Мать'),(2,'Ребёнок')").run();
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES
    (1,2,'therapy','2026-11-06T05:00:00Z','active'),(2,1,'therapy','2026-11-06T05:00:00Z','active')`).run();
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('107: таблица документов на месте', () => {
  const db = fresh();
  const cols = columns(db, 'admission_forms');
  for (const c of ['id', 'admission_id', 'kind', 'doc_no', 'doc_date', 'data', 'created_by', 'updated_by', 'created_at', 'updated_at']) {
    assert.ok(cols.includes(c), 'нет колонки ' + c);
  }
  db.close();
});

test('107: один документ каждого вида на госпитализацию', () => {
  const db = fresh();
  const ins = db.prepare("INSERT INTO admission_forms (admission_id, kind, doc_no, doc_date, data) VALUES (?, ?, ?, '2026-11-06', '{}')");
  ins.run(1, 'baby_status', 1);
  assert.throws(() => ins.run(1, 'baby_status', 2), /UNIQUE/);
  // Другой вид у той же госпитализации и тот же вид у другой — отдельные документы.
  ins.run(1, 'postpartum_check', 1);
  ins.run(2, 'baby_status', 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_forms').get().n, 3);
  db.close();
});

test('107: номер документа не повторяется в пределах вида', () => {
  const db = fresh();
  const ins = db.prepare("INSERT INTO admission_forms (admission_id, kind, doc_no, doc_date, data) VALUES (?, ?, ?, '2026-11-06', '{}')");
  ins.run(1, 'baby_status', 1);
  assert.throws(() => ins.run(2, 'baby_status', 1), /UNIQUE/);
  ins.run(2, 'postpartum_check', 1);   // у другого вида своя нумерация
  db.close();
});

test('107: документ без госпитализации не создать; даты проставляются сами', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO admission_forms (admission_id, kind, doc_no, doc_date) VALUES (99, 'baby_status', 1, '2026-11-06')").run(), /FOREIGN KEY/);
  db.prepare("INSERT INTO admission_forms (admission_id, kind, doc_no, doc_date) VALUES (1, 'baby_status', 1, '2026-11-06')").run();
  const row = db.prepare('SELECT data, created_at, updated_at FROM admission_forms').get();
  assert.equal(row.data, '{}');
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(row.updated_at, /^\d{4}-\d{2}-\d{2}T/);
  db.close();
});
