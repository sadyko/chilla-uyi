// FX_DESK_V1 — окно «Курс доллара»: из кассы и из «Финансы». Кассир смотрит курс
// и месяц по дням; администратор и финансист ещё и правят. Проверяется, ЧТО
// УХОДИТ НА СЕРВЕР и что видит сотрудник. Заглушка DOM — как в till-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';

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
    click() { for (const fn of this._l.click || []) fn({ currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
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

const calls = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null,
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const SETTINGS = { auto_fetch: 1, last_try_at: null, last_error: '' };
const DEC = () => ({
    month: '2026-12', today: '2026-12-23', prev_month: '2026-11', next_month: null, settings: { ...SETTINGS },
    days: [
        { day: '2026-12-23', buy: 12000, sell: 12110, source: 'ofb', carried_from: null, saved_by_name: null },
        { day: '2026-12-22', buy: 11990, sell: null, source: 'manual', carried_from: null, saved_by_name: 'Финансист' },
        { day: '2026-12-21', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19', saved_by_name: null },
        { day: '2026-12-20', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19', saved_by_name: null },
        { day: '2026-12-19', buy: 11980, sell: 12090, source: 'ofb', carried_from: null, saved_by_name: null },
    ],
});
const NOV = () => ({
    month: '2026-11', today: '2026-12-23', prev_month: null, next_month: '2026-12', settings: { ...SETTINGS },
    days: [
        { day: '2026-11-30', buy: 11900, sell: 12010, source: 'ofb', carried_from: null, saved_by_name: null },
        { day: '2026-11-29', buy: null, sell: null, source: null, carried_from: null, saved_by_name: null },
    ],
});
const OCT = () => ({
    month: '2026-10', today: '2026-12-23', prev_month: null, next_month: '2026-11', settings: { ...SETTINGS },
    days: [{ day: '2026-10-31', buy: 11800, sell: 11910, source: 'ofb', carried_from: null, saved_by_name: null }],
});
let decReply = DEC;
let novReply = NOV;
// Медленный ответ: hold('fx_fetch_now') придерживает ближайший такой вызов
// (hold(имя, месяц) — только с этим month, hold(имя, null) — только без month),
// release() его отпускает.
const holds = [];
const gates = [];
const hold = (name, month) => holds.push({ name, month });
const release = () => { const g = gates.shift(); if (g) g(); };
// В finally каждого такого теста: упавший тест не оставляет придержанный ответ следующему.
const unhold = () => { holds.length = 0; while (gates.length) release(); };
// Отказ сервера по имени RPC: setError('fx_rate_set', 'текст') — тот же вид ответа,
// что у server/routes/rpc.js (400, { error: { code, message } }); setError(имя) снимает.
const errors = {};
const setError = (name, message) => { if (message) errors[name] = message; else delete errors[name]; };
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const held = holds.findIndex((x) => x.name === name && (x.month === undefined || x.month === body.month || (x.month === null && body.month === undefined)));
    if (held > -1) { holds.splice(held, 1); await new Promise((r) => gates.push(r)); }
    if (errors[name]) {
        return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: errors[name] } }), headers: { getSetCookie: () => [] } };
    }
    let data = {};
    if (name === 'fx_rates_month') data = body.month === '2026-11' ? novReply() : body.month === '2026-10' ? OCT() : decReply();
    if (name === 'fx_fetch_now') data = { ok: true, day: '2026-12-23', buy: 12000, sell: 12110, saved: true };
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { renderFxPanel, openFxWindow } = await import('../views/fx-window.js?v=fin2');
const { setPreviewRole } = await import('../permissions.js');   // тот же модуль, что у fx-window.js

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const btn = (root, re) => all(root).find((n) => n.tagName === 'BUTTON' && re.test(flat(textOf(n))));
const navBtn = (root, dir) => all(root).find((n) => n.tagName === 'BUTTON' && n.attrs['data-nav'] === dir);
const row = (root, day) => all(root).find((n) => n.tagName === 'TR' && n.attrs['data-day'] === day);
const monthOf = (root) => flat(textOf(all(root).find((n) => n.attrs && n.attrs['data-month'])));
const inputs = (root, type) => all(root).filter((n) => n.tagName === 'INPUT' && n.attrs.type === type);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const asUser = (role, extra = []) => { window.easymed = { state: { user: { id: 1, role, extra_roles: extra } } }; };
const GREY = 'var(--ink-400, #9aa3ab)';

async function panelAs(role, extra) {
    asUser(role, extra);
    calls.length = 0;
    const root = mkEl('div');
    await renderFxPanel(root);
    return root;
}

test('кассир: курс на сегодня и месяц по дням, править нечем', async () => {
    const root = await panelAs('cashier');
    assert.deepEqual(calls[0], ['fx_rates_month', {}], 'без месяца — текущий');
    const t = flat(textOf(root));
    assert.match(t, /Сегодня: 12 000 сум за \$1 · OFB/);
    assert.equal(inputs(root, 'checkbox').length, 0);
    assert.equal(inputs(root, 'date').length, 0);
    assert.equal(btn(root, /Сохранить курс/), undefined);
    assert.equal(btn(root, /Обновить сейчас/), undefined);
    assert.equal(monthOf(root), 'Декабрь 2026');
    const heads = all(root).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n)));
    assert.deepEqual(heads, ['Дата', 'Покупка', 'Продажа', 'Источник']);
    const days = all(root).filter((n) => n.tagName === 'TR' && n.attrs['data-day']).map((n) => n.attrs['data-day']);
    assert.deepEqual(days, ['2026-12-23', '2026-12-22', '2026-12-21', '2026-12-20', '2026-12-19'], 'свежие сверху');
});

