// EASYMED_REVIEW clinical-visits-queue-9 — карточка визита выставляет счёт и принимает оплату.
//
// «Generate invoice», «Mark paid», «Partial payment» и «Mark as debt» в карточке
// визита писали invoices, invoice_items и payments прямо через /api/db. Реестр
// таблиц эти таблицы из браузера не пишет никому (только серверные RPC счёта), и
// каждая кнопка отвечала «not allowed» — регистратору, кассиру и админу. А мастер
// записи со смешанной оплатой (часть — организация, часть — пациент) отправляет
// регистратора именно сюда: «счёт во вкладке «Услуги»».
//
// Настоящий openVisitModal() в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { createInvoiceForVisit } from '../../../../server/services/rpc/billing.js';

// ---- минимальный DOM с простыми селекторами ----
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
    append(...cs) { for (const c of cs) { if (c == null) continue; this.appendChild(typeof c === 'string' ? new FakeText(c) : c); } }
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
    focus() {} blur() {} select() {} scrollIntoView() {}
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
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set() { el.content.firstChild = new FakeNode('svg'); }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
const body = mkEl('body');
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => walk(body).find((e) => e.attrs && e.attrs.id === id) || null,
    querySelector: (sel) => body.querySelector(sel), querySelectorAll: (sel) => body.querySelectorAll(sel),
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const addUser = (username, fullName, role) => db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run(username, hashPassword('password1'), fullName, role).lastInsertRowid;
const REG = addUser('reg', 'Регистратор Тестова', 'registrar');
const CASH = addUser('kassa', 'Кассир Тестов', 'cashier');
const DOC = addUser('doc', 'Врач Тестов', 'doctor');
const USERS = { reg: { id: REG, role: 'registrar', full_name: 'Регистратор Тестова' }, kassa: { id: CASH, role: 'cashier', full_name: 'Кассир Тестов' } };

// Печать счёта открывает окно — в тесте это пустышка.
const printed = [];
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: USERS.reg } },
    open: () => ({ document: { open() {}, write(html) { printed.push(html); }, close() {} }, focus() {}, print() {} }),
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

const today = db.prepare("SELECT date('now','localtime') d").get().d;
const PID = db.prepare("INSERT INTO patients (mrn, full_name) VALUES ('P-31', 'Вымыслова Зарина')").run().lastInsertRowid;
db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (70, 'Тестовая услуга Альфа', 100000, 1, 1), (71, 'Тестовая услуга Бета', 50000, 0, 1)").run();
function arrivedVisit() {
    const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (?, ?, ?, 'arrived')").run(PID, DOC, today + 'T05:00:00Z').lastInsertRowid;
    const line = db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status) VALUES (?, ?, ?, 1, ?, ?, 'added')");
    const a = line.run(vid, 70, DOC, 100000, 100000).lastInsertRowid;
    const b = line.run(vid, 71, null, 50000, 50000).lastInsertRowid;
    return { vid, lines: [a, b] };
}

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const cookies = {};
for (const u of ['reg', 'kassa']) {
    const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'password1' }) });
    assert.equal(login.status, 200);
    cookies[u] = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
let as = 'reg';
const actAs = (u) => { as = u; window.easymed.state.user = USERS[u]; };
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookies[as] } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('en');
const { openVisitModal, closeActive } = await import('../views/visit-modal.js?v=fin2');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const toastText = () => { const t = document.getElementById('toast'); return t ? t.textContent : ''; };
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what + ' | toast: ' + toastText()); await wait(10); }
}
const button = (label) => walk(body).find((e) => e.tagName === 'BUTTON' && e.textContent.includes(label));
const visitRow = (vid) => db.prepare('SELECT * FROM visits WHERE id = ?').get(vid);
const patientRow = () => db.prepare('SELECT * FROM patients WHERE id = ?').get(PID);

