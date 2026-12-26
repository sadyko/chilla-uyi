// FIN_REPORTS_V1 — «Финансы → Отчёты»: шесть видов fin_report на маленьком
// известном наборе, в сумах и в долларах, с заметками «Без курса» и о
// несверенных сменах. «Поступления от пациентов» — то же число, что у дашборда и
// «Отчётов» за те же дни (одно правило DEPOSIT_REVENUE_V1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { insertEntry, ruDay } from '../finance/ledger.js';
import { finReport } from './finance-reports.js';
import { payrollMonthGet, payrollPayoutCreate } from './payroll.js';
import { finShiftReconcile, finShiftsList } from './finance-shifts.js';
import { ensureOpenShift, closeCashShift } from './cashier.js';
import { finBalances } from './finance.js';
import { dashboardSummary, periodRange } from './dashboard.js';
import { reportsOverview } from './reports.js';
import { cashierReport } from './cashier-report.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FIN = { id: 2, role: 'finance', extra_roles: [] };
const PROFIT_TAX = 49;   // статьи «Налог на прибыль» в посеве нет — тест заводит свою (47 и 48 — системные статьи 119)

function base({ rates = [['2026-12-01', 12000], ['2026-12-10', 12500]], start = '2026-12-01' } = {}) {
  const db = openDb(':memory:'); migrate(db);
  const user = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role, salary_currency) VALUES (?, ?, ?, ?, ?, ?)');
  user.run(1, 'a', 'x', 'Админ Тестов', 'admin', 'UZS');
  user.run(2, 'f', 'x', 'Финансист Тестов', 'finance', 'UZS');
  user.run(3, 'k', 'x', 'Тестов Кассир', 'cashier', 'UZS');
  user.run(5, 'd', 'x', 'Тестов Врач', 'doctor', 'UZS');
  user.run(6, 'm', 'x', 'Тестов Менеджер', 'registrar', 'USD');
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Тестов Тест')").run();
  db.prepare("INSERT INTO fin_categories (id, name, report_line) VALUES (?, 'Налог на прибыль (тест)', 'profit_tax')").run(PROFIT_TAX);
  for (const [day, buy] of rates) db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, ?, 'ofb')").run(day, buy);
  if (start) db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(start);
  return db;
}

const entry = (db, e) => insertEntry(db, { direction: 'out', currency: 'UZS', kind: 'expense', ...e }, FIN);

