// QUEUE_TICKET_DATE_V1 — день приёма на талоне.
//
// Сегодняшний талон обязан остаться прежним, талон на другой день — назвать
// этот день. Ровно на этом различии регистратура читала «нумерация сбилась».

import test from 'node:test';
import assert from 'node:assert/strict';
import { queueDayLabel } from '../views/doc-variants.js';

const ymd = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

test('сегодняшний талон печатается без даты — бланк не меняется', () => {
  assert.equal(queueDayLabel('doc:31:' + ymd(0)), '');
  assert.equal(queueDayLabel('lab:' + ymd(0)), '');
});

test('талон на другой день называет этот день по-русски', () => {
  assert.equal(queueDayLabel('doc:31:2026-09-03'), 'на 3 сентября');
  assert.equal(queueDayLabel('lab:2026-12-31'), 'на 31 декабря');
  assert.equal(queueDayLabel('proc:room:2026-01-01'), 'на 1 января');
});

test('день берётся из ключа очереди — того же, по которому считался номер', () => {
  // Все виды ключей кончаются днём, включая составные.
  for (const key of ['doc:31:2026-09-03', 'img:445:2026-09-03', 'proc:room:2026-09-03', 'oth:12:2026-09-03']) {
    assert.equal(queueDayLabel(key), 'на 3 сентября', key);
  }
});

test('ключа нет или он испорчен — печатаем как раньше, без даты', () => {
  for (const bad of ['', null, undefined, 'n7', 'doc:31:no-date', 'doc:31:2026-13-99x']) {
    assert.equal(queueDayLabel(bad), '', String(bad));
  }
});

test('вчерашний талон тоже помечается — перепечатка не выдаёт себя за сегодня', () => {
  assert.notEqual(queueDayLabel('doc:31:' + ymd(-1)), '');
});
