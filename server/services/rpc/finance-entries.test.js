// FIN_LEDGER_V1 — операции «Финансов»: приход, расход, перевод и обмен валют,
// отмена, список и остатки мест. RPC вызываются напрямую на базе в памяти.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { finStartSet, finOpeningsSave, finEntriesList, finEntryCreate, finEntryVoid, finBalances, finCounterparties } from './finance.js';
import { RPC } from './index.js';
import { payrollPayoutCreate } from './payroll.js';   // PAYROLL_V1 — настоящая выплата для отмены
// Дни — от сегодняшнего: дата начала не может быть старше года (fin_start_set),
// и жёсткие даты однажды перестали бы проходить. day(0) — дата начала в тестах,
// за 30 дней до сегодня; day(9) — операция в пределах учёта.
const TODAY = today(openDb(':memory:'));
const day = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') + (n - 30) * 864e5).toISOString().slice(0, 10);

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FIN = { id: 2, role: 'finance', extra_roles: [] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };
const NO_START = 'Сначала задайте дату начала на вкладке «Остатки денег».';
const START = day(0);
const D = day(9);
// id статей посева 116
const HOUSEHOLD = 21, OTHER_IN = 8, RENT = 17, TRADE = 9, SALARY = 41, COLLECTION = 43;

function bare() {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, 'x', ?, ?)");
  u.run(1, 'admin', 'Админ Тестов', 'admin');
  u.run(2, 'fin', 'Финансист Тестов', 'finance');
  u.run(3, 'kassa', 'Кассир Тестов', 'cashier');
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, 12000, 'ofb')").run(day(-1));
  return db;
}
function fresh() {
  const db = bare();
  finStartSet(db, { day: START }, FIN);
  return db;
}
const fail = (fn) => { try { fn(); } catch (e) { return { status: e.status, message: e.message }; } return null; };
const bal = (db) => Object.fromEntries(finBalances(db, {}, FIN).balances.map((b) => [b.account + '_' + b.currency, b.balance]));
const expense = (o = {}) => ({ kind: 'expense', day: D, account: 'cash', currency: 'UZS', amount: 150000, category_id: HOUSEHOLD, ...o });
const income = (o = {}) => ({ kind: 'income', day: D, account: 'cash', currency: 'UZS', amount: 90000, category_id: OTHER_IN, ...o });

// ---- доступ и дата начала ----------------------------------------------------------

const RPCS = {
  fin_entries_list: {}, fin_entry_create: income(), fin_entry_void: { id: 1, reason: 'x' }, fin_balances: {},
};

test('доступ: только администратор и финансист; до даты начала — 400 с подсказкой', () => {
  const db = bare();
  for (const [name, args] of Object.entries(RPCS)) {
    assert.equal(typeof RPC[name], 'function', name + ' зарегистрирован');
    assert.deepEqual(fail(() => RPC[name](db, args, CASHIER)), { status: 403, message: 'Раздел «Финансы» вам не выдан.' }, name);
    assert.deepEqual(fail(() => RPC[name](db, args, FIN)), { status: 400, message: NO_START }, name);
    assert.deepEqual(fail(() => RPC[name](db, args, { id: 3, role: 'cashier', extra_roles: ['finance'] })), { status: 400, message: NO_START }, name + ' доп. роль');
  }
});

// ---- приход и расход ----------------------------------------------------------------

test('расход и приход: направление, вид, автор; курс дня записан и для сумов', () => {
  const db = fresh();
  const r = finEntryCreate(db, expense({ note: 'мыло, бумага', counterparty: 'ООО Пример' }), FIN);
  assert.equal(r.entries.length, 1);
  const e = r.entries[0];
  assert.deepEqual([e.kind, e.direction, e.account, e.currency, e.amount, e.category_id, e.rate, e.day, e.created_by, e.note, e.counterparty],
    ['expense', 'out', 'cash', 'UZS', 150000, HOUSEHOLD, 12000, D, 2, 'мыло, бумага', 'ООО Пример']);
  const i = finEntryCreate(db, income({ account: 'bank' }), ADMIN).entries[0];
  assert.deepEqual([i.kind, i.direction, i.account], ['income', 'in', 'bank']);
  // «приход» на статью расхода — возврат, разрешён (статья без направления)
  assert.equal(finEntryCreate(db, income({ category_id: HOUSEHOLD, amount: 1000 }), FIN).entries[0].direction, 'in');
});

