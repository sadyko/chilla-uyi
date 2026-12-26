// FIN_SHIFT_V1 — у каждой новой надписи «Сверки смен», «Статьи» кассы и строк
// «Сдано» / «Получено на размен» отчётов кассы есть en и uz. Те же проверки, что
// в fin-strings.test.mjs. В конце «Сверка смен» (список и окно сверки), вкладка
// «Финансы», плитки и таблица «Отчёта кассира» и окно «Изъять» кассы нарисованы
// по-английски: русской буквы на экране не остаётся.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');

// Отказы сервера, собранные из названия поля (finance-shifts.js money(), parseDayArg):
// буква в букву их проверяет server/services/rpc/finance-shifts.test.js, вызывая сервер.
function COMPOSED_LIST() { return COMPOSED; }
const COMPOSED = [
  'Посчитано сумов — число от 0, не больше двух знаков после запятой.',
  'Посчитано долларов — целое число от 0.',
  'Оставить в кассе на размен — число от 0, не больше двух знаков после запятой.',
  'Карта — число, не больше двух знаков после запятой.',
  'Эквайринг — число, не больше двух знаков после запятой.',
  'Перечисление — число, не больше двух знаков после запятой.',
  'Начало периода — существующий день в виде ГГГГ-ММ-ДД.',
  'Конец периода — существующий день в виде ГГГГ-ММ-ДД.',
];
const NEW = [
  "Не удалось загрузить смены.",
  "Смены с даты начала учёта ({d}).",
  "Открыто: {open} · ждут сверки: {pending} · сверено: {confirmed} · пустых: {empty}",
  "Смен за период нет.",
  "Ожидается, сум",
  "Ожидается, $",
  "Перечисление",
  "Разница",
  "Сверил",
  "Закрыть и сверить",
  "Сверить",
  "Сверить заново",
  "Сверка смены №{n}",
  "Не удалось загрузить смену.",
  "сверил {name}",
  "{n} сум наличными",
  "В новой смене уже принято наличными: {n} — посчитайте кассу без этих денег",
  "Наличные, сум",
  "Доллары, $",
  "Ожидается",
  "Посчитано / подтверждено",
  "Старт смены: {n} сум",
  "Доллары сдаются все — в кассе их не оставляют.",
  "Движения кассы",
  "Внесено",
  "Изъято",
  "Оставить в кассе на размен, сум",
  "Следующая смена уже сверена: остаток менять нельзя.",
  "Впишите, сколько посчитано: сумы и доллары (0, если нет).",
  "Проверьте суммы: только цифры.",
  "Смена сверена",
  "Сначала закройте смену.",
  "Оставить в кассе можно не больше, чем посчитано сумов.",
  "Смена не найдена.",
  "Не указана смена.",
  "Нет статей — их включают в «Финансы → Статьи»",
  "Выберите статью из списка.",
  "Сдано (инкассация, казначейство)",
  "Получено на размен",
  "Итого (доход − расход − сдано + получено на размен)",
  "Сдано и получено на размен",
  "Движение",
  "Провёл",
  "Сдано",
  "Сдано (инкассация, казначейство), сум",
  "Сдано: из них $",
  "Получено на размен, сум",
  // ревью FIN_SHIFT_V1: порядок сверки, устаревшее окно, отказы сервера без чисел
  "Сначала смена №{n}",
  "Сначала сверьте смену №{n} — её деньги в том же ящике.",
  "Пока окно было открыто, в смене появились новые оплаты — откройте её заново.",
  "Посчитано долларов — не больше 100 000.",
  "Статья не найдена — обновите список.",
  ...COMPOSED_LIST(),
];
// Те же ключи нужны FIN_REPORTS_V1 и FIN_LEDGER_V1: после слияния у каждого одна
// копия (у «Статьи» — в блоке FIN_LEDGER_V1), и она тоже определена один раз.
const SHARED = [
  "Сверка смен",
  "Кассир",
  "Открыта",
  "Ожидает сверки",
  "Сверена",
  "Статья",
];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  for (const s of [...NEW, ...SHARED]) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of [...NEW, ...SHARED]) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый новый ключ определён в словаре один раз', () => {
  for (const s of [...NEW, ...SHARED]) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of [...NEW, ...SHARED]) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

