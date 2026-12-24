// CASHIER_REPORT_V1 — «Отчёт кассира».
//
// Отчёт про деньги, поэтому проверяется прежде всего арифметика: доход — это
// принятые платежи (а не выставленные счета), возврат уменьшает доход, а итог
// сходится с плоской выгрузкой в Excel.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierReport } from './cashier-report.js';

const RANGE = { from: '2000-01-01', to: '2100-01-01' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир Одина','cashier')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (2,'d','x','Врач Тестовый','doctor')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Алиев Алишер')").run();
  // Филиал с id=1 уже заводит миграция — OR IGNORE, иначе сид падает на UNIQUE.
  db.prepare("INSERT OR IGNORE INTO branches (id, name) VALUES (1,'Главный'),(2,'Филиал')").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (7,'Консультация', 100000)").run();
  return db;
}

// Счёт с одной услугой и оплатой. Возвращает id счёта.
function invoiceWith(db, { branch = 1, amount = 100000, method = 'cash', paidAt = null } = {}) {
  const v = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (10, date('now'))").run().lastInsertRowid;
  db.prepare('INSERT INTO visit_services (visit_id, service_id, doctor_id) VALUES (?,7,2)').run(v);
  const inv = db.prepare(
    `INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, total_amount, status)
     VALUES (?,?,10,?,?, 'paid')`).run('INV-' + Math.random().toString(36).slice(2, 8), v, branch, amount).lastInsertRowid;
  db.prepare('INSERT INTO invoice_items (invoice_id, service_id, quantity, unit_price, total) VALUES (?,7,1,?,?)').run(inv, amount, amount);
  db.prepare(
    `INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
     VALUES (?,?,?,1, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%SZ','now')))`).run(inv, amount, method, paidAt);
  return inv;
}

test('доход — это принятые платежи, а не выставленные счета', () => {
  const db = seed();
  invoiceWith(db, { amount: 100000 });
  // Счёт выставлен, но НЕ оплачен: денег в кассе нет, и в доход он не идёт.
  const v = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (10, date('now'))").run().lastInsertRowid;
  db.prepare("INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, total_amount, status) VALUES ('INV-X',?,10,1,500000,'unpaid')").run(v);

  const r = cashierReport(db, RANGE, {});
  assert.equal(r.kpi.income, 100000, 'неоплаченный счёт деньгами не считается');
  assert.equal(r.income.rows.length, 1);
  db.close();
});

test('возврат уменьшает доход, а не прячется', () => {
  const db = seed();
  const inv = invoiceWith(db, { amount: 300000 });
  // CASHIER_REFUND_V1 — возврат хранится отрицательным платежом.
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
              VALUES (?, -100000, 'cash', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(inv);

  const r = cashierReport(db, RANGE, {});
  assert.equal(r.kpi.income, 200000, 'касса за период = 300 000 − 100 000');
  assert.equal(r.income.rows.length, 2, 'возврат виден строкой, а не молча вычитается');
  db.close();
});

test('расход берётся из движений кассы наружу', () => {
  const db = seed();
  invoiceWith(db, { amount: 500000 });
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, status) VALUES (1,1,'open')").run().lastInsertRowid;
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by)
              VALUES (?, 'out', 120000, 'Закупка', 'Бумага для принтера', 1)`).run(sh);
  // Внесение в кассу расходом не является.
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by)
              VALUES (?, 'in', 999999, 'Размен', 'Разменный фонд', 1)`).run(sh);

  const r = cashierReport(db, RANGE, {});
  assert.equal(r.kpi.expense, 120000);
  assert.equal(r.kpi.net, 380000, 'итог = доход − расход');
  assert.equal(r.expense.rows.length, 1, 'внесение в кассу не расход');
  db.close();
});

test('фильтр по филиалу отбирает и приход, и расход', () => {
  const db = seed();
  invoiceWith(db, { branch: 1, amount: 100000 });
  invoiceWith(db, { branch: 2, amount: 700000 });
  const sh1 = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, status) VALUES (1,1,'open')").run().lastInsertRowid;
  const sh2 = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, status) VALUES (1,2,'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_by) VALUES (?, 'out', 10000, 'Прочее', 1)").run(sh1);
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_by) VALUES (?, 'out', 50000, 'Прочее', 1)").run(sh2);

  const only1 = cashierReport(db, { ...RANGE, branch_ids: [1] }, {});
  assert.equal(only1.kpi.income, 100000);
  assert.equal(only1.kpi.expense, 10000, 'расход берёт филиал у смены — своего у движения нет');

  // Пустой список = все филиалы: «ничего не выбрано» не должно означать
  // «ничего не показывать».
  const all = cashierReport(db, { ...RANGE, branch_ids: [] }, {});
  assert.equal(all.kpi.income, 800000);
  assert.equal(all.kpi.expense, 60000);
  db.close();
});

