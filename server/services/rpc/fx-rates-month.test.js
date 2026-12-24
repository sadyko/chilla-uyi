// FX_DESK_V1 — окно «Курс доллара»: месяц курса по дням и кто что может.
//
// Месяц считается от «сегодня» клиники. Тесты дают fxRatesMonth своё «сегодня»
// (deps.today — четвёртый аргумент, как deps у fxFetchNow) и выводят все ожидания
// из него: иначе тест, попавший на местную полночь или смену месяца, читал бы
// один день, а RPC — другой. M0 — текущий месяц, M2 — позапрошлый и т. д.
// Настоящий today(db) остаётся у одного теста — того, что зовёт RPC как сервер.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { fxRatesMonth, fxRateSet, fxRatesList, fxFetchNow, fxSettingsSave, fxRateFor } from './fx-rates.js';
import { getRpc } from './index.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FINANCE = { id: 1, role: 'finance', extra_roles: [] };
const CASHIER = { id: 1, role: 'cashier', extra_roles: [] };
const CASHIER_PLUS_FINANCE = { id: 1, role: 'cashier', extra_roles: ['finance'] };
const NURSE_PLUS_CASHIER = { id: 1, role: 'nurse', extra_roles: ['cashier'] };
const NURSE = { id: 1, role: 'nurse', extra_roles: [] };
const REGISTRAR = { id: 1, role: 'registrar', extra_roles: [] };
const DOCTOR = { id: 1, role: 'doctor', extra_roles: [] };

// «Сегодня» тестов: обычный день и два краевых — первое число месяца и конец года.
const T = '2026-12-23';
const FIRST_OF_MONTH = '2026-03-01';
const NEW_YEARS_EVE = '2025-12-31';
const at = (t) => ({ today: t });

const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Финансист','finance')").run();   // saved_by ссылается на users
  return db;
};
const put = (db, day, buy, source = 'ofb', sell = null) =>
  db.prepare('INSERT INTO fx_rates (day, buy, sell, source) VALUES (?, ?, ?, ?)').run(day, buy, sell, source);
const ym = (t, delta) => new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1 + delta, 1)).toISOString().slice(0, 7);
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const dd = (m, d) => m + '-' + String(d).padStart(2, '0');
const notGranted = (e) => e.status === 403 && e.message === 'Раздел «Финансы» вам не выдан.';

test('fx_rates_month: прошлый месяц — все дни, свежие сверху, перенос с прошлого месяца', () => {
  const db = fresh();
  const M2 = ym(T, -2), M3 = ym(T, -3);
  put(db, dd(M3, 28), 11900, 'ofb', 12010);
  put(db, dd(M2, 3), 12000, 'manual');
  put(db, dd(M2, 10), 12050, 'ofb', 12160);

  const r = fxRatesMonth(db, { month: M2 }, CASHIER, at(T));
  assert.equal(r.month, M2);
  assert.equal(r.days.length, lastDay(M2));
  assert.equal(r.days[0].day, dd(M2, lastDay(M2)), 'сверху — последний день месяца');
  assert.equal(r.days.at(-1).day, dd(M2, 1));
  const byDay = Object.fromEntries(r.days.map((x) => [x.day, x]));
  assert.deepEqual(byDay[dd(M2, 1)], { day: dd(M2, 1), buy: 11900, sell: 12010, source: 'ofb', carried_from: dd(M3, 28), saved_by_name: null });
  assert.deepEqual(byDay[dd(M2, 3)], { day: dd(M2, 3), buy: 12000, sell: null, source: 'manual', carried_from: null, saved_by_name: null });
  assert.deepEqual(byDay[dd(M2, 9)], { day: dd(M2, 9), buy: 12000, sell: null, source: 'manual', carried_from: dd(M2, 3), saved_by_name: null });
  assert.deepEqual(byDay[dd(M2, 10)], { day: dd(M2, 10), buy: 12050, sell: 12160, source: 'ofb', carried_from: null, saved_by_name: null });
  assert.equal(byDay[dd(M2, lastDay(M2))].carried_from, dd(M2, 10));
});

test('fx_rates_month: дни до первого курса — пустые, не перенесённые', () => {
  const db = fresh();
  const M2 = ym(T, -2);
  put(db, dd(M2, 5), 12000);
  const byDay = Object.fromEntries(fxRatesMonth(db, { month: M2 }, ADMIN, at(T)).days.map((x) => [x.day, x]));
  assert.deepEqual(byDay[dd(M2, 4)], { day: dd(M2, 4), buy: null, sell: null, source: null, carried_from: null, saved_by_name: null });
  assert.equal(byDay[dd(M2, 6)].carried_from, dd(M2, 5));
});

