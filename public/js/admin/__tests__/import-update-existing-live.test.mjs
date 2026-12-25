// EASYMED_REVIEW settings-catalog-1, -3 — «Импорт из Excel» с «Обновлять существующие».
//
// -1. Пустая или отсутствующая ячейка числа, флага или ссылки получала значение по
//     умолчанию колонки (0, true/false, null), и обновление писало его поверх карточки.
//     Лист «логин, роль, телефон» снова включал уволенного, обнулял оклад и процент,
//     снимал «врач», отдел и филиал и стирал имя (full_name '' собирался из пустых
//     частей). У услуг так же: НДС 12, длительность 30, «нужен врач», «активна»,
//     категория и отделение пустые; у пациентов — «активен». Теперь пустая ячейка при
//     обновлении не пишет ничего; новые строки по-прежнему получают значения по умолчанию.
// -3. Сверку с базой брали одним запросом .limit(20000) без порядка: пациенты за
//     двадцатитысячным не находились, их строки шли на вставку — MRN упирался в
//     UNIQUE и ронял всю пачку из 100 строк вместе с новыми пациентами, а строка с
//     одним ПИНФЛ заводила вторую карточку. Сбой сверки только писался в консоль, и
//     импорт вставлял всё. Теперь сверка постранично по id, а сбой останавливает импорт.
//
// Настоящий импортёр в минимальном DOM против настоящего сервера на базе в памяти.
// Имена выдуманные.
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
    get value() { return this._value !== undefined ? this._value : (this.attrs.value ?? ''); }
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
globalThis.window = {
    location: { hostname: 'localhost', hash: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    easymed: { state: { user: null } },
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
let failPatientLookup = false;   // «база не ответила» на сверку пациентов
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try {
        const b = String(opts.body || '');
        if (failPatientLookup && String(url).startsWith('/api/db') && b.includes('"table":"patients"') && b.includes('"op":"select"')) {
            return new Response(JSON.stringify({ error: { message: 'database is locked' } }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-boss' } });
    } finally { inflight--; }
};
after(() => { server.close(); server.closeAllConnections(); db.close(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
const imx = await import('../views/section-import-export.js?v=fin2');
imx.__test_useXlsx(XLSX);

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function settle() {
    let quiet = 0;
    for (let i = 0; i < 2000 && quiet < 8; i++) { await wait(10); quiet = inflight === 0 ? quiet + 1 : 0; }
}
async function until(fn, what, ms = 20000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const flat = (s) => String(s).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const button = (root, label) => walk(root).find((n) => n.tagName === 'BUTTON' && flat(n.textContent) === label);

// Открыть импортёр раздела, «выбрать» лист и нажать «Импортировать».
async function importSheet(sectionKey, aoa) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Лист1');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    await imx.openSectionImporter({ sectionKey });
    const modal = body.children.filter((n) => n._cls().includes('modal')).at(-1);
    const fileInp = walk(modal).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'file');
    fileInp.files = [{ name: 'import.xlsx', arrayBuffer: async () => buf }];
    fileInp.fire('change');
    await until(() => walk(modal).some((n) => /Строк в файле/.test(n._text || '')), 'файл прочитан');
    await settle();
    const go = button(modal, 'Импортировать');
    assert.ok(go, 'кнопка «Импортировать»');
    toasts.length = 0;
    go.click();
    await settle();
    await wait(20);
    modal.remove();
    return toasts.slice();
}

const deptId = (name) => db.prepare('SELECT id FROM departments WHERE name = ?').get(name)?.id
    ?? db.prepare("INSERT INTO departments (name, active) VALUES (?, 1)").run(name).lastInsertRowid;
const branchId = db.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get().id;

// ---------------------------------------------------------------------------
test('-1 сотрудники: лист «логин, роль, телефон» обновляет телефон и больше ничего', async () => {
    const dep = deptId('Процедурная тест');
    // Сотрудник заведён до разбиения ФИО на части (миграция 018): частей имени нет.
    const nurseId = db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_active, is_doctor,
            salary_type, salary_fixed, salary_percent, department_id, branch_id, phone)
        VALUES ('nurse.test', 'x', 'Testova Nurse', 'nurse', 0, 1, 'fixed', 4000000, 10, ?, ?, '+998900000001')`).run(dep, branchId).lastInsertRowid;
    const logBefore = db.prepare('SELECT COUNT(*) n FROM payroll_log WHERE employee_id = ?').get(nurseId).n;

    const shown = await importSheet('users', [
        ['username', 'password', 'role', 'last_name', 'first_name', 'phone'],
        ['nurse.test', '', 'nurse', '', '', '+998900000099'],
        ['new.nurse', 'ChangeMe123', 'nurse', 'Новикова', 'Тест', '+998900000098'],
    ]);
    assert.ok(shown.some((t) => /обновлено: 1/.test(t.text) && /новых: 1/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));

    const after = db.prepare('SELECT * FROM users WHERE id = ?').get(nurseId);
    assert.equal(after.phone, '+998900000099', 'телефон из листа записан');
    assert.deepEqual(
        { full_name: after.full_name, is_active: after.is_active, is_doctor: after.is_doctor, salary_fixed: after.salary_fixed,
          salary_percent: after.salary_percent, department_id: after.department_id, branch_id: after.branch_id, salary_type: after.salary_type },
        { full_name: 'Testova Nurse', is_active: 0, is_doctor: 1, salary_fixed: 4000000,
          salary_percent: 10, department_id: dep, branch_id: branchId, salary_type: 'fixed' },
        'уволенный не включён, оклад, «врач», отдел, филиал и имя не тронуты');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_log WHERE employee_id = ?').get(nurseId).n, logBefore,
        'условия оплаты не менялись — в журнал зарплаты ничего не пишется');

    // Новая строка того же листа получает значения по умолчанию, как и раньше.
    const fresh = db.prepare("SELECT * FROM users WHERE username = 'new.nurse'").get();
    assert.ok(fresh, 'новый сотрудник заведён');
    assert.deepEqual({ is_active: fresh.is_active, is_doctor: fresh.is_doctor, full_name: fresh.full_name },
        { is_active: 1, is_doctor: 0, full_name: 'Новикова Тест' });
});

test('-1 услуги: пустые ячейки не сбрасывают НДС, длительность, флаги, категорию, отделение и цену', async () => {
    const dep = deptId('УЗИ-кабинет тест');
    const cat = db.prepare("INSERT INTO service_categories (name, active) VALUES ('УЗИ тест', 1)").run().lastInsertRowid;
    const svcId = db.prepare(`INSERT INTO services (name, type, price, tax_rate, duration_minutes, requires_doctor, active, category_id, department_id)
        VALUES ('УЗИ тестовое', 'imaging', 150000, 0, 45, 0, 0, ?, ?)`).run(cat, dep).lastInsertRowid;

    const shown = await importSheet('services', [
        ['name', 'group', 'type', 'category', 'department', 'price', 'tax_rate', 'duration_minutes', 'requires_doctor', 'active'],
        ['УЗИ тестовое', 'Диагностика', '', '', '', '', '', '', '', ''],
        ['Новая процедура тест', 'Процедуры', '', '', '', '1000', '', '', '', ''],
    ]);
    assert.ok(shown.some((t) => /обновлено: 1/.test(t.text) && /новых: 1/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));

    const s = db.prepare('SELECT * FROM services WHERE id = ?').get(svcId);
    assert.deepEqual(
        { price: s.price, tax_rate: s.tax_rate, duration_minutes: s.duration_minutes, requires_doctor: s.requires_doctor,
          active: s.active, category_id: s.category_id, department_id: s.department_id, type: s.type },
        { price: 150000, tax_rate: 0, duration_minutes: 45, requires_doctor: 0,
          active: 0, category_id: cat, department_id: dep, type: 'imaging' });

    const fresh = db.prepare("SELECT * FROM services WHERE name = 'Новая процедура тест'").get();
    assert.deepEqual({ price: fresh.price, tax_rate: fresh.tax_rate, duration_minutes: fresh.duration_minutes, requires_doctor: fresh.requires_doctor, active: fresh.active },
        { price: 1000, tax_rate: 12, duration_minutes: 30, requires_doctor: 1, active: 1 }, 'новая услуга — со значениями по умолчанию');
});

test('-1 пациенты: пустая «active» не включает выключенную карточку', async () => {
    const pid = db.prepare("INSERT INTO patients (full_name, last_name, first_name, mrn, active, phone) VALUES ('Выключенов Тест', 'Выключенов', 'Тест', 'T-900001', 0, '+998900000301')").run().lastInsertRowid;
    const shown = await importSheet('patients', [
        ['last_name', 'first_name', 'mrn', 'phone', 'active'],
        ['Выключенов', 'Тест', 'T-900001', '+998900000302', ''],
    ]);
    assert.ok(shown.some((t) => /обновлено: 1/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));
    const p = db.prepare('SELECT phone, active FROM patients WHERE id = ?').get(pid);
    assert.deepEqual({ phone: p.phone, active: p.active }, { phone: '+998900000302', active: 0 });
});

// ---------------------------------------------------------------------------
const N = 20010;
const pad = (n, w) => String(n).padStart(w, '0');
test('-3 пациенты: сверка находит карточку и за двадцатитысячной — по MRN и по ПИНФЛ', async () => {
    const ins = db.prepare('INSERT INTO patients (full_name, mrn, national_id, active) VALUES (?, ?, ?, 1)');
    db.transaction(() => { for (let i = 1; i <= N; i++) ins.run('Пациент Тест ' + i, 'T-' + pad(i, 6), pad(i, 14)); })();
    const before = db.prepare('SELECT COUNT(*) n FROM patients').get().n;

    const shown = await importSheet('patients', [
        ['last_name', 'first_name', 'mrn', 'national_id', 'phone'],
        ['Далеков', 'Тест', 'T-020005', '', '+998900000501'],
        ['Пинфлов', 'Тест', '', pad(20007, 14), '+998900000502'],
        ['Новиков', 'Тест', '', '', '+998900000503'],
    ]);
    assert.ok(shown.some((t) => /обновлено: 2/.test(t.text) && /новых: 1/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));

    assert.equal(db.prepare("SELECT phone FROM patients WHERE mrn = 'T-020005'").get().phone, '+998900000501', 'найден по MRN');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE national_id = ?').get(pad(20007, 14)).n, 1, 'по ПИНФЛ — без второй карточки');
    assert.equal(db.prepare('SELECT phone FROM patients WHERE national_id = ?').get(pad(20007, 14)).phone, '+998900000502');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM patients WHERE phone = '+998900000503'").get().n, 1, 'новый пациент заведён');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients').get().n, before + 1);
});

test('-3 пациенты: сбой сверки с базой останавливает импорт — ничего не вставляется', async () => {
    // Строки, которые без сверки молча вставились бы: ПИНФЛ не уникален, а новый
    // пациент в той же пачке ни с чем не сталкивается.
    const pinfl = '99999999999901';
    db.prepare("INSERT INTO patients (full_name, national_id, active, phone) VALUES ('Сбоев Тест', ?, 1, '+998900000600')").run(pinfl);
    const before = db.prepare('SELECT COUNT(*) n FROM patients').get().n;
    failPatientLookup = true;
    let shown;
    try {
        shown = await importSheet('patients', [
            ['last_name', 'first_name', 'national_id', 'phone'],
            ['Сбоев', 'Тест', pinfl, '+998900000601'],
            ['Новый', 'Сбойный', '', '+998900000602'],
        ]);
    } finally { failPatientLookup = false; }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients').get().n, before, 'ни одной новой карточки');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE national_id = ?').get(pinfl).n, 1, 'второй карточки по ПИНФЛ нет');
    assert.equal(db.prepare('SELECT phone FROM patients WHERE national_id = ?').get(pinfl).phone, '+998900000600', 'старая карточка не тронута');
    const last = shown.at(-1) || {};
    assert.equal(last.kind, 'fail', 'тост ошибки: ' + JSON.stringify(shown));
    assert.match(last.text, /Не удалось сверить файл с базой/);
    assert.match(last.text, /database is locked/);
});
