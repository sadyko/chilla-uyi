// FIN_SHIFT_V1 — «Финансы → Сверка смен» (спека §5, «Tests → Reconciliation»).
//
// Главное — тождество: проведённая Касса сум смены = посчитано − старт +
// внутренние «Изъять» − внутренние «Внести»; то же для $; Карта = подтверждённая
// карта; Банк = эквайринг + перечисление. И остаток на размен через несколько
// смен не удваивает Кассу.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { recordPayment, refundPayment } from './billing.js';
import { createDeposit, acceptDeposit, refundDeposit } from './deposits.js';
import { cashMove, shiftReport, closeCashShift, ensureOpenShift, autoCloseStaleShifts } from './cashier.js';
import { finShiftsList, finShiftGet, finShiftReconcile, unreconciledShifts, shiftExpected } from './finance-shifts.js';
import { finReport } from './finance-reports.js';
import { categoryIdByCode } from '../finance/ledger.js';
import { staffDeleteGuard } from '../../routes/users.js';
import { STRINGS } from '../../../public/js/admin/i18n-strings.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const CASHIER2 = { id: 5, role: 'cashier', extra_roles: [], full_name: 'Кассир Второй' };
const ADMIN = { id: 2, role: 'admin', extra_roles: [] };
const REG = { id: 3, role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' };
const FIN = { id: 4, role: 'finance', extra_roles: [], full_name: 'Финансист Тестов' };

function seed({ start = 'today', rate = 12000 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  const ins = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'k', 'x', 'Кассир Тестов', 'cashier');
  ins.run(2, 'a', 'x', 'Админ Тестов', 'admin');
  ins.run(3, 'r', 'x', 'Регистратор Тестов', 'registrar');
  ins.run(4, 'f', 'x', 'Финансист Тестов', 'finance');
  ins.run(5, 'k2', 'x', 'Кассир Второй', 'cashier');
  db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (10, 'Тестов Тест', '+998900000001')").run();
  const t = today(db);
  const startDay = start === 'today' ? t : start === 'yesterday' ? yesterday(db) : start;
  if (startDay) db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(startDay);
  if (rate) db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', ?, 'ofb')").run(startDay || t, rate);
  return db;
}
const yesterday = (db) => db.prepare("SELECT date('now', 'localtime', '-1 day') d").get().d;
const invoice = (db, total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + Math.random().toString(36).slice(2, 9), total, total).lastInsertRowid;
const pay = (db, total, method = 'cash', user = CASHIER) => {
  const inv = invoice(db, total);
  recordPayment(db, { invoice_id: inv, amount: total, method }, user);
  return db.prepare('SELECT id FROM payments WHERE invoice_id = ? ORDER BY id DESC LIMIT 1').get(inv).id;
};
const cat = (db, name) => db.prepare('SELECT id FROM fin_categories WHERE name = ?').get(name).id;
const move = (db, kind, amount, name, currency = 'UZS', user = CASHIER) =>
  cashMove(db, { kind, amount, currency, category_id: cat(db, name) }, user).movement;
const openShift = (db, uid = 1) => db.prepare("SELECT * FROM cash_shifts WHERE cashier_id = ? AND status = 'open'").get(uid);
const shiftRow = (db, id) => db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(id);
const live = (db, shiftId) => db.prepare('SELECT * FROM fin_entries WHERE shift_id = ? AND voided_at IS NULL ORDER BY id').all(shiftId);
const net = (rows, account, currency = 'UZS') => Math.round(rows.filter((e) => e.account === account && e.currency === currency)
  .reduce((s, e) => s + (e.direction === 'in' ? e.amount : -e.amount), 0) * 100) / 100;
const err = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };

// Смена, что сервер не закрыл в полночь: открыта вчера.
const yesterdayShift = (db, uid = 1, float = 0) => db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at)
     VALUES (?, ?, 'open', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')))`).run(uid, float).lastInsertRowid;
const payInto = (db, shiftId, amount, method = 'cash') => {
  const inv = invoice(db, amount);
  db.prepare("UPDATE invoices SET paid_amount = total_amount, status = 'paid' WHERE id = ?").run(inv);
  db.prepare('INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id) VALUES (?, ?, ?, 1, ?)').run(inv, amount, method, shiftId);
};

// ---- доступ -------------------------------------------------------------------------

test('доступ: только админ и финансист; без даты начала — подсказка', () => {
  const db = seed();
  const s = ensureOpenShift(db, CASHIER);
  for (const u of [CASHIER, REG]) {
    for (const fn of [() => finShiftsList(db, {}, u), () => finShiftGet(db, { shift_id: s.id }, u),
      () => finShiftReconcile(db, { shift_id: s.id, counted_uzs: 0, counted_usd: 0, close: true }, u)]) {
      assert.deepEqual(err(fn), [403, 'Раздел «Финансы» вам не выдан.']);
    }
  }
  assert.ok(finShiftsList(db, {}, ADMIN).shifts.length);
  assert.ok(finShiftsList(db, {}, { id: 1, role: 'cashier', extra_roles: ['finance'] }).shifts.length);
  db.prepare('UPDATE fin_settings SET start_day = NULL').run();
  const hint = [400, 'Сначала задайте дату начала на вкладке «Остатки денег».'];
  assert.deepEqual(err(() => finShiftsList(db, {}, FIN)), hint);
  assert.deepEqual(err(() => finShiftGet(db, { shift_id: s.id }, FIN)), hint);
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: s.id, counted_uzs: 0, counted_usd: 0, close: true }, FIN)), hint);
});

// ---- тождество на богатой смене -------------------------------------------------------

