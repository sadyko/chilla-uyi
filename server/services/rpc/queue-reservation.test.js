// QUEUE_RESERVATION_V1 — booking a consultation queue number ahead of arrival.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { reservedNumbers, reserveQueueNumber, checkInReserved } from './queue-reservation.js';
import { issueQueueNumbers } from './queue.js';
import { today } from '../domain/day.js';

// Дата НЕ зашита числом. Прежде тут стоял фиксированный день октября, и когда
// он наступил, четыре теста разом покраснели на «cannot reserve a past day»:
// бронь нельзя ставить в прошлое, а дата в файле протухла. Такое падение
// ничего не говорит о коде и только учит не доверять красному прогону.
const DAY = (() => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
})();

test('reserved_numbers lists taken numbers for a doctor+day', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'o','x','callcenter'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (10,'Прием',50000)").run();
  const key = `doc:3:${DAY}`;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(DAY + 'T09:00:00Z');
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,5),(1,10,3,1,50000,50000,'reserved',?,2)").run(key, key);
  const r = reservedNumbers(db, { doctor_id: 3, day: DAY }, { id: 1, role: 'callcenter' });
  assert.equal(r.key, key);
  assert.deepEqual(r.taken, [2, 5]);
});

test('reserved_numbers rejects a disallowed role and bad args', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (3,'d','x','doctor')").run();
  assert.throws(() => reservedNumbers(db, { doctor_id: 3, day: DAY }, { id: 3, role: 'doctor' }), /not allowed|403/i);
  assert.throws(() => reservedNumbers(db, { doctor_id: 0, day: DAY }, { id: 1, role: 'admin' }), /doctor_id/);
  assert.throws(() => reservedNumbers(db, { doctor_id: 3, day: 'nope' }, { id: 1, role: 'admin' }), /day/);
});

// ---- reserve_queue_number (Task 6) ----
function bookSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'o','x','callcenter'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Прием',50000,1,1)").run();
  return db;
}

test('reserve books a number, marks the line reserved, raises an unpaid invoice', () => {
  const db = bookSeed();
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' });
  assert.equal(r.number, 3);
  assert.equal(r.queue_key, `doc:3:${DAY}`);
  const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(r.visit_service_ids[0]);
  assert.equal(vs.status, 'reserved');
  assert.equal(vs.queue_no, 3);
  assert.equal(vs.queue_key, `doc:3:${DAY}`);
  assert.equal(vs.doctor_id, 3);
  assert.ok(r.invoice && r.invoice.total_amount === 50000 && r.invoice.paid_amount === 0);
});

test('reserve refuses a number already taken for that doctor+day', () => {
  const db = bookSeed();
  reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' });
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 2, doctor_id: 3, day: DAY, number: 3, service_ids: [10] }, { id: 1, role: 'callcenter' }),
    /already taken|занят/i
  );
});

test('a disallowed role cannot reserve', () => {
  const db = bookSeed();
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 3, service_ids: [10] }, { id: 3, role: 'doctor' }),
    /not allowed|403/i
  );
});

// ---- check_in_reserved (Task 7) ----
function arriveSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'A'),(2,'B')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Прием',50000,1,1)").run();
  return db;
}

test('check-in keeps the number when the doctor has not passed it', () => {
  const db = arriveSeed();
  const day = today(db);
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  const r = checkInReserved(db, { visit_service_id: vs }, { id: 1, role: 'registrar' });
  assert.equal(r.materialized, true);
  assert.equal(r.number, 3);
  const row = db.prepare('SELECT status, queue_no FROM visit_services WHERE id=?').get(vs);
  assert.equal(row.status, 'added');
  assert.equal(row.queue_no, 3);
});

test('check-in forfeits and re-issues at end when the doctor has passed the slot', () => {
  const db = arriveSeed();
  const day = today(db);
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled'),(2,2,?,'scheduled')").run(day + 'T09:00:00Z', day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  // a walk-in №5 already being served -> doctor is past 3
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (2,10,3,1,50000,50000,'in_progress',?,5)").run(key);
  const r = checkInReserved(db, { visit_service_id: vs }, { id: 1, role: 'registrar' });
  assert.equal(r.materialized, false);
  assert.equal(r.number, 6, 'fresh end number after the served №5');
  const row = db.prepare('SELECT status, queue_no FROM visit_services WHERE id=?').get(vs);
  assert.equal(row.queue_no, 6);
  assert.notEqual(row.status, 'reserved');
});

