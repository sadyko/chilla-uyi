// RECEIPT_PAID_DEBT_V1 (cashier-4) — чек по частичной оплате или в долг.
//
// Счёт 500 000, пациент отдал 100 000, остальное оставили долгом. Чек печатал
// «ИТОГО 500 000 сум · Наличные 500 000»: строка способа брала сумму чека, а не
// принятые деньги, и у пациента на руках была бумага «ничего не должен». Теперь
// строка способа — сколько принято, ниже — «Остаток долга». Чеков несколько (по
// талонам) — принятое делится между ними пропорционально их сумме, как скидка, и
// сходится со счётом до сума. Оплачено всё — чек прежний.
//
// METHOD_RU_WALLET_V1 (cashier-5) — у кассы своя копия подписей способов без
// «Кошелёк»: оплата с депозита печаталась на чеке как «wallet». Теперь подписи —
// общие (shared/payment-methods.js), с «Кошелёк».
//
// Печать идёт через настоящий printableSheet → window.open: ловим то, что в окно
// записали. Заглушка документа — как в pay-modal-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';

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
    click() { for (const fn of this._l.click || []) fn({ currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
    querySelector() { return null; }
    remove() {}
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
const printed = [];
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write(h) { printed.push(h); }, close() {} } }),
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

let tables = { invoice_items: [], visit_services: [], payments: [] };
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    let data = { rows: [] };
    if (name === '/api/db') data = tables[body.table] || [];
    if (name === 'record_payment' || name === 'record_payment_split') data = { invoice: { id: 7 } };
    if (name === 'mark_invoice_debt') data = { invoice: { id: 7 } };
    if (name === 'deposit_balance') data = { balance: 0 };
    if (name === 'issue_queue_numbers') data = [];
    if (name === 'fx_rate_for') data = { day: '2026-12-24', rate: null, stale: false };
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const desk = await import('../views/cashier-desk.js');
const { printInvoiceCheck, paidByTicket } = await import('../views/receipt-print.js');
const { buildSheetHtml } = await import('../../shared/doc-render.js');
const { STRINGS } = await import('../i18n-strings.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === t);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const type = (el, v) => { el.value = v; fire(el, 'input'); };
// Текст чека без разметки: «ИТОГО 500 000 сум Наличные 100 000 Остаток долга 400 000».
const plain = (html) => String(html).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
const tail = (html) => (plain(html).match(/ИТОГО .*?(?= Спасибо)/g) || []);

const ONE = [{ id: 10, description: 'УЗИ', quantity: 1, unit_price: 500000, total: 500000 }];
const INV = { id: 7, invoice_number: 'INV-26-00007', patient_id: 10, patient_name: 'Тестов Тест',
    subtotal: 500000, discount_amount: 0, total_amount: 500000, paid_amount: 0, status: 'unpaid', methods: '' };

async function printedAfter(fn) {
    printed.length = 0;
    await fn();
    for (let i = 0; i < 12; i++) await tick();
    return printed.join('\n');
}

test('«Оставить как долг»: принято 100 000 из 500 000 — чек называет 100 000 и остаток долга 400 000', async () => {
    tables = { invoice_items: ONE, visit_services: [], payments: [] };
    const html = await printedAfter(async () => {
        desk.__test_payModal(mkEl('div'), { ...INV }, 500000);
        await tick(); await tick();
        const root = document.body.children.at(-1);
        const amt = all(root).find((n) => n.tagName === 'INPUT' && Object.values(n.attrs).includes('Сумма'));
        type(amt, '100 000');
        fire(btn(root, 'Оставить как долг'), 'click');
    });
    assert.ok(calls.some(([n]) => n === 'mark_invoice_debt'), 'долг оформлен');
    assert.deepEqual(tail(html), ['ИТОГО 500 000 сум Наличные 100 000 Остаток долга 400 000']);
});

test('«Печать чека» по счёту в долг: те же 100 000 и остаток 400 000', async () => {
    tables = { invoice_items: ONE, visit_services: [], payments: [{ method: 'cash', amount: 100000 }] };
    const html = await printedAfter(() => desk.__test_reprintCheck({ ...INV, paid_amount: 100000, status: 'debt', methods: 'cash' }));
    assert.deepEqual(tail(html), ['ИТОГО 500 000 сум Наличные 100 000 Остаток долга 400 000']);
});

test('два талона: принятое делится по чекам пропорционально, сумма чеков — ровно счёт', async () => {
    tables = {
        invoice_items: [
            { id: 1, description: 'Приём', quantity: 1, unit_price: 200000, total: 200000 },
            { id: 2, description: 'Анализ', quantity: 1, unit_price: 300000, total: 300000 },
        ],
        visit_services: [
            { id: 11, invoice_item_id: 1, queue_key: 'doc', services: { name: 'Приём' } },
            { id: 12, invoice_item_id: 2, queue_key: 'lab', services: { name: 'Анализ' } },
        ],
        payments: [{ method: 'cash', amount: 100000 }],
    };
    const saved = globalThis.fetch;
    globalThis.fetch = async (url, opts) => (String(url).endsWith('/issue_queue_numbers')
        ? { ok: true, json: async () => ({ data: [
            { visit_service_id: 11, label: 'A', number: 1, queue_key: 'doc' },
            { visit_service_id: 12, label: 'B', number: 2, queue_key: 'lab' }] }), headers: { getSetCookie: () => [] } }
        : saved(url, opts));
    try {
        const html = await printedAfter(() => desk.__test_reprintCheck({ ...INV, paid_amount: 100000, status: 'debt', methods: 'cash' }));
        assert.deepEqual(tail(html), [
            'ИТОГО 200 000 сум Наличные 40 000 Остаток долга 160 000',
            'ИТОГО 300 000 сум Наличные 60 000 Остаток долга 240 000',
        ]);
    } finally { globalThis.fetch = saved; }
});

test('оплачено всё — чек прежний: способ на сумму чека, строки долга нет', async () => {
    tables = { invoice_items: ONE, visit_services: [], payments: [{ method: 'cash', amount: 500000 }] };
    const html = await printedAfter(() => desk.__test_reprintCheck({ ...INV, paid_amount: 500000, status: 'paid', methods: 'cash' }));
    assert.deepEqual(tail(html), ['ИТОГО 500 000 сум Наличные 500 000']);
    assert.doesNotMatch(html, /Остаток долга/);
});

test('перепечатка из карточки пациента (printInvoiceCheck): долг — те же строки', async () => {
    const q = (rows) => {
        const b = { select: () => b, eq: () => b, in: () => b,
            single: async () => ({ data: Array.isArray(rows) ? rows[0] : rows, error: null }),
            then: (res) => res({ data: rows, error: null }) };
        return b;
    };
    const db = {
        invoices: { id: 1, invoice_number: 'INV-1', subtotal: 500000, discount_amount: 0, total_amount: 500000, paid_amount: 100000, status: 'debt', patient_id: 1 },
        invoice_items: ONE, patients: { full_name: 'Тестов Тест', mrn: '1' },
        payments: [{ method: 'cash', amount: 100000 }], visit_services: [],
    };
    let sheet = null;
    const res = await printInvoiceCheck({ supabase: { from: (t) => q(db[t]), rpc: async () => ({ data: [], error: null }) },
        printableSheet: (s) => { sheet = s; }, invoiceId: 1 });
    assert.equal(res.ok, true);
    assert.equal(sheet.dataList[0].paid, 100000);
    const html = buildSheetHtml({ ...sheet, s: { clinicName: 'Novo Medics' } });
    assert.deepEqual(tail(html), ['ИТОГО 500 000 сум Наличные 100 000 Остаток долга 400 000']);
});

test('paidByTicket: целые сумы, доля не больше чека, сумма долей — ровно принятое; оплачено всё — null', () => {
    assert.deepEqual(paidByTicket([200000, 300000], 100000), [40000, 60000]);
    assert.deepEqual(paidByTicket([1, 1, 1], 2), [1, 1, 0]);
    const s = paidByTicket([100001, 33333, 7], 99999);
    assert.equal(s.reduce((a, b) => a + b, 0), 99999);
    s.forEach((v, i) => assert.ok(v >= 0 && v <= [100001, 33333, 7][i]));
    assert.deepEqual(paidByTicket([200000, 300000], 0), [0, 0]);
    assert.equal(paidByTicket([200000, 300000], 500000), null);
    assert.equal(paidByTicket([200000, 300000], 600000), null);
    assert.equal(paidByTicket([], 100), null);
});

test('чек без paid (образец, старые вызовы) — способ на сумму чека, как раньше', () => {
    const html = buildSheetHtml({ type: 'fiscal', s: { clinicName: 'Novo Medics' },
        data: { docNo: 'X-1', items: [{ name: 'УЗИ', qty: 1, price: 500000 }], subtotal: 500000, total: 500000, payMethod: 'Наличные' } });
    assert.deepEqual(tail(html), ['ИТОГО 500 000 сум Наличные 500 000']);
});

test('cashier-5: оплата с депозита — на чеке «Кошелёк», а не «wallet»', async () => {
    tables = { invoice_items: [{ id: 11, description: 'Приём', quantity: 1, unit_price: 150000, total: 150000 }], visit_services: [],
        payments: [{ method: 'wallet', amount: 150000 }] };
    const html = await printedAfter(() => desk.__test_reprintCheck({ ...INV, id: 8, subtotal: 150000, total_amount: 150000,
        paid_amount: 150000, status: 'paid', methods: 'wallet' }));
    assert.deepEqual(tail(html), ['ИТОГО 150 000 сум Кошелёк 150 000']);
    assert.doesNotMatch(plain(html), /wallet/);
});

test('cashier-5: «Кошелёк» переведён (en, uz)', () => {
    const e = STRINGS['Кошелёк'];
    assert.ok(e, 'нет ключа «Кошелёк»');
    assert.equal(e.en, 'Wallet');
    assert.equal(e.uz, 'Hamyon');
});
