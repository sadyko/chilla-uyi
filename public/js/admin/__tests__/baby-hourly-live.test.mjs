// BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка в карточке его койки.
//
// Когда у ребёнка есть проблемы, сестра ведёт по нему лист «по часам»: столбцы —
// часы суток (8 … 24, 1 … 7), строки — вес, кормление грудью и смесью,
// температура, билирубин, моча, стул, купание, смена памперса, фотолампа.
// Карточка стоит под листом «Витальные показатели ребёнка»; пока лист не начат,
// она свёрнута в одну строку.
//
// Тест гоняет настоящую карточку в минимальном DOM против настоящего сервера на
// базе в памяти: права и проверку значений делает сервер, и подделанный fetch
// этого не проверил бы. Часы карточке подаются свои (opts.now) — иначе тест
// зависел бы от того, в котором часу его запустили.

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
    click() { if (this.hasAttribute('disabled') || this.disabled) return; this.fire('click'); }
    type(v) { this.value = v; this.fire('input'); }
    pick(v) { this.value = v; this.fire('change'); }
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
        return { closed: false, document: { open() {}, close() {}, write(html) { printed.push(String(html)); } } };
    },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- часы карточки ----
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const dmy = (d) => pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
const REAL = new Date();
// Момент «сегодня + dayOffset, hh:mm» по местному времени.
const at = (hh, mm = 0, dayOffset = 0) => new Date(REAL.getFullYear(), REAL.getMonth(), REAL.getDate() + dayOffset, hh, mm);
let NOW = at(14, 20);
const clock = { now: () => NOW };
const TODAY = ymd(at(12)), YESTERDAY = ymd(at(12, 0, -1)), TOMORROW = ymd(at(12, 0, 1)), ADMIT = ymd(at(12, 0, -3));

// ---- настоящий сервер ----
const db = openDb(':memory:');
migrate(db);
const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
addUser.run('nurse', hashPassword('password1'), 'Каримова Нигора', 'nurse');
addUser.run('cashier', hashPassword('password1'), 'Кассир', 'cashier');
const MOM = 1, BABY = 2, TODDLER = 3;
const insP = db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth) VALUES (?,?,?,?,?)');
insP.run(MOM, 'P-MOM', 'Алиева Мадина Рустамовна', 'female', '1998-04-02');
insP.run(BABY, 'P-BABY', 'Алиев Малыш', 'male', ymd(at(12, 0, -7)));
insP.run(TODDLER, 'P-TOD', 'Каримов Полуторагодовалый', 'male', ymd(at(12, 0, -550)));
db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'parent')").run(MOM, BABY);
const WARD = db.prepare("INSERT INTO wards (name, price_per_day) VALUES ('201', 360000)").run().lastInsertRowid;
const bedOf = (code) => db.prepare('INSERT INTO beds (code, ward_id) VALUES (?, ?)').run(code, WARD).lastInsertRowid;
const BED1 = bedOf('1'), BED2 = bedOf('2'), BED3 = bedOf('3');
const admit = db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status, bed_id, ward_id) VALUES (?, ?, 'therapy', ?, 'active', ?, ?)");
const BABY_ADM = 1, MOM_ADM = 2, TODDLER_ADM = 3;
const ADMITTED = at(10, 30, -3).toISOString().slice(0, 19) + 'Z';   // три дня назад, в 10:30
admit.run(BABY_ADM, BABY, ADMITTED, BED1, WARD);
admit.run(MOM_ADM, MOM, ADMITTED, BED2, WARD);
admit.run(TODDLER_ADM, TODDLER, ADMITTED, BED3, WARD);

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
const view = await import('../views/baby-hourly.js');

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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && (textOf(e).includes(label) || e.attrs.title === label));
const field = (root, key) => walk(root).find((e) => (e.tagName === 'INPUT' || e.tagName === 'SELECT') && e.dataset.field === key);
const pill = (root, key) => walk(root).find((e) => e.tagName === 'BUTTON' && e.dataset.field === key);
const isOn = (btn) => btn.dataset.on === '1';
const hidden = (el) => el.style.display === 'none';
const table = (el) => walk(el).find((e) => e.tagName === 'TABLE');
const formOpen = (el) => !!field(el, 'hour');
const COL = (hour) => (hour + 24 - 8) % 24;   // номер столбца для часа
// Строка таблицы по подписи: тексты её 24 клеток.
function rowCells(el, label) {
    const tr = walk(table(el)).find((e) => e.tagName === 'TR' && e.children[0] && textOf(e.children[0]) === label);
    assert.ok(tr, 'нет строки «' + label + '»');
    return tr.children.slice(1);
}
const rowTexts = (el, label) => rowCells(el, label).map(textOf);
const hourHeads = (el) => walk(table(el)).filter((e) => e.tagName === 'TH' && e.dataset.hour !== undefined).map(textOf);
const dayHeads = (el) => walk(table(el)).filter((e) => e.tagName === 'TH' && e.dataset.day !== undefined).map(textOf);
const lastToast = () => { const t = document.body.children; return t.length ? t[t.length - 1]._text : ''; };
const rows = () => db.prepare('SELECT admission_id, obs_date, hour, data FROM baby_hourly_obs ORDER BY obs_date, hour').all().map((r) => ({ ...r, data: JSON.parse(r.data) }));
const put = (obs_date, hour, data, admission = BABY_ADM, by = 1) =>
    db.prepare('INSERT INTO baby_hourly_obs (admission_id, obs_date, hour, data, recorded_by) VALUES (?, ?, ?, ?, ?)').run(admission, obs_date, hour, JSON.stringify(data), by);
