// CASHIER_I18N_V1 (ревью cashier-9) — основные надписи кассы переведены на en и uz, а в
// русском экране нет английских слов: шапка смены писала «· 5 transactions», строка
// счёта — « +2 more». Плитки, окно «Внести / Изъять», его сообщения, строки X-отчёта,
// отказ «X-отчёта» и колонки «Отчёта кассира» — по-английски и по-узбекски.
// Заглушка DOM — как в cash-deposit-desk.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..', '..');
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

const DESK = 'public/js/admin/views/cashier-desk.js';
const REP = 'server/services/rpc/cashier-report.js';

// Надпись → файлы, где она стоит буква в букву.
const WHERE = {
    'Внести наличные': [DESK],
    'Изъять наличные': [DESK],
    'Наличные внесены': [DESK],
    'Наличные изъяты': [DESK],
    'Не удалось выполнить операцию.': [DESK],
    'Другой день': [DESK],
    'Старт смены': [DESK],
    'Оплачено счетов': [DESK],
    'Приход наличных': [DESK],
    'Расход наличных': [DESK],
    'Оплата картой': [DESK],
    'Внесения': [DESK],
    'Изъятия': [DESK],
    'Всего оплат ({n} платеж.)': [DESK],
    'Не удалось получить отчёт.': [DESK],
    'Смена {no} · открыта {at} · {n} платеж.': [DESK],
    '{n} платеж.': [DESK],
    '+{n} ещё': [DESK],
    'Тип расхода': [REP],
    'На что': [REP],
    'Поступление': [REP],
};
const NEW = Object.keys(WHERE);
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('надписи кассы переведены', () => {
    for (const s of NEW) {
        assert.ok(STRINGS[s], 'нет строки: ' + s);
        assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
        assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
        assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
    }
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
    for (const s of NEW) {
        assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
        assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
    }
});

test('каждый ключ определён в словаре один раз', () => {
    for (const s of NEW) {
        const n = source.split(JSON.stringify(s) + ':').length - 1;
        assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
    }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
    for (const s of NEW) {
        const uz = STRINGS[s].uz;
        assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
        assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
    }
});

test('надписи стоят в коде буква в букву', () => {
    for (const s of NEW) {
        for (const file of WHERE[s]) {
            const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
            assert.ok(src.includes("'" + s + "'"), file + ': нет надписи ' + s);
        }
    }
});

// ---- экраны -----------------------------------------------------------------------------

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

