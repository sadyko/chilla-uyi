// CASHIER_MONTHLY_V1 / USD_PAY_V1 — экран отчётов: «Касса за месяц» в списке,
// доллары в плитках «Отчёта кассира», колонки «$» и «Курс». Проверяется то, что
// видит владелец: пустая ячейка остаётся пустой, «нет курса» остаётся текстом,
// а «Итого» таблицы не складывает доллары и курс в сумы.

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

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


FakeNode.prototype.querySelector = function () { return { textContent: '' }; };   // кнопка «Сформировать» ищет внутри себя подпись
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
let monthlyReply = null;
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
    const name = String(url).split('/api/rpc/')[1] || String(url);
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    calls.push([name, body]);
    const data = name === 'cashier_monthly' ? monthlyReply : name === '/api/db' ? [] : {};
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };

const hub = await import('../views/reports-hub.js');
const src = fs.readFileSync(new URL('../views/reports-hub.js', import.meta.url), 'utf8');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ');

test('«Касса за месяц» — табличный отчёт со своим RPC', () => {
    const m = hub.REPORT_DEFS.find((d) => d.kind === 'cashier_monthly');
    assert.ok(m, 'нет отчёта cashier_monthly');
    assert.equal(m.rpc, 'cashier_monthly');
    assert.equal(m.mode, undefined, 'табличный: итоги и Excel даёт общая таблица');
    assert.equal(m.title, 'Касса за месяц');
});

const DATA = (kpiExtra = {}) => ({
    kpi: { income: 1200000, expense: 300000, net: 900000, income_usd: 100, expense_usd: 20, expense_usd_unrated: 0, ...kpiExtra },
    income: {
        columns: ['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир'],
        rows: [
            ['23.12.2026', 'Приём', 'Врач', 'Тестов', 'Доллары', 1200000, 100, 12000, 'INV-1', 'Кассир'],
            ['23.12.2026', 'Приём', 'Врач', 'Тестов', 'Наличные', 50000, '', '', 'INV-2', 'Кассир'],
        ],
        total: 1250000,
    },
    expense: {
        columns: ['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл'],
        rows: [['23.12.2026', 'Вода', 'Хоз', 0, 20, 'нет курса', 'Кассир']],
        total: 0,
    },
});

test('плитки «в т.ч. $» в отчёте кассира', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA(), '2026-12-01_2026-12-23');
    const t = textOf(el);
    assert.match(t, /Приход: в т\.ч\. \$/);
    assert.match(t, /Расход: в т\.ч\. \$/);
    assert.ok(all(el).some((n) => n._text === '$100'), 'доллары прихода');
    assert.ok(all(el).some((n) => n._text === '$20'), 'доллары расхода');
    assert.ok(!/без курса/.test(t), 'нет предупреждения, пока всё с курсом');
});

test('доллары расхода без курса видны на плитке', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA({ expense_usd_unrated: 20 }), '');
    assert.match(flat(textOf(el)), /\$20 без курса/);
});

test('пустые ячейки «$» и «Курс» остаются пустыми, «нет курса» — текстом', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA(), '');
    const rows = all(el).filter((n) => n.tagName === 'TR' && n.children.length === 10 && n.children[1].tagName === 'TD');
    assert.equal(rows.length, 2);
    const cells = (r) => r.children.map((c) => flat(textOf(c)).trim());
    assert.equal(cells(rows[0])[6], '100');
    assert.equal(cells(rows[0])[7], '12 000');
    assert.equal(cells(rows[1])[6], '', 'сумовая строка: «$» пусто, не «0»');
    assert.equal(cells(rows[1])[7], '');
    const exp = all(el).find((n) => n.tagName === 'TR' && n.children.length === 7 && n.children[1].tagName === 'TD');
    assert.equal(cells(exp)[5], 'нет курса', 'не NaN');
    assert.equal(rows[0].children[6].style.textAlign, 'right');
});

test('«Итого» стоит на «Сумма» и не берёт доллары и курс', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA(), '');
    const t = flat(textOf(el));
    assert.match(t, /1 250 000 UZS/, 'сумма — только «Сумма»');
    assert.ok(!/1 250 100|1 262 100|1 262 000/.test(t), 'доллары и курс не попали в сумы');
});

// «Касса за месяц» через настоящий построитель: доллары расхода без курса не должны
// прятаться за строкой «нет курса» в одной колонке — над таблицей стоит заметка.
const MONTHLY = (unrated) => ({
    columns: ['Дата', 'Курс', 'Источник курса', 'Приход, сум', 'Приход: из них $', 'Расход, сум', 'Расход: из них $', 'Итог, сум', 'Итог в $'],
    rows: [
        ['01.12.2026', '', unrated ? 'нет курса' : '—', 500000, 0, 0, unrated, 500000, ''],
        ['03.12.2026', 12000, 'OFB', 1000000, 0, 0, 0, 1000000, 83.33],
    ],
    total: ['Итого', '', '', 1500000, 0, 0, unrated, 1500000, 83.33],
    expense_usd_unrated: unrated,
});
async function openMonthly(reply) {
    monthlyReply = reply;
    const container = mkEl('div');
    await hub.renderReportsHub(container);
    const card = all(container).find((n) => n.tagName === 'BUTTON' && /Касса за месяц/.test(textOf(n)));
    assert.ok(card, 'карточка отчёта');
    fire(card, 'click'); await tick();
    const overlay = document.body.children.at(-1);
    const gen = all(overlay).find((n) => n.tagName === 'BUTTON' && /Сформировать отчёт/.test(textOf(n)));
    calls.length = 0;
    fire(gen, 'click'); await tick(); await tick();
    assert.ok(calls.some(([n]) => n === 'cashier_monthly'), 'зовётся cashier_monthly');
    return overlay;
}

test('«Касса за месяц»: доллары без курса — заметка над таблицей', async () => {
    const overlay = await openMonthly(MONTHLY(20));
    assert.match(flat(textOf(overlay)), /Без курса: \$20 — эти доллары не вошли в суммы в сумах/);
});

test('«Касса за месяц»: все курсы есть — заметки нет', async () => {
    const overlay = await openMonthly(MONTHLY(0));
    assert.ok(!/Без курса/.test(textOf(overlay)));
});

test('другие отчёты без заметки: поле note есть только у «Касса за месяц»', () => {
    const withNote = hub.REPORT_DEFS.filter((d) => typeof d.note === 'function').map((d) => d.kind);
    assert.deepEqual(withNote, ['cashier_monthly']);
});