function richShift(db) {
  const svcCash = pay(db, 500000, 'cash');                                          // наличные
  recordPayment(db, { invoice_id: invoice(db, 1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);   // $ со сдачей 100 000
  recordPayment(db, { invoice_id: invoice(db, 650000), method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);   // $ с остатком на депозит
  pay(db, 300000, 'card');
  pay(db, 200000, 'acquiring');
  pay(db, 150000, 'transfer');
  const d1 = createDeposit(db, { patient_id: 10, amount: 400000 }, REG).deposit;
  acceptDeposit(db, { deposit_id: d1.id, method: 'cash' }, CASHIER);              // депозит наличными
  const d2 = createDeposit(db, { patient_id: 10, amount: 250000 }, REG).deposit;
  acceptDeposit(db, { deposit_id: d2.id, method: 'card' }, CASHIER);              // депозит картой
  refundPayment(db, { payment_id: svcCash, amount: 100000, reason: 'тест' }, CASHIER);   // возврат наличных
  const usdDep = db.prepare("SELECT id FROM patient_deposits WHERE method = 'usd'").get();
  refundDeposit(db, { deposit_id: usdDep.id, amount: 200000 }, CASHIER);          // возврат долларового депозита (сумами)
  pay(db, 100000, 'wallet');                                                       // кошелёк — новых денег нет
  move(db, 'in', 100000, 'Спонсорская помощь');
  move(db, 'out', 30000, 'Хозяйственные товары');
  move(db, 'out', 200000, 'Инкассация');                                           // внутреннее
  move(db, 'in', 50000, 'Размен из казначейства');                                // внутреннее
  move(db, 'out', 60, 'Трансфер в казначейство', 'USD');                          // внутреннее, $
  move(db, 'out', 5, 'Прочие расходы', 'USD');
  // Строки предыдущей версии после отката: без статьи.
  const sh = openShift(db);
  const legacy = db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency) VALUES (?, 'out', ?, ?, '', 1, 'UZS')");
  legacy.run(sh.id, 10000, 'Инкассация');
  legacy.run(sh.id, 7000, 'Хозяйственные расходы');
  return sh;
}

test('ожидаемое богатой смены: ящик, доллары, безнал; новое в смене видно', () => {
  const db = seed();
  const sh = richShift(db);
  const g = finShiftGet(db, { shift_id: sh.id }, FIN);
  assert.deepEqual(g.expected, {
    uzs: 403000, usd: 135, cash_uzs: 563000, cash_usd: 195,
    card: 550000, acquiring: 200000, transfer: 150000, bank: 350000, opening_float: 0,
  });
  assert.equal(g.shift.status, 'open');
  assert.deepEqual(g.internal, { out_uzs: 210000, in_uzs: 50000, out_usd: 60, in_usd: 0 });
  assert.equal(g.totals.wallet, 100000);
  const legacyInk = g.movements.find((m) => m.article === 'Инкассация' && m.mapped);
  assert.equal(legacyInk.internal, true, 'строка 1.2.0 «Инкассация» без статьи — внутренняя, не расход');
  assert.equal(g.newer_cash, null);
  assert.deepEqual(g.rate, { day: today(db), buy: 12000 });
});

test('тождество §5: Касса сум и $, Карта, Банк — на богатой смене', () => {
  const db = seed();
  const sh = richShift(db);
  const r = finShiftReconcile(db, {
    shift_id: sh.id, close: true, counted_uzs: 398000, counted_usd: 136,
    card: 549000, acquiring: 200000, transfer: 150000, carry_uzs: 50000, note: 'Пересчёт при кассире',
  }, FIN);
  const e = live(db, sh.id);
  // посчитано − старт + внутренние «Изъять» − внутренние «Внести»
  assert.equal(net(e, 'cash'), 398000 - 0 + 210000 - 50000);
  assert.equal(net(e, 'cash', 'USD'), 136 + 60 - 0);
  assert.equal(net(e, 'card'), 549000);
  assert.equal(net(e, 'bank'), 200000 + 150000);

  assert.ok(e.every((x) => x.kind === 'shift' && x.day === today(db) && x.created_by === FIN.id));
  assert.ok(e.filter((x) => x.currency === 'USD').every((x) => x.rate === 12000 && Number.isInteger(x.amount)));
  const by = (code) => e.filter((x) => x.category_id === categoryIdByCode(db, code));
  // услуги и депозиты — под своими статьями
  assert.equal(net(by('patient_payments'), 'cash'), 500000 - 100000 - 100000);
  assert.equal(net(by('patient_deposits'), 'cash'), 400000 - 200000);
  assert.equal(net(by('patient_payments'), 'cash', 'USD') + net(by('patient_deposits'), 'cash', 'USD'), 200);
  assert.equal(net(by('patient_payments'), 'card'), 300000);
  assert.equal(net(by('patient_deposits'), 'card'), 250000);
  assert.equal(net(by('patient_payments'), 'bank'), 350000);
  assert.equal(net(by('cash_over_short'), 'cash'), -5000, 'недостача — расход');
  assert.equal(net(by('cash_over_short'), 'cash', 'USD'), 1, 'излишек — приход');
  assert.equal(net(by('noncash_diff'), 'card'), -1000);
  assert.equal(by('noncash_diff').filter((x) => x.account === 'bank').length, 0, 'нулевая разница не проводится');
  // обычные движения — под своей статьёй, строка без статьи — по тексту; внутренних нет
  assert.equal(net(e.filter((x) => x.category_id === cat(db, 'Спонсорская помощь')), 'cash'), 100000);
  assert.equal(net(e.filter((x) => x.category_id === cat(db, 'Хозяйственные товары')), 'cash'), -37000);
  assert.equal(net(e.filter((x) => x.category_id === cat(db, 'Прочие расходы')), 'cash', 'USD'), -5);
  for (const code of ['till_collection', 'till_treasury', 'till_change']) assert.equal(by(code).length, 0, code);

  // смена закрыта и сверена; всё сохранено
  const s = shiftRow(db, sh.id);
  assert.equal(s.status, 'closed');
  assert.equal(s.recon_status, 'confirmed');
  assert.deepEqual([s.counted_amount, s.counted_usd, s.over_short, s.over_short_usd], [398000, 136, -5000, 1]);
  assert.deepEqual([s.card_amount, s.acquiring_amount, s.transfer_amount, s.carry_uzs], [549000, 200000, 150000, 50000]);
  assert.equal(s.reconciled_by, FIN.id);
  assert.ok(s.reconciled_at);
  assert.equal(s.recon_note, 'Пересчёт при кассире');
  assert.equal(r.shift.status, 'confirmed');
  assert.equal(r.shift.reconciled_by_name, 'Финансист Тестов');
  assert.equal(r.entries.length, e.length);
});

// ---- одно правило ожидаемого: список, окно, сверка, «Остатки» -----------------------------

test('shiftExpected: ящик = старт + в Кассу + внутренние; сверка без расхождения проводит ровно «в Кассу»', () => {
  const db = seed();
  const sh = richShift(db);
  db.prepare('UPDATE cash_shifts SET opening_float = 70000 WHERE id = ?').run(sh.id);
  const s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(sh.id);
  const x = shiftExpected(db, s);
  const g = finShiftGet(db, { shift_id: sh.id }, FIN);
  assert.deepEqual(g.expected, x, 'окно сверки — то же правило');
  assert.deepEqual(finShiftsList(db, {}, FIN).shifts.find((r) => r.id === sh.id).expected, x, 'список — то же правило');
  assert.equal(x.opening_float, 70000);
  assert.equal(x.uzs, round(x.opening_float + x.cash_uzs + g.internal.in_uzs - g.internal.out_uzs));
  assert.equal(x.usd, round(x.cash_usd + g.internal.in_usd - g.internal.out_usd));
  assert.equal(x.bank, x.acquiring + x.transfer);

  const u = unreconciledShifts(db, today(db));
  assert.deepEqual(u, { count: 1, open: 1, cash_uzs: x.cash_uzs, cash_usd: x.cash_usd, card: x.card, bank: x.bank });

  // Сверили ровно по ожидаемому — проведено столько, сколько «Остатки» показывали несверенным.
  finShiftReconcile(db, { shift_id: sh.id, close: true, counted_uzs: x.uzs, counted_usd: x.usd }, FIN);
  const e = live(db, sh.id);
  assert.equal(net(e, 'cash'), u.cash_uzs);
  assert.equal(net(e, 'cash', 'USD'), u.cash_usd);
  assert.equal(net(e, 'card'), u.card);
  assert.equal(net(e, 'bank'), u.bank);
  assert.deepEqual(unreconciledShifts(db, today(db)), { count: 0, open: 0, cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 });
});
const round = (v) => Math.round(v * 100) / 100;

// «Остатки денег» и заметка отчётов «Не сверены смены» — одно правило: открытая
// смена, в которой ещё нет ни оплат, ни движений, денег не держит — она не
// «несверенная». Иначе «Остатки» говорили бы о несверенной смене, а отчёт — нет.
test('«Остатки денег»: открытая смена без оплат и движений — не несверенная, как в заметке отчётов', () => {
  const db = seed();
  const t = today(db);
  const pendingNote = () => finReport(db, { kind: 'balances', from: t, to: t }, FIN).notes.find((n) => n.key.startsWith('Не сверены смены'));
  const s = ensureOpenShift(db, CASHIER);   // кассир открыл экран и ничего не принял
  assert.deepEqual(unreconciledShifts(db, t), { count: 0, open: 0, cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 });
  assert.equal(pendingNote(), undefined, 'отчёт её тоже не называет');
  pay(db, 10000);                           // первая оплата — деньги смены ещё не проведены
  assert.equal(openShift(db).id, s.id);
  const u = unreconciledShifts(db, t);
  assert.deepEqual(u, { count: 1, open: 1, cash_uzs: 10000, cash_usd: 0, card: 0, bank: 0 });
  assert.equal(pendingNote().vars.n, u.count, '«Остатки» и отчёт — одно число');
  db.close();
});

// ---- остаток через несколько смен ---------------------------------------------------

test('остаток на размен через три смены: Касса растёт ровно на принятые деньги', () => {
  const db = seed();
  pay(db, 1000000);
  const a = openShift(db);
  finShiftReconcile(db, { shift_id: a.id, close: true, counted_uzs: 1000000, counted_usd: 0, carry_uzs: 300000 }, FIN);
  pay(db, 500000);
  const b = openShift(db);
  assert.notEqual(b.id, a.id);
  assert.equal(b.opening_float, 300000, 'остаток a — старт b');
  assert.equal(shiftRow(db, a.id).carried_to_shift_id, b.id);
  finShiftReconcile(db, { shift_id: b.id, close: true, counted_uzs: 800000, counted_usd: 0, carry_uzs: 100000 }, FIN);
  pay(db, 200000);
  const c = openShift(db);
  assert.equal(c.opening_float, 100000);
  move(db, 'out', 250000, 'Инкассация');
  finShiftReconcile(db, { shift_id: c.id, close: true, counted_uzs: 50000, counted_usd: 0, carry_uzs: 50000 }, FIN);

  assert.equal(net(live(db, a.id), 'cash'), 1000000);
  assert.equal(net(live(db, b.id), 'cash'), 500000);
  assert.equal(net(live(db, c.id), 'cash'), 50000 - 100000 + 250000);
  const all = db.prepare("SELECT * FROM fin_entries WHERE voided_at IS NULL AND kind = 'shift'").all();
  assert.equal(net(all, 'cash'), 1700000, 'принято 1 700 000 — столько и в Кассе (250 000 инкассации тоже Касса)');
});

test('повторная сверка с другим остатком после сверки следующей смены — отказ; с тем же — можно', () => {
  const db = seed();
  pay(db, 1000000);
  const a = openShift(db);
  finShiftReconcile(db, { shift_id: a.id, close: true, counted_uzs: 1000000, counted_usd: 0, carry_uzs: 300000 }, FIN);
  pay(db, 500000);
  const b = openShift(db);
  finShiftReconcile(db, { shift_id: b.id, close: true, counted_uzs: 800000, counted_usd: 0 }, FIN);
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: a.id, counted_uzs: 1000000, counted_usd: 0, carry_uzs: 200000 }, FIN)),
    [400, 'Следующая смена уже сверена: остаток менять нельзя.']);
  assert.equal(shiftRow(db, a.id).carry_uzs, 300000, 'ничего не поменялось');
  assert.equal(shiftRow(db, b.id).opening_float, 300000);
  finShiftReconcile(db, { shift_id: a.id, counted_uzs: 999000, counted_usd: 0, carry_uzs: 300000 }, FIN);
  assert.equal(net(live(db, a.id), 'cash'), 999000);
  const g = finShiftGet(db, { shift_id: a.id }, FIN);
  assert.equal(g.carry_locked, true);
});

