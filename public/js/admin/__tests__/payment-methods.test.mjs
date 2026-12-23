// INVOICE_METHOD_COLUMN_V1 — «Способ оплаты» для отчёта «Счета».
//
// One invoice can be settled by SEVERAL payments with DIFFERENT methods
// (record_payment_split / SPLIT_PAY_V1 — часть наличными, часть картой), so the
// column is a set, not a value. Order is fixed by the vocabulary rather than by
// the order rows happen to come back in, so the same invoice always reads the
// same way and the Excel column stays sortable.

import { test } from 'node:test';
import assert from 'node:assert';
import { formatMethods, METHOD_RU, NON_CASH_INFLOW, countsAsInflow, INFLOW_SQL, inflowSql } from '../../shared/payment-methods.js';

test('a single method becomes its Russian label', () => {
  assert.strictEqual(formatMethods(['cash']), 'Наличные');
  assert.strictEqual(formatMethods(['card']), 'Карта');
});

test('a split payment lists every method used', () => {
  assert.strictEqual(formatMethods(['cash', 'card']), 'Наличные, Карта');
});

// The order rows arrive in is an accident of the query; the column must not be.
test('order is the vocabulary order, not the arrival order', () => {
  assert.strictEqual(formatMethods(['card', 'cash']), 'Наличные, Карта');
  assert.strictEqual(formatMethods(['acquiring', 'cash', 'transfer']), 'Наличные, Перевод, Эквайринг');
});

test('repeated payments by the same method are listed once', () => {
  assert.strictEqual(formatMethods(['cash', 'cash', 'cash']), 'Наличные');
});

// An unpaid invoice has no payments at all — the cell is simply empty, not '—'
// or 'Наличные' by default. A default here would report money that never moved.
test('no payments means an empty cell', () => {
  for (const empty of [[], null, undefined]) {
    assert.strictEqual(formatMethods(empty), '', JSON.stringify(empty));
  }
});

test('blank and non-string entries are ignored, not printed', () => {
  assert.strictEqual(formatMethods(['cash', '', null, undefined, 0]), 'Наличные');
});

// A method added to the DB before this map learns about it must still be
// visible: showing the raw key beats silently dropping a real payment.
test('an unknown method is shown raw rather than dropped', () => {
  assert.strictEqual(formatMethods(['cash', 'crypto']), 'Наличные, crypto');
  assert.strictEqual(formatMethods(['crypto']), 'crypto');
});

// DEPOSIT_REVENUE_V1 — 'wallet' joined the vocabulary, and it is the odd one
// out: the other four are money the cashier physically takes, while a wallet
// payment moves a balance the patient already paid in as a deposit. It settles
// an invoice but is NOT an inflow — see NON_CASH_INFLOW below, which is what
// keeps the same money out of revenue and the shift total twice.
test('the vocabulary matches what the cashier desk records', () => {
  assert.deepStrictEqual(
    Object.keys(METHOD_RU).sort(),
    ['acquiring', 'card', 'cash', 'transfer', 'usd', 'wallet'],   // USD_PAY_V1 — 'usd' joined (money in, like cash)
    'these are the methods a payment row can carry',
  );
});

test('only the wallet is excluded from money coming in', () => {
  assert.deepStrictEqual(NON_CASH_INFLOW, ['wallet']);
  for (const m of ['cash', 'card', 'transfer', 'acquiring', 'usd']) {
    assert.strictEqual(countsAsInflow(m), true, m + ' is real money arriving');
  }
  assert.strictEqual(countsAsInflow('wallet'), false, 'already counted when the deposit was taken');
  assert.strictEqual(countsAsInflow('crypto'), true, 'an unknown method is treated as real money, not hidden');
});

test('a non-array argument does not throw', () => {
  for (const bad of ['cash', 42, {}, true]) {
    assert.strictEqual(formatMethods(bad), '', JSON.stringify(bad));
  }
});

// DEPOSIT_REVENUE_V1 — правило «что считается приходом» записано ОДИН раз.
//
// Оно нужно и в JS (итог смены считает countsAsInflow построчно), и в SQL
// (выручка отчётов, «собрано за сегодня», деньги колл-центра). Раньше SQL-версия
// была отдельной литеральной строкой: добавь кто-нибудь второй безналичный
// способ в NON_CASH_INFLOW — и половина системы считала бы его приходом, а
// половина нет. Расхождение вылезло бы только при пересчёте кассы.
test('SQL-правило выводится из того же списка, что и JS-правило', () => {
    for (const m of NON_CASH_INFLOW) {
        assert.ok(INFLOW_SQL.includes(`'${m}'`), `${m} обязан быть исключён и в SQL`);
        assert.equal(countsAsInflow(m), false, `${m} обязан быть исключён и в JS`);
    }
});

test('сегодняшнее правило не изменилось ни на байт', () => {
    // Вывод не должен был поменять поведение: та же строка, что стояла руками.
    assert.equal(INFLOW_SQL, "method NOT IN ('wallet')");
});

test('фрагмент остаётся валидным SQL и подставляемым под алиас', () => {
    // callcenter.js подставляет алиас через INFLOW_SQL.replace('method', 'pay.method').
    assert.match(INFLOW_SQL, /^method NOT IN \('.+'\)$/);
    assert.equal(INFLOW_SQL.replace('method', 'pay.method'), "pay.method NOT IN ('wallet')");
});

test('наличные и карта приходом остаются', () => {
    for (const m of ['cash', 'card', 'transfer', 'acquiring']) {
        assert.equal(countsAsInflow(m), true, m);
        assert.equal(INFLOW_SQL.includes(`'${m}'`), false, m + ' не должен попасть в исключения');
    }
});

// DEPOSIT_REVENUE_V1 — тот же фрагмент для запросов с джойнами.
//
// Вызывающие приписывали алиас через INFLOW_SQL.replace('method', 'pay.method').
// Это верно, пока правило упоминает колонку один раз: replace со строковым
// аргументом заменяет ТОЛЬКО первое вхождение. Хелпер проставляет префикс при
// сборке, поэтому отстать от правила он не может.
test('алиас проставляется у КАЖДОГО упоминания колонки', () => {
    const sql = inflowSql('pay');
    const bare = sql.match(/(^|[^.\w])method\b/g) || [];
    assert.equal(bare.length, 0, 'осталось неквалифицированное упоминание: ' + sql);
    assert.ok(sql.startsWith('pay.method'));
});

test('без алиаса хелпер даёт ровно INFLOW_SQL', () => {
    assert.equal(inflowSql(), INFLOW_SQL);
    assert.equal(inflowSql(''), INFLOW_SQL);
    assert.equal(inflowSql(null), INFLOW_SQL);
});

test('исключения в алиасной версии те же, что и в обычной', () => {
    for (const m of NON_CASH_INFLOW) assert.ok(inflowSql('pay').includes(`'${m}'`), m);
});

test('мусорный алиас отклоняется, а не уезжает в текст SQL', () => {
    for (const bad of ['pay; DROP TABLE payments', 'pay method', '1pay', 'pay-1', 'pay.method']) {
        assert.throws(() => inflowSql(bad), /алиас/, bad);
    }
});
