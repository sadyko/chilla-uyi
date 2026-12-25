// EASYMED_REVIEW clinical-visits-queue-7 — «Визиты» показывают сегодняшних пациентов.
//
// Страница «Визиты» — первая после входа (LANDING_VISITS_V1). Она брала
// .order('visit_date', { ascending: true }).limit(200) без фильтра по дате —
// то есть 200 САМЫХ СТАРЫХ визитов. В клинике с историей больше 200 визитов
// список шёл с января, а сегодняшний пациент в него не попадал вовсе.
//
// Настоящий renderVisits() в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM ----
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    _cls() { return String(this.className).split(/\s+/).filter(Boolean); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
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
            toggle: () => false,
        };
    }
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
    addEventListener() {}, removeEventListener() {}, getElementById: () => null,
    querySelector: () => null, querySelectorAll: () => [],
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const REG_ID = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: REG_ID, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };

const today = db.prepare("SELECT date('now','localtime') d").get().d;
const OLD = db.prepare("INSERT INTO patients (mrn, full_name) VALUES ('P-1', 'Давнишнева Нина')").run().lastInsertRowid;
const NOW = db.prepare("INSERT INTO patients (mrn, full_name) VALUES ('P-2', 'Сегодняшнева Ольга')").run().lastInsertRowid;
// 250 визитов истории — по одному в день, начиная за 300 дней до сегодня.
const ins = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (?, ?, 'arrived')");
const dayMs = 86400000;
const t0 = Date.parse(today + 'T05:00:00Z') - 300 * dayMs;
db.transaction(() => { for (let i = 0; i < 250; i++) ins.run(OLD, new Date(t0 + i * dayMs).toISOString()); })();
db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (?, ?, 'arrived')").run(NOW, today + 'T06:30:00Z');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderVisits } = await import('../views/visits.js?v=fin2');

test('«Визиты»: при 251 визите в списке есть сегодняшний пациент, новые — сверху', async () => {
    const root = mkEl('div');
    body.appendChild(root);
    await renderVisits(root, { onNavigate() {} });

    const tbody = walk(root).find((e) => e.tagName === 'TBODY');
    assert.ok(tbody, 'таблица визитов нарисована');
    const rows = tbody.children.filter((r) => r.tagName === 'TR');
    assert.equal(rows.length, 200, 'страница показывает 200 строк');
    assert.match(rows[0].textContent, /Сегодняшнева Ольга/, 'первая строка — самый новый визит, сегодняшний');
    assert.ok(rows.some((r) => /Сегодняшнева Ольга/.test(r.textContent)), 'сегодняшний пациент есть в списке');
    assert.match(root.textContent, /251 visits/, 'общий счётчик — все визиты, а не 200');
    root.remove();
});