test('повторная сверка отменяет прежние проводки и проводит заново', () => {
  const db = seed();
  pay(db, 400000);
  pay(db, 100000, 'card');
  const s = openShift(db);
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 390000, counted_usd: 0, card: 100000 }, FIN);
  const first = live(db, s.id);
  finShiftReconcile(db, { shift_id: s.id, counted_uzs: 400000, counted_usd: 0, card: 99000, note: 'исправлено' }, FIN);
  const second = live(db, s.id);
  const voided = db.prepare('SELECT * FROM fin_entries WHERE shift_id = ? AND voided_at IS NOT NULL').all(s.id);
  assert.deepEqual(voided.map((x) => x.id), first.map((x) => x.id));
  assert.ok(voided.every((x) => x.voided_by === FIN.id && x.void_reason));
  assert.equal(net(second, 'cash'), 400000);
  assert.equal(net(second, 'card'), 99000);
  assert.equal(shiftRow(db, s.id).recon_note, 'исправлено');
});

// ---- «Сверить» и «Закрыть и сверить» -------------------------------------------------

test('«Сверить» открытую смену — «Сначала закройте смену.»', () => {
  const db = seed();
  pay(db, 100000);
  const s = openShift(db);
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: s.id, counted_uzs: 100000, counted_usd: 0 }, FIN)),
    [400, 'Сначала закройте смену.']);
  assert.equal(shiftRow(db, s.id).status, 'open');
  assert.equal(live(db, s.id).length, 0);
});

