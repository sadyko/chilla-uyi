// EASYMED_REVIEW client-i18n-4 — отказы сервера, в которые вставлено значение (день,
// название статьи, номер смены, сумма), раньше никогда не переводились: tr() ищет
// ключ буква в букву, а «Нет курса доллара на 24.12.2026 — …» каждый день другой.
// Шаблон с {слотами} был только у «Зарплаты» (finance-payroll.js), и только один.
// Теперь serverText() из i18n.js находит точный ключ или шаблон из SERVER_TEMPLATES.
//
// Тексты берутся у НАСТОЯЩИХ обработчиков на базе в памяти: перепишет сервер
// фразу — шаблон перестанет совпадать, и этот тест это покажет.
// EASYMED_REVIEW client-i18n-2 — то же для отказов депозита (deposits.js): касса
// клеила их после «Не удалось принять: » без перевода.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { today } from '../../../../server/services/domain/day.js';
import { finStartSet, finCategorySave, finEntryCreate } from '../../../../server/services/rpc/finance.js';
import { fxRateSet } from '../../../../server/services/rpc/fx-rates.js';
import { finShiftReconcile } from '../../../../server/services/rpc/finance-shifts.js';
import { recordPayment } from '../../../../server/services/rpc/billing.js';
import { cashMove } from '../../../../server/services/rpc/cashier.js';
import { createDeposit, acceptDeposit, cancelDeposit, refundDeposit } from '../../../../server/services/rpc/deposits.js';
import { payrollPayoutsCreate, payrollFill, payrollLineSave } from '../../../../server/services/rpc/payroll.js';

globalThis.document ??= { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window ??= { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, dispatchEvent() {}, addEventListener() {} };
globalThis.localStorage ??= window.localStorage;
globalThis.CustomEvent ??= class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const i18n = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');

const CYR = /[А-Яа-яЁё]/;
const ADMIN = { id: 1, role: 'admin', extra_roles: [], full_name: 'Admin Test' };
const FIN = { id: 2, role: 'finance', extra_roles: [], full_name: 'Finance Test' };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [], full_name: 'Cashier Test' };
const REG = { id: 4, role: 'registrar', extra_roles: [], full_name: 'Registrar Test' };

function db0() {
  const db = openDb(':memory:'); migrate(db);
  const u = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?, ?, 'x', ?, ?)");
  u.run(1, 'admin', 'Admin Test', 'admin');
  u.run(2, 'fin', 'Finance Test', 'finance');
  u.run(3, 'kassa', 'Cashier Test', 'cashier');
  u.run(4, 'reg', 'Registrar Test', 'registrar');
  db.prepare("INSERT INTO patients (id, full_name, phone) VALUES (10, 'Testov Test', '+998900000001')").run();
  return db;
}
const refusal = (fn) => { try { fn(); } catch (e) { return e.message; } throw new Error('сервер не отказал'); };
const addDays = (db, d, n) => db.prepare(`SELECT date(?, '${n >= 0 ? '+' : ''}${n} day') d`).get(d).d;
const ru = (ymd) => ymd.split('-').reverse().join('.');

function inLang(lang, fn) {
  i18n.setLang(lang);
  try { return fn(); } finally { i18n.setLang('ru'); }
}
const shown = (msg) => Object.fromEntries(['ru', 'en', 'uz'].map((l) => [l, inLang(l, () => i18n.serverText(msg))]));

// Отказы финансов: сообщение сервера → что видит человек на трёх языках.
function financeRefusals() {
  const out = {};
  const db = db0();
  const t = today(db);
  finStartSet(db, { day: addDays(db, t, -5) }, FIN);
  const d = addDays(db, t, -1);
  // «Курса» нет ни на один день: расход в долларах с пустым полем курса.
  out.noRate = refusal(() => finEntryCreate(db, { kind: 'expense', day: d, account: 'cash', currency: 'USD', amount: 40, category_id: 21 }, FIN));
  out.clash = refusal(() => finCategorySave(db, { name: 'Инкассация', report_line: 'admin' }, FIN));
  out.system = refusal(() => finEntryCreate(db, { kind: 'expense', day: d, account: 'cash', currency: 'UZS', amount: 1000, category_id: 41 }, FIN));
  out.disabled = refusal(() => finEntryCreate(db, { kind: 'expense', day: d, account: 'cash', currency: 'UZS', amount: 1000, category_id: 9 }, FIN));
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, 12000, 'ofb')").run(addDays(db, t, -5));
  out.exchange = refusal(() => finEntryCreate(db, { kind: 'transfer', day: d,
    from: { account: 'cash', currency: 'UZS', amount: 50000 }, to: { account: 'cash', currency: 'USD', amount: 100 } }, FIN));
  out.future = refusal(() => fxRateSet(db, { day: addDays(db, t, 1), buy: '12000' }, FIN));
  out.range = refusal(() => fxRateSet(db, { day: t, buy: '500' }, FIN));
  return out;
}

