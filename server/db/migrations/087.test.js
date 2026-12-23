// WEBSITE_V1 (mig 087) — session_id у заявок сайта: связывает заявку с
// посетительской сессией аналитики (задача W3), не мешая уже работающим
// вставкам без неё. Стиль — как у 083.test.js: :memory:, идемпотентность
// через повторный прогон мигратора, колонка проверяется через PRAGMA.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('087 добавляет колонку session_id в website_requests', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(website_requests)').all().map((c) => c.name);
  assert.ok(cols.includes('session_id'), 'колонка session_id должна существовать');
  db.close();
});

test('087 вставка работает и с session_id, и без него', () => {
  const db = freshDb();
  db.prepare("INSERT INTO website_requests (type, full_name) VALUES ('contact','Ali')").run();
  db.prepare("INSERT INTO website_requests (type, full_name, session_id) VALUES ('contact','Vali','abc123def456')").run();
  const rows = db.prepare('SELECT full_name, session_id FROM website_requests ORDER BY id').all();
  assert.equal(rows[0].session_id, null, 'без session_id — NULL, а не ошибка');
  assert.equal(rows[1].session_id, 'abc123def456');
  db.close();
});

test('087 идемпотентна при повторном прогоне мигратора', () => {
  const db = freshDb();
  migrate(db);
  const cols = db.prepare('PRAGMA table_info(website_requests)').all().map((c) => c.name);
  assert.equal(cols.filter((c) => c === 'session_id').length, 1, 'колонка не дублируется');
  db.close();
});
