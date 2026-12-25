// EASYMED_REVIEW clinical-documents-funds-2, -3, -4, -5 — «Документы», лента документов
// и «Фонды».
//
// 2. Архив «Документы» открывал загруженный файл пациента из корзины 'patient-docs', а
//    карта пациента кладёт файлы в 'clinic-docs' (patients/<id>/docs/), и маршрут
//    /api/storage знает только clinic-docs, telegram-media и website. «Открыть» давало
//    вкладку с {"error":…"Invalid storage path."}.
// 3. Удалённую заявку в фонд вернуть было негде: fund_case_restore и fund_cases_deleted
//    не звал ни один экран, хотя тост, подсказка и отказ сервера обещали, что вернуть
//    может администратор.
// 4. Строка ленты «Готовые документы» открывала архив пациента без пола и даты
//    рождения: бланки оттуда печатались с «Дата рождения —» и «Пол —».
// 5. loadFeed выходил, пока шёл прошлый запрос, — и для reset тоже, и больше не
//    повторял. Смена периода, типа или поиска во время загрузки терялась: список
//    оставался на прежнем фильтре.
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти; файлы —
// во временной папке. Имена выдуманные.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Хранилище сервера — во временной папке, не в data/ рабочей копии.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'em-cdf-'));
process.env.EASYMED_DATA_DIR = DATA_DIR;

const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { createApp } = await import('../../../../server/app.js');
const { fundCaseCreate } = await import('../../../../server/services/rpc/fund-cases.js');
const { fundCaseDelete } = await import('../../../../server/services/rpc/fund-case-delete.js');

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
    return el;
}
globalThis.Node = FakeNode;
const body = mkEl('body');
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => walk(body).find((n) => n.attrs && n.attrs.id === id) || null,
    querySelector: () => null, querySelectorAll: () => [],
};
const opened = [];    // window.open(url) — открытые файлы
const printed = [];   // HTML окон печати
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: null } },
    open: (url) => { if (url) opened.push(url); return { document: { open() {}, write(h) { printed.push(h); }, close() {} } }; },
    prompt: () => null, confirm: () => true,
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const USERS = {};
function addUser(key, role, fullName) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)").run(key, fullName, role).lastInsertRowid;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run('sid-' + key, id);
    USERS[key] = { id, role, full_name: fullName };
    return id;
}
const ADMIN = addUser('boss', 'admin', 'Админ Выдуманов');
addUser('fm', 'fund_manager', 'Менеджер Фондова');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'boss';
let inflight = 0;
let feedHold = null;      // пока задан — ответы documents_feed ждут его
let feedCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try {
        const res = await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } });
        if (String(url).includes('/api/rpc/documents_feed')) { feedCalls++; if (feedHold) await feedHold; }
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
const { renderDocsArchive } = await import('../views/docs-archive.js?v=fin2');
const { renderPatientDocuments } = await import('../views/patient-documents.js?v=fin2');
const { renderFunds } = await import('../views/funds.js?v=fin2');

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
const lastToast = () => { const t = document.getElementById('toast'); return t ? flat(t.textContent) : ''; };
function mount() { const root = mkEl('div'); body.appendChild(root); return root; }
const localDay = (off = 0) => db.prepare("SELECT date('now','localtime',?) d").get(off + ' days').d;

const LAB = db.prepare("INSERT INTO services (name, price, type, is_lab, active) VALUES ('ОАК', 30000, 'lab', 1, 1)").run().lastInsertRowid;
const patient = (fullName, mrn, extra = {}) => db.prepare('INSERT INTO patients (full_name, mrn, gender, date_of_birth) VALUES (?, ?, ?, ?)')
    .run(fullName, mrn, extra.gender || 'other', extra.dob || null).lastInsertRowid;
function labVisit(pid, day, { conclusion = '' } = {}) {
    const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, status, conclusion, conclusion_type) VALUES (?, ?, 'arrived', ?, 'consultation')")
        .run(pid, day + 'T09:00:00Z', conclusion).lastInsertRowid;
    const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status) VALUES (?, ?, 1, 30000, 30000, 'completed')")
        .run(vid, LAB).lastInsertRowid;
    db.prepare("INSERT INTO lab_results (visit_service_id, parameter, value, flag) VALUES (?, 'HGB', '128', 'normal')").run(vs);
    return { vid, vs };
}

