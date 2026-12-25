// server/services/rpc/medreps.test.js
// MEDREPS_V1 — «Медпредставители»: закрепление врачей и цифры за период.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { medrepBoard, medrepAssignDoctor, medrepDoctorActivity, doctorActivityStatus, medrepDoctorDetail, medrepInternalReferrals } from './medreps.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 9, role: 'admin' };
const P = { from: '2026-10-01', to: '2026-10-31' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, phone, is_active, extra_roles) VALUES
    (1,'r1','x','medrep','Иванов Рэп','900000021',1,'[]'),
    (2,'r2','x','medrep','Петров Рэп','901112244',1,'[]'),
    (3,'old','x','medrep','Уволен','901112255',0,'[]'),
    (4,'d','x','doctor','Врач','',1,'[]'),
    (5,'mix','x','registrar','Совместитель','',1,'["medrep"]'),
    (9,'adm','x','admin','Админ','',1,'[]')`).run();
  db.prepare(`INSERT INTO referral_sources (id, name, active, created_by_user_id) VALUES
    (1,'Др. Алиев',1,1),(2,'Др. Бобоев',1,NULL),(3,'Др. Валиев',0,NULL)`).run();
  db.prepare("INSERT INTO patients (id, full_name, referral_source_id) VALUES (1,'Пациент А',1),(2,'Пациент Б',NULL),(3,'Пациент В',NULL)").run();
  return db;
}

function visit(db, id, patient, src, date, status = 'arrived') {
  db.prepare('INSERT INTO visits (id, patient_id, visit_date, status, referral_source_id) VALUES (?,?,?,?,?)').run(id, patient, date, status, src);
}
function pay(db, invId, visitId, patient, amount, paidAt, method = 'cash', invStatus = 'paid') {
  db.prepare("INSERT OR IGNORE INTO invoices (id, invoice_number, visit_id, patient_id, total_amount, status) VALUES (?,?,?,?,?,?)")
    .run(invId, 'INV-' + invId, visitId, patient, amount, invStatus);
  db.prepare('INSERT INTO payments (invoice_id, amount, method, paid_at) VALUES (?,?,?,?)').run(invId, amount, method, paidAt);
}

test('миграция 105: врач, заведённый представителем, сразу закреплён за ним', () => {
  const db = seed();   // врач 1 заведён представителем 1, врач 2 — админкой
  const sql = fs.readFileSync(new URL('../../db/migrations/105_medrep_doctors.sql', import.meta.url), 'utf8');
  db.exec(sql.slice(sql.indexOf('UPDATE referral_sources'), sql.indexOf('CREATE INDEX')));
  const rep = (id) => db.prepare('SELECT medrep_user_id FROM referral_sources WHERE id = ?').get(id).medrep_user_id;
  assert.equal(rep(1), 1);
  assert.equal(rep(2), null);
});

test('доступ: админ — да; врач без выданного раздела — нет', () => {
  const db = seed();
  assert.ok(medrepBoard(db, P, ADMIN));
  assert.throws(() => medrepBoard(db, P, { id: 4, role: 'doctor' }), /Реферирование/);
  assert.throws(() => medrepAssignDoctor(db, { referral_source_id: 2, user_id: 1 }, { id: 4, role: 'doctor' }), /редактирование/);
});

test('доступ через «Настройки → Роли»: просмотр открывает доску, но не закрепление', () => {
  const db = seed();
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?')
    .run(JSON.stringify({ sections: ['medreps'], levels: { medreps: 'viewer' } }), 'doctor');
  assert.ok(medrepBoard(db, P, { id: 4, role: 'doctor' }));
  assert.throws(() => medrepAssignDoctor(db, { referral_source_id: 2, user_id: 1 }, { id: 4, role: 'doctor' }), /редактирование/);
});

test('закрепление: только за действующим представителем; null снимает', () => {
  const db = seed();
  assert.deepEqual(medrepAssignDoctor(db, { referral_source_id: 2, user_id: 2 }, ADMIN), { referral_source_id: 2, medrep_user_id: 2 });
  assert.throws(() => medrepAssignDoctor(db, { referral_source_id: 2, user_id: 4 }, ADMIN), /не медпредставитель/);
  assert.throws(() => medrepAssignDoctor(db, { referral_source_id: 2, user_id: 3 }, ADMIN), /деактивирован/);
  assert.throws(() => medrepAssignDoctor(db, { referral_source_id: 99, user_id: 2 }, ADMIN), /не найден/);
  // дополнительная роль тоже считается
  assert.equal(medrepAssignDoctor(db, { referral_source_id: 3, user_id: 5 }, ADMIN).medrep_user_id, 5);
  assert.equal(medrepAssignDoctor(db, { referral_source_id: 2, user_id: null }, ADMIN).medrep_user_id, null);
});

test('доска: визиты, пациенты и деньги по врачу и по представителю', () => {
  const db = seed();
  medrepAssignDoctor(db, { referral_source_id: 1, user_id: 1 }, ADMIN);
  medrepAssignDoctor(db, { referral_source_id: 2, user_id: 1 }, ADMIN);

  visit(db, 1, 1, null, '2026-10-05T09:00:00Z');        // источник из карты пациента → врач 1
  visit(db, 2, 2, 1, '2026-10-06T09:00:00Z');           // источник визита → врач 1
  visit(db, 3, 2, 2, '2026-10-07T09:00:00Z');           // тот же пациент через врача 2 (тот же представитель)
  visit(db, 4, 3, 2, '2026-10-08T09:00:00Z', 'scheduled');   // не пришёл — не считается
  visit(db, 5, 3, 1, '2026-09-20T09:00:00Z');           // вне периода

  pay(db, 1, 1, 1, 100000, '2026-10-05T10:00:00Z');
  pay(db, 2, 2, 2, 50000, '2026-10-06T10:00:00Z');
  pay(db, 2, 2, 2, -10000, '2026-10-09T10:00:00Z');                     // возврат вычитается
  pay(db, 3, 3, 2, 70000, '2026-10-07T10:00:00Z', 'wallet');            // кошелёк не новые деньги
  pay(db, 4, 3, 2, 30000, '2026-10-07T10:00:00Z', 'cash', 'void');      // отменённый счёт

  const b = medrepBoard(db, P, ADMIN);
  const d1 = b.doctors.find((d) => d.id === 1);
  assert.equal(d1.visits, 2);
  assert.equal(d1.patients, 2);
  assert.equal(d1.money, 140000);
  const d2 = b.doctors.find((d) => d.id === 2);
  assert.equal(d2.visits, 1);
  assert.equal(d2.money, 0);

  const r1 = b.reps.find((r) => r.id === 1);
  assert.equal(r1.doctors, 2);
  assert.equal(r1.working_doctors, 2);
  assert.equal(r1.visits, 3);
  assert.equal(r1.patients, 2, 'пациент от двух врачей одного представителя — один пациент');
  assert.equal(r1.money, 140000);

  assert.equal(b.unassigned.doctors, 1);   // врач 3
  assert.equal(b.unassigned.visits, 0);
  assert.ok(b.reps.some((r) => r.id === 5), 'совместитель с доп. ролью — в списке');
  assert.equal(b.reps.at(-1).is_active, false, 'деактивированные — в конце');
});

test('закрепление за бывшим представителем показывается как «без представителя»', () => {
  const db = seed();
  db.prepare('UPDATE referral_sources SET medrep_user_id = 4 WHERE id = 2').run();
  visit(db, 1, 2, 2, '2026-10-05T09:00:00Z');
  const b = medrepBoard(db, P, ADMIN);
  assert.equal(b.doctors.find((d) => d.id === 2).medrep_user_id, null);
  assert.equal(b.unassigned.patients, 1);
});

test('период: неверные даты отклоняются', () => {
  const db = seed();
  assert.throws(() => medrepBoard(db, { from: '2026-10-31', to: '2026-10-01' }, ADMIN), /after/);
  assert.throws(() => medrepBoard(db, { from: 'вчера' }, ADMIN), /YYYY/);
});

test('активность: статус по окну и прошлому окну', () => {
  assert.equal(doctorActivityStatus(0, 0, 0), 'never');
  assert.equal(doctorActivityStatus(0, 3, 5), 'passive');
  assert.equal(doctorActivityStatus(2, 4, 9), 'falling');
  assert.equal(doctorActivityStatus(3, 4, 9), 'active');
  assert.equal(doctorActivityStatus(1, 0, 1), 'active');
});

test('активность: врачи по окну 30 дней', () => {
  const db = seed();
  const t = today(db);
  const ago = (n) => db.prepare('SELECT date(?, ?) AS d').get(t, `-${n} days`).d + 'T09:00:00Z';
  // врач 1: 1 пациент сейчас, 3 в прошлом окне → «затихает»
  visit(db, 1, 1, 1, ago(2));
  visit(db, 2, 1, 1, ago(40)); visit(db, 3, 2, 1, ago(45)); visit(db, 4, 3, 1, ago(50));
  // врач 2: только давно → «пассивный»
  visit(db, 5, 2, 2, ago(100));
  const r = medrepDoctorActivity(db, { window: 30 }, ADMIN);
  const d = (id) => r.rows.find((x) => x.id === id);
  assert.equal(d(1).status, 'falling');
  assert.equal(d(1).cur, 1);
  assert.equal(d(1).prev, 3);
  assert.equal(d(1).days_since, 2);
  assert.equal(d(2).status, 'passive');
  assert.equal(d(2).days_since, 100);
  assert.equal(r.rows.find((x) => x.id === 3), undefined, 'неактивные источники не показываются');
  assert.deepEqual(r.summary, { active: 0, falling: 1, passive: 1, never: 0 });
  assert.throws(() => medrepDoctorActivity(db, {}, { id: 4, role: 'doctor' }), /Реферирование/);
});

test('подробно по врачу: итоги, месяцы, услуги, визиты', () => {
  const db = seed();
  const t = today(db);
  const ago = (n) => db.prepare('SELECT date(?, ?) AS d').get(t, `-${n} days`).d + 'T09:00:00Z';
  db.prepare("INSERT INTO services (id, name, price) VALUES (1,'УЗИ',100),(2,'Анализ крови',50)").run();
  visit(db, 1, 1, null, ago(1));          // пациент 1 через карту
  visit(db, 2, 1, 1, ago(40));            // он же повторно
  visit(db, 3, 2, 1, ago(5));
  visit(db, 4, 3, 1, ago(3), 'scheduled');   // не пришёл — не считается
  for (const [v, s] of [[1, 1], [1, 2], [2, 1], [3, 1]]) db.prepare('INSERT INTO visit_services (visit_id, service_id) VALUES (?,?)').run(v, s);
  pay(db, 1, 1, 1, 150, ago(1));
  pay(db, 2, 3, 2, 100, ago(5), 'wallet');   // кошелёк не считается

  const d = medrepDoctorDetail(db, { id: 1 }, ADMIN);
  assert.equal(d.doctor.name, 'Др. Алиев');
  assert.deepEqual([d.totals.visits, d.totals.patients, d.totals.returning, d.totals.paid], [3, 2, 1, 150]);
  assert.equal(d.months.length, 12);
  assert.equal(d.months.reduce((s, m) => s + m.visits, 0), 3);
  assert.deepEqual(d.top_services[0], { name: 'УЗИ', qty: 3, patients: 2 });
  assert.equal(d.visits[0].id, 1, 'свежие сверху');
  assert.deepEqual(d.visits[0].services.map((s) => s.name), ['УЗИ', 'Анализ крови']);
  assert.throws(() => medrepDoctorDetail(db, { id: 99 }, ADMIN), /не найден/);
  assert.throws(() => medrepDoctorDetail(db, { id: 1 }, { id: 4, role: 'doctor' }), /Реферирование/);
});

// INTERNAL_REFERRALS_V1 — «Внутренние врачи»: рекомендации врачей клиники.
test('внутренние направления: счёт по статусам и вознаграждение только за выполненные', () => {
  const db = seed();
  db.prepare("UPDATE users SET is_doctor = 1, specialty = 'Терапевт', referral_rates = ? WHERE id = 4")
    .run(JSON.stringify([{ service_id: 2, fixed: 5000 }]));
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name, is_active, is_doctor) VALUES (6,'d2','x','doctor','Тихий врач',1,1)").run();
  db.prepare("INSERT INTO services (id, name, price, type_id) VALUES (1,'УЗИ',100000,3),(2,'МРТ',400000,6),(3,'Анализ',50000,NULL)").run();
  db.prepare("INSERT INTO referral_rewards (name, percent, active, is_default, group_rates) VALUES ('Стандарт', 5, 1, 1, ?)")
    .run(JSON.stringify({ 3: 20, 6: { k: 'fix', v: 70000 } }));
  const rec = db.prepare('INSERT INTO recommended_services (patient_id, service_id, recommended_by, status, created_at) VALUES (?,?,?,?,?)');
  rec.run(1, 1, 4, 'done', '2026-10-05T08:00:00Z');       // группа 3 → 20% от 100 000
  rec.run(2, 2, 4, 'done', '2026-10-06T08:00:00Z');       // ставка врача → фикс 5 000
  rec.run(2, 3, 4, 'pending', '2026-10-07T08:00:00Z');    // не выполнено → 0
  rec.run(3, 1, 4, 'cancelled', '2026-10-08T08:00:00Z');
  rec.run(1, 1, 4, 'done', '2026-09-05T08:00:00Z');       // вне периода
  // EASYMED_REVIEW crm-marketing-medreps-4 — «выполнено» = услуга заведена в визит и
  // оплачена: у каждого выполненного направления своя оплаченная строка счёта.
  billed(db, { patient: 1, service: 1, amount: 100000, at: '2026-09-06T09:00:00Z' });
  billed(db, { patient: 1, service: 1, amount: 100000, at: '2026-10-05T09:00:00Z' });
  billed(db, { patient: 2, service: 2, amount: 400000, at: '2026-10-06T09:00:00Z' });

  const r = medrepInternalReferrals(db, P, ADMIN);
  const doc = r.rows.find((x) => x.id === 4);
  assert.equal(doc.total, 4);
  assert.equal(doc.done, 2);
  assert.equal(doc.pending, 1);
  assert.equal(doc.cancelled, 1);
  assert.equal(doc.patients, 3);
  assert.equal(doc.done_sum, 500000);
  assert.equal(doc.reward, 20000 + 5000);
  assert.equal(doc.items.length, 4);
  // Врач без направлений виден — с нулями.
  const quiet = r.rows.find((x) => x.id === 6);
  assert.equal(quiet.total, 0);
  assert.equal(r.summary.doctors, 1);
  assert.equal(r.summary.reward, 25000);
  assert.throws(() => medrepInternalReferrals(db, P, { id: 4, role: 'doctor' }), /Реферирование/);
});

test('внутренние направления: фикс-ставка группы у стандарта платится суммой', () => {
  const db = seed();
  db.prepare("UPDATE users SET is_doctor = 1 WHERE id = 4").run();
  db.prepare("INSERT INTO services (id, name, price, type_id) VALUES (2,'МРТ',400000,6)").run();
  db.prepare("INSERT INTO referral_rewards (name, percent, active, is_default, group_rates) VALUES ('Стандарт', 5, 1, 1, ?)")
    .run(JSON.stringify({ 6: { k: 'fix', v: 70000 } }));
  db.prepare("INSERT INTO recommended_services (patient_id, service_id, recommended_by, status, created_at) VALUES (1,2,4,'done','2026-10-05T08:00:00Z')").run();
  billed(db, { patient: 1, service: 2, amount: 400000, at: '2026-10-05T09:00:00Z' });   // crm-marketing-medreps-4: оплачено
  assert.equal(medrepInternalReferrals(db, P, ADMIN).rows.find((x) => x.id === 4).reward, 70000);
});

// EASYMED_REVIEW crm-marketing-medreps-4 — вознаграждение за внутреннее
// направление считалось как «цена из каталога СЕЙЧАС × ставка» для любой строки
// recommended_services со статусом 'done'. Ни визита, ни счёта, ни оплаты за этим
// не стояло: статус 'done' врач может записать сам через /api/db, отменённый или
// со скидкой счёт платился полностью, а новая цена в каталоге меняла уже
// выплаченный прошлый период. Теперь база — ОПЛАЧЕННАЯ строка счёта этой услуги
// у этого пациента, заведённая в визит после рекомендации: сумма строки после
// скидки, на момент выставления счёта.
function seedInternal() {
  const db = seed();
  db.prepare("UPDATE users SET is_doctor = 1, specialty = 'Терапевт' WHERE id = 4").run();
  db.prepare("INSERT INTO services (id, name, price, type_id) VALUES (2,'МРТ',2000000,NULL)").run();
  db.prepare("INSERT INTO referral_rewards (name, percent, active, is_default) VALUES ('Стандарт', 10, 1, 1)").run();
  return db;
}
const recommend = (db, { patient = 1, service = 2, status = 'done', at = '2026-10-05T08:00:00Z' } = {}) =>
  db.prepare('INSERT INTO recommended_services (patient_id, service_id, recommended_by, status, created_at) VALUES (?,?,4,?,?)')
    .run(patient, service, status, at).lastInsertRowid;
// Визит пациента с этой услугой и строка счёта, к которой её привязала касса.
function billed(db, { patient = 1, service = 2, amount = 2000000, discount = 0, status = 'paid', payerId = null, at = '2026-10-06T09:00:00Z' } = {}) {
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (?,?,'arrived')").run(patient, at).lastInsertRowid;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, visit_id, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_at, paid_at, payer_id)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('INV-V' + vid, vid, patient, amount, discount, amount - discount, status === 'paid' ? amount - discount : 0,
         status, at, status === 'paid' ? at : null, payerId).lastInsertRowid;
  const item = db.prepare('INSERT INTO invoice_items (invoice_id, service_id, quantity, unit_price, total, created_at) VALUES (?,?,1,?,?,?)')
    .run(inv, service, amount, amount, at).lastInsertRowid;
  db.prepare('INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, invoice_item_id, created_at) VALUES (?,?,1,?,?,?,?)')
    .run(vid, service, amount, amount, item, at);
  return inv;
}
const internalOf = (db) => medrepInternalReferrals(db, P, ADMIN).rows.find((x) => x.id === 4);

test('crm-marketing-medreps-4: «выполнено» без визита и счёта не оплачивается', async () => {
  const db = seedInternal();
  // Врач записывает себе «выполненное» направление сам — тем же /api/db, что и экран.
  const { compile } = await import('../../db/query-compiler.js');
  const ins = compile({ table: 'recommended_services', op: 'insert',
    values: { patient_id: 1, service_id: 2, recommended_by: 4, status: 'done' } }, { id: 4, role: 'doctor' });
  db.prepare(ins.sql).run(...ins.params);
  assert.equal(db.prepare('SELECT status FROM recommended_services').get().status, 'pending',
    'при создании направление всегда «ожидает»: статус ставит регистратура, добавляя услугу в визит');
  db.prepare("UPDATE recommended_services SET status = 'done', created_at = '2026-10-05T08:00:00Z'").run();

  const doc = internalOf(db);
  assert.equal(doc.reward, 0, 'ни визита, ни счёта, ни оплаты — платить не за что');
  assert.equal(doc.done, 0);
  assert.equal(doc.pending, 1, 'строка ждёт оплаты');
  assert.equal(doc.done_sum, 0);
});

test('crm-marketing-medreps-4: база — оплаченная строка счёта, а не цена каталога сейчас', () => {
  const db = seedInternal();
  recommend(db);
  billed(db, { amount: 2000000 });
  assert.equal(internalOf(db).reward, 200000, '10% от оплаченных 2 000 000');

  db.prepare('UPDATE services SET price = 3000000 WHERE id = 2').run();
  const doc = internalOf(db);
  assert.equal(doc.reward, 200000, 'новая цена в каталоге не меняет уже оплаченный период');
  assert.equal(doc.done_sum, 2000000);
  assert.equal(doc.items[0].price, 2000000, 'в строке — сумма из счёта');
});

test('crm-marketing-medreps-4: скидка уменьшает базу; неоплаченный и отменённый счёт не платятся', () => {
  const db = seedInternal();
  recommend(db, { patient: 1 });
  billed(db, { patient: 1, amount: 2000000, discount: 500000 });
  recommend(db, { patient: 2 });
  billed(db, { patient: 2, amount: 2000000, status: 'unpaid' });
  recommend(db, { patient: 3 });
  billed(db, { patient: 3, amount: 2000000, status: 'void' });

  const doc = internalOf(db);
  assert.equal(doc.reward, 150000, '10% от 1 500 000 после скидки; неоплаченный и отменённый — ноль');
  assert.equal(doc.done, 1);
  assert.equal(doc.pending, 2, 'не оплачено — ещё ждёт');
  assert.equal(doc.done_sum, 1500000);
  assert.deepEqual(doc.items.map((it) => it.reward).sort((a, b) => a - b), [0, 0, 150000]);
});

test('crm-marketing-medreps-4: одна оплаченная строка — одно вознаграждение; счёт раньше рекомендации не в зачёт', () => {
  const db = seedInternal();
  // Услугу пациент оплатил ДО рекомендации — это не её заслуга.
  billed(db, { patient: 1, at: '2026-10-02T09:00:00Z' });
  recommend(db, { patient: 1, at: '2026-10-05T08:00:00Z' });
  assert.equal(internalOf(db).reward, 0, 'оплата до рекомендации направлением не считается');

  // Две рекомендации той же услуги и один оплаченный визит после обеих.
  recommend(db, { patient: 1, at: '2026-10-06T08:00:00Z' });
  billed(db, { patient: 1, at: '2026-10-07T09:00:00Z' });
  const doc = internalOf(db);
  assert.equal(doc.reward, 200000, 'одна оплаченная услуга оплачивает одно направление');
  assert.equal(doc.done, 1);
});

test('crm-marketing-medreps-4: счёт плательщику по договору — как у гонорара врача', () => {
  const db = seedInternal();
  const payer = db.prepare("INSERT INTO payers (name, kind) VALUES ('ООО Тест-Завод','corporate')").run().lastInsertRowid;
  recommend(db);
  billed(db, { amount: 1000000, status: 'unpaid', payerId: payer });
  assert.equal(internalOf(db).reward, 100000,
    'счёт контрагенту в кассе не закрывается — он основание, как в DOCTOR_PAY_BASIS_V1');
});

test('crm-marketing-medreps-4: неоплаченная строка раннего направления не забирает оплату следующего', () => {
  const db = seedInternal();
  recommend(db, { patient: 1, at: '2026-10-03T08:00:00Z' });             // услугу завели в визит, не оплатили
  billed(db, { patient: 1, status: 'unpaid', at: '2026-10-04T09:00:00Z' });
  recommend(db, { patient: 1, at: '2026-10-05T08:00:00Z' });             // второе направление — оплачено
  billed(db, { patient: 1, at: '2026-10-06T09:00:00Z' });
  const doc = internalOf(db);
  assert.deepEqual(doc.items.map((it) => [it.created_at, it.state, it.reward]), [
    ['2026-10-05T08:00:00Z', 'done', 200000],
    ['2026-10-03T08:00:00Z', 'pending', 0],
  ]);
});
