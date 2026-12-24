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
import { VALID_ROLES, FIN_ROLES } from '../roles.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const NURSE = { id: 2, role: 'nurse', extra_roles: [] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };   // по умолчанию: reports-hub
const FUND = { id: 4, role: 'fund_manager', extra_roles: [] };  // по умолчанию: только funds
const NURSE_PLUS_CASHIER = { id: 5, role: 'nurse', extra_roles: ['cashier'] };
const FINANCE = { id: 6, role: 'finance', extra_roles: [] };   // FIN_ROLE_V1 — по умолчанию: reports-hub
const NURSE_PLUS_FINANCE = { id: 7, role: 'nurse', extra_roles: ['finance'] };
const NURSE_PLUS_ADMIN = { id: 8, role: 'nurse', extra_roles: ['admin'] };
const INVENTORY = { id: 9, role: 'inventory', extra_roles: [] };   // по умолчанию: inventory + reports-hub

// FIN_ROLE_V1 — старые виды run_report: голые выборки из таблиц. Их получает тот,
// кто с «Отчётами» и читает эти таблицы сам (/api/db, с доп. ролями).
const TABLE_KINDS = ['payments', 'invoices', 'services', 'visits', 'patients', 'stock_movements'];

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

// FIN_ROLE_V1 — дашборд только администратору и финансисту, ключ 'dashboard' в
// строке роли больше ничего не открывает. Деньги — по-прежнему по «Отчётам».
const DASH = { period: '30d' };
// Из VALID_ROLES, а не списком руками: новая роль попадёт сюда сама.
const OTHER_ROLES = VALID_ROLES.filter((r) => !FIN_ROLES.includes(r));

test('dashboard_summary: всем ролям, кроме админа и финансиста, — 403', () => {
  const db = fresh();
  for (const role of OTHER_ROLES) {
    assert.throws(() => getRpc('dashboard_summary')(db, DASH, { id: 9, role, extra_roles: [] }),
      (e) => e.status === 403 && e.message === 'Раздел «Дашборд» вам не выдан.', role);
  }
});

test('dashboard_summary: старый ключ «Дашборд» в строке роли не открывает дашборд', () => {
  const db = fresh();
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'nurse'").run(JSON.stringify({
    sections: ['dashboard', 'reports-hub'], levels: { dashboard: 'admin', 'reports-hub': 'viewer' },
  }));
  assert.throws(() => getRpc('dashboard_summary')(db, DASH, NURSE), (e) => e.status === 403);
});

const MONEY_TOP = ['collected_today', 'outstanding_amount', 'outstanding_count', 'by_group', 'doctors', 'top_services', 'methods', 'aging'];
const MONEY_PERIOD = ['revenue', 'paid_invoices', 'avg_check', 'produced'];

test('dashboard_summary: админ и финансист, основной и доп. ролью, — полная сводка', () => {
  const db = fresh();
  for (const user of [ADMIN, FINANCE, NURSE_PLUS_FINANCE, NURSE_PLUS_ADMIN]) {
    const d = getRpc('dashboard_summary')(db, DASH, user);
    assert.equal(d.finance, true, user.role + '+' + user.extra_roles);
    for (const k of MONEY_TOP) assert.equal(k in d, true, 'нет ' + k);
    for (const k of MONEY_PERIOD) assert.equal(k in d.current, true, 'нет current.' + k);
    assert.equal('revenue' in d.series[0], true);
  }
});

test('dashboard_summary: финансист без «Отчётов» — без денег, счётчики на месте', () => {
  const db = fresh();
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'finance'")
    .run(JSON.stringify({ sections: [], levels: {} }));
  const d = getRpc('dashboard_summary')(db, DASH, FINANCE);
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

test('отчёты: финансист и доп. роль «Финансист» проходят по своей строке «Отчёты»', () => {
  const db = fresh();
  for (const [name, args] of REPORT_CALLS) {
    const label = name + (args.kind ? ':' + args.kind : '');
    // медсестра читает таблицы сама, «Отчёты» даёт доп. роль — проходит всё
    assert.doesNotThrow(() => getRpc(name)(db, args, NURSE_PLUS_FINANCE), label);
    if (name === 'run_report' && TABLE_KINDS.includes(args.kind)) {
      // выборка из таблицы, которую финансист через /api/db не читает
      assert.throws(() => getRpc(name)(db, args, FINANCE), (e) => e.status === 403, label);
    } else {
      assert.doesNotThrow(() => getRpc(name)(db, args, FINANCE), label);
    }
  }
});

test('run_report, старые виды: кто читает их таблицы, получает их как раньше', () => {
  const db = fresh();
  const pid = db.prepare(`INSERT INTO patients (full_name, mrn, gender, branch_id, created_at)
                          VALUES ('Пациент Кассы', 'P-26-90', 'female', 1, '2026-08-05T09:00:00Z')`).run().lastInsertRowid;
  db.prepare("INSERT INTO visits (patient_id, branch_id, visit_date, status) VALUES (?, 1, '2026-08-05T09:10:00Z', 'scheduled')").run(pid);
  const range = { from: '2026-08-01', to: '2026-08-31' };

  for (const user of [ADMIN, CASHIER, INVENTORY, NURSE_PLUS_CASHIER, NURSE_PLUS_FINANCE]) {
    for (const kind of TABLE_KINDS) {
      assert.doesNotThrow(() => getRpc('run_report')(db, { kind, ...range }, user), user.role + '+' + user.extra_roles + ' ' + kind);
    }
  }
  const visits = getRpc('run_report')(db, { kind: 'visits', ...range }, CASHIER);
  assert.equal(visits.rows.length, 1);
  assert.equal(visits.rows[0][visits.columns.indexOf('Patient')], 'Пациент Кассы');
  const patients = getRpc('run_report')(db, { kind: 'patients', ...range }, CASHIER);
  assert.equal(patients.rows.length, 1);
  assert.deepEqual(patients.rows[0].slice(0, 2), ['P-26-90', 'Пациент Кассы']);
});
