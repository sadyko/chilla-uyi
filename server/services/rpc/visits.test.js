import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ensureVisit, moveBooking } from './visits.js';
import { today } from '../domain/day.js';
import { markCrmCame } from '../domain/crm-arrival.js';

const REG = { id: 1, role: 'registrar' };

function freshDb() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active, specialty) VALUES (1,'r','x','Reg','registrar',1,'')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active, specialty) VALUES (2,'d','x','Doc','doctor',1,'')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'P')").run();
  return db;
}

test('ensure_visit: one visit per patient per day — same day reuses, next day creates', () => {
  const db = freshDb();
  const a = ensureVisit(db, { patient_id: 1, date: '2026-08-07T09:00:00Z', doctor_id: 2 }, REG);
  assert.equal(a.created, true);
  assert.equal(a.visit.visit_date, '2026-08-07T09:00:00Z');

  // afternoon service, SAME day -> same visit, no new row
  const b = ensureVisit(db, { patient_id: 1, date: '2026-08-07T16:30:00Z' }, REG);
  assert.equal(b.created, false);
  assert.equal(b.visit.id, a.visit.id);

  // next day -> its own visit
  const c = ensureVisit(db, { patient_id: 1, date: '2026-08-08T10:00:00Z' }, REG);
  assert.equal(c.created, true);
  assert.notEqual(c.visit.id, a.visit.id);

  // statistics: two day-visits exist
  assert.equal(db.prepare('SELECT COUNT(*) n FROM visits WHERE patient_id=1').get().n, 2);
});

test('ensure_visit: bare date works; doctor backfills onto a doctor-less day', () => {
  const db = freshDb();
  const a = ensureVisit(db, { patient_id: 1, date: '2026-08-09' }, REG);
  assert.equal(a.created, true);
  assert.equal(a.visit.doctor_id, null);
  const b = ensureVisit(db, { patient_id: 1, date: '2026-08-09T12:00:00Z', doctor_id: 2 }, REG);
  assert.equal(b.created, false);
  assert.equal(b.visit.doctor_id, 2);   // first assigned doctor lands on the day visit
});

test('ensure_visit: cancelled day does not swallow a new booking', () => {
  const db = freshDb();
  const a = ensureVisit(db, { patient_id: 1, date: '2026-08-10T09:00:00Z' }, REG);
  db.prepare("UPDATE visits SET status='cancelled' WHERE id=?").run(a.visit.id);
  const b = ensureVisit(db, { patient_id: 1, date: '2026-08-10T11:00:00Z' }, REG);
  assert.equal(b.created, true);
  assert.notEqual(b.visit.id, a.visit.id);
});

test('ensure_visit: validation + roles', () => {
  const db = freshDb();
  assert.throws(() => ensureVisit(db, { patient_id: 999, date: '2026-08-07' }, REG), /patient not found/);
  assert.throws(() => ensureVisit(db, { patient_id: 1, date: 'nope' }, REG), /date must be ISO/);
  assert.throws(() => ensureVisit(db, { patient_id: 1, date: '2026-08-07' }, { id: 9, role: 'cashier' }), /not allowed/);
});

test('CRM_AUTO_CAME_V1: ensure_visit flips linked active CRM leads to came, leaves others alone', () => {
  const db = freshDb();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (2,'Other')").run();
  const ins = db.prepare("INSERT INTO crm_requests (full_name, phone, status, patient_id) VALUES (?,?,?,?)");
  ins.run('L1', '1', 'scheduled', 1);        // linked, active -> came
  ins.run('L2', '2', 'no_show', 1);          // linked, missed earlier -> came
  ins.run('L3', '3', 'stopped', 1);          // linked, dead -> untouched
  ins.run('L4', '4', 'scheduled', 2);        // other patient -> untouched
  ins.run('L5', '5', 'scheduled', null);     // unlinked -> untouched

  ensureVisit(db, { patient_id: 1, date: '2026-08-09' }, REG);

  const st = (id) => db.prepare('SELECT status FROM crm_requests WHERE id=?').get(id).status;
  assert.equal(st(1), 'came');
  assert.equal(st(2), 'came');
  assert.equal(st(3), 'stopped');
  assert.equal(st(4), 'scheduled');
  assert.equal(st(5), 'scheduled');

  // reusing the same day's visit flips too (idempotent for already-came)
  ensureVisit(db, { patient_id: 2, date: '2026-08-09' }, REG);
  assert.equal(st(4), 'came');
});

