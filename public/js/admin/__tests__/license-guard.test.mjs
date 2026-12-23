// public/js/admin/__tests__/license-guard.test.mjs
// LICENSE_V1 — заслон и предупреждение в приложении.
//
// Пока программа не активирована (или срок вышел), поверх всего стоит заслон с
// кодом установки и полем для кода активации; за неделю до конца срока — полоса
// предупреждения. Сервер здесь подменён: заслон проверяется по его ответам, а
// не по базе (настоящие ответы проверяет server/routes/license.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    focus() {} blur() {} select() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add(c) { s.className = (s.className + ' ' + c).trim(); }, remove(c) { s.className = s.className.split(/\s+/).filter((x) => x !== c).join(' '); }, toggle() {} }; }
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
const byId = {};
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById: (id) => byId[id] || null,
};
const events = [];
const winListeners = {};
globalThis.window = {
    location: { hostname: 'localhost', reload() {} }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'admin' } } },
    dispatchEvent(ev) { events.push(ev); for (const fn of winListeners[ev.type] || []) fn(ev); },
    addEventListener(t, fn) { (winListeners[t] || (winListeners[t] = [])).push(fn); },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
// navigator в Node — только для чтения: подменяем свойством.
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true });
const copied = [];

// ---- подменённый сервер ----
let status = null;        // что отвечает GET /api/license
let activateReply = null; // что отвечает POST /api/license/activate: { status, json }
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || 'GET').toUpperCase(), body: opts.body ? JSON.parse(opts.body) : null });
    const reply = (code, json) => ({ ok: code < 400, status: code, json: async () => json, clone() { return reply(code, json); } });
    if (String(url).endsWith('/api/license')) return reply(200, status);
    if (String(url).endsWith('/api/license/activate')) return reply(activateReply.status, activateReply.json);
    if (String(url).includes('/api/rpc/blocked')) return reply(403, { error: { code: 'license_expired', state: status.state, message: 'Срок действия программы истёк.' } });
    return reply(200, { data: null });
};

const { setLang } = await import('../i18n.js');
setLang('ru');
const guard = await import('../license-guard.js');

