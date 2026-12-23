// TELEGRAM_PUSH_OPENED_V1 — «сколько человек вернулись в бота после рассылки».
//
// Владелец просил «сколько посмотрели». Такого числа у Telegram НЕТ: ботам он
// не сообщает ни о прочтении, ни об открытии сообщения — ни флагом, ни
// событием. Нарисовать «просмотрено» можно, но это была бы выдуманная цифра, а
// решения по ней принимались бы как по настоящей.
//
// Что известно достоверно: когда человек в последний раз что-то делал в боте
// (telegram_links.last_seen_at — его обновляет любой входящий апдейт, см.
// flow.js::touch). Значит можно честно считать тех, кто ПОСЛЕ рассылки в бота
// заходил: написал, нажал кнопку меню, забрал документ. Это не «прочитал», это
// «вернулся», и называться в интерфейсе должно именно так.
//
// Границы, которые проверяются здесь:
//   · считаем только тех, кому сообщение реально ушло (status='sent');
//   · активность СТРОГО после отправки — то, что человек заходил вчера, к
//     сегодняшней рассылке отношения не имеет;
//   · заблокировавшие бота не считаются, даже если были активны до блокировки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { broadcastStats } from './broadcast.js';

const AT = '2026-10-10T08:00:00Z';
const BEFORE = '2026-10-10T07:00:00Z';
const AFTER = '2026-10-10T09:30:00Z';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO telegram_broadcasts (id, text_ru, audience_count, status, created_at, finished_at)
              VALUES (1, 'Текст', 4, 'done', ?, ?)`).run(BEFORE, AT);
  const link = (chat, lastSeen) => db.prepare(
    'INSERT INTO telegram_links (chat_id, phone, last_seen_at) VALUES (?,?,?)').run(chat, '99890' + chat, lastSeen);
  const target = (chat, status) => db.prepare(
    "INSERT INTO telegram_broadcast_targets (broadcast_id, chat_id, status) VALUES (1,?,?)").run(chat, status);

  link('1001', AFTER);   target('1001', 'sent');      // доставлено + вернулся
  link('1002', BEFORE);  target('1002', 'sent');      // доставлено, но заходил ДО
  link('1003', null);    target('1003', 'sent');      // доставлено, в боте не появлялся
  link('1004', AFTER);   target('1004', 'blocked');   // заблокировал бота
  return db;
}

test('«вернулись» — только те, кто заходил после отправки и кому дошло', () => {
  const db = seed();
  const st = broadcastStats(db, 1);
  assert.equal(st.sent, 3, 'доставлено троим');
  assert.equal(st.blocked, 1);
  assert.equal(st.opened, 1, 'вернулся один: активность до рассылки и блокировка не в счёт');
  db.close();
});

test('«вернулись» никогда не больше доставленных', () => {
  const db = seed();
  const st = broadcastStats(db, 1);
  assert.ok(st.opened <= st.sent, 'иначе число читалось бы как выдуманное');
  db.close();
});

test('рассылка без доставок даёт ноль, а не пустоту', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO telegram_broadcasts (id, text_ru, audience_count, status, created_at)
              VALUES (7, 'Пусто', 0, 'done', ?)`).run(AT);
  const st = broadcastStats(db, 7);
  assert.equal(st.opened, 0);
  assert.equal(st.total, 0);
  db.close();
});

// Боевой случай: один chat_id может иметь НЕСКОЛЬКО связок (один телефон на
// семью, повторная привязка — на боевой базе 346 связок на 343 чата). Обычный
// COUNT(*) умножал человека на число его связок и выдавал «вернулись 4» при
// двух доставленных: 200%, число, которое само себя опровергает.
test('человек с двумя связками считается один раз', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO telegram_broadcasts (id, text_ru, audience_count, status, created_at, finished_at)
              VALUES (2, 'Текст', 1, 'done', ?, ?)`).run(BEFORE, AT);
  // Две связки на ОДИН чат: старая отвязанная и текущая. Частичный уникальный
  // индекс (chat_id) WHERE revoked_at IS NULL это разрешает — ровно так на
  // боевой базе и получились 346 связок на 343 чата.
  db.prepare('INSERT INTO telegram_links (chat_id, phone, last_seen_at, revoked_at) VALUES (?,?,?,?)').run('2001', '998900000001', AFTER, AT);
  db.prepare('INSERT INTO telegram_links (chat_id, phone, last_seen_at) VALUES (?,?,?)').run('2001', '998900000002', AFTER);
  db.prepare("INSERT INTO telegram_broadcast_targets (broadcast_id, chat_id, status) VALUES (2,'2001','sent')").run();

  const st = broadcastStats(db, 2);
  assert.equal(st.sent, 1);
  assert.equal(st.opened, 1, 'один человек — одна единица, сколько бы связок у него ни было');
  db.close();
});
