// public/js/admin/__tests__/license-view.test.mjs
// LICENSE_V1 — экран «Активация программы» в настройках.
//
// Настоящий экран в минимальном DOM против настоящего сервера на базе в памяти:
// права, проверку кодов и пароль поставщика делает сервер, и подделанный fetch
// этого не проверил бы. Ключи поставщика — во временной папке.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { generateVendorKeys, readPrivateKey } from '../../../../server/license/vendor-files.js';
import { issueCode, todayYmd } from '../../../../server/license/license.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    type(v) { this.value = v; this.fire('input'); }
    pick(v) { this.value = v; this.fire('change'); }
    focus() {} blur() {} select() {}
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
        Object.defineProperty(el, 'innerHTML', { set(v) { void v; el.content.firstChild = new FakeNode('svg'); }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
const events = [];
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'admin', is_admin: true } } },
    dispatchEvent(ev) { events.push(ev); }, addEventListener() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
const copied = [];
// navigator в Node — только для чтения: подменяем свойством.
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true });

// ---- ключи и сервер ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'em-license-view-'));
const vendorDir = path.join(tmp, 'vendor');
const pubFile = path.join(tmp, 'public.json');
process.env.EASYMED_PUBLIC_KEY_FILE = pubFile;
generateVendorKeys({ dir: vendorDir, publicKeyFile: pubFile });
const privateKey = readPrivateKey(vendorDir);
const asClient = () => { process.env.EASYMED_VENDOR_DIR = path.join(tmp, 'nowhere'); };
const asVendor = () => { process.env.EASYMED_VENDOR_DIR = vendorDir; };
asClient();

const db = openDb(':memory:');
migrate(db);
const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
addUser.run('boss', hashPassword('password1'), 'Boss', 'admin');
addUser.run('nurse', hashPassword('password1'), 'Nurse', 'nurse');
const INSTALL = db.prepare('SELECT installation_id FROM license').get().installation_id;
const INSTALL_SHOWN = INSTALL.slice(0, 4) + '-' + INSTALL.slice(4);
const server = await new Promise((resolve) => { const s = createApp(db, { license: true }).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let cookie = '';
async function loginAs(username) {
    const res = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    window.easymed.state.user = { role: username === 'boss' ? 'admin' : 'nurse', is_admin: username === 'boss' };
}
await loginAs('boss');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderLicense } = await import('../views/license.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 3000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const field = (root, key) => walk(root).find((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT') && e.dataset.field === key);
const lastToast = () => { const t = document.body.children.filter((c) => c.attrs.id === 'toast'); return t.length ? t[t.length - 1]._text : ''; };
const reset = () => { for (const c of [...document.body.children]) document.body.removeChild(c); events.length = 0; copied.length = 0; db.prepare('UPDATE license SET code = NULL, valid_until = NULL, activated_at = NULL').run(); };
async function page(expect) {
    const root = mkEl('div');
    const nav = [];
    renderLicense(root, { onNavigate: (r) => nav.push(r) });
    await until(() => textOf(root).includes(expect), '«' + expect + '» на экране; есть: ' + textOf(root).slice(0, 300));
    return { root, nav };
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dmy = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4);

test('не активирована: код установки, пояснение и поле для кода — администратору', async () => {
    reset();
    const { root, nav } = await page('Не активирована');
    const t = textOf(root);
    assert.ok(t.includes('Активация программы'));
    assert.ok(t.includes(INSTALL_SHOWN), 'код установки: ' + t);
    assert.ok(t.includes('Сообщите код установки поставщику'), t);
    assert.ok(field(root, 'code') && findBtn(root, 'Активировать'));
    assert.ok(!t.includes('Выдача кодов'), 'на машине клиента панели поставщика нет');
    findBtn(root, 'Копировать').click();
    await wait(10);
    assert.deepEqual(copied, [INSTALL_SHOWN]);
    findBtn(root, 'К настройкам').click();
    assert.deepEqual(nav, ['settings']);
});

test('ввели код: отказ сервера виден, верный код активирует и сообщает приложению', async () => {
    reset();
    const { root } = await page('Не активирована');
    field(root, 'code').type('ABCDEF-GHIJKL');
    findBtn(root, 'Активировать').click();
    await wait(150);
    assert.match(lastToast(), /не распознан/);
    assert.ok(textOf(root).includes('Не активирована'));
    const untilDate = addDays(todayYmd(), 45);
    field(root, 'code').type(issueCode({ installation_id: INSTALL, valid_until: untilDate, privateKey }).toLowerCase());
    findBtn(root, 'Активировать').click();
    await until(() => textOf(root).includes('Действует до'), 'активированный экран');
    const t = textOf(root);
    assert.ok(t.includes(dmy(untilDate)), t);
    assert.ok(t.includes('45 дн.'), t);
    assert.match(lastToast(), /активирована/);
    assert.ok(events.some((e) => e.type === 'license-changed' && e.detail.state === 'active'));
    assert.equal(db.prepare('SELECT valid_until FROM license').get().valid_until, untilDate);
});