test('регистратор: «Generate invoice» в карточке визита выставляет счёт пациенту', async () => {
    actAs('reg');
    const { vid, lines } = arrivedVisit();
    openVisitModal({ visit: visitRow(vid), patient: patientRow() });
    await until(() => walk(body).some((e) => e._text === 'Тестовая услуга Альфа'), 'услуги визита в списке');

    // Регистратор отмечает услуги (флажок «все» в шапке таблицы) и жмёт «Generate invoice».
    const all = walk(body).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'checkbox' && e.parentNode && e.parentNode.tagName === 'TH');
    assert.ok(all, 'флажок «все услуги»');
    all.checked = true;
    all.fire('click');
    await until(() => /2 selected/.test(body.textContent), 'обе услуги отмечены');

    button('Generate invoice').click();
    const inv = await until(() => db.prepare('SELECT * FROM invoices WHERE visit_id = ?').get(vid), 'счёт визита в базе');
    assert.equal(inv.total_amount, 150000, 'обе услуги в счёте');
    assert.equal(inv.patient_id, PID);
    assert.equal(inv.status, 'unpaid');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id).n, 2);
    for (const id of lines) {
        assert.ok(db.prepare('SELECT invoice_item_id FROM visit_services WHERE id = ?').get(id).invoice_item_id, 'строка визита привязана к счёту');
    }
    await until(() => /created/i.test(toastText()), 'сообщение о созданном счёте');
    assert.doesNotMatch(toastText(), /not allowed|failed/i);
    closeActive();
});

async function openInvoiceTab(vid) {
    openVisitModal({ visit: visitRow(vid), patient: patientRow() });
    const tab = await until(() => walk(body).find((e) => e.tagName === 'BUTTON' && e._cls().includes('tab') && e.textContent.includes('Invoice')), 'вкладка Invoice');
    tab.click();
    return until(() => button('Mark paid (full)'), 'кнопки оплаты на вкладке Invoice');
}

test('кассир: «Mark paid (full)» проводит оплату через кассу — платёж в смене, услуги в очереди', async () => {
    actAs('kassa');
    const { vid, lines } = arrivedVisit();
    createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: lines }, { id: REG, role: 'registrar' });
    await openInvoiceTab(vid);

    // Способы оплаты в списке — те, что касса принимает.
    const sel = walk(body).find((e) => e.tagName === 'SELECT' && e.children.some((o) => o.attrs.value === 'cash'));
    assert.ok(sel, 'выбор способа оплаты');
    for (const o of sel.children) assert.ok(['cash', 'card', 'acquiring', 'transfer'].includes(o.attrs.value), 'касса принимает способ ' + o.attrs.value);

    button('Mark paid (full)').click();
    const pay = await until(() => db.prepare('SELECT p.* FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.visit_id = ?').get(vid), 'платёж в базе');
    assert.equal(pay.amount, 150000);
    assert.equal(pay.method, 'cash');
    assert.equal(pay.cashier_id, CASH);
    assert.ok(pay.shift_id, 'платёж попал в смену кассира');
    const inv = db.prepare('SELECT * FROM invoices WHERE visit_id = ?').get(vid);
    assert.equal(inv.status, 'paid');
    assert.equal(inv.paid_amount, 150000);
    for (const id of lines) assert.equal(db.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status, 'queued');
    closeActive();
});

test('кассир: «Mark as debt» оставляет счёт долгом и пропускает услуги в очередь', async () => {
    actAs('kassa');
    const { vid, lines } = arrivedVisit();
    createInvoiceForVisit(db, { visit_id: vid, visit_service_ids: lines }, { id: REG, role: 'registrar' });
    await openInvoiceTab(vid);

    button('Mark as debt').click();
    await until(() => db.prepare('SELECT status FROM invoices WHERE visit_id = ?').get(vid).status === 'debt', 'счёт в статусе «долг»');
    for (const id of lines) assert.equal(db.prepare('SELECT status FROM visit_services WHERE id = ?').get(id).status, 'queued');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.visit_id = ?').get(vid).n, 0, 'денег не принято');
    closeActive();
});
