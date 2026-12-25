// DEPOSIT_REFRESH_V1 — ячейка «Депозит» в шапке карточки пациента.
//
// Баланс депозита читался один раз на открытую карточку: loadDepositBalance()
// выходил сразу, если depBal уже задан, а reload() его не сбрасывал. После «Внести
// депозит» → «Отправить в кассу» карточка перерисовывалась со старой цифрой: «0 сум ·
// нет предоплаты», без «ждёт приёма кассой». Регистратор думал, что депозит не ушёл,
// и отправлял его ещё раз — в кассе два ожидающих депозита. После приёма кассой та же
// карточка показывала 0, пока её не закроют и не откроют, а окно «Баланс счёта» рядом
// читало баланс заново — две разные цифры на одном экране.
//
// Настоящая карточка в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { acceptDeposit } from '../../../../server/services/rpc/deposits.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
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
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains() { return false; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get innerHTML() { return ''; }
    set innerHTML(v) { this._text = String(v).replace(/<[^>]*>/g, ''); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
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
        Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s._text = ''; el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 1, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const regId = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор Тестов', 'registrar').lastInsertRowid;
const cashId = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('cash', hashPassword('password1'), 'Кассир Тестов', 'cashier').lastInsertRowid;
const CASH = { id: cashId, role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' };
db.prepare("INSERT INTO patients (id, mrn, full_name, gender, phone) VALUES (10, 'MRN-10', 'Тестов Пациент', 'male', '+998900000010')").run();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const rpcCalls = [];
globalThis.fetch = (url, opts = {}) => {
    const name = String(url).split('/api/rpc/')[1];
    if (name) rpcCalls.push(decodeURIComponent(name));
    return realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderPatientCard } = await import('../views/patient-card.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + (typeof what === 'function' ? what() : what)); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
// Ячейка шапки — кнопка, в подписи которой «Депозит».
const depositCell = (root) => walk(root).find((e) => e.tagName === 'BUTTON'
    && walk(e).some((x) => x._text === 'Депозит') && !walk(e).some((x) => x._text === 'Внести депозит'));
const cellText = (root) => { const c = depositCell(root); return c ? flat(walk(c).map((x) => x._text || '').filter(Boolean).join(' ')) : ''; };
const modalRoot = () => document.body.children.filter((n) => n.className === 'modal').at(-1);
const count = (name) => rpcCalls.filter((n) => n === name).length;

async function sendDeposit(root, amount) {
    depositCell(root).click();
    const m = await until(() => modalRoot() && walk(modalRoot()).find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === 'Отправить в кассу') && modalRoot(), 'окно «Внести депозит»');
    const inp = walk(m).find((e) => e.tagName === 'INPUT' && e.attrs.placeholder === '0');
    inp.value = String(amount);
    inp.fire('input');
    walk(m).find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === 'Отправить в кассу').click();
}

test('«Депозит» в шапке перечитывается после «Отправить в кассу» и после приёма кассой', async () => {
    const root = mkEl('div');
    renderPatientCard(root, { payload: { id: 10 }, onNavigate() {} });

    // Ждём саму сумму: пока баланс читается, в ячейке «…» (под нагрузкой это видно).
    await until(() => /Депозит 0 сум нет предоплаты/.test(cellText(root)), () => 'шапка с пустым депозитом: ' + cellText(root));
    assert.match(cellText(root), /Депозит 0 сум нет предоплаты/);
    const reads0 = count('deposit_balance');
    assert.equal(reads0, 1);

    // Регистратура отправляет 500 000 в кассу.
    await sendDeposit(root, 500000);
    await until(() => /Депозит 0 сум ждёт приёма кассой: 500 000/.test(cellText(root)), () => 'ожидающий депозит в шапке: ' + cellText(root) + ' (create_deposit: ' + count('create_deposit') + ', pending в базе: ' + db.prepare("SELECT COUNT(*) n FROM patient_deposits WHERE status = 'pending'").get().n + ')');
    assert.match(cellText(root), /Депозит 0 сум ждёт приёма кассой: 500 000/);
    assert.equal(count('deposit_balance'), reads0 + 1, 'баланс перечитан после отправки');

    // Касса принимает. Следующая перерисовка карточки показывает принятые деньги.
    const pending = db.prepare("SELECT id FROM patient_deposits WHERE status = 'pending'").get();
    acceptDeposit(db, { deposit_id: pending.id, method: 'cash' }, CASH);
    await sendDeposit(root, 100000);
    await until(() => /Депозит 500 000 сум ждёт приёма кассой: 100 000/.test(cellText(root)), () => 'принятый депозит в шапке: ' + cellText(root));
    assert.match(cellText(root), /Депозит 500 000 сум ждёт приёма кассой: 100 000/);
    assert.equal(count('create_deposit'), 2);
});