const reset = () => {
    db.prepare('DELETE FROM baby_hourly_obs').run();
    for (const c of [...document.body.children]) document.body.removeChild(c);
    printed.length = 0; popupsBlocked = false; NOW = at(14, 20);
};

// Карточка, дождавшаяся ответа сервера.
async function card(admissionId, ready) {
    const el = view.babyHourlyCard(admissionId, clock);
    await until(() => ready(el), 'карточку почасового листа');
    return el;
}
const started = (el) => !!table(el);
const folded = (el) => !!findBtn(el, 'Начать почасовое наблюдение');
async function save(el) {
    findBtn(el, 'Сохранить').click();
    await wait(200);
}

// ---------------------------------------------------------------------------
test('у взрослого пациента карточки нет, и места она не занимает', async () => {
    reset();
    const el = view.babyHourlyCard(MOM_ADM, clock);
    assert.ok(hidden(el), 'пока идёт загрузка — скрыта');
    await wait(250);
    assert.ok(hidden(el));
    assert.equal(textOf(el), '');
});

test('у младенца лист свёрнут в одну строку, пока его не начали', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    assert.ok(!hidden(el));
    const t = textOf(el);
    assert.ok(t.includes('Почасовое наблюдение ребёнка'));
    assert.ok(t.includes('Ведётся, если у ребёнка есть проблемы.'));
    assert.equal(table(el), undefined, 'таблицы пока нет');
    assert.ok(!findBtn(el, 'Печать'));
});

test('«Начать» открывает лист на сегодня: часы как на бумаге, строки как на бумаге, форма на текущий час', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    assert.ok(started(el));
    assert.deepEqual(hourHeads(el), ['8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '1', '2', '3', '4', '5', '6', '7']);
    assert.deepEqual(dayHeads(el), [dmy(at(12)), dmy(at(12, 0, 1))], 'над часами — их календарные даты');
    for (const label of ['Вес ребёнка, г', 'Кормление грудью', 'Кормление смесью, мл', 'Температура, °C', 'Билирубин, мкмоль/л',
        'Моча', 'Стул', 'Купание', 'Смена памперса', 'Фотолампа', 'Медсестра']) {
        assert.equal(rowCells(el, label).length, 24, label);
    }
    assert.equal(field(el, 'sheet_day').value, TODAY);
    // Форма открыта сразу — на текущий час.
    assert.ok(formOpen(el));
    assert.equal(field(el, 'obs_date').value, TODAY);
    assert.equal(field(el, 'hour').value, '14');
    assert.deepEqual(rows(), [], 'пока ничего не записано');
});

test('записали час — он в базе и в своём столбце листа', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    field(el, 'weight_g').type('3250');
    field(el, 'formula_ml').type('30');
    field(el, 'temp_c').type('36,6');            // запятую набирают так же часто, как точку
    pill(el, 'breast').click();
    pill(el, 'urine').click();
    pill(el, 'diaper').click();
    pill(el, 'stool').click(); pill(el, 'stool').click();   // поставили и сняли
    assert.ok(isOn(pill(el, 'urine')) && !isOn(pill(el, 'stool')));
    await save(el);

    assert.match(lastToast(), /Запись сохранена/);
    assert.deepEqual(rows(), [{ admission_id: BABY_ADM, obs_date: TODAY, hour: 14,
        data: { weight_g: 3250, breast: true, formula_ml: 30, temp_c: 36.6, urine: true, diaper: true } }]);
    await until(() => rowTexts(el, 'Вес ребёнка, г')[COL(14)] === '3250', 'запись в листе');
    assert.ok(!formOpen(el), 'форма закрылась');
    assert.equal(rowTexts(el, 'Температура, °C')[COL(14)], '36.6');
    assert.equal(rowTexts(el, 'Кормление смесью, мл')[COL(14)], '30');
    for (const label of ['Кормление грудью', 'Моча', 'Смена памперса']) assert.equal(rowTexts(el, label)[COL(14)], '✓', label);
    for (const label of ['Стул', 'Купание', 'Фотолампа', 'Билирубин, мкмоль/л']) assert.equal(rowTexts(el, label)[COL(14)], '', label);
    assert.equal(rowTexts(el, 'Медсестра')[COL(14)], 'К.Н.');
    assert.equal(rowTexts(el, 'Вес ребёнка, г').filter(Boolean).length, 1, 'в остальных часах пусто');
    assert.ok(!folded(el) && !findBtn(el, 'Свернуть'), 'начатый лист не сворачивается');
});

