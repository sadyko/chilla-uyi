// BABY_HOURLY_V1 (mig 108) — почасовой лист наблюдения ребёнка.
//
// Одна запись на госпитализацию, календарный день и час; показатели часа — JSON.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Ребёнок'),(2,'Второй ребёнок')").run();
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES
    (1,1,'therapy','2026-11-06T05:00:00Z','active'),(2,2,'therapy','2026-11-06T05:00:00Z','active')`).run();
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('108: таблица почасового листа на месте', () => {
  const db = fresh();
  const cols = columns(db, 'baby_hourly_obs');
  for (const c of ['id', 'admission_id', 'obs_date', 'hour', 'data', 'recorded_by', 'recorded_at']) {
    assert.ok(cols.includes(c), 'нет колонки ' + c);
  }
  db.close();
});

test('108: одна запись на госпитализацию, день и час', () => {
  const db = fresh();
  const ins = db.prepare("INSERT INTO baby_hourly_obs (admission_id, obs_date, hour, data) VALUES (?, ?, ?, '{}')");
  ins.run(1, '2026-11-06', 8);
  assert.throws(() => ins.run(1, '2026-11-06', 8), /UNIQUE/);
  // Другой час, другой день и другая госпитализация — отдельные записи.
  ins.run(1, '2026-11-06', 9);
  ins.run(1, '2026-11-07', 8);
  ins.run(2, '2026-11-06', 8);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM baby_hourly_obs').get().n, 4);
  db.close();
});

test('108: час — от 0 до 23', () => {
  const db = fresh();
  const ins = db.prepare("INSERT INTO baby_hourly_obs (admission_id, obs_date, hour) VALUES (1, '2026-11-06', ?)");
  ins.run(0);
  ins.run(23);
  assert.throws(() => ins.run(24), /CHECK/);
  assert.throws(() => ins.run(-1), /CHECK/);
  db.close();
});

test('108: запись без госпитализации не создать; время и пустые показатели проставляются сами', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO baby_hourly_obs (admission_id, obs_date, hour) VALUES (99, '2026-11-06', 8)").run(), /FOREIGN KEY/);
  db.prepare("INSERT INTO baby_hourly_obs (admission_id, obs_date, hour) VALUES (1, '2026-11-06', 8)").run();
  const row = db.prepare('SELECT data, recorded_at FROM baby_hourly_obs').get();
  assert.equal(row.data, '{}');
  assert.match(row.recorded_at, /^\d{4}-\d{2}-\d{2}T/);
  db.close();
});
