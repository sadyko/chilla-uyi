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

// EASYMED_REVIEW telegram-4 — список берёт не «100 последних подключившихся», а
// чаты по делу: сначала с непрочитанным, потом по свежести переписки.
//
// Раньше связки отбирались ORDER BY id DESC LIMIT 100, и только потом
// сортировались по непрочитанному. Со 101-м подключением вопрос пациента,
// подключившегося давно, горел в бейдже (unreadTotal считает все чаты), но не
// попадал ни во вкладку, ни в поиск — ответить на него было негде.
const MANY = 105;
function manyLinks(db) {
  const ins = db.prepare('INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES (?,?,?)');
  for (let i = 0; i < MANY; i++) ins.run(String(1000 + i), '99890' + String(1000000 + i), 'Ч' + i);
}

test('вопрос давно подключившегося пациента виден и при сотне чатов', () => {
  const db = seed();
  manyLinks(db);
  // Пишет самый первый из подключившихся (наименьший id связки).
  db.prepare(
    `INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at)
     VALUES ('1000','in','text','analizlarim tayyormi?','2026-08-20T09:00:00Z')`).run();

  const list = listChats(db, {});
  assert.ok(list.length <= 100, 'список по-прежнему ограничен: ' + list.length);
  assert.equal(list[0].chat_id, '1000', 'чат с непрочитанным в списке и наверху');
  assert.equal(list[0].unread, 1);
  db.close();
});

test('давний чат со свежей перепиской не вытесняется новыми молчащими', () => {
  const db = seed();
  manyLinks(db);
  db.prepare(
    `INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at, read_at)
     VALUES ('1001','in','text','rahmat','2026-08-20T09:00:00Z','2026-08-20T09:05:00Z')`).run();

  const ids = listChats(db, {}).map((c) => c.chat_id);
  assert.ok(ids.includes('1001'), 'прочитанная переписка не вытесняется связками без единого сообщения');
  db.close();
});

test('«ничей» чат с непрочитанным виден и при сотне «ничьих»', () => {
  const db = seed();
  const msg = db.prepare(
    `INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at, read_at)
     VALUES (?,'in','text','salom',?,?)`);
  msg.run('9000', '2026-08-01T09:00:00Z', null);                     // давний и без ответа
  for (let i = 1; i <= MANY; i++) msg.run(String(9000 + i), '2026-08-20T09:00:00Z', '2026-08-20T09:01:00Z');

  const list = listChats(db, {});
  const orphan = list.find((c) => c.chat_id === '9000');
  assert.ok(orphan, 'непрочитанный «ничей» чат не отрезан лимитом');
  assert.equal(list[0].chat_id, '9000');
  db.close();
});
