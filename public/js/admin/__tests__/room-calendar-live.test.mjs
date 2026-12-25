// EASYMED_REVIEW clinical-visits-queue-6 — «Календарь записи» показывает врачей, кабинеты и записи.
//
// Календарь спрашивал колонки, которых в базе нет (branches.name_ru,
// floors.branch_id, rooms.code/room_type/…, users.branch_id, visits.service_id/
// room_id): каждый запрос отвечал 400 «unknown column», и регистратор видел
// пустую сетку — ни врачей, ни кабинетов, ни записей, ни свободных окон.
// Перенос писал visits.room_id, которого нет, а время записи — у строки услуги
// (visit_services.scheduled_at), не у визита.
//
// Настоящий renderRoomCalendar() в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM с простыми селекторами и событиями документа ----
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
const docListeners = {};
const fireDoc = (type, extra = {}) => { for (const fn of [...(docListeners[type] || [])]) fn({ type, preventDefault() {}, stopPropagation() {}, ...extra }); };
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.parentNode = null;
        // Как в браузере: значения dataset — строки.
        this.dataset = new Proxy({}, { set(t, k, v) { t[k] = String(v); return true; } });
    }
    _cls() { return String(this.className).split(/\s+/).filter(Boolean); }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    append(...cs) { for (const c of cs) { if (c == null) continue; this.appendChild(typeof c === 'string' ? new FakeText(c) : c); } }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    get parentElement() { return this.parentNode; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelectorAll(sel) { const parts = sel.split(','); return walk(this).slice(1).filter((e) => parts.some((p) => matches(e, p))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() { return this._rect || { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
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
    get value() {
        if (this._value !== undefined) return this._value;
        if (this.tagName === 'SELECT') {   // как в браузере: значение выбранного пункта (или первого)
            const opts = this.children.filter((c) => c.tagName === 'OPTION');
            const o = opts.find((c) => c.hasAttribute('selected')) || opts[0];
            return o ? o.value : '';
        }
        return this.attrs.value ?? '';
    }
    set value(v) { this._value = String(v); }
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
    addEventListener(t, fn) { (docListeners[t] || (docListeners[t] = [])).push(fn); },
    removeEventListener(t, fn) { const l = docListeners[t] || []; const i = l.indexOf(fn); if (i > -1) l.splice(i, 1); },
    getElementById: (id) => walk(body).find((e) => e.attrs && e.attrs.id === id) || null,
    querySelector: (sel) => body.querySelector(sel), querySelectorAll: (sel) => body.querySelectorAll(sel),
};

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const REG = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('reg', hashPassword('password1'), 'Регистратор Тестова', 'registrar').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: REG, role: 'registrar' } } }, innerWidth: 1400, innerHeight: 900,
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Сегодня в местном времени — как его считает календарь (new Date()).
const now = new Date();
const at = (hh, mm = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm).toISOString();
const floor = db.prepare("INSERT INTO floors (name, level, active) VALUES ('1 этаж', 1, 1)").run().lastInsertRowid;
const ROOM = db.prepare("INSERT INTO rooms (name, floor_id, active) VALUES ('Кабинет 101', ?, 1)").run(floor).lastInsertRowid;
const addDoc = (u, name, spec, room) => db.prepare("INSERT INTO users (username, password_hash, full_name, role, specialty, room_id) VALUES (?, 'x', ?, 'doctor', ?, ?)")
    .run(u, name, spec, room).lastInsertRowid;
const DOC_A = addDoc('da', 'Врач Альфа', 'Терапевт', ROOM);
const DOC_B = addDoc('db', 'Врач Бета', 'Кардиолог', null);
db.prepare("INSERT INTO services (id, name, price, duration_minutes, requires_doctor, active) VALUES (80, 'Тестовый приём', 0, 30, 1, 1), (81, 'Тестовый анализ', 0, 15, 0, 1)").run();
const pat = (mrn, name) => db.prepare('INSERT INTO patients (mrn, full_name) VALUES (?, ?)').run(mrn, name).lastInsertRowid;
const PX = pat('P-41', 'Вымыслова Анна'), PY = pat('P-42', 'Придуманов Борис'), PZ = pat('P-43', 'Сочинёнова Вера');
const visit = (pid, doc, when, dur = null) => db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, duration_minutes, status) VALUES (?, ?, ?, COALESCE(?, 30), 'scheduled')").run(pid, doc, when, dur).lastInsertRowid;
const line = (vid, sid, doc, when) => db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total, status, scheduled_at) VALUES (?, ?, ?, 1, 0, 0, 'added', ?)").run(vid, sid, doc, when).lastInsertRowid;
// X: день-визит — приём у Альфы в 10:00 и анализ без врача в 11:00.
const VX = visit(PX, DOC_A, at(10));
const LX1 = line(VX, 80, DOC_A, at(10));
const LX2 = line(VX, 81, null, at(11));
// Y: приём у Беты в 14:00.  Z: визит без услуг у Беты в 16:00 на 45 минут.
const VY = visit(PY, DOC_B, at(14));
const LY = line(VY, 80, DOC_B, at(14));
const VZ = visit(PZ, DOC_B, at(16), 45);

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
const { renderRoomCalendar } = await import('../views/room-calendar.js?v=fin2');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const toastText = () => { const t = document.getElementById('toast'); return t ? t.textContent : ''; };
async function until(fn, what, ms = 5000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what + ' | toast: ' + toastText()); await wait(10); }
}
const root = mkEl('div');
body.appendChild(root);
const lane = (res) => root.querySelectorAll('.rcal-lane').find((l) => l.dataset.res === String(res));
const blocks = (res) => { const l = lane(res); return l ? l.querySelectorAll('.rcal-appt') : []; };
const blockOf = (res, re) => blocks(res).find((b) => re.test(b.textContent));
const railNames = () => root.querySelectorAll('.rcal-pick-nm').map((e) => e.textContent);
const sched = (id) => db.prepare('SELECT scheduled_at, doctor_id FROM visit_services WHERE id = ?').get(id);

