// CASHIER_CHIPS_MONEY_V1 — чипы «Приёма оплат» считают ДЕНЬГИ, а не бумажки.
//
// Раньше каждый чип складывал НАЧИСЛЕННОЕ по счёту (total_amount) и не смотрел
// на то, сколько по нему уже внесли. Отсюда две неправды сразу:
//
//   • «ДОЛГ» показывал полную стоимость счетов, по которым часть денег уже
//     лежит в кассе. На боевой базе: 16 015 000 «долга», из которых 4 400 000
//     давно получены — долг завышался на эту сумму.
//   • «ОПЛАЧЕН» не показывал ни копейки из частичных оплат. Кассир сдаёт смену,
//     сверяет наличные с этим числом — и оно не сходится.
//
// Теперь «ОПЛАЧЕН» — это деньги, ПРИНЯТЫЕ за день (сколько кассир реально
// получил), а «ДОЛГ»/«НЕ ОПЛАЧЕН» — то, что ещё должны.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierInvoices } from './cashier.js';

const admin = { id: 1, role: 'admin', full_name: 'Админ', extra_roles: [] };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)')
    .run(1, 'boss', 'x', 'Админ', 'admin');
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (1,'Алиев А.','P-1')").run();
  return db;
}

// Счёт с уже проставленной оплатой. `paidAt` — когда деньги приняли:
// null = сегодня, строка = другой день.
let seq = 0;
function invoice(db, { total, paid = 0, status, paidAt = null, when = null }) {
  const n = ++seq;
  const created = when || "strftime('%Y-%m-%dT%H:%M:%SZ','now')";
  const id = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount,
                           paid_amount, status, created_at, paid_at)
     VALUES (?, 1, ?, 0, ?, ?, ?, ${when ? '?' : created}, ?) RETURNING id`)
    .get('INV-' + n, total, total, paid, status, ...(when ? [when] : []),
         status === 'paid' ? (paidAt || new Date().toISOString()) : null).id;
  if (paid > 0) {
    db.prepare(
      `INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
       VALUES (?, ?, 'cash', 1, ?)`).run(id, paid, paidAt || new Date().toISOString());
  }
  return id;
}

const chips = (db) => cashierInvoices(db, {}, admin).counts;

test('частичная оплата попадает в «ОПЛАЧЕН», а не пропадает', () => {
  const db = seed();
  invoice(db, { total: 1000000, paid: 300000, status: 'debt' });

  const c = chips(db);
  assert.equal(c.paid.sum, 300000, 'принятые деньги должны быть видны');
  db.close();
});

test('в «ДОЛГ» остаётся только НЕДОПЛАЧЕННОЕ', () => {
  const db = seed();
  invoice(db, { total: 1000000, paid: 300000, status: 'debt' });

  const c = chips(db);
  assert.equal(c.debt.sum, 700000, 'раньше здесь была вся тысяча — долг завышался');
  assert.equal(c.debt.n, 1, 'счёт по-прежнему один: считаем счета, а не деньги');
  db.close();
});

test('неоплаченный счёт целиком остаётся долгом', () => {
  const db = seed();
  invoice(db, { total: 200000, paid: 0, status: 'unpaid' });

  const c = chips(db);
  assert.equal(c.unpaid.sum, 200000);
  assert.equal(c.paid.sum, 0, 'денег не было — и показывать нечего');
  db.close();
});

// Ровно та сверка, ради которой всё: сколько кассир принял за день.
test('«ОПЛАЧЕН» = деньги, принятые за день, по всем счетам сразу', () => {
  const db = seed();
  invoice(db, { total: 49710000, paid: 49710000, status: 'paid' });
  invoice(db, { total: 2000000,  paid: 1300000,  status: 'debt' });

  const c = chips(db);
  assert.equal(c.paid.sum, 51010000, 'это и есть сумма, которую кассир сдаёт');
  assert.equal(c.debt.sum, 700000);
  db.close();
});

// Деньги принадлежат ДНЮ, когда их приняли, а не счёту, который сегодня
// закрылся. Иначе вчерашняя предоплата всплывала бы в сегодняшней сверке.
test('вчерашняя предоплата не попадает в сегодняшние деньги', () => {
  const db = seed();
  const yday = new Date(Date.now() - 864e5).toISOString();
  const id = invoice(db, { total: 1000000, paid: 400000, status: 'debt', paidAt: yday });
  // Сегодня доплатили остаток и счёт закрылся.
  db.prepare("UPDATE invoices SET paid_amount = 1000000, status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(id);
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
              VALUES (?, 600000, 'cash', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(id);

  const c = chips(db);
  assert.equal(c.paid.sum, 600000,
    'сегодня в кассу пришло 600 000, а не вся тысяча — иначе смена не сойдётся');
  assert.equal(c.paid.n, 1, 'счёт закрыт сегодня — как счёт он считается сегодня');
  db.close();
});

test('возвращённые деньги не раздувают дневную выручку', () => {
  const db = seed();
  const id = invoice(db, { total: 1000000, paid: 1000000, status: 'paid' });
  // Возврат — платёж со знаком минус в тот же день.
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
              VALUES (?, -1000000, 'cash', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(id);
  db.prepare("UPDATE invoices SET status = 'refunded' WHERE id = ?").run(id);

  assert.equal(chips(db).paid.sum, 0, 'приняли и вернули — в кассе ноль');
  db.close();
});

test('счета остаются посчитанными по штукам, деньгами считаются только суммы', () => {
  const db = seed();
  invoice(db, { total: 500000, paid: 500000, status: 'paid' });
  invoice(db, { total: 300000, paid: 100000, status: 'debt' });
  invoice(db, { total: 200000, paid: 0,      status: 'unpaid' });

  const c = chips(db);
  assert.equal(c.paid.n, 1, 'закрыт один счёт');
  assert.equal(c.debt.n, 1);
  assert.equal(c.unpaid.n, 1);
  assert.equal(c.paid.sum, 600000, 'а денег принято 500 000 + 100 000');
  assert.equal(c.debt.sum + c.unpaid.sum, 400000, 'должны ещё 200 000 + 200 000');
  db.close();
});
