// public/js/admin/__tests__/company-requisites.test.mjs
// COMPANY_REQUISITES_V1 — реквизиты компании для договора с пациентом.
//
// Юридическое название, ИНН, р/с, банк, код банка и директор в коде договора
// больше не живут: их один раз вводят в «Настройки → Компания», и договор из
// карты пациента печатается с ними. Чего не ввели или не удалось прочитать —
// линия для руки, договор всё равно печатается.
//
// Настоящие экран «Компания», блок договора и сервер (база в памяти); окно
// печати подставное — что в него записали, то и «напечатано». Значения
// реквизитов — заведомо выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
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
const PATIENT = 1;
db.prepare(`INSERT INTO patients (id, mrn, full_name, gender, phone, address, national_id, passport_number, passport_issued_by)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(PATIENT, 'P-1', 'Тестова Пациентка', 'female', '+998 00 000 00 11', 'г. Тест, ул. Пациентская, 1', '00000000000000', 'AA0000000', 'Тестовым отделом, 01.01.2020');

const REQUISITES = {
    legal_name: 'ООО «ТЕСТ»', tax_id: '000 000 000', bank_account: '0000 0000 0000 0000 0000',
    bank_name: 'АКБ «ТЕСТ БАНК»', bank_code: '00000', director: 'Тестова Т.Т.', director_genitive: 'Тестовой Т.Т.',
};
const COLS = Object.keys(REQUISITES);
const company = (patch) => {
    const cols = Object.keys(patch);
    db.prepare(`UPDATE doc_settings SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = 1`).run(...cols.map((c) => patch[c]));
};
const EMPTY = { clinic_name: 'Тестовая клиника', address: '', phone: '', ...Object.fromEntries(COLS.map((c) => [c, ''])) };

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
async function login(username) {
    const res = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const cookies = { admin: await login('admin'), reg: await login('reg') };
let who = 'admin';
let companyReadFails = false;   // «сервер не отдал строку doc_settings»
globalThis.fetch = (url, opts = {}) => {
    if (companyReadFails && String(url).startsWith('/api/db') && String(opts.body || '').includes('"table":"doc_settings"')) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
    }
    return realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookies[who] } });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { supabase } = await import('../../supabase.js');
const { renderDocumentsSettings } = await import('../views/documents-settings.js');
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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
// Поле формы по подписи: <div class="field"><label>Подпись</label><input></div>.
function inputFor(root, label) {
    const f = walk(root).find((e) => e.className === 'field' && e.children[0] && e.children[0].tagName === 'LABEL' && textOf(e.children[0]) === label);
    assert.ok(f, 'нет поля «' + label + '»');
    return f.children.find((c) => c.tagName === 'INPUT');
}
const LABELS = {
    legal_name: 'Юридическое название', tax_id: 'ИНН', bank_account: 'Расчётный счёт (Р/с)', bank_name: 'Банк',
    bank_code: 'Код банка (МФО)', director: 'Директор — подпись', director_genitive: 'Директор — «в лице директора …»',
};
const row = () => db.prepare('SELECT * FROM doc_settings WHERE id = 1').get();
const shown = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<\/?(?:span|b)(?=[\s>])[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const executor = (html) => html.slice(html.indexOf('ИСПОЛНИТЕЛЬ:'), html.indexOf('ЗАКАЗЧИК'));

async function printAsRegistrar() {
    who = 'reg'; window.easymed.state.user = { role: 'registrar' };
    try {
        const { data, error } = await supabase.from('patients').select('*').eq('id', PATIENT).single();
        assert.equal(error, null);
        const el = patientContractRow(data);
        printed.length = 0;
        findBtn(el, 'Печать').click();
        await until(() => printed.length, 'окно печати');
        return printed[0];
    } finally { who = 'admin'; window.easymed.state.user = { role: 'admin' }; }
}

test('«Компания»: реквизиты для договора загружаются в форму и сохраняются', async () => {
    company({ ...EMPTY, legal_name: 'ООО «ТЕСТ»' });
    const screen = mkEl('div');
    await renderDocumentsSettings(screen, {});
    assert.equal(inputFor(screen, LABELS.legal_name).value, 'ООО «ТЕСТ»', 'введённое раньше — в форме');
    for (const k of COLS.slice(1)) assert.equal(inputFor(screen, LABELS[k]).value, '', k);
    // Подсказка под полями директора: две формы, на выдуманном примере.
    const t = textOf(screen);
    assert.ok(t.includes('Реквизиты для договора'));
    assert.ok(t.includes('«Иванова А.А.»') && t.includes('«в лице директора»') && t.includes('«Ивановой А.А.»'), t);

    for (const k of COLS) inputFor(screen, LABELS[k]).type(REQUISITES[k] + ' ');   // пробел по краю срезается
    walk(screen).find((e) => e.tagName === 'BUTTON' && String(e.className).includes('btn-primary')).click();   // «Сохранить»
    await until(() => row().director_genitive === REQUISITES.director_genitive, 'сохранение в базе');
    const saved = row();
    for (const k of COLS) assert.equal(saved[k], REQUISITES[k], k);
    assert.equal(saved.clinic_name, 'Тестовая клиника', 'остальные поля «Компании» не задеты');
    // Логотипа у клиники нет — «Компания» всё равно сохраняется (колонка NOT NULL).
    assert.equal(saved.logo_data_url, '');
});

test('договор из карты пациента печатается с реквизитами из «Компании»', async () => {
    company({ ...EMPTY, ...REQUISITES, address: 'г. Тест, ул. Тестовая, 0', phone: '+998 00 000 00 00' });
    const html = await printAsRegistrar();
    const t = shown(html);
    assert.ok(t.includes('Настоящий Договор заключен между ООО «ТЕСТ», именуемым в дальнейшем «Исполнитель», в лице директора Тестовой Т.Т., действующего на основании Устава Общества'), t.slice(0, 600));
    assert.ok(t.includes('расположенном по адресу: г. Тест, ул. Тестовая, 0 (далее «Центр»)'));
    const ex = shown(executor(html));
    for (const v of ['ООО «ТЕСТ»', 'Адрес: г. Тест, ул. Тестовая, 0', 'ИНН: 000 000 000', 'Р/с: 0000 0000 0000 0000 0000',
        'АКБ «ТЕСТ БАНК»', 'Код банка: 00000', 'Тел.: +998 00 000 00 00', 'Директор Тестова Т.Т.']) {
        assert.ok(ex.includes(v), 'нет в реквизитах: ' + v + ' — ' + ex);
    }
    assert.ok(t.includes('Тестова Пациентка (ФИО)'), 'и данные пациента на месте');
});

test('реквизиты не введены — договор печатается, на их месте линии для руки', async () => {
    company(EMPTY);
    const html = await printAsRegistrar();
    assert.ok(shown(html).includes('Тестова Пациентка (ФИО)'));
    assert.equal((executor(html).match(/class="blank"/g) || []).length, 9, 'название, адрес, ИНН, р/с, банк, код банка, телефон, директор и подпись');
    assert.ok(shown(html).includes('в лице директора , действующего'));
});

test('реквизиты прочитать не удалось — договор всё равно печатается, с линиями', async () => {
    company({ ...EMPTY, ...REQUISITES });
    const warn = console.warn; console.warn = () => {};
    companyReadFails = true;
    try {
        const html = await printAsRegistrar();
        const t = shown(html);
        assert.ok(t.includes('Тестова Пациентка (ФИО)'), 'договор напечатан с данными пациента');
        assert.ok(!t.includes('ООО «ТЕСТ»') && !t.includes('000 000 000'));
        assert.equal((executor(html).match(/class="blank"/g) || []).length, 9);
    } finally { companyReadFails = false; console.warn = warn; }
});
