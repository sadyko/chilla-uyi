// CASH_DEPOSIT_V1 — «Внести» → «Депозит пациента» в окне кассы (SPEC_DEPOSIT).
//
// Три пути одних и тех же денег:
//   A. пациент выбран — принятый депозит + счёт DEP-… + оплата в смене кассира,
//      строки cash_movements нет (её место занял платёж, DEPOSIT_REVENUE_V1);
//   B. пациента нет — внесение в ящик под системной статьёй «Депозит без пациента»:
//      ящик его считает, выручкой оно не становится;
//   C. «Прикрепить к пациенту» потом — депозит + счёт + оплата в смене того, кто
//      прикрепил, и изъятие той же суммы под «Депозит прикреплён к пациенту»: ящик
//      этой смены не меняется, деньги посчитаны один раз.
// И сквозная проверка через «Финансы»: Касса и финансовый результат считают
// деньги один раз — выручкой в день прикрепления.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { cashDeposit, cashDepositAttach, cashDepositsUnassigned, depositBalance, listDeposits } from './deposits.js';
import { shiftReport, cashShiftSummary, cashMove, tillCategories } from './cashier.js';
import { cashierReport } from './cashier-report.js';
import { finShiftReconcile, finShiftGet } from './finance-shifts.js';
import { finBalances } from './finance.js';
import { finReport } from './finance-reports.js';
import { categoryIdByCode } from '../finance/ledger.js';
import { getRpc } from './index.js';
import { STRINGS } from '../../../public/js/admin/i18n-strings.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const CASHIER2 = { id: 5, role: 'cashier', extra_roles: [], full_name: 'Кассир Второй' };
const ADMIN = { id: 2, role: 'admin', extra_roles: [], full_name: 'Админ Тестов' };
const REG = { id: 3, role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' };
const FIN = { id: 4, role: 'finance', extra_roles: [], full_name: 'Финансист Тестов' };
const NURSE = { id: 6, role: 'nurse', extra_roles: [], full_name: 'Сестра Тестова' };

const NO_RATE = 'Нет курса доллара — депозит в долларах не принять. Курс вписывают в «Финансы → Курс доллара».';
const ATTACHED = 'Депозит уже прикреплён к пациенту.';
const NOT_FOUND = 'Депозит без пациента не найден — обновите список.';

function seed({ rate = 12000, start = 'today' } = {}) {
  const db = openDb(':memory:'); migrate(db);
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'k', 'x', 'Кассир Тестов', 'cashier');
  ins.run(2, 'a', 'x', 'Админ Тестов', 'admin');
  ins.run(3, 'r', 'x', 'Регистратор Тестов', 'registrar');
  ins.run(4, 'f', 'x', 'Финансист Тестов', 'finance');
  ins.run(5, 'k2', 'x', 'Кассир Второй', 'cashier');
  ins.run(6, 'n', 'x', 'Сестра Тестова', 'nurse');
  db.prepare("INSERT INTO patients (id, full_name, mrn, phone, branch_id) VALUES (10, 'Тестов Тест', 'MRN-10', '+998900000001', 1)").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (11, 'Пробов Проб', 'MRN-11')").run();
  const t = today(db);
  const startDay = start === 'today' ? t : start === 'yesterday' ? yesterday(db) : start;
  if (startDay) db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(startDay);
  if (rate) db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', ?, 'ofb')").run(startDay || t, rate);
  return db;
}
const yesterday = (db) => db.prepare("SELECT date('now', 'localtime', '-1 day') d").get().d;
const err = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };
const count = (db, table, where = '1') => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).get().n;
const openShift = (db, uid) => db.prepare("SELECT * FROM cash_shifts WHERE cashier_id = ? AND status = 'open'").get(uid);
const live = (db, shiftId) => db.prepare('SELECT * FROM fin_entries WHERE shift_id = ? AND voided_at IS NULL ORDER BY id').all(shiftId);
const cashNet = (rows, currency = 'UZS') => Math.round(rows.filter((e) => e.account === 'cash' && e.currency === currency)
  .reduce((s, e) => s + (e.direction === 'in' ? e.amount : -e.amount), 0) * 100) / 100;

// ---- A. пациент выбран -------------------------------------------------------------

