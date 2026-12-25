// EASYMED_REVIEW client-shell-1 — «Пациенты → Дубликаты → Объединить».
//
// mergePatients() (data.js) переписывал patient_id отдельными запросами /api/db.
// Реестр отказывал в каждой такой перезаписи, код шёл дальше, и удаление
// дубликата падало 409 «Эту запись уже используют другие записи…». Связи
// родственников к тому времени уже переехали: дубликат оставался со своими
// визитами и деньгами, а семья — у основной карты.
//
// Настоящий data.js против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { cashDeposit } from '../../../../server/services/rpc/deposits.js';
import { MERGE_FORBIDDEN, MERGE_VITALS_CLASH, MERGE_CONFLICT } from '../../../../server/services/rpc/patient-merge.js';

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
    easymed: { state: { user: { id: 1, role: 'admin' } } },
    dispatchEvent() {}, addEventListener() {},
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)');
u.run(1, 'admin', hashPassword('password1'), 'Админ Тестов', 'admin');
u.run(2, 'reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar');
u.run(3, 'kassa', hashPassword('password1'), 'Кассир Тестов', 'cashier');
const p = db.prepare('INSERT INTO patients (id, mrn, full_name, first_name, phone) VALUES (?,?,?,?,?)');
p.run(1, 'P-1', 'Вымышленов Азиз', 'Азиз', '+998900000001');
p.run(2, 'P-2', 'Вымышленов Азиз', 'Азиз', '+998900000001');
p.run(3, 'P-3', 'Вымышленова Дилноза', 'Дилноза', '+998900000001');
p.run(4, 'P-4', 'Придуманов Борис', 'Борис', '+998900000004');
p.run(5, 'P-5', 'Придуманов Борис', 'Борис', '+998900000004');
// У дубликата 2 — визит, депозит из кассы и связь с сестрой (карта 3).
const visit = db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (2, '2026-12-20T05:00:00Z', 'arrived')").run().lastInsertRowid;
cashDeposit(db, { patient_id: 2, amount: 500000, currency: 'UZS' }, { id: 3, role: 'cashier', full_name: 'Кассир Тестов' });
db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (2, 3, 'sibling')").run();
// У дубликата 5 — визит и связь с картой 3.
db.prepare("INSERT INTO visits (patient_id, visit_date, status) VALUES (5, '2026-12-21T05:00:00Z', 'arrived')").run();
db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (3, 5, 'other')").run();

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let cookie = '';
async function loginAs(username) {
    const res = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const data = await import('../data.js');
const links = () => db.prepare('SELECT patient_id_a a, patient_id_b b, relation_type t FROM patient_relationships ORDER BY a, b').all();
const exists = (id) => db.prepare('SELECT COUNT(*) n FROM patients WHERE id = ?').get(id).n === 1;

test('не администратор: отказ, и ничего не сдвинулось (раньше связи успевали переехать)', async () => {
    await loginAs('reg');
    const before = links();
    await assert.rejects(() => data.mergePatients({ primaryId: 4, duplicateIds: [5] }), (e) => e.message === MERGE_FORBIDDEN);
    assert.ok(exists(5), 'дубликат на месте');
    assert.deepEqual(links(), before, 'связь не переехала к основной карте');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM visits WHERE patient_id = 5').get().n, 1);
});

test('администратор объединяет дубликат с визитом, депозитом и связью — всё у основной карты', async () => {
    await loginAs('admin');
    const res = await data.mergePatients({ primaryId: 1, duplicateIds: [2] });
    assert.equal(res.duplicatesDeleted, 1);
    assert.ok(!exists(2), 'дубликат удалён');
    assert.equal(db.prepare('SELECT patient_id FROM visits WHERE id = ?').get(visit).patient_id, 1, 'визит у основной карты');
    assert.equal(db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM patient_deposits WHERE patient_id = 1 AND status = 'received'").get().s, 500000,
        'депозит у основной карты');
    assert.deepEqual(links().filter((l) => l.a === 1 || l.b === 1), [{ a: 1, b: 3, t: 'sibling' }]);
    assert.ok(res.tablesUpdated.includes('visits'));
});

// Отказы сервера показывает тост «Пациентов» (patients.js) через tr(): каждый — в словаре.
test('ответы слияния переведены на en и uz', async () => {
    const { STRINGS } = await import('../i18n-strings.js?v=fin2');
    for (const key of ['Не удалось объединить:', MERGE_FORBIDDEN, MERGE_VITALS_CLASH, MERGE_CONFLICT, 'Пациент не найден.']) {
        const e = STRINGS[key];
        assert.ok(e && e.en && e.uz, 'нет перевода: ' + key);
        assert.doesNotMatch(e.uz, /'/, 'узбекский — с ʻ и ʼ: ' + key);
        assert.doesNotMatch(e.uz, /[А-Яа-яЁё]/, 'узбекский — латиницей: ' + key);
    }
});
