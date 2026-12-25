// EASYMED_REVIEW clinical-inpatient-8 / -9 — консоль койки: плательщик и выписка.
//
// -8: у стационара с плательщиком (страховая, фонд, организация) кнопки
// «Сформировать счёт» нет — строки списываются на плательщика автоматически
// (afterLineAdd → autoBillCoverer). Блок проживания звал после «Внести в счёт»
// только перезагрузку, и строка проживания так и оставалась без счёта: выставить
// её плательщику было нечем.
//
// -9: окно выписки всегда отправляло discount_percent = сохранённой скидке, и
// сервер считал это НОВОЙ скидкой: медсестра и регистратор получали 403 на
// выписке, если скидку однажды сохранили. Сохранённую скидку сервер берёт сам.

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

// «Сервер»: состояние проживания, строки стационара и каждый вызов RPC с телом.
const server = { state: null, lines: [], calls: [] };
const ACC_LINE = { id: 31, service_id: null, clinic_item_id: null, quantity: 2, unit_price: 300000, total: 600000,
    status: 'added', invoice_item_id: null, billable: 1, notes: 'ACCOMMODATION · 201 · K1', services: null };
globalThis.fetch = async (url, opts = {}) => {
    const ok = (data) => ({ ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } });
    let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch { /* not ours */ }
    const name = String(url).split('/api/rpc/')[1];
    if (name === undefined) {
        if (body.table === 'admission_services' && body.op === 'select') return ok(server.lines);
        return ok([]);
    }
    server.calls.push({ name, body });
    if (name === 'accommodation_state') return ok(server.state);
    if (name === 'bill_accommodation') { server.lines = [{ ...ACC_LINE }, ...server.lines]; return ok({ line: { ...ACC_LINE } }); }
    if (name === 'create_invoice_for_admission') {
        for (const l of server.lines) if (body.admission_service_ids.includes(l.id)) l.invoice_item_id = 900 + l.id;
        return ok({ invoice: { id: 5, invoice_number: 'INV-5', payer_id: body.payer_id } });
    }
    if (name === 'discharge_patient') return ok({ admission: { id: body.admission_id, status: 'discharged' }, invoice_id: null });
    return ok(null);
};

const wb = await import('../views/ward-beds.js');

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const modals = () => document.body.children.filter((c) => c.className === 'modal');
const callsOf = (name) => server.calls.filter((c) => c.name === name);

const WARD = { id: 1, name: '201', billing_mode: 'daily', price_per_day: 300000 };
const dueState = () => ({
    stay_units: 2, prepaid_units: 0,
    invoiced: { units: 0, total: 0 }, paid: { units: 0, total: 0 }, awaiting: { units: 0, total: 0 },
    current: { units: 2, rate: 300000, gross: 600000, net: 600000, mode: 'daily', discount_pct: 0,
               parts: [{ units: 2, rate: 300000 }] },
    billed: null, stale: false,
});

let admSeq = 400;
async function openConsole({ payerId = null, discount = 0 } = {}) {
    server.state = dueState(); server.lines = []; server.calls = [];
    for (const c of [...document.body.children]) document.body.removeChild(c);
    const adm = {
        id: ++admSeq, admission_no: 'A-' + admSeq, pathway: 'therapy', payer_id: payerId,
        admitted_at: new Date(Date.now() - 2 * 86400000 - 3600000).toISOString(),
        accommodation_discount_percent: discount,
        patients: { full_name: 'Выдуманов Тест', mrn: 'MRN-2' },
    };
    wb.__test_bedDetailModal({ id: 1, code: 'K1', ward_id: WARD.id }, WARD, adm, mkEl('div'));
    await tick();
    const overlay = modals()[0];
    assert.ok(overlay, 'консоль койки должна открыться');
    return { overlay, adm };
}

test('плательщик: «Внести в счёт» списывает проживание на счёт плательщика', async () => {
    const { overlay, adm } = await openConsole({ payerId: 7 });
    assert.ok(!findBtn(overlay, 'Сформировать счёт'), 'у плательщика ручной кнопки счёта нет');
    findBtn(overlay, 'Внести в счёт').click();
    await tick(120);
    assert.equal(callsOf('bill_accommodation').length, 1, 'проживание внесено');
    const inv = callsOf('create_invoice_for_admission');
    assert.equal(inv.length, 1, 'строку проживания надо выставить плательщику — иначе её не выставит никто');
    assert.equal(inv[0].body.payer_id, 7);
    assert.equal(inv[0].body.admission_id, adm.id);
    assert.deepEqual(inv[0].body.admission_service_ids, [ACC_LINE.id]);
});

test('платит пациент: «Внести в счёт» счёт сам не выставляет (его формирует кнопка)', async () => {
    const { overlay } = await openConsole({ payerId: null });
    findBtn(overlay, 'Внести в счёт').click();
    await tick(120);
    assert.equal(callsOf('bill_accommodation').length, 1);
    assert.equal(callsOf('create_invoice_for_admission').length, 0);
    assert.ok(findBtn(overlay, 'Сформировать счёт'), 'у пациента кнопка «Сформировать счёт» есть');
});

test('выписка не присылает сохранённую скидку как новую — сервер берёт её сам', async () => {
    const { overlay, adm } = await openConsole({ discount: 10 });
    findBtn(overlay, 'Выписать').click();
    await tick();
    const dlg = modals().find((m) => m !== overlay);
    assert.ok(dlg, 'окно выписки открылось');
    findBtn(dlg, 'Выписать').click();
    await tick(80);
    const d = callsOf('discharge_patient');
    assert.equal(d.length, 1);
    assert.equal(d[0].body.admission_id, adm.id);
    assert.ok(!('discount_percent' in d[0].body),
        'discount_percent на выписке — это НОВАЯ скидка (403 медсестре): ' + JSON.stringify(d[0].body));
});
