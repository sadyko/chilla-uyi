// DAY_VISIT_V1 — the visit model: a visit is ONE CALENDAR DAY (00:00–23:59)
// per patient. The UI works in SERVICES; each service lands on the visit of
// its own date, and the visit row exists for statistics (counts, journals).
// ensure_visit is the single entry point: find the patient's visit for the
// given day or create it — so "how many visits" is computed here, in the
// backend, never hand-managed by the client.

import { hasAnyRole } from '../roles.js';
import { markCrmCame } from '../domain/crm-arrival.js';   // CRM_ARRIVAL_V1
import { today, localDate } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const ENSURE_ROLES = ['admin', 'registrar', 'doctor', 'nurse'];

function requireRole(user, allowed) {
  // MULTI_ROLE_SERVER_V1 — extras count too, not the primary role alone.
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

// args: { patient_id, date (ISO datetime or YYYY-MM-DD), doctor_id?,
//         visit_type?, referral_source_id?, branch_id?, notes? }
// Returns { visit, created } — the day's visit row, creating it if absent.
export function ensureVisit(db, args, user) {
  requireRole(user, ENSURE_ROLES);

  const patientId = args && args.patient_id;
  if (!isPositiveInt(patientId)) {
    throw new RpcError('patient_id must be a positive integer.', 400);
  }
  const rawDate = args && typeof args.date === 'string' ? args.date.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}/.test(rawDate)) {
    throw new RpcError('date must be ISO (YYYY-MM-DD or full datetime).', 400);
  }
  // EASYMED_REVIEW clinical-visits-queue-2 — день визита — МЕСТНЫЙ день клиники
  // (CLINIC_DAY_V1). Мастер записи шлёт время в UTC: услуга без врача на
  // местную полночь 24-го приходит как 2026-12-23T19:00Z, и срез строки отдавал
  // её визиту 23-го. Полное время переводим в местную дату тем же SQLite
  // 'localtime', что и весь остальной код (domain/day.js); дата без времени —
  // уже местный день, её берём как есть.
  let day = rawDate.slice(0, 10);
  if (rawDate.length > 10) {
    day = db.prepare("SELECT date(?, 'localtime') d").get(rawDate).d;
    if (!day) throw new RpcError('date must be ISO (YYYY-MM-DD or full datetime).', 400);
  }
  const whenIso = rawDate.length > 10 ? rawDate : day + 'T09:00:00Z';

  const optInt = (v, name) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!isPositiveInt(n)) throw new RpcError(name + ' must be a positive integer.', 400);
    return n;
  };
  const doctorId = optInt(args.doctor_id, 'doctor_id');
  const branchId = optInt(args.branch_id, 'branch_id');
  const sourceId = optInt(args.referral_source_id, 'referral_source_id');
  const visitType = typeof args.visit_type === 'string' && args.visit_type ? args.visit_type : 'outpatient';
  const notes = typeof args.notes === 'string' ? args.notes.slice(0, 1000) : '';

  // CRM_AUTO_CAME_V1 — the patient actually showed up for a service: their
  // still-active CRM leads (incl. an earlier no_show) auto-flip to «Пришёл».
  // Only leads linked via patient_id flip — phone matching is unsafe.
  //
  // CRM_FUTURE_LEAD_V2 — but NOT a lead booked for a later day. Turning up for
  // today's blood test used to close every open lead the patient had, including
  // a consultation booked for next month: the appointment vanished from the
  // scheduled list and the funnel counted a conversion that had not happened.
  // A lead is closed by this visit only if it was for this day or earlier;
  // an undated (walk-in) lead still closes, as before.
  // CRM_ARRIVAL_V1 — само правило теперь в domain/crm-arrival.js: открытие
  // визита не единственный способ узнать, что пациент пришёл (бронь номера
  // создаёт визит заранее, а приходят по ней через «Пришёл» и кассу).
  // EASYMED_REVIEW clinical-visits-queue-4 — но только если день записи уже
  // наступил. Визит на будущий день открывают заранее (бронь колл-центра,
  // запись мастером на следующую неделю), и это не приход: лид закроет сам
  // приход — этот же вызов в тот день, «Пришёл» по брони или касса. Та же
  // граница, что у markVisitArrived и у оплаты (billing.js).
  const flipCrmToCame = () => (day <= today(db) ? markCrmCame(db, patientId, day) : 0);

  const run = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId)) {
      throw new RpcError('patient not found.', 400);
    }
    // One visit per patient per day: match on the LOCAL date of visit_date
    // (clinical-visits-queue-2 — the UTC date part put a local-midnight visit
    // on the previous day). Cancelled/no-show days don't swallow new bookings —
    // a fresh visit row is opened for the same day instead.
    const existing = db.prepare(`
      SELECT * FROM visits
       WHERE patient_id = ? AND ${localDate('visit_date')} = ?
         AND status NOT IN ('cancelled', 'no_show')
       ORDER BY id LIMIT 1
    `).get(patientId, day);
    if (existing) {
      // Backfill a doctor onto a doctor-less day visit (first assigned wins).
      if (doctorId && existing.doctor_id == null) {
        db.prepare('UPDATE visits SET doctor_id = ? WHERE id = ?').run(doctorId, existing.id);
        existing.doctor_id = doctorId;
      }
      // REFERRAL_BACKFILL_V1 — источник направления тоже досыпаем на уже
      // существующий визит дня, если он ещё не проставлен. ensureVisit —
      // find-or-create, и визит на этот день почти всегда уже создан
      // (регистрация, ранняя услуга), поэтому раньше referral_source_id,
      // выбранный в мастере записи, МОЛЧА терялся — и отчёт «Рефералы»
      // оставался пустым, хотя направление указали. Первый заданный побеждает,
      // как и у врача: случайно перезаписать уже привязанный источник нельзя.
      if (sourceId && existing.referral_source_id == null) {
        db.prepare('UPDATE visits SET referral_source_id = ? WHERE id = ?').run(sourceId, existing.id);
        existing.referral_source_id = sourceId;
      }
      flipCrmToCame();
      return { visit: existing, created: false };
    }

    if (doctorId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) {
      throw new RpcError('doctor not found.', 400);
    }
    const info = db.prepare(`
      INSERT INTO visits (patient_id, doctor_id, branch_id, visit_date, visit_type, status, referral_source_id, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)
    `).run(patientId, doctorId, branchId, whenIso, visitType, sourceId, notes, user.id);
    flipCrmToCame();
    return { visit: db.prepare('SELECT * FROM visits WHERE id = ?').get(info.lastInsertRowid), created: true };
  });

  return run();
}

