// REFERRAL_CATEGORY_RATES_V1 (mig 072) + цепочка ставок вознаграждения.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { referralRewardPct, referralRewardForLine, referralRewards } from '../../services/rpc/reports.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('072 добавляет необязательные колонки стандарта категории', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(referral_source_categories)').all().map(c => c.name);
  assert.ok(cols.includes('default_pct') && cols.includes('group_rates'));
  db.prepare("INSERT INTO referral_source_categories (name) VALUES ('Внешный врач')").run();
  assert.equal(db.prepare('SELECT default_pct FROM referral_source_categories LIMIT 1').get().default_pct, null,
    'категория без стандарта остаётся законной');
  db.close();
});

// Цепочка: Вручную -> По группам -> Стандарт -> Общий (наследие) -> 0.
// Группа 7 — процент (10%), группа 8 — фиксированная сумма (50 000 за единицу).
const REW = {
  byName: new Map([['иванов и.', 12], ['внешный врач', 3]]),
  byCategory: new Map([['внешный врач', { defaultPct: 5, groups: new Map([
    [7, { pct: 10, fix: null }],
    [8, { pct: null, fix: 50000 }],
  ]) }]]),
};

test('ставка источника («Вручную») бьёт всё', () => {
  assert.deepEqual(referralRewardPct(REW, 'Иванов И.', 'Внешный врач', 7), { pct: 12, fix: null, mode: 'Вручную' });
});
test('группа услуги бьёт общий стандарт категории', () => {
  assert.deepEqual(referralRewardPct(REW, 'Петров', 'Внешный врач', 7), { pct: 10, fix: null, mode: 'По группам' });
});
// REFERRAL_FIXED_RATE_V1
test('групповая ставка может быть фиксированной суммой', () => {
  assert.deepEqual(referralRewardPct(REW, 'Петров', 'Внешный врач', 8), { pct: null, fix: 50000, mode: 'По группам' });
});
test('без групповой ставки — общий стандарт категории', () => {
  assert.deepEqual(referralRewardPct(REW, 'Петров', 'Внешный врач', 99), { pct: 5, fix: null, mode: 'Стандарт' });
});
test('категория без стандарта падает на именованную строку (наследие)', () => {
  const r = { byName: REW.byName, byCategory: new Map([['внешный врач', { defaultPct: null, groups: new Map() }]]) };
  assert.deepEqual(referralRewardPct(r, 'Петров', 'Внешный врач', 7), { pct: 3, fix: null, mode: 'Общий' });
});
test('ничего не задано — ноль, без исключений', () => {
  const r = { byName: new Map(), byCategory: new Map() };
  assert.deepEqual(referralRewardPct(r, 'Кто-то', 'Нет такой', null), { pct: 0, fix: null, mode: 'Общий' });
});
// REFERRAL_FIXED_RATE_V1 — деньги строки: процент от суммы после скидки против
// фикса за единицу (× количество, скидку игнорирует, как фикс-ставка врача).
test('вознаграждение строки: процент считается от суммы после скидки', () => {
  const ref = referralRewardPct(REW, 'Петров', 'Внешный врач', 7);   // 10%
  assert.equal(referralRewardForLine(ref, 90000, 3), 9000);          // 10% от 90 000, qty не влияет
});
test('вознаграждение строки: фикс платит за единицу и множится на количество', () => {
  const ref = referralRewardPct(REW, 'Петров', 'Внешный врач', 8);   // фикс 50 000
  assert.equal(referralRewardForLine(ref, 90000, 3), 150000);        // 50 000 × 3, сумма/скидка не важны
  assert.equal(referralRewardForLine(ref, 0, 1), 50000);             // qty по умолчанию 1
});
// Совместимость: старые данные хранят голое число (процент).
test('групповая ставка из голого числа читается как процент', () => {
  const r = { byName: new Map(), byCategory: new Map([['кат', { defaultPct: null, groups: new Map([[7, 15]]) }]]) };
  assert.deepEqual(referralRewardPct(r, 'X', 'Кат', 7), { pct: 15, fix: null, mode: 'По группам' });
});

// REFERRAL_FIXED_RATE_V1 — сквозной разбор JSON из БД: карта редактора со
// смешанными ставками (процент числом, фикс — { k:'fix', v }) должна дать
// правильные { pct, fix }. Это тот путь, по которому реально считаются деньги.
test('loader читает group_rates из БД: процент числом и фикс-объект', () => {
  const db = freshDb();
  db.prepare("INSERT INTO referral_source_categories (name, default_pct, group_rates) VALUES ('Внешный врач', 5, ?)")
    .run(JSON.stringify({ '7': 20, '8': { k: 'fix', v: 50000 } }));
  const rew = referralRewards(db);
  const cat = rew.byCategory.get('внешный врач');
  assert.deepEqual(cat.groups.get(7), { pct: 20, fix: null }, 'голое число = процент');
  assert.deepEqual(cat.groups.get(8), { pct: null, fix: 50000 }, 'объект k:fix = фикс');
  assert.equal(cat.defaultPct, 5);
  // и конец пути — деньги строки
  assert.equal(referralRewardForLine(referralRewardPct(rew, 'Кто', 'Внешный врач', 8), 90000, 2), 100000);
  db.close();
});