// Отказы сверки смены (finance-shifts.js).
function shiftRefusals() {
  const out = {};
  // смена раньше даты начала учёта
  {
    const db = db0();
    const t = today(db);
    db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(t);
    const old = db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at)
      VALUES (3, 0, 'open', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-2 day')))`).run().lastInsertRowid;
    out.beforeStart = refusal(() => finShiftReconcile(db, { shift_id: old, close: true, counted_uzs: 0, counted_usd: 0 }, FIN));
  }
  // старшая смена кассира не сверена
  {
    const db = db0();
    const t = today(db);
    db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(addDays(db, t, -1));
    db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', 12000, 'ofb')").run(addDays(db, t, -1));
    const old = db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, opened_at)
      VALUES (3, 0, 'open', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')))`).run().lastInsertRowid;
    // вчерашние деньги ещё в ящике: пустую смену сервер закрыл бы сам
    const was = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
      VALUES ('INV-T0', 10, 600000, 600000, 600000, 'paid')`).run().lastInsertRowid;
    db.prepare("INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id) VALUES (?, 600000, 'cash', 3, ?)").run(was, old);
    const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
      VALUES ('INV-T1', 10, 70000, 70000, 0, 'unpaid')`).run().lastInsertRowid;
    recordPayment(db, { invoice_id: inv, amount: 70000, method: 'cash' }, CASHIER);
    const cur = db.prepare("SELECT id FROM cash_shifts WHERE cashier_id = 3 AND status = 'open' ORDER BY id DESC").get().id;
    assert.notEqual(cur, old);
    out.older = refusal(() => finShiftReconcile(db, { shift_id: cur, close: true, counted_uzs: 70000, counted_usd: 0 }, FIN));
  }
  // доллары в смене без курса
  {
    const db = db0();
    const t = today(db);
    db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(t);
    const cat = db.prepare("SELECT id FROM fin_categories WHERE name = 'Прочие поступления'").get().id;
    cashMove(db, { kind: 'in', amount: 10, currency: 'USD', category_id: cat }, CASHIER);
    const s = db.prepare("SELECT id FROM cash_shifts WHERE cashier_id = 3 AND status = 'open'").get().id;
    out.noRateShift = refusal(() => finShiftReconcile(db, { shift_id: s, close: true, counted_uzs: 0, counted_usd: 10 }, FIN));
  }
  return out;
}

// Отказы депозита (deposits.js), которые видит касса.
function depositRefusals() {
  const out = {};
  const db = db0();
  const dep = (amount) => createDeposit(db, { patient_id: 10, amount }, REG).deposit;
  const a = dep(100000);
  acceptDeposit(db, { deposit_id: a.id, method: 'cash' }, CASHIER);
  out.acceptAgain = refusal(() => acceptDeposit(db, { deposit_id: a.id, method: 'cash' }, CASHIER));
  out.cancelAccepted = refusal(() => cancelDeposit(db, { deposit_id: a.id }, CASHIER));
  out.tooMuch = refusal(() => refundDeposit(db, { deposit_id: a.id, amount: 150000 }, CASHIER));
  db.prepare("INSERT INTO patient_deposits (patient_id, amount, status) VALUES (10, 60000, 'spent')").run();
  out.overBalance = refusal(() => refundDeposit(db, { deposit_id: a.id, amount: 90000 }, CASHIER));
  refundDeposit(db, { deposit_id: a.id, amount: 40000 }, CASHIER);
  out.refundAgain = refusal(() => refundDeposit(db, { deposit_id: a.id, amount: 1000 }, CASHIER));
  const b = dep(5000);
  cancelDeposit(db, { deposit_id: b.id }, CASHIER);
  out.acceptCancelled = refusal(() => acceptDeposit(db, { deposit_id: b.id, method: 'card' }, CASHIER));
  out.cancelCancelled = refusal(() => cancelDeposit(db, { deposit_id: b.id }, CASHIER));
  out.refundCancelled = refusal(() => refundDeposit(db, { deposit_id: b.id }, CASHIER));
  out.notFound = refusal(() => acceptDeposit(db, { deposit_id: 99999, method: 'cash' }, CASHIER));
  return out;
}