// CRM_FUTURE_LEAD_V2 — REGRESSION: turning up for one service closed EVERY open
// lead the patient had. A consultation booked for next month was marked «Пришёл»
// on the spot: it dropped off the scheduled list and the funnel counted a
// conversion that had not happened.
test('CRM_FUTURE_LEAD_V2: a visit closes today\'s and overdue leads, never a future booking', () => {
  const db = freshDb();
  const ins = db.prepare("INSERT INTO crm_requests (full_name, phone, status, patient_id, scheduled_date) VALUES (?,?,?,?,?)");
  ins.run('today',    '1', 'scheduled', 1, '2026-08-09');   // booked for this very day -> came
  ins.run('overdue',  '2', 'scheduled', 1, '2026-08-01');   // missed earlier, now here -> came
  ins.run('undated',  '3', 'in_process', 1, null);          // walk-in lead, no date -> came
  ins.run('blank',    '4', 'recall', 1, '');                // empty string, treated as undated -> came
  ins.run('future',   '5', 'scheduled', 1, '2026-09-15');   // next month -> MUST stay scheduled
  ins.run('tomorrow', '6', 'approved', 1, '2026-08-10');    // tomorrow -> MUST stay approved

  ensureVisit(db, { patient_id: 1, date: '2026-08-09' }, REG);

  const st = (id) => db.prepare('SELECT status FROM crm_requests WHERE id=?').get(id).status;
  assert.equal(st(1), 'came');
  assert.equal(st(2), 'came');
  assert.equal(st(3), 'came');
  assert.equal(st(4), 'came');
  assert.equal(st(5), 'scheduled', 'a lead booked for next month must survive today\'s visit');
  assert.equal(st(6), 'approved', 'tomorrow\'s appointment must survive today\'s visit');

  // …and when the patient turns up for it, it closes then.
  ensureVisit(db, { patient_id: 1, date: '2026-09-15' }, REG);
  assert.equal(st(5), 'came');
  assert.equal(st(6), 'came');   // by then it is overdue, so it closes too
});

// REFERRAL_BACKFILL_V1 — источник направления досыпается на визит дня.
test('ensureVisit проставляет источник направления и на СУЩЕСТВУЮЩИЙ визит', () => {
  const db = freshDb();
  
  db.prepare("INSERT INTO referral_sources (id, name) VALUES (7, 'Dilshod')").run();

  // Визит дня уже создан без источника (регистрация/ранняя услуга).
  const first = ensureVisit(db, { patient_id: 1, date: '2026-09-04' }, REG);
  assert.equal(first.created, true);
  assert.equal(first.visit.referral_source_id, null);

  // Мастер записи вызывает ensureVisit ещё раз, уже с источником.
  const second = ensureVisit(db, { patient_id: 1, date: '2026-09-04', referral_source_id: 7 }, REG);
  assert.equal(second.created, false, 'тот же визит, а не новый');
  assert.equal(second.visit.referral_source_id, 7, 'источник досыпан на существующий визит');

  const row = db.prepare('SELECT referral_source_id FROM visits WHERE id = ?').get(second.visit.id);
  assert.equal(row.referral_source_id, 7, 'и в базе');
  db.close();
});

