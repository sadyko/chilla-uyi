// FIN_REPORTS_V1 — у каждой надписи «Финансы → Отчёты» есть en и uz: владелец
// смотрит программу по-английски. Порядок проверок — как в fin-strings.test.mjs.
// В конце вкладка нарисована по-английски и по-узбекски на НАСТОЯЩИХ ответах
// fin_report (база в памяти, данные латиницей): каждая подпись сервера — колонки,
// строки отчёта, статусы смен, заметки — переведена, русской буквы не остаётся.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..', '..');
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const VIEW = fs.readFileSync(path.join(ROOT, 'public/js/admin/views/finance-reports.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server/services/rpc/finance-reports.js'), 'utf8');

// Только этой вкладки: каждый ключ — один раз во всём словаре.
const OWN = [
  'Движение денег', 'Остатки денег', 'Затраты', 'Финансовый результат',
  'Нет данных за выбранный период.', 'Не удалось загрузить отчёт.', 'Файл скачан', 'Не удалось скачать: {e}',
  'Касса сум: приход', 'Касса сум: расход', 'Касса $: приход', 'Касса $: расход', 'Карта: приход', 'Карта: расход',
  'Банк: приход', 'Банк: расход', 'Итого приход, сум', 'Итого расход, сум', 'Итого приход, $', 'Итого расход, $',
  'Место', 'На начало', 'На конец', 'Из кассы', 'С карты', 'Из банка', 'Строка отчёта', 'Сумма, сум',
  'Смена №', 'День смены', 'Ожидалось, сум', 'Посчитано, сум', 'Ожидалось, $', 'Посчитано, $',
  'Разница, сум', 'Разница, $', 'Безнал, сум', 'Безнал, $', 'Итого, сум', 'Итого, $', 'Чистая прибыль',
  'Поступления от пациентов', 'Чистая выручка', 'Валовая прибыль', 'Прибыль от основной деятельности',
  'Прибыль до налогообложения',
  'Перевод Касса → Карта', 'Перевод Карта → Касса', 'Перевод Касса → Банк', 'Перевод Банк → Касса',
  'Перевод Карта → Банк', 'Перевод Банк → Карта', 'Обмен валют: сум → $', 'Обмен валют: $ → сум',
  'Без курса: {n} ({days}) — эти доллары не вошли в суммы в сумах',
  'Без курса: {n} сум ({days}) — эти суммы не вошли в итог в долларах',
  'Не сверены смены ({n}): {list} — их касса ещё не в отчёте.',
  'Дата начала учёта не задана — операций «Финансов» в отчёте нет.',
  'Месяц не подтверждён — начислено по черновику и ещё может измениться.',
  'Нет курса доллара за месяц — начислено в $ не посчитано: {names}',
  'Смены без курса доллара ({n}): {list} — у них «Разница» и «Безнал» не посчитаны.',
  'Выплаты — по курсу дня выплаты, «Начислено» и «Осталось» — по курсу месяца.',
  'Период начинается раньше даты начала учёта ({d}): расходы и прочие доходы — только с неё.',
  'Обмен валют без курса ({days}) — курсовая разница не посчитана.',
  'Переплачено: {n} сум — в «Осталось» не вычтено', 'Переплачено: {n} — в «Осталось» не вычтено',
  'Неизвестный вид отчёта.', 'Валюта отчёта — сум или $.',
];
// Нужны и соседним вкладкам «Финансов» (операции, сверка смен, зарплата): после
// слияния у каждого одна копия, часто в блоке вкладки, что стоит раньше, — и она
// определена в словаре один раз.
const SHARED = [
  'Зарплата', 'Сверка смен', 'Статья', 'Сотрудник', 'Кассир', 'Приход', 'Расход', 'Начислено', 'Выплачено',
  'Осталось', 'Открыта', 'Ожидает сверки', 'Сверена', 'Кто сверил', 'Без статьи', 'Прочие операционные доходы',
  'НДС', 'Себестоимость', 'Административные расходы', 'Финансовые расходы', 'Налог на прибыль', 'Курсовые разницы',
  'Касса, сум', 'Касса, $', 'Период — даты в виде ГГГГ-ММ-ДД.', 'Начало периода позже конца.', 'Месяц — в виде ГГГГ-ММ.',
];
// Переведены раньше и снова нужны вкладке.
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const REUSED = ['Отчёты', 'С', 'По', 'сум', 'Итого', 'Карта', 'Банк', 'Валюта', 'Статус', 'Пустая', 'нет курса', 'Сумма, $',
  'Скачать Excel', 'Загрузка…', 'Перевод', 'Предыдущий месяц', 'Следующий месяц', 'Раздел «Финансы» вам не выдан.', ...MONTHS];