// Платёж в полдень по UTC: при UTC+5 и в UTC это тот же местный день.
let invNo = 0;
function pay(db, day, amount, method = 'cash', { usd = null, rate = null, invoice = null, shift = null } = {}) {
  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES (?, 10, ?, 'paid')")
    .run(invoice || 'INV-' + (++invNo), Math.abs(amount)).lastInsertRowid;
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at, usd_amount, fx_rate, shift_id)
              VALUES (?, ?, ?, 3, ?, ?, ?, ?)`).run(inv, amount, method, day.length > 10 ? day : day + 'T07:00:00Z', usd, rate, shift);
}

// Набор операций за 01.12–12.12 (числа — в комментариях к ожидаемым строкам ниже).
function ledger(db) {
  for (const [account, currency, amount, rate] of [['cash', 'UZS', 1000000, null], ['cash', 'USD', 100, 12000], ['card', 'UZS', 500000, null], ['bank', 'UZS', 2000000, null]]) {
    entry(db, { day: '2026-12-01', account, currency, direction: 'in', amount, rate, kind: 'opening' });
  }
  entry(db, { day: '2026-12-02', account: 'cash', amount: 50000, category_id: 21 });            // Хозяйственные товары
  const voided = entry(db, { day: '2026-12-02', account: 'cash', amount: 999999, category_id: 21 });
  db.prepare("UPDATE fin_entries SET voided_at = '2026-12-02T10:00:00Z', void_reason = 'ошибка' WHERE id = ?").run(voided);
  entry(db, { day: '2026-12-02', account: 'cash', direction: 'in', amount: 700000, kind: 'shift', category_id: 36 });   // Оплаты пациентов
  entry(db, { day: '2026-12-02', account: 'cash', amount: 1000, kind: 'shift', category_id: 38 });                    // недостача
  entry(db, { day: '2026-12-03', account: 'bank', amount: 300000, category_id: 17 });           // Аренда
  entry(db, { day: '2026-12-03', account: 'card', amount: 10000, category_id: 33 });            // Услуги банка
  entry(db, { day: '2026-12-04', account: 'cash', direction: 'in', amount: 200000, kind: 'income', category_id: 3 });
  entry(db, { day: '2026-12-05', account: 'cash', currency: 'USD', amount: 10, rate: 12000, category_id: 26 });   // $10 = 120 000
  entry(db, { day: '2026-12-05', account: 'bank', amount: 120000, category_id: 11 });           // НДС
  entry(db, { day: '2026-12-06', account: 'bank', amount: 80000, category_id: 12 });            // себестоимость
  entry(db, { day: '2026-12-07', account: 'cash', direction: 'in', amount: 5000, kind: 'income', category_id: 21 });   // возврат расхода
  entry(db, { day: '2026-12-08', account: 'card', amount: 400000, kind: 'payout', category_id: 41, employee_id: 5, payroll_month: '2026-12' });
  // Покупка $: 610 000 сум → $50 по 12 000 — разница 10 000 (убыток).
  entry(db, { day: '2026-12-09', account: 'cash', amount: 610000, rate: 12000, kind: 'transfer', transfer_id: 1 });
  entry(db, { day: '2026-12-09', account: 'cash', currency: 'USD', direction: 'in', amount: 50, rate: 12000, kind: 'transfer', transfer_id: 1 });
  // Инкассация: Касса → Банк.
  entry(db, { day: '2026-12-10', account: 'cash', amount: 300000, kind: 'transfer', transfer_id: 2 });
  entry(db, { day: '2026-12-10', account: 'bank', direction: 'in', amount: 300000, kind: 'transfer', transfer_id: 2 });
  // Продажа $: $20 по 12 500 = 250 000, получено 248 000 — разница 2 000 (убыток).
  entry(db, { day: '2026-12-11', account: 'cash', currency: 'USD', amount: 20, rate: 12500, kind: 'transfer', transfer_id: 3 });
  entry(db, { day: '2026-12-11', account: 'cash', direction: 'in', amount: 248000, rate: 12500, kind: 'transfer', transfer_id: 3 });
  entry(db, { day: '2026-12-12', account: 'bank', amount: 30000, category_id: PROFIT_TAX });
}

// Оплаты пациентов: 2 175 000 сум приходом (кошелёк не в счёт, возврат минусом).
function payments(db) {
  pay(db, '2026-11-30', 999);                                   // до периода
  pay(db, '2026-12-02', 500000);
  pay(db, '2026-12-02', 100000, 'wallet');                      // трата депозита — не новые деньги
  pay(db, '2026-12-03', 1225000, 'usd', { usd: 100, rate: 12250 });
  pay(db, '2026-12-04', 300000, 'card');
  pay(db, '2026-12-04', -50000);                                // возврат
  pay(db, '2026-12-05', 200000, 'cash', { invoice: 'DEP-1' });  // депозит — тоже выручка
}

const run = (db, args, user = FIN) => finReport(db, args, user);
const PERIOD = { from: '2026-12-01', to: '2026-12-12' };
const status = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };
const labels = (r) => r.rows.map((x) => x[0]);
const rowOf = (r, label) => r.rows.find((x) => x[0] === label);
const noteKeys = (r) => r.notes.map((n) => n.key);

// ---- доступ и аргументы ----------------------------------------------------

test('fin_report: только администратор и финансист (и доп. ролью); остальным 403', () => {
  const db = base();
  for (const u of [ADMIN, FIN, { id: 3, role: 'cashier', extra_roles: ['finance'] }]) {
    assert.ok(Array.isArray(run(db, { kind: 'pnl', ...PERIOD }, u).rows));
  }
  for (const u of [{ id: 3, role: 'cashier', extra_roles: [] }, { id: 5, role: 'doctor' }]) {
    assert.deepEqual(status(() => run(db, { kind: 'pnl', ...PERIOD }, u)), [403, 'Раздел «Финансы» вам не выдан.']);
  }
  assert.equal(status(() => run(db, { kind: 'pnl', ...PERIOD }, null))[0], 401);
  db.close();
});

test('fin_report: неверный вид, единица, период и месяц — 400 по-русски', () => {
  const db = base();
  assert.deepEqual(status(() => run(db, { kind: 'nope', ...PERIOD })), [400, 'Неизвестный вид отчёта.']);
  assert.deepEqual(status(() => run(db, { kind: 'pnl', ...PERIOD, unit: 'EUR' })), [400, 'Валюта отчёта — сум или $.']);
  for (const bad of [{ from: '2026-12-01' }, { from: '2026-02-30', to: '2026-03-01' }, { from: '01.12.2026', to: '2026-12-02' }]) {
    assert.deepEqual(status(() => run(db, { kind: 'cashflow', ...bad })), [400, 'Период — даты в виде ГГГГ-ММ-ДД.'], JSON.stringify(bad));
  }
  assert.deepEqual(status(() => run(db, { kind: 'cashflow', from: '2026-12-05', to: '2026-12-01' })), [400, 'Начало периода позже конца.']);
  for (const m of ['2026-13', '2026-1', 'декабрь']) {
    assert.deepEqual(status(() => run(db, { kind: 'payroll', month: m })), [400, 'Месяц — в виде ГГГГ-ММ.'], m);
  }
  const r = run(db, { kind: 'pnl', ...PERIOD });
  assert.equal(r.unit, 'UZS', 'по умолчанию — сумы');
  assert.deepEqual(Object.keys(r).sort(), ['columns', 'from', 'kind', 'notes', 'row_kinds', 'rows', 'to', 'total', 'unit']);
  db.close();
});

// ---- Движение денег ----------------------------------------------------------

test('cashflow: статья × (Касса сум, Касса $, Карта, Банк) × (приход, расход); переводы — своими строками', () => {
  const db = base(); ledger(db);
  const r = run(db, { kind: 'cashflow', ...PERIOD });
  assert.deepEqual(r.columns, ['Статья', 'Касса сум: приход', 'Касса сум: расход', 'Касса $: приход', 'Касса $: расход',
    'Карта: приход', 'Карта: расход', 'Банк: приход', 'Банк: расход', 'Итого приход, сум', 'Итого расход, сум']);
  assert.deepEqual(r.rows, [
    ['Оплаты пациентов',                 700000, 0, 0, 0, 0, 0, 0, 0, 700000, 0],
    ['Аренда помещения (фотограф)',      200000, 0, 0, 0, 0, 0, 0, 0, 200000, 0],
    ['НДС',                              0, 0, 0, 0, 0, 0, 0, 120000, 0, 120000],
    ['Расходные материалы (специалисты)', 0, 0, 0, 0, 0, 0, 0, 80000, 0, 80000],
    ['Аренда',                           0, 0, 0, 0, 0, 0, 0, 300000, 0, 300000],
    ['Хозяйственные товары',             5000, 50000, 0, 0, 0, 0, 0, 0, 5000, 50000],
    ['Прочие расходы',                   0, 0, 0, 10, 0, 0, 0, 0, 0, 120000],
    ['Услуги банка',                     0, 0, 0, 0, 0, 10000, 0, 0, 0, 10000],
    ['Недостача / излишек кассы',        0, 1000, 0, 0, 0, 0, 0, 0, 0, 1000],
    ['Заработная плата',                 0, 0, 0, 0, 0, 400000, 0, 0, 0, 400000],
    ['Налог на прибыль (тест)',          0, 0, 0, 0, 0, 0, 0, 30000, 0, 30000],
    ['Перевод Касса → Банк',             0, 300000, 0, 0, 0, 0, 300000, 0, 300000, 300000],
    ['Обмен валют: сум → $',             0, 610000, 50, 0, 0, 0, 0, 0, 600000, 610000],
    ['Обмен валют: $ → сум',             248000, 0, 0, 20, 0, 0, 0, 0, 248000, 250000],
  ], 'остатки на начало, отменённые строки — не движение денег');
  assert.deepEqual(r.row_kinds, [...Array(11).fill('item'), 'transfer', 'transfer', 'transfer']);
  assert.deepEqual(r.total, ['Итого', 1153000, 961000, 50, 30, 0, 410000, 300000, 530000, 2053000, 2271000]);
  db.close();
});

test('cashflow в $: «Итого» по хранимому курсу операции, без него — по курсу дня', () => {
  const db = base(); ledger(db);
  const r = run(db, { kind: 'cashflow', ...PERIOD, unit: 'USD' });
  assert.deepEqual(r.columns.slice(-2), ['Итого приход, $', 'Итого расход, $']);
  assert.deepEqual(rowOf(r, 'Прочие расходы').slice(-2), [0, 10]);
  assert.deepEqual(rowOf(r, 'Заработная плата').slice(-2), [0, 33.33], '400 000 по курсу дня 12 000');
  assert.deepEqual(rowOf(r, 'Обмен валют: $ → сум').slice(-2), [19.84, 20], '248 000 по своему курсу 12 500');
  assert.deepEqual(rowOf(r, 'Налог на прибыль (тест)').slice(-2), [0, 2.4], '12.12 — курс 12 500');
  assert.deepEqual(r.notes, []);
  db.close();
});

test('cashflow без курса: итоги в $ — только то, у чего есть курс (свой или дня); остальное названо', () => {
  const db = base({ rates: [] }); ledger(db);
  const r = run(db, { kind: 'cashflow', ...PERIOD, unit: 'USD' });
  // приход: $50 обмена + 248 000 по своему курсу 12 500; расход: $10 + 610 000 по 12 000 + $20
  assert.deepEqual(r.total.slice(-2), [69.84, 80.83]);
  assert.deepEqual(rowOf(r, 'Аренда'), ['Аренда', 0, 0, 0, 0, 0, 0, 0, 300000, 0, 0], 'сумы видны, в $ не пересчитаны');
  assert.deepEqual(r.notes.map((n) => n.text), [
    'Без курса: 2 496 000 сум (02.12.2026, 03.12.2026, 04.12.2026, 05.12.2026, 06.12.2026, …) — эти суммы не вошли в итог в долларах',
  ]);
  assert.deepEqual(run(db, { kind: 'cashflow', ...PERIOD }).notes, [], 'в сумах: у долларовых операций курс свой');
  entry(db, { day: '2026-12-03', account: 'cash', currency: 'USD', amount: 15, category_id: 26 });   // $ без своего курса
  const uzs = run(db, { kind: 'cashflow', ...PERIOD });
  assert.deepEqual(rowOf(uzs, 'Прочие расходы').slice(3, 5), [0, 25], '$10 + $15 в своей колонке');
  assert.deepEqual(rowOf(uzs, 'Прочие расходы').slice(-2), [0, 120000], 'в сумах — только $10 по своему курсу');
  assert.deepEqual(uzs.notes.map((n) => n.text), ['Без курса: $15 (03.12.2026) — эти доллары не вошли в суммы в сумах']);
  db.close();
});

// ---- Остатки -----------------------------------------------------------------

test('balances: место × (на начало, приход, расход, на конец); итог по курсу последнего дня', () => {
  const db = base(); ledger(db);
  const r = run(db, { kind: 'balances', ...PERIOD });
  assert.deepEqual(r.columns, ['Место', 'На начало', 'Приход', 'Расход', 'На конец']);
  const places = [
    ['Касса, сум', 1000000, 1153000, 961000, 1192000],
    ['Касса, $', 100, 50, 30, 120],
    ['Карта', 500000, 0, 410000, 90000],
    ['Банк', 2000000, 300000, 530000, 1770000],
  ];
  // итог — в сумах и в $ (§8): в единице отчёта — строкой итога, в другой — последней строкой
  assert.deepEqual(r.rows, [...places, ['Итого, $', 380, 166.24, 182.08, 364.16]], 'остаток на начало дня начала учёта — в «на начало»');
  assert.deepEqual(r.row_kinds, ['item', 'item', 'item', 'item', 'result']);
  assert.deepEqual(r.total, ['Итого, сум', 4750000, 2078000, 2276000, 4552000], '$ по 12 500 (курс 12.12)');
  const usd = run(db, { kind: 'balances', ...PERIOD, unit: 'USD' });
  assert.deepEqual(usd.rows, [...places, ['Итого, сум', 4750000, 2078000, 2276000, 4552000]], 'строки — в своей валюте');
  assert.deepEqual(usd.total, ['Итого, $', 380, 166.24, 182.08, 364.16]);
  const later = run(db, { kind: 'balances', from: '2026-12-05', to: '2026-12-12' });
  // до 05.12: остаток 1 000 000 + 700 000 + 200 000 − 50 000 − 1 000
  assert.deepEqual(later.rows[0], ['Касса, сум', 1849000, 253000, 910000, 1192000]);
  db.close();
});

test('balances без курса на последний день: место в другой валюте не входит в итог, заметка его называет', () => {
  const db = base({ rates: [] }); ledger(db);
  const r = run(db, { kind: 'balances', ...PERIOD });
  assert.deepEqual(r.total, ['Итого, сум', 3500000, 1453000, 1901000, 3052000], '$ места нет — без курса');
  assert.deepEqual(r.rows.at(-1), ['Итого, $', 100, 50, 30, 120], 'в $ — только доллары');
  assert.deepEqual(r.notes.map((n) => n.text), [
    'Без курса: $120 (12.12.2026) — эти доллары не вошли в суммы в сумах',
    'Без курса: 3 052 000 сум (12.12.2026) — эти суммы не вошли в итог в долларах',
  ]);
  db.close();
});

// ---- Затраты -----------------------------------------------------------------

test('expenses: строка отчёта → статья × (Касса, Карта, Банк, итого); курсовые разницы — в финансовых', () => {
  const db = base(); ledger(db);
  const r = run(db, { kind: 'expenses', ...PERIOD });
  assert.deepEqual(r.columns, ['Статья', 'Из кассы', 'С карты', 'Из банка', 'Итого']);
  assert.deepEqual(r.rows, [
    ['НДС', 0, 0, 120000, 120000],
    ['НДС', 0, 0, 120000, 120000],
    ['Себестоимость', 0, 0, 80000, 80000],
    ['Расходные материалы (специалисты)', 0, 0, 80000, 80000],
    ['Административные расходы', 166000, 400000, 300000, 866000],
    ['Аренда', 0, 0, 300000, 300000],
    ['Хозяйственные товары', 45000, 0, 0, 45000],
    ['Прочие расходы', 120000, 0, 0, 120000],
    ['Недостача / излишек кассы', 1000, 0, 0, 1000],
    ['Заработная плата', 0, 400000, 0, 400000],
    ['Финансовые расходы', 12000, 10000, 0, 22000],
    ['Услуги банка', 0, 10000, 0, 10000],
    ['Курсовые разницы', 12000, 0, 0, 12000],
    ['Налог на прибыль', 0, 0, 30000, 30000],
    ['Налог на прибыль (тест)', 0, 0, 30000, 30000],
  ]);
  assert.deepEqual(r.row_kinds, ['group', 'item', 'group', 'item', 'group', 'item', 'item', 'item', 'item', 'item',
    'group', 'item', 'item', 'group', 'item']);
  assert.deepEqual(r.total, ['Итого', 178000, 410000, 530000, 1118000]);
  const usd = run(db, { kind: 'expenses', ...PERIOD, unit: 'USD' });
  assert.deepEqual(rowOf(usd, 'Прочие расходы'), ['Прочие расходы', 10, 0, 0, 10]);
  assert.deepEqual(rowOf(usd, 'Курсовые разницы'), ['Курсовые разницы', 0.99, 0, 0, 0.99], '10 000 / 12 000 + 2 000 / 12 500');
  db.close();
});

// Обмен сум ↔ $ в Кассе: пара переводов с общим transfer_id (§6).
function exchange(db, id, day, { uzs, usd, rate = null, buy = true }) {
  const leg = (currency, direction, amount) => entry(db, { day, account: 'cash', currency, direction, amount, rate, kind: 'transfer', transfer_id: id });
  leg('UZS', buy ? 'out' : 'in', uzs);
  leg('USD', buy ? 'in' : 'out', usd);
}
const fxItem = (r) => (rowOf(r, 'Курсовые разницы') || [])[1];   // у «Затрат» — «Из кассы»: разница — в кассе

test('курсовые разницы: убыток и прибыль обмена по хранимому курсу; правка курса потом их не меняет', () => {
  const loss = base();
  exchange(loss, 1, '2026-12-09', { uzs: 610000, usd: 50, rate: 12000 });              // $50 стоят 600 000 — переплата 10 000
  exchange(loss, 2, '2026-12-11', { uzs: 248000, usd: 20, rate: 12500, buy: false });  // $20 стоят 250 000 — недополучено 2 000
  assert.equal(fxItem(run(loss, { kind: 'expenses', ...PERIOD })), 12000, 'убыток — расход');
  assert.equal(rowOf(run(loss, { kind: 'pnl', ...PERIOD }), 'Финансовые расходы')[1], 12000);
  const gain = base();
  exchange(gain, 1, '2026-12-09', { uzs: 590000, usd: 50, rate: 12000 });              // купили дешевле — 10 000 в плюс
  exchange(gain, 2, '2026-12-11', { uzs: 252000, usd: 20, rate: 12500, buy: false });  // продали дороже — 2 000 в плюс
  const ex = run(gain, { kind: 'expenses', ...PERIOD });
  assert.deepEqual(rowOf(ex, 'Курсовые разницы'), ['Курсовые разницы', -12000, 0, 0, -12000], 'прибыль — расход с минусом');
  const pnl = run(gain, { kind: 'pnl', ...PERIOD });
  assert.equal(rowOf(pnl, 'Финансовые расходы')[1], -12000);
  assert.deepEqual(pnl.total, ['Чистая прибыль', 12000]);
  // −10 000 / 12 000 − 2 000 / 12 500
  assert.equal(rowOf(run(gain, { kind: 'pnl', ...PERIOD, unit: 'USD' }), 'Курсовые разницы')[1], -0.99);
  gain.prepare('UPDATE fx_rates SET buy = 15000').run();
  assert.deepEqual(rowOf(run(gain, { kind: 'expenses', ...PERIOD }), 'Курсовые разницы'), ['Курсовые разницы', -12000, 0, 0, -12000], 'курс операции хранится');
  loss.close(); gain.close();
});

test('обмен без курса: курсовая разница не посчитана — заметка об этом, а не о «невошедших долларах»', () => {
  const db = base({ rates: [] });
  exchange(db, 1, '2026-12-09', { uzs: 610000, usd: 50 });
  exchange(db, 2, '2026-12-11', { uzs: 248000, usd: 20, buy: false });
  const FX_NO_RATE = 'Обмен валют без курса ({days}) — курсовая разница не посчитана.';
  for (const kind of ['expenses', 'pnl']) {
    for (const unit of ['UZS', 'USD']) {
      const r = run(db, { kind, ...PERIOD, unit });
      assert.equal(rowOf(r, 'Курсовые разницы'), undefined, kind + ' ' + unit);
      assert.deepEqual(r.notes.map((n) => [n.key, n.vars]), [[FX_NO_RATE, { days: '09.12.2026, 11.12.2026' }]], kind + ' ' + unit);
    }
  }
  db.close();
});

// Сумма на экране сходится: строка отчёта — из округлённых статей, «Итого» статьи — из её округлённых колонок.
function addsUp(r, cols) {
  const r2 = (x) => Math.round(x * 100) / 100;
  let group = null;
  const groups = [];
  r.rows.forEach((row, i) => {
    if (r.row_kinds[i] === 'group') groups.push(group = { row, items: [] });
    else if (r.row_kinds[i] === 'item' && group) group.items.push(row);
  });
  for (const g of groups.filter((x) => x.items.length)) {
    for (const c of cols) assert.equal(g.row[c], r2(g.items.reduce((s, x) => s + x[c], 0)), g.row[0] + ' [' + c + ']');
  }
}

test('в $ строки отчёта складываются из статей, как они видны на экране', () => {
  const db = base({ rates: [['2026-12-01', 3]] });
  for (const c of [17, 21, 26]) entry(db, { day: '2026-12-02', account: 'bank', amount: 1, category_id: c });
  entry(db, { day: '2026-12-02', account: 'cash', amount: 1, category_id: 21 });
  entry(db, { day: '2026-12-02', account: 'card', amount: 1, category_id: 21 });
  const ex = run(db, { kind: 'expenses', from: '2026-12-01', to: '2026-12-05', unit: 'USD' });
  // по 1 сум = $0,33; у «Хозяйственных товаров» — по $0,33 в трёх колонках
  assert.deepEqual(ex.rows, [
    ['Административные расходы', 0.33, 0.33, 0.99, 1.65],
    ['Аренда', 0, 0, 0.33, 0.33],
    ['Хозяйственные товары', 0.33, 0.33, 0.33, 0.99],
    ['Прочие расходы', 0, 0, 0.33, 0.33],
  ]);
  assert.deepEqual(ex.total, ['Итого', 0.33, 0.33, 0.99, 1.65]);
  const pnl = run(db, { kind: 'pnl', from: '2026-12-01', to: '2026-12-05', unit: 'USD' });
  assert.equal(rowOf(pnl, 'Административные расходы')[1], 1.65);
  assert.equal(pnl.total[1], -1.65);
  addsUp(pnl, [1]);
  const big = base(); ledger(big); payments(big);
  addsUp(run(big, { kind: 'expenses', ...PERIOD, unit: 'USD' }), [1, 2, 3, 4]);
  addsUp(run(big, { kind: 'pnl', ...PERIOD, unit: 'USD' }), [1]);
  db.close(); big.close();
});

// ---- Финансовый результат ----------------------------------------------------

const PNL_LINES = ['Поступления от пациентов', 'Прочие операционные доходы', 'НДС', 'Чистая выручка', 'Себестоимость',
  'Валовая прибыль', 'Административные расходы', 'Прибыль от основной деятельности', 'Финансовые расходы',
  'Прибыль до налогообложения', 'Налог на прибыль'];

test('pnl: строки §8 в сумах, статьи под своими строками, чистая прибыль — итогом', () => {
  const db = base(); ledger(db); payments(db);
  const r = run(db, { kind: 'pnl', ...PERIOD });
  assert.deepEqual(r.columns, ['Строка отчёта', 'Сумма, сум']);
  const lines = r.rows.filter((_, i) => r.row_kinds[i] !== 'item');
  assert.deepEqual(lines.map((x) => x[0]), PNL_LINES);
  assert.deepEqual(lines.map((x) => x[1]), [2175000, 200000, 120000, 2255000, 80000, 2175000, 866000, 1309000, 22000, 1287000, 30000]);
  assert.deepEqual(r.total, ['Чистая прибыль', 1257000]);
  const at = labels(r).indexOf('Финансовые расходы');
  assert.deepEqual(r.rows.slice(at, at + 3), [['Финансовые расходы', 22000], ['Услуги банка', 10000], ['Курсовые разницы', 12000]]);
  assert.deepEqual(r.row_kinds.slice(at, at + 4), ['group', 'item', 'item', 'result']);
  assert.deepEqual(r.rows[labels(r).indexOf('Прочие операционные доходы') + 1], ['Аренда помещения (фотограф)', 200000]);
  assert.ok(!labels(r).includes('Оплаты пациентов'), 'проводки смен по оплатам — не в результате: выручку считают платежи');
  db.close();
});

test('pnl в $: платежи и операции по хранимым курсам, сумы без курса — по курсу дня', () => {
  const db = base(); ledger(db); payments(db);
  const r = run(db, { kind: 'pnl', ...PERIOD, unit: 'USD' });
  assert.deepEqual(r.columns, ['Строка отчёта', 'Сумма, $']);
  const v = (label) => rowOf(r, label)[1];
  // 500 000/12 000 + $100 (свой курс 12 250) + 250 000/12 000 + 200 000/12 000
  assert.equal(v('Поступления от пациентов'), 179.17);
  assert.equal(v('Прочие операционные доходы'), 16.67);
  assert.equal(v('НДС'), 10);
  // из округлённых статей: 25 + 3,75 + 10 + 0,08 + 33,33 (без округления — 72,17)
  assert.equal(v('Административные расходы'), 72.16);
  assert.equal(v('Курсовые разницы'), 0.99);
  assert.equal(v('Налог на прибыль'), 2.4);
  assert.equal(r.total[0], 'Чистая прибыль');
  assert.deepEqual(r.notes, []);
  db.close();
});

test('pnl: «Поступления от пациентов» = выручка дашборда и «Отчётов» за те же дни', () => {
  const db = base({ start: null });
  const ts = (mod) => db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?) t").get(mod).t;
  pay(db, ts('-1 minutes'), 450000);
  pay(db, ts('-1 days'), 120000, 'card');
  pay(db, ts('-2 days'), 80000, 'wallet');
  pay(db, ts('-2 days'), -30000);
  pay(db, ts('-3 days'), 1200000, 'usd', { usd: 100, rate: 12000 });
  pay(db, ts('-3 days'), 500000, 'cash', { invoice: 'DEP-7' });
  pay(db, ts('-20 days'), 777000, 'transfer');
  const t = today(db);
  for (const period of ['7d', '30d', 'month']) {
    const R = periodRange(db, period, t);
    const dash = dashboardSummary(db, { period }, ADMIN).current.revenue;
    const overview = reportsOverview(db, { from: R.from, to: R.to }, ADMIN).cash_collected;
    const pnl = run(db, { kind: 'pnl', from: R.from, to: R.to });
    assert.equal(pnl.rows[0][0], 'Поступления от пациентов');
    assert.equal(pnl.rows[0][1], dash, period + ': дашборд');
    assert.equal(pnl.rows[0][1], overview, period + ': «Отчёты»');
  }
  db.close();
});

test('pnl: «Поступления от пациентов» = приход «Отчёта кассира» за те же дни; вечерний платёж — в свой местный день', () => {
  const db = base(); payments(db);
  const late = '2026-12-12T19:30:00Z';   // при UTC+5 — 00:30 13.12
  pay(db, late, 70000);
  const local = db.prepare("SELECT date(?, 'localtime') d").get(late).d;
  const revenue = (from, to) => rowOf(run(db, { kind: 'pnl', from, to }), 'Поступления от пациентов')[1];
  for (const [from, to] of [['2026-12-01', '2026-12-12'], ['2026-12-02', '2026-12-04'], [local, local], ['2026-12-01', '2026-12-31']]) {
    assert.equal(revenue(from, to), cashierReport(db, { from, to }, FIN).kpi.income, from + '…' + to);
  }
  assert.equal(revenue(local, local), 70000, 'в местный день платежа');
  if (local !== '2026-12-12') assert.equal(revenue('2026-12-12', '2026-12-12'), 0, 'не в день по UTC');
  db.close();
});

test('pnl: период раньше даты начала — заметка: выручка с начала периода, расходы — с даты начала', () => {
  const db = base(); ledger(db); payments(db);
  const EARLY = 'Период начинается раньше даты начала учёта ({d}): расходы и прочие доходы — только с неё.';
  const r = run(db, { kind: 'pnl', from: '2026-11-25', to: '2026-12-12' });
  assert.deepEqual(r.notes.find((n) => n.key === EARLY), {
    key: EARLY, vars: { d: '01.12.2026' },
    text: 'Период начинается раньше даты начала учёта (01.12.2026): расходы и прочие доходы — только с неё.',
  });
  assert.equal(rowOf(r, 'Поступления от пациентов')[1], 2175000 + 999, 'платёж 30.11 — в выручке');
  assert.ok(!noteKeys(run(db, { kind: 'pnl', ...PERIOD })).includes(EARLY), 'с даты начала — без заметки');
  assert.ok(!noteKeys(run(db, { kind: 'expenses', from: '2026-11-25', to: '2026-12-12' })).includes(EARLY), 'только результат');
  db.close();
});

test('pnl: заметка «Без курса» — дни без курса не входят в итог в $', () => {
  const db = base({ rates: [['2026-12-05', 12000]] });
  pay(db, '2026-12-02', 120000);
  entry(db, { day: '2026-12-03', account: 'bank', amount: 60000, category_id: 17 });
  entry(db, { day: '2026-12-06', account: 'bank', amount: 24000, category_id: 17 });
  const r = run(db, { kind: 'pnl', from: '2026-12-01', to: '2026-12-06', unit: 'USD' });
  assert.equal(rowOf(r, 'Поступления от пациентов')[1], 0);
  assert.equal(rowOf(r, 'Административные расходы')[1], 2, 'только 24 000 за 06.12');
  assert.deepEqual(r.notes, [{
    key: 'Без курса: {n} сум ({days}) — эти суммы не вошли в итог в долларах',
    vars: { n: '180 000', days: '02.12.2026, 03.12.2026' },
    text: 'Без курса: 180 000 сум (02.12.2026, 03.12.2026) — эти суммы не вошли в итог в долларах',
  }]);
  const uzs = run(db, { kind: 'pnl', from: '2026-12-01', to: '2026-12-06' });
  assert.deepEqual(uzs.notes, [], 'в сумах курс сумам не нужен');
  db.close();
});

test('pnl в сумах: доллары без хранимого курса и без курса дня — заметка', () => {
  const db = base({ rates: [['2026-12-05', 12000]] });
  entry(db, { day: '2026-12-03', account: 'cash', currency: 'USD', amount: 15, category_id: 26 });
  entry(db, { day: '2026-12-06', account: 'cash', currency: 'USD', amount: 5, category_id: 26 });
  const r = run(db, { kind: 'pnl', from: '2026-12-01', to: '2026-12-06' });
  assert.equal(rowOf(r, 'Административные расходы')[1], 60000, '$5 по курсу дня 12 000; $15 — без курса');
  assert.deepEqual(r.notes.map((n) => n.text), ['Без курса: $15 (03.12.2026) — эти доллары не вошли в суммы в сумах']);
  db.close();
});

// ---- Зарплата ----------------------------------------------------------------

const PAYOUT_RATES = 'Выплаты — по курсу дня выплаты, «Начислено» и «Осталось» — по курсу месяца.';
const OVERPAID = 'Переплачено: {n} сум — в «Осталось» не вычтено';
const OVERPAID_USD = 'Переплачено: {n} — в «Осталось» не вычтено';

function payroll(db, { status = 'draft', rate = null, owed = {} } = {}) {
  db.prepare('INSERT INTO payroll_months (month, status, rate) VALUES (?, ?, ?)').run('2026-12', status, rate);
  const line = db.prepare(`INSERT INTO payroll_lines (month, employee_id, currency, fixed_amount, service_fees_uzs, sales_kpi_uzs, bonus, deduction, owed)
                           VALUES ('2026-12', ?, ?, ?, ?, ?, ?, ?, ?)`);
  line.run(5, 'UZS', 1000000, 300000, 50000, 100000, 20000, owed[5] ?? null);
  line.run(6, 'USD', 500, 0, 120000, 10, 0, owed[6] ?? null);
  const payout = (e) => entry(db, { account: 'card', kind: 'payout', category_id: 41, payroll_month: '2026-12', ...e });
  payout({ day: '2026-12-08', amount: 400000, employee_id: 5 });
  payout({ day: '2026-12-09', account: 'cash', currency: 'USD', amount: 10, rate: 12000, employee_id: 5 });
  payout({ day: '2026-12-08', account: 'cash', currency: 'USD', amount: 200, rate: 12000, employee_id: 6 });
  payout({ day: '2026-12-11', amount: 50000, employee_id: 3 });                       // без строки зарплаты
  const gone = payout({ day: '2026-12-11', amount: 70000, employee_id: 3 });
  db.prepare("UPDATE fin_entries SET voided_at = '2026-12-11T10:00:00Z' WHERE id = ?").run(gone);
  payout({ day: '2026-12-11', amount: 90000, employee_id: 3, payroll_month: '2026-11' });   // другой месяц
}

// Одно правило: строка сотрудника в отчёте — те же «Начислено», «Выплачено» и
// «Осталось», что на вкладке «Зарплата» (payroll_month_get), в черновике и в
// подтверждённом месяце, у оклада в сумах и в $, в отчёте в сумах и в $.
test('payroll: строки сотрудников = payroll_month_get того же месяца (черновик и подтверждён, оклад в сумах и в $)', () => {
  const same = (db, label) => {
    const v = payrollMonthGet(db, { month: '2026-12' }, FIN);
    const cell = (x) => (x == null ? 'нет курса' : x);
    const want = v.lines.map((l) => [l.full_name, l.currency === 'USD' ? '$' : 'сум', cell(l.owed), cell(l.paid), cell(l.left)]);
    assert.ok(want.some((r) => r[1] === '$') && want.some((r) => r[1] === 'сум'), label + ': оба вида оклада');
    for (const unit of ['UZS', 'USD']) {
      assert.deepEqual(run(db, { kind: 'payroll', month: '2026-12', unit }).rows, want, label + ', отчёт в ' + unit);
    }
    return want;
  };
  const draft = base(); payroll(draft);
  // $ оклад: выплата в сумах без своего курса — у вкладки «нет курса», у отчёта тоже.
  entry(draft, { day: '2026-12-10', account: 'card', amount: 60000, kind: 'payout', category_id: 41, employee_id: 6, payroll_month: '2026-12' });
  const d = same(draft, 'черновик');
  assert.deepEqual(d.find((r) => r[0] === 'Тестов Менеджер'), ['Тестов Менеджер', '$', 519.6, 'нет курса', 'нет курса']);
  assert.deepEqual(d.find((r) => r[0] === 'Тестов Врач'), ['Тестов Врач', 'сум', 1430000, 520000, 910000]);
  draft.close();
  const done = base(); payroll(done, { status: 'confirmed', rate: 12400, owed: { 5: 1500000, 6: 520 } });
  const c = same(done, 'подтверждён');
  assert.deepEqual(c.map((r) => r[2]), [1500000, 0, 520], 'сохранённое owed');
  done.close();
});

test('payroll (черновик): сотрудник × (валюта, начислено, выплачено, осталось); выплата в другой валюте — по её курсу', () => {
  const db = base(); payroll(db);
  const r = run(db, { kind: 'payroll', month: '2026-12' });
  assert.equal(r.month, '2026-12');
  assert.deepEqual(r.columns, ['Сотрудник', 'Валюта', 'Начислено', 'Выплачено', 'Осталось']);
  assert.deepEqual(r.rows, [
    ['Тестов Врач', 'сум', 1430000, 520000, 910000],
    ['Тестов Кассир', 'сум', 0, 50000, -50000],
    ['Тестов Менеджер', '$', 519.6, 200, 319.6],
  ]);
  // Начислено и Осталось — по курсу месяца 12 500; Выплачено — каждая выплата по
  // своему курсу: 400 000 + $10 × 12 000 + 50 000 + $200 × 12 000. «Осталось» —
  // только долги: −50 000 кассира не вычтены, они в заметке «Переплачено».
  assert.deepEqual(r.total, ['Итого, сум', '', 7925000, 2970000, 4905000]);
  assert.deepEqual(noteKeys(r), ['Месяц не подтверждён — начислено по черновику и ещё может измениться.', PAYOUT_RATES, OVERPAID]);
  const usd = run(db, { kind: 'payroll', month: '2026-12', unit: 'USD' });
  assert.deepEqual(usd.rows, r.rows, 'строки сотрудников — как были');
  // 400 000 / 12 000 (курс 08.12) + $10 + 50 000 / 12 500 (курс 11.12) + $200;
  // «Осталось» — 910 000 / 12 500 + $319,60, без −50 000 / 12 500 кассира
  assert.deepEqual(usd.total, ['Итого, $', '', 634, 247.33, 392.4]);
  assert.deepEqual(usd.notes.find((n) => n.key === OVERPAID_USD)?.vars, { n: '$4' });
  assert.ok(noteKeys(usd).includes(PAYOUT_RATES), 'сумовые выплаты в отчёте в $');
  db.close();
});

test('payroll: «Выплачено» в итоге — по курсам выплат, то же, что «Заработная плата» в движении денег', () => {
  const db = base(); payroll(db);
  db.prepare("DELETE FROM fin_entries WHERE employee_id = 3 OR currency = 'UZS'").run();   // только $ выплаты месяца
  const pr = run(db, { kind: 'payroll', month: '2026-12' });
  const cf = run(db, { kind: 'cashflow', from: '2026-12-01', to: '2026-12-31' });
  assert.equal(pr.total[3], 210 * 12000);
  assert.equal(pr.total[3], rowOf(cf, 'Заработная плата').at(-1));
  db.close();
});

// SALARY_DISPENSE_V1 — выплата зарплаты из Банка (путь «+ Выплата»): в «Движении
// денег» — в колонке «Банк: расход», в «Расходах» — «Из банка», в «Остатках денег» —
// расход Банка, в отчёте «Зарплата» — в «Выплачено» сотрудника, как из Кассы и с Карты.
test('payroll: выплата из Банка — Банк в движении денег, расходах и остатках; «Выплачено» в отчёте «Зарплата»', () => {
  const db = base();
  payrollPayoutCreate(db, { employee_id: 5, month: '2026-12', type: 'salary', account: 'bank', currency: 'UZS',
    amount: 300000, day: '2026-12-08' }, FIN);
  const cf = run(db, { kind: 'cashflow', ...PERIOD });
  assert.deepEqual(rowOf(cf, 'Заработная плата'), ['Заработная плата', 0, 0, 0, 0, 0, 0, 0, 300000, 0, 300000]);
  const ex = run(db, { kind: 'expenses', ...PERIOD });
  assert.deepEqual(rowOf(ex, 'Заработная плата'), ['Заработная плата', 0, 0, 300000, 300000]);
  assert.deepEqual(rowOf(run(db, { kind: 'balances', ...PERIOD }), 'Банк'), ['Банк', 0, 0, 300000, -300000]);
  const pr = run(db, { kind: 'payroll', month: '2026-12' });
  assert.deepEqual(rowOf(pr, 'Тестов Врач'), ['Тестов Врач', 'сум', 0, 300000, -300000]);
  assert.equal(pr.total[3], 300000);
  db.close();
});

test('payroll: выплаты в валюте отчёта — заметки о курсах нет; месяц без зарплаты — без «Месяц не подтверждён»', () => {
  const db = base(); payroll(db);
  db.prepare("DELETE FROM fin_entries WHERE currency = 'USD'").run();
  assert.ok(!noteKeys(run(db, { kind: 'payroll', month: '2026-12' })).includes(PAYOUT_RATES), 'все выплаты в сумах');
  const empty = run(db, { kind: 'payroll', month: '2026-10' });
  assert.deepEqual([empty.rows, empty.notes], [[], []], 'ни строки месяца, ни строк — черновика нет');
  db.prepare("INSERT INTO payroll_months (month, status) VALUES ('2026-10', 'draft')").run();
  assert.deepEqual(noteKeys(run(db, { kind: 'payroll', month: '2026-10' })), ['Месяц не подтверждён — начислено по черновику и ещё может измениться.'],
    'месяц начат — черновик');
  db.close();
});

test('payroll (подтверждён): начислено — сохранённое owed, курс — курс месяца', () => {
  const db = base(); payroll(db, { status: 'confirmed', rate: 12400, owed: { 5: 1500000, 6: 520 } });
  const r = run(db, { kind: 'payroll', month: '2026-12' });
  assert.deepEqual(r.rows.map((x) => x[2]), [1500000, 0, 520]);
  // «Осталось» — только долги: −50 000 кассира — в заметке «Переплачено»
  assert.deepEqual(r.total, ['Итого, сум', '', 1500000 + 520 * 12400, 520000 + 50000 + 200 * 12000, 980000 + 320 * 12400]);
  assert.deepEqual(noteKeys(r), [PAYOUT_RATES, OVERPAID], 'черновика нет; $ выплаты — по своему курсу');
  db.close();
});

test('payroll: $ оклад с сумовыми частями без курса — «нет курса», в итог не входит', () => {
  const db = base({ rates: [] }); payroll(db);
  db.prepare("DELETE FROM fin_entries WHERE currency = 'USD'").run();
  const r = run(db, { kind: 'payroll', month: '2026-12' });
  assert.deepEqual(rowOf(r, 'Тестов Менеджер'), ['Тестов Менеджер', '$', 'нет курса', 0, 'нет курса']);
  assert.deepEqual(r.total, ['Итого, сум', '', 1430000, 450000, 1030000], '«Осталось» — долг врачу; −50 000 кассира — «Переплачено»');
  assert.ok(noteKeys(r).includes('Нет курса доллара за месяц — начислено в $ не посчитано: {names}'));
  assert.equal(r.notes.find((n) => n.vars && n.vars.names).vars.names, 'Тестов Менеджер');
  const usd = run(db, { kind: 'payroll', month: '2026-12', unit: 'USD' });
  assert.ok(usd.notes.some((n) => n.key.startsWith('Без курса:')), 'сумы без курса — не в итоге в $');
  db.close();
});

// «Осталось» в итоге — как «Итого» вкладки «Зарплата»: сумма долгов. Переплата
// одному не гасит долг другому — её сумма заметкой «Переплачено». Медсестре
// должны 2 100 000, менеджеру ($ оклад) переплатили $200: со знаком итог был бы
// −480 000 сум — «клиника никому не должна», а она должна медсестре.
test('payroll: «Осталось» в итоге — только долги; переплата — заметкой «Переплачено» (в сумах и в $)', () => {
  const db = base({ rates: [['2026-12-01', 12900]] });
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, salary_currency) VALUES (7, 'n', 'x', 'Тестов Медсестра', 'nurse', 'UZS')").run();
  db.prepare("INSERT INTO payroll_months (month, status, rate) VALUES ('2026-12', 'confirmed', 12900)").run();
  const line = db.prepare(`INSERT INTO payroll_lines (month, employee_id, currency, fixed_amount, service_fees_uzs, sales_kpi_uzs, bonus, deduction, owed)
                           VALUES ('2026-12', ?, ?, ?, 0, 0, ?, 0, ?)`);
  line.run(7, 'UZS', 3000000, 100000, 3100000);   // медсестра: оклад + премия
  line.run(6, 'USD', 500, 0, 500);                // менеджер: оклад $500
  const payout = (e) => entry(db, { account: 'cash', kind: 'payout', category_id: 41, payroll_month: '2026-12', ...e });
  payout({ day: '2026-12-08', amount: 1000000, employee_id: 7 });
  payout({ day: '2026-12-08', currency: 'USD', amount: 200, rate: 12900, employee_id: 6 });
  const extra = payout({ day: '2026-12-09', currency: 'USD', amount: 500, rate: 12900, employee_id: 6 });

  const r = run(db, { kind: 'payroll', month: '2026-12' });
  assert.deepEqual(r.rows, [
    ['Тестов Медсестра', 'сум', 3100000, 1000000, 2100000],
    ['Тестов Менеджер', '$', 500, 700, -200],
  ], 'строки — как на вкладке: переплата — минусом в своей строке');
  assert.deepEqual(r.total, ['Итого, сум', '', 3100000 + 500 * 12900, 1000000 + 700 * 12900, 2100000], 'пять ячеек; «Осталось» — долг медсестре');
  const tab = payrollMonthGet(db, { month: '2026-12' }, FIN).totals;
  assert.equal(r.total[4], tab.UZS.left + tab.USD.left * 12900, '«Осталось» — «Итого» вкладки');
  const over = r.notes.find((n) => n.key === OVERPAID);
  assert.deepEqual(over && over.vars, { n: '2 580 000' }, '$200 по курсу месяца');
  assert.equal(over.text, 'Переплачено: 2 580 000 сум — в «Осталось» не вычтено');
  assert.equal(tab.USD.overpaid * 12900, 2580000, '«Переплачено» — то же, что у вкладки');

  const usd = run(db, { kind: 'payroll', month: '2026-12', unit: 'USD' });
  // 3 100 000 / 12 900 + $500; 1 000 000 / 12 900 (курс 08.12) + $700; 2 100 000 / 12 900
  assert.deepEqual(usd.total, ['Итого, $', '', 740.31, 777.52, 162.79]);
  assert.deepEqual(usd.notes.find((n) => n.key === OVERPAID_USD)?.vars, { n: '$200' });
  assert.ok(!noteKeys(usd).includes(OVERPAID), 'в отчёте в $ — заметка в $');

  // Переплаты нет — нет и заметки; «Осталось» — оба долга.
  db.prepare("UPDATE fin_entries SET voided_at = '2026-12-10T10:00:00Z' WHERE id = ?").run(extra);
  const fair = run(db, { kind: 'payroll', month: '2026-12' });
  assert.equal(fair.total[4], 2100000 + 300 * 12900);
  assert.ok(!fair.notes.some((n) => n.key.startsWith('Переплачено')));
  db.close();
});

// ---- Сверка смен -------------------------------------------------------------

function shifts(db) {
  const ins = db.prepare(`INSERT INTO cash_shifts (id, cashier_id, opening_float, opened_at, closed_at, status, expected_amount, expected_usd, counted_amount, over_short)
                          VALUES (?, 3, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run(1, 0, '2026-12-02T04:00:00Z', '2026-12-02T14:00:00Z', 'closed', 500000, 0, 499000, -1000);
  ins.run(2, 0, '2026-12-03T04:00:00Z', '2026-12-03T19:00:00Z', 'closed', 200000, 10, 200000, 0);
  ins.run(3, 0, '2026-12-04T04:00:00Z', null, 'open', null, null, null, null);
  ins.run(4, 0, '2026-12-05T04:00:00Z', '2026-12-05T19:00:00Z', 'closed', 0, 0, 0, 0);
  ins.run(5, 0, '2026-11-30T04:00:00Z', '2026-11-30T19:00:00Z', 'closed', 1000, 0, 1000, 0);   // до даты начала
  pay(db, '2026-12-02', 500000, 'cash', { shift: 1 });
  pay(db, '2026-12-02', 300000, 'card', { shift: 1 });
  pay(db, '2026-12-03', 200000, 'cash', { shift: 2 });
  pay(db, '2026-12-03', 120000, 'usd', { usd: 10, rate: 12000, shift: 2 });
  pay(db, '2026-12-04', 100000, 'cash', { shift: 3 });
  pay(db, '2026-12-04', 50000, 'acquiring', { shift: 3 });
  pay(db, '2026-11-30', 1000, 'cash', { shift: 5 });
}
const confirm = (db) => db.prepare(`UPDATE cash_shifts SET recon_status = 'confirmed', counted_usd = 0, over_short_usd = 0,
  card_amount = 300000, acquiring_amount = 0, transfer_amount = 0, reconciled_by = 2, reconciled_at = '2026-12-02T15:00:00Z'
  WHERE id = 1`).run();

