// FIN_ROLE_V1 — «Финансист» входит в программу и видит деньги и отчёты (с ФИО,
// картой и телефоном пациента, как кассир — решение владельца, 2026-12-24), но не
// медицинские данные и не таблицы пациентов.
//
// Роль не входит в ALL_STAFF (schema-registry.js): таблиц пациентов через /api/db
// она не читает. Но оболочка программы при входе грузит справочники — права ролей,
// пользователя, реквизиты, филиалы — и без них экран не собирается. Тест идёт
// тем же путём, что браузер: вход, /api/db, /api/rpc.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role, extra_roles) VALUES (?,?,?,?,?)')
    .run('fin', hashPassword('password1'), 'Финансист Тест', 'finance', '');
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Админ', 'admin');
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function login(base, who) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: who, password: 'password1' }),
  });
  assert.equal(res.status, 200, `login as ${who} failed`);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function post(base, cookie, path, body) {
  const res = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const select = (table, columns) => ({ table, op: 'select', columns });

// Что оболочка читает при входе любого сотрудника (admin.js, auth.js,
// branch-context.js, notifications.js, документы) и что открывает «Отчёты».
const SHELL_READS = [
  select('users', 'id, full_name, role, extra_roles'),
  select('role_permissions', 'role, permissions'),
  select('doc_settings', 'id'),
  select('doc_branding', 'id'),
  select('companies', 'id'),
  select('branches', 'id, name, active'),
  { ...select('user_branches', 'branch_id, branches(id, name, active)'), filters: [{ col: 'user_id', op: 'eq', val: 1 }] },
];

const PATIENT_TABLES = ['patients', 'visits', 'lab_results', 'patient_vitals', 'admission_prescriptions', 'patient_conditions'];

test('финансист: справочники оболочки читаются, таблицы пациентов — 403', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'fin');

  for (const desc of SHELL_READS) {
    const r = await post(base, cookie, '/api/db', desc);
    assert.equal(r.status, 200, desc.table + ': ' + JSON.stringify(r.json));
  }
  for (const table of PATIENT_TABLES) {
    const r = await post(base, cookie, '/api/db', select(table, 'id'));
    assert.equal(r.status, 403, table + ' должна быть закрыта финансисту');
  }
});

test('финансист: RPC входа, дашборд, отчёты и курс отвечают 200', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'fin');

  const calls = [
    ['get_clinic_by_slug', { p_slug: 'main' }],
    ['nav_visibility_get', {}],
    ['website_counts', {}],
    ['dashboard_summary', { period: 'today' }],
    ['reports_overview', {}],
    ['fx_rates_month', {}],
  ];
  for (const [name, args] of calls) {
    const r = await post(base, cookie, '/api/rpc/' + name, args);
    assert.equal(r.status, 200, name + ': ' + JSON.stringify(r.json));
  }
  const d = await post(base, cookie, '/api/rpc/dashboard_summary', { period: 'today' });
  assert.equal(d.json.data.finance, true, 'с «Отчётами» по умолчанию — сводка с деньгами');
});

test('админ заводит сотрудника с ролью «Финансист»', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const r = await post(base, await login(base, 'boss'), '/api/users',
    { username: 'fin2', password: 'password1', full_name: 'Финансист 2', role: 'finance' });
  assert.equal(r.status, 201, 'admin must be able to create a finance employee: ' + JSON.stringify(r.json));
});
