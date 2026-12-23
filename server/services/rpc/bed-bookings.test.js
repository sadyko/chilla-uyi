// server/services/rpc/bed-bookings.test.js
// BED_BOOKING_V1 — бронь койки: список, создание, правка, отмена, заселение.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { bedBookings, createBedBooking, updateBedBooking, cancelBedBooking, arriveBedBooking } from './bed-bookings.js';
import { admitPatient } from './inpatient.js';
import { todayYmd } from '../../../public/js/shared/admission-forms.js';

const ADMIN = { id: 1, role: 'admin' };
const REG = { id: 2, role: 'registrar' };
const CASHIER = { id: 3, role: 'cashier' };
const LAB = { id: 4, role: 'lab' };

const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = todayYmd();
const D = (n) => addDays(TODAY, n);

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'reg','x','registrar','Регистратор','',1),(3,'c','x','cashier','Кассир','',1),(4,'l','x','lab','Лаборант','',1)`).run();
  db.prepare(`INSERT INTO patients (id, mrn, full_name, phone) VALUES (1,'P-1','Алиева Мадина','+998 90 111 11 11'),(2,'P-2','Каримова Нигора','+998 90 222 22 22'),(3,'P-3','Юсупова Демия','')`).run();
  db.prepare("INSERT INTO wards (id, name, price_per_day, price_whole_day) VALUES (10, '201', 360000, 900000), (11, '202', 360000, 0)").run();
  db.prepare("INSERT INTO beds (id, code, ward_id) VALUES (1, '1', 10), (2, '2', 10), (3, '1', 11)").run();
  return db;
}
const refused = (fn, re, status = 400) => assert.throws(fn, (e) => { assert.match(e.message, re); assert.equal(e.status, status); return true; });
const row = (db, id) => db.prepare('SELECT * FROM bed_bookings WHERE id = ?').get(id);
const ARGS = { patient_id: 1, bed_id: 1, check_in: D(3), check_out: D(13), note: 'ожидаемые роды 20-го' };

test('создание: бронь с палатой, койкой, сроком и автором; список — ближайшие первыми', () => {
  const db = seed();
  const b = createBedBooking(db, ARGS, REG);
  assert.equal(b.status, 'booked');
  assert.equal(b.ward_id, 10);
  assert.equal(b.bed_id, 1);
  assert.equal(b.check_in, D(3));
  assert.equal(b.check_out, D(13));
  assert.equal(b.nights, 10);
  assert.equal(b.note, 'ожидаемые роды 20-го');
  assert.equal(b.patient_name, 'Алиева Мадина');
  assert.equal(b.patient_mrn, 'P-1');
  assert.equal(b.patient_phone, '+998 90 111 11 11');
  assert.equal(b.ward_name, '201');
  assert.equal(b.bed_code, '1');
  assert.equal(b.created_by_name, 'Регистратор');
  createBedBooking(db, { patient_id: 2, bed_id: 2, check_in: D(1), check_out: D(5) }, REG);
  const list = bedBookings(db, {}, CASHIER);
  assert.equal(list.today, TODAY);
  assert.deepEqual(list.bookings.map((x) => x.patient_name), ['Каримова Нигора', 'Алиева Мадина'], 'по дате заезда');
});

test('пересечения: та же койка — отказ с именем и датами; встык — можно; палата целиком — вся палата', () => {
  const db = seed();
  createBedBooking(db, ARGS, REG);
  refused(() => createBedBooking(db, { patient_id: 2, bed_id: 1, check_in: D(10), check_out: D(15) }, REG), /Койка 1 уже забронирована.*Алиева Мадина/);
  createBedBooking(db, { patient_id: 2, bed_id: 1, check_in: D(13), check_out: D(20) }, REG);   // встык
  // Палата целиком на даты, когда койка 1 уже обещана, — отказ.
  refused(() => createBedBooking(db, { patient_id: 3, bed_id: 2, whole_ward: true, check_in: D(5), check_out: D(8) }, REG), /Палата 201/);
  // Палата целиком на свободные даты — можно; после этого ни одна койка палаты на эти даты не бронируется.
  const whole = createBedBooking(db, { patient_id: 3, bed_id: 2, whole_ward: true, check_in: D(20), check_out: D(25) }, REG);
  assert.equal(whole.whole_ward, 1);
  refused(() => createBedBooking(db, { patient_id: 2, bed_id: 1, check_in: D(22), check_out: D(23) }, REG), /Палата 201 забронирована целиком/);
  // В другой палате это никому не мешает.
  createBedBooking(db, { patient_id: 2, bed_id: 3, check_in: D(22), check_out: D(23) }, REG);
  // Палату без цены «за всю палату» целиком не бронируют: при заселении её не выставить.
  refused(() => createBedBooking(db, { patient_id: 1, bed_id: 3, whole_ward: true, check_in: D(30), check_out: D(31) }, REG), /цена «за всю палату»/);
});

test('у пациента одна бронь на одни даты', () => {
  const db = seed();
  createBedBooking(db, ARGS, REG);
  refused(() => createBedBooking(db, { patient_id: 1, bed_id: 2, check_in: D(5), check_out: D(6) }, REG), /уже есть бронь/);
  createBedBooking(db, { patient_id: 1, bed_id: 2, check_in: D(13), check_out: D(16) }, REG);   // следующая — можно
});

test('отказы: даты, срок, койка, пациент, примечание', () => {
  const db = seed();
  const put = (over) => () => createBedBooking(db, { ...ARGS, ...over }, REG);
  refused(put({ check_in: '20.11.2026' }), /Дата заезда/);
  refused(put({ check_in: D(-1) }), /Дата заезда.*прошл/);
  refused(put({ check_out: D(3) }), /Дата выезда.*позже/);
  refused(put({ check_out: '2026-02-31' }), /Дата выезда/);
  refused(put({ check_out: D(400) }), /не дольше 365/);
  refused(put({ bed_id: 99 }), /Койка не найдена/, 404);
  refused(put({ bed_id: 'x' }), /bed_id/);
  refused(put({ patient_id: 99 }), /Пациент не найден/, 404);
  refused(put({ note: 'x'.repeat(501) }), /длинн/);
  db.prepare('UPDATE beds SET active = 0 WHERE id = 1').run();
  refused(put({}), /Койка не найдена/, 404);
  // Заезд сегодня — можно.
  db.prepare('UPDATE beds SET active = 1 WHERE id = 1').run();
  assert.equal(createBedBooking(db, { ...ARGS, check_in: TODAY, check_out: D(2) }, REG).check_in, TODAY);
});

test('правка: даты, койка, примечание — с той же проверкой пересечений, кроме себя самой', () => {
  const db = seed();
  const a = createBedBooking(db, ARGS, REG);
  createBedBooking(db, { patient_id: 2, bed_id: 2, check_in: D(3), check_out: D(13) }, REG);
  const u = updateBedBooking(db, { id: a.id, check_out: D(15), note: 'перенесли' }, REG);
  assert.equal(u.check_out, D(15));
  assert.equal(u.note, 'перенесли');
  assert.equal(u.check_in, D(3), 'не переданное остаётся');
  refused(() => updateBedBooking(db, { id: a.id, bed_id: 2 }, REG), /Койка 2 уже забронирована/);
  refused(() => updateBedBooking(db, { id: a.id, check_out: D(3) }, REG), /Дата выезда/);
  refused(() => updateBedBooking(db, { id: 99, note: 'x' }, REG), /Бронь не найдена/, 404);
  // Заезд в прошлом у существующей брони трогать не обязательно — правим только выезд.
  db.prepare('UPDATE bed_bookings SET check_in = ? WHERE id = ?').run(D(-2), a.id);
  assert.equal(updateBedBooking(db, { id: a.id, check_out: D(20) }, REG).check_out, D(20));
  refused(() => updateBedBooking(db, { id: a.id, check_in: D(-5) }, REG), /Дата заезда.*прошл/);
});

test('отмена: бронь остаётся в истории; отменённую не править и не заселить', () => {
  const db = seed();
  const a = createBedBooking(db, ARGS, REG);
  assert.equal(cancelBedBooking(db, { id: a.id }, REG).status, 'cancelled');
  assert.equal(row(db, a.id).status, 'cancelled');
  refused(() => cancelBedBooking(db, { id: a.id }, REG), /уже/);
  refused(() => updateBedBooking(db, { id: a.id, note: 'x' }, REG), /уже/);
  // Койка снова свободна на эти даты.
  createBedBooking(db, { patient_id: 2, bed_id: 1, check_in: D(3), check_out: D(13) }, REG);
  assert.equal(bedBookings(db, {}, REG).bookings.length, 1, 'отменённая в ближайших не показывается');
  assert.equal(bedBookings(db, { scope: 'all' }, REG).bookings.length, 2);
});

test('заселение: госпитализация того же пациента закрывает бронь', () => {
  const db = seed();
  const a = createBedBooking(db, { ...ARGS, check_in: TODAY, check_out: D(5) }, REG);
  const other = createBedBooking(db, { patient_id: 2, bed_id: 2, check_in: TODAY, check_out: D(5) }, REG);
  const { admission } = admitPatient(db, { patient_id: 1, bed_id: 1 }, REG);
  refused(() => arriveBedBooking(db, { id: other.id, admission_id: admission.id }, REG), /другого пациента/);
  const done = arriveBedBooking(db, { id: a.id, admission_id: admission.id }, REG);
  assert.equal(done.status, 'arrived');
  assert.equal(done.admission_id, admission.id);
  assert.equal(done.admission_no, admission.admission_no);
  refused(() => arriveBedBooking(db, { id: a.id, admission_id: admission.id }, REG), /уже/);
  refused(() => arriveBedBooking(db, { id: other.id, admission_id: 999 }, REG), /Госпитализация не найдена/, 404);
  // Список ближайших: заселённая ушла; «все» — показывает с номером госпитализации.
  assert.deepEqual(bedBookings(db, {}, REG).bookings.map((b) => b.id), [other.id]);
  const all = bedBookings(db, { scope: 'all' }, REG).bookings.find((b) => b.id === a.id);
  assert.equal(all.admission_no, admission.admission_no);
  // У пациента с бронью, но уже лежащего в стационаре, список говорит об этом.
  const stay = bedBookings(db, {}, REG).bookings.find((b) => b.id === other.id);
  assert.equal(stay.patient_active_admission_id, null);
  const { admission: adm2 } = admitPatient(db, { patient_id: 2, bed_id: 3 }, REG);
  assert.equal(bedBookings(db, {}, REG).bookings.find((b) => b.id === other.id).patient_active_admission_id, adm2.id);
});

test('права: смотреть могут все, кто видит стационар; бронировать — те, кто госпитализирует', () => {
  const db = seed();
  refused(() => createBedBooking(db, ARGS, CASHIER), /not allowed/, 403);
  refused(() => createBedBooking(db, ARGS, LAB), /not allowed/, 403);
  refused(() => bedBookings(db, {}, LAB), /not allowed/, 403);
  refused(() => bedBookings(db, {}, null), /not allowed/, 403);
  const a = createBedBooking(db, ARGS, ADMIN);
  bedBookings(db, {}, CASHIER);
  refused(() => cancelBedBooking(db, { id: a.id }, CASHIER), /not allowed/, 403);
  refused(() => updateBedBooking(db, { id: a.id, note: 'x' }, CASHIER), /not allowed/, 403);
});
