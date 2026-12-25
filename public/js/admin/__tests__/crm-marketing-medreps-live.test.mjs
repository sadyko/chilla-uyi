// EASYMED_REVIEW crm-marketing-medreps-1, -2, -3 — «CRM · Заявки».
//
// 1. Окно «Даты приёма» («Записать на дату») меняло только даты строк услуг, а
//    заявка (crm_requests.scheduled_date и статус) сохранялась со старой скрытой
//    датой формы: новый лид оставался «В обработке» без даты, перенос — со старым
//    днём, и автоматика «Не пришёл» закрывала его раньше нового дня.
// 2. Заявка на несколько дней: автоматика «Не пришёл» смотрела только на дату
//    заявки (= дата ПЕРВОЙ услуги). Пропущен первый день — заявка уходила в
//    «Не пришёл», и регистратура не видела услугу следующего дня.
// 3. Доска грузила 800 новейших заявок. Открытая заявка старше них пропадала с
//    доски и из поиска (оператор заводил дубль), «Отчёт → Всё время» и Excel
//    считали только эти 800.
//
// Настоящий вид crm.js в минимальном DOM против настоящего сервера на базе в
// памяти. Часовой пояс — клиники (Asia/Tashkent, UTC+5). Имена выдуманные.
process.env.TZ = 'Asia/Tashkent';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM с простыми селекторами (как в registration-fields-live) ----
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
    setPointerCapture() {} releasePointerCapture() {}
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
    addEventListener() {}, removeEventListener() {}, elementFromPoint: () => null,
    getElementById: (id) => walk(body).find((e) => e.attrs && e.attrs.id === id) || null,
    querySelector: (sel) => body.querySelector(sel), querySelectorAll: (sel) => body.querySelectorAll(sel),
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const OP_ID = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('op', hashPassword('password1'), 'Оператор Тестова', 'callcenter').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: OP_ID, role: 'callcenter' } } },
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (t) => clearTimeout(t);
globalThis.confirm = () => true;

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'op', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderCrm } = await import('../views/crm.js?v=fin2');
const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOffset = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return ymd(d); };
const button = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && flat(e.textContent).includes(label));
const modals = () => body.children.filter((e) => e._cls && e._cls().includes('modal'));
const topModal = () => modals().at(-1);
const leadRow = (name) => db.prepare('SELECT * FROM crm_requests WHERE full_name = ?').get(name);

// Справочник: услуга без врача — окно дат не просит врача и номер очереди.
db.prepare("INSERT INTO services (id, name, price, requires_doctor, active) VALUES (50, 'УЗИ брюшной полости', 120000, 0, 1), (51, 'Анализ крови тестовый', 40000, 0, 1)").run();
const patient = (full, mrn, phone) => db.prepare('INSERT INTO patients (full_name, mrn, phone) VALUES (?,?,?)').run(full, mrn, phone).lastInsertRowid;

