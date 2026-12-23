// WARD_DELETE_V1 — палату, заведённую по ошибке, можно убрать.
//
// Удаление было закрыто для всех ролей, и в справочнике навсегда оставались
// опечатки вроде палаты «sadasd». Открыть его целиком нельзя: на палату
// ссылаются койки, госпитализации, переводы и строки проживания — удали её, и
// история болезни потеряет, где человек лежал.
//
// Поэтому правило простое и проверяется здесь целиком: НЕИСПОЛЬЗОВАННУЮ палату
// удаляем совсем, использованную — не трогаем и объясняем, что делать вместо
// этого (снять «Активен»). Решает не браузер, а внешние ключи в базе: их
// нельзя обойти, забыв про очередную ссылающуюся таблицу.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  const u = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
  u.run('boss', hashPassword('password1'), 'Админ', 'admin');
  u.run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function login(base, username) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'password1' }),
  });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function del(base, cookie, table, id) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table, op: 'delete', filters: [{ col: 'id', op: 'eq', val: id }] }),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, message: (json.error && json.error.message) || '' };
}

const ward = (db, name) => db.prepare("INSERT INTO wards (name) VALUES (?)").run(name).lastInsertRowid;
const exists = (db, table, id) => !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);

test('администратор удаляет палату, которой никто не пользовался', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'boss');
  const id = ward(db, 'sadasd');

  const r = await del(base, cookie, 'wards', id);
  assert.equal(r.status, 200, r.message);
  assert.equal(exists(db, 'wards', id), false, 'опечатка должна исчезнуть из справочника');
});

// Койки — тоже ссылка на палату. Сначала убирают их, потом палату: это и есть
// «палата пустая», а не молчаливое удаление коек заодно.
test('палату с койками просто так не удалить', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'boss');
  const id = ward(db, '305');
  db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?, '1', 'free')").run(id);

  const r = await del(base, cookie, 'wards', id);
  assert.equal(r.status, 409);
  assert.match(r.message, /использ|Активен/i, 'ответ должен объяснять, что делать: ' + r.message);
  assert.equal(exists(db, 'wards', id), true, 'палата на месте');
});

test('пустую койку удалить можно, и тогда палата тоже удаляется', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'boss');
  const id = ward(db, '305');
  const bedId = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?, '1', 'free')").run(id).lastInsertRowid;

  assert.equal((await del(base, cookie, 'beds', bedId)).status, 200);
  assert.equal((await del(base, cookie, 'wards', id)).status, 200);
  assert.equal(exists(db, 'wards', id), false);
});

// История болезни должна помнить, ГДЕ человек лежал. Палату с госпитализациями
// не удаляем никогда — даже давно выписанными.
test('палату, где кто-то лежал, удалить нельзя даже после выписки', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'boss');
  const id = ward(db, '211');
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  db.prepare("INSERT INTO admissions (patient_id, ward_id, status) VALUES (?, ?, 'discharged')").run(pid, id);

  const r = await del(base, cookie, 'wards', id);
  assert.equal(r.status, 409, r.message);
  assert.equal(exists(db, 'wards', id), true, 'иначе история потеряет, где лежал человек');
});

// Койку, на которой кто-то лежал, — тоже.
test('койку с историей госпитализаций удалить нельзя', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'boss');
  const id = ward(db, '211');
  const bedId = db.prepare("INSERT INTO beds (ward_id, code, status) VALUES (?, '1', 'free')").run(id).lastInsertRowid;
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  db.prepare("INSERT INTO admissions (patient_id, ward_id, bed_id, status) VALUES (?,?,?, 'discharged')").run(pid, id, bedId);

  assert.equal((await del(base, cookie, 'beds', bedId)).status, 409);
  assert.equal(exists(db, 'beds', bedId), true);
});

// Справочник палат — админский. Регистратор ими не распоряжается.
test('регистратор палату не удаляет', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'reg');
  const id = ward(db, 'sadasd');

  const r = await del(base, cookie, 'wards', id);
  assert.equal(r.status, 403, r.message);
  assert.equal(exists(db, 'wards', id), true);
});
