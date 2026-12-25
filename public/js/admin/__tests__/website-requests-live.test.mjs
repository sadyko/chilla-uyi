// EASYMED_REVIEW website-admin-4, -5 — «Заявки с сайта» и «Отчёт по сайту» на живом сервере.
//
// -4. Период «Сегодня» шлёт местную дату, а сервер сравнивал день заявки по UTC:
//     заявка, пришедшая после местной полуночи, пропадала из «Сегодня». Отчёт по
//     сайту считает в UTC («(время в UTC)») — его «Все заявки» просят у сервера
//     UTC-дни (utc_days), чтобы список и KPI считали один и тот же день.
// -5. Новая заметка сразу дописывается в карточку копией строки сервера; копия брала
//     toISOString() — UTC, на пять часов меньше часов клиники.
// -6. Запись на приём, которую приём заявки положил в спам (без лида CRM), нельзя было
//     перевести в CRM: «Создать лид в CRM» показывалась только вопросу и звонку.
// -8. Хаб «Коммерческие инструменты» звал PageHead тремя строками вместо объекта —
//     заголовок страницы выходил пустым, подзаголовка не было.
// -9. Хаб и ошибка периода в «Отчёте по сайту» на en/uz оставались русскими, а ошибка
//     периода приходила с сервера по-английски на любом языке.
//
// Настоящие виды в минимальном DOM против настоящего сервера на базе в памяти (тот же
// стенд, что в crm-marketing-medreps-2-live). Часовой пояс — системный: на Windows
// TZ=Asia/Tashkent двигает Date в JS, но не 'localtime' в SQLite, и браузер с
// сервером разошлись бы. На машине в UTC граница дня не возникает — такие проверки
// проходят без различия. Имена выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM с простыми селекторами (как в crm-marketing-medreps-2-live) ----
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
const ADMIN_NAME = 'Тестов Админ';
const ADMIN_ID = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), ADMIN_NAME, 'admin').lastInsertRowid;
globalThis.window = {
    location: { hostname: 'localhost', hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: ADMIN_ID, role: 'admin', full_name: ADMIN_NAME } } },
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
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const rpcCalls = [];   // { name, args } каждого вызова RPC из видов
globalThis.fetch = (url, opts = {}) => {
    const m = /^\/api\/rpc\/([^?]+)/.exec(String(url));
    if (m) rpcCalls.push({ name: decodeURIComponent(m[1]), args: JSON.parse(opts.body || '{}') });
    return realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
};
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { renderWebsiteRequests } = await import('../views/website-requests.js?v=fin2');
const { renderWebsiteReport } = await import('../views/website-report.js?v=fin2');
const { renderCommercialTools } = await import('../views/commercial-tools.js?v=fin2');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 6000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');
const ymdLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stampLocal = (d) => `${ymdLocal(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const button = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && flat(e.textContent).includes(label));
const modals = () => body.children.filter((e) => e._cls && e._cls().includes('modal'));
const rowWith = (root, name) => walk(root).find((e) => e.tagName === 'TR' && flat(e.textContent).includes(name));

// Ночная заявка: 00:30 СЕГОДНЯ по часам машины. К востоку от UTC её UTC-день — вчера.
const night = new Date(); night.setHours(0, 30, 0, 0);
const NIGHT_AT = night.toISOString().replace(/\.\d{3}Z$/, 'Z');
db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at)
            VALUES ('callback', 'new', 'Ночной Посетитель', '+998900000601', ?)`).run(NIGHT_AT);

let host = null;
async function open(render) {
    for (const m of modals()) m.remove();
    if (host) host.remove();
    host = mkEl('div');
    body.appendChild(host);
    await render(host, { onNavigate() {} });
    return host;
}

