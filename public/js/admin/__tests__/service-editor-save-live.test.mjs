// EASYMED_REVIEW settings-catalog-4 — окно услуги: очищенное поле действительно
// очищается, а пустая цена не сохраняется как 0.
//
// save() клал specimen, result_unit, ref_text, ref_low и ref_high в запрос только
// непустыми, а UPDATE пишет лишь присланные ключи: стёртая «Ref high» оставалась в
// базе, хотя окно говорило «Saved», и лаборатория (laboratory.js берёт норму услуги,
// когда у неё нет панели) продолжала помечать результаты выше старой границы.
// Пустая цена проходила проверку (Number('') === 0) и услуга сохранялась по 0.
//
// Настоящее окно services.js в минимальном DOM против настоящего сервера на базе в
// памяти. Названия выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';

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
    fire(type) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
    get isConnected() { return true; }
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
    // <select>.value — выбранный <option>, как в браузере.
    get value() {
        if (this._value !== undefined) return this._value;
        if (this.tagName === 'SELECT') {
            const opts = this.children.filter((c) => c.tagName === 'OPTION');
            const o = opts.find((x) => x.hasAttribute('selected')) || opts[0];
            return o ? o.value : '';
        }
        return this.attrs.value ?? '';
    }
    set value(v) { this._value = String(v); }
    get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
    set checked(v) { this._checked = !!v; }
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
const toasts = [];   // { text, kind }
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
globalThis.window = {
    location: { hostname: 'localhost', hash: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    easymed: { state: { user: null } },
    confirm: () => true, alert() {},
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const bossId = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES ('boss', 'x', 'Админ Тестов', 'admin')").run().lastInsertRowid;
db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sid-boss', ?, '2099-01-01T00:00:00Z')").run(bossId);
window.easymed.state.user = { id: bossId, role: 'admin', full_name: 'Админ Тестов' };

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let inflight = 0;
const serviceWrites = [];   // тела запросов на запись services
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try {
        const b = String(opts.body || '');
        if (String(url).startsWith('/api/db') && b.includes('"table":"services"') && /"op":"(update|insert)"/.test(b)) serviceWrites.push(JSON.parse(b));
        return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-boss' } });
    } finally { inflight--; }
};
after(() => { server.close(); server.closeAllConnections(); db.close(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const { tr } = i18n;
const { __test_openServiceModal } = await import('../views/services.js?v=fin2');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() {
    let quiet = 0;
    for (let i = 0; i < 400 && quiet < 6; i++) { await wait(10); quiet = inflight === 0 ? quiet + 1 : 0; }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const lastModal = () => body.children.filter((n) => n._cls().includes('modal')).at(-1);
// Поле окна по подписи: <div class="field"><label>Подпись</label>{control}</div>.
function control(modal, label) {
    const want = flat(tr(label));
    const f = walk(modal).find((n) => n._cls && n._cls().includes('field') && n.children[0]?.tagName === 'LABEL'
        && flat(n.children[0].textContent).replace(/\s*\*$/, '') === want);
    assert.ok(f, 'поле «' + label + '»');
    return f.children[f.children.length - 1];
}
// «Save» / «Add service» в подвале окна (у выбора отделения своя синяя «Создать»).
const saveButton = (modal) => {
    const foot = walk(modal).find((n) => n.tagName === 'FOOTER' && n._cls().includes('modal-foot'));
    return walk(foot).find((n) => n.tagName === 'BUTTON' && n._cls().includes('btn-primary'));
};
const svcRow = (id) => db.prepare('SELECT * FROM services WHERE id = ?').get(id);

function seedLab(name) {
    return db.prepare(`INSERT INTO services (name, type, is_lab, price, specimen, result_unit, ref_low, ref_high, ref_text, active)
        VALUES (?, 'lab', 1, 30000, 'кровь', 'mmol/L', 3.3, 5.0, 'норма', 1)`).run(name).lastInsertRowid;
}

// ---------------------------------------------------------------------------
test('очищенные «Ref high», «Result unit» и «Ref text» стираются в базе, остальное остаётся', async () => {
    const id = seedLab('Глюкоза тест');
    let saved = 0;
    __test_openServiceModal(svcRow(id), () => { saved++; });
    const m = lastModal();
    control(m, 'Ref high').value = '';
    control(m, 'Result unit').value = '';
    control(m, 'Ref text (non-numeric range)').value = '';
    toasts.length = 0;
    saveButton(m).click();
    await settle();

    assert.deepEqual(toasts.map((t) => [t.text, t.kind]), [['Saved', 'ok']]);
    assert.equal(saved, 1);
    const s = svcRow(id);
    assert.deepEqual(
        { ref_high: s.ref_high, result_unit: s.result_unit, ref_text: s.ref_text, ref_low: s.ref_low, specimen: s.specimen, price: s.price },
        { ref_high: null, result_unit: null, ref_text: null, ref_low: 3.3, specimen: 'кровь', price: 30000 },
        'стёртые поля пусты, нетронутые прежние');
});

test('стёртые «Specimen» и «Ref low» тоже стираются', async () => {
    const id = seedLab('Холестерин тест');
    __test_openServiceModal(svcRow(id), () => {});
    const m = lastModal();
    control(m, 'Specimen').value = '';
    control(m, 'Ref low').value = '';
    saveButton(m).click();
    await settle();
    const s = svcRow(id);
    assert.deepEqual({ specimen: s.specimen, ref_low: s.ref_low, ref_high: s.ref_high }, { specimen: null, ref_low: null, ref_high: 5 });
});

test('пустая цена не сохраняется как 0: «Enter a valid price.» и в базу ничего не уходит', async () => {
    const id = seedLab('Креатинин тест');
    let saved = 0;
    __test_openServiceModal(svcRow(id), () => { saved++; });
    const m = lastModal();
    control(m, 'Price').value = '';
    toasts.length = 0; serviceWrites.length = 0;
    saveButton(m).click();
    await settle();

    assert.deepEqual(toasts.map((t) => [t.text, t.kind]), [['Enter a valid price.', 'fail']]);
    assert.equal(serviceWrites.length, 0, 'запрос на запись не отправлен');
    assert.equal(saved, 0);
    assert.equal(svcRow(id).price, 30000, 'цена прежняя');
    assert.ok(body.contains(m), 'окно остаётся открытым — цену можно ввести');
    m.remove();
});

test('новая лабораторная услуга с пустыми полями анализа добавляется как раньше', async () => {
    __test_openServiceModal(null, () => {});
    const m = lastModal();
    control(m, 'Name').value = 'Новый анализ тест';
    control(m, 'Price').value = '15000';
    const isLab = walk(m).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox'
        && flat(n.parentNode.textContent) === flat(tr('Is lab test')));
    isLab.checked = true;
    toasts.length = 0; serviceWrites.length = 0;
    saveButton(m).click();
    await settle();
    assert.deepEqual(toasts.map((t) => [t.text, t.kind]), [['Saved', 'ok']]);
    assert.equal(serviceWrites.length, 1);
    const s = db.prepare("SELECT * FROM services WHERE name = 'Новый анализ тест'").get();
    assert.deepEqual({ price: s.price, is_lab: s.is_lab, specimen: s.specimen, ref_low: s.ref_low, ref_high: s.ref_high },
        { price: 15000, is_lab: 1, specimen: null, ref_low: null, ref_high: null });
});
