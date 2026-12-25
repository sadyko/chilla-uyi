// DAILY_REPORT_V1 — итог дня в Telegram-группу.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { collectDailyReport, formatDailyReport, humanDay } from './daily-report.js';

// Clinic days are LOCAL days (server/services/domain/day.js). A UTC date here made
// these tests fail between 00:00 and 05:00 at UTC+5.
const localYmd = (d = new Date()) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
const day = () => localYmd();

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (1,'c','x','cashier','Кас')").run();
  // Отделения приходят из миграций — заводим своё, не занимая чужой id.
  db.prepare("INSERT INTO departments (name) VALUES ('Тестовая лаборатория')").run();
  db.prepare("INSERT INTO patients (id,full_name) VALUES (1,'Пациент')").run();
  return db;
}
let seq = 0;
const DEPT = (db) => db.prepare("SELECT id FROM departments WHERE name = 'Тестовая лаборатория'").get().id;
function paid(db, amount, method = 'cash', deptId) {
  if (deptId === undefined) deptId = DEPT(db);
  const n = ++seq;
  const sid = db.prepare("INSERT INTO services (name, price, department_id) VALUES (?,?,?) RETURNING id")
    .get('Услуга ' + n, amount, deptId).id;
  const inv = db.prepare(
    `INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, paid_at)
     VALUES (?,1,?,0,?,?,'paid', strftime('%Y-%m-%dT%H:%M:%SZ','now')) RETURNING id`).get('INV-' + n, amount, amount, amount).id;
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,?,1,?,?)")
    .run(inv, sid, 'Услуга ' + n, amount, amount);
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?,?,?,1)").run(inv, amount, method);
  return inv;
}

test('в отчёт попадают деньги, визиты и новые карты за день', () => {
  const db = seed();
  paid(db, 300000, 'cash');
  paid(db, 200000, 'card');
  db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (1, date('now','localtime'), 'arrived')").run();

  const r = collectDailyReport(db, day());
  assert.equal(r.money.total, 500000);
  assert.equal(r.money.payments, 2);
  assert.equal(r.visits, 1);
  assert.equal(r.patients_new, 1, 'карта заведена сегодня же');
  db.close();
});

// DEPOSIT_REVENUE_V1 — кошелёк не приход: эти деньги клиника получила, когда
// принимала депозит. В дневной выручке они были бы посчитаны второй раз.
test('оплата кошельком в выручку дня не попадает', () => {
  const db = seed();
  paid(db, 300000, 'cash');
  paid(db, 999000, 'wallet');
  assert.equal(collectDailyReport(db, day()).money.total, 300000);
  db.close();
});

test('деньги разложены по способам оплаты', () => {
  const db = seed();
  paid(db, 300000, 'cash');
  paid(db, 200000, 'card');
  const m = Object.fromEntries(collectDailyReport(db, day()).byMethod.map((x) => [x.method, x.total]));
  assert.deepEqual(m, { cash: 300000, card: 200000 });
  db.close();
});

