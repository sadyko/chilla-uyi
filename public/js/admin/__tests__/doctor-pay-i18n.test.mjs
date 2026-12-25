// DOCTOR_PAY_I18N_V1 (ревью finance-3) — «Настройки → Зарплата врачей» по-английски и по-узбекски.
// Заголовок, «Выбрать все показанные», «Все врачи» и часть предупреждений были переведены, а
// шаги «1. Услуги» / «2. Доля врача, %» / «3. Применить к», поиск, «напр. 30», «Нет услуг.»,
// «В клинике нет врачей.», «Выберите врачей:», «Выберите хотя бы одну услугу.» — нет: ключей
// не было. Счётчик внизу склеивался из кусков ('Услуг: ' + n + ' · Врачей: ' + m), такой
// текст не переводится никогда — теперь это строка с полями {s} и {d}.
// Заглушка DOM — как в doctor-pay.test.mjs; /api/db отвечает списками из теста.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
const VIEW = fs.readFileSync(path.join(HERE, '..', 'views', 'doctor-pay.js'), 'utf8');

const NEW = [
    'Поиск услуги…', 'Нет услуг.', 'напр. 30', 'В клинике нет врачей.', 'Выберите врачей:',
    'Выберите хотя бы одну услугу.', '1. Услуги', '2. Доля врача, %', '3. Применить к',
    'Услуг: {s} · Врачей: {d}', 'Услуг: {s} · Все врачи',
];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('надписи «Зарплаты врачей» есть в словаре на en и uz', () => {
    for (const s of NEW) {
        assert.ok(STRINGS[s], 'нет строки: ' + s);
        assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
        assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
        assert.notEqual(STRINGS[s].en, s, 'en не переведён: ' + s);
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

test('надписи стоят в doctor-pay.js буква в букву', () => {
    for (const s of NEW) assert.ok(VIEW.includes("'" + s + "'"), 'нет надписи ' + s);
});

// ---- экран ----------------------------------------------------------------------------------
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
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
    if (el.tagName === 'TEMPLATE') {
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
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null, dispatchEvent() {} };
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

let SERVICES = [];
let DOCTORS = [];
globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (String(url) !== '/api/db') throw new Error('нет такого адреса в тесте: ' + url);
    const data = body.table === 'services' ? SERVICES : body.table === 'users' ? DOCTORS : [];
    return { ok: true, status: 200, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const { renderDoctorPay } = await import('../views/doctor-pay.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const labels = (root) => all(root).filter((n) => n.tagName === 'LABEL').map((n) => flat(textOf(n)));
const inputAttrs = (root) => all(root).filter((n) => n.tagName === 'INPUT').flatMap((n) => Object.values(n.attrs));
const counter = (root) => flat(all(root).find((n) => n.tagName === 'SPAN' && /:/.test(n._text) && n.className === 'muted')._text);
const tickRow = (root, label) => {
    const lab = all(root).find((n) => n.tagName === 'LABEL' && flat(textOf(n)).startsWith(label));
    assert.ok(lab, 'нет строки «' + label + '»: ' + flat(textOf(root)));
    const cb = all(lab).find((n) => n.tagName === 'INPUT');
    cb.checked = true; fire(cb, 'change');
};
const pickMode = (root, val) => {
    const r = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'radio' && n.attrs.value === val);
    r.checked = true; fire(r, 'change');
};
const applyBtn = (root) => all(root).filter((n) => n.tagName === 'BUTTON').at(-1);
async function inLang(code, fn) {
    setLang(code);
    try { return await fn(); } finally { setLang('ru'); }
}
async function screen(services, doctors) {
    SERVICES = services; DOCTORS = doctors;
    const root = mkEl('div');
    await renderDoctorPay(root);
    return root;
}
const SVC = [{ id: 1, name: 'Test consult', active: 1 }, { id: 2, name: 'Test scan', active: 1 }];
const DOC = [{ id: 7, full_name: 'Doctor One', specialty: '', service_rates: [{ service_id: 1, pct: 30, branches: [] }] }];

test('экран по-английски: шаги, поиск, «e.g. 30», «Choose the doctors:» и счётчик', () => inLang('en', async () => {
    const root = await screen(SVC, DOC);
    const ls = labels(root);
    for (const l of ['1. Services', "2. Doctor's share, %", '3. Apply to']) assert.ok(ls.includes(l), 'нет «' + l + '» в: ' + ls.join(' | '));
    const attrs = inputAttrs(root);
    assert.ok(attrs.includes('Search for a service…'), attrs.join(' | '));
    assert.ok(attrs.includes('e.g. 30'), attrs.join(' | '));
    assert.ok(flat(textOf(root)).includes('Choose the doctors:'));
    assert.equal(counter(root), 'Services: 0 · All doctors');
    tickRow(root, 'Test consult');
    assert.equal(counter(root), 'Services: 1 · All doctors');
    pickMode(root, 'selected');
    assert.equal(counter(root), 'Services: 1 · Doctors: 0');
    tickRow(root, 'Doctor One');
    assert.equal(counter(root), 'Services: 1 · Doctors: 1');
}));

test('«Apply share» без услуги — «Select at least one service.» по-английски', () => inLang('en', async () => {
    const root = await screen(SVC, DOC);
    fire(applyBtn(root), 'click');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(lastToast().textContent, 'Select at least one service.');
    assert.equal(lastToast().dataset.kind, 'warn');
}));

test('пустые списки по-английски: «No services.» и «The clinic has no doctors.»', () => inLang('en', async () => {
    const t = flat(textOf(await screen([], [])));
    assert.ok(t.includes('No services.'), t);
    assert.ok(t.includes('The clinic has no doctors.'), t);
}));

test('экран по-узбекски', () => inLang('uz', async () => {
    const root = await screen(SVC, DOC);
    const ls = labels(root);
    for (const l of ['1. Услуги', '2. Доля врача, %', '3. Применить к']) assert.ok(ls.includes(STRINGS[l].uz), 'нет uz «' + l + '» в: ' + ls.join(' | '));
    assert.ok(inputAttrs(root).includes(STRINGS['Поиск услуги…'].uz));
    assert.equal(counter(root), 'Xizmatlar: 0 · Barcha shifokorlar');
    tickRow(root, 'Test consult');
    pickMode(root, 'selected');
    assert.equal(counter(root), 'Xizmatlar: 1 · Shifokorlar: 0');
    const empty = flat(textOf(await screen([], [])));
    assert.ok(empty.includes(STRINGS['Нет услуг.'].uz) && empty.includes(STRINGS['В клинике нет врачей.'].uz), empty);
}));

test('по-русски счётчик — прежний текст', async () => {
    const root = await screen(SVC, DOC);
    assert.equal(counter(root), 'Услуг: 0 · Все врачи');
    tickRow(root, 'Test consult');
    pickMode(root, 'selected');
    assert.equal(counter(root), 'Услуг: 1 · Врачей: 0');
});
