// FIN_ROLE_V1, FX_DESK_V1 — у каждой новой надписи есть en и uz: владелец смотрит
// программу по-английски. Тот же порядок проверок, что в usd-strings.test.mjs.
// В конце окно курса, «Финансы» и кнопка кассы нарисованы по-английски и
// по-узбекски: русской буквы на экране не остаётся. Так видно, что ключ совпадает
// с текстом на экране и что надписи с пробелом по краю (' Обновить сейчас',
// 'Сегодня: ') tr() находит. Заглушка DOM — как в fx-window.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const ROOT = path.join(HERE, '..', '..', '..', '..');

const HINT = 'Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.';
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const NEW = [
  'Финансы',
  'Финансист',
  HINT,
  'Раздел «Финансы» вам не выдан.',
  'Курса ещё нет.',
  'перенесён с {d}',
  'Предыдущий месяц',
  'Следующий месяц',
  ...MONTHS,
];
// Уже переведены раньше (USD_PAY_V1, FX_RATE_V1) и снова нужны окну курса —
// надписи панели, всплывающие сообщения её кнопок и кнопка в шапке кассы.
const REUSED = ['Курс доллара', 'Сегодня:', '{n} сум за $1', 'курс от {d}', 'нет курса', 'вручную',
  'Дата', 'Покупка', 'Продажа', 'Источник', 'Курс покупки', 'Сохранить курс', 'Обновить сейчас',
  'Получать курс с ofb.uz автоматически', 'Курса ещё нет — впишите вручную или обновите.',
  'Последняя попытка: {e}', 'Не удалось загрузить курс.', 'Курс сохранён', 'Закрыть',
  'Не сохранилось.', 'Сохранено', 'Не получилось.', 'На {d} уже стоит ручной курс — он остался.',
  'Курс OFB: {rate} на {d}', 'Курс не получен: {e}'];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('надписи окна курса, переведённые раньше, на месте', () => {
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

test('пункт меню «Финансы» назван на всех трёх языках (i18n.js sidebar.nav)', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'i18n.js'), 'utf8');
  const names = [...src.matchAll(/^\s+finance:\s+'([^']+)',/gm)].map((m) => m[1]);
  assert.deepEqual(names, ['Finance', 'Финансы', 'Moliya'], 'en, ru, uz — в порядке словарей');
});

// Ключ — ровно та строка, что стоит в коде: переформулировали надпись — словарь
// перестал её находить, и экран снова русский.
test('новые надписи стоят в коде буква в букву', () => {
  const WHERE = {
    'Финансы': ['public/js/admin/views/finance.js', 'public/js/admin.js'],
    'Финансист': ['public/js/admin/views/employees.js', 'public/js/admin/views/settings-hub.js'],
    [HINT]: ['public/js/admin/views/settings-hub.js'],
    'Раздел «Финансы» вам не выдан.': ['server/services/rpc/fx-rates.js'],
  };
  for (const s of NEW) {
    for (const file of WHERE[s] || ['public/js/admin/views/fx-window.js']) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(src.includes("'" + s + "'"), file + ': нет надписи ' + s);
    }
  }
});

// ---- Экран по-английски и по-узбекски ------------------------------------------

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

// Ответы сервера по имени RPC: данные, функция от тела запроса или { refuse: 'текст' }
// — отказ того же вида, что у server/routes/rpc.js (400, { error: { code, message } }).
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
const { renderFxPanel, openFxWindow } = await import('../views/fx-window.js?v=fxw1');
const { renderFinance } = await import('../views/finance.js?v=fin2');
const desk = await import('../views/cashier-desk.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const btn = (root, re) => all(root).find((n) => n.tagName === 'BUTTON' && re.test(flat(textOf(n))));
const asUser = (role) => { window.easymed = { state: { user: { id: 1, role, extra_roles: [] } } }; };
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);

// Русские буквы, что остались на экране: текст и подписи, которые h() переводит.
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

