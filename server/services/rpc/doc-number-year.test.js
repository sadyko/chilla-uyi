// DOC_NUMBER_LOCAL_YEAR_V1 — год в номере счёта (INV-ГГ-…) и депозита (DEP-ГГ-…)
// — год КЛИНИКИ, а не UTC.
//
// strftime('%Y','now') — год по UTC. Клиника живёт в Asia/Tashkent (UTC+5): с 00:00
// до 05:00 1 января по местному времени UTC ещё в старом году, и счёт, выписанный в
// 03:00 1 января 2027-го, получал INV-26-… и продолжал счётчик 2026 года. Правило
// «сейчас — по часам клиники» записано в domain/day.js ('localtime').
//
// Часы SQLite тестом не переставить, поэтому strftime в этой базе подменён: «сейчас»
// — 2026-12-31T22:00:00Z (03:00 1 января 2027 в Ташкенте), а модификатор 'localtime'
// сдвигает на +5 часов, как на компьютере клиники. Подмена отвечает только на '%Y':
// другой формат — ошибка теста, а не тихий ответ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { nextInvoiceNumber } from './billing.js';
import { nextDepositNumber } from './deposits.js';

const NOW_UTC = Date.parse('2026-12-31T22:00:00Z');
const CLINIC_OFFSET_MS = 5 * 3600 * 1000;   // Asia/Tashkent, без перехода на летнее время

function dbAtNewYearNight() {
  const db = openDb(':memory:'); migrate(db);
  db.function('strftime', { varargs: true, deterministic: false }, (fmt, at, ...mods) => {
    if (fmt !== '%Y' || at !== 'now') throw new Error(`test clock: unexpected strftime(${fmt}, ${at})`);
    const local = mods.includes('localtime');
    return String(new Date(NOW_UTC + (local ? CLINIC_OFFSET_MS : 0)).getUTCFullYear());
  });
  return db;
}

test('счёт в 03:00 1 января по Ташкенту — номер нового года и новый счётчик', () => {
  const db = dbAtNewYearNight();
  db.prepare("INSERT INTO invoice_counters (year, next_seq) VALUES ('2026', 742)").run();

  assert.equal(nextInvoiceNumber(db), 'INV-27-00001');
  assert.equal(nextInvoiceNumber(db), 'INV-27-00002');
  assert.equal(db.prepare("SELECT next_seq FROM invoice_counters WHERE year = '2026'").get().next_seq, 742,
    'счётчик 2026 года не тронут');
  db.close();
});

test('депозит в 03:00 1 января по Ташкенту — DEP-27-…', () => {
  const db = dbAtNewYearNight();

  assert.match(nextDepositNumber(db), /^DEP-27-0*1$/);
  db.close();
});