test('A сум: принятый депозит, счёт DEP и оплата в смене кассира; строки ящика нет; баланс пациента растёт', () => {
  const db = seed();
  const r = cashDeposit(db, { patient_id: 10, amount: 500000, currency: 'UZS', note: 'предоплата' }, CASHIER);
  const shift = openShift(db, 1);
  assert.ok(shift, 'смена открылась сама');

  const d = r.deposit;
  assert.deepEqual([d.status, d.method, d.amount, d.patient_id, d.branch_id, d.received_by, d.notes],
    ['received', 'cash', 500000, 10, 1, 1, 'предоплата']);
  assert.match(d.deposit_number, /^DEP-\d\d-\d{5}$/);
  assert.equal(r.invoice.id, d.invoice_id);
  assert.deepEqual([r.invoice.invoice_number, r.invoice.status, r.invoice.total_amount, r.invoice.paid_amount, r.invoice.patient_id],
    [d.deposit_number, 'paid', 500000, 500000, 10]);
  const pays = db.prepare('SELECT * FROM payments WHERE invoice_id = ?').all(d.invoice_id);
  assert.deepEqual(pays.map((p) => [p.amount, p.method, p.shift_id, p.cashier_id, p.usd_amount]), [[500000, 'cash', shift.id, 1, null]]);
  assert.equal(count(db, 'cash_movements'), 0, 'платёж уже в ящике — строка ящика посчитала бы деньги дважды');

  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 500000);
  const rep = shiftReport(db, {}, CASHIER);
  assert.equal(rep.expected_drawer, 500000);
  assert.equal(rep.totals.cash, 500000);
  assert.equal(rep.cash_in, 0);
  assert.deepEqual(rep.deposits_unassigned, { n: 0, uzs: 0, usd: 0 });
  assert.ok(rep.payments.some((p) => p.invoice === d.deposit_number && p.patient === 'Тестов Тест'), 'в X-отчёте — платёж с пациентом');
  assert.ok(listDeposits(db, { status: 'all' }, CASHIER).rows.some((x) => x.id === d.id && x.patient_name === 'Тестов Тест'), 'карточка «Депозиты» его видит');

  // «Отчёт кассира»: это выручка, с пациентом и номером счёта.
  const cr = cashierReport(db, { from: today(db), to: today(db) }, CASHIER);
  assert.equal(cr.kpi.income, 500000);
  assert.ok(cr.income.rows.some((row) => row[3] === 'Тестов Тест' && row[8] === d.deposit_number));
});

test('A $: долларовый депозит по курсу дня — 50 × 12 000; доллары в ящике, сумы ящика не тронуты', () => {
  const db = seed({ rate: 12000 });
  const r = cashDeposit(db, { patient_id: 10, amount: 50, currency: 'USD' }, CASHIER);
  assert.deepEqual([r.deposit.method, r.deposit.amount, r.deposit.status], ['usd', 600000, 'received']);
  const p = db.prepare('SELECT * FROM payments WHERE invoice_id = ?').get(r.deposit.invoice_id);
  assert.deepEqual([p.method, p.amount, p.usd_amount, p.fx_rate, p.change_uzs], ['usd', 600000, 50, 12000, 0]);
  assert.equal(count(db, 'cash_movements'), 0);
  const rep = shiftReport(db, {}, CASHIER);
  assert.equal(rep.expected_usd, 50);
  assert.equal(rep.expected_drawer, 0);
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 600000);
});

test('A $ без курса — отказ, ничего не записано; ввод проверяется', () => {
  const db = seed({ rate: null });
  assert.deepEqual(err(() => cashDeposit(db, { patient_id: 10, amount: 50, currency: 'USD' }, CASHIER)), [400, NO_RATE]);
  assert.equal(count(db, 'patient_deposits'), 0);
  assert.equal(count(db, 'payments'), 0);
  assert.equal(count(db, 'invoices'), 0);

  const dollars = [400, 'Доллары — целое число от 1 до 100 000.'];
  assert.deepEqual(err(() => cashDeposit(db, { patient_id: 10, amount: 10.5, currency: 'USD' }, CASHIER)), dollars);
  assert.deepEqual(err(() => cashDeposit(db, { amount: 0, currency: 'USD' }, CASHIER)), dollars);
  assert.deepEqual(err(() => cashDeposit(db, { amount: 100001, currency: 'USD' }, CASHIER)), dollars);
  const zero = [400, 'Укажите сумму больше нуля.'];
  for (const amount of [0, -5, 'x', 0.001, 1e13, null]) {
    assert.deepEqual(err(() => cashDeposit(db, { patient_id: 10, amount }, CASHIER)), zero, String(amount));
  }
  assert.deepEqual(err(() => cashDeposit(db, { patient_id: 999, amount: 1000 }, CASHIER)), [400, 'Пациент не найден.']);
  assert.deepEqual(err(() => cashDeposit(db, { patient_id: 'x', amount: 1000 }, CASHIER)), [400, 'Пациент не найден.']);
  assert.deepEqual(err(() => cashDeposit(db, { patient_id: 10, amount: 1000, currency: 'EUR' }, CASHIER)), [400, 'Неизвестная валюта: EUR']);
  assert.equal(count(db, 'patient_deposits') + count(db, 'cash_movements'), 0);
  // Сумовый депозит курса не требует.
  assert.equal(cashDeposit(db, { patient_id: 10, amount: 1000 }, CASHIER).deposit.amount, 1000);
});

// ---- B. пациента нет ---------------------------------------------------------------

