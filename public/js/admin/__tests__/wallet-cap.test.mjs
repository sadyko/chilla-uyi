// WALLET_CAP_V1 — с депозита нельзя списать больше, чем на нём есть.
//
// В окне оплаты сумму можно было НАБРАТЬ любую: подрезка стояла только на
// переключении способа, а не на вводе. Кассир видел «Сдача пациенту 1 120 000»
// по счёту на 80 000 при остатке депозита в 1 000 000 — то есть окно предлагало
// выдать из кассы живые деньги под виртуальный остаток.

import { test } from 'node:test';
import assert from 'node:assert';
import { walletCap, clampWalletAmount } from '../../shared/payment-methods.js';

test('потолок — меньшее из остатка депозита и долга по счёту', () => {
  assert.strictEqual(walletCap(1000000, 80000), 80000, 'счёт меньше — платим ровно счёт');
  assert.strictEqual(walletCap(50000, 80000), 50000, 'депозит меньше — платим сколько есть');
  assert.strictEqual(walletCap(80000, 80000), 80000);
});

// Ровно случай со скриншота.
test('набранное сверх остатка подрезается, а не превращается в сдачу', () => {
  assert.strictEqual(clampWalletAmount(1200000, 1000000, 80000), 80000);
});

test('нехватка на депозите ограничивает платёж остатком депозита', () => {
  assert.strictEqual(clampWalletAmount(80000, 30000, 80000), 30000,
    'счёт на 80 000, на кошельке 30 000 — списать можно только 30 000');
});

test('пустой кошелёк не даёт списать ничего', () => {
  assert.strictEqual(clampWalletAmount(80000, 0, 80000), 0);
  assert.strictEqual(walletCap(0, 80000), 0);
});

// Сдача с депозита невозможна: потолок никогда не превышает долг по счёту.
test('потолок никогда не даёт переплаты по счёту', () => {
  for (const [bal, rem] of [[1000000, 80000], [999, 1], [5, 0]]) {
    assert.ok(walletCap(bal, rem) <= rem, `${bal}/${rem}`);
  }
});

test('отрицательное и мусор считаются нулём, а не большим потолком', () => {
  for (const bad of [null, undefined, NaN, 'abc', -5]) {
    assert.strictEqual(walletCap(bad, 80000), 0, JSON.stringify(bad));
    assert.strictEqual(walletCap(1000000, bad), 0, JSON.stringify(bad));
  }
  assert.strictEqual(clampWalletAmount(-100, 1000000, 80000), 0);
});

// Уже закрытый счёт: списывать нечего, даже если депозит полон.
test('по закрытому счёту с депозита не списывается ничего', () => {
  assert.strictEqual(clampWalletAmount(50000, 1000000, 0), 0);
});