for (const [what, act] of [
  ['cash_move', (db) => cashMove(db, { kind: 'in', amount: 1000, category_id: cat(db, 'Прочие поступления') }, CASHIER).movement.shift_id],
  ['shift_report', (db) => shiftReport(db, {}, CASHIER).shift.id],
  ['оплата', (db) => { pay(db, 5000); return db.prepare('SELECT shift_id FROM payments ORDER BY id DESC LIMIT 1').get().shift_id; }],
]) {
  test('после «Закрыть и сверить» ' + what + ' открывает новую смену', () => {
    const db = seed();
    pay(db, 100000);
    const s = openShift(db);
    finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 100000, counted_usd: 0, carry_uzs: 20000 }, FIN);
    const id = act(db);
    assert.notEqual(id, s.id);
    const n = shiftRow(db, id);
    assert.equal(n.status, 'open');
    assert.equal(n.opening_float, 20000);
  });
}

test('закрытая смена не меняется: возврат её оплаты ложится в новую смену', () => {
  const db = seed();
  const p = pay(db, 300000);
  const s = openShift(db);
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 300000, counted_usd: 0 }, FIN);
  const before = finShiftGet(db, { shift_id: s.id }, FIN);
  refundPayment(db, { payment_id: p, amount: 50000, reason: 'тест' }, CASHIER);
  move(db, 'in', 1000, 'Прочие поступления');
  const after = finShiftGet(db, { shift_id: s.id }, FIN);
  assert.deepEqual(after.expected, before.expected);
  assert.deepEqual(after.entries, before.entries);
  const refund = db.prepare('SELECT shift_id FROM payments WHERE amount < 0').get();
  assert.notEqual(refund.shift_id, s.id);
});

// ---- ждущая сверки смена и новая смена в том же ящике ----------------------------------

test('смена, закрытая в полночь: «Сверить», красная строка про новую смену, остаток — сразу в неё', () => {
  const db = seed({ start: 'yesterday' });
  const old = yesterdayShift(db);
  payInto(db, old, 600000);
  pay(db, 70000);                       // закрывает вчерашнюю, открывает сегодняшнюю
  const now = openShift(db);
  assert.equal(shiftRow(db, old).recon_status, 'pending');
  const g = finShiftGet(db, { shift_id: old }, FIN);
  assert.equal(g.shift.status, 'pending');
  assert.equal(g.shift.day, yesterday(db));
  assert.deepEqual(g.newer_cash, { uzs: 70000, usd: 0 });
  assert.equal(g.next_shift.id, now.id);

  finShiftReconcile(db, { shift_id: old, counted_uzs: 600000, counted_usd: 0, carry_uzs: 40000 }, FIN);
  assert.ok(live(db, old).every((e) => e.day === yesterday(db)), 'проводки — рабочим днём смены');
  assert.equal(shiftRow(db, now.id).opening_float, 40000, 'остаток сразу стал стартом открытой смены');
  assert.equal(shiftRow(db, old).carried_to_shift_id, now.id);
});

