// BED_BOOKING_V1 (mig 112) — бронь койки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Алиева Мадина')").run();
  const ward = db.prepare("INSERT INTO wards (name) VALUES ('201')").run().lastInsertRowid;
  db.prepare("INSERT INTO beds (id, code, ward_id) VALUES (1, '1', ?)").run(ward);
  return { db, ward };
}

test('112: таблица броней на месте', () => {
  const { db } = fresh();
  const cols = db.prepare('PRAGMA table_info(bed_bookings)').all().map((c) => c.name);
  for (const c of ['id', 'patient_id', 'ward_id', 'bed_id', 'whole_ward', 'check_in', 'check_out', 'note', 'status', 'admission_id', 'created_by', 'created_at', 'updated_at']) {
    assert.ok(cols.includes(c), 'нет колонки ' + c);
  }
  db.close();
});

test('112: выезд позже заезда; статусы — только три', () => {
  const { db, ward } = fresh();
  const ins = db.prepare('INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out, status) VALUES (1, ?, 1, ?, ?, ?)');
  ins.run(ward, '2026-11-20', '2026-11-30', 'booked');
  assert.throws(() => ins.run(ward, '2026-11-20', '2026-11-20', 'booked'), /CHECK/);
  assert.throws(() => ins.run(ward, '2026-11-20', '2026-11-19', 'booked'), /CHECK/);
  assert.throws(() => ins.run(ward, '2026-11-20', '2026-11-30', 'pending'), /CHECK/);
  const r = db.prepare('SELECT * FROM bed_bookings').get();
  assert.equal(r.status, 'booked');
  assert.equal(r.whole_ward, 0);
  assert.equal(r.note, '');
  assert.match(r.created_at, /^\d{4}-\d{2}-\d{2}T/);
  db.close();
});

test('112: без пациента, палаты или койки бронь не создать', () => {
  const { db, ward } = fresh();
  assert.throws(() => db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (99, ?, 1, '2026-11-20', '2026-11-30')").run(ward), /FOREIGN KEY/);
  assert.throws(() => db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, ?, 99, '2026-11-20', '2026-11-30')").run(ward), /FOREIGN KEY/);
  db.close();
});