test('период отсекает по МЕСТНОЙ дате', () => {
  const db = seed();
  invoiceWith(db, { amount: 100000, paidAt: '2026-08-10T09:00:00Z' });
  invoiceWith(db, { amount: 200000, paidAt: '2026-08-20T09:00:00Z' });

  const r = cashierReport(db, { from: '2026-08-01', to: '2026-08-15' }, {});
  assert.equal(r.kpi.income, 100000);
  assert.equal(r.income.rows.length, 1);
  db.close();
});

test('плоская выгрузка сходится с итогом: расход уходит со знаком минус', () => {
  const db = seed();
  invoiceWith(db, { amount: 400000 });
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, status) VALUES (1,1,'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_by) VALUES (?, 'out', 150000, 'Инкассация', 1)").run(sh);

  const r = cashierReport(db, RANGE, {});
  const AMOUNT = r.columns.indexOf('Сумма');
  const sum = r.rows.reduce((n, row) => n + (Number(row[AMOUNT]) || 0), 0);
  // Один лист для владельца: приход и расход в одном столбце обязаны
  // складываться в тот же итог, что показан плитками.
  assert.equal(sum, r.kpi.net);
  assert.equal(r.rows.length, 2);
  db.close();
});

test('строка поступления несёт услугу, врача, пациента и кассира', () => {
  const db = seed();
  invoiceWith(db, { amount: 100000, method: 'card' });

  const r = cashierReport(db, RANGE, {});
  const [row] = r.income.rows;
  const col = (name) => row[r.income.columns.indexOf(name)];
  assert.equal(col('Услуга'), 'Консультация');
  assert.equal(col('Врач'), 'Врач Тестовый');
  assert.equal(col('Пациент'), 'Алиев Алишер');
  assert.equal(col('Способ оплаты'), 'Карта', 'метод переводится, а не показывается как card');
  assert.equal(col('Кассир'), 'Кассир Одина');
  assert.equal(col('Сумма'), 100000);
  db.close();
});

// USD_PAY_V1 — доллары в отчёте кассира.
test('доллары: колонки «$» и «Курс», плитки в т.ч. $', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense (it is «Сдано»), so the sample $ expense is «Закупка».
  const db = seed();
  const inv = invoiceWith(db, { amount: 1100000, method: 'usd' });
  db.prepare('UPDATE payments SET usd_amount = 100, fx_rate = 12000, change_uzs = 100000 WHERE invoice_id = ?').run(inv);
  invoiceWith(db, { amount: 50000, method: 'cash' });
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Закупка', 'USD')").run(sh);
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  const r = cashierReport(db, RANGE, null);
  const c = r.income.columns;
  assert.deepEqual(c, ['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир']);
  const usdRow = r.income.rows.find((x) => x[4] === 'Доллары');
  assert.equal(usdRow[5], 1100000); assert.equal(usdRow[6], 100); assert.equal(usdRow[7], 12000);
  const cashRow = r.income.rows.find((x) => x[4] === 'Наличные');
  assert.equal(cashRow[6], ''); assert.equal(cashRow[7], '');
  assert.deepEqual(r.expense.columns, ['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл']);
  assert.deepEqual(r.expense.rows[0].slice(3, 6), [600000, 50, 12000]);
  assert.equal(r.kpi.income, 1150000, 'сдача уже вычтена: amount — это зачтённое в счёт');
  assert.equal(r.kpi.income_usd, 100);
  assert.equal(r.kpi.expense, 600000);
  assert.equal(r.kpi.expense_usd, 50);
  assert.equal(r.kpi.net, 550000);
  assert.equal(r.income.total, 1150000);
  assert.equal(r.expense.total, 600000);
  db.close();
});

test('долларовый расход без курса — 0 сумов и «нет курса»', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense (it is «Сдано»), so the sample $ expense is «Закупка».
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Закупка', 'USD')").run(sh);
  const r = cashierReport(db, RANGE, null);
  assert.deepEqual(r.expense.rows[0].slice(3, 6), [0, 50, 'нет курса']);
  assert.equal(r.kpi.expense, 0, 'доллары никогда не считаются сумами');
  assert.equal(r.kpi.expense_usd, 50);
  db.close();
});

