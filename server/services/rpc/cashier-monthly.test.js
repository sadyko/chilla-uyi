// CASHIER_MONTHLY_V1 — касса по дням. Главное свойство: дни складываются ровно
// в «Отчёт кассира» за тот же период — это одни и те же запросы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierMonthly } from './cashier-monthly.js';
import { cashierReport } from './cashier-report.js';
import { today } from '../domain/day.js';
import { isSummableHeader } from '../../../public/js/admin/views/report-totals.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','К','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  return db;
}
// Платёж в полдень по UTC: при UTC+5 это тот же местный день.
function pay(db, day, amount, method = 'cash', usd = null) {
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES (?, 10, ?, 'paid')`)
    .run('INV-' + Math.random(), amount).lastInsertRowid;
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at, usd_amount, fx_rate)
              VALUES (?, ?, ?, 1, ?, ?, ?)`).run(inv, amount, method, day + 'T07:00:00Z', usd, usd ? 12000 : null);
}

test('строка на каждый день, курс переносится на выходные', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Касса за месяц» gained the columns «Сдано» (сум, $) and «Получено на размен».
  // CASH_DEPOSIT_V1 (cashier-2) changed this: two more columns at the end, «Депозиты без пациента» (сум, $).
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-27', 11990, 'ofb'), ('2026-11-30', 12010, 'manual')").run();
  pay(db, '2026-11-28', 1200000, 'usd', 100);
  const r = cashierMonthly(db, { from: '2026-11-28', to: '2026-11-30' }, null);
  assert.deepEqual(r.columns, ['Дата', 'Курс', 'Источник курса', 'Приход, сум', 'Приход: из них $',
    'Расход, сум', 'Расход: из них $', 'Сдано (инкассация, казначейство), сум', 'Сдано: из них $',
    'Получено на размен, сум', 'Итог, сум', 'Итог в $',
    'Депозиты без пациента, сум', 'Депозиты без пациента, $']);
  assert.equal(r.rows.length, 3);
  assert.deepEqual(r.rows[0], ['28.11.2026', 11990, 'OFB', 1200000, 100, 0, 0, 0, 0, 0, 1200000, 100.08, 0, 0]);
  assert.equal(r.rows[1][1], 11990);
  assert.deepEqual(r.rows[2].slice(0, 3), ['30.11.2026', 12010, 'вручную']);
  db.close();
});

test('без курса — пусто в «Курс» и «Итог в $»', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Касса за месяц» gained the columns «Сдано» (сум, $) and «Получено на размен».
  // CASH_DEPOSIT_V1 (cashier-2) changed this: two more columns at the end, «Депозиты без пациента» (сум, $).
  const db = seed();
  pay(db, '2026-11-28', 50000);
  const r = cashierMonthly(db, { from: '2026-11-28', to: '2026-11-28' }, null);
  assert.deepEqual(r.rows[0], ['28.11.2026', '', '—', 50000, 0, 0, 0, 0, 0, 0, 50000, '', 0, 0]);
  db.close();
});

test('дни складываются в «Отчёт кассира» за период', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: the $ «Инкассация» is «Сдано», not «Расход», and has its own columns.
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-01', 12000, 'ofb')").run();
  pay(db, '2026-11-03', 300000); pay(db, '2026-11-03', 1200000, 'usd', 100); pay(db, '2026-11-15', 70000, 'card');
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_at) VALUES (?, 'out', 20000, 'Закупка', '2026-11-15T07:00:00Z')").run(sh);
  // Расход в долларах: в сумах он считается по курсу дня, в $ — как есть.
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency, created_at) VALUES (?, 'out', 30, 'Инкассация', 'USD', '2026-11-20T07:00:00Z')").run(sh);
  const m = cashierMonthly(db, { from: '2026-11-01', to: '2026-11-30' }, null);
  const k = cashierReport(db, { from: '2026-11-01', to: '2026-11-30' }, null).kpi;
  const col = (i) => m.rows.reduce((s, r) => s + (typeof r[i] === 'number' ? r[i] : 0), 0);
  assert.equal(col(3), k.income);
  assert.equal(col(4), k.income_usd);
  assert.equal(col(5), k.expense);
  assert.equal(col(6), k.expense_usd);
  assert.equal(col(7), k.handed_over);
  assert.equal(col(8), k.handed_over_usd);
  assert.equal(col(9), k.change_received);
  assert.equal(col(10), k.net);
  assert.equal(k.expense, 20000);
  assert.equal(k.handed_over, 360000);
  db.close();
});

