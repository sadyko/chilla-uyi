// ADMISSION_FORMS_V1 — документ госпитализации в карточке койки.
//
// После поступления сестра заполняет бланк: на ребёнка — «Справка о состоянии
// ребёнка», на мать — «Чек-лист состояния после родов». В карточке койки под
// «Проживанием» стоит карточка документа: красная, пока он не заполнен, зелёная
// с номером и главными показателями — после. Кнопка открывает окно с полями в
// порядке бумажного бланка; готовый документ печатается в его же раскладке.
//
// Тест гоняет настоящую карточку в минимальном DOM против настоящего сервера на
// базе в памяти: права, проверку значений и выдачу номера делает сервер, и
// подделанный fetch этого не проверил бы.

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
    // value у поля: пока не трогали — берётся из атрибута, как в браузере.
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
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
// Окно печати: что в него записали, то и «напечатано».
const printed = [];
let popupsBlocked = false;
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'nurse' } } },
    dispatchEvent() {},
    open() {
        if (popupsBlocked) return null;
        const w = { closed: false, document: { open() {}, close() {}, write(html) { printed.push(String(html)); } } };
        return w;
    },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
let confirmAnswer = true;
globalThis.confirm = () => confirmAnswer;

// ---- настоящий сервер ----
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const dmy = (d) => pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
const TODAY = new Date();
const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 7);

const db = openDb(':memory:');
migrate(db);
const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
addUser.run('nurse', hashPassword('password1'), 'Каримова Нигора', 'nurse');
addUser.run('cashier', hashPassword('password1'), 'Кассир', 'cashier');
const MOM = 1, BABY = 2, BABY2 = 3;
const insP = db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth) VALUES (?,?,?,?,?)');
insP.run(MOM, 'P-MOM', 'Алиева Мадина Рустамовна', 'female', '1998-04-02');
insP.run(BABY, 'P-BABY', 'Алиев Малыш', 'male', ymd(weekAgo));
insP.run(BABY2, 'P-BABY2', 'Юсупова Малышка', 'female', ymd(weekAgo));
// Мать привязана к первому ребёнку (пара лежит меньшим id вперёд).
db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent')").run(MOM, BABY);
const WARD = db.prepare("INSERT INTO wards (name, price_per_day) VALUES ('201', 360000)").run().lastInsertRowid;
const bedOf = (code) => db.prepare('INSERT INTO beds (code, ward_id) VALUES (?, ?)').run(code, WARD).lastInsertRowid;
const BED1 = bedOf('1'), BED2 = bedOf('2'), BED3 = bedOf('3');
const admit = db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status, bed_id, ward_id) VALUES (?, ?, 'therapy', ?, 'active', ?, ?)");
const BABY_ADM = 1, MOM_ADM = 2, BABY2_ADM = 3;
const ADMITTED = new Date(Date.now() - 3600000).toISOString().slice(0, 19) + 'Z';
admit.run(BABY_ADM, BABY, ADMITTED, BED1, WARD);
admit.run(MOM_ADM, MOM, ADMITTED, BED2, WARD);
admit.run(BABY2_ADM, BABY2, ADMITTED, BED3, WARD);