test('shifts: смена × (кассир, день, ожидалось / посчитано сум и $, разница, безнал, статус, кто сверил)', () => {
  const db = base(); shifts(db); confirm(db);
  db.prepare("UPDATE cash_shifts SET recon_status = 'confirmed' WHERE id = 4").run();
  const r = run(db, { kind: 'shifts', ...PERIOD });
  assert.deepEqual(r.columns, ['Смена №', 'Кассир', 'День смены', 'Ожидалось, сум', 'Посчитано, сум', 'Ожидалось, $',
    'Посчитано, $', 'Разница, сум', 'Безнал, сум', 'Статус', 'Кто сверил']);
  assert.deepEqual(r.rows, [
    ['№ 1', 'Тестов Кассир', '02.12.2026', 500000, 499000, 0, 0, -1000, 300000, 'Сверена', 'Финансист Тестов'],
    ['№ 2', 'Тестов Кассир', '03.12.2026', 200000, '', 10, '', '', 0, 'Ожидает сверки', ''],
    ['№ 3', 'Тестов Кассир', '04.12.2026', 100000, '', 0, '', '', 50000, 'Открыта', ''],
    ['№ 4', 'Тестов Кассир', '05.12.2026', 0, 0, 0, 0, 0, 0, 'Пустая', ''],
  ], 'смена до даты начала не показана');
  assert.deepEqual(r.total, ['Итого', '', '', 800000, 499000, 10, 0, -1000, 350000, '', '']);
  // 'shift': ноль сверенной смены — «0»; «—» — только у пустой ячейки ещё не сверенной
  assert.deepEqual(r.row_kinds, ['shift', 'shift', 'shift', 'shift']);
  const usd = run(db, { kind: 'shifts', ...PERIOD, unit: 'USD' });
  assert.deepEqual(usd.columns.slice(7, 9), ['Разница, $', 'Безнал, $']);
  assert.deepEqual(usd.rows[0].slice(7, 9), [-0.08, 25]);
  db.close();
});

