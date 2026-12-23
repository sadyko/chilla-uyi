// FX_RATE_V1 — когда ходить на сайт банка: днём, раз в час, пока нет сегодняшнего курса.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldTry, runRateJobOnce } from './rate-job.js';
import { today } from '../domain/day.js';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';

const NOW = Date.parse('2026-12-23T05:00:00Z');
const base = { autoFetch: true, nowHour: 10, hasToday: false, lastTryAt: null, nowMs: NOW };

test('shouldTry: да — днём, без сегодняшнего курса, давно не пробовали', () => {
  assert.equal(shouldTry(base), true);
  assert.equal(shouldTry({ ...base, lastTryAt: '2026-12-23T03:59:00Z' }), true);
});

test('shouldTry: нет — выключено, курс есть, ночь, час не прошёл', () => {
  assert.equal(shouldTry({ ...base, autoFetch: false }), false);
  assert.equal(shouldTry({ ...base, hasToday: true }), false);
  assert.equal(shouldTry({ ...base, nowHour: 7 }), false);
  assert.equal(shouldTry({ ...base, nowHour: 20 }), false);
  assert.equal(shouldTry({ ...base, lastTryAt: '2026-12-23T04:30:00Z' }), false);
});

test('runRateJobOnce: выключено — на сайт не ходит', async () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare('UPDATE fx_settings SET auto_fetch = 0').run();
  let called = false;
  const r = await runRateJobOnce(db, { fetchPage: async () => { called = true; return ''; }, nowHour: 10 });
  assert.equal(r.tried, false);
  assert.equal(called, false);
});

test('shouldTry: отметка последней попытки из будущего не блокирует', () => {
  assert.equal(shouldTry({ ...base, lastTryAt: '2026-12-23T09:00:00Z' }), true);
});

const pageFor = (d, buy) => async () => `<h3>Exchange rate <span>${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}</span></h3>
  <table><tr><td><img alt="USD flag"></td><td data-label="Buy"><p>${buy}</p></td><td data-label="Sell"><p>${buy + 110}</p></td></tr></table>`;

test('runRateJobOnce: включено, курса за сегодня нет, день — ходит и сохраняет', async () => {
  const db = openDb(':memory:'); migrate(db);
  const t = today(db);
  let calls = 0;
  const r = await runRateJobOnce(db, { fetchPage: async () => { calls++; return pageFor(t, 12000)(); }, nowHour: 10 });
  assert.equal(r.tried, true); assert.equal(r.ok, true); assert.equal(r.saved, true);
  assert.equal(calls, 1);
  assert.equal(db.prepare('SELECT buy FROM fx_rates WHERE day = ?').get(t).buy, 12000);
});

test('runRateJobOnce: сегодняшний курс уже есть — на сайт не ходит', async () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, 12000, 'ofb')").run(today(db));
  let called = false;
  const r = await runRateJobOnce(db, { fetchPage: async () => { called = true; return ''; }, nowHour: 10 });
  assert.equal(r.tried, false); assert.equal(called, false);
});

test('startRateJob: возвращает оба таймера, чтобы сервер мог их остановить', async () => {
  const { startRateJob } = await import('./rate-job.js');
  const db = openDb(':memory:'); migrate(db);
  const handles = startRateJob(db);
  assert.equal(Array.isArray(handles), true); assert.equal(handles.length, 2);
  assert.ok(handles.every(Boolean));
  handles.forEach((h) => { clearTimeout(h); clearInterval(h); });
});
