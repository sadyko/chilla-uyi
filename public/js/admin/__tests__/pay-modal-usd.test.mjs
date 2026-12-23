// USD_PAY_V1 — окно оплаты: «Доллары». Проверяется, ЧТО УХОДИТ НА СЕРВЕР и что
// кассир видит ДО нажатия: курс и его дата, лишнее и выбор «сдача / депозит».
// Сумы за доллары считает сервер; окно показывает то же (payPlan).
// Вид без DOM не поднимается — минимальная заглушка документа, как в
// deposit-accept-modal.test.mjs.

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
// Печать чека идёт через window.open: ловим то, что в него записали.
const printed = [];
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write(h) { printed.push(h); }, close() {} } }),
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
// Приём денег обязан спрашивать способ в ОКНЕ. Если кто-то вернёт confirm(),
// тест упадёт здесь, а не в кассе на закрытии смены.
globalThis.confirm = () => { throw new Error('confirm() вернулся — приём депозита должен идти через окно'); };

let fxAnswer = { day: '2026-12-23', rate: { day: '2026-12-23', buy: 12000, source: 'ofb' }, stale: false };
let fxFails = false;
let fxGate = null;                 // ответ курса ждёт этого промиса
let payGate = null;                // ответ оплаты ждёт этого промиса
let payReply = { invoice: { id: 7 } };
let payError = null;               // { message } — сервер отказал
let walletBalance = 0;
let dbItems = [], dbVs = [], tickets = [];
globalThis.confirm = () => true;
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    let data = { rows: [] };
    if (name === '/api/db') {
        data = body.table === 'invoice_items' ? dbItems : body.table === 'visit_services' ? dbVs : [];
    }
    if (name === 'fx_rate_for') {
        if (fxGate) await fxGate;
        if (fxFails) return { ok: false, status: 500, json: async () => ({ error: 'boom' }), headers: { getSetCookie: () => [] } };
        data = fxAnswer;
    }
    if (name === 'record_payment_split' || name === 'record_payment') {
        if (payGate) await payGate;
        if (payError) return { ok: false, status: 400, json: async () => ({ error: payError }), headers: { getSetCookie: () => [] } };
        data = payReply;
    }
    if (name === 'deposit_balance') data = { balance: walletBalance };
    if (name === 'issue_queue_numbers') data = tickets;
    if (name === 'mark_invoice_debt') data = { invoice: { id: 7 } };
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const desk = await import('../views/cashier-desk.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).map((x) => x._text || '').join(' ');
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === t);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const inp = (root, k) => all(root).find((n) => n.tagName === 'INPUT' && n.attrs[k] === '1');
const sent = () => calls.filter(([n]) => n === 'record_payment_split' || n === 'record_payment');

async function open(inv = {}, balance = 1100000) {
    const INV = { id: 7, invoice_number: 'INV-26-00007', patient_id: 10, patient_name: 'Тестов', total_amount: balance, paid_amount: 0, ...inv };
    calls.length = 0;
    desk.__test_payModal(mkEl('div'), INV, balance);
    await tick(); await tick();
    return document.body.children[document.body.children.length - 1];
}
const type = (el, v) => { el.value = v; fire(el, 'input'); };

test('доллары: курс подставлен с датой, лишнее требует выбора, на сервер уходят доллары и курс', async () => {
    fxAnswer = { day: '2026-12-23', rate: { day: '2026-12-23', buy: 12000, source: 'ofb' }, stale: false };
    const root = await open();
    assert.ok(calls.some(([n]) => n === 'fx_rate_for'), 'курс запрошен');
    fire(btn(root, 'Доллары'), 'click');
    await tick();
    const usdInp = inp(root, 'data-usd'), rateInp = inp(root, 'data-rate');
    assert.equal(rateInp.attrs.value, '12 000');
    assert.match(textOf(root), /OFB на 23\.12\.2026/);
    type(usdInp, '100');
    assert.match(textOf(root), /= 1 200 000 сум/);
    assert.match(textOf(root), /Лишние/);
    calls.length = 0;
    // кнопку берём один раз: заглушка DOM не возвращает ей подпись после отказа
    const submit = btn(root, 'Принять оплату');
    fire(submit, 'click'); await tick();
    assert.equal(sent().length, 0, 'без выбора — не отправлять');
    fire(btn(root, 'Сдача сумами'), 'click');
    fire(submit, 'click'); await tick(); await tick();
    const s = calls.find(([n]) => n === 'record_payment_split');
    assert.ok(s, 'record_payment_split не вызван');
    assert.deepEqual(s[1].tenders, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'change', notes: '' }]);
});