test('начатый лист открывается сразу развёрнутым', async () => {
    reset();
    put(TODAY, 9, { temp_c: 37.9, photolamp: true });
    const el = await card(BABY_ADM, started);
    assert.ok(!folded(el));
    assert.ok(!formOpen(el), 'форма сама не открывается');
    assert.equal(rowTexts(el, 'Температура, °C')[COL(9)], '37.9');
    assert.equal(rowTexts(el, 'Фотолампа')[COL(9)], '✓');
    assert.ok(String(rowCells(el, 'Температура, °C')[COL(9)].className).includes('is-bad'), 'температура вне нормы подсвечена');
    assert.ok(!String(rowCells(el, 'Фотолампа')[COL(9)].className).includes('is-bad'));
});

test('щелчок по клетке открывает её час с прежними значениями; сохранение заменяет запись', async () => {
    reset();
    put(TODAY, 9, { temp_c: 37.9, urine: true, photolamp: true });
    const el = await card(BABY_ADM, started);
    rowCells(el, 'Моча')[COL(9)].click();
    assert.ok(formOpen(el));
    assert.equal(field(el, 'obs_date').value, TODAY);
    assert.equal(field(el, 'hour').value, '9');
    assert.equal(field(el, 'temp_c').value, '37.9');
    assert.equal(field(el, 'weight_g').value, '');
    assert.ok(isOn(pill(el, 'urine')) && isOn(pill(el, 'photolamp')) && !isOn(pill(el, 'stool')));

    field(el, 'temp_c').type('36.8');
    pill(el, 'urine').click();      // сняли
    pill(el, 'stool').click();      // поставили
    await save(el);
    assert.deepEqual(rows(), [{ admission_id: BABY_ADM, obs_date: TODAY, hour: 9, data: { temp_c: 36.8, stool: true, photolamp: true } }]);
    await until(() => rowTexts(el, 'Температура, °C')[COL(9)] === '36.8', 'исправленную запись');
    assert.equal(rowTexts(el, 'Моча')[COL(9)], '');
    assert.equal(rowTexts(el, 'Стул')[COL(9)], '✓');
});

test('очистили всё и сохранили — запись часа удалена', async () => {
    reset();
    put(TODAY, 9, { temp_c: 37.9, urine: true });
    put(TODAY, 10, { stool: true });
    const el = await card(BABY_ADM, started);
    rowCells(el, 'Температура, °C')[COL(9)].click();
    field(el, 'temp_c').type('');
    pill(el, 'urine').click();
    await save(el);
    assert.match(lastToast(), /Запись удалена/);
    assert.deepEqual(rows().map((r) => r.hour), [10]);
    await until(() => rowTexts(el, 'Температура, °C')[COL(9)] === '', 'пустую клетку');
    assert.ok(started(el), 'лист с другими записями остаётся развёрнутым');
});

test('пустую запись в пустой час не сохранить', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    await save(el);
    assert.match(lastToast(), /Заполните хотя бы одно поле/);
    assert.deepEqual(rows(), []);
    assert.ok(formOpen(el));
});

