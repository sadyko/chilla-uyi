// QUEUE_RESERVATION_V1 — the board shows a reserved (booked) ticket distinctly:
// it carries its number, reads as 'booked', is excluded from waiting/serving,
// and exposes its visit_service id(s) so the desk can check the patient in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { queueBoard } from './queue.js';

test('a reserved ticket shows as booked, not waiting or serving, and carries its vs id', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'a','x','admin'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (10,'Прием',50000)").run();
  const day = db.prepare("SELECT date('now','localtime') d").get().d;
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  const vsId = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;

  const { groups } = queueBoard(db, { day }, { id: 1, role: 'admin' });
  const g = groups.find((x) => x.key === key);
  assert.ok(g, 'doctor line present on the board');
  assert.equal(g.booked_count, 1);
  assert.equal(g.waiting_count, 0);
  assert.equal(g.serving_count, 0);
  assert.equal(g.tickets[0].state, 'booked');
  assert.deepEqual(g.tickets[0].vs_ids, [vsId], 'ticket exposes its visit_service id for check-in');
});
