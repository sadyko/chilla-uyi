// REPORT_COVERAGE_FILTER_V1 — фильтр «Тип покрытия» в конструкторе отчётов:
// Сам пациент / Государство / Страховая / Корпоративный. Покрытие — свойство
// СЧЁТА (invoices.payer_id → payers.kind), и у каждого счёта оно ровно одно,
// поэтому фильтр режет счётные отчёты без двусмысленности.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ownerReport, runReport } from './reports.js';

const user = { id: 1, role: 'admin' };
const FROM = '2000-01-01';
const TO = '2100-01-01';

// Пять счетов по 100 000: свой у каждого вида покрытия, плюс старое написание
// госзаказа 'state' (его знает PAYER_KIND_RU) — оно обязано попасть в «Государство».
function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'r','x','registrar','Регистратор'),(2,'d','x','doctor','Врач')").run();
  db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (1,'P-1','Пациент')").run();
  db.prepare("INSERT INTO services (id, name, price, tax_rate, type) VALUES (1,'Приём',100000,0,'consultation')").run();
  const payer = (name, kind) => db.prepare('INSERT INTO payers (name, kind) VALUES (?,?)').run(name, kind).lastInsertRowid;
  const coverage = {
    self: null,
    government: payer('Минздрав', 'government'),
    state: payer('Госпрограмма', 'state'),
    insurance: payer('Страховая А', 'insurance'),
    corporate: payer('Завод', 'corporate'),
  };
  let n = 0;
  for (const [label, payerId] of Object.entries(coverage)) {
    n += 1;
    db.prepare("INSERT INTO visits (id, patient_id, visit_date) VALUES (?,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run(n);
    db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, payer_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at)
                VALUES (?,?,?,1,?,100000,0,100000,100000,'paid',1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
      .run(n, 'INV-' + label, n, payerId);
    db.prepare("INSERT INTO invoice_items (id, invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,1,'Приём',1,100000,100000)").run(n, n);
    db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, invoice_item_id) VALUES (?,1,2,1,100000,100000,'completed',?)").run(n, n);
  }
  return db;
}

const invoiceNumbers = (db, args) => {
  const r = runReport(db, { kind: 'invoices_full', from: FROM, to: TO, ...args }, user);
  const col = r.columns.findIndex((c) => /счёт|номер/i.test(c));
  return r.rows.map((x) => x[col]).sort();
};

test('без фильтра — все пять счетов', () => {
  const db = seed();
  assert.equal(invoiceNumbers(db, {}).length, 5);
});

test('«Сам пациент» — только счета без плательщика', () => {
  const db = seed();
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['self'] }), ['INV-self']);
});

test('«Государство» включает и старое написание state', () => {
  const db = seed();
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['government'] }), ['INV-government', 'INV-state']);
});

test('виды сворачиваются ТАК ЖЕ, как в диаграмме владельца: b2b — корпоратив, прочее — страховая', () => {
  // ownerReport.byPayer: corporate|b2b → корпоратив, state|government →
  // госпрограмма, любой другой вид → страховая. Фильтр обязан делить так же,
  // иначе счёт с видом 'b2b' или 'dms' выпал бы из выборки молча.
  const db = seed();
  db.prepare("UPDATE payers SET kind = 'b2b' WHERE kind = 'corporate'").run();
  db.prepare("UPDATE payers SET kind = 'dms' WHERE kind = 'insurance'").run();
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['corporate'] }), ['INV-corporate']);
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['insurance'] }), ['INV-insurance']);
});

test('несколько видов сразу складываются', () => {
  const db = seed();
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['insurance', 'corporate'] }), ['INV-corporate', 'INV-insurance']);
});

test('выбраны все виды или пустой список — фильтра нет', () => {
  const db = seed();
  assert.equal(invoiceNumbers(db, { payer_kinds: ['self', 'government', 'insurance', 'corporate'] }).length, 5);
  assert.equal(invoiceNumbers(db, { payer_kinds: [] }).length, 5);
});

test('неизвестные значения отбрасываются, а не ломают запрос', () => {
  const db = seed();
  assert.deepEqual(invoiceNumbers(db, { payer_kinds: ['self', "x'); DROP TABLE invoices;--", 42] }), ['INV-self']);
  assert.equal(invoiceNumbers(db, { payer_kinds: ['nonsense'] }).length, 5, 'ни одного известного вида — как без фильтра');
});

test('общая выручка тоже режется по покрытию', () => {
  const db = seed();
  const all = runReport(db, { kind: 'total_revenue', from: FROM, to: TO }, user).rows.length;
  const gov = runReport(db, { kind: 'total_revenue', from: FROM, to: TO, payer_kinds: ['government'] }, user).rows.length;
  assert.equal(all, 5);
  assert.equal(gov, 2);
});

test('зарплаты врачей считают только выбранное покрытие', () => {
  const db = seed();
  const r = runReport(db, { kind: 'doctor_salaries', from: FROM, to: TO, payer_kinds: ['self'] }, user);
  const col = r.columns.findIndex((c) => /услуг/i.test(c));
  assert.equal(r.rows.length, 1);
  assert.equal(Number(r.rows[0][col]), 1, 'одна услуга — со счёта «Сам пациент»');
});

test('отчёт владельца: диаграмма «по плательщикам» берёт плательщика СЧЁТА, а не карточки', () => {
  // Пациент приписан к заводу, но эту услугу оплатил сам. Это самооплата: по
  // карточке диаграмма записала бы её в B2B и разошлась бы с фильтром на том же экране.
  const db = seed();
  db.prepare("UPDATE patients SET payer_id = (SELECT id FROM payers WHERE kind = 'corporate') WHERE id = 1").run();
  const d = ownerReport(db, { from: FROM, to: TO, payer_kinds: ['self'] }, user);
  assert.deepEqual(d.byPayer.map((x) => x.label), ['Пациент (самооплата)']);
  assert.equal(d.byPayer[0].value, 100000);
});

test('отчёт владельца: выручка за период по выбранному покрытию', () => {
  const db = seed();
  const all = ownerReport(db, { from: FROM, to: TO }, user);
  const corp = ownerReport(db, { from: FROM, to: TO, payer_kinds: ['corporate'] }, user);
  const revenue = (d) => JSON.stringify(d.kpis);
  assert.notEqual(revenue(all), revenue(corp), 'фильтр должен менять KPI владельца');
});
