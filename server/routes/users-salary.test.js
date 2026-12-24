// PAYROLL_V1 — условия оплаты в карточке сотрудника (/api/users): валюта оклада
// (salary_currency, сумы или доллары) и KPI, к которым привязана премия
// (kpi_links). kpi_links редактор слал и раньше, а маршрут молча выбрасывал —
// поэтому у «Оклад + KPI» гонорар за услуги в кабинете врача не включался никогда.
// Маршрут вызывается напрямую, без сети (приём 116.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { compile } from '../db/query-compiler.js';
import { userRoutes, parseEmployeeFields, employeeView } from './users.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
  return db;
};

function callRouter(router, method, url, body, user) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, user, headers: {}, sessionId: 'test' };
    const res = {
      statusCode: 200,
      set() { return this; },
      status(c) { this.statusCode = c; return this; },
      json(o) { resolve({ status: this.statusCode, json: o }); return this; },
    };
    router(req, res, (err) => reject(err || new Error('маршрут не найден: ' + method + ' ' + url)));
  });
}

test('salary_currency: сумы или доллары; другое — отказ', () => {
  const db = fresh();
  assert.deepEqual(parseEmployeeFields({ salary_currency: 'USD' }, db), { ok: true, fields: { salary_currency: 'USD' } });
  assert.deepEqual(parseEmployeeFields({ salary_currency: 'UZS' }, db), { ok: true, fields: { salary_currency: 'UZS' } });
  for (const bad of ['usd', 'EUR', '', null, 1]) {
    const r = parseEmployeeFields({ salary_currency: bad }, db);
    assert.equal(r.ok, false, String(bad));
    assert.match(r.message, /salary currency/i);
  }
  assert.deepEqual(parseEmployeeFields({}, db), { ok: true, fields: {} }, 'нет ключа — колонку не трогаем');
  db.close();
});

test('kpi_links: список известных KPI, без повторов; хранится JSON-массивом', () => {
  const db = fresh();
  assert.deepEqual(parseEmployeeFields({ kpi_links: ['services', 'referrals', 'services'] }, db),
    { ok: true, fields: { kpi_links: '["services","referrals"]' } });
  assert.deepEqual(parseEmployeeFields({ kpi_links: [] }, db), { ok: true, fields: { kpi_links: '[]' } });
  assert.deepEqual(parseEmployeeFields({ kpi_links: null }, db), { ok: true, fields: { kpi_links: '[]' } }, 'null — снять все');
  for (const k of ['consultations', 'services', 'revenue', 'referrals', 'lab_tests', 'surgeries']) {
    assert.equal(parseEmployeeFields({ kpi_links: [k] }, db).ok, true, k);
  }
  for (const bad of [['bonus'], 'services', [1], [{}], { a: 1 }]) {
    const r = parseEmployeeFields({ kpi_links: bad }, db);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.message, /kpi_links/);
  }
  db.close();
});

test('POST и PATCH сохраняют валюту оклада и KPI; ответ их возвращает', async () => {
  const db = fresh();
  const router = userRoutes(db);
  const created = await callRouter(router, 'POST', '/', {
    username: 'dr.test', password: 'password2', role: 'doctor', last_name: 'Тестов', first_name: 'Тест',
    salary_type: 'fix_plus_kpi', salary_fixed: 800, salary_currency: 'USD', salary_percent: 10,
    kpi_links: ['services'],
  }, ADMIN);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const u = created.json.user;
  assert.equal(u.salary_currency, 'USD');
  assert.deepEqual(u.kpi_links, ['services']);
  assert.deepEqual(db.prepare('SELECT salary_currency, kpi_links FROM users WHERE id = ?').get(u.id),
    { salary_currency: 'USD', kpi_links: '["services"]' });

  // Редактор, который про KPI ничего не знает, их не стирает: PATCH пишет только присланное.
  const p1 = await callRouter(router, 'PATCH', '/' + u.id, { salary_fixed: 900, phone: '+998900000001' }, ADMIN);
  assert.equal(p1.status, 200, JSON.stringify(p1.json));
  assert.deepEqual(p1.json.user.kpi_links, ['services']);
  assert.equal(p1.json.user.salary_currency, 'USD');

  const p2 = await callRouter(router, 'PATCH', '/' + u.id, { salary_currency: 'UZS', kpi_links: ['consultations', 'referrals'] }, ADMIN);
  assert.equal(p2.status, 200, JSON.stringify(p2.json));
  assert.equal(p2.json.user.salary_currency, 'UZS');
  assert.deepEqual(p2.json.user.kpi_links, ['consultations', 'referrals']);

  const bad = await callRouter(router, 'PATCH', '/' + u.id, { salary_currency: 'EUR' }, ADMIN);
  assert.equal(bad.status, 400);
  assert.equal(db.prepare('SELECT salary_currency FROM users WHERE id = ?').get(u.id).salary_currency, 'UZS');
  db.close();
});

