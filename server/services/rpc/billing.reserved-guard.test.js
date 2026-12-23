// QUEUE_RESERVATION_V1 / RESERVED_PAID_IS_ARRIVAL_V1 — что оплата делает с
// бронью, а что не делает.
//
// Прежнее правило было строже: бронь снималась ТОЛЬКО кнопкой «Пришёл», и этот
// файл сторожил, что оплата её не трогает. Правило изменено осознанно, после
// находки на боевой базе: 223 оплаченные строки за прошедшие дни висели в
// 'reserved' на 23 045 000 сум — деньги взяли, кнопку нажать забыли, и к врачу
// в списке пациент не попал. Ни результата, ни документа, ни талона по ним
// нет: через систему услуги не оказывались вовсе.
//
// Что осталось неизменным и проверяется здесь же: ВЫСТАВЛЕНИЕ СЧЁТА бронь не
// снимает. Счёт выписывается в момент брони, за день-два вперёд, и завтрашняя
// запись не должна прыгать в сегодняшнюю очередь.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createInvoiceForVisit, recordPayment } from './billing.js';
import { today } from '../domain/day.js';

function seed(db, day) {
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (1,1,?,'scheduled')").run(day + 'T09:00:00Z');
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Консультация',50000,1)").run();
  return db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (1,10,1,50000,50000,'added')")
    .run().lastInsertRowid;
}

const statusOf = (db, id) => db.prepare('SELECT status FROM visit_services WHERE id=?').get(id).status;

test('выставление счёта бронь не снимает', () => {
  const db = openDb(':memory:'); migrate(db);
  const day = today(db);
  const vsId = seed(db, day);
  // Так и делает reserveQueueNumber: метку ставят ПОСЛЕ счёта.
  createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [vsId] }, { id: 1, role: 'registrar' });
  db.prepare("UPDATE visit_services SET status='reserved', queue_key=?, queue_no=3 WHERE id=?").run('doc:0:' + day, vsId);

  assert.equal(statusOf(db, vsId), 'reserved', 'счёт выписан — бронь на месте');
});

// RESERVED_PAID_IS_ARRIVAL_V1 — деньги у окошка в день приёма и есть приход.
test('оплата в день приёма снимает бронь и ставит в очередь', () => {
  const db = openDb(':memory:'); migrate(db);
  const day = today(db);
  const vsId = seed(db, day);
  const { invoice } = createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [vsId] }, { id: 1, role: 'registrar' });
  db.prepare("UPDATE visit_services SET status='reserved', queue_key=?, queue_no=3 WHERE id=?").run('doc:0:' + day, vsId);

  recordPayment(db, { invoice_id: invoice.id, amount: 50000, method: 'cash' }, { id: 1, role: 'cashier' });

  assert.equal(statusOf(db, vsId), 'queued',
    'пациент заплатил и стоит у окошка — он в очереди, а не в броне');
});

// Предоплата за будущий день — не приход, и очередь того дня трогать нельзя.
test('оплата брони на будущий день оставляет её бронью', () => {
  const db = openDb(':memory:'); migrate(db);
  const future = '2099-01-01';
  const vsId = seed(db, future);
  const { invoice } = createInvoiceForVisit(db, { visit_id: 1, visit_service_ids: [vsId] }, { id: 1, role: 'registrar' });
  db.prepare("UPDATE visit_services SET status='reserved', queue_key=?, queue_no=3 WHERE id=?").run('doc:0:' + future, vsId);

  recordPayment(db, { invoice_id: invoice.id, amount: 50000, method: 'cash' }, { id: 1, role: 'cashier' });

  assert.equal(statusOf(db, vsId), 'reserved', 'заплатить заранее можно, прийти заранее — нет');
});