// SALARY_DISPENSE_V1 — отказы «Выдать зарплату» (payroll.js payrollPayoutsCreate): отказ строки
// пакета — «ФИО»: причина, у неизвестного id — «Строка N: причина».
function dispenseRefusals() {
  const out = {};
  const db = db0();
  const t = today(db);
  finStartSet(db, { day: addDays(db, t, -5) }, FIN);
  const u = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_fixed) VALUES (?, ?, 'x', ?, 'nurse', 'fixed', 3000000)");
  u.run(20, 'ivanov', 'Иванов Иван');
  u.run(21, 'key', 'Финансист');   // имя совпало с ключом словаря — это всё равно имя
  const batch = (rows, o = {}) => refusal(() => payrollPayoutsCreate(db, { type: 'salary', account: 'cash', currency: 'UZS',
    month: t.slice(0, 7), day: addDays(db, t, -1), rows, ...o }, FIN));
  out.zero = batch([{ employee_id: 20, amount: 0 }]);
  out.keyName = batch([{ employee_id: 21, amount: 0 }]);
  out.twice = batch([{ employee_id: 20, amount: 1000 }, { employee_id: 20, amount: 1000 }]);
  out.unknown = batch([{ employee_id: 20, amount: 1000 }, { employee_id: 999, amount: 1000 }]);
  out.empty = batch([]);
  out.bonus = batch([{ employee_id: 20, amount: 1000 }], { type: 'bonus' });
  // «Заполнить» после смены валюты оклада: {names} — имена сотрудников. Один сотрудник,
  // и его имя совпало с ключом словаря — слот целиком равен ключу.
  const m = t.slice(0, 7);
  payrollFill(db, { month: m }, FIN);
  payrollLineSave(db, { month: m, employee_id: 21, bonus: 1000 }, FIN);
  db.prepare("UPDATE users SET salary_currency = 'USD', salary_fixed = 250 WHERE id = 21").run();
  out.curChanged = refusal(() => payrollFill(db, { month: m }, FIN));
  return out;
}

const F = financeRefusals();
const S = shiftRefusals();
const D = depositRefusals();
const P = dispenseRefusals();

test('сервер говорит то, что ожидает шаблон (тексты настоящих обработчиков)', () => {
  assert.match(F.noRate, /^Нет курса доллара на \d\d\.\d\d\.\d{4} — впишите его на вкладке «Курс доллара»\.$/);
  assert.equal(F.clash, 'Статья «Инкассация» уже есть.');
  assert.equal(F.system, 'Статью «Заработная плата» программа ставит сама — выберите другую.');
  assert.equal(F.disabled, 'Статья «Торговая выручка» отключена.');
  assert.equal(F.exchange, 'Курс обмена 500 — вне пределов: проверьте обе суммы.');
  assert.equal(F.future, 'Курс на будущий день вписать нельзя.');
  assert.match(S.beforeStart, /^Смена раньше даты начала учёта \(\d\d\.\d\d\.\d{4}\) — её не сверяют\.$/);
  assert.match(S.older, /^Сначала сверьте смену №\d+ — её деньги в том же ящике\.$/);
  assert.match(S.noRateShift, /^Нет курса доллара на \d\d\.\d\d\.\d{4} — задайте его на вкладке «Курс доллара»\.$/);
  assert.equal(D.acceptAgain, 'deposit is already received.');
  assert.equal(D.overBalance, 'На балансе пациента только 40000 — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.');
  assert.equal(P.zero, '«Иванов Иван»: Сумма — число больше нуля.');
  assert.equal(P.keyName, '«Финансист»: Сумма — число больше нуля.');
  assert.equal(P.twice, '«Иванов Иван»: Сотрудник в списке дважды.');
  assert.equal(P.unknown, 'Строка 2: Сотрудник не найден.');
  assert.equal(P.empty, 'Выберите хотя бы одного сотрудника.');
  assert.equal(P.bonus, 'Поощрение выплачивают только на вкладке «Зарплата».');
  assert.equal(P.curChanged, 'Валюта оклада изменилась у: Финансист — Премия и Удержание введены в старой валюте. Обнулите их и нажмите «Заполнить» снова.');
});