test('«Итого» — отдельным полем: курс пуст, «Итог в $» — сумма дней по их курсам', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Касса за месяц» gained the columns «Сдано» (сум, $) and «Получено на размен».
  // CASH_DEPOSIT_V1 (cashier-2) changed this: two more columns at the end, «Депозиты без пациента» (сум, $).
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-01', 12000, 'ofb'), ('2026-11-02', 10000, 'ofb')").run();
  pay(db, '2026-11-01', 1200000); pay(db, '2026-11-02', 1000000);
  const m = cashierMonthly(db, { from: '2026-11-01', to: '2026-11-02' }, null);
  assert.equal(m.rows.length, 2, 'в rows итога нет: он не должен удваивать сумму колонок');
  assert.deepEqual(m.total, ['Итого', '', '', 2200000, 0, 0, 0, 0, 0, 0, 2200000, 200, 0, 0]);
  db.close();
});

test('month: "ГГГГ-ММ" даёт весь месяц, как from/to', () => {
  const db = seed();
  const a = cashierMonthly(db, { month: '2026-11' }, null);
  const b = cashierMonthly(db, { from: '2026-11-01', to: '2026-11-30' }, null);
  assert.equal(a.rows.length, 30);
  assert.deepEqual(a, b);
  db.close();
});

test('период ограничен: не больше 366 дней, конец не позже сегодня', () => {
  const db = seed();
  assert.throws(() => cashierMonthly(db, { from: '2020-01-01', to: '2026-01-01' }, null), /366/);
  assert.throws(() => cashierMonthly(db, { from: 'вчера', to: '2026-01-01' }, null), /ГГГГ/);
  db.close();
});

test('несуществующая дата, from > to и плохой месяц отклоняются понятно', () => {
  const db = seed();
  assert.throws(() => cashierMonthly(db, { from: '2026-11-31', to: '2026-11-31' }, null), /нет такой даты|нет в календаре/i);
  assert.throws(() => cashierMonthly(db, { from: '2026-02-31', to: '2026-03-04' }, null), /календаре/);
  assert.throws(() => cashierMonthly(db, { from: '2026-11-01', to: '2026-02-30' }, null), /календаре/);
  assert.throws(() => cashierMonthly(db, { from: '2026-11-10', to: '2026-11-09' }, null), /позже/);
  assert.throws(() => cashierMonthly(db, { month: '2026-13' }, null), /Месяц/);
  assert.throws(() => cashierMonthly(db, { month: 'ноябрь' }, null), /Месяц/);
  db.close();
});

test('без аргументов — текущий месяц, по сегодня', () => {
  const db = seed();
  const t = today(db);
  const r = cashierMonthly(db, {}, null);
  assert.equal(r.rows.length, Number(t.slice(8, 10)));
  assert.equal(r.rows[0][0], '01.' + t.slice(5, 7) + '.' + t.slice(0, 4));
  assert.equal(r.rows[r.rows.length - 1][0], t.slice(8, 10) + '.' + t.slice(5, 7) + '.' + t.slice(0, 4));
  db.close();
});

test('конец периода режется по сегодня: будущие дни не показываются', () => {
  const db = seed();
  const t = today(db);
  const r = cashierMonthly(db, { from: t, to: '2099-12-31' }, null);
  assert.equal(r.rows.length, 1);
  assert.equal(cashierMonthly(db, { from: '2099-01-01', to: '2099-01-31' }, null).rows.length, 0);
  db.close();
});

// Время берём локальное и переводим в UTC: тест верен в любом часовом поясе.
const localIso = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm).toISOString().slice(0, 19) + 'Z';
function payAt(db, iso, amount) {
  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES (?, 10, ?, 'paid')")
    .run('INV-' + Math.random(), amount).lastInsertRowid;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?, ?, 'cash', 1, ?)").run(inv, amount, iso);
}