test('остаток в закрытую, не сверенную следующую смену сдвигает её ожидаемое', () => {
  const db = seed({ start: 'yesterday' });
  const old = yesterdayShift(db);
  payInto(db, old, 600000);
  pay(db, 70000);
  const now = openShift(db);
  closeCashShift(db, { shift_id: now.id, counted_amount: 70000 }, CASHIER);
  finShiftReconcile(db, { shift_id: old, counted_uzs: 600000, counted_usd: 0, carry_uzs: 40000 }, FIN);
  const n = shiftRow(db, now.id);
  assert.equal(n.opening_float, 40000);
  assert.equal(n.expected_amount, 110000);
  assert.equal(finShiftGet(db, { shift_id: now.id }, FIN).expected.uzs, 110000);
});

// ---- список -------------------------------------------------------------------------

test('список: закрытые close_cash_shift, полночью и предыдущей версией; открытые; от даты начала', () => {
  const db = seed({ start: 'yesterday' });
  // до даты начала — не видна
  db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at, closed_at)
              VALUES (1, 0, 'closed', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-5 day')), strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-4 day')))`).run();
  const midnight = yesterdayShift(db, 1, 5);
  payInto(db, midnight, 1000);
  autoCloseStaleShifts(db);
  // закрыта предыдущей версией: recon_status NULL. Свой кассир: смену кассира 5 ниже
  // сверяют, а старшую несверенную смену кассира сверяют первой (ревью FIN_SHIFT_V1, C1).
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (6, 'k3', 'x', 'Кассир Третий', 'cashier')").run();
  const v120 = db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at, closed_at, counted_amount, expected_amount, over_short)
              VALUES (6, 0, 'closed', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')), strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day', '+1 hour')), 2000, 2000, 0)`).run().lastInsertRowid;
  payInto(db, v120, 2000);
  db.prepare('UPDATE payments SET cashier_id = 6 WHERE shift_id = ?').run(v120);
  pay(db, 3000);
  const byButton = openShift(db);
  closeCashShift(db, { shift_id: byButton.id, counted_amount: 3000 }, CASHIER);
  pay(db, 4000, 'card');
  const open = openShift(db);
  pay(db, 9000, 'cash', CASHIER2);
  const sec = openShift(db, 5);
  finShiftReconcile(db, { shift_id: sec.id, close: true, counted_uzs: 9000, counted_usd: 0 }, FIN);

  const l = finShiftsList(db, {}, FIN);
  assert.equal(l.start_day, yesterday(db));
  const st = Object.fromEntries(l.shifts.map((s) => [s.id, s.status]));
  assert.deepEqual(st, { [midnight]: 'pending', [v120]: 'pending', [byButton.id]: 'pending', [open.id]: 'open', [sec.id]: 'confirmed' });
  const row = (id) => l.shifts.find((s) => s.id === id);
  assert.deepEqual(row(open.id).expected, { uzs: 0, usd: 0, cash_uzs: 0, cash_usd: 0, card: 4000, acquiring: 0, transfer: 0, bank: 0, opening_float: 0 });
  assert.equal(row(midnight).expected.uzs, 1005);
  assert.equal(row(midnight).cashier_name, 'Кассир Тестов');
  assert.equal(row(sec.id).reconciled_by_name, 'Финансист Тестов');
  assert.equal(row(sec.id).counted_uzs, 9000);
  assert.equal(row(open.id).counted_uzs, null);
  assert.deepEqual(l.summary, { open: 1, pending: 3, confirmed: 1, empty: 0 });
  // свежие сверху
  assert.equal(l.shifts[0].day, today(db));
  // период
  assert.deepEqual(finShiftsList(db, { from: today(db) }, FIN).shifts.map((s) => s.id).sort(),
    [byButton.id, open.id, sec.id].sort());
  assert.deepEqual(finShiftsList(db, { to: yesterday(db) }, FIN).shifts.map((s) => s.id).sort(), [midnight, v120].sort());
  assert.equal(err(() => finShiftsList(db, { from: '24.12.2026' }, FIN))[0], 400);
  // смену до даты начала не сверяют
  const early = db.prepare('SELECT id FROM cash_shifts ORDER BY id LIMIT 1').get().id;
  assert.match(err(() => finShiftReconcile(db, { shift_id: early, counted_uzs: 0, counted_usd: 0 }, FIN))[1], /раньше даты начала/);

  const u = unreconciledShifts(db, l.start_day);
  assert.equal(u.count, 4);
  assert.equal(u.open, 1);
  assert.equal(u.card, 4000);
  assert.equal(u.cash_uzs, 1000 + 2000 + 3000, 'без старта полуночной смены');
});

test('пустая закрытая смена сверяется сама: посчитано = старт, ничего не проведено, старт уходит дальше', () => {
  const db = seed({ start: 'yesterday' });
  pay(db, 500000);
  const a = openShift(db);
  finShiftReconcile(db, { shift_id: a.id, close: true, counted_uzs: 500000, counted_usd: 0, carry_uzs: 80000 }, FIN);
  const b = ensureOpenShift(db, CASHIER);             // кассир открыл экран и ничего не сделал
  assert.equal(b.opening_float, 80000);
  closeCashShift(db, { shift_id: b.id, counted_amount: 80000 }, CASHIER);
  const c = ensureOpenShift(db, CASHIER);             // b ещё не сверена — старт c пока 0
  assert.equal(c.opening_float, 0);

  const l = finShiftsList(db, {}, FIN);
  const rb = l.shifts.find((s) => s.id === b.id);
  assert.equal(rb.status, 'empty');
  assert.equal(rb.counted_uzs, 80000);
  assert.equal(rb.carry_uzs, 80000);
  assert.equal(rb.reconciled_by, null);
  assert.equal(live(db, b.id).length, 0);
  assert.equal(shiftRow(db, c.id).opening_float, 80000, 'старт пустой смены ушёл в следующую');
  assert.equal(l.summary.empty, 1);
});