test('reserve rejects non-consultation services (lab / no-doctor) — scope guard', () => {
  const db = bookSeed();
  // 11 = lab service, 12 = a service that does not require a doctor
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, is_lab, active) VALUES (11,'Анализ',30000,1,1,1)").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (12,'Процедура',20000,0,1)").run();
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 3, service_ids: [11] }, { id: 1, role: 'callcenter' }),
    /not a doctor consultation/i, 'a lab service must not be reservable'
  );
  assert.throws(
    () => reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 4, service_ids: [12] }, { id: 1, role: 'callcenter' }),
    /not a doctor consultation/i, 'a non-doctor service must not be reservable'
  );
  // nothing was booked
  assert.equal(db.prepare("SELECT COUNT(*) n FROM visit_services WHERE status='reserved'").get().n, 0);
});

test('чек печатает бронь: issue_queue_numbers возвращает зарезервированный №, не новый', () => {
  // Печать чека собирает талоны через issue_queue_numbers (receipt-print.js,
  // loadInvoiceQueue): бронь обязана вернуться со СВОИМ номером — ветка
  // перепечатки, а не новая выдача в конец очереди.
  const db = bookSeed();
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: DAY, number: 7, service_ids: [10] }, { id: 1, role: 'callcenter' });
  const tickets = issueQueueNumbers(db, { p_ids: r.visit_service_ids }, { id: 1, role: 'cashier' });
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].number, 7, 'the reserved number, not a fresh one');
  assert.equal(tickets[0].queue_key, `doc:3:${DAY}`);
  const row = db.prepare('SELECT status, queue_no FROM visit_services WHERE id=?').get(r.visit_service_ids[0]);
  assert.equal(row.status, 'reserved', 'printing the cheque must not check the patient in');
  assert.equal(row.queue_no, 7);
});

test('check-in materializes ALL lines of a multi-service reservation (one ticket)', () => {
  const db = arriveSeed();
  const day = today(db);
  const key = 'doc:3:' + day;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  // two consultation lines sharing one reserved number (№3)
  const a = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  const b = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (1,10,3,1,50000,50000,'reserved',?,3)").run(key).lastInsertRowid;
  const r = checkInReserved(db, { visit_service_id: a }, { id: 1, role: 'registrar' });
  assert.equal(r.materialized, true);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(a).status, 'added');
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(b).status, 'added', 'sibling line also materialized');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM visit_services WHERE status='reserved'").get().n, 0);
});

// EASYMED_REVIEW clinical-visits-queue-10 — бронь на услугу типа «Хирургия».
// Бронь её принимает (врач указан, не лаборатория), но issue_queue_numbers
// операции талона не выдаёт и возвращает []. На ветке «врач уже прошёл номер»
// check_in_reserved читал tickets[0].number и падал 500, бронь оставалась
// 'reserved', и пациент не получал ничего. Приход должен пройти — без номера.
test('check-in of a surgery reservation after the doctor passed it succeeds with no ticket', () => {
  const db = bookSeed();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (2,'r','x','registrar')").run();
  db.prepare("INSERT INTO service_types (id, name) VALUES (50,'Хирургия')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, type_id, active) VALUES (20,'Консультация хирурга',80000,1,50,1)").run();
  const day = today(db);   // пациент пришёл в день брони
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 2, service_ids: [20] }, { id: 1, role: 'callcenter' });
  const vsId = r.visit_service_ids[0];
  // Врач уже принимает №3 в этой линии — бронь №2 пройдена.
  const v2 = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (2, ?, 'arrived')").run(day + 'T09:00:00Z').lastInsertRowid;
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no) VALUES (?,10,3,1,50000,50000,'in_progress',?,3)").run(v2, r.queue_key);

  const res = checkInReserved(db, { visit_service_id: vsId }, { id: 2, role: 'registrar' });
  assert.equal(res.materialized, false);
  assert.equal(res.number, null, 'операция идёт по записи — номера очереди нет');
  const row = db.prepare('SELECT status, queue_key, queue_no FROM visit_services WHERE id = ?').get(vsId);
  assert.equal(row.status, 'added', 'бронь снята, строка живая');
  assert.equal(row.queue_no, null);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id = ?').get(r.invoice.visit_id).status, 'arrived', 'приход отмечен');
});