const MINE = [...OWN, ...SHARED];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  for (const s of MINE) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('надписи, переведённые раньше, на месте', () => {
  for (const s of REUSED) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет строки: ' + s);
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of MINE) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый ключ вкладки определён в словаре один раз', () => {
  for (const s of MINE) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of MINE) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

// ---- Настоящие ответы fin_report: база в памяти, данные латиницей --------------

const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { insertEntry } = await import('../../../../server/services/finance/ledger.js');
const { finReport } = await import('../../../../server/services/rpc/finance-reports.js');

const FIN = { id: 2, role: 'finance', extra_roles: [] };

function dataset({ start = '2026-12-01' } = {}) {
  const db = openDb(':memory:'); migrate(db);
  const user = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role, salary_currency) VALUES (?, ?, ?, ?, ?, ?)');
  user.run(2, 'f', 'x', 'Finance Test', 'finance', 'UZS');
  user.run(3, 'k', 'x', 'Cashier Test', 'cashier', 'UZS');
  user.run(5, 'd', 'x', 'Doctor Test', 'doctor', 'UZS');
  user.run(6, 'm', 'x', 'Manager Test', 'registrar', 'USD');
  user.run(7, 'g', 'x', 'Agent Test', 'registrar', 'USD');
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Test Patient')").run();
  db.prepare("INSERT INTO fin_categories (id, name, report_line) VALUES (49, 'x', 'profit_tax')").run();
  db.prepare("UPDATE fin_categories SET name = 'Item ' || id").run();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-05', 12000, 'ofb')").run();
  if (start) db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(start);
  const e = (x) => insertEntry(db, { direction: 'out', currency: 'UZS', kind: 'expense', day: '2026-12-06', account: 'bank', ...x }, FIN);
  for (const id of [3, 11, 12, 21, 33, 49]) e({ category_id: id, amount: 1000, direction: id === 3 ? 'in' : 'out' });
  e({ day: '2026-12-02', account: 'cash', currency: 'USD', amount: 5, category_id: 26 });   // $ без курса
  e({ day: '2026-12-02', amount: 700, category_id: 17 });                                    // сумы без курса
  e({ direction: 'in', kind: 'income', amount: 500, category_id: null });                    // без статьи
  e({ direction: 'in', kind: 'shift', account: 'cash', amount: 9000, category_id: 36 });
  let t = 0;
  const pair = (from, to, a, b, rate = 12000) => {
    t++;
    e({ kind: 'transfer', transfer_id: t, account: from[0], currency: from[1], amount: a, rate });
    e({ kind: 'transfer', transfer_id: t, account: to[0], currency: to[1], direction: 'in', amount: b, rate });
  };
  const C = ['cash', 'UZS'], K = ['card', 'UZS'], B = ['bank', 'UZS'], D = ['cash', 'USD'];
  pair(C, K, 100, 100); pair(K, C, 100, 100); pair(C, B, 100, 100); pair(B, C, 100, 100);
  pair(K, B, 100, 100); pair(B, K, 100, 100); pair(C, D, 125000, 10); pair(D, C, 10, 119000);
  e({ kind: 'transfer', transfer_id: 99, account: 'bank', amount: 100 });                    // перевод без пары
  e({ day: '2026-12-02', kind: 'transfer', transfer_id: 50, account: 'cash', amount: 60000 });   // обмен без курса
  e({ day: '2026-12-02', kind: 'transfer', transfer_id: 50, account: 'cash', currency: 'USD', direction: 'in', amount: 5 });
  const shift = db.prepare(`INSERT INTO cash_shifts (id, cashier_id, opened_at, status, expected_amount, expected_usd, counted_amount,
    over_short, recon_status, reconciled_by, card_amount, counted_usd, over_short_usd) VALUES (?, 3, ?, ?, 100, 0, 90, -10, ?, ?, 0, 0, 0)`);
  shift.run(1, '2026-12-06T05:00:00Z', 'closed', 'confirmed', 2);
  shift.run(2, '2026-12-06T05:00:00Z', 'closed', null, null);
  shift.run(3, '2026-12-06T05:00:00Z', 'open', null, null);
  shift.run(4, '2026-12-06T05:00:00Z', 'closed', 'confirmed', 2);
  shift.run(5, '2026-12-02T05:00:00Z', 'closed', 'confirmed', 2);   // 02.12 — курса ещё нет
  const inv = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES ('INV-1', 10, 1, 'paid')").run().lastInsertRowid;
  for (const s of [1, 2, 3]) {
    db.prepare("INSERT INTO payments (invoice_id, amount, method, paid_at, shift_id) VALUES (?, 1000, 'cash', '2026-12-06T07:00:00Z', ?)").run(inv, s);
  }
  db.prepare("INSERT INTO payroll_months (month, status) VALUES ('2026-11', 'draft')").run();
  db.prepare(`INSERT INTO payroll_lines (month, employee_id, currency, fixed_amount, service_fees_uzs, sales_kpi_uzs)
              VALUES ('2026-11', 5, 'UZS', 1000, 0, 0), ('2026-11', 6, 'USD', 100, 0, 50000)`).run();
  e({ kind: 'payout', account: 'card', amount: 500, category_id: 41, employee_id: 5, payroll_month: '2026-11' });   // в $ — «Выплаты — по курсу дня»
  // Переплаты без строки зарплаты: 300 сум кассиру — «Переплачено … сум» в отчёте в сумах; $5 агенту — в отчёте в $.
  e({ kind: 'payout', account: 'card', amount: 300, category_id: 41, employee_id: 3, payroll_month: '2026-11' });
  e({ kind: 'payout', account: 'cash', currency: 'USD', amount: 5, rate: 12000, category_id: 41, employee_id: 7, payroll_month: '2026-11' });
  return db;
}

