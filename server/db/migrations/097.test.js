// VISIT_ARRIVED_V1 (мигр. 097) — визиты тех, кого приняли, получают «Пришёл».
//
// Миграция правит БОЕВЫЕ данные: 8503 визита из 8679. Поэтому проверяется не
// только то, что она что-то меняет, но и каждая граница по отдельности — цена
// ошибки здесь выше обычного: «Пришёл» в карте, где человека не было, уже не
// отличить от правды.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DAY = '2026-10-01';   // заведомо в прошлом относительно даты применения
const FUTURE = '2099-01-01';

// Визиты заводим ДО миграции: она одноразовая и на уже существующих данных.
// Поэтому поднимаем схему, пишем строки, затем прогоняем миграцию руками тем
// же SQL-файлом — так же, как она ляжет на боевую базу.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const SQL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '097_visits_arrived_backfill.sql'), 'utf8');

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Консультация',50000,1)").run();
  return db;
}
let seq = 100;
function visit(db, { day = DAY, status = 'scheduled' } = {}) {
  const id = ++seq;
  db.prepare('INSERT INTO visits (id, patient_id, visit_date, status) VALUES (?,1,?,?)')
    .run(id, day + 'T09:00:00Z', status);
  return id;
}
function line(db, visitId, { status = 'added', queue_no = null } = {}) {
  return db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status, queue_no)
                     VALUES (?,10,1,50000,50000,?,?)`).run(visitId, status, queue_no).lastInsertRowid;
}
function invoice(db, visitId, status) {
  return db.prepare(`INSERT INTO invoices (visit_id, patient_id, subtotal, total_amount, paid_amount, status)
                     VALUES (?,1,50000,50000,0,?)`).run(visitId, status).lastInsertRowid;
}
const run = (db) => db.exec(SQL);
const statusOf = (db, id) => db.prepare('SELECT status FROM visits WHERE id=?').get(id).status;

test('оплаченный счёт — доказательство прихода', () => {
  const db = seed();
  const v = visit(db); invoice(db, v, 'paid');
  run(db);
  assert.equal(statusOf(db, v), 'arrived');
});

test('долг — тоже деньги у окошка', () => {
  const db = seed();
  const v = visit(db); invoice(db, v, 'debt');
  run(db);
  assert.equal(statusOf(db, v), 'arrived');
});

test('оказанная услуга — доказательство прихода даже без счёта', () => {
  const db = seed();
  const v = visit(db); line(db, v, { status: 'completed' });
  run(db);
  assert.equal(statusOf(db, v), 'arrived');
});

test('выданный талон очереди — доказательство прихода', () => {
  const db = seed();
  const v = visit(db); line(db, v, { status: 'queued', queue_no: 7 });
  run(db);
  assert.equal(statusOf(db, v), 'arrived');
});

// Бронь держит номер ЗАРАНЕЕ и приходом не является — иначе вся история
// брони разом стала бы «пришёл», включая тех, кто так и не дошёл.
test('бронь с номером приходом НЕ считается', () => {
  const db = seed();
  const v = visit(db); line(db, v, { status: 'reserved', queue_no: 7 });
  run(db);
  assert.equal(statusOf(db, v), 'scheduled');
});

test('визит без единого следа не трогается', () => {
  const db = seed();
  const v = visit(db); line(db, v, { status: 'added' });
  invoice(db, v, 'unpaid');
  run(db);
  assert.equal(statusOf(db, v), 'scheduled', 'выписанный счёт — ещё не приход');
});

test('будущая запись приходом не становится, сколько бы ни заплатили вперёд', () => {
  const db = seed();
  const v = visit(db, { day: FUTURE }); invoice(db, v, 'paid');
  run(db);
  assert.equal(statusOf(db, v), 'scheduled');
});

// Эти статусы поставил человек сознательно. «Пришёл» поверх них — враньё,
// которое потом не отличить от правды.
test('отменённые и «не пришёл» не переписываются', () => {
  const db = seed();
  const a = visit(db, { status: 'cancelled' }); invoice(db, a, 'paid');
  const b = visit(db, { status: 'no_show' });   invoice(db, b, 'paid');
  run(db);
  assert.equal(statusOf(db, a), 'cancelled');
  assert.equal(statusOf(db, b), 'no_show');
});

test('повторный прогон ничего не меняет', () => {
  const db = seed();
  const v = visit(db); invoice(db, v, 'paid');
  run(db);
  const before = db.prepare("SELECT COUNT(*) n FROM visits WHERE status='arrived'").get().n;
  run(db);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM visits WHERE status='arrived'").get().n, before);
});