// EASYMED_REVIEW clinical-visits-queue-6 — перенос записи из «Календаря записи».
//
// Запись в календаре — строки услуг визита (visit_services) с врачом и временем
// scheduled_at; визит — день пациента (DAY_VISIT_V1 выше). Время строки браузер
// через /api/db не пишет, а прежний календарь писал visits.room_id/service_id,
// которых в базе нет, — перенос не работал. Здесь он одной транзакцией:
//   * строки получают новое время и, если врач задан, нового врача (null — «Не назначено»);
//   * если переносятся ВСЕ строки визита (или у визита их нет), едет и визит:
//     visit_date и врач визита;
//   * на другой день — только визит целиком: визит и есть день, и часть его
//     услуг в другой день числилась бы в визите чужого дня;
//   * строку с номером очереди (бронь, выданный талон) или уже начатую не
//     двигаем: номер привязан к врачу и дню, приём уже идёт.
// args: { visit_id, visit_service_ids: [...], start (ISO datetime), doctor_id? (int | null) }
const MOVE_ROLES = ['admin', 'registrar'];
const MOVABLE_LINE = new Set(['added', 'queued', 'released']);
export const MOVE_LOCKED_MSG = 'Запись уже в очереди или принята — перенести её нельзя.';
export const MOVE_PARTIAL_DAY_MSG = 'На другой день переносится только визит целиком. У пациента в этот день есть и другие услуги — эту запишите на новый день заново.';

export function moveBooking(db, args, user) {
  requireRole(user, MOVE_ROLES);

  const visitId = args && args.visit_id;
  if (!isPositiveInt(visitId)) throw new RpcError('visit_id must be a positive integer.', 400);
  const ids = args && args.visit_service_ids !== undefined ? args.visit_service_ids : [];
  if (!Array.isArray(ids) || !ids.every(isPositiveInt) || new Set(ids).size !== ids.length) {
    throw new RpcError('visit_service_ids must be an array of distinct positive integers.', 400);
  }
  const rawStart = args && typeof args.start === 'string' ? args.start.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawStart) || Number.isNaN(Date.parse(rawStart))) {
    throw new RpcError('start must be an ISO datetime.', 400);
  }
  const start = new Date(rawStart).toISOString();
  const setDoctor = !!args && Object.prototype.hasOwnProperty.call(args, 'doctor_id');
  const doctorId = setDoctor ? args.doctor_id : undefined;
  if (setDoctor && doctorId !== null && !isPositiveInt(doctorId)) {
    throw new RpcError('doctor_id must be a positive integer or null.', 400);
  }

  const run = db.transaction(() => {
    const visit = db.prepare('SELECT id, visit_date FROM visits WHERE id = ?').get(visitId);
    if (!visit) throw new RpcError('visit not found.', 400);
    if (setDoctor && doctorId !== null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) {
      throw new RpcError('doctor not found.', 400);
    }
    // Выданный товар (clinic_item_id) — не запись в расписании.
    const lines = db.prepare('SELECT id, status, queue_no FROM visit_services WHERE visit_id = ? AND clinic_item_id IS NULL').all(visitId);
    if (lines.length && !ids.length) throw new RpcError('visit_service_ids: the visit has services — name the ones to move.', 400);
    const byId = new Map(lines.map((r) => [r.id, r]));
    for (const id of ids) {
      const r = byId.get(id);
      if (!r) throw new RpcError(`visit_service ${id} does not belong to this visit.`, 400);
      if (r.queue_no != null || !MOVABLE_LINE.has(r.status)) throw new RpcError(MOVE_LOCKED_MSG, 400);
    }
    const whole = ids.length === lines.length;
    if (!whole && localDay(db, start) !== localDay(db, visit.visit_date)) throw new RpcError(MOVE_PARTIAL_DAY_MSG, 400);

    const moveLine = setDoctor
      ? db.prepare('UPDATE visit_services SET scheduled_at = ?, doctor_id = ? WHERE id = ?')
      : db.prepare('UPDATE visit_services SET scheduled_at = ? WHERE id = ?');
    for (const id of ids) {
      if (setDoctor) moveLine.run(start, doctorId, id); else moveLine.run(start, id);
    }
    if (whole) {
      if (setDoctor) db.prepare('UPDATE visits SET visit_date = ?, doctor_id = ? WHERE id = ?').run(start, doctorId, visitId);
      else db.prepare('UPDATE visits SET visit_date = ? WHERE id = ?').run(start, visitId);
    }
    return { visit: db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId), moved: ids.length, whole };
  });
  return run();
}

function localDay(db, iso) {
  return db.prepare("SELECT date(?, 'localtime') d").get(iso).d;
}
