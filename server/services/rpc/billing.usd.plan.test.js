// USD_PAY_V1 — окно оплаты (payPlan) и сервер обязаны отвечать одинаково на
// один и тот же ввод: сколько в счёт, сколько лишнего, нужен ли выбор «сдача /
// депозит», как делятся доллары, отказ. Если расходятся — касса обещает кассиру
// одно, а сервер записывает другое.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPaymentSplit } from './billing.js';
import { payPlan } from '../../../public/js/shared/fx.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };

function run(total, paid, tenders) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const id = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
    VALUES ('INV-1', 10, ?, ?, ?, 'unpaid')`).run(total, total, paid).lastInsertRowid;
  try {
    const r = recordPaymentSplit(db, { invoice_id: id, tenders }, CASHIER);
    return { ok: true, r, paidNow: r.invoice.paid_amount - paid };
  } catch (e) {
    return { ok: false, msg: e.message };
  } finally { db.close(); }
}

// ввод кассира → то, что отправит окно (сумма долларов + курс + выбор)
const CASES = [
  ['доллары ровно на счёт', 1200000, [{ method: 'usd', usd: 100, rate: 12000 }]],
  ['доллары меньше счёта', 2000000, [{ method: 'usd', usd: 100, rate: 12000 }]],
  ['лишнее, выбрана сдача', 1100000, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'change' }]],
  ['лишнее, выбран депозит', 1100000, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }]],
  ['карта + доллары, лишнее на депозит', 1500000, [{ method: 'card', amount: 500000 }, { method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }]],
  ['курс с копейками', 1500000, [{ method: 'cash', amount: 200000 }, { method: 'usd', usd: 101, rate: 12065.55, leftover: 'change' }]],
  ['остаток меньше 1 сума — всегда сдача (хоть бы прислали депозит)', 1199999.6, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }]],
  ['депозит округляется до $0.00 — всегда сдача', 1199950, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }]],
  ['та же копейка, выбора нет', 1199950, [{ method: 'usd', usd: 100, rate: 12000 }]],
  ['другие способы закрыли счёт', 100000, [{ method: 'cash', amount: 100000 }, { method: 'usd', usd: 5, rate: 12000 }]],
  ['не-долларовые части больше остатка', 100000, [{ method: 'cash', amount: 150000 }]],
];

for (const [name, total, tenders] of CASES) {
  test('окно и сервер сходятся: ' + name, () => {
    const plan = payPlan({ balance: total, tenders });
    const s = run(total, 0, tenders.map((t) => ({ ...t })));
    // Выбор нужен, но не сделан — сервер обязан отказать, окно — не пустить.
    const refused = plan.overpaidOther || plan.usdUseless || (plan.needLeftover && !plan.leftover);
    if (refused) { assert.equal(s.ok, false, 'сервер должен отказать'); return; }
    assert.equal(s.ok, true, s.msg);
    assert.equal(s.paidNow, plan.credited, 'в счёт');
    if (tenders.some((t) => t.method === 'usd')) {
      assert.equal(s.r.usd.excess, plan.excess, 'лишнее');
      assert.equal(s.r.usd.leftover, plan.leftover, 'сдача / депозит');
      assert.equal(s.r.usd.usdToBill, plan.usdToBill, 'доллары в счёт');
      assert.equal(s.r.usd.usdToDeposit, plan.usdToDeposit, 'доллары на депозит');
    }
  });
}

test('окно и сервер сходятся: выбор не сделан — отказ с обеих сторон', () => {
  const tenders = [{ method: 'usd', usd: 100, rate: 12000 }];
  const plan = payPlan({ balance: 1100000, tenders });
  assert.equal(plan.needLeftover, true);
  assert.equal(plan.leftover, null);
  assert.equal(run(1100000, 0, tenders).ok, false);
});

test('окно и сервер сходятся: счёт уже частично оплачен', () => {
  const tenders = [{ method: 'usd', usd: 50, rate: 12000, leftover: 'change' }];
  const plan = payPlan({ balance: 500000, tenders });   // остаток = 1 000 000 − 500 000
  const s = run(1000000, 500000, tenders);
  assert.equal(s.paidNow, plan.credited);
  assert.equal(s.r.usd.excess, plan.excess);
});
