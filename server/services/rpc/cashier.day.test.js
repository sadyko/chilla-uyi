// CASHIER_DAY_VIEW_V1 — «Приём оплат» за прошедший день.
//
// Проверяется не «фильтр отработал», а два обещания. Первое: сегодняшний экран
// кассы не изменился ни на строку — его открывают весь день. Второе: срез за
// прошедший день показывает ровно тот день, а не сегодняшнюю накопительную
// картину, и чипы над таблицей считают то же самое, что в таблице.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierInvoices } from './cashier.js';

const cashier = { id: 9, role: 'cashier' };
const lab     = { id: 5, role: 'lab' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (9,'c','x','cashier')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (5,'l','x','lab')").run();
  db.prepare("INSERT INTO patients (id, full_name, branch_id) VALUES (1,'Пациент',1)").run();
  seq = 0;                     // нумерация счетов своя в каждом тесте
  return db;
}

// Местная полночь дня со сдвигом: в базе время лежит в UTC, и «18 августа» для
// клиники в UTC+5 — это 2026-08-17T19:00Z. Считать день срезом строки нельзя.
const at = (offsetDays, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const ymd = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;

let seq = 0;
function invoice(db, { created, paid = null, status, total = 100000, paidAmount = 0 }) {
  seq += 1;
  return db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, paid_at, created_by)
     VALUES (?,1,1,?,?,?,?,?,?,9)`).run('INV-' + seq, total, total, paidAmount, status, created, paid).lastInsertRowid;
}
const ids = (r) => r.rows.map((x) => x.invoice_number).sort();

test('без аргумента экран кассы прежний: долги накопительно, оплаты за сегодня', () => {
  const db = seed();
  invoice(db, { created: at(-3), status: 'unpaid' });                                   // старый долг — виден всегда
  invoice(db, { created: at(-3), paid: at(-3), status: 'paid', paidAmount: 100000 });   // оплачен позавчера — не сегодня
  invoice(db, { created: at(0),  paid: at(0),  status: 'paid', paidAmount: 100000 });   // оплачен сегодня

  const r = cashierInvoices(db, {}, cashier);
  assert.deepEqual(ids(r), ['INV-1', 'INV-3'], 'позавчерашняя оплата на сегодняшнем экране не нужна');
  assert.equal(r.historical, false);
  db.close();
});

test('за прошедший день показываются выставленные и оплаченные в этот день', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  invoice(db, { created: at(-2), paid: at(-2), status: 'paid', paidAmount: 100000 });   // и выставлен, и оплачен тогда
  invoice(db, { created: at(-2), status: 'unpaid' });                                    // выставлен тогда, не оплачен
  invoice(db, { created: at(-5), paid: at(-2), status: 'paid', paidAmount: 100000 });    // выставлен раньше, оплачен ТОГДА
  invoice(db, { created: at(-1), status: 'unpaid' });                                    // другой день

  const r = cashierInvoices(db, { day }, cashier);
  assert.deepEqual(ids(r), ['INV-1', 'INV-2', 'INV-3']);
  assert.equal(r.historical, true);
  assert.equal(r.day, day);
  db.close();
});

test('чипы за прошедший день считают ровно то, что в таблице', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  invoice(db, { created: at(-2), paid: at(-2), status: 'paid', paidAmount: 100000 });
  invoice(db, { created: at(-2), status: 'unpaid' });
  invoice(db, { created: at(-4), status: 'unpaid' });   // висящий долг ДРУГОГО дня — в срез не входит

  const r = cashierInvoices(db, { day }, cashier);
  assert.equal(r.rows.length, 2);
  assert.equal(r.counts.all.n, 2, 'накопительные долги не подмешиваются в чипы');
  assert.equal(r.counts.paid.n, 1);
  assert.equal(r.counts.unpaid.n, 1);
  assert.equal(r.counts.all.sum, 200000);
  db.close();
});

test('бесплатный счёт (0 сум) не попадает ни в строки, ни в чипы', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  invoice(db, { created: at(-2), status: 'unpaid', total: 0 });
  invoice(db, { created: at(-2), status: 'unpaid' });

  const r = cashierInvoices(db, { day }, cashier);
  assert.equal(r.rows.length, 1);
  assert.equal(r.counts.all.n, 1, '«Показано N из M» обязано сходиться');
  db.close();
});

test('счета, выставленные плательщику, в истории тоже не показываются', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  const payer = db.prepare("INSERT INTO payers (name, kind) VALUES ('Страховая','insurer')").run().lastInsertRowid;
  const id = invoice(db, { created: at(-2), status: 'unpaid' });
  db.prepare('UPDATE invoices SET payer_id=? WHERE id=?').run(payer, id);
  invoice(db, { created: at(-2), status: 'unpaid' });

  const r = cashierInvoices(db, { day }, cashier);
  assert.deepEqual(ids(r), ['INV-2'], 'COVERAGE_SPLIT_V1 действует и в архиве');
  db.close();
});

test('сегодня, будущее и мусор в дате — это обычный экран, а не история', () => {
  const db = seed();
  invoice(db, { created: at(-3), status: 'unpaid' });
  for (const day of [ymd(db, at(0)), ymd(db, at(5)), 'вчера', '', '2026-13-45', null]) {
    const r = cashierInvoices(db, { day }, cashier);
    assert.equal(r.historical, false, 'день «' + day + '» не должен включать архив');
    assert.equal(r.rows.length, 1);
  }
  db.close();
});

test('роль без кассы не получает историю так же, как не получает сегодня', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  assert.throws(() => cashierInvoices(db, { day }, lab), (e) => e.status === 403);
  db.close();
});
