// FIN_SHIFT_V1 — спека §9: в «Отчёте кассира» инкассация и трансфер в
// казначейство — не расход, а «Сдано»; размен из казначейства — «Получено на
// размен». Плитки «Сдано» и «Получено на размен» стоят всегда (и с нулём),
// итог — «Итого (доход − расход − сдано + получено на размен)» (это не ящик:
// в доходе и безнал, а «Внести» и старта смены нет), таблица «Сдано и получено на размен» — только когда
// есть строки.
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
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ');

const DATA = (kpiExtra = {}, handoverRows = []) => ({
    kpi: { income: 1200000, expense: 30000, net: 1020000, income_usd: 0, expense_usd: 0, expense_usd_unrated: 0, ...kpiExtra },
    income: {
        columns: ['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир'],
        rows: [['23.12.2026', 'Приём', 'Врач', 'Тестов Тест', 'Наличные', 1200000, '', '', 'INV-1', 'Кассир']],
        total: 1200000,
    },
    expense: {
        columns: ['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл'],
        rows: [['23.12.2026', 'Вода', 'Хозяйственные товары', 30000, '', '', 'Кассир']],
        total: 30000,
    },
    handover: {
        columns: ['Дата', 'Движение', 'Статья', 'Комментарий', 'Сумма', '$', 'Курс', 'Провёл'],
        rows: handoverRows,
        total: handoverRows.reduce((s, r) => s + r[4], 0),
    },
});
const HANDOVER = [
    ['23.12.2026', 'Сдано', 'Инкассация', '', -200000, '', '', 'Кассир'],
    ['23.12.2026', 'Получено на размен', 'Размен из казначейства', '', 50000, '', '', 'Кассир'],
];

test('плитки «Сдано» и «Получено на размен» стоят и с нулём; итог — «Итого (доход − расход − сдано + получено…)»', () => {
    const el = mkEl('div');
    // ответ без полей сдачи (сервер предыдущей версии) — плитки всё равно на месте, с нулём
    const d = DATA();
    delete d.handover;
    hub.__test_renderCashierReport(el, d, '');
    const t = flat(textOf(el));
    assert.match(t, /Сдано \(инкассация, казначейство\) 0 UZS/);
    assert.match(t, /Получено на размен 0 UZS/);
    assert.match(t, /Итого \(доход − расход − сдано \+ получено на размен\) 1 020 000 UZS/);
    assert.ok(!/Итого \(доход − расход\) /.test(t), 'старой подписи нет');
    assert.ok(!/Итого в кассе/.test(t), 'итог — не ящик: «в кассе» не пишем');
    assert.ok(!/Сдано и получено на размен/.test(t), 'нет строк — нет таблицы');
});

test('плитки берут суммы сдачи из ответа; доллары сдачи без курса видны', () => {
    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA({ handed_over: 200000, change_received: 50000, net: 870000, handover_usd_unrated: 60 }, HANDOVER), '');
    const t = flat(textOf(el));
    assert.match(t, /Сдано \(инкассация, казначейство\) 200 000 UZS \$60 без курса/);
    assert.match(t, /Получено на размен 50 000 UZS/);
    assert.match(t, /Итого \(доход − расход − сдано \+ получено на размен\) 870 000 UZS/);
});

test('таблица «Сдано и получено на размен» — под «Расходы», только со строками; итог — со знаком', () => {
    const empty = mkEl('div');
    hub.__test_renderCashierReport(empty, DATA(), '');
    assert.ok(!/Сдано и получено на размен/.test(textOf(empty)), 'пустая таблица не рисуется');

    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA({ handed_over: 200000, change_received: 50000 }, HANDOVER), '');
    const t = flat(textOf(el));
    assert.ok(t.indexOf('Расходы') < t.indexOf('Сдано и получено на размен'), 'под «Расходы»');
    const rows = all(el).filter((n) => n.tagName === 'TR' && n.children.length === 8 && n.children[1].tagName === 'TD');
    assert.equal(rows.length, 2);
    const cells = (r) => r.children.map((c) => flat(textOf(c)).trim());
    assert.equal(cells(rows[0])[1], 'Сдано');
    assert.equal(cells(rows[0])[4], '-200 000');
    assert.equal(cells(rows[1])[1], 'Получено на размен');
    assert.match(t, /Сдано и получено на размен.*-150 000 UZS/, 'итог таблицы — на сколько изменился ящик');
});
