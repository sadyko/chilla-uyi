// FIN_SHIFT_V1 — экран «Финансы → Сверка смен»: список смен со статусами и
// кнопками, окно сверки — ожидаемое, поля, разница сразу, красное предупреждение
// о деньгах новой смены, что уходит на сервер и что видно при отказе.
// Заглушка DOM — как в fin-strings.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';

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

const calls = [];
const replies = {};
// FIN_F3 — дата начала учёта: «Сверка смен» спрашивает её раньше списка.
const SETTINGS = (o = {}) => ({ start_day: '2026-12-20', today: '2026-12-23', openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 },
  opening_rate: null, start_locked: null, ...o });
replies.fin_settings_get = SETTINGS();
globalThis.fetch = async (url, opts = {}) => {
  let body = {};
  try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
  const name = String(url).split('/api/rpc/')[1] || String(url);
  calls.push([name, body]);
  // ответ может быть промисом — так тест держит его, пока не отпустит сам
  const r = await (typeof replies[name] === 'function' ? replies[name](body) : replies[name]);
  if (r && 'refuse' in r) {
    return { ok: false, status: r.status || 400, json: async () => ({ error: { code: 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
  }
  return { ok: true, json: async () => ({ data: r ?? {} }), headers: { getSetCookie: () => [] } };
};

const view = await import('../views/finance-shifts.js?v=fin2');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const btn = (root, re) => all(root).find((n) => n.tagName === 'BUTTON' && re.test(flat(textOf(n))));
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);

const EXP = (x = {}) => ({ uzs: 403000, usd: 135, cash_uzs: 563000, cash_usd: 195, card: 550000, acquiring: 200000, transfer: 150000, bank: 350000, opening_float: 0, ...x });
const ROW = (id, status, x = {}) => ({
  id, cashier_id: 1, cashier_name: 'Test Cashier', day: '2026-12-23', opened_at: '2026-12-23T04:00:00Z', closed_at: null,
  status, opening_float: 0, expected: EXP(), counted_uzs: null, counted_usd: null, over_short: null, over_short_usd: null,
  card: null, acquiring: null, transfer: null, carry_uzs: null, carried_to_shift_id: null,
  reconciled_by: null, reconciled_by_name: null, reconciled_at: null, recon_note: '', ...x,
});
const LIST = () => ({
  start_day: '2026-12-20', from: '2026-12-20', to: null,
  shifts: [ROW(4, 'open'), ROW(3, 'pending'),
    ROW(2, 'confirmed', { counted_uzs: 398000, over_short: -5000, over_short_usd: 0, reconciled_by: 9, reconciled_by_name: 'Test Finance' }),
    ROW(1, 'empty', { counted_uzs: 0, over_short: 0, over_short_usd: 0 })],
  summary: { open: 1, pending: 1, confirmed: 1, empty: 1 },
});
const GET = (status, { shift, ...x } = {}) => ({
  start_day: '2026-12-20', shift: ROW(7, status, shift || {}), expected: EXP(),
  drawer: {}, totals: {}, internal: { out_uzs: 0, in_uzs: 0, out_usd: 0, in_usd: 0 },
  movements: [{ id: 1, kind: 'out', amount: 200000, currency: 'UZS', article: 'Inkassa', note: '', created_at: '', category_id: 43, category_name: 'Collection', internal: true, mapped: false }],
  newer_cash: null, next_shift: null, carry_locked: false, rate: { day: '2026-12-23', buy: 12000 }, entries: [], ...x,
});

test('список: статусы и кнопка по статусу; «Показать» шлёт период', async () => {
  replies.fin_shifts_list = LIST;
  const root = mkEl('div');
  await view.renderFinShifts(root);
  const row = (id) => byAttr(root, 'data-shift', String(id));
  assert.match(flat(textOf(row(4))), /Открыта Закрыть и сверить$/);
  assert.match(flat(textOf(row(3))), /Ожидает сверки Сверить$/);
  assert.match(flat(textOf(row(2))), /−5 000 Сверена Test Finance Сверить заново$/);
  assert.match(flat(textOf(row(1))), /Пустая$/);
  assert.ok(!all(row(1)).some((n) => n.tagName === 'BUTTON'), 'пустую не сверяют');
  assert.match(flat(textOf(row(4))), /^23\.12\.2026 Test Cashier 403 000 \$135 550 000 200 000 150 000/);
  assert.match(flat(textOf(root)), /Открыто: 1 · ждут сверки: 1 · сверено: 1 · пустых: 1/);

  const dates = all(root).filter((n) => n.tagName === 'INPUT' && n.attrs.type === 'date');
  dates[0].value = '2026-12-21';
  dates[1].value = '2026-12-23';
  calls.length = 0;
  fire(btn(root, /^Показать$/), 'click'); await tick();
  assert.deepEqual(calls.find(([n]) => n === 'fin_shifts_list')[1], { from: '2026-12-21', to: '2026-12-23' });
  assert.ok(!calls.some(([n]) => n === 'fin_settings_get'), 'FIN_F3 — дата начала уже есть: второй раз её не спрашиваем');
});

// FIN_F3 — до даты начала fin_shifts_list отказал бы (400 в консоли браузера): его не зовём,
// под полями периода — тот же текст, что прислал бы сервер. «Показать» спрашивает дату снова:
// её могли задать в другом окне.
test('список до даты начала: смен не просим — та же подсказка; «Показать» — снова дата, потом список', async () => {
  const NO_START = 'Сначала задайте дату начала на вкладке «Остатки денег».';
  replies.fin_settings_get = SETTINGS({ start_day: null });
  replies.fin_shifts_list = { refuse: NO_START };   // так ответил бы сервер
  try {
    calls.length = 0;
    const root = mkEl('div');
    await view.renderFinShifts(root);
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get']);
    assert.equal(flat(textOf(byAttr(root, 'data-nostart', '1'))), NO_START);
    assert.ok(btn(root, /^Показать$/), 'поля периода на месте');
    calls.length = 0;
    fire(btn(root, /^Показать$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get']);
    // Дату задали: «Показать» — список.
    replies.fin_settings_get = SETTINGS();
    replies.fin_shifts_list = LIST;
    calls.length = 0;
    fire(btn(root, /^Показать$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get', 'fin_shifts_list']);
    assert.ok(byAttr(root, 'data-shift', '4'));
    assert.equal(byAttr(root, 'data-nostart', '1'), undefined);
    // Дальше дату не спрашиваем.
    calls.length = 0;
    fire(btn(root, /^Показать$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fin_shifts_list']);
  } finally { replies.fin_settings_get = SETTINGS(); }
});

// Первая загрузка ещё ждёт дату начала, а человек нажал «Показать»: рисует только новая
// загрузка, и список один. Старая, пришедшая позже, — даже с «даты нет» — экран не трогает.
test('список: «Показать», пока дата начала не пришла, — рисует новая загрузка, список один', async () => {
  for (const newerFirst of [true, false]) {
    const gates = [];
    replies.fin_settings_get = () => new Promise((r) => gates.push(r));
    replies.fin_shifts_list = LIST;
    try {
      calls.length = 0;
      const root = mkEl('div');
      const first = view.renderFinShifts(root);
      await tick();
      fire(btn(root, /^Показать$/), 'click'); await tick();
      assert.equal(gates.length, 2, 'обе загрузки ждут дату');
      const [older, newer] = gates;
      if (newerFirst) {
        newer(SETTINGS()); await tick();
        assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get', 'fin_settings_get', 'fin_shifts_list'], 'список просит новая');
        older(SETTINGS({ start_day: null })); await first; await tick();
      } else {
        older(SETTINGS()); await first; await tick();
        assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get', 'fin_settings_get'], 'старая списка не просит');
        newer(SETTINGS()); await tick();
      }
      assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get', 'fin_settings_get', 'fin_shifts_list'], 'список — один раз');
      assert.equal(all(root).filter((n) => n.attrs && n.attrs['data-shift'] === '4').length, 1, 'список нарисован один раз');
      assert.equal(byAttr(root, 'data-nostart', '1'), undefined, 'опоздавший ответ не нарисован');
      // Дата пришла новой загрузке — дальше её не спрашивают.
      calls.length = 0;
      fire(btn(root, /^Показать$/), 'click'); await tick();
      assert.deepEqual(calls.map(([n]) => n), ['fin_shifts_list']);
    } finally { replies.fin_settings_get = SETTINGS(); }
  }
});

test('список: дату начала не узнали — текст сервера; смен не просим', async () => {
  replies.fin_settings_get = { refuse: 'Раздел «Финансы» вам не выдан.' };
  try {
    calls.length = 0;
    const root = mkEl('div');
    await view.renderFinShifts(root);
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get']);
    assert.match(flat(textOf(root)), /Раздел «Финансы» вам не выдан\.$/);
  } finally { replies.fin_settings_get = SETTINGS(); }
});

test('список: отказ сервера виден текстом', async () => {
  replies.fin_shifts_list = { refuse: 'Сначала задайте дату начала на вкладке «Остатки денег».' };
  const root = mkEl('div');
  await view.renderFinShifts(root);
  assert.match(flat(textOf(root)), /Сначала задайте дату начала/);
});

async function openWin(status, x) {
  replies.fin_shift_get = () => GET(status, x);
  const overlay = await view.openShiftReconcile(7, async () => { calls.push(['__done', {}]); });
  return overlay;
}
const inputOf = (ov, key) => all(byAttr(ov, 'data-line', key)).find((n) => n.tagName === 'INPUT');
const diffOf = (ov, key) => flat(textOf(byAttr(ov, 'data-diff', key)));

test('окно: ожидаемое, безнал сразу с ожидаемым, разница видна сразу', async () => {
  const ov = await openWin('pending');
  assert.equal(inputOf(ov, 'counted_uzs').value, '', 'посчитанное вписывают');
  assert.equal(inputOf(ov, 'card').value, '550000');
  assert.equal(diffOf(ov, 'counted_uzs'), '—');
  assert.equal(diffOf(ov, 'card'), '0');
  const c = inputOf(ov, 'counted_uzs');
  c.value = '398 000'; fire(c, 'input');
  assert.equal(diffOf(ov, 'counted_uzs'), '−5 000');
  assert.equal(byAttr(ov, 'data-diff', 'counted_uzs').style.color, 'var(--crit-700, #b91c1c)');
  const u = inputOf(ov, 'counted_usd');
  u.value = '136'; fire(u, 'input');
  assert.equal(diffOf(ov, 'counted_usd'), '+$1');
  assert.match(flat(textOf(ov)), /Движения кассы Изъято Collection −200 000/);
  assert.ok(!byAttr(ov, 'data-newer', '1'), 'новой смены нет — предупреждения нет');
  assert.ok(btn(ov, /^Сверить$/));
  ov.remove();
});

test('окно: наличные новой смены — красное предупреждение', async () => {
  const ov = await openWin('pending', { newer_cash: { uzs: 120000, usd: 50 } });
  assert.equal(flat(textOf(byAttr(ov, 'data-newer', '1'))),
    'В новой смене уже принято наличными: 120 000 сум наличными + $50 — посчитайте кассу без этих денег');
});

test('«Закрыть и сверить»: что уходит на сервер; удача — список перерисован', async () => {
  const ov = await openWin('open');
  inputOf(ov, 'counted_uzs').value = '398000';
  inputOf(ov, 'counted_usd').value = '135';
  inputOf(ov, 'card').value = '549 000';
  const carry = all(ov).filter((n) => n.tagName === 'INPUT').find((n) => !all(byAttr(ov, 'data-line', 'card')).includes(n) && n.value === '0');
  carry.value = '50 000';
  replies.fin_shift_reconcile = () => GET('confirmed');
  calls.length = 0;
  fire(btn(ov, /^Закрыть и сверить$/), 'click'); await tick();
  const sent = calls.find(([n]) => n === 'fin_shift_reconcile');
  assert.deepEqual(sent[1], { shift_id: 7, counted_uzs: 398000, counted_usd: 135, card: 549000, acquiring: 200000, transfer: 150000,
    carry_uzs: 50000, note: '', close: true,
    expected: { uzs: 403000, usd: 135, card: 550000, acquiring: 200000, transfer: 150000 } }, 'и ожидаемое, что показывало окно');
  assert.ok(calls.some(([n]) => n === '__done'), 'список перерисован');
  assert.equal(textOf(lastToast()), 'Смена сверена');
});

test('отказ сервера — текстом в окне; пустое «посчитано» на сервер не уходит', async () => {
  const ov = await openWin('pending');
  calls.length = 0;
  fire(btn(ov, /^Сверить$/), 'click'); await tick();
  assert.equal(calls.filter(([n]) => n === 'fin_shift_reconcile').length, 0);
  assert.match(flat(textOf(byAttr(ov, 'data-error', '1'))), /Впишите, сколько посчитано/);
  inputOf(ov, 'counted_uzs').value = '403000';
  inputOf(ov, 'counted_usd').value = '135';
  replies.fin_shift_reconcile = { refuse: 'Следующая смена уже сверена: остаток менять нельзя.' };
  fire(btn(ov, /^Сверить$/), 'click'); await tick();
  assert.equal(flat(textOf(byAttr(ov, 'data-error', '1'))), 'Следующая смена уже сверена: остаток менять нельзя.');
  assert.ok(!calls.some(([n]) => n === '__done'));
});

test('сверенная: поля — сохранённые; следующая сверена — остаток заперт', async () => {
  const ov = await openWin('confirmed', { carry_locked: true,
    shift: { counted_uzs: 398000, counted_usd: 136, card: 549000, acquiring: 200000, transfer: 150000, carry_uzs: 50000, recon_note: 'ok', reconciled_by_name: 'Test Finance' } });
  assert.equal(inputOf(ov, 'counted_uzs').value, '398000');
  assert.equal(inputOf(ov, 'card').value, '549000');
  const carry = all(ov).filter((n) => n.tagName === 'INPUT').find((n) => n.value === '50000');
  assert.ok(carry && carry.hasAttribute('disabled'), 'остаток заперт');
  assert.match(flat(textOf(ov)), /Следующая смена уже сверена: остаток менять нельзя\./);
  assert.ok(btn(ov, /^Сверить заново$/));
  assert.match(flat(textOf(ov)), /сверил Test Finance/);
});

// ---- ревью: порядок сверки, устаревшее окно, занятая кнопка, опоздавший ответ ---------

const later = () => { let done; const p = new Promise((r) => { done = r; }); return [p, done]; };

test('список: старшая смена кассира не сверена — кнопка заперта и говорит почему', async () => {
  replies.fin_shifts_list = () => ({ ...LIST(), shifts: [ROW(4, 'open', { blocked_by: 3 }), ROW(3, 'pending')] });
  const root = mkEl('div');
  await view.renderFinShifts(root);
  const b = all(byAttr(root, 'data-shift', '4')).find((n) => n.tagName === 'BUTTON');
  assert.equal(flat(textOf(b)), 'Сначала смена №3');
  assert.ok(b.hasAttribute('disabled'));
  assert.equal(b.attrs.title, 'Сначала сверьте смену №3 — её деньги в том же ящике.');
  assert.equal(flat(textOf(all(byAttr(root, 'data-shift', '3')).find((n) => n.tagName === 'BUTTON'))), 'Сверить');
});

test('окно: старшая смена не сверена — сказано сразу, сверить нельзя', async () => {
  const ov = await openWin('open', { shift: { blocked_by: 3 } });
  assert.equal(flat(textOf(byAttr(ov, 'data-error', '1'))), 'Сначала сверьте смену №3 — её деньги в том же ящике.');
  const go = byAttr(ov, 'data-go', '1');
  assert.ok(go.hasAttribute('disabled') || go.disabled);
  inputOf(ov, 'counted_uzs').value = '1';
  calls.length = 0;
  fire(go, 'click'); await tick();
  assert.equal(calls.filter(([n]) => n === 'fin_shift_reconcile').length, 0);
  ov.remove();
});

test('окно устарело (409) — текст в окне, окно остаётся', async () => {
  const ov = await openWin('pending');
  inputOf(ov, 'counted_uzs').value = '403000';
  inputOf(ov, 'counted_usd').value = '135';
  replies.fin_shift_reconcile = { refuse: 'Пока окно было открыто, в смене появились новые оплаты — откройте её заново.', status: 409 };
  calls.length = 0;
  fire(btn(ov, /^Сверить$/), 'click'); await tick();
  assert.equal(flat(textOf(byAttr(ov, 'data-error', '1'))), 'Пока окно было открыто, в смене появились новые оплаты — откройте её заново.');
  assert.ok(!calls.some(([n]) => n === '__done'));
  ov.remove();
});

test('кнопка занята, пока идёт сверка: второй клик второго запроса не шлёт', async () => {
  const ov = await openWin('pending');
  inputOf(ov, 'counted_uzs').value = '403000';
  inputOf(ov, 'counted_usd').value = '135';
  const [hold, release] = later();
  replies.fin_shift_reconcile = () => hold;
  calls.length = 0;
  const go = btn(ov, /^Сверить$/);
  fire(go, 'click');
  fire(go, 'click');
  await tick();
  assert.equal(calls.filter(([n]) => n === 'fin_shift_reconcile').length, 1);
  assert.ok(go.disabled, 'кнопка заперта');
  release(GET('confirmed'));
  await tick(); await tick();
  assert.ok(calls.some(([n]) => n === '__done'));
});

test('список: опоздавший ответ не рисуется поверх свежего; «С» — период, что дал сервер', async () => {
  const [slow, releaseSlow] = later();
  let n = 0;
  replies.fin_shifts_list = () => (++n === 1 ? slow : { ...LIST(), from: '2026-12-01', shifts: [ROW(9, 'pending')] });
  const root = mkEl('div');
  const first = view.renderFinShifts(root);
  await tick();
  fire(btn(root, /^Показать$/), 'click'); await tick();
  releaseSlow({ ...LIST(), shifts: [ROW(8, 'pending')] });
  await first; await tick();
  assert.ok(byAttr(root, 'data-shift', '9'), 'свежий ответ на экране');
  assert.ok(!byAttr(root, 'data-shift', '8'), 'опоздавший не нарисован');
  const dates = all(root).filter((x) => x.tagName === 'INPUT' && x.attrs.type === 'date');
  assert.equal(dates[0].value, '2026-12-01');
});

// EASYMED_REVIEW client-i18n-4 — отказ сверки с номером смены или днём внутри
// переводится по шаблону: точного ключа у «Сначала сверьте смену №5 — …» нет.
test('отказ сверки со значением внутри — на языке экрана', async () => {
  const { setLang } = await import('../i18n.js');
  try {
    setLang('en');
    const ov = await openWin('pending');
    inputOf(ov, 'counted_uzs').value = '403000';
    inputOf(ov, 'counted_usd').value = '135';
    replies.fin_shift_reconcile = { refuse: 'Сначала сверьте смену №5 — её деньги в том же ящике.' };
    fire(btn(ov, /^Reconcile$/), 'click'); await tick();
    assert.equal(flat(textOf(byAttr(ov, 'data-error', '1'))), 'Reconcile shift No. 5 first — its money is in the same till.');
    replies.fin_shift_reconcile = { refuse: 'Нет курса доллара на 23.12.2026 — задайте его на вкладке «Курс доллара».' };
    setLang('uz');
    fire(btn(ov, /^Solishtirish$/) || btn(ov, /^Reconcile$/), 'click'); await tick();
    assert.equal(flat(textOf(byAttr(ov, 'data-error', '1'))), '23.12.2026 uchun dollar kursi yoʻq — uni «Dollar kursi» varagʻida belgilang.');
  } finally { setLang('ru'); delete replies.fin_shift_reconcile; }
});
