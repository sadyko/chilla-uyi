// DISCOUNT_TYPING_V1 — в поле «Скидка %» должно быть можно ПЕЧАТАТЬ.
//
// Поле на каждый введённый символ перерисовывало всю левую колонку консоли
// койки: колонка очищалась и собиралась заново, а вместе с ней из документа
// вынималось и само поле. Браузер снимает фокус с элемента, который убрали со
// страницы, — поэтому после первой же цифры курсор пропадал, и вторая уходила
// в никуда. «15» набрать было нельзя: получалось «1», и снова щёлкай в поле.
//
// Здесь DOM поддельный, но с ЭТИМ правилом браузера: убрали узел с фокусом из
// документа — фокус ушёл на body. Без него проверка ничего бы не ловила.

import { test } from 'node:test';
import assert from 'node:assert';

const contains = (root, node) => { for (let n = node; n; n = n.parentNode) if (n === root) return true; return false; };

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
        this.parentNode = null;
    }
    appendChild(c) {
        // Как в браузере: узел живёт в одном месте, вставка в новое вынимает из старого.
        if (c.parentNode) c.parentNode.removeChild(c);
        this.children.push(c); c.parentNode = this; return c;
    }
    removeChild(c) {
        const i = this.children.indexOf(c);
        if (i > -1) {
            // Правило браузера: элемент с фокусом убрали со страницы — фокус потерян.
            const active = document.activeElement;
            if (active && active !== document.body && c.isConnected && contains(c, active)) document.activeElement = document.body;
            this.children.splice(i, 1); c.parentNode = null;
        }
        return c;
    }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    click() { for (const fn of this._l.click || []) fn({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    focus() { if (this.isConnected) document.activeElement = this; }
    querySelector() { return null; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return contains(document.body, this); }
    // value у поля: пока не трогали — берётся из атрибута, как в браузере.
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
    set value(v) { this._value = String(v); }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
document.activeElement = document.body;
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// «Сервер»: пациент лежит 12 суток, 3 оплачены, 9 к оплате по 200 000.
// Скидку помнит сам и считает с ней сумму — как настоящий accommodation_state.
const server = { pct: 0, calls: [] };
const RATE = 200000, DUE = 9;
globalThis.fetch = async (url, opts = {}) => {
    const ok = (data) => ({ ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
    const name = String(url).split('/api/rpc/')[1];
    if (name === undefined) return ok([]);   // /api/db — списки услуг, переводов, коек: пусто
    let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
    server.calls.push(name);
    if (name === 'set_admission_discount') { server.pct = body.percent; return ok({ admission_id: body.admission_id, percent: body.percent }); }
    if (name === 'accommodation_state') {
        const gross = DUE * RATE;
        return ok({
            stay_units: 12, prepaid_units: 0,
            paid: { units: 3, total: 600000 }, awaiting: { units: 0, total: 0 },
            current: { units: DUE, rate: RATE, gross, net: Math.round(gross * (1 - server.pct / 100)), mode: 'daily', discount_pct: server.pct },
            billed: null, stale: false,
        });
    }
    return ok(null);
};

const wb = await import('../views/ward-beds.js');

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ');
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const WARD = { id: 1, name: '201', billing_mode: 'daily', price_per_day: RATE };
const BED = { id: 1, code: '1', ward_id: 1 };
const newAdm = () => ({
    id: 7, admission_no: 'A-7', pathway: 'therapy', payer_id: null,
    admitted_at: new Date(Date.now() - 12 * 86400000 - 3600000).toISOString(),
    accommodation_discount_percent: 0,
    patients: { full_name: 'Тест Пациент', mrn: 'MRN-1' },
});

// Открыть консоль койки и найти в ней поле скидки (единственное с max=100).
async function openConsole() {
    server.pct = 0; server.calls = [];
    for (const c of [...document.body.children]) document.body.removeChild(c);
    document.activeElement = document.body;
    wb.__test_bedDetailModal(BED, WARD, newAdm(), mkEl('div'));
    await tick();
    const overlay = document.body.children.find((c) => c.className === 'modal');
    assert.ok(overlay, 'консоль койки должна открыться');
    const input = walk(overlay).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number' && e.attrs.max === '100');
    assert.ok(input, 'в карточке проживания должно быть поле скидки');
    return { overlay, input };
}

// Набор с клавиатуры: символ попадает в поле, только пока в нём фокус.
function typeInto(input, text) {
    for (const ch of text) {
        if (document.activeElement !== input) continue;   // фокуса нет — клавиша ушла мимо
        input.value = String(input.value) + ch;
        for (const fn of input._l.input || []) fn({ target: input, currentTarget: input });
    }
}

test('в поле скидки можно набрать число из двух цифр', async () => {
    const { input } = await openConsole();
    input.focus();
    assert.strictEqual(document.activeElement, input, 'щелчок ставит курсор в поле');

    input.value = '';        // выделили «0» и печатаем поверх
    typeInto(input, '15');

    assert.strictEqual(input.value, '15', 'обе цифры должны попасть в поле — фокус нельзя терять на первой');
    assert.strictEqual(document.activeElement, input, 'после набора курсор остаётся в поле');
    assert.ok(input.isConnected, 'поле не должно вылетать из документа, пока в него печатают');
});

test('набор скидки не дёргает сервер на каждый символ', async () => {
    const { input } = await openConsole();
    input.focus();
    server.calls = [];
    input.value = '';
    typeInto(input, '15');
    await tick();
    assert.deepStrictEqual(server.calls, [], 'пока скидку не сохранили, серверу спрашивать нечего');
});

test('«Сохранить» применяет скидку к суммам на карточке', async () => {
    const { overlay, input } = await openConsole();
    assert.ok(textOf(overlay).includes('1 800 000 сум'), 'до скидки: 9 × 200 000 = 1 800 000');

    input.value = '10';
    const save = input.parentNode.children.find((e) => e.tagName === 'BUTTON');
    assert.ok(save, 'рядом с полем должна быть кнопка сохранения');
    save.click();
    await tick();

    assert.strictEqual(server.pct, 10, 'скидка ушла на сервер');
    const text = textOf(overlay);
    assert.ok(text.includes('1 620 000 сум'), 'после сохранения сумма к оплате — со скидкой 10%');
    assert.ok(!text.includes('1 800 000 сум'), 'старой суммы без скидки на карточке остаться не должно');
});
