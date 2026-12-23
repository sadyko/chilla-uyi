// public/js/admin/__tests__/patient-contracts-tab.test.mjs
// PATIENT_CONTRACTS_V1 — вкладка «Договоры» карты пациента.
//
// Регистратор оформляет договор: дата — день подписания, срок, стоимость, а
// паспорт, ПИНФЛ, адрес и телефон подставляются из карты (и, если их там не
// было, уходят в карту). Договор сохраняется и печатается с той датой, с
// которой подписан — сколько бы раз его ни печатали потом.
//
// Настоящая вкладка в минимальном DOM против настоящего сервера на базе в
// памяти; окно печати подставное — что в него записали, то и «напечатано».

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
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
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    type(v) { this.value = v; this.fire('input'); this.fire('change'); }
    focus() {} blur() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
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
let popupsBlocked = false;
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 1, role: 'registrar' } } },
    dispatchEvent() {},
    open() { return popupsBlocked ? null : { closed: false, document: { open() {}, close() {}, write(html) { printed.push(String(html)); } } }; },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
let confirmAnswer = true;
globalThis.confirm = () => confirmAnswer;

// ---- настоящий сервер ----
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)').run('reg', hashPassword('password1'), 'Регистратор Малика', 'registrar');
const FULL = 1, BARE = 2;
db.prepare(`INSERT INTO patients (id, mrn, full_name, gender, date_of_birth, phone, address, national_id, passport_number, passport_issued_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(FULL, 'P-1', 'Алиева Мадина Рустамовна', 'female', '1998-04-02', '+998 90 000 00 11', 'г. Ташкент, ул. Навои, 5', '31234567890123', 'AB1234567', 'ИИБ Юнусабадского района, 12.03.2020');
db.prepare('INSERT INTO patients (id, mrn, full_name, gender) VALUES (?,?,?,?)').run(BARE, 'P-2', 'Каримова Нигора', 'female');
db.prepare("UPDATE doc_settings SET clinic_name = 'Chilla Uyi', logo_data_url = ? WHERE id = 1").run(LOGO);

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
const { supabase } = await import('../../supabase.js');
const { renderPatientContracts } = await import('../views/patient-contracts.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 3000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const findBtns = (root, label) => walk(root).filter((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const field = (root, key) => walk(root).find((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.dataset.field === key);
const lastToast = () => { const t = document.body.children.filter((c) => c.attrs.id === 'toast'); return t.length ? t[t.length - 1]._text : ''; };
const shown = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<\/?(?:span|b)(?=[\s>])[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rows = () => db.prepare('SELECT * FROM patient_contracts ORDER BY id').all();
const reset = () => { db.prepare('DELETE FROM patient_contracts').run(); for (const c of [...document.body.children]) document.body.removeChild(c); printed.length = 0; popupsBlocked = false; confirmAnswer = true; };
async function patientRow(id) {
    const { data, error } = await supabase.from('patients').select('*').eq('id', id).single();
    assert.equal(error, null);
    return data;
}
// Ждём не заголовок, а список: пока он грузится, на вкладке «Загрузка…».
async function tab(id, expect = 'Договоров ещё нет') {
    const changed = [];
    const el = renderPatientContracts({ patient: await patientRow(id), onPatientChanged: () => changed.push(1) });
    await until(() => textOf(el).includes(expect), '«' + expect + '» на вкладке');
    return { el, changed };
}
const pad = (n) => String(n).padStart(2, '0');
const TODAY = new Date();
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const words = (s) => `«${s.slice(8, 10)}» ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}г.`;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---------------------------------------------------------------------------
test('договоров нет — так и сказано, есть кнопка «Новый договор»', async () => {
    reset();
    const { el } = await tab(FULL);
    assert.ok(textOf(el).includes('Договоров ещё нет'), textOf(el));
    assert.ok(findBtn(el, 'Новый договор'));
    assert.ok(!field(el, 'signed_at'), 'форма закрыта');
});

test('форма: дата — сегодня, данные заказчика — из карты, имя не набирают', async () => {
    reset();
    const { el } = await tab(FULL);
    findBtn(el, 'Новый договор').click();
    assert.equal(field(el, 'signed_at').value, ymd(TODAY));
    assert.equal(field(el, 'passport_number').value, 'AB1234567');
    assert.equal(field(el, 'passport_issued_by').value, 'ИИБ Юнусабадского района, 12.03.2020');
    assert.equal(field(el, 'national_id').value, '31234567890123');
    assert.equal(field(el, 'address').value, 'г. Ташкент, ул. Навои, 5');
    assert.equal(field(el, 'phone').value, '+998 90 000 00 11');
    assert.ok(textOf(el).includes('Алиева Мадина Рустамовна'));
    assert.ok(!field(el, 'full_name'), 'ФИО — из карты, поля нет');
    for (const k of ['period_from', 'period_to', 'amount']) assert.ok(field(el, k), 'нет поля ' + k);
    assert.ok(findBtn(el, 'Сохранить и печатать') && findBtn(el, 'Сохранить') && findBtn(el, 'Отмена'));
    findBtn(el, 'Отмена').click();
    assert.ok(!field(el, 'signed_at'));
});

test('оформили — договор в списке с номером, датой, сроком и стоимостью; карта узнала паспорт', async () => {
    reset();
    const { el, changed } = await tab(BARE);
    findBtn(el, 'Новый договор').click();
    assert.ok(textOf(el).includes('В карте нет паспорта'), 'предупреждение о паспорте: ' + textOf(el));
    assert.equal(field(el, 'passport_number').value, '');
    const from = ymd(TODAY), to = addDays(from, 20);
    field(el, 'period_from').type(from);
    field(el, 'period_to').type(to);
    field(el, 'amount').type('1 500 000');
    field(el, 'passport_number').type('AC 7654321');
    field(el, 'passport_issued_by').type('ИИБ Чиланзарского района');
    field(el, 'national_id').type('41234567890123');
    field(el, 'address').type('г. Ташкент, Чиланзар');
    field(el, 'phone').type('+998 93 000 11 22');
    findBtn(el, 'Сохранить').click();
    await until(() => rows().length, 'договор в базе');
    await until(() => findBtn(el, 'Печать'), 'договор в списке');
    const r = rows()[0];
    assert.equal(r.contract_no, 1);
    assert.equal(r.signed_at, ymd(TODAY));
    assert.equal(r.period_from, from);
    assert.equal(r.period_to, to);
    assert.equal(r.amount, 1500000);
    assert.equal(r.full_name, 'Каримова Нигора');
    assert.equal(r.passport_number, 'AC 7654321');
    const t = textOf(el);
    assert.ok(t.includes('№ 1'), t);
    assert.ok(t.includes(dmy(ymd(TODAY))), t);
    assert.ok(t.includes(dmy(from) + ' — ' + dmy(to)), t);
    assert.ok(t.includes('1 500 000'), t);
    assert.ok(t.includes('Регистратор Малика'), 'кто оформил: ' + t);
    assert.ok(!field(el, 'signed_at'), 'форма закрылась');
    assert.match(lastToast(), /Договор № 1 оформлен/);
    // Паспорт ушёл в карту, и карточке сказано перечитать себя.
    const p = await patientRow(BARE);
    assert.equal(p.passport_number, 'AC 7654321');
    assert.equal(p.address, 'г. Ташкент, Чиланзар');
    assert.ok(changed.length >= 1);
});

test('галочка «обновить карту» снята — карта как была', async () => {
    reset();
    const before = await patientRow(FULL);
    const { el, changed } = await tab(FULL);
    findBtn(el, 'Новый договор').click();
    const box = walk(el).find((e) => e.tagName === 'INPUT' && e.dataset.field === 'update_patient');
    assert.ok(box && box.checked, 'по умолчанию карта обновляется');
    box.checked = false; box.fire('change');
    field(el, 'phone').type('+998 00 000 00 00');
    findBtn(el, 'Сохранить').click();
    await until(() => rows().length, 'договор в базе');
    assert.equal(rows()[0].phone, '+998 00 000 00 00', 'в договоре — набранный телефон');
    assert.equal((await patientRow(FULL)).phone, before.phone, 'в карте — прежний');
    assert.equal(changed.length, 0);
});

test('ошибки: срок задом наперёд и отрицательная стоимость — отказ, форма открыта', async () => {
    reset();
    const { el } = await tab(FULL);
    findBtn(el, 'Новый договор').click();
    field(el, 'period_from').type('2026-12-10');
    field(el, 'period_to').type('2026-12-05');
    findBtn(el, 'Сохранить').click();
    await wait(150);
    assert.match(lastToast(), /раньше начала/);
    assert.deepEqual(rows(), []);
    assert.ok(field(el, 'signed_at'));
    field(el, 'period_to').type('2026-12-20');
    field(el, 'amount').type('-5');
    findBtn(el, 'Сохранить').click();
    await wait(150);
    assert.match(lastToast(), /Стоимость/);
    assert.deepEqual(rows(), []);
});

test('печать: договор печатается с датой подписания, сроком, стоимостью и теми данными, с которыми подписан', async () => {
    reset();
    db.prepare(`INSERT INTO patient_contracts (patient_id, contract_no, signed_at, period_from, period_to, amount, full_name, passport_number, passport_issued_by, national_id, address, phone, created_by)
        VALUES (?, 7, '2026-11-16', '2026-11-16', '2026-12-05', 1500000, 'Алиева Мадина Рустамовна', 'AB1234567', 'ИИБ Юнусабадского района, 12.03.2020', '31234567890123', 'г. Ташкент, ул. Навои, 5', '+998 90 000 00 11', 1)`).run(FULL);
    const { el } = await tab(FULL, '№ 7');
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    const t = shown(printed[0]);
    assert.ok(t.includes('г. Ташкент «16» ноября 2026г.'), 'дата подписания, не сегодняшняя: ' + t.slice(0, 500));
    assert.ok(t.includes('срок оказания Услуг с «16» ноября 2026г. по «05» декабря 2026г.'));
    assert.ok(t.includes('в размере 1 500 000 (один миллион пятьсот тысяч) сум'));
    assert.ok(t.includes('Алиева Мадина Рустамовна (ФИО), серия и номер паспорта AB1234567'));
    assert.ok(printed[0].includes(`<img class="logo" src="${LOGO}"`), 'логотип клиники');
    // COMPANY_REQUISITES_V1 — реквизиты Исполнителя не введены — линии для руки.
    assert.ok(t.includes('заключен между , именуемым') && t.includes('ИНН: Р/с:'), 'реквизиты пустые');
    // Введены в «Настройки → Компания» (выдуманные) — печатаются.
    db.prepare("UPDATE doc_settings SET legal_name = 'ООО «ТЕСТ»', tax_id = '000 000 000', director_genitive = 'Тестовой Т.Т.' WHERE id = 1").run();
    printed.length = 0;
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    assert.ok(shown(printed[0]).includes('между ООО «ТЕСТ», именуемым в дальнейшем «Исполнитель», в лице директора Тестовой Т.Т., действующего'));
    assert.ok(shown(printed[0]).includes('ИНН: 000 000 000'));
    db.prepare("UPDATE doc_settings SET legal_name = '', tax_id = '', director_genitive = '' WHERE id = 1").run();
    // Карту потом поправили — напечатается то, что подписали.
    db.prepare("UPDATE patients SET passport_number = 'ZZ0000000' WHERE id = ?").run(FULL);
    printed.length = 0;
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    assert.ok(shown(printed[0]).includes('паспорта AB1234567'));
    db.prepare("UPDATE patients SET passport_number = 'AB1234567' WHERE id = ?").run(FULL);
});

test('«Сохранить и печатать» — оформляет и сразу открывает печать', async () => {
    reset();
    const { el } = await tab(FULL);
    findBtn(el, 'Новый договор').click();
    field(el, 'amount').type('250000');
    findBtn(el, 'Сохранить и печатать').click();
    await until(() => printed.length, 'окно печати');
    assert.equal(rows().length, 1);
    assert.ok(shown(printed[0]).includes('250 000 (двести пятьдесят тысяч) сум'));
    assert.ok(shown(printed[0]).includes(words(ymd(TODAY))));
});

test('браузер заблокировал окно печати — об этом сказано', async () => {
    reset();
    db.prepare("INSERT INTO patient_contracts (patient_id, contract_no, signed_at, full_name) VALUES (?, 1, '2026-11-16', 'Алиева')").run(FULL);
    const { el } = await tab(FULL, '№ 1');
    popupsBlocked = true;
    findBtn(el, 'Печать').click();
    await wait(50);
    assert.match(lastToast(), /заблокировал окно печати/);
});

test('удаление — с подтверждением', async () => {
    reset();
    db.prepare("INSERT INTO patient_contracts (patient_id, contract_no, signed_at, full_name) VALUES (?, 1, '2026-11-16', 'Алиева')").run(FULL);
    const { el } = await tab(FULL, '№ 1');
    confirmAnswer = false;
    findBtn(el, 'Удалить').click();
    await wait(50);
    assert.equal(rows().length, 1);
    confirmAnswer = true;
    findBtn(el, 'Удалить').click();
    await until(() => !rows().length, 'удаление');
    await until(() => textOf(el).includes('Договоров ещё нет'), 'пустой список');
});

// ---- проводка и строки ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('вкладка «Договоры» — последняя в строке вкладок карты', () => {
    const card = read('public', 'js', 'admin', 'views', 'patient-card.js');
    const tabs = card.slice(card.indexOf('const TABS = ['), card.indexOf('];', card.indexOf('const TABS = [')));
    const ids = [...tabs.matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1]);
    assert.deepEqual(ids, ['services', 'labs', 'docs', 'billing', 'visits', 'details', 'contracts']);
    assert.match(tabs, /id: 'contracts',\s*label: 'Договоры'/);
    assert.match(card, /import \{ renderPatientContracts \} from '\.\/patient-contracts\.js/);
    assert.match(card, /state\.tab === 'contracts'\)\s*bodyEl\.appendChild\(renderPatientContracts\(/);
    // Браузеру отдают только public/: импорт из server/ резолвится в Node и тестах,
    // но в браузере роняет загрузку вкладки целиком.
    const view = read('public', 'js', 'admin', 'views', 'patient-contracts.js');
    assert.doesNotMatch(view, /from '(\.\.\/)+server\//, 'вкладка импортирует серверный модуль');
});

test('каждая русская строка вкладки есть в словаре на трёх языках', async () => {
    const { STRINGS } = await import('../i18n-strings.js');
    const src = read('public', 'js', 'admin', 'views', 'patient-contracts.js');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 20, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
    assert.ok(STRINGS['Договоры'] && STRINGS['Договоры'].en && STRINGS['Договоры'].uz, 'подпись вкладки');
});