// Amendment 1 — кто вписал ручной курс, видно на его дне («вручную · <имя>»);
// у перенесённых дней и у курса банка имени нет.
test('fx_rates_month: имя того, кто вписал курс, — только на его дне', () => {
  const db = fresh();
  const M2 = ym(T, -2);
  put(db, dd(M2, 2), 11950);   // банк: saved_by пуст
  fxRateSet(db, { day: dd(M2, 5), buy: 12000 }, FINANCE);   // user 1 — «Финансист»; день давно прошёл
  const byDay = Object.fromEntries(fxRatesMonth(db, { month: M2 }, ADMIN, at(T)).days.map((x) => [x.day, x]));
  assert.equal(byDay[dd(M2, 5)].source, 'manual');
  assert.equal(byDay[dd(M2, 5)].carried_from, null);
  assert.equal(byDay[dd(M2, 5)].saved_by_name, 'Финансист');
  assert.equal(byDay[dd(M2, 2)].saved_by_name, null, 'курс банка — без имени');
  for (let d = 6; d <= lastDay(M2); d++) {
    assert.equal(byDay[dd(M2, d)].carried_from, dd(M2, 5), dd(M2, d));
    assert.equal(byDay[dd(M2, d)].saved_by_name, null, 'перенесённый день — без имени: ' + dd(M2, d));
  }
});

test('fx_rates_month: текущий месяц кончается сегодняшним днём', () => {
  for (const t of [T, FIRST_OF_MONTH, NEW_YEARS_EVE]) {
    const db = fresh();
    put(db, dd(ym(t, -1), 15), 12000);
    const r = fxRatesMonth(db, { month: t.slice(0, 7) }, ADMIN, at(t));
    assert.equal(r.days.length, Number(t.slice(8, 10)), t);
    assert.equal(r.days[0].day, t, t);
    assert.equal(r.days[0].buy, 12000, t + ': сегодня — перенесённый курс');
    assert.equal(r.days[0].carried_from, dd(ym(t, -1), 15), t);
    assert.equal(r.today, t);
    assert.equal(r.next_month, null, t + ': › дальше текущего месяца не листает');
    assert.equal(r.prev_month, ym(t, -1), t);
  }
});

test('fx_rates_month: без месяца — текущий', () => {
  const db = fresh();
  for (const t of [T, FIRST_OF_MONTH, NEW_YEARS_EVE]) {
    for (const args of [undefined, {}, { month: null }, { month: '' }]) {
      assert.equal(fxRatesMonth(db, args, ADMIN, at(t)).month, t.slice(0, 7), t + ' ' + JSON.stringify(args));
    }
  }
});

test('fx_rates_month: ‹ листает до месяца первого курса, › — до текущего', () => {
  for (const t of [T, FIRST_OF_MONTH]) {
    const db = fresh();
    const M0 = t.slice(0, 7), M1 = ym(t, -1), M2 = ym(t, -2), M3 = ym(t, -3);
    assert.equal(fxRatesMonth(db, {}, ADMIN, at(t)).prev_month, null, t + ': курсов нет — листать некуда');
    put(db, dd(M3, 20), 11900);
    assert.equal(fxRatesMonth(db, { month: M0 }, ADMIN, at(t)).prev_month, M1, t);
    assert.equal(fxRatesMonth(db, { month: M2 }, ADMIN, at(t)).prev_month, M3, t);
    assert.equal(fxRatesMonth(db, { month: M3 }, ADMIN, at(t)).prev_month, null, t + ': раньше первого курса не листает');
    assert.equal(fxRatesMonth(db, { month: M3 }, ADMIN, at(t)).next_month, M2, t);
    assert.equal(fxRatesMonth(db, { month: M1 }, ADMIN, at(t)).next_month, M0, t);
  }
});

test('fx_rates_month: високосный февраль и смена года', () => {
  const db = fresh();
  assert.equal(fxRatesMonth(db, { month: '2024-02' }, ADMIN, at(T)).days.length, 29);
  assert.equal(fxRatesMonth(db, { month: '2025-02' }, ADMIN, at(T)).days.length, 28);
  assert.equal(fxRatesMonth(db, { month: '2025-01' }, ADMIN, at(T)).next_month, '2025-02');
  assert.equal(fxRatesMonth(db, { month: '2024-12' }, ADMIN, at(T)).next_month, '2025-01');
  put(db, '2024-12-31', 12900);
  assert.equal(fxRatesMonth(db, { month: '2025-01' }, ADMIN, at(T)).prev_month, '2024-12');
});

