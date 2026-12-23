// public/js/admin/__tests__/print-branding.test.mjs
// PRINT_BRANDING_V1 — шапка печатного бланка берётся из «Настройки → Компания»,
// и берётся СВЕЖЕЙ.
//
// Данные клиники (логотип, название, цвет, контакты) приложение читало один раз,
// при загрузке страницы, и держало в window.CLINIC. Логотип загрузили в
// «Компании» — а бланк из карточки койки так и печатался без него, пока страницу
// не перезагрузят; на соседнем компьютере — пока её не перезагрузят там.
//
// Теперь бланк перед печатью перечитывает клинику, а экран «Компания» после
// сохранения сразу сообщает приложению новые данные.
//
// Настоящие карточка, экран настроек и сервер (база в памяти); окно печати —
// подставное: что в него записали, то и «напечатано».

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
globalThis.confirm = () => true;

// ---- настоящий сервер ----
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('admin', hashPassword('password1'), 'Администратор', 'admin');
const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 7);
const pad = (n) => String(n).padStart(2, '0');
db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth) VALUES (?,?,?,?,?)')
    .run(2, 'P-BABY', 'Алиев Малыш', 'male', weekAgo.getFullYear() + '-' + pad(weekAgo.getMonth() + 1) + '-' + pad(weekAgo.getDate()));
const BABY_ADM = 1;
db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES (?, 2, 'therapy', ?, 'active')")
    .run(BABY_ADM, new Date(Date.now() - 3600000).toISOString().slice(0, 19) + 'Z');
// Клиника, как она есть до всех правок: название задано, логотипа и контактов нет.
const company = (patch) => {
    const cols = Object.keys(patch);
    db.prepare(`UPDATE doc_settings SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = 1`).run(...cols.map((c) => patch[c]));
};
const EMPTY_COMPANY = { clinic_name: 'Chilla Uyi', logo_data_url: '', address: '', phone: '', accent_color: '#355c7d' };
company(EMPTY_COMPANY);

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'password1' }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const toServer = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
globalThis.fetch = toServer;
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { supabase } = await import('../../supabase.js');
const { initClinicContext } = await import('../clinic-context.js');
const forms = await import('../views/admission-forms.js');

// Документ ребёнка заполнен заранее: здесь проверяется печать, а не заполнение.
{
    const { error } = await supabase.rpc('save_admission_form', { admission_id: BABY_ADM, kind: 'baby_status', doc_date: '2026-11-06', data: { weight_g: 3250 } });
    assert.equal(error, null);
}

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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ');
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const headOf = (html) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));

// «Страница загружена»: приложение один раз прочитало клинику, как при входе.
async function bootPage(settings = EMPTY_COMPANY) {
    company(settings);
    globalThis.fetch = toServer;
    await initClinicContext(supabase);
    printed.length = 0;
    const el = forms.admissionFormCard(BABY_ADM);
    await until(() => findBtn(el, 'Печать'), 'кнопку «Печать»');
    return el;
}
async function print(el) {
    printed.length = 0;
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    return printed[0];
}

test('логотип, загруженный в «Компании», попадает в бланк без перезагрузки страницы', async () => {
    const el = await bootPage();
    assert.ok(!(await print(el)).includes('<img'), 'пока логотипа нет — в бланке его нет');

    company({ logo_data_url: LOGO });   // администратор загрузил логотип и нажал «Сохранить»
    const html = await print(el);
    assert.ok(headOf(html).includes(`<img class="logo" src="${LOGO}"`), 'логотип стоит в шапке бланка');
});

test('название, фирменный цвет и контакты клиники — тоже из «Компании», и тоже свежие', async () => {
    const el = await bootPage();
    company({ clinic_name: 'Chilla Klinikasi', accent_color: '#167873', address: 'Toshkent, Navoiy 5', phone: '+998 90 000 00 11' });
    const html = await print(el);
    const head = headOf(html);
    assert.ok(head.includes('Chilla Klinikasi'));
    assert.ok(head.includes('Toshkent, Navoiy 5') && head.includes('+998 90 000 00 11'));
    assert.ok(html.includes('--accent: #167873'));
});

// В запасных настройках печати лежит ОБРАЗЕЦ клиники (адрес на Амира Темура,
// телефон, почта). Чужой адрес на бланке хуже пустого места.
test('адрес и телефон не заданы — на бланке нет образцовых', async () => {
    const el = await bootPage();
    const html = await print(el);
    assert.ok(!html.includes('class="contacts"'));
    assert.ok(!/Amir Temur|200 12 00|easy-med\.uz/.test(html));
});

test('клинику перечитать не удалось — бланк печатается с тем, что уже известно', async () => {
    const el = await bootPage({ ...EMPTY_COMPANY, logo_data_url: LOGO });
    const warn = console.warn; console.warn = () => {};
    globalThis.fetch = (url, opts) => (String(url).includes('get_clinic_by_slug')
        ? Promise.resolve({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }), headers: { getSetCookie: () => [] } })
        : toServer(url, opts));
    try {
        const html = await print(el);
        assert.ok(html.includes('Chaqaloq holati toʻgʻrisida maʼlumotnoma'), 'бланк напечатан');
        assert.ok(html.includes(`<img class="logo" src="${LOGO}"`), 'логотип, прочитанный при загрузке страницы, не потерян');
        assert.ok(html.includes('Chilla Uyi'));
    } finally {
        globalThis.fetch = toServer; console.warn = warn;
    }
});

test('«Компания»: после сохранения приложение сразу знает новые данные клиники', async () => {
    await bootPage();
    assert.equal(window.CLINIC.name, 'Chilla Uyi');
    assert.equal(window.CLINIC.logo_url, null);

    // Логотип выбирают картинкой (FileReader + canvas) — здесь он уже лежит в
    // форме, как после выбора; дальше обычное «поправил название → Сохранить».
    company({ logo_data_url: LOGO });
    const { renderDocumentsSettings } = await import('../views/documents-settings.js');
    const screen = mkEl('div');
    await renderDocumentsSettings(screen, {});
    const nameInp = walk(screen).find((e) => e.tagName === 'INPUT' && e.attrs.type === 'text');
    nameInp.type('Chilla Klinikasi');
    walk(screen).find((e) => e.tagName === 'BUTTON' && String(e.className).includes('btn-primary')).click();

    await until(() => db.prepare('SELECT clinic_name n FROM doc_settings WHERE id = 1').get().n === 'Chilla Klinikasi', 'сохранение в базе');
    await until(() => window.CLINIC.name === 'Chilla Klinikasi', 'новое название в приложении');
    assert.equal(window.CLINIC.logo_url, LOGO, 'и логотип');
});