const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const field = (root, key) => walk(root).find((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.dataset.field === key);
const lock = () => document.body.children.find((c) => c.attrs.id === 'license-lock') || null;
const banner = () => document.body.children.find((c) => c.attrs.id === 'license-banner') || null;
const lastToast = () => { const t = document.body.children.filter((c) => c.attrs.id === 'toast'); return t.length ? t[t.length - 1]._text : ''; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const reset = () => { for (const c of [...document.body.children]) document.body.removeChild(c); calls.length = 0; events.length = 0; copied.length = 0; guard.__reset(); };
const BASE = { installation_id: 'A1B2-C3D4', vendor_machine: false, public_key: true, valid_until: null, days_left: null, activated_at: null };

test('не активирована: заслон с кодом установки и полем для кода — администратору', async () => {
    reset();
    status = { ...BASE, state: 'none' };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    const el = lock();
    assert.ok(el, 'заслон стоит');
    const t = textOf(el);
    assert.ok(t.includes('Программа не активирована'), t);
    assert.ok(t.includes('A1B2-C3D4'), 'код установки виден');
    assert.ok(t.includes('Сообщите код установки поставщику'), t);
    assert.ok(field(el, 'code') && findBtn(el, 'Активировать'));
    assert.ok(findBtn(el, 'Выйти'));
    assert.equal(banner(), null);
    // Код установки копируется одной кнопкой.
    findBtn(el, 'Копировать').click();
    await wait(10);
    assert.deepEqual(copied, ['A1B2-C3D4']);
});

test('не администратору — заслон без поля: просить администратора', async () => {
    reset();
    status = { ...BASE, state: 'expired', valid_until: '2026-11-01', days_left: -6 };
    await guard.installLicenseGuard({ isAdmin: false, onNavigate() {}, onLogout() {} });
    const el = lock();
    const t = textOf(el);
    assert.ok(t.includes('Срок действия программы истёк'), t);
    assert.ok(t.includes('01.11.2026'), 'дата окончания видна');
    assert.ok(t.includes('Попросите администратора'), t);
    assert.ok(!field(el, 'code') && !findBtn(el, 'Активировать'));
    assert.ok(findBtn(el, 'Выйти'));
});

test('ввели код: неверный — ошибка и заслон стоит; верный — заслон снят, о событии сказано всем', async () => {
    reset();
    status = { ...BASE, state: 'none' };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    const el = lock();
    findBtn(el, 'Активировать').click();
    await wait(20);
    assert.ok(lock(), 'пустой код никуда не отправляется');
    assert.ok(!calls.some((c) => c.url.endsWith('/activate')));
    field(el, 'code').type('abc');
    activateReply = { status: 400, json: { error: { code: 'license', message: 'Код активации не распознан.' } } };
    findBtn(el, 'Активировать').click();
    await wait(20);
    assert.ok(lock(), 'заслон остаётся');
    assert.match(textOf(lock()), /не распознан/, 'отказ показан на самом заслоне');
    assert.deepEqual(calls.filter((c) => c.url.endsWith('/activate')).map((c) => c.body), [{ code: 'abc' }]);
    field(el, 'code').type('GOOD-CODE');
    activateReply = { status: 200, json: { ...BASE, state: 'active', valid_until: '2026-12-31', days_left: 54 } };
    findBtn(el, 'Активировать').click();
    await wait(20);
    assert.equal(lock(), null, 'заслон снят');
    assert.match(lastToast(), /активирована до 31\.12\.2026/);
    assert.ok(events.some((e) => e.type === 'license-changed' && e.detail && e.detail.state === 'active'));
});

test('активна: ни заслона, ни полосы; на машине поставщика — тоже', async () => {
    reset();
    status = { ...BASE, state: 'active', valid_until: '2027-01-31', days_left: 85 };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    assert.equal(lock(), null);
    assert.equal(banner(), null);
    reset();
    status = { ...BASE, state: 'vendor', vendor_machine: true };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    assert.equal(lock(), null);
    assert.equal(banner(), null);
});

test('за неделю до конца срока — полоса с числом дней и кнопкой к настройкам', async () => {
    reset();
    status = { ...BASE, state: 'expiring', valid_until: '2026-11-12', days_left: 5 };
    let went = null;
    await guard.installLicenseGuard({ isAdmin: true, onNavigate: (r) => { went = r; }, onLogout() {} });
    assert.equal(lock(), null);
    const b = banner();
    assert.ok(b, 'полоса есть');
    const t = textOf(b);
    assert.ok(t.includes('истекает через 5 дн.'), t);
    assert.ok(t.includes('12.11.2026'), t);
    findBtn(b, 'Ввести код').click();
    assert.equal(went, 'license');
    // Последний день — «истекает сегодня».
    reset();
    status = { ...BASE, state: 'expiring', valid_until: '2026-11-07', days_left: 0 };
    await guard.installLicenseGuard({ isAdmin: false, onNavigate() {}, onLogout() {} });
    assert.ok(textOf(banner()).includes('истекает сегодня'), textOf(banner()));
    assert.ok(!findBtn(banner(), 'Ввести код'), 'не администратору кнопка ни к чему');
});

test('срок вышел во время работы: ответ license_expired поднимает заслон сам', async () => {
    reset();
    status = { ...BASE, state: 'active', valid_until: '2027-01-31', days_left: 85 };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    assert.equal(lock(), null);
    status = { ...BASE, state: 'expired', valid_until: '2026-11-06', days_left: -1 };
    await fetch('/api/rpc/blocked', { method: 'POST', body: '{}' });   // любой запрос приложения
    await wait(30);
    assert.ok(lock(), 'заслон поднялся по ответу сервера');
    assert.ok(textOf(lock()).includes('Срок действия программы истёк'));
});

test('после активации в настройках заслон и полоса перечитывают состояние', async () => {
    reset();
    status = { ...BASE, state: 'expiring', valid_until: '2026-11-10', days_left: 3 };
    await guard.installLicenseGuard({ isAdmin: true, onNavigate() {}, onLogout() {} });
    assert.ok(banner());
    window.dispatchEvent(new CustomEvent('license-changed', { detail: { ...BASE, state: 'active', valid_until: '2027-06-30', days_left: 235 } }));
    await wait(10);
    assert.equal(banner(), null, 'полоса убрана');
});

// ---- строки ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const { STRINGS } = await import('../i18n-strings.js');
test('каждая русская строка заслона и полосы есть в словаре на трёх языках', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'license-guard.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 8, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
});
