// CALLCENTER_MONEY_V1 — сколько денег принесли заявки колл-центра.
//
// Счёт заявок отвечает на «сколько звонили», деньги — на «сколько заработали».
// Проверяется главное обещание отчёта о деньгах: одна и та же сумма не
// достаётся двум заявкам, а неоплаченный счёт в заслугу не идёт.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { callcenterReport } from './callcenter.js';

const ADMIN = { id: 1, role: 'admin' };
const FROM = '2026-08-01', TO = '2026-08-31';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Админ','admin')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2,'o1','x','Оператор Первый','callcenter')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (3,'o2','x','Оператор Второй','callcenter')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (2,'Второй')").run();
  return db;
}
let seq = 0;
const req = (db, { id, patient = 1, by = 2, source = 'call', at }) =>
  db.prepare("INSERT INTO crm_requests (id, full_name, phone, source, status, patient_id, created_by, created_at) VALUES (?,?,?,?,'came',?,?,?)")
    .run(id, 'Заявка ' + id, '+998900000000', source, patient, by, at);
function paid(db, { patient = 1, amount, at, status = 'paid' }) {
  seq += 1;
  const iid = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, paid_at, created_by)
     VALUES (?,?,1,?,?,?,?,?,?,1)`).run('INV-' + seq, patient, amount, amount, amount, status, at, at).lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,'cash',1,?)").run(iid, amount, at);
  return iid;
}
const byOp = (r) => Object.fromEntries(r.moneyByOperator.map((x) => [x.name, Number(x.amount)]));

test('деньги пациента достаются оператору, который завёл заявку', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  paid(db, { amount: 500000, at: '2026-08-10T12:00:00Z' });
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 500000 });
  db.close();
});

test('две заявки одного пациента не делят одну сумму дважды', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-01T09:00:00Z' });
  req(db, { id: 2, by: 3, at: '2026-08-20T09:00:00Z' });
  // Платёж после ВТОРОЙ заявки — принадлежит ей, а не обеим.
  paid(db, { amount: 500000, at: '2026-08-21T10:00:00Z' });
  // Первый оператор остаётся в отчёте с нулём: он завёл заявку, но денег она не
  // принесла — это факт о его работе, и прятать его нельзя.
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)),
    { 'Оператор Первый': 0, 'Оператор Второй': 500000 });
  db.close();
});

test('платёж ДО заявки ей не засчитывается — она его не приводила', () => {
  const db = seed();
  paid(db, { amount: 700000, at: '2026-08-05T10:00:00Z' });
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 0 });
  db.close();
});

test('неоплаченный счёт в выручку не идёт', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  db.prepare(`INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, created_by)
     VALUES ('INV-U',1,1,900000,900000,0,'unpaid','2026-08-11T10:00:00Z',1)`).run();
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 0 });
  db.close();
});

test('отменённый счёт не считается, даже если по нему были деньги', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  paid(db, { amount: 400000, at: '2026-08-11T10:00:00Z', status: 'void' });
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 0 });
  db.close();
});

// CALLCENTER_MONEY_V2 — было "возврат не увеличивает выручку" (утверждение
// верно, но слабое: возврат и раньше просто выпадал из подсчёта, p.amount > 0
// его отфильтровывал, поэтому полностью возвращённый счёт всё равно считался
// целиком как выручка — это и был баг). Теперь возврат ВЫЧИТАЕТСЯ из суммы
// своей заявки: полный возврат оставляет 0, а не исходную сумму платежа.
test('возврат (отрицательный платёж) вычитается из выручки, а не просто игнорируется', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  const iid = paid(db, { amount: 400000, at: '2026-08-11T10:00:00Z' });
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,'cash',1,?)")
    .run(iid, -400000, '2026-08-12T10:00:00Z');
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 0 });
  db.close();
});

// CALLCENTER_MONEY_V2 — было "деньги, дошедшие позже, остаются их заслугой":
// «дошло» отвечает на вопрос "сколько СЕЙЧАС принёс этот период", а платёж,
// который придёт через месяц, принадлежит уже ДРУГОМУ отчёту — иначе один и
// тот же будущий платёж рисковал попасть сразу в несколько периодов (свой и
// любой более ранний, где заявка уже была). Период теперь ограничивает и
// pay.paid_at, а не только заявки.
test('период ограничивает и ЗАЯВКИ, и сами платежи: оплата в другом месяце в «дошло» этого месяца не входит', () => {
  const db = seed();
  req(db, { id: 1, by: 2, at: '2026-08-25T09:00:00Z' });
  paid(db, { amount: 300000, at: '2026-09-10T10:00:00Z' });   // оплата в следующем месяце
  assert.deepEqual(byOp(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 0 });
  // А заявка ВНЕ периода в отчёт не попадает вовсе.
  assert.deepEqual(byOp(callcenterReport(db, { from: '2026-07-01', to: '2026-07-31' }, ADMIN)), {});
  db.close();
});

test('деньги считаются и по источникам', () => {
  const db = seed();
  req(db, { id: 1, patient: 1, by: 2, source: 'call', at: '2026-08-10T09:00:00Z' });
  req(db, { id: 2, patient: 2, by: 2, source: 'instagram', at: '2026-08-10T09:00:00Z' });
  paid(db, { patient: 1, amount: 100000, at: '2026-08-11T10:00:00Z' });
  paid(db, { patient: 2, amount: 250000, at: '2026-08-11T10:00:00Z' });
  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  const bySrc = Object.fromEntries(r.moneyBySource.map((x) => [x.source, Number(x.amount)]));
  assert.deepEqual(bySrc, { call: 100000, instagram: 250000 });
  db.close();
});

// --- ожидаемая выручка -------------------------------------------------------
// Одной суммы «дошло» мало: 8 млн из ожидаемых 10 и те же 8 из 100 — разная
// работа. Ожидаемое считается по прайсу услуг, ради которых звонили.
const svc = (db, id, name, price) =>
  db.prepare('INSERT INTO services (id, name, price) VALUES (?,?,?)').run(id, name, price);
const line = (db, reqId, serviceId) =>
  db.prepare('INSERT INTO crm_request_services (request_id, service_id) VALUES (?,?)').run(reqId, serviceId);
const expOf = (r) => Object.fromEntries(r.moneyByOperator.map((x) => [x.name, Number(x.expected)]));

test('ожидаемое считается по строкам заявки', () => {
  const db = seed();
  svc(db, 10, 'ОАК', 55000); svc(db, 11, 'Консультация', 180000);
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  line(db, 1, 10); line(db, 1, 11);
  assert.deepEqual(expOf(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 235000 });
  db.close();
});

test('у заявки без строк берётся услуга самой заявки', () => {
  const db = seed();
  svc(db, 10, 'ОАК', 55000);
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  db.prepare('UPDATE crm_requests SET service_id=10 WHERE id=1').run();
  assert.deepEqual(expOf(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 55000 });
  db.close();
});

test('строки заявки перекрывают её собственную услугу, а не складываются с ней', () => {
  const db = seed();
  svc(db, 10, 'ОАК', 55000); svc(db, 11, 'Консультация', 180000);
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  db.prepare('UPDATE crm_requests SET service_id=10 WHERE id=1').run();
  line(db, 1, 11);
  assert.deepEqual(expOf(callcenterReport(db, { from: FROM, to: TO }, ADMIN)), { 'Оператор Первый': 180000 });
  db.close();
});

test('оператор без единого платежа виден с нулём дошедшего, а не пропадает', () => {
  const db = seed();
  svc(db, 10, 'ОАК', 55000);
  req(db, { id: 1, by: 3, at: '2026-08-10T09:00:00Z' });
  line(db, 1, 10);
  const row = callcenterReport(db, { from: FROM, to: TO }, ADMIN).moneyByOperator
    .find((x) => x.name === 'Оператор Второй');
  assert.ok(row, 'иначе провалившийся оператор просто исчезал бы из отчёта');
  assert.equal(Number(row.expected), 55000);
  assert.equal(Number(row.amount), 0);
  db.close();
});

test('ожидалось и дошло стоят рядом в одной строке', () => {
  const db = seed();
  svc(db, 10, 'Услуга', 1000000);
  req(db, { id: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  line(db, 1, 10);
  paid(db, { amount: 250000, at: '2026-08-11T10:00:00Z' });
  const [row] = callcenterReport(db, { from: FROM, to: TO }, ADMIN).moneyByOperator;
  assert.equal(Number(row.expected), 1000000);
  assert.equal(Number(row.amount), 250000);
  db.close();
});
