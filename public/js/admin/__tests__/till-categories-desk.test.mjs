// FIN_SHIFT_V1 — окно «Внести / Изъять» кассира: «Статья» — из статей «Финансов»
// (till_categories), не из списка текстов. Уходит category_id и имя статьи.
// Пока список не пришёл (первое открытие, нет связи) — прежние тексты без
// «Зарплата / аванс» (зарплату выдают в «Финансах»), уходит только article:
// сервер сам найдёт статью по тексту. Заглушка DOM — как в till-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';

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
const printed = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write(h) { printed.push(h); }, close() {} } }),
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
let cats = null;
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    let data = { rows: [] };
    if (name === 'till_categories') data = cats;
    if (name === '/api/db') data = [];
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const desk = await import('../views/cashier-desk.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === t);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);

const CATS = {
    in: [{ id: 1, name: 'Спонсорская помощь', internal: false }, { id: 45, name: 'Размен из казначейства', internal: true }],
    out: [{ id: 20, name: 'Хозяйственные товары', internal: false }, { id: 43, name: 'Инкассация', internal: true }],
};
function open(kind) {
    desk.__test_moveModal(mkEl('div'), kind);
    const root = document.body.children.at(-1);
    const sel = all(root).find((n) => n.tagName === 'SELECT');
    const opts = () => sel.children.filter((n) => n.tagName === 'OPTION');
    return { root, sel, opts, amt: all(root).find((n) => n.tagName === 'INPUT') };
}
async function submit(root, label) {
    calls.length = 0;
    fire(btn(root, label), 'click'); await tick();
    return calls.find(([n]) => n === 'cash_move');
}

// cashier-3 — статья больше не выбирается сама. Первая по id статья «Внести» в базе
// клиники — «Аренда помещения (фотограф)» (прочий доход), у «Изъять» — расход: кассир,
// вписавший только сумму, проводил доход от аренды или расход, о котором не думал.
// Теперь первой стоит «— выберите статью —», и без выбора окно отказывает.
const CHOOSE = '— выберите статью —';

test('статьи из «Финансов»: имена в списке, уходят category_id и имя', async () => {
    cats = CATS;
    await desk.__test_tillCategories.load();
    const { root, sel, opts, amt } = open('out');
    assert.deepEqual(opts().map((o) => textOf(o).trim()), [CHOOSE, 'Хозяйственные товары', 'Инкассация']);
    assert.deepEqual(opts().map((o) => o.value), ['', '20', '43']);
    sel.value = '43';
    amt.value = '200000';
    const sent = await submit(root, 'Изъять');
    assert.ok(sent, 'cash_move не вызван');
    assert.equal(sent[1].category_id, 43);
    assert.equal(sent[1].article, 'Инкассация');
    assert.equal(sent[1].kind, 'out');

    const inn = open('in');
    assert.deepEqual(inn.opts().map((o) => textOf(o).trim()), [CHOOSE, 'Спонсорская помощь', 'Размен из казначейства']);
    inn.sel.value = '1';
    inn.amt.value = '50000';
    const s2 = await submit(inn.root, 'Внести');
    assert.equal(s2[1].category_id, 1);
    assert.equal(s2[1].article, 'Спонсорская помощь');
});

test('статья не выбрана заранее: только сумма — отказ «Выберите статью из списка.», на сервер ничего', async () => {
    cats = {
        in: [{ id: 3, name: 'Аренда помещения (фотограф)', internal: false }, { id: 46, name: 'Возврат подотчётных средств', internal: false }],
        out: [{ id: 9, name: 'Коммунальные услуги', internal: false }],
    };
    await desk.__test_tillCategories.load();
    for (const [kind, label] of [['in', 'Внести'], ['out', 'Изъять']]) {
        const { root, sel, opts, amt } = open(kind);
        assert.equal(sel.value, '', kind + ': статья не выбрана');
        assert.equal(textOf(opts()[0]).trim(), CHOOSE);
        amt.value = '100000';
        const sent = await submit(root, label);
        assert.equal(sent, undefined, kind + ': без статьи cash_move не уходит');
        assert.match(textOf(lastToast()), /Выберите статью из списка/);
    }
});

test('список ещё не пришёл: прежние тексты без «Зарплата / аванс», уходит только article', async () => {
    desk.__test_tillCategories.set(null);
    cats = { rows: [] };   // сервер не дал списка — остаётся запасной
    const { root, opts, amt } = open('out');
    const names = opts().map((o) => textOf(o).trim());
    assert.ok(names.includes('Инкассация'));
    assert.ok(!names.includes('Зарплата / аванс'), 'зарплату выдают в «Финансах»');
    amt.value = '10000';
    const sent = await submit(root, 'Изъять');
    assert.equal(sent[1].article, 'Хозяйственные расходы');
    assert.ok(!('category_id' in sent[1]));
});

test('открыли до списка — список подменяется, как только пришёл', async () => {
    desk.__test_tillCategories.set(null);
    cats = CATS;
    const { root, sel, opts, amt } = open('out');
    await tick();
    assert.deepEqual(opts().map((o) => textOf(o).trim()), [CHOOSE, 'Хозяйственные товары', 'Инкассация']);
    sel.value = '20';
    amt.value = '10000';
    const sent = await submit(root, 'Изъять');
    assert.equal(sent[1].category_id, 20);
});

test('для стороны нет ни одной статьи — подсказка, на сервер ничего не уходит', async () => {
    cats = { in: [], out: CATS.out };
    await desk.__test_tillCategories.load();
    const { root, opts, amt } = open('in');
    assert.match(textOf(opts()[0]), /Нет статей/);
    amt.value = '10000';
    const sent = await submit(root, 'Внести');
    assert.equal(sent, undefined);
    assert.match(textOf(lastToast()), /Выберите статью из списка/);
});
