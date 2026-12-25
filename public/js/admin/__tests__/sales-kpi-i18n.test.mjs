// SALES_KPI_I18N_V1 (ревью finance-2) — «Отчёты → KPI менеджеров» по-английски и по-узбекски.
// Заголовок и фильтры были переведены, а колонки таблицы (их шлёт сервер, sales-kpi.js),
// строка «(без автора)», отказ «Раздел «Отчёты» вам не выдан.», шапка Excel и тосты
// «Файл скачан» / «Не удалось скачать» оставались русскими: ключей не было, а toast()
// не переводит сам.
// Отчёт — НАСТОЯЩИЙ ответ RPC sales_kpi_report на базе в памяти; экран — sales-kpi-report.js
// на заглушке DOM (как в cashier-desk-i18n.test.mjs). Вместо vendor xlsx подставлен
// модуль-заглушка (registerHooks), чтобы видеть, что уходит в файл, и не писать файл.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { STRINGS } from '../i18n-strings.js';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { salesKpiReport } from '../../../../server/services/rpc/sales-kpi.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

// ---- настоящий отчёт ----------------------------------------------------------------------
const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const NURSE = { id: 3, role: 'nurse', extra_roles: [] };
const FROM = '2025-01-01';
const TO = '2025-01-31';

function seed() {
    const db = openDb(':memory:'); migrate(db);
    db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent)
                VALUES (1,'boss','x','Тест Админ','admin','',0)`).run();
    db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent)
                VALUES (2,'mgr','x','Тест Менеджер','registrar','percentage',5)`).run();
    db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role)
                VALUES (3,'nurse','x','Тест Сестра','nurse')`).run();
    db.prepare(`INSERT INTO patients (id, full_name, mrn, created_by, created_at)
                VALUES (101,'Пациент Тестовый','P-101',2,'2025-01-05T10:00:00Z')`).run();
    db.prepare(`INSERT INTO patients (id, full_name, mrn, created_by, created_at)
                VALUES (102,'Пациент Безавторов','P-102',NULL,'2025-01-06T10:00:00Z')`).run();
    const inv = db.prepare(`INSERT INTO invoices (id, invoice_number, patient_id, branch_id, subtotal, total_amount, paid_amount, status, created_by, created_at)
                            VALUES (?, ?, ?, 1, 0, 0, 0, 'paid', 2, '2025-01-07T00:00:00Z')`);
    const pay = db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at) VALUES (?, ?, 'cash', 1, ?)`);
    inv.run(1, 'INV-1', 101); pay.run(1, 200000, '2025-01-10T10:00:00Z');
    inv.run(2, 'INV-2', 102); pay.run(2, 50000, '2025-01-11T10:00:00Z');
    return db;
}

const db = seed();
const REPORT = salesKpiReport(db, { from: FROM, to: TO }, ADMIN);
let DENIED = '';
try { salesKpiReport(db, { from: FROM, to: TO }, NURSE); } catch (e) { DENIED = e.message; }
const NO_AUTHOR = REPORT.rows.at(-1)[0];

test('отчёт как его шлёт сервер: строка «(без автора)» последняя, медсестре — отказ', () => {
    assert.equal(NO_AUTHOR, '(без автора)');
    assert.equal(REPORT.rows[0][0], 'Тест Менеджер');
    assert.equal(DENIED, 'Раздел «Отчёты» вам не выдан.');
});

// ---- словарь --------------------------------------------------------------------------------
const KEYS = [...REPORT.columns, NO_AUTHOR, DENIED];
const NEUTRAL = new Set(['KPI, %']);   // одинаково на всех трёх языках
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('колонки отчёта, «(без автора)» и отказ есть в словаре на en и uz', () => {
    for (const s of KEYS) {
        assert.ok(STRINGS[s], 'нет строки: ' + s);
        assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
        assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
        if (!NEUTRAL.has(s)) assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
        assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
        assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
    }
});

test('каждый ключ определён в словаре один раз', () => {
    for (const s of KEYS) {
        const n = source.split(JSON.stringify(s) + ':').length - 1;
        assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
    }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа (и у «KPI к выплате»)', () => {
    for (const s of KEYS) {
        const uz = STRINGS[s].uz;
        assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
        assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
    }
});

// ---- экран ----------------------------------------------------------------------------------
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    remove() { this.removed = true; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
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
    if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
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
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null, dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Ответ сервера: настоящий отчёт или отказ 403 с его настоящим текстом.
let deny = false;
globalThis.fetch = async (url) => {
    const name = String(url).split('/api/rpc/')[1];
    if (name !== 'sales_kpi_report') throw new Error('нет такого адреса в тесте: ' + url);
    if (deny) return { ok: false, status: 403, json: async () => ({ error: { code: 'forbidden', message: DENIED } }), headers: { getSetCookie: () => [] } };
    return { ok: true, json: async () => ({ data: REPORT }), headers: { getSetCookie: () => [] } };
};

// vendor xlsx → заглушка: запоминает таблицу, «пишет» файл или падает с заданной ошибкой.
const xlsx = { aoa: null, file: null, fail: null };
globalThis.__salesKpiXlsx = xlsx;
const FAKE_XLSX = 'data:text/javascript,' + encodeURIComponent(`
    const x = globalThis.__salesKpiXlsx;
    export const utils = {
        aoa_to_sheet(aoa) { x.aoa = aoa; return {}; },
        book_new() { return {}; },
        book_append_sheet() {},
    };
    export function writeFile(_wb, name) { if (x.fail) throw new Error(x.fail); x.file = name; }
`);
registerHooks({
    resolve(spec, context, next) {
        if (/\/vendor\/xlsx-0\.20\.3\.mjs$/.test(spec)) return { url: FAKE_XLSX, shortCircuit: true };
        return next(spec, context);
    },
});

const { setLang } = await import('../i18n.js');
const { renderSalesKpiReport } = await import('../views/sales-kpi-report.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
const heads = (root) => all(root).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n)));
const firstCells = (root) => all(root).filter((n) => n.tagName === 'TR')
    .map((tr) => tr.children.find((c) => c.tagName === 'TD')).filter(Boolean).map((td) => flat(textOf(td)));