test('shifts: разница в $ — по хранимому курсу проводки излишка $ этой смены, без неё — по курсу дня', () => {
  const db = base(); shifts(db); confirm(db);
  db.prepare('UPDATE cash_shifts SET over_short_usd = 2 WHERE id = 1').run();
  const post = (e) => entry(db, { day: '2026-12-02', account: 'cash', kind: 'shift', shift_id: 1, ...e });
  post({ currency: 'USD', direction: 'in', amount: 2, rate: 13000, category_id: 38 });
  const old = post({ currency: 'USD', direction: 'in', amount: 2, rate: 11000, category_id: 38 });
  db.prepare("UPDATE fin_entries SET voided_at = '2026-12-02T16:00:00Z' WHERE id = ?").run(old);
  // −1 000 сум + $2 по 13 000 (курс дня 02.12 — 12 000)
  assert.equal(run(db, { kind: 'shifts', ...PERIOD }).rows[0][7], 25000);
  // в $: −1 000 / 13 000 + 2; безнал 300 000 / 13 000
  assert.deepEqual(run(db, { kind: 'shifts', ...PERIOD, unit: 'USD' }).rows[0].slice(7, 9), [1.92, 23.08]);
  db.prepare('DELETE FROM fin_entries WHERE shift_id = 1').run();
  assert.equal(run(db, { kind: 'shifts', ...PERIOD }).rows[0][7], 23000, 'проводки нет — курс дня 12 000');
  db.close();
});

