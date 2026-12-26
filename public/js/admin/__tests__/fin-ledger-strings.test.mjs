// FIN_LEDGER_V1 — у каждой новой надписи вкладок «Операции», «Остатки денег» и
// «Статьи» и у каждого постоянного отказа их RPC есть en и uz. Тот же порядок
// проверок, что в fin-strings.test.mjs. В конце вкладки и их окна нарисованы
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

const UI = [
  'Операции', 'Остатки денег', 'Статьи',
  'Касса, сум', 'Касса, $', 'Остаток на начало', 'Приход', 'Расход', '⇄ Перевод', 'Выплата', 'Сверка смены',
  'Прочие операционные доходы', 'НДС', 'Себестоимость', 'Административные расходы', 'Финансовые расходы',
  'Налог на прибыль', 'Только движение денег', '{n} сум',
  'Остаток станет отрицательным: {list}', 'Сохранить всё равно', 'Операция сохранена', 'Не удалось загрузить операции.',
  '+ Приход', '+ Расход', 'Все места', 'Все виды', 'Место', 'Вид', 'Показывать отменённые', 'Операций нет.',
  'Статья', 'Контрагент, примечание', 'Кто ввёл', 'Показаны последние операции — сузьте фильтр.',
  'по курсу {r}', 'Отменено: {r}', '— выберите статью —', 'Контрагент',
  'Доллары — целое число больше нуля.', 'Сумма — число больше нуля, до двух знаков после запятой.', 'Выберите статью.',
  'Обмен валют в Кассе: впишите, сколько отдали и сколько получили.', 'Получили', 'Откуда', 'Куда',
  'Перевод — между разными местами.', 'Обмен валют: впишите обе суммы — сколько отдали и сколько получили.',
  'Отменить операцию', 'Перевод отменяется целиком — обе строки.', 'Причина', 'Укажите причину отмены.', 'Операция отменена',
  'Не удалось загрузить остатки.', 'Выберите дату.', 'Дата начала сохранена', 'Сохранить дату', 'Дата начала учёта',
  'Задайте дату начала: с неё «Финансы» ведут деньги клиники.',
  'Выберите дату начала после дня, когда кассы сданы: в ящиках кассиров не должно оставаться денег — они войдут при сверке смен.',
  'Проверьте суммы: сумы — до двух знаков после запятой, доллары — целые.',
  'Остатки на начало сохранены', 'Сохранить остатки', 'Остатки на начало {d}', 'Остатки сейчас',
  'Все смены с даты начала сверены.', 'Не сверено смен: {n} (открыто: {o}). Их деньги в остатки ещё не вошли:',
  'Не удалось загрузить статьи.', '+ Статья', 'системная', 'отключена', 'В кассе: внести', 'В кассе: изъять', 'Активна',
  'Системная статья: программа ставит её сама, менять можно только название.', 'Строка отчёта',
  'Впишите название статьи.', 'Статья сохранена',
  'Сотрудник', 'Поставщик', '— выберите сотрудника —', '— выберите поставщика —', 'Выберите сотрудника.', 'Выберите поставщика.',
  'Курс обмена: {r}', 'Курс обмена {x} — вне пределов: проверьте обе суммы.', 'Курс обмена {x} отличается от курса {r} больше чем на 5%.',
];
// Постоянные отказы сервера (finance.js, finance/ledger.js): экран показывает их
// через h()/tr(), значит, по-английски они тоже должны читаться.
const SERVER = [
  'Войдите в систему.',
  'Сначала задайте дату начала на вкладке «Остатки денег».',
  'Дата — существующий день в виде ГГГГ-ММ-ДД.',
  'Операцию нельзя датировать будущим днём.',
  'Доллары бывают только в Кассе.',
  'Направление — приход или расход.',
  'Сумма — число больше нуля.',
  'Доллары — целое число.',
  'Сумма в сумах — не больше двух знаков после запятой.',
  'Не указано, что отменить.',
  'Дату начала менять нельзя: уже введены операции.',
  'Дату начала менять нельзя: уже есть сверенные смены.',
  'Дата начала не может быть позже сегодняшнего дня.',
  'Остатки: впишите все четыре суммы (0 — если денег нет).',
  'Остаток в долларах — целое число, не меньше нуля.',
  'Остаток в сумах — число не меньше нуля, до двух знаков после запятой.',
  'Статья не найдена.',
  'Название статьи — не длиннее 100 знаков.',
  'Выберите строку отчёта.',
  'Системную статью нельзя отключить.',
  'Строку отчёта у системной статьи менять нельзя.',
  'Отметки кассы у системной статьи менять нельзя.',
  'Вид операции — приход, расход или перевод.',
  'Курс — число от 1 000 до 100 000, до двух знаков после запятой.',
  'Перевод: укажите, откуда и куда.',
  'Доллары бывают только в Кассе — их можно только обменять на сумы.',
  'Перевод в сумах — одна сумма: сколько ушло, столько пришло.',
  'Обмен валют — только внутри Кассы.',
  'Операция не найдена.',
  'Операция уже отменена.',
  'Исправьте сверку смены.',
  'Остатки на начало правятся на вкладке «Остатки денег».',
  'Сотрудник не найден.',
  'Поставщик не найден.',
  'Сумма слишком большая.',
  'Дата начала — не раньше чем за год до сегодня.',
  'Контрагент — что-то одно: сотрудник, поставщик или текст.',
];
const NEW = [...UI, ...SERVER];
// Уже переведены раньше и снова нужны вкладкам.
const REUSED = ['Карта', 'Банк', 'Сохранить', 'Не сохранилось.', 'С', 'По', 'Дата', 'Сумма', 'Отменить', 'Курс',
  'Примечание', 'Закрыть', 'Не получилось.', 'Изменить', 'Название', 'Раздел «Финансы» вам не выдан.', 'Текст'];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  assert.equal(new Set(NEW).size, NEW.length, 'в списке теста нет повторов');
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

