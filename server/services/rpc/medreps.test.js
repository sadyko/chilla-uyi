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
  assert.equal(medrepInternalReferrals(db, P, ADMIN).rows.find((x) => x.id === 4).reward, 70000);
});
