// EASYMED_REVIEW client-shell-3 — «Сменить пароль» в меню пользователя.
//
// Окно звало supabase.auth.updateUser, а местная заглушка всегда отвечала
// «updateUser not supported locally yet»: маршрута смены своего пароля на
// сервере не было (только /login, /logout, /me), а /api/users — только для
// администратора. Кассир, получивший временный пароль, сменить его не мог.
//
// POST /api/auth/password { current_password, new_password }: только с сессией,
// текущий пароль проверяется тем же bcrypt и той же защитой от перебора, что и
// вход; новый — то же правило, что у администратора (8+ символов, до 72 байт).
// Своя сессия остаётся, остальные сессии этого сотрудника закрываются — как при
// сбросе пароля администратором.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

// Своё приложение на каждый тест: защита входа по IP (10 попыток в минуту) живёт
// в приложении, а все запросы теста идут с одного адреса. Имена сотрудников в
// файле разные: счётчик промахов по имени общий на процесс.
let base = '';
async function withServer(usernames, fn) {
  const db = openDb(':memory:');
  migrate(db);
  const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
  for (const name of usernames) addUser.run(name, hashPassword('temporary1'), 'Кассир Тестов', 'cashier');
  const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(); } finally { server.close(); server.closeAllConnections(); }
}

async function login(username, password) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  return { status: res.status, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
async function change(cookie, body) {
  const res = await fetch(base + '/api/auth/password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const me = async (cookie) => (await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } })).status;

test('без входа — 401', () => withServer([], async () => {
  const r = await change('', { current_password: 'temporary1', new_password: 'newsecret1' });
  assert.equal(r.status, 401);
}));

test('сотрудник меняет свой пароль: старый больше не входит, новый входит, своя сессия жива, чужие закрыты', () => withServer(['kassa1'], async () => {
  const other = await login('kassa1', 'temporary1');   // тот же сотрудник на другом ПК
  const mine = await login('kassa1', 'temporary1');
  const r = await change(mine.cookie, { current_password: 'temporary1', new_password: 'newsecret1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { ok: true });
  assert.equal((await login('kassa1', 'temporary1')).status, 401, 'старый пароль не подходит');
  assert.equal((await login('kassa1', 'newsecret1')).status, 200, 'новый пароль подходит');
  assert.equal(await me(mine.cookie), 200, 'своя сессия осталась');
  assert.equal(await me(other.cookie), 401, 'сессия на другом ПК закрыта');
}));

test('неверный текущий пароль — отказ, пароль прежний', () => withServer(['kassa2'], async () => {
  const { cookie } = await login('kassa2', 'temporary1');
  const r = await change(cookie, { current_password: 'wrong-one', new_password: 'newsecret1' });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'wrong_password');
  assert.equal((await login('kassa2', 'temporary1')).status, 200);
}));

test('слабый или слишком длинный новый пароль, пустые поля — 400, пароль прежний', () => withServer(['kassa3'], async () => {
  const { cookie } = await login('kassa3', 'temporary1');
  for (const body of [
    { current_password: 'temporary1', new_password: 'short7!' },
    { current_password: 'temporary1', new_password: 'ж'.repeat(37) },   // 74 байта: bcrypt молча отрезал бы хвост
    { current_password: 'temporary1' },
    { new_password: 'newsecret1' },
    { current_password: 'temporary1', new_password: 12345678 },
  ]) {
    const r = await change(cookie, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal((await change(cookie, { current_password: 'temporary1', new_password: 'short7!' })).json.error.code, 'weak_password');
  assert.equal((await login('kassa3', 'temporary1')).status, 200);
}));

test('перебор текущего пароля блокируется так же, как вход: 5 промахов — 429 даже с верным', () => withServer(['kassa4'], async () => {
  const { cookie } = await login('kassa4', 'temporary1');
  for (let i = 0; i < 5; i++) await change(cookie, { current_password: 'guess' + i, new_password: 'newsecret1' });
  const r = await change(cookie, { current_password: 'temporary1', new_password: 'newsecret1' });
  assert.equal(r.status, 429);
  assert.equal(r.json.error.code, 'locked');
  assert.equal((await login('kassa4', 'temporary1')).status, 429, 'и вход под этим именем тоже на паузе');
}));

test('ответ не кэшируется', () => withServer(['kassa5'], async () => {
  const { cookie } = await login('kassa5', 'temporary1');
  const res = await fetch(base + '/api/auth/password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ current_password: 'x', new_password: 'newsecret1' }),
  });
  assert.equal(res.headers.get('cache-control'), 'no-store');
}));
