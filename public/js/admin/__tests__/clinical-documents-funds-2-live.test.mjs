// EASYMED_REVIEW clinical-documents-funds-7, -11 — «Фонды».
//
// 7. После «Удалить заявку» экран делал close(); paintBoard() без load(): доска и
//    счётчики рисовались из прежнего списка, удалённая заявка оставалась в колонке и
//    в «Всего случаев», а щелчок по ней давал «Заявка удалена…».
// 11. На узбекском и английском половина экрана оставалась русской: плитки «Всего
//    случаев» и «Ждут документов», пустая доска, удаление, история случая; «Документы
//    N/M», «N из M», «Этап: …» не могли совпасть ни с одним ключом словаря, а тосты,
//    confirm и prompt шли мимо tr().
//
// Настоящий экран в минимальном DOM против настоящего сервера на базе в памяти. Имена
// выдуманные; для узбекской проверки — латиницей, чтобы любая кириллица на экране была
// непереведённой надписью программы.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'em-cdf2-'));
process.env.EASYMED_DATA_DIR = DATA_DIR;

const { openDb } = await import('../../../../server/db/connection.js');
const { migrate } = await import('../../../../server/db/migrate.js');
const { createApp } = await import('../../../../server/app.js');
const { fundCaseCreate, fundCaseAttach, fundCaseRemoveDoc, fundCaseSetFund, fundCaseSetStage } = await import('../../../../server/services/rpc/fund-cases.js');
const { fundCaseDelete, fundCaseRestore } = await import('../../../../server/services/rpc/fund-case-delete.js');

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
const toasts = [];   // каждый показанный тост, по порядку
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body, documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => {
        const el = walk(body).find((n) => n.attrs && n.attrs.id === id) || null;
        if (el && id === 'toast' && !el._logged) {
            el._logged = true;
            Object.defineProperty(el, 'textContent', {
                get() { return el._text; },
                set(v) { el._text = String(v); el.children.length = 0; toasts.push(el._text); },
            });
        }
        return el;
    },
    querySelector: () => null, querySelectorAll: () => [],
};
const dialogs = [];   // тексты window.prompt / window.confirm
let promptAnswer = null;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: null } },
    open: () => null,
    prompt: (msg) => { dialogs.push(String(msg)); return promptAnswer; },
    confirm: (msg) => { dialogs.push(String(msg)); return false; },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