test('перенесённый день серый и с подписью «перенесён с DD.MM»; свой — обычный', async () => {
    const root = await panelAs('cashier');
    const carried = row(root, '2026-12-21');
    assert.equal(carried.attrs['data-carried'], '1');
    assert.equal(carried.style.color, GREY);
    assert.match(flat(textOf(carried)), /21\.12\.2026 11 980 12 090 перенесён с 19\.12/);
    const own = row(root, '2026-12-22');
    assert.equal(own.attrs['data-carried'], undefined);
    assert.equal(own.style.color, undefined);
    assert.match(flat(textOf(own)), /22\.12\.2026 11 990 — вручную/);
    // амендмент 1 — кто вписал ручной курс, видно, как в старом окне; у OFB имени нет
    assert.match(flat(textOf(own)), /— вручную · Финансист$/);
    assert.match(flat(textOf(row(root, '2026-12-23'))), /12 110 OFB$/);
});

test('‹ › листают по месяцу: › стоит на текущем, ‹ — на месяце первого курса', async () => {
    const root = await panelAs('cashier');
    assert.ok(navBtn(root, 'next').hasAttribute('disabled'), 'дальше текущего месяца не листает');
    assert.ok(!navBtn(root, 'prev').hasAttribute('disabled'));
    calls.length = 0;
    fire(navBtn(root, 'prev'), 'click'); await tick();
    assert.deepEqual(calls[0], ['fx_rates_month', { month: '2026-11' }]);
    assert.equal(monthOf(root), 'Ноябрь 2026');
    assert.ok(navBtn(root, 'prev').hasAttribute('disabled'), 'раньше первого курса не листает');
    assert.ok(!navBtn(root, 'next').hasAttribute('disabled'));
    const empty = row(root, '2026-11-29');
    assert.equal(empty.style.color, GREY);
    assert.match(flat(textOf(empty)), /— — нет курса/);
    assert.match(flat(textOf(root)), /Сегодня: 12 000 сум за \$1/, 'строка «Сегодня» на прошлом месяце остаётся');
});

