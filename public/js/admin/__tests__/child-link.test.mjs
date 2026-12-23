// public/js/admin/__tests__/child-link.test.mjs
// CHILD_LINK_V1 — блок «Ребёнок» в карточке койки матери.
//
// Зеркало блока «Мать» (MOTHER_LINK_V1): у матери на карточке койки видно её
// ребёнка — если он привязан (с его карточки или с её), где он лежит и сколько
// ему дней; оттуда открывается его профиль и его карточка койки. Без привязки
// блока нет (решение клиники: «show her baby here — if linked»).
//
// Настоящий блок в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { admitPatient } from '../../../../server/services/rpc/inpatient.js';
import { childLinksOf, parentLinksOf } from '../../shared/mother-link.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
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
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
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
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 1, role: 'nurse' } } },
    dispatchEvent() {}, addEventListener() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- настоящий сервер ----
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)').run('nurse', hashPassword('password1'), 'Медсестра', 'nurse');
const ins = db.prepare('INSERT INTO patients (id, mrn, full_name, gender, phone, date_of_birth) VALUES (?,?,?,?,?,?)');
const MOM = 9, BABY = 10, TWIN = 11, ADULT = 12, LONER = 13;
ins.run(MOM, 'P-MOM', 'Алиева Нигора Рустамовна', 'female', '+998900000021', '1996-04-02');
ins.run(BABY, 'P-BABY', 'Алиев Малыш', 'male', '', iso(daysAgo(3)));
ins.run(TWIN, 'P-TWIN', 'Алиева Малышка', 'female', '', iso(daysAgo(3)));
ins.run(ADULT, 'P-ADULT', 'Каримов Взрослый', 'male', '', '1990-03-14');
ins.run(LONER, 'P-LONER', 'Юсупов Младенец', 'male', '', iso(daysAgo(40)));
// Мать (9) — родитель обоих младенцев; пара лежит меньшим id вперёд.
db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent'), (?, ?, 'parent')").run(MOM, BABY, MOM, TWIN);
db.prepare("INSERT INTO wards (id, name, price_per_day) VALUES (100, '100', 0), (201, '201', 3000000)").run();
db.prepare("INSERT INTO beds (id, code, ward_id) VALUES (1, '1', 100), (2, '2', 100), (3, '1', 201)").run();
const NURSE = { id: 1, role: 'nurse' };
admitPatient(db, { patient_id: MOM, bed_id: 3 }, NURSE);
const BABY_ADM = admitPatient(db, { patient_id: BABY, bed_id: 1 }, NURSE).admission;   // близнец не госпитализирован

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'nurse', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const data = await import('../data.js');
const wb = await import('../views/ward-beds.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 3000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const findBtns = (root, label) => walk(root).filter((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const toneOf = (el) => { const s = String(el.children[0].style.background || ''); return s.includes('--ok-') ? 'green' : s.includes('--crit-') ? 'red' : s.includes('--warn-') ? 'amber' : 'other'; };
const modals = () => document.body.children.filter((c) => c.className === 'modal');
const reset = () => { for (const c of [...document.body.children]) document.body.removeChild(c); };

// ---------------------------------------------------------------------------
// Правило: дети пациента среди строк родственников
// ---------------------------------------------------------------------------
test('childLinksOf — дети пациента: пара «родитель» в любом порядке; родители не считаются', () => {
    const rows = [
        { id: 1, patient_id_a: 9, patient_id_b: 10, relation_type: 'parent' },   // 9 — родитель 10
        { id: 2, patient_id_a: 5, patient_id_b: 9, relation_type: 'child' },     // 5 — ребёнок 9
        { id: 3, patient_id_a: 2, patient_id_b: 9, relation_type: 'parent' },    // 2 — родитель 9
        { id: 4, patient_id_a: 9, patient_id_b: 30, relation_type: 'spouse' },
    ];
    assert.deepEqual(childLinksOf(rows, 9), [{ relId: 1, id: 10 }, { relId: 2, id: 5 }]);
    assert.deepEqual(parentLinksOf(rows, 9), [{ relId: 3, id: 2 }]);
    assert.deepEqual(childLinksOf(rows, '9'), [{ relId: 1, id: 10 }, { relId: 2, id: 5 }], 'id как текст — то же');
    assert.deepEqual(childLinksOf([], 9), []);
});

test('loadChildrenForPatient — дети с датой рождения и тем, где лежат', async () => {
    const kids = await data.loadChildrenForPatient(MOM);
    assert.deepEqual(kids.map((k) => k.name), ['Алиев Малыш', 'Алиева Малышка']);
    assert.equal(kids[0].mrn, 'P-BABY');
    assert.equal(kids[0].dob, iso(daysAgo(3)));
    assert.equal(kids[0].admission.ward_name, '100');
    assert.equal(kids[0].admission.bed_code, '1');
    assert.equal(kids[0].admission.id, BABY_ADM.id);
    assert.equal(kids[1].admission, null, 'близнец не госпитализирован');
    assert.deepEqual(await data.loadChildrenForPatient(ADULT), []);
});

// ---------------------------------------------------------------------------
// Блок
// ---------------------------------------------------------------------------
test('у младенца и у взрослого без детей блока нет', async () => {
    reset();
    const a = wb.__test_childBlock(BABY);
    const b = wb.__test_childBlock(ADULT);
    await wait(300);
    assert.equal(textOf(a), '');
    assert.equal(textOf(b), '');
});

test('у матери — зелёный блок «Дети»: имя, возраст, где лежит; не госпитализированный — так и подписан', async () => {
    reset();
    const el = wb.__test_childBlock(MOM, { onNavigate() {} });
    await until(() => textOf(el).includes('Алиев Малыш'), 'блок детей');
    assert.equal(toneOf(el), 'green');
    const t = textOf(el);
    assert.ok(t.includes('Дети'), t);
    assert.ok(t.includes('3 дн.'), 'возраст в днях: ' + t);
    assert.ok(t.includes('100 · 1'), 'палата и койка: ' + t);
    assert.ok(t.includes('Алиева Малышка'));
    assert.ok(t.includes('не в стационаре'), t);
    assert.equal(findBtns(el, 'Профиль').length, 2, 'профиль — у каждого ребёнка');
    assert.equal(findBtns(el, 'Койка').length, 1, 'карточка койки — только у лежащего');
});

test('один ребёнок — заголовок «Ребёнок»', async () => {
    reset();
    db.prepare('DELETE FROM patient_relationships WHERE patient_id_b = ?').run(TWIN);
    try {
        const el = wb.__test_childBlock(MOM);
        await until(() => textOf(el).includes('Алиев Малыш'), 'блок');
        assert.ok(textOf(el).includes('Ребёнок') && !textOf(el).includes('Дети'), textOf(el));
    } finally {
        db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent')").run(MOM, TWIN);
    }
});

test('«Профиль» закрывает карточку койки и открывает карту ребёнка', async () => {
    reset();
    const opened = []; let left = 0;
    const el = wb.__test_childBlock(MOM, { onNavigate: (view, payload) => opened.push({ view, payload }), onLeave: () => { left++; } });
    await until(() => findBtn(el, 'Профиль'), 'кнопку');
    findBtns(el, 'Профиль')[0].click();
    assert.equal(left, 1);
    assert.deepEqual(opened, [{ view: 'patient-card', payload: { id: BABY, full_name: 'Алиев Малыш', mrn: 'P-BABY' } }]);
});

test('«Койка» открывает карточку койки ребёнка поверх', async () => {
    reset();
    const root = mkEl('div');
    const el = wb.__test_childBlock(MOM, { root });
    await until(() => findBtn(el, 'Койка'), 'кнопку');
    findBtn(el, 'Койка').click();
    const m = await until(() => modals()[0], 'карточку койки ребёнка');
    await until(() => textOf(m).includes('Алиев Малыш') && textOf(m).includes(BABY_ADM.admission_no), 'содержимое карточки');
});

test('сбой чтения связи — жёлтая плашка с «Повторить», а не пустота', async () => {
    reset();
    const working = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => (String(opts.body || '').includes('patient_relationships')
        ? { ok: false, status: 500, json: async () => ({ error: { message: 'сервер недоступен' } }) }
        : working(url, opts));
    let el;
    try {
        el = wb.__test_childBlock(MOM);
        await until(() => textOf(el).includes('Не удалось загрузить'), '«Не удалось загрузить»');
    } finally { globalThis.fetch = working; }
    assert.equal(toneOf(el), 'amber');
    findBtn(el, 'Повторить').click();
    await until(() => textOf(el).includes('Алиев Малыш'), 'блок после повтора');
});

// ---- проводка и строки ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('карточка койки ставит блок «Дети» сразу под блоком «Мать»', () => {
    const src = read('public', 'js', 'admin', 'views', 'ward-beds.js');
    assert.match(src, /const childEl = childBlock\(adm\.patient_id, \{/);
    const left = src.slice(src.indexOf('function paintLeft()'));
    const mother = left.indexOf('motherEl,');
    const child = left.indexOf('childEl,');
    assert.ok(mother > -1 && child > mother && child - mother < 400, 'childEl стоит сразу после motherEl');
});

test('каждая русская строка блока есть в словаре на трёх языках', async () => {
    const { STRINGS } = await import('../i18n-strings.js');
    const src = read('public', 'js', 'admin', 'views', 'ward-beds.js');
    const block = src.slice(src.indexOf('function childBlock('), src.indexOf('// Bed detail + discharge'));
    assert.ok(block.length > 500, 'блок не найден');
    const code = block.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 8, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
});