// ---- Заглушка DOM — как в fin-strings.test.mjs -------------------------------

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
  replaceChild(n, o) { const i = this.children.indexOf(o); if (i > -1) { this.children[i] = n; n.parentNode = this; o.parentNode = null; } return o; }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  querySelector() { return null; }
  remove() {}
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children.length = 0; }
  get classList() {
    const s = this;
    return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
  }
  get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
  const el = new FakeNode(tag);
  if (el.tagName === 'TEMPLATE') {
    el.content = { firstChild: null };
    Object.defineProperty(el, 'innerHTML', {
      set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
      get() { return ''; },
    });
  }
  return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
  head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
  addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
  querySelectorAll() { return []; },
};
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  open: () => null, dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// fetch → настоящий finReport на базе теста; период — тот, где лежат данные.
// Отказ сервера — тем же видом, что у server/routes/rpc.js.
let db = null;
let period = {};
const answers = [];
globalThis.fetch = async (_url, opts = {}) => {
  const body = JSON.parse(opts.body || '{}');
  try {
    const data = finReport(db, { ...body, ...period }, FIN);
    answers.push(data);
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
  } catch (e) {
    return { ok: false, status: e.status || 500, json: async () => ({ error: { code: 'bad_request', message: e.message } }), headers: { getSetCookie: () => [] } };
  }
};

