// FIN_LEDGER_V1 — «Финансы»: дата начала, остатки на начало, статьи.
// RPC вызываются напрямую на базе в памяти со всеми миграциями.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { finSettingsGet, finStartSet, finOpeningsSave, finCategoriesList, finCategorySave } from './finance.js';
import { RPC } from './index.js';
// Дни — от сегодняшнего: дата начала не может быть старше года (fin_start_set),
// и жёсткие даты однажды перестали бы проходить. day(0) — дата начала в тестах,
// за 30 дней до сегодня; day(9) — операция в пределах учёта.
const TODAY = today(openDb(':memory:'));
const day = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') + (n - 30) * 864e5).toISOString().slice(0, 10);

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FIN = { id: 2, role: 'finance', extra_roles: [] };
const CASHIER_FIN = { id: 3, role: 'cashier', extra_roles: ['finance'] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };
const OTHERS = ['registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager']
  .map((role, i) => ({ id: 10 + i, role, extra_roles: [] }));

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, extra_roles) VALUES (?, ?, 'x', ?, ?, ?)");
  u.run(1, 'admin', 'Админ Тестов', 'admin', '');
  u.run(2, 'fin', 'Финансист Тестов', 'finance', '');
  u.run(3, 'kassa', 'Кассир Тестов', 'cashier', '');
  return db;
}
const fail = (fn) => { try { fn(); } catch (e) { return { status: e.status, message: e.message }; } return null; };
const addDays = (db, d, n) => db.prepare(`SELECT date(?, '${n >= 0 ? '+' : ''}${n} day') d`).get(d).d;
const rate = (db, day, buy) => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, ?, 'manual')").run(day, buy);
const live = (db) => db.prepare("SELECT account, currency, direction, amount, rate, day, kind FROM fin_entries WHERE voided_at IS NULL ORDER BY id").all();
const NO_START = 'Сначала задайте дату начала на вкладке «Остатки денег».';

// ---- доступ --------------------------------------------------------------------

const ALL = {
  fin_settings_get: {}, fin_start_set: { day: day(0) }, fin_openings_save: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 },
  fin_categories_list: {}, fin_category_save: { name: 'Новая', report_line: 'admin' },
};

test('доступ: другим ролям — 403 «Раздел «Финансы» вам не выдан.»; админ, финансист и доп. роль — пускаются', () => {
  const db = fresh();
  for (const [name, args] of Object.entries(ALL)) {
    assert.equal(typeof RPC[name], 'function', name + ' зарегистрирован');
    for (const u of OTHERS) {
      assert.deepEqual(fail(() => RPC[name](db, args, u)), { status: 403, message: 'Раздел «Финансы» вам не выдан.' }, name + ' ' + u.role);
    }
    for (const u of [ADMIN, FIN, CASHIER_FIN]) {
      const r = fail(() => RPC[name](db, args, u));
      assert.ok(!r || r.status !== 403, name + ' ' + u.role + ': ' + JSON.stringify(r));
    }
  }
});

// ---- дата начала ------------------------------------------------------------------

test('fin_settings_get: до даты начала — пусто, остатки по нулям, менять можно', () => {
  const db = fresh();
  const s = finSettingsGet(db, {}, FIN);
  assert.equal(s.start_day, null);
  assert.equal(s.today, today(db));
  assert.deepEqual(s.openings, { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 });
  assert.equal(s.start_locked, null);
});

test('fin_start_set: существующий день, не в будущем', () => {
  const db = fresh();
  const t = today(db);
  for (const bad of ['2026-02-30', '2026-12', '', null, undefined, '01.12.2026']) {
    assert.equal(fail(() => finStartSet(db, { day: bad }, FIN)).status, 400, String(bad));
  }
  assert.match(fail(() => finStartSet(db, { day: addDays(db, t, 1) }, FIN)).message, /будущ|позже/);
  assert.deepEqual(finStartSet(db, { day: t }, FIN).start_day, t);
  assert.equal(finSettingsGet(db, {}, FIN).start_day, t);
  finStartSet(db, { day: day(0) }, ADMIN);
  assert.equal(finSettingsGet(db, {}, FIN).start_day, day(0));
});

test('fin_start_set: не раньше чем за год до сегодня', () => {
  const db = fresh();
  const t = today(db);
  assert.deepEqual(fail(() => finStartSet(db, { day: addDays(db, t, -367) }, FIN)),
    { status: 400, message: 'Дата начала — не раньше чем за год до сегодня.' });
  assert.equal(finSettingsGet(db, {}, FIN).start_day, null);
  assert.equal(finStartSet(db, { day: addDays(db, t, -366) }, FIN).start_day, addDays(db, t, -366));
});

