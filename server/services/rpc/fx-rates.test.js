// FX_RATE_V1 — курс по дням: перенос на выходные, ручной курс главнее банка,
// ошибка банка видна в настройках.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { rateFor, fetchAndStore, fxRateFor, fxRateSet, fxRatesList, fxSettingsSave, fxFetchNow } from './fx-rates.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin' };
const CASHIER = { id: 2, role: 'cashier' };
const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Админ','admin')").run();   // saved_by ссылается на users
  return db;
};
const put = (db, day, buy, source = 'ofb') => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, ?, ?)").run(day, buy, source);
const pageFor = (d, buy) => async () => `<h3>Exchange rate <span>${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}</span></h3>
  <table><tr><td><img alt="USD flag"></td><td data-label="Buy"><p>${buy}</p></td><td data-label="Sell"><p>${buy + 110}</p></td></tr></table>`;

test('rateFor: выходные берут последний известный день', () => {
  const db = fresh();
  put(db, '2026-12-18', 11980);
  put(db, '2026-12-21', 12000);
  assert.equal(rateFor(db, '2026-12-20').buy, 11980);
  assert.equal(rateFor(db, '2026-12-21').buy, 12000);
  assert.equal(rateFor(db, '2026-12-25').day, '2026-12-21');
  assert.equal(rateFor(db, '2026-12-01'), null);
});

test('fetchAndStore: сохраняет под датой страницы, ошибку пишет в настройки', async () => {
  const db = fresh();
  const t = today(db);
  const r = await fetchAndStore(db, { fetchPage: pageFor(t, 12000) });
  assert.equal(r.ok, true);
  assert.equal(rateFor(db, t).buy, 12000);
  assert.equal(db.prepare('SELECT last_error FROM fx_settings').get().last_error, '');
  const bad = await fetchAndStore(db, { fetchPage: async () => { throw new Error('сайт банка не ответил'); } });
  assert.equal(bad.ok, false);
  assert.match(db.prepare('SELECT last_error FROM fx_settings').get().last_error, /не ответил/);
  assert.ok(db.prepare('SELECT last_try_at FROM fx_settings').get().last_try_at);
});

test('fetchAndStore: ручной курс банк не перезаписывает', async () => {
  const db = fresh();
  const t = today(db);
  put(db, t, 12050, 'manual');
  await fetchAndStore(db, { fetchPage: pageFor(t, 12000) });
  assert.equal(rateFor(db, t).buy, 12050);
  assert.equal(rateFor(db, t).source, 'manual');
});

test('fetchAndStore: скачок больше 15 % не сохраняется', async () => {
  const db = fresh();
  const t = today(db);
  put(db, '2000-01-01', 12000);
  const r = await fetchAndStore(db, { fetchPage: pageFor(t, 20000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /15/);
});

test('fx_rate_for: любой сотрудник, stale когда курс не сегодняшний', () => {
  const db = fresh();
  assert.deepEqual(fxRateFor(db, {}, CASHIER).rate, null);
  put(db, '2000-01-03', 12000);
  const r = fxRateFor(db, {}, CASHIER);
  assert.equal(r.rate.buy, 12000);
  assert.equal(r.stale, true);
  assert.throws(() => fxRateFor(db, {}, null), (e) => e.status === 401);
});

test('fx_rate_set: только админ и финансист, ручной курс, не в будущем', () => {
  const db = fresh();
  const t = today(db);
  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, CASHIER), (e) => e.status === 403);
  fxRateSet(db, { day: t, buy: '12 010' }, ADMIN);
  assert.equal(rateFor(db, t).source, 'manual');
  assert.equal(rateFor(db, t).buy, 12010);
  assert.throws(() => fxRateSet(db, { day: '2999-01-01', buy: 12000 }, ADMIN), /будущ/);
  assert.throws(() => fxRateSet(db, { day: t, buy: 50 }, ADMIN), /Курс/);
});

test('fx_rates_list и fx_settings_save: только админ и финансист', () => {
  const db = fresh();
  put(db, '2000-01-03', 12000);
  assert.throws(() => fxRatesList(db, {}, CASHIER), (e) => e.status === 403);
  const l = fxRatesList(db, {}, ADMIN);
  assert.equal(l.settings.auto_fetch, 1);
  assert.equal(l.rows.length, 1);
  fxSettingsSave(db, { auto_fetch: false }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 0);
});

test('fx_rate_set: несуществующая дата календаря отклоняется', () => {
  const db = fresh();
  assert.throws(() => fxRateSet(db, { day: '2026-02-30', buy: 12000 }, ADMIN), /Дата/);
  assert.throws(() => fxRateSet(db, { day: '2026-13-01', buy: 12000 }, ADMIN), /Дата/);
});

test('fx_settings_save: строка "false" выключает, а не включает', () => {
  const db = fresh();
  fxSettingsSave(db, { auto_fetch: 'false' }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 0);
  fxSettingsSave(db, { auto_fetch: '1' }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 1);
  fxSettingsSave(db, { auto_fetch: 0 }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 0);
  fxSettingsSave(db, { auto_fetch: true }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 1);
});

test('fx_fetch_now: кассиру нельзя, и на сайт банка он не ходит', async () => {
  const db = fresh();
  let called = false;
  await assert.rejects(fxFetchNow(db, {}, CASHIER, { fetchPage: async () => { called = true; return ''; } }), (e) => e.status === 403);
  assert.equal(called, false);
});
