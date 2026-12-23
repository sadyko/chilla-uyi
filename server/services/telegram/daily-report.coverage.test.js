// DAILY_REPORT_COVERAGE_V1/V2 — «Итог дня» по типу покрытия.
//
// V1 показывал и самооплату как ВЫСТАВЛЕННОЕ: неоплаченные и долговые счета,
// а возвраты не вычитались — строка «Сам пациент» (95,6 млн) спорила с
// «Принято за день» (89,5 млн) в том же сообщении. V2 (по просьбе владельца):
//   · «Сам пациент» — ДЕНЬГИ от пациентов за день, за вычетом возвратов, то
//     есть ровно то же число, что «Принято за день»;
//   · государство / страховая / компании — выставленное за день: кассы у них
//     нет, расчёт по договору; отменённые и возвращённые счета не считаются.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { collectDailyReport, formatDailyReport } from './daily-report.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'c','x','cashier','Кас')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1, 'Пациент')").run();
  return db;
}
const today = (db) => db.prepare("SELECT strftime('%Y-%m-%d','now','localtime') d").get().d;
let seq = 0;
function invoice(db, { amount, kind = null, status = 'unpaid', daysAgo = 0 }) {
  const n = ++seq;
  const payerId = kind ? db.prepare('INSERT INTO payers (name, kind) VALUES (?,?) RETURNING id').get('П' + n, kind).id : null;
  return db.prepare(`INSERT INTO invoices (invoice_number, patient_id, payer_id, subtotal, discount_amount, total_amount, paid_amount, status, created_at)
              VALUES (?,1,?,?,0,?,0,?, strftime('%Y-%m-%dT%H:%M:%SZ','now', ?)) RETURNING id`)
    .get('INV-' + n, payerId, amount, amount, status, `-${daysAgo} days`).id;
}
const pay = (db, inv, amount, method = 'cash') =>
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?,?,?,1)").run(inv, amount, method);
const bucket = (r, key) => r.byCoverage.find((x) => x.key === key);

test('«Сам пациент» = «Принято за день»: деньги, а не выставленные счета', () => {
  const db = seed();
  pay(db, invoice(db, { amount: 100000, status: 'paid' }), 100000);
  invoice(db, { amount: 500000 });                          // не оплачен — денег нет
  pay(db, invoice(db, { amount: 300000, status: 'debt' }), 120000);   // долг — только внесённое
  const r = collectDailyReport(db, today(db));
  assert.equal(bucket(r, 'self').total, 220000);
  assert.equal(bucket(r, 'self').total, r.money.total, 'обязано совпадать с «Принято за день»');
});

test('возврат пациенту вычитается и из «Принято», и из «Сам пациент»', () => {
  const db = seed();
  const inv = invoice(db, { amount: 400000, status: 'paid' });
  pay(db, inv, 400000);
  pay(db, inv, -150000);                                    // возврат за день
  const r = collectDailyReport(db, today(db));
  assert.equal(r.money.total, 250000);
  assert.equal(bucket(r, 'self').total, 250000);
});

test('плательщики — выставленное за день; отменённые, возвращённые и вчерашние не считаются', () => {
  const db = seed();
  invoice(db, { amount: 900000, kind: 'government', status: 'void' });
  invoice(db, { amount: 800000, kind: 'government', status: 'refunded' });
  invoice(db, { amount: 700000, kind: 'government', daysAgo: 1 });
  invoice(db, { amount: 200000, kind: 'government' });
  invoice(db, { amount: 300000, kind: 'insurance' });
  invoice(db, { amount: 50000, kind: 'corporate' });
  const r = collectDailyReport(db, today(db));
  assert.deepEqual(r.byCoverage.filter((x) => x.key !== 'self').map((x) => [x.key, x.total, x.invoices]), [
    ['government', 200000, 1], ['insurance', 300000, 1], ['corporate', 50000, 1],
  ]);
});

test('виды сворачиваются как в отчётах: b2b — корпоратив, state — государство, прочее — страховая', () => {
  const db = seed();
  invoice(db, { amount: 10, kind: 'b2b' });
  invoice(db, { amount: 20, kind: 'state' });
  invoice(db, { amount: 30, kind: 'dms' });
  const r = collectDailyReport(db, today(db));
  assert.equal(bucket(r, 'corporate').total, 10);
  assert.equal(bucket(r, 'government').total, 20);
  assert.equal(bucket(r, 'insurance').total, 30);
});

// --- текст ------------------------------------------------------------------
const base = {
  day: '2026-10-22', money: { total: 0, payments: 0 }, byMethod: [], invoices_paid: 0,
  debt: { total: 0, invoices: 0 }, visits: 0, patients_new: 0, inpatient: 0,
  byDept: [], byGroup: [], crm: { total: 0, came: 0, became: 0 },
};
const cov = (self, gov, ins, corp) => [
  { key: 'self', total: self, invoices: 0 },
  { key: 'government', total: gov, invoices: gov ? 15 : 0 },
  { key: 'insurance', total: ins, invoices: ins ? 1 : 0 },
  { key: 'corporate', total: corp, invoices: corp ? 4 : 0 },
];

test('строка «Сам пациент» печатает то же число, что «Принято за день», с подписью «принято»', () => {
  const text = formatDailyReport({ ...base, money: { total: 34732500, payments: 200 }, visits: 220,
    byCoverage: cov(34732500, 89550000, 0, 1410000) });
  assert.match(text, /Принято за день: 34 732 500/);
  assert.match(text, /Сам пациент — 34 732 500 \(принято\)/);
  assert.match(text, /Государство — 89 550 000 \(выставлено, 15 сч\.\)/);
  assert.match(text, /Корпоративный — 1 410 000 \(выставлено, 4 сч\.\)/);
  const i = (s) => text.indexOf(s);
  assert.ok(i('Сам пациент') < i('Государство') && i('Государство') < i('Корпоративный'));
  assert.ok(!text.includes('Страховая'), 'нулевой вид не печатается');
});

test('день только с госзаказом — не «пустой день»', () => {
  const text = formatDailyReport({ ...base, byCoverage: cov(0, 2605000, 0, 0) });
  assert.ok(!/не было ни оплат/.test(text));
  assert.match(text, /Государство — 2 605 000/);
});

test('нет ни денег, ни выставленного — раздела нет; старый формат без byCoverage не падает', () => {
  assert.ok(!formatDailyReport({ ...base, visits: 3, byCoverage: cov(0, 0, 0, 0) }).includes('По типу покрытия'));
  assert.doesNotThrow(() => formatDailyReport({ ...base, visits: 3 }));
});