test('fin_start_set: пока есть только остатки — меняется, остатки переезжают на новую дату', () => {
  const db = fresh();
  rate(db, day(-30), 12000);
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1500000, cash_usd: 300, card: 0, bank: 2000000 }, FIN);
  const r = finStartSet(db, { day: day(4) }, FIN);
  assert.equal(r.start_day, day(4));
  assert.deepEqual(live(db).map((e) => [e.account, e.currency, e.amount, e.day]), [
    ['cash', 'UZS', 1500000, day(4)], ['cash', 'USD', 300, day(4)], ['bank', 'UZS', 2000000, day(4)],
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE voided_at IS NOT NULL AND void_reason <> ''").get().n, 3, 'старые отменены с причиной');
  assert.deepEqual(finSettingsGet(db, {}, FIN).openings, { cash_uzs: 1500000, cash_usd: 300, card: 0, bank: 2000000 });
});

test('fin_start_set: та же дата — ничего не меняется', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  finStartSet(db, { day: day(0) }, FIN);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fin_entries').get().n, 1);
});

// §3: дату меняют, «пока нет операций, кроме остатков на начало». Отменённая
// операция — тоже операция: она осталась в списке со своей датой.
test('fin_start_set: после любой операции, даже отменённой, — не меняется', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  const id = db.prepare("INSERT INTO fin_entries (day, account, direction, amount, kind, category_id) VALUES (?,'cash','out',100,'expense',21)").run(day(1)).lastInsertRowid;
  const r = fail(() => finStartSet(db, { day: day(2) }, FIN));
  assert.deepEqual(r, { status: 400, message: 'Дату начала менять нельзя: уже введены операции.' });
  assert.equal(finSettingsGet(db, {}, FIN).start_locked, 'Дату начала менять нельзя: уже введены операции.');
  db.prepare("UPDATE fin_entries SET voided_at = '2026-12-02T10:00:00Z', voided_by = 2, void_reason = 'ошибка' WHERE id = ?").run(id);
  assert.deepEqual(fail(() => finStartSet(db, { day: day(2) }, FIN)), r, 'отменённая тоже держит дату');
  assert.equal(finSettingsGet(db, {}, FIN).start_locked, r.message);
  assert.equal(finSettingsGet(db, {}, FIN).start_day, day(0));
});

test('fin_start_set: отменённые остатки на начало дату не держат', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  finOpeningsSave(db, { cash_uzs: 2000, cash_usd: 0, card: 0, bank: 0 }, FIN);   // первая запись отменена
  assert.equal(finSettingsGet(db, {}, FIN).start_locked, null);
  assert.equal(finStartSet(db, { day: day(2) }, FIN).start_day, day(2));
});

// FIN_SHIFT_V1 — дату держит смена, которую сверил человек (reconciled_by). «Пустая»
// смена (ни оплат, ни движений) сверяется сама — recon_status 'confirmed' без
// reconciled_by — и денег не проводит: дату она не держит.
test('fin_start_set: после смены, сверенной человеком, — не меняется; «Пустая» смена дату не держит', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  const id = db.prepare(`INSERT INTO cash_shifts (cashier_id, opened_at, closed_at, status, recon_status, opening_float, counted_amount)
                         VALUES (3, ?, ?, 'closed', 'pending', 0, 0)`).run(day(1) + 'T04:00:00Z', day(1) + 'T15:00:00Z').lastInsertRowid;
  assert.equal(finStartSet(db, { day: day(1) }, FIN).start_day, day(1), 'ожидающая сверки не мешает');
  RPC.fin_balances(db, {}, FIN);   // сверка смен сверяет пустую смену сама
  const s = db.prepare('SELECT recon_status, reconciled_by FROM cash_shifts WHERE id = ?').get(id);
  assert.deepEqual({ ...s }, { recon_status: 'confirmed', reconciled_by: null }, '«Пустая»');
  assert.equal(finSettingsGet(db, {}, FIN).start_locked, null);
  assert.equal(finStartSet(db, { day: day(2) }, FIN).start_day, day(2), 'пустая смена не держит дату');
  db.prepare('UPDATE cash_shifts SET reconciled_by = 2 WHERE id = ?').run(id);
  const LOCK = 'Дату начала менять нельзя: уже есть сверенные смены.';
  assert.deepEqual(fail(() => finStartSet(db, { day: day(3) }, FIN)), { status: 400, message: LOCK });
  assert.equal(finSettingsGet(db, {}, FIN).start_locked, LOCK);
  assert.equal(finSettingsGet(db, {}, FIN).start_day, day(2));
});

