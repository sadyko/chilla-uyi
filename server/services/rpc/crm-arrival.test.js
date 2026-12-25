// CRM_ARRIVAL_V1 — лид колл-центра становится «Пришёл», когда пациент реально
// пришёл, а не только когда визит СОЗДАЁТСЯ.
//
// Баг с боевой базы (24.09.2026): оператор забронировал номер, пациент пришёл,
// заплатил — карточка в колл-центре так и осталась «Записан». Лиды 1877/1884/
// 1886 оплачены в этот день, у всех crm_requests.updated_at равен created_at:
// статус не трогал НИКТО.
//
// Почему: единственный, кто ставил 'came', — ensureVisit (visits.js), а при
// брони визит создаётся В ДЕНЬ БРОНИ, за сутки-двое до прихода. На самом приходе
// («Пришёл» → check_in_reserved) и на оплате (record_payment) визит уже есть,
// ensureVisit не зовётся, и лид навсегда остаётся 'scheduled'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { reserveQueueNumber, checkInReserved } from './queue-reservation.js';
import { recordPayment, recordPaymentSplit, markInvoiceDebt, createInvoiceForVisit } from './billing.js';
import { today } from '../domain/day.js';

const OPERATOR = { id: 1, role: 'callcenter' };
const REGISTRAR = { id: 4, role: 'registrar' };
const CASHIER = { id: 5, role: 'cashier' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'op','x','callcenter'),(3,'doc','x','doctor'),(4,'reg','x','registrar'),(5,'cash','x','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент Бронь')").run();
  db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (10,'Консультация гинеколога',150000,1,1)").run();
  return db;
}

