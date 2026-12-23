// CALLCENTER_REVENUE_V1 — сколько денег принесли заявки колл-центра.
//
// Отчёт отвечал, сколько заявок приняли и чем они кончились, но не отвечал на
// главный вопрос владельца: сколько это стоило и сколько принесло.
//
// Связи «заявка → счёт» в базе НЕТ: заявка знает только пациента. Поэтому
// правило приходится выбирать, и выбрано самое узкое из честных:
//
//   деньги, ПОЛУЧЕННЫЕ от пациентов, заведённых по заявкам этого периода,
//   начиная с даты заявки.
//
// Отсюда два ограничения, которые проверяются здесь же: платежи ДО заявки не
// считаются (колл-центр к ним непричастен), а пациент с двумя заявками не
// считается дважды.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { callcenterReport } from './callcenter.js';

const admin = { id: 1, role: 'admin', extra_roles: [] };
const day = (shift = 0) => new Date(Date.now() + shift * 864e5).toISOString().slice(0, 10);
const range = () => ({ from: day(-30), to: day() });

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'a','x','admin','Админ')").run();
  return db;
}

let seq = 0;
const patient = (db, name) =>
  db.prepare('INSERT INTO patients (full_name) VALUES (?) RETURNING id').get(name).id;

// Заявка колл-центра, при желании уже связанная с пациентом.
function request(db, { patientId = null, daysAgo = 1, status = 'came' } = {}) {
  const id = db.prepare(
    `INSERT INTO crm_requests (full_name, phone, source, status, patient_id, created_at)
     VALUES ('Заявка', '998900000000', 'call', ?, ?, datetime('now', ?)) RETURNING id`)
    .get(status, patientId, '-' + daysAgo + ' days').id;
  return id;
}

// Оплаченный счёт пациента на заданную дату.
function paidInvoice(db, patientId, amount, daysAgo = 0, method = 'cash') {
  const n = ++seq;
  const inv = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_at)
     VALUES (?, ?, ?, 0, ?, ?, 'paid', datetime('now', ?)) RETURNING id`)
    .get('INV-' + n, patientId, amount, amount, amount, '-' + daysAgo + ' days').id;
  db.prepare(
    `INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
     VALUES (?,?,?,1, datetime('now', ?))`).run(inv, amount, method, '-' + daysAgo + ' days');
  return inv;
}

const revenue = (db) => callcenterReport(db, range(), admin).kpi.revenue;

test('деньги пациента, заведённого по заявке, попадают в отчёт', () => {
  const db = seed();
  const p = patient(db, 'Алиев');
  request(db, { patientId: p, daysAgo: 5 });
  paidInvoice(db, p, 300000, 3);

  assert.equal(revenue(db), 300000);
  db.close();
});

// Колл-центр не может отвечать за деньги, полученные ДО того, как заявка
// появилась: пациент пришёл сам, и приписывать это стойке — приписывать себе
// чужую работу.
test('оплаты ДО заявки колл-центру не приписываются', () => {
  const db = seed();
  const p = patient(db, 'Алиев');
  paidInvoice(db, p, 900000, 10);   // задолго до заявки
  request(db, { patientId: p, daysAgo: 5 });
  paidInvoice(db, p, 300000, 3);

  assert.equal(revenue(db), 300000, 'считается только то, что после заявки');
  db.close();
});

// Один пациент — две заявки: деньги не должны удвоиться от того, что ему
// позвонили дважды.
test('пациент с двумя заявками не считается дважды', () => {
  const db = seed();
  const p = patient(db, 'Алиев');
  request(db, { patientId: p, daysAgo: 8 });
  request(db, { patientId: p, daysAgo: 4 });
  paidInvoice(db, p, 300000, 2);

  assert.equal(revenue(db), 300000);
  db.close();
});

// Две заявки — считаем от РАННЕЙ: именно она привела пациента, и деньги между
// первым и вторым звонком тоже её заслуга.
test('отсчёт идёт от первой заявки пациента, а не от последней', () => {
  const db = seed();
  const p = patient(db, 'Алиев');
  request(db, { patientId: p, daysAgo: 8 });
  request(db, { patientId: p, daysAgo: 2 });
  paidInvoice(db, p, 500000, 5);   // между двумя заявками

  assert.equal(revenue(db), 500000);
  db.close();
});

test('заявка без пациента денег не приносит', () => {
  const db = seed();
  request(db, { patientId: null, daysAgo: 3, status: 'stopped' });
  assert.equal(revenue(db), 0);
  db.close();
});

test('пациенты вне заявок в сумму не попадают', () => {
  const db = seed();
  const own = patient(db, 'Сам пришёл');
  paidInvoice(db, own, 700000, 2);
  assert.equal(revenue(db), 0);
  db.close();
});

// DEPOSIT_REVENUE_V1 — оплата с кошелька это не приход: деньги клиника
// получила раньше, когда принимала депозит. Иначе одна сумма попала бы в
// выручку колл-центра дважды.
test('оплата кошельком приходом не считается', () => {
  const db = seed();
  const p = patient(db, 'Алиев');
  request(db, { patientId: p, daysAgo: 5 });
  paidInvoice(db, p, 300000, 3, 'wallet');

  assert.equal(revenue(db), 0);
  db.close();
});

test('отчёт отдаёт и число заплативших, и средний чек на заявку', () => {
  const db = seed();
  const a = patient(db, 'А'); const b = patient(db, 'Б');
  request(db, { patientId: a, daysAgo: 5 });
  request(db, { patientId: b, daysAgo: 5 });
  request(db, { patientId: null, daysAgo: 5 });   // третья заявка без пациента
  paidInvoice(db, a, 300000, 2);
  paidInvoice(db, b, 100000, 1);

  const k = callcenterReport(db, range(), admin).kpi;
  assert.equal(k.revenue, 400000);
  assert.equal(k.paying_patients, 2, 'заплатили двое');
  assert.equal(k.revenue_per_request, Math.round(400000 / 3),
    'на заявку — от ВСЕХ заявок периода, включая не давшие денег');
  db.close();
});

test('без заявок отчёт отдаёт нули, а не пустоту', () => {
  const db = seed();
  const k = callcenterReport(db, range(), admin).kpi;
  assert.equal(k.revenue, 0);
  assert.equal(k.paying_patients, 0);
  assert.equal(k.revenue_per_request, 0);
  db.close();
});