// §6: деньги — по записанному курсу. Курс остатков на начало переезжает вместе с ними:
// на новую дату без курса доллара это не отказ, курс тот же.
test('fin_start_set: доллары в остатках, а на новую дату курса нет — курс остатков переезжает с ними', () => {
  const db = fresh();
  rate(db, day(9), 12000);
  finStartSet(db, { day: day(9) }, FIN);
  finOpeningsSave(db, { cash_uzs: 0, cash_usd: 100, card: 0, bank: 0 }, FIN);
  assert.equal(finStartSet(db, { day: day(0) }, FIN).start_day, day(0));
  assert.deepEqual(live(db).map((e) => [e.currency, e.amount, e.day, e.rate]), [['USD', 100, day(0), 12000]]);
  assert.equal(finSettingsGet(db, {}, FIN).opening_rate, 12000);
});

// Курс, вписанный у остатков на начало, не подменяется курсом нового дня при переносе даты.
test('fin_start_set: вписанный курс остатков на начало сохраняется при переносе даты', () => {
  const db = fresh();
  rate(db, day(-30), 12000);
  rate(db, day(3), 12300);
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1500000, cash_usd: 300, card: 0, bank: 0, rate: 12500 }, FIN);
  assert.deepEqual(live(db).map((e) => [e.currency, e.rate]), [['UZS', 12500], ['USD', 12500]]);
  finStartSet(db, { day: day(4) }, FIN);
  assert.deepEqual(live(db).map((e) => [e.currency, e.amount, e.day, e.rate]),
    [['UZS', 1500000, day(4), 12500], ['USD', 300, day(4), 12500]], 'не 12 300 — курс нового дня');
  assert.equal(finSettingsGet(db, {}, FIN).opening_rate, 12500);
  // и обратно — тот же курс
  finStartSet(db, { day: day(0) }, FIN);
  assert.deepEqual(live(db).map((e) => [e.day, e.rate]), [[day(0), 12500], [day(0), 12500]]);
});

test('fin_start_set: остатки без курса (только сумы, курса нет) — на новой дате курс нового дня', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  assert.equal(live(db)[0].rate, null);
  rate(db, day(3), 12300);
  finStartSet(db, { day: day(4) }, FIN);
  assert.deepEqual(live(db).map((e) => [e.day, e.rate]), [[day(4), 12300]]);
});

// ---- остатки на начало ------------------------------------------------------------

test('fin_openings_save: без даты начала — 400 с подсказкой', () => {
  const db = fresh();
  assert.deepEqual(fail(() => finOpeningsSave(db, { cash_uzs: 1, cash_usd: 0, card: 0, bank: 0 }, FIN)), { status: 400, message: NO_START });
});

test('fin_openings_save: записи «opening» на дату начала, ноль — без записи, курс записан', () => {
  const db = fresh();
  rate(db, day(-3), 12100);
  finStartSet(db, { day: day(0) }, FIN);
  const r = finOpeningsSave(db, { cash_uzs: 2500000.5, cash_usd: 400, card: 0, bank: 7000000 }, FIN);
  assert.deepEqual(r.openings, { cash_uzs: 2500000.5, cash_usd: 400, card: 0, bank: 7000000 });
  assert.deepEqual(live(db), [
    { account: 'cash', currency: 'UZS', direction: 'in', amount: 2500000.5, rate: 12100, day: day(0), kind: 'opening' },
    { account: 'cash', currency: 'USD', direction: 'in', amount: 400, rate: 12100, day: day(0), kind: 'opening' },
    { account: 'bank', currency: 'UZS', direction: 'in', amount: 7000000, rate: 12100, day: day(0), kind: 'opening' },
  ]);
  assert.equal(db.prepare('SELECT created_by FROM fin_entries LIMIT 1').get().created_by, 2);
});

test('fin_openings_save: повторное сохранение отменяет прежние, не удаляет', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 500, bank: 0 }, FIN);
  finOpeningsSave(db, { cash_uzs: 1200, cash_usd: 0, card: 0, bank: 0 }, ADMIN);
  assert.deepEqual(live(db).map((e) => [e.account, e.amount]), [['cash', 1200]]);
  const voided = db.prepare('SELECT voided_by, void_reason, voided_at FROM fin_entries WHERE voided_at IS NOT NULL').all();
  assert.equal(voided.length, 2);
  assert.ok(voided.every((v) => v.voided_by === 1 && v.void_reason && v.voided_at));
  assert.deepEqual(finSettingsGet(db, {}, FIN).openings, { cash_uzs: 1200, cash_usd: 0, card: 0, bank: 0 });
});