// Ключ — ровно та строка, что стоит в коде: переформулировали надпись — словарь
// перестал её находить, и экран снова русский.
test('новые надписи стоят в коде буква в букву', () => {
  const VIEW = 'public/js/admin/views/finance-shifts.js';
  const SRV = 'server/services/rpc/finance-shifts.js';
  const HUB = 'public/js/admin/views/reports-hub.js';
  const REP = 'server/services/rpc/cashier-report.js';
  const MON = 'server/services/rpc/cashier-monthly.js';
  const DESK = 'public/js/admin/views/cashier-desk.js';
  const WHERE = {
    'Сверка смен': ['public/js/admin/views/finance.js'],
    'Сначала закройте смену.': [SRV],
    'Оставить в кассе можно не больше, чем посчитано сумов.': [SRV],
    'Смена не найдена.': [SRV],
    'Не указана смена.': [SRV],
    'Следующая смена уже сверена: остаток менять нельзя.': [SRV, VIEW],
    'Нет статей — их включают в «Финансы → Статьи»': [DESK],
    'Выберите статью из списка.': [DESK, 'server/services/rpc/cashier.js'],
    'Статья не найдена — обновите список.': ['server/services/rpc/cashier.js'],
    'Пока окно было открыто, в смене появились новые оплаты — откройте её заново.': [SRV],
    'Посчитано долларов — не больше 100 000.': [SRV],
    'Статья': [DESK, REP],
    'Сдано (инкассация, казначейство)': [HUB],
    'Итого (доход − расход − сдано + получено на размен)': [HUB],
    'Сдано и получено на размен': [HUB],
    'Получено на размен': [HUB, REP],
    'Движение': [REP],
    'Провёл': [REP],
    'Сдано': [REP],
    'Сдано (инкассация, казначейство), сум': [MON],
    'Сдано: из них $': [MON],
    'Получено на размен, сум': [MON],
  };
  for (const s of [...NEW, ...SHARED]) {
    if (COMPOSED.includes(s)) continue;
    for (const file of WHERE[s] || [VIEW]) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(src.includes("'" + s + "'"), file + ': нет надписи ' + s);
    }
  }
});

// ---- Экраны по-английски -----------------------------------------------------------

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

const replies = {};
// FIN_F3 — «Сверка смен» сначала спрашивает дату начала учёта.
replies.fin_settings_get = { start_day: '2026-12-20', today: '2026-12-23', openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 },
  opening_rate: null, start_locked: null };
globalThis.fetch = async (url, opts = {}) => {
  const name = String(url).split('/api/rpc/')[1] || String(url);
  const v = typeof replies[name] === 'function' ? replies[name]() : replies[name];
  if (v && 'refuse' in v) {
    return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: v.refuse } }), headers: { getSetCookie: () => [] } };
  }
  return { ok: true, json: async () => ({ data: v ?? {} }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const view = await import('../views/finance-shifts.js?v=fin2');
const { renderFinance } = await import('../views/finance.js?v=fin2');
const hub = await import('../views/reports-hub.js');
const desk = await import('../views/cashier-desk.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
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
  try { return await fn(); } finally { setLang('ru'); }
}
const asUser = (role) => { window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } }; };

// Данные — без русских букв: всё русское на экране — непереведённая надпись.
const EXP = { uzs: 403000, usd: 135, cash_uzs: 563000, cash_usd: 195, card: 550000, acquiring: 200000, transfer: 150000, bank: 350000, opening_float: 20000 };
const ROW = (id, status, x = {}) => ({
  id, cashier_id: 1, cashier_name: 'Test Cashier', day: '2026-12-23', opened_at: '', closed_at: null, status, opening_float: 20000,
  expected: EXP, counted_uzs: null, counted_usd: null, over_short: null, over_short_usd: null, card: null, acquiring: null,
  transfer: null, carry_uzs: null, carried_to_shift_id: null, reconciled_by: null, reconciled_by_name: null, reconciled_at: null, recon_note: '', ...x,
});
const LIST = { start_day: '2026-12-20', from: '2026-12-20', to: null,
  shifts: [ROW(4, 'open'), ROW(3, 'pending'), ROW(2, 'confirmed', { over_short: -5000, over_short_usd: 1, reconciled_by_name: 'Test Finance' }), ROW(1, 'empty', { over_short: 0 })],
  summary: { open: 1, pending: 1, confirmed: 1, empty: 1 } };
