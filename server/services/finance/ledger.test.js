// FIN_LEDGER_V1 — общий модуль операций: доступ, дата начала, проверка дня,
// запись строки fin_entries и отмена (никогда не удаление).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { requireFin, requireStart, checkDay, categoryIdByCode, insertEntry, voidEntries, getStartDay, MAX_MONEY, MAX_USD } from './ledger.js';
import { RATE_MAX } from '../../../public/js/shared/fx.js';

const FIN = { id: 2, role: 'finance', extra_roles: [] };
const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2,'f','x','Финансист Тестов','finance')").run();
  return db;
};
const setStart = (db, day) => db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(day);
const status = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };
const BASE = { day: '2026-12-01', account: 'cash', currency: 'UZS', direction: 'out', amount: 1000, kind: 'expense', category_id: 21 };

test('requireFin: админ и финансист, в том числе доп. ролью; остальным 403', () => {
  requireFin({ id: 1, role: 'admin' });
  requireFin(FIN);
  requireFin({ id: 3, role: 'cashier', extra_roles: ['finance'] });
  for (const u of [{ id: 3, role: 'cashier' }, { id: 4, role: 'doctor', extra_roles: ['registrar'] }]) {
    assert.deepEqual(status(() => requireFin(u)), [403, 'Раздел «Финансы» вам не выдан.']);
  }
  assert.equal(status(() => requireFin(null))[0], 401);
});

test('requireStart / getStartDay: без даты начала — 400 с подсказкой', () => {
  const db = fresh();
  assert.equal(getStartDay(db), null);
  assert.deepEqual(status(() => requireStart(db)), [400, 'Сначала задайте дату начала на вкладке «Остатки денег».']);
  setStart(db, '2026-12-01');
  assert.equal(requireStart(db), '2026-12-01');
  assert.equal(getStartDay(db), '2026-12-01');
});

test('checkDay: формат, не раньше начала, не позже сегодня', () => {
  const db = fresh();
  assert.equal(status(() => checkDay(db, '2026-12-01'))[1], 'Сначала задайте дату начала на вкладке «Остатки денег».');
  setStart(db, '2026-12-01');
  const t = today(db);
  assert.equal(checkDay(db, '2026-12-01'), '2026-12-01');
  assert.equal(checkDay(db, t), t);
  for (const bad of ['2026-13-01', '2026-02-30', '01.12.2026', '', null, 20261201]) {
    assert.equal(status(() => checkDay(db, bad))[0], 400, String(bad));
  }
  assert.match(status(() => checkDay(db, '2026-11-30'))[1], /раньше даты начала/);
  const next = db.prepare("SELECT date(?, '+1 day') d").get(t).d;
  assert.match(status(() => checkDay(db, next))[1], /будущ/);
});

test('categoryIdByCode: системная статья по коду; неизвестный код — ошибка', () => {
  const db = fresh();
  assert.equal(categoryIdByCode(db, 'payout_salary'), 41);
  assert.equal(categoryIdByCode(db, 'till_collection'), 43);
  assert.throws(() => categoryIdByCode(db, 'nope'), /nope/);
});

test('insertEntry: пишет строку, автор и время — свои', () => {
  const db = fresh();
  const id = insertEntry(db, { ...BASE, rate: 12000, note: 'Хозтовары', counterparty: 'ООО Пример' }, FIN);
  const r = db.prepare('SELECT * FROM fin_entries WHERE id = ?').get(id);
  assert.equal(r.created_by, 2);
  assert.ok(r.created_at);
  assert.equal(r.voided_at, null);
  assert.deepEqual({ day: r.day, account: r.account, currency: r.currency, direction: r.direction, amount: r.amount,
    rate: r.rate, kind: r.kind, category_id: r.category_id, counterparty: r.counterparty, note: r.note },
  { ...BASE, rate: 12000, note: 'Хозтовары', counterparty: 'ООО Пример' });
  const id2 = insertEntry(db, { ...BASE, currency: 'USD', amount: 50, direction: 'in', kind: 'income', category_id: 8 }, FIN);
  assert.equal(db.prepare('SELECT amount, currency FROM fin_entries WHERE id = ?').get(id2).amount, 50);
  const id3 = insertEntry(db, { ...BASE, amount: 1234.5 }, FIN);
  const r3 = db.prepare('SELECT note, counterparty, rate, employee_id, transfer_id FROM fin_entries WHERE id = ?').get(id3);
  assert.deepEqual(r3, { note: '', counterparty: null, rate: null, employee_id: null, transfer_id: null });
});