// Данные — без русских букв (имя сохранившего и причина ошибки приходят с сервера,
// это не надписи): всё русское на экране — тогда непереведённая надпись.
const SETTINGS = { auto_fetch: 1, last_try_at: null, last_error: 'timeout' };
const month = (m, days, extra = {}) => ({
  month: m, today: '2026-12-23', prev_month: '2026-11', next_month: null, settings: { ...SETTINGS }, days, ...extra,
});
const DEC = () => month('2026-12', [
  { day: '2026-12-23', buy: 12000, sell: 12110, source: 'ofb', carried_from: null, saved_by_name: null },
  { day: '2026-12-22', buy: 11990, sell: null, source: 'manual', carried_from: null, saved_by_name: 'Test User' },
  { day: '2026-12-21', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19', saved_by_name: null },
  { day: '2026-12-20', buy: null, sell: null, source: null, carried_from: null, saved_by_name: null },
]);
const NO_RATE = () => month('2026-12', [
  { day: '2026-12-23', buy: null, sell: null, source: null, carried_from: null, saved_by_name: null },
]);

async function panelAs(role, reply = DEC) {
  asUser(role);
  replies.fx_rates_month = reply;
  const root = mkEl('div');
  await renderFxPanel(root);
  return root;
}

const EN = {
  months: ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'],
  today: 'Today: ', refresh: ' Refresh now',
  parts: ['Today: 12 000 UZS per $1 · OFB', 'Get the rate from ofb.uz automatically', 'Last attempt: timeout',
    'Save the rate', 'Buy rate', 'December 2026', 'Date Buy Sell Source', 'manual · Test User',
    'carried from 19.12', 'no rate'],
  titles: ['Previous month', 'Next month'],
};
const UZ = {
  today: 'Bugun: ', refresh: ' Hozir yangilash',
  parts: ['Bugun: 1 $ = 12 000 soʻm · OFB', 'Dekabr 2026', 'qoʻlda · Test User', '19.12 dan koʻchirilgan', 'kurs yoʻq'],
  titles: ['Oldingi oy', 'Keyingi oy'],
};

for (const [code, L] of [['en', EN], ['uz', UZ]]) {
  test(code + ': панель курса финансиста — ни одной русской буквы, надписи с пробелом по краю нашлись', () => inLang(code, async () => {
    const root = await panelAs('finance');
    assert.deepEqual(russianLeft(root), []);
    const t = flat(textOf(root));
    for (const p of L.parts) assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
    // tr() снял пробел, нашёл ключ и вернул пробел на место
    const texts = all(root).filter((n) => n.nodeType === 3).map((n) => n._text);
    assert.ok(texts.includes(L.today), 'строка «Сегодня: » не переведена: ' + texts.join(' | '));
    assert.ok(texts.includes(L.refresh), 'кнопка « Обновить сейчас» не переведена: ' + texts.join(' | '));
    const titles = all(root).filter((n) => n.attrs && n.attrs['data-nav']).map((n) => n.attrs.title);
    assert.deepEqual(titles, L.titles);
  }));
}

test('en: двенадцать месяцев в заголовке месяца', () => inLang('en', async () => {
  for (let i = 0; i < 12; i++) {
    const m = '2026-' + String(i + 1).padStart(2, '0');
    const root = await panelAs('cashier', () => month(m, [], { next_month: i < 11 ? '2026-12' : null }));
    const label = all(root).find((n) => n.attrs && n.attrs['data-month']);
    assert.equal(flat(textOf(label)), EN.months[i] + ' 2026');
  }
}));

test('en: курса ещё нет — у кассира и у финансиста', () => inLang('en', async () => {
  const cashier = await panelAs('cashier', NO_RATE);
  assert.deepEqual(russianLeft(cashier), []);
  assert.ok(flat(textOf(cashier)).includes('No rate yet.'));
  const finance = await panelAs('finance', NO_RATE);
  assert.deepEqual(russianLeft(finance), []);
  assert.ok(flat(textOf(finance)).includes('No rate yet — enter it by hand or refresh.'));
}));

test('en: месяц не загрузился — отказ сервера и запасная строка переведены', () => inLang('en', async () => {
  const refused = await panelAs('registrar', { refuse: 'Раздел «Финансы» вам не выдан.' });
  assert.equal(flat(textOf(refused)), 'The Finance section is not granted to you.');
  const silent = await panelAs('cashier', { refuse: '' });
  assert.equal(flat(textOf(silent)), 'Could not load the rate.');
}));

test('en: сообщения кнопок панели переведены', () => inLang('en', async () => {
  const cases = [
    ['save', { fx_rate_set: {} }, 'Rate saved'],
    ['save', { fx_rate_set: { refuse: '' } }, 'Not saved.'],
    ['refresh', { fx_fetch_now: { ok: true, day: '2026-12-23', buy: 12000, sell: 12110, saved: true } }, 'OFB rate: 12 000 on 23.12.2026'],
    ['refresh', { fx_fetch_now: { ok: true, day: '2026-12-23', buy: 12000, saved: false } }, 'A manual rate is already set for 23.12.2026 — it was kept.'],
    ['refresh', { fx_fetch_now: { ok: false, error: 'timeout' } }, 'The rate was not received: timeout'],
    ['refresh', { fx_fetch_now: { refuse: '' } }, 'It did not work.'],
    ['auto', { fx_settings_save: {} }, 'Saved'],
    ['auto', { fx_settings_save: { refuse: '' } }, 'Not saved.'],
  ];
  for (const [action, reply, want] of cases) {
    Object.assign(replies, reply);
    const root = await panelAs('finance');
    if (action === 'save') fire(btn(root, /^Save the rate$/), 'click');
    else if (action === 'refresh') fire(btn(root, /Refresh now/), 'click');
    else fire(all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox'), 'change');
    await tick(); await tick();
    assert.equal(flat(lastToast().textContent), want, action + ' → ' + JSON.stringify(reply));
    for (const k of Object.keys(reply)) delete replies[k];
  }
}));

test('en: окно «Курс доллара» поверх кассы переведено целиком', () => inLang('en', async () => {
  asUser('cashier');
  replies.fx_rates_month = DEC;
  await openFxWindow();
  const overlay = document.body.children.filter((n) => n.className === 'modal').at(-1);
  assert.deepEqual(russianLeft(overlay), []);
  const t = flat(textOf(overlay));
  assert.ok(t.startsWith('Dollar rate'), t);
  assert.ok(t.endsWith('Close'), t);
}));

test('en: раздел «Финансы» — заголовок и вкладка переведены', () => inLang('en', async () => {
  asUser('finance');
  replies.fx_rates_month = DEC;
  const root = mkEl('div');
  await renderFinance(root);
  // FIN_LEDGER_V1 — раздел открывается на «Операциях»; здесь проверяется «Курс доллара».
  fire(all(root).find((n) => n.attrs && n.attrs['data-tab'] === 'fx'), 'click'); await tick();
  assert.deepEqual(russianLeft(root), []);
  assert.equal(flat(textOf(all(root).find((n) => n.tagName === 'H1'))), 'Finance');
  assert.equal(flat(textOf(all(root).find((n) => n.attrs && n.attrs['data-tab'] === 'fx'))), 'Dollar rate');
}));

test('en: кнопка «Курс доллара» в шапке кассы переведена', () => inLang('en', async () => {
  asUser('cashier');
  const summary = { shift: { id: 7, opened_at: new Date().toISOString() }, totals: { count: 0 }, cashier_name: 'Test User' };
  const banner = desk.__test_shiftBanner(mkEl('div'), summary);
  const labels = all(banner).filter((n) => n.tagName === 'BUTTON').map((n) => flat(textOf(n)));
  assert.ok(labels.includes('Dollar rate'), labels.join(' | '));
}));
