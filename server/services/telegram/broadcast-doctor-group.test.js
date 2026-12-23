// TELEGRAM_PUSH_DOCTOR_GROUP_V1 — сегменты «к какому врачу приходил» и «какую
// группу услуг получал».
//
// Владелец рассылает не «всем, кто подключился», а адресно: пациентам УЗИ —
// про новый аппарат, пациентам гинеколога — про приём по выходным. Без этих
// двух фильтров единственной адресацией была давность визита, то есть
// «напомнить о себе вообще».
//
// Как и у остальных сегментов, самая дорогая ошибка — не «кому-то не дошло», а
// «ушло всем»: фильтр, забытый в FILTER_KEYS, выбранный в одиночку означал бы
// «фильтров нет». Поэтому первым проверяется именно это.
//
// ВРАЧ сверяется и с визитом, и с ИСПОЛНИТЕЛЕМ услуги. У визита один doctor_id
// — врач, на которого пациент записан, — но услуги внутри визита может вести
// другой: УЗИ в день консультации делает узист, а не гинеколог. Отбор только
// по визиту пропускал бы всех пациентов узиста, у которых визит оформлен на
// лечащего врача.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { previewAudience } from './broadcast.js';

// Группы услуг заводит миграция (service_types): «Консультации» = 1,
// «Диагностика» = 4. Свои сюда не вставить — id заняты.
const DIAG = 4, CONSULT = 1;

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (11,'uzi','x','Узист','doctor')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (12,'gin','x','Гинеколог','doctor')").run();
  db.prepare("INSERT INTO services (id, name, price, type_id) VALUES (101,'УЗИ почек',120000,4)").run();
  db.prepare("INSERT INTO services (id, name, price, type_id) VALUES (102,'Консультация гинеколога',150000,1)").run();

  const patient = (id, name, phone) => {
    db.prepare('INSERT INTO patients (id, full_name, phone) VALUES (?,?,?)').run(id, name, phone);
    db.prepare('INSERT INTO telegram_links (chat_id, phone) VALUES (?,?)').run('c' + id, phone);
  };
  const visit = (pid, doctorId) => db.prepare(
    "INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (?,?,date('now'),'arrived')")
    .run(pid, doctorId).lastInsertRowid;
  const line = (visitId, serviceId, doctorId) => db.prepare(
    "INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?,?,?,1,0,0,'completed')")
    .run(visitId, serviceId, doctorId);

  // 1 — записан к узисту, УЗИ делал он же.
  patient(1, 'Пациент УЗИ', '901110001');
  line(visit(1, 11), 101, 11);

  // 2 — записан к ГИНЕКОЛОГУ, но УЗИ внутри визита вёл узист. Именно этого
  // пациента терял отбор «только по визиту».
  patient(2, 'УЗИ внутри приёма гинеколога', '901110002');
  const v2 = visit(2, 12);
  line(v2, 102, 12);
  line(v2, 101, 11);

  // 3 — только консультация гинеколога, УЗИ не делал.
  patient(3, 'Только гинеколог', '901110003');
  line(visit(3, 12), 102, 12);

  // 4 — подключён к боту, но в клинике ни разу не был.
  patient(4, 'Без визитов', '901110004');
  return db;
}

const names = (db, f) => previewAudience(db, f, 50).sample.map((s) => s.name).sort();

test('без фильтров — все подключённые, включая тех, кто не был', () => {
  const db = seed();
  assert.equal(previewAudience(db, {}).count, 4);
  db.close();
});

test('фильтр по врачу в одиночку сужает выборку, а не отключается', () => {
  const db = seed();
  const p = previewAudience(db, { doctor_id: 11 });
  assert.notEqual(p.count, 4, 'если бы doctor_id не был в FILTER_KEYS, вернулись бы все — это рассылка всей базе');
  assert.deepEqual(names(db, { doctor_id: 11 }), ['Пациент УЗИ', 'УЗИ внутри приёма гинеколога']);
  db.close();
});

test('врач считается и как исполнитель услуги, а не только как врач визита', () => {
  const db = seed();
  // Визит оформлен на гинеколога, УЗИ вёл узист — пациент обязан попасть в
  // рассылку узиста.
  assert.ok(names(db, { doctor_id: 11 }).includes('УЗИ внутри приёма гинеколога'));
  // И при этом остаётся пациентом гинеколога: он был у обоих.
  assert.ok(names(db, { doctor_id: 12 }).includes('УЗИ внутри приёма гинеколога'));
  db.close();
});

test('фильтр по группе услуг в одиночку сужает выборку', () => {
  const db = seed();
  const p = previewAudience(db, { service_type_id: DIAG });
  assert.notEqual(p.count, 4, 'незарегистрированный фильтр означал бы «фильтров нет» и рассылку всем');
  assert.deepEqual(names(db, { service_type_id: DIAG }), ['Пациент УЗИ', 'УЗИ внутри приёма гинеколога'],
    'диагностику получали двое');
  assert.deepEqual(names(db, { service_type_id: CONSULT }), ['Только гинеколог', 'УЗИ внутри приёма гинеколога'],
    'консультацию — двое других');
  db.close();
});

// Оба условия — про ПАЦИЕНТА, а не про одну и ту же строку услуги: «был у
// этого врача» И «получал услуги этой группы». Пациент, которому узист сделал
// УЗИ в день приёма гинеколога, проходит и «узист + диагностика», и «узист +
// консультации» — второе потому, что консультацию он получал (у гинеколога).
//
// Так и задумано: это список для рассылки, а не отчёт о том, кто что кому
// оказал. Пообещать «узист И консультация» как одну строку значило бы, что
// владелец, выбрав врача и группу, получает пусто там, где люди есть, — и
// объяснить ему это было бы нечем.
test('врач и группа услуг сужают выборку вместе, каждый по своей истории', () => {
  const db = seed();
  // Узист + диагностика — оба, кому он делал УЗИ.
  assert.deepEqual(names(db, { doctor_id: 11, service_type_id: DIAG }),
    ['Пациент УЗИ', 'УЗИ внутри приёма гинеколога']);
  // Узист + консультации — только тот из его пациентов, кто консультацию получал.
  assert.deepEqual(names(db, { doctor_id: 11, service_type_id: CONSULT }),
    ['УЗИ внутри приёма гинеколога']);
  // А «Пациент УЗИ» консультаций не получал — в этот срез не попадает.
  assert.ok(!names(db, { doctor_id: 11, service_type_id: CONSULT }).includes('Пациент УЗИ'));
  db.close();
});

test('несуществующая группа услуг никого не возвращает', () => {
  const db = seed();
  assert.equal(previewAudience(db, { service_type_id: 999 }).count, 0);
  db.close();
});
