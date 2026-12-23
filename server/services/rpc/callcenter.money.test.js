// CALLCENTER_MONEY_V2 — деньги колл-центра: кошелёк исключён, возвраты
// вычитаются, период ограничивает и заявки, и сами платежи.
//
// Это фиксы поверх CALLCENTER_MONEY_V1 (moneyByOperator/moneyBySource) и
// CALLCENTER_REVENUE_V1 (kpi.revenue) — см. server/services/rpc/callcenter.js.
// Здесь проверяется НОВОЕ поведение; server/services/rpc/callcenter-money.test.js
// проверяет старое и обновлён отдельно там, где новые фиксы меняют его же
// ожидания (период вперёд, полный возврат).

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { callcenterReport } from './callcenter.js';

const ADMIN = { id: 1, role: 'admin' };
const FROM = '2026-08-01', TO = '2026-08-31';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Админ','admin')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2,'o1','x','Оператор','callcenter')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент')").run();
  return db;
}

let seq = 0;
function req(db, { id, patient = null, by = 2, source = 'call', status = 'came', at }) {
  db.prepare(`INSERT INTO crm_requests (id, full_name, phone, source, status, patient_id, created_by, created_at)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, 'Заявка ' + id, '+998900000000', source, status, patient, by, at);
}
function invoice(db, { patient = 1, status = 'paid', at }) {
  seq += 1;
  return db.prepare(`INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_at, created_by)
     VALUES (?,?,1,0,0,0,?,?,1)`).run('INV-MV2-' + seq, patient, status, at).lastInsertRowid;
}
function pay(db, { invoiceId, amount, method = 'cash', at }) {
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?,?,?,1,?)")
    .run(invoiceId, amount, method, at);
}
const byOp = (r) => Object.fromEntries(r.moneyByOperator.map((x) => [x.name, Number(x.amount)]));

test('«дошло»: кошелёк не считается, возврат вычитается, платёж вне периода и void-счёт не попадают', () => {
  const db = seed();
  req(db, { id: 1, patient: 1, by: 2, at: '2026-08-10T09:00:00Z' });

  const inv = invoice(db, { patient: 1, at: '2026-08-10T10:00:00Z' });
  pay(db, { invoiceId: inv, amount: 100000, method: 'cash', at: '2026-08-11T10:00:00Z' });   // обычный платёж — считается
  pay(db, { invoiceId: inv, amount: 50000, method: 'wallet', at: '2026-08-11T11:00:00Z' });  // кошелёк — НЕ считается
  pay(db, { invoiceId: inv, amount: -20000, method: 'cash', at: '2026-08-12T09:00:00Z' });   // возврат — вычитается
  pay(db, { invoiceId: inv, amount: 300000, method: 'cash', at: '2026-09-15T10:00:00Z' });   // вне периода — НЕ считается

  const voidInv = invoice(db, { patient: 1, status: 'void', at: '2026-08-10T10:00:00Z' });
  pay(db, { invoiceId: voidInv, amount: 999999, method: 'cash', at: '2026-08-11T10:00:00Z' }); // void — никогда не считается

  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  assert.deepEqual(byOp(r), { 'Оператор': 80000 }, '100000 - 20000; кошелёк, платёж вне периода и void-счёт исключены');
  db.close();
});

test('kpi.revenue: тот же кошелёк и та же граница периода, своя (первая заявка) привязка', () => {
  const db = seed();
  req(db, { id: 1, patient: 1, by: 2, at: '2026-08-10T09:00:00Z' });

  const inv = invoice(db, { patient: 1, at: '2026-08-10T10:00:00Z' });
  pay(db, { invoiceId: inv, amount: 100000, method: 'cash', at: '2026-08-11T10:00:00Z' });
  pay(db, { invoiceId: inv, amount: 50000, method: 'wallet', at: '2026-08-11T11:00:00Z' });
  pay(db, { invoiceId: inv, amount: -20000, method: 'cash', at: '2026-08-12T09:00:00Z' });
  pay(db, { invoiceId: inv, amount: 300000, method: 'cash', at: '2026-09-15T10:00:00Z' });

  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  assert.equal(Number(r.kpi.revenue), 80000);
  db.close();
});

// Документируем СУЩЕСТВУЮЩЕЕ (не наше) поведение: у kpi.revenue, в отличие от
// MONEY_CTE, нет фильтра "i.status <> 'void'" — его join просто не проверяет
// статус счёта. Чинить это не входит в набор фиксов V2 (см. комментарий у
// money-запроса в callcenter.js); тест фиксирует факт, чтобы следующий, кто
// коснётся этого блока, не наткнулся на сюрприз молча.
test('kpi.revenue сейчас НЕ исключает void-счета (документированная особенность, не баг этого фикса)', () => {
  const db = seed();
  req(db, { id: 1, patient: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  const voidInv = invoice(db, { patient: 1, status: 'void', at: '2026-08-10T10:00:00Z' });
  pay(db, { invoiceId: voidInv, amount: 400000, method: 'cash', at: '2026-08-11T10:00:00Z' });

  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  assert.equal(Number(r.kpi.revenue), 400000);
  db.close();
});

test('byStatus: approved подписан как «Подтверждён»', () => {
  const db = seed();
  req(db, { id: 1, status: 'approved', at: '2026-08-10T09:00:00Z' });
  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  const row = r.byStatus.find((x) => x.status === 'approved');
  assert.ok(row, 'approved должен присутствовать в разрезе по статусам');
  assert.equal(row.label, 'Подтверждён');
  db.close();
});

test('bySource: walk_in подписан как «Пришёл сам» (каноническая метка из crm.js)', () => {
  const db = seed();
  req(db, { id: 1, source: 'walk_in', at: '2026-08-10T09:00:00Z' });
  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  const row = r.bySource.find((x) => x.source === 'walk_in');
  assert.ok(row, 'walk_in должен присутствовать в разрезе по источникам');
  assert.equal(row.label, 'Пришёл сам');
  db.close();
});

// Пин существующего (не нашего) поведения: заявка без строк услуг и без
// service_id всё равно получает свою долю пришедших денег — «дошло» не
// требует, чтобы «ожидалось» было посчитано. Значение остаётся прежним,
// фиксы V2 его не трогают.
test('заявка без списка услуг всё равно собирает приписанные деньги (expected=0, amount>0)', () => {
  const db = seed();
  req(db, { id: 1, patient: 1, by: 2, at: '2026-08-10T09:00:00Z' });
  const inv = invoice(db, { patient: 1, at: '2026-08-10T10:00:00Z' });
  pay(db, { invoiceId: inv, amount: 60000, method: 'cash', at: '2026-08-11T10:00:00Z' });

  const r = callcenterReport(db, { from: FROM, to: TO }, ADMIN);
  const op = r.moneyByOperator.find((x) => x.name === 'Оператор');
  assert.ok(op, 'оператор должен присутствовать в разрезе денег');
  assert.equal(Number(op.expected), 0);
  assert.ok(Number(op.amount) > 0);
  db.close();
});