test('shifts без курса: «Разница» и «Безнал» — «нет курса», не 0 и не часть; заметка называет смену', () => {
  const db = base({ rates: [] }); shifts(db); confirm(db);
  const NO_RATE = 'Смены без курса доллара ({n}): {list} — у них «Разница» и «Безнал» не посчитаны.';
  const uzs = run(db, { kind: 'shifts', ...PERIOD });
  assert.deepEqual(uzs.rows[0].slice(7, 9), [-1000, 300000], 'в сумах сумам курс не нужен');
  assert.ok(!noteKeys(uzs).includes(NO_RATE));
  const usd = run(db, { kind: 'shifts', ...PERIOD, unit: 'USD' });
  assert.deepEqual(usd.rows.map((x) => x.slice(7, 9)), [
    ['нет курса', 'нет курса'],   // −1 000 и 300 000 сум
    ['', 0],                      // не сверена, безнала нет
    ['', 'нет курса'],            // открыта, эквайринг 50 000
    ['', 0],                      // пустая, ещё не сверена
  ]);
  assert.deepEqual(usd.total.slice(7, 9), [0, 0], 'в итог — только то, что посчитано');
  const n = usd.notes.find((x) => x.key === NO_RATE);
  assert.deepEqual(n && n.vars, { n: 2, list: '№ 1 · Тестов Кассир · 02.12.2026; № 3 · Тестов Кассир · 04.12.2026' });
  assert.ok(!usd.notes.some((x) => x.key.startsWith('Без курса:')), 'одна заметка, не две');
  // излишек $ в сумовом отчёте без курса — тоже «нет курса», не разница без него
  db.prepare('UPDATE cash_shifts SET over_short_usd = 1 WHERE id = 1').run();
  const uzs2 = run(db, { kind: 'shifts', ...PERIOD });
  assert.deepEqual(uzs2.rows[0].slice(7, 9), ['нет курса', 300000]);
  assert.deepEqual(uzs2.notes.find((x) => x.key === NO_RATE).vars, { n: 1, list: '№ 1 · Тестов Кассир · 02.12.2026' });
  db.close();
});