const GET = (status) => ({ start_day: '2026-12-20', shift: ROW(7, status, status === 'confirmed' ? { reconciled_by_name: 'Test Finance', counted_uzs: 1, counted_usd: 0, carry_uzs: 0 } : {}),
  expected: EXP, drawer: {}, totals: {}, internal: {},
  movements: [{ id: 1, kind: 'out', amount: 200000, currency: 'UZS', article: 'Collection', note: 'bank', category_name: 'Collection', internal: true },
    { id: 2, kind: 'in', amount: 5, currency: 'USD', article: 'Sponsor', note: '', category_name: 'Sponsor', internal: false }],
  newer_cash: { uzs: 120000, usd: 50 }, next_shift: { id: 8, status: 'confirmed' }, carry_locked: true, rate: null, entries: [] });

test('en: «Сверка смен» — список без русских букв', () => inLang('en', async () => {
  replies.fin_shifts_list = LIST;
  const root = mkEl('div');
  await view.renderFinShifts(root);
  assert.deepEqual(russianLeft(root), []);
  const t = flat(textOf(root));
  for (const p of ['Shifts from the accounting start date (20.12.2026).', 'Open: 1 · awaiting reconciliation: 1 · reconciled: 1 · empty: 1',
    'Expected, UZS', 'Transfer', 'Reconciled by', 'Close and reconcile', 'Awaiting reconciliation Reconcile', 'Reconcile again', 'Empty']) {
    assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
  }
  replies.fin_shifts_list = { ...LIST, shifts: [] };
  const empty = mkEl('div');
  await view.renderFinShifts(empty);
  assert.deepEqual(russianLeft(empty), []);
  assert.ok(flat(textOf(empty)).includes('No shifts in this period.'));
}));

for (const status of ['open', 'pending', 'confirmed']) {
  test('en: окно сверки (' + status + ') без русских букв', () => inLang('en', async () => {
    replies.fin_shift_get = () => GET(status);
    const ov = await view.openShiftReconcile(7, null);
    assert.deepEqual(russianLeft(ov), []);
    const t = flat(textOf(ov));
    for (const p of ['Shift No. 7 reconciliation', 'Cash already taken in the new shift: 120 000 UZS in cash + $50 — count the till without this money',
      'Expected', 'Counted / confirmed', 'Difference', 'Cash, UZS', 'Dollars, $', 'Shift opening float: 20 000 UZS',
      'All dollars are handed over — none stay in the till.', 'Till movements', 'Taken out', 'Paid in',
      'Leave in the till for change, UZS', 'The next shift is already reconciled: the leftover cannot be changed.']) {
      assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
    }
    assert.ok(t.endsWith({ open: 'Close and reconcile', pending: 'Reconcile', confirmed: 'Reconcile again' }[status]), t);
    ov.remove();
  }));
}

// FIN_F3 — до даты начала «Сверка смен» пишет подсказку сама, без запроса списка.
for (const [code, hint] of [['en', 'First set the start date on the «Balances» tab.'],
  ['uz', 'Avval «Pul qoldiqlari» yorligʻida boshlanish sanasini belgilang.']]) {
  test(code + ': «Сверка смен» до даты начала — подсказка переведена', () => inLang(code, async () => {
    const saved = replies.fin_settings_get;
    replies.fin_settings_get = { ...saved, start_day: null };
    try {
      const root = mkEl('div');
      await view.renderFinShifts(root);
      assert.deepEqual(russianLeft(root), []);
      const box = all(root).find((n) => n.attrs && n.attrs['data-nostart'] === '1');
      assert.equal(flat(textOf(box)), hint);
    } finally { replies.fin_settings_get = saved; }
  }));
}

test('en: вкладка «Сверка смен» в «Финансах»', () => inLang('en', async () => {
  asUser('finance');
  replies.fx_rates_month = { month: '2026-12', today: '2026-12-23', prev_month: null, next_month: null, settings: {}, days: [] };
  const root = mkEl('div');
  await renderFinance(root);
  assert.deepEqual(russianLeft(root), []);
  assert.equal(flat(textOf(all(root).find((n) => n.attrs && n.attrs['data-tab'] === 'shifts'))), 'Shift reconciliation');
}));