const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let cookie = '';
async function loginAs(username) {
    const res = await realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
await loginAs('nurse');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const i18n = await import('../i18n.js');
i18n.setLang('ru');
const view = await import('../views/admission-forms.js');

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
const field = (root, key) => walk(root).find((e) => (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.dataset.field === key);
const pill = (root, key, value) => walk(root).find((e) => e.tagName === 'BUTTON' && e.dataset.field === key && e.dataset.value === value);
const isOn = (btn) => btn.dataset.on === '1';
const formWindow = () => document.body.children.filter((c) => c.className === 'modal').pop() || null;
const lastToast = () => { const t = document.body.children.filter((c) => c.className !== 'modal'); return t.length ? t[t.length - 1]._text : ''; };
const toneOf = (el) => { const s = String(el.children[0].style.background || ''); return s.includes('--ok-') ? 'green' : s.includes('--crit-') ? 'red' : s.includes('--warn-') ? 'amber' : 'other'; };
const rows = () => db.prepare('SELECT admission_id, kind, doc_no, doc_date, data FROM admission_forms ORDER BY id').all().map((r) => ({ ...r, data: JSON.parse(r.data) }));
const reset = () => {
    db.prepare('DELETE FROM admission_forms').run();
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'admission_forms'").run();
    for (const c of [...document.body.children]) document.body.removeChild(c);
    printed.length = 0; popupsBlocked = false; confirmAnswer = true;
};

// Открыть карточку и окно заполнения.
async function card(admissionId, expectText) {
    const el = view.admissionFormCard(admissionId);
    await until(() => textOf(el).includes(expectText), '«' + expectText + '» на карточке');
    return el;
}
async function openWindow(el, label = 'Заполнить') {
    findBtn(el, label).click();
    return until(() => formWindow(), 'окно документа');
}
async function save(win) {
    findBtn(win, 'Сохранить').click();
    await wait(150);
}

// ---------------------------------------------------------------------------
test('младенцу положена справка: карточка красная, пока документ не заполнен', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    assert.ok(textOf(el).includes('Справка о состоянии ребёнка'));
    assert.ok(findBtn(el, 'Заполнить'));
    assert.ok(!findBtn(el, 'Печать'), 'печатать пока нечего');
    assert.equal(toneOf(el), 'red');
});

test('взрослой пациентке положен чек-лист после родов', async () => {
    reset();
    const el = await card(MOM_ADM, 'Не заполнено');
    assert.ok(textOf(el).includes('Чек-лист состояния после родов'));
    assert.ok(!textOf(el).includes('Справка о состоянии ребёнка'));
    assert.equal(toneOf(el), 'red');
});

test('окно справки: то, что система знает сама, уже стоит на месте', async () => {
    reset();
    const win = await openWindow(await card(BABY_ADM, 'Не заполнено'));
    const t = textOf(win);
    assert.ok(t.includes('Справка о состоянии ребёнка'));
    assert.ok(t.includes('Алиев Малыш'), 'имя ребёнка — из карты');
    assert.ok(t.includes(dmy(weekAgo)), 'дата рождения — из карты');
    assert.ok(t.includes('Мальчик'), 'пол — из карты');
    assert.ok(t.includes('Алиева Мадина Рустамовна'), 'мать — из блока «Мать»');
    for (const s of ['Антропометрические показатели', 'Сведения о кормлении', 'Физиологическое состояние']) assert.ok(t.includes(s), s);
    assert.equal(field(win, 'doc_date').value, ymd(TODAY), 'дата документа — сегодня');
    // Набирать надо только показатели.
    for (const k of ['weight_g', 'length_cm', 'head_cm', 'chest_cm', 'temp_c', 'bilirubin', 'last_feed_time', 'last_urine_time', 'last_stool_time', 'discharge_at']) {
        assert.ok(field(win, k), 'нет поля ' + k);
    }
    for (const v of ['breast', 'formula', 'mixed']) assert.ok(pill(win, 'feed_type', v), 'нет варианта ' + v);
});

test('справку заполнили — она сохранена, карточка зелёная, с номером и показателями', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    const win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    field(win, 'length_cm').type('51');
    field(win, 'temp_c').type('36,6');          // запятую набирают так же часто, как точку
    field(win, 'bilirubin').type('120');
    field(win, 'last_feed_time').type('14:30');
    pill(win, 'feed_type', 'breast').click();
    field(win, 'last_stool_time').type('09:00');
    await save(win);

    assert.equal(formWindow(), null, 'после сохранения окно закрывается');
    assert.match(lastToast(), /Документ сохранён/);
    assert.deepEqual(rows(), [{ admission_id: BABY_ADM, kind: 'baby_status', doc_no: 1, doc_date: ymd(TODAY),
        data: { weight_g: 3250, length_cm: 51, temp_c: 36.6, bilirubin: 120, last_feed_time: '14:30', feed_type: 'breast', last_stool_time: '09:00' } }]);

    await until(() => findBtn(el, 'Изменить'), 'заполненную карточку');
    assert.equal(toneOf(el), 'green');
    const t = textOf(el);
    assert.ok(t.includes('№ 1'));
    assert.ok(t.includes(dmy(TODAY)));
    assert.ok(t.includes('3250') && t.includes('36.6') && t.includes('Грудное молоко'));
    assert.ok(!t.includes('Не заполнено'));
    assert.ok(findBtn(el, 'Печать'));
});

