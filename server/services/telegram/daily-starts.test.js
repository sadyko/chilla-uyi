// TG_DAILY_STARTS_V1 — сколько человек запускает бота каждый день.
//
// Плитки отвечают «сколько подключено всего», график — «растёт ли». Проверяется
// то, на чём такой график обычно врёт: повторные /start от одного человека и
// пустые дни, выпавшие из ряда.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { botStats } from './broadcast.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (1,'П','+998900000021')").run();
  return db;
}
// Местная полночь нужного дня: время лежит в UTC, срезом строки день считать нельзя.
const at = (offsetDays, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const ymd = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;
const msg = (db, chat, when, text = '/start') =>
  db.prepare("INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at) VALUES (?,'in','text',?,?)")
    .run(String(chat), text, when);
const link = (db, chat, when, phone = '998900000021') =>
  db.prepare('INSERT INTO telegram_links (chat_id, phone, tg_name, linked_at) VALUES (?,?,?,?)')
    .run(String(chat), phone, 'Ч', when);
const dayOf = (db, iso) => botStats(db).daily.find((d) => d.day === ymd(db, iso));

test('человек считается один раз — в день первого сообщения', () => {
  const db = seed();
  // /start жмут по многу раз; график не должен считать одного человека десятком.
  msg(db, 100, at(-3, 9));
  msg(db, 100, at(-3, 15));
  msg(db, 100, at(-1, 11));
  assert.equal(dayOf(db, at(-3)).started, 1);
  assert.equal(dayOf(db, at(-1)).started, 0, 'второй день — не второй запуск');
  db.close();
});

test('разные чаты в один день складываются', () => {
  const db = seed();
  msg(db, 100, at(-2)); msg(db, 200, at(-2)); msg(db, 300, at(-2));
  assert.equal(dayOf(db, at(-2)).started, 3);
  db.close();
});

test('рядом видно, сколько дошло до подключения', () => {
  const db = seed();
  msg(db, 100, at(-2)); msg(db, 200, at(-2));
  link(db, 100, at(-2));            // один поделился номером, второй ушёл
  const d = dayOf(db, at(-2));
  assert.equal(d.started, 2);
  assert.equal(d.linked, 1, 'разрыв между запусками и подключениями — это потери');
  db.close();
});

test('пустые дни остаются в ряду — иначе провал не виден', () => {
  const db = seed();
  msg(db, 100, at(-5));
  const s = botStats(db);
  assert.equal(s.daily.length, 30, 'ряд всегда в тридцать дней');
  assert.equal(dayOf(db, at(-4)).started, 0);
  assert.equal(dayOf(db, at(-4)).linked, 0);
  db.close();
});

test('ряд заканчивается сегодняшним днём', () => {
  const db = seed();
  const s = botStats(db);
  assert.equal(s.daily[s.daily.length - 1].day, ymd(db, at(0)));
  assert.equal(s.daily[0].day, ymd(db, at(-29)));
  db.close();
});

test('исходящие бота запуском не считаются', () => {
  const db = seed();
  db.prepare("INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at) VALUES ('100','out','system','привет',?)")
    .run(at(-2));
  assert.equal(dayOf(db, at(-2)).started, 0, 'бот сам себя не запускает');
  db.close();
});

test('старое, вне окна, в ряд не попадает', () => {
  const db = seed();
  msg(db, 100, at(-60));
  assert.equal(botStats(db).daily.reduce((a, d) => a + d.started, 0), 0);
  db.close();
});
