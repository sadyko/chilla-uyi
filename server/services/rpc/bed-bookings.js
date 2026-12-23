// server/services/rpc/bed-bookings.js
// BED_BOOKING_V1 — бронь койки в стационаре.
//
// Пациентка договаривается о пребывании заранее: с какого числа, на сколько,
// в какую палату. Бронь держит койку (или палату целиком) на даты; сервер не
// даёт двум броням пересечься по койке и по палате-целиком, а одному пациенту
// — иметь две брони на одни дни. В день заезда бронь закрывается
// госпитализацией (arrive): госпитализацию делает обычный admit_patient, а
// здесь к брони дописывается её номер.
//
// Даты — календарные дни клиники (как и у листов наблюдения); сегодня — по
// часам сервера. Текущие госпитализации при проверке не учитываются: день
// выписки заранее не известен, а запрещать бронь занятой сейчас койки
// значило бы запрещать нормальную очередь.
import { hasAnyRole } from '../roles.js';
import { isYmd, todayYmd } from '../../../public/js/shared/admission-forms.js';
import { nights, bookingConflict, BOOKING_MAX_NIGHTS } from '../../../public/js/shared/bed-bookings.js';
import { wardHasWholePrice } from '../../../public/js/shared/ward-rate.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Смотреть — все, кто видит табло; бронировать — те, кто госпитализирует (ADMIT_ROLES в inpatient.js).
const ROLES_VIEW = ['admin', 'registrar', 'cashier', 'doctor', 'nurse'];
const ROLES_EDIT = ['admin', 'registrar', 'nurse', 'doctor'];
function requireRole(user, roles) {
  if (!hasAnyRole(user, roles)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
const posInt = (v) => Number.isInteger(v) && v > 0;
const MAX_NOTE = 500;
const dmy = (ymd) => String(ymd).slice(8, 10) + '.' + String(ymd).slice(5, 7) + '.' + String(ymd).slice(0, 4);
const range = (b) => dmy(b.check_in) + '–' + dmy(b.check_out);

const COLS = `k.id, k.patient_id, k.ward_id, k.bed_id, k.whole_ward, k.check_in, k.check_out, k.note, k.status, k.admission_id,
       k.created_by, k.created_at, k.updated_at,
       p.full_name AS patient_name, p.mrn AS patient_mrn, p.phone AS patient_phone,
       w.name AS ward_name, b.code AS bed_code, u.full_name AS created_by_name, a.admission_no,
       (SELECT id FROM admissions x WHERE x.patient_id = k.patient_id AND x.status = 'active' ORDER BY x.id DESC LIMIT 1) AS patient_active_admission_id`;
const FROM = `bed_bookings k
       JOIN patients p ON p.id = k.patient_id
       JOIN wards w ON w.id = k.ward_id
       JOIN beds b ON b.id = k.bed_id
       LEFT JOIN users u ON u.id = k.created_by
       LEFT JOIN admissions a ON a.id = k.admission_id`;

const withNights = (r) => (r ? { ...r, nights: nights(r.check_in, r.check_out) } : r);
const loadRow = (db, id) => withNights(db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE k.id = ?`).get(id));

/** Брони: ближайшие (действующие) или все. */
export function bedBookings(db, args, user) {
  requireRole(user, ROLES_VIEW);
  const today = todayYmd();
  const all = args && args.scope === 'all';
  const rows = all
    ? db.prepare(`SELECT ${COLS} FROM ${FROM} ORDER BY k.check_in DESC, k.id DESC LIMIT 200`).all()
    : db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE k.status = 'booked' AND k.check_out > ? ORDER BY k.check_in, w.name, b.code`).all(today);
  return { today, bookings: rows.map(withNights) };
}

function loadBed(db, bedId) {
  if (!posInt(bedId)) throw new RpcError('bed_id must be a positive integer.', 400);
  const bed = db.prepare('SELECT b.id, b.code, b.ward_id, b.active, w.name AS ward_name, w.price_whole_day, w.price_whole_hour, w.billing_mode FROM beds b JOIN wards w ON w.id = b.ward_id WHERE b.id = ?').get(bedId);
  if (!bed || bed.active !== 1) throw new RpcError('Койка не найдена.', 404);
  return bed;
}

// Проверить даты и срок; today — для «не в прошлом» (null — заезд не проверяем:
// у существующей брони он мог уже пройти).
function checkDates(checkIn, checkOut, today) {
  if (!isYmd(checkIn)) throw new RpcError('Дата заезда: укажите день в формате ГГГГ-ММ-ДД.', 400);
  if (today && checkIn < today) throw new RpcError('Дата заезда в прошлом.', 400);
  if (!isYmd(checkOut)) throw new RpcError('Дата выезда: укажите день в формате ГГГГ-ММ-ДД.', 400);
  if (checkOut <= checkIn) throw new RpcError('Дата выезда должна быть позже заезда.', 400);
  if (nights(checkIn, checkOut) > BOOKING_MAX_NIGHTS) throw new RpcError(`Бронь не дольше ${BOOKING_MAX_NIGHTS} ночей.`, 400);
}

function checkNote(note) {
  if (note === undefined || note === null) return '';
  if (typeof note !== 'string') throw new RpcError('note must be a string.', 400);
  const s = note.trim();
  if (s.length > MAX_NOTE) throw new RpcError('Слишком длинное примечание.', 400);
  return s;
}

// Пересечения с другими бронями палаты и с другими бронями этого пациента.
function checkConflicts(db, cand, bed) {
  const inWard = db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE k.ward_id = ? AND k.status = 'booked' AND k.check_in < ? AND k.check_out > ?`)
    .all(bed.ward_id, cand.check_out, cand.check_in);
  const hit = bookingConflict(cand, inWard);
  if (hit) {
    if (Number(hit.whole_ward) === 1) throw new RpcError(`Палата ${bed.ward_name} забронирована целиком на эти даты: ${hit.patient_name}, ${range(hit)}.`, 400);
    if (Number(cand.whole_ward) === 1) throw new RpcError(`Палата ${bed.ward_name} на эти даты уже обещана: ${hit.patient_name}, койка ${hit.bed_code}, ${range(hit)}.`, 400);
    throw new RpcError(`Койка ${bed.code} уже забронирована на эти даты: ${hit.patient_name}, ${range(hit)}.`, 400);
  }
  const mine = db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE k.patient_id = ? AND k.status = 'booked' AND k.check_in < ? AND k.check_out > ? AND k.id IS NOT ?`)
    .get(cand.patient_id, cand.check_out, cand.check_in, cand.id == null ? -1 : cand.id);
  if (mine) throw new RpcError(`У пациента уже есть бронь на эти даты: палата ${mine.ward_name}, койка ${mine.bed_code}, ${range(mine)}.`, 400);
}