// ---- проверки ввода ------------------------------------------------------------------

test('ввод: доллары целые, остаток не больше посчитанного, суммы — числа', () => {
  const db = seed();
  pay(db, 100000);
  const s = openShift(db);
  const base = { shift_id: s.id, close: true, counted_uzs: 100000, counted_usd: 0 };
  const bad = [
    { counted_usd: 1.5 }, { counted_usd: -1 }, { counted_uzs: -1 }, { counted_uzs: 10.005 }, { counted_uzs: '100000' },
    { carry_uzs: 100001 }, { carry_uzs: -5 }, { card: 'x' }, { shift_id: 0 },
  ];
  for (const b of bad) assert.equal(err(() => finShiftReconcile(db, { ...base, ...b }, FIN))[0], 400, JSON.stringify(b));
  assert.equal(err(() => finShiftReconcile(db, { ...base, shift_id: 99999 }, FIN))[0], 404);
  assert.equal(shiftRow(db, s.id).status, 'open', 'отказ ничего не закрыл');
});

test('доллары в смене без курса — отказ с подсказкой; сумовая смена сверяется и без курса', () => {
  const db = seed({ rate: null });
  pay(db, 100000);
  const s = openShift(db);
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 100000, counted_usd: 0 }, FIN);
  assert.equal(live(db, s.id)[0].rate, null);
  move(db, 'in', 10, 'Прочие поступления', 'USD');
  const n = openShift(db);
  const e = err(() => finShiftReconcile(db, { shift_id: n.id, close: true, counted_uzs: 0, counted_usd: 10 }, FIN));
  assert.equal(e[0], 400);
  assert.match(e[1], /^Нет курса доллара на \d\d\.\d\d\.\d{4} — задайте его на вкладке «Курс доллара»\.$/);
  assert.equal(shiftRow(db, n.id).status, 'open', 'отказ откатил и закрытие');
});

// ---- порядок сверки: старшая смена кассира — первой ------------------------------------

const cashPosted = (db) => net(db.prepare('SELECT * FROM fin_entries WHERE voided_at IS NULL').all(), 'cash');

test('новую смену не сверить, пока у кассира не сверена старшая: её деньги в том же ящике', () => {
  const db = seed({ start: 'yesterday' });
  const old = yesterdayShift(db);
  payInto(db, old, 600000);                       // вчерашние деньги ещё в ящике
  pay(db, 70000);                                 // сегодня: вчерашняя закрылась, открылась новая
  const cur = openShift(db);
  const refuse = [400, `Сначала сверьте смену №${old} — её деньги в том же ящике.`];
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: cur.id, close: true, counted_uzs: 670000, counted_usd: 0 }, FIN)), refuse);
  assert.equal(shiftRow(db, cur.id).status, 'open', 'отказ ничего не закрыл');
  assert.equal(live(db, cur.id).length, 0);
  const l = finShiftsList(db, {}, FIN);
  assert.equal(l.shifts.find((r) => r.id === cur.id).blocked_by, old, 'строка говорит, какую смену сверить первой');
  assert.equal(l.shifts.find((r) => r.id === old).blocked_by, null);
  assert.equal(finShiftGet(db, { shift_id: cur.id }, FIN).shift.blocked_by, old);

  // по порядку: старшая (без денег новой смены), потом новая — Касса = принятые деньги
  assert.deepEqual(finShiftGet(db, { shift_id: old }, FIN).newer_cash, { uzs: 70000, usd: 0 });
  finShiftReconcile(db, { shift_id: old, counted_uzs: 600000, counted_usd: 0 }, FIN);
  finShiftReconcile(db, { shift_id: cur.id, close: true, counted_uzs: 70000, counted_usd: 0 }, FIN);
  assert.equal(cashPosted(db), 670000);
});

test('пустая старшая смена не мешает: сверяется сама в той же транзакции', () => {
  const db = seed({ start: 'yesterday' });
  yesterdayShift(db);                             // открыли экран вчера, ничего не приняли
  pay(db, 70000);
  const cur = openShift(db);
  finShiftReconcile(db, { shift_id: cur.id, close: true, counted_uzs: 70000, counted_usd: 0 }, FIN);
  assert.equal(shiftRow(db, cur.id).recon_status, 'confirmed');
  // другой кассир со своей несверенной сменой не мешает
  const db2 = seed({ start: 'yesterday' });
  const other = yesterdayShift(db2, 5);
  payInto(db2, other, 1000);
  autoCloseStaleShifts(db2);
  pay(db2, 5000);
  finShiftReconcile(db2, { shift_id: openShift(db2).id, close: true, counted_uzs: 5000, counted_usd: 0 }, FIN);
});

// ---- окно устарело -------------------------------------------------------------------------