test('расход в долларах: только Касса, целые, курс обязателен; свой курс можно вписать', () => {
  const db = fresh();
  const e = finEntryCreate(db, expense({ currency: 'USD', amount: 40 }), FIN).entries[0];
  assert.deepEqual([e.currency, e.amount, e.rate], ['USD', 40, 12000]);
  assert.equal(finEntryCreate(db, expense({ currency: 'USD', amount: 40, rate: '12 150,5' }), FIN).entries[0].rate, 12150.5);
  assert.match(fail(() => finEntryCreate(db, expense({ currency: 'USD', amount: 40, account: 'card' }), FIN)).message, /Касс/);
  assert.match(fail(() => finEntryCreate(db, expense({ currency: 'USD', amount: 40.5 }), FIN)).message, /целое/);
  assert.equal(fail(() => finEntryCreate(db, expense({ currency: 'USD', amount: 40, rate: 5 }), FIN)).status, 400);

  const noRate = bare();
  noRate.prepare('DELETE FROM fx_rates').run();
  finStartSet(noRate, { day: START }, FIN);
  assert.match(fail(() => finEntryCreate(noRate, expense({ currency: 'USD', amount: 40 }), FIN)).message, /курс/i);
  const uzs = finEntryCreate(noRate, expense(), FIN).entries[0];
  assert.equal(uzs.rate, null, 'сумы без курса — можно, курс пуст');
});

// §4: курс видно и можно поправить у любой операции; у сумов — записан, если вписан.
test('свой курс у сумов: приход/расход и перевод в сумах записывают вписанный', () => {
  const db = fresh();
  assert.equal(finEntryCreate(db, expense({ rate: '12 345' }), FIN).entries[0].rate, 12345);
  const legs = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 1000 },
    to: { account: 'bank', currency: 'UZS' }, rate: 12400 }, FIN).entries;
  assert.deepEqual(legs.map((e) => e.rate), [12400, 12400]);
  assert.equal(fail(() => finEntryCreate(db, expense({ rate: '99' }), FIN)).status, 400, 'вписанный курс проверяется и у сумов');
});