test('опечатка не уходит на сервер: отказ называет строку, набранное остаётся', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    field(el, 'temp_c').type('366');
    pill(el, 'urine').click();
    await save(el);
    assert.match(lastToast(), /Температура, °C/);
    assert.match(lastToast(), /30–43/);
    assert.deepEqual(rows(), []);
    assert.ok(formOpen(el));
    assert.equal(field(el, 'temp_c').value, '366');
    assert.ok(isOn(pill(el, 'urine')));
    field(el, 'weight_g').type('3250,5');
    field(el, 'temp_c').type('36.6');
    await save(el);
    assert.match(lastToast(), /Вес ребёнка, г: нужно целое число/);
    assert.deepEqual(rows(), []);
});

test('будущие часы закрыты: клетка не открывается, форма такой час не принимает', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const el = await card(BABY_ADM, started);
    const future = rowCells(el, 'Моча')[COL(15)];
    assert.ok(String(future.className).includes('is-future'));
    future.click();
    assert.ok(!formOpen(el), 'час ещё не наступил');
    const current = rowCells(el, 'Моча')[COL(14)];
    assert.ok(!String(current.className).includes('is-future'), 'текущий час открыт');
    current.click();
    assert.ok(formOpen(el));
    field(el, 'hour').pick('16');
    pill(el, 'urine').click();
    await save(el);
    assert.match(lastToast(), /Этот час ещё не наступил/);
    assert.deepEqual(rows().map((r) => r.hour), [9]);
});

// Карточка койки может простоять открытой через границу часа.
test('час наступил, пока карточка была открыта, — его клетка открывается без перерисовки', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const el = await card(BABY_ADM, started);
    const next = rowCells(el, 'Моча')[COL(15)];
    next.click();
    assert.ok(!formOpen(el), '15:00 ещё не наступило');
    NOW = at(15, 5);
    next.click();                           // та же, давно нарисованная клетка
    assert.ok(formOpen(el));
    assert.equal(field(el, 'hour').value, '15');
});

test('стёртая в форме дата — отказ, а не запись в прежний час', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    pill(el, 'urine').click();
    field(el, 'obs_date').pick('');
    await save(el);
    assert.match(lastToast(), /Проверьте дату и час/);
    assert.deepEqual(rows(), []);
    assert.ok(formOpen(el));
});

test('ночью запись ложится на вчерашний лист, в свой ночной столбец', async () => {
    reset();
    NOW = at(3, 10);                       // 03:10 — ещё лист вчерашнего дня
    put(YESTERDAY, 22, { breast: true });
    const el = await card(BABY_ADM, started);
    assert.equal(field(el, 'sheet_day').value, YESTERDAY, 'лист открыт на вчерашние сутки');
    assert.deepEqual(dayHeads(el), [dmy(at(12, 0, -1)), dmy(at(12))]);
    findBtn(el, 'Записать за час').click();
    // В форме — настоящие дата и час на часах.
    assert.equal(field(el, 'obs_date').value, TODAY);
    assert.equal(field(el, 'hour').value, '3');
    pill(el, 'diaper').click();
    field(el, 'temp_c').type('37');
    await save(el);
    assert.deepEqual(rows(), [
        { admission_id: BABY_ADM, obs_date: YESTERDAY, hour: 22, data: { breast: true } },
        { admission_id: BABY_ADM, obs_date: TODAY, hour: 3, data: { temp_c: 37, diaper: true } },
    ]);
    await until(() => rowTexts(el, 'Смена памперса')[COL(3)] === '✓', 'ночную запись');
    assert.equal(field(el, 'sheet_day').value, YESTERDAY);
    assert.equal(rowTexts(el, 'Температура, °C')[COL(3)], '37.0');
    assert.equal(rowTexts(el, 'Кормление грудью')[COL(22)], '✓');
    assert.ok(String(rowCells(el, 'Моча')[COL(4)].className).includes('is-future'), '04:00 ещё не наступило');
});

