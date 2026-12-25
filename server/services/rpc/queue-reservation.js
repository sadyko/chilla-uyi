// QUEUE_RESERVATION_V1 — колл-центр бронирует номер очереди к врачу заранее.
//
// Бронь — это обычная строка visit_services со status='reserved', уже несущая
// queue_no (номер, который выбрал оператор) и queue_key doc:<doctor_id>:<day>.
// Так доска показывает её без отдельной таблицы, а очередь ходячих её не
// перебивает (walk-in берёт max(queue_no)+1 — выше любого брони).
//
// Область — ТОЛЬКО консультации к врачу. Лаборатория/процедуры/диагностика
// остаются живой очередью прихода (QUEUE_ON_ARRIVAL_V1).
//
// CRM_SCHEDULE_V1 остаётся в силе: оператор колл-центра НЕ открывает визиты и
// НЕ берёт деньги напрямую (см. routes/callcenter-role.test.js). Здесь он это
// делает только внутри одной проверенной операции — брони — и мы поднимаем
// права локально (actor с ролью регистратора, но с id оператора для аудита),
// а не выдаём колл-центру общее право на визиты и счета.
import { hasAnyRole } from '../roles.js';
import { today } from '../domain/day.js';
import { ensureVisit } from './visits.js';
import { createInvoiceForVisit } from './billing.js';
import { issueQueueNumbers } from './queue.js';
import { markCrmCame } from '../domain/crm-arrival.js';   // CRM_ARRIVAL_V1
import { markVisitArrived } from '../domain/visit-arrival.js';   // VISIT_ARRIVED_V1

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const BOOK_ROLES = ['admin', 'registrar', 'callcenter'];
const CHECKIN_ROLES = ['admin', 'registrar', 'cashier'];

function requireRole(user, allowed) {
  if (!hasAnyRole(user, allowed)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
function isPositiveInt(v) { return Number.isInteger(v) && v > 0; }
function validDay(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }

// Занятые номера в линии врача на день — для выбора свободного при брони.
export function reservedNumbers(db, args, user) {
  requireRole(user, BOOK_ROLES);
  const doctorId = args && args.doctor_id;
  const day = args && args.day;
  if (!isPositiveInt(doctorId)) throw new RpcError('doctor_id must be a positive integer.', 400);
  if (!validDay(day)) throw new RpcError('day must be YYYY-MM-DD.', 400);
  const key = `doc:${doctorId}:${day}`;
  const taken = db.prepare(
    'SELECT queue_no FROM visit_services WHERE queue_key = ? AND queue_no IS NOT NULL ORDER BY queue_no'
  ).all(key).map((r) => r.queue_no);
  return { key, taken };
}

// Забронировать консультацию к врачу на будущий день под выбранным номером.
// Открывает визит дня, добавляет услуги, выставляет счёт (оплата при визите) и
// закрепляет за строками номер со status='reserved'. Всё в одной транзакции.
export function reserveQueueNumber(db, args, user) {
  requireRole(user, BOOK_ROLES);
  const patientId = args && args.patient_id;
  const doctorId = args && args.doctor_id;
  const day = args && args.day;
  const number = args && args.number;
  const serviceIds = args && args.service_ids;
  if (!isPositiveInt(patientId)) throw new RpcError('patient_id must be a positive integer.', 400);
  if (!isPositiveInt(doctorId)) throw new RpcError('doctor_id must be a positive integer.', 400);
  if (!validDay(day)) throw new RpcError('day must be YYYY-MM-DD.', 400);
  if (day < today(db)) throw new RpcError('cannot reserve a past day.', 400);
  if (!isPositiveInt(number)) throw new RpcError('number must be a positive integer.', 400);
  if (!Array.isArray(serviceIds) || serviceIds.length === 0 || !serviceIds.every(isPositiveInt)) {
    throw new RpcError('service_ids must be a non-empty array of positive integers.', 400);
  }
  const key = `doc:${doctorId}:${day}`;

  // CRM_SCHEDULE_V1 — оператор колл-центра сам визит/счёт напрямую не делает.
  // Внутри проверенной брони поднимаем права: роль регистратора, но id
  // оператора остаётся в created_by (аудит не теряется).
  const actor = { id: user.id, role: 'registrar' };

  const run = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) throw new RpcError('doctor not found.', 400);
    // Занятость номера — под замком транзакции: два оператора не забронируют один.
    const clash = db.prepare('SELECT 1 FROM visit_services WHERE queue_key = ? AND queue_no = ?').get(key, number);
    if (clash) throw new RpcError(`number ${number} is already taken for this doctor and day.`, 400);

    const { visit } = ensureVisit(db, { patient_id: patientId, date: day, doctor_id: doctorId }, actor);

    const insert = db.prepare(
      "INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, scheduled_at) VALUES (?, ?, ?, 1, ?, ?, 'added', ?)"
    );
    const vsIds = [];
    for (const sid of serviceIds) {
      const svc = db.prepare('SELECT price, requires_doctor, is_lab FROM services WHERE id = ?').get(sid);
      if (!svc) throw new RpcError(`service ${sid} not found.`, 400);
      // QUEUE_RESERVATION_V1 — бронь только на КОНСУЛЬТАЦИИ к врачу. Услуга без
      // врача или лабораторная встала бы в линию doc:<врач>:<день> при брони, но
      // при сгорании брони issueQueueNumbers перечислит её по типу (lab:/др.) —
      // в ДРУГУЮ линию. Поэтому такие услуги сюда не пускаем (область из спеки).
      if (!svc.requires_doctor || svc.is_lab) {
        throw new RpcError(`service ${sid} is not a doctor consultation and cannot be reserved.`, 400);
      }
      const price = Number(svc.price) || 0;
      vsIds.push(insert.run(visit.id, sid, doctorId, price, price, day + 'T09:00:00Z').lastInsertRowid);
    }

    const { invoice } = createInvoiceForVisit(db, { visit_id: visit.id, visit_service_ids: vsIds }, actor);

    // Метку брони и номер ставим ПОСЛЕДНИМИ — счёт/оплата их не перетрут
    // (billing.js исключает 'reserved' из перевода в 'queued').
    const mark = db.prepare("UPDATE visit_services SET status='reserved', queue_key=?, queue_no=? WHERE id=?");
    for (const id of vsIds) mark.run(key, number, id);

    return { number, queue_key: key, invoice, visit_service_ids: vsIds };
  });
  return run();
}

