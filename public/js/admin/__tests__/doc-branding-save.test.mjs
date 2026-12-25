// EASYMED_REVIEW clinical-documents-funds-6 — «Document templates»: сохранение доходит
// до базы, а экран говорит правду.
//
// Конструктор клал выбранный логотип (до 1 МБ) сырым data URL в JSON настроек
// doc_branding, а /api/db принимает тело не больше 100 KB (server/app.js) — запись
// получала 413. Экран же сразу писал «Document templates saved…», запись шла «выстрелил
// и забыл», а при следующей загрузке loadDocBrandingAsync затирал локальную копию старой
// строкой из базы: правки пропадали, другие ПК их не видели. doc_branding пишет только
// администратор, но экран открывают и врач, лаборант, медсестра с правом 'documents' —
// их «Save» получал тот же 403.
//
// Настоящий экран и doc-settings.js в минимальном DOM против настоящего сервера (база в
// памяти). Картинки подставные: FileReader/Image/canvas отдают data URL нужной длины.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'em-docbrand-'));
process.env.EASYMED_DATA_DIR = DATA_DIR;

const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { createApp } = await import('../../../../server/app.js');

// ---- минимальный DOM ----
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    _cls() { return String(this.className).split(/\s+/).filter(Boolean); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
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
            toggle: () => false,
        };
    }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set() { el.content.firstChild = new FakeNode('svg'); }, get() { return ''; } });
    }
    // Подставной canvas: PNG тем длиннее, чем больше картинка (уменьшение работает).
    if (el.tagName === 'CANVAS') {
        el.getContext = () => ({ drawImage() {} });
        el.toDataURL = (type = 'image/png') => 'data:' + type + ';base64,' + 'B'.repeat(Math.round((el.width || 0) * (el.height || 0) * 0.6));
    }
    return el;
}
globalThis.Node = FakeNode;
const body = mkEl('body');
const toasts = [];   // { text, kind } — каждый показанный тост, по порядку
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => walk(body).find((n) => n.attrs && n.attrs.id === id) || null,
    querySelector: () => null, querySelectorAll: () => [],
};
{
    const t = mkEl('div'); t.setAttribute('id', 'toast'); body.appendChild(t);
    Object.defineProperty(t, 'textContent', {
        get() { return t._text; },
        set(v) { t._text = String(v); t.children.length = 0; queueMicrotask(() => toasts.push({ text: t._text, kind: t.dataset.kind })); },
    });
}
const store = new Map();
globalThis.window = {
    location: { hostname: 'localhost', hash: '' },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    easymed: { state: { user: null } },
    CLINIC: { id: 1, name: 'Test Clinic' },
    open: () => null, prompt: () => null, confirm: () => true,
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.confirm = () => true;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
// Файл картинки «читается» в data URL своей длины; Image отдаёт размеры 1600×1200.
globalThis.FileReader = class {
    readAsDataURL(file) { setTimeout(() => { this.result = file.dataUrl; if (this.onload) this.onload({ target: this }); }, 0); }
};
globalThis.Image = class {
    set src(v) { this._src = v; setTimeout(() => { this.width = 1600; this.height = 1200; if (this.onload) this.onload(); }, 0); }
    get src() { return this._src; }
};
const imageFile = (bytes) => ({ name: 'logo.png', type: 'image/png', size: bytes, dataUrl: 'data:image/png;base64,' + 'A'.repeat(Math.ceil(bytes * 4 / 3)) });

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const USERS = {};
function addUser(key, role, fullName) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)").run(key, fullName, role).lastInsertRowid;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run('sid-' + key, id);
    USERS[key] = { id, role, full_name: fullName, extra_roles: [] };
}
addUser('boss', 'admin', 'Админ Тестов');
addUser('doc', 'doctor', 'Врач Тестов');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'boss';
let inflight = 0;
let brandingFails = false;   // «база отказала» — для проверки честного сообщения
const brandingWrites = [];   // ответы сервера на запись doc_branding
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try {
        const isBrandingWrite = String(url).startsWith('/api/db') && /"table":"doc_branding"/.test(String(opts.body || '')) && /"op":"upsert"/.test(String(opts.body || ''));
        if (isBrandingWrite && brandingFails) {
            brandingWrites.push(500);
            return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        const res = await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } });
        if (isBrandingWrite) brandingWrites.push(res.status);
        return res;
    } finally { inflight--; }
};
const actAs = (key) => { as = key; window.easymed.state.user = USERS[key]; };
after(() => {
    server.close(); server.closeAllConnections(); db.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const docSettings = await import('../views/doc-settings.js?v=fin2');
const { renderDocuments } = await import('../views/documents.js?v=fin2');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() {
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 6; i++) { await wait(10); quiet = inflight === 0 ? quiet + 1 : 0; }
}
async function until(fn, what, ms = 4000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const fire = (el, type = 'click') => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const button = (root, label) => walk(root).find((n) => n.tagName === 'BUTTON' && flat(n.textContent) === label);
function mount() { const root = mkEl('div'); body.appendChild(root); return root; }
const brandingRow = () => db.prepare('SELECT settings FROM doc_branding WHERE company_id = 1').get();
const savedSettings = () => { const r = brandingRow(); return r ? JSON.parse(r.settings) : null; };
const SAVE = 'Сохранить';   // « Save» на экране по-русски
const COMPACT = 'Компактный · эконом';

// ---------------------------------------------------------------------------
test('логотип на 300 KB уменьшается и сохраняется в базу; «сохранено» — только после записи', async () => {
    actAs('boss');
    const root = mount();
    await renderDocuments(root);
    await settle();
    const fileInp = walk(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'file');
    fileInp.files = [imageFile(300 * 1024)];
    fire(fileInp, 'change');
    await until(() => walk(root).some((n) => n.tagName === 'IMG' && String(n.attrs.src || '').startsWith('data:image/')), 'логотип в редакторе');

    toasts.length = 0; brandingWrites.length = 0;
    fire(await until(() => button(root, SAVE), 'кнопка «Сохранить»'));
    await settle();
    assert.deepEqual(brandingWrites, [200], 'запись doc_branding принята сервером');
    const saved = savedSettings();
    assert.ok(saved, 'строка doc_branding в базе');
    assert.ok(saved.logoDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(saved.logoDataUrl.length <= 70000, 'логотип уменьшен: ' + saved.logoDataUrl.length + ' знаков');
    assert.equal(toasts.length, 1, 'один тост: ' + JSON.stringify(toasts));
    assert.equal(toasts[0].kind, 'ok');
    assert.match(toasts[0].text, /Шаблоны документов сохранены/);
    assert.ok(button(root, 'Сохранено'), 'кнопка показывает «Сохранено»');

    // Следующая загрузка (F5, другой ПК) берёт из базы то же самое.
    const s = await docSettings.loadDocBrandingAsync();
    assert.equal(s.logoDataUrl, saved.logoDataUrl);
    root.remove();
});

test('база отказала — «сохранено» не говорится, правки остаются несохранёнными', async () => {
    actAs('boss');
    const root = mount();
    await renderDocuments(root);
    await settle();
    const before = savedSettings();
    fire(await until(() => button(root, COMPACT), 'вариант «Компактный»'));
    brandingFails = true;
    toasts.length = 0;
    try {
        fire(await until(() => button(root, SAVE), 'кнопка «Сохранить»'));
        await until(() => toasts.length, 'сообщение о результате');
        await settle();
    } finally { brandingFails = false; }

    assert.ok(toasts.every((t) => t.kind === 'fail'), 'успеха не обещали: ' + JSON.stringify(toasts));
    assert.match(toasts.at(-1).text, /не сохранены: boom/);
    assert.ok(button(root, SAVE), 'кнопка по-прежнему «Сохранить» — правки не потеряны');
    assert.deepEqual(savedSettings(), before, 'база не изменилась');
    assert.notEqual((docSettings.loadDocSettings().variant || {}).conclusion, 'compact',
        'печать на этом ПК не берёт то, чего нет в базе');

    // Повтор, когда база снова отвечает, — сохраняется.
    toasts.length = 0;
    fire(button(root, SAVE));
    await settle();
    assert.equal(savedSettings().variant.conclusion, 'compact');
    assert.equal(toasts.at(-1).kind, 'ok');
    root.remove();
});

test('логотип «Компании» не копируется в doc_branding — запись не упирается в предел', async () => {
    actAs('boss');
    // У клиники в «Компании» свой логотип (до 90 000 знаков, documents-settings.js), а в
    // настройках конструктора остался прежний свой.
    window.CLINIC = { id: 1, name: 'Test Clinic', logo_url: 'data:image/png;base64,' + 'C'.repeat(89000) };
    try {
        const root = mount();
        await renderDocuments(root);
        await settle();
        assert.ok(savedSettings().logoDataUrl, 'свой логотип конструктора в базе остался');
        fire(await until(() => button(root, 'Классический (цвет)'), 'вариант «Классический»'));
        brandingWrites.length = 0; toasts.length = 0;
        fire(await until(() => button(root, SAVE), 'кнопка «Сохранить»'));
        await settle();
        assert.deepEqual(brandingWrites, [200], 'запись принята: ' + JSON.stringify(toasts));
        const saved = savedSettings();
        assert.equal(saved.variant.conclusion, 'classic');
        assert.ok(!('logoUrl' in saved), 'копии логотипа «Компании» в настройках нет');
        assert.equal(docSettings.loadDocSettings().logoUrl, window.CLINIC.logo_url, 'печать по-прежнему с логотипом «Компании»');
        root.remove();
    } finally { window.CLINIC = { id: 1, name: 'Test Clinic' }; }
});

test('врач с правом «Документы» шаблон не сохраняет: кнопка неактивна и объяснено почему', async () => {
    actAs('doc');
    const root = mount();
    await renderDocuments(root);
    await settle();
    fire(await until(() => button(root, COMPACT), 'вариант «Компактный»'));
    const save = await until(() => button(root, SAVE) || button(root, 'Сохранено'), 'кнопка сохранения');
    assert.ok(save.hasAttribute('disabled'), 'кнопка «Сохранить» неактивна');
    assert.match(flat(root.textContent), /Сохранять шаблоны документов может только администратор\./);
    root.remove();
});
