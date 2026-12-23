// QUEUE_RESERVATION_CRM_V1 — планирование броней из листа «Даты приёма».
//
// Чистая функция без DOM: лист собирает строки, планировщик решает, какие
// вызовы reserve_queue_number из них выйдут. Все ошибки — ДО первого вызова:
// сервер бронирует по одной, и упасть на второй значило бы оставить первую
// висеть уже забронированной при несохранённом листе.
//
// Один врач + один день = один талон: услуги такой группы сливаются в один
// вызов (сервер принимает service_ids массивом и даёт всем один номер —
// checkInReserved потом оживляет их вместе). Разные номера внутри группы —
// противоречие, а не две брони.

export function planReservations(lines) {
  const errors = [];
  const groups = new Map();   // 'doctor|day' -> { doctor_id, day, number, service_ids }

  for (const ln of lines || []) {
    const raw = String(ln.number == null ? '' : ln.number).trim();
    if (!raw || ln.reserved) continue;

    const num = Number(raw);
    if (!Number.isInteger(num) || num <= 0) {
      errors.push(`«${ln.name}» — номер очереди должен быть целым числом от 1.`);
      continue;
    }
    if (!ln.needsDoctor) {
      errors.push(`«${ln.name}» — бронь номера только для консультаций врача.`);
      continue;
    }
    if (!ln.doctor_id) {
      errors.push(`«${ln.name}» — для брони номера выберите врача.`);
      continue;
    }
    if (!ln.date) {
      errors.push(`«${ln.name}» — для брони номера нужна дата.`);
      continue;
    }

    const key = ln.doctor_id + '|' + ln.date;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { doctor_id: ln.doctor_id, day: ln.date, number: num, service_ids: [ln.service_id] });
    } else if (g.number !== num) {
      errors.push(`У одного врача в один день — один номер на все услуги (№${g.number} и №${num}).`);
    } else {
      g.service_ids.push(ln.service_id);
    }
  }

  return { calls: errors.length ? [] : [...groups.values()], errors };
}