test('платежи в 23:50 последнего дня и в 00:10 первого — каждый в своём дне', () => {
  const db = seed();
  payAt(db, localIso(2026, 10, 31, 23, 50), 111);
  payAt(db, localIso(2026, 11, 1, 0, 10), 222);
  payAt(db, localIso(2026, 11, 30, 23, 50), 333);
  payAt(db, localIso(2026, 12, 1, 0, 10), 444);
  const nov = cashierMonthly(db, { month: '2026-11' }, null);
  assert.equal(nov.rows[0][3], 222);
  assert.equal(nov.rows[29][3], 333);
  assert.equal(nov.total[3], 555);
  db.close();
});

test('расход в $ в выходной: курс пятницы переносится, сумы по нему', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense, so the sample $ expense is «Закупка»; new columns.
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-27', 12345.5, 'ofb')").run();   // пятница
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency, created_at) VALUES (?, 'out', 10, 'Закупка', 'USD', ?)")
    .run(sh, localIso(2026, 11, 29, 12, 0));
  const r = cashierMonthly(db, { from: '2026-11-29', to: '2026-11-29' }, null);
  assert.deepEqual(r.rows[0], ['29.11.2026', 12345.5, 'OFB', 0, 0, 123455, 10, 0, 0, 0, -123455, -10, 0, 0]);
  assert.equal(r.expense_usd_unrated, 0);
  db.close();
});

test('день без курса с расходом в $: «нет курса», долларов не потеряно', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense, so the sample $ expense is «Закупка»; new columns.
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency, created_at) VALUES (?, 'out', 50, 'Закупка', 'USD', ?)")
    .run(sh, localIso(2026, 11, 3, 12, 0));
  const r = cashierMonthly(db, { from: '2026-11-02', to: '2026-11-03' }, null);
  assert.deepEqual(r.rows[0], ['02.11.2026', '', '—', 0, 0, 0, 0, 0, 0, 0, 0, '', 0, 0]);
  assert.deepEqual(r.rows[1], ['03.11.2026', '', 'нет курса', 0, 0, 0, 50, 0, 0, 0, 0, '', 0, 0]);
  assert.equal(r.expense_usd_unrated, 50);
  assert.deepEqual(r.total, ['Итого', '', 'нет курса: $50', 0, 0, 0, 50, 0, 0, 0, 0, 0, 0, 0]);
  db.close();
});

test('фильтр по филиалу в «Кассе за месяц»: доллары тоже', () => {
  const db = seed();
  db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (1,'Главный'),(2,'Филиал')").run();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  const t = today(db);
  for (const [branch, usd] of [[1, 100], [2, 50]]) {
    const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, branch_id, total_amount, status) VALUES (?, 10, ?, ?, 'paid')")
      .run('INV-' + branch, branch, usd * 12000).lastInsertRowid;
    db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, usd_amount, fx_rate) VALUES (?, ?, 'usd', 1, ?, 12000)")
      .run(inv, usd * 12000, usd);
  }
  const last = (a) => cashierMonthly(db, { from: t, to: t, ...a }, null).rows[0];
  assert.deepEqual([last({ branch_ids: [1] })[3], last({ branch_ids: [1] })[4]], [1200000, 100]);
  assert.deepEqual([last({})[3], last({})[4]], [1800000, 150]);
  db.close();
});

test('итоги: курс и источник не суммируются, деньги и доллары — да', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Касса за месяц» gained the columns «Сдано» (сум, $) and «Получено на размен».
  // CASH_DEPOSIT_V1 (cashier-2) changed this: two more columns at the end, «Депозиты без пациента» (сум, $).
  const db = seed();
  const { columns } = cashierMonthly(db, { from: '2026-11-01', to: '2026-11-01' }, null);
  const want = { 'Курс': false, 'Источник курса': false, 'Приход, сум': true, 'Приход: из них $': true,
    'Расход, сум': true, 'Расход: из них $': true, 'Сдано (инкассация, казначейство), сум': true,
    'Сдано: из них $': true, 'Получено на размен, сум': true, 'Итог, сум': true, 'Итог в $': true,
    'Депозиты без пациента, сум': true, 'Депозиты без пациента, $': true };
  for (const c of columns.slice(1)) assert.equal(isSummableHeader(c), want[c], c);
  db.close();
});