test('приход/расход: проверки дня, суммы, статьи', () => {
  const db = fresh();
  const t = today(db);
  const tomorrow = db.prepare("SELECT date(?, '+1 day') d").get(t).d;
  const cases = [
    [expense({ day: day(-1) }), /раньше даты начала/],
    [expense({ day: tomorrow }), /будущ/],
    [expense({ day: '2026-12-32' }), /ГГГГ-ММ-ДД/],
    [expense({ amount: 0 }), /больше нуля/],
    [expense({ amount: -5 }), /больше нуля/],
    [expense({ amount: 10.123 }), /двух знаков/],
    [expense({ amount: '1000' }), /больше нуля/],
    [expense({ amount: 1e13 }), /слишком большая/],
    [expense({ currency: 'USD', amount: 20000000 }), /слишком большая/],
    [expense({ category_id: undefined }), /статью/],
    [expense({ category_id: 9999 }), /не найдена/],
    [expense({ category_id: TRADE }), /отключена/],
    [expense({ category_id: SALARY }), /сама/],
    [expense({ category_id: COLLECTION }), /сама/],
    [expense({ account: 'safe' }), /место/i],
    [expense({ kind: 'opening' }), /Вид операции/],
    [expense({ kind: 'shift' }), /Вид операции/],
    [expense({ kind: 'payout' }), /Вид операции/],
    [expense({ employee_id: 999 }), /Сотрудник не найден/],
    [expense({ supplier_id: 999 }), /Поставщик не найден/],
  ];
  for (const [args, re] of cases) {
    const r = fail(() => finEntryCreate(db, args, FIN));
    assert.equal(r?.status, 400, JSON.stringify(args));
    assert.match(r.message, re, JSON.stringify(args));
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind <> 'opening'").get().n, 0);
});

// §4: контрагент — сотрудник, поставщик или свободный текст: что-то одно.
test('контрагент: сотрудник, поставщик или текст — что-то одно', () => {
  const db = fresh();
  const sup = db.prepare("INSERT INTO suppliers (name) VALUES ('ООО Тест-Поставка')").run().lastInsertRowid;
  const pick = (e) => [e.employee_id, e.supplier_id, e.counterparty];
  assert.deepEqual(pick(finEntryCreate(db, expense({ supplier_id: sup }), FIN).entries[0]), [null, sup, null]);
  assert.deepEqual(pick(finEntryCreate(db, expense({ employee_id: 3 }), FIN).entries[0]), [3, null, null]);
  assert.deepEqual(pick(finEntryCreate(db, expense({ counterparty: 'ИП Тестов' }), FIN).entries[0]), [null, null, 'ИП Тестов']);
  assert.deepEqual(pick(finEntryCreate(db, expense({ employee_id: 3, counterparty: '   ' }), FIN).entries[0]), [3, null, null], 'пустой текст — не контрагент');
  const ONE = { status: 400, message: 'Контрагент — что-то одно: сотрудник, поставщик или текст.' };
  for (const both of [{ supplier_id: sup, employee_id: 3 }, { employee_id: 3, counterparty: 'ИП Тестов' }, { supplier_id: sup, counterparty: 'ИП Тестов' },
    { supplier_id: sup, employee_id: 3, counterparty: 'ИП Тестов' }]) {
    assert.deepEqual(fail(() => finEntryCreate(db, expense(both), FIN)), ONE, JSON.stringify(both));
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'expense'").get().n, 4);
});

test('fin_counterparties: сотрудники (с пометкой активности) и действующие поставщики; только «Финансы»', () => {
  const db = fresh();
  db.prepare("UPDATE users SET is_active = 0 WHERE id = 3").run();
  db.prepare("INSERT INTO suppliers (name) VALUES ('ООО Бета-Тест'), ('ООО Альфа-Тест')").run();
  db.prepare("INSERT INTO suppliers (name, active) VALUES ('ООО Закрыто-Тест', 0)").run();
  assert.equal(typeof RPC.fin_counterparties, 'function');
  assert.deepEqual(fail(() => RPC.fin_counterparties(db, {}, CASHIER)), { status: 403, message: 'Раздел «Финансы» вам не выдан.' });
  const r = finCounterparties(db, {}, FIN);
  assert.deepEqual(r.employees, [
    { id: 1, full_name: 'Админ Тестов', active: 1 },
    { id: 3, full_name: 'Кассир Тестов', active: 0 },
    { id: 2, full_name: 'Финансист Тестов', active: 1 },
  ]);
  assert.deepEqual(r.suppliers.map((s) => s.name), ['ООО Альфа-Тест', 'ООО Бета-Тест']);
  assert.deepEqual(Object.keys(r.suppliers[0]), ['id', 'name']);
  assert.deepEqual(Object.keys(finCounterparties(bare(), {}, FIN)), ['employees', 'suppliers'], 'и без даты начала');
});

// ---- отрицательный остаток: предупреждение, не отказ -------------------------------

test('остаток уходит в минус: сервер сохраняет и говорит об этом; dry_run — только проверяет', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 100000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const dry = finEntryCreate(db, expense({ dry_run: true }), FIN);
  assert.deepEqual(dry, { dry_run: true, negative: [{ account: 'cash', currency: 'UZS', balance: -50000 }], implied_rate: null, rate_warning: null });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'expense'").get().n, 0, 'dry_run ничего не записал');
  const dryOk = finEntryCreate(db, expense({ amount: 1000, dry_run: true }), FIN);
  assert.deepEqual(dryOk.negative, []);
  assert.match(fail(() => finEntryCreate(db, expense({ amount: 0, dry_run: true }), FIN)).message, /больше нуля/, 'dry_run проверяет так же');
  const r = finEntryCreate(db, expense(), FIN);
  assert.deepEqual(r.negative, [{ account: 'cash', currency: 'UZS', balance: -50000 }]);
  assert.equal(bal(db).cash_UZS, -50000);
});

// §4: предупреждение — только когда деньги уходят из места и оставляют его ниже нуля.
test('остаток в минусе: приход туда же и приходная нога перевода не предупреждают', () => {
  const db = fresh();
  finEntryCreate(db, expense({ amount: 50000 }), FIN);                                     // Касса сум: −50 000
  assert.deepEqual(finEntryCreate(db, income({ amount: 1000, dry_run: true }), FIN).negative, [], 'приход в минусовое место');
  assert.deepEqual(finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'bank', currency: 'UZS', amount: 1000 },
    to: { account: 'cash', currency: 'UZS' }, dry_run: true }, FIN).negative,
  [{ account: 'bank', currency: 'UZS', balance: -1000 }], 'только место, откуда ушли деньги');
  finEntryCreate(db, expense({ currency: 'USD', amount: 10 }), FIN);                       // Касса $: −10
  assert.deepEqual(finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 120000 },
    to: { account: 'cash', currency: 'USD', amount: 10 }, dry_run: true }, FIN).negative,
  [{ account: 'cash', currency: 'UZS', balance: -170000 }], 'обмен: $ пришли в минусовое место — не предупреждение');
});