test('en: «Отчёт кассира» — плитки и таблица сдачи переведены', () => inLang('en', async () => {
  const el = mkEl('div');
  hub.__test_renderCashierReport(el, {
    kpi: { income: 0, expense: 0, net: -150000, handed_over: 200000, change_received: 50000, income_usd: 0, expense_usd: 0, expense_usd_unrated: 0 },
    income: { columns: ['Дата', 'Сумма'], rows: [], total: 0 },
    expense: { columns: ['Дата', 'Сумма'], rows: [], total: 0 },
    handover: { columns: ['Дата', 'Движение', 'Статья', 'Комментарий', 'Сумма', '$', 'Курс', 'Провёл'],
      rows: [['23.12.2026', 'Сдано', 'Collection', '', -200000, '', '', 'Test Cashier'], ['23.12.2026', 'Получено на размен', 'Change', '', 50000, '', '', 'Test Cashier']], total: -150000 },
  }, '');
  const t = flat(textOf(el));
  for (const p of ['Handed over (collection, treasury)', 'Received for change', 'Total (income − expense − handed over + received for change)', 'Handed over and received for change',
    'Movement', 'Category', 'Recorded by', 'Handed over']) {
    assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
  }
  const handover = all(el).filter((n) => n.tagName === 'TR' && n.children.length === 8);
  for (const r of handover) assert.deepEqual(russianLeft(r), [], 'строка таблицы сдачи');
}));

test('en: «Изъять» кассы — «Статья» и пустой список переведены', () => inLang('en', async () => {
  desk.__test_tillCategories.set({ in: [], out: [{ id: 20, name: 'Supplies', internal: false }] });
  desk.__test_moveModal(mkEl('div'), 'out');
  const out = document.body.children.at(-1);
  assert.ok(flat(textOf(out)).includes('Category'), flat(textOf(out)));
  desk.__test_moveModal(mkEl('div'), 'in');
  const inn = document.body.children.at(-1);
  assert.ok(flat(textOf(inn)).includes('No categories — switch them on in «Finance → Categories»'), flat(textOf(inn)));
}));

test('en: отказ cash_move в кассе — переведён', () => inLang('en', async () => {
  desk.__test_tillCategories.set({ in: [{ id: 5, name: 'Sponsor', internal: false }], out: [] });
  replies.cash_move = { refuse: 'Статья не найдена — обновите список.' };
  desk.__test_moveModal(mkEl('div'), 'in');
  const ov = document.body.children.at(-1);
  all(ov).find((n) => n.tagName === 'SELECT').value = '5';   // cashier-3 — статью выбирает кассир
  all(ov).find((n) => n.tagName === 'INPUT').value = '1000';
  const go = all(ov).find((n) => n.tagName === 'BUTTON' && flat(textOf(n)) === 'Add');
  assert.ok(go, 'кнопка: ' + all(ov).filter((n) => n.tagName === 'BUTTON').map((n) => flat(textOf(n))).join(' | '));
  for (const fn of go._l.click || []) fn({ currentTarget: go, target: go, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 10));
  const toastEl = document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
  assert.equal(toastEl.textContent, 'Category not found — refresh the list.');
}));

test('en: окно сверки — старшая смена не сверена, по-английски', () => inLang('en', async () => {
  replies.fin_shift_get = () => ({ ...GET('open'), shift: ROW(7, 'open', { blocked_by: 3 }) });
  const ov = await view.openShiftReconcile(7, null);
  assert.deepEqual(russianLeft(ov), []);
  assert.ok(flat(textOf(ov)).includes('Reconcile shift No. 3 first — its money is in the same till.'));
  replies.fin_shifts_list = { ...LIST, shifts: [ROW(4, 'open', { blocked_by: 3 })] };
  const root = mkEl('div');
  await view.renderFinShifts(root);
  assert.deepEqual(russianLeft(root), []);
  assert.ok(flat(textOf(root)).includes('Shift No. 3 first'));
  ov.remove();
}));
