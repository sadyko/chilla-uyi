// VISIT_ARRIVED_V1 — визит становится «Пришёл», когда пациент пришёл.
//
// Статус визита умеет пять значений, и «Пришёл» среди них есть с самой первой
// миграции. Но ставит его ТОЛЬКО человек руками — пилюлей в календаре комнат,
// во входящих заявках и в кабинете врача. Ни приход по брони, ни оплата в кассе
// его не трогали.
//
// Результат на боевой базе: ВСЕ 8691 визитов за всю историю клиники висят в
// статусе 'scheduled'. Ни одного 'arrived', 'no_show' или 'cancelled'. То есть
// поле есть, экраны его показывают, а наполняет его никто.
//
// Правило то же, что у карточки колл-центра (CRM_ARRIVAL_PATHS_V1): приход —
// это приход по брони и деньги у окошка. И та же защита: визит БУДУЩЕГО дня
// приходом не считается, иначе предоплата за послезавтра покажет «Пришёл» у
// человека, которого ещё два дня не будет.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { reserveQueueNumber, checkInReserved } from '../rpc/queue-reservation.js';
import { recordPayment, recordPaymentSplit, markInvoiceDebt, createInvoiceForVisit } from '../rpc/billing.js';
import { today } from './day.js';

const OPERATOR = { id: 1, role: 'callcenter' };
const REGISTRAR = { id: 4, role: 'registrar' };
const CASHIER = { id: 5, role: 'cashier' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'op','x','callcenter'),(3,'doc','x','doctor'),(4,'reg','x','registrar'),(5,'cash','x','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент Бронь')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Консультация',150000,1,1)").run();
  return db;
}

function plusDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const visitOf = (db, vsId) => db.prepare(
  'SELECT v.id, v.status FROM visits v JOIN visit_services vs ON vs.visit_id = v.id WHERE vs.id = ?').get(vsId);

test('оплата брони в день приёма переводит визит в «Пришёл»', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 4, service_ids: [10] }, OPERATOR);
  assert.equal(visitOf(db, r.visit_service_ids[0]).status, 'scheduled', 'бронь — ещё не приход');

  recordPayment(db, { invoice_id: r.invoice.id, amount: 150000, method: 'cash' }, CASHIER);

  assert.equal(visitOf(db, r.visit_service_ids[0]).status, 'arrived',
    'деньги у окошка — пациент здесь');
});

test('кнопка «Пришёл» по брони переводит визит в «Пришёл»', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 5, service_ids: [10] }, OPERATOR);

  checkInReserved(db, { visit_service_id: r.visit_service_ids[0] }, REGISTRAR);

  assert.equal(visitOf(db, r.visit_service_ids[0]).status, 'arrived');
});

test('оплата несколькими способами и долг — тоже приход', () => {
  for (const pay of [
    (db, inv) => recordPaymentSplit(db, { invoice_id: inv, tenders: [{ method: 'cash', amount: 50000 }, { method: 'card', amount: 100000 }] }, CASHIER),
    (db, inv) => markInvoiceDebt(db, { invoice_id: inv }, CASHIER),
  ]) {
    const db = seed();
    const day = today(db);
    const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 6, service_ids: [10] }, OPERATOR);
    pay(db, r.invoice.id);
    assert.equal(visitOf(db, r.visit_service_ids[0]).status, 'arrived');
  }
});

test('предоплата за будущий день визит не трогает', () => {
  const db = seed();
  const future = plusDays(today(db), 3);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day: future, number: 2, service_ids: [10] }, OPERATOR);

  recordPayment(db, { invoice_id: r.invoice.id, amount: 150000, method: 'cash' }, CASHIER);

  assert.equal(visitOf(db, r.visit_service_ids[0]).status, 'scheduled',
    'заплатить заранее можно — прийти заранее нельзя');
});

// Отменённый визит оплатой не воскресает: деньги могли прийти возвратом или
// доплатой по старому счёту, а «Пришёл» поверх «Отменён» — это неправда,
// которую потом никто не распутает.
test('отменённый визит приходом не воскресает', () => {
  const db = seed();
  const day = today(db);
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (70,1,?,'cancelled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (70,10,1,150000,150000,'added')").run().lastInsertRowid;
  const { invoice } = createInvoiceForVisit(db, { visit_id: 70, visit_service_ids: [vs] }, REGISTRAR);

  recordPayment(db, { invoice_id: invoice.id, amount: 150000, method: 'cash' }, CASHIER);

  assert.equal(visitOf(db, vs).status, 'cancelled');
});

// Бесплатная услуга: платежей нет вовсе, значит оплату никто не проводит —
// но пациента уже принимают, услуги ушли в очередь.
test('бесплатная услуга в день приёма тоже означает приход', () => {
  const db = seed();
  const day = today(db);
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (11,'Бесплатная консультация',0,1)").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (71,1,?,'scheduled')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (71,11,1,0,0,'added')").run().lastInsertRowid;

  createInvoiceForVisit(db, { visit_id: 71, visit_service_ids: [vs] }, REGISTRAR);

  assert.equal(visitOf(db, vs).status, 'arrived');
});
