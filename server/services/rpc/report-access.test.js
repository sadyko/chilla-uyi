// REPORT_ACCESS_V1 — отчёты и деньги на дашборде закрыты сервером, а не только меню.
//
// Раньше каждый RPC отчётов принимал пользователя и не смотрел на него: медсестра,
// лаборант или оператор колл-центра получали выручку, отчёт владельца и зарплату
// врача прямым запросом, хотя «Отчёты» их роли не выданы. Дашборд показывал те же
// деньги всем, у кого есть «Дашборд».
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const NURSE = { id: 2, role: 'nurse', extra_roles: [] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };   // по умолчанию: dashboard + reports-hub
const FUND = { id: 4, role: 'fund_manager', extra_roles: [] };  // по умолчанию: только funds
const NURSE_PLUS_CASHIER = { id: 5, role: 'nurse', extra_roles: ['cashier'] };

function fresh() {
  const db = openDb(':memory:');
  migrate(db);   // роли по умолчанию — из миграций, как на новой установке
  return db;
}

const REPORT_CALLS = [
  ['reports_overview', {}],
  ['run_report', { kind: 'payments' }],
  ['run_report', { kind: 'total_revenue' }],
  ['owner_report', {}],
  ['doctor_salary_detail', { doctor_id: 1 }],
  ['cashier_report', {}],
  ['cashier_monthly', {}],
  ['callcenter_report', {}],
];

function forbidden(fn) {
  assert.throws(fn, (e) => e.status === 403 && /Отчёты/.test(e.message));
}

for (const [name, args] of REPORT_CALLS) {
  const label = name + (args.kind ? ':' + args.kind : '');

  test(`${label}: роль без «Отчётов» получает 403`, () => {
    const db = fresh();
    forbidden(() => getRpc(name)(db, args, NURSE));
    forbidden(() => getRpc(name)(db, args, FUND));
  });

  test(`${label}: роль с «Отчётами», админ и доп. роль проходят`, () => {
    const db = fresh();
    assert.doesNotThrow(() => getRpc(name)(db, args, CASHIER));
    assert.doesNotThrow(() => getRpc(name)(db, args, ADMIN));
    assert.doesNotThrow(() => getRpc(name)(db, args, NURSE_PLUS_CASHIER));
  });
}

test('выдача «Отчётов» в «Настройки → Роли» сразу открывает отчёты', () => {
  const db = fresh();
  forbidden(() => getRpc('owner_report')(db, {}, NURSE));
  const row = db.prepare("SELECT permissions FROM role_permissions WHERE role = 'nurse'").get();
  const p = JSON.parse(row.permissions);
  p.sections.push('reports-hub'); p.levels['reports-hub'] = 'viewer';
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'nurse'").run(JSON.stringify(p));
  assert.doesNotThrow(() => getRpc('owner_report')(db, {}, NURSE));
});

test('website_report: аналитика сайта — только с разделом «Веб-сайт» или админу', () => {
  const db = fresh();
  assert.throws(() => getRpc('website_report')(db, {}, NURSE), (e) => e.status === 403 && /Веб-сайт/.test(e.message));
  assert.throws(() => getRpc('website_report')(db, {}, CASHIER), (e) => e.status === 403);
  assert.doesNotThrow(() => getRpc('website_report')(db, {}, ADMIN));
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'callcenter'")
    .run(JSON.stringify({ sections: ['crm', 'website'], levels: { crm: 'admin', website: 'viewer' } }));
  assert.doesNotThrow(() => getRpc('website_report')(db, {}, { id: 6, role: 'callcenter', extra_roles: [] }));
});

test('dashboard_summary: без «Дашборда» — 403', () => {
  const db = fresh();
  assert.throws(() => getRpc('dashboard_summary')(db, { period: '30d' }, FUND),
    (e) => e.status === 403 && /Дашборд/.test(e.message));
});

const MONEY_TOP = ['collected_today', 'outstanding_amount', 'outstanding_count', 'by_group', 'doctors', 'top_services', 'methods', 'aging'];
const MONEY_PERIOD = ['revenue', 'paid_invoices', 'avg_check', 'produced'];

test('dashboard_summary: «Дашборд» без «Отчётов» — без денег, счётчики на месте', () => {
  const db = fresh();
  const d = getRpc('dashboard_summary')(db, { period: '30d' }, NURSE);
  assert.equal(d.finance, false);
  for (const k of MONEY_TOP) assert.equal(k in d, false, 'не должно быть ' + k);
  for (const half of ['current', 'previous']) {
    for (const k of MONEY_PERIOD) assert.equal(k in d[half], false, `не должно быть ${half}.${k}`);
    assert.equal(typeof d[half].patients, 'number');
    assert.equal(typeof d[half].visits, 'number');
  }
  assert.ok(d.series.length > 0);
  for (const day of d.series) {
    assert.equal('revenue' in day, false);
    assert.equal(typeof day.visits, 'number');
  }
  assert.equal(typeof d.operations.beds_total, 'number');
  assert.equal(typeof d.patients_today, 'number');
});

test('dashboard_summary: с «Отчётами» и у админа — полная сводка', () => {
  const db = fresh();
  for (const user of [CASHIER, ADMIN]) {
    const d = getRpc('dashboard_summary')(db, { period: '30d' }, user);
    assert.equal(d.finance, true);
    for (const k of MONEY_TOP) assert.equal(k in d, true, 'нет ' + k);
    for (const k of MONEY_PERIOD) assert.equal(k in d.current, true, 'нет current.' + k);
    assert.equal('revenue' in d.series[0], true);
  }
});
