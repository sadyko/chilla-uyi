// QUEUE_RESERVATION_V1 — a walk-in number must never collide with a number an
// operator reserved in the same doctor line, while the monotonic anti-reuse
// guarantee (QUEUE_MONOTONIC_NO_V1) still holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { issueQueueNumbers } from './queue.js';
import { today } from '../domain/day.js';

function seed(db) {
  // A doctor line keys on doctor_id alone (doc:<id>:<day>), so no service_type
  // is needed — and migrations already seed service_types.id=1.
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO services (id, name, price, type, requires_doctor) VALUES (10,'Прием','50000','consultation',1)").run();
}

test('a walk-in never collides with a reserved number in the doctor line', () => {
  const db = openDb(':memory:'); migrate(db);
  seed(db);
  const day = today(db);
  const key = 'doc:3:' + day;
  // reserved patient holds №3 in doctor 3's line for today
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (100,1,10,3,1,50000,50000,'reserved',?,3)").run(key);
  // a walk-in for the same doctor/day, no number yet
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (2,2,?,'scheduled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (2,10,3,1,50000,50000,'added')").run().lastInsertRowid;

  const [ticket] = issueQueueNumbers(db, { p_ids: [vs] }, { id: 1, role: 'registrar' });
  assert.equal(ticket.queue_key, key);
  assert.notEqual(ticket.number, 3, 'must skip the reserved №3');
  assert.equal(ticket.number, 4, 'liveMax is 3 (reserved), so the walk-in gets 4');
});

test('a walk-in skips a reserved number that sits above the current counter', () => {
  const db = openDb(':memory:'); migrate(db);
  seed(db);
  const day = today(db);
  const key = 'doc:3:' + day;
  // operator reserved a high number (№10); no walk-ins yet
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  db.prepare("INSERT INTO visit_services (id, visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (100,1,10,3,1,50000,50000,'reserved',?,10)").run(key);
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (2,2,?,'scheduled')").run(day + 'T09:00:00Z');
  // liveMax is 10 (the reserved row), so monotonic gives 11 — which is not the reserved 10; still must never equal 10
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (2,10,3,1,50000,50000,'added')").run().lastInsertRowid;
  const [ticket] = issueQueueNumbers(db, { p_ids: [vs] }, { id: 1, role: 'registrar' });
  assert.notEqual(ticket.number, 10, 'must never hand out the reserved №10');
});