test('B: без пациента — внесение под «Депозит без пациента»; ящик его считает, выручкой оно не стало', () => {
  const db = seed();
  const unassigned = categoryIdByCode(db, 'deposit_unassigned');
  const r = cashDeposit(db, { amount: 300000, note: 'за анализы' }, CASHIER);
  const shift = openShift(db, 1);
  const m = r.movement;
  assert.deepEqual([m.shift_id, m.kind, m.amount, m.currency, m.category_id, m.article, m.note, m.created_by, m.attached_deposit_id],
    [shift.id, 'in', 300000, 'UZS', unassigned, 'Депозит без пациента', 'за анализы', 1, null]);
  assert.equal(r.deposit, undefined);
  cashDeposit(db, { amount: 20, currency: 'USD' }, CASHIER);   // доллары без пациента курса не требуют
  assert.equal(count(db, 'patient_deposits') + count(db, 'payments') + count(db, 'invoices'), 0, 'ни депозита, ни счёта, ни оплаты');

  const rep = shiftReport(db, {}, CASHIER);
  assert.equal(rep.expected_drawer, 300000, 'сумы — в ящике');
  assert.equal(rep.expected_usd, 20, 'доллары — в ящике');
  assert.equal(rep.cash_in, 300000);
  assert.equal(rep.usd_in, 20);
  assert.equal(rep.totals.total, 0, 'оплат нет');
  assert.deepEqual(rep.deposits_unassigned, { n: 2, uzs: 300000, usd: 20 });
  assert.deepEqual(rep.deposits_attached, { n: 0, uzs: 0, usd: 0 });
  const sum = cashShiftSummary(db, {}, CASHIER);
  assert.deepEqual(sum.deposits_unassigned, { n: 2, uzs: 300000, usd: 20 });
  assert.equal(sum.expected_drawer, 300000);

  const list = cashDepositsUnassigned(db, {}, CASHIER).rows;
  assert.deepEqual(list.map((x) => [x.amount, x.currency, x.note, x.author]), [[20, 'USD', '', 'Кассир Тестов'], [300000, 'UZS', 'за анализы', 'Кассир Тестов']], 'свежие сверху');
  assert.ok(list.every((x) => x.id && x.shift_id === shift.id && x.created_at));

  // «Отчёт кассира»: своя строка, не доход и не расход.
  const cr = cashierReport(db, { from: today(db), to: today(db) }, CASHIER);
  assert.equal(cr.kpi.income, 0);
  assert.equal(cr.kpi.expense, 0);
  assert.equal(cr.kpi.net, 0);
  assert.deepEqual(cr.kpi.unassigned_deposits, { n: 2, uzs: 300000, usd: 20 });
  assert.deepEqual(cr.unassigned.columns, ['Дата', 'Сумма', '$', 'Принял', 'Примечание', 'Прикреплён']);
  assert.deepEqual(cr.unassigned.rows.map((row) => [row[1], row[2], row[3], row[4], row[5]]),
    [['', 20, 'Кассир Тестов', '', '—'], [300000, '', 'Кассир Тестов', 'за анализы', '—']]);
  assert.equal(cr.unassigned.total, 300000);
  assert.ok(!cr.rows.some((row) => row.includes('Депозит без пациента')), 'плоская выгрузка складывается в итог — без этих строк');

  // Обычное «Внести» статей «Депозит…» не показывает: статья ставится только этим RPC.
  const cats = tillCategories(db, {}, CASHIER);
  assert.ok(![...cats.in, ...cats.out].some((c) => /Депозит/.test(c.name)));
  assert.match(err(() => cashMove(db, { kind: 'in', amount: 100, category_id: unassigned }, CASHIER))[1], /не для «Внести»/);
});

// ---- C. прикрепить позже -------------------------------------------------------------