test('плоская выгрузка с долларами: «Сумма» по-прежнему сходится с итогом', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense (it is «Сдано»), so the sample $ expense is «Закупка».
  const db = seed();
  invoiceWith(db, { amount: 400000 });
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Закупка', 'USD')").run(sh);
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'manual')").run();
  const r = cashierReport(db, RANGE, null);
  assert.deepEqual(r.columns, ['Тип', 'Дата', 'Назначение', 'Врач / тип', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Провёл']);
  const sum = (name) => r.rows.reduce((n, row) => n + (Number(row[r.columns.indexOf(name)]) || 0), 0);
  assert.equal(sum('Сумма'), r.kpi.net);
  assert.equal(sum('Сумма'), 400000 - 600000);
  const exp = r.rows.find((x) => x[0] === 'Расход');
  assert.equal(exp[7], -50); assert.equal(exp[8], 12000);
  db.close();
});

test('доллары не попадают в сумы: расход в $ без курса и с курсом', () => {
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 900, 'Закупка', 'USD')").run(sh);
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 20000, 'Закупка', 'UZS')").run(sh);
  const r = cashierReport(db, RANGE, null);
  assert.equal(r.kpi.expense, 20000, '$900 не превращается в 900 сум');
  assert.equal(r.kpi.expense_usd, 900);
  assert.equal(r.kpi.net, -20000);
  db.close();
});

// USD_PAY_V1 — доллары без курса видны: сумма не сконвертированных долларов.
test('kpi.expense_usd_unrated: доллары без единого курса — не 0 молча', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense (it is «Сдано»), so the sample $ expense is «Закупка».
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Закупка', 'USD')").run(sh);
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 20, 'Закупка', 'USD')").run(sh);
  let k = cashierReport(db, RANGE, null).kpi;
  assert.equal(k.expense, 0);
  assert.equal(k.expense_usd, 70);
  assert.equal(k.expense_usd_unrated, 70);
  // Курс появился (хоть и раньше, чем день расхода) — переносится, дыры нет.
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  k = cashierReport(db, RANGE, null).kpi;
  assert.equal(k.expense, 840000);
  assert.equal(k.expense_usd_unrated, 0);
  db.close();
});

test('возврат части долларового платежа: приход в сумах падает, $ остаётся, плоский лист сходится', () => {
  const db = seed();
  const inv = invoiceWith(db, { amount: 1100000, method: 'usd' });
  db.prepare('UPDATE payments SET usd_amount = 100, fx_rate = 12000, change_uzs = 100000 WHERE invoice_id = ?').run(inv);
  // Возврат долларовых денег — сумами, наличным платежом без $.
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at)
              VALUES (?, -300000, 'cash', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(inv);
  const r = cashierReport(db, RANGE, null);
  assert.equal(r.kpi.income, 800000);
  assert.equal(r.kpi.income_usd, 100, 'возврат сумами доллары прихода не уменьшает');
  assert.equal(r.kpi.net, 800000);
  const i = r.columns.indexOf('Сумма');
  assert.equal(r.rows.reduce((n, row) => n + (Number(row[i]) || 0), 0), r.kpi.net);
  db.close();
});

test('доллары с депозитом ($91.67 + $8.33): приход в $ ровно 100', () => {
  const db = seed();
  const inv = invoiceWith(db, { amount: 1100000, method: 'usd' });
  db.prepare('UPDATE payments SET usd_amount = 91.67, fx_rate = 12000 WHERE invoice_id = ?').run(inv);
  const dep = invoiceWith(db, { amount: 100000, method: 'usd' });
  db.prepare('UPDATE payments SET usd_amount = 8.33, fx_rate = 12000 WHERE invoice_id = ?').run(dep);
  const k = cashierReport(db, RANGE, null).kpi;
  assert.equal(k.income_usd, 100);
  assert.equal(k.income, 1200000);
  db.close();
});

test('фильтр по филиалу и доллары: и приход в $, и расход в $', () => {
  // Spec §9 (FIN_SHIFT_V1) changed this: «Инкассация» is no longer an expense (it is «Сдано»), so the sample $ expense is «Закупка».
  const db = seed();
  const mk = (branch, usd, outUsd) => {
    const inv = invoiceWith(db, { branch, amount: usd * 12000, method: 'usd' });
    db.prepare('UPDATE payments SET usd_amount = ?, fx_rate = 12000 WHERE invoice_id = ?').run(usd, inv);
    const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, branch_id, status) VALUES (1,?,'open')").run(branch).lastInsertRowid;
    db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', ?, 'Закупка', 'USD')").run(sh, outUsd);
  };
  mk(1, 100, 10); mk(2, 50, 20);
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  const one = cashierReport(db, { ...RANGE, branch_ids: [1] }, null).kpi;
  assert.deepEqual([one.income_usd, one.expense_usd, one.income, one.expense], [100, 10, 1200000, 120000]);
  const all = cashierReport(db, RANGE, null).kpi;
  assert.deepEqual([all.income_usd, all.expense_usd], [150, 30]);
  db.close();
});

