// PAYROLL_V1 — «Настройки → Зарплата врачей»: «Все врачи» и «Выбранные врачи».
//
// Экран не сохранял ничего. Он спрашивал у сервера services.default_doctor_percent
// — такой колонки нет (её нет ни в базе, ни в schema-registry), и /api/db отвечал
// 400 «unknown column»: список услуг приходил пустым, выбрать было нечего. Запись
// той же колонки тоже отказывала, а доли врачей он писал через /api/db users,
// куда запись закрыта всем (правят сотрудника только через /api/users), да ещё
// ключом `percentage`, который сервер читает лишь тогда, когда нет `pct`.
//
// Тест гоняет экран против НАСТОЯЩИХ маршрутов /api/db и /api/users (роутеры
// вызываются напрямую, без сети) на базе в памяти и смотрит, что легло в базу.
// Заглушка DOM — как в fx-window.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { dbRoutes } from '../../../../server/routes/db.js';
import { userRoutes } from '../../../../server/routes/users.js';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChild(n, o) { const i = this.children.indexOf(o); if (i > -1) { this.children[i] = n; n.parentNode = this; o.parentNode = null; } return o; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() {
        const s = this;
        return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
    }
    get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', {
            set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
            get() { return ''; },
        });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null };
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// ---- сервер: настоящие роутеры на базе в памяти -------------------------------------
const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
let db;
const S = {};
function seed() {
    db = openDb(':memory:'); migrate(db);
    db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
    for (const [k, name] of [['cons', 'Тестовая консультация'], ['echo', 'Тестовое УЗИ'], ['lab', 'Тестовый анализ']]) {
        S[k] = db.prepare('INSERT INTO services (name, price, active) VALUES (?, 100000, 1) RETURNING id').get(name).id;
    }
    const doc = db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, staff_type, service_rates)
                            VALUES (?, ?, 'x', ?, 'doctor', 1, 'doctor', ?)`);
    doc.run(7, 'd7', 'Врачев Первый', JSON.stringify([
        { service_id: S.cons, pct: 30, branches: [] },
        { service_id: S.echo, pct: 10, fix: 5000, branches: [] },
    ]));
    doc.run(8, 'd8', 'Врачев Второй', JSON.stringify([{ service_id: S.cons, pct: 25, branches: [], price: 90000 }]));
    doc.run(9, 'd9', 'Врачев Третий', '');
}
const rates = (id) => JSON.parse(db.prepare('SELECT service_rates FROM users WHERE id = ?').get(id).service_rates || '[]');

function callRouter(router, method, url, body) {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body, user: ADMIN, headers: {}, sessionId: 'test' };
        const res = {
            statusCode: 200,
            set() { return this; },
            status(c) { this.statusCode = c; return this; },
            json(o) { resolve({ status: this.statusCode, json: o }); return this; },
        };
        router(req, res, (err) => reject(err || new Error('маршрут не найден: ' + method + ' ' + url)));
    });
}
const calls = [];
// failOn['/api/users/8'] = 'текст' — этот PATCH сервер отвергнет (сбой посреди «Применить»).
const failOn = {};
// beforePatch — что случится в базе прямо перед PATCH (правка карточки в другом окне).
let beforePatch = null;
globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    const u = String(url);
    calls.push([opts.method || 'GET', u, body]);
    if (opts.method === 'PATCH' && failOn[u]) {
        return { ok: false, status: 500, json: async () => ({ error: { message: failOn[u] } }), headers: { getSetCookie: () => [] } };
    }
    let r;
    if (u === '/api/db') r = await callRouter(dbRoutes(db), 'POST', '/', body);
    else if (u.startsWith('/api/users')) r = await callRouter(userRoutes(db), opts.method || 'GET', u.slice('/api/users'.length) || '/', body);
    else throw new Error('нет такого адреса в тесте: ' + u);
    return { ok: r.status < 400, status: r.status, json: async () => r.json, headers: { getSetCookie: () => [] } };
};

const { renderDoctorPay } = await import('../views/doctor-pay.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 2)); };
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const tick = (root, label) => {
    const lab = all(root).find((n) => n.tagName === 'LABEL' && flat(textOf(n)).startsWith(label));
    assert.ok(lab, 'нет строки «' + label + '» на экране: ' + flat(textOf(root)));
    const cb = all(lab).find((n) => n.tagName === 'INPUT');
    cb.checked = true; fire(cb, 'change');
};
const pct = (root, v) => { const i = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'number'); i.value = v; };
const svcRow = (root, name) => all(root).find((n) => n.tagName === 'LABEL' && flat(textOf(n)).startsWith(name));
const apply = (root) => fire(all(root).find((n) => n.tagName === 'BUTTON' && /Применить долю/.test(textOf(n))), 'click');

async function screen() {
    seed();
    calls.length = 0;
    const root = mkEl('div');
    await renderDoctorPay(root);
    return root;
}

// Почему старый экран не мог сохранить ничего: все три его запроса сервер отвергает.
test('сервер отвергает то, что слал старый экран', async () => {
    seed();
    const ask = (body) => callRouter(dbRoutes(db), 'POST', '/', body);
    const sel = await ask({ table: 'services', op: 'select', columns: 'id, name, default_doctor_percent, active' });
    assert.deepEqual([sel.status, sel.json.error.message], [400, 'unknown column']);
    const upd = await ask({ table: 'services', op: 'update', values: { default_doctor_percent: 30 }, filters: [{ col: 'id', op: 'in', val: [S.cons] }] });
    assert.equal(upd.status, 400);
    const usr = await ask({ table: 'users', op: 'update', values: { service_rates: [] }, filters: [{ col: 'id', op: 'eq', val: 7 }] });
    assert.equal(usr.status, 403, 'сотрудника через /api/db не правит никто');
});

test('экран загружает услуги: колонки default_doctor_percent он больше не спрашивает', async () => {
    const root = await screen();
    const t = flat(textOf(root));
    for (const name of ['Тестовая консультация', 'Тестовое УЗИ', 'Тестовый анализ']) assert.ok(t.includes(name), 'нет услуги ' + name + ': ' + t);
    assert.ok(!t.includes('Нет услуг.'));
    // у услуги видно, сколько врачей её выполняют и их доли
    assert.match(flat(textOf(all(root).find((n) => n.tagName === 'LABEL' && flat(textOf(n)).startsWith('Тестовая консультация')))), /врачей: 2 · 25–30%/);
    assert.ok(!JSON.stringify(calls).includes('default_doctor_percent'));
});

test('«Все врачи»: доля ложится всем, у кого услуга в карточке; фикс за услугу не трогается, своя цена остаётся', async () => {
    const root = await screen();
    tick(root, 'Тестовая консультация');
    tick(root, 'Тестовое УЗИ');
    pct(root, '40');
    apply(root);
    await settle();
    assert.ok(lastToast(), 'тост есть');
    assert.equal(lastToast().dataset.kind, 'ok', 'отказ: ' + lastToast().textContent);
    assert.deepEqual(rates(7), [
        { service_id: S.cons, pct: 40, branches: [] },
        { service_id: S.echo, pct: 10, fix: 5000, branches: [] },
    ], 'фиксированная ставка за УЗИ осталась как была');
    assert.deepEqual(rates(8), [{ service_id: S.cons, pct: 40, branches: [], price: 90000 }]);
    assert.deepEqual(rates(9), [], 'у кого услуги в карточке нет — тому её не добавили');
    assert.equal(lastToast().textContent, 'Доля 40% задана: услуг — 2, врачей — 2. Фиксированные ставки за услугу не тронуты — врачей: 1.');
    // запись — через /api/users (там проверка ставок), не через /api/db users
    const writes = calls.filter(([m]) => m === 'PATCH').map(([, u]) => u).sort();
    assert.deepEqual(writes, ['/api/users/7', '/api/users/8']);
    // список перерисован свежими долями
    assert.match(flat(textOf(svcRow(root, 'Тестовая консультация'))), /врачей: 2 · 40%$/);
});

test('сводка услуги: фикс — отдельно, «фикс: N врачей», а не 0%', async () => {
    const root = await screen();
    assert.match(flat(textOf(svcRow(root, 'Тестовое УЗИ'))), /Тестовое УЗИ фикс: 1 врачей$/);
    assert.match(flat(textOf(svcRow(root, 'Тестовый анализ'))), /врачей нет$/);
});

test('перед записью доли карточка врача перечитывается: правка в другом окне не откатывается', async () => {
    const root = await screen();
    tick(root, 'Тестовая консультация');
    pct(root, '35');
    // после загрузки экрана врачу 8 в карточку добавили анализ
    db.prepare('UPDATE users SET service_rates = ? WHERE id = 8').run(JSON.stringify([
        { service_id: S.cons, pct: 25, branches: [], price: 90000 }, { service_id: S.lab, pct: 12, branches: [] }]));
    apply(root);
    await settle();
    assert.equal(lastToast().dataset.kind, 'ok', lastToast().textContent);
    assert.deepEqual(rates(8), [{ service_id: S.cons, pct: 35, branches: [], price: 90000 }, { service_id: S.lab, pct: 12, branches: [] }]);
});

test('сбой посреди «Применить»: «Применено к 1 из 2» и список перерисован', async () => {
    const root = await screen();
    tick(root, 'Тестовая консультация');
    pct(root, '45');
    failOn['/api/users/7'] = 'Сервер занят';   // врачи идут по имени: «Второй» (8) записан, «Первый» (7) — сбой
    try {
        apply(root);
        await settle();
    } finally { delete failOn['/api/users/7']; }
    assert.equal(lastToast().dataset.kind, 'fail');
    assert.equal(lastToast().textContent, 'Применено к 1 из 2 — Сервер занят');
    assert.deepEqual(rates(8), [{ service_id: S.cons, pct: 45, branches: [], price: 90000 }]);
    assert.deepEqual(rates(7)[0], { service_id: S.cons, pct: 30, branches: [] }, 'после сбоя дальше не пишет');
    assert.match(flat(textOf(svcRow(root, 'Тестовая консультация'))), /врачей: 2 · 30–45%$/, 'на экране — то, что записано');
});

test('ставка в «Ставки врачей» по услуге — предупреждение: она действует, пока её не изменить там', async () => {
    const root = await screen();
    db.prepare('INSERT INTO doctor_rates (doctor_id, service_id, percent, active) VALUES (7, ?, 50, 1)').run(S.cons);
    db.prepare('INSERT INTO doctor_rates (doctor_id, service_id, percent, active) VALUES (8, ?, 20, 0)').run(S.cons);   // выключена
    tick(root, 'Тестовая консультация');
    pct(root, '30');
    apply(root);
    await settle();
    assert.equal(lastToast().dataset.kind, 'warn');
    assert.equal(lastToast().textContent,
        'Доля 30% задана: услуг — 1, врачей — 2. У 1 врачей есть ставка в «Ставки врачей» — она действует, пока её не изменить там.');
});

test('доля больше 100% и пустой выбор — отказ на экране, без записи', async () => {
    let root = await screen();
    tick(root, 'Тестовая консультация');
    pct(root, '101');
    apply(root);
    await settle();
    assert.equal(lastToast().textContent, 'Доля врача — от 0 до 100%.');
    assert.equal(calls.filter(([m]) => m === 'PATCH').length, 0);

    root = await screen();
    tick(root, 'Тестовый анализ');
    pct(root, '20');
    apply(root);
    await settle();
    assert.equal(lastToast().textContent, 'Ни у одного врача эти услуги не указаны в карточке.');
    assert.equal(calls.filter(([m]) => m === 'PATCH').length, 0);
});

test('«Выбранные врачи»: доля только им; услуги, которой у врача нет, — добавляется', async () => {
    const root = await screen();
    tick(root, 'Тестовая консультация');
    tick(root, 'Тестовый анализ');
    pct(root, '15');
    const radio = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'radio' && n.attrs.value === 'selected');
    radio.checked = true; fire(radio, 'change');
    tick(root, 'Врачев Третий');
    tick(root, 'Врачев Первый');
    apply(root);
    await settle();
    assert.equal(lastToast().dataset.kind, 'ok', 'отказ: ' + lastToast().textContent);
    assert.deepEqual(rates(9), [
        { service_id: S.cons, pct: 15, branches: [] },
        { service_id: S.lab, pct: 15, branches: [] },
    ]);
    assert.deepEqual(rates(7), [
        { service_id: S.cons, pct: 15, branches: [] },
        { service_id: S.echo, pct: 10, fix: 5000, branches: [] },
        { service_id: S.lab, pct: 15, branches: [] },
    ]);
    assert.deepEqual(rates(8), [{ service_id: S.cons, pct: 25, branches: [], price: 90000 }], 'не выбранного врача не тронули');
});