// ---- переводы -------------------------------------------------------------------------

test('перевод в сумах: две строки с общим transfer_id, одна сумма', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 5000000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const r = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 3000000 },
    to: { account: 'bank', currency: 'UZS' }, note: 'инкассация' }, FIN);
  assert.equal(r.entries.length, 2);
  const [out, inn] = r.entries;
  assert.deepEqual([out.account, out.direction, out.amount, out.kind], ['cash', 'out', 3000000, 'transfer']);
  assert.deepEqual([inn.account, inn.direction, inn.amount, inn.kind], ['bank', 'in', 3000000, 'transfer']);
  assert.ok(out.transfer_id && out.transfer_id === inn.transfer_id);
  assert.equal(out.category_id, null);
  assert.deepEqual(bal(db), { cash_UZS: 2000000, cash_USD: 0, card_UZS: 0, bank_UZS: 3000000 });
  // Карта → Касса (обналичка), Банк ↔ Карта
  finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'bank', currency: 'UZS', amount: 1000 }, to: { account: 'card', currency: 'UZS', amount: 1000 } }, FIN);
  finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'card', currency: 'UZS', amount: 1000 }, to: { account: 'cash', currency: 'UZS' } }, FIN);
  assert.deepEqual(bal(db), { cash_UZS: 2001000, cash_USD: 0, card_UZS: 0, bank_UZS: 2999000 });
});

