// CALC_BILL_RPC_V1 — запись через «Калькулятор» / календарь кабинетов (мастер записи
// в service-picker-modal.js, режим calculator).
//
// Мастер писал всё сам через /api/db: визит с notes: null (visits.notes NOT NULL →
// 400, визит не создавался вовсе), затем счёт — insert в invoices, а эта таблица
// только для RPC (403, в тосте «(счёт не создан: not allowed)»). Скидка лояльности
// терялась, «Использовать баланс» писал patient_deposits и payments напрямую (403),
// акт плательщику падал на visit.id.slice() — id визита число.
//
// Теперь визит пишется без notes, счёт выставляет create_invoice_for_visit со скидкой
// суммой, баланс тратит record_payment «Кошелёк» — у тех, кто принимает оплату (админ,
// касса); регистратуре баланс показан, списывает его касса.
//
// Настоящий мастер в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { createDeposit, acceptDeposit, depositBalance } from '../../../../server/services/rpc/deposits.js';
import { STRINGS } from '../i18n-strings.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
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
    get isConnected() { for (let n = this; n; n = n.parentNode) if (n === document.body) return true; return false; }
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
const printed = [];
const toasts = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: null } },
    open: () => ({ document: { open() {}, write(html) { printed.push(html); }, close() {} } }),
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const mkUser = (username, full, role) => db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run(username, hashPassword('password1'), full, role).lastInsertRowid;
const USERS = {
    reg:  { id: mkUser('reg', 'Регистратор Тестов', 'registrar'), role: 'registrar', extra_roles: [], full_name: 'Регистратор Тестов' },
    boss: { id: mkUser('boss', 'Админ Тестов', 'admin'), role: 'admin', extra_roles: [], full_name: 'Админ Тестов' },
    cash: { id: mkUser('cash', 'Кассир Тестов', 'cashier'), role: 'cashier', extra_roles: [], full_name: 'Кассир Тестов' },
};
// Лаборатория и процедура без исполнителей — врач и время не нужны (SVC_NO_DOCTOR_V1).
db.prepare("INSERT INTO services (id, name, price, duration_minutes, requires_doctor, active, type, is_lab) VALUES (1, 'Анализ крови тест', 200000, 15, 0, 1, 'lab', 1), (2, 'Перевязка тест', 100000, 20, 0, 1, 'procedure', 0)").run();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const cookies = {};
for (const who of Object.keys(USERS)) {
    const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: who, password: 'password1' }) });
    assert.equal(login.status, 200);
    cookies[who] = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
let as = 'reg';
const dbWrites = [];
globalThis.fetch = (url, opts = {}) => {
    if (String(url) === '/api/db') {
        const b = JSON.parse(opts.body || '{}');
        if (b.op && b.op !== 'select') dbWrites.push(b.table + ':' + b.op);
    }
    return realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookies[as] } });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const ui = await import('../ui.js');