test('C: прикрепить — депозит, счёт и оплата в смене того, кто прикрепил; изъятие той же суммы; ящик этой смены не изменился', () => {
  const db = seed();
  const attachedCat = categoryIdByCode(db, 'deposit_attached');
  const { movement: m } = cashDeposit(db, { amount: 300000, note: 'за анализы' }, CASHIER);
  cashDeposit(db, { patient_id: 11, amount: 70000 }, CASHIER2);   // у второго кассира в смене уже есть деньги
  const before2 = shiftReport(db, {}, CASHIER2).expected_drawer;

  const r = cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER2);
  const s2 = openShift(db, 5);
  assert.deepEqual([r.deposit.status, r.deposit.method, r.deposit.amount, r.deposit.patient_id, r.deposit.received_by],
    ['received', 'cash', 300000, 10, 5]);
  assert.match(r.deposit.notes, /за анализы/);
  const p = db.prepare('SELECT * FROM payments WHERE invoice_id = ?').get(r.deposit.invoice_id);
  assert.deepEqual([p.amount, p.method, p.shift_id, p.cashier_id], [300000, 'cash', s2.id, 5]);
  assert.equal(r.invoice.invoice_number, r.deposit.deposit_number);
  const out = r.movement;
  assert.deepEqual([out.shift_id, out.kind, out.amount, out.currency, out.category_id, out.article, out.attached_deposit_id, out.created_by],
    [s2.id, 'out', 300000, 'UZS', attachedCat, 'Депозит прикреплён к пациенту', r.deposit.id, 5]);
  assert.equal(db.prepare('SELECT attached_deposit_id FROM cash_movements WHERE id = ?').get(m.id).attached_deposit_id, r.deposit.id);

  const rep2 = shiftReport(db, {}, CASHIER2);
  assert.equal(rep2.expected_drawer, before2, 'ящик прикрепившего: +оплата −изъятие = 0');
  assert.deepEqual(rep2.deposits_attached, { n: 1, uzs: 300000, usd: 0 });
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 300000, 'ящик принявшего — как был');
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 300000);
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows, [], 'прикреплённый ушёл из списка');

  // Второй раз (двойной щелчок, второе окно) — 409, ничего нового.
  const n = [count(db, 'patient_deposits'), count(db, 'payments'), count(db, 'cash_movements')];
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: m.id, patient_id: 11 }, CASHIER)), [409, ATTACHED]);
  assert.deepEqual([count(db, 'patient_deposits'), count(db, 'payments'), count(db, 'cash_movements')], n);
  // Через RPC-реестр — тот же 409.
  assert.deepEqual(err(() => getRpc('cash_deposit_attach')(db, { movement_id: m.id, patient_id: 10 }, CASHIER2)), [409, ATTACHED]);

  // «Отчёт кассира» за день: выручка — оплата депозита; изъятие при прикреплении — не расход.
  const cr = cashierReport(db, { from: today(db), to: today(db) }, CASHIER);
  assert.equal(cr.kpi.income, 300000 + 70000);
  assert.equal(cr.kpi.expense, 0, 'изъятие при прикреплении — не расход');
  assert.equal(cr.kpi.handed_over, 0);
  assert.equal(cr.kpi.net, 370000);
  assert.deepEqual(cr.kpi.unassigned_deposits, { n: 1, uzs: 300000, usd: 0 });
  assert.equal(cr.unassigned.rows[0][5], r.deposit.deposit_number + ' · Тестов Тест', 'видно, к кому прикреплён');
});

test('C $: долларовый депозит прикрепляется по курсу дня приёма, доллары ящика прикрепившего не меняются', () => {
  const db = seed({ start: 'yesterday', rate: 11000 });
  db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', 12500, 'ofb')").run(today(db));
  const { movement: m } = cashDeposit(db, { amount: 20, currency: 'USD', note: 'доллары' }, CASHIER);
  // Деньги приняли вчера: строка и смена — вчерашние.
  db.prepare("UPDATE cash_movements SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')) WHERE id = ?").run(m.id);
  db.prepare("UPDATE cash_shifts SET opened_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')) WHERE id = ?").run(m.shift_id);

  const r = cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER2);
  assert.deepEqual([r.deposit.method, r.deposit.amount], ['usd', 220000], '20 × курс дня приёма 11 000');
  const p = db.prepare('SELECT * FROM payments WHERE invoice_id = ?').get(r.deposit.invoice_id);
  assert.deepEqual([p.method, p.usd_amount, p.fx_rate, p.amount], ['usd', 20, 11000, 220000]);
  assert.deepEqual([r.movement.kind, r.movement.currency, r.movement.amount], ['out', 'USD', 20]);
  const rep = shiftReport(db, {}, CASHIER2);
  assert.equal(rep.expected_usd, 0);
  assert.equal(rep.expected_drawer, 0);
  assert.deepEqual(rep.deposits_attached, { n: 1, uzs: 0, usd: 20 });
});

test('C $: курса нет ни на день приёма, ни сегодня — отказ, ничего не записано', () => {
  const db = seed({ rate: null });
  const { movement: m } = cashDeposit(db, { amount: 20, currency: 'USD' }, CASHIER);
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER)), [400, NO_RATE]);
  assert.equal(count(db, 'patient_deposits'), 0);
  assert.equal(count(db, 'cash_movements'), 1);
  assert.equal(db.prepare('SELECT attached_deposit_id FROM cash_movements WHERE id = ?').get(m.id).attached_deposit_id, null);
});

test('C: прикрепить можно только депозит без пациента; пациент должен существовать', () => {
  const db = seed();
  const other = cashMove(db, { kind: 'in', amount: 1000, category_id: db.prepare("SELECT id FROM fin_categories WHERE name = 'Спонсорская помощь'").get().id }, CASHIER).movement;
  for (const movement_id of [other.id, 99999, 0, 'x', undefined]) {
    assert.deepEqual(err(() => cashDepositAttach(db, { movement_id, patient_id: 10 }, CASHIER)), [400, NOT_FOUND], String(movement_id));
  }
  const { movement: m } = cashDeposit(db, { amount: 5000 }, CASHIER);
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: m.id, patient_id: 999 }, CASHIER)), [400, 'Пациент не найден.']);
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: m.id }, CASHIER)), [400, 'Пациент не найден.']);
  assert.equal(count(db, 'patient_deposits'), 0);
  // Изъятие при прикреплении само не прикрепляется.
  const { movement: out } = cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER);
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: out.id, patient_id: 10 }, CASHIER)), [400, NOT_FOUND]);
});

