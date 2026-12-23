// WARD_BED_EDIT_V1 — «Настройки → Стационар → Палаты / Кровати»: правка палат и коек.
//
// Тот же запрос, что шлёт форма раздела (settings-hub.js, save()): update со
// ВСЕМИ полями формы + active и `.select().single()`. Тест закрепляет, что
// у администратора создание, переименование, смена цены/режима, перенос койки
// в другую палату и удаление проходят, а не-администратору сервер отказывает
// ясным 403 (запись палат и коек — только admin, см. schema-registry.js).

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

async function call(base, cookie, body) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const byId = (id) => [{ col: 'id', op: 'eq', val: id }];
const WARD_FORM = { name: 'Палата 1', type: 'general', billing_mode: 'daily', price_per_day: 100, price_per_hour: 0, price_whole_day: 500, price_whole_hour: 0 };

test('admin: ward create -> edit -> list -> delete, as the settings form sends it', async () => {
  const { server, base } = await startServer();
  try {
    const c = await login(base, 'boss');
    let r = await call(base, c, { table: 'wards', op: 'insert', values: WARD_FORM, returning: true, single: 'single' });
    assert.equal(r.status, 200);
    const id = r.json.data.id;

    r = await call(base, c, { table: 'wards', op: 'update', filters: byId(id), returning: true, single: 'single',
      values: { ...WARD_FORM, name: 'Палата 2', type: 'icu', billing_mode: 'hourly', price_per_hour: 7, price_whole_day: 900, active: 1 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.name, 'Палата 2');
    assert.equal(r.json.data.type, 'icu');
    assert.equal(r.json.data.billing_mode, 'hourly');
    assert.equal(r.json.data.price_whole_day, 900);

    r = await call(base, c, { table: 'wards', op: 'select', columns: '*', order: [{ col: 'name', asc: true }], limit: 500 });
    assert.equal(r.json.data.length, 1);
    assert.equal(r.json.data[0].name, 'Палата 2');

    r = await call(base, c, { table: 'wards', op: 'delete', filters: byId(id) });
    assert.equal(r.status, 200);
  } finally { server.close(); }
});

test('admin: bed create -> rename -> move to another ward -> deactivate -> delete', async () => {
  const { server, base } = await startServer();
  try {
    const c = await login(base, 'boss');
    const w = async (name) => (await call(base, c, { table: 'wards', op: 'insert', values: { ...WARD_FORM, name }, returning: true, single: 'single' })).json.data.id;
    const w1 = await w('A'); const w2 = await w('B');

    let r = await call(base, c, { table: 'beds', op: 'insert', values: { code: 'B-1', ward_id: w1 }, returning: true, single: 'single' });
    assert.equal(r.status, 200);
    const id = r.json.data.id;
    assert.equal(r.json.data.status, 'free');

    r = await call(base, c, { table: 'beds', op: 'update', filters: byId(id), returning: true, single: 'single', values: { code: 'B-2', ward_id: w2, active: 1 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.code, 'B-2');
    assert.equal(r.json.data.ward_id, w2);

    // список, как его просит раздел: койки с названием палаты, порядок по code
    r = await call(base, c, { table: 'beds', op: 'select', columns: '*, wards(name)', order: [{ col: 'code', asc: true }], limit: 500 });
    assert.equal(r.json.data[0].wards.name, 'B');

    r = await call(base, c, { table: 'beds', op: 'update', filters: byId(id), values: { active: 0 } });
    assert.equal(r.status, 200);

    // status правят только RPC стационара, не форма настроек
    r = await call(base, c, { table: 'beds', op: 'update', filters: byId(id), values: { status: 'occupied' } });
    assert.notEqual(r.status, 200);

    r = await call(base, c, { table: 'beds', op: 'delete', filters: byId(id) });
    assert.equal(r.status, 200);
  } finally { server.close(); }
});

test('non-admin cannot write wards or beds: clear 403, not a silent no-op', async () => {
  const { db, server, base } = await startServer();
  try {
    const c = await login(base, 'reg');
    const id = db.prepare("INSERT INTO wards (name) VALUES ('X')").run().lastInsertRowid;
    for (const table of ['wards', 'beds']) {
      const r = await call(base, c, { table, op: 'insert', values: table === 'wards' ? { name: 'N' } : { code: 'N', ward_id: id } });
      assert.equal(r.status, 403);
    }
    const r = await call(base, c, { table: 'wards', op: 'update', filters: byId(id), values: { name: 'Y' } });
    assert.equal(r.status, 403);
    assert.equal(db.prepare('SELECT name FROM wards WHERE id=?').get(id).name, 'X');
  } finally { server.close(); }
});