const { setLang } = await import('../i18n.js');
const { renderFinanceReports, KINDS } = await import('../views/finance-reports.js?v=fin2');
const { renderFinance } = await import('../views/finance.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const find = (root, attr, val) => all(root).find((n) => n.attrs && n.attrs[attr] === val);
const CYR = /[А-Яа-яЁё]/;
function russianLeft(root) {
  const out = [];
  for (const n of all(root)) {
    if (n.tagName === 'SVG') continue;
    if (n._text && CYR.test(n._text)) out.push(n._text);
    for (const k of ['title', 'placeholder', 'aria-label', 'alt']) {
      if (n.attrs && n.attrs[k] && CYR.test(n.attrs[k])) out.push(k + '=' + n.attrs[k]);
    }
  }
  return out;
}
async function inLang(code, fn) { setLang(code); try { return await fn(); } finally { setLang('ru'); } }
window.easymed = { state: { user: { id: 2, role: 'finance', extra_roles: [] } } };

// Каждый вид × сум и $: вкладка нарисована, ни одной русской буквы.
async function everyKind(check) {
  const root = mkEl('div');
  await renderFinanceReports(root);
  await tick();
  for (const k of KINDS) {
    for (const unit of ['USD', 'UZS']) {
      const chip = find(root, 'data-kind', k.id);
      if (chip.attrs['aria-pressed'] !== 'true') { fire(chip, 'click'); await tick(); }
      const u = find(root, 'data-unit', unit);
      if (u.attrs['aria-pressed'] !== 'true') { fire(u, 'click'); await tick(); }
      check(root, k.id + ' ' + unit);
    }
  }
}

for (const code of ['en', 'uz']) {
  test(code + ': все виды отчёта на настоящих ответах — ни одной русской буквы', () => inLang(code, async () => {
    db = dataset();
    answers.length = 0;
    period = { from: '2026-11-30', to: '2026-12-31', month: '2026-11' };   // с 30.11 — раньше даты начала
    try {
      await everyKind((root, what) => assert.deepEqual(russianLeft(root), [], what));
    } finally { db.close(); }
    const shown = new Set(answers.flatMap((a) => [...a.columns, ...a.rows.flat(), ...(a.total || []), ...a.notes.map((n) => n.key)]));
    for (const key of [...OWN, ...SHARED].filter((s) => !/^(Не удалось|Нет данных|Файл|Неизвестный|Валюта отчёта|Период|Начало|Месяц —|Дата начала|Движение|Остатки денег|Затраты|Финансовый результат|Зарплата|Сверка смен)/.test(s))) {
      assert.ok(shown.has(key), 'набор не показал надпись: ' + key);
    }
  }));
}

test('en: без даты начала — заметка переведена', () => inLang('en', async () => {
  db = dataset({ start: null });
  period = { from: '2026-12-01', to: '2026-12-31' };
  try {
    const root = mkEl('div');
    await renderFinanceReports(root);
    await tick();
    assert.deepEqual(russianLeft(root), []);
    assert.ok(flat(textOf(root)).includes('The accounting start date is not set — the report has no Finance operations.'));
  } finally { db.close(); }
}));

test('en: отказы сервера и пустой отчёт переведены', () => inLang('en', async () => {
  db = dataset();
  try {
    for (const [p, want] of [
      [{ kind: 'nope' }, 'Unknown report kind.'],
      [{ unit: 'EUR' }, 'The report currency is UZS or $.'],
      [{ from: 'x' }, 'The period is dates in the form YYYY-MM-DD.'],
      [{ from: '2026-12-10', to: '2026-12-01' }, 'The period starts after it ends.'],
      [{ from: '2020-01-01', to: '2020-01-02' }, 'No data for the selected period.'],
    ]) {
      period = { from: '2026-12-01', to: '2026-12-31', ...p };
      const root = mkEl('div');
      await renderFinanceReports(root);
      await tick();
      assert.deepEqual(russianLeft(root), [], JSON.stringify(p));
      assert.ok(flat(textOf(root)).includes(want), want + ' в: ' + flat(textOf(root)));
    }
    period = { kind: 'payroll', month: '2026-13' };
    const root = mkEl('div');
    await renderFinanceReports(root);
    await tick();
    assert.ok(flat(textOf(root)).includes('The month must look like YYYY-MM.'));
  } finally { db.close(); }
}));

test('en: сообщения выгрузки в Excel переведены', () => inLang('en', async () => {
  db = dataset();
  period = { from: '2026-12-01', to: '2026-12-31' };
  const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
  let sheet = null;
  const fake = { utils: { aoa_to_sheet: (aoa) => { sheet = aoa; return {}; }, book_new: () => ({}), book_append_sheet() {} }, writeFile() {} };
  try {
    for (const [loadXlsx, want] of [[async () => fake, 'File downloaded'], [async () => { throw new Error('boom'); }, 'Could not download: boom']]) {
      const root = mkEl('div');
      await renderFinanceReports(root, { loadXlsx });
      await tick();
      fire(find(root, 'data-excel', '1'), 'click');
      await tick(); await tick();
      assert.equal(flat(lastToast().textContent), want);
    }
    // заметки в файле — переведённым текстом, после итога и пустой строки
    const notes = sheet.slice(sheet.findIndex((r) => r.length === 0) + 1);
    assert.ok(notes.length > 0 && notes.every((r) => r.length === 1 && /^[^А-Яа-яЁё]+$/.test(r[0])), JSON.stringify(notes));
    assert.ok(notes.some((r) => r[0].startsWith('No rate: ')), JSON.stringify(notes));
  } finally { db.close(); }
}));

test('en: «Финансы» — вкладка «Отчёты» переведена', () => inLang('en', async () => {
  db = dataset();
  period = {};
  try {
    const root = mkEl('div');
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: { month: '2026-12', today: '2026-12-23', days: [], settings: {} } }), headers: { getSetCookie: () => [] } });
    await renderFinance(root);
    assert.equal(flat(textOf(find(root, 'data-tab', 'reports'))), 'Reports');
  } finally { db.close(); }
}));

// Ключ — ровно та строка, что стоит в коде: переформулировали — словарь перестал находить.
test('надписи вкладки стоят в коде буква в букву', () => {
  const composed = /^(Итого приход|Итого расход|Итого|Сумма|Разница|Безнал), (сум|\$)$|^(Касса сум|Касса \$|Карта|Банк): (приход|расход)$/;
  for (const s of MINE) {
    if (composed.test(s)) continue;   // собраны из частей: проверены настоящими ответами выше
    assert.ok(VIEW.includes("'" + s + "'") || SERVER.includes("'" + s + "'"), 'нет надписи в коде: ' + s);
  }
});
