// QUEUE_MONOTONIC_NO_V1 — номер, однажды выданный, больше не возвращается.
//
// Проверяется обещание регистратуре: удаление услуги не отдаёт её номер
// следующему пациенту и не откатывает линию к единице. И второе, не менее
// важное: у линий, заведённых ДО этой правки, счётчика нет, и они обязаны
// продолжиться с того же места — в клинике прямо сейчас стоит живая очередь.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { issueQueueNumbers } from './queue.js';

const REG = { id: 1, role: 'registrar' };
const DAY = '2026-08-28';

function freshDb() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (1,'r','x','Reg','registrar',1)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active, is_doctor) VALUES (2,'d','x','Др. Азиза','doctor',1,1)").run();
  db.prepare("INSERT INTO services (id, name, price, type) VALUES (1,'Приём',50000,'consultation')").run();
  for (let i = 1; i <= 6; i += 1) {
    db.prepare('INSERT INTO patients (id, full_name) VALUES (?,?)').run(i, 'П' + i);
    db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (?,?,?,'scheduled')").run(i, i, DAY + 'T05:00:00Z');
  }
  return db;
}
const addLine = (db, patient) => db.prepare(
  "INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,1,2,1,50000,50000,'added')")
  .run(patient).lastInsertRowid;
const ticket = (db, patient) => issueQueueNumbers(db, { p_ids: [addLine(db, patient)] }, REG)[0];
const drop = (db, id) => db.prepare('DELETE FROM visit_services WHERE id = ?').run(id);
const counter = (db, key) => {
  const r = db.prepare('SELECT last_no FROM queue_counters WHERE queue_key = ?').get(key);
  return r ? r.last_no : null;
};

test('удалённая услуга НЕ возвращает свой номер следующему пациенту', () => {
  const db = freshDb();
  const a = ticket(db, 1);
  const b = ticket(db, 2);
  assert.equal(a.number, 1);
  assert.equal(b.number, 2);

  drop(db, b.visit_service_id);            // регистратура убрала услугу — строки больше нет
  const c = ticket(db, 3);
  assert.equal(c.number, 3, '№2 уже на руках у пациента, отдавать его второй раз нельзя');
  db.close();
});

test('очередь не начинается заново, даже если удалить её целиком', () => {
  const db = freshDb();
  const issued = [ticket(db, 1), ticket(db, 2), ticket(db, 3)];
  assert.deepEqual(issued.map((t) => t.number), [1, 2, 3]);
  for (const t of issued) drop(db, t.visit_service_id);

  const next = ticket(db, 4);
  assert.equal(next.number, 4, 'три талона розданы — четвёртый обязан быть четвёртым');
  db.close();
});

test('линия БЕЗ счётчика (заведена до правки) продолжается с того же места', () => {
  const db = freshDb();
  const key = 'doc:2:' + DAY;
  // Так выглядит живая очередь на момент выкатки: номера есть, счётчика нет.
  for (const [visit, no] of [[1, 1], [2, 2], [3, 3]]) {
    db.prepare(`INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no)
                VALUES (?,1,2,1,50000,50000,'added',?,?)`).run(visit, key, no);
  }
  assert.equal(counter(db, key), null, 'счётчика для этой линии ещё нет');

  const next = ticket(db, 4);
  assert.equal(next.number, 4, 'пациент у стойки получает следующий номер, а не первый');
  assert.equal(counter(db, key), 4, 'счётчик подхватил линию');
  db.close();
});

test('счётчик не отстаёт, когда пациент переиспользует свой номер', () => {
  const db = freshDb();
  const first = ticket(db, 1);
  const same = ticket(db, 1);              // вторая услуга тому же пациенту в тот же день
  assert.equal(same.number, first.number, 'человек стоит в этой линии один раз');
  assert.equal(counter(db, first.queue_key), first.number);

  drop(db, first.visit_service_id);
  drop(db, same.visit_service_id);
  assert.equal(ticket(db, 2).number, 2, 'номер выбывшего пациента не переиспользуется');
  db.close();
});

test('перепечатка талона по-прежнему не выдаёт новый номер', () => {
  const db = freshDb();
  const line = addLine(db, 1);
  const [a] = issueQueueNumbers(db, { p_ids: [line] }, REG);
  const [b] = issueQueueNumbers(db, { p_ids: [line] }, REG);
  assert.equal(b.number, a.number);
  assert.equal(b.queue_key, a.queue_key);
  assert.equal(counter(db, a.queue_key), a.number, 'перепечатка не сжигает номер');
  db.close();
});

test('разные дни и разные врачи считаются раздельно, как и раньше', () => {
  const db = freshDb();
  assert.equal(ticket(db, 1).number, 1);
  assert.equal(ticket(db, 2).number, 2);
  // Тот же врач, другой день: собственная линия со своей единицей.
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (99,3,'2026-09-03T05:00:00Z','scheduled')").run();
  const other = issueQueueNumbers(db, { p_ids: [addLine(db, 99)] }, REG)[0];
  assert.equal(other.number, 1);
  assert.match(other.queue_key, /2026-09-03$/);
  db.close();
});