const dlBtn = (root) => all(root).find((n) => n.tagName === 'BUTTON' && /Excel/.test(textOf(n)));
async function inLang(code, fn) {
    setLang(code);
    try { return await fn(); } finally { setLang('ru'); deny = false; xlsx.fail = null; }
}
async function screen() {
    const root = mkEl('div');
    await renderSalesKpiReport(root);
    return root;
}
const tr3 = (lang) => (s) => STRINGS[s][lang];

test('таблица по-английски: колонки и «(без автора)»; ФИО менеджера как есть', () => inLang('en', async () => {
    const root = await screen();
    assert.deepEqual(heads(root), REPORT.columns.map(tr3('en')));
    assert.equal(heads(root)[0], 'Manager');
    const cells = firstCells(root);
    assert.ok(cells.includes('Тест Менеджер'), cells.join(' | '));
    assert.equal(cells.at(-2), '(no author)', cells.join(' | '));
}));

test('таблица по-узбекски', () => inLang('uz', async () => {
    const root = await screen();
    assert.deepEqual(heads(root), REPORT.columns.map(tr3('uz')));
    for (const t of heads(root)) assert.ok(!/[А-Яа-яЁё]/.test(t), 'русское в шапке: ' + t);
    assert.ok(firstCells(root).includes(STRINGS[NO_AUTHOR].uz));
}));

test('по-русски шапка — как прислал сервер', async () => {
    const root = await screen();
    assert.deepEqual(heads(root), REPORT.columns);
    assert.ok(firstCells(root).includes('(без автора)'));
});

test('отказ 403 по-английски: и в тосте, и на экране', () => inLang('en', async () => {
    deny = true;
    const root = await screen();
    assert.equal(lastToast().textContent, 'The Reports section is not granted to you.');
    assert.equal(lastToast().dataset.kind, 'fail');
    assert.ok(flat(textOf(root)).includes('The Reports section is not granted to you.'), flat(textOf(root)));
}));

test('Excel по-английски: шапка, «(без автора)» и «Итого» переведены, итоги — под своими колонками', () => inLang('en', async () => {
    const root = await screen();
    xlsx.aoa = null;
    fire(dlBtn(root), 'click'); await tick();
    assert.equal(lastToast().textContent, 'File downloaded');
    assert.equal(lastToast().dataset.kind, 'ok');
    const [head, ...rest] = xlsx.aoa;
    assert.deepEqual(head, REPORT.columns.map(tr3('en')));
    const totals = rest.at(-1);
    const body = rest.slice(0, -1);
    assert.deepEqual(body.map((r) => r[0]), ['Тест Менеджер', '(no author)'], 'ФИО менеджера не переводится');
    assert.deepEqual(body.map((r) => r.slice(1)), REPORT.rows.map((r) => r.slice(1)), 'цифры строк — как прислал сервер');
    assert.equal(totals[0], 'Total');
    const at = (ruLabel) => totals[REPORT.columns.indexOf(ruLabel)];
    assert.equal(at('Получено денег (их пациенты)'), REPORT.totals.money);
    assert.equal(at('в т.ч. новые пациенты периода'), REPORT.totals.money_new);
    assert.equal(at('KPI к выплате'), REPORT.totals.kpi_amount);
    assert.equal(at('Заявок CRM'), '');
}));

test('Excel: ошибка записи — тост «Could not download: …» по-английски', () => inLang('en', async () => {
    const root = await screen();
    xlsx.fail = 'disk full';
    const logged = [];
    const origError = console.error;
    console.error = (...a) => logged.push(a);   // экран пишет сбой в консоль — здесь он ожидаем
    try { fire(dlBtn(root), 'click'); await tick(); } finally { console.error = origError; }
    assert.equal(logged.length, 1);
    assert.equal(lastToast().textContent, 'Could not download: disk full');
    assert.equal(lastToast().dataset.kind, 'fail');
}));

test('Excel по-узбекски: тост «Fayl yuklab olindi»', () => inLang('uz', async () => {
    const root = await screen();
    fire(dlBtn(root), 'click'); await tick();
    assert.equal(lastToast().textContent, STRINGS['Файл скачан'].uz);
    assert.deepEqual(xlsx.aoa[0], REPORT.columns.map(tr3('uz')));
}));

test('Excel по-русски: таблица как прислал сервер', async () => {
    const root = await screen();
    fire(dlBtn(root), 'click'); await tick();
    assert.equal(lastToast().textContent, 'Файл скачан');
    assert.deepEqual(xlsx.aoa[0], REPORT.columns);
    assert.equal(xlsx.aoa.at(-2)[0], '(без автора)');
    assert.equal(xlsx.aoa.at(-1)[0], 'Итого');
    assert.match(xlsx.file, /^KPI менеджеров 2025-01-01—2025-01-31\.xlsx$/);
});