test('пока окно было открыто, пришла оплата — отказ 409, ничего не проведено', () => {
  const db = seed();
  pay(db, 100000);
  const s = openShift(db);
  const shown = finShiftGet(db, { shift_id: s.id }, FIN).expected;
  pay(db, 50000);                                 // кассир на другом планшете
  const args = { shift_id: s.id, close: true, counted_uzs: 100000, counted_usd: 0, expected: shown };
  assert.deepEqual(err(() => finShiftReconcile(db, args, FIN)),
    [409, 'Пока окно было открыто, в смене появились новые оплаты — откройте её заново.']);
  assert.equal(shiftRow(db, s.id).status, 'open');
  assert.equal(live(db, s.id).length, 0);
  // окно прислало не то, что показывало, — тоже «откройте заново»
  for (const bad of ['x', 5, { ...shown, card: 'x' }, { uzs: shown.uzs }]) {
    assert.equal(err(() => finShiftReconcile(db, { ...args, expected: bad }, FIN))[0], 409, JSON.stringify(bad));
  }
  const fresh = finShiftGet(db, { shift_id: s.id }, FIN).expected;
  finShiftReconcile(db, { ...args, counted_uzs: 150000, expected: fresh }, FIN);
  assert.equal(shiftRow(db, s.id).over_short, 0);
});

// ---- остаток на размен не теряется и не удваивается -------------------------------------------

test('смену после сверки открыла предыдущая версия (откат) со стартом 0 — остаток ставится в неё', () => {
  const db = seed();
  pay(db, 1000000);
  const a = openShift(db);
  finShiftReconcile(db, { shift_id: a.id, close: true, counted_uzs: 1000000, counted_usd: 0, carry_uzs: 300000 }, FIN);
  // 1.2.0's own SQL (bc7634c cashier.js), the previous version on this DB
  const b = db.prepare(`
        INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
        VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)')
      `).run(1).lastInsertRowid;
  payInto(db, b, 200000);
  const g = finShiftGet(db, { shift_id: b }, FIN);
  assert.equal(g.expected.opening_float, 300000);
  assert.equal(g.expected.uzs, 500000);
  assert.equal(shiftRow(db, a.id).carried_to_shift_id, b);
  finShiftReconcile(db, { shift_id: b, close: true, counted_uzs: 500000, counted_usd: 0, expected: g.expected }, FIN);
  assert.equal(cashPosted(db), 1200000, 'Касса = принятые деньги, остаток не удвоен');
  assert.equal(shiftRow(db, b).over_short, 0);
});

// ---- пустые смены -------------------------------------------------------------------------------

test('«пустая» смена с настоящим пересчётом (недостача) сама не сверяется — ждёт сверки', () => {
  const db = seed();
  pay(db, 500000);
  const a = openShift(db);
  finShiftReconcile(db, { shift_id: a.id, close: true, counted_uzs: 500000, counted_usd: 0, carry_uzs: 80000 }, FIN);
  const b = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: b.id, counted_amount: 50000, notes: 'не хватает' }, CASHIER);
  ensureOpenShift(db, CASHIER);
  const l = finShiftsList(db, {}, FIN);
  assert.equal(l.shifts.find((r) => r.id === b.id).status, 'pending');
  const rb = shiftRow(db, b.id);
  assert.deepEqual([rb.counted_amount, rb.over_short, rb.recon_status], [50000, -30000, 'pending']);
});

test('сверенная сама пустая смена не запирает остаток: старт и остаток идут дальше по цепочке', () => {
  const db = seed({ start: 'yesterday' });
  const s1 = yesterdayShift(db);
  payInto(db, s1, 500000);
  autoCloseStaleShifts(db);
  finShiftReconcile(db, { shift_id: s1, counted_uzs: 500000, counted_usd: 0, carry_uzs: 80000 }, FIN);
  const s2 = ensureOpenShift(db, CASHIER);           // ничего не приняли
  assert.equal(s2.opening_float, 80000);
  closeCashShift(db, { shift_id: s2.id, counted_amount: 80000 }, CASHIER);
  const s3 = ensureOpenShift(db, CASHIER);
  finShiftsList(db, {}, FIN);
  assert.equal(shiftRow(db, s2.id).recon_status, 'confirmed');
  assert.equal(shiftRow(db, s3.id).opening_float, 80000);
  assert.equal(finShiftGet(db, { shift_id: s1 }, FIN).carry_locked, false, 'пустую сверил не человек — остаток не заперт');

  finShiftReconcile(db, { shift_id: s1, counted_uzs: 500000, counted_usd: 0, carry_uzs: 50000 }, FIN);
  const r2 = shiftRow(db, s2.id);
  assert.deepEqual([r2.opening_float, r2.counted_amount, r2.carry_uzs, r2.recon_status, r2.reconciled_by], [50000, 50000, 50000, 'confirmed', null]);
  assert.equal(shiftRow(db, s3.id).opening_float, 50000, 'и дальше по цепочке');

  // за пустой — смена, которую сверил человек: менять остаток нельзя
  pay(db, 10000);
  finShiftReconcile(db, { shift_id: s3.id, close: true, counted_uzs: 60000, counted_usd: 0 }, FIN);
  assert.equal(finShiftGet(db, { shift_id: s1 }, FIN).carry_locked, true);
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: s1, counted_uzs: 500000, counted_usd: 0, carry_uzs: 40000 }, FIN)),
    [400, 'Следующая смена уже сверена: остаток менять нельзя.']);
  assert.equal(shiftRow(db, s2.id).opening_float, 50000, 'отказ ничего не сдвинул');
});

// ---- аргументы ----------------------------------------------------------------------------------

test('close — только true; примечание — только строка', () => {
  const db = seed();
  pay(db, 1000);
  const s = openShift(db);
  assert.deepEqual(err(() => finShiftReconcile(db, { shift_id: s.id, close: 'false', counted_uzs: 1000, counted_usd: 0 }, FIN)),
    [400, 'Сначала закройте смену.']);
  assert.equal(shiftRow(db, s.id).status, 'open');
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 1000, counted_usd: 0, note: { a: 1 } }, FIN);
  assert.equal(shiftRow(db, s.id).recon_note, '');
  finShiftReconcile(db, { shift_id: s.id, counted_uzs: 1000, counted_usd: 0, note: 12 }, FIN);
  assert.equal(shiftRow(db, s.id).recon_note, '');
});

