// EASYMED_REVIEW crm-marketing-medreps-8, -10 — «CRM · Заявки» на живом сервере.
//
// 10. Дата заявки на карточке канбана и в колонке «Дата» Excel срезалась со
//     строки UTC ('2026-12-24T21:30:00Z'), а не переводилась в местное время:
//     заявка, принятая в 02:30 25.12 по Ташкенту, показывалась как «24.12», и
//     каждое время в Excel было на пять часов раньше. Список («Список») и Excel
//     колл-центра на сервере показывали местное время — экраны спорили.
//  8. На английском интерфейсе CRM оставалась русской: шапка, кнопки, тосты,
//     источники и шапка Excel.
//
// Настоящий вид crm.js в минимальном DOM против настоящего сервера на базе в
// памяти (тот же стенд, что в crm-marketing-medreps-live). Часовой пояс —
// клиники (Asia/Tashkent, UTC+5). Имена выдуманные.
process.env.TZ = 'Asia/Tashkent';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM с простыми селекторами (как в registration-fields-live) ----
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
function matches(el, sel) {
    const m = /^([a-z]+)?((?:\[[^\]]+\])*)((?:\.[\w-]+)*)$/i.exec(sel.trim());
    if (!m || !el.tagName || el.tagName === '#TEXT') return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    for (const a of m[2].match(/\[[^\]]+\]/g) || []) {
        const [, k, v] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(a);
        if (!el.hasAttribute(k)) return false;
        if (v !== undefined && el.getAttribute(k) !== v) return false;
    }
    for (const c of m[3].match(/\.[\w-]+/g) || []) if (!el._cls().includes(c.slice(1))) return false;
    return true;
}
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    _cls() { return String(this.className).split(/\s+/).filter(Boolean); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChildren(...cs) { for (const c of [...this.children]) this.removeChild(c); for (const c of cs) this.appendChild(c); }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    get lastChild() { return this.children.length ? this.children[this.children.length - 1] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {} select() {} scrollIntoView() {} setSelectionRange() {}
    setPointerCapture() {} releasePointerCapture() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelectorAll(sel) { const parts = sel.split(','); return walk(this).slice(1).filter((e) => parts.some((p) => matches(e, p))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let n = this; n; n = n.parentNode) if (matches(n, sel)) return n; return null; }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get innerHTML() { return ''; }
    set innerHTML(v) { this._text = String(v).replace(/<[^>]*>/g, ''); this.children.length = 0; }
    get classList() {
        const s = this;
        return {
            contains: (c) => s._cls().includes(c),
            add: (...cs) => { s.className = [...new Set([...s._cls(), ...cs])].join(' '); },
            remove: (...cs) => { s.className = s._cls().filter((x) => !cs.includes(x)).join(' '); },
            toggle: (c, on) => { const has = s._cls().includes(c); const want = on === undefined ? !has : !!on; if (want) s.classList.add(c); else s.classList.remove(c); return want; },
        };
    }
    get isConnected() { return true; }
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
    set value(v) { this._value = String(v); }
    get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
    set checked(v) { this._checked = !!v; }
    get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
    get selectedIndex() {
        const opts = this.options;
        if (this._value !== undefined) return opts.findIndex((o) => o.value === this._value);
        const i = opts.findIndex((o) => o.selected || o.hasAttribute('selected'));
        return i > -1 ? i : (opts.length ? 0 : -1);
    }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set() { const s = new FakeNode('svg'); el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
const body = mkEl('body');
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, elementFromPoint: () => null,
    getElementById: (id) => walk(body).find((e) => e.attrs && e.attrs.id === id) || null,
    querySelector: (sel) => body.querySelector(sel), querySelectorAll: (sel) => body.querySelectorAll(sel),
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const OP_ID = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('op', hashPassword('password1'), 'Оператор Тестова', 'callcenter').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: OP_ID, role: 'callcenter' } } },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (t) => clearTimeout(t);
globalThis.confirm = () => true;

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'op', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderCrm } = await import('../views/crm.js?v=fin2');
const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOffset = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return ymd(d); };
const button = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && flat(e.textContent).includes(label));
const modals = () => body.children.filter((e) => e._cls && e._cls().includes('modal'));
const topModal = () => modals().at(-1);
const leadRow = (name) => db.prepare('SELECT * FROM crm_requests WHERE full_name = ?').get(name);