// ---------------------------------------------------------------------------
test('«Документы» → «Файлы пациента» → «Открыть»: файл из карты пациента открывается', async () => {
    actAs('boss');
    const pid = patient('Сканова Лола', 'MRN-201');
    const objectPath = `patients/${pid}/docs/1700000000000-abc123-scan.pdf`;
    // Так файл кладёт карта пациента: uploadFile(BRANCH_BUCKET, f, 'patients/<id>/docs/').
    const up = await fetch(`/api/storage/clinic-docs/${objectPath}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: '%PDF-1 скан' });
    assert.equal(up.status, 200, 'файл загружен');
    db.prepare("INSERT INTO visit_documents (title, file_name, file_path, content_type, patient_id) VALUES ('Скан направления', 'scan.pdf', ?, 'application/pdf', ?)")
        .run(objectPath, pid);

    const root = mount();
    await renderDocsArchive(root, {});
    await settle();
    const row = await until(() => walk(root).find((n) => n.tagName === 'TR' && /Скан направления/.test(n.textContent)), 'строка файла в архиве');
    const openBtn = walk(row).find((n) => n.tagName === 'BUTTON' && /Открыть/.test(n.textContent));
    opened.length = 0;
    fire(openBtn);
    const url = await until(() => opened[0], 'window.open с адресом файла');
    const res = await fetch(url);
    const text = await res.text();
    assert.equal(res.status, 200, 'файл открывается, а не «Invalid storage path.»: ' + url + ' → ' + text);
    assert.equal(text, '%PDF-1 скан');
    root.remove();
});

// ---------------------------------------------------------------------------
test('«Фонды»: администратор видит удалённые заявки и возвращает их на доску', async () => {
    actAs('boss');
    const pid = patient('Фондова Мадина', 'MRN-301');
    const id = fundCaseCreate(db, { patient_id: pid, fund: 'gov_insurance' }, USERS.boss).case.id;
    fundCaseDelete(db, { case_id: id, reason: 'заведена дважды' }, USERS.boss);

    const root = mount();
    await renderFunds(root);
    await settle();
    assert.doesNotMatch(root.textContent, /Фондова Мадина/, 'удалённой заявки на доске нет');
    const trashBtn = button(root, 'Удалённые заявки');
    assert.ok(trashBtn, 'у администратора есть «Удалённые заявки»');
    fire(trashBtn);
    await settle();
    const modal = await until(() => body.children.filter((n) => n._cls().includes('modal')).at(-1), 'окно удалённых заявок');
    assert.match(flat(modal.textContent), /Фондова Мадина/, 'в окне — удалённая заявка');
    assert.match(flat(modal.textContent), /заведена дважды/, 'с причиной удаления');
    assert.match(flat(modal.textContent), /Админ Выдуманов/, 'и тем, кто удалил');

    fire(await until(() => button(modal, 'Вернуть'), 'кнопка «Вернуть»'));
    await settle();
    assert.equal(db.prepare('SELECT deleted_at FROM fund_cases WHERE id = ?').get(id).deleted_at, null, 'заявка возвращена');
    assert.equal(lastToast(), 'Заявка возвращена на доску.');
    assert.match(flat(modal.textContent), /Удалённых заявок нет\./, 'окно обновилось');
    assert.match(root.textContent, /Фондова Мадина/, 'заявка снова на доске');
    modal.remove(); root.remove();
});

test('«Фонды»: у менеджера фонда кнопки «Удалённые заявки» нет — возвращает администратор', async () => {
    actAs('fm');
    const root = mount();
    await renderFunds(root);
    await settle();
    assert.equal(button(root, 'Удалённые заявки'), undefined);
    assert.ok(button(root, 'Новый случай'), 'экран нарисован');
    root.remove();
});

// ---------------------------------------------------------------------------
test('лента «Готовые документы» → архив пациента: бланк печатает дату рождения и пол', async () => {
    actAs('boss');
    const pid = patient('Лентова Нигора', 'MRN-401', { gender: 'female', dob: '1990-05-14' });
    labVisit(pid, localDay(0), { conclusion: 'Жалоб нет. Здорова.' });

    const root = mount();
    await renderPatientDocuments(root, { onNavigate() {} });
    await settle();
    const row = await until(() => walk(root).find((n) => n.tagName === 'BUTTON' && /Лентова Нигора/.test(n.textContent)), 'строка ленты');
    fire(row);
    await settle();
    const printBtn = await until(() => walk(root).find((n) => n.tagName === 'BUTTON' && /^(Print|Печать)$/.test(flat(n.textContent))), 'кнопка печати заключения');
    printed.length = 0;
    fire(printBtn);
    const html = await until(() => printed[0], 'окно печати');
    assert.match(html, /Лентова Нигора/);
    assert.match(html, /14\.05\.1990/, 'дата рождения на бланке');
    assert.match(html, /Женский/, 'пол на бланке');
    root.remove();
});

// ---------------------------------------------------------------------------
test('лента: смена периода во время загрузки не теряется — список по новому фильтру', async () => {
    actAs('boss');
    db.prepare('DELETE FROM lab_results').run();
    const nowP = patient('Сегодняшнева Алия', 'MRN-501');
    const oldP = patient('Давнишнева Зухра', 'MRN-502');
    labVisit(nowP, localDay(0));
    labVisit(oldP, localDay(-60));

    let release;
    feedHold = new Promise((r) => { release = r; });
    feedCalls = 0;
    const root = mount();
    await renderPatientDocuments(root, { onNavigate() {} });
    await until(() => feedCalls >= 1, 'первый запрос ленты (эта неделя) ушёл');
    // Пока он идёт, сотрудник жмёт «Всё время».
    fire(button(root, 'Всё время'));
    release(); feedHold = null;
    await settle();

    const text = flat(root.textContent);
    assert.match(text, /Давнишнева Зухра/, 'документ двухмесячной давности в списке «Всё время»');
    assert.match(text, /Сегодняшнева Алия/);
    assert.match(text, /показано 2 из 2/, 'счётчик — по новому фильтру');
    root.remove();
});
