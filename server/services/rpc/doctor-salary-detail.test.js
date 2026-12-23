// DOCTOR_SALARY_DETAIL_V1 — из чего сложился гонорар врача.
//
// В отчёте у врача стоит одна сумма, и на вопрос «за что именно?» ответить было
// нечем. Спор о зарплате без построчной расшифровки не разрешается никак.
//
// Главное, что здесь закрепляется: расшифровка обязана СХОДИТЬСЯ с итогом
// отчёта. Расшифровка, которая не сходится, хуже её отсутствия — она выглядит
// как доказательство и при этом врёт.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runReport, doctorSalaryDetail } from './reports.js';

const admin = { id: 1, role: 'admin', extra_roles: [] };
// Clinic days are LOCAL days (server/services/domain/day.js). A UTC date here made
// these tests fail between 00:00 and 05:00 at UTC+5.
const localYmd = (d = new Date()) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
const today = () => localYmd();

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'a','x','admin','Админ')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (7,'d','x','doctor','Мелиева Наргиза')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (8,'e','x','doctor','Каххоров Сирожиддин')").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (1,'Алиев А.','P-1')").run();
  return db;
}

// Одна оплаченная услуга, выполненная врачом: счёт → позиция → визит-услуга.
let seq = 0;
function paidService(db, { doctorId, name, price, qty = 1, pct = null, fix = null,
                          payerId = null, status = null }) {
  const n = ++seq;
  const serviceId = db.prepare('INSERT INTO services (name, price) VALUES (?,?) RETURNING id').get(name, price).id;
  // DOCTOR_PAY_BASIS_V1 — счёт контрагента выглядит иначе: payer_id заполнен,
  // статус остаётся 'unpaid' (касса такие счета не принимает), paid_amount 0.
  const st = status || (payerId != null ? 'unpaid' : 'paid');
  const paid = st === 'paid' ? price * qty : 0;
  const invId = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, payer_id)
     VALUES (?, 1, ?, 0, ?, ?, ?, ?) RETURNING id`)
    .get('INV-' + n, price * qty, price * qty, paid, st, payerId).id;
  const itemId = db.prepare(
    `INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
     VALUES (?,?,?,?,?,?) RETURNING id`).get(invId, serviceId, name, qty, price, price * qty).id;
  const visitId = db.prepare(
    "INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (1, ?, date('now','localtime'), 'arrived') RETURNING id").get(doctorId).id;
  db.prepare(
    `INSERT INTO visit_services (visit_id, service_id, doctor_id, invoice_item_id, status)
     VALUES (?,?,?,?, 'done')`).run(visitId, serviceId, doctorId, itemId);
  // Ставки живут в двух местах, и отчёт читает оба: таблица doctor_rates знает
  // только процент, а фиксированная сумма за единицу — только в карточке врача
  // (users.service_rates, JSON). Заводим там же, где их заводит приложение.
  if (fix != null) {
    const cur = db.prepare('SELECT service_rates FROM users WHERE id = ?').get(doctorId).service_rates;
    const list = cur ? JSON.parse(cur) : [];
    list.push({ service_id: serviceId, pct: pct == null ? 0 : pct, fix });
    db.prepare('UPDATE users SET service_rates = ? WHERE id = ?').run(JSON.stringify(list), doctorId);
  } else if (pct != null) {
    db.prepare('INSERT INTO doctor_rates (doctor_id, service_id, percent, active) VALUES (?,?,?,1)')
      .run(doctorId, serviceId, pct);
  }
  return { serviceId, itemId };
}

const range = () => ({ from: today(), to: today() });
const salaryRow = (db, name) =>
  runReport(db, { kind: 'doctor_salaries', ...range() }, admin).rows.find((r) => r[0] === name);

test('расшифровка перечисляет услуги, за которые начислено', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Консультация вторичная гинеколога', price: 100000, pct: 50 });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  assert.equal(d.doctor, 'Мелиева Наргиза');
  assert.equal(d.rows.length, 1);
  assert.equal(d.rows[0][3], 'Консультация вторичная гинеколога', 'видно, за ЧТО именно');
  db.close();
});

// То, ради чего расшифровка вообще нужна: она обязана сходиться с отчётом.
test('сумма расшифровки совпадает с гонораром в отчёте', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Консультация', price: 100000, pct: 50 });
  paidService(db, { doctorId: 7, name: 'УЗИ', price: 60000, pct: 30 });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  const reportFee = salaryRow(db, 'Мелиева Наргиза')[5];
  assert.equal(d.total, reportFee, 'расшифровка, не сходящаяся с итогом, хуже её отсутствия');
  assert.equal(d.total, 50000 + 18000);
  db.close();
});

test('в расшифровку не попадают услуги другого врача', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Консультация', price: 100000, pct: 50 });
  paidService(db, { doctorId: 8, name: 'Приём', price: 80000, pct: 50 });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  assert.equal(d.rows.length, 1);
  assert.equal(d.total, 50000);
  db.close();
});

// Неоплаченная услуга гонорара не создаёт — и в расшифровке её быть не должно,
// иначе врач ждёт денег за то, чего клиника не получила.
test('неоплаченные услуги в расшифровку не попадают', () => {
  const db = seed();
  const { itemId } = paidService(db, { doctorId: 7, name: 'Консультация', price: 100000, pct: 50 });
  db.prepare("UPDATE invoices SET status = 'unpaid' WHERE id = (SELECT invoice_id FROM invoice_items WHERE id = ?)").run(itemId);

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  assert.equal(d.rows.length, 0);
  assert.equal(d.total, 0);
  db.close();
});

// «Условие» объясняет, почему две строки с разными суммами начислены по-разному.
test('видно, начислено по проценту или по фиксированной ставке', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Консультация', price: 100000, pct: 50 });
  paidService(db, { doctorId: 7, name: 'Операция', price: 900000, fix: 300000 });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  const terms = d.rows.map((r) => r[6]);
  assert.ok(terms.includes('50%'), terms.join(', '));
  assert.ok(terms.some((t) => String(t).startsWith('фикс.')), terms.join(', '));
  db.close();
});

test('фиксированная ставка считается за количество', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Перевязка', price: 50000, qty: 3, fix: 10000 });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  assert.equal(d.rows[0][4], 3, 'количество видно');
  assert.equal(d.total, 30000, '3 × 10 000');
  assert.equal(d.total, salaryRow(db, 'Мелиева Наргиза')[5]);
  db.close();
});

test('отчёт отдаёт id врача, чтобы было за что зацепить «Детали»', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Консультация', price: 100000, pct: 50 });

  const rep = runReport(db, { kind: 'doctor_salaries', ...range() }, admin);
  assert.equal(rep.row_ids[0], 7);
  assert.equal(rep.row_ids.length, rep.rows.length, 'id по одному на строку, в том же порядке');
  db.close();
});

test('без врача расшифровка не строится', () => {
  const db = seed();
  for (const bad of [undefined, 0, -1, 'x']) {
    assert.throws(() => doctorSalaryDetail(db, { doctor_id: bad, ...range() }, admin), /doctor_id/);
  }
  db.close();
});

// DOCTOR_PAY_BASIS_V1 — корпоратив и госзаказ.
//
// Отчёт отбирал счета по `i.status = 'paid'`, а счёт плательщика до этого
// статуса не доходит никогда: касса его не принимает, расчёт идёт по акту.
// Врачи месяцами работали по корпоративным договорам без начислений, и в
// отчёте это выглядело не как ошибка, а как будто услуг просто не было.
function payer(db, kind, name) {
  return db.prepare('INSERT INTO payers (name, kind) VALUES (?,?) RETURNING id').get(name, kind).id;
}

test('услуга по корпоративному счёту начисляется врачу, хотя счёт не оплачен', () => {
  const db = seed();
  const co = payer(db, 'corporate', 'OOO "Grandpharm"');
  paidService(db, { doctorId: 7, name: 'Консультация кардиолога', price: 200000, pct: 40, payerId: co });

  const row = salaryRow(db, 'Мелиева Наргиза');
  assert.ok(row, 'врач вообще должен появиться в отчёте');
  assert.equal(row[5], 80000, '40% от 200 000 — работа сделана, счёт выставлен контрагенту');
  db.close();
});

test('госзаказ начисляется так же, как корпоратив', () => {
  const db = seed();
  const gov = payer(db, 'government', 'ФМС');
  paidService(db, { doctorId: 7, name: 'Консультация невролога', price: 100000, pct: 50, payerId: gov });
  assert.equal(salaryRow(db, 'Мелиева Наргиза')[5], 50000);
  db.close();
});

// Отменённый счёт контрагента — это НЕ оказанная услуга. В живой базе таких
// 13 штук на 28,3 млн, и начисление по ним было бы грубее исходной ошибки.
test('отменённый и возвращённый счета контрагента врачу не начисляются', () => {
  const db = seed();
  const co = payer(db, 'corporate', '"Cenergo" OOO');
  paidService(db, { doctorId: 7, name: 'Отменённая', price: 500000, pct: 50, payerId: co, status: 'void' });
  paidService(db, { doctorId: 7, name: 'Возврат', price: 500000, pct: 50, payerId: co, status: 'refunded' });
  assert.equal(salaryRow(db, 'Мелиева Наргиза'), undefined, 'начислять не за что');
  db.close();
});

// Владелец просил, чтобы начисленное по неоплаченным счетам было ВИДНО: врачу
// начислено, а клиника денег ещё не получила. Без этой колонки спор по зарплате
// упирается в ручной разбор счетов.
test('неоплаченная контрагентом часть гонорара показана отдельной колонкой', () => {
  const db = seed();
  const co = payer(db, 'corporate', 'OOO "Grandpharm"');
  paidService(db, { doctorId: 7, name: 'Своя касса', price: 100000, pct: 50 });
  paidService(db, { doctorId: 7, name: 'Корпоратив', price: 200000, pct: 50, payerId: co });

  const cols = runReport(db, { kind: 'doctor_salaries', ...range() }, admin).columns;
  assert.equal(cols[6], 'в т.ч. клинике не оплачено');
  const row = salaryRow(db, 'Мелиева Наргиза');
  assert.equal(row[5], 150000, 'весь гонорар');
  assert.equal(row[6], 100000, 'из них по корпоративному счёту');
  db.close();
});

test('у врача без корпоратива колонка пустая, а не нулевая', () => {
  const db = seed();
  paidService(db, { doctorId: 7, name: 'Своя касса', price: 100000, pct: 50 });
  assert.equal(salaryRow(db, 'Мелиева Наргиза')[6], '—');
  db.close();
});

// Расшифровка обязана сходиться со строкой, из которой открыта, — включая
// новую колонку.
test('расшифровка показывает, по каким строкам клиника не получила денег', () => {
  const db = seed();
  const co = payer(db, 'corporate', 'OOO "Grandpharm"');
  paidService(db, { doctorId: 7, name: 'Своя касса', price: 100000, pct: 50 });
  paidService(db, { doctorId: 7, name: 'Корпоратив', price: 200000, pct: 50, payerId: co });

  const d = doctorSalaryDetail(db, { doctor_id: 7, ...range() }, admin);
  assert.equal(d.rows.length, 2);
  const byService = Object.fromEntries(d.rows.map((r) => [r[3], r[8]]));
  assert.equal(byService['Своя касса'], 'оплачен');
  assert.equal(byService['Корпоратив'], 'OOO "Grandpharm" — не оплачен');

  const row = salaryRow(db, 'Мелиева Наргиза');
  assert.equal(d.total, row[5], 'итог расшифровки = гонорар в отчёте');
  assert.equal(d.unsettled, row[6], 'и неоплаченная часть тоже');
  db.close();
});