test('выбранный вариант можно снять повторным нажатием', async () => {
    reset();
    const win = await openWindow(await card(BABY_ADM, 'Не заполнено'));
    pill(win, 'feed_type', 'breast').click();
    assert.ok(isOn(pill(win, 'feed_type', 'breast')));
    pill(win, 'feed_type', 'mixed').click();          // другой вариант — прежний гаснет
    assert.ok(isOn(pill(win, 'feed_type', 'mixed')) && !isOn(pill(win, 'feed_type', 'breast')));
    pill(win, 'feed_type', 'mixed').click();          // повторное нажатие снимает выбор
    assert.ok(!isOn(pill(win, 'feed_type', 'mixed')));
    field(win, 'weight_g').type('3000');
    await save(win);
    assert.deepEqual(rows()[0].data, { weight_g: 3000 });
});

test('опечатка в показателе: документ не сохраняется, окно остаётся с набранным', async () => {
    reset();
    const win = await openWindow(await card(BABY_ADM, 'Не заполнено'));
    field(win, 'weight_g').type('32500');
    field(win, 'length_cm').type('51');
    await save(win);
    assert.match(lastToast(), /Масса тела.*300.*20000/);
    assert.deepEqual(rows(), []);
    assert.ok(formWindow(), 'окно не закрылось');
    assert.equal(field(formWindow(), 'length_cm').value, '51', 'набранное не пропало');
});

test('пустой документ не сохраняется', async () => {
    reset();
    const win = await openWindow(await card(BABY_ADM, 'Не заполнено'));
    await save(win);
    assert.match(lastToast(), /хотя бы одно поле/);
    assert.deepEqual(rows(), []);
    assert.ok(formWindow());
});

test('«Изменить» открывает документ с прежними значениями; номер при правке не меняется', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    let win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    pill(win, 'feed_type', 'formula').click();
    await save(win);
    await until(() => findBtn(el, 'Изменить'), 'заполненную карточку');

    win = await openWindow(el, 'Изменить');
    assert.equal(field(win, 'weight_g').value, '3250');
    assert.ok(isOn(pill(win, 'feed_type', 'formula')));
    assert.ok(textOf(win).includes('№ 1'));
    field(win, 'weight_g').type('3180');
    await save(win);
    assert.deepEqual(rows().map((r) => [r.doc_no, r.data]), [[1, { weight_g: 3180, feed_type: 'formula' }]]);
    await until(() => textOf(el).includes('3180'), 'новый вес на карточке');
});

test('номера справок идут подряд: второму ребёнку — № 2', async () => {
    reset();
    for (const adm of [BABY_ADM, BABY2_ADM]) {
        const win = await openWindow(await card(adm, 'Не заполнено'));
        field(win, 'weight_g').type('3000');
        await save(win);
    }
    assert.deepEqual(rows().map((r) => [r.admission_id, r.doc_no]), [[BABY_ADM, 1], [BABY2_ADM, 2]]);
});

