// DEPOSIT_STRINGS_V1 — карточка пациента по-английски: ячейки «Депозит» и «Баланс
// счёта», окно «Баланс счёта» и форма «Внести депозит» — без русских надписей.
//
// Раньше у этих надписей не было записей в словаре, а «ждёт приёма кассой: » + сумма
// и сообщения toast() собирались до перевода: сотрудник, работающий по-английски или
// по-узбекски, видел их по-русски. Словарь проверяет patient-card-deposit-strings.test.mjs.
//
// Настоящая карточка в минимальном DOM против настоящего сервера на базе в памяти
// (тот же стенд, что в patient-card-deposit-refresh.test.mjs).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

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
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор Тестов', 'registrar');
db.prepare("INSERT INTO patients (id, mrn, full_name, gender, phone) VALUES (10, 'MRN-10', 'Тестов Пациент', 'male', '+998900000010')").run();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
let refuseCreate = false;   // отказ сервера на create_deposit — для сообщения об ошибке
globalThis.fetch = (url, opts = {}) => {
    if (refuseCreate && String(url).endsWith('/api/rpc/create_deposit')) {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'bad_request', message: 'test refusal' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }));
    }
    return realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('en');
const { renderPatientCard } = await import('../views/patient-card.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + (typeof what === 'function' ? what() : what)); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const texts = (e) => flat(walk(e).map((x) => x._text || '').filter(Boolean).join(' '));
// Ячейка шапки — кнопка с подписью `label` (и без кнопки «Внести депозит» внутри).
const cell = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON'
    && walk(e).some((x) => x._text === label) && !walk(e).some((x) => x._text === 'Add deposit'));
const modalRoot = () => document.body.children.filter((n) => n.className === 'modal').at(-1);
const lastToast = () => { const t = document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1); return t ? flat(t._text) : ''; };
const button = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && flat(e.textContent) === label);
// Русские надписи, которых на английском экране быть не должно.
const RU = ['видят касса и регистратура', 'ждёт приёма кассой', 'можно оплатить услуги', 'нет предоплаты',
    'Баланс счёта', 'Депозит (предоплата)', 'история расчётов', 'Выставлено', 'Оплачено', 'Долг',
    'Счетов и оплат пока нет', 'Отправить в кассу', 'Деньги принимает касса', 'оплачено'];
const noRussian = (s, where) => { for (const r of RU) assert.ok(!s.includes(r), where + ': «' + r + '» по-русски: ' + s); };

test('по-английски: ячейки «Депозит» и «Баланс счёта», окно баланса, форма депозита и её сообщения', async () => {
    const root = mkEl('div');
    renderPatientCard(root, { payload: { id: 10 }, onNavigate() {} });

    // Шапка: ждём сумму депозита (пока баланс читается, там «…»).
    await until(() => cell(root, 'Deposit') && /^Deposit 0 /.test(texts(cell(root, 'Deposit'))), () => 'ячейка «Депозит»: ' + texts(root).slice(0, 300));
    const dep = texts(cell(root, 'Deposit'));
    noRussian(dep, 'ячейка «Депозит»');
    assert.match(dep, /no prepayment/);
    const bal = cell(root, 'Account balance');
    assert.ok(bal, 'ячейка «Баланс счёта» по-английски: ' + texts(root).slice(0, 400));
    noRussian(texts(bal), 'ячейка «Баланс счёта»');
    assert.match(texts(bal), /\bpaid\b/);

    // Окно «Баланс счёта».
    bal.click();
    const bm = await until(() => modalRoot(), 'окно «Баланс счёта»');
    await until(() => /Deposit \(prepayment\):/.test(texts(bm)), () => 'строка депозита в окне: ' + texts(bm));
    const bt = texts(bm);
    noRussian(bt, 'окно «Баланс счёта»');
    for (const s of ['Account balance · payment history', 'Billed:', 'Paid:', 'Debt:', 'No invoices or payments yet.']) {
        assert.ok(bt.includes(s), 'нет «' + s + '»: ' + bt);
    }
    bm.remove();

    // Форма «Внести депозит».
    cell(root, 'Deposit').click();
    const m = await until(() => modalRoot() && button(modalRoot(), 'Send to the cashier') && modalRoot(), () => 'форма депозита: ' + texts(modalRoot() || mkEl('div')));
    noRussian(texts(m), 'форма «Внести депозит»');
    assert.ok(texts(m).includes('The cashier takes the money'), texts(m));
    const send = button(m, 'Send to the cashier');

    send.click();   // пустая сумма
    assert.equal(lastToast(), 'Enter the deposit amount.');

    const inp = walk(m).filter((e) => e.tagName === 'INPUT')[0];   // «Сумма, сум» — первое поле формы
    inp.value = '500000';
    inp.fire('input');
    refuseCreate = true;
    send.click();
    assert.equal(flat(send.textContent), 'Sending…', 'кнопка, пока ждём сервер');
    await until(() => lastToast().startsWith('Could not'), () => 'сообщение об отказе: ' + lastToast());
    assert.equal(lastToast(), 'Could not create the deposit: test refusal');
    assert.equal(flat(send.textContent), 'Send to the cashier', 'кнопка вернулась после отказа');

    refuseCreate = false;
    send.click();
    await until(() => lastToast().startsWith('Deposit '), () => 'сообщение об отправке: ' + lastToast());
    assert.match(lastToast(), /^Deposit DEP-\d{2}-\d{5} for 500 000 UZS sent to the cashier\.$/);

    // Шапка после отправки: ждущий приёма депозит — подпись и сумма отдельно.
    await until(() => /awaiting the cashier: 500 000/.test(texts(cell(root, 'Deposit'))), () => 'ячейка после отправки: ' + texts(cell(root, 'Deposit')));
    noRussian(texts(cell(root, 'Deposit')), 'ячейка «Депозит» после отправки');

    // Окно баланса с ждущим депозитом.
    cell(root, 'Account balance').click();
    const bm2 = await until(() => modalRoot(), 'окно «Баланс счёта» ещё раз');
    await until(() => /awaiting the cashier: 500 000/.test(texts(bm2)), () => 'ждущий депозит в окне: ' + texts(bm2));
    noRussian(texts(bm2), 'окно «Баланс счёта» с ждущим депозитом');
    bm2.remove();
});
