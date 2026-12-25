// EASYMED_REVIEW clinical-inpatient-2 / -4 — консоль койки говорит правду о деньгах.
//
// Выписка счёт не создаёт (ACCOMMODATION_AS_SERVICE_V1), а окно обещало «Итог
// посчитает сервер и добавит в новый счёт», и после выписки всплывало «счёт за
// проживание в кассе». Выписанный пациент уходит с табло коек, и невнесённое
// проживание и строки без счёта выставить становилось негде. Окно выписки
// теперь говорит, что выписка ничего не выставляет, и показывает, что осталось
// без счёта.
//
// После перевода сутки в прежней палате стоят по её цене (сервер); сумма на
// кнопке «Внести в счёт» обязана совпасть с тем, что сервер выставит.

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

// «Сервер»: состояние проживания, строки стационара и что ему прислали.
const server = { state: null, lines: [], calls: [], billed: null };
globalThis.fetch = async (url, opts = {}) => {
    const ok = (data) => ({ ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
    let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
    const name = String(url).split('/api/rpc/')[1];
    if (name === undefined) {
        // /api/db: строки госпитализации — наши, остальное пусто.
        if (body.table === 'admission_services' && body.op === 'select') return ok(server.lines);
        return ok([]);
    }
    server.calls.push(name);
    if (name === 'accommodation_state') return ok(server.state);
    if (name === 'bill_accommodation') { server.billed = body; return ok({ line: { total: 0 } }); }
    if (name === 'discharge_patient') return ok({ admission: { id: body.admission_id, status: 'discharged' }, invoice_id: null });
    return ok(null);
};

const wb = await import('../views/ward-beds.js');
const { setLang } = await import('../i18n.js');

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const modals = () => document.body.children.filter((c) => c.className === 'modal');

// Пять суток по 300 000, «Внести в счёт» не нажимали; одна услуга без счёта,
// одна уже в счёте.
const WARD = { id: 1, name: '201', billing_mode: 'daily', price_per_day: 300000 };
const dueState = () => ({
    stay_units: 5, prepaid_units: 0,
    invoiced: { units: 0, total: 0 }, paid: { units: 0, total: 0 }, awaiting: { units: 0, total: 0 },
    current: { units: 5, rate: 300000, gross: 1500000, net: 1500000, mode: 'daily', discount_pct: 0,
               parts: [{ units: 5, rate: 300000 }] },
    billed: null, stale: false,
});
const LINES = [
    { id: 12, service_id: 2, clinic_item_id: null, quantity: 1, unit_price: 30000, total: 30000, status: 'completed',
      invoice_item_id: 99, billable: 1, notes: null, services: { name: 'Капельница' } },
    { id: 11, service_id: 1, clinic_item_id: null, quantity: 1, unit_price: 50000, total: 50000, status: 'added',
      invoice_item_id: null, billable: 1, notes: null, services: { name: 'Перевязка' } },
];

let admSeq = 200;
async function openConsole(ward, state, lines, agoMs) {
    server.state = state; server.lines = lines; server.calls = []; server.billed = null;
    for (const c of [...document.body.children]) document.body.removeChild(c);
    const adm = {
        id: ++admSeq, admission_no: 'A-' + admSeq, pathway: 'therapy', payer_id: null,
        admitted_at: new Date(Date.now() - agoMs).toISOString(),
        accommodation_discount_percent: 0,
        patients: { full_name: 'Тестов Тест', mrn: 'MRN-1' },
    };
    wb.__test_bedDetailModal({ id: 1, code: '1', ward_id: ward.id }, ward, adm, mkEl('div'));
    await tick();
    const overlay = modals()[0];
    assert.ok(overlay, 'консоль койки должна открыться');
    return overlay;
}
async function openDischarge() {
    const overlay = await openConsole(WARD, dueState(), LINES, 5 * 86400000 + 3600000);
    findBtn(overlay, 'Выписать').click();
    await tick();
    const dlg = modals().find((m) => m !== overlay);
    assert.ok(dlg, 'окно выписки открылось');
    return dlg;
}
const bodyOf = (dlg) => walk(dlg).find((e) => e.className === 'modal-body');

test('окно выписки не обещает счёт, которого выписка не создаёт', async () => {
    const t = textOf(bodyOf(await openDischarge()));
    assert.ok(!t.includes('добавит в новый счёт'), 'выписка счёт не создаёт: ' + t);
    assert.ok(t.includes('Выписка сама счёт не выставляет'), t);
});

test('окно выписки показывает, что осталось без счёта: проживание и услуги', async () => {
    const t = textOf(bodyOf(await openDischarge()));
    assert.match(t, /Проживание, ещё не в счёте 5 сут\. · 1 500 000 сум/, t);
    assert.match(t, /Услуги и товары без счёта 1 · 50 000 сум/, 'уже выставленная услуга сюда не входит: ' + t);
    assert.ok(t.includes('до выписки'), 'подсказка: выставить надо до выписки — ' + t);
});

test('если всё выставлено, окно так и говорит', async () => {
    const st = dueState();
    st.current = { ...st.current, units: 0, gross: 0, net: 0, parts: [] };
    st.invoiced = { units: 5, total: 1500000 };
    const overlay = await openConsole(WARD, st, [LINES[0]], 5 * 86400000 + 3600000);
    findBtn(overlay, 'Выписать').click();
    await tick();
    const t = textOf(bodyOf(modals().find((m) => m !== overlay)));
    assert.ok(t.includes('Всё выставлено в счёт.'), t);
    assert.ok(!t.includes('ещё не в счёте'), t);
});

test('после выписки тост не говорит «счёт в кассе», а называет сумму без счёта', async () => {
    const dlg = await openDischarge();
    findBtn(dlg, 'Выписать').click();
    await tick(80);
    assert.ok(server.calls.includes('discharge_patient'));
    const toastEl = walk(document.body).filter((e) => e.className === 'toast').pop();
    assert.ok(toastEl, 'тост показан');
    const t = toastEl.textContent;
    assert.ok(!t.includes('в кассе'), 'счёта за проживание нет — в кассе его тоже нет: ' + t);
    assert.ok(t.includes('Пациент выписан'), t);
    assert.ok(t.includes('1 550 000'), 'без счёта осталось 1 500 000 + 50 000: ' + t);
});

test('на английском окно выписки переведено', async () => {
    setLang('en');
    try {
        const t = textOf(bodyOf(await openDischarge()));
        assert.doesNotMatch(t, /[А-Яа-яЁё]/, 'русских слов на английском экране не остаётся: ' + t);
    } finally {
        setLang('ru');
    }
});

// clinical-inpatient-4 — сумма на кнопке считается по палатам, как на сервере.
test('после перевода сумма на «Внести в счёт» — по палатам, а не по текущей ставке', async () => {
    const VIP = { id: 2, name: 'VIP', billing_mode: 'daily', price_per_day: 600000 };
    const st = {
        stay_units: 6, prepaid_units: 0,
        invoiced: { units: 0, total: 0 }, paid: { units: 0, total: 0 }, awaiting: { units: 0, total: 0 },
        current: { units: 6, rate: 600000, gross: 2000000, net: 2000000, mode: 'daily', discount_pct: 0,
                   parts: [{ units: 4, rate: 200000 }, { units: 2, rate: 600000 }] },
        billed: null, stale: false,
    };
    const overlay = await openConsole(VIP, st, [], 6 * 86400000 + 3600000);
    const btn = findBtn(overlay, 'Внести в счёт');
    assert.ok(textOf(btn).includes('2 000 000 сум'), 'весь остаток — как на сервере: ' + textOf(btn));
    const units = walk(overlay).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'number' && e.attrs.max !== '100');
    units.type('4');
    assert.ok(textOf(btn).includes('800 000 сум'), 'первые 4 сут. — в палате за 200 000: ' + textOf(btn));
    units.type('7');
    assert.ok(textOf(btn).includes('2 600 000 сум'), 'сутки вперёд — по текущей палате: ' + textOf(btn));
});
