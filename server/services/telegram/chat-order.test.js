// TELEGRAM_UNREAD_FIRST_V1 — порядок чатов в списке.
//
// Проверяется не «сортировка отработала», а обещание сотруднику: то, что ждёт
// ответа, лежит сверху. Дата одна этого не даёт — вчерашний вопрос без ответа
// уходил под сегодняшнюю переписку, где уже всё отвечено.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { listChats, markRead } from './chat.js';

// Чат со связкой и одним сообщением заданной свежести.
function chat(db, { id, phone, at, dir = 'in', read = true }) {
  db.prepare('INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES (?,?,?)').run(id, phone, 'Ч' + id);
  db.prepare(
    `INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at, read_at)
     VALUES (?,?,'text',?,?,?)`).run(id, dir, 'привет', at, read || dir === 'out' ? at : null);
}
const order = (db) => listChats(db, {}).map((c) => c.chat_id);

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  return db;
}

test('чат с непрочитанным поднимается над более свежим прочитанным', () => {
  const db = seed();
  chat(db, { id: '10', phone: '998900000021', at: '2026-08-18T09:00:00Z', read: false });  // вчера, без ответа
  chat(db, { id: '20', phone: '998901112244', at: '2026-08-20T09:00:00Z', read: true });   // сегодня, отвечено

  assert.deepEqual(order(db), ['10', '20'], 'долг клиники — первым, несмотря на дату');
  db.close();
});

test('внутри непрочитанных — свежие первыми', () => {
  const db = seed();
  chat(db, { id: '10', phone: '998900000021', at: '2026-08-18T09:00:00Z', read: false });
  chat(db, { id: '20', phone: '998901112244', at: '2026-08-20T09:00:00Z', read: false });
  chat(db, { id: '30', phone: '998901112255', at: '2026-08-19T09:00:00Z', read: false });

  assert.deepEqual(order(db), ['20', '30', '10']);
  db.close();
});

test('внутри прочитанных порядок по дате не изменился', () => {
  const db = seed();
  chat(db, { id: '10', phone: '998900000021', at: '2026-08-18T09:00:00Z' });
  chat(db, { id: '20', phone: '998901112244', at: '2026-08-20T09:00:00Z' });

  assert.deepEqual(order(db), ['20', '10']);
  db.close();
});

test('прочитанный чат опускается на своё место по дате', () => {
  const db = seed();
  chat(db, { id: '10', phone: '998900000021', at: '2026-08-18T09:00:00Z', read: false });
  chat(db, { id: '20', phone: '998901112244', at: '2026-08-20T09:00:00Z', read: true });
  assert.deepEqual(order(db), ['10', '20']);

  markRead(db, '10');
  assert.deepEqual(order(db), ['20', '10'], 'ответили — чат больше не держится наверху');
  db.close();
});

test('несвязанный чат с непрочитанным тоже наверху, а не хвостом списка', () => {
  const db = seed();
  chat(db, { id: '10', phone: '998900000021', at: '2026-08-20T09:00:00Z', read: true });
  // TELEGRAM_ORPHAN_CHAT_V1 — сообщение с неизвестного номера: связки нет.
  db.prepare(
    `INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at)
     VALUES ('1000000001','in','text','analizlari tayyor?','2026-08-19T04:56:55Z')`).run();

  const list = listChats(db, {});
  assert.equal(list[0].chat_id, '1000000001', 'ничей чат тоже ждёт ответа');
  assert.equal(list[0].unlinked, true);
  assert.equal(list[1].chat_id, '10');
  db.close();
});