// Узел тоста заводим сами: иначе первый тост создал бы его, минуя запись в toasts.
{ const t = mkEl('div'); t.setAttribute('id', 'toast'); body.appendChild(t); }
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
addUser('boss', 'admin', 'Admin Testov');

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let as = 'boss';
let inflight = 0;
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try { return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-' + as } }); }
    finally { inflight--; }
};
const actAs = (key) => { as = key; window.easymed.state.user = USERS[key]; };
after(() => {
    server.close(); server.closeAllConnections(); db.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const i18n = await import('../i18n.js');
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
function mount() { const root = mkEl('div'); body.appendChild(root); return root; }
const lastModal = () => body.children.filter((n) => n._cls && n._cls().includes('modal')).at(-1);
// Кириллица в тексте узла: каждое найденное слово — непереведённая надпись.
const russian = (text) => [...new Set(flat(text).match(/[А-Яа-яЁё][А-Яа-яЁё\s«»:,.—–-]*/g) || [])];
function assertNoRussian(text, where) {
    const left = russian(text);
    assert.deepEqual(left, [], where + ': остались русские надписи ' + JSON.stringify(left));
}
const statValue = (root, label) => {
    const tile = walk(root).find((n) => n._cls && n._cls().includes('fstat__tile') && walk(n).some((x) => x._cls && x._cls().includes('fstat__l') && flat(x.textContent) === label));
    assert.ok(tile, 'плитка «' + label + '»');
    return flat(walk(tile).find((x) => x._cls && x._cls().includes('fstat__n')).textContent);
};
const patient = (fullName, mrn) => db.prepare('INSERT INTO patients (full_name, mrn) VALUES (?, ?)').run(fullName, mrn).lastInsertRowid;
const attach = (caseId, key, name) => fundCaseAttach(db, {
    case_id: caseId, doc_key: key, file_name: name, file_path: `fund-cases/${caseId}/${key}/${name}`, file_size: 100, content_type: 'image/jpeg',
}, USERS.boss).document;

// ---------------------------------------------------------------------------
// Первой: пока случаев нет вовсе — пустая доска «Случаев пока нет».
test('-11 по-узбекски: пустая доска и пустой фильтр — без русских слов', async () => {
    actAs('boss');
    i18n.setLang('uz');
    try {
        const root = mount();
        await renderFunds(root);
        await settle();
        assertNoRussian(root.textContent, 'пустая доска');
        assert.match(flat(root.textContent), /Fondlar/, 'экран действительно на узбекском');

        const pid = patient('Bekova Zarina', 'MRN-900');
        fundCaseCreate(db, { patient_id: pid, fund: 'vaqf' }, USERS.boss);
        // Фильтр, под который не попал ни один случай: другой текст пустой доски.
        const fundSel = walk(root).find((n) => n.tagName === 'SELECT');
        fundSel.value = 'saxovat';
        fire(fundSel, 'change');
        await settle();
        assert.ok(!/Bekova/.test(root.textContent), 'фильтр сработал');
        assertNoRussian(root.textContent, 'пустая доска под фильтром');
        root.remove();
    } finally { i18n.setLang('ru'); }
});

test('-11 по-узбекски: доска, окно случая, история, тосты и вопросы — без русских слов', async () => {
    actAs('boss');
    const pid = patient('Karimova Nodira', 'MRN-901');
    const c = fundCaseCreate(db, { patient_id: pid, fund: 'gov_insurance' }, USERS.boss).case;
    attach(c.id, 'passport', 'pasport.jpg');
    attach(c.id, 'xulosa', 'xulosa-1.jpg');
    attach(c.id, 'xulosa', 'xulosa-2.jpg');                       // «Заменён документ»
    const order = attach(c.id, 'order', 'yollanma.jpg');
    fundCaseRemoveDoc(db, { case_id: c.id, document_id: order.id }, USERS.boss);   // «Удалён документ»
    fundCaseSetFund(db, { case_id: c.id, fund: 'vaqf' }, USERS.boss);             // «Фонд: … → …»
    fundCaseSetStage(db, { case_id: c.id, stage: 'collecting' }, USERS.boss);     // «Этап: …»
    // Так пишет стационар (fundCasesOnAdmit): этап с пометкой «автоматически».
    db.prepare("INSERT INTO fund_case_events (case_id, kind, detail) VALUES (?, 'stage', 'ready → hospitalized · автоматически: поступление в стационар')").run(c.id);
    fundCaseDelete(db, { case_id: c.id, reason: 'test entry' }, USERS.boss);
    fundCaseRestore(db, { case_id: c.id }, USERS.boss);

    i18n.setLang('uz');
    try {
        const root = mount();
        await renderFunds(root);
        await settle();
        assert.match(root.textContent, /Karimova Nodira/);
        assertNoRussian(root.textContent, 'доска');

        const card = walk(root).find((n) => n._cls && n._cls().includes('fund-card') && /Karimova Nodira/.test(n.textContent));
        fire(card);
        await settle();
        const modal = await until(() => { const m = lastModal(); return m && /Karimova Nodira/.test(m.textContent) && m; }, 'окно случая');
        assertNoRussian(modal.textContent, 'окно случая с историей');
        const shown = flat(modal.textContent);
        for (const line of [
            'Holat yaratildi',
            'Hujjat yuklandi — Pasport: pasport.jpg',
            'Hujjat almashtirildi — Shifokor xulosasi (XULOSA): xulosa-2.jpg',
            // EASYMED_REVIEW client-i18n-6 — словарь пишет ʻ (U+02BB), не прямой апостроф.
            'Hujjat oʻchirildi — Yoʻllanma: yollanma.jpg',
            'Fond: Davlat sugʻurtasi → VAQF',
            'Bosqich: Hujjatlar tayyor → Kasalxonaga yotqizish (avtomatik: statsionarga yotqizildi)',
            'Holat oʻchirildi: test entry',
            'Holat oʻchirilganlardan qaytarildi',
        ]) assert.ok(shown.includes(line), 'в истории: ' + line);
        // VAQF требует четыре документа; приложены паспорт и заключение.
        assert.ok(flat(root.textContent).includes('Hujjatlar 2/4'), 'бейдж карточки «Документы 2/4»');
        assert.ok(shown.includes('4 tadan 2 tasi'), 'счётчик документов окна «2 из 4»');

        // Перевод на этап — тост.
        toasts.length = 0;
        fire(await until(() => button(modal, 'Yangi'), 'кнопка этапа «Новый»'));
        await settle();
        assert.ok(toasts.length, 'тост показан');
        for (const t of toasts) assertNoRussian(t, 'тост смены этапа');

        // Вопрос перед удалением документа (отвечаем «нет»).
        dialogs.length = 0;
        const docRow = walk(modal).find((n) => n._cls && n._cls().includes('fdoc') && /pasport\.jpg/.test(n.textContent));
        fire(button(docRow, 'Oʻchirish'));
        assert.equal(dialogs.length, 1, 'спросили подтверждение');
        assertNoRussian(dialogs[0], 'вопрос «удалить документ»');

        // Карточку бросили в колонку, которую ставит стационар, — объяснение.
        const card2 = walk(root).find((n) => n._cls && n._cls().includes('fund-card') && /Karimova Nodira/.test(n.textContent));
        const col = walk(root).find((n) => n._cls && n._cls().includes('fund-col') && n.attrs['data-stage'] === 'hospitalized');
        toasts.length = 0;
        fire(card2, 'dragstart');
        fire(col, 'drop');
        assert.equal(toasts.length, 1, 'объяснение показано');
        assertNoRussian(toasts[0], 'тост «этап ставит стационар»');

        // «Удалить заявку»: вопрос и тост.
        dialogs.length = 0; toasts.length = 0;
        promptAnswer = 'test entry';
        fire(await until(() => walk(lastModal()).find((n) => n.tagName === 'BUTTON' && n._cls().includes('fcase__del')), 'кнопка «Удалить заявку»'));
        await settle();
        promptAnswer = null;
        assert.equal(dialogs.length, 1, 'спросили причину');
        assertNoRussian(dialogs[0], 'вопрос «удалить заявку»');
        assert.ok(toasts.length, 'тост об удалении');
        for (const t of toasts) assertNoRussian(t, 'тост об удалении');
        root.remove();
    } finally {
        i18n.setLang('ru');
        for (const m of body.children.filter((n) => n._cls && n._cls().includes('modal'))) m.remove();
    }
});

// ---------------------------------------------------------------------------
test('-7 «Удалить заявку»: заявка сразу уходит с доски и из счётчиков', async () => {
    actAs('boss');
    i18n.setLang('ru');
    const pid = patient('Удаляева Дильноза', 'MRN-701');
    const id = fundCaseCreate(db, { patient_id: pid, fund: 'gov_insurance' }, USERS.boss).case.id;

    const root = mount();
    await renderFunds(root);
    await settle();
    assert.match(root.textContent, /Удаляева Дильноза/);
    const before = Number(statValue(root, 'Всего случаев'));
    assert.ok(before >= 1);

    fire(walk(root).find((n) => n._cls && n._cls().includes('fund-card') && /Удаляева Дильноза/.test(n.textContent)));
    await settle();
    const modal = await until(() => { const m = lastModal(); return m && /Удаляева Дильноза/.test(m.textContent) && m; }, 'окно случая');
    promptAnswer = 'заведена дважды';
    try {
        fire(await until(() => button(modal, 'Удалить заявку'), 'кнопка «Удалить заявку»'));
        await settle();
    } finally { promptAnswer = null; }

    assert.ok(db.prepare('SELECT deleted_at FROM fund_cases WHERE id = ?').get(id).deleted_at, 'заявка удалена в базе');
    assert.ok(!body.children.includes(modal), 'окно случая закрыто');
    assert.doesNotMatch(root.textContent, /Удаляева Дильноза/, 'карточки удалённой заявки на доске нет');
    assert.equal(Number(statValue(root, 'Всего случаев')), before - 1, '«Всего случаев» уменьшилось');
    root.remove();
});

// ---------------------------------------------------------------------------
// -8 + -11: окно случая открыто, а паспорт в прошлом случае тем временем убрали.
// «Взять из прошлого случая» получает отказ сервера — и показывает его на языке
// интерфейса (tr(e.message)), а не русской фразой.
test('-8 по-узбекски: отказ «Взять из прошлого случая» из устаревшего окна — без русских слов', async () => {
    actAs('boss');
    const pid = patient('Rahimova Malika', 'MRN-801');
    const old = fundCaseCreate(db, { patient_id: pid, fund: 'gov_insurance' }, USERS.boss).case;
    const passport = attach(old.id, 'passport', 'eski-pasport.jpg');
    const fresh = fundCaseCreate(db, { patient_id: pid, fund: 'vaqf' }, USERS.boss).case;

    i18n.setLang('uz');
    try {
        const root = mount();
        await renderFunds(root);
        await settle();
        fire(walk(root).find((n) => n._cls && n._cls().includes('fund-card') && /Rahimova Malika/.test(n.textContent) && /VAQF/.test(n.textContent)));
        await settle();
        const modal = await until(() => { const m = lastModal(); return m && /Rahimova Malika/.test(m.textContent) && m; }, 'окно случая');
        const reuse = await until(() => button(modal, 'Oldingi holatdan olish'), 'кнопка «Взять из прошлого случая»');

        // Пока окно открыто, паспорт из прошлого случая удаляют.
        fundCaseRemoveDoc(db, { case_id: old.id, document_id: passport.id }, USERS.boss);

        toasts.length = 0;
        fire(reuse);
        await settle();
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fund_case_documents WHERE case_id = ?').get(fresh.id).n, 0, 'убранный документ не перенесён');
        assert.ok(toasts.length, 'отказ показан');
        for (const t of toasts) assertNoRussian(t, 'тост отказа «Взять из прошлого случая»');
        root.remove();
    } finally {
        i18n.setLang('ru');
        for (const m of body.children.filter((n) => n._cls && n._cls().includes('modal'))) m.remove();
    }
});
