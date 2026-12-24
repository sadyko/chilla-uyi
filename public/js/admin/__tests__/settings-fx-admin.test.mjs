// FX_DESK_V1 — пункта «Курс доллара» в Настройках больше нет ни у кого: окно
// курса живёт в «Финансы → Курс доллара» и в шапке кассы (fx-window.js).
// Заглушка DOM — как в pay-modal-usd.test.mjs.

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


globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null, easymed: { state: { user: null } } };
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [] }), headers: { getSetCookie: () => [] } });

const { renderSettingsHub } = await import('../views/settings-hub.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');

async function hubFor(user) {
    window.easymed.state.user = user;
    const root = mkEl('div');
    await renderSettingsHub(root, {});
    return textOf(root);
}

test('в Настройках «Курса доллара» нет — ни у администратора, ни у кассира', async () => {
    for (const user of [{ id: 1, role: 'admin' }, { id: 2, role: 'cashier', extra_roles: ['admin'] }, { id: 3, role: 'finance' }, { id: 4, role: 'cashier' }]) {
        const t = await hubFor(user);
        assert.ok(!/Курс доллара/.test(t), user.role + ': пункт должен уйти');
        assert.match(t, /Провайдеры онлайн-платежей/, 'прочие пункты группы на месте');
    }
});