test('перевод: проверки мест и валют', () => {
  const db = fresh();
  const t = (from, to) => fail(() => finEntryCreate(db, { kind: 'transfer', day: D, from, to }, FIN));
  assert.match(t({ account: 'cash', currency: 'UZS', amount: 100 }, { account: 'cash', currency: 'UZS' }).message, /разными местами/);
  assert.match(t({ account: 'cash', currency: 'UZS', amount: 100 }, { account: 'bank', currency: 'UZS', amount: 90 }).message, /одна сумма/);
  assert.match(t({ account: 'cash', currency: 'USD', amount: 100 }, { account: 'bank', currency: 'USD' }).message, /Касс/);
  assert.match(t({ account: 'cash', currency: 'UZS', amount: 1200000 }, { account: 'card', currency: 'USD', amount: 100 }).message, /Касс/);
  assert.match(t({ account: 'cash', currency: 'UZS', amount: 1200000 }, { account: 'cash', currency: 'USD' }).message, /обе суммы/);
  assert.equal(t({ account: 'cash', currency: 'UZS', amount: 0 }, { account: 'bank', currency: 'UZS' }).status, 400);
  assert.equal(t(null, { account: 'bank', currency: 'UZS' }).status, 400);
  assert.equal(t({ account: 'cash', currency: 'UZS', amount: 100 }, undefined).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'transfer'").get().n, 0);
});

// Курс обмена — сумы ÷ доллары. Записанный курс остаётся опорным (курс дня или
// вписанный): курсовые разницы (§6) считаются от него.
test('обмен валют: курс обмена = сумы ÷ доллары; вне пределов — отказ; расхождение больше 5% — предупреждение', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 10000000, cash_usd: 500, card: 0, bank: 0 }, FIN);
  const ex = (uzs, usd, o = {}) => ({ kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: uzs },
    to: { account: 'cash', currency: 'USD', amount: usd }, dry_run: true, ...o });
  assert.deepEqual(finEntryCreate(db, ex(1210000, 100), FIN), { dry_run: true, negative: [], implied_rate: 12100, rate_warning: null });
  assert.deepEqual(finEntryCreate(db, ex(1500000, 100), FIN).rate_warning, { implied_rate: 15000, rate: 12000 });
  assert.deepEqual(finEntryCreate(db, ex(1500000, 100, { rate: 14800 }), FIN).rate_warning, null, 'от вписанного курса — 1,4%');
  assert.deepEqual(finEntryCreate(db, ex(1000000, 300), FIN).implied_rate, 3333.33);
  const sell = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'USD', amount: 200 },
    to: { account: 'cash', currency: 'UZS', amount: 2380000 }, dry_run: true }, FIN);
  assert.deepEqual([sell.implied_rate, sell.rate_warning], [11900, null]);
  assert.deepEqual(fail(() => finEntryCreate(db, ex(50000, 100), FIN)), { status: 400, message: 'Курс обмена 500 — вне пределов: проверьте обе суммы.' });
  assert.deepEqual(fail(() => finEntryCreate(db, ex(1000000000, 100, { dry_run: false }), FIN)),
    { status: 400, message: 'Курс обмена 10 000 000 — вне пределов: проверьте обе суммы.' });
  const saved = finEntryCreate(db, ex(1500000, 100, { dry_run: false }), FIN);
  assert.deepEqual(saved.entries.map((e) => e.rate), [12000, 12000], 'записан опорный курс, не курс обмена');
  assert.deepEqual([saved.implied_rate, saved.rate_warning], [15000, { implied_rate: 15000, rate: 12000 }]);
  const plain = finEntryCreate(db, expense({ dry_run: true }), FIN);
  assert.deepEqual([plain.implied_rate, plain.rate_warning], [null, null]);
});

test('обмен валют в Кассе: обе суммы, курс записан на обеих строках; правка курса потом ничего не меняет', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 10000000, cash_usd: 500, card: 0, bank: 0 }, FIN);
  const buy = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 1210000 },
    to: { account: 'cash', currency: 'USD', amount: 100 } }, FIN).entries;
  assert.deepEqual(buy.map((e) => [e.currency, e.direction, e.amount, e.rate]), [['UZS', 'out', 1210000, 12000], ['USD', 'in', 100, 12000]]);
  const sell = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'USD', amount: 200 },
    to: { account: 'cash', currency: 'UZS', amount: 2380000 }, rate: 11950 }, FIN).entries;
  assert.deepEqual(sell.map((e) => e.rate), [11950, 11950], 'свой курс — на обеих строках');
  assert.deepEqual(bal(db), { cash_UZS: 10000000 - 1210000 + 2380000, cash_USD: 400, card_UZS: 0, bank_UZS: 0 });
  db.prepare("UPDATE fx_rates SET buy = 13000").run();
  assert.equal(db.prepare('SELECT rate FROM fin_entries WHERE id = ?').get(buy[0].id).rate, 12000);

  const noRate = bare();
  noRate.prepare('DELETE FROM fx_rates').run();
  finStartSet(noRate, { day: START }, FIN);
  assert.match(fail(() => finEntryCreate(noRate, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 1200000 },
    to: { account: 'cash', currency: 'USD', amount: 100 } }, FIN)).message, /курс/i);
});

// ---- отмена ------------------------------------------------------------------------------