// FIN_SHIFT_V1 — спека §9: «Инкассация» и «Трансфер в казначейство» деньги только
// сдают — это не расход, у них своя строка «Сдано (инкассация, казначейство)»;
// «Размен из казначейства» — строка «Получено на размен». Итог в кассе — то, что
// осталось в ящике: приход − расход − сдано + получено на размен.
function tillMove(db, sh, kind, amount, code, { currency = 'UZS', note = '' } = {}) {
  const c = db.prepare('SELECT id, name FROM fin_categories WHERE system_code = ? OR name = ?').get(code, code);
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency, category_id)
              VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run(sh, kind, amount, c.name, note, currency, c.id);
}

test('§9: сдано и получено на размен — свои строки, в расход не идут; итог в кассе сходится', () => {
  const db = seed();
  invoiceWith(db, { amount: 500000 });
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  tillMove(db, sh, 'out', 30000, 'Хозяйственные товары', { note: 'Мыло' });
  tillMove(db, sh, 'out', 200000, 'till_collection');
  tillMove(db, sh, 'out', 10, 'till_treasury', { currency: 'USD' });
  tillMove(db, sh, 'in', 50000, 'till_change');
  tillMove(db, sh, 'in', 70000, 'Спонсорская помощь');   // обычное «Внести» в отчёт кассира не входит, как и раньше
  // строка предыдущей версии без статьи — по тексту
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_by) VALUES (?, 'out', 10000, 'Инкассация', 1)").run(sh);

  const r = cashierReport(db, RANGE, null);
  assert.equal(r.kpi.expense, 30000);
  assert.equal(r.kpi.handed_over, 200000 + 120000 + 10000);
  assert.equal(r.kpi.handed_over_usd, 10);
  assert.equal(r.kpi.change_received, 50000);
  assert.equal(r.kpi.net, 500000 - 30000 - 330000 + 50000);
  assert.equal(r.expense.rows.length, 1);
  assert.equal(r.expense.total, 30000);

  assert.deepEqual(r.handover.columns, ['Дата', 'Движение', 'Статья', 'Комментарий', 'Сумма', '$', 'Курс', 'Провёл']);
  assert.equal(r.handover.rows.length, 4);
  const kinds = r.handover.rows.map((x) => x[1]).sort();
  assert.deepEqual(kinds, ['Получено на размен', 'Сдано', 'Сдано', 'Сдано']);
  assert.equal(r.handover.total, -330000 + 50000, 'сдано — минусом, получено — плюсом');
  const usdRow = r.handover.rows.find((x) => x[5] !== '');
  assert.deepEqual(usdRow.slice(4, 7), [-120000, -10, 12000]);

  // плоский лист: те же строки, «Сумма» складывается в итог
  const i = r.columns.indexOf('Сумма');
  assert.equal(r.rows.reduce((n, row) => n + (Number(row[i]) || 0), 0), r.kpi.net);
  assert.equal(r.rows.filter((x) => x[0] === 'Сдано').length, 3);
  assert.equal(r.rows.filter((x) => x[0] === 'Получено на размен').length, 1);
  db.close();
});

test('§9: переименованная «Инкассация» остаётся внутренней — решает статья, а не текст', () => {
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("UPDATE fin_categories SET name = 'Сдача в банк' WHERE system_code = 'till_collection'").run();
  tillMove(db, sh, 'out', 40000, 'till_collection');
  const k = cashierReport(db, RANGE, null).kpi;
  assert.equal(k.expense, 0);
  assert.equal(k.handed_over, 40000);
  db.close();
});

test('§9: сдано в $ без курса — 0 сумов, доллары видны', () => {
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  tillMove(db, sh, 'out', 25, 'till_treasury', { currency: 'USD' });
  const r = cashierReport(db, RANGE, null);
  assert.equal(r.kpi.handed_over, 0);
  assert.equal(r.kpi.handed_over_usd, 25);
  assert.equal(r.kpi.handover_usd_unrated, 25);
  assert.equal(r.kpi.expense_usd_unrated, 0);
  assert.equal(r.handover.rows[0][6], 'нет курса');
  db.close();
});
