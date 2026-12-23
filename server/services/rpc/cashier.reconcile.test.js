// CASH_RECONCILE_V1 — касса и «Отчёт кассира» обязаны показывать ОДНО ЧИСЛО.
//
// Владелец сверил экраны и получил разные суммы. Разбор на боевой базе нашёл
// три расхождения, каждое закреплено здесь:
//
//   1) ФИЛИАЛ. Счёт визита наследует филиал у визита, счёт стационара пишет
//      NULL всегда, а у смен филиала нет вовсе. В «Отчёте кассира» есть фильтр
//      по филиалу — и стоит выбрать единственный филиал клиники, как приход
//      падает вдвое, а расход обнуляется целиком (боевые числа 09.10.2026:
//      38 700 000 → 18 165 000 и 14 520 000 → 0).
//   2) ЧИП «ОПЛАЧЕН». Считает деньги дня ТОЛЬКО по счетам этого же дня, хотя
//      по своему же описанию обязан считать «принятые за день» — оплата
//      вчерашнего долга и возврат по старому счёту в него не попадали.
//   3) КОШЕЛЁК. Все денежные выборки исключают его из прихода (NON_CASH_INFLOW:
//      депозит уже посчитан выручкой при приёме), а «Отчёт кассира» — нет.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierInvoices } from './cashier.js';
import { cashierReport } from './cashier-report.js';

const ADMIN = { id: 1, role: 'admin' };

const at = (offsetDays, hour = 10) => {
  const d = new Date(); d.setDate(d.getDate() + offsetDays); d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const ymd = (db, iso) => db.prepare("SELECT date(?, 'localtime') d").get(iso).d;

let seq = 0;
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'a','x','admin'),(9,'c','x','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name, branch_id) VALUES (1,'Пациент',1)").run();
  seq = 0;
  return db;
}
// Счёт БЕЗ филиала — ровно так их пишет стационар и визит без филиала.
function invoice(db, { created, paid = null, status = 'paid', total = 100000, paidAmount = 100000, branch = null }) {
  seq += 1;
  return db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, paid_at, created_by)
     VALUES (?,1,?,?,?,?,?,?,?,9)`).run('INV-' + seq, branch, total, total, paidAmount, status, created, paid).lastInsertRowid;
}
const pay = (db, invId, { amount = 100000, method = 'cash', at: when, shift = null }) =>
  db.prepare('INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, paid_at) VALUES (?,?,?,9,?,?)')
    .run(invId, amount, method, shift, when).lastInsertRowid;

test('фильтр по филиалу не теряет деньги: счета без филиала остаются в отчёте', () => {
  const db = seed();
  const day = ymd(db, at(-1));
  const withBranch = invoice(db, { created: at(-1), paid: at(-1), branch: 1 });
  const noBranch = invoice(db, { created: at(-1), paid: at(-1), branch: null });   // стационар / визит без филиала
  pay(db, withBranch, { at: at(-1) });
  pay(db, noBranch, { at: at(-1) });

  const all = cashierReport(db, { from: day, to: day }, ADMIN);
  const one = cashierReport(db, { from: day, to: day, branch_ids: [1] }, ADMIN);
  assert.equal(all.kpi.income, 200000, 'без фильтра видно обе оплаты');
  assert.equal(one.kpi.income, 200000,
    'в клинике один филиал — выбор этого филиала не имеет права прятать половину кассы');
  db.close();
});

test('фильтр по филиалу не обнуляет расход: у смен филиала нет', () => {
  const db = seed();
  const day = ymd(db, at(-1));
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, opening_float, status, opened_at) VALUES (9,NULL,0,'closed',?)")
    .run(at(-1)).lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, created_at) VALUES (?,'out',50000,'other','Хоз.расходы',9,?)")
    .run(sh, at(-1));

  const all = cashierReport(db, { from: day, to: day }, ADMIN);
  const one = cashierReport(db, { from: day, to: day, branch_ids: [1] }, ADMIN);
  assert.equal(all.kpi.expense, 50000);
  assert.equal(one.kpi.expense, 50000, 'расход не имеет права исчезать из-за фильтра филиала');
  db.close();
});

test('чип «Оплачен» считает ВСЕ деньги дня: и оплату старого долга, и возврат', () => {
  const db = seed();
  const day = ymd(db, at(-2));
  const old = invoice(db, { created: at(-9), paid: at(-2), status: 'paid', branch: 1 });
  pay(db, old, { at: at(-2), amount: 100000 });                       // вчерашний долг закрыли В ЭТОТ день
  const refunded = invoice(db, { created: at(-9), status: 'unpaid', paidAmount: 0, branch: 1 });
  pay(db, refunded, { at: at(-2), amount: -40000 });                  // возврат по старому счёту

  const chip = cashierInvoices(db, { day }, ADMIN).counts.paid.sum;
  const rep = cashierReport(db, { from: day, to: day }, ADMIN).kpi.income;
  assert.equal(rep, 60000, '100 000 принято − 40 000 возвращено');
  assert.equal(chip, rep, 'чип кассы и отчёт кассира обязаны сойтись');
  db.close();
});

test('кошелёк не приход: «Отчёт кассира» считает его так же, как все прочие отчёты', () => {
  const db = seed();
  const day = ymd(db, at(-1));
  const cashInv = invoice(db, { created: at(-1), paid: at(-1), branch: 1 });
  const walletInv = invoice(db, { created: at(-1), paid: at(-1), branch: 1 });
  pay(db, cashInv, { at: at(-1), amount: 100000, method: 'cash' });
  pay(db, walletInv, { at: at(-1), amount: 70000, method: 'wallet' });

  const rep = cashierReport(db, { from: day, to: day }, ADMIN);
  const chip = cashierInvoices(db, { day }, ADMIN).counts.paid.sum;
  assert.equal(chip, 100000, 'чип кассы считает кошелёк тем же правилом');
  assert.equal(rep.kpi.income, 100000,
    'списание с депозита — не приход в кассу: деньги пришли, когда депозит клали');
  db.close();
});