// «Приход», «Расход», «Себестоимость» переводят и экраны склада (приход/расход
// товара, колонки себестоимости): слова должны подходить и туда.
test('общие со складом ключи — слова, которые подходят обоим экранам', () => {
  assert.deepEqual(STRINGS['Приход'], { en: 'In', ru: 'Приход', uz: 'Kirim' });
  assert.deepEqual(STRINGS['Расход'], { en: 'Out', ru: 'Расход', uz: 'Chiqim' });
  assert.deepEqual(STRINGS['Себестоимость'], { en: 'Cost', ru: 'Себестоимость', uz: 'Tannarx' });
});

test('надписи, переведённые раньше, на месте', () => {
  for (const s of REUSED) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет строки: ' + s);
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

test('блок FIN_LEDGER_V1 — перед закрывающей скобкой словаря', () => {
  const at = source.indexOf('// FIN_LEDGER_V1');
  assert.ok(at > 0, 'нет блока FIN_LEDGER_V1');
  for (const s of NEW) assert.ok(source.indexOf(JSON.stringify(s) + ':') > at, 'вне блока: ' + s);
});

// Ключ — ровно та строка, что стоит в коде.
test('новые надписи стоят в коде буква в букву', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  // SALARY_DISPENSE_V1 — помощники окон «Операций» (места, деньги, dry_run) переехали в finance-shared.js.
  const ops = read('public/js/admin/views/finance-ops.js') + read('public/js/admin/views/finance-shared.js');
  const hub = read('public/js/admin/views/finance.js');
  const server = read('server/services/rpc/finance.js') + read('server/services/finance/ledger.js');
  for (const s of UI) {
    const where = ['Операции', 'Остатки денег', 'Статьи'].includes(s) ? hub : ops;
    assert.ok(where.includes("'" + s + "'"), 'нет надписи в коде: ' + s);
  }
  for (const s of SERVER) assert.ok(server.includes("'" + s + "'"), 'нет отказа в коде сервера: ' + s);
});

// ---- Экран по-английски ------------------------------------------------------------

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

const replies = {};
globalThis.fetch = async (url, opts = {}) => {
  let body = {};
  try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
  const name = String(url).split('/api/rpc/')[1] || String(url);
  const r = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
  if (r && 'refuse' in r) {
    return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
  }
  return { ok: true, json: async () => ({ data: r ?? {} }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const { renderFinOps, renderFinBalances, renderFinCategories } = await import('../views/finance-ops.js?v=fin2');
const { renderFinance } = await import('../views/finance.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);
const modal = () => document.body.children.filter((n) => n.className === 'modal').at(-1);
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);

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
async function inEn(fn) {
  setLang('en');
  try { return await fn(); } finally { setLang('ru'); }
}

// Данные — латиницей (имена статей и людей приходят с сервера, это не надписи).
const CATS = [
  { id: 21, name: 'Household goods', report_line: 'admin', active: 1, till_in: 0, till_out: 1, system_code: null, internal: 0, note: '' },
  { id: 8, name: 'Other income', report_line: 'other_income', active: 1, till_in: 1, till_out: 0, system_code: null, internal: 0, note: '' },
  { id: 9, name: 'Trade revenue', report_line: 'other_income', active: 0, till_in: 0, till_out: 0, system_code: null, internal: 0, note: 'Patient payments are recorded by EasyMed' },
  { id: 43, name: 'Collection', report_line: 'none', active: 1, till_in: 0, till_out: 1, system_code: 'till_collection', internal: 1, note: '' },
  { id: 12, name: 'Consumables', report_line: 'cost', active: 1, till_in: 0, till_out: 0, system_code: null, internal: 0, note: '' },
  { id: 11, name: 'VAT', report_line: 'vat', active: 1, till_in: 0, till_out: 0, system_code: null, internal: 0, note: '' },
  { id: 33, name: 'Bank fees', report_line: 'finance', active: 1, till_in: 0, till_out: 0, system_code: null, internal: 0, note: '' },
  { id: 50, name: 'Tax', report_line: 'profit_tax', active: 1, till_in: 0, till_out: 0, system_code: null, internal: 0, note: '' },
];
const E = (o) => ({ day: '2026-12-10', account: 'cash', currency: 'UZS', direction: 'out', amount: 1000, category_name: 'Household goods',
  created_by_name: 'Test User', voided_at: null, counterparty: 'Example LLC', note: 'soap', ...o });
const ENTRIES = [
  E({ id: 9, kind: 'expense' }),
  E({ id: 8, kind: 'income', direction: 'in', account: 'bank' }),
  E({ id: 7, kind: 'transfer', currency: 'USD', rate: 12000, category_name: null }),
  E({ id: 6, kind: 'payout', account: 'card' }),
  E({ id: 5, kind: 'shift', category_name: 'Patient payments' }),
  E({ id: 4, kind: 'opening', category_name: null }),
  E({ id: 3, kind: 'expense', voided_at: '2026-12-11T10:00:00Z', void_reason: 'mistake' }),
];
function base() {
  for (const k of Object.keys(replies)) delete replies[k];
  replies.fin_entries_list = { start_day: '2026-12-01', today: '2026-12-24', truncated: true, entries: ENTRIES };
  replies.fin_categories_list = { categories: CATS, report_lines: [] };
  replies.fx_rate_for = { day: '2026-12-24', rate: { buy: 12000 } };
  replies.fin_counterparties = { employees: [{ id: 2, full_name: 'Test User', active: 1 }], suppliers: [{ id: 7, name: 'Example Supply LLC' }] };
  replies.fin_settings_get = { start_day: '2026-12-01', today: '2026-12-24', start_locked: 'x',
    openings: { cash_uzs: 1500000, cash_usd: 300, card: 0, bank: 7000000 } };
  replies.fin_balances = { start_day: '2026-12-01', today: '2026-12-24',
    balances: [{ account: 'cash', currency: 'UZS', balance: -5 }, { account: 'cash', currency: 'USD', balance: 3 },
      { account: 'card', currency: 'UZS', balance: 0 }, { account: 'bank', currency: 'UZS', balance: 7 }],
    unreconciled: { count: 2, open: 1, cash_uzs: 1, cash_usd: 1, card: 1, bank: 1 } };
}

test('en: «Операции» и все её окна — ни одной русской буквы', () => inEn(async () => {
  base();
  const root = mkEl('div');
  await renderFinOps(root);
  assert.deepEqual(russianLeft(root), []);
  const t = flat(textOf(root));
  for (const p of ['+ Income', '+ Expense', '⇄ Transfer', 'All places', 'All kinds', 'Show cancelled', 'Cash, UZS', 'Entered by',
    'Opening balance', 'Shift reconciliation', 'Payout', '−1 000 UZS', 'at rate 12 000', 'Only the latest operations are shown']) {
    assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
  }
  for (const act of ['income', 'expense', 'transfer']) {
    fire(byAttr(root, 'data-act', act), 'click');
    const m = modal();
    if (act === 'transfer') {
      const to = byAttr(m, 'data-field', 'to'); to.value = 'cash:USD'; fire(to, 'change'); await tick();
      const a = byAttr(m, 'data-field', 'amount'); a.value = '1 500 000'; fire(a, 'input');
      const g = byAttr(m, 'data-field', 'to_amount'); g.value = '100'; fire(g, 'input');
      assert.equal(flat(textOf(byAttr(m, 'data-implied', '1'))), 'Exchange rate: 15 000');
    } else { const p = byAttr(m, 'data-field', 'place'); p.value = 'cash:USD'; fire(p, 'change'); await tick(); }
    assert.deepEqual(russianLeft(m), [], act);
    m.remove();
  }
  // обмен: курс обмена далёк от курса; вне пределов; сотрудник не выбран
  replies.fin_entry_create = { dry_run: true, negative: [], implied_rate: 15000, rate_warning: { implied_rate: 15000, rate: 12000 } };
  fire(byAttr(root, 'data-act', 'transfer'), 'click');
  const x = modal();
  const xto = byAttr(x, 'data-field', 'to'); xto.value = 'cash:USD'; fire(xto, 'change'); await tick();
  byAttr(x, 'data-field', 'amount').value = '1 500 000';
  byAttr(x, 'data-field', 'to_amount').value = '100';
  fire(byAttr(x, 'data-act', 'save'), 'click'); await tick();
  assert.equal(flat(textOf(byAttr(x, 'data-warn', '1'))), 'Exchange rate 15 000 differs from the rate 12 000 by more than 5%.');
  assert.deepEqual(russianLeft(x), []);
  byAttr(x, 'data-field', 'amount').value = '50 000'; fire(byAttr(x, 'data-field', 'amount'), 'input');
  fire(byAttr(x, 'data-act', 'save'), 'click'); await tick();
  assert.equal(lastToast().textContent, 'Exchange rate 500 is out of range: check both amounts.');
  x.remove();
  fire(byAttr(root, 'data-act', 'expense'), 'click'); await tick();
  const ex = modal();
  const k = byAttr(ex, 'data-field', 'cp_kind'); k.value = 'employee'; fire(k, 'change');
  byAttr(ex, 'data-field', 'amount').value = '10';
  byAttr(ex, 'data-field', 'category').value = '21';
  fire(byAttr(ex, 'data-act', 'save'), 'click'); await tick();
  assert.equal(lastToast().textContent, 'Choose an employee.');
  assert.deepEqual(russianLeft(ex), []);
  ex.remove();
  replies.fin_entry_create = { dry_run: true, negative: [{ account: 'cash', currency: 'USD', balance: -5 }] };
  fire(byAttr(root, 'data-act', 'expense'), 'click');
  const m = modal();
  byAttr(m, 'data-field', 'amount').value = '10';
  byAttr(m, 'data-field', 'category').value = '21';
  fire(byAttr(m, 'data-act', 'save'), 'click'); await tick();
  assert.deepEqual(russianLeft(m), []);
  assert.match(flat(textOf(m)), /The balance will go negative: Cash, \$: −\$5/);
  m.remove();
  fire(all(byAttr(root, 'data-row', '7')).find((n) => n.attrs['data-act'] === 'void'), 'click');
  assert.deepEqual(russianLeft(modal()), []);
  modal().remove();
}));

test('en: «Операции» пустые и с отказом сервера', () => inEn(async () => {
  base();
  replies.fin_entries_list = { start_day: '2026-12-01', today: '2026-12-24', truncated: false, entries: [] };
  const empty = mkEl('div');
  await renderFinOps(empty);
  assert.deepEqual(russianLeft(empty), []);
  // FIN_F3 — до даты начала списка не просят: подсказка та же, что прислал бы сервер.
  replies.fin_settings_get = { ...replies.fin_settings_get, start_day: null };
  const nostart = mkEl('div');
  await renderFinOps(nostart);
  assert.equal(flat(textOf(nostart)), 'First set the start date on the «Balances» tab.');
  base();
  replies.fin_entries_list = { refuse: 'Сначала задайте дату начала на вкладке «Остатки денег».' };
  const refused = mkEl('div');
  await renderFinOps(refused);
  assert.equal(flat(textOf(refused)), 'First set the start date on the «Balances» tab.');
}));

test('en: «Остатки денег» — с датой и без, с несверенными сменами', () => inEn(async () => {
  base();
  const root = mkEl('div');
  await renderFinBalances(root);
  assert.deepEqual(russianLeft(root.children.length ? root : root), []);
  replies.fin_settings_get = { start_day: null, today: '2026-12-24', start_locked: null, openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 } };
  const none = mkEl('div');
  await renderFinBalances(none);
  assert.deepEqual(russianLeft(none), []);
  replies.fin_settings_get = { start_day: '2026-12-01', today: '2026-12-24', start_locked: null, openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 } };
  replies.fin_balances = { ...replies.fin_balances, unreconciled: { count: 0, open: 0, cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 } };
  const done = mkEl('div');
  await renderFinBalances(done);
  assert.deepEqual(russianLeft(done), []);
  assert.ok(flat(textOf(done)).includes('All shifts since the start date are reconciled.'));
  replies.fin_openings_save = {};
  fire(byAttr(done, 'data-act', 'openings-save'), 'click'); await tick(); await tick();
  assert.equal(lastToast().textContent, 'Opening balances saved');
}));

// EASYMED_REVIEW client-i18n-4 — отказ со значением внутри («Статья «{name}» отключена.») раньше
// оставался русским; теперь его узнаёт шаблон (SERVER_TEMPLATES, i18n.js). Имя статьи — данные, как есть.
test('en: отказ сервера в тосте — переведён, и постоянный, и со значением внутри', () => inEn(async () => {
  base();
  const root = mkEl('div');
  await renderFinOps(root);
  const tryVoid = async (refuse) => {
    replies.fin_entry_void = { refuse };
    fire(all(byAttr(root, 'data-row', '9')).find((n) => n.attrs['data-act'] === 'void'), 'click');
    const m = modal();
    byAttr(m, 'data-field', 'reason').value = 'mistake';
    fire(byAttr(m, 'data-act', 'void-confirm'), 'click'); await tick();
    m.remove();
    return lastToast().textContent;
  };
  assert.equal(await tryVoid('Операция уже отменена.'), 'The operation is already cancelled.');
  assert.equal(await tryVoid('Статья «Аренда» отключена.'), 'The category «Аренда» is turned off.');
}));

test('en: «Статьи» и окно статьи', () => inEn(async () => {
  base();
  const root = mkEl('div');
  await renderFinCategories(root);
  assert.deepEqual(russianLeft(root), []);
  for (const l of ['Other operating income', 'VAT', 'Cost', 'Administrative expenses', 'Financial expenses', 'Profit tax', 'Cash flow only']) {
    assert.ok(flat(textOf(root)).includes(l), l);
  }
  fire(byAttr(root, 'data-act', 'cat-new'), 'click');
  assert.deepEqual(russianLeft(modal()), []);
  modal().remove();
  fire(all(byAttr(root, 'data-cat', '43')).find((n) => n.attrs['data-act'] === 'cat-edit'), 'click');
  assert.deepEqual(russianLeft(modal()), []);
  modal().remove();
}));

test('en: раздел «Финансы» — новые вкладки переведены', () => inEn(async () => {
  base();
  replies.fx_rates_month = { month: '2026-12', today: '2026-12-24', prev_month: null, next_month: null, settings: {}, days: [] };
  window.easymed = { state: { user: { id: 1, role: 'finance', extra_roles: [] } } };
  const root = mkEl('div');
  await renderFinance(root);
  const tabs = all(root).filter((n) => n.attrs && n.attrs['data-tab']).map((n) => flat(textOf(n)));
  assert.deepEqual(tabs.slice(0, 3), ['Operations', 'Balances', 'Categories']);
  assert.deepEqual(russianLeft(root), []);
}));
