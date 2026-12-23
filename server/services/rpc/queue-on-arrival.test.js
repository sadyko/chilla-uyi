// QUEUE_ON_ARRIVAL_V1 — талон выдаётся в день приёма, а не при записи.
//
// Обещание регистратуре: кто пришёл первым, тот и первый. Записавшийся неделю
// назад не занимает №1 будущего дня, а получает номер, когда придёт.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { issueQueueNumbers, queueBoard } from './queue.js';

const REG = { id: 1, role: 'registrar' };
const ADMIN = { id: 2, role: 'admin' };

function freshDb() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (1,'r','x','Reg','registrar',1)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (2,'a','x','Admin','admin',1)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active, is_doctor) VALUES (31,'d','x','Врач УЗИ','doctor',1,1)").run();
  db.prepare("INSERT INTO services (id, name, price, type, duration_minutes) VALUES (10,'УЗИ почек',80000,'imaging',5)").run();
  for (let i = 1; i <= 5; i += 1) {
    db.prepare('INSERT INTO patients (id, full_name) VALUES (?,?)').run(i, 'П' + i);
  }
  return db;
}

// Местная полночь нужного дня: время в базе лежит в UTC, и срезом строки день
// считать нельзя (QUEUE_LOCAL_DAY_V1).
const at = (offsetDays, hour = 9) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const ymd = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;

function book(db, patient, when) {
  const v = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (?,31,?,'scheduled')")
    .run(patient, when).lastInsertRowid;
  return db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, scheduled_at) VALUES (?,10,31,1,80000,80000,'added',?)")
    .run(v, when).lastInsertRowid;
}
const stored = (db, id) => db.prepare('SELECT queue_key, queue_no FROM visit_services WHERE id=?').get(id);

test('запись на будущий день талона НЕ получает', () => {
  const db = freshDb();
  const line = book(db, 1, at(2));
  assert.deepEqual(issueQueueNumbers(db, { p_ids: [line] }, REG), [], 'номер принадлежит дню приёма');
  const row = stored(db, line);
  assert.equal(row.queue_no, null);
  assert.equal(row.queue_key, null);
  db.close();
});

test('запись на сегодня талон получает, как и раньше', () => {
  const db = freshDb();
  const [t] = issueQueueNumbers(db, { p_ids: [book(db, 1, at(0))] }, REG);
  assert.equal(t.number, 1);
  assert.match(t.queue_key, /^doc:31:/);
  db.close();
});

test('первым идёт пришедший первым, а не записавшийся первым', () => {
  const db = freshDb();
  // Троих записали заранее на завтра — номеров им не выдали.
  const early = [book(db, 1, at(1, 9)), book(db, 2, at(1, 10)), book(db, 3, at(1, 11))];
  for (const l of early) assert.deepEqual(issueQueueNumbers(db, { p_ids: [l] }, REG), []);

  // Наступило завтра: талон печатают тем, кто пришёл. Порядок прихода — 3, 1.
  const tomorrow = ymd(db, at(1));
  db.prepare("UPDATE visit_services SET scheduled_at = date('now','localtime')||'T05:00:00Z' WHERE id IN (?,?,?)")
    .run(...early);
  db.prepare("UPDATE visits SET visit_date = date('now','localtime')||'T05:00:00Z' WHERE id IN (SELECT visit_id FROM visit_services WHERE id IN (?,?,?))")
    .run(...early);

  const [third] = issueQueueNumbers(db, { p_ids: [early[2]] }, REG);
  const [first] = issueQueueNumbers(db, { p_ids: [early[0]] }, REG);
  assert.equal(third.number, 1, 'пришёл первым — значит первый');
  assert.equal(first.number, 2);
  assert.notEqual(tomorrow, null);
  db.close();
});

test('прошедший день по-прежнему нумеруется (перепечатка старого чека)', () => {
  const db = freshDb();
  const [t] = issueQueueNumbers(db, { p_ids: [book(db, 1, at(-2))] }, REG);
  assert.ok(t && t.number === 1, 'вчерашнее не будущее — номер выдаётся');
  db.close();
});

test('уже выданный талон на будущее перепечатывается как был', () => {
  const db = freshDb();
  const line = book(db, 1, at(3));
  // Талон, выданный до этого правила: бумага на руках, и терять её нельзя.
  db.prepare("UPDATE visit_services SET queue_key='doc:31:2099-01-01', queue_no=7 WHERE id=?").run(line);
  const [t] = issueQueueNumbers(db, { p_ids: [line] }, REG);
  assert.equal(t.number, 7);
  assert.equal(t.queue_key, 'doc:31:2099-01-01');
  db.close();
});

test('доска будущего дня пуста, пока никто не пришёл', () => {
  const db = freshDb();
  issueQueueNumbers(db, { p_ids: [book(db, 1, at(1))] }, REG);
  const day = ymd(db, at(1));
  assert.deepEqual(queueBoard(db, { day }, ADMIN).groups, []);
  db.close();
});

test('сломанная дата не считается будущим и талон получает', () => {
  const db = freshDb();
  // 'no-date' по строковому сравнению больше любой даты — без проверки формата
  // такая строка не получила бы номер никогда.
  db.prepare("INSERT INTO visits (id, patient_id, doctor_id, visit_date, status) VALUES (99,1,31,'не дата','scheduled')").run();
  const line = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (99,10,31,1,0,0,'added')").run().lastInsertRowid;
  const [t] = issueQueueNumbers(db, { p_ids: [line] }, REG);
  assert.equal(t.queue_key, 'doc:31:no-date');
  assert.equal(t.number, 1);
  db.close();
});