test('employeeView: валюта оклада рядом с окладом, KPI списком (испорченный JSON — пустой)', () => {
  const v = employeeView({ id: 5, salary_fixed: 100, salary_currency: 'USD', kpi_links: '["revenue"]', is_active: 1 });
  assert.equal(v.salary_currency, 'USD');
  assert.deepEqual(v.kpi_links, ['revenue']);
  assert.deepEqual(employeeView({ id: 6, kpi_links: 'not json' }).kpi_links, []);
  const keys = Object.keys(v);
  assert.equal(keys.indexOf('salary_currency'), keys.indexOf('salary_fixed') + 1);
});

// Кабинет врача читает условия через /api/db users — валюта оклада должна быть в
// той же проекции, что и оклад, иначе кабинет покажет доллары как сумы.
test('проекция users (/api/db): salary_currency читается рядом с salary_fixed', () => {
  const db = fresh();
  db.prepare("UPDATE users SET salary_fixed = 700, salary_currency = 'USD' WHERE id = 1").run();
  // PAY_TERMS_GUARD_V1 — врач читает условия СВОЕЙ строки (чужие ему приходят пустыми,
  // db-pay-terms-guard.test.js), поэтому запрос идёт от сотрудника с id 1.
  const doctor = { id: 1, role: 'doctor', extra_roles: [] };
  const c = compile({ table: 'users', op: 'select',
    columns: 'id, full_name, is_doctor, specialty, role, salary_type, salary_fixed, salary_currency, salary_percent, doctor_category, kpi_links, service_rates, referral_rates, license_expiry_date',
    filters: [{ col: 'active', op: 'eq', val: true }] }, doctor);
  const row = db.prepare(c.sql).all(...c.params).find((r) => r.id === 1);
  assert.equal(row.salary_currency, 'USD');
  assert.equal(row.salary_fixed, 700);
  db.close();
});

// Доллары выдают целыми купюрами: оклад в долларах с дробью из карточки не сохраняется.
// Проверяется то, что будет в карточке после сохранения: присланное поверх записанного.
test('POST и PATCH: оклад в долларах — целым числом; сумы — с дробью, как раньше', async () => {
  const db = fresh();
  const router = userRoutes(db);
  const USD_WHOLE = 'Оклад в долларах — целым числом.';
  const NEW = { username: 'dr.usd', password: 'password2', role: 'doctor', last_name: 'Тестов', first_name: 'Тест' };
  const refused = await callRouter(router, 'POST', '/', { ...NEW, salary_fixed: 500.5, salary_currency: 'USD' }, ADMIN);
  assert.deepEqual([refused.status, refused.json.error && refused.json.error.message], [400, USD_WHOLE]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM users WHERE username = 'dr.usd'").get().n, 0, 'не создан');

  const created = await callRouter(router, 'POST', '/', { ...NEW, salary_fixed: 800, salary_currency: 'USD' }, ADMIN);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.user.id;
  const terms = () => db.prepare('SELECT salary_fixed, salary_currency FROM users WHERE id = ?').get(id);
  for (const body of [{ salary_fixed: 800.25 }, { salary_fixed: '900.5', salary_currency: 'USD' }]) {
    const r = await callRouter(router, 'PATCH', '/' + id, body, ADMIN);
    assert.deepEqual([r.status, r.json.error && r.json.error.message], [400, USD_WHOLE], JSON.stringify(body));
  }
  assert.deepEqual({ ...terms() }, { salary_fixed: 800, salary_currency: 'USD' }, 'отказ ничего не поменял');

  // сумы с дробью — можно; потом только валюта → доллары: оклад стал бы $1500.5 — отказ
  const uzs = await callRouter(router, 'PATCH', '/' + id, { salary_fixed: 1500.5, salary_currency: 'UZS' }, ADMIN);
  assert.equal(uzs.status, 200, JSON.stringify(uzs.json));
  const sw = await callRouter(router, 'PATCH', '/' + id, { salary_currency: 'USD' }, ADMIN);
  assert.deepEqual([sw.status, sw.json.error && sw.json.error.message], [400, USD_WHOLE]);
  assert.deepEqual({ ...terms() }, { salary_fixed: 1500.5, salary_currency: 'UZS' });

  // целые доллары и правка, не трогающая оклад, — проходят
  const ok = await callRouter(router, 'PATCH', '/' + id, { salary_fixed: 600, salary_currency: 'USD' }, ADMIN);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const phone = await callRouter(router, 'PATCH', '/' + id, { phone: '+998900000002' }, ADMIN);
  assert.equal(phone.status, 200, JSON.stringify(phone.json));
  assert.deepEqual({ ...terms() }, { salary_fixed: 600, salary_currency: 'USD' });
  db.close();
});
