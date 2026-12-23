// ACCOMMODATION_COMPACT_V1 — карточка «Проживание» в консоли койки: короче и без
// противоречий.
//
// На карточке стояли сразу два срока: «Длительность 0 h» и «Всего в стационаре
// 1 сут.» — один в часах от поступления, другой в оплачиваемых сутках. Рядом
// повторялась дата поступления (она есть в карточке пациента выше), а сумма
// была написана трижды: крупно, формулой под ней и формулой у поля. Со скидкой
// вторая формула ещё и врала: «9 × 200 000 = 1 620 000».
//
// Теперь: срок — один, в той единице, в которой палата оплачивается; «к оплате»
// — одна строка; сумма, которую внесут, — на самой кнопке.

import { test } from 'node:test';
import assert from 'node:assert';

const contains = (root, node) => { for (let n = node; n; n = n.parentNode) if (n === root) return true; return false; };

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
        this.parentNode = null;
    }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    click() { this.fire('click'); }
    type(v) { this.value = v; this.fire('input'); }
    focus() {} blur() {}
    querySelector() { return null; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return contains(document.body, this); }
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
    set value(v) { this._value = String(v); }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, dispatchEvent() {} };
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// «Сервер»: что отвечает accommodation_state и что ему прислали.
const server = { state: null, billed: null };
globalThis.fetch = async (url, opts = {}) => {
    const ok = (data) => ({ ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
    const name = String(url).split('/api/rpc/')[1];
    if (name === undefined) return ok([]);   // /api/db — списки услуг, переводов: пусто
    let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
    if (name === 'accommodation_state') return ok(server.state);
    if (name === 'bill_accommodation') { server.billed = body; return ok({ line: { total: 0 } }); }
    return ok(null);
};

const wb = await import('../views/ward-beds.js');
const { setLang } = await import('../i18n.js');

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
// Самый внутренний элемент, в тексте которого есть все перечисленные куски.
const rowWith = (root, ...parts) => walk(root).filter((e) => parts.every((p) => textOf(e).includes(p))).pop();
// Эти куски стоят в ОДНОЙ строке карточки: такой элемент есть, и это не вся карточка целиком.
const inOneRow = (card, ...parts) => { const r = rowWith(card, ...parts); return !!r && r !== card; };

// Суточная палата: лежит 12 суток, 3 оплачены, 9 к оплате по 200 000.
const DAILY_WARD = { id: 1, name: '201', billing_mode: 'daily', price_per_day: 200000 };
const dailyState = () => ({
    stay_units: 12, prepaid_units: 0,
    paid: { units: 3, total: 600000 }, awaiting: { units: 0, total: 0 },
    current: { units: 9, rate: 200000, gross: 1800000, net: 1800000, mode: 'daily', discount_pct: 0 },
    billed: null, stale: false,
});
// Почасовая палата: 5 часов по 50 000.
const HOURLY_WARD = { id: 2, name: 'Дневной', billing_mode: 'hourly', price_per_hour: 50000 };
const hourlyState = () => ({
    stay_units: 5, prepaid_units: 0,
    paid: { units: 0, total: 0 }, awaiting: { units: 0, total: 0 },
    current: { units: 5, rate: 50000, gross: 250000, net: 250000, mode: 'hourly', discount_pct: 0 },
    billed: null, stale: false,
});

let admSeq = 100;
async function openCard(ward, state, agoMs) {
    server.state = state; server.billed = null;
    for (const c of [...document.body.children]) document.body.removeChild(c);
    const adm = {
        id: ++admSeq, admission_no: 'A-' + admSeq, pathway: 'therapy', payer_id: null,
        admitted_at: new Date(Date.now() - agoMs).toISOString(),
        accommodation_discount_percent: 0,
        patients: { full_name: 'Тест Пациент', mrn: 'MRN-1' },
    };
    wb.__test_bedDetailModal({ id: 1, code: '1', ward_id: ward.id }, ward, adm, mkEl('div'));
    await tick();
    const overlay = document.body.children.find((c) => c.className === 'modal');
    assert.ok(overlay, 'консоль койки должна открыться');
    // Карточка проживания — та, в которой поле скидки (единственное с max=100).
    const discount = walk(overlay).find((e) => e.tagName === 'INPUT' && e.attrs.max === '100');
    let card = discount;
    while (card && !String(card.className).split(/\s+/).includes('card')) card = card.parentNode;
    assert.ok(card, 'карточка проживания найдена');
    return { card, overlay };
}
const openDaily = () => openCard(DAILY_WARD, dailyState(), 12 * 86400000 + 3600000);
const unitsInput = (card) => walk(card).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number' && e.attrs.max !== '100');

test('срок показан один раз и в сутках — без часов', async () => {
    const { card } = await openDaily();
    const t = textOf(card);
    assert.ok(inOneRow(card, 'В стационаре', '12 сут.'), '«В стационаре — 12 сут.» одной строкой');
    assert.ok(!t.includes('Длительность'), 'второго срока, в часах от поступления, быть не должно');
    assert.doesNotMatch(t, /\d+ (h|d|ч\.)( |$)/, 'ни «0 h», ни «12 d», ни часов');
});

test('дата поступления в карточке проживания не повторяется', async () => {
    const { card } = await openDaily();
    assert.ok(!textOf(card).includes('Дата поступления'), 'она уже есть в карточке пациента — строка «Поступил»');
});

test('ставка стоит в заголовке карточки, отдельной строки под неё нет', async () => {
    const { card } = await openDaily();
    assert.ok(inOneRow(card, 'ACCOMMODATION', '200 000 / день'), 'название и ставка — в одной строке');
    assert.ok(!textOf(card).includes('Ставка'));
});

test('«к оплате» — одна строка: сколько суток и сколько денег', async () => {
    const { card } = await openDaily();
    assert.ok(inOneRow(card, 'К оплате', '9 сут.', '1 800 000 сум'), 'сутки и сумма стоят в одной строке с «К оплате»');
    const t = textOf(card);
    assert.ok(!t.includes('К оплате, дней'));
    assert.ok(!t.includes('×'), 'формул «9 × 200 000» больше нет: они повторяли эту же строку');
});

test('оплаченные сутки показаны отдельно от тех, что к оплате', async () => {
    const { card } = await openDaily();
    assert.ok(inOneRow(card, 'Оплачено', '3 сут.', '600 000 сум'));
});

test('сумма, которую внесут, написана на кнопке и следует за числом суток', async () => {
    const { card } = await openDaily();
    const btn = findBtn(card, 'Внести в счёт');
    assert.ok(textOf(btn).includes('1 800 000 сум'), 'по умолчанию — весь остаток');

    unitsInput(card).type('3');
    assert.ok(textOf(btn).includes('600 000 сум'), 'три дня — 600 000');
    assert.ok(inOneRow(card, 'К оплате', '1 800 000 сум'), 'а «к оплате» остаётся прежним: это долг, а не то, что вносят');

    btn.click();
    await tick();
    assert.strictEqual(server.billed.units, 3, 'на сервер ушло столько суток, сколько набрано');
});

test('пояснение «пока не внесено…» осталось подсказкой у кнопки, а не отдельной строкой', async () => {
    const { card } = await openDaily();
    const btn = findBtn(card, 'Внести в счёт');
    assert.match(btn.getAttribute('title') || '', /Пока не внесено/);
    assert.ok(!textOf(card).includes('Пока не внесено'));
});

test('у поля «Внести суток» осталась пометка, что можно внести вперёд', async () => {
    const { card } = await openDaily();
    assert.ok(inOneRow(card, 'Внести суток', 'можно вперёд'));
    assert.ok(!textOf(card).includes('начислено'), 'сколько начислено, сказано строкой выше — «К оплате»');
});

// «Без часов» — про суточные палаты. Там, где палата оплачивается по часам,
// час и есть единица счёта, и убрать его значило бы спрятать сам расчёт.
test('у палаты с почасовой оплатой срок и ставка остаются в часах', async () => {
    const { card } = await openCard(HOURLY_WARD, hourlyState(), 4.5 * 3600000);
    assert.ok(inOneRow(card, 'ACCOMMODATION', '50 000 / час'));
    assert.ok(inOneRow(card, 'В стационаре', '5 ч.'));
    assert.ok(inOneRow(card, 'К оплате', '5 ч.', '250 000 сум'));
    assert.ok(inOneRow(card, 'Внести часов'));
});

test('на английском карточка переведена целиком', async () => {
    setLang('en');
    try {
        const { card } = await openDaily();
        const t = textOf(card);
        assert.doesNotMatch(t, /[А-Яа-яЁё]/, 'русских слов на английском экране не остаётся: ' + t);
        assert.ok(t.includes('ACCOMMODATION'));
        assert.ok(t.includes('200 000 / day'));
        assert.doesNotMatch(findBtn(card, 'Add to invoice').getAttribute('title') || '', /[А-Яа-яЁё]/);
    } finally {
        setLang('ru');
    }
});