test('pnl и другие отчёты по операциям называют несверенные смены периода', () => {
  const db = base(); shifts(db); confirm(db);
  for (const kind of ['pnl', 'cashflow', 'balances', 'expenses']) {
    const r = run(db, { kind, ...PERIOD });
    const n = r.notes.find((x) => x.key.startsWith('Не сверены смены'));
    assert.ok(n, kind);
    assert.deepEqual(n.vars, { n: 2, list: '№ 2 · Тестов Кассир · 03.12.2026; № 3 · Тестов Кассир · 04.12.2026' }, kind);
  }
  const one = run(db, { kind: 'pnl', from: '2026-12-02', to: '2026-12-02' });
  assert.ok(!one.notes.some((x) => x.key.startsWith('Не сверены смены')), 'сверенная смена не названа');
  db.close();
});

test('«Остатки денег» называют несверенные смены с даты начала по конец периода; результат — только периода', () => {
  const db = base(); shifts(db); confirm(db);
  const pending = (r) => r.notes.find((x) => x.key.startsWith('Не сверены смены'));
  // смены 03.12 и 04.12 — до периода, но их касса не в остатке на конец
  const bal = run(db, { kind: 'balances', from: '2026-12-05', to: '2026-12-12' });
  assert.deepEqual(pending(bal) && pending(bal).vars, { n: 2, list: '№ 2 · Тестов Кассир · 03.12.2026; № 3 · Тестов Кассир · 04.12.2026' });
  assert.equal(pending(run(db, { kind: 'pnl', from: '2026-12-05', to: '2026-12-12' })), undefined, 'результат периода — без них');
  assert.equal(pending(run(db, { kind: 'balances', from: '2026-12-01', to: '2026-12-02' })), undefined, 'после конца периода — не в счёт');
  db.close();
});

