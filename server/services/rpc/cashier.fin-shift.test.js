// FIN_SHIFT_V1 — касса под сверку смен (спека §5 «Closing», §3 «Till статьи»).
//
//   • каждое закрытие смены пишет recon_status = 'pending';
//   • «Внести» / «Изъять», X-отчёт и оплата не отказывают «Нет открытой смены»:
//     вчерашняя смена закрывается, своя открывается (и после полуночи движение
//     ложится в новую смену, а не во вчерашнюю);
//   • новая смена берёт остаток на размен последней сверенной смены кассира;
//   • cash_move принимает статью (category_id), а старый экран из кэша — текст.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment } from './billing.js';
import {
  autoCloseStaleShifts, closeCashShift, ensureOpenShift, cashMove, shiftReport, cashShiftSummary, tillCategories, openCashShift,
} from './cashier.js';
import { categoryIdByCode } from '../finance/ledger.js';
import { tillCategoryFor } from '../finance/till-map.js';

const CASHIER = { id: 1, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
const ADMIN = { id: 2, role: 'admin', extra_roles: [] };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (2,'a','x','Админ Тестов','admin')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (3,'r','x','Регистратор Тестов','registrar')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  return db;
}
const invoice = (db, total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + Math.random(), total, total).lastInsertRowid;
// Смена, открытая вчера и не закрытая (сервер был выключен в полночь).
const yesterdayShift = (db, float = 0) => db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at)
     VALUES (1, ?, 'open', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')))`).run(float).lastInsertRowid;
const shiftRow = (db, id) => db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(id);
const openOf = (db, uid = 1) => db.prepare("SELECT * FROM cash_shifts WHERE cashier_id = ? AND status = 'open'").all(uid);

// ---- закрытие ------------------------------------------------------------------

test('закрытие в полночь пишет «ждёт сверки», посчитано = ожидалось (это читает 1.2.0)', () => {
  const db = seed();
  const id = yesterdayShift(db, 40000);
  autoCloseStaleShifts(db);
  const s = shiftRow(db, id);
  assert.equal(s.status, 'closed');
  assert.equal(s.recon_status, 'pending');
  assert.equal(s.counted_amount, 40000);
  assert.equal(s.expected_amount, 40000);
  assert.equal(s.over_short, 0);
});

test('close_cash_shift пишет «ждёт сверки»', () => {
  const db = seed();
  const s = ensureOpenShift(db, CASHIER);
  const r = closeCashShift(db, { shift_id: s.id, counted_amount: 0 }, CASHIER);
  assert.equal(r.shift.recon_status, 'pending');
});

// ---- «Нет открытой смены» больше нет ---------------------------------------------

test('cash_move без открытой смены открывает её сам', () => {
  const db = seed();
  assert.equal(openOf(db).length, 0);
  const r = cashMove(db, { kind: 'in', amount: 1000, article: 'Прочее' }, CASHIER);
  const open = openOf(db);
  assert.equal(open.length, 1);
  assert.equal(r.movement.shift_id, open[0].id);
});

test('cash_move после полуночи ложится в новую смену, вчерашняя закрыта и ждёт сверки', () => {
  const db = seed();
  const old = yesterdayShift(db);
  const r = cashMove(db, { kind: 'in', amount: 5000, article: 'Прочее' }, CASHIER);
  assert.notEqual(r.movement.shift_id, old);
  assert.equal(shiftRow(db, old).status, 'closed');
  assert.equal(shiftRow(db, old).recon_status, 'pending');
  assert.equal(shiftRow(db, r.movement.shift_id).status, 'open');
});

test('X-отчёт без открытой смены открывает её; после полуночи — новую', () => {
  const db = seed();
  const old = yesterdayShift(db);
  const rep = shiftReport(db, {}, CASHIER);
  assert.notEqual(rep.shift.id, old);
  assert.equal(rep.shift.status, 'open');
  assert.equal(shiftRow(db, old).status, 'closed');
});

test('оплата после полуночи — в новую смену', () => {
  const db = seed();
  const old = yesterdayShift(db);
  recordPayment(db, { invoice_id: invoice(db, 100000), amount: 100000, method: 'cash' }, CASHIER);
  const p = db.prepare('SELECT shift_id FROM payments').get();
  assert.notEqual(p.shift_id, old);
  assert.equal(shiftRow(db, p.shift_id).status, 'open');
});

// ---- статья движения -------------------------------------------------------------

test('cash_move со статьёй: category_id и article = имя статьи (его читает 1.2.0)', () => {
  const db = seed();
  const id = db.prepare("SELECT id FROM fin_categories WHERE name = 'Хозяйственные товары'").get().id;
  cashMove(db, { kind: 'in', amount: 100000, article: 'Прочее' }, CASHIER);
  const r = cashMove(db, { kind: 'out', amount: 20000, category_id: id, note: 'Мыло' }, CASHIER);
  assert.equal(r.movement.category_id, id);
  assert.equal(r.movement.article, 'Хозяйственные товары');
  assert.equal(r.movement.note, 'Мыло');
  // переименованная статья пишет новое имя
  db.prepare("UPDATE fin_categories SET name = 'Хозтовары' WHERE id = ?").run(id);
  assert.equal(cashMove(db, { kind: 'out', amount: 1000, category_id: id, article: 'что угодно' }, CASHIER).movement.article, 'Хозтовары');
});

test('cash_move со статьёй: только активная и отмеченная для этой стороны', () => {
  const db = seed();
  cashMove(db, { kind: 'in', amount: 100000, article: 'Прочее' }, CASHIER);
  const byName = (n) => db.prepare('SELECT id FROM fin_categories WHERE name = ?').get(n).id;
  const rent = byName('Аренда');                        // только «Изъять»
  assert.throws(() => cashMove(db, { kind: 'in', amount: 1000, category_id: rent }, CASHIER), /«Внести»/);
  const sponsor = byName('Спонсорская помощь');          // только «Внести»
  assert.throws(() => cashMove(db, { kind: 'out', amount: 1000, category_id: sponsor }, CASHIER), /«Изъять»/);
  const salary = categoryIdByCode(db, 'payout_salary');  // зарплата — в «Финансах», не из кассы
  assert.throws(() => cashMove(db, { kind: 'out', amount: 1000, category_id: salary }, CASHIER), /«Изъять»/);
  db.prepare('UPDATE fin_categories SET active = 0 WHERE id = ?').run(rent);
  assert.throws(() => cashMove(db, { kind: 'out', amount: 1000, category_id: rent }, CASHIER), /отключена/);
  assert.throws(() => cashMove(db, { kind: 'out', amount: 1000, category_id: 99999 }, CASHIER), /не найдена/);
  assert.throws(() => cashMove(db, { kind: 'out', amount: 1000, category_id: 'Аренда' }, CASHIER), /статью/i);
  // ни одна попытка ничего не записала
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cash_movements WHERE kind = 'out'").get().n, 0);
});

test('старый экран из кэша: голый article переводится в статью (tillCategoryFor)', () => {
  const db = seed();
  cashMove(db, { kind: 'in', amount: 500000, article: 'Прочее' }, CASHIER);
  const cases = [
    ['out', 'Инкассация', categoryIdByCode(db, 'till_collection')],
    ['out', 'Хозяйственные расходы', tillCategoryFor('Хозяйственные расходы', 'out')],
    ['out', '', tillCategoryFor('', 'out')],
    ['in', 'Аренда помещений', tillCategoryFor('Аренда помещений', 'in')],
  ];
  for (const [kind, article, want] of cases) {
    const r = cashMove(db, { kind, amount: 1000, article }, CASHIER);
    assert.equal(r.movement.category_id, want, `«${article}» (${kind})`);
    assert.equal(r.movement.article, article, 'текст остаётся как прислали');
  }
});

// «Зарплата / аванс» старого экрана — статья «Заработная плата» без сотрудника: такая
// выдача видна в «Движении денег», но не в «Финансы → Зарплата → Выплачено», и
// зарплату выдали бы второй раз. Касса её не принимает ни на какой стороне.
test('старый экран из кэша: «Зарплата / аванс» — отказ «Зарплату выдают в «Финансы → Зарплата».»', () => {
  const db = seed();
  cashMove(db, { kind: 'in', amount: 500000, article: 'Прочее' }, CASHIER);
  const count = () => db.prepare('SELECT COUNT(*) n FROM cash_movements').get().n;
  const before = count();
  for (const [kind, article] of [['out', 'Зарплата / аванс'], ['out', '  Зарплата / аванс '], ['in', 'Зарплата / аванс']]) {
    assert.deepEqual(err(() => cashMove(db, { kind, amount: 1000, article }, CASHIER)),
      [400, 'Зарплату выдают в «Финансы → Зарплата».'], `«${article}» (${kind})`);
  }
  assert.equal(count(), before, 'ничего не записано');
  // соседние старые тексты по-прежнему проходят
  assert.equal(cashMove(db, { kind: 'out', amount: 1000, article: 'Канцелярия' }, CASHIER).movement.category_id,
    tillCategoryFor('Канцелярия', 'out'));
});

// ---- остаток на размен ------------------------------------------------------------

test('новая смена берёт остаток последней сверенной смены — один раз', () => {
  const db = seed();
  const a = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: a.id, counted_amount: 0 }, CASHIER);
  db.prepare("UPDATE cash_shifts SET recon_status = 'confirmed', carry_uzs = 300000 WHERE id = ?").run(a.id);
  const b = ensureOpenShift(db, CASHIER);
  assert.notEqual(b.id, a.id);
  assert.equal(b.opening_float, 300000);
  assert.equal(shiftRow(db, a.id).carried_to_shift_id, b.id);
  // та же смена дальше — остаток не берётся второй раз
  assert.equal(ensureOpenShift(db, CASHIER).id, b.id);
  closeCashShift(db, { shift_id: b.id, counted_amount: 300000 }, CASHIER);
  const c = ensureOpenShift(db, CASHIER);
  assert.equal(c.opening_float, 0, 'смена b не сверена — её остатка ещё нет, а остаток a уже отдан');
});

