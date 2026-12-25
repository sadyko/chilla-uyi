// EASYMED_REVIEW clinical-visits-queue-3 — «База пациентов» показывает баланс.
//
// loadPatientsPaged() (data.js) дозапрашивает итоги одним RPC
// patient_base_aggregates. На сервере его не было (501), ошибка уходила в
// console.warn, и у каждого пациента «Баланс» был «0 сум», «Визитов» — 0,
// «Регистратор» — «—», а «Последний визит» — день регистрации. Депозит,
// принятый в окне кассы, в базе пациентов не появлялся (жалоба владельца).
//
// Настоящий data.js против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { cashDeposit } from '../../../../server/services/rpc/deposits.js';

// ---- минимальное окружение браузера (data.js DOM не рисует) ----
class FakeNode {
    constructor(tag) { this.tagName = String(tag).toUpperCase(); this.style = {}; this.children = []; this.attrs = {}; this.dataset = {}; }
    appendChild(c) { this.children.push(c); return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    addEventListener() {} removeEventListener() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
}
const mkEl = (tag) => new FakeNode(tag);
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => ({ nodeType: 3, _text: String(t) }),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 2, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {},
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)');
u.run(1, 'kassa', hashPassword('password1'), 'Кассир Тестов', 'cashier');
u.run(2, 'reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar');
db.prepare("INSERT INTO patients (id, mrn, full_name, created_by, registration_date) VALUES (10, 'P-10', 'Вымышленова Анна', 2, '2026-01-15T05:00:00Z')").run();
db.prepare("INSERT INTO patients (id, mrn, full_name, registration_date) VALUES (11, 'P-11', 'Придуманов Борис', '2026-02-20T05:00:00Z')").run();
const today = db.prepare("SELECT date('now','localtime') d").get().d;
const ago = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
// Депозит из окна кассы — ровно то, о чём просил владелец.
cashDeposit(db, { patient_id: 10, amount: 500000, currency: 'UZS' }, { id: 1, role: 'cashier', full_name: 'Кассир Тестов' });
db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (10, ?, 'scheduled'), (10, ?, 'arrived')").run(ago(40) + 'T05:00:00Z', ago(3) + 'T05:00:00Z');
db.prepare("INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status) VALUES ('INV-T-1', 11, 80000, 80000, 0, 'unpaid')").run();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
let aggStatus = null;
globalThis.fetch = async (url, opts = {}) => {
    const res = await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
    if (String(url).includes('/rpc/patient_base_aggregates')) aggStatus = res.status;
    return res;
};
after(() => { server.close(); server.closeAllConnections(); });

const data = await import('../data.js');

test('База пациентов: депозит из кассы, долг, визиты и регистратор доходят до строки списка', async () => {
    const { rows, total } = await data.loadPatientsPaged({ limit: 30 });
    assert.equal(total, 2);
    assert.equal(aggStatus, 200, 'patient_base_aggregates отвечает, а не 501');
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));

    assert.equal(by[10].balance, 500000, '«Баланс» — принятый в кассе депозит, а не «0 сум»');
    assert.equal(by[10].visitCount, 2);
    assert.equal(by[10].registrar, 'Регистратор Тестова');
    assert.equal(by[10].lastVisit, ago(3), '«Последний визит» — день визита, а не регистрации');

    assert.equal(by[11].balance, -80000, 'неоплаченный счёт — долг, красным минусом');
    assert.equal(by[11].visitCount, 0);
});