test('чек-лист матери: «нет / есть» с пояснением, несколько галочек, давление парой', async () => {
    reset();
    const el = await card(MOM_ADM, 'Не заполнено');
    const win = await openWindow(el);
    const t = textOf(win);
    assert.ok(t.includes('Алиева Мадина Рустамовна'));
    assert.ok(t.includes('201 · 2'), 'палата и койка — из госпитализации');
    for (const s of ['Общее состояние', 'Лекарственные средства', 'Состояние матки', 'Лохии']) assert.ok(t.includes(s), s);

    field(win, 'bp_sys').type('120');
    field(win, 'bp_dia').type('80');
    field(win, 'pulse').type('76');
    pill(win, 'complaints', 'yes').click();
    field(win, 'complaints_note').type('головная боль');
    pill(win, 'delivery_type', 'cesarean').click();
    field(win, 'pregnancy_no').type('2');
    pill(win, 'allergy', 'no').click();
    pill(win, 'uterus', 'contracting').click();
    pill(win, 'uterus', 'painful').click();           // вторая галочка первую не снимает
    assert.ok(isOn(pill(win, 'uterus', 'contracting')) && isOn(pill(win, 'uterus', 'painful')));
    field(win, 'medications').type('Парацетамол 500 мг');
    await save(win);

    assert.deepEqual(rows(), [{ admission_id: MOM_ADM, kind: 'postpartum_check', doc_no: 1, doc_date: ymd(TODAY), data: {
        bp_sys: 120, bp_dia: 80, pulse: 76, complaints: 'yes', complaints_note: 'головная боль', delivery_type: 'cesarean',
        pregnancy_no: 2, medications: 'Парацетамол 500 мг', allergy: 'no', uterus: ['contracting', 'painful'] } }]);
    await until(() => findBtn(el, 'Изменить'), 'заполненную карточку');
    assert.equal(toneOf(el), 'green');
    assert.ok(textOf(el).includes('120/80') && textOf(el).includes('Кесарево сечение'));
});

test('пояснение к «есть» появляется только при «есть»', async () => {
    reset();
    const win = await openWindow(await card(MOM_ADM, 'Не заполнено'));
    assert.ok(!field(win, 'complaints_note'), 'пока ответа нет — пояснять нечего');
    pill(win, 'complaints', 'yes').click();
    assert.ok(field(win, 'complaints_note'));
    pill(win, 'complaints', 'no').click();
    assert.ok(!field(win, 'complaints_note'));
});

test('давление одним числом — отказ, документ не сохранён', async () => {
    reset();
    const win = await openWindow(await card(MOM_ADM, 'Не заполнено'));
    field(win, 'bp_sys').type('120');
    await save(win);
    assert.match(lastToast(), /АД.*оба числа/);
    assert.deepEqual(rows(), []);
});

test('закрыть окно с набранным — только с подтверждением', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    let win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    confirmAnswer = false;
    findBtn(win, 'Отмена').click();
    assert.ok(formWindow(), 'отказались закрывать — окно на месте');
    confirmAnswer = true;
    findBtn(win, 'Отмена').click();
    assert.equal(formWindow(), null);
    assert.deepEqual(rows(), []);
    // Ничего не набирали — закрывается без вопросов.
    win = await openWindow(el);
    confirmAnswer = false;
    findBtn(win, 'Отмена').click();
    assert.equal(formWindow(), null);
});

test('кому сервер запись не разрешает, тот видит отказ, а окно остаётся', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    const win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    await loginAs('cashier');
    try {
        await save(win);
        assert.match(lastToast(), /Не удалось сохранить/);
        assert.deepEqual(rows(), []);
        assert.ok(formWindow());
    } finally {
        await loginAs('nurse');
    }
});

