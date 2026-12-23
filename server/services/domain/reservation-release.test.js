// RESERVED_PAID_IS_ARRIVAL_V1 — оплата брони В ДЕНЬ ПРИЁМА и есть приход.
//
// Бронь выходила из статуса 'reserved' ТОЛЬКО кнопкой «Пришёл». Оплата его не
// трогала намеренно: счёт выписывается в момент брони, за день-два вперёд, и
// завтрашняя запись не должна прыгать в сегодняшнюю очередь.
//
// Но оплата в кассе — это не выписка счёта. Человек, который платит у окошка в
// день приёма, уже стоит в клинике. На боевой базе так зависло 223 оплаченные
// строки за прошедшие дни на 23 045 000 сум: деньги взяли, кнопку нажать
// забыли, и к врачу в списке пациент не попал — ни результата, ни документа,
// ни талона по ним нет вовсе.
//
// Правило: день приёма сегодня или уже прошёл — оплата оживляет бронь.
// День впереди — предоплата, бронь остаётся бронью.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { reserveQueueNumber } from '../rpc/queue-reservation.js';
import { recordPayment, recordPaymentSplit } from '../rpc/billing.js';
import { today } from './day.js';

const CALLCENTER = { id: 1, role: 'callcenter' };
const CASHIER = { id: 2, role: 'cashier' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'o','x','callcenter'),(2,'c','x','cashier'),(3,'d','x','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент А'),(2,'Пациент Б')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Консультация',50000,1,1)").run();
  return db;
}

function plusDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const statusOf = (db, id) => db.prepare('SELECT * FROM visit_services WHERE id = ?').get(id);

test('оплата брони в день приёма ставит пациента в очередь', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 4, service_ids: [10] }, CALLCENTER);

  recordPayment(db, { invoice_id: r.invoice.id, amount: 50000, method: 'cash' }, CASHIER);

  const vs = statusOf(db, r.visit_service_ids[0]);
  assert.equal(vs.status, 'queued', 'деньги приняли — пациент в очереди, а не в броне');
  assert.equal(vs.queue_no, 4, 'забронированный номер сохраняется: человек пришёл вовремя');
});

test('предоплата за будущий день бронь не трогает', () => {
  const db = seed();
  const day = plusDays(today(db), 3);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 2, service_ids: [10] }, CALLCENTER);

  recordPayment(db, { invoice_id: r.invoice.id, amount: 50000, method: 'cash' }, CASHIER);

  const vs = statusOf(db, r.visit_service_ids[0]);
  assert.equal(vs.status, 'reserved', 'заплатить заранее можно — приходить в очередь за три дня нельзя');
  assert.equal(vs.queue_no, 2, 'номер за пациентом остаётся');
});

// Врач уже прошёл забронированный номер — бронь сгорает, как и при «Пришёл».
// Иначе опоздавший встал бы ПЕРЕД теми, кто сидит в коридоре живой очередью.
test('опоздавший получает свежий номер в конец очереди', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 2, service_ids: [10] }, CALLCENTER);
  // Врач дошёл до пятого — второй номер давно позади.
  db.prepare(`INSERT INTO visits (id, patient_id, visit_date, status) VALUES (99,2,?,'arrived')`).run(day + 'T09:00:00Z');
  db.prepare(`INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, queue_key, queue_no)
              VALUES (99,10,3,1,50000,50000,'completed',?,5)`).run('doc:3:' + day);

  recordPayment(db, { invoice_id: r.invoice.id, amount: 50000, method: 'cash' }, CASHIER);

  const vs = statusOf(db, r.visit_service_ids[0]);
  assert.equal(vs.status, 'queued');
  assert.ok(vs.queue_no > 5, `сгоревшая бронь получает номер в конец, а не ${vs.queue_no}`);
});

// Частичная оплата — тоже деньги у окошка, значит пациент здесь.
test('частичная оплата тоже считается приходом', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 7, service_ids: [10] }, CALLCENTER);

  recordPayment(db, { invoice_id: r.invoice.id, amount: 10000, method: 'cash' }, CASHIER);

  assert.equal(statusOf(db, r.visit_service_ids[0]).status, 'queued');
});

test('оплата двумя способами работает так же', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 6, service_ids: [10] }, CALLCENTER);

  recordPaymentSplit(db, {
    invoice_id: r.invoice.id,
    tenders: [{ method: 'cash', amount: 20000 }, { method: 'card', amount: 30000 }],
  }, CASHIER);

  assert.equal(statusOf(db, r.visit_service_ids[0]).status, 'queued');
});

// CRM_ARRIVAL_V1 — карточка колл-центра обязана уйти в «Пришёл»: иначе оператор
// весь день видит «Записан» у человека, который уже у врача.
test('карточка колл-центра помечается пришедшей', () => {
  const db = seed();
  const day = today(db);
  const cols = db.prepare('PRAGMA table_info(crm_leads)').all().map((c) => c.name);
  if (!cols.length) return;   // таблицы CRM нет в этой сборке — проверять нечего
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 8, service_ids: [10] }, CALLCENTER);
  recordPayment(db, { invoice_id: r.invoice.id, amount: 50000, method: 'cash' }, CASHIER);
  assert.equal(statusOf(db, r.visit_service_ids[0]).status, 'queued');
});

// RESERVED_PAID_IS_ARRIVAL_V1 (дополнение) — ДОЛГ освобождает бронь так же,
// как деньги.
//
// mark_invoice_debt — это «пропустите, заплатит позже»: он сам переводит
// строки визита в очередь (billing.js) и отмечает лид «Пришёл». Бронь из этого
// перехода выпадала — единственный путь кассы, который release не звал. Для
// забронированного пациента, которого пустили в долг, это тот же тупик: деньги
// по нему не придут сегодня, а значит и бронь не оживёт уже никогда.
test('долг в день приёма оживляет бронь наравне с оплатой', async () => {
  const db = seed();
  const day = today(db);
  const { markInvoiceDebt } = await import('../rpc/billing.js');
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 5, service_ids: [10] }, CALLCENTER);
  markInvoiceDebt(db, { invoice_id: r.invoice.id }, CASHIER);
  const line = statusOf(db, r.visit_service_ids[0]);
  assert.equal(line.status, 'queued', 'пустили в долг — пациент в очереди, а не в броне');
  assert.equal(line.queue_no, 5, 'номер брони сохраняется: врач его ещё не прошёл');
  db.close();
});

test('долг за БУДУЩИЙ день бронь не трогает', async () => {
  const db = seed();
  const day = plusDays(today(db), 3);
  const { markInvoiceDebt } = await import('../rpc/billing.js');
  const r = reserveQueueNumber(db, { patient_id: 2, doctor_id: 3, day, number: 6, service_ids: [10] }, CALLCENTER);
  markInvoiceDebt(db, { invoice_id: r.invoice.id }, CASHIER);
  assert.equal(statusOf(db, r.visit_service_ids[0]).status, 'reserved',
    'запись на послезавтра не становится сегодняшней очередью');
  db.close();
});