// USD_PAY_V1 — доллары видны рядом со своей стоимостью в сумах.
test('доллары в списке способов: сумы и $ рядом', () => {
  const db = seed();
  const inv = paid(db, 1200000, 'usd');
  db.prepare('UPDATE payments SET usd_amount = 100, fx_rate = 12000 WHERE invoice_id = ?').run(inv);
  paid(db, 300000, 'cash');
  const rep = collectDailyReport(db, day());
  assert.equal(rep.byMethod.find((x) => x.method === 'usd').usd, 100);
  const text = formatDailyReport(rep);
  assert.match(text, /Доллары — 1\D200\D000[^\n]*\(\$100\)/);
  assert.doesNotMatch(text, /Наличные — [^\n]*\(\$/, 'у сумовых способов $ не пишется');
  db.close();
});

// Услуги без отделения на боевых данных дают самую крупную строку. Прятать её
// нельзя: отчёт, в котором суммы не сходятся, хуже отсутствующего.
test('услуги без отделения показаны отдельной строкой, а не спрятаны', () => {
  const db = seed();
  paid(db, 100000, 'cash', DEPT(db));
  paid(db, 400000, 'cash', null);
  const r = collectDailyReport(db, day());
  const names = r.byDept.map((d) => d.name);
  assert.ok(names.includes('(без отделения)'), names.join(', '));
  assert.equal(r.byDept.reduce((n, d) => n + d.total, 0), 500000, 'сумма по отделениям = выручке дня');
  db.close();
});

test('вчерашние деньги в сегодняшний отчёт не попадают', () => {
  const db = seed();
  const inv = paid(db, 300000, 'cash');
  db.prepare("UPDATE payments SET paid_at = datetime('now','-1 day') WHERE invoice_id = ?").run(inv);
  assert.equal(collectDailyReport(db, day()).money.total, 0);
  db.close();
});

// --- текст ------------------------------------------------------------------
const base = {
  day: '2026-09-19', money: { total: 0, payments: 0 }, byMethod: [], invoices_paid: 0,
  debt: { total: 0, invoices: 0 }, visits: 0, patients_new: 0, inpatient: 0,
  byDept: [], byGroup: [], crm: { total: 0, came: 0, became: 0 },
};

test('пустой день — короткая фраза, а не таблица нулей', () => {
  const text = formatDailyReport(base);
  assert.match(text, /не было ни оплат, ни визитов/);
  assert.ok(!text.includes('По отделениям'), 'пустых разделов быть не должно');
});

test('дата читается человеком, а не как 2026-09-19', () => {
  assert.equal(humanDay('2026-09-19'), '19 сентября, суббота');
  assert.match(formatDailyReport(base), /19 сентября/);
});


test('нулевые разделы не печатаются', () => {
  const text = formatDailyReport({ ...base, money: { total: 500000, payments: 2 }, visits: 3 });
  assert.ok(!text.includes('Заявок'), 'колл-центра не было — раздела нет');
  assert.ok(!text.includes('Долг'), 'долга нет — строки нет');
  assert.ok(!text.includes('В стационаре'), 'стационар пуст — строки нет');
});

// DAILY_REPORT_V3 — разрезы выручки вернулись, и их ДВА: владелец попросил
// показывать и отделения, и группы услуг. Разрез обязан сходиться с суммой дня,
// иначе он не разрез, а набор чисел рядом.
test('оба разреза печатаются и сходятся с выручкой дня', () => {
  const text = formatDailyReport({
    ...base,
    money: { total: 300000, payments: 3 },
    byDept: [{ name: 'ЛОР', total: 200000 }, { name: '(без отделения)', total: 100000 }],
    byGroup: [{ name: 'Консультации', total: 300000 }],
  });
  assert.ok(text.includes('По отделениям'), text);
  assert.ok(text.includes('По группам услуг'), text);
  assert.ok(text.includes('(без отделения) — 100 000'), 'незаполненный справочник показываем, а не прячем');
});

// Справочник растёт без спроса. Хвост сворачиваем, но НЕ молча: свёрнутая без
// следа строка читается как «это всё», и разрез перестаёт сходиться с днём.
test('длинный разрез сворачивается с явным остатком', () => {
  const byDept = Array.from({ length: 12 }, (_, i) => ({ name: `Отд ${i + 1}`, total: (12 - i) * 1000 }));
  const text = formatDailyReport({ ...base, money: { total: 78000, payments: 1 }, byDept });
  assert.ok(text.includes('Отд 8'), 'первые восемь на месте');
  assert.ok(!text.includes('Отд 9 —'), 'девятая свёрнута');
  assert.ok(text.includes('и ещё 4 — 10 000'), text);
});

// Нулевые строки — шум: справочник большой, работает каждый день малая часть.
test('пустой разрез не печатается вовсе', () => {
  const text = formatDailyReport({
    ...base, money: { total: 300000, payments: 3 },
    byDept: [{ name: 'ЛОР', total: 300000 }], byGroup: [{ name: 'Хирургия', total: 0 }],
  });
  assert.ok(!text.includes('По группам услуг'), text);
});

// Группы услуг считаются тем же правилом дележа платежа, что и отделения, —
// правило одно на оба разреза, и копий у него быть не должно.
test('разрез по группам услуг не раздувается счётом из нескольких услуг', () => {
  const db = seed();
  const g = db.prepare("INSERT INTO service_types (name) VALUES ('Хирургия') RETURNING id").get().id;
  const s1 = db.prepare("INSERT INTO services (name, price, type_id) VALUES ('А',300000,?) RETURNING id").get(g).id;
  const s2 = db.prepare("INSERT INTO services (name, price) VALUES ('Б',100000) RETURNING id").get().id;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status)
                          VALUES ('INV-G',1,400000,0,400000,400000,'paid') RETURNING id`).get().id;
  for (const [sid, t] of [[s1, 300000], [s2, 100000]]) {
    db.prepare('INSERT INTO invoice_items (invoice_id, service_id, quantity, unit_price, total) VALUES (?,?,1,?,?)').run(inv, sid, t, t);
  }
  // paid_at хранится в UTC с 'Z' — ровно так, как пишет приложение (см. paid()
  // выше). Здесь стояло datetime('now','localtime'): время сохранялось уже
  // местным, а inLocalRange переводил его в местное ВТОРОЙ раз. Лишние +5 часов
  // никого не трогали до 19:00, а после — переносили платёж на завтра, и тест
  // падал каждый вечер, ничего не сломавшись. Такие тесты врут дважды: сначала
  // молчат, когда надо падать, потом падают, когда всё цело.
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, paid_at)
              VALUES (?,400000,'cash', strftime('%Y-%m-%dT%H:%M:%SZ','now'))`).run(inv);

  const by = Object.fromEntries(collectDailyReport(db, day()).byGroup.map((x) => [x.name, x.total]));
  assert.equal(by['Хирургия'], 300000);
  assert.equal(by['(без группы)'], 100000, 'услуга без группы — отдельной строкой');
  db.close();
});