// ---- D. отменить депозит без пациента (EASYMED_REVIEW final-fix F1) ------------------------
//
// Ошиблись в сумме или деньги отдали назад. «Изъять» депозитных статей не берёт, а изъятие
// под статьёй расхода записало бы расход, которого не было, и само внесение осталось бы в
// списке «без пациента» — его можно было прикрепить к пациенту на всю сумму. «Отменить» —
// изъятие той же суммы и валюты под «Депозит без пациента» в смене того, кто отменил, и
// пометка на внесении (cancelled_by_movement_id): из списка оно уходит, прикрепить нельзя.

const CANCELLED = 'Депозит без пациента уже отменён.';
const NO_CASH = 'В кассе нет такой суммы — отменить этот депозит нельзя.';
const cancelRpc = (db, args, user) => {
  const fn = getRpc('cash_deposit_cancel');
  assert.ok(fn, 'RPC cash_deposit_cancel зарегистрирован');
  return fn(db, args, user);
};
const marked = (db, id) => db.prepare('SELECT cancelled_by_movement_id AS c FROM cash_movements WHERE id = ?').get(id).c;

test('D: ошиблись в сумме — «Отменить» и внести заново: ящик, список, прикрепление и «Отчёт кассира» — по верной сумме', () => {
  const db = seed();
  const unassigned = categoryIdByCode(db, 'deposit_unassigned');
  const { movement: wrong } = cashDeposit(db, { amount: 5000000, note: 'опечатка' }, CASHIER);
  const r = cancelRpc(db, { movement_id: wrong.id, note: 'лишний ноль' }, CASHIER);
  const shift = openShift(db, 1);
  const out = r.movement;
  assert.deepEqual([out.shift_id, out.kind, out.amount, out.currency, out.category_id, out.article, out.note, out.created_by, out.attached_deposit_id],
    [shift.id, 'out', 5000000, 'UZS', unassigned, 'Депозит без пациента', 'лишний ноль', 1, null]);
  assert.equal(marked(db, wrong.id), out.id, 'внесение помечено отменой');
  assert.equal(marked(db, out.id), null);
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 0, 'ящик: +5 000 000 −5 000 000');
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows, [], 'отменённый ушёл из списка');

  // Отменённый не прикрепить и не отменить второй раз (двойной щелчок, второе окно): 409, ничего нового.
  const n = () => [count(db, 'patient_deposits'), count(db, 'payments'), count(db, 'invoices'), count(db, 'cash_movements')];
  const was = n();
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: wrong.id, patient_id: 10 }, CASHIER)), [409, CANCELLED]);
  assert.deepEqual(err(() => cancelRpc(db, { movement_id: wrong.id }, CASHIER)), [409, CANCELLED]);
  assert.deepEqual(n(), was);
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 0);

  // Внесли верную сумму: в списке, в ящике и в «Отчёте кассира» — только она.
  const { movement: right } = cashDeposit(db, { amount: 500000, note: 'верно' }, CASHIER);
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 500000);
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows.map((x) => [x.id, x.amount]), [[right.id, 500000]]);
  const cr = cashierReport(db, { from: today(db), to: today(db) }, CASHIER);
  assert.deepEqual(cr.kpi.unassigned_deposits, { n: 1, uzs: 500000, usd: 0 });
  assert.deepEqual(cr.unassigned.rows.map((row) => [row[1], row[4]]), [[500000, 'верно']]);
  assert.equal(cr.unassigned.total, 500000);
  assert.equal(cr.kpi.expense, 0, 'отмена — не расход');
  assert.equal(cr.kpi.net, 0);
  assert.deepEqual(cr.expense.rows, []);

  // Прикрепили — у пациента 500 000, а не 5 000 000.
  cashDepositAttach(db, { movement_id: right.id, patient_id: 10 }, CASHIER);
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 500000);
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 500000);
});