test('врачи, кабинеты и записи видны в сетке', async () => {
    await renderRoomCalendar(root, { onNavigate() {}, embedded: true });
    assert.ok(railNames().includes('Врач Альфа') && railNames().includes('Врач Бета'), 'врачи в списке слева: ' + railNames().join(', '));

    const x = blockOf(DOC_A, /Вымыслова Анна/);
    assert.ok(x, 'запись X у Альфы');
    assert.match(x.textContent, /10:00–10:30/);
    assert.match(x.textContent, /Тестовый приём/);
    assert.ok(blockOf('__unassigned__', /11:00–11:15.*Вымыслова Анна/), 'анализ без врача — в «Не назначено»');
    assert.ok(blockOf(DOC_B, /14:00–14:30.*Придуманов Борис/), 'запись Y у Беты');
    assert.ok(blockOf(DOC_B, /16:00–16:45.*Сочинёнова Вера/), 'визит без услуг — своим временем и длительностью');

    root.querySelectorAll('button').find((b) => /Кабинеты/.test(b.textContent)).click();
    assert.ok(railNames().includes('Кабинет 101'), 'кабинеты в списке слева: ' + railNames().join(', '));
    assert.ok(blockOf(ROOM, /10:00–10:30.*Вымыслова Анна/), 'кабинет показывает записи врача, что в нём принимает');
    root.querySelectorAll('button').find((b) => /Врачи/.test(b.textContent)).click();
});

test('перетаскивание переносит запись на другого врача и время — вместе с визитом', async () => {
    // Полосы — колонками по 200px, как на экране.
    root.querySelectorAll('.rcal-lane').forEach((l, i) => { l._rect = { top: 0, bottom: 1000, left: i * 200, right: (i + 1) * 200, width: 200, height: 1000 }; });
    const center = (res) => { const r = lane(res)._rect; return (r.left + r.right) / 2; };
    const y = blockOf(DOC_B, /Придуманов Борис/);
    y.fire('mousedown', { clientX: center(DOC_B), clientY: 100 });
    fireDoc('mousemove', { clientX: center(DOC_A), clientY: 100 + 88 });   // шаг 15 мин: 88px = +60 минут
    fireDoc('mouseup', {});
    await until(() => sched(LY).doctor_id === DOC_A, 'строка услуги у нового врача');
    assert.equal(sched(LY).scheduled_at, at(15), 'новое время у строки услуги');
    const v = db.prepare('SELECT visit_date, doctor_id FROM visits WHERE id = ?').get(VY);
    assert.deepEqual(v, { visit_date: at(15), doctor_id: DOC_A }, 'визит из одной записи едет вместе с ней');
    await until(() => blockOf(DOC_A, /15:00–15:30.*Придуманов Борис/), 'запись видна на новом месте');
});

test('окно записи: «Готово» сдвигает одну услугу дня, вторая услуга и визит на месте', async () => {
    const x = blockOf(DOC_A, /10:00–10:30.*Вымыслова Анна/);
    x.fire('mousedown', { clientX: 0, clientY: 0 });
    fireDoc('mouseup', {});   // клик без движения — открывает окно записи
    const time = await until(() => body.querySelectorAll('input').find((e) => e.attrs.type === 'time'), 'окно записи');
    time.value = '12:30';
    body.querySelectorAll('button').find((b) => b.textContent === 'Готово').click();
    await until(() => sched(LX1).scheduled_at === at(12, 30), 'новое время приёма');
    assert.equal(sched(LX1).doctor_id, DOC_A);
    assert.equal(sched(LX2).scheduled_at, at(11), 'анализ того же визита не сдвинулся');
    assert.equal(db.prepare('SELECT visit_date FROM visits WHERE id = ?').get(VX).visit_date, at(10), 'визит дня на месте');
    assert.doesNotMatch(toastText(), /Не удалось/);
});
