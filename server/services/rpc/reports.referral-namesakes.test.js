// EASYMED_REVIEW crm-marketing-medreps-6 — тёзки среди источников направлений.
//
// Ведомость внешнему врачу (medrep_doctor_statement) запрашивается по id, а
// отбиралась по ИМЕНИ: два источника «Тестов А.» (у одного свой договор 10%,
// у другого — ставка категории) сливались в один лист. В «К выплате» врача A1
// попадали пациенты врача B2 по ставке A1, и лист с кодом и телефоном A1
// показывал чужих пациентов. Сводка «Рефералы» и её «Детали» группировали так
// же — по имени, — поэтому ключ теперь id источника везде: в сводке, в
// расшифровке и в ставке «своего договора». Имена выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runReport } from './reports.js';
import { medrepDoctorStatement } from './medreps.js';

const ADMIN = { id: 1, role: 'admin' };
const RANGE = { from: '2000-01-01', to: '2100-01-01' };
const NAME = 'Тестов А.';

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'adm','x','admin','Админ')").run();
  db.prepare("INSERT INTO referral_source_categories (name, default_pct, active) VALUES ('Внешний врач', 5, 1)").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (1, 'УЗИ', 100000, 0)").run();
  // Два разных врача с одинаковым ФИО: у A1 свой договор 10%, у B2 — 5% категории.
  const a = db.prepare(`INSERT INTO referral_sources (name, category, code, phone, custom_reward, default_pct, active)
                        VALUES (?, 'Внешний врач', 'A1', '+998900000011', 1, 10, 1)`).run(NAME).lastInsertRowid;
  const b = db.prepare(`INSERT INTO referral_sources (name, category, code, phone, custom_reward, active)
                        VALUES (?, 'Внешний врач', 'B2', '+998900000022', 0, 1)`).run(NAME).lastInsertRowid;

  let n = 0;
  const bill = (patient, src, amount) => {
    const pid = db.prepare('INSERT INTO patients (full_name, mrn) VALUES (?, ?)').run(patient, 'P-' + (++n)).lastInsertRowid;
    const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, referral_source_id) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)")
      .run(pid, src).lastInsertRowid;
    const inv = db.prepare(`INSERT INTO invoices (invoice_number, visit_id, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at, paid_at)
                            VALUES (?, ?, ?, ?, 0, ?, ?, 'paid', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
      .run('INV-' + n, vid, pid, amount, amount, amount).lastInsertRowid;
    db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?, 1, 'УЗИ', 1, ?, ?)")
      .run(inv, amount, amount);
  };
  bill('Пациент Один', a, 100000);
  bill('Пациент Два', b, 200000);
  return { db, a, b };
}

test('crm-marketing-medreps-6: ведомость A1 — только его пациенты и его ставка', () => {
  const { db, a } = seed();
  const s = medrepDoctorStatement(db, { id: a, ...RANGE }, ADMIN);
  assert.deepEqual(s.lines.map((l) => l.patient), ['Пациент Один'], 'пациент тёзки B2 в лист A1 не попадает');
  assert.equal(s.patients, 1);
  assert.equal(s.revenue, 100000);
  assert.equal(s.reward, 10000, '10% по договору A1 — только с его 100 000');
});

test('crm-marketing-medreps-6: ведомость B2 — его пациент по ставке категории, не по договору A1', () => {
  const { db, b } = seed();
  const s = medrepDoctorStatement(db, { id: b, ...RANGE }, ADMIN);
  assert.deepEqual(s.lines.map((l) => l.patient), ['Пациент Два']);
  assert.equal(s.revenue, 200000);
  assert.equal(s.reward, 10000, '5% категории с 200 000, а не 10% договора тёзки');
});

test('crm-marketing-medreps-6: «Рефералы» — тёзки двумя строками, «Детали» каждой сходятся с ней', () => {
  const { db, a, b } = seed();
  const sum = runReport(db, { kind: 'referrals', ...RANGE }, ADMIN);
  assert.equal(sum.rows.length, 2, 'два источника — две строки, а не одна слитая');
  assert.equal(sum.row_ids.length, sum.rows.length, 'ключ на каждую строку');
  assert.deepEqual([...sum.row_ids].sort(), [a, b].sort(), 'ключ строки — id источника');
  const col = (name) => sum.columns.indexOf(name);
  sum.row_ids.forEach((id, i) => {
    const row = sum.rows[i];
    // Так их открывает кнопка «Детали» (reports-hub.js): ключ строки — source_id.
    const det = runReport(db, { kind: 'referral_detail', source_id: id, ...RANGE }, ADMIN);
    assert.equal(det.services_count, row[col('Услуг')], 'число услуг: ' + id);
    assert.equal(det.total, row[col('Вознаграждение')], 'вознаграждение: ' + id);
    const st = medrepDoctorStatement(db, { id, ...RANGE }, ADMIN);
    assert.equal(st.reward, row[col('Вознаграждение')], 'ведомость = строка сводки: ' + id);
  });
  const byId = Object.fromEntries(sum.row_ids.map((id, i) => [id, sum.rows[i][col('Вознаграждение')]]));
  assert.equal(byId[a], 10000);
  assert.equal(byId[b], 10000);
});

test('crm-marketing-medreps-6: «Общая выручка» — ставка реферала по своему источнику', () => {
  const { db } = seed();
  const r = runReport(db, { kind: 'total_revenue', ...RANGE }, ADMIN);
  const who = r.columns.indexOf('Пациент');
  const pct = r.columns.indexOf('% реферала');
  const pay = r.columns.indexOf('Выплата реферала');
  const by = Object.fromEntries(r.rows.map((x) => [x[who], [x[pct], x[pay]]]));
  assert.deepEqual(by['Пациент Один'], [10, 10000]);
  assert.deepEqual(by['Пациент Два'], [5, 10000], 'договор A1 к тёзке B2 не применяется');
});

test('crm-marketing-medreps-6: расшифровка по имени (старые ссылки) по-прежнему работает', () => {
  const { db } = seed();
  const det = runReport(db, { kind: 'referral_detail', source: NAME, ...RANGE }, ADMIN);
  assert.equal(det.services_count, 2, 'по имени — все источники с этим именем, как раньше');
});
