// EASYMED_REVIEW settings-catalog-10 — счётчик разделов на карточках «Настроек» по-узбекски.
// Был «12 bo'lim» с прямым апострофом; в узбекской латинице здесь ʻ (U+02BB): «12 boʻlim».
// Заглушка DOM — как в settings-fx-admin.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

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
    easymed: { state: { user: { id: 1, role: 'admin' } } },
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [] }), headers: { getSetCookie: () => [] } });

const { setLang } = await import('../i18n.js');
const { renderSettingsHub } = await import('../views/settings-hub.js?v=fin2');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };

async function counters(lang) {
    setLang(lang);
    try {
        const root = mkEl('div');
        await renderSettingsHub(root, {});
        const subs = all(root).filter((n) => String(n.className || n.attrs.class || '').split(/\s+/).includes('set-card-sub'));
        return subs.map((n) => all(n).map((x) => x._text || '').join('').trim());
    } finally { setLang('ru'); }
}

test('uz: счётчик разделов — «N boʻlim» с ʻ (U+02BB), без прямого апострофа', async () => {
    const got = await counters('uz');
    assert.ok(got.length > 0, 'на карточках есть счётчик разделов');
    for (const s of got) {
        assert.match(s, /^\d+ bo\u02BBlim$/, 'счётчик: ' + JSON.stringify(s));
        assert.ok(!s.includes("'"), 'прямого апострофа нет: ' + JSON.stringify(s));
    }
});

test('ru и en счётчики не изменились', async () => {
    const ru = await counters('ru'), en = await counters('en');
    assert.ok(ru.length > 0 && en.length > 0, 'счётчики есть');
    for (const s of ru) assert.match(s, /^\d+ раздел(а|ов)?$/, 'ru: ' + s);
    for (const s of en) assert.match(s, /^\d+ sections?$/, 'en: ' + s);
});
