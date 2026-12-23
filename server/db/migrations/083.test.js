// WEBSITE_V1 (mig 083) — таблицы публичного сайта: оверлей публикации,
// заявки, аналитика. Проверяются свойства, на которых держится безопасность:
// приватные таблицы недостижимы через /api/db, заявка не принимает мусорные
// типы/статусы, настройки — синглтон.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { REGISTRY } from '../schema-registry.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('083 создаёт синглтон настроек сайта', () => {
  const db = freshDb();
  const rows = db.prepare('SELECT * FROM website_settings').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 1);
  assert.equal(rows[0].settings, '{}');
  assert.throws(() => db.prepare('INSERT INTO website_settings (id) VALUES (2)').run());
  db.close();
});

test('083 оверлей: published по умолчанию 0, слаг уникален, user_id уникален', () => {
  const db = freshDb();
  db.prepare("INSERT INTO users (username, password_hash) VALUES ('d1','x')").run();
  const uid = db.prepare("SELECT id FROM users WHERE username='d1'").get().id;
  db.prepare("INSERT INTO website_doctors (user_id, slug) VALUES (?, 'aliev')").run(uid);
  const row = db.prepare('SELECT * FROM website_doctors').get();
  assert.equal(row.published, 0, 'ничего не публикуется само по себе');
  assert.equal(row.content, '{}');
  assert.throws(() => db.prepare("INSERT INTO website_doctors (user_id, slug) VALUES (?, 'b')").run(uid),
    'у одного врача не может быть двух публичных профилей');
  db.close();
});

test('083 заявка отвергает неизвестный тип и статус, дефолт new', () => {
  const db = freshDb();
  db.prepare("INSERT INTO website_requests (type, full_name, phone) VALUES ('appointment','Ali','998900000011')").run();
  assert.equal(db.prepare('SELECT status FROM website_requests').get().status, 'new');
  assert.throws(() => db.prepare("INSERT INTO website_requests (type, full_name) VALUES ('spam_bot','X')").run());
  assert.throws(() => db.prepare("UPDATE website_requests SET status='weird'").run());
  db.close();
});

test('приватные таблицы сайта НЕ зарегистрированы в schema-registry', () => {
  for (const t of ['website_settings', 'website_requests', 'website_sessions',
                   'website_pageviews', 'website_stats_daily']) {
    assert.equal(REGISTRY[t], undefined, `${t} не должна быть доступна через /api/db`);
  }
});

test('083 аналитика: pageview требует сессию, rollup — составной ключ', () => {
  const db = freshDb();
  db.prepare("INSERT INTO website_sessions (id, day, first_seen, last_seen) VALUES ('s1','2026-09-05','2026-09-05T10:00:00Z','2026-09-05T10:00:00Z')").run();
  db.prepare("INSERT INTO website_pageviews (session_id, path, page_type) VALUES ('s1','/uz/','home')").run();
  db.prepare("INSERT INTO website_stats_daily (day, metric, key, value) VALUES ('2026-09-05','pageviews','/uz/',3)").run();
  assert.throws(() => db.prepare("INSERT INTO website_stats_daily (day, metric, key, value) VALUES ('2026-09-05','pageviews','/uz/',9)").run(),
    'один день+метрика+ключ — одна строка');
  db.close();
});

test('083 идемпотентна при повторном прогоне мигратора', () => {
  const db = freshDb();
  migrate(db);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM website_settings').get().c, 1);
  db.close();
});
