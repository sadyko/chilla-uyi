// public/js/admin/__tests__/patient-contract.test.mjs
// PATIENT_CONTRACT_V1 — договор на оказание платных услуг печатается из вкладки
// «Документы» карты пациента, заполненный его данными.
//
// Настоящий блок в минимальном DOM против настоящего сервера на базе в памяти
// (как mother-link.test.mjs); окно печати подставное — что в него записали, то и
// «напечатано». Плюс проверки проводки: где блок стоит в карте, где в карте
// вводится паспорт, и что сервер эти колонки знает.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { tableEntry, readableColumns } from '../../../../server/db/schema-registry.js';

// ---- минимальный DOM ----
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
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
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
const printed = [];
let popupsBlocked = false;
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'registrar' } } },
    dispatchEvent() {},
    open() { return popupsBlocked ? null : { closed: false, document: { open() {}, close() {}, write(html) { printed.push(String(html)); } } }; },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// ---- настоящий сервер ----
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
const FULL = 1, BARE = 2;
db.prepare(`INSERT INTO patients (id, mrn, full_name, gender, date_of_birth, phone, address, national_id, passport_number, passport_issued_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(FULL, 'P-1', 'Алиева Мадина Рустамовна', 'female', '1998-04-02', '+998 90 000 00 11', 'г. Ташкент, ул. Навои, 5', '31234567890123', 'AB1234567', 'ИИБ Юнусабадского района, 12.03.2020');
db.prepare('INSERT INTO patients (id, mrn, full_name, gender) VALUES (?,?,?,?)').run(BARE, 'P-2', 'Каримова Нигора', 'female');
db.prepare("UPDATE doc_settings SET clinic_name = 'Chilla Uyi', logo_data_url = ? WHERE id = 1").run(LOGO);

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reg', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { supabase } = await import('../../supabase.js');
const { patientContractRow } = await import('../views/patient-contract.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 3000) {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what);
        await wait(10);
    }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ');
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const lastToast = () => { const c = document.body.children; return c.length ? c[c.length - 1]._text : ''; };
const shown = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<\/?(?:span|b)(?=[\s>])[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
// Карта пациента отдаёт блоку ту же строку, что читает сама: select('*').
async function patientRow(id) {
    const { data, error } = await supabase.from('patients').select('*').eq('id', id).single();
    assert.equal(error, null);
    return data;
}
async function print(el) {
    printed.length = 0;
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    return printed[0];
}

test('во вкладке «Документы» есть договор с кнопкой «Печать»', async () => {
    const el = patientContractRow(await patientRow(FULL));
    const t = textOf(el);
    assert.ok(t.includes('Договор на оказание платных услуг'), t);
    assert.ok(findBtn(el, 'Печать'));
});

test('договор печатается с данными пациента из карты и логотипом клиники', async () => {
    const html = await print(patientContractRow(await patientRow(FULL)));
    const t = shown(html);
    assert.ok(t.includes('Алиева Мадина Рустамовна (ФИО), серия и номер паспорта AB1234567, выдан ИИБ Юнусабадского района, 12.03.2020'));
    assert.ok(t.includes('ПИНФЛ: 31234567890123'));
    assert.ok(t.includes('Тел.: +998 90 000 00 11'));
    assert.ok(t.includes('Адрес: г. Ташкент, ул. Навои, 5'));
    assert.ok(html.includes(`<img class="logo" src="${LOGO}"`), 'логотип из «Настройки → Компания»');
    assert.ok(html.includes('window.print()'));
});

test('паспорта в карте нет — блок говорит об этом, договор печатается с линиями', async () => {
    const el = patientContractRow(await patientRow(BARE));
    assert.ok(/паспорт/i.test(textOf(el)), 'подсказка про паспорт: ' + textOf(el));
    const html = await print(el);
    assert.ok(shown(html).includes('Каримова Нигора (ФИО)'));
    assert.ok(html.includes('class="blank"'));
    assert.ok(!shown(html).includes('undefined'));
});

test('браузер заблокировал окно — об этом сказано', async () => {
    const el = patientContractRow(await patientRow(FULL));
    popupsBlocked = true;
    try {
        printed.length = 0;
        findBtn(el, 'Печать').click();
        await wait(50);
        assert.match(lastToast(), /заблокировал окно печати/);
        assert.equal(printed.length, 0);
    } finally { popupsBlocked = false; }
});

// ---------------------------------------------------------------------------
// Проводка: карта, регистрация, сервер
// ---------------------------------------------------------------------------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('карта пациента ставит договор во вкладку «Документы» — над списком документов', () => {
    const card = read('public', 'js', 'admin', 'views', 'patient-card.js');
    assert.match(card, /import \{ patientContractRow \} from '\.\/patient-contract\.js/);
    const docs = card.slice(card.indexOf('function renderDocs()'), card.indexOf('function labDayRows()'));
    const mount = docs.indexOf('patientContractRow(patient)');
    const list = docs.indexOf('wrap.appendChild(listEl)');
    assert.ok(mount >= 0 && list > mount, 'договор стоит до списка документов');
});

test('паспорт вводится при регистрации и правится в карте', () => {
    const reg = read('public', 'js', 'admin', 'views', 'registration.js');
    assert.match(reg, /name: 'passport_number'/);
    assert.match(reg, /name: 'passport_issued_by'/);
    const card = read('public', 'js', 'admin', 'views', 'patient-card.js');
    assert.match(card, /passport_number: \w+\.value\.trim\(\)/);
    assert.match(card, /passport_issued_by: \w+\.value\.trim\(\)/);
    assert.match(card, /kvRow\('Паспорт', p\.passport_number\)/);
});

test('сервер читает и пишет паспорт пациента', () => {
    for (const col of ['passport_number', 'passport_issued_by']) {
        assert.ok(readableColumns('patients').includes(col), 'не читается ' + col);
        assert.ok(tableEntry('patients').write.insert.columns.includes(col), 'не вставляется ' + col);
        assert.ok(tableEntry('patients').write.update.columns.includes(col), 'не правится ' + col);
    }
    // И в «Настройки → Пациенты» (форма и шаблон импорта) эти поля есть.
    assert.match(read('public', 'js', 'admin', 'sections.js'), /key: 'passport_number'/);
    assert.match(read('public', 'js', 'admin', 'views', 'section-import-export.js'), /key: 'passport_number'/);
});