test('ensureVisit не перезаписывает уже привязанный источник', () => {
  const db = freshDb();
  
  db.prepare("INSERT INTO referral_sources (id, name) VALUES (7, 'A'), (8, 'B')").run();
  ensureVisit(db, { patient_id: 1, date: '2026-09-04', referral_source_id: 7 }, REG);
  const again = ensureVisit(db, { patient_id: 1, date: '2026-09-04', referral_source_id: 8 }, REG);
  assert.equal(again.visit.referral_source_id, 7, 'первый заданный побеждает');
  db.close();
});

// EASYMED_REVIEW clinical-visits-queue-2 — день визита берётся по времени КЛИНИКИ.
//
// Услуга без врача (анализы) хранится как местная полночь, и мастер записи
// отправляет её в ensure_visit как toISOString(): в UTC+5 это 19:00Z
// ПРЕДЫДУЩЕГО дня. ensureVisit брал день срезом строки UTC, поэтому сегодняшние
// анализы ложились во вчерашний визит, а анализы и консультация в 10:00 одного
// дня давали два визита. Тесты идут от местного времени машины и строят дату
// так же, как мастер записи (как queue.test.js для QUEUE_LOCAL_DAY_V1).
const localIso = (y, m, d, hh = 0, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString();
const localDay = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;

test('clinical-visits-queue-2: анализы на местную полночь не ложатся во вчерашний визит', () => {
  const db = freshDb();
  // Вчера пациент был здесь в 10:00 по местному.
  const yesterday = ensureVisit(db, { patient_id: 1, date: localIso(2026, 12, 23, 10) }, REG);
  assert.equal(yesterday.created, true);

  // Сегодня — только анализы (без врача): мастер шлёт местную полночь в UTC.
  const lab = ensureVisit(db, { patient_id: 1, date: localIso(2026, 12, 24) }, REG);
  assert.equal(lab.created, true, 'сегодняшние анализы — свой визит, а не вчерашний');
  assert.notEqual(lab.visit.id, yesterday.visit.id);
  assert.equal(localDay(db, lab.visit.visit_date), '2026-12-24', 'визит стоит на местный день анализов');
  db.close();
});

test('clinical-visits-queue-2: анализы и консультация в 10:00 одного дня — один визит', () => {
  const db = freshDb();
  const lab = ensureVisit(db, { patient_id: 1, date: localIso(2026, 12, 24) }, REG);
  const consult = ensureVisit(db, { patient_id: 1, date: localIso(2026, 12, 24, 10), doctor_id: 2 }, REG);
  assert.equal(consult.created, false, 'тот же местный день — тот же визит');
  assert.equal(consult.visit.id, lab.visit.id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM visits WHERE patient_id = 1').get().n, 1,
    'у пациента одна карточка визита на день, а не две');
  db.close();
});

test('clinical-visits-queue-2: дата без времени остаётся тем днём, что прислали', () => {
  const db = freshDb();
  const a = ensureVisit(db, { patient_id: 1, date: '2026-12-24' }, REG);
  assert.equal(a.created, true);
  assert.equal(localDay(db, a.visit.visit_date), '2026-12-24');
  // и находится по тому же местному дню, если позже пришло время этого дня
  const b = ensureVisit(db, { patient_id: 1, date: localIso(2026, 12, 24, 0) }, REG);
  assert.equal(b.visit.id, a.visit.id);
  db.close();
});

// EASYMED_REVIEW clinical-visits-queue-4 — запись ВПЕРЁД не означает «Пришёл».
//
// ensureVisit звал markCrmCame на день записи всегда, в том числе на будущий:
// бронь колл-центра на пятницу и запись мастером на следующую неделю сразу
// переводили лид в «Пришёл» — отчёт считал приход, которого не было, а неявку
// никто не отрабатывал.
const plusDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

test('clinical-visits-queue-4: запись на будущий день лиды колл-центра не закрывает', () => {
  const db = freshDb();
  const day = plusDays(today(db), 7);
  const ins = db.prepare("INSERT INTO crm_requests (full_name, phone, status, patient_id, scheduled_date) VALUES (?,?,?,?,?)");
  const undated = ins.run('L1', '1', 'in_process', 1, null).lastInsertRowid;
  const sameDay = ins.run('L2', '2', 'scheduled', 1, day).lastInsertRowid;
  const st = (id) => db.prepare('SELECT status FROM crm_requests WHERE id=?').get(id).status;

  const r = ensureVisit(db, { patient_id: 1, date: day + 'T05:00:00.000Z' }, REG);
  assert.equal(r.created, true);
  assert.equal(st(undated), 'in_process', 'визит через неделю — не приход сегодня');
  assert.equal(st(sameDay), 'scheduled', 'лид на день записи закроется, когда пациент придёт');

  // Повторный вызов на тот же будущий день (существующий визит) — тоже нет.
  ensureVisit(db, { patient_id: 1, date: day }, REG);
  assert.equal(st(undated), 'in_process');
  assert.equal(st(sameDay), 'scheduled');
  db.close();
});

test('clinical-visits-queue-4: заявка на два дня живёт после первого дня', () => {
  const db = freshDb();
  db.prepare("INSERT INTO services (id, name, price, active) VALUES (10,'Анализ А',50000,1),(11,'Процедура Б',80000,1)").run();
  const d1 = today(db), d2 = plusDays(d1, 1);
  const rid = db.prepare("INSERT INTO crm_requests (full_name, phone, source, status, patient_id, scheduled_date, service_id) VALUES ('Тестова Анна','+998900000033','call','scheduled',1,?,10)")
    .run(d1).lastInsertRowid;
  db.prepare("INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status) VALUES (?,10,?,'pending'),(?,11,?,'pending')")
    .run(rid, d1, rid, d2);
  const st = () => db.prepare('SELECT status FROM crm_requests WHERE id=?').get(rid).status;

  // День 1: пациент пришёл; мастер закрывает только строку первого дня.
  ensureVisit(db, { patient_id: 1, date: d1 }, REG);
  db.prepare("UPDATE crm_request_services SET status='done' WHERE request_id=? AND scheduled_date=?").run(rid, d1);
  assert.equal(st(), 'scheduled', 'услуга второго дня ещё впереди — заявка должна остаться живой для регистратуры');

  // День 2: строк впереди не осталось — приход закрывает заявку.
  markCrmCame(db, 1, d2);
  assert.equal(st(), 'came');
  db.close();
});

// ---- EASYMED_REVIEW clinical-visits-queue-6 — move_booking («Календарь записи») ----
// Запись в календаре — строки услуг визита со временем scheduled_at и врачом.
// Браузер время строки не пишет, а прежний календарь писал visits.room_id /
// service_id, которых нет: перенос не работал вовсе.
function moveSeed() {
  const db = freshDb();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active, specialty) VALUES (3,'d2','x','Doc2','doctor',1,'')").run();
  db.prepare("INSERT INTO services (id, name, price, duration_minutes, active) VALUES (10,'Приём',50000,30,1),(11,'Анализ',30000,15,1)").run();
  const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (1, 2, ?, 'scheduled')").run(L(7, 10)).lastInsertRowid;
  const line = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, scheduled_at) VALUES (?, ?, ?, 1, 0, 0, 'added', ?)");
  return { db, vid, line };
}
// Местное время клиники (тот же часовой пояс, что у SQLite 'localtime' в этом процессе).
const L = (day, hh, mm = 0) => new Date(2026, 7, day, hh, mm).toISOString();
const at = (db, id) => db.prepare('SELECT scheduled_at, doctor_id, visit_id FROM visit_services WHERE id = ?').get(id);