test('остаток не берётся у сверенной смены, за которой уже есть другая', () => {
  const db = seed();
  const a = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: a.id, counted_amount: 0 }, CASHIER);
  const b = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: b.id, counted_amount: 0 }, CASHIER);
  // a сверена позже, чем открылась b, и её остаток никуда не записан
  db.prepare("UPDATE cash_shifts SET recon_status = 'confirmed', carry_uzs = 70000 WHERE id = ?").run(a.id);
  assert.equal(ensureOpenShift(db, CASHIER).opening_float, 0);
});

// ---- статьи для кассы -------------------------------------------------------------

test('till_categories: активные статьи кассы по сторонам; «Зарплата / аванс» в кассе нет', () => {
  const db = seed();
  const r = tillCategories(db, {}, CASHIER);
  const names = (side) => r[side].map((c) => c.name);
  for (const n of ['Хозяйственные товары', 'Медицинские расходники', 'Коммунальные услуги', 'Аренда', 'Транспорт',
    'Канцтовары', 'Прочие расходы', 'Инкассация', 'Трансфер в казначейство']) {
    assert.ok(names('out').includes(n), 'out: ' + n);
  }
  assert.equal(r.out.length, 9);
  for (const n of ['Аренда помещения (фотограф)', 'Аренда помещения (косметолог)', 'Спонсорская помощь',
    'Продажа ТМЦ / имущества', 'Поступление от партнёра', 'Прочие поступления', 'Размен из казначейства',
    'Возврат подотчётных средств']) {
    assert.ok(names('in').includes(n), 'in: ' + n);
  }
  assert.equal(r.in.length, 8);
  assert.ok(!names('out').some((n) => /Зарплата|Заработная/.test(n)));
  assert.ok(r.out.every((c) => Number.isInteger(c.id) && typeof c.internal === 'boolean'));
  assert.equal(r.out.find((c) => c.name === 'Инкассация').internal, true);
  // отключённая статья пропадает из списка
  db.prepare("UPDATE fin_categories SET active = 0 WHERE name = 'Транспорт'").run();
  assert.ok(!tillCategories(db, {}, CASHIER).out.some((c) => c.name === 'Транспорт'));
  assert.ok(tillCategories(db, {}, ADMIN).out.length > 0);
  assert.throws(() => tillCategories(db, {}, { id: 3, role: 'registrar', extra_roles: [] }), (e) => e.status === 403);
});