test('fin_openings_save: проверки сумм — сумы до двух знаков, доллары целые, не меньше нуля', () => {
  const db = fresh();
  rate(db, day(-30), 12000);
  finStartSet(db, { day: day(0) }, FIN);
  const ok = { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 };
  for (const bad of [
    {}, { ...ok, bank: undefined }, { ...ok, card: '100' }, { ...ok, cash_uzs: -1 }, { ...ok, cash_uzs: 10.005 },
    { ...ok, cash_usd: 10.5 }, { ...ok, cash_usd: -3 }, { ...ok, card: NaN }, { ...ok, bank: 1e13 },
  ]) {
    assert.equal(fail(() => finOpeningsSave(db, bad, FIN))?.status, 400, JSON.stringify(bad));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fin_entries').get().n, 0);
});

test('fin_openings_save: слишком большая сумма — «Сумма слишком большая.»', () => {
  const db = fresh();
  rate(db, day(-30), 12000);
  finStartSet(db, { day: day(0) }, FIN);
  const ok = { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 };
  for (const big of [{ ...ok, bank: 1e13 }, { ...ok, cash_uzs: 1e12 + 1 }, { ...ok, cash_usd: 10000001 }]) {
    assert.deepEqual(fail(() => finOpeningsSave(db, big, FIN)), { status: 400, message: 'Сумма слишком большая.' }, JSON.stringify(big));
  }
  assert.deepEqual(finOpeningsSave(db, { ...ok, cash_usd: 10000000 }, FIN).openings.cash_usd, 10000000);
});

// §4: курс видно и можно поправить; остаток в долларах — тоже.
test('fin_openings_save: свой курс — проверен, записан на всех строках; без курса дня — тоже можно', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  assert.equal(finSettingsGet(db, {}, FIN).opening_rate, null);
  const r = finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 50, card: 0, bank: 0, rate: '12 150,5' }, FIN);
  assert.deepEqual(r.openings, { cash_uzs: 1000, cash_usd: 50, card: 0, bank: 0 });
  assert.deepEqual(live(db).map((e) => [e.currency, e.rate]), [['UZS', 12150.5], ['USD', 12150.5]]);
  assert.equal(finSettingsGet(db, {}, FIN).opening_rate, 12150.5);
  for (const rate of ['5', 'abc', 200000, 12000.123, {}]) {
    assert.deepEqual(fail(() => finOpeningsSave(db, { cash_uzs: 0, cash_usd: 50, card: 0, bank: 0, rate }, FIN)),
      { status: 400, message: 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.' }, JSON.stringify(rate));
  }
  assert.deepEqual(live(db).map((e) => [e.currency, e.rate]), [['UZS', 12150.5], ['USD', 12150.5]], 'отказ ничего не тронул');
  rate(db, day(-1), 12000);
  finOpeningsSave(db, { cash_uzs: 0, cash_usd: 50, card: 0, bank: 0, rate: '' }, FIN);
  assert.equal(finSettingsGet(db, {}, FIN).opening_rate, 12000, 'пусто — курс дня');
});

test('fin_openings_save: доллары без курса на дату начала — 400, прежние остатки целы', () => {
  const db = fresh();
  finStartSet(db, { day: day(0) }, FIN);
  finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 0, card: 0, bank: 0 }, FIN);
  const r = fail(() => finOpeningsSave(db, { cash_uzs: 1000, cash_usd: 50, card: 0, bank: 0 }, FIN));
  assert.equal(r.status, 400);
  assert.match(r.message, /курс/i);
  assert.deepEqual(live(db).map((e) => [e.currency, e.amount]), [['UZS', 1000]], 'ничего не отменено');
});

// ---- статьи ------------------------------------------------------------------------

test('fin_categories_list: все статьи со строками отчёта; работает и без даты начала', () => {
  const db = fresh();
  const r = finCategoriesList(db, {}, FIN);
  assert.equal(r.categories.length, 48, '46 статей 118 и две системные 119 (депозиты без пациента)');
  const ins = r.categories.find((c) => c.system_code === 'till_collection');
  assert.deepEqual({ name: ins.name, report_line: ins.report_line, internal: ins.internal, till_out: ins.till_out, active: ins.active },
    { name: 'Инкассация', report_line: 'none', internal: 1, till_out: 1, active: 1 });
  assert.equal(r.categories.find((c) => c.name === 'Торговая выручка').note, 'Оплаты пациентов EasyMed записывает сам — не вводите их здесь');
  assert.deepEqual(r.report_lines.map((l) => l.code), ['other_income', 'vat', 'cost', 'admin', 'finance', 'profit_tax', 'none']);
  assert.equal(r.report_lines.find((l) => l.code === 'admin').label, 'Административные расходы');
});

