// public/js/admin/__tests__/doc-requisites.test.mjs
// COMPANY_REQUISITES_V1 — ИНН и юридическое название «Компании» на бланках.
//
// Конструктор документов, счёт, чек и квитанция печатают ИНН и юридическое
// название клиники (подвал и шапка бланка). Брали их из window.CLINIC, а его
// строит get_clinic_by_slug — тот отвечает и ДО входа, поэтому налоговых
// реквизитов в нём нет и не должно быть. Итог: введённые в «Настройки →
// Компания» ИНН и название на бланки не попадали никогда.
//
// Теперь бланки читают их сами, после входа (/api/db), и «Компания» после
// сохранения сразу сообщает новые значения. До входа их по-прежнему не видно.
//
// Настоящие doc-settings.js, экран «Компания» и сервер (база в памяти); окно
// печати подставное — что в него записали, то и «напечатано». Значения
// реквизитов — заведомо выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM, как в соседних тестах видов ----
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
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'admin' } } },
    dispatchEvent() {},
    open() { return { closed: false, document: { open() {}, close() {}, write(html) { printed.push(String(html)); } } }; },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
addUser.run('admin', hashPassword('password1'), 'Администратор', 'admin');
addUser.run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
const LEGAL = 'ООО «ТЕСТ»';
const TAX = '000 000 000';
db.prepare("UPDATE doc_settings SET clinic_name = 'Тестовая клиника', legal_name = ?, tax_id = ? WHERE id = 1").run(LEGAL, TAX);

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
async function login(username) {
    const res = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const cookies = { admin: await login('admin'), reg: await login('reg') };
let who = null;                 // null — ещё не вошли: запросы без сессии
let requisitesReadFails = false;  // «сервер не отдал строку doc_settings»
const docSettingsReads = [];
globalThis.fetch = (url, opts = {}) => {
    const isDocSettings = String(url).startsWith('/api/db') && String(opts.body || '').includes('"table":"doc_settings"');
    if (isDocSettings) docSettingsReads.push(who);
    if (requisitesReadFails && isDocSettings) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
    }
    const headers = { ...(opts.headers || {}) };
    if (who) headers.Cookie = cookies[who];
    return realFetch(base + url, { ...opts, headers });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { supabase } = await import('../../supabase.js');
const { initClinicContext, ensureClinicContext } = await import('../clinic-context.js?v=localclinic2');
// Тот же адрес модуля, что у admin.js и всех экранов печати: один экземпляр.
const docSettings = await import('../views/doc-settings.js?v=sep04cut');
const { renderDocumentsSettings } = await import('../views/documents-settings.js');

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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
function inputFor(root, label) {
    const f = walk(root).find((e) => e.className === 'field' && e.children[0] && e.children[0].tagName === 'LABEL' && textOf(e.children[0]) === label);
    assert.ok(f, 'нет поля «' + label + '»');
    return f.children.find((c) => c.tagName === 'INPUT');
}
const shown = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const row = () => db.prepare('SELECT legal_name, tax_id FROM doc_settings WHERE id = 1').get();

const ACT = { docNo: 'ACT-26-00001', patient: [['ФИО', 'Тестов Т.']], items: [{ name: 'Консультация', qty: 1, price: 100000 }], subtotal: 100000, total: 100000 };
const RECEIPT = {
    date: '01.01.2026 10:00', patientName: 'Тестов Т.', mrn: 'P-1', cashier: 'Кассир К.', method: 'Наличные', payMethod: 'Наличные',
    docNo: 'INV-26-00001-1', items: [{ name: 'Консультация', qty: 1, price: 100000 }], subtotal: 100000, discount: 0, total: 100000, paid: 100000,
};
function print(type, data) {
    printed.length = 0;
    docSettings.printableSheet({ type, data });
    assert.equal(printed.length, 1, 'окно печати');
    return shown(printed[0]);
}

// ---- сами проверки (по порядку: до входа → вход → печать → «Компания») ----

test('до входа реквизитов нет: ни в window.CLINIC, ни в бланке', async () => {
    await initClinicContext(supabase);          // boot(): до входа /api/rpc отвечает 401
    await docSettings.loadDocBrandingAsync();   // без сессии — ничего не читает
    assert.deepEqual(docSettingsReads, [], 'до входа doc_settings не читается');
    const s = docSettings.loadDocSettings();
    assert.equal(s.taxId, '');
    assert.ok(!s.legalName);
});

test('window.CLINIC после входа реквизитов не несёт — одного его бланку мало', async () => {
    who = 'reg';
    const clinic = await ensureClinicContext(supabase);
    assert.ok(clinic && clinic.id, 'клиника определилась');
    assert.ok(!('tax_id' in clinic) && !('legal_name' in clinic), 'get_clinic_by_slug их не отдаёт');
    assert.equal(docSettings.loadDocSettings().taxId, '', 'а без отдельного чтения ИНН так и пуст');
});

test('после входа ИНН и юридическое название попадают в акт и чек', async () => {
    await docSettings.loadDocBrandingAsync();   // onAuthed() в admin.js
    assert.deepEqual(docSettingsReads, ['reg'], 'читает сотрудник, после входа');
    const s = docSettings.loadDocSettings();
    assert.equal(s.taxId, TAX);
    assert.equal(s.legalName, LEGAL);

    const act = print('act', ACT);
    assert.ok(act.includes(LEGAL), 'юридическое название в подвале акта');
    assert.ok(act.includes(TAX), 'и ИНН');
    assert.ok(print('fiscal', RECEIPT).includes('ИНН: ' + TAX), 'ИНН в шапке чека');
});

test('сбой чтения не стирает известные реквизиты', async () => {
    requisitesReadFails = true;
    try { await docSettings.loadDocBrandingAsync(); }
    finally { requisitesReadFails = false; }
    assert.equal(docSettings.loadDocSettings().taxId, TAX);
    assert.equal(docSettings.loadDocSettings().legalName, LEGAL);
});

test('своя шапка в конструкторе: реквизиты «Компании» её не перекрывают', () => {
    const own = docSettings.applyCompanyBranding({ ...docSettings.DEFAULT_DOC_SETTINGS, useCompanyIdentity: false, taxId: 'СВОЙ ИНН' });
    assert.equal(own.taxId, 'СВОЙ ИНН');
    assert.ok(!own.legalName);
});

test('«Компания» сохранила реквизиты — бланк видит новые сразу, пустой ИНН не залёживается', async () => {
    who = 'admin';
    const screen = mkEl('div');
    await renderDocumentsSettings(screen, {});
    const save = async (legal, tax) => {
        inputFor(screen, 'Юридическое название').type(legal);
        inputFor(screen, 'ИНН').type(tax);
        walk(screen).find((e) => e.tagName === 'BUTTON' && String(e.className).includes('btn-primary')).click();   // «Сохранить»
        await until(() => row().tax_id === tax && row().legal_name === legal, 'сохранение в базе');
        await until(() => docSettings.loadDocSettings().taxId === tax, 'новый ИНН в бланке без перезагрузки');
    };
    await save('ООО «ТЕСТ-2»', '111 111 111');
    assert.equal(docSettings.loadDocSettings().legalName, 'ООО «ТЕСТ-2»');
    assert.ok(print('fiscal', RECEIPT).includes('ИНН: 111 111 111'));

    await save('ООО «ТЕСТ-2»', '');
    assert.equal(docSettings.loadDocSettings().taxId, '', 'стёртый ИНН на бланке не остаётся');
    assert.ok(!print('fiscal', RECEIPT).includes('ИНН:'));
});

// boot() и onAuthed() без DOM не импортируются — проверка по исходнику, как в
// clinic-after-login.test.mjs. Вход через форму страницу не перезагружает, так
// что чтение в boot() для такого входа не наступало никогда.
test('admin.js читает бланковые настройки в onAuthed(), после определения клиники', () => {
    const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
    const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
    const start = admin.indexOf('async function onAuthed(');
    assert.ok(start > -1);
    const rest = admin.slice(start);
    const body = rest.slice(0, rest.indexOf('\n}\n'));
    const clinicAt = body.search(/ensureClinicContext\s*\(/);
    const brandingAt = body.search(/loadDocBrandingAsync\s*\(/);
    assert.ok(brandingAt > -1, 'onAuthed() читает бланковые настройки и реквизиты');
    assert.ok(clinicAt > -1 && clinicAt < brandingAt, 'после ensureClinicContext(): им нужен currentClinicId()');
});