test('сводка кассы открывает смену с остатком на размен', () => {
  const db = seed();
  const a = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: a.id, counted_amount: 0 }, CASHIER);
  db.prepare("UPDATE cash_shifts SET recon_status = 'confirmed', carry_uzs = 120000 WHERE id = ?").run(a.id);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.shift.opening_float, 120000);
  assert.equal(s.expected_drawer, 120000);
});

// ---- open_cash_shift и остаток на размен -------------------------------------------

const err = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };
function carried(db, carry) {
  const a = ensureOpenShift(db, CASHIER);
  closeCashShift(db, { shift_id: a.id, counted_amount: carry }, CASHIER);
  db.prepare("UPDATE cash_shifts SET recon_status = 'confirmed', carry_uzs = ? WHERE id = ?").run(carry, a.id);
  return a.id;
}

test('open_cash_shift берёт остаток на размен так же, как автооткрытие', () => {
  const db = seed();
  const a = carried(db, 300000);
  const { shift } = openCashShift(db, {}, CASHIER);
  assert.equal(shift.opening_float, 300000);
  assert.equal(shiftRow(db, a).carried_to_shift_id, shift.id);
});

test('open_cash_shift: вписан другой старт, а в кассе ждёт остаток — отказ; тот же — можно', () => {
  const db = seed();
  const a = carried(db, 300000);
  assert.deepEqual(err(() => openCashShift(db, { opening_float: 0 }, CASHIER)),
    [400, 'В кассе оставлено на размен 300 000 сум — смена открывается с этой суммой.']);
  assert.equal(openOf(db).length, 0, 'отказ ничего не открыл');
  assert.equal(shiftRow(db, a).carried_to_shift_id, null);
  const { shift } = openCashShift(db, { opening_float: 300000 }, CASHIER);
  assert.equal(shift.opening_float, 300000);
  assert.equal(shiftRow(db, a).carried_to_shift_id, shift.id);
});

test('open_cash_shift без ждущего остатка — вписанный старт, как раньше', () => {
  const db = seed();
  carried(db, 0);
  assert.equal(openCashShift(db, { opening_float: 25000 }, CASHIER).shift.opening_float, 25000);
});

test('cash_move: примечание и текст статьи — только строки', () => {
  const db = seed();
  const m = cashMove(db, { kind: 'in', amount: 1000, article: 42, note: { a: 1 } }, CASHIER).movement;
  assert.equal(m.note, '');
  assert.equal(m.article, '');
  assert.equal(m.category_id, tillCategoryFor('', 'in'));
});