test('«Финансы»: отказ со значением — на языке экрана, значение на месте', () => {
  const day = F.noRate.match(/\d\d\.\d\d\.\d{4}/)[0];
  assert.deepEqual(shown(F.noRate), {
    ru: F.noRate,
    en: `There is no dollar rate for ${day} — enter it on the «Dollar rate» tab.`,
    uz: `${day} uchun dollar kursi yoʻq — uni «Dollar kursi» varagʻida kiriting.`,
  });
  // Название статьи из словаря переводится так же, как в списке статей.
  assert.deepEqual(shown(F.clash), {
    ru: 'Статья «Инкассация» уже есть.',
    en: 'The category «Cash Collection» already exists.',
    uz: '«Inkassatsiya» moddasi allaqachon bor.',
  });
  assert.equal(shown(F.system).en, 'The program sets the category «Salary» itself — choose another one.');
  assert.match(shown(F.disabled).en, /^The category «.+» is turned off\.$/);
  assert.equal(shown(F.exchange).en, 'Exchange rate 500 is out of range: check both amounts.');
  assert.equal(shown(F.future).en, 'You cannot enter a rate for a future day.');
  assert.equal(shown(F.future).uz, 'Kelgusi kun uchun kurs kiritib boʻlmaydi.');
  assert.equal(shown(F.range).en, STRINGS[F.range].en, 'точный ключ — как tr()');
});

test('сверка смены: отказы со значением — на языке экрана', () => {
  const n = S.older.match(/№(\d+)/)[1];
  assert.equal(shown(S.older).en, `Reconcile shift No. ${n} first — its money is in the same till.`);
  assert.equal(shown(S.older).uz, `Avval ${n}-smenani solishtiring — uning puli shu kassada.`);
  const start = S.beforeStart.match(/\d\d\.\d\d\.\d{4}/)[0];
  assert.equal(shown(S.beforeStart).en, `The shift is earlier than the accounting start date (${start}) — it is not reconciled.`);
  const day = S.noRateShift.match(/\d\d\.\d\d\.\d{4}/)[0];
  assert.equal(shown(S.noRateShift).en, `There is no dollar rate for ${day} — set it on the «Dollar rate» tab.`);
});

test('депозит: отказы сервера — на языке экрана, по-русски — по-русски', () => {
  for (const [what, msg] of Object.entries(D)) {
    const t = shown(msg);
    assert.ok(!CYR.test(t.en), what + ' en: ' + t.en);
    assert.ok(!CYR.test(t.uz), what + ' uz: ' + t.uz);
    assert.ok(CYR.test(t.ru), what + ' ru: ' + t.ru);
  }
  assert.equal(shown(D.acceptAgain).ru, 'Депозит уже принят.');
  assert.equal(shown(D.acceptAgain).en, 'This deposit has already been accepted.');
  assert.equal(shown(D.overBalance).en, 'The patient’s balance is only 40000 — the rest has already gone to pay for services. You cannot refund more than the balance.');
  assert.equal(shown(D.overBalance).uz, 'Bemor balansida faqat 40000 — qolgani xizmatlar toʻloviga ketgan. Qoldiqdan koʻp qaytarib boʻlmaydi.');
});

