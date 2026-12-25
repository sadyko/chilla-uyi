// REVENUE_COLUMNS_V2 — семь колонок, которых не хватало в «Общей выручке»:
// группа услуги, амбулаторно/стационар, сумма после налога, тип покрытия,
// плательщик, реферал и его выплата.
//
// Три из них живая база проверить не может: госпитализаций, связанных со
// счетами, в ней пока нет ни одной, ставок вознаграждения — ни одной, а
// плательщик указан всего у двух счетов из двух тысяч. Значит, эти пути держатся
// только на тесте: без него первая же операция в стационаре или первая заведённая
// ставка реферала попадёт в отчёт непроверенной.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ownerReport, runReport } from './reports.js';

const user = { id: 1, role: 'admin' };
const FROM = '2000-01-01';
const TO   = '2100-01-01';

// Один счёт на одну услугу. Всё, что делает строку особенной, передаётся сюда.
function seed({
  price = 100000, qty = 1, taxRate = 6, discount = 0,
  typeId = null, legacyType = 'consultation',
  payer = null,            // { name, kind }
  referral = null,         // { name, category }
  rewards = [],            // [{ name, percent }]
  inpatient = false,
  phone = '',              // REVENUE_PATIENT_CONTACT_V1
  botPhone = null,         // как номер записан в telegram_links (там два формата)
  botRevoked = false,
} = {}) {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'r','x','registrar','Регистратор')").run();
  db.prepare("INSERT INTO patients (id, mrn, full_name, phone) VALUES (1,'P-1','Пациент',?)").run(phone);
  // PHONE_KEY_V1 — ключ считает миграция/старт сервера; в тесте карточку
  // заводим сырым INSERT, поэтому ключ проставляем так же, как это делает код.
  if (phone) db.prepare('UPDATE patients SET phone_local = ? WHERE id = 1').run(phone.replace(/\D/g, '').replace(/^998/, ''));
  if (botPhone) {
    db.prepare(`INSERT INTO telegram_links (chat_id, phone, revoked_at)
                VALUES ('555', ?, ?)`).run(botPhone, botRevoked ? '2026-01-01T00:00:00Z' : null);
  }

  // Справочник типов заполняют миграции (id 1..6), поэтому свой тип заводим
  // с заведомо свободным id, а не поверх готового.
  if (typeId) db.prepare('INSERT INTO service_types (id, name) VALUES (?,?)').run(typeId, 'Хирургия');
  db.prepare('INSERT INTO services (id, name, price, tax_rate, type, type_id) VALUES (1,?,?,?,?,?)')
    .run('Услуга', price, taxRate, legacyType, typeId);

  let payerId = null;
  if (payer) payerId = db.prepare('INSERT INTO payers (name, kind) VALUES (?,?)').run(payer.name, payer.kind).lastInsertRowid;

  let refId = null;
  if (referral) refId = db.prepare('INSERT INTO referral_sources (name, category) VALUES (?,?)')
    .run(referral.name, referral.category || '').lastInsertRowid;
  db.prepare("INSERT INTO visits (id, patient_id, visit_date, referral_source_id) VALUES (1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)").run(refId);

  for (const r of rewards) db.prepare('INSERT INTO referral_rewards (name, percent, active) VALUES (?,?,1)').run(r.name, r.percent);

  const subtotal = price * qty;
  db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, payer_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at)
              VALUES (1,'INV-1',1,1,?,?,?,?,?, 'paid', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
    .run(payerId, subtotal, discount, subtotal - discount, subtotal - discount);
  db.prepare(`INSERT INTO invoice_items (id, invoice_id, service_id, description, quantity, unit_price, total)
              VALUES (1,1,1,'Услуга',?,?,?)`).run(qty, price, subtotal);

  if (inpatient) {
    const admId = db.prepare(`INSERT INTO admissions (patient_id, admitted_at)
                              VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run().lastInsertRowid;
    db.prepare(`INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status, invoice_item_id)
                VALUES (?,1,?,?,?,'completed',1)`).run(admId, qty, price, subtotal);
  }
  return db;
}

// Одна строка отчёта как {колонка: значение} — тесты читаются по названию
// колонки, а не по её номеру: колонок 28, и порядковый номер здесь ничего не
// объясняет и ломается от любой вставки.
function row(db) {
  const r = runReport(db, { kind: 'total_revenue', from: FROM, to: TO }, user);
  assert.equal(r.rows.length, 1, 'ожидалась ровно одна строка');
  return Object.fromEntries(r.columns.map((c, i) => [c, r.rows[0][i]]));
}

test('группа услуг берётся из справочника типов', () => {
  assert.equal(row(seed({ typeId: 900 }))['Группа услуг'], 'Хирургия');
});

test('у услуги без type_id группа берётся из старого поля type', () => {
  // 15 из 553 услуг клиники так и остались на перечислении services.type.
  assert.equal(row(seed({ typeId: null, legacyType: 'lab' }))['Группа услуг'], 'Лаборатория');
  assert.equal(row(seed({ typeId: null, legacyType: 'radiology' }))['Группа услуг'], 'Лучевая диагностика');
});

test('незнакомый код типа не подставляет чужое название', () => {
  assert.equal(row(seed({ typeId: null, legacyType: 'other' }))['Группа услуг'], 'Прочее');
});

test('строка без связи со стационаром — амбулаторная', () => {
  assert.equal(row(seed())['Тип приёма'], 'Амбулаторно');
});

test('строка, выставленная из госпитализации, — стационарная', () => {
  assert.equal(row(seed({ inpatient: true }))['Тип приёма'], 'Стационар');
});

test('связь со стационаром не размножает строку счёта', () => {
  // EXISTS вместо JOIN: две записи стационара на одну строку счёта (так бывает
  // после перевыставления) не должны удвоить выручку.
  const db = seed({ inpatient: true });
  db.prepare(`INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status, invoice_item_id)
              VALUES (1,1,1,100000,100000,'completed',1)`).run();
  const r = runReport(db, { kind: 'total_revenue', from: FROM, to: TO }, user);
  assert.equal(r.rows.length, 1, 'одна строка счёта — одна строка отчёта');
});

test('после налога = после скидки минус налог', () => {
  const r = row(seed({ price: 100000, discount: 20000, taxRate: 6 }));
  assert.equal(r['После скидки'], 80000);
  assert.equal(r['Налог'], 4800);
  assert.equal(r['После налога'], 75200);
});

test('при нулевом налоге «после налога» равно «после скидки»', () => {
  const r = row(seed({ taxRate: 0 }));
  assert.equal(r['После налога'], r['После скидки']);
});

test('счёт без плательщика — платит сам пациент', () => {
  const r = row(seed());
  assert.equal(r['Тип покрытия'], 'Сам пациент', 'пустая клетка не отличала бы «нет данных» от «платит сам»');
  assert.equal(r['Плательщик'], '');
});

test('страховой счёт называет и тип покрытия, и плательщика', () => {
  const r = row(seed({ payer: { name: 'Apex Insurance', kind: 'insurance' } }));
  assert.equal(r['Тип покрытия'], 'Страховая');
  assert.equal(r['Плательщик'], 'Apex Insurance');
});

test('государственный и корпоративный плательщики названы по-русски', () => {
  assert.equal(row(seed({ payer: { name: 'ФМС', kind: 'government' } }))['Тип покрытия'], 'Государственный');
  assert.equal(row(seed({ payer: { name: 'ФМС', kind: 'state' } }))['Тип покрытия'], 'Государственный');
  assert.equal(row(seed({ payer: { name: 'Завод', kind: 'corporate' } }))['Тип покрытия'], 'Корпоративный');
});

test('незнакомый вид плательщика печатается как есть, а не подменяется', () => {
  assert.equal(row(seed({ payer: { name: 'X', kind: 'barter' } }))['Тип покрытия'], 'barter');
});

test('выплата реферала считается от суммы после скидки', () => {
  const r = row(seed({
    price: 100000, discount: 20000,
    referral: { name: 'Доктор Иванов', category: 'Врачи' },
    rewards: [{ name: 'Доктор Иванов', percent: 10 }],
  }));
  assert.equal(r['Реферал'], 'Доктор Иванов');
  assert.equal(r['% реферала'], 10);
  assert.equal(r['Выплата реферала'], 8000, '10% от 80 000, а не от 100 000');
});

test('ставка по категории применяется, когда именной нет', () => {
  const r = row(seed({
    referral: { name: 'Доктор Иванов', category: 'Врачи' },
    rewards: [{ name: 'Врачи', percent: 5 }],
  }));
  assert.equal(r['% реферала'], 5);
  assert.equal(r['Выплата реферала'], 5000);
});

test('именная ставка сильнее категорийной', () => {
  const r = row(seed({
    referral: { name: 'Доктор Иванов', category: 'Врачи' },
    rewards: [{ name: 'Врачи', percent: 5 }, { name: 'Доктор Иванов', percent: 12 }],
  }));
  assert.equal(r['% реферала'], 12);
});

test('реферал без ставки — ноль, а не пустота', () => {
  const r = row(seed({ referral: { name: 'Доктор Иванов', category: 'Врачи' } }));
  assert.equal(r['% реферала'], 0);
  assert.equal(r['Выплата реферала'], 0);
});

test('без реферала колонки выплаты пустые, а не нулевые', () => {
  // Ноль в колонке выплаты означал бы «направил, но не заработал»; здесь
  // направления не было вовсе, и складывать тут нечего.
  const r = row(seed());
  assert.equal(r['Реферал'], '');
  assert.equal(r['% реферала'], '');
  assert.equal(r['Выплата реферала'], '');
});

test('построчные выплаты сходятся с итогом отчёта «Рефералы»', () => {
  // Два отчёта считают одно и то же разными путями. Разойдись они — по одному
  // рефералу было бы две суммы, и понять, какая верна, стало бы нельзя.
  const db = seed({
    price: 100000, discount: 20000,
    referral: { name: 'Доктор Иванов', category: 'Врачи' },
    rewards: [{ name: 'Доктор Иванов', percent: 10 }],
  });
  const line = row(db)['Выплата реферала'];
  const ref = runReport(db, { kind: 'referrals', from: FROM, to: TO }, user);
  assert.equal(ref.rows[0][ref.columns.indexOf('Вознаграждение')], line);
});

test('старые колонки остались на месте и в прежнем виде', () => {
  // Отчёт выгружают в Excel и сверяют с прошлыми выгрузками: переименование или
  // пропажа колонки ломает эти сверки молча.
  const r = runReport(seed(), { kind: 'total_revenue', from: FROM, to: TO }, user);
  for (const c of ['Дата', '№ счёта', 'Пациент', 'МРН', 'Услуга', 'Кол-во', 'Цена', 'Сумма',
                   'Скидка', 'После скидки', 'Налог %', 'Налог', 'Врач', 'Ставка врача',
                   'Доля врача', 'Филиал', 'Регистратор', 'Реферал', 'Статус'])
    assert.ok(r.columns.includes(c), 'пропала колонка ' + c);
  // 28 -> 30: REVENUE_PATIENT_CONTACT_V1 добавил «Телефон» и «Telegram-бот».
  // Число здесь не украшение: оно ловит колонку, добавленную мимоходом, — а
  // отчёт сверяют с прошлыми выгрузками в Excel, и лишний столбец сдвигает всё
  // правее него.
  assert.equal(r.columns.length, 30);
  assert.equal(new Set(r.columns).size, 30, 'названия колонок должны быть различимы');
  assert.equal(r.rows[0].length, r.columns.length, 'в строке столько же значений, сколько колонок');
});

// REFERRAL_DETAIL_V1 — расшифровка строки отчёта «Рефералы».
//
// Расшифровка, которая не сходится со строкой, из которой её открыли, хуже её
// отсутствия: два числа за одно и то же, и непонятно, какому верить. Поэтому
// проверяется не «список не пустой», а совпадение с точностью до сум.

function seedReferral() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'r','x','registrar','Регистратор')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (2,'d','x','doctor','Гаппоров Миролим')").run();
  db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (1,'P-1','Пациент Один')").run();
  db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (2,'P-2','Пациент Два')").run();
  const src = db.prepare("INSERT INTO referral_sources (name, category) VALUES ('Doctor Doctor','Внешный врач')").run().lastInsertRowid;
  const other = db.prepare("INSERT INTO referral_sources (name, category) VALUES ('Чужой источник','Внешный врач')").run().lastInsertRowid;
  db.prepare('INSERT INTO referral_rewards (name, percent, active) VALUES (?,?,1)').run('Внешный врач', 10);
  db.prepare('INSERT INTO services (id, name, price, tax_rate) VALUES (1,?,?,0)').run('Онкомаркер', 80000);

  // Два визита ОДНОГО источника — оба ведёт врач 2 — и один чужой.
  let n = 0;
  const add = (patient, srcId, price) => {
    const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, referral_source_id) VALUES (?,2,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)").run(patient, srcId).lastInsertRowid;
    const id = ++n;
    db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at)
                VALUES (?,?,?,?,?,0,?,?, 'paid', 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
      .run(id, 'INV-' + id, vid, patient, price, price, price);
    db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,1,'Онкомаркер',1,?,?)")
      .run(id, price, price);
  };
  add(1, src, 80000);
  add(2, src, 35000);
  add(1, other, 999000);
  return db;
}

const detail = (db, source) => runReport(db, { kind: 'referral_detail', source, from: FROM, to: TO }, user);

test('расшифровка сходится со строкой сводки до сума', () => {
  const db = seedReferral();
  const sum = runReport(db, { kind: 'referrals', from: FROM, to: TO }, user);
  const row = sum.rows.find((r) => r[0] === 'Doctor Doctor');
  const d = detail(db, 'Doctor Doctor');

  assert.equal(d.services_count, row[3], 'число услуг');
  assert.equal(d.total, row[6], 'вознаграждение');
  assert.equal(d.rows.reduce((a, x) => a + x[d.columns.indexOf('Сумма после скидки')], 0), row[4], 'сумма услуг');
});

test('расшифровка показывает, К КОМУ направлен пациент', () => {
  // Ради этой колонки кнопку и добавляли. Берётся врач ВИЗИТА: у анализа
  // исполнителя нет, и колонка «Врач» была бы из прочерков.
  const db = seedReferral();
  const d = detail(db, 'Doctor Doctor');
  const to = d.columns.indexOf('Направлен к врачу');
  assert.ok(to > -1, 'колонка есть');
  for (const r of d.rows) assert.equal(r[to], 'Гаппоров Миролим');
});

test('чужие направления в расшифровку не попадают', () => {
  const db = seedReferral();
  const d = detail(db, 'Doctor Doctor');
  assert.equal(d.rows.length, 2);
  assert.equal(d.rows.some((r) => r.includes('INV-3')), false, 'счёт чужого источника');
});

test('сводка отдаёт ключи строк — иначе кнопки «Детали» не будет', () => {
  const db = seedReferral();
  const sum = runReport(db, { kind: 'referrals', from: FROM, to: TO }, user);
  assert.equal(sum.row_ids.length, sum.rows.length, 'ключ на каждую строку');
  // EASYMED_REVIEW crm-marketing-medreps-6 — ключ — id источника (у тёзок имя одно).
  const idOf = (name) => db.prepare('SELECT id FROM referral_sources WHERE name = ?').get(name).id;
  assert.deepEqual(sum.row_ids, sum.rows.map((r) => idOf(r[0])), 'ключ — id источника этой строки');
});

test('итог печатается под колонкой «Вознаграждение», а не под статусом', () => {
  const db = seedReferral();
  const d = detail(db, 'Doctor Doctor');
  assert.equal(d.columns[d.total_col], 'Вознаграждение');
  assert.ok(d.total_col < d.columns.length - 1, 'после итоговой колонки есть ещё столбцы');
});

test('неизвестный источник даёт пустую расшифровку, а не весь отчёт', () => {
  const db = seedReferral();
  const d = detail(db, 'Нет такого');
  assert.equal(d.rows.length, 0);
  assert.equal(d.total, 0);
});

// REFERRAL_SOURCE_OWN_REWARD_V1 — свой договор с конкретным врачом.
//
// Здесь решается, СКОЛЬКО человеку заплатят, поэтому проверяется не «поле
// сохранилось», а порядок применения ставок: договор источника сильнее
// категории, а снятая галочка при пустом проценте означает ноль, а не возврат
// к общей ставке.

function seedOwn({ custom = 0, ownPct = null, ownGroups = null, catPct = 10, catGroups = null } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'r','x','registrar','Рег')").run();
  db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (1,'P-1','Пациент')").run();
  db.prepare('INSERT INTO service_types (id, name) VALUES (900, ?)').run('Лаборатория');
  db.prepare('INSERT INTO services (id, name, price, tax_rate, type_id) VALUES (1,?,?,0,900)').run('Анализ', 100000);

  db.prepare('INSERT INTO referral_source_categories (name, default_pct, group_rates, active) VALUES (?,?,?,1)')
    .run('Внешный врач', catPct, catGroups ? JSON.stringify(catGroups) : null);
  const src = db.prepare(`INSERT INTO referral_sources (name, category, custom_reward, default_pct, group_rates)
                          VALUES ('Doctor Doctor','Внешный врач',?,?,?)`)
    .run(custom, ownPct, ownGroups ? JSON.stringify(ownGroups) : null).lastInsertRowid;

  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, referral_source_id) VALUES (1,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)").run(src).lastInsertRowid;
  db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at)
              VALUES (1,'INV-1',?,1,100000,0,100000,100000,'paid',1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(vid);
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (1,1,'Анализ',1,100000,100000)").run();
  return db;
}
const rewardOf = (db) => {
  const r = runReport(db, { kind: 'referrals', from: FROM, to: TO }, user);
  return { reward: r.rows[0][6], mode: r.rows[0][2] };
};

test('галочка стоит — платим по ставке категории', () => {
  assert.equal(rewardOf(seedOwn({ custom: 0, catPct: 10 })).reward, 10000);
});

test('свой договор перекрывает категорию', () => {
  const r = rewardOf(seedOwn({ custom: 1, ownPct: 15, catPct: 10 }));
  assert.equal(r.reward, 15000, '15% по договору, а не 10% по категории');
  assert.match(r.mode, /договор/i, 'режим назван, иначе непонятно, откуда ставка');
});

test('свой договор заполнен НЕ ВЕЗДЕ — незаполненное считается по стандарту', () => {
  // Договор почти всегда частичный: «как обычно, но за хирургию 15%».
  // Незаполненная ставка означает «здесь по стандарту», а не «ноль».
  assert.equal(rewardOf(seedOwn({ custom: 1, ownPct: null, catPct: 10 })).reward, 10000);
});

test('ставка по группе, заданная на ДРУГУЮ группу, эту услугу не обнуляет', () => {
  // Услуга теста из группы 900; договор описывает только 901.
  assert.equal(rewardOf(seedOwn({ custom: 1, ownGroups: { 901: 25 }, catPct: 10 })).reward, 10000);
});

test('ЯВНЫЙ ноль в договоре — это ставка, а не пустота', () => {
  // «За эти услуги не платим» обязано остаться выразимым: для этого 0 вводят
  // руками. Пустое поле и 0 здесь значат разное.
  assert.equal(rewardOf(seedOwn({ custom: 1, ownPct: 0, catPct: 10 })).reward, 0);
  assert.equal(rewardOf(seedOwn({ custom: 1, ownGroups: { 900: 0 }, catPct: 10 })).reward, 0);
});

test('своя ставка по группе услуг сильнее своего же общего процента', () => {
  const r = rewardOf(seedOwn({ custom: 1, ownPct: 5, ownGroups: { 900: 20 }, catPct: 10 }));
  assert.equal(r.reward, 20000);
});

test('фиксированная сумма в своём договоре платится за единицу, а не процентом', () => {
  const r = rewardOf(seedOwn({ custom: 1, ownGroups: { 900: { k: 'fix', v: 7000 } }, catPct: 10 }));
  assert.equal(r.reward, 7000);
});

test('снятая галочка не задевает другие источники той же категории', () => {
  const db = seedOwn({ custom: 1, ownPct: 15, catPct: 10 });
  const other = db.prepare(`INSERT INTO referral_sources (name, category, custom_reward)
                            VALUES ('Второй врач','Внешный врач',0)`).run().lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, referral_source_id) VALUES (1,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)").run(other).lastInsertRowid;
  db.prepare(`INSERT INTO invoices (id, invoice_number, visit_id, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at)
              VALUES (2,'INV-2',?,1,100000,0,100000,100000,'paid',1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(vid);
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (2,1,'Анализ',1,100000,100000)").run();

  const r = runReport(db, { kind: 'referrals', from: FROM, to: TO }, user);
  const by = Object.fromEntries(r.rows.map((x) => [x[0], x[6]]));
  assert.equal(by['Doctor Doctor'], 15000, 'свой договор');
  assert.equal(by['Второй врач'], 10000, 'категория');
});