test('не администратор видит состояние, но не поле для кода', async () => {
    reset();
    await loginAs('nurse');
    try {
        const { root } = await page('Не активирована');
        assert.ok(textOf(root).includes(INSTALL_SHOWN));
        assert.ok(!field(root, 'code'));
        assert.ok(textOf(root).includes('только администратор'), textOf(root));
    } finally { await loginAs('boss'); }
});

test('машина поставщика: задать пароль → открыть панель → выдать код → журнал → закрыть', async () => {
    reset();
    asVendor();
    try {
        const { root } = await page('Выдача кодов');
        const t0 = textOf(root);
        assert.ok(t0.includes('Поставщик'), 'состояние: ' + t0);
        assert.ok(!field(root, 'code'), 'машине поставщика код не нужен');
        // Пароля ещё нет — его просят задать.
        assert.ok(t0.includes('Задайте пароль поставщика'), t0);
        field(root, 'vendor_password').type('short');
        field(root, 'vendor_password2').type('short');
        findBtn(root, 'Задать пароль').click();
        await wait(150);
        assert.match(lastToast(), /не короче/);
        field(root, 'vendor_password').type('vendor-secret-1');
        field(root, 'vendor_password2').type('vendor-secret-2');
        findBtn(root, 'Задать пароль').click();
        await wait(50);
        assert.match(lastToast(), /не совпадают/);
        field(root, 'vendor_password2').type('vendor-secret-1');
        findBtn(root, 'Задать пароль').click();
        await until(() => field(root, 'unlock_password'), 'поле пароля для открытия панели');
        // Открыть панель.
        field(root, 'unlock_password').type('wrong');
        findBtn(root, 'Открыть панель').click();
        await wait(150);
        assert.match(lastToast(), /неверен/);
        field(root, 'unlock_password').type('vendor-secret-1');
        findBtn(root, 'Открыть панель').click();
        await until(() => field(root, 'client_installation_id'), 'форму выдачи');
        // Выдать код на 30 дней.
        field(root, 'client_installation_id').type('a1b2-c3d4');
        field(root, 'days').type('30');
        field(root, 'note').type('Chilla Uyi');
        findBtn(root, 'Выдать код').click();
        await until(() => textOf(root).includes('A1B2-C3D4'), 'выданный код');
        const t = textOf(root);
        assert.ok(/[A-Z2-7]{6}-[A-Z2-7]{6}/.test(t), 'код показан: ' + t);
        assert.ok(t.includes(dmy(addDays(todayYmd(), 30))), t);
        assert.ok(t.includes('Chilla Uyi'), 'журнал: ' + t);
        findBtn(root, 'Копировать код').click();
        await wait(10);
        assert.match(copied[copied.length - 1], /^[A-Z2-7]{6}(-[A-Z2-7]{1,6})+$/);
        // До даты.
        field(root, 'days').type('');
        field(root, 'valid_until').type('2027-03-31');
        findBtn(root, 'Выдать код').click();
        await until(() => textOf(root).includes('31.03.2027'), 'код до даты');
        // Закрыть панель — форма исчезла, поле пароля вернулось.
        findBtn(root, 'Закрыть панель').click();
        await until(() => field(root, 'unlock_password'), 'закрытую панель');
        assert.ok(!field(root, 'client_installation_id'));
    } finally { asClient(); }
});

// ---- строки ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const { STRINGS } = await import('../i18n-strings.js');
test('каждая русская строка экрана есть в словаре на трёх языках', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'license.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 20, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
});

test('экран подключён: маршрут, плитка в настройках, право на него', () => {
    const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
    assert.match(admin, /case 'license':\s*return void await renderLicense\(viewRoot, ctx\);/);
    assert.match(admin, /installLicenseGuard\(/);
    assert.match(admin, /'license': \['Insights', 'Settings', 'Активация программы'\]/);
    const hub = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'settings-hub.js'), 'utf8');
    assert.match(hub, /label: 'Активация программы'[^\n]*action: nav\('license'\)/);
    const perms = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'permissions.js'), 'utf8');
    assert.match(perms, /if \(view === 'license'\)\s+return isModuleAllowed\('settings'\);/);
});
