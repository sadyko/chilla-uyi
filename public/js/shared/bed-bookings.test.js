// BED_BOOKING_V1 — арифметика броней: ночи, пересечения, срок, ближайшая бронь койки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nights, overlaps, bookingConflict, dueState, nextBookingForBed, shortRange, BOOKING_MAX_NIGHTS } from './bed-bookings.js';

const B = (over) => ({ id: 1, bed_id: 1, ward_id: 10, whole_ward: 0, status: 'booked', check_in: '2026-11-20', check_out: '2026-11-30', ...over });

test('ночи: выезд не включается', () => {
  assert.equal(nights('2026-11-20', '2026-11-30'), 10);
  assert.equal(nights('2026-11-20', '2026-11-21'), 1);
  assert.equal(nights('2026-11-20', '2026-11-20'), 0);
  assert.equal(nights('2026-12-30', '2027-01-02'), 3);
  assert.equal(nights('2026-02-31', '2026-03-02'), null);
  assert.equal(nights('', '2026-03-02'), null);
  assert.equal(BOOKING_MAX_NIGHTS, 365);
});

test('пересечение: день выезда одной — свободен для заезда другой', () => {
  const a = { check_in: '2026-11-20', check_out: '2026-11-30' };
  assert.equal(overlaps(a, { check_in: '2026-11-30', check_out: '2026-12-05' }), false, 'заезд в день выезда');
  assert.equal(overlaps(a, { check_in: '2026-11-10', check_out: '2026-11-20' }), false, 'выезд в день заезда');
  assert.equal(overlaps(a, { check_in: '2026-11-29', check_out: '2026-12-05' }), true);
  assert.equal(overlaps(a, { check_in: '2026-11-10', check_out: '2026-11-21' }), true);
  assert.equal(overlaps(a, { check_in: '2026-11-22', check_out: '2026-11-25' }), true, 'внутри');
  assert.equal(overlaps(a, { check_in: '2026-11-01', check_out: '2026-12-31' }), true, 'снаружи');
});

test('конфликт: та же койка; палата целиком — вся палата; чужая палата — нет; отменённые и сама бронь не считаются', () => {
  const mine = B({ id: null });
  assert.equal(bookingConflict(mine, []), null);
  const sameBed = B({ id: 7, check_in: '2026-11-25', check_out: '2026-12-01' });
  assert.equal(bookingConflict(mine, [sameBed]), sameBed);
  assert.equal(bookingConflict(mine, [B({ id: 7, check_in: '2026-11-30', check_out: '2026-12-05' })]), null, 'встык — не конфликт');
  const otherBed = B({ id: 8, bed_id: 2 });
  assert.equal(bookingConflict(mine, [otherBed]), null, 'другая койка той же палаты');
  assert.equal(bookingConflict({ ...mine, whole_ward: 1 }, [otherBed]), otherBed, 'хочу всю палату — мешает любая бронь в ней');
  assert.equal(bookingConflict(mine, [B({ id: 9, bed_id: 2, whole_ward: 1 })]).id, 9, 'палата забронирована целиком — мешает любой койке в ней');
  assert.equal(bookingConflict(mine, [B({ id: 9, bed_id: 5, ward_id: 11, whole_ward: 1 })]), null, 'другая палата');
  assert.equal(bookingConflict(mine, [B({ id: 7, status: 'cancelled' })]), null);
  assert.equal(bookingConflict(mine, [B({ id: 7, status: 'arrived' })]), null, 'заселённая бронь уже стала госпитализацией');
  assert.equal(bookingConflict(B({ id: 7 }), [B({ id: 7 })]), null, 'сама с собой');
});

test('срок брони относительно сегодня', () => {
  const b = B();
  assert.deepEqual(dueState(b, '2026-11-15'), { kind: 'future', days: 5 });
  assert.deepEqual(dueState(b, '2026-11-20'), { kind: 'today', days: 0 });
  assert.deepEqual(dueState(b, '2026-11-23'), { kind: 'overdue', days: 3 });
  assert.deepEqual(dueState(b, '2026-12-01'), { kind: 'past', days: 1 }, 'срок прошёл целиком');
});

test('ближайшая бронь койки: своя или на всю палату; прошедшие и отменённые не в счёт', () => {
  const bed = { id: 1, ward_id: 10 };
  const list = [
    B({ id: 1, check_in: '2026-12-10', check_out: '2026-12-20' }),
    B({ id: 2, check_in: '2026-11-20', check_out: '2026-11-30' }),
    B({ id: 3, bed_id: 2, check_in: '2026-11-18', check_out: '2026-11-25' }),
    B({ id: 4, check_in: '2026-11-01', check_out: '2026-11-05' }),
    B({ id: 5, check_in: '2026-11-16', check_out: '2026-11-19', status: 'cancelled' }),
  ];
  assert.equal(nextBookingForBed(list, bed, '2026-11-16').id, 2);
  assert.equal(nextBookingForBed(list, bed, '2026-11-25').id, 2, 'идущая сейчас бронь — ближайшая');
  assert.equal(nextBookingForBed(list, bed, '2026-11-30').id, 1, 'в день выезда койка уже не её');
  assert.equal(nextBookingForBed(list, { id: 3, ward_id: 10 }, '2026-11-16'), null);
  const whole = B({ id: 6, bed_id: 2, whole_ward: 1, check_in: '2026-11-17', check_out: '2026-11-19' });
  assert.equal(nextBookingForBed([...list, whole], bed, '2026-11-16').id, 6, 'палата целиком видна на каждой койке');
  assert.equal(nextBookingForBed([], bed, '2026-11-16'), null);
});

test('короткая запись срока', () => {
  assert.equal(shortRange('2026-11-20', '2026-11-30'), '20.11–30.11');
  assert.equal(shortRange('2026-12-30', '2027-01-02'), '30.12–02.01');
});
