// PAYROLL_V1 — у каждой надписи «Зарплаты» есть en и uz. Порядок проверок — как в
// fin-strings.test.mjs: ru = ключ, те же {поля}, ключ один раз, узбекский латиницей
// со знаками ʻ и ʼ, ключ стоит в коде буква в букву. В конце вкладка «Зарплата»
// (ведомость, подтверждённый и незаполненный месяц, «+ Выплата», «Условия»,
// всплывающие сообщения и отказы сервера, в том числе с подставленными именами,
// «История», «Отменить» у выплаты, подсказка без даты начала) нарисована
// по-английски и по-узбекски: русской буквы на экране не остаётся. Заглушка DOM —
// как в fin-strings.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');

// Ключи блока PAYROLL_V1 — от его заголовка до следующего блока (после слияния за
// ним идёт FIN_REPORTS_V1) или до конца словаря.
const blockStart = source.indexOf('// PAYROLL_V1 —');
const blockNext = source.indexOf('// FIN_REPORTS_V1 —', blockStart);
const block = source.slice(blockStart, blockNext > 0 ? blockNext : source.lastIndexOf('};'));
const NEW = [...block.matchAll(/^\s+("(?:[^"\\]|\\.)*"): \{/gm)].map((m) => JSON.parse(m[1]));
// Где они стоят: экран, сервер, карточка сотрудника, «Зарплата врачей», вкладки «Финансов».
// EASYMED_REVIEW client-i18n-4 — шаблоны отказов сервера переехали из finance-payroll.js в i18n.js
// (SERVER_TEMPLATES, общий для всех экранов «Финансов»).
const CODE = ['public/js/admin/views/finance-payroll.js', 'server/services/rpc/payroll.js', 'public/js/admin/views/employees.js',
  'public/js/admin/views/doctor-pay.js', 'public/js/admin/views/finance.js', 'public/js/admin/i18n.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
// Уже переведены раньше и снова нужны вкладке.
const REUSED = ['Курс доллара', 'нет курса', 'Черновик', 'Подтверждён', 'Заполнить', 'Касса', 'Карта', 'Банк', 'Валюта', 'Сумма',
  'Курс', 'Дата', 'Тип', 'Примечание', 'Итого', 'Сохранить', 'Отмена', 'Процент (%)', 'Предыдущий месяц', 'Следующий месяц',
  'Изменить', 'Оказанные услуги', 'сум', 'Не сохранилось.', 'Не получилось.', 'Декабрь', 'Ноябрь', 'Октябрь',
  'курс от {d}', 'Отменить', 'История', 'Все сотрудники', 'Закрыть', 'Укажите долю врача (%).'];
const SWITCHED = 'Валюта оклада изменилась у: {names} — Премия и Удержание введены в старой валюте. Обнулите их и нажмите «Заполнить» снова.';
// Снятые с экрана надписи из блока убраны.
const GONE = ['(отключён)', 'KPI продаж не начислен: несколько сотрудников с именем «{name}».', 'Ни один врач не выполняет выбранные услуги.'];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('блок PAYROLL_V1 найден, в нём надписи экрана, сервера и «Зарплаты врачей»', () => {
  assert.ok(NEW.length > 60, 'ключей: ' + NEW.length);
  for (const s of ['Зарплата', 'Подтвердить месяц', 'Валюта оклада', 'Нужен курс доллара: укажите его.', 'врачей: {n}',
    'не активен', 'Заполнено: {d}', 'Что изменилось', 'Выплата отменена', 'Применено к {k} из {n}',
    'Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.', SWITCHED,
    'Есть строки с «нет курса» — проверьте выплаты и курс месяца.']) {
    assert.ok(NEW.includes(s), 'нет в блоке: ' + s);
  }
});

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('надписей, которых больше нет в коде, в блоке нет', () => {
  for (const s of GONE) assert.ok(!NEW.includes(s), 'осталась: ' + s);
});

test('надписи, переведённые раньше, на месте', () => {
  for (const s of REUSED) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет строки: ' + s);
});

// Общие с FIN_LEDGER_V1 ключи: при слиянии осталась одна копия — в его блоке, что
// стоит раньше. Для них: определены в словаре один раз, ru = ключ, есть en и uz,
// стоят в коде «Зарплаты» буква в букву.
const SHARED = ['Сотрудник', 'Откуда', 'Выберите сотрудника.', 'Сначала задайте дату начала на вкладке «Остатки денег».',
  'Причина', 'Укажите причину отмены.', 'Выплата', 'Сотрудник не найден.', 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.'];
test('общие с другими блоками ключи — один раз в словаре, с en и uz', () => {
  for (const s of SHARED) {
    assert.equal(source.split(JSON.stringify(s) + ':').length - 1, 1, 'ключ не один раз: ' + s);
    assert.ok(STRINGS[s] && STRINGS[s].ru === s && STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
    assert.ok(CODE.some((src) => src.includes("'" + s + "'")), 'нет в коде: ' + s);
  }
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of NEW) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый ключ определён в словаре один раз', () => {
  for (const s of NEW) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of NEW) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

test('английский — без русских букв', () => {
  for (const s of NEW) assert.ok(!/[А-Яа-яЁё]/.test(STRINGS[s].en), 'кириллица в en: ' + STRINGS[s].en);
});

// Ключ — ровно та строка, что стоит в коде: переформулировали надпись — словарь
// перестал её находить, и экран снова русский.
test('новые надписи стоят в коде буква в букву', () => {
  for (const s of NEW) assert.ok(CODE.some((src) => src.includes("'" + s + "'")), 'нет в коде: ' + s);
});

// ---- Вкладка по-английски и по-узбекски ----------------------------------------

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.style = {}; this.children = []; this.attrs = {};
    this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
  get firstChild() { return this.children.length ? this.children[0] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
  removeEventListener() {}
  querySelector() { return null; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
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
  if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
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
  open: () => null, dispatchEvent() {},   // setLang() сообщает окну о смене языка
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Данные — латиницей (имена и примечания приходят с сервера, это не надписи):
// всё русское на экране — тогда непереведённая надпись.
const EMPS = () => [
  { id: 14, full_name: 'Test Dollarov', role: 'doctor', active: true, salary_type: 'fix_plus_kpi', salary_fixed: 500,
    salary_currency: 'USD', salary_percent: 0, kpi_links: ['consultations', 'referrals', 'lab_tests', 'surgeries', 'revenue', 'services'] },
  { id: 10, full_name: 'Test Okladov', role: 'nurse', active: true, salary_type: 'fixed', salary_fixed: 3000000,
    salary_currency: 'UZS', salary_percent: 0, kpi_links: [] },
  { id: 11, full_name: 'Test Foizov', role: 'doctor', active: true, salary_type: 'percentage', salary_fixed: 0,
    salary_currency: 'UZS', salary_percent: 30, kpi_links: [] },
  { id: 15, full_name: 'Test Gone', role: 'doctor', active: false, salary_type: '', salary_fixed: 0,
    salary_currency: 'UZS', salary_percent: 0, kpi_links: [] },
];
const line = (o) => ({ active: true, filled: true, fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: 0, bonus: 0, deduction: 0,
  note: '', owed_no_rate: false, paid: 0, paid_no_rate: false, ...o });
const tot = (o) => ({ owed: 0, paid: 0, left: 0, overpaid: 0, no_rate_lines: 0, ...o });
let noStart = false;
const DEC = () => ({
  month: '2026-12', current_month: '2026-12', today: '2026-12-23', prev_month: '2026-11', next_month: null,
  status: 'draft', filled_at: '2026-12-23T08:00:00Z', confirmed_at: null, confirmed_by_name: null,
  rate: null, rate_day: '2026-12-23', rate_from: null, rate_stored: false, no_rate: true, start_day: noStart ? null : '2026-01-01',
  lines: [
    line({ employee_id: 14, full_name: 'Test Dollarov', currency: 'USD', fixed_amount: 500, service_fees_uzs: 60000,
      owed: null, owed_no_rate: true, paid: null, paid_no_rate: true, left: null }),
    line({ employee_id: 10, full_name: 'Test Okladov', currency: 'UZS', fixed_amount: 3000000, note: 'night shifts',
      owed: 3000000, paid: 1000000, left: 2000000 }),
    line({ employee_id: 15, full_name: 'Test Gone', active: false, filled: false, currency: 'UZS', owed: 0, paid: 50000, left: -50000 }),
  ],
  totals: { UZS: tot({ owed: 3000000, paid: 1050000, left: 2000000, overpaid: 50000 }), USD: tot({ no_rate_lines: 1 }) },
  // SALARY_DISPENSE_V1 — каждое место выплаты: Касса, Карта, Банк.
  payouts: ['advance', 'salary', 'bonus'].map((type, i) => ({ id: i + 1, day: '2026-12-1' + i, employee_id: 10, full_name: 'Test Okladov',
    type, account: ['cash', 'card', 'bank'][i], currency: 'UZS', amount: 100000, rate: i ? 12000 : null, note: i ? 'ok' : '' })),
  employees: EMPS(),
});
const NOV = () => ({ ...DEC(), month: '2026-11', prev_month: '2026-10', next_month: '2026-12', status: 'confirmed',
  confirmed_at: '2026-12-02T10:00:00Z', confirmed_by_name: 'Test Finance', rate: 12000, rate_day: null, rate_stored: true, no_rate: false,
  lines: [line({ employee_id: 14, full_name: 'Test Dollarov', currency: 'USD', fixed_amount: 500, owed: 505, paid: 300, left: 205 })],
  totals: { UZS: tot(), USD: tot({ owed: 505, paid: 300, left: 205 }) }, payouts: [] });
const OCT = () => ({ ...NOV(), month: '2026-10', prev_month: '2026-09', next_month: '2026-11', status: null, confirmed_by_name: null,
  filled_at: null, rate: 11800, rate_day: '2026-10-31', rate_from: '2026-10-28', rate_stored: false, lines: [], payouts: [] });
// «История»: каждое действие журнала, имена латиницей.
const T = (o) => ({ salary_type: 'fixed', salary_fixed: 3000000, salary_currency: 'UZS', salary_percent: 0, kpi_links: [], ...o });
const LOG_ROW = (id, action, before, after, o = {}) => ({ id, at: '2026-12-23T09:05:00Z', user_id: 2, user_name: 'Test Finance',
  employee_id: 10, employee_name: 'Test Okladov', month: '2026-12', action, before, after, self: false, ...o });
const LOG = {
  rows: [
    // PAYROLL_F5 — правка строки в $: валюта записана в самой записи (строки месяца
    // уже нет — line_currency null); у записи 7 валюты нет — валюта строки месяца.
    LOG_ROW(10, 'line', { bonus: 0, deduction: 0, note: '', currency: 'USD' }, { bonus: 0, deduction: 50, note: '', currency: 'USD' },
      { employee_id: 14, employee_name: 'Test Dollarov', line_currency: null }),
    LOG_ROW(9, 'terms', T(), T({ salary_type: 'fix_plus_kpi', salary_fixed: 500, salary_currency: 'USD', salary_percent: 5,
      kpi_links: ['consultations', 'services'] }), { employee_id: 2, employee_name: 'Test Finance', month: null, self: true }),
    LOG_ROW(8, 'card', T({ salary_type: 'percentage' }), T({ salary_type: '' }), { month: null }),
    LOG_ROW(7, 'line', { bonus: 0, deduction: 0, note: '' }, { bonus: 100, deduction: 50, note: 'night shifts' }, { line_currency: 'UZS' }),
    LOG_ROW(6, 'fill', null, { lines: 3 }, { employee_id: null, employee_name: null }),
    LOG_ROW(5, 'confirm', null, { rate: 12000, owed: { UZS: 3000000, USD: 505 } }, { employee_id: null, employee_name: null }),
    LOG_ROW(4, 'reopen', { rate: 12000, owed: { UZS: 3000000, USD: 505 } }, null, { employee_id: null, employee_name: null }),
    LOG_ROW(3, 'payout', null, { id: 1, type: 'advance', amount: 100000, currency: 'UZS', account: 'cash' }),
    LOG_ROW(2, 'payout', null, { id: 2, type: 'salary', amount: 100, currency: 'USD', account: 'cash' }),
    LOG_ROW(1, 'void', { id: 3, type: 'bonus', amount: 100000, currency: 'UZS', account: 'bank' }, { reason: 'typo' }),
  ],
  next_before_id: 1,
  employees: [{ id: 2, full_name: 'Test Finance' }, { id: 10, full_name: 'Test Okladov' }],
};
const byMonth = (m) => (m === '2026-11' ? NOV() : m === '2026-10' ? OCT() : DEC());

// Ответы по имени RPC: функция от тела запроса или { refuse: 'текст' } — отказ того же
// вида, что у server/routes/rpc.js (400, { error: { code, message } }).
const replies = {};
const BASE = {
  payroll_month_get: (b) => byMonth(b.month),
  payroll_fill: (b) => byMonth(b.month),
  payroll_confirm: () => ({ ...DEC(), status: 'confirmed', rate: 12000, rate_stored: true, no_rate: false }),
  payroll_reopen: () => ({ ...NOV(), status: 'draft' }),
  payroll_payout_create: (b) => ({ id: 9, month: b.month }),
  payroll_terms_set: (b) => ({ employee: { id: b.employee_id } }),
  payroll_log_list: () => LOG,
  fin_entry_void: () => ({ voided: 1 }),
  fx_rate_for: (b) => ({ day: b.day, rate: { day: b.day, buy: 12000, sell: null, source: 'ofb' }, stale: false }),
};
globalThis.fetch = async (url, opts = {}) => {
  let body = {};
  try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
  const name = String(url).split('/api/rpc/')[1] || String(url);
  const h = replies[name] || BASE[name];
  const r = typeof h === 'function' ? h(body) : h;
  if (r && 'refuse' in r) {
    return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
  }
  return { ok: true, json: async () => ({ data: r ?? {} }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const { renderPayroll } = await import('../views/finance-payroll.js?v=fin2');
const { renderFinance } = await import('../views/finance.js?v=fin1');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const modal = (kind) => document.body.children.filter((n) => n.attrs['data-modal'] === kind).at(-1);
window.easymed = { state: { user: { id: 2, role: 'finance', extra_roles: [] } } };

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
async function inLang(code, fn) {
  setLang(code);
  try { return await fn(); } finally { setLang('ru'); noStart = false; for (const k of Object.keys(replies)) delete replies[k]; }
}
async function open() {
  document.body.children.length = 0;
  const root = mkEl('div');
  await renderPayroll(root);
  return root;
}
// Всплывающее сообщение после действия — без русских букв.
async function toastAfter(act) {
  await act(); await tick();
  const t = lastToast();
  assert.ok(t, 'сообщения нет');
  assert.ok(!CYR.test(t._text), 'не переведено: ' + t._text);
  return t._text;
}

for (const code of ['en', 'uz']) {
  test(code + ': ведомость черновика, подтверждённый и незаполненный месяц — ни одной русской буквы', () => inLang(code, async () => {
    const root = await open();
    assert.deepEqual(russianLeft(root), []);
    fire(byAttr(root, 'data-nav', 'prev'), 'click'); await tick();
    assert.equal(byAttr(root, 'data-status', 'confirmed').attrs['data-status'], 'confirmed');
    assert.deepEqual(russianLeft(root), []);
    fire(byAttr(root, 'data-nav', 'prev'), 'click'); await tick();
    assert.equal(byAttr(root, 'data-status', 'none').attrs['data-status'], 'none');
    assert.deepEqual(russianLeft(root), []);
  }));

  test(code + ': «+ Выплата» и «Условия» с их формами — ни одной русской буквы', () => inLang(code, async () => {
    const root = await open();
    fire(byAttr(root, 'data-act', 'payout'), 'click'); await tick();
    assert.deepEqual(russianLeft(modal('payout')), []);
    fire(byAttr(root, 'data-view', 'terms'), 'click');
    assert.deepEqual(russianLeft(root), []);
    fire(byAttr(root, 'data-edit', '14'), 'click');
    assert.deepEqual(russianLeft(modal('terms')), []);
  }));

  test(code + ': «История» со всеми видами записей, «Отменить» у выплаты, подсказка без даты начала — ни одной русской буквы', () => inLang(code, async () => {
    let root = await open();
    assert.ok(byAttr(root, 'data-inactive', '1'), 'не активный помечен');
    assert.ok(byAttr(root, 'data-total-note', 'USD'), 'итог без строк «нет курса»');
    assert.ok(byAttr(root, 'data-overpaid', 'UZS'), 'переплата');
    // SALARY_DISPENSE_V1 — выплата из Банка подписана на языке экрана.
    assert.ok(flat(textOf(byAttr(root, 'data-payout', '3'))).includes(' ' + STRINGS['Банк'][code] + ' '), 'Банк');
    fire(byAttr(root, 'data-view', 'history'), 'click'); await tick();
    assert.equal(all(root).filter((n) => n.attrs && n.attrs['data-log']).length, LOG.rows.length);
    assert.ok(byAttr(root, 'data-self', '1'), '«свою»');
    assert.ok(byAttr(root, 'data-more', '1'), '«Ещё»');
    assert.deepEqual(russianLeft(root), []);
    // PAYROLL_F5 — суммы «Истории» с валютой, «сум» — на языке экрана.
    const logText = (id) => flat(textOf(byAttr(root, 'data-log', String(id))));
    const som = STRINGS['сум'][code];
    assert.ok(logText(10).endsWith(STRINGS['Удержание'][code] + ': 0 → $50'), logText(10));
    assert.ok(logText(9).includes(STRINGS['Оклад'][code] + ': 3 000 000 ' + som + ' → $500;'), logText(9));
    assert.ok(logText(7).includes(STRINGS['Премия'][code] + ': 0 → 100 ' + som + ';'), logText(7));
    assert.ok(logText(7).includes(STRINGS['Удержание'][code] + ': 0 → 50 ' + som + ';'), logText(7));

    root = await open();
    fire(byAttr(root, 'data-void', '1'), 'click');
    assert.deepEqual(russianLeft(modal('void')), []);
    await toastAfter(() => fire(byAttr(modal('void'), 'data-save', '1'), 'click'));   // «Укажите причину отмены.»
    byAttr(modal('void'), 'data-reason', '1').value = 'typo';
    const done = await toastAfter(() => fire(byAttr(modal('void'), 'data-save', '1'), 'click'));
    assert.equal(done, STRINGS['Выплата отменена'][code]);

    fire(byAttr(root, 'data-nav', 'prev'), 'click'); await tick();
    fire(byAttr(root, 'data-nav', 'prev'), 'click'); await tick();
    assert.ok(byAttr(root, 'data-rate-from', '2026-10-28'), '«курс от»');
    assert.deepEqual(russianLeft(root), []);

    noStart = true;
    root = await open();
    assert.equal(flat(textOf(byAttr(root, 'data-hint', 'start'))), STRINGS['Сначала задайте дату начала на вкладке «Остатки денег».'][code]);
    assert.deepEqual(russianLeft(root), []);
  }));

  test(code + ': сообщения действий и отказы сервера переведены', () => inLang(code, async () => {
    let root = await open();
    await toastAfter(() => fire(byAttr(root, 'data-act', 'fill'), 'click'));
    await toastAfter(() => fire(byAttr(root, 'data-act', 'confirm'), 'click'));
    await toastAfter(() => fire(byAttr(root, 'data-act', 'reopen'), 'click'));

    root = await open();
    fire(byAttr(root, 'data-act', 'payout'), 'click'); await tick();
    await toastAfter(() => fire(byAttr(modal('payout'), 'data-save', '1'), 'click'));   // «Выберите сотрудника.»
    const emp = all(modal('payout')).find((n) => n.tagName === 'SELECT');
    emp.value = '10'; fire(emp, 'change');
    await toastAfter(() => fire(byAttr(modal('payout'), 'data-save', '1'), 'click'));   // «Выплата записана»

    fire(byAttr(root, 'data-view', 'terms'), 'click');
    fire(byAttr(root, 'data-edit', '10'), 'click');
    await toastAfter(() => fire(byAttr(modal('terms'), 'data-save', '1'), 'click'));

    // Отказы сервера — его текстом, переведённым.
    root = await open();
    for (const [rpc, msg, act] of [
      ['payroll_confirm', 'Нет курса доллара за месяц.', 'confirm'],
      ['payroll_fill', 'Месяц подтверждён — откройте его снова.', 'fill'],
      ['payroll_payout_create', 'Нужен курс доллара: укажите его.', null],
      ['payroll_payout_create', 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.', null],
      ['payroll_payout_create', 'Зарплату выплачивают из Кассы, с Карты или из Банка.', null],
      ['payroll_confirm', 'Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.', 'confirm'],
    ]) {
      replies[rpc] = { refuse: msg };
      if (act) {
        const text = await toastAfter(() => fire(byAttr(root, 'data-act', act), 'click'));
        assert.equal(text, STRINGS[msg][code]);
      } else {
        fire(byAttr(root, 'data-act', 'payout'), 'click'); await tick();
        const sel = all(modal('payout')).find((n) => n.tagName === 'SELECT');
        sel.value = '14'; fire(sel, 'change');
        const text = await toastAfter(() => fire(byAttr(modal('payout'), 'data-save', '1'), 'click'));
        assert.equal(text, STRINGS[msg][code]);
      }
      delete replies[rpc];
    }

    // Отказ с подставленными именами: перевод по шаблону, имена — как пришли.
    replies.payroll_fill = { refuse: SWITCHED.replace('{names}', 'Test Dollarov, Test Okladov') };
    const switched = await toastAfter(() => fire(byAttr(root, 'data-act', 'fill'), 'click'));
    assert.equal(switched, STRINGS[SWITCHED][code].replace('{names}', 'Test Dollarov, Test Okladov'));
    delete replies.payroll_fill;

    replies.payroll_log_list = { refuse: 'Неверный фильтр истории.' };
    fire(byAttr(root, 'data-view', 'history'), 'click'); await tick();
    assert.equal(flat(textOf(byAttr(root, 'data-history', '1'))), STRINGS['Неверный фильтр истории.'][code]);
    delete replies.payroll_log_list;
    fire(byAttr(root, 'data-view', 'lines'), 'click');

    replies.payroll_month_get = { refuse: 'Этот месяц ещё не наступил.' };
    const failed = mkEl('div');
    await renderPayroll(failed);
    assert.deepEqual(russianLeft(failed), []);
    assert.equal(flat(textOf(failed)), STRINGS['Этот месяц ещё не наступил.'][code]);
  }));
}

test('en: вкладка «Зарплата» в «Финансах» — Payroll, перед «Отчётами» и «Курсом доллара»', () => inLang('en', async () => {
  const root = mkEl('div');
  replies.fx_rates_month = { month: '2026-12', today: '2026-12-23', prev_month: null, next_month: null,
    settings: { auto_fetch: 1, last_try_at: null, last_error: '' }, days: [] };
  await renderFinance(root);
  const tabs = all(root).filter((n) => n.tagName === 'BUTTON' && n.attrs['data-tab']).map((n) => [n.attrs['data-tab'], flat(textOf(n))]);
  assert.deepEqual(tabs.slice(-3), [['payroll', 'Payroll'], ['reports', 'Reports'], ['fx', 'Dollar rate']]);
}));