test('листание по дням: у каждого дня свои записи, раньше поступления и позже сегодня не уйти', async () => {
    reset();
    put(ADMIT, 12, { weight_g: 3100 });
    put(YESTERDAY, 9, { formula_ml: 40 });
    put(TODAY, 2, { stool: true });         // ночь — это ещё вчерашний лист
    put(TODAY, 9, { formula_ml: 45 });
    const el = await card(BABY_ADM, started);
    assert.equal(field(el, 'sheet_day').value, TODAY);
    assert.deepEqual(rowTexts(el, 'Кормление смесью, мл').filter(Boolean), ['45']);
    assert.equal(rowTexts(el, 'Стул')[COL(2)], '', 'ночная запись сегодняшнего числа — на вчерашнем листе');
    assert.ok(findBtn(el, 'Следующий день').hasAttribute('disabled'), 'дальше сегодняшнего листа нет');

    findBtn(el, 'Предыдущий день').click();
    assert.equal(field(el, 'sheet_day').value, YESTERDAY);
    assert.deepEqual(rowTexts(el, 'Кормление смесью, мл').filter(Boolean), ['40']);
    assert.equal(rowTexts(el, 'Стул')[COL(2)], '✓');
    assert.ok(!String(rowCells(el, 'Моча')[COL(23)].className).includes('is-future'), 'на прошедшем листе все часы открыты');

    // Прямой выбор даты — день поступления.
    field(el, 'sheet_day').pick(ADMIT);
    assert.deepEqual(rowTexts(el, 'Вес ребёнка, г').filter(Boolean), ['3100']);
    assert.ok(findBtn(el, 'Предыдущий день').hasAttribute('disabled'), 'раньше поступления листа нет');
    // Дата вне госпитализации не принимается.
    field(el, 'sheet_day').pick(TOMORROW);
    assert.equal(field(el, 'sheet_day').value, TODAY, 'будущая дата — это сегодняшний лист');
    field(el, 'sheet_day').pick(ymd(at(12, 0, -30)));
    assert.equal(field(el, 'sheet_day').value, ADMIT, 'дата до поступления — это первый лист');

    findBtn(el, 'Следующий день').click();
    assert.equal(field(el, 'sheet_day').value, ymd(at(12, 0, -2)));
    assert.deepEqual(rowTexts(el, 'Вес ребёнка, г').filter(Boolean), []);
});

test('сменили час в форме: занятый час показывает свою запись, в пустой набранное переносится', async () => {
    reset();
    put(TODAY, 9, { temp_c: 37.9, urine: true });
    const el = await card(BABY_ADM, started);
    findBtn(el, 'Записать за час').click();
    field(el, 'weight_g').type('3300');
    pill(el, 'bath').click();
    field(el, 'hour').pick('11');           // пустой час — набранное остаётся
    assert.equal(field(el, 'hour').value, '11');
    assert.equal(field(el, 'weight_g').value, '3300');
    assert.ok(isOn(pill(el, 'bath')));
    field(el, 'hour').pick('9');            // занятый — показываем его запись, а не затираем
    assert.equal(field(el, 'temp_c').value, '37.9');
    assert.equal(field(el, 'weight_g').value, '');
    assert.ok(isOn(pill(el, 'urine')) && !isOn(pill(el, 'bath')));
    // Вчерашняя дата в форме переводит и лист.
    field(el, 'obs_date').pick(YESTERDAY);
    assert.equal(field(el, 'sheet_day').value, YESTERDAY);
    assert.equal(field(el, 'temp_c').value, '', 'вчера в 9 записи нет');
});

test('«Отмена» закрывает форму, ничего не записав', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const el = await card(BABY_ADM, started);
    findBtn(el, 'Записать за час').click();
    field(el, 'weight_g').type('3300');
    findBtn(el, 'Отмена').click();
    assert.ok(!formOpen(el));
    assert.equal(rows().length, 1);
});

test('нечаянно начатый пустой лист можно свернуть обратно', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    assert.ok(started(el));
    findBtn(el, 'Свернуть').click();
    assert.ok(folded(el) && !started(el));
});

test('кому сервер запись не разрешает, тот видит отказ, а форма остаётся', async () => {
    reset();
    const el = await card(BABY_ADM, folded);
    findBtn(el, 'Начать почасовое наблюдение').click();
    pill(el, 'urine').click();
    await loginAs('cashier');
    try {
        await save(el);
        assert.match(lastToast(), /Не удалось сохранить/);
        assert.deepEqual(rows(), []);
        assert.ok(formOpen(el) && isOn(pill(el, 'urine')));
    } finally {
        await loginAs('nurse');
    }
});

