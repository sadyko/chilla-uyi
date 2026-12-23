// COMPANY_REQUISITES_V1 — реквизиты компании для договора (doc_settings, mig 113)
// через табличный API (/api/db), теми же запросами, что шлют «Настройки →
// Компания» (documents-settings.js) и печать договора (contract-company.js).
//
// Администратор сохраняет и читает их; регистратор их читает (он печатает
// договор), но изменить не может; без входа их не получить. Значения —
// заведомо выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

const REQUISITES = {
  legal_name: 'ООО «ТЕСТ»', tax_id: '000 000 000', bank_account: '0000 0000 0000 0000 0000',
  bank_name: 'АКБ «ТЕСТ БАНК»', bank_code: '00000', director: 'Тестова Т.Т.', director_genitive: 'Тестовой Т.Т.',
};
const COLS = Object.keys(REQUISITES);
const CONTRACT_COLUMNS = ['legal_name', 'address', 'phone', ...COLS.slice(1)].join(',');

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
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + '/api/db', { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const byId = [{ col: 'id', op: 'eq', val: 1 }];
const row = (db) => db.prepare(`SELECT ${COLS.join(', ')} FROM doc_settings WHERE id = 1`).get();
const blankRow = () => Object.fromEntries(COLS.map((c) => [c, '']));

test('admin: реквизиты сохраняются и читаются обратно — как их шлёт «Компания»', async () => {
  const { db, server, base } = await startServer();
  try {
    const c = await login(base, 'boss');
    // «Компания» сохраняет всю форму целиком: старые поля плюс реквизиты.
    const values = { clinic_name: 'Тестовая клиника', address: 'г. Тест, ул. Тестовая, 0', phone: '+998 00 000 00 00', ...REQUISITES };
    let r = await call(base, c, { table: 'doc_settings', op: 'update', filters: byId, values, returning: true, single: 'single' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    for (const k of COLS) assert.equal(r.json.data[k], REQUISITES[k], 'ответ на сохранение: ' + k);
    assert.deepEqual(row(db), REQUISITES, 'в базе');

    // «Компания» читает строку целиком (select('*')) — реквизиты в ней есть.
    r = await call(base, c, { table: 'doc_settings', op: 'select', columns: '*', filters: byId, single: 'single' });
    assert.equal(r.status, 200);
    for (const k of COLS) assert.equal(r.json.data[k], REQUISITES[k], 'select(*): ' + k);

    // Очистить поле можно: пустая строка, как по умолчанию.
    r = await call(base, c, { table: 'doc_settings', op: 'update', filters: byId, values: { tax_id: '' }, returning: true, single: 'single' });
    assert.equal(r.status, 200);
    assert.equal(row(db).tax_id, '');
  } finally { server.close(); }
});

test('регистратор читает реквизиты для договора, но изменить их не может', async () => {
  const { db, server, base } = await startServer();
  try {
    db.prepare(`UPDATE doc_settings SET ${COLS.map((k) => k + ' = ?').join(', ')} WHERE id = 1`).run(...COLS.map((k) => REQUISITES[k]));
    const c = await login(base, 'reg');
    // Тот же запрос, что делает печать договора (contract-company.js).
    let r = await call(base, c, { table: 'doc_settings', op: 'select', columns: CONTRACT_COLUMNS, filters: byId, single: 'single' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    for (const k of COLS) assert.equal(r.json.data[k], REQUISITES[k], k);

    for (const k of COLS) {
      r = await call(base, c, { table: 'doc_settings', op: 'update', filters: byId, values: { [k]: 'ПОДМЕНА' }, returning: true, single: 'single' });
      assert.equal(r.status, 403, k + ': ' + JSON.stringify(r.json));
    }
    assert.deepEqual(row(db), REQUISITES, 'реквизиты не изменились');
  } finally { server.close(); }
});

test('без входа реквизиты не прочитать и не изменить', async () => {
  const { db, server, base } = await startServer();
  try {
    let r = await call(base, null, { table: 'doc_settings', op: 'select', columns: CONTRACT_COLUMNS, filters: byId, single: 'single' });
    assert.equal(r.status, 401);
    assert.equal(r.json.data, undefined);
    r = await call(base, null, { table: 'doc_settings', op: 'update', filters: byId, values: { legal_name: 'ПОДМЕНА' } });
    assert.equal(r.status, 401);
    assert.deepEqual(row(db), blankRow());
  } finally { server.close(); }
});
