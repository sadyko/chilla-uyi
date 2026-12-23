// RESERVED_PAID_IS_ARRIVAL_V1 — оплата в день приёма и есть приход.
//
// Бронь (QUEUE_RESERVATION_V1) выходила из статуса 'reserved' ТОЛЬКО кнопкой
// «Пришёл». Оплату из этого перехода исключили намеренно: счёт выписывается в
// момент брони, за день-два вперёд, и завтрашняя запись не должна прыгать в
// сегодняшнюю очередь.
//
// Но оплата в кассе — это не выписка счёта. Человек, который платит у окошка в
// день приёма, уже стоит в клинике; кнопку «Пришёл» при этом нажимать никто не
// догадывается — пациент пришёл, это очевидно всем, кроме программы. На боевой
// базе так зависло 223 оплаченные строки за прошедшие дни на 23 045 000 сум: ни
// результата, ни документа, ни талона по ним нет, то есть через систему услуги
// не оказывались вовсе.
//
// Правило: день приёма сегодня или уже прошёл — оплата оживляет бронь.
// День впереди — это предоплата, и бронь остаётся бронью.
//
// Живём в domain/, а не рядом с бронью: queue-reservation.js уже импортирует
// billing.js, и прямой импорт обратно замкнул бы круг.
import { today } from './day.js';
import { markCrmCame } from './crm-arrival.js';   // CRM_ARRIVAL_V1

// Переводим бронь в 'added' — «номер есть, ждёт кассу», — а не сразу в
// 'queued'. Вызывающий (billing.js) следом сам поднимает до 'queued' строки
// ОПЛАЧЕННОГО счёта. Так соседние строки того же талона, оплаченные другим
// счётом, не получают услугу даром: они останутся ждать свою кассу.
const TO_ADDED = "UPDATE visit_services SET status='added' WHERE id=?";
const TO_ADDED_CLEAR = "UPDATE visit_services SET status='added', queue_key=NULL, queue_no=NULL WHERE id=?";

// issueQueueNumbers передаётся параметром, а не импортируется: queue.js тянет
// за собой пол-очереди, а этому модулю нужна ровно одна функция. Заодно её
// легко подменить в тесте.
export function releaseReservationsOnPayment(db, invoiceId, user, issueQueueNumbers) {
  const rows = db.prepare(`
    SELECT vs.id, vs.queue_key, vs.queue_no, v.patient_id,
           substr(v.visit_date, 1, 10) AS day
      FROM visit_services vs
      JOIN visits v        ON v.id = vs.visit_id
      JOIN invoice_items ii ON ii.id = vs.invoice_item_id
     WHERE ii.invoice_id = ? AND vs.status = 'reserved'`).all(invoiceId);
  if (!rows.length) return [];

  const day0 = today(db);
  const seen = new Set();
  const released = [];

  for (const row of rows) {
    // Предоплата за будущий день — не приход.
    if (row.day && row.day > day0) continue;

    // Один номер = один талон, и талон может нести несколько строк. Оживляем
    // его целиком: иначе часть строк осталась бы бронью, а доска показывала бы
    // один и тот же номер в двух состояниях сразу.
    const groupKey = `${row.queue_key || ''}|${row.queue_no == null ? '' : row.queue_no}`;
    if (seen.has(groupKey)) continue;
    seen.add(groupKey);

    const sibs = (row.queue_key && row.queue_no != null)
      ? db.prepare(`SELECT id FROM visit_services
                     WHERE queue_key = ? AND queue_no = ? AND status = 'reserved'`)
          .all(row.queue_key, row.queue_no).map((x) => x.id)
      : [row.id];

    // Докуда дошёл врач в этой линии — максимальный уже вызванный или закрытый
    // номер. Та же мерка, что у кнопки «Пришёл» (checkInReserved).
    const served = row.queue_key
      ? db.prepare(`SELECT MAX(queue_no) m FROM visit_services
                     WHERE queue_key = ? AND status IN ('in_progress','completed','collected','resulted')`)
          .get(row.queue_key)
      : null;
    const maxServed = Number(served && served.m) || 0;

    if (row.queue_no != null && row.queue_no > maxServed) {
      // Пришёл вовремя — забронированный номер остаётся за ним.
      const upd = db.prepare(TO_ADDED);
      for (const id of sibs) upd.run(id);
      released.push({ ids: sibs, number: row.queue_no, reissued: false });
    } else {
      // Врач уже прошёл этот номер. Бронь сгорает: иначе опоздавший встал бы
      // ПЕРЕД теми, кто сидит в коридоре живой очередью.
      const clr = db.prepare(TO_ADDED_CLEAR);
      for (const id of sibs) clr.run(id);
      const tickets = typeof issueQueueNumbers === 'function'
        ? issueQueueNumbers(db, { p_ids: sibs }, user)
        : [];
      released.push({ ids: sibs, number: tickets[0] && tickets[0].number, reissued: true });
    }

    // Карточка колл-центра обязана уйти в «Пришёл» здесь же: визит создан ещё
    // при брони, за сутки-двое, и второй раз его никто не открывает.
    try { markCrmCame(db, row.patient_id, row.day); } catch { /* CRM не обязана быть */ }
  }

  return released;
}