test('на депозит: уходит leftover=deposit', async () => {
    const root = await open();
    fire(btn(root, 'Доллары'), 'click'); await tick();
    type(inp(root, 'data-usd'), '100');
    fire(btn(root, 'На депозит пациента'), 'click');
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(calls.find(([n]) => n === 'record_payment_split')[1].tenders[0].leftover, 'deposit');
});

test('нет пациента у счёта — на депозит предложить нельзя', async () => {
    const root = await open({ patient_id: null });
    fire(btn(root, 'Доллары'), 'click'); await tick();
    type(inp(root, 'data-usd'), '100');
    assert.ok(btn(root, 'Сдача сумами'));
    assert.equal(btn(root, 'На депозит пациента'), undefined);
});

test('доллары ровно на счёт: «Лишние» нет, выбор не нужен, leftover не уходит', async () => {
    const root = await open({}, 1200000);
    fire(btn(root, 'Доллары'), 'click'); await tick();
    type(inp(root, 'data-usd'), '100');
    assert.doesNotMatch(textOf(root), /Лишние/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    const t = calls.find(([n]) => n === 'record_payment_split')[1].tenders[0];
    assert.equal(t.usd, 100);
    assert.ok(!t.leftover);
});

// То же правило, что у сервера: лишнее меньше 1 сума или депозит на $0.00 — это сдача.
test('лишнее копеечное — окно не спрашивает «сдача / депозит» и шлёт сдачу', async () => {
    for (const bal of [1199999.6, 1199950]) {
        const root = await open({}, bal);
        fire(btn(root, 'Доллары'), 'click'); await tick();
        type(inp(root, 'data-usd'), '100');
        assert.equal(btn(root, 'Сдача сумами'), undefined, 'баланс ' + bal);
        assert.equal(btn(root, 'На депозит пациента'), undefined, 'баланс ' + bal);
        calls.length = 0;
        fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
        assert.equal(calls.find(([n]) => n === 'record_payment_split')[1].tenders[0].leftover, 'change', 'баланс ' + bal);
    }
});

test('курс можно переписать; уходит то, что в поле', async () => {
    const root = await open({}, 1200000);
    fire(btn(root, 'Доллары'), 'click'); await tick();
    type(inp(root, 'data-usd'), '100');
    type(inp(root, 'data-rate'), '12 000,5');
    assert.match(textOf(root), /= 1 200 050 сум/);
    type(inp(root, 'data-rate'), '12 000');
    type(inp(root, 'data-usd'), '99');
    assert.match(textOf(root), /= 1 188 000 сум/);
    assert.match(textOf(root), /Останется долг/);
});

test('курса нет — окно говорит об этом, поле пустое, без курса оплату не отправить', async () => {
    fxAnswer = { day: '2026-12-23', rate: null, stale: true };
    const root = await open();
    fire(btn(root, 'Доллары'), 'click'); await tick();
    assert.match(textOf(root), /Курс неизвестен/);
    assert.equal(inp(root, 'data-rate').attrs.value || '', '');
    type(inp(root, 'data-usd'), '100');
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick();
    assert.equal(sent().length, 0);
    type(inp(root, 'data-rate'), '12000');
    assert.match(textOf(root), /= 1 200 000 сум/);
});

test('курс старый — окно называет дату', async () => {
    fxAnswer = { day: '2026-12-23', rate: { day: '2026-12-19', buy: 12100, source: 'ofb' }, stale: true };
    const root = await open();
    fire(btn(root, 'Доллары'), 'click'); await tick();
    assert.match(textOf(root), /Курс от 19\.12\.2026 — сегодняшнего ещё нет/);
    assert.equal(inp(root, 'data-rate').attrs.value, '12 100');
});

test('сервер курс не отдал — оплата долларами всё равно возможна: курс вписывают руками', async () => {
    fxFails = true;
    try {
        const root = await open();
        fire(btn(root, 'Доллары'), 'click'); await tick();
        assert.match(textOf(root), /Курс неизвестен/);
    } finally { fxFails = false; }
});

test('доллары — одной строкой: выбрав их в одной, из другой кнопка уходит', async () => {
    fxAnswer = { day: '2026-12-23', rate: { day: '2026-12-23', buy: 12000, source: 'ofb' }, stale: false };
    const root = await open({}, 1500000);
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    const dollars = () => all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары');
    assert.equal(dollars().length, 2, 'в обеих строках доллары ещё доступны');
    fire(dollars()[1], 'click'); await tick();
    assert.equal(dollars().length, 1, 'после выбора — только в строке с долларами');
});

test('наличные + доллары: части уходят вместе, у наличных сумма, у долларов доллары и курс', async () => {
    const root = await open({}, 1500000);
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    fire(all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары')[1], 'click'); await tick();
    const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
    type(amt, '500 000');
    type(inp(root, 'data-usd'), '100');
    assert.match(textOf(root), /Лишние 200 000 сум/);
    fire(btn(root, 'Сдача сумами'), 'click');
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    const s = calls.find(([n]) => n === 'record_payment_split');
    assert.deepEqual(s[1].tenders, [
        { method: 'cash', amount: 500000, notes: '' },
        { method: 'usd', usd: 100, rate: 12000, leftover: 'change', notes: '' },
    ]);
});

test('сумы без изменений: наличные уходят record_payment, как раньше', async () => {
    const root = await open({}, 300000);
    assert.doesNotMatch(textOf(root), /Лишние/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    const s = sent();
    assert.equal(s.length, 1);
    assert.equal(s[0][0], 'record_payment');
    assert.deepEqual(s[0][1], { invoice_id: 7, amount: 300000, method: 'cash', notes: '' });
});

test('сумы без изменений: перебор наличными по-прежнему «Сдача пациенту» и отказ', async () => {
    const root = await open({}, 100000);
    const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
    type(amt, '150 000');
    assert.match(textOf(root), /Сдача пациенту/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick();
    assert.equal(sent().length, 0);
});

test('подпись на чеке: сколько получено, курс, куда ушло лишнее — по ответу сервера', () => {
    const u = (lo, ex = 100000) => ({ value: 1200000, excess: ex, leftover: lo });
    const part = { usd: 100, rate: 12000 };
    assert.equal(desk.__test_usdNote(u('change'), part),
        'Получено $100 по курсу 12 000 = 1 200 000 сум, сдача 100 000 сум');
    assert.equal(desk.__test_usdNote(u('deposit'), part),
        'Получено $100 по курсу 12 000 = 1 200 000 сум, на депозит 100 000 сум');
    assert.equal(desk.__test_usdNote(u(null, 0), part), 'Получено $100 по курсу 12 000 = 1 200 000 сум');
    // сдача, округлённая до нуля, не печатается: «сдача 0 сум» кассира только путает
    assert.equal(desk.__test_usdNote(u('change', 0.4), part), 'Получено $100 по курсу 12 000 = 1 200 000 сум');
    // другие части идут первыми
    assert.equal(desk.__test_usdNote(u('change'), part, [{ method: 'card', amount: 1000000 }]),
        'Карта 1 000 000 сум + Получено $100 по курсу 12 000 = 1 200 000 сум, сдача 100 000 сум');
    assert.equal(desk.__test_usdNote(null, null), '');
});

// ---------------------------------------------------------------- ревью: F1–F9

const usdRow = async (balance = 1100000, inv = {}) => {
    const root = await open(inv, balance);
    fire(btn(root, 'Доллары'), 'click'); await tick();
    return root;
};
const toastText = () => {
    const els = document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast');
    return els.length ? els[els.length - 1]._text : '';
};
const split = () => calls.find(([n]) => n === 'record_payment_split');

test('F1: с долларами на сервер уходит expected_balance, без долларов — нет', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    fire(btn(root, 'Сдача сумами'), 'click');
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(split()[1].expected_balance, 1100000);
    const root2 = await open({}, 300000);
    calls.length = 0;
    fire(btn(root2, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.deepEqual(sent()[0][1], { invoice_id: 7, amount: 300000, method: 'cash', notes: '' });
});

test('F1: сумовая раздельная оплата уходит ровно как раньше (без expected_balance)', async () => {
    const root = await open({}, 500000);
    const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
    type(amt, '200 000');
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.deepEqual(split()[1], { invoice_id: 7, tenders: [
        { method: 'cash', amount: 200000, notes: '' }, { method: 'card', amount: 300000, notes: '' }] });
});

test('F1: сервер отказал «счёт изменился» — тост, кнопка снова живая, чек не печатается', async () => {
    payError = { message: 'Счёт изменился — откройте окно оплаты заново.' };
    try {
        const root = await usdRow(1100000);
        type(inp(root, 'data-usd'), '100');
        fire(btn(root, 'Сдача сумами'), 'click');
        printed.length = 0;
        const submit = btn(root, 'Принять оплату');
        fire(submit, 'click'); await tick(); await tick();
        assert.match(toastText(), /Счёт изменился/);
        assert.equal(submit.disabled, false);
        assert.equal(printed.length, 0);
    } finally { payError = null; }
});

test('F1: сервер просит выбор, а окно лишнего не показывало — «Счёт изменился»', async () => {
    payError = { message: 'Доллары дают больше остатка: выберите «Сдача сумами» или «На депозит пациента».' };
    try {
        const root = await usdRow(1200000);
        type(inp(root, 'data-usd'), '100');   // ровно на счёт: лишнего нет
        fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
        assert.equal(toastText(), 'Счёт изменился — откройте окно оплаты заново.');
    } finally { payError = null; }
});

test('F1: сдача и чек — по ответу сервера, а не по расчёту окна', async () => {
    payReply = { invoice: { id: 7 }, usd: { value: 1200000, credited: 1150000, excess: 50000, usdToBill: 100, usdToDeposit: 0, leftover: 'change' } };
    threeTickets();
    try {
        const root = await usdRow(1100000);
        type(inp(root, 'data-usd'), '100');
        fire(btn(root, 'Сдача сумами'), 'click');   // окно думает: сдача 100 000
        printed.length = 0;
        fire(btn(root, 'Принять оплату'), 'click');
        for (let i = 0; i < 12; i++) await tick();
        assert.match(toastText(), /50 000/, 'тост называет сдачу сервера');
        const first = payLabels(printed.join('\n'))[0];
        assert.equal(first, 'Получено $100 по курсу 12 000 = 1 200 000 сум, сдача 50 000 сум', 'на чеке сдача сервера');
    } finally { payReply = { invoice: { id: 7 } }; dbItems = []; dbVs = []; tickets = []; }
});

test('F2: «100.5» и «100,00» — не доллары: поле не режется, оплата заблокирована', async () => {
    for (const bad of ['100.5', '100,00']) {
        const root = await usdRow(1100000);
        const u = inp(root, 'data-usd');
        type(u, bad);
        assert.equal(u.value, bad, 'поле не переписано');
        assert.match(textOf(root), /Только целые доллары/);
        assert.doesNotMatch(textOf(root), /Лишние/);
        calls.length = 0;
        fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
        assert.equal(sent().length, 0, bad);
        assert.match(toastText(), /целые доллары/);
    }
});

test('F2: рядом с полем сумма сгруппирована — 1000 и 10000 не спутать', async () => {
    const root = await usdRow(20000000);
    type(inp(root, 'data-usd'), '1000');
    assert.match(textOf(root), /\$1 000 = 12 000 000 сум/);
    type(inp(root, 'data-usd'), '10000');
    assert.match(textOf(root), /\$10 000 = 120 000 000 сум/);
});

test('F4: выбор «на депозит» сброшен, когда лишнее изменилось', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    fire(btn(root, 'На депозит пациента'), 'click');
    type(inp(root, 'data-usd'), '1000');
    assert.match(textOf(root), /Лишние 10 900 000 сум/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(sent().length, 0, 'выбор надо сделать заново');
    assert.match(toastText(), /Выберите/);
});

test('F4: выбор не сбрасывается, пока лишнее то же (курс набран заново до того же)', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    fire(btn(root, 'На депозит пациента'), 'click');
    type(inp(root, 'data-rate'), '12 000');
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(split()[1].tenders[0].leftover, 'deposit');
});

test('F5: поздний курс подставляется в нетронутое поле', async () => {
    let release; fxGate = new Promise((r) => { release = r; });
    try {
        const root = await open({}, 1100000);   // курс ещё в пути
        fire(btn(root, 'Доллары'), 'click'); await tick();
        assert.equal(inp(root, 'data-rate').value || '', '');
        type(inp(root, 'data-usd'), '100');
        release(); await tick(); await tick();
        assert.equal(inp(root, 'data-rate').attrs.value, '12 000');
        assert.match(textOf(root), /= 1 200 000 сум/);
    } finally { fxGate = null; }
});

test('F5: поздний курс не затирает то, что кассир набрал (ни целиком, ни недобранное)', async () => {
    for (const typed of ['12500', '125']) {
        let release; fxGate = new Promise((r) => { release = r; });
        try {
            const root = await open({}, 1100000);
            fire(btn(root, 'Доллары'), 'click'); await tick();
            type(inp(root, 'data-usd'), '100');
            const field = inp(root, 'data-rate');
            type(field, typed);
            release(); await tick(); await tick();
            assert.equal(inp(root, 'data-rate'), field, 'поле то же — перерисовки не было, фокус цел');
            assert.equal(field.value, typed);
        } finally { fxGate = null; }
    }
});

test('F6: повторное нажатие «Доллары» ничего не стирает', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    type(inp(root, 'data-rate'), '12500');
    fire(btn(root, 'Доллары'), 'click'); await tick();
    assert.equal(inp(root, 'data-usd').value, '100');
    assert.equal(inp(root, 'data-rate').value, '12 500');
});

test('F7: другие способы уже закрыли счёт — прямой отказ, а не «Сдача пациенту»', async () => {
    const root = await open({}, 1100000);
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    fire(all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары')[1], 'click'); await tick();
    // первая строка — наличные на весь остаток 1 100 000
    type(inp(root, 'data-usd'), '100');
    assert.match(textOf(root), /уже закрыли счёт/);
    assert.doesNotMatch(textOf(root), /Сдача пациенту/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(sent().length, 0);
});

test('F7: сумовые части больше остатка вместе с долларами — отказ, не «Сдача»', async () => {
    const root = await open({}, 1100000);
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    fire(all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары')[1], 'click'); await tick();
    const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
    type(amt, '1 500 000');
    type(inp(root, 'data-usd'), '10');
    assert.match(textOf(root), /больше остатка/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(sent().length, 0);
});

test('F7: копеечная сдача — статус «закрывается полностью», без «сдача 0»', async () => {
    const root = await usdRow(1199999.6);
    type(inp(root, 'data-usd'), '100');
    assert.match(textOf(root), /Счёт закрывается полностью/);
    assert.doesNotMatch(textOf(root), /Сдача пациенту/);
    const note = desk.__test_usdNote({ value: 1200000, excess: 0.4, leftover: 'change' }, { usd: 100, rate: 12000 });
    assert.doesNotMatch(note, /сдача/);
});

test('F7: выбор сделан — «выберите ниже» исчезает', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    assert.match(textOf(root), /выберите ниже/);
    fire(btn(root, 'Сдача сумами'), 'click');
    assert.doesNotMatch(textOf(root), /выберите ниже/);
    assert.match(textOf(root), /Сдача пациенту/);
    fire(btn(root, 'На депозит пациента'), 'click');
    assert.doesNotMatch(textOf(root), /выберите ниже/);
    assert.match(textOf(root), /депозит/);
});

test('F8: пока «Принять оплату» в пути, «Оставить как долг» ничего не делает (и наоборот)', async () => {
    let release; payGate = new Promise((r) => { release = r; });
    try {
        const root = await usdRow(2000000);
        type(inp(root, 'data-usd'), '100');
        calls.length = 0;
        fire(btn(root, 'Принять оплату'), 'click'); await tick();
        const debt = btn(root, 'Оставить как долг');
        assert.equal(debt.disabled, true);
        fire(debt, 'click'); await tick();
        release(); await tick(); await tick();
        assert.equal(sent().length, 1);
        assert.equal(calls.filter(([n]) => n === 'mark_invoice_debt').length, 0);
    } finally { payGate = null; }
    // и наоборот
    let release2; payGate = new Promise((r) => { release2 = r; });
    try {
        const root = await usdRow(2000000);
        type(inp(root, 'data-usd'), '100');
        calls.length = 0;
        fire(btn(root, 'Оставить как долг'), 'click'); await tick();
        fire(btn(root, 'Принять оплату'), 'click'); await tick();
        release2(); await tick(); await tick(); await tick();
        assert.equal(sent().length, 1);
    } finally { payGate = null; }
});

test('F9: курс без даты не роняет окно', async () => {
    fxAnswer = { day: '2026-12-23', rate: { buy: 12000, source: 'ofb' }, stale: false };
    try {
        const root = await usdRow(1100000);
        assert.equal(inp(root, 'data-rate').attrs.value, '12 000');
    } finally { fxAnswer = { day: '2026-12-23', rate: { day: '2026-12-23', buy: 12000, source: 'ofb' }, stale: false }; }
});

test('F9: курс сильно (>10%) отличается от OFB — мягкое предупреждение, оплата не заблокирована', async () => {
    const root = await usdRow(1200000);
    type(inp(root, 'data-usd'), '100');
    assert.doesNotMatch(textOf(root), /сильно отличается/);
    type(inp(root, 'data-rate'), '13 300');
    assert.match(textOf(root), /Курс сильно отличается от OFB \(12 000\)/);
    type(inp(root, 'data-rate'), '13 100');
    assert.doesNotMatch(textOf(root), /сильно отличается/);
    type(inp(root, 'data-rate'), '1 200');   // в 10 раз меньше — опечатка
    assert.match(textOf(root), /сильно отличается/);
    calls.length = 0;
    fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
    assert.equal(sent().length, 1, 'предупреждение не блокирует');
});

test('касса: сдачи больше, чем сумов в кассе по учёту — мягкое предупреждение', async () => {
    desk.__test_state.drawerUzs = 50000;
    try {
        const root = await usdRow(1100000);
        type(inp(root, 'data-usd'), '100');
        assert.doesNotMatch(textOf(root), /сдачи может не хватить/, 'пока выбора нет');
        fire(btn(root, 'Сдача сумами'), 'click');
        assert.match(textOf(root), /В кассе по учёту 50 000 сум — сдачи может не хватить/);
        fire(btn(root, 'На депозит пациента'), 'click');
        assert.doesNotMatch(textOf(root), /сдачи может не хватить/, 'депозит из кассы не берёт');
        fire(btn(root, 'Сдача сумами'), 'click');
        calls.length = 0;
        fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
        assert.equal(sent().length, 1, 'не блокирует');
        desk.__test_state.drawerUzs = 5000000;
        const root2 = await usdRow(1100000);
        type(inp(root2, 'data-usd'), '100');
        fire(btn(root2, 'Сдача сумами'), 'click');
        assert.doesNotMatch(textOf(root2), /сдачи может не хватить/);
    } finally { desk.__test_state.drawerUzs = null; }
});

test('«Оставить как долг» с долларами: частичная оплата, потом долг', async () => {
    const root = await usdRow(2000000);
    type(inp(root, 'data-usd'), '50');   // 600 000 из 2 000 000
    calls.length = 0;
    fire(btn(root, 'Оставить как долг'), 'click'); await tick(); await tick(); await tick();
    const names = calls.map(([n]) => n).filter((n) => n === 'record_payment_split' || n === 'mark_invoice_debt');
    assert.deepEqual(names, ['record_payment_split', 'mark_invoice_debt']);
    assert.deepEqual(split()[1].tenders, [{ method: 'usd', usd: 50, rate: 12000, leftover: undefined, notes: '' }].map((t) => ({ method: t.method, usd: t.usd, rate: t.rate, notes: t.notes })));
    assert.equal(split()[1].expected_balance, 2000000);
});

test('«Оставить как долг» с долларами, которые покрывают счёт, — отказ, ничего не отправлено', async () => {
    const root = await usdRow(1100000);
    type(inp(root, 'data-usd'), '100');
    calls.length = 0;
    fire(btn(root, 'Оставить как долг'), 'click'); await tick(); await tick();
    assert.equal(sent().length, 0);
    assert.equal(calls.filter(([n]) => n === 'mark_invoice_debt').length, 0);
});

test('кошелёк + доллары: уходят вместе, у кошелька сумма, у долларов доллары', async () => {
    walletBalance = 500000;
    try {
        const root = await open({}, 1100000);
        fire(btn(root, 'Кошелёк'), 'click'); await tick();
        const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
        type(amt, '500 000');
        fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
        fire(all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары')[1], 'click'); await tick();
        type(inp(root, 'data-usd'), '50');   // 600 000 — ровно остаток
        assert.doesNotMatch(textOf(root), /Лишние/);
        calls.length = 0;
        fire(btn(root, 'Принять оплату'), 'click'); await tick(); await tick();
        assert.deepEqual(split()[1].tenders.map((t) => [t.method, t.amount, t.usd, t.rate]),
            [['wallet', 500000, undefined, undefined], ['usd', undefined, 50, 12000]]);
    } finally { walletBalance = 0; }
});

test('«+ Разделить» не теряет строку долларов', async () => {
    const root = await usdRow(2000000);
    type(inp(root, 'data-usd'), '100');
    type(inp(root, 'data-rate'), '12 500');
    fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
    assert.equal(inp(root, 'data-usd').value, '100');
    assert.equal(inp(root, 'data-rate').value, '12 500');
    assert.match(textOf(root), /= 1 250 000 сум/);
});

// ---- чек: printFiscalCheck через настоящий window.open

const threeTickets = () => {
    dbItems = [
        { id: 1, description: 'Приём', quantity: 1, unit_price: 300000, total: 300000 },
        { id: 2, description: 'УЗИ', quantity: 1, unit_price: 500000, total: 500000 },
        { id: 3, description: 'Анализ', quantity: 1, unit_price: 700000, total: 700000 },
    ];
    dbVs = [
        { id: 11, invoice_item_id: 1, queue_key: 'doc', queue_no: 1, services: { name: 'Приём' } },
        { id: 12, invoice_item_id: 2, queue_key: 'us', queue_no: 2, services: { name: 'УЗИ' } },
        { id: 13, invoice_item_id: 3, queue_key: 'lab', queue_no: 3, services: { name: 'Анализ' } },
    ];
    tickets = [
        { visit_service_id: 11, label: 'A', number: 1, queue_key: 'doc' },
        { visit_service_id: 12, label: 'B', number: 2, queue_key: 'us' },
        { visit_service_id: 13, label: 'C', number: 3, queue_key: 'lab' },
    ];
};
const payLabels = (html) => [...html.matchAll(/<div class="f-kv"><span>([^<]*)<\/span><b>[^<]*<\/b><\/div>\n<div class="f-hr"><\/div>\n<div class="f-thanks">/g)].map((m) => m[1]);

test('чек: карта + доллары на три талона — строка про доллары один раз, карта названа', async () => {
    threeTickets();
    payReply = { invoice: { id: 7 }, usd: { value: 600000, credited: 500000, excess: 100000, usdToBill: 50, usdToDeposit: 0, leftover: 'change' } };
    try {
        printed.length = 0;
        const root = await open({}, 1500000);
        fire(btn(root, 'Карта'), 'click'); await tick();
        const amt = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.placeholder === 'Сумма');
        type(amt, '1 000 000');
        fire(btn(root, '+ Разделить оплату (второй способ)'), 'click'); await tick();
        fire(all(root).filter((n) => n.tagName === 'BUTTON' && textOf(n).trim() === 'Доллары')[1], 'click'); await tick();
        type(inp(root, 'data-usd'), '50');
        fire(btn(root, 'Сдача сумами'), 'click');
        fire(btn(root, 'Принять оплату'), 'click');
        for (let i = 0; i < 12; i++) await tick();
        const labels = payLabels(printed.join('\n'));
        assert.equal(labels.length, 3, 'три чека');
        assert.equal(labels[0], 'Карта 1 000 000 сум + Получено $50 по курсу 12 000 = 600 000 сум, сдача 100 000 сум');
        assert.deepEqual(labels.slice(1), ['Карта', 'Карта']);
    } finally { payReply = { invoice: { id: 7 } }; dbItems = []; dbVs = []; tickets = []; }
});

test('чек: сумовая оплата — на каждом чеке название способа, как раньше', async () => {
    threeTickets();
    try {
        printed.length = 0;
        const root = await open({}, 1500000);
        fire(btn(root, 'Принять оплату'), 'click');
        for (let i = 0; i < 12; i++) await tick();
        assert.deepEqual(payLabels(printed.join('\n')), ['Наличные', 'Наличные', 'Наличные']);
    } finally { dbItems = []; dbVs = []; tickets = []; }
});