// Лид колл-центра в том виде, в каком его оставляет оператор после брони:
// привязан к пациенту, назначен на день приёма, статус «Записан».
function lead(db, day, status = 'scheduled') {
  return db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, patient_id, scheduled_date)
                     VALUES ('Пациент Бронь','+998900000021','call',?,1,?)`)
    .run(status, day).lastInsertRowid;
}
const statusOf = (db, id) => db.prepare('SELECT status FROM crm_requests WHERE id=?').get(id).status;

test('приход по брони («Пришёл») переводит лид колл-центра в «Пришёл»', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 7, service_ids: [10] }, OPERATOR);
  const id = lead(db, day);
  assert.equal(statusOf(db, id), 'scheduled', 'до прихода — «Записан»');

  checkInReserved(db, { visit_service_id: r.visit_service_ids[0] }, REGISTRAR);
  assert.equal(statusOf(db, id), 'came', 'пациент пришёл — карточка обязана уйти в «Пришёл»');
  db.close();
});

test('оплата в кассе тоже означает приход: лид уходит в «Пришёл»', () => {
  const db = seed();
  const day = today(db);
  // Так делают в кассе на практике: деньги приняли, «Пришёл» нажать забыли
  // (боевой случай — лид 1884: оплата есть, строка так и осталась 'reserved').
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 8, service_ids: [10] }, OPERATOR);
  const id = lead(db, day);
  recordPayment(db, { invoice_id: r.invoice.id, amount: 150000, method: 'cash' }, CASHIER);
  assert.equal(statusOf(db, id), 'came');
  db.close();
});

test('лид на БУДУЩИЙ день приход сегодня не закрывает (CRM_FUTURE_LEAD_V2)', () => {
  const db = seed();
  const day = today(db);
  const later = new Date(Date.parse(day + 'T00:00:00Z') + 30 * 86400000).toISOString().slice(0, 10);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 9, service_ids: [10] }, OPERATOR);
  const future = lead(db, later);
  checkInReserved(db, { visit_service_id: r.visit_service_ids[0] }, REGISTRAR);
  assert.equal(statusOf(db, future), 'scheduled', 'запись на следующий месяц не считается состоявшейся');
  db.close();
});

test('закрытые лиды приход не трогает', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 11, service_ids: [10] }, OPERATOR);
  const dead = lead(db, day, 'not_qualified');
  checkInReserved(db, { visit_service_id: r.visit_service_ids[0] }, REGISTRAR);
  assert.equal(statusOf(db, dead), 'not_qualified', 'нецелевой лид не воскресает от прихода по другому поводу');
  db.close();
});

// CRM_ARRIVAL_PATHS_V1 — приход в кассе бывает не только «одной суммой
// наличными». На боевой базе 88 лидов висели в живых статусах при оплаченном
// счёте, и разбор показал три дыры: оплата несколькими способами, «оставить как
// долг» и БЕСПЛАТНАЯ услуга (счёт на ноль платежей не порождает вовсе — 36
// случаев из 88). Во всех трёх пациент стоит у окошка, а карточка оператора
// говорит «Записан».

test('оплата несколькими способами тоже означает приход', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 3, service_ids: [10] }, OPERATOR);
  const id = lead(db, day);

  recordPaymentSplit(db, {
    invoice_id: r.invoice.id,
    tenders: [{ method: 'cash', amount: 50000 }, { method: 'card', amount: 100000 }],
  }, CASHIER);

  assert.equal(statusOf(db, id), 'came', 'часть наличными, часть картой — человек всё равно здесь');
});

// Отдельно от брони: у обычного счёта (пациент пришёл без записи) своего
// снятия брони нет, и если сплит не зовёт правило прихода — лид висит.
test('оплата несколькими способами по ОБЫЧНОМУ счёту тоже означает приход', () => {
  const db = seed();
  const day = today(db);
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (60,1,?,'arrived')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (60,10,1,150000,150000,'added')").run().lastInsertRowid;
  const { invoice } = createInvoiceForVisit(db, { visit_id: 60, visit_service_ids: [vs] }, REGISTRAR);
  const id = lead(db, day);

  recordPaymentSplit(db, {
    invoice_id: invoice.id,
    tenders: [{ method: 'cash', amount: 50000 }, { method: 'card', amount: 100000 }],
  }, CASHIER);

  assert.equal(statusOf(db, id), 'came');
});

test('«оставить как долг» тоже означает приход', () => {
  const db = seed();
  const day = today(db);
  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 4, service_ids: [10] }, OPERATOR);
  const id = lead(db, day);

  markInvoiceDebt(db, { invoice_id: r.invoice.id }, CASHIER);

  assert.equal(statusOf(db, id), 'came',
    'услуги освободили в очередь — значит пациент у окошка, просто заплатит позже');
});

// Бесплатная услуга — самая частая дыра: платежей нет, значит record_payment
// не зовётся никогда, и прежде карточка не двигалась ничем.
test('бесплатная услуга в день приёма закрывает лид', () => {
  const db = seed();
  const day = today(db);
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (11,'Бесплатная консультация',0,1)").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (50,1,?,'arrived')").run(day + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (50,11,1,0,0,'added')").run().lastInsertRowid;
  const id = lead(db, day);

  createInvoiceForVisit(db, { visit_id: 50, visit_service_ids: [vs] }, REGISTRAR);

  assert.equal(statusOf(db, id), 'came', 'бесплатно — не значит «не приходил»');
});

// Но счёт, выписанный ЗАРАНЕЕ (бронь на послезавтра), приходом не является:
// иначе оператор увидит «Пришёл» у человека, которого ещё два дня не будет.
test('бесплатная услуга на будущий день лид не закрывает', () => {
  const db = seed();
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 2);
  const future = d.toISOString().slice(0, 10);
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (11,'Бесплатная консультация',0,1)").run();
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, status) VALUES (51,1,?,'scheduled')").run(future + 'T09:00:00Z');
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (51,11,1,0,0,'added')").run().lastInsertRowid;
  const id = lead(db, future);

  createInvoiceForVisit(db, { visit_id: 51, visit_service_ids: [vs] }, REGISTRAR);

  assert.equal(statusOf(db, id), 'scheduled', 'счёт выписан заранее — приход ещё не состоялся');
});

// EASYMED_REVIEW clinical-visits-queue-4 — бронь номера на будущий день открывает
// визит заранее (ensureVisit), и лид тут же уходил в «Пришёл»: за три дня до
// прихода оператор видел состоявшийся приход, а неявку потом не отрабатывал никто.
test('бронь на день вперёд лид колл-центра не закрывает', () => {
  const db = seed();
  const day = new Date(Date.parse(today(db) + 'T00:00:00Z') + 3 * 86400000).toISOString().slice(0, 10);
  const id = lead(db, day);
  const walkIn = lead(db, null, 'in_process');

  const r = reserveQueueNumber(db, { patient_id: 1, doctor_id: 3, day, number: 5, service_ids: [10] }, OPERATOR);
  assert.ok(r.invoice, 'бронь прошла');
  assert.equal(statusOf(db, id), 'scheduled', 'пациента ещё три дня не будет — «Записан», а не «Пришёл»');
  assert.equal(statusOf(db, walkIn), 'in_process', 'лид без даты бронь вперёд тоже не закрывает');
  db.close();
});