// FIN_SHIFT_V1 — спека §9 в «Кассе за месяц»: сдано и получено на размен — свои
// колонки; итог дня = приход − расход − сдано + получено.
test('§9: сдано и получено на размен — свои колонки, итог дня сходится', () => {
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-01', 12000, 'ofb')").run();
  pay(db, '2026-11-03', 500000);
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  const mv = (kind, amount, code, currency = 'UZS') => {
    const c = db.prepare('SELECT id, name FROM fin_categories WHERE system_code = ? OR name = ?').get(code, code);
    db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, currency, category_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, '2026-11-03T07:00:00Z')`).run(sh, kind, amount, c.name, currency, c.id);
  };
  mv('out', 40000, 'Транспорт');
  mv('out', 200000, 'till_collection');
  mv('out', 5, 'till_treasury', 'USD');
  mv('in', 30000, 'till_change');
  const r = cashierMonthly(db, { from: '2026-11-03', to: '2026-11-03' }, null);
  assert.deepEqual(r.rows[0], ['03.11.2026', 12000, 'OFB', 500000, 0, 40000, 0, 260000, 5, 30000, 230000, 19.17, 0, 0]);
  db.close();
});

// CASH_DEPOSIT_V1 (cashier-2) — депозит без пациента («Внести» → «Депозит пациента»,
// пациент не выбран) лежит в ящике, и «Отчёт кассира» показывает его своей строкой. «Касса
// за месяц» собрана из того же отчёта по дням, но колонки для него не имела: в строке дня
// стоял 0, и деньги из отчёта за месяц пропадали. Теперь — две свои колонки (сумы и
// доллары отдельно: курса у внесения нет), в «Итог» они не входят, как и в отчёте кассира:
// выручкой депозит станет в день прикрепления, оплатой счёта DEP-….
test('депозит без пациента — свои колонки, сум и $; в «Итог» не входит; дни сходятся с «Отчётом кассира»', async () => {
  const { cashDeposit } = await import('./deposits.js');
  const db = seed();
  const t = today(db);
  const C = { id: 1, role: 'cashier', extra_roles: [], full_name: 'К' };
  cashDeposit(db, { amount: 500000, currency: 'UZS', note: '' }, C);
  cashDeposit(db, { amount: 100, currency: 'USD', note: '' }, C);
  const m = cashierMonthly(db, { from: t, to: t }, null);
  const uzs = m.columns.indexOf('Депозиты без пациента, сум');
  const usd = m.columns.indexOf('Депозиты без пациента, $');
  assert.ok(uzs > 0 && usd > 0, 'нет колонок депозитов без пациента: ' + m.columns.join(' | '));
  const row = m.rows[0];
  assert.equal(row[uzs], 500000);
  assert.equal(row[usd], 100);
  assert.equal(row[m.columns.indexOf('Приход, сум')], 0, 'не выручка');
  assert.equal(row[m.columns.indexOf('Итог, сум')], 0, 'в итог дня не входит');
  assert.equal(m.total[uzs], 500000);
  assert.equal(m.total[usd], 100);
  const k = cashierReport(db, { from: t, to: t }, null).kpi.unassigned_deposits;
  assert.deepEqual([row[uzs], row[usd]], [k.uzs, k.usd], 'та же цифра, что в «Отчёте кассира»');
  for (const c of [m.columns[uzs], m.columns[usd]]) assert.equal(isSummableHeader(c), true, c);
  db.close();
});

test('§9: сдано в $ в день без курса — «нет курса», доллары посчитаны в заметке', () => {
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  const c = db.prepare("SELECT id, name FROM fin_categories WHERE system_code = 'till_treasury'").get();
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, currency, category_id, created_at)
              VALUES (?, 'out', 40, ?, 'USD', ?, '2026-11-03T07:00:00Z')`).run(sh, c.name, c.id);
  const r = cashierMonthly(db, { from: '2026-11-03', to: '2026-11-03' }, null);
  assert.equal(r.rows[0][2], 'нет курса');
  assert.equal(r.rows[0][8], 40);
  assert.equal(r.expense_usd_unrated, 40);
  db.close();
});
