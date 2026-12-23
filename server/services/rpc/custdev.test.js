// CUSTDEV_V1 — обзвон пациентов на следующий день после оплаты.
//
// Главное обещание раздела: сегодняшнего пациента в списке нет. Он ещё в
// клинике, звонить ему не о чем, и если это правило держится только на
// интерфейсе — оно не держится.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { custdevBoard, custdevSave, custdevServices, deriveStatus } from './custdev.js';

const ADMIN = { id: 1, role: 'admin' };
const LAB = { id: 5, role: 'lab' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Админ','admin')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (5,'l','x','Лаборант','lab')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (7,'r','x','Регистратор Роза','registrar')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (9,'c','x','Кассир Карим','cashier')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor) VALUES (3,'d','x','Доктор Дилшод','doctor',1)").run();
  db.prepare("INSERT INTO patients (id, full_name, phone, mrn) VALUES (1,'Пациент Первый','+998900000021','P-1')").run();
  db.prepare("INSERT INTO patients (id, full_name, phone, mrn) VALUES (2,'Пациент Второй','+998901112244','P-2')").run();
  seq = 0;
  return db;
}

// Местная полночь дня со сдвигом: время в базе лежит в UTC, и срезом строки
// день считать нельзя — на этом уже обжигались в очереди.
const at = (offsetDays, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const ymd = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;

let seq = 0;
function paid(db, { patient = 1, when, amount = 100000, doctor = 3, registrar = 7, cashier = 9 } = {}) {
  seq += 1;
  const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, branch_id, visit_date, status) VALUES (?,?,1,?,'arrived')")
    .run(patient, doctor, when).lastInsertRowid;
  const iid = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, visit_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, paid_at, created_by)
     VALUES (?,?,?,1,?,?,?,'paid',?,?,?)`).run('INV-' + seq, patient, vid, amount, amount, amount, when, when, registrar).lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,'cash',?,?)")
    .run(iid, amount, cashier, when);
  return { visit: vid, invoice: iid };
}
const names = (r) => r.rows.map((x) => x.patient_name).sort();

test('оплаченный СЕГОДНЯ в обзвон не попадает — пациент ещё в клинике', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(0) });
  assert.deepEqual(custdevBoard(db, {}, ADMIN).rows, []);
  db.close();
});

test('оплаченный вчера появляется на следующий день', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const r = custdevBoard(db, {}, ADMIN);
  assert.deepEqual(names(r), ['Пациент Первый']);
  assert.equal(r.rows[0].status, 'pending', 'без строки в базе карточка «не обзвонён»');
  db.close();
});

test('карточка несёт сумму, врача, кассу и регистратуру', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-2) });
  const [row] = custdevBoard(db, {}, ADMIN).rows;
  assert.equal(row.paid_amount, 100000);
  assert.equal(row.doctor_name, 'Доктор Дилшод');
  assert.equal(row.cashier_name, 'Кассир Карим');
  assert.equal(row.registrar_name, 'Регистратор Роза');
  assert.equal(row.mrn, 'P-1');
  assert.equal(row.phone, '+998900000021');
  db.close();
});

test('несколько счетов за один день — ОДНА карточка с общей суммой', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1, 9), amount: 100000 });
  paid(db, { patient: 1, when: at(-1, 14), amount: 50000 });
  const r = custdevBoard(db, {}, ADMIN);
  assert.equal(r.rows.length, 1, 'звонить человеку трижды за один визит незачем');
  assert.equal(r.rows[0].paid_amount, 150000);
  assert.equal(r.rows[0].invoices_n, 2);
  db.close();
});

test('оплаты в разные дни — разные карточки', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  paid(db, { patient: 1, when: at(-3) });
  assert.equal(custdevBoard(db, {}, ADMIN).rows.length, 2);
  db.close();
});

test('полный возврат убирает пациента из обзвона', () => {
  const db = seed();
  const { invoice } = paid(db, { patient: 1, when: at(-1) });
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,'cash',9,?)")
    .run(invoice, -100000, at(-1, 12));
  assert.deepEqual(custdevBoard(db, {}, ADMIN).rows, [], 'услуги не было — говорить не о чем');
  db.close();
});

test('результат разговора сохраняется и возвращается на доску', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));

  const saved = custdevSave(db, {
    patient_id: 1, paid_day: day,
    rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'no', comment: 'долго ждал',
  }, ADMIN);
  assert.equal(saved.status, 'partial', 'колонка вывелась из ответов, а не выбрана руками');
  assert.ok(saved.called_at, 'звонок состоялся — отметка о нём есть');
  assert.equal(saved.called_by, 1);

  const [row] = custdevBoard(db, {}, ADMIN).rows;
  assert.equal(row.status, 'partial');
  assert.equal(row.rate_doctor, 'no');
  assert.equal(row.comment, 'долго ждал');
  assert.equal(row.called_by_name, 'Админ');
  db.close();
});

test('повторное сохранение правит ту же строку, а не заводит вторую', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  custdevSave(db, { patient_id: 1, paid_day: day, status: 'unreachable' }, ADMIN);
  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'yes' }, ADMIN);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM custdev_calls').get().c, 1);
  const [row] = custdevBoard(db, {}, ADMIN).rows;
  assert.equal(row.status, 'happy');
  assert.equal(row.rate_doctor, 'yes');
  db.close();
});

test('возврат в «не обзвонён» снимает отметку о звонке', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes', rate_cashier: 'na', rate_doctor: 'yes' }, ADMIN);
  const back = custdevSave(db, { patient_id: 1, paid_day: day, status: 'pending' }, ADMIN);
  assert.equal(back.called_at, null);
  assert.equal(back.called_by, null);
  db.close();
});

test('сегодняшний день сохранить нельзя даже в обход интерфейса', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(0) });
  const today = ymd(db, at(0));
  assert.throws(
    () => custdevSave(db, { patient_id: 1, paid_day: today, rate_registry: 'yes' }, ADMIN),
    (e) => e.status === 400 && /следующий день/.test(e.message));
  db.close();
});

test('ответ принимается только один из трёх известных', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  for (const bad of [5, 'доволен', true, 'YES ']) {
    assert.throws(() => custdevSave(db, { patient_id: 1, paid_day: day, rate_doctor: bad, rate_registry: 'yes' }, ADMIN),
      (e) => e.status === 400, String(bad));
  }
  db.close();
});

// --- CUSTDEV_VERDICT_V1 - колонка выводится из ответов ----------------------
test('все довольны - «Доволен», все недовольны - «Недоволен», вперемешку - «Частично»', () => {
  assert.equal(deriveStatus({ rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'yes' }), 'happy');
  assert.equal(deriveStatus({ rate_registry: 'no', rate_cashier: 'no', rate_doctor: 'no' }), 'unhappy');
  assert.equal(deriveStatus({ rate_registry: 'yes', rate_cashier: 'no', rate_doctor: 'yes' }), 'partial');
});

test('«не применимо» не считается недовольством', () => {
  // Пациент сдал анализы и врача не видел: это «Доволен», а не «Частично».
  assert.equal(deriveStatus({ rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'na' }), 'happy');
  assert.equal(deriveStatus({ rate_registry: 'no', rate_cashier: 'na', rate_doctor: 'na' }), 'unhappy');
  // Сказать нечего - статуса нет.
  assert.equal(deriveStatus({ rate_registry: 'na', rate_cashier: 'na', rate_doctor: 'na' }), null);
});

test('карточка переезжает в колонку сама, без выбора статуса', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  const col = () => custdevBoard(db, {}, ADMIN).rows[0].status;

  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'na' }, ADMIN);
  assert.equal(col(), 'happy');
  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes', rate_cashier: 'no', rate_doctor: 'na' }, ADMIN);
  assert.equal(col(), 'partial');
  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'no', rate_cashier: 'no', rate_doctor: 'no' }, ADMIN);
  assert.equal(col(), 'unhappy');
  db.close();
});

test('колонку удовлетворённости нельзя поставить руками', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  for (const st of ['happy', 'partial', 'unhappy']) {
    assert.throws(() => custdevSave(db, { patient_id: 1, paid_day: day, status: st }, ADMIN),
      (e) => e.status === 400 && /считается по ответам/.test(e.message), st);
  }
  db.close();
});

test('три «не применимо» сохранить нельзя - колонку из них не вывести', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  assert.throws(
    () => custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'na', rate_cashier: 'na', rate_doctor: 'na' }, ADMIN),
    (e) => e.status === 400 && /хотя бы одну/.test(e.message));
  db.close();
});

test('«не дозвонились» стирает прежние ответы: разговора не было', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes', rate_cashier: 'yes', rate_doctor: 'yes' }, ADMIN);
  const out = custdevSave(db, { patient_id: 1, paid_day: day, status: 'unreachable' }, ADMIN);
  assert.equal(out.status, 'unreachable');
  assert.equal(out.rate_registry, null);
  assert.equal(out.rate_doctor, null);
  assert.ok(out.called_at, 'попытка дозвона - тоже событие');
  db.close();
});

test('роль без CRM не видит обзвон и не может в нём писать', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  assert.throws(() => custdevBoard(db, {}, LAB), (e) => e.status === 403);
  assert.throws(() => custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes' }, LAB), (e) => e.status === 403);
  db.close();
});

test('уровень «Просмотр» читает доску, но результат не пишет', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  const day = ymd(db, at(-1));
  db.prepare(`UPDATE role_permissions SET permissions =
      json_set(json_insert(permissions,'$.sections[#]','crm'),'$.levels.crm','viewer') WHERE role='lab'`).run();
  const r = custdevBoard(db, {}, LAB);
  assert.equal(r.rows.length, 1);
  assert.equal(r.can_edit, false);
  assert.throws(() => custdevSave(db, { patient_id: 1, paid_day: day, rate_registry: 'yes' }, LAB),
    (e) => e.status === 403 && /только чтение/.test(e.message));
  db.close();
});

test('период считается по дню оплаты и никогда не заходит в сегодня', () => {
  const db = seed();
  paid(db, { patient: 1, when: at(-1) });
  paid(db, { patient: 2, when: at(-40) });
  const yesterday = db.prepare("SELECT date('now','localtime','-1 day') d").get().d;

  assert.deepEqual(names(custdevBoard(db, { period: '30' }, ADMIN)), ['Пациент Первый']);
  assert.deepEqual(names(custdevBoard(db, { period: 'all' }, ADMIN)), ['Пациент Второй', 'Пациент Первый']);
  // «Вчера» — сегодняшняя работа обзвонщика: ровно вчерашние оплаты.
  const y = custdevBoard(db, { period: 'yesterday' }, ADMIN);
  assert.deepEqual(names(y), ['Пациент Первый']);
  assert.equal(y.from, yesterday);
  assert.equal(y.to, yesterday);
  // Верхнюю границу нельзя задвинуть в будущее руками.
  assert.equal(custdevBoard(db, { from: '2020-01-01', to: '2099-01-01' }, ADMIN).to, yesterday);
  db.close();
});

// --- CUSTDEV_SERVICES_V1 — состав оплаченного -------------------------------
// Позицию счёта заводим так же, как биллинг: строка счёта и связанная с ней
// строка услуги визита, у которой свой исполнитель.
function item(db, { invoice, visit, name, total = 50000, qty = 1, doctor = null }) {
  const iid = db.prepare('INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, total) VALUES (?,?,?,?,?)')
    .run(invoice, name, qty, total / qty, total).lastInsertRowid;
  db.prepare(`INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, invoice_item_id)
              VALUES (?,NULL,?,?,?,?,'completed',?)`).run(visit, doctor, qty, total / qty, total, iid);
  return iid;
}

test('окно разговора показывает, что именно пациент оплатил, и кто исполнитель', () => {
  const db = seed();
  const { invoice, visit } = paid(db, { patient: 1, when: at(-1) });
  item(db, { invoice, visit, name: 'УЗИ почек', total: 80000, doctor: 3 });
  item(db, { invoice, visit, name: 'Консультация', total: 60000, doctor: null });

  const list = custdevServices(db, { patient_id: 1, paid_day: ymd(db, at(-1)) }, ADMIN);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'УЗИ почек');
  assert.equal(list[0].total, 80000);
  assert.equal(list[0].doctor_name, 'Доктор Дилшод');
  // Исполнителя в строке нет — подставляется врач визита, а не пустота.
  assert.equal(list[1].doctor_name, 'Доктор Дилшод');
  db.close();
});

test('в состав попадают счета, ОПЛАЧЕННЫЕ в этот день, а не выставленные', () => {
  const db = seed();
  // Счёт выставлен позавчера, оплачен вчера: обзванивают по дню оплаты.
  const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, branch_id, visit_date, status) VALUES (1,3,1,?,'arrived')")
    .run(at(-2)).lastInsertRowid;
  const iid = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, visit_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, paid_at, created_by)
     VALUES ('INV-late',1,?,1,90000,90000,90000,'paid',?,?,7)`).run(vid, at(-2), at(-1)).lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,90000,'cash',9,?)").run(iid, at(-1));
  item(db, { invoice: iid, visit: vid, name: 'Гастроскопия', total: 90000, doctor: 3 });

  const yday = custdevServices(db, { patient_id: 1, paid_day: ymd(db, at(-1)) }, ADMIN);
  assert.deepEqual(yday.map((x) => x.name), ['Гастроскопия']);
  // В дне выставления счёта его нет: там оплаты не было.
  assert.deepEqual(custdevServices(db, { patient_id: 1, paid_day: ymd(db, at(-2)) }, ADMIN), []);
  db.close();
});

test('состав чужого пациента по своим правам не достать', () => {
  const db = seed();
  const { invoice, visit } = paid(db, { patient: 1, when: at(-1) });
  item(db, { invoice, visit, name: 'УЗИ почек' });
  assert.throws(() => custdevServices(db, { patient_id: 1, paid_day: ymd(db, at(-1)) }, LAB),
    (e) => e.status === 403);
  db.close();
});

test('состав требует пациента и корректного дня', () => {
  const db = seed();
  assert.throws(() => custdevServices(db, { paid_day: '2026-08-27' }, ADMIN), (e) => e.status === 400);
  assert.throws(() => custdevServices(db, { patient_id: 1, paid_day: 'вчера' }, ADMIN), (e) => e.status === 400);
  db.close();
});
