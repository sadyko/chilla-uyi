// VISIT_DURATION_FROM_SERVICE_V1 (мигр. 076) — визит занимает столько, сколько
// стоит в каталоге у услуги.
//
// Проверяется обещание расписанию: пятиминутное УЗИ держит пять минут, а не
// полчаса, и время считается по услугам ВРАЧА визита — анализы без врача его
// календарь не занимают.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function db0() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (31,'uzi','x','Врач УЗИ','doctor',1)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (18,'gin','x','Врач Г','doctor',1)").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент')").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes) VALUES (10,'УЗИ почек',80000,5)").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes) VALUES (11,'Приём',60000,30)").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes, is_lab) VALUES (12,'ОАК',30000,15,1)").run();
  return db;
}
const visit = (db, doctor = 31) => db.prepare(
  "INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (1,?, date('now','localtime')||'T09:00:00Z','scheduled')")
  .run(doctor).lastInsertRowid;
const line = (db, vid, service, { doctor = 31, qty = 1 } = {}) => db.prepare(
  "INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,?,?,?,0,0,'added')")
  .run(vid, service, doctor, qty).lastInsertRowid;
const dur = (db, vid) => db.prepare('SELECT duration_minutes d FROM visits WHERE id=?').get(vid).d;

test('пятиминутное УЗИ занимает пять минут, а не тридцать', () => {
  const db = db0();
  const v = visit(db);
  assert.equal(dur(db, v), 30, 'у пустого визита остаётся умолчание столбца');
  line(db, v, 10);
  assert.equal(dur(db, v), 5, 'полчаса на каждое УЗИ — это и есть съеденное расписание');
  db.close();
});

test('две услуги одного врача складываются', () => {
  const db = db0();
  const v = visit(db);
  line(db, v, 10);
  line(db, v, 10);
  assert.equal(dur(db, v), 10);
  db.close();
});

test('количество умножает время', () => {
  const db = db0();
  const v = visit(db);
  line(db, v, 10, { qty: 3 });
  assert.equal(dur(db, v), 15);
  db.close();
});

test('анализы без врача календарь врача НЕ занимают', () => {
  const db = db0();
  const v = visit(db);
  line(db, v, 10);                       // УЗИ у врача 31 — 5 мин
  line(db, v, 12, { doctor: null });     // ОАК без врача — 15 мин, но не его время
  assert.equal(dur(db, v), 5);
  db.close();
});

test('услуга ДРУГОГО врача время этого врача не занимает', () => {
  const db = db0();
  const v = visit(db, 31);
  line(db, v, 10, { doctor: 31 });
  line(db, v, 11, { doctor: 18 });
  assert.equal(dur(db, v), 5);
  db.close();
});

test('услуга, удалённая из каталога, считается по 30 минут', () => {
  const db = db0();
  const v = visit(db);
  // services.duration_minutes объявлен NOT NULL, поэтому «нет длительности»
  // достижимо только через строку без услуги вовсе — так бывает у проживания
  // (ACCOMMODATION_AS_SERVICE_V1) и у услуг, убранных из каталога.
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,NULL,31,1,0,0,'added')").run(v);
  assert.equal(dur(db, v), 30, 'нет данных — не выдумываем короткий слот');
  db.close();
});

test('убрали услугу — время вернулось в расписание', () => {
  const db = db0();
  const v = visit(db);
  const a = line(db, v, 10);
  line(db, v, 10);
  assert.equal(dur(db, v), 10);
  db.prepare('DELETE FROM visit_services WHERE id=?').run(a);
  assert.equal(dur(db, v), 5);
  db.close();
});

test('замена услуги пересчитывает время', () => {
  const db = db0();
  const v = visit(db);
  const l = line(db, v, 10);
  assert.equal(dur(db, v), 5);
  // SVC_CHANGE_V1 — регистратор заменил УЗИ на приём.
  db.prepare('UPDATE visit_services SET service_id=11 WHERE id=?').run(l);
  assert.equal(dur(db, v), 30);
  db.close();
});

test('визит, где у врача не осталось услуг, возвращается к 30 минутам', () => {
  const db = db0();
  const v = visit(db);
  const l = line(db, v, 10);
  db.prepare('DELETE FROM visit_services WHERE id=?').run(l);
  assert.equal(dur(db, v), 30);
  db.close();
});

test('время зажато сверху: ошибка в данных не съедает день целиком', () => {
  const db = db0();
  const v = visit(db);
  line(db, v, 11, { qty: 100 });          // 100 x 30 = 3000 минут
  assert.equal(dur(db, v), 480);
  db.close();
});

test('визит без врача считает услуги без врача', () => {
  const db = db0();
  const v = visit(db, null);
  line(db, v, 12, { doctor: null });
  assert.equal(dur(db, v), 15, 'кабинет/аппарат тоже занят на своё время');
  db.close();
});
