// EASYMED_REVIEW clinical-inpatient-10 — перевод и палата «целиком» (WHOLE_WARD_V1).
//
// Окно «Перевести пациента» предлагало любую свободную койку, в том числе койку
// в палате, которую другой пациент выкупил целиком, а пациенту «на всю палату» —
// койку в общей палате без цены «за всю палату». Сервер такие переводы теперь не
// пускает; окно не должно предлагать то, что закончится отказом.
//
// Настоящее табло в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { admitPatient } from '../../../../server/services/rpc/inpatient.js';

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
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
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
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 1, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- настоящий сервер ----
// VIP выкуплена целиком пациентом 1; пациент 2 лежит в общей палате.
// Люкс пуст и имеет цену «за всю палату», общая — нет.
const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,?,?,?,?)').run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
db.prepare("INSERT INTO patients (id, mrn, full_name) VALUES (1,'P-1','Выдуманова Анна'),(2,'P-2','Придуманов Борис')").run();
db.prepare(`INSERT INTO wards (id, name, billing_mode, price_per_day, price_whole_day) VALUES
    (10,'VIP','daily',300000,900000), (11,'Общая','daily',100000,0), (12,'Люкс','daily',400000,1000000)`).run();
db.prepare(`INSERT INTO beds (id, code, ward_id) VALUES
    (1,'V1',10), (2,'V2',10), (3,'O1',11), (4,'O2',11), (5,'L1',12)`).run();
const reg = { id: 1, role: 'registrar' };
admitPatient(db, { patient_id: 1, bed_id: 1, whole_ward: true }, reg);
admitPatient(db, { patient_id: 2, bed_id: 3 }, reg);

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
// Консоль койки читает список коек отдельным запросом (столбцы с status, без
// '*'); окно перевода строится из него. Считаем, сколько таких ответов пришло.
let consoleBedsLoaded = 0;
globalThis.fetch = async (url, opts = {}) => {
    const res = await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
    let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
    if (body.table === 'beds' && body.op === 'select' && !String(body.columns).includes('*')) {
        const json = await res.json();
        consoleBedsLoaded++;
        return { ok: res.ok, status: res.status, headers: res.headers, json: async () => json };
    }
    return res;
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const wb = await import('../views/ward-beds.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const modals = () => document.body.children.filter((c) => c.className === 'modal');
const tileOf = (root, bedId) => walk(root).find((e) => String(e.dataset.bedId) === String(bedId));

// Койки, которые окно перевода предлагает пациенту на койке bedId.
async function transferOptions(bedId) {
    for (const c of [...document.body.children]) document.body.removeChild(c);
    const root = mkEl('div');
    await wb.renderWardBeds(root, { onNavigate() {} });
    const tile = await until(() => tileOf(root, bedId), 'плитка койки ' + bedId);
    const loadedBefore = consoleBedsLoaded;
    tile.click();
    const card = await until(() => modals()[0], 'консоль койки');
    await until(() => consoleBedsLoaded > loadedBefore, 'список коек консоли');
    await wait(20);
    findBtn(card, 'Перевести').click();
    const sel = await until(() => {
        const dlg = modals().find((m) => m !== card);
        return dlg && walk(dlg).find((e) => e.tagName === 'SELECT');
    }, 'окно перевода');
    return walk(sel).filter((e) => e.tagName === 'OPTION' && e.value).map((e) => textOf(e));
}

test('перевод: койка в палате, выкупленной целиком другим пациентом, не предлагается', async () => {
    const opts = await transferOptions(3);
    assert.ok(!opts.includes('VIP · V2'), 'VIP выкуплена целиком: ' + JSON.stringify(opts));
    assert.ok(opts.includes('Общая · O2'), JSON.stringify(opts));
    assert.ok(opts.includes('Люкс · L1'), JSON.stringify(opts));
});

test('перевод «на всю палату»: только своя палата или пустая палата с ценой «за всю палату»', async () => {
    const opts = await transferOptions(1);
    assert.ok(opts.includes('VIP · V2'), 'внутри своей палаты можно: ' + JSON.stringify(opts));
    assert.ok(opts.includes('Люкс · L1'), 'пустая палата с ценой целиком: ' + JSON.stringify(opts));
    assert.ok(!opts.includes('Общая · O2'), 'в общей лежат и цены целиком нет: ' + JSON.stringify(opts));
});