test('отмена: с причиной; строка остаётся; остаток пересчитан; вторая отмена — отказ', () => {
  const db = fresh();
  const e = finEntryCreate(db, expense(), FIN).entries[0];
  assert.match(fail(() => finEntryVoid(db, { id: e.id }, FIN)).message, /причин/);
  assert.match(fail(() => finEntryVoid(db, { id: e.id, reason: '   ' }, FIN)).message, /причин/);
  assert.deepEqual(finEntryVoid(db, { id: e.id, reason: 'Не та сумма' }, ADMIN), { voided: 1 });
  const row = db.prepare('SELECT voided_at, voided_by, void_reason FROM fin_entries WHERE id = ?').get(e.id);
  assert.deepEqual([!!row.voided_at, row.voided_by, row.void_reason], [true, 1, 'Не та сумма']);
  assert.equal(bal(db).cash_UZS, 0);
  assert.match(fail(() => finEntryVoid(db, { id: e.id, reason: 'ещё' }, FIN)).message, /уже отменена/);
  assert.match(fail(() => finEntryVoid(db, { id: 9999, reason: 'x' }, FIN)).message, /не найдена/);
  assert.equal(fail(() => finEntryVoid(db, { id: 'x', reason: 'x' }, FIN)).status, 400);
});

test('текстовые поля — только строки: объект вместо причины — «Укажите причину отмены.»', () => {
  const db = fresh();
  const e = finEntryCreate(db, expense(), FIN).entries[0];
  for (const reason of [{ toString: () => 'ошибка' }, ['ошибка'], 42, true]) {
    assert.deepEqual(fail(() => finEntryVoid(db, { id: e.id, reason }, FIN)), { status: 400, message: 'Укажите причину отмены.' }, JSON.stringify(reason));
  }
  const x = finEntryCreate(db, expense({ note: { a: 1 }, counterparty: 12345 }), FIN).entries[0];
  assert.deepEqual([x.note, x.counterparty], ['', null]);
});

test('отмена перевода — обе строки вместе', () => {
  const db = fresh();
  const [out, inn] = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 5000 },
    to: { account: 'card', currency: 'UZS' } }, FIN).entries;
  assert.deepEqual(finEntryVoid(db, { id: inn.id, reason: 'дважды' }, FIN), { voided: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fin_entries WHERE transfer_id = ? AND voided_at IS NOT NULL').get(out.transfer_id).n, 2);
});

test('отмена записи смены — «Исправьте сверку смены.»; остатков на начало — на вкладке «Остатки денег»', () => {
  const db = fresh();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, status) VALUES (3, 'closed')").run().lastInsertRowid;
  const id = db.prepare("INSERT INTO fin_entries (day, account, direction, amount, kind, shift_id, category_id) VALUES (?, 'cash', 'in', 100, 'shift', ?, 36)").run(D, sh).lastInsertRowid;
  assert.deepEqual(fail(() => finEntryVoid(db, { id, reason: 'x' }, FIN)), { status: 400, message: 'Исправьте сверку смены.' });
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const op = db.prepare("SELECT id FROM fin_entries WHERE kind = 'opening' AND voided_at IS NULL").get().id;
  assert.deepEqual(fail(() => finEntryVoid(db, { id: op, reason: 'x' }, FIN)), { status: 400, message: 'Остатки на начало правятся на вкладке «Остатки денег».' });
});

// PAYROLL_LOG_V1 — отмену выплаты (fin_entry_void, общий для всех операций) пишет в
// журнал зарплаты триггер миграции 118, в той же транзакции: ровно одна строка
// 'void'. Отмена любой другой операции журнала зарплаты не касается.
test('отмена выплаты — одна строка журнала зарплаты; отмена расхода, прихода и перевода — ни одной', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 5000000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const log = () => db.prepare('SELECT * FROM payroll_log ORDER BY id').all();
  const month = D.slice(0, 7);
  const { id } = payrollPayoutCreate(db, { employee_id: 3, month, type: 'advance', account: 'cash', currency: 'UZS', amount: 400000, day: D }, FIN);
  const before = log().length;   // сама выплата — строка 'payout'
  assert.deepEqual(finEntryVoid(db, { id, reason: 'не тому' }, FIN), { voided: 1 });
  const added = log().slice(before);
  assert.equal(added.length, 1, 'ровно одна строка');
  assert.deepEqual({ ...added[0], at: undefined, id: undefined, before_json: JSON.parse(added[0].before_json), after_json: JSON.parse(added[0].after_json) }, {
    at: undefined, id: undefined, user_id: FIN.id, employee_id: 3, month, action: 'void',
    before_json: { id, type: 'advance', amount: 400000, currency: 'UZS', account: 'cash' }, after_json: { reason: 'не тому' },
  });

  const n = log().length;
  const e = finEntryCreate(db, expense(), FIN).entries[0];
  const i = finEntryCreate(db, income(), FIN).entries[0];
  const t = finEntryCreate(db, { kind: 'transfer', day: D, from: { account: 'cash', currency: 'UZS', amount: 5000 },
    to: { account: 'card', currency: 'UZS' } }, FIN).entries[0];
  for (const x of [e, i, t]) finEntryVoid(db, { id: x.id, reason: 'ошибка' }, FIN);
  assert.equal(log().length, n, 'не выплаты — журнал зарплаты не тронут');
  assert.deepEqual(fail(() => finEntryVoid(db, { id, reason: 'ещё раз' }, FIN)), { status: 400, message: 'Операция уже отменена.' });
  assert.equal(log().length, n, 'отказ — без строки');
});

