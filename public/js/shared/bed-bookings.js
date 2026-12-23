// public/js/shared/bed-bookings.js
// BED_BOOKING_V1 — арифметика броней коек: ночи, пересечения, срок, ближайшая
// бронь койки. Чистые функции без DOM и сети: их зовут сервер
// (rpc/bed-bookings.js), табло коек и тесты под Node.
//
// Бронь — { bed_id, ward_id, whole_ward, check_in, check_out, status }.
// Даты — 'YYYY-MM-DD'; день выезда не включается: с 20.11 по 30.11 — десять
// ночей, и 30.11 койку уже можно обещать следующему.
import { daysSinceEpoch } from './license-code.js';

export const BOOKING_MAX_NIGHTS = 365;

export function nights(checkIn, checkOut) {
  const a = daysSinceEpoch(checkIn), b = daysSinceEpoch(checkOut);
  return a == null || b == null ? null : b - a;
}

// Полуоткрытые отрезки: встык — не пересечение.
export function overlaps(a, b) {
  return a.check_in < b.check_out && b.check_in < a.check_out;
}

/**
 * Какая из существующих броней мешает кандидату: та же койка на те же дни,
 * либо любая бронь той же палаты, когда одна из двух берёт палату целиком.
 * Отменённые и заселённые не мешают; сама бронь (тот же id) — тоже.
 */
export function bookingConflict(candidate, existing) {
  for (const e of existing || []) {
    if (candidate.id != null && e.id === candidate.id) continue;
    if (e.status && e.status !== 'booked') continue;
    if (!overlaps(candidate, e)) continue;
    const sameWard = e.ward_id === candidate.ward_id;
    if (e.bed_id === candidate.bed_id || (sameWard && (Number(candidate.whole_ward) === 1 || Number(e.whole_ward) === 1))) return e;
  }
  return null;
}

// Срок брони относительно сегодняшнего дня.
//   future  — заезд впереди (days — через сколько);
//   today   — заезд сегодня;
//   overdue — заезд прошёл, а пациент не заселён (days — на сколько);
//   past    — прошёл и выезд (days — сколько дней назад).
export function dueState(b, today) {
  if (b.check_out <= today) return { kind: 'past', days: nights(b.check_out, today) };
  const diff = nights(today, b.check_in);
  if (diff > 0) return { kind: 'future', days: diff };
  if (diff === 0) return { kind: 'today', days: 0 };
  return { kind: 'overdue', days: -diff };
}

// Ближайшая действующая бронь койки: своя или на всю её палату; идущая сейчас
// считается ближайшей. null — койка никому не обещана.
export function nextBookingForBed(bookings, bed, today) {
  let best = null;
  for (const b of bookings || []) {
    if (b.status && b.status !== 'booked') continue;
    if (b.check_out <= today) continue;
    const mine = b.bed_id === bed.id || (Number(b.whole_ward) === 1 && b.ward_id === bed.ward_id);
    if (!mine) continue;
    if (!best || b.check_in < best.check_in) best = b;
  }
  return best;
}

const dm = (ymd) => String(ymd || '').slice(8, 10) + '.' + String(ymd || '').slice(5, 7);
export function shortRange(checkIn, checkOut) { return dm(checkIn) + '–' + dm(checkOut); }