test('финансист вписывает курс: fx_rate_set, затем месяц перечитан', async () => {
    const root = await panelAs('finance');
    const [day] = inputs(root, 'date');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    day.value = '2026-12-22'; buy.value = '11 990';
    calls.length = 0;
    fire(btn(root, /^Сохранить курс$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, b]), [
        ['fx_rate_set', { day: '2026-12-22', buy: '11 990' }],
        ['fx_rates_month', {}],
    ]);
});

test('курс в прошлый месяц: после сохранения открыт тот месяц', async () => {
    const root = await panelAs('finance');
    const [day] = inputs(root, 'date');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    day.value = '2026-11-15'; buy.value = '11 950';
    calls.length = 0;
    fire(btn(root, /^Сохранить курс$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fx_rate_set', 'fx_rates_month', 'fx_rates_month']);
    assert.deepEqual(calls[2][1], { month: '2026-11' });
    assert.equal(monthOf(root), 'Ноябрь 2026');
});

test('доп. роль «Финансист» у кассира открывает правку', async () => {
    const root = await panelAs('cashier', ['finance']);
    assert.ok(btn(root, /^Сохранить курс$/));
    assert.equal(inputs(root, 'checkbox').length, 1);
});

test('администратор «смотрит как кассир»: окно только для чтения, как у кассира', async () => {
    try {
        setPreviewRole('cashier');
        const root = await panelAs('admin');
        assert.equal(btn(root, /Сохранить курс/), undefined);
        assert.equal(btn(root, /Обновить сейчас/), undefined);
        assert.equal(inputs(root, 'checkbox').length, 0);
        assert.match(flat(textOf(root)), /Сегодня: 12 000 сум за \$1 · OFB/, 'смотреть — можно');
    } finally { setPreviewRole(null); }
    assert.ok(btn(await panelAs('admin'), /^Сохранить курс$/), 'предпросмотр кончился — правка вернулась');
});

test('автообновление и «Обновить сейчас» — у администратора', async () => {
    const root = await panelAs('admin');
    const [box] = inputs(root, 'checkbox');
    calls.length = 0;
    box.checked = false; fire(box, 'change'); await tick();
    assert.deepEqual(calls[0], ['fx_settings_save', { auto_fetch: false }]);
    calls.length = 0;
    fire(btn(root, /Обновить сейчас/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fx_fetch_now', 'fx_rates_month']);
});

test('курса нет: кассиру — «Курса ещё нет.», финансисту — подсказка и ошибка банка', async () => {
    decReply = () => ({ ...DEC(), prev_month: null, settings: { ...SETTINGS, last_error: 'сайт не ответил' },
        days: [{ day: '2026-12-23', buy: null, sell: null, source: null, carried_from: null, saved_by_name: null }] });
    try {
        const c = flat(textOf(await panelAs('cashier')));
        assert.match(c, /Курса ещё нет\./);
        assert.doesNotMatch(c, /впишите вручную/);
        assert.doesNotMatch(c, /сайт не ответил/, 'ошибку банка кассиру не показываем');
        const f = flat(textOf(await panelAs('finance')));
        assert.match(f, /Курса ещё нет — впишите вручную или обновите\./);
        assert.match(f, /Последняя попытка: сайт не ответил/);
    } finally { decReply = DEC; }
});

test('курс перенесён на сегодня: «курс от DD.MM.ГГГГ»', async () => {
    decReply = () => ({ ...DEC(), days: [{ day: '2026-12-23', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19', saved_by_name: null }] });
    try {
        assert.match(flat(textOf(await panelAs('cashier'))), /Сегодня: 11 980 сум за \$1 · OFB · курс от 19\.12\.2026/);
    } finally { decReply = DEC; }
});

test('openFxWindow: окно поверх экрана с заголовком и «Закрыть»', async () => {
    asUser('cashier');
    const before = document.body.children.length;
    await openFxWindow();
    const modal = document.body.children.at(-1);
    assert.equal(document.body.children.length, before + 1);
    const t = flat(textOf(modal));
    assert.match(t, /^Курс доллара/);
    assert.ok(btn(modal, /^Закрыть$/));
    assert.equal(monthOf(modal), 'Декабрь 2026');
});


// ---- FIN_ROLE_V1 — раздел «Финансы»: та же панель вкладкой ----------------------
const { renderFinance } = await import('../views/finance.js?v=fin2');

// FIN_LEDGER_V1 — раздел открывается на «Операциях»; «Курс доллара» — своей вкладкой.
test('«Финансы»: заголовок и вкладка «Курс доллара» с той же панелью', async () => {
    asUser('finance');
    calls.length = 0;
    const root = mkEl('div');
    await renderFinance(root);
    assert.equal(flat(textOf(all(root).find((n) => n.tagName === 'H1'))), 'Финансы');
    const tabBtn = (id) => all(root).find((n) => n.tagName === 'BUTTON' && n.attrs['data-tab'] === id);
    assert.ok(String(tabBtn('ops').className).includes('active'), 'открыт на «Операциях»');
    calls.length = 0;
    fire(tabBtn('fx'), 'click'); await tick();
    const tab = tabBtn('fx');
    assert.equal(flat(textOf(tab)), 'Курс доллара');
    assert.ok(String(tab.className).includes('active'));
    assert.deepEqual(calls[0], ['fx_rates_month', {}]);
    assert.ok(btn(root, /^Сохранить курс$/), 'финансист правит и отсюда');
});


// ---- FX_DESK_V1 — кнопка в шапке кассы ------------------------------------------
const desk = await import('../views/cashier-desk.js');

test('касса: кнопка «Курс доллара» в шапке смены — сразу после «X-отчёт», открывает окно', async () => {
    asUser('cashier');
    const summary = { shift: { id: 7, opened_at: new Date().toISOString() }, totals: { count: 0 }, cashier_name: 'Кассир' };
    const banner = desk.__test_shiftBanner(mkEl('div'), summary);
    const labels = all(banner).filter((n) => n.tagName === 'BUTTON').map((n) => flat(textOf(n)));
    const x = labels.indexOf('X-отчёт');
    assert.ok(x >= 0, 'X-отчёт на месте: ' + labels.join(' | '));
    assert.equal(labels[x + 1], 'Курс доллара');
    calls.length = 0;
    const before = document.body.children.length;
    fire(all(banner).filter((n) => n.tagName === 'BUTTON')[x + 1], 'click'); await tick();
    assert.deepEqual(calls[0], ['fx_rates_month', {}]);
    assert.equal(document.body.children.length, before + 1, 'окно открыто');
});

// ---- FX_DESK_V1 — отказы сервера (из старого fx-settings.test.mjs и шире) -------
// toast() кладёт #toast в body (getElementById заглушки ничего не находит).
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);

test('отказ сервера: курс не считается сохранённым — панель не перечитана, кнопка снова доступна, ошибка видна', async () => {
    const root = await panelAs('finance');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    buy.value = '5';
    setError('fx_rate_set', 'Курс — число от 1 000 до 100 000');
    try {
        calls.length = 0;
        const save = btn(root, /^Сохранить курс$/);
        fire(save, 'click'); await tick();
        assert.deepEqual(calls.map(([n]) => n), ['fx_rate_set'], 'экран не перечитан как после успеха');
        assert.equal(save.disabled, false, 'кнопку можно нажать снова');
        assert.equal(btn(root, /^Сохранить курс$/), save, 'панель не перерисована');
        assert.equal(buy.value, '5', 'введённое не стёрто');
        assert.equal(lastToast()._text, 'Курс — число от 1 000 до 100 000');
        assert.equal(lastToast().dataset.kind, 'fail');
    } finally { setError('fx_rate_set'); }
});

test('отказ сервера на автообновлении: галочка возвращается, ошибка видна', async () => {
    const root = await panelAs('admin');
    const [box] = inputs(root, 'checkbox');
    assert.equal(box.checked, true);
    setError('fx_settings_save', 'Раздел «Финансы» вам не выдан.');
    try {
        box.checked = false; fire(box, 'change'); await tick();
        assert.equal(box.checked, true, 'галочка вернулась в прежнее положение');
        assert.equal(lastToast()._text, 'Раздел «Финансы» вам не выдан.');
        assert.equal(lastToast().dataset.kind, 'fail');
    } finally { setError('fx_settings_save'); }
});

test('курс не загрузился: текст ошибки, без таблицы и без падения', async () => {
    setError('fx_rates_month', 'Раздел «Финансы» вам не выдан.');
    try {
        const root = await panelAs('cashier');
        assert.match(flat(textOf(root)), /Раздел «Финансы» вам не выдан\./);
        assert.equal(all(root).filter((n) => n.tagName === 'TABLE').length, 0, 'таблицы нет');
        assert.equal(navBtn(root, 'prev'), undefined);
        assert.doesNotMatch(flat(textOf(root)), /Сегодня:/);
    } finally { setError('fx_rates_month'); }
});

// ---- FX_DESK_V1 — опоздавшие ответы и действия внахлёст -------------------------
const named = (n) => calls.filter(([c]) => c === n).length;

test('‹ во время медленного «Обновить сейчас»: второй раз не нажать, в конце — тот месяц, куда перелистнули', async () => {
  try {
    const root = await panelAs('admin');
    hold('fx_fetch_now');
    calls.length = 0;
    const first = btn(root, /Обновить сейчас/);
    fire(first, 'click'); await tick();
    assert.equal(first.disabled, true, 'нажатая кнопка заперта');
    assert.equal(named('fx_fetch_now'), 1);
    fire(navBtn(root, 'prev'), 'click'); await tick();
    assert.equal(monthOf(root), 'Ноябрь 2026');
    const again = btn(root, /Обновить сейчас/);
    assert.notEqual(again, first, 'панель перерисована');
    assert.equal(again.disabled, true, 'и на новом экране кнопка заперта, пока идёт обновление');
    assert.equal(btn(root, /^Сохранить курс$/).disabled, true, '«Сохранить курс» тоже');
    fire(again, 'click'); await tick();
    assert.equal(named('fx_fetch_now'), 1, 'перерисовка не открыла второй запрос');
    calls.length = 0;
    release(); await tick(); await tick();
    assert.equal(monthOf(root), 'Ноябрь 2026', 'ответ банка не вернул экран в декабрь');
    assert.deepEqual(calls, [['fx_rates_month', {}], ['fx_rates_month', { month: '2026-11' }]],
        'перечитан сегодняшний курс и тот месяц, что на экране');
    assert.match(flat(textOf(root)), /Сегодня: 12 000 сум за \$1/);
    assert.equal(btn(root, /Обновить сейчас/).disabled, false, 'после ответа — снова доступна');
  } finally { unhold(); }
});

test('две загрузки внахлёст: ранняя, пришедшая последней, не затирает позднюю', async () => {
    novReply = () => ({ ...NOV(), prev_month: '2026-10' });
    try {
        const root = await panelAs('cashier');
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Ноябрь 2026');
        hold('fx_rates_month', '2026-10');
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Ноябрь 2026', 'октябрь ещё в пути');
        fire(navBtn(root, 'next'), 'click'); await tick();
        assert.equal(monthOf(root), 'Декабрь 2026', 'декабрь пришёл сразу');
        release(); await tick();
        assert.equal(monthOf(root), 'Декабрь 2026', 'опоздавший октябрь экран не перерисовал');
    } finally { novReply = NOV; unhold(); }
});

test('курс в прошлый месяц, а за время сохранения перелистнули: остаётся месяц, где человек сейчас', async () => {
    novReply = () => ({ ...NOV(), prev_month: '2026-10' });
    try {
        const root = await panelAs('finance');
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Ноябрь 2026');
        const [day] = inputs(root, 'date');
        const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
        day.value = '2026-11-15'; buy.value = '11 950';
        hold('fx_rate_set');
        fire(btn(root, /^Сохранить курс$/), 'click'); await tick();
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Октябрь 2026');
        calls.length = 0;
        release(); await tick(); await tick();
        assert.equal(monthOf(root), 'Октябрь 2026', 'сохранение не утащило экран в ноябрь');
        assert.deepEqual(calls.map(([, b]) => b), [{}, { month: '2026-10' }]);
    } finally { novReply = NOV; unhold(); }
});

test('«Сегодня» не остаётся старым: перелистнули, пока «Обновить сейчас» перечитывал сегодняшний курс', async () => {
    novReply = () => ({ ...NOV(), prev_month: '2026-10' });
    try {
        const root = await panelAs('admin');
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Ноябрь 2026');
        assert.match(flat(textOf(root)), /Сегодня: 12 000 сум за \$1/, 'старый курс на сегодня');
        hold('fx_rates_month', null);   // ответ «текущий месяц» после обновления — задержан
        calls.length = 0;
        fire(btn(root, /Обновить сейчас/), 'click'); await tick();
        assert.deepEqual(calls.map(([n, b]) => [n, b]), [['fx_fetch_now', {}], ['fx_rates_month', {}]], 'сегодняшний курс перечитывается');
        fire(navBtn(root, 'prev'), 'click'); await tick();
        assert.equal(monthOf(root), 'Октябрь 2026', 'октябрь нарисован, пока ответ в пути');
        decReply = () => ({ ...DEC(), days: [{ day: '2026-12-23', buy: 12345, sell: 12450, source: 'ofb', carried_from: null, saved_by_name: null }, ...DEC().days.slice(1)] });
        release(); await tick(); await tick();
        assert.equal(monthOf(root), 'Октябрь 2026', 'на экране месяц, куда перелистнули');
        const t = flat(textOf(root));
        assert.match(t, /Сегодня: 12 345 сум за \$1 · OFB/, 'строка «Сегодня» — новый курс');
        assert.doesNotMatch(t, /12 000 сум за/, 'старого курса нигде нет');
        assert.equal((t.match(/Сегодня:/g) || []).length, 1, 'строка одна, заменена на месте');
    } finally { novReply = NOV; decReply = DEC; unhold(); }
});

// EASYMED_REVIEW client-i18n-4 — три тоста окна показывали e.message как есть: даже отказ,
// у которого есть ключ («Курс — число от 1 000 …»), оставался русским. «Курс на будущий
// день вписать нельзя.» ключа не имел вовсе.
test('отказы сервера в окне курса — на языке экрана', async () => {
    window.dispatchEvent ??= () => {};
    const { setLang } = await import('../i18n.js');
    try {
        setLang('en');
        const root = await panelAs('finance');
        const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
        buy.value = '500';
        setError('fx_rate_set', 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.');
        fire(btn(root, /^Save the rate$/), 'click'); await tick();
        assert.equal(lastToast()._text, 'The rate is a number from 1 000 to 100 000, with up to two decimals.');
        setError('fx_rate_set', 'Курс на будущий день вписать нельзя.');
        fire(btn(root, /^Save the rate$/), 'click'); await tick();
        assert.equal(lastToast()._text, 'You cannot enter a rate for a future day.');
        setLang('uz');
        const admin = await panelAs('admin');
        const [box] = inputs(admin, 'checkbox');
        setError('fx_settings_save', 'Раздел «Финансы» вам не выдан.');
        box.checked = false; fire(box, 'change'); await tick();
        assert.equal(lastToast()._text, '«Moliya» boʻlimi sizga berilmagan.');
        setError('fx_fetch_now', 'Раздел «Финансы» вам не выдан.');
        fire(btn(admin, /^Hozir yangilash$/), 'click'); await tick(); await tick();
        assert.equal(lastToast()._text, '«Moliya» boʻlimi sizga berilmagan.');
    } finally {
        setLang('ru');
        setError('fx_rate_set'); setError('fx_settings_save'); setError('fx_fetch_now');
    }
});