test('fx_rates_month: неверный и будущий месяц — 400', () => {
  const db = fresh();
  for (const month of ['2026-13', '2026-00', '2026-1', '26-12', 'декабрь', 202612, '2026-12-01']) {
    assert.throws(() => fxRatesMonth(db, { month }, ADMIN, at(T)),
      (e) => e.status === 400 && e.message === 'Месяц — в виде ГГГГ-ММ.', String(month));
  }
  for (const t of [T, FIRST_OF_MONTH, NEW_YEARS_EVE]) {
    assert.throws(() => fxRatesMonth(db, { month: ym(t, 1) }, ADMIN, at(t)),
      (e) => e.status === 400 && e.message === 'Этот месяц ещё не наступил.', t);
    assert.doesNotThrow(() => fxRatesMonth(db, { month: t.slice(0, 7) }, ADMIN, at(t)), t);
  }
});

test('fx_rates_month: ответ — ровно те поля, что ждёт окно', () => {
  const db = fresh();
  put(db, T, 12000);
  const r = fxRatesMonth(db, {}, ADMIN, at(T));
  assert.deepEqual(Object.keys(r).sort(), ['days', 'month', 'next_month', 'prev_month', 'settings', 'today']);
  assert.deepEqual(Object.keys(r.days[0]).sort(), ['buy', 'carried_from', 'day', 'saved_by_name', 'sell', 'source']);
  assert.deepEqual(Object.keys(r.settings).sort(), ['auto_fetch', 'last_error', 'last_try_at']);
});

test('fx_rates_month: смотрят админ, финансист и кассир (и по доп. роли); другим — 403', () => {
  const db = fresh();
  for (const u of [ADMIN, FINANCE, CASHIER, NURSE_PLUS_CASHIER, CASHIER_PLUS_FINANCE]) {
    assert.doesNotThrow(() => fxRatesMonth(db, {}, u, at(T)), u.role + '+' + u.extra_roles);
  }
  for (const u of [NURSE, REGISTRAR, DOCTOR]) assert.throws(() => fxRatesMonth(db, {}, u, at(T)), notGranted, u.role);
  assert.throws(() => fxRatesMonth(db, {}, null, at(T)), (e) => e.status === 401);
});

// Единственный тест без deps: RPC, как его зовёт сервер. «Сегодня» — настоящий день
// клиники (прочитанный до или после вызова: вызов может попасть на полночь), и из
// аргументов запроса его не подменить — запись в RPC передаёт только три аргумента.
test('fx_rates_month как RPC: настоящее «сегодня», из args его не подменить', () => {
  const db = fresh();
  const before = today(db);
  const r = getRpc('fx_rates_month')(db, { today: '2000-01-15', deps: { today: '2000-01-15' } }, CASHIER);
  const after = today(db);
  assert.match(r.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(r.today === before || r.today === after, `today ${r.today}, ждали ${before} или ${after}`);
  assert.equal(r.month, r.today.slice(0, 7));
});

test('правка курса: финансист и доп. роль «Финансист» могут, кассир — 403 «Финансы»', async () => {
  const db = fresh();
  const t = today(db);
  assert.equal(fxRateSet(db, { day: t, buy: '12 345' }, FINANCE).rate.buy, 12345);
  assert.equal(fxRateSet(db, { day: t, buy: 12346 }, CASHIER_PLUS_FINANCE).rate.buy, 12346);
  assert.equal(fxSettingsSave(db, { auto_fetch: false }, FINANCE).settings.auto_fetch, 0);
  assert.ok(Array.isArray(fxRatesList(db, {}, FINANCE).rows));
  const page = async () => `<h3>Exchange rate <span>${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)}</span></h3>
  <table><tr><td><img alt="USD flag"></td><td data-label="Buy"><p>12350</p></td><td data-label="Sell"><p>12460</p></td></tr></table>`;
  const f = await fxFetchNow(db, {}, FINANCE, { fetchPage: page });
  assert.equal(f.ok, true);

  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, CASHIER), notGranted);
  assert.throws(() => fxSettingsSave(db, { auto_fetch: true }, CASHIER), notGranted);
  assert.throws(() => fxRatesList(db, {}, CASHIER), notGranted);
  await assert.rejects(fxFetchNow(db, {}, CASHIER, { fetchPage: page }), notGranted);
  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, null), (e) => e.status === 401);
});

test('fx_rate_for по-прежнему открыт любому вошедшему', () => {
  const db = fresh();
  put(db, today(db), 12000);
  for (const u of [NURSE, REGISTRAR, DOCTOR, CASHIER]) assert.equal(fxRateFor(db, {}, u).rate.buy, 12000);
});