test('D Финансы: отменённый депозит — Касса 0, финансовый результат 0, «Отчёт кассира» без строки и без расхода', () => {
  const db = seed();
  const t = today(db);
  const X = 300000;
  const { movement: m } = cashDeposit(db, { amount: X, note: 'передумал' }, CASHIER);
  cancelRpc(db, { movement_id: m.id }, CASHIER);
  const shift = openShift(db, 1);
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 0);
  assert.deepEqual(cashDepositsUnassigned(db, {}, CASHIER).rows, []);

  const cr = cashierReport(db, { from: t, to: t }, CASHIER);
  assert.deepEqual(cr.kpi.unassigned_deposits, { n: 0, uzs: 0, usd: 0 }, 'отменённого нет в «Депозитах без пациента»');
  assert.deepEqual(cr.unassigned.rows, []);
  assert.deepEqual([cr.kpi.income, cr.kpi.expense, cr.kpi.handed_over, cr.kpi.net], [0, 0, 0, 0]);

  // Сверка смены: +X и −X под «Депозит без пациента» — Касса не изменилась.
  const g = finShiftGet(db, { shift_id: shift.id }, FIN);
  assert.equal(g.expected.uzs, 0);
  assert.equal(g.expected.cash_uzs, 0);
  finShiftReconcile(db, { shift_id: shift.id, close: true, counted_uzs: 0, counted_usd: 0, expected: g.expected }, FIN);
  const e = live(db, shift.id);
  const cat = categoryIdByCode(db, 'deposit_unassigned');
  assert.deepEqual(e.map((x) => [x.account, x.direction, x.amount, x.category_id]), [['cash', 'in', X, cat], ['cash', 'out', X, cat]]);
  assert.equal(cashNet(e), 0);
  assert.equal(finBalances(db, {}, FIN).balances.find((b) => b.account === 'cash' && b.currency === 'UZS').balance, 0);

  // Ни выручки, ни расхода: финансовый результат 0; в «Движении денег» — приход и расход одной статьи.
  const pnl = finReport(db, { kind: 'pnl', from: t, to: t }, FIN);
  assert.equal(pnl.total[1], 0, 'чистая прибыль 0 — ничего не заработали и не потратили');
  assert.ok(!pnl.rows.some((row) => row[0] === 'Прочие расходы' && row[1]), 'расхода нет');
  const flow = finReport(db, { kind: 'cashflow', from: t, to: t }, FIN);
  assert.deepEqual(Object.fromEntries(flow.rows.map((row) => [row[0], [row[1], row[2]]])), { 'Депозит без пациента': [X, X] });
});

test('D: отменить можно только неприкреплённый депозит без пациента; деньги должны быть в кассе того, кто отменяет; доллары — долларами', () => {
  const db = seed();
  const other = cashMove(db, { kind: 'in', amount: 1000, category_id: db.prepare("SELECT id FROM fin_categories WHERE name = 'Спонсорская помощь'").get().id }, CASHIER).movement;
  for (const movement_id of [other.id, 99999, 0, 'x', undefined]) {
    assert.deepEqual(err(() => cancelRpc(db, { movement_id }, CASHIER)), [400, NOT_FOUND], String(movement_id));
  }
  // Прикреплённый — 409; его изъятие при прикреплении и изъятие отмены — не депозит без пациента.
  const { movement: a } = cashDeposit(db, { amount: 7000 }, CASHIER);
  const { movement: attachOut } = cashDepositAttach(db, { movement_id: a.id, patient_id: 10 }, CASHIER);
  assert.deepEqual(err(() => cancelRpc(db, { movement_id: a.id }, CASHIER)), [409, ATTACHED]);
  assert.deepEqual(err(() => cancelRpc(db, { movement_id: attachOut.id }, CASHIER)), [400, NOT_FOUND]);
  const { movement: c } = cashDeposit(db, { amount: 2000 }, CASHIER);
  const { movement: cancelOut } = cancelRpc(db, { movement_id: c.id }, CASHIER);
  assert.deepEqual(err(() => cancelRpc(db, { movement_id: cancelOut.id }, CASHIER)), [400, NOT_FOUND]);
  assert.deepEqual(err(() => cashDepositAttach(db, { movement_id: cancelOut.id, patient_id: 10 }, CASHIER)), [400, NOT_FOUND]);
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 7000);

  // Второй кассир: в его ящике денег нет — отказ, ничего не записано, внесение в списке.
  const { movement: m } = cashDeposit(db, { amount: 300000 }, CASHIER);
  const was = count(db, 'cash_movements');
  assert.deepEqual(err(() => cancelRpc(db, { movement_id: m.id }, CASHIER2)), [400, NO_CASH]);
  assert.equal(count(db, 'cash_movements'), was);
  assert.equal(marked(db, m.id), null);
  assert.ok(cashDepositsUnassigned(db, {}, CASHIER).rows.some((x) => x.id === m.id));
  // Деньги у него есть — изъятие в ЕГО смене.
  cashMove(db, { kind: 'in', amount: 300000, category_id: db.prepare("SELECT id FROM fin_categories WHERE name = 'Спонсорская помощь'").get().id }, CASHIER2);
  const r2 = cancelRpc(db, { movement_id: m.id }, CASHIER2);
  assert.equal(r2.movement.shift_id, openShift(db, 5).id);
  assert.equal(shiftReport(db, {}, CASHIER2).expected_drawer, 0);
  // 1000 «Спонсорская помощь» + 7000 (прикреплён: оплата − изъятие = 0) + 2000 − 2000 (отменён) + 300000
  assert.equal(shiftReport(db, {}, CASHIER).expected_drawer, 1000 + 7000 + 2000 - 2000 + 300000, 'ящик принявшего — как был');

  // Доллары: изъятие $20 долларами, сумы ящика не тронуты; без курса.
  const usdDb = seed({ rate: null });
  const { movement: u } = cashDeposit(usdDb, { amount: 20, currency: 'USD' }, CASHIER);
  const ru = cancelRpc(usdDb, { movement_id: u.id }, CASHIER);
  assert.deepEqual([ru.movement.kind, ru.movement.currency, ru.movement.amount], ['out', 'USD', 20]);
  const rep = shiftReport(usdDb, {}, CASHIER);
  assert.deepEqual([rep.expected_usd, rep.expected_drawer], [0, 0]);
  assert.deepEqual(cashDepositsUnassigned(usdDb, {}, CASHIER).rows, []);
  // $ без долларов в ящике — отказ.
  const { movement: u2 } = cashDeposit(usdDb, { amount: 30, currency: 'USD' }, CASHIER);
  assert.deepEqual(err(() => cancelRpc(usdDb, { movement_id: u2.id }, CASHIER2)), [400, NO_CASH]);
});