test('insertEntry: правила строки — 400 по-русски', () => {
  const db = fresh();
  const bad = (o) => status(() => insertEntry(db, { ...BASE, ...o }, FIN));
  for (const amount of [0, -1, NaN, Infinity, '1000', null, 1e13]) assert.equal(bad({ amount })[0], 400, String(amount));
  assert.match(bad({ amount: 10.005 })[1], /двух знаков/);
  assert.match(bad({ currency: 'USD', amount: 10.5 })[1], /целое/);
  assert.match(bad({ account: 'card', currency: 'USD', amount: 10 })[1], /Касс/);
  assert.match(bad({ account: 'bank', currency: 'USD', amount: 10 })[1], /Касс/);
  assert.equal(bad({ account: 'safe' })[0], 400);
  assert.equal(bad({ currency: 'EUR' })[0], 400);
  assert.equal(bad({ direction: 'both' })[0], 400);
  assert.equal(bad({ kind: 'gift' })[0], 400);
  assert.equal(bad({ day: '1.12.2026' })[0], 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fin_entries').get().n, 0);
});

// Потолок долларов — столько, сколько по самому высокому курсу ещё влезает в
// потолок сумов: иначе пересчёт в сумы для отчёта вышел бы за MAX_MONEY.
test('insertEntry: слишком большая сумма — «Сумма слишком большая.», не «больше нуля»', () => {
  const db = fresh();
  assert.equal(MAX_USD, Math.floor(MAX_MONEY / RATE_MAX));
  assert.equal(MAX_USD, 10000000);
  const bad = (o) => status(() => insertEntry(db, { ...BASE, ...o }, FIN));
  assert.deepEqual(bad({ amount: MAX_MONEY + 1 }), [400, 'Сумма слишком большая.']);
  assert.deepEqual(bad({ amount: 1e13 }), [400, 'Сумма слишком большая.']);
  assert.deepEqual(bad({ currency: 'USD', amount: MAX_USD + 1 }), [400, 'Сумма слишком большая.']);
  assert.ok(insertEntry(db, { ...BASE, amount: MAX_MONEY }, FIN));
  assert.ok(insertEntry(db, { ...BASE, currency: 'USD', amount: MAX_USD }, FIN));
  assert.deepEqual(bad({ amount: Infinity }), [400, 'Сумма — число больше нуля.']);
});

test('voidEntries: отменяет живые строки по id, transfer_id или shift_id; ничего не удаляет', () => {
  const db = fresh();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (5,'k','x','Кассир Тестов','cashier')").run();
  const shift = db.prepare("INSERT INTO cash_shifts (cashier_id, status) VALUES (5, 'closed')").run().lastInsertRowid;
  const a = insertEntry(db, BASE, FIN);
  const t1 = insertEntry(db, { ...BASE, kind: 'transfer', category_id: null, transfer_id: 900 }, FIN);
  const t2 = insertEntry(db, { ...BASE, kind: 'transfer', category_id: null, account: 'bank', direction: 'in', transfer_id: 900 }, FIN);
  const s1 = insertEntry(db, { ...BASE, kind: 'shift', shift_id: shift }, FIN);
  const s2 = insertEntry(db, { ...BASE, kind: 'shift', shift_id: shift, direction: 'in' }, FIN);

  assert.equal(voidEntries(db, { id: a }, FIN, 'Ошибка суммы'), 1);
  assert.equal(voidEntries(db, { id: a }, FIN, 'ещё раз'), 0, 'уже отменённая не трогается');
  assert.equal(voidEntries(db, { transfer_id: 900 }, FIN, 'Перевод введён дважды'), 2);
  assert.equal(voidEntries(db, { shift_id: shift }, FIN, 'Сверка исправлена'), 2);

  const rows = db.prepare('SELECT id, voided_at, voided_by, void_reason FROM fin_entries ORDER BY id').all();
  assert.equal(rows.length, 5, 'строки остались');
  assert.ok(rows.every((r) => r.voided_at && r.voided_by === 2));
  assert.equal(rows.find((r) => r.id === a).void_reason, 'Ошибка суммы');
  assert.equal(rows.find((r) => r.id === t2).void_reason, 'Перевод введён дважды');
  assert.ok([t1, s1, s2].every((id) => rows.some((r) => r.id === id)));

  for (const where of [{}, { id: a, shift_id: shift }, { note: 'x' }, { id: 0 }, { id: 'a' }, null]) {
    assert.equal(status(() => voidEntries(db, where, FIN, 'x'))[0], 400, JSON.stringify(where));
  }
});