let host = null;
async function openBoard() {
    for (const m of modals()) m.remove();
    if (host) host.remove();
    host = mkEl('div');
    body.appendChild(host);
    await renderCrm(host, {});
    return host;
}
const cardIn = (status, name) => {
    const col = host.querySelector(`[data-col="${status}"]`);
    return col ? walk(col).find((e) => e._l.click && e.tagName === 'DIV' && flat(e.textContent).includes(name)) : null;
};
async function excelRows(label) {
    let aoa = null;
    const orig = XLSX.utils.aoa_to_sheet;
    XLSX.utils.aoa_to_sheet = (rows) => { aoa = rows; throw new Error('тест: файл не пишем'); };
    try {
        button(host, label).click();
        await until(() => aoa, 'лист Excel собран');
    } finally { XLSX.utils.aoa_to_sheet = orig; }
    return aoa;
}

// Ночная заявка: 21:30 UTC 24.12 = 02:30 25.12 по Ташкенту.
db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, created_by, created_at)
            VALUES ('Ночной Звонящий', '+998900000301', 'call', 'in_process', ?, '2026-12-24T21:30:00Z')`).run(OP_ID);

test('-10: карточка канбана — местный день заявки, а не день по UTC', async () => {
    await openBoard();
    const card = await until(() => cardIn('in_process', 'Ночной Звонящий'), 'карточка ночной заявки');
    const text = flat(card.textContent);
    assert.ok(text.includes('25.12.2026'), 'день по Ташкенту: ' + text);
    assert.ok(!text.includes('24.12.2026'), 'не вчерашнее число по UTC: ' + text);
});

test('-10: Excel — «Дата» заявки в местном времени', async () => {
    await openBoard();
    const aoa = await excelRows('Excel');
    const head = aoa[0];
    const row = aoa.find((r) => r[0] === 'Ночной Звонящий');
    assert.ok(row, 'заявка в выгрузке');
    assert.equal(row[head.indexOf('Дата')], '2026-12-25 02:30', 'местное время, а не 21:30 UTC');
});

test('-8: английский интерфейс — шапка, кнопки, источники, тост и шапка Excel', async () => {
    i18n.setLang('en');
    try {
        await openBoard();
        const text = flat(host.textContent);
        assert.ok(text.includes('CRM · Requests'), 'шапка: ' + text.slice(0, 200));
        assert.ok(button(host, 'New request'), 'кнопка «Новая заявка»');
        assert.ok(button(host, 'Kanban'), 'кнопка «Канбан»');
        assert.ok(button(host, 'Phone call · 1'), 'источник «Звонок» с числом');
        assert.ok(!/CRM · Заявки|Новая заявка|Звонок/.test(text), 'русского не осталось: ' + text.slice(0, 300));
        const card = cardIn('in_process', 'Ночной Звонящий');
        assert.ok(flat(card.textContent).includes('Phone call'), 'источник на карточке');

        const aoa = await excelRows('Excel');
        assert.deepEqual(aoa[0].slice(0, 3), ['First name', 'Phone', 'Source']);
        assert.ok(aoa[0].includes('Patient (MRN)') && aoa[0].includes('Booking date'), 'шапка Excel: ' + aoa[0].join(' | '));
        const row = aoa.find((r) => r[0] === 'Ночной Звонящий');
        assert.equal(row[2], 'Phone call', 'источник в Excel');
        assert.equal(row[6], 'In process', 'статус в Excel');

        button(host, 'New request').click();
        const form = await until(() => topModal(), 'окно заявки');
        button(form, 'Create request').click();
        const toastEl = await until(() => document.getElementById('toast'), 'тост');
        assert.equal(flat(toastEl.textContent), 'Enter a name.', 'тост на языке экрана');
    } finally {
        i18n.setLang('ru');
        for (const m of modals()) m.remove();
    }
});

test('-8: «Cust Dev» на английском', async () => {
    i18n.setLang('en');
    try {
        await openBoard();
        button(host, 'Cust Dev').click();
        await until(() => flat(host.textContent).includes('Cust Dev ·'), 'экран обзвона');
        const text = flat(host.textContent);
        assert.ok(text.includes('Cust Dev · Patient calls'), 'шапка: ' + text.slice(0, 200));
        assert.ok(button(host, 'Yesterday') && button(host, 'This week'), 'периоды');
        assert.ok(button(host, '× Close'), 'кнопка «Закрыть»');
        assert.ok(!/Обзвон пациентов|Вчера|Эта неделя/.test(text), 'русского не осталось: ' + text.slice(0, 300));
    } finally {
        i18n.setLang('ru');
    }
});
