// USD_PAY_V1 — касса на экране: плитка «Доллары в кассе», выбор валюты в окне
// «Изъять/Внести», строки X-отчёта. Проверяется, ЧТО УХОДИТ НА СЕРВЕР и что
// видит кассир. Заглушка DOM — как в pay-modal-usd.test.mjs.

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
const printed = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write(h) { printed.push(h); }, close() {} } }),
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
let moveError = null;
let reportData = null;
let paymentsRows = [];
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    let data = { rows: [] };
    if (name === 'cash_move' && moveError) return { ok: false, status: 400, json: async () => ({ error: moveError }), headers: { getSetCookie: () => [] } };
    if (name === 'shift_report') data = reportData;
    if (name === '/api/db') data = body.table === 'payments' ? paymentsRows
        : body.table === 'invoice_items' ? [{ id: 10, description: 'Приём', quantity: 1, unit_price: 1100000, total: 1100000 }] : [];
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const desk = await import('../views/cashier-desk.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === t);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };

const SUMMARY = { shift: { opening_float: 0 }, totals: { cash: 0, card: 0, acquiring: 0, total: 1100000, count: 1 },
    cash_in: 0, cash_out: 0, expected_drawer: 0, expected_usd: 100 };

test('плитка «Доллары в кассе»: доллары без «UZS»', () => {
    const el = desk.__test_kpiTiles(SUMMARY);
    const nodes = all(el);
    assert.ok(nodes.some((n) => n._text === '$100'), 'сумма в долларах');
    assert.ok(nodes.some((n) => n._text === 'Доллары в кассе'), 'подпись плитки');
    const tile = el.children.at(-1);
    assert.ok(!all(tile).some((n) => n._text === 'UZS'), 'у плитки долларов нет единицы UZS');
    assert.equal(el.children.length, 8, 'плитка добавлена к семи прежним');
    // прежние плитки по-прежнему в сумах
    assert.ok(all(el.children[0]).some((n) => n._text === 'UZS'));
});

test('«Изъять» в долларах: валюта и целая сумма уходят на сервер', async () => {
    desk.__test_moveModal(mkEl('div'), 'out');
    const root = document.body.children.at(-1);
    fire(btn(root, '$'), 'click');
    const amt = all(root).find((n) => n.tagName === 'INPUT');
    amt.value = '60';
    calls.length = 0;
    fire(btn(root, 'Изъять'), 'click'); await tick();
    const sent = calls.find(([n]) => n === 'cash_move');
    assert.ok(sent, 'cash_move не вызван');
    assert.equal(sent[1].currency, 'USD');
    assert.equal(sent[1].amount, 60);
    assert.equal(sent[1].kind, 'out');
});

test('по умолчанию движение — в сумах', async () => {
    desk.__test_moveModal(mkEl('div'), 'in');
    const root = document.body.children.at(-1);
    const amt = all(root).find((n) => n.tagName === 'INPUT');
    amt.value = '50000';
    calls.length = 0;
    fire(btn(root, 'Внести'), 'click'); await tick();
    const sent = calls.find(([n]) => n === 'cash_move');
    assert.equal(sent[1].currency, 'UZS');
    assert.equal(sent[1].amount, 50000);
});

// Набор текста по символам: денежное поле стирает «.» и «,», поэтому «10,5»
// превращалось бы в 105 — в 10 раз больше. В долларовом режиме разделитель
// очищает поле сразу и говорит почему; никакого скрытого «флага» не остаётся.
const typeChars = (inp, str) => { for (const ch of str) { inp.value = inp.value + ch; fire(inp, 'input'); } };
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
function openMove(kind, cur) {
    desk.__test_moveModal(mkEl('div'), kind);
    const root = document.body.children.at(-1);
    if (cur) fire(btn(root, cur), 'click');
    return { root, amt: all(root).find((n) => n.tagName === 'INPUT') };
}
async function submitMove(root, label) {
    calls.length = 0;
    fire(btn(root, label), 'click'); await tick();
    return calls.find(([n]) => n === 'cash_move');
}

test('$: разделитель очищает поле и объясняет, ничего не уходит', async () => {
    const { root, amt } = openMove('out', '$');
    typeChars(amt, '10.');
    assert.equal(amt.value, '', 'поле очищено в момент ввода разделителя');
    assert.equal(lastToast()._text, 'Доллары — целым числом.');
    assert.equal(await submitMove(root, 'Изъять'), undefined);
});

test('$: после «10.5» поле не «залипает» — вернули 10 или набрали 100, уходит верная сумма', async () => {
    let { root, amt } = openMove('out', '$');
    typeChars(amt, '10.5');            // «.» очистил, «5» — новый ввод
    assert.equal(amt.value, '5');
    amt.value = ''; fire(amt, 'input');
    typeChars(amt, '10');
    let sent = await submitMove(root, 'Изъять');
    assert.equal(sent[1].amount, 10, 'вернули «10» — уходит $10, не отказ');
    ({ root, amt } = openMove('out', '$'));
    typeChars(amt, '10.5');
    amt.value = '1'; fire(amt, 'input'); typeChars(amt, '00');   // выделили всё и набрали «100»
    sent = await submitMove(root, 'Изъять');
    assert.equal(sent[1].amount, 100);
    assert.equal(sent[1].currency, 'USD');
});

test('$: вставка «10,50» очищает поле', async () => {
    const { root, amt } = openMove('in', '$');
    amt.value = '10,50'; fire(amt, 'input');
    assert.equal(amt.value, '');
    assert.equal(await submitMove(root, 'Внести'), undefined);
});

test('смена валюты очищает поле в обе стороны: «1.000» сум не станет $1000', async () => {
    const { root, amt } = openMove('in');
    typeChars(amt, '1.000');           // в сумах точка — разделитель тысяч, поле его стирает
    assert.equal(amt.value, '1 000');
    fire(btn(root, '$'), 'click');
    assert.equal(amt.value, '', 'в доллары сумма не переезжает');
    assert.equal(await submitMove(root, 'Внести'), undefined);
    typeChars(amt, '50');
    fire(btn(root, 'сум'), 'click');
    assert.equal(amt.value, '', 'и обратно тоже');
});

test('сум: «1.000.000» уходит миллионом, как раньше', async () => {
    const { root, amt } = openMove('in');
    typeChars(amt, '1.000.000');
    const sent = await submitMove(root, 'Внести');
    assert.equal(sent[1].amount, 1000000);
    assert.equal(sent[1].currency, 'UZS');
});

test('подпись поля: «Сумма» в сумах, «Сумма, $» в долларах', () => {
    const { root } = openMove('in');
    assert.ok(all(root).some((n) => n.tagName === 'LABEL' && /^Сумма\s*\*?$/.test(textOf(n).trim())));
    fire(btn(root, '$'), 'click');
    assert.ok(all(root).some((n) => n.tagName === 'LABEL' && /^Сумма, \$/.test(textOf(n).trim())));
    fire(btn(root, 'сум'), 'click');
    assert.ok(all(root).some((n) => n.tagName === 'LABEL' && /^Сумма\s*\*?$/.test(textOf(n).trim())));
});

// В настоящем браузере label.children — только элементы, без текстовых узлов:
// children[0] у «Сумма *» — это звёздочка, и «$» переписывал её («Сумма Сумма, $»).
// Подпись должна жить в своём элементе, а звёздочка остаться.
test('подпись поля: «$» меняет саму подпись, звёздочка остаётся (как в браузере)', () => {
    const { root } = openMove('in');
    fire(btn(root, '$'), 'click');
    const label = all(root).find((n) => n.tagName === 'LABEL' && /Сумма/.test(textOf(n)));
    const elems = label.children.filter((n) => n.nodeType !== 3);   // как label.children в браузере
    assert.equal(textOf(elems[0]).trim(), 'Сумма, $');
    assert.ok(elems.some((n) => n.className === 'req' && textOf(n).trim() === '*'));
    assert.equal(textOf(label).replace(/\s+/g, ' ').trim(), 'Сумма, $ *');
});

test('X-отчёт: строки про доллары', async () => {
    reportData = {
        shift: { id: 3, opened_at: '2026-12-23T08:00:00', opening_float: 0 },
        totals: { cash: 0, card: 0, transfer: 0, acquiring: 0, usd: 1200000, total: 1200000, count: 1 },
        cash_in: 0, cash_out: 0, expected_drawer: 0,
        usd_received: 100, change_uzs: 50000, usd_in: 5, usd_out: 20, expected_usd: 85,
    };
    desk.__test_xReportModal();
    await tick(); await tick();
    const root = document.body.children.at(-1);
    const t = textOf(root);
    assert.match(t, /Доллары \(в сумах\)/);
    assert.match(t, /Долларов получено/);
    assert.match(t, /Сдача сумами с долларов/);
    assert.match(t, /Долларов в кассе/);
    assert.match(t, /\$85/);
    assert.match(t, /\$20 \/ \$5/);
});

test('плитки сходятся, когда сдавали сумами с долларов: строка про сдачу под «Расход наличных»', () => {
    const withChange = desk.__test_kpiTiles({ ...SUMMARY, change_uzs: 100000 });
    const exp = withChange.children.find((t) => textOf(t).includes('Расход наличных'));
    assert.match(textOf(exp).replace(/[\s\u00a0\u202f]+/g, ' '), /\+ сдача с долларов 100 000/);
    const none = desk.__test_kpiTiles({ ...SUMMARY, change_uzs: 0 });
    assert.ok(!textOf(none).includes('сдача с долларов'), 'без сдачи строки нет');
    const old = desk.__test_kpiTiles(SUMMARY);
    assert.ok(!textOf(old).includes('сдача с долларов'));
});

// Печатный X-отчёт обязан складываться так же, как экранный: без строк про доллары
// «Всего оплат» больше суммы строк над ним, а «Остаток» не сходится со стартом.
const PRINT_R = () => ({
    shift: { id: 3, opened_at: '2026-12-23T08:00:00', opening_float: 50000 },
    totals: { cash: 100000, card: 30000, transfer: 20000, acquiring: 10000, usd: 1100000, total: 1260000, count: 4 },
    cash_in: 20000, cash_out: 10000,
    expected_drawer: 60000,            // 50000 + 100000 - 100000 + 20000 - 10000
    usd_received: 100, change_uzs: 100000, usd_in: 5, usd_out: 60, expected_usd: 45,
    cashier_name: '<b>Кассир</b>',
    payments: [{ paid_at: '2026-12-23T09:00:00', patient: '<img src=x onerror=alert(1)>', invoice: 'INV-1', method: 'usd', amount: 1100000 }],
    movements: [
        { created_at: '2026-12-23T10:00:00', kind: 'out', amount: 60, currency: 'USD', article: '<script>a()</script>' },
        { created_at: '2026-12-23T10:05:00', kind: 'in', amount: 20000, currency: 'UZS', article: 'Размен' },
    ],
});
const printRows = (html) => {
    const out = {};
    for (const m of html.matchAll(/<tr><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><\/tr>/g)) out[m[1].replace(/&amp;/g, '&')] = m[2];
    return out;
};
const num = (v) => Number(String(v).replace(/[^\d-]/g, ''));

test('печать X-отчёта: строки про доллары на месте и всё складывается', () => {
    printed.length = 0;
    desk.__test_printReportDoc(PRINT_R(), false);
    const rows = printRows(printed.join('\n'));
    for (const k of ['Доллары (в сумах)', 'Долларов получено', 'Сдача сумами с долларов', 'Долларов изъято / внесено', 'Долларов в кассе']) {
        assert.ok(k in rows, 'нет строки «' + k + '»');
    }
    assert.equal(rows['Долларов получено'], '$100');
    assert.equal(rows['Долларов изъято / внесено'], '$60 / $5');
    assert.equal(rows['Долларов в кассе'], '$45');
    const sum = ['Наличные', 'Карта', 'Перевод', 'Эквайринг', 'Доллары (в сумах)'].reduce((n, k) => n + num(rows[k]), 0);
    assert.equal(sum, num(rows['Всего оплат (4 платеж.)']), 'платежи складываются во «Всего оплат»');
    const drawer = num(rows['Старт смены']) + num(rows['Наличные']) - num(rows['Сдача сумами с долларов']) + num(rows['Внесения']) - num(rows['Изъятия']);
    assert.equal(drawer, num(rows['Остаток наличных']), 'остаток сходится со стартом');
});

test('печать «Внутреннего отчёта»: движения в долларах как $N, чужой текст экранирован', () => {
    printed.length = 0;
    desk.__test_printReportDoc(PRINT_R(), true);
    const html = printed.join('\n');
    assert.match(html, /−\$60</, 'изъятие долларов — «−$60», не сумы');
    assert.match(html, /\+20[\s\u00a0\u202f]000</, 'движение в сумах как раньше');
    assert.ok(!html.includes('<script>a()'), 'статья экранирована');
    assert.ok(!html.includes('<img src=x'), 'пациент экранирован');
    assert.ok(!html.includes('<b>Кассир</b>'), 'кассир экранирован');
    assert.match(html, /&lt;script&gt;/);
});

// «Печать чека» в кассе — перепечатка. Первая печать знает ответ сервера, перепечатка —
// только записанные платежи: из них и собираем строку про доллары.
test('кассовая «Печать чека»: у долларового счёта строка «Получено $… по курсу …»', async () => {
    paymentsRows = [{ method: 'usd', amount: 1100000, usd_amount: 100, fx_rate: 12000, change_uzs: 100000 }];
    printed.length = 0;
    await desk.__test_reprintCheck({ id: 7, invoice_number: 'INV-7', patient_name: 'Тестов', paid_amount: 1100000, total_amount: 1100000, methods: 'usd' });
    await tick();
    const html = printed.join('\n').replace(/[\s\u00a0\u202f]+/g, ' ');
    assert.ok(/Получено \$100 по курсу 12 000 = 1 200 000 сум, сдача 100 000 сум/.test(html), 'нет строки про доллары');
    assert.ok(!/>usd</i.test(html), 'способ не печатается как «usd»');
    paymentsRows = [];
});