// ---- список ----------------------------------------------------------------------------------

test('список: свежие сверху, имена статей и людей, фильтры, отменённые — по желанию', () => {
  const db = fresh();
  const sup = db.prepare("INSERT INTO suppliers (name) VALUES ('ООО Тест-Поставка')").run().lastInsertRowid;
  finOpeningsSave(db, { cash_uzs: 1000000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const a = finEntryCreate(db, expense({ day: day(4), supplier_id: sup }), FIN).entries[0];
  const b = finEntryCreate(db, income({ day: day(6), account: 'bank' }), ADMIN).entries[0];
  const c = finEntryCreate(db, expense({ day: day(6), category_id: RENT, amount: 5000 }), FIN).entries[0];
  finEntryVoid(db, { id: c.id, reason: 'ошибка' }, FIN);

  const all = finEntriesList(db, {}, FIN);
  assert.equal(all.start_day, START);
  assert.deepEqual(all.entries.map((e) => e.id), [b.id, a.id, all.entries[2].id], 'отменённой нет; новые сверху');
  const ea = all.entries.find((e) => e.id === a.id);
  assert.deepEqual([ea.category_name, ea.created_by_name, ea.supplier_name], ['Хозяйственные товары', 'Финансист Тестов', 'ООО Тест-Поставка']);
  assert.equal(all.entries[2].kind, 'opening');

  const withVoid = finEntriesList(db, { include_voided: true }, FIN).entries;
  const ec = withVoid.find((e) => e.id === c.id);
  assert.deepEqual([ec.void_reason, ec.voided_by_name, !!ec.voided_at], ['ошибка', 'Финансист Тестов', true]);

  const ids = (args) => finEntriesList(db, { include_voided: true, ...args }, FIN).entries.map((e) => e.id);
  assert.deepEqual(ids({ account: 'bank' }), [b.id]);
  assert.deepEqual(ids({ kind: 'expense' }), [c.id, a.id]);
  assert.deepEqual(ids({ category_id: HOUSEHOLD }), [a.id]);
  assert.deepEqual(ids({ from: day(5), to: day(6) }), [c.id, b.id]);
  assert.deepEqual(ids({ currency: 'USD' }), []);
  for (const bad of [{ account: 'x' }, { currency: 'EUR' }, { kind: 'x' }, { category_id: 'a' }, { from: '7.12.2026' }, { to: '2026-13-01' }]) {
    assert.equal(fail(() => finEntriesList(db, bad, FIN))?.status, 400, JSON.stringify(bad));
  }
});

// ---- остатки мест ------------------------------------------------------------------------

test('остатки: по месту и валюте, только живые строки', () => {
  const db = fresh();
  finOpeningsSave(db, { cash_uzs: 1000000, cash_usd: 300, card: 200000, bank: 5000000 }, FIN);
  finEntryCreate(db, expense({ amount: 150000 }), FIN);
  finEntryCreate(db, expense({ currency: 'USD', amount: 20 }), FIN);
  const x = finEntryCreate(db, income({ account: 'card', amount: 50000 }), FIN).entries[0];
  finEntryVoid(db, { id: x.id, reason: 'не было' }, FIN);
  const r = finBalances(db, {}, FIN);
  assert.equal(r.start_day, START);
  assert.deepEqual(r.balances, [
    { account: 'cash', currency: 'UZS', balance: 850000 },
    { account: 'cash', currency: 'USD', balance: 280 },
    { account: 'card', currency: 'UZS', balance: 200000 },
    { account: 'bank', currency: 'UZS', balance: 5000000 },
  ]);
});

// FIN_SHIFT_V1 — деньги несверенной смены ещё не в остатках: показываем, сколько
// каждая смена добавит в каждое место, когда её сверят (shiftExpected сверки смен).
test('остатки: несверенные смены с даты начала — число и ожидаемые суммы по местам', () => {
  const db = fresh();
  const shift = (opened, status, recon, float = 0, by = null) => db.prepare(
    'INSERT INTO cash_shifts (cashier_id, opened_at, status, recon_status, opening_float, reconciled_by) VALUES (3, ?, ?, ?, ?, ?)').run(opened, status, recon, float, by).lastInsertRowid;
  // Открытая — сегодняшняя: вчерашнюю смену сверка смен сама закрыла бы в полночь.
  const nowIso = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;
  const pat = db.prepare("INSERT INTO patients (full_name) VALUES ('Тестов Тест')").run().lastInsertRowid;
  const inv = db.prepare('INSERT INTO invoices (patient_id, total_amount) VALUES (?, 0)').run(pat).lastInsertRowid;
  const pay = (sh, method, amount, extra = {}) => db.prepare(
    'INSERT INTO payments (invoice_id, amount, method, shift_id, usd_amount, change_uzs, fx_rate) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(inv, amount, method, sh, extra.usd ?? null, extra.change ?? 0, extra.rate ?? null);
  const move = (sh, kind, amount, article, currency = 'UZS', category = null) => db.prepare(
    'INSERT INTO cash_movements (shift_id, kind, amount, article, currency, category_id) VALUES (?, ?, ?, ?, ?, ?)').run(sh, kind, amount, article, currency, category);

  const open = shift(nowIso, 'open', null, 50000);
  const pending = shift(day(8) + 'T05:00:00Z', 'closed', 'pending');
  const legacy = shift(day(7) + 'T05:00:00Z', 'closed', null);            // закрыта прежней версией
  const done = shift(day(6) + 'T05:00:00Z', 'closed', 'confirmed', 0, 2);
  const empty = shift(day(5) + 'T05:00:00Z', 'closed', 'pending');        // ни оплат, ни движений — «Пустая»
  const before = shift(day(-11) + 'T05:00:00Z', 'closed', null);            // до даты начала — не в счёт

  pay(open, 'cash', 300000);
  pay(open, 'usd', 1200000, { usd: 100, change: 0, rate: 12000 });
  pay(open, 'usd', 600000, { usd: 60, change: 120000, rate: 12000 });      // сдача сумами с долларов
  pay(open, 'card', 80000);
  pay(open, 'wallet', 70000);                                              // кошелёк — не новые деньги
  pay(pending, 'acquiring', 40000);
  pay(pending, 'transfer', 25000);
  pay(pending, 'cash', -10000);                                            // возврат
  move(pending, 'out', 5000, 'Хозяйственные расходы');                     // старая строка без статьи → расход
  move(pending, 'out', 100000, 'Инкассация');                              // внутренняя — не в счёт
  move(legacy, 'in', 20000, 'Прочее');
  move(legacy, 'out', 10, 'Прочее', 'USD');
  move(legacy, 'in', 30000, '', 'UZS', 45);                                // Размен из казначейства — внутренняя
  pay(done, 'cash', 999999);
  pay(before, 'cash', 888888);

  const u = finBalances(db, {}, FIN).unreconciled;
  assert.deepEqual(u, { count: 3, open: 1, cash_uzs: 300000 - 120000 - 10000 - 5000 + 20000, cash_usd: 160 - 10, card: 80000, bank: 65000 });
  const e = db.prepare('SELECT recon_status, reconciled_by FROM cash_shifts WHERE id = ?').get(empty);
  assert.deepEqual({ ...e }, { recon_status: 'confirmed', reconciled_by: null }, 'пустая смена сверена сама, в счёт не идёт');
});