let host = null;
async function openBoard() {
    for (const m of modals()) m.remove();
    if (host) host.remove();
    host = mkEl('div');
    body.appendChild(host);
    await renderCrm(host, {});
    return host;
}
const cardIn = (status, name) => {
    const col = host.querySelector(`[data-col="${status}"]`);
    return col ? walk(col).find((e) => e._l.click && e.tagName === 'DIV' && flat(e.textContent).includes(name)) : null;
};
// Окно «Даты приёма»: первое поле даты — «Одна дата для всех», дальше по строке на услугу.
const sheetDates = (sheet) => walk(sheet).filter((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'date');

test('-1: новый лид — дата из окна «Даты приёма» доходит до заявки («Записан» на этот день)', async () => {
    patient('Выдуманова Анна', 'MRN-CRM-1', '+998900000101');
    const day = dayOffset(4);
    await openBoard();
    button(host, 'Новая заявка').click();
    const form = await until(() => topModal(), 'окно заявки');

    // Пациент клиники — через поиск в поле ФИО (оно же ищет по базе).
    const nameInp = walk(form).find((e) => e.tagName === 'INPUT' && /найдите пациента/.test(e.getAttribute('placeholder') || ''));
    nameInp.value = 'Выдуманова';
    nameInp.fire('input');
    const hit = await until(() => walk(form).find((e) => e._l.mousedown && flat(e.textContent).startsWith('Выдуманова Анна')), 'пациент в подсказке');
    hit.fire('mousedown');

    // Услуга — из выпадашки каталога.
    const svcInp = walk(form).find((e) => e.tagName === 'INPUT' && /Поиск услуги/.test(e.getAttribute('placeholder') || ''));
    const svcRow = await until(() => { svcInp.fire('focus'); return walk(form).find((e) => e._l.mousedown && flat(e.textContent).startsWith('УЗИ брюшной полости')); }, 'услуга в каталоге');
    svcRow.fire('mousedown');

    button(form, 'Записать на дату').click();
    const sheet = await until(() => (topModal() !== form && flat(topModal().textContent).includes('Даты приёма')) && topModal(), 'окно «Даты приёма»');
    const [, rowDate] = sheetDates(sheet);
    rowDate.value = day;
    rowDate.fire('change');
    button(sheet, 'Сохранить и записать').click();

    const row = await until(() => leadRow('Выдуманова Анна'), 'заявка сохранена');
    await until(() => db.prepare("SELECT 1 FROM crm_request_services WHERE request_id = ? AND status = 'pending'").get(row.id), 'строка услуги');
    const saved = leadRow('Выдуманова Анна');
    assert.deepEqual({ status: saved.status, date: saved.scheduled_date }, { status: 'scheduled', date: day },
        'заявка «Записан» на день из окна, а не «В обработке» без даты');
    assert.equal(db.prepare('SELECT scheduled_date FROM crm_request_services WHERE request_id = ?').get(row.id).scheduled_date, day);
});

test('-1: перенос — «Применить ко всем» переносит и дату заявки', async () => {
    const pid = patient('Придуманов Олег', 'MRN-CRM-2', '+998900000102');
    const oldDay = dayOffset(2), newDay = dayOffset(9);
    const id = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, patient_id, service_id, scheduled_date)
                           VALUES ('Придуманов Олег', '+998900000102', 'call', 'scheduled', ?, 51, ?)`).run(pid, oldDay).lastInsertRowid;
    db.prepare("INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status) VALUES (?, 51, ?, 'pending')").run(id, oldDay);

    await openBoard();
    const card = await until(() => cardIn('scheduled', 'Придуманов Олег'), 'карточка в «Записан»');
    card.fire('click');
    const form = await until(() => topModal(), 'окно заявки');
    await until(() => flat(form.textContent).includes('Анализ крови тестовый'), 'строка услуги подтянулась');

    button(form, 'Записать на дату').click();
    const sheet = await until(() => (topModal() !== form && flat(topModal().textContent).includes('Даты приёма')) && topModal(), 'окно «Даты приёма»');
    const [allInp] = sheetDates(sheet);
    allInp.value = newDay;
    button(sheet, 'Применить ко всем').click();
    button(sheet, 'Сохранить и записать').click();

    await until(() => db.prepare("SELECT 1 FROM crm_request_services WHERE request_id = ? AND status = 'pending' AND scheduled_date = ?").get(id, newDay), 'строка на новый день');
    await until(() => !modals().length, 'окна закрылись');
    const saved = db.prepare('SELECT status, scheduled_date FROM crm_requests WHERE id = ?').get(id);
    assert.deepEqual({ status: saved.status, date: saved.scheduled_date }, { status: 'scheduled', date: newDay },
        'дата заявки — новый день, иначе автоматика закроет её «Не пришёл» в старый');
});

test('-2: «Не пришёл» не закрывает заявку, у которой услуга ещё впереди', async () => {
    const pid = patient('Сочинённая Мария', 'MRN-CRM-3', '+998900000103');
    const yesterday = dayOffset(-1), later = dayOffset(2);
    const multi = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, patient_id, service_id, scheduled_date)
                              VALUES ('Сочинённая Мария', '+998900000103', 'call', 'scheduled', ?, 50, ?)`).run(pid, yesterday).lastInsertRowid;
    db.prepare("INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status) VALUES (?, 50, ?, 'pending'), (?, 51, ?, 'pending')")
        .run(multi, yesterday, multi, later);
    const single = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, scheduled_date)
                               VALUES ('Вымышленный Пётр', '+998900000104', 'call', 'approved', ?)`).run(yesterday).lastInsertRowid;
    db.prepare("INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status) VALUES (?, 50, ?, 'pending')").run(single, yesterday);

    await openBoard();
    const st = (id) => db.prepare('SELECT status FROM crm_requests WHERE id = ?').get(id).status;
    assert.equal(st(single), 'no_show', 'день прошёл, других услуг нет — «Не пришёл», как и раньше');
    assert.equal(st(multi), 'scheduled', 'второй день ещё впереди — заявка остаётся живой для регистратуры');
    assert.ok(cardIn('scheduled', 'Сочинённая Мария'), 'и видна на доске в «Записан»');
});

test('-3: открытая заявка старше 800 новейших — на доске, в поиске, в отчёте и в Excel', async () => {
    // Заводится ПЕРВОЙ из этой партии: следом 805 новых, и она — старше 800 новейших.
    db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status, created_at)
                VALUES ('Давний Лид', '+998900000777', 'call', 'in_process', '2026-01-10T07:00:00Z')`).run();
    const ins = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, status) VALUES (?, ?, 'instagram', ?)`);
    db.transaction(() => {
        for (let k = 0; k < 805; k++) ins.run('Закрытый ' + k, '+99890100' + String(k).padStart(4, '0'), k % 2 ? 'came' : 'stopped');
    })();
    const total = db.prepare('SELECT COUNT(*) AS n FROM crm_requests').get().n;

    await openBoard();
    assert.ok(cardIn('in_process', 'Давний Лид'), 'открытая заявка любой давности — в своей колонке');

    // Поиск по номеру звонящего.
    const search = walk(host).find((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'search');
    search.value = '0000777';
    search.fire('input');
    await until(() => cardIn('in_process', 'Давний Лид') && !cardIn('came', 'Закрытый'), 'поиск отработал');
    assert.ok(cardIn('in_process', 'Давний Лид'), 'поиск находит заявку — дубль не заводится');
    search.value = '';
    search.fire('input');
    await until(() => cardIn('came', 'Закрытый'), 'поиск очищен');

    // «Отчёт → Всё время» — по всем заявкам базы.
    button(host, 'Отчёт').click();
    const rep = await until(() => flat(topModal()?.textContent || '').includes('Отчёт по заявкам') && topModal(), 'окно отчёта');
    (await until(() => button(rep, 'Всё время'), 'кнопки периода')).click();
    const kpi = () => {
        const tile = walk(rep).find((e) => e._cls && e._cls().includes('card') && flat(e.textContent).startsWith('Заявок'));
        return tile ? Number(flat(tile.textContent).replace('Заявок', '').trim()) : null;
    };
    await until(() => kpi() === total, `«Заявок» = ${total} (сейчас ${kpi()})`);
    rep.remove();

    // Excel — строки листа перехватываются до записи файла (файл не пишется).
    let aoa = null;
    const orig = XLSX.utils.aoa_to_sheet;
    XLSX.utils.aoa_to_sheet = (rows) => { aoa = rows; throw new Error('тест: файл не пишем'); };
    try {
        button(host, 'Excel').click();
        await until(() => aoa, 'лист Excel собран');
    } finally { XLSX.utils.aoa_to_sheet = orig; }
    assert.equal(aoa.length - 1, total, 'в Excel — все заявки, а не 800');
    assert.ok(aoa.some((r) => r[0] === 'Давний Лид'));
});