test('move_booking: whole visit moves to another time, day and doctor — lines and visit together', () => {
  const { db, vid, line } = moveSeed();
  const a = line.run(vid, 10, 2, L(7, 10)).lastInsertRowid;
  const b = line.run(vid, 11, 2, L(7, 10)).lastInsertRowid;
  const r = moveBooking(db, { visit_id: vid, visit_service_ids: [a, b], start: L(9, 12, 30), doctor_id: 3 }, REG);
  assert.equal(r.whole, true);
  for (const id of [a, b]) assert.deepEqual(at(db, id), { scheduled_at: L(9, 12, 30), doctor_id: 3, visit_id: vid });
  const v = db.prepare('SELECT visit_date, doctor_id FROM visits WHERE id = ?').get(vid);
  assert.deepEqual(v, { visit_date: L(9, 12, 30), doctor_id: 3 });
  db.close();
});

test('move_booking: one service of a day visit moves within the day; the visit and the other line stay', () => {
  const { db, vid, line } = moveSeed();
  const a = line.run(vid, 10, 2, L(7, 10)).lastInsertRowid;
  const b = line.run(vid, 11, null, L(7, 11)).lastInsertRowid;
  moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: L(7, 14) }, REG);
  assert.deepEqual(at(db, a), { scheduled_at: L(7, 14), doctor_id: 2, visit_id: vid }, 'врач не задан — остаётся прежний');
  assert.deepEqual(at(db, b), { scheduled_at: L(7, 11), doctor_id: null, visit_id: vid });
  assert.equal(db.prepare('SELECT visit_date FROM visits WHERE id = ?').get(vid).visit_date, L(7, 10));
  // doctor_id: null — запись уходит в «Не назначено»
  moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: L(7, 14), doctor_id: null }, REG);
  assert.equal(at(db, a).doctor_id, null);
  db.close();
});

