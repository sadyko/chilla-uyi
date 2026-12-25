// EASYMED_REVIEW clinical-visits-queue-5 — форма регистрации теряла 11 полей.
//
// Доп. телефон, язык, страна/регион/район, махалля, категория, предупреждение о
// поведении, резидентство и отметка Telegram уходили в insert patients, но колонок
// под них не было: слой записи молча выбрасывает неизвестные ключи, и сохранение
// говорило «Пациент сохранён». Предупреждение о поведении, которое форма обещает
// показывать «каждому сотруднику, открывающему карту пациента», не видел никто.
// Кнопка Telegram писала «Приглашение отправлено» и «Ссылка на бота отправлена»,
// хотя ничего не отправлялось.
//
// Настоящая форма (patientFormCard) и настоящая карточка пациента в минимальном
// DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM с простыми селекторами ----
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
function matches(el, sel) {
    const m = /^([a-z]+)?((?:\[[^\]]+\])*)((?:\.[\w-]+)*)$/i.exec(sel.trim());
    if (!m || !el.tagName || el.tagName === '#TEXT') return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    for (const a of m[2].match(/\[[^\]]+\]/g) || []) {
        const [, k, v] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(a);
        if (!el.hasAttribute(k)) return false;
        if (v !== undefined && el.getAttribute(k) !== v) return false;
    }
    for (const c of m[3].match(/\.[\w-]+/g) || []) if (!el._cls().includes(c.slice(1))) return false;
    return true;
}
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    _cls() { return String(this.className).split(/\s+/).filter(Boolean); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChildren(...cs) { for (const c of [...this.children]) this.removeChild(c); for (const c of cs) this.appendChild(c); }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    get lastChild() { return this.children.length ? this.children[this.children.length - 1] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {} select() {} scrollIntoView() {} setSelectionRange() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelectorAll(sel) { const parts = sel.split(','); return walk(this).slice(1).filter((e) => parts.some((p) => matches(e, p))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let n = this; n; n = n.parentNode) if (matches(n, sel)) return n; return null; }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get innerHTML() { return ''; }
    set innerHTML(v) { this._text = String(v).replace(/<[^>]*>/g, ''); this.children.length = 0; }
    get classList() {
        const s = this;
        return {
            contains: (c) => s._cls().includes(c),
            add: (...cs) => { s.className = [...new Set([...s._cls(), ...cs])].join(' '); },
            remove: (...cs) => { s.className = s._cls().filter((x) => !cs.includes(x)).join(' '); },
            toggle: (c, on) => { const has = s._cls().includes(c); const want = on === undefined ? !has : !!on; if (want) s.classList.add(c); else s.classList.remove(c); return want; },
        };
    }
    get isConnected() { return true; }
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
    set value(v) { this._value = String(v); }
    get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
    set checked(v) { this._checked = !!v; }
    get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
    get selectedIndex() {
        const opts = this.options;
        if (this._value !== undefined) return opts.findIndex((o) => o.value === this._value);
        const i = opts.findIndex((o) => o.selected || o.hasAttribute('selected'));
        return i > -1 ? i : (opts.length ? 0 : -1);
    }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set() { const s = new FakeNode('svg'); el.content.firstChild = s; }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
const body = mkEl('body');
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => walk(body).find((e) => e.attrs && e.attrs.id === id) || null,
    querySelector: (sel) => body.querySelector(sel), querySelectorAll: (sel) => body.querySelectorAll(sel),
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const REG_ID = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: REG_ID, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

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
const { patientFormCard } = await import('../views/registration.js?v=fin2');
const { renderPatientCard } = await import('../views/patient-card.js?v=fin2');
const { supabase } = await import('../../supabase.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const field = (card, name) => {
    const el = card.querySelector(`[name="${name}"]`);
    assert.ok(el, 'в форме есть поле ' + name);
    return el;
};

const FORM = {
    last_name: 'Выдуманова', first_name: 'Анна', date_of_birth: '1990-05-01',
    phone: '+998 90 000 00 41', phone_secondary: '+998 90 000 00 42',
    language: 'Русский', country: 'Узбекистан', region: 'Ташкент', district: 'Юнусабад',
    mahalla: 'Юнусабад-3', patient_category: 'Взрослый',
    behavior_note: 'Тестовое предупреждение: громко спорит в очереди',
};
const KEPT = ['phone_secondary', 'language', 'country', 'region', 'district', 'mahalla', 'patient_category', 'behavior_note'];

// Пациент с предупреждением, записанным тем же путём, что правка карточки (/api/db update).
async function patientWithNote(fullName, mrn) {
    const id = db.prepare('INSERT INTO patients (mrn, full_name, created_by) VALUES (?, ?, ?)').run(mrn, fullName, REG_ID).lastInsertRowid;
    const { error } = await supabase.from('patients').update({ behavior_note: FORM.behavior_note }).eq('id', id);
    assert.equal(error, null, 'правка карточки принята: ' + (error && error.message));
    return id;
}

test('форма регистрации: все поля доходят до карточки, а не выбрасываются молча', async () => {
    const form = patientFormCard({});
    body.appendChild(form.card);
    await wait(150);   // справочник стран/регионов грузится сам — дождаться, чтобы он не перезаписал выбор
    for (const [k, v] of Object.entries(FORM)) field(form.card, k).value = v;

    const saved = await form.save({ force: true });
    assert.ok(saved && saved.id, 'пациент сохранён');
    const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(saved.id);
    for (const k of KEPT) assert.equal(row[k], FORM[k], `поле ${k} должно сохраниться`);
    assert.equal(row.citizenship, 'resident', 'резидентство (переключатель) — в citizenship');
    form.card.remove();
});

test('Telegram: экран не обещает отправленного приглашения, согласие сохраняется', async () => {
    const form = patientFormCard({});
    body.appendChild(form.card);
    await wait(150);
    field(form.card, 'last_name').value = 'Придуманова';
    field(form.card, 'first_name').value = 'Вера';
    field(form.card, 'phone').value = '+998 90 000 00 43';

    const tg = form.card.querySelector('.tg-wrap');
    assert.ok(tg, 'блок Telegram есть');
    walk(tg).find((e) => e.tagName === 'BUTTON').click();
    const screen = flat(tg.textContent) + ' | ' + flat((document.getElementById('toast') || { textContent: '' }).textContent);
    assert.doesNotMatch(screen, /отправлен/i, 'экран не должен говорить «отправлено» — ничего не отправлялось: ' + screen);

    const saved = await form.save({ force: true });
    const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(saved.id);
    assert.equal(row.telegram_opt_in, 1, 'согласие на бот записано');
    assert.ok(!('telegram_invited_at' in row) || row.telegram_invited_at == null, 'приглашения не было — и времени приглашения нет');
    form.card.remove();
});

test('окно визита: предупреждение о поведении и «кто зарегистрировал» читаются тем же запросом', async () => {
    const id = await patientWithNote('Сочинёнова Галина', 'P-21');
    // Ровно запрос loadPatientMeta() из visit-modal.js.
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views', 'visit-modal.js'), 'utf8');
    const fn = src.slice(src.indexOf('async function loadPatientMeta('));
    const cols = /from\('patients'\)\.select\('([^']+)'\)/.exec(fn);
    assert.ok(cols, 'запрос loadPatientMeta найден');
    const { data, error } = await supabase.from('patients').select(cols[1]).eq('id', id).maybeSingle();
    assert.equal(error, null, 'запрос проходит, а не падает в «старую схему»: ' + (error && error.message));
    assert.equal(data.behavior_note, FORM.behavior_note);
    assert.equal(data.creator && data.creator.full_name, 'Регистратор Тестова');
});

test('карточка пациента показывает предупреждение о поведении', async () => {
    const id = await patientWithNote('Выдумкина Дина', 'P-22');
    const root = mkEl('div');
    body.appendChild(root);
    renderPatientCard(root, { payload: { id }, onNavigate() {} });
    await until(() => walk(root).some((e) => e._text === 'Выдумкина Дина'), 'шапка карточки');
    const text = flat(root.textContent);
    assert.match(text, /Тестовое предупреждение: громко спорит в очереди/, 'предупреждение видно в шапке карточки');
    assert.match(text, /Поведение \/ предупреждение/, 'с понятной подписью');
    root.remove();
});