test('печать: бланк по-узбекски, в раскладке бумажного, с данными документа', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    const win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    pill(win, 'feed_type', 'breast').click();
    field(win, 'discharge_at').type('2026-11-09T11:30');
    await save(win);
    (await until(() => findBtn(el, 'Печать'), 'кнопку «Печать»')).click();
    await until(() => printed.length, 'окно печати');
    const html = printed[0];
    assert.ok(html.includes('Chaqaloq holati toʻgʻrisida maʼlumotnoma'));
    assert.ok(html.includes('Алиев Малыш') && html.includes('Алиева Мадина Рустамовна'));
    assert.ok(html.includes('3250'));
    // PRINT_MODERN_V1 — клетка теперь нарисована (символ лежит внутри неё), поэтому
    // сверяем то, что читается на бланке, а не сырую разметку.
    const shown = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.ok(shown.includes('☑ Ona suti'));
    assert.ok(shown.includes('☑ Oʻgʻil'));
    assert.ok(html.includes('09.11.2026 11:30'));
    assert.ok(html.includes('window.print()'));
    assert.ok(!/Справка|Масса тела/.test(html), 'русских подписей в бланке быть не должно');
});

test('печать: браузер заблокировал окно — об этом сказано', async () => {
    reset();
    const el = await card(BABY_ADM, 'Не заполнено');
    const win = await openWindow(el);
    field(win, 'weight_g').type('3250');
    await save(win);
    popupsBlocked = true;
    (await until(() => findBtn(el, 'Печать'), 'кнопку «Печать»')).click();
    await wait(50);
    assert.match(lastToast(), /заблокировал окно печати/);
    assert.equal(printed.length, 0);
});

// «Не удалось прочитать» и «не заполнено» обязаны выглядеть по-разному: иначе
// при сбое сестра начнёт заполнять документ заново поверх существующего.
test('сбой чтения не выдаётся за «Не заполнено»', async () => {
    reset();
    const working = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => (String(url).includes('admission_forms')
        ? { ok: false, status: 500, json: async () => ({ error: { message: 'сервер недоступен' } }) }
        : working(url, opts));
    let el;
    try {
        el = view.admissionFormCard(BABY_ADM);
        await until(() => textOf(el).includes('Не удалось загрузить'), '«Не удалось загрузить»');
    } finally { globalThis.fetch = working; }
    assert.ok(!textOf(el).includes('Не заполнено'));
    assert.ok(!findBtn(el, 'Заполнить'));
    assert.equal(toneOf(el), 'amber');
    findBtn(el, 'Повторить').click();
    await until(() => findBtn(el, 'Заполнить'), 'карточку после повтора');
    assert.equal(toneOf(el), 'red');
});

test('в карточке койки документ стоит в левой колонке, под «Проживанием»', async () => {
    reset();
    const wb = await import('../views/ward-beds.js');
    const ward = db.prepare('SELECT * FROM wards WHERE id = ?').get(WARD);
    const bed = db.prepare('SELECT * FROM beds WHERE id = ?').get(BED1);
    const adm = { ...db.prepare('SELECT * FROM admissions WHERE id = ?').get(BABY_ADM), patients: { full_name: 'Алиев Малыш', mrn: 'P-BABY' } };
    wb.__test_bedDetailModal(bed, ward, adm, mkEl('div'));
    const overlay = document.body.children.find((c) => c.className === 'modal');
    await until(() => textOf(overlay).includes('Справка о состоянии ребёнка'), 'карточку документа в карточке койки');
    const all = walk(overlay);
    const posOf = (text) => all.findIndex((e) => e.nodeType === 3 && (e._text || '').includes(text));
    // ACCOMMODATION — заголовок карточки проживания; «Журнал движения пациента» —
    // последняя карточка правой колонки (она собирается после левой).
    const stay = posOf('ACCOMMODATION'), doc = posOf('Справка о состоянии ребёнка'), journal = posOf('Журнал движения пациента');
    assert.ok(stay > -1 && journal > -1, 'карточка койки собрана целиком');
    assert.ok(stay < doc, 'документ — ниже «Проживания»');
    assert.ok(doc < journal, 'и в левой колонке, а не среди услуг');
});