const { loadPatientById } = await import('../data.js');
const { openServicePickerModal } = await import('../views/service-picker-modal.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + (typeof what === 'function' ? what() : what)); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const textOf = (e) => flat(walk(e).map((x) => x._text || '').filter(Boolean).join(' '));
const buttons = (root) => walk(root).filter((e) => e.tagName === 'BUTTON');
const btn = (root, re) => buttons(root).find((e) => re.test(textOf(e)) && !e.hasAttribute('disabled') && !e.disabled && e.style.display !== 'none');
const toastText = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').map(textOf).join(' | ');

let patientSeq = 100;
function newPatient() {
    const id = ++patientSeq;
    db.prepare("INSERT INTO patients (id, mrn, full_name, first_name, last_name, gender, phone) VALUES (?, ?, ?, 'Тест', 'Тестов', 'male', '+998900000100')")
        .run(id, 'MRN-' + id, 'Тестов Тест ' + id);
    return id;
}
function topUp(pid, amount) {
    const { deposit } = createDeposit(db, { patient_id: pid, amount }, USERS.reg);
    acceptDeposit(db, { deposit_id: deposit.id, method: 'cash' }, USERS.cash);
}

// Проходит мастер: две услуги без врача, скидка %, баланс как предложен, «Создать визит и счёт».
async function book(who, pid, { discount = 10 } = {}) {
    as = who;
    window.easymed.state.user = USERS[who];
    dbWrites.length = 0;
    const patient = await loadPatientById(pid);
    assert.ok(patient, 'пациент загружен');
    const before = document.body.children.length;
    let booked = 0;
    openServicePickerModal({ calculator: true, patient, title: 'Калькулятор услуг', onPick() {}, onBooked: () => { booked++; } });
    const modal = await until(() => document.body.children.length > before && document.body.children.at(-1), 'окно мастера');
    for (const name of ['Анализ крови тест', 'Перевязка тест']) {
        const row = await until(() => walk(modal).find((e) => e.className && /wzc-svc\b/.test(e.className) && textOf(e).includes(name)), 'строка ' + name);
        const add = buttons(row).find((b) => textOf(b) === 'Добавить');
        assert.ok(add, 'кнопка «Добавить» у ' + name);
        add.click();
        await wait(20);
    }
    // Скидка лояльности, %.
    const disc = await until(() => walk(modal).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number' && e.attrs.max === '100'), 'поле скидки');
    disc.value = String(discount);
    disc.fire('input');
    await wait(20);
    const railText = textOf(modal);
    (await until(() => btn(modal, /^Далее: Направление$/), () => 'кнопка «Далее: Направление»: '
        + buttons(modal).map((b) => textOf(b) + (b.disabled || b.hasAttribute('disabled') ? '[x]' : '')).join(' / '))).click();
    (await until(() => btn(modal, /^Далее →$/), 'кнопка «Далее →»')).click();
    (await until(() => btn(modal, /Создать визит/), 'кнопка «Создать визит…»')).click();
    await until(() => booked > 0 || /Не удалось создать визит/.test(toastText()), () => 'визит создан: ' + toastText());
    await wait(30);
    return { railText, toast: toastText(), writes: [...dbWrites] };
}
const visitOf = (pid) => db.prepare('SELECT * FROM visits WHERE patient_id = ?').all(pid);
const invoicesOf = (pid) => db.prepare('SELECT * FROM invoices WHERE patient_id = ? AND invoice_number NOT LIKE ?').all(pid, 'DEP-%');
const balance = (pid) => depositBalance(db, { patient_id: pid }, USERS.cash).balance;

test('регистратура: визит и счёт со скидкой созданы, баланс оставлен кассе', async () => {
    const pid = newPatient();
    topUp(pid, 500000);
    const r = await book('reg', pid, { discount: 10 });

    const visits = visitOf(pid);
    assert.equal(visits.length, 1, 'визит создан: ' + r.toast);
    const lines = db.prepare('SELECT * FROM visit_services WHERE visit_id = ? ORDER BY id').all(visits[0].id);
    assert.equal(lines.length, 2);
    const inv = invoicesOf(pid);
    assert.equal(inv.length, 1, 'счёт выставлен: ' + r.toast);
    assert.match(inv[0].invoice_number, /^INV-\d\d-\d{5}$/);
    assert.deepEqual([inv[0].subtotal, inv[0].discount_amount, inv[0].total_amount, inv[0].paid_amount, inv[0].status],
        [300000, 30000, 270000, 0, 'unpaid'], 'скидка 10% на счёте');
    const items = db.prepare('SELECT id FROM invoice_items WHERE invoice_id = ?').all(inv[0].id).map((x) => x.id).sort();
    assert.deepEqual(lines.map((l) => l.invoice_item_id).sort(), items, 'строки визита привязаны к позициям счёта');
    assert.match(r.toast, new RegExp('Визит создан, счёт №' + inv[0].invoice_number));
    // Баланс регистратура не тратит: деньги принимает касса («Кошелёк»), и экран это говорит.
    assert.equal(balance(pid), 500000);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE invoice_id = ?').get(inv[0].id).n, 0);
    assert.match(r.railText, /Баланс: 500 000 сум/);
    assert.match(r.railText, /спишет касса при оплате \(«Кошелёк»\)/);
    assert.ok(!r.writes.some((w) => /^(invoices|invoice_items|payments|patient_deposits):/.test(w)), 'деньги не пишутся через /api/db: ' + r.writes.join(', '));
});

test('админ: счёт со скидкой оплачен с баланса через «Кошелёк», остаток на кошельке', async () => {
    const pid = newPatient();
    topUp(pid, 500000);
    const r = await book('boss', pid, { discount: 10 });

    const inv = invoicesOf(pid);
    assert.equal(inv.length, 1, 'счёт выставлен: ' + r.toast);
    assert.deepEqual([inv[0].total_amount, inv[0].paid_amount, inv[0].status], [270000, 270000, 'paid']);
    const pays = db.prepare('SELECT amount, method, cashier_id, shift_id FROM payments WHERE invoice_id = ?').all(inv[0].id);
    assert.equal(pays.length, 1);
    assert.deepEqual([pays[0].amount, pays[0].method, pays[0].cashier_id], [270000, 'wallet', USERS.boss.id]);
    assert.ok(pays[0].shift_id, 'платёж в смене');
    assert.equal(balance(pid), 230000, '500 000 − 270 000');
    const st = db.prepare('SELECT status FROM visit_services WHERE visit_id = ?').all(visitOf(pid)[0].id).map((x) => x.status);
    assert.deepEqual(st, ['queued', 'queued'], 'оплаченные услуги в очереди');
    assert.match(r.toast, /баланс −270 000/);
    assert.match(r.railText, /Используется/);
    assert.ok(!r.writes.some((w) => /^(invoices|invoice_items|payments|patient_deposits):/.test(w)), r.writes.join(', '));
});

test('баланса меньше счёта: списан весь баланс, остаток к оплате в кассе', async () => {
    const pid = newPatient();
    topUp(pid, 100000);
    await book('boss', pid, { discount: 0 });

    const inv = invoicesOf(pid);
    assert.deepEqual([inv[0].total_amount, inv[0].paid_amount, inv[0].status], [300000, 100000, 'partial']);
    assert.equal(balance(pid), 0);
});

test('без скидки и без баланса: счёт на полную сумму, неоплачен', async () => {
    const pid = newPatient();
    await book('reg', pid, { discount: 0 });
    const inv = invoicesOf(pid);
    assert.deepEqual([inv[0].subtotal, inv[0].discount_amount, inv[0].total_amount, inv[0].status], [300000, 0, 300000, 'unpaid']);
});

test('печать акта и счёта не режет числовой id', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views', 'service-picker-modal.js'), 'utf8');
    assert.doesNotMatch(src, /\b(visit|inv)\.id\.slice\(/, 'id визита и счёта — число: .slice() бросает TypeError');
    assert.doesNotMatch(src, /notes:\s*null/, 'visits.notes NOT NULL');
});

test('подсказка про баланс переведена: ru, en, uz', () => {
    const key = 'спишет касса при оплате («Кошелёк»)';
    const e = STRINGS[key];
    assert.ok(e, 'строка в словаре');
    assert.ok(e.en && e.uz);
    assert.doesNotMatch(e.uz, /['\u0400-\u04FF]/, 'uz без прямого апострофа и кириллицы');
});

test('«Баланс: » и «нет ответа» переведены: en, uz', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views', 'service-picker-modal.js'), 'utf8');
    assert.match(src, /tr\('нет ответа'\)/, 'запасной текст ошибки счёта идёт через tr()');
    try {
        for (const [lang, bal, none] of [['en', 'Balance: ', 'no response'], ['uz', 'Balans: ', 'javob yoʻq']]) {
            i18n.setLang(lang);
            assert.equal(i18n.tr('Баланс: '), bal, lang + ': подпись баланса в смете');
            assert.equal(i18n.tr('нет ответа'), none, lang + ': нет ответа');
        }
    } finally { i18n.setLang('ru'); }
    for (const key of ['Баланс:', 'нет ответа']) {
        assert.doesNotMatch(STRINGS[key].uz, /['\u0400-\u04FF]/, key + ': uz без прямого апострофа и кириллицы');
    }
});
