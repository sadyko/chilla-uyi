// EASYMED_REVIEW settings-catalog-6, -8 — «Импорт из Excel» в прейскурант услуг.
//
// -6. Число из текстовой ячейки (или вставленное из CSV) чистилось от ВСЕХ запятых,
//     так что русская и узбекская десятичная запятая умножала значение: «250000,50»
//     вставлялся как 25 000 050 сум, НДС «12,5» — как 125 %. В предпросмотре цены и
//     НДС не видно, так что ошибку замечали только по счетам. Теперь одна запятая с
//     одной-двумя цифрами после неё — десятичная; иначе запятые — разделители тысяч.
// -8. Раздела «Лучевая диагностика» (services.type = 'radiology') не было в списке
//     импортёра, хотя редактор услуги его предлагает. Выгрузка писала сырое
//     «radiology», и загрузить этот же файл обратно было нельзя: каждая такая строка
//     отклонялась «group "radiology" — недопустимо». Набранное в шаблоне «Лучевая
//     диагностика» отклонялось так же.
//
// Настоящий импортёр в минимальном DOM против настоящего сервера на базе в памяти.
// Названия выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM (как в import-update-existing-live.test.mjs) ----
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
globalThis.fetch = async (url, opts = {}) => {
    inflight++;
    try {
        return await realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: 'emsid=sid-boss' } });
    } finally { inflight--; }
};
after(() => { server.close(); server.closeAllConnections(); db.close(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
const imx = await import('../views/section-import-export.js?v=fin2');
// Та же библиотека, но «скачивание» выгрузки перехватывается: книга остаётся в тесте.
let lastBook = null;
imx.__test_useXlsx({ ...XLSX, writeFile: (wb) => { lastBook = wb; } });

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
    const preview = flat(modal.textContent);
    const go = button(modal, 'Импортировать');
    assert.ok(go, 'кнопка «Импортировать»');
    toasts.length = 0;
    go.click();
    await settle();
    await wait(20);
    modal.remove();
    return { toasts: toasts.slice(), preview };
}

const svc = (name) => db.prepare('SELECT type, type_id, price, tax_rate FROM services WHERE name = ?').get(name);
const radiologyTypeId = db.prepare("SELECT id FROM service_types WHERE name = 'Лучевая диагностика'").get().id;

// ---------------------------------------------------------------------------
test('-6 десятичная запятая: «250000,50» — 250 000,5 сум, НДС «12,5» — 12,5 %', async () => {
    const { toasts: shown } = await importSheet('services', [
        ['name', 'group', 'price', 'tax_rate'],
        ['Копеечная тест', 'Процедуры', '250000,50', '12,5'],
        ['Пробельная тест', 'Процедуры', '1\u00a0200\u00a0000', '0'],
        ['Простопробельная тест', 'Процедуры', '1 200 000', '0'],
        ['Тысячная тест', 'Процедуры', '1,200,000', '12'],
        ['Узкопробельная тест', 'Процедуры', '1\u202f500,5', '15'],
        ['Числовая тест', 'Процедуры', 150000, 12],
    ]);
    assert.ok(shown.some((t) => /новых: 6/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));

    assert.deepEqual({ price: svc('Копеечная тест').price, tax_rate: svc('Копеечная тест').tax_rate },
        { price: 250000.5, tax_rate: 12.5 }, 'десятичная запятая — не разделитель тысяч');
    assert.deepEqual({ price: svc('Пробельная тест').price, tax_rate: svc('Пробельная тест').tax_rate },
        { price: 1200000, tax_rate: 0 }, 'неразрывные пробелы между тысячами');
    assert.equal(svc('Простопробельная тест').price, 1200000, 'обычные пробелы между тысячами');
    assert.deepEqual({ price: svc('Тысячная тест').price, tax_rate: svc('Тысячная тест').tax_rate },
        { price: 1200000, tax_rate: 12 }, 'запятые между тысячами, как раньше');
    assert.deepEqual({ price: svc('Узкопробельная тест').price, tax_rate: svc('Узкопробельная тест').tax_rate },
        { price: 1500.5, tax_rate: 15 }, 'узкий пробел между тысячами и десятичная запятая');
    assert.deepEqual({ price: svc('Числовая тест').price, tax_rate: svc('Числовая тест').tax_rate },
        { price: 150000, tax_rate: 12 }, 'числовая ячейка — как раньше');
});

test('-8 «Лучевая диагностика» из шаблона и «radiology» из прежней выгрузки принимаются', async () => {
    const { toasts: shown, preview } = await importSheet('services', [
        ['name', 'group', 'price'],
        ['МСКТ тестовая', 'Лучевая диагностика', 400000],
        ['Рентген старый тест', 'radiology', 90000],
    ]);
    assert.doesNotMatch(preview, /недопустимо/, 'предпросмотр не отклоняет раздел');
    assert.ok(shown.some((t) => /новых: 2/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));
    assert.deepEqual(svc('МСКТ тестовая'), { type: 'radiology', type_id: radiologyTypeId, price: 400000, tax_rate: 12 },
        'тип radiology и группа «Лучевая диагностика»');
    assert.deepEqual(svc('Рентген старый тест'), { type: 'radiology', type_id: radiologyTypeId, price: 90000, tax_rate: 12 });
});

test('-8 выгрузка → правка цены → загрузка обратно: услуга остаётся в «Лучевой диагностике»', async () => {
    const id = db.prepare("INSERT INTO services (name, type, type_id, price, tax_rate) VALUES ('КТ кругом тест', 'radiology', ?, 300000, 12)")
        .run(radiologyTypeId).lastInsertRowid;
    lastBook = null;
    await imx.exportSectionRows({ sectionKey: 'services', rows: [db.prepare('SELECT * FROM services WHERE id = ?').get(id)] });
    assert.ok(lastBook, 'выгрузка записала книгу');
    const aoa = XLSX.utils.sheet_to_json(lastBook.Sheets[lastBook.SheetNames[0]], { header: 1, defval: '' });
    const head = aoa[0];
    assert.equal(aoa[1][head.indexOf('group')], 'Лучевая диагностика', 'раздел выгружается названием из списка');

    aoa[1][head.indexOf('price')] = 350000;   // бухгалтер поправил цену в Excel
    const { toasts: shown } = await importSheet('services', aoa);
    assert.ok(shown.some((t) => /обновлено: 1/.test(t.text)), 'итог импорта: ' + JSON.stringify(shown));
    assert.deepEqual(db.prepare('SELECT type, type_id, price FROM services WHERE id = ?').get(id),
        { type: 'radiology', type_id: radiologyTypeId, price: 350000 });
});
