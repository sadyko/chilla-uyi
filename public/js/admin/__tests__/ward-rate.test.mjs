// WARD_DECIDES_V1 — цену и тип койки задаёт палата, и только палата.

import { test } from 'node:test';
import assert from 'node:assert';
import { wardRate, billingMode, bedType, wardIsPriced } from '../../shared/ward-rate.js';

test('посуточная палата отдаёт цену за сутки', () => {
  const r = wardRate({ billing_mode: 'daily', price_per_day: 400000, price_per_hour: 50000 });
  assert.strictEqual(r.mode, 'daily');
  assert.strictEqual(r.rate, 400000);
});

test('почасовая палата отдаёт цену за час', () => {
  const r = wardRate({ billing_mode: 'hourly', price_per_day: 400000, price_per_hour: 50000 });
  assert.strictEqual(r.mode, 'hourly');
  assert.strictEqual(r.rate, 50000);
});

// Незаполненный режим — посуточный: так заведено большинство палат, и это
// тот же вывод, что делал прежний код.
test('без указанного режима считаем посуточно', () => {
  for (const m of [null, undefined, '', 'weekly', 42]) {
    assert.strictEqual(billingMode({ billing_mode: m }), 'daily', JSON.stringify(m));
  }
});

// Палата без цены — не ошибка: бывают отделения, где проживание не тарифицируют.
test('палата без цены даёт нулевую ставку и честно об этом говорит', () => {
  assert.strictEqual(wardRate({ price_per_day: 0 }).rate, 0);
  assert.strictEqual(wardIsPriced({ price_per_day: 0 }), false);
  assert.strictEqual(wardIsPriced({ price_per_day: 400000 }), true);
});

// Кривая настройка не должна превращаться в отрицательный счёт пациенту.
test('отрицательная и нечисловая цена считается отсутствующей', () => {
  for (const bad of [-100, NaN, 'дорого', null, undefined, {}]) {
    assert.strictEqual(wardRate({ price_per_day: bad }).rate, 0, JSON.stringify(bad));
  }
});

test('койки без палаты ставки не имеют', () => {
  // Поля проверяем поимённо, а не сравнением всего объекта: он растёт (сначала
  // wholeWard, потом surgical), и каждое расширение ломало эти тесты, ничего
  // при этом не сломав в приложении.
  for (const w of [null, undefined]) {
    assert.strictEqual(wardRate(w).mode, 'daily', String(w));
    assert.strictEqual(wardRate(w).rate, 0, String(w));
  }
});

test('тип койки — это тип её палаты', () => {
  assert.strictEqual(bedType({ type: 'icu' }), 'icu');
  assert.strictEqual(bedType({ type: '  maternity  ' }), 'maternity');
});

// Приписать койке без палаты тип «обычная» значило бы утверждать то, чего
// никто не задавал.
test('без палаты тип пустой, а не выдуманный', () => {
  for (const w of [null, undefined, {}, { type: '' }, { type: '   ' }, { type: 7 }]) {
    assert.strictEqual(bedType(w), '', JSON.stringify(w));
  }
});

// --- WHOLE_WARD_V1 — палата целиком -----------------------------------------
import { wardHasWholePrice, wardPrices } from '../../shared/ward-rate.js';

const WARD = { billing_mode: 'daily', price_per_day: 410000, price_whole_day: 600000,
               price_per_hour: 50000, price_whole_hour: 70000 };

// Цена «целиком» — ОТДЕЛЬНЫЙ тариф, а не число коек × цену койки: палата на две
// койки по 410 000 стоит целиком 600 000, а не 820 000.
test('палата целиком считается по своему тарифу, а не по койкам', () => {
  assert.strictEqual(wardRate(WARD, { wholeWard: true }).rate, 600000);
  assert.strictEqual(wardRate(WARD).rate, 410000, 'обычное поступление — по койке');
});

test('почасовая палата целиком тоже по своему тарифу', () => {
  const hourly = { ...WARD, billing_mode: 'hourly' };
  assert.strictEqual(wardRate(hourly, { wholeWard: true }).rate, 70000);
  assert.strictEqual(wardRate(hourly).rate, 50000);
});

// Тихо подставить цену койки значило бы выставить пациенту сумму, которой никто
// не назначал. Ноль виден сразу; чужая цена — нет.
test('без тарифа «целиком» ставка нулевая, а не цена койки', () => {
  const noWhole = { billing_mode: 'daily', price_per_day: 410000, price_whole_day: 0 };
  assert.strictEqual(wardRate(noWhole, { wholeWard: true }).rate, 0);
  assert.strictEqual(wardHasWholePrice(noWhole), false, 'и это видно заранее');
});