test('печать: выбранные сутки листа, с ребёнком, матерью и палатой', async () => {
    reset();
    put(YESTERDAY, 9, { formula_ml: 40, temp_c: 36.6 });
    put(TODAY, 2, { stool: true });
    put(TODAY, 9, { formula_ml: 45 });
    const el = await card(BABY_ADM, started);
    findBtn(el, 'Предыдущий день').click();
    findBtn(el, 'Печать').click();
    await until(() => printed.length, 'окно печати');
    const html = printed[0];
    assert.ok(html.includes('Почасовое наблюдение ребёнка'));
    assert.ok(html.includes('Алиев Малыш') && html.includes('Алиева Мадина Рустамовна'));
    assert.ok(html.includes('201 · 1'));
    assert.ok(html.includes(dmy(at(12, 0, -1)) + ' — ' + dmy(at(12))));
    assert.match(html, /<tr data-row="formula_ml">[\s\S]*?<td>40<\/td>/);
    assert.ok(!/<td>45<\/td>/.test(html), 'сегодняшняя запись на вчерашний лист не попадает');
    assert.match(html, /<tr data-row="stool">[\s\S]*?<td>✓<\/td>/);
    assert.match(html, /A4 landscape/);
    assert.ok(html.includes('window.print()'));
});

test('печать: браузер заблокировал окно — об этом сказано', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const el = await card(BABY_ADM, started);
    popupsBlocked = true;
    findBtn(el, 'Печать').click();
    await wait(50);
    assert.match(lastToast(), /заблокировал окно печати/);
    assert.equal(printed.length, 0);
});

// «Не удалось прочитать» и «лист не начат» обязаны выглядеть по-разному: иначе
// при сбое сестра решит, что по ребёнку ничего не записано.
test('сбой чтения не выдаётся за неначатый лист', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const working = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => (String(url).includes('baby_hourly')
        ? { ok: false, status: 500, json: async () => ({ error: { message: 'сервер недоступен' } }) }
        : working(url, opts));
    let el;
    try {
        el = view.babyHourlyCard(BABY_ADM, clock);
        await until(() => textOf(el).includes('Не удалось загрузить'), '«Не удалось загрузить»');
    } finally { globalThis.fetch = working; }
    assert.ok(!hidden(el));
    assert.ok(textOf(el).includes('Почасовое наблюдение ребёнка'));
    assert.ok(!folded(el) && !started(el));
    findBtn(el, 'Повторить').click();
    await until(() => started(el), 'лист после повтора');
    assert.equal(rowTexts(el, 'Моча')[COL(9)], '✓');
});

test('начатый лист не прячется, когда ребёнку исполнился год', async () => {
    reset();
    const none = view.babyHourlyCard(TODDLER_ADM, clock);
    await wait(250);
    assert.ok(hidden(none), 'старше года и без записей — карточки нет');
    put(TODAY, 9, { urine: true }, TODDLER_ADM);
    const el = await card(TODDLER_ADM, started);
    assert.ok(!hidden(el));
});

// ADULT_VITALS_V1 — листа «Витальные показатели» у младенца больше нет: почасовой
// лист — единственный лист ребёнка, и он стоит выше услуг.
test('в карточке койки почасовой лист стоит выше услуг, листа показателей у младенца нет', async () => {
    reset();
    put(TODAY, 9, { urine: true });
    const wb = await import('../views/ward-beds.js');
    const ward = db.prepare('SELECT * FROM wards WHERE id = ?').get(WARD);
    const bed = db.prepare('SELECT * FROM beds WHERE id = ?').get(BED1);
    const adm = { ...db.prepare('SELECT * FROM admissions WHERE id = ?').get(BABY_ADM), patients: { full_name: 'Алиев Малыш', mrn: 'P-BABY' } };
    wb.__test_bedDetailModal(bed, ward, adm, mkEl('div'));
    const overlay = document.body.children.find((c) => c.className === 'modal');
    await until(() => textOf(overlay).includes('Почасовое наблюдение ребёнка') && textOf(overlay).includes('Анализы и исследования'),
        'почасовой лист и блок здоровья в карточке койки');
    const all = walk(overlay);
    const posOf = (text) => all.findIndex((e) => e.nodeType === 3 && (e._text || '').includes(text));
    const hourly = posOf('Почасовое наблюдение ребёнка'), services = posOf('Услуги (services performed)');
    assert.ok(services > -1, 'карточка койки собрана целиком');
    assert.equal(posOf('Витальные показатели'), -1, 'листа показателей у младенца нет');
    assert.ok(hourly < services, 'почасовой лист выше услуг');
});