// SALARY_DISPENSE_V1 — имя сотрудника — как пришло (даже если оно совпало с ключом словаря),
// причина — на языке экрана.
test('«Выдать зарплату»: отказ строки — имя как есть, причина переведена; «Строка N» — тоже', () => {
  assert.deepEqual(shown(P.zero), {
    ru: '«Иванов Иван»: Сумма — число больше нуля.',
    en: '«Иванов Иван»: Amount — a number above zero.',
    uz: '«Иванов Иван»: Summa — noldan katta son.',
  });
  assert.ok(STRINGS['Финансист'] && STRINGS['Финансист'].en !== 'Финансист', 'имя-ключ взят нарочно');
  assert.equal(shown(P.keyName).en, '«Финансист»: Amount — a number above zero.');
  assert.equal(shown(P.twice).en, '«Иванов Иван»: The employee is in the list twice.');
  assert.equal(shown(P.twice).uz, '«Иванов Иван»: Xodim roʻyxatda ikki marta bor.');
  assert.deepEqual(shown(P.unknown), { ru: P.unknown, en: 'Row 2: Employee not found.', uz: '2-qator: Xodim topilmadi.' });
  for (const k of ['empty', 'bonus']) {
    assert.ok(!CYR.test(shown(P[k]).en) && !CYR.test(shown(P[k]).uz), k);
    assert.equal(shown(P[k]).en, STRINGS[P[k]].en);
  }
  // Причина — тоже отказ со значением внутри: переводится по своему шаблону.
  const day = '24.12.2026';
  assert.equal(inLang('en', () => i18n.serverText(`«Иванов Иван»: Нет курса доллара на ${day} — впишите его на вкладке «Курс доллара».`)),
    `«Иванов Иван»: There is no dollar rate for ${day} — enter it on the «Dollar rate» tab.`);
});

// SALARY_DISPENSE_V1 — {names} в «Валюта оклада изменилась у: …» — имена сотрудников: как
// пришли, даже если имя совпало с ключом словаря («Финансист» не становится «Finance manager»).
test('«Зарплата»: имена в «Валюта оклада изменилась у: {names}» — как есть, остальное переведено', () => {
  assert.ok(STRINGS['Финансист'] && STRINGS['Финансист'].en !== 'Финансист', 'имя-ключ взят нарочно');
  assert.deepEqual(shown(P.curChanged), {
    ru: P.curChanged,
    en: 'The salary currency changed for: Финансист — Bonus and Deduction were entered in the old currency. Set them to zero and press “Fill in” again.',
    uz: 'Oklad valyutasi oʻzgardi: Финансист — Mukofot va Ushlab qolish eski valyutada kiritilgan. Ularni nolga tushiring va «Toʻldirish» tugmasini yana bosing.',
  });
});

test('без совпадения текст остаётся как есть; пусто — пусто', () => {
  assert.equal(inLang('en', () => i18n.serverText('Совсем новая фраза сервера.')), 'Совсем новая фраза сервера.');
  assert.equal(i18n.serverText(''), '');
  assert.equal(i18n.serverText(null), null);
  // «{n} сум» в список шаблонов не входит: иначе он «съел» бы любую фразу, кончающуюся на «сум».
  assert.equal(inLang('en', () => i18n.serverText('Сдача 5 000 сум')), 'Сдача 5 000 сум');
});

// SALARY_DISPENSE_V1 — значение слота serverText переводит им же: шаблон из одних слотов
// совпал бы с любым текстом, и значение было бы всем текстом. У каждого шаблона есть
// буквы вне {…} — значение слота всегда короче текста.
test('шаблоны: у каждого есть хоть один знак вне {слотов}', () => {
  for (const t of i18n.SERVER_TEMPLATES) assert.ok(t.replace(/\{\w+\}/g, '').length > 0, 'шаблон из одних слотов: ' + t);
});

test('шаблоны: у каждого есть ключ с теми же {слотами} на трёх языках, uz — ʻ и ʼ', () => {
  const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
  assert.ok(Array.isArray(i18n.SERVER_TEMPLATES) && i18n.SERVER_TEMPLATES.length >= 10);
  for (const t of i18n.SERVER_TEMPLATES) {
    const e = STRINGS[t];
    assert.ok(e && e.en && e.uz, 'нет ключа: ' + t);
    assert.equal(e.ru, t);
    assert.ok(slots(t), 'шаблон без слота: ' + t);
    assert.equal(slots(e.en), slots(t), 'en: ' + t);
    assert.equal(slots(e.uz), slots(t), 'uz: ' + t);
    assert.ok(!/['`‘’]/.test(e.uz) && !CYR.test(e.uz), 'uz: ' + e.uz);
  }
});

test('«Зарплата» берёт тот же serverText (один список шаблонов, а не свой)', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../views/finance-payroll.js', import.meta.url), 'utf8');
  assert.ok(!/const SERVER_TEMPLATES/.test(src), 'finance-payroll.js не держит свою копию списка');
  assert.ok(i18n.SERVER_TEMPLATES.some((t) => t.startsWith('Валюта оклада изменилась у: {names}')));
});