test('наличие тарифа «целиком» считается по режиму палаты', () => {
  assert.strictEqual(wardHasWholePrice(WARD), true);
  assert.strictEqual(wardHasWholePrice({ billing_mode: 'hourly', price_whole_hour: 70000 }), true);
  assert.strictEqual(wardHasWholePrice({ billing_mode: 'hourly', price_whole_day: 600000 }), false,
    'почасовой палате дневной тариф «целиком» не подходит');
});

test('обе цены палаты читаются раздельно', () => {
  assert.deepStrictEqual(wardPrices(WARD),
    { perBedDay: 410000, perBedHour: 50000, wholeDay: 600000, wholeHour: 70000 });
});

// --- WHOLE_WARD_V1 — соседние койки заняты вместе с палатой -----------------
import { wardsTakenWhole, bedBlockedByWholeWard } from '../../shared/ward-rate.js';

const ADM = (o) => ({ status: 'active', whole_ward: 0, ward_id: 7, ...o });

test('палата с госпитализацией «целиком» попадает в занятые', () => {
  assert.deepStrictEqual([...wardsTakenWhole([ADM({ whole_ward: 1 })])], [7]);
});

test('обычная госпитализация палату целиком не занимает', () => {
  assert.deepStrictEqual([...wardsTakenWhole([ADM({ whole_ward: 0 })])], []);
});

// Выписанный пациент палату не держит — иначе она осталась бы запертой навсегда.
test('выписанная госпитализация палату не держит', () => {
  for (const st of ['discharged', 'requested', 'cancelled']) {
    assert.deepStrictEqual([...wardsTakenWhole([ADM({ whole_ward: 1, status: st })])], [], st);
  }
});

test('мусор во входных данных не роняет разбор', () => {
  for (const bad of [null, undefined, [], [null], [{}], [ADM({ ward_id: null, whole_ward: 1 })]]) {
    assert.deepStrictEqual([...wardsTakenWhole(bad)], [], JSON.stringify(bad));
  }
});

// Ровно то, что было на экране: койка пуста, но занять её нельзя.
test('пустая койка в занятой целиком палате занять нельзя', () => {
  const taken = wardsTakenWhole([ADM({ whole_ward: 1 })]);
  assert.strictEqual(bedBlockedByWholeWard({ id: 2, ward_id: 7 }, taken), true);
  assert.strictEqual(bedBlockedByWholeWard({ id: 9, ward_id: 8 }, taken), false, 'соседняя палата свободна');
});

test('без занятых целиком палат ничего не блокируется', () => {
  const none = wardsTakenWhole([]);
  assert.strictEqual(bedBlockedByWholeWard({ id: 2, ward_id: 7 }, none), false);
  assert.strictEqual(bedBlockedByWholeWard(null, none), false);
});

// --- SURGICAL_RATE_V1 — единый тариф для хирургии ---------------------------
const SURG = { surgical_price_per_day: 200000, surgical_price_per_hour: 30000 };
const W = { billing_mode: 'daily', price_per_day: 410000, price_whole_day: 600000,
            price_per_hour: 50000, price_whole_hour: 70000 };

// В какой бы палате хирургический пациент ни лежал — цена одна.
test('хирургическое поступление считается по единому тарифу, а не по палате', () => {
  assert.strictEqual(wardRate(W, { surgical: SURG }).rate, 200000);
  assert.strictEqual(wardRate({ ...W, price_per_day: 250000 }, { surgical: SURG }).rate, 200000,
    'дешёвая палата тариф не меняет');
  assert.strictEqual(wardRate(W, { surgical: SURG }).surgical, true);
});

test('терапевтическое поступление по-прежнему считается по палате', () => {
  assert.strictEqual(wardRate(W).rate, 410000);
  assert.strictEqual(wardRate(W).surgical, false);
});

// Ноль в настройке — «тариф не задан», а не «бесплатно»: считаем по палате.
test('незаданный хирургический тариф возвращает к цене палаты', () => {
  assert.strictEqual(wardRate(W, { surgical: { surgical_price_per_day: 0 } }).rate, 410000);
  assert.strictEqual(wardRate(W, { surgical: null }).rate, 410000);
});

// «Палата целиком» выбирают осознанно, с ценой на экране, и платят именно за
// то, что палата будет только твоей. Такой выбор старше тарифа.
test('выбранная целиком палата старше хирургического тарифа', () => {
  const r = wardRate(W, { wholeWard: true, surgical: SURG });
  assert.strictEqual(r.rate, 600000);
  assert.strictEqual(r.wholeWard, true);
  assert.strictEqual(r.surgical, false);
});

test('почасовая палата берёт часовой хирургический тариф', () => {
  assert.strictEqual(wardRate({ ...W, billing_mode: 'hourly' }, { surgical: SURG }).rate, 30000);
});

test('отрицательный тариф из кривой настройки не применяется', () => {
  for (const bad of [-1, NaN, 'дорого', null]) {
    assert.strictEqual(wardRate(W, { surgical: { surgical_price_per_day: bad } }).rate, 410000, JSON.stringify(bad));
  }
});
