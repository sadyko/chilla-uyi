// FX_RATE_V1 — «Настройки → Курс доллара»: сегодняшний курс, ручной ввод,
// автоматическое чтение сайта банка. Проверяется, ЧТО УХОДИТ НА СЕРВЕР и что
// видит администратор. Заглушка DOM — как в pay-modal-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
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
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null };
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

let listReply;
let setError = null;
let fetchReply = { ok: true, day: '2026-12-23', buy: 12000, sell: 12110, saved: true };
const fresh = () => ({
    today: '2026-12-23',
    current: { day: '2026-12-23', buy: 12000, source: 'ofb' },
    settings: { auto_fetch: 1, last_try_at: null, last_error: '' },
    rows: [{ day: '2026-12-23', buy: 12000, sell: 12110, source: 'ofb' }],
});
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    if (name === 'fx_rate_set' && setError) return { ok: false, status: 400, json: async () => ({ error: setError }), headers: { getSetCookie: () => [] } };
    let data = {};
    if (name === 'fx_rates_list') data = listReply;
    if (name === 'fx_fetch_now') data = fetchReply;
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { openFxSettings } = await import('../views/fx-settings.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === t);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ');

test('окно курса: сегодняшний курс, ручной ввод уходит fx_rate_set', async () => {
    listReply = fresh();
    await openFxSettings();
    const root = document.body.children.at(-1);
    assert.ok(calls.some(([n]) => n === 'fx_rates_list'));
    assert.match(flat(textOf(root)), /12 000 сум за \$1/);
    const day = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'date');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    day.value = '2026-12-22'; buy.value = '11 990';
    calls.length = 0;
    fire(btn(root, 'Сохранить курс'), 'click'); await tick();
    const sent = calls.find(([n]) => n === 'fx_rate_set');
    assert.deepEqual(sent[1], { day: '2026-12-22', buy: '11 990' });
    assert.ok(calls.some(([n]) => n === 'fx_rates_list'), 'список перечитан после сохранения');
});

test('отказ сервера: курс не считается сохранённым', async () => {
    listReply = fresh();
    setError = 'Курс — число от 1 000 до 100 000';
    await openFxSettings();
    const root = document.body.children.at(-1);
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    buy.value = '5';
    calls.length = 0;
    fire(btn(root, 'Сохранить курс'), 'click'); await tick();
    setError = null;
    assert.ok(calls.some(([n]) => n === 'fx_rate_set'));
    assert.ok(!calls.some(([n]) => n === 'fx_rates_list'), 'экран не перерисован как после успеха');
});

test('выключатель автообновления уходит fx_settings_save', async () => {
    listReply = fresh();
    await openFxSettings();
    const root = document.body.children.at(-1);
    const box = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox');
    assert.ok(box, 'есть выключатель');
    calls.length = 0;
    box.checked = false; fire(box, 'change'); await tick();
    const sent = calls.find(([n]) => n === 'fx_settings_save');
    assert.deepEqual(sent[1], { auto_fetch: false });
});

test('«Обновить сейчас» зовёт fx_fetch_now; без курса и с ошибкой банка — понятные тексты', async () => {
    listReply = { ...fresh(), current: null, settings: { auto_fetch: 0, last_try_at: null, last_error: 'сайт не ответил' }, rows: [] };
    await openFxSettings();
    const root = document.body.children.at(-1);
    const t = flat(textOf(root));
    assert.match(t, /Курса ещё нет/);
    assert.match(t, /сайт не ответил/);
    calls.length = 0;
    fire(all(root).find((n) => n.tagName === 'BUTTON' && /Обновить сейчас/.test(textOf(n))), 'click'); await tick();
    assert.ok(calls.some(([n]) => n === 'fx_fetch_now'));
});

test('пункт в Настройках', () => {
    const src = fs.readFileSync(new URL('../views/settings-hub.js', import.meta.url), 'utf8');
    assert.match(src, /Курс доллара[\s\S]{0,300}fx-settings\.js/);
});