// Приход по брони. Если врач ещё не прошёл номер — оставляем его, строка
// возвращается в живую линию (status='added', дальше обычная касса → 'queued').
// Если прошёл — бронь сгорает: номер снимаем и выдаём свежий в конец очереди.
export function checkInReserved(db, args, user) {
  requireRole(user, CHECKIN_ROLES);
  const id = args && args.visit_service_id;
  if (!isPositiveInt(id)) throw new RpcError('visit_service_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const row = db.prepare(`SELECT vs.id, vs.status, vs.queue_key, vs.queue_no, vs.visit_id,
                                   v.patient_id, substr(v.visit_date,1,10) AS day
                              FROM visit_services vs
                              JOIN visits v ON v.id = vs.visit_id
                             WHERE vs.id = ?`).get(id);
    if (!row) throw new RpcError('visit_service not found.', 400);
    if (row.status !== 'reserved') throw new RpcError('this line is not a reservation.', 400);

    // Один номер = один талон = один визит пациента к врачу; бронь может нести
    // несколько строк (service_ids — массив). Приход оживляет ВЕСЬ талон, иначе
    // часть строк осталась бы 'reserved' и кнопка «Пришёл» зациклилась бы.
    const sibs = db.prepare(
      "SELECT id FROM visit_services WHERE queue_key = ? AND queue_no = ? AND status = 'reserved'"
    ).all(row.queue_key, row.queue_no).map((x) => x.id);

    // Докуда дошёл врач в этой линии — максимальный уже вызванный/закрытый номер.
    const served = db.prepare(
      "SELECT MAX(queue_no) m FROM visit_services WHERE queue_key = ? AND status IN ('in_progress','completed','collected','resulted')"
    ).get(row.queue_key);
    const maxServed = Number(served && served.m) || 0;

    if (row.queue_no > maxServed) {
      const upd = db.prepare("UPDATE visit_services SET status='added' WHERE id=?");
      for (const sid of sibs) upd.run(sid);
      // CRM_ARRIVAL_V1 — «Пришёл» и есть приход: карточка колл-центра обязана
      // уйти в «Пришёл» здесь, а не ждать открытия визита — он создан ещё при
      // брони, за сутки-двое, и второй раз ensureVisit никто не зовёт.
      markVisitArrived(db, row.visit_id);   // VISIT_ARRIVED_V1 — нажали «Пришёл», значит пришёл
      markCrmCame(db, row.patient_id, row.day);
      return { materialized: true, number: row.queue_no };
    }
    // Опоздал — бронь сгорает, выдаём свежий номер в конец (все строки талона
    // получают ОДИН новый номер: issueQueueNumbers даёт один на пациента+линию).
    const clr = db.prepare("UPDATE visit_services SET status='added', queue_key=NULL, queue_no=NULL WHERE id=?");
    for (const sid of sibs) clr.run(sid);
    const tickets = issueQueueNumbers(db, { p_ids: sibs }, user);
    // Опоздал, бронь сгорела — но пришёл: для колл-центра запись состоялась.
    markVisitArrived(db, row.visit_id);   // VISIT_ARRIVED_V1
    markCrmCame(db, row.patient_id, row.day);
    // EASYMED_REVIEW clinical-visits-queue-10 — операция (тип «Хирургия») талона
    // не получает: issueQueueNumbers её пропускает и возвращает []. Приход
    // всё равно состоялся — номер null, а не 500 с бронью, застрявшей в 'reserved'.
    return { materialized: false, number: tickets[0] ? tickets[0].number : null };
  });
  return run();
}
