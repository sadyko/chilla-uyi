// REFERRAL_FIXED_RATE_V1 — ставки по группам услуг обязаны СОХРАНЯТЬСЯ.
//
// Форма «Тип источника» и форма «Вознаграждение врачам» рисуют один и тот же
// редактор (type: 'group_pct') и шлют одну и ту же карту { type_id: ставка }.
// Карта — объект, а SQLite объекты не принимает: колонка должна быть объявлена
// в реестре как json, иначе запись падает с «unsupported value type» ещё до
// базы. У referral_source_categories объявление есть, у referral_rewards его
// не было — вторая форма молча теряла всё, что в ней набрали.
//
// Проверяем через настоящий HTTP: ошибка живёт в связке «форма → реестр →
// компилятор», и ни один из кусков по отдельности её не показывает.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Администратор', 'admin');
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function login(base) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'boss', password: 'password1' }),
  });
  assert.equal(res.status, 200, 'login failed');
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function dbCall(base, cookie, desc) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(desc),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

// Ровно то, что собирает save() в settings-hub.js: процент — голым числом,
// фиксированная сумма — объектом { k:'fix', v }.
const RATES = { 3: 10, 5: { k: 'fix', v: 50000 } };

test('ставки по группам сохраняются у типа источника и читаются обратно', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const ins = await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'insert', returning: true, single: 'single',
    values: { name: 'Внешный врач', active: 1 },
  });
  assert.equal(ins.status, 200, JSON.stringify(ins.json));
  const id = ins.json.data.id;

  const upd = await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'update', returning: true, single: 'single',
    values: { default_pct: 7, group_rates: RATES },
    filters: [{ col: 'id', op: 'eq', val: id }],
  });
  assert.equal(upd.status, 200, 'сохранение не должно падать: ' + JSON.stringify(upd.json));
  assert.deepEqual(upd.json.data.group_rates, RATES, 'ответ отдаёт карту объектом, а не строкой');

  // И главное — перечитать так, как это делает список настроек (select '*').
  const back = await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'select', columns: ['*'],
    filters: [{ col: 'id', op: 'eq', val: id }], single: 'single',
  });
  assert.equal(back.status, 200);
  assert.deepEqual(back.json.data.group_rates, RATES, 'форма откроется пустой, если тут не карта');
  assert.equal(back.json.data.default_pct, 7);
});

test('ставки по группам сохраняются и у правила вознаграждения', async (t) => {
  // Та же форма, другая таблица. Здесь и терялись данные: колонка не была
  // объявлена json, и запись обрывалась ошибкой «unsupported value type».
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const ins = await dbCall(base, cookie, {
    table: 'referral_rewards', op: 'insert', returning: true, single: 'single',
    values: { name: 'Врачи', percent: 5, group_rates: RATES },
  });
  assert.equal(ins.status, 200, 'вставка с картой ставок: ' + JSON.stringify(ins.json));
  assert.deepEqual(ins.json.data.group_rates, RATES);

  const upd = await dbCall(base, cookie, {
    table: 'referral_rewards', op: 'update', returning: true, single: 'single',
    values: { group_rates: { 4: 12 } },
    filters: [{ col: 'id', op: 'eq', val: ins.json.data.id }],
  });
  assert.equal(upd.status, 200, 'обновление: ' + JSON.stringify(upd.json));
  assert.deepEqual(upd.json.data.group_rates, { 4: 12 });
});

test('пустая карта стирает ставки, а не оставляет прежние', async (t) => {
  // Снять все ставки — это тоже решение: форма шлёт {}, и оно обязано дойти.
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base);

  const ins = await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'insert', returning: true, single: 'single',
    values: { name: 'Внешный врач', active: 1 },
  });
  const id = ins.json.data.id;
  await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'update',
    values: { group_rates: RATES }, filters: [{ col: 'id', op: 'eq', val: id }],
  });
  const cleared = await dbCall(base, cookie, {
    table: 'referral_source_categories', op: 'update', returning: true, single: 'single',
    values: { group_rates: {} }, filters: [{ col: 'id', op: 'eq', val: id }],
  });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.json.data.group_rates, {});
});