test('-4: «Сегодня» в инбоксе показывает заявку, пришедшую после местной полуночи', async () => {
    await open(renderWebsiteRequests);
    await until(() => rowWith(host, 'Ночной Посетитель'), 'заявка в «Все»');
    const periodSel = walk(host).find((e) => e.tagName === 'SELECT' && e.options.some((o) => o.attrs.value === 'today'));
    rpcCalls.length = 0;
    periodSel.fire('change', { target: { value: 'today' } });
    await until(() => rpcCalls.some((c) => c.name === 'website_requests_list'), 'запрос периода');
    const sent = rpcCalls.find((c) => c.name === 'website_requests_list').args;
    assert.equal(sent.from, ymdLocal(new Date()), 'инбокс шлёт местную дату');
    assert.equal(sent.utc_days, undefined, 'инбокс — местные дни');
    await until(() => !flat(host.textContent).includes('Загрузка'), 'список загружен');
    assert.ok(rowWith(host, 'Ночной Посетитель'), 'ночная заявка в «Сегодня»: ' + flat(host.textContent).slice(0, 300));
});

test('-5: новая заметка сразу показана с местным временем — той же строкой, что записал сервер', async () => {
    await open(renderWebsiteRequests);
    const tr0 = await until(() => rowWith(host, 'Ночной Посетитель'), 'строка заявки');
    tr0.click();
    const modal = await until(() => modals().at(-1), 'карточка заявки');
    const ta = walk(modal).find((e) => e.tagName === 'TEXTAREA');
    ta.value = 'перезвонить вечером';
    const before = stampLocal(new Date());
    button(modal, 'Добавить заметку').click();
    await until(() => flat(modal.textContent).includes('перезвонить вечером'), 'заметка в карточке');
    const afterStamp = stampLocal(new Date());

    const shown = /\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) Тестов Админ\] перезвонить вечером/.exec(flat(modal.textContent));
    assert.ok(shown, 'строка заметки в карточке: ' + flat(modal.textContent).slice(0, 400));
    assert.ok([before, afterStamp].includes(shown[1]), `в карточке ${shown[1]}, на часах ${before}`);

    const stored = db.prepare("SELECT staff_notes FROM website_requests WHERE full_name = 'Ночной Посетитель'").get().staff_notes;
    const saved = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) /.exec(stored);
    assert.ok(saved && [before, afterStamp].includes(saved[1]), `сервер записал ${saved && saved[1]}, на часах ${before}`);
    for (const m of modals()) m.remove();
});

test('-4: «Все заявки» в отчёте по сайту просят у сервера UTC-дни, как KPI отчёта', async () => {
    rpcCalls.length = 0;
    await open(renderWebsiteReport);
    await until(() => rpcCalls.some((c) => c.name === 'website_requests_list'), 'запрос «Все заявки»');
    const report = rpcCalls.find((c) => c.name === 'website_report').args;
    const list = rpcCalls.find((c) => c.name === 'website_requests_list').args;
    assert.equal(list.utc_days, true, 'список отчёта — UTC-дни');
    assert.equal(list.from, report.from, 'тот же период, что у KPI');
    assert.equal(list.to, report.to);

    // Выгрузка: файл здесь не пишется — SheetJS грузится по адресу браузера
    // (/js/vendor/…), под Node он не находится уже после запросов к серверу.
    rpcCalls.length = 0;
    const excelBtn = button(host, 'Excel');
    excelBtn.click();
    await until(() => rpcCalls.some((c) => c.name === 'website_requests_list'), 'запрос выгрузки');
    assert.equal(rpcCalls.find((c) => c.name === 'website_requests_list').args.utc_days, true, 'выгрузка — те же UTC-дни');
    await until(() => flat(excelBtn.textContent) === 'Excel', 'кнопка выгрузки вернулась');
});

