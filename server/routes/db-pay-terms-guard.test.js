// PAY_TERMS_GUARD_V1 — оклад, процент, ставки и KPI сотрудника — данные «Финансов».
//
// Таблицу users через /api/db читает любой вошедший (SHELL_READERS): оболочке нужны
// ФИО, роль и права, мастеру записи — кто какие услуги делает (service_rates). Но
// вместе с ними уходили и деньги: медсестра одним запросом получала оклад каждого
// коллеги, а кабинет врача («Мой дашборд») скачивал условия всех врачей сразу.
// Зарплатные RPC открыты только admin + finance (FIN_ROLES); теперь и /api/db:
//   • оклад, тип, валюта, процент, referral_rates, kpi_links — admin и finance, а
//     остальным только в СВОЕЙ строке (врач видит свою зарплату в дашборде);
//   • service_rates остаётся у всех (кто делает услугу и по какой своей цене), но
//     без ставки врача (pct, fix) — кроме своей строки и admin/finance.
// Тест идёт тем же путём, что браузер: сессия → /api/db.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { dbRoutes } from './db.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONSULTATION = fs.readFileSync(path.join(HERE, '..', '..', 'public', 'js', 'admin', 'views', 'consultation.js'), 'utf8');

const RATES_DOC1 = [
  { service_id: 1, pct: 30, price: 150000, branches: [] },
  { service_id: 2, pct: 0, fix: 20000, branches: [3] },
];
const RATES_DOC2 = [{ service_id: 1, pct: 40, branches: [] }];

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const add = db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_doctor, specialty,
      salary_type, salary_fixed, salary_currency, salary_percent, service_rates, referral_rates, kpi_links)
      VALUES (@username, 'x', @full_name, @role, @is_doctor, @specialty, @salary_type, @salary_fixed, @salary_currency,
              @salary_percent, @service_rates, @referral_rates, @kpi_links)`);
  const ids = {};
  const staff = [
    ['boss', 'admin'], ['fin', 'finance'], ['nurse', 'nurse'], ['reg', 'registrar'], ['cash', 'cashier'],
    ['lab', 'lab'], ['stock', 'inventory'], ['call', 'callcenter'], ['fund', 'fund_manager'],
  ];
  for (const [username, role] of staff) {
    ids[username] = add.run({ username, full_name: 'Тест ' + username, role, is_doctor: 0, specialty: '',
      salary_type: 'fixed', salary_fixed: 3000000, salary_currency: 'UZS', salary_percent: 0,
      service_rates: '', referral_rates: '', kpi_links: null }).lastInsertRowid;
  }
  ids.doc1 = add.run({ username: 'doc1', full_name: 'Тест doc1', role: 'doctor', is_doctor: 1, specialty: 'Терапевт',
    salary_type: 'fix_plus_kpi', salary_fixed: 9000000, salary_currency: 'UZS', salary_percent: 30,
    service_rates: JSON.stringify(RATES_DOC1), referral_rates: JSON.stringify([{ service_id: 1, pct: 5, fixed: 10000, branches: [] }]),
    kpi_links: JSON.stringify(['services']) }).lastInsertRowid;
  ids.doc2 = add.run({ username: 'doc2', full_name: 'Тест doc2', role: 'doctor', is_doctor: 1, specialty: 'Хирург',
    salary_type: 'fixed', salary_fixed: 1500, salary_currency: 'USD', salary_percent: 40,
    service_rates: JSON.stringify(RATES_DOC2), referral_rates: JSON.stringify([{ service_id: 1, pct: 7, branches: [] }]),
    kpi_links: JSON.stringify(['referrals']) }).lastInsertRowid;
  const cookies = {};
  for (const [name, id] of Object.entries(ids)) {
    const sid = 'sid-' + name;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run(sid, id);
    cookies[name] = 'emsid=' + sid;
  }
  return { db, ids, cookies };
}

function start(db) {
  const app = express();
  app.use(express.json());
  app.use(attachUser(db));
  app.use('/api/db', requireAuth, dbRoutes(db));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function q(base, cookie, body) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const PAY = ['salary_type', 'salary_fixed', 'salary_currency', 'salary_percent', 'referral_rates', 'kpi_links'];
const byId = (rows) => new Map(rows.map((r) => [r.id, r]));

test('оклад, процент, KPI и referral_rates коллег закрыты всем, кроме admin и finance', async (t) => {
  const { db, ids, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  const columns = 'id, full_name, ' + PAY.join(', ');

  for (const who of ['nurse', 'reg', 'cash', 'lab', 'stock', 'call', 'fund', 'doc1']) {
    const r = await q(base, cookies[who], { table: 'users', op: 'select', columns });
    assert.equal(r.status, 200, who + ': ' + JSON.stringify(r.json));
    const rows = byId(r.json.data);
    for (const [name, id] of Object.entries(ids)) {
      const row = rows.get(id);
      assert.ok(row && row.full_name, who + ' видит ФИО ' + name);
      if (name === who) continue;   // своя строка — ниже
      for (const c of PAY) assert.equal(row[c], null, `${who} не должен видеть ${c} у ${name}`);
    }
  }

  for (const who of ['boss', 'fin']) {
    const r = await q(base, cookies[who], { table: 'users', op: 'select', columns });
    assert.equal(r.status, 200);
    const doc2 = byId(r.json.data).get(ids.doc2);
    assert.equal(doc2.salary_fixed, 1500, who);
    assert.equal(doc2.salary_currency, 'USD', who);
    assert.equal(doc2.salary_percent, 40, who);
    assert.deepEqual(doc2.kpi_links, ['referrals'], who);
    assert.deepEqual(doc2.referral_rates, [{ service_id: 1, pct: 7, branches: [] }], who);
  }
});

test('своя строка: врач видит свой оклад и условия, но не коллеги', async (t) => {
  const { db, ids, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const r = await q(base, cookies.doc1, { table: 'users', op: 'select', columns: '*' });
  assert.equal(r.status, 200);
  const rows = byId(r.json.data);
  const me = rows.get(ids.doc1);
  assert.equal(me.salary_type, 'fix_plus_kpi');
  assert.equal(me.salary_fixed, 9000000);
  assert.equal(me.salary_percent, 30);
  assert.deepEqual(me.kpi_links, ['services']);
  assert.deepEqual(me.service_rates, RATES_DOC1);
  const other = rows.get(ids.doc2);
  assert.equal(other.salary_fixed, null);
  assert.equal(other.salary_percent, null);
  assert.equal(other.kpi_links, null);
});

test('service_rates: кто делает услугу и своя цена видны всем, ставка врача (pct, fix) — нет', async (t) => {
  const { db, ids, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  for (const who of ['reg', 'call', 'nurse', 'doc2']) {
    const r = await q(base, cookies[who], { table: 'users', op: 'select', columns: 'id, service_rates' });
    assert.equal(r.status, 200);
    const rows = byId(r.json.data);
    assert.deepEqual(rows.get(ids.doc1).service_rates, [
      { service_id: 1, price: 150000, branches: [] },
      { service_id: 2, branches: [3] },
    ], who);
    if (who !== 'doc2') assert.deepEqual(rows.get(ids.doc2).service_rates, [{ service_id: 1, branches: [] }], who);
    assert.equal(rows.get(ids.boss).service_rates, null, 'пустая колонка — null, как и раньше');
  }
  const r = await q(base, cookies.boss, { table: 'users', op: 'select', columns: 'id, service_rates' });
  assert.deepEqual(byId(r.json.data).get(ids.doc1).service_rates, RATES_DOC1);
});

test('запрос «Моего дашборда» из consultation.js: свой оклад есть, чужих нет', async (t) => {
  const { db, ids, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const m = CONSULTATION.match(/async function loadDoctorsForDash\(\)[\s\S]*?\.from\('users'\)\s*\.select\('([^']+)'\)/);
  assert.ok(m, 'нет запроса врачей дашборда');
  const r = await q(base, cookies.doc1, { table: 'users', op: 'select', columns: m[1],
    filters: [{ col: 'active', op: 'eq', val: true }], order: [{ col: 'full_name', asc: true }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const rows = byId(r.json.data);
  assert.equal(rows.get(ids.doc1).salary_fixed, 9000000);
  assert.deepEqual(rows.get(ids.doc1).kpi_links, ['services']);
  assert.equal(rows.get(ids.doc2).salary_fixed, null);
  assert.equal(rows.get(ids.doc2).salary_type, null);
  assert.equal(rows.get(ids.doc2).referral_rates, null);
});

test('сортировать и фильтровать по закрытой колонке нельзя (порядок выдал бы оклад)', async (t) => {
  const { db, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const nurse = await q(base, cookies.nurse, { table: 'users', op: 'select', columns: 'id', order: [{ col: 'salary_fixed', asc: false }] });
  assert.equal(nurse.status, 400);
  const boss = await q(base, cookies.boss, { table: 'users', op: 'select', columns: 'id', order: [{ col: 'salary_fixed', asc: false }] });
  assert.equal(boss.status, 200);
});