test('D роли: отменить — админ и кассир (и дополнительной ролью); остальным 403, ничего не записано', () => {
  const db = seed();
  const { movement: m } = cashDeposit(db, { amount: 1000 }, CASHIER);
  for (const u of [REG, FIN, NURSE, { id: 1, role: 'doctor', extra_roles: [] }]) {
    assert.deepEqual(err(() => cancelRpc(db, { movement_id: m.id }, u)), [403, 'Your role is not allowed to perform this action.'], u.role);
  }
  assert.equal(count(db, 'cash_movements'), 1);
  assert.equal(marked(db, m.id), null);
  assert.equal(cancelRpc(db, { movement_id: m.id }, CASHIER).movement.kind, 'out');
  const { movement: m2 } = cashDeposit(db, { amount: 500 }, ADMIN);
  assert.equal(cancelRpc(db, { movement_id: m2.id }, ADMIN).movement.kind, 'out');
  const REG_CASHIER = { id: 3, role: 'registrar', extra_roles: ['cashier'] };
  const { movement: m3 } = cashDeposit(db, { amount: 700 }, REG_CASHIER);
  assert.equal(cancelRpc(db, { movement_id: m3.id }, REG_CASHIER).movement.kind, 'out');
});

test('D: отказы отмены есть в словаре (en и uz)', () => {
  const db = seed();
  const { movement: m } = cashDeposit(db, { amount: 1000 }, CASHIER);
  const msgs = [err(() => cancelRpc(db, { movement_id: m.id }, CASHIER2))[1]];
  cancelRpc(db, { movement_id: m.id }, CASHIER);
  msgs.push(err(() => cancelRpc(db, { movement_id: m.id }, CASHIER))[1]);
  assert.deepEqual(msgs, [NO_CASH, CANCELLED]);
  for (const s of msgs) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет перевода: ' + s);
});

// ---- роли ----------------------------------------------------------------------------

test('роли: без «Внести» — 403 на всех трёх RPC; админ и кассир (в том числе дополнительной ролью) — можно', () => {
  const db = seed();
  const { movement: m } = cashDeposit(db, { amount: 1000 }, CASHIER);
  for (const u of [REG, FIN, NURSE, { id: 1, role: 'doctor', extra_roles: [] }]) {
    for (const [name, args] of [['cash_deposit', { amount: 1000 }], ['cash_deposit', { amount: 1000, patient_id: 10 }],
      ['cash_deposit_attach', { movement_id: m.id, patient_id: 10 }], ['cash_deposits_unassigned', {}]]) {
      assert.deepEqual(err(() => getRpc(name)(db, args, u)), [403, 'Your role is not allowed to perform this action.'], u.role + ' ' + name);
    }
  }
  assert.equal(count(db, 'patient_deposits'), 0);
  assert.equal(count(db, 'cash_movements'), 1);
  assert.ok(cashDeposit(db, { amount: 1000 }, ADMIN).movement);
  assert.ok(cashDepositsUnassigned(db, {}, { id: 3, role: 'registrar', extra_roles: ['cashier'] }).rows.length === 2);
  assert.ok(getRpc('cash_deposit_attach')(db, { movement_id: m.id, patient_id: 10 }, { id: 3, role: 'registrar', extra_roles: ['cashier'] }).deposit);
});

// ---- «Финансы»: Касса и финансовый результат считают деньги один раз ---------------------