// Статус смены в отчёте — тот же, что во вкладке «Сверка смен» (правило
// settleEmptyShifts, но без записи: отчёт только читает). Сменами — настоящие RPC.
const KASSA = { id: 3, role: 'cashier', extra_roles: [] };
const PENDING_NOTE = 'Не сверены смены ({n}): {list} — их касса ещё не в отчёте.';
function todayStart() {
  const db = base();
  const t = today(db);
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(t);
  return { db, t };
}

test('shifts: «Закрыть и сверить» открытой смены без денег (посчитано 3 000) — «Сверена», как во вкладке, а не «Пустая»', () => {
  const { db, t } = todayStart();
  const s = ensureOpenShift(db, KASSA);   // кассир открыл экран и ничего не принял
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 3000, counted_usd: 0 }, FIN);
  const row = run(db, { kind: 'shifts', from: t, to: t }).rows.find((x) => x[0] === '№ ' + s.id);
  assert.deepEqual([row[4], row[7], row[9], row[10]], [3000, 3000, 'Сверена', 'Финансист Тестов'], 'излишек 3 000, сверил финансист');
  assert.equal(finShiftsList(db, { from: t }, FIN).shifts.find((x) => x.id === s.id).status, 'confirmed', 'вкладка — то же');
  assert.ok(!noteKeys(run(db, { kind: 'cashflow', from: t, to: t })).includes(PENDING_NOTE), 'сверена — не в заметке');
  assert.equal(finBalances(db, {}, FIN).unreconciled.count, 0);
  db.close();
});

