// CASHIER_NO_UNPAID_PRINT_V1 — контроль против увода наличных.
//
// Схема, которую этот тест закрывает: кассир берёт с пациента деньги, печатает
// БЛАНК СЧЁТА вместо чека и отдаёт его. На бланке стоят номера очереди, поэтому
// пациента спокойно принимают; платежа в базе нет, ящик сходится, счёт висит
// «не оплачен» — как будто человек просто не дошёл до кассы.
//
// Поэтому проверка тут не «функция вернула булево», а перечень состояний счёта,
// каждое из которых кассир видит в списке каждый день.

import test from 'node:test';
import assert from 'node:assert/strict';
import { moneyReceived } from './cashier-print.js';

const inv = (status, total, paid) => ({ status, total_amount: total, paid_amount: paid });

test('неоплаченный счёт бумаги из кассы не даёт', () => {
  assert.equal(moneyReceived(inv('unpaid', 170000, 0)), false);
});

test('долг — тоже не оплачен: денег не приносили', () => {
  assert.equal(moneyReceived(inv('debt', 4655000, 0)), false);
});

test('частичная оплата бумагу разрешает — за эти деньги документ положен', () => {
  assert.equal(moneyReceived(inv('partial', 170000, 70000)), true);
});

test('оплаченный — печатается', () => {
  assert.equal(moneyReceived(inv('paid', 170000, 170000)), true);
});

test('отменённый счёт без денег не печатается', () => {
  assert.equal(moneyReceived(inv('void', 260000, 0)), false);
});

test('решает факт получения денег, а не название статуса', () => {
  // Статусы прибавляются и переименовываются; список «плохих» однажды забыли бы
  // дополнить, и дыра открылась бы молча.
  assert.equal(moneyReceived({ status: 'какой-то-новый-статус', paid_amount: 0 }), false);
  assert.equal(moneyReceived({ status: 'какой-то-новый-статус', paid_amount: 50000 }), true);
});

test('битая строка трактуется как «денег не было»', () => {
  // Ошибка в сторону запрета: не напечатать бумагу — неудобство, напечатать
  // лишнюю — та самая дыра.
  for (const bad of [null, undefined, {}, { paid_amount: null }, { paid_amount: 'много' },
                     { paid_amount: NaN }, { paid_amount: -5000 }]) {
    assert.equal(moneyReceived(bad), false, JSON.stringify(bad));
  }
});

test('копейки — это тоже деньги', () => {
  assert.equal(moneyReceived({ paid_amount: 0.5 }), true);
  assert.equal(moneyReceived({ paid_amount: '70000' }), true, 'число строкой из JSON');
});
