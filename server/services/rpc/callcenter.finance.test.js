// EASYMED_REVIEW crm-marketing-medreps-7 — «Отчёты → Колл-центр» для финансиста.
//
// Отчёт закрыт только правом «Отчёты» (reportGuard), а оно у финансиста есть по
// умолчанию (миграция 115). Таблицу заявок (crm_requests) финансист при этом не
// читает: /api/db её не отдаёт. Отчёт же отдавал ему каждую заявку целиком — имя,
// телефон и интересующую услугу (строки Excel и «Заявки без движения»). По решению
// владельца (schema-registry.js, 2026-12-24) ФИО и телефон пациента финансист
// видит только в денежных отчётах, и колл-центра в этом списке нет.
// Тому, кто заявки не читает, отчёт отдаёт цифры, но без имён, телефонов и услуг.
// Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { callcenterReport } from './callcenter.js';
import { getRpc } from './index.js';

const ADMIN = { id: 2, role: 'admin' };
const FINANCE = { id: 3, role: 'finance' };
const RANGE = { from: '2026-08-10', to: '2026-08-20' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'v','x','callcenter','Оператор Тестова')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'a','x','admin','Administrator')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (3,'f','x','finance','Финансист Тестов')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (77,'Консультация гинеколога',100000)").run();
  const lead = (name, phone, status, at, updated) => db.prepare(`
      INSERT INTO crm_requests (full_name, phone, source, status, created_by, created_at, updated_at, service_id)
      VALUES (?,?,?,?,1,?,?,77)`).run(name, phone, 'call', status, at, updated || at);
  lead('Тестова Пациентка', '+998900000002', 'came', '2026-08-17T07:30:00Z');
  // Заявка без движения: в работе, последнее касание давно.
  lead('Выдуманов Звонящий', '+998900000003', 'in_process', '2026-08-15T07:30:00Z', '2026-08-15T07:30:00Z');
  return db;
}

const NAME = 2, PHONE = 3, SERVICE = 7;   // колонки строк Excel: ['Дата','Час','Имя','Телефон',…,'Услуга',…]

test('crm-marketing-medreps-7: финансист не получает имён, телефонов и услуг заявок', () => {
  const db = seed();
  const r = callcenterReport(db, RANGE, FINANCE);
  assert.equal(r.columns[NAME], 'Имя');
  assert.equal(r.columns[PHONE], 'Телефон');
  assert.equal(r.columns[SERVICE], 'Услуга');
  assert.ok(r.rows.length >= 2, 'строки остаются: по ним считают часы и источники');
  for (const row of r.rows) {
    assert.equal(row[NAME], '', 'имя закрыто');
    assert.equal(row[PHONE], '', 'телефон закрыт');
    assert.equal(row[SERVICE], '', 'услуга закрыта');
  }
  assert.ok(r.stale.oldest.length >= 1, 'зависшая заявка есть');
  for (const x of r.stale.oldest) {
    assert.equal(x.phone, '', 'телефон зависшей заявки закрыт');
    assert.equal(x.name, '—', 'имя зависшей заявки закрыто');
  }
  const dump = JSON.stringify(r);
  for (const leak of ['Тестова Пациентка', 'Выдуманов Звонящий', '+998900000002', '+998900000003']) {
    assert.ok(!dump.includes(leak), 'в ответе нет: ' + leak);
  }
});

test('crm-marketing-medreps-7: цифры у финансиста те же, что у администратора', () => {
  const db = seed();
  const fin = callcenterReport(db, RANGE, FINANCE);
  const adm = callcenterReport(db, RANGE, ADMIN);
  assert.deepEqual(fin.kpi, adm.kpi);
  assert.deepEqual(fin.byHour, adm.byHour);
  assert.deepEqual(fin.bySource, adm.bySource);
  assert.deepEqual(fin.stale.buckets, adm.stale.buckets);
  assert.equal(fin.rows.length, adm.rows.length);
});

test('crm-marketing-medreps-7: тот, кто читает заявки, видит их как раньше', () => {
  const db = seed();
  const r = callcenterReport(db, RANGE, ADMIN);
  const row = r.rows.find((x) => x[NAME] === 'Тестова Пациентка');
  assert.ok(row, 'администратор видит имя');
  assert.equal(row[PHONE], '+998900000002');
  assert.equal(row[SERVICE], 'Консультация гинеколога');
  assert.equal(r.stale.oldest[0].phone, '+998900000003');
});

test('crm-marketing-medreps-7: через RPC (право «Отчёты») — то же правило', () => {
  const db = seed();
  const r = getRpc('callcenter_report')(db, RANGE, FINANCE);
  assert.ok(!JSON.stringify(r).includes('+998900000002'), 'телефона нет и через RPC');
});
