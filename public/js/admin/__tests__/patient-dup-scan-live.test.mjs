// EASYMED_REVIEW client-shell-5 — метка и фильтр «Дубликаты» в «Пациентах».
//
// findAllDuplicatePatientIds() (data.js) читал карты одним запросом с
// .limit(1000) без порядка и группировал их в браузере. Больше тысячи карт —
// и пара дублей за пределами первой тысячи не находилась никогда: депозиты и
// визиты оставались разнесены по двум картам.
//
// Настоящий data.js против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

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
    easymed: { state: { user: { id: 1, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {},
};

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1, ?, ?, ?, ?)')
  .run('reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar');
// 10 002 карты с разными телефонами и ПИНФЛ. Три пары дублей по ПИНФЛ: в начале
// базы (1 и 2), на стыке страниц чтения (5000 и 5001) и в самом конце (10001 и
// 10002) — далеко за первой тысячей.
const N = 10002;
const twinOf = { 2: 1, 5001: 5000, [N]: N - 1 };
const ins = db.prepare('INSERT INTO patients (id, mrn, full_name, first_name, phone, national_id) VALUES (?,?,?,?,?,?)');
db.transaction(() => {
    for (let i = 1; i <= N; i++) {
        const pinfl = String(30000000000000 + (twinOf[i] || i));
        ins.run(i, 'P-' + i, 'Тестов ' + i, 'Имя' + i, '+99890' + String(1000000 + i), pinfl);
    }
})();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const data = await import('../data.js');

test('пары дублей за пределами первой тысячи карт помечаются так же, как пара в начале', async () => {
    const ids = await data.findAllDuplicatePatientIds();
    assert.ok(ids.has(1) && ids.has(2), 'пара в начале базы');
    assert.ok(ids.has(5000) && ids.has(5001), 'пара на стыке страниц');
    assert.ok(ids.has(N - 1) && ids.has(N), 'пара в конце базы (раньше — нет)');
    assert.equal(ids.size, 6, 'и больше никого');
});
