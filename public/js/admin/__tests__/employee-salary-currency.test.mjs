// PAYROLL_V1 — карточка сотрудника, «Занятость и зарплата»: «Валюта оклада» рядом
// с «Оклад» (надпись больше не говорит «(сум)»), и валюта уходит на сервер.
// Заглушка DOM — как в fx-window.test.mjs; /api/users и /api/db — заглушки.
import { test } from 'node:test';
import assert from 'node:assert';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChild(n, o) { const i = this.children.indexOf(o); if (i > -1) { this.children[i] = n; n.parentNode = this; o.parentNode = null; } return o; }
    insertBefore(n, ref) { const i = this.children.indexOf(ref); if (i < 0) return this.appendChild(n); this.children.splice(i, 0, n); n.parentNode = this; return n; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    click() { for (const fn of this._l.click || []) fn({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    focus() {}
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
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null,
    addEventListener() {}, removeEventListener() {}, confirm: () => true,
    dispatchEvent() {} };   // setLang() сообщает окну о смене языка
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const EMP = {
    id: 5, username: 'nurse.test', full_name: 'Тестов Тест', role: 'nurse', is_active: true, extra_roles: [],
    first_name: 'Тест', last_name: 'Тестов', middle_name: '', phone: '+998900000001', email: '', specialty: '',
    is_doctor: false, staff_type: 'mid_low', salary_type: 'fixed', salary_fixed: 600, salary_currency: 'USD', salary_percent: 0,
    kpi_links: [], service_rates: [], referral_rates: [], working_hours: '',
};
const sent = [];
let refuseWith = null;   // текст отказа сервера на PATCH /api/users (400), как у users.js bad()
globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    if (u.startsWith('/api/users')) {
        if ((opts.method || 'GET') === 'GET') return { ok: true, status: 200, json: async () => ({ users: [EMP] }) };
        sent.push([opts.method, u, body]);
        if (refuseWith) return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: refuseWith } }) };
        return { ok: true, status: 200, json: async () => ({ user: { ...EMP, ...body } }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }), headers: { getSetCookie: () => [] } };
};

const { renderEmployees } = await import('../views/employees.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2)); };
const fieldBy = (root, label) => all(root).find((n) => n.className === 'field' && n.children[0] && flat(textOf(n.children[0])) === label);

async function openSalary() {
    const root = mkEl('div');
    await renderEmployees(root);
    await settle();
    all(root).find((n) => n.tagName === 'TR' && n.className === 'row-click').click();
    const modal = document.body.children.filter((n) => n.className === 'modal').at(-1);
    all(modal).find((n) => n.tagName === 'DIV' && n._l.click && flat(textOf(n)) === 'Занятость и зарплата').click();
    return modal;
}

test('«Оклад» без «(сум)», рядом — «Валюта оклада» с валютой сотрудника', async () => {
    const modal = await openSalary();
    assert.equal(fieldBy(modal, 'Оклад (сум)'), undefined);
    const fixed = fieldBy(modal, 'Оклад');
    const cur = fieldBy(modal, 'Валюта оклада');
    assert.ok(fixed && cur, flat(textOf(modal)));
    const grid = fixed.parentNode;
    assert.equal(grid.children.indexOf(cur), grid.children.indexOf(fixed) + 1, 'валюта — сразу за окладом');
    const select = cur.children.find((n) => n.tagName === 'SELECT');
    const opts = select.children.map((o) => [o.attrs.value, flat(textOf(o)), o.hasAttribute('selected')]);
    assert.deepEqual(opts, [['UZS', 'сум', false], ['USD', '$', true]]);
});

test('выбранная валюта уходит в PATCH /api/users', async () => {
    const modal = await openSalary();
    const select = fieldBy(modal, 'Валюта оклада').children.find((n) => n.tagName === 'SELECT');
    select.value = 'UZS';
    for (const fn of select._l.change) fn({ currentTarget: select, target: select });
    sent.length = 0;
    all(modal).find((n) => n.tagName === 'BUTTON' && /Сохранить сотрудника/.test(textOf(n))).click();
    await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0][1], '/api/users/5');
    assert.equal(sent[0][2].salary_currency, 'UZS');
    assert.equal(sent[0][2].salary_fixed, 600);
});

// Отказ сервера при сохранении карточки — его текстом, переведённым (toast сам не переводит).
test('отказ «Оклад в долларах — целым числом.» показан по-английски и по-узбекски', async () => {
    const { setLang } = await import('../i18n.js');
    const { STRINGS } = await import('../i18n-strings.js');
    const MSG = 'Оклад в долларах — целым числом.';
    const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
    refuseWith = MSG;
    try {
        for (const code of ['en', 'uz']) {
            const modal = await openSalary();
            setLang(code);
            all(modal).find((n) => n.tagName === 'BUTTON' && /Сохранить сотрудника/.test(textOf(n))).click();
            await settle();
            setLang('ru');
            assert.equal(lastToast()._text, STRINGS[MSG][code]);
        }
    } finally { refuseWith = null; setLang('ru'); }
});