test('fin_category_save: создать и изменить; без даты начала тоже', () => {
  const db = fresh();
  const { category: c } = finCategorySave(db, { name: '  Обучение персонала ', report_line: 'admin', active: true, till_in: false, till_out: true }, FIN);
  assert.equal(c.name, 'Обучение персонала');
  assert.deepEqual([c.report_line, c.active, c.till_in, c.till_out, c.system_code, c.internal], ['admin', 1, 0, 1, null, 0]);
  const { category: d } = finCategorySave(db, { id: c.id, name: 'Обучение', report_line: 'cost', active: false, till_in: true, till_out: false }, FIN);
  assert.deepEqual([d.id, d.name, d.report_line, d.active, d.till_in, d.till_out], [c.id, 'Обучение', 'cost', 0, 1, 0]);
  const { category: e } = finCategorySave(db, { id: c.id, active: true }, FIN);
  assert.deepEqual([e.name, e.report_line, e.active, e.till_in], ['Обучение', 'cost', 1, 1], 'не присланное — как было');
  const { category: n } = finCategorySave(db, { name: 'Налог на прибыль', report_line: 'profit_tax' }, ADMIN);
  assert.deepEqual([n.active, n.till_in, n.till_out], [1, 0, 0], 'по умолчанию — активна, в кассе не видна');
});

test('fin_category_save: имя уникально без учёта регистра', () => {
  const db = fresh();
  for (const name of ['аренда', 'АРЕНДА', 'Аренда', ' аренда ', 'инкассация']) {
    const r = fail(() => finCategorySave(db, { name, report_line: 'admin' }, FIN));
    assert.equal(r?.status, 400, name);
    assert.match(r.message, /уже есть/);
  }
  const { category: c } = finCategorySave(db, { name: 'Охрана', report_line: 'admin' }, FIN);
  finCategorySave(db, { id: c.id, name: 'ОХРАНА', report_line: 'admin' }, FIN);   // своё же имя другим регистром — можно
  assert.match(fail(() => finCategorySave(db, { id: c.id, name: 'Реклама' }, FIN)).message, /уже есть/);
});

test('fin_category_save: проверки полей', () => {
  const db = fresh();
  for (const bad of [
    { report_line: 'admin' }, { name: '', report_line: 'admin' }, { name: '   ', report_line: 'admin' },
    { name: 'x'.repeat(101), report_line: 'admin' }, { name: 'Новая' }, { name: 'Новая', report_line: 'other' },
    { name: 'Новая', report_line: 'admin', active: 'yes' }, { name: 'Новая', report_line: 'admin', till_in: 2 },
    { id: 9999, name: 'Новая', report_line: 'admin' }, { id: 'abc', name: 'Новая', report_line: 'admin' },
  ]) {
    assert.equal(fail(() => finCategorySave(db, bad, FIN))?.status, 400, JSON.stringify(bad));
  }
});

test('fin_category_save: системная статья — имя меняется; код, строка, отметки кассы и активность — нет', () => {
  const db = fresh();
  const sys = db.prepare("SELECT * FROM fin_categories WHERE system_code = 'till_collection'").get();
  const { category: c } = finCategorySave(db, { id: sys.id, name: 'Инкассация в банк', report_line: 'none', active: true, till_in: false, till_out: true, system_code: 'x', internal: 0 }, FIN);
  assert.deepEqual([c.name, c.system_code, c.internal, c.report_line, c.till_out], ['Инкассация в банк', 'till_collection', 1, 'none', 1]);
  assert.match(fail(() => finCategorySave(db, { id: sys.id, active: false }, FIN)).message, /отключить/);
  assert.match(fail(() => finCategorySave(db, { id: sys.id, report_line: 'admin' }, FIN)).message, /строк/i);
  assert.match(fail(() => finCategorySave(db, { id: sys.id, till_out: false }, FIN)).message, /касс/i);
  const salary = db.prepare("SELECT id FROM fin_categories WHERE system_code = 'payout_salary'").get().id;
  assert.match(fail(() => finCategorySave(db, { id: salary, till_out: true }, FIN)).message, /касс/i);
  assert.equal(db.prepare('SELECT active FROM fin_categories WHERE id = ?').get(sys.id).active, 1);
});

test('статьи не удаляются: такого RPC нет', () => {
  assert.equal(Object.keys(RPC).some((n) => /^fin_categor.*(delete|remove)/.test(n)), false);
});