test('move_booking: a bare visit (no services) moves by itself', () => {
  const { db, vid } = moveSeed();
  moveBooking(db, { visit_id: vid, visit_service_ids: [], start: L(8, 9), doctor_id: 3 }, REG);
  assert.deepEqual(db.prepare('SELECT visit_date, doctor_id FROM visits WHERE id = ?').get(vid), { visit_date: L(8, 9), doctor_id: 3 });
  db.close();
});

test('move_booking refuses: part of a day visit to another day, a ticketed or started line, foreign lines, bad role', () => {
  const { db, vid, line } = moveSeed();
  const a = line.run(vid, 10, 2, L(7, 10)).lastInsertRowid;
  const b = line.run(vid, 11, null, L(7, 11)).lastInsertRowid;
  const before = () => db.prepare('SELECT id, scheduled_at, doctor_id FROM visit_services ORDER BY id').all();
  const snap = before();
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: L(10, 10) }, REG), /визит целиком/);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [], start: L(7, 14) }, REG), /visit_service_ids/);
  db.prepare("UPDATE visit_services SET queue_key = 'doc:2:2026-08-07', queue_no = 4 WHERE id = ?").run(b);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [b], start: L(7, 14) }, REG), /в очереди или принята/);
  db.prepare("UPDATE visit_services SET queue_key = NULL, queue_no = NULL, status = 'in_progress' WHERE id = ?").run(b);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [b], start: L(7, 14) }, REG), /в очереди или принята/);
  const other = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (1, ?, 'scheduled')").run(L(7, 10)).lastInsertRowid;
  assert.throws(() => moveBooking(db, { visit_id: other, visit_service_ids: [a], start: L(7, 14) }, REG), /does not belong/);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: L(7, 14), doctor_id: 99 }, REG), /doctor not found/);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: 'завтра' }, REG), /start/);
  assert.throws(() => moveBooking(db, { visit_id: vid, visit_service_ids: [a], start: L(7, 14) }, { id: 5, role: 'lab' }), /not allowed/);
  assert.deepEqual(before().map(({ id, scheduled_at, doctor_id }) => ({ id, scheduled_at, doctor_id })), snap, 'отказ ничего не меняет');
  db.close();
});