// Первое число обязано отвечать на вопрос «сколько заработали сегодня» без
// чтения остального: в группе сообщение читают мельком.
test('сумма дня подписана «за день» прямо у числа', () => {
  const text = formatDailyReport({ ...base, money: { total: 500000, payments: 2 } });
  assert.match(text, /Принято за день: 500 000 сум/);
});

// DAILY_REPORT_V2 — долга в сообщении БОЛЬШЕ НЕТ.
//
// Общий долг клиники — единственное число не про этот день, и среди дневных
// цифр оно читалось как «столько задолжали сегодня». Владелец его убрал.
test('общего долга в сообщении нет', () => {
  const text = formatDailyReport({
    ...base, money: { total: 500000, payments: 2 }, debt: { total: 13282500, invoices: 63 },
  });
  assert.ok(!text.includes('Долг'), text);
  assert.ok(!text.includes('13 282 500'), 'ни числом, ни подписью');
});

// Расчёт долга при этом остаётся: он нужен экранным отчётам.
test('долг по-прежнему считается, просто не печатается', () => {
  const db = seed();
  paid(db, 300000, 'cash');
  db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status)
              VALUES ('INV-D',1,700000,0,700000,200000,'debt')`).run();
  assert.equal(collectDailyReport(db, day()).debt.total, 500000);
  db.close();
});


// Счёт с НЕСКОЛЬКИМИ позициями: платёж один, а строк несколько. Наивное
// соединение payments × invoice_items умножает платёж на число позиций, и
// сумма по отделениям становится больше выручки дня — отчёт начинает врать
// именно там, где его читают внимательнее всего.
test('счёт из нескольких услуг не раздувает выручку по отделениям', () => {
  const db = seed();
  const a = DEPT(db);
  const b = db.prepare("INSERT INTO departments (name) VALUES ('Второе отделение') RETURNING id").get().id;
  const s1 = db.prepare("INSERT INTO services (name, price, department_id) VALUES ('У1', 300000, ?) RETURNING id").get(a).id;
  const s2 = db.prepare("INSERT INTO services (name, price, department_id) VALUES ('У2', 100000, ?) RETURNING id").get(b).id;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, paid_at)
    VALUES ('INV-M',1,400000,0,400000,400000,'paid', strftime('%Y-%m-%dT%H:%M:%SZ','now')) RETURNING id`).get().id;
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,'У1',1,300000,300000)").run(inv, s1);
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,'У2',1,100000,100000)").run(inv, s2);
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?,400000,'cash',1)").run(inv);

  const r = collectDailyReport(db, day());
  assert.equal(r.money.total, 400000, 'принято ровно 400 000');
  const sum = r.byDept.reduce((n, d) => n + d.total, 0);
  assert.equal(sum, 400000, 'сумма по отделениям обязана совпасть с выручкой дня');
  const by = Object.fromEntries(r.byDept.map((d) => [d.name, d.total]));
  assert.equal(by['Тестовая лаборатория'], 300000, 'каждой услуге — своя доля платежа');
  assert.equal(by['Второе отделение'], 100000);
  db.close();
});

// EASYMED_REVIEW telegram-3 — счёт со СКИДКОЙ. Строки счёта хранят цену до
// скидки (billing.js: subtotal = Σ строк, total = subtotal − скидка), поэтому
// делить платёж по ii.total / i.total_amount значит раздавать строкам больше,
// чем пришло: при 10% скидки отделения складывались в 400 000 при «Принято за
// день» 360 000. Делитель — subtotal, как в reports.js.
test('скидка не раздувает разрезы: отделения и группы сходятся с выручкой дня', () => {
  const db = seed();
  const a = DEPT(db);
  const b = db.prepare("INSERT INTO departments (name) VALUES ('Второе отделение') RETURNING id").get().id;
  const s1 = db.prepare("INSERT INTO services (name, price, department_id) VALUES ('У1', 300000, ?) RETURNING id").get(a).id;
  const s2 = db.prepare("INSERT INTO services (name, price, department_id) VALUES ('У2', 100000, ?) RETURNING id").get(b).id;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount, status, paid_at)
    VALUES ('INV-SK',1,400000,40000,360000,360000,'paid', strftime('%Y-%m-%dT%H:%M:%SZ','now')) RETURNING id`).get().id;
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,'У1',1,300000,300000)").run(inv, s1);
  db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?,?,'У2',1,100000,100000)").run(inv, s2);
  db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id) VALUES (?,360000,'cash',1)").run(inv);

  const r = collectDailyReport(db, day());
  assert.equal(r.money.total, 360000, 'принято 360 000');
  assert.equal(r.byDept.reduce((n, d) => n + d.total, 0), 360000, 'отделения = выручке дня');
  assert.equal(r.byGroup.reduce((n, d) => n + d.total, 0), 360000, 'группы услуг = выручке дня');
  const by = Object.fromEntries(r.byDept.map((d) => [d.name, d.total]));
  assert.equal(by['Тестовая лаборатория'], 270000, 'скидка делится пропорционально строкам');
  assert.equal(by['Второе отделение'], 90000);
  db.close();
});