test('shifts: закрытая смена без денег, посчитано ≠ старт — «Ожидает сверки» и названа в «Не сверены смены»; посчитано = старт — «Пустая»', () => {
  const { db, t } = todayStart();
  const a = ensureOpenShift(db, KASSA);
  closeCashShift(db, { shift_id: a.id, counted_amount: 5000 }, KASSA);   // в ящике лишние 5 000 — сама не сверится
  const b = ensureOpenShift(db, KASSA);
  closeCashShift(db, { shift_id: b.id, counted_amount: 0 }, KASSA);      // посчитано = старт — сверится сама
  // Отчёт — до того, как вкладка «Сверка смен» что-либо сверила (он не пишет).
  const status = (r) => Object.fromEntries(r.rows.map((x) => [x[0], x[9]]));
  const want = { ['№ ' + a.id]: 'Ожидает сверки', ['№ ' + b.id]: 'Пустая' };
  assert.deepEqual(status(run(db, { kind: 'shifts', from: t, to: t })), want);
  const vars = { n: 1, list: `№ ${a.id} · Тестов Кассир · ${ruDay(t)}` };
  for (const kind of ['cashflow', 'balances', 'expenses', 'pnl']) {
    assert.deepEqual(run(db, { kind, from: t, to: t }).notes.find((x) => x.key === PENDING_NOTE)?.vars, vars, kind);
  }
  // Вкладка и «Остатки денег» — то же; после её сверки отчёт не меняется.
  const tab = Object.fromEntries(finShiftsList(db, { from: t }, FIN).shifts.map((x) => [x.id, x.status]));
  assert.deepEqual(tab, { [a.id]: 'pending', [b.id]: 'empty' });
  assert.equal(finBalances(db, {}, FIN).unreconciled.count, vars.n, '«Остатки денег» — столько же');
  assert.deepEqual(status(run(db, { kind: 'shifts', from: t, to: t })), want);
  db.close();
});

// Год работы: 1 000 смен и 20 000 оплат. Смены и заметка о несверенных сменах
// читают оплаты одним проходом, а не по разу на смену (так было: 0,4–0,8 с на
// отчёт, ~3 с на пять). Граница щедрая — 1,5 с на все пять: на деле — десятки мс.
test('скорость: 1 000 смен и 20 000 оплат — пять отчётов за год быстрее 1,5 с', () => {
  const db = base({ rates: [['2026-01-01', 12000]], start: '2026-01-01' });
  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES ('INV-PERF', 10, 1, 'paid')").run().lastInsertRowid;
  const S = db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, opened_at, closed_at, status, expected_amount, expected_usd, counted_amount, over_short, recon_status)
                        VALUES (3, 0, ?, ?, 'closed', 1000, 0, 1000, 0, ?)`);
  const P = db.prepare('INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at, shift_id) VALUES (?, ?, ?, 3, ?, ?)');
  const methods = ['cash', 'cash', 'card', 'acquiring', 'transfer'];
  db.transaction(() => {
    for (let i = 0; i < 1000; i++) {
      const day = new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 3) * 864e5).toISOString().slice(0, 10);
      const sid = S.run(day + 'T04:00:00Z', day + 'T15:00:00Z', i % 10 ? 'confirmed' : null).lastInsertRowid;
      for (let k = 0; k < 20; k++) P.run(inv, 10000 + k, methods[k % methods.length], day + 'T07:00:00Z', sid);
    }
  })();
  const took = [];
  const t0 = performance.now();
  for (const kind of ['cashflow', 'balances', 'expenses', 'pnl', 'shifts']) {
    const t = performance.now();
    const r = run(db, { kind, from: '2026-01-01', to: '2026-12-24' });
    took.push(kind + ' ' + Math.round(performance.now() - t) + ' мс');
    if (kind === 'shifts') assert.equal(r.rows.length, 1000);
  }
  assert.ok(performance.now() - t0 < 1500, took.join(', '));
  db.close();
});

test('без даты начала: операций нет — отчёты пустые и говорят об этом; выручка пациентов есть', () => {
  const db = base({ start: null }); payments(db);
  for (const kind of ['cashflow', 'balances', 'expenses', 'pnl', 'shifts']) {
    const r = run(db, { kind, ...PERIOD });
    assert.ok(noteKeys(r).includes('Дата начала учёта не задана — операций «Финансов» в отчёте нет.'), kind);
  }
  assert.equal(rowOf(run(db, { kind: 'pnl', ...PERIOD }), 'Поступления от пациентов')[1], 2175000);
  assert.deepEqual(run(db, { kind: 'shifts', ...PERIOD }).rows, []);
  assert.deepEqual(noteKeys(run(db, { kind: 'payroll', month: '2026-12' })).filter((k) => k.startsWith('Дата начала')), []);
  db.close();
});

test('каждая заметка: ключ-шаблон, его поля и готовый русский текст', () => {
  const db = base({ rates: [['2026-12-05', 12000]] }); shifts(db);
  entry(db, { day: '2026-12-03', account: 'cash', currency: 'USD', amount: 15, category_id: 26 });
  const r = run(db, { kind: 'pnl', ...PERIOD });
  assert.ok(r.notes.length >= 2);
  for (const n of r.notes) {
    const filled = n.key.replace(/\{(\w+)\}/g, (_, k) => String(n.vars[k]));
    assert.equal(n.text, filled, n.key);
  }
  db.close();
});

// ---- через настоящий маршрут /api/rpc, как браузер ---------------------------

test('маршрут /api/rpc/fin_report: финансисту — 200 на каждый вид, кассиру — 403', async (t) => {
  const { hashPassword } = await import('../auth.js');
  const { createApp } = await import('../../app.js');
  const db = base(); ledger(db); payments(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)').run('fin2', hashPassword('password1'), 'Финансист Два', 'finance');
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)').run('kass2', hashPassword('password1'), 'Кассир Два', 'cashier');
  const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); db.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const login = async (username) => {
    const res = await fetch(url + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200, username);
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  };
  const call = async (cookie, args) => {
    const res = await fetch(url + '/api/rpc/fin_report', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(args) });
    return { status: res.status, json: await res.json() };
  };
  const fin = await login('fin2');
  for (const kind of ['cashflow', 'balances', 'expenses', 'pnl', 'payroll', 'shifts']) {
    for (const unit of ['UZS', 'USD']) {
      const r = await call(fin, { kind, unit, ...PERIOD, month: '2026-12' });
      assert.equal(r.status, 200, kind + ' ' + unit + ': ' + JSON.stringify(r.json));
      assert.ok(Array.isArray(r.json.data.columns) && Array.isArray(r.json.data.rows), kind);
    }
  }
  const pnl = await call(fin, { kind: 'pnl', ...PERIOD });
  assert.deepEqual(pnl.json.data.total, ['Чистая прибыль', 1257000]);
  const kass = await login('kass2');
  const refused = await call(kass, { kind: 'pnl', ...PERIOD });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error.message, 'Раздел «Финансы» вам не выдан.');
});