test('битые ставки в договоре не роняют отчёт', () => {
  const db = seedOwn({ custom: 1, ownPct: 12 });
  db.prepare("UPDATE referral_sources SET group_rates = 'не json' WHERE name = 'Doctor Doctor'").run();
  assert.equal(rewardOf(db).reward, 12000, 'падаем на общий процент договора');
});

// REVENUE_ADDED_BY_V1 — «кто это завёл».
//
// В отчёте уже был «Регистратор» — это создатель СЧЁТА. Кто набрал услуги в
// визит и кто вообще завёл карточку пациента, оттуда не видно, а вопрос про
// выработку сотрудников именно такой. Три разных человека, три разные колонки.

function seedAddedBy() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'a','x','registrar','Кассир Счётов')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (2,'b','x','registrar','Набрала Услуги')").run();
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (3,'c','x','registrar','Завела Пациента')").run();
  db.prepare("INSERT INTO patients (id,mrn,full_name,created_by) VALUES (1,'P-1','Пациент',3)").run();
  db.prepare('INSERT INTO services (id,name,price,tax_rate) VALUES (1,?,?,0)').run('Услуга', 100000);
  db.prepare("INSERT INTO visits (id,patient_id,visit_date) VALUES (1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run();
  db.prepare(`INSERT INTO invoices (id,invoice_number,visit_id,patient_id,subtotal,discount_amount,total_amount,paid_amount,status,created_by,created_at)
              VALUES (1,'INV-1',1,1,100000,0,100000,100000,'paid',1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run();
  db.prepare("INSERT INTO invoice_items (id,invoice_id,service_id,description,quantity,unit_price,total) VALUES (1,1,1,'Услуга',1,100000,100000)").run();
  db.prepare(`INSERT INTO visit_services (visit_id,service_id,quantity,unit_price,total,status,invoice_item_id,created_by)
              VALUES (1,1,1,100000,100000,'completed',1,2)`).run();
  return db;
}
const revRow = (db) => {
  const r = runReport(db, { kind: 'total_revenue', from: FROM, to: TO }, user);
  return Object.fromEntries(r.columns.map((c, i) => [c, r.rows[0][i]]));
};

test('три «кто» в одной строке не путаются между собой', () => {
  const r = revRow(seedAddedBy());
  assert.equal(r['Регистратор'], 'Кассир Счётов', 'создатель счёта');
  assert.equal(r['Добавил услугу'], 'Набрала Услуги');
  assert.equal(r['Добавил пациента'], 'Завела Пациента');
});

test('новые колонки стоят сразу за «Регистратором»', () => {
  const r = runReport(seedAddedBy(), { kind: 'total_revenue', from: FROM, to: TO }, user);
  assert.equal(r.columns[r.columns.indexOf('Регистратор') + 1], 'Добавил услугу');
  assert.equal(r.columns[r.columns.indexOf('Регистратор') + 2], 'Добавил пациента');
});

test('пациент без создателя не ломает строку', () => {
  // В живой базе created_by заполнен у 1730 карточек из 71647: у импортированных
  // пациентов создателя нет и быть не может, и это пустая клетка, а не сбой.
  const db = seedAddedBy();
  db.prepare('UPDATE patients SET created_by = NULL WHERE id = 1').run();
  assert.equal(revRow(db)['Добавил пациента'], '');
});

test('обратная связь со строкой визита не удваивает строку счёта', () => {
  // visit_services -> invoice_items связь «много к одному». Обычный LEFT JOIN
  // размножил бы строку счёта вместе с её суммой; здесь подзапрос.
  const db = seedAddedBy();
  db.prepare(`INSERT INTO visit_services (visit_id,service_id,quantity,unit_price,total,status,invoice_item_id,created_by)
              VALUES (1,1,1,100000,100000,'completed',1,3)`).run();
  const r = runReport(db, { kind: 'total_revenue', from: FROM, to: TO }, user);
  assert.equal(r.rows.length, 1, 'одна строка счёта — одна строка отчёта');
  assert.equal(r.rows[0][r.columns.indexOf('Сумма')], 100000, 'сумма не удвоилась');
});

// OWNER_BY_DEPARTMENT_V1 — выручка по отделениям в отчёте владельца.
//
// Главное здесь не «график построился», а то, что услуги БЕЗ отделения видны
// отдельной строкой. В живой базе на них приходится больше половины выручки
// (294 услуги из 774 отделения не имеют), и спрятать их — значит показать
// владельцу картину, где половины денег нет, но выглядит она полной.

function seedDepartments() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'r','x','registrar','Рег')").run();
  db.prepare("INSERT INTO patients (id,mrn,full_name) VALUES (1,'P-1','Пациент')").run();
  const dep = db.prepare("INSERT INTO departments (name, kind) VALUES ('Гинекология','clinical')").run().lastInsertRowid;
  db.prepare('INSERT INTO services (id,name,price,tax_rate,department_id) VALUES (1,?,?,0,?)').run('С отделением', 100000, dep);
  db.prepare('INSERT INTO services (id,name,price,tax_rate,department_id) VALUES (2,?,?,0,NULL)').run('Без отделения', 300000);
  db.prepare("INSERT INTO visits (id,patient_id,visit_date) VALUES (1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run();
  db.prepare(`INSERT INTO invoices (id,invoice_number,visit_id,patient_id,subtotal,discount_amount,total_amount,paid_amount,status,created_by,created_at)
              VALUES (1,'INV-1',1,1,400000,0,400000,400000,'paid',1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run();
  db.prepare("INSERT INTO invoice_items (invoice_id,service_id,description,quantity,unit_price,total) VALUES (1,1,'С отделением',1,100000,100000)").run();
  db.prepare("INSERT INTO invoice_items (invoice_id,service_id,description,quantity,unit_price,total) VALUES (1,2,'Без отделения',1,300000,300000)").run();
  return db;
}
const owner = (db) => ownerReport(db, { from: FROM, to: TO }, user);

test('выручка разложена по отделениям', () => {
  const r = owner(seedDepartments());
  const by = Object.fromEntries(r.byDepartment.map((x) => [x.name, x.value]));
  assert.equal(by['Гинекология'], 100000);
});

test('услуги без отделения — отдельная строка, а не пропажа', () => {
  const r = owner(seedDepartments());
  const noDep = r.byDepartment.find((x) => /без отделения/i.test(x.name));
  assert.ok(noDep, 'строка обязана быть');
  assert.equal(noDep.value, 300000);
});

test('сумма по отделениям равна выручке отчёта', () => {
  // Если строку «без отделения» когда-нибудь спрячут, этот тест упадёт — и
  // это правильно: график, не сходящийся с KPI над ним, вводит в заблуждение.
  const r = owner(seedDepartments());
  assert.equal(r.byDepartment.reduce((a, x) => a + x.value, 0), r.kpis.revenue);
});

test('подпись «без отделения» не выглядит названием отделения', () => {
  const r = owner(seedDepartments());
  const noDep = r.byDepartment.find((x) => /без отделения/i.test(x.name));
  assert.match(noDep.name, /^—.*—$/, 'тире по краям отличают её от настоящих названий');
});

test('отменённые счета в разбивку не попадают', () => {
  const db = seedDepartments();
  db.prepare("UPDATE invoices SET status='void' WHERE id=1").run();
  assert.equal(owner(db).byDepartment.length, 0);
});

// REVENUE_PATIENT_CONTACT_V1 — телефон рядом с именем и признак «есть бот».
//
// Телефон в отчёте нужен затем же, зачем он на стойке: по строке выручки
// перезванивают. Признак бота — чтобы видеть, кому результат уйдёт сам, а кого
// придётся набирать руками.

test('телефон пациента стоит сразу после имени', () => {
  const r = runReport(seed({ phone: '998900000021' }), { kind: 'total_revenue', from: FROM, to: TO }, user);
  const i = r.columns.indexOf('Пациент');
  assert.equal(r.columns[i + 1], 'Телефон', 'колонка стоит именно после имени');
  assert.equal(r.rows[0][i + 1], '998900000021');
});

test('бот не начат — так и написано', () => {
  assert.equal(row(seed({ phone: '998900000021' }))['Telegram-бот'], 'нет');
});

// В telegram_links номер лежит ДВУМЯ форматами: 329 записей из 343 с кодом
// страны, остальные без. Сравнение «в лоб» находило 11 связок из 343 — то есть
// теряло 96% и показывало «нет» почти всем, у кого бот есть.
test('бот найден, когда номер записан С кодом страны', () => {
  assert.equal(row(seed({ phone: '998900000021', botPhone: '998900000021' }))['Telegram-бот'], 'да');
});

test('бот найден, когда номер записан БЕЗ кода страны', () => {
  assert.equal(row(seed({ phone: '998900000021', botPhone: '900000021' }))['Telegram-бот'], 'да');
});

// Отозванная связка — это «бота больше нет»: человек отвязал номер или его
// заблокировали. Показывать «да» значило бы обещать доставку, которой не будет.
test('отозванная связка считается отсутствием бота', () => {
  assert.equal(row(seed({ phone: '998900000021', botPhone: '998900000021', botRevoked: true }))['Telegram-бот'], 'нет');
});

// Иностранный номер обрезать нельзя: последние девять цифр чужого номера
// случайно совпадут с узбекским ключом, и строка получит чужой бот.
test('иностранный номер не обрезается до узбекского ключа', () => {
  assert.equal(row(seed({ phone: '998750000042', botPhone: '4915750000042' }))['Telegram-бот'], 'нет');
});