const calls = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write() {}, close() {} } }),
    dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const replies = {};
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const v = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
    if (v && 'refuse' in v) {
        return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: v.refuse } }), headers: { getSetCookie: () => [] } };
    }
    const data = v ?? (name === '/api/db' ? [] : { rows: [] });
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const desk = await import('../views/cashier-desk.js');
const hub = await import('../views/reports-hub.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && flat(textOf(n)) === t);
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
async function inLang(code, fn) {
    setLang(code);
    try { return await fn(); } finally { setLang('ru'); }
}

const SUMMARY = {
    shift: { id: 12, opened_at: new Date().toISOString(), opening_float: 50000 },
    totals: { cash: 400000, card: 30000, acquiring: 0, total: 430000, count: 5 },
    cash_in: 10000, cash_out: 20000, change_uzs: 0, expected_drawer: 440000, expected_usd: 0,
    cashier_name: 'Kassir Test',
};
const bannerLine = (banner) => flat(textOf(all(banner).find((n) => n.tagName === 'DIV'
    && n.children.some((c) => c.tagName === '#TEXT' && /CASHIER\/00012/.test(c._text)))));

test('шапка смены: в русском — «5 платеж.», без английского «transactions»', () => {
    const t = bannerLine(desk.__test_shiftBanner(mkEl('div'), SUMMARY));
    assert.ok(!/transactions/.test(t), t);
    assert.match(t, /^Смена CASHIER\/00012 · открыта .+ · 5 платеж\.$/);
});

test('шапка смены по-английски и по-узбекски: строка смены и «Другой день»', () => inLang('en', () => {
    const banner = desk.__test_shiftBanner(mkEl('div'), SUMMARY);
    assert.match(bannerLine(banner), /^Shift CASHIER\/00012 · opened .+ · 5 payments$/);
    assert.ok(btn(banner, 'Another day'), 'кнопка «Другой день»');
    setLang('uz');
    const uz = desk.__test_shiftBanner(mkEl('div'), SUMMARY);
    assert.match(bannerLine(uz), /^Smena CASHIER\/00012 · .+ · 5 ta toʻlov$/);
    assert.ok(btn(uz, 'Boshqa kun'));
}));

test('плитки кассы по-английски', () => inLang('en', () => {
    const t = flat(textOf(desk.__test_kpiTiles(SUMMARY)));
    for (const p of ['Opening float', 'Invoices paid', '5 payments', 'Cash in', 'Card payments', 'Cash out']) {
        assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
    }
    assert.ok(!/[А-Яа-яЁё]/.test(t), 'русское в плитках: ' + t);
}));

const INV = {
    id: 9, invoice_number: 'INV-26-00009', status: 'issued', patient_name: 'Testov Test', mrn: 'MRN-1',
    first_item: 'Consult', items_count: 3, subtotal: 100000, discount_amount: 0,
    total_amount: 100000, paid_amount: 0, created_at: '2026-12-24T08:00:00Z', methods: '',
};
const svcCell = (row) => flat(textOf(row.children[1]));

test('строка счёта: «+2 ещё», не «+2 more»; по-английски — «+2 more», по-узбекски — «yana 2 ta»', async () => {
    assert.equal(svcCell(desk.__test_invoiceRow(INV, mkEl('div'))), 'Consult +2 ещё');
    await inLang('en', () => assert.equal(svcCell(desk.__test_invoiceRow(INV, mkEl('div'))), 'Consult +2 more'));
    await inLang('uz', () => assert.equal(svcCell(desk.__test_invoiceRow(INV, mkEl('div'))), 'Consult yana 2 ta'));
    assert.equal(svcCell(desk.__test_invoiceRow({ ...INV, items_count: 1 }, mkEl('div'))), 'Consult');
});

const CATS = { in: [{ id: 5, name: 'Sponsor', internal: false }], out: [{ id: 20, name: 'Supplies', internal: false }] };
async function moveIn(kind, label, refuse) {
    desk.__test_tillCategories.set(CATS);
    desk.__test_moveModal(mkEl('div'), kind);
    const root = document.body.children.at(-1);
    all(root).find((n) => n.tagName === 'SELECT').value = kind === 'in' ? '5' : '20';
    all(root).find((n) => n.tagName === 'INPUT').value = '5000';
    if (refuse != null) replies.cash_move = { refuse }; else replies.cash_move = { movement: { id: 1 } };
    calls.length = 0;
    fire(btn(root, label), 'click'); await tick(10);
    return root;
}
const title = (root) => flat(textOf(all(root).find((n) => n.tagName === 'H2')));

test('окно «Внести / Изъять» по-английски: заголовок и сообщения', () => inLang('en', async () => {
    let root = await moveIn('in', 'Add');
    assert.equal(title(root), 'Add cash');
    assert.ok(calls.some(([n]) => n === 'cash_move'));
    assert.equal(lastToast().textContent, 'Cash added');
    root = await moveIn('out', 'Withdraw');
    assert.equal(title(root), 'Withdraw cash');
    assert.equal(lastToast().textContent, 'Cash withdrawn');
    await moveIn('out', 'Withdraw', '');
    assert.equal(lastToast().textContent, 'The operation could not be completed.');
}));

test('окно «Внести / Изъять» по-узбекски', () => inLang('uz', async () => {
    const root = await moveIn('in', 'Kiritish');
    assert.equal(title(root), 'Naqd pul kiritish');
    assert.equal(lastToast().textContent, 'Naqd pul kiritildi');
}));

const REPORT = {
    shift: { id: 3, opened_at: '2026-12-24T08:00:00', opening_float: 50000 },
    totals: { cash: 400000, card: 0, transfer: 0, acquiring: 0, usd: 0, total: 400000, count: 2 },
    cash_in: 30000, cash_out: 10000, expected_drawer: 470000,
    usd_received: 0, change_uzs: 0, usd_in: 0, usd_out: 0, expected_usd: 0,
    cashier_name: 'Kassir', payments: [], movements: [],
};

test('X-отчёт по-английски: старт смены, всего оплат, внесения и изъятия', () => inLang('en', async () => {
    replies.shift_report = REPORT;
    desk.__test_xReportModal();
    await tick(); await tick();
    const t = flat(textOf(document.body.children.at(-1)));
    for (const p of ['Opening float 50 000', 'Total payments (2) 400 000', 'Cash-ins 30 000', 'Withdrawals 10 000']) {
        assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
    }
}));

test('X-отчёт: отказ сервера показан на языке экрана', () => inLang('en', async () => {
    replies.shift_report = { refuse: '' };
    const modals = () => document.body.children.filter((n) => n.className === 'modal').length;
    const before = modals();
    desk.__test_xReportModal();
    await tick(); await tick();
    assert.equal(lastToast().textContent, 'Could not get the report.');
    assert.equal(modals(), before, 'окна отчёта нет');
}));

test('«Отчёт кассира» по-английски: колонки расходов «На что» и «Тип расхода»', () => inLang('en', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, {
        kpi: { income: 0, expense: 1000, net: -1000, income_usd: 0, expense_usd: 0, expense_usd_unrated: 0 },
        income: { columns: ['Дата', 'Сумма'], rows: [], total: 0 },
        expense: { columns: ['Дата', 'На что', 'Тип расхода', 'Сумма'], rows: [['24.12.2026 10:00', 'Paper', 'Supplies', 1000]], total: 1000 },
    }, '');
    const heads = all(el).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n))).filter(Boolean);
    assert.ok(heads.includes('Purpose') && heads.includes('Expense type'), heads.join(' | '));
}));