// ---- список: период по умолчанию, скорость ------------------------------------------------------------

const daysAgoShift = (db, days, uid = 1) => db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at, closed_at, recon_status)
     VALUES (?, 0, 'closed', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', ?)), strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', ?)), 'pending')`)
  .run(uid, '-' + days + ' day', '-' + (days - 0.5) + ' day').lastInsertRowid;

test('список по умолчанию — с 31 дня назад (не раньше даты начала)', () => {
  const db = seed({ start: null });
  const ago = (n) => db.prepare("SELECT date('now', 'localtime', ?) d").get('-' + n + ' day').d;
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(ago(60));
  const far = daysAgoShift(db, 40);
  payInto(db, far, 1000);
  const near = daysAgoShift(db, 10);
  payInto(db, near, 1000);
  const l = finShiftsList(db, {}, FIN);
  assert.equal(l.from, ago(31));
  assert.deepEqual(l.shifts.map((r) => r.id), [near]);
  assert.deepEqual(finShiftsList(db, { from: ago(60) }, FIN).shifts.map((r) => r.id).sort(), [far, near].sort());
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(ago(5));
  assert.equal(finShiftsList(db, {}, FIN).from, ago(5), 'дата начала — нижняя граница');
});

test('скорость: 900 смен по 30 оплат — список за всё время быстро (индексы payments.shift_id, deposit_number)', () => {
  const db = seed({ start: null, rate: null });
  db.prepare("UPDATE fin_settings SET start_day = date('now', 'localtime', '-320 day') WHERE id = 1").run();
  const insI = db.prepare("INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status) VALUES (?, 10, 1000, 1000, 1000, 'paid')");
  const insP = db.prepare('INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id) VALUES (?, 1000, ?, 1, ?)');
  const insD = db.prepare("INSERT INTO patient_deposits (patient_id, amount, method, status, deposit_number) VALUES (10, 1000, 'cash', 'received', ?)");
  db.transaction(() => {
    for (let i = 0; i < 900; i++) {
      const sid = daysAgoShift(db, Math.floor(i / 3) + 1, i % 3 === 1 ? 5 : 1);
      for (let j = 0; j < 30; j++) insP.run(insI.run('INV-P-' + i + '-' + j).lastInsertRowid, j % 3 ? 'cash' : 'card', sid);
    }
    for (let k = 0; k < 1800; k++) insD.run('DEP-P-' + k);
  })();
  const t0 = Date.now();
  const l = finShiftsList(db, { from: db.prepare("SELECT date('now', 'localtime', '-320 day') d").get().d }, FIN);
  const ms = Date.now() - t0;
  assert.equal(l.shifts.length, 900);
  // с индексами — около 0,4 с на 1000 сменах, без них — около 5 с; граница с запасом на нагрузку
  assert.ok(ms < 2500, 'список за всё время: ' + ms + ' мс');
  const plan = (sql) => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((r) => r.detail).join(' | ');
  assert.match(plan('SELECT * FROM payments WHERE shift_id = 1'), /idx_payments_shift/);
  assert.match(plan("SELECT * FROM patient_deposits WHERE deposit_number = 'DEP-1'"), /idx_patient_deposits_number/);
});

// ---- удаление сотрудника ----------------------------------------------------------------------------------

test('финансиста, сверявшего смены, удалить нельзя: 409 с объяснением, а не 500', () => {
  const db = seed();
  db.prepare("INSERT INTO patient_deposits (patient_id, amount, method, status) VALUES (10, 50000, 'cash', 'received')").run();
  const inv = invoice(db, 30000);
  recordPayment(db, { invoice_id: inv, amount: 30000, method: 'wallet' }, CASHIER);   // смена без проводок
  const s = openShift(db);
  finShiftReconcile(db, { shift_id: s.id, close: true, counted_uzs: 0, counted_usd: 0 }, FIN);
  assert.equal(live(db, s.id).length, 0);
  const g = staffDeleteGuard(db, db.prepare('SELECT * FROM users WHERE id = 4').get(), { id: 2, role: 'admin' });
  assert.equal(g.ok, false);
  assert.equal(g.status, 409);
  assert.ok(g.blocking.some((b) => b.table === 'cash_shifts'));
});

// ---- отказы без чисел — ключи словаря: окно показывает их по-английски и по-узбекски --------

test('отказы сверки без чисел в тексте есть в словаре буква в букву (en и uz)', () => {
  const db = seed();
  pay(db, 100000);
  const s = openShift(db);
  const base = { shift_id: s.id, close: true, counted_uzs: 100000, counted_usd: 0 };
  const msgs = [
    ...[{ counted_uzs: -1 }, { counted_usd: 1.5 }, { counted_usd: 100001 }, { carry_uzs: -5 }, { card: 'x' }, { acquiring: 'x' },
      { transfer: 'x' }, { shift_id: 0 }, { shift_id: 99999 }, { close: false }, { carry_uzs: 100001 },
      { expected: { uzs: 1, usd: 0, card: 0, acquiring: 0, transfer: 0 } }]
      .map((b) => err(() => finShiftReconcile(db, { ...base, ...b }, FIN))[1]),
    err(() => finShiftsList(db, { from: 'x' }, FIN))[1],
    err(() => finShiftsList(db, { to: 'x' }, FIN))[1],
  ];
  for (const m of msgs) assert.ok(STRINGS[m] && STRINGS[m].en && STRINGS[m].uz, 'нет перевода: ' + m);
  assert.equal(new Set(msgs).size, msgs.length, 'каждый отказ — свой текст');
});