test('-6: у записи на приём без лида есть «Создать лид в CRM» — и лид получает строку услуги', async () => {
    const svcId = db.prepare(`INSERT INTO services (name) VALUES ('Приём терапевта')`).run().lastInsertRowid;
    const docId = db.prepare(`INSERT INTO users (username, password_hash, full_name, role)
                              VALUES ('doc_w6', 'x', 'Тестова Врач', 'doctor')`).run().lastInsertRowid;
    const day = ymdLocal(new Date(Date.now() + 86400000));
    // Так её хранит приём заявки, отправленной быстрее 3 секунд: спам, без лида.
    const wrId = db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, service_id, doctor_id, preferred_date, preferred_time)
                             VALUES ('appointment', 'spam', 'Спешный Посетитель', '+998 90 111 22 33', ?, ?, ?, 'evening')`)
        .run(svcId, docId, day).lastInsertRowid;

    await open(renderWebsiteRequests);
    (await until(() => rowWith(host, 'Спешный Посетитель'), 'строка заявки')).click();
    const modal = await until(() => modals().at(-1), 'карточка заявки');
    button(modal, 'В работу').click();
    await until(() => button(modal, 'В работу').hasAttribute('disabled'), 'статус «В работу» в карточке');
    const convert = button(modal, 'Создать лид в CRM');
    assert.ok(convert, 'кнопка перевода в CRM у записи на приём без лида: ' + flat(modal.textContent).slice(-200));

    convert.click();
    await until(() => flat(modal.textContent).includes('Уже переведена в CRM-лид'), 'карточка показывает лид');
    const crmId = db.prepare('SELECT crm_request_id FROM website_requests WHERE id = ?').get(wrId).crm_request_id;
    assert.ok(crmId > 0, 'лид создан');
    const lines = db.prepare(`SELECT service_id, scheduled_date, status, doctor_id, note
                                FROM crm_request_services WHERE request_id = ?`).all(crmId).map((r) => ({ ...r }));
    assert.deepEqual(lines, [{ service_id: svcId, scheduled_date: day, status: 'pending', doctor_id: docId, note: 'evening' }],
        'в CRM — услуга, дата, врач и время дня из заявки');
    for (const m of modals()) m.remove();
});

test('-8: у хаба «Коммерческие инструменты» есть заголовок и подзаголовок', async () => {
    await open(renderCommercialTools);
    const h1 = walk(host).find((e) => e.tagName === 'H1');
    assert.ok(h1, 'заголовок страницы есть');
    assert.equal(flat(h1.textContent), 'Коммерческие инструменты');
    const sub = walk(host).find((e) => e.tagName === 'P' && e._cls().includes('page-subtitle'));
    assert.ok(sub, 'подзаголовок есть');
    assert.equal(flat(sub.textContent), 'Сайт, заявки с него и Telegram-бот — всё, чем клиника говорит с людьми снаружи');
});

test('-9: хаб «Коммерческие инструменты» на английском и узбекском — без русских надписей', async () => {
    try {
        for (const lang of ['en', 'uz']) {
            i18n.setLang(lang);
            await open(renderCommercialTools);
            const text = flat(host.textContent);
            assert.ok(text.length > 40, `${lang}: хаб отрисован`);
            assert.doesNotMatch(text, /[А-Яа-яЁё]/, `${lang}: ${text}`);
        }
    } finally { i18n.setLang('ru'); }
});

test('-9: ошибка периода в «Отчёте по сайту» — на языке экрана, а не по-английски', async () => {
    try {
        for (const lang of ['ru', 'uz']) {
            i18n.setLang(lang);
            await open(renderWebsiteReport);
            const [fromInp, toInp] = walk(host).filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'date');
            fromInp.fire('change', { target: { value: '2026-12-25' } });
            toInp.fire('change', { target: { value: '2026-12-20' } });
            button(host, i18n.tr('Сформировать')).click();
            const prefix = i18n.tr('Не удалось загрузить данные.');
            const err = await until(() => walk(host).find((e) => e._cls && e._cls().includes('empty')
                && flat(e.textContent).startsWith(prefix)), `${lang}: ошибка периода`);
            assert.equal(flat(err.textContent), flat(prefix + ' ' + i18n.tr('Дата «с» не может быть позже даты «по».')),
                `${lang}: ошибка на языке экрана`);
        }
    } finally { i18n.setLang('ru'); }
});
