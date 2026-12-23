// CRM_ARRIVAL_V1 — когда лид колл-центра становится «Пришёл».
//
// Правило одно на всю систему, а событий прихода несколько, и раньше правило
// жило ВНУТРИ ensureVisit (visits.js) — то есть срабатывало только там, где
// визит СОЗДАЁТСЯ. Для брони номера это мимо: визит создаётся в день брони,
// за сутки-двое до прихода, а сам приход («Пришёл» на доске очереди) и оплата
// в кассе визит уже не создают. Карточка в колл-центре так и оставалась
// «Записан» у пациента, который пришёл и заплатил.
//
// Поэтому правило вынесено сюда, к деньгам и датам (domain/), и зовётся из
// ВСЕХ точек, где клиника узнаёт, что пациент на месте:
//   • ensureVisit         — визит открыт (регистратура, мастер записи);
//   • checkInReserved     — нажали «Пришёл» по брони;
//   • recordPayment       — приняли деньги (в кассу приходят ногами).
//
// ГРАНИЦЫ — те же, что были, и менять их нельзя:
//   • только лиды, привязанные к пациенту (patient_id). Совпадение по телефону
//     небезопасно: один номер на семью закрыл бы чужую запись;
//   • только живые статусы. 'not_qualified'/'cancelled'/'came' не воскресают;
//   • CRM_FUTURE_LEAD_V2 — лид на БУДУЩИЙ день не закрывается: приход на
//     сегодняшний анализ не отменяет консультацию, записанную на месяц вперёд.
//     Лид без даты (walk-in) закрывается, как и раньше.
const LIVE = ['in_process', 'recall', 'scheduled', 'approved', 'no_show'];

export function markCrmCame(db, patientId, day) {
  if (!Number.isInteger(patientId) || patientId <= 0) return 0;
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(day)) return 0;
  const info = db.prepare(`
    UPDATE crm_requests
       SET status = 'came', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE patient_id = ?
       AND status IN (${LIVE.map(() => '?').join(',')})
       AND (scheduled_date IS NULL OR scheduled_date = '' OR date(scheduled_date) <= date(?))
  `).run(patientId, ...LIVE, day.slice(0, 10));
  return info.changes;
}