test('Финансы: Касса +X в день приёма, в день прикрепления +X −X = 0; в финансовом результате X один раз — в день прикрепления', () => {
  const db = seed({ start: 'yesterday' });
  const y = yesterday(db);
  const t = today(db);
  const X = 300000;
  // Вчера: депозит без пациента.
  const { movement: m } = cashDeposit(db, { amount: X, note: 'вчера' }, CASHIER);
  db.prepare("UPDATE cash_movements SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')) WHERE id = ?").run(m.id);
  db.prepare("UPDATE cash_shifts SET opened_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')) WHERE id = ?").run(m.shift_id);

  // Пока смена не сверена, «Остатки» ждут от неё X в Кассе (не ноль: это не внутренняя статья).
  assert.equal(finBalances(db, {}, FIN).unreconciled.cash_uzs, X);

  // Сегодня тот же кассир прикрепляет: вчерашняя смена закрывается полночью, открывается новая.
  const r = cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER);
  const s2 = openShift(db, 1);
  assert.notEqual(s2.id, m.shift_id);

  // Сверка вчерашней смены: X в Кассу под «Депозит без пациента».
  const g1 = finShiftGet(db, { shift_id: m.shift_id }, FIN);
  assert.equal(g1.expected.cash_uzs, X);
  finShiftReconcile(db, { shift_id: m.shift_id, counted_uzs: X, counted_usd: 0, expected: g1.expected }, FIN);
  const e1 = live(db, m.shift_id);
  assert.equal(cashNet(e1), X);
  assert.ok(e1.every((e) => e.day === y));
  assert.deepEqual(e1.map((e) => e.category_id), [categoryIdByCode(db, 'deposit_unassigned')]);

  // Сверка сегодняшней: оплата депозита +X и изъятие −X.
  const g2 = finShiftGet(db, { shift_id: s2.id }, FIN);
  assert.equal(g2.expected.uzs, 0);
  assert.equal(g2.expected.cash_uzs, 0);
  finShiftReconcile(db, { shift_id: s2.id, close: true, counted_uzs: 0, counted_usd: 0, expected: g2.expected }, FIN);
  const e2 = live(db, s2.id);
  assert.deepEqual(e2.map((e) => [e.account, e.direction, e.amount, e.category_id]), [
    ['cash', 'in', X, categoryIdByCode(db, 'patient_deposits')],
    ['cash', 'out', X, categoryIdByCode(db, 'deposit_attached')],
  ]);
  assert.equal(cashNet(e2), 0);

  // «Остатки денег»: Касса сум = X — один раз.
  const bal = finBalances(db, {}, FIN);
  assert.equal(bal.balances.find((b) => b.account === 'cash' && b.currency === 'UZS').balance, X);
  assert.equal(bal.unreconciled.count, 0);

  // Финансовый результат: вчера — 0, сегодня — X, за оба дня — X.
  const revenue = (from, to) => finReport(db, { kind: 'pnl', from, to }, FIN).rows.find((row) => row[0] === 'Поступления от пациентов')[1];
  assert.equal(revenue(y, y), 0, 'депозит без пациента — не выручка');
  assert.equal(revenue(t, t), X, 'выручка — в день прикрепления');
  assert.equal(revenue(y, t), X, 'и один раз');
  const profit = (from, to) => finReport(db, { kind: 'pnl', from, to }, FIN).total[1];
  assert.equal(profit(y, t), X);

  // «Движение денег»: вчера +X «Депозит без пациента»; сегодня +X «Депозиты пациентов» и −X «Депозит прикреплён…».
  const flow = (day) => {
    const rep = finReport(db, { kind: 'cashflow', from: day, to: day }, FIN);
    return Object.fromEntries(rep.rows.map((row) => [row[0], [row[1], row[2]]]));   // Касса сум: приход, расход
  };
  assert.deepEqual(flow(y), { 'Депозит без пациента': [X, 0] });
  assert.deepEqual(flow(t), { 'Депозиты пациентов': [X, 0], 'Депозит прикреплён к пациенту': [0, X] });
  const b = finReport(db, { kind: 'balances', from: t, to: t }, FIN).rows.find((row) => row[0] === 'Касса, сум');
  assert.deepEqual(b.slice(1), [X, X, X, X], 'на начало X, приход X, расход X, на конец X');
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, X);
  assert.ok(r.deposit.id);
});

// ---- тексты -----------------------------------------------------------------------------

test('отказы новых RPC есть в словаре (en и uz)', () => {
  const db = seed({ rate: null });
  const { movement: m } = cashDeposit(db, { amount: 20, currency: 'USD' }, CASHIER);
  const msgs = [
    err(() => cashDeposit(db, { patient_id: 10, amount: 5, currency: 'USD' }, CASHIER))[1],
    err(() => cashDeposit(db, { amount: 1.5, currency: 'USD' }, CASHIER))[1],
    err(() => cashDeposit(db, { amount: 0 }, CASHIER))[1],
    err(() => cashDeposit(db, { patient_id: 999, amount: 5 }, CASHIER))[1],
    err(() => cashDepositAttach(db, { movement_id: 99999, patient_id: 10 }, CASHIER))[1],
  ];
  db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', 12000, 'ofb')").run(today(db));
  cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER);
  msgs.push(err(() => cashDepositAttach(db, { movement_id: m.id, patient_id: 10 }, CASHIER))[1]);
  for (const s of msgs) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет перевода: ' + s);
  assert.equal(new Set(msgs).size, msgs.length);
});