/** Забронировать койку (или палату целиком) для пациента на даты. */
export function createBedBooking(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const a = args || {};
  if (!posInt(a.patient_id)) throw new RpcError('patient_id must be a positive integer.', 400);
  const bed = loadBed(db, a.bed_id);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(a.patient_id)) throw new RpcError('Пациент не найден.', 404);
  const today = todayYmd();
  checkDates(a.check_in, a.check_out, today);
  const note = checkNote(a.note);
  const wholeWard = !!a.whole_ward;
  if (wholeWard && !wardHasWholePrice(bed)) throw new RpcError('У палаты не задана цена «за всю палату» — укажите её в настройках палаты.', 400);
  const cand = { id: null, patient_id: a.patient_id, bed_id: bed.id, ward_id: bed.ward_id, whole_ward: wholeWard ? 1 : 0, check_in: a.check_in, check_out: a.check_out };
  return db.transaction(() => {
    checkConflicts(db, cand, bed);
    const id = db.prepare(`INSERT INTO bed_bookings (patient_id, ward_id, bed_id, whole_ward, check_in, check_out, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(cand.patient_id, bed.ward_id, bed.id, cand.whole_ward, cand.check_in, cand.check_out, note, (user && user.id) || null).lastInsertRowid;
    return loadRow(db, id);
  })();
}

function loadBooking(db, id) {
  if (!posInt(id)) throw new RpcError('id must be a positive integer.', 400);
  const b = db.prepare('SELECT * FROM bed_bookings WHERE id = ?').get(id);
  if (!b) throw new RpcError('Бронь не найдена.', 404);
  return b;
}
function requireBooked(b) {
  if (b.status === 'cancelled') throw new RpcError('Бронь уже отменена.', 400);
  if (b.status === 'arrived') throw new RpcError('Бронь уже заселена.', 400);
}

/** Поправить бронь: даты, койку, палату целиком, примечание. Что не передано — остаётся. */
export function updateBedBooking(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const a = args || {};
  const cur = loadBooking(db, a.id);
  requireBooked(cur);
  const bed = loadBed(db, a.bed_id === undefined || a.bed_id === null ? cur.bed_id : a.bed_id);
  const checkIn = a.check_in === undefined || a.check_in === null || a.check_in === '' ? cur.check_in : a.check_in;
  const checkOut = a.check_out === undefined || a.check_out === null || a.check_out === '' ? cur.check_out : a.check_out;
  const today = todayYmd();
  // Заезд, который уже прошёл, можно оставить как есть — но не перенести ещё дальше в прошлое.
  checkDates(checkIn, checkOut, checkIn === cur.check_in ? null : today);
  const note = a.note === undefined ? cur.note : checkNote(a.note);
  const wholeWard = a.whole_ward === undefined ? Number(cur.whole_ward) === 1 : !!a.whole_ward;
  if (wholeWard && !wardHasWholePrice(bed)) throw new RpcError('У палаты не задана цена «за всю палату» — укажите её в настройках палаты.', 400);
  const cand = { id: cur.id, patient_id: cur.patient_id, bed_id: bed.id, ward_id: bed.ward_id, whole_ward: wholeWard ? 1 : 0, check_in: checkIn, check_out: checkOut };
  return db.transaction(() => {
    checkConflicts(db, cand, bed);
    db.prepare(`UPDATE bed_bookings SET ward_id = ?, bed_id = ?, whole_ward = ?, check_in = ?, check_out = ?, note = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
      .run(bed.ward_id, bed.id, cand.whole_ward, checkIn, checkOut, note, cur.id);
    return loadRow(db, cur.id);
  })();
}

export function cancelBedBooking(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const cur = loadBooking(db, args && args.id);
  requireBooked(cur);
  db.prepare("UPDATE bed_bookings SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(cur.id);
  return loadRow(db, cur.id);
}

/** Пациент заселён: бронь закрывается госпитализацией. */
export function arriveBedBooking(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const a = args || {};
  const cur = loadBooking(db, a.id);
  requireBooked(cur);
  if (!posInt(a.admission_id)) throw new RpcError('admission_id must be a positive integer.', 400);
  const adm = db.prepare('SELECT id, patient_id, status FROM admissions WHERE id = ?').get(a.admission_id);
  if (!adm) throw new RpcError('Госпитализация не найдена.', 404);
  if (adm.patient_id !== cur.patient_id) throw new RpcError('Это госпитализация другого пациента.', 400);
  db.prepare("UPDATE bed_bookings SET status = 'arrived', admission_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(adm.id, cur.id);
  return loadRow(db, cur.id);
}
