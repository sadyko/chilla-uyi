// public/js/admin/__tests__/bed-bookings-live.test.mjs
// BED_BOOKING_V1 — бронь койки на табло стационара.
//
// Регистратор бронирует койку (или палату целиком) для пациентки на даты:
// кнопкой «Забронировать» на табло или с плитки койки. Бронь видна на плитке,
// в день заезда плитка свободной койки ведёт сразу в окно госпитализации с
// выбранным пациентом, и после госпитализации бронь закрывается. Вкладка
// «Бронь» — список ближайших броней с правкой и отменой.
//
// Настоящее табло в минимальном DOM против настоящего сервера на базе в памяти.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { todayYmd } from '../../../../public/js/shared/admission-forms.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.parentNode = null;
    }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    type(v) { this.value = v; this.fire('input'); this.fire('change'); }
    focus() {} blur() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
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
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { id: 1, role: 'registrar' } } },
    dispatchEvent() {}, addEventListener() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
let confirmAnswer = true;
let confirmCalls = 0;
globalThis.confirm = () => { confirmCalls++; return confirmAnswer; };

// ---- настоящий сервер ----
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = todayYmd();
const D = (n) => addDays(TODAY, n);
const dm = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7);

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)').run('reg', hashPassword('password1'), 'Регистратор', 'registrar');
db.prepare(`INSERT INTO patients (id, mrn, full_name, gender, phone) VALUES
    (1,'P-1','Алиева Мадина Рустамовна','female','+998 90 111 11 11'),
    (2,'P-2','Каримова Нигора','female','+998 90 222 22 22'),
    (3,'P-3','Юсупова Демия','female','')`).run();
db.prepare("INSERT INTO wards (id, name, price_per_day, price_whole_day) VALUES (10, '201', 360000, 900000), (11, '202', 300000, 0)").run();
db.prepare("INSERT INTO beds (id, code, ward_id) VALUES (1, '1', 10), (2, '2', 10), (3, '1', 11)").run();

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
const wb = await import('../views/ward-beds.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
    const t0 = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what); await wait(10); }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && (textOf(e).includes(label) || e.attrs.title === label));
const findBtns = (root, label) => walk(root).filter((e) => e.tagName === 'BUTTON' && (textOf(e).includes(label) || e.attrs.title === label));
const field = (root, key) => walk(root).find((e) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) && e.dataset.field === key);
const modals = () => document.body.children.filter((c) => c.className === 'modal');
const topModal = () => modals().pop() || null;
const lastToast = () => { const t = document.body.children.filter((c) => c.attrs.id === 'toast'); return t.length ? t[t.length - 1]._text : ''; };
// Тост появляется после ответа сервера, а строка в базе — раньше ответа: ждём тост.
// В поддельном DOM getElementById всегда пуст, и каждый тост — новый узел, который
// не снимается (класс hidden ничего не удаляет), так что пропустить его нельзя.
const waitToast = (re, what) => until(() => (re.test(lastToast()) ? lastToast() : null), 'тост: ' + what);
const rows = () => db.prepare('SELECT * FROM bed_bookings ORDER BY id').all();
// Плитка койки: элемент, чей текст начинается с кода койки и статуса.
const tiles = (root) => walk(root).filter((e) => e.dataset.bedId !== undefined);
const tileOf = (root, bedId) => tiles(root).find((e) => String(e.dataset.bedId) === String(bedId));
const reset = () => {
    db.prepare('DELETE FROM bed_bookings').run();
    db.prepare('DELETE FROM admission_transfers').run();
    db.prepare('DELETE FROM admissions').run();
    db.prepare("UPDATE beds SET status = 'free'").run();
    for (const c of [...document.body.children]) document.body.removeChild(c);
    confirmAnswer = true;
    confirmCalls = 0;
};
async function board() {
    const root = mkEl('div');
    await wb.renderWardBeds(root, { onNavigate() {} });
    await until(() => tiles(root).length === 3, 'плитки коек');
    return root;
}
// Выбрать пациента в окне: набрать и щёлкнуть по найденному.
async function pickPatient(win, q, name) {
    field(win, 'patient_q').type(q);
    const hit = await until(() => walk(win).find((e) => e.dataset.patientId !== undefined && textOf(e).includes(name)), 'пациент в выпадашке');
    hit.click();
}

// ---------------------------------------------------------------------------
test('кнопка «Забронировать» на табло открывает окно: палата → койка, даты, пациент', async () => {
    reset();
    const root = await board();
    findBtn(root, 'Забронировать').click();
    const win = await until(() => topModal(), 'окно брони');
    assert.ok(textOf(win).includes('Новая бронь'));
    assert.equal(field(win, 'check_in').value, TODAY, 'заезд — сегодня');
    assert.equal(field(win, 'check_out').value, D(7), 'выезд — через неделю');
    assert.ok(textOf(win).includes('7 ноч'), 'число ночей посчитано: ' + textOf(win));
    field(win, 'ward_id').type('10');
    field(win, 'bed_id').type('2');
    field(win, 'check_in').type(D(3));
    field(win, 'check_out').type(D(13));
    assert.ok(textOf(win).includes('10 ноч'), textOf(win));
    await pickPatient(win, 'Алиева', 'Алиева Мадина');
    field(win, 'note').type('ожидаемые роды');
    findBtn(win, 'Забронировать').click();
    await until(() => rows().length, 'бронь в базе');
    const b = rows()[0];
    assert.equal(b.patient_id, 1);
    assert.equal(b.bed_id, 2);
    assert.equal(b.ward_id, 10);
    assert.equal(b.check_in, D(3));
    assert.equal(b.check_out, D(13));
    assert.equal(b.note, 'ожидаемые роды');
    assert.equal(b.whole_ward, 0);
    await waitToast(/Бронь сохранена/, 'бронь сохранена');
    await until(() => !topModal(), 'окно закрылось');
    // Плитка койки 2 показывает бронь.
    const tile = await until(() => { const t = tileOf(root, 2); return t && textOf(t).includes('Бронь') ? t : null; }, 'бронь на плитке');
    const t = textOf(tile);
    assert.ok(t.includes(dm(D(3)) + '–' + dm(D(13))), t);
    assert.ok(t.includes('Алиева'), t);
    assert.ok(!textOf(tileOf(root, 1)).includes('Бронь'), 'соседняя койка без брони');
});

test('с плитки койки — окно уже с этой койкой; палата целиком; отказ сервера виден', async () => {
    reset();
    const root = await board();
    findBtn(tileOf(root, 3), 'Бронь').click();
    const win = await until(() => topModal(), 'окно брони');
    assert.equal(field(win, 'ward_id').value, '11');
    assert.equal(field(win, 'bed_id').value, '3');
    await pickPatient(win, 'Карим', 'Каримова Нигора');
    // У палаты 202 нет цены «за всю палату» — сервер откажет, и это видно.
    const whole = field(win, 'whole_ward');
    whole.checked = true; whole.fire('change');
    findBtn(win, 'Забронировать').click();
    await waitToast(/за всю палату/, 'отказ сервера про палату');
    assert.ok(topModal(), 'окно осталось');
    assert.deepEqual(rows(), []);
    whole.checked = false; whole.fire('change');
    findBtn(win, 'Забронировать').click();
    await until(() => rows().length, 'бронь в базе');
    assert.equal(rows()[0].bed_id, 3);
});

test('пересечение — отказ с именем, кто уже забронировал', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, 10, 1, ?, ?)").run(D(3), D(13));
    const root = await board();
    findBtn(tileOf(root, 1), 'Бронь').click();
    const win = await until(() => topModal(), 'окно брони');
    field(win, 'check_in').type(D(5));
    field(win, 'check_out').type(D(8));
    await pickPatient(win, 'Юсуп', 'Юсупова');
    findBtn(win, 'Забронировать').click();
    await waitToast(/уже забронирована.*Алиева/, 'отказ про пересечение');
    assert.equal(rows().length, 1);
});

test('в день заезда свободная койка ведёт в госпитализацию с этим пациентом; после неё бронь закрыта', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, 10, 1, ?, ?)").run(TODAY, D(5));
    const root = await board();
    const tile = await until(() => { const t = tileOf(root, 1); return t && textOf(t).includes('Ожидается сегодня') ? t : null; }, 'плитку с бронью на сегодня');
    tile.click();
    const win = await until(() => topModal(), 'окно госпитализации');
    assert.ok(textOf(win).includes('Госпитализировать'));
    assert.ok(textOf(win).includes('Выбран: Алиева Мадина Рустамовна'), 'пациент из брони: ' + textOf(win));
    assert.ok(textOf(win).includes('По брони'), textOf(win));
    findBtn(win, 'Госпитализировать').click();
    await until(() => db.prepare("SELECT 1 FROM admissions WHERE patient_id = 1 AND status = 'active'").get(), 'госпитализация');
    await until(() => rows()[0].status === 'arrived', 'бронь заселена');
    const adm = db.prepare("SELECT id FROM admissions WHERE patient_id = 1 AND status = 'active'").get();
    assert.equal(rows()[0].admission_id, adm.id);
    await until(() => textOf(tileOf(root, 1)).includes('Алиева'), 'койка занята');
    // Занятость и брони приходят разными запросами: на миг плитка может показать
    // пациента и ещё старую «Бронь». Ждём итог, а не промежуточную отрисовку.
    await until(() => !textOf(tileOf(root, 1)).includes('Бронь'), 'бронь с плитки ушла');
});

test('просроченная бронь так и подписана; будущая — «через N дн.»', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, 10, 1, ?, ?), (2, 10, 2, ?, ?)").run(D(-2), D(5), D(4), D(9));
    const root = await board();
    // Плитки рисуются раньше, чем приходят брони, — ждём подписи.
    await until(() => textOf(tileOf(root, 1)).includes('Ожидалась 2 дн. назад'), 'подпись просроченной брони');
    await until(() => textOf(tileOf(root, 2)).includes('через 4 дн.'), 'подпись будущей брони');
});

test('вкладка «Бронь»: список ближайших, правка дат, отмена с подтверждением', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out, note) VALUES (1, 10, 1, ?, ?, 'роды'), (2, 11, 3, ?, ?, '')").run(D(3), D(13), D(1), D(4));
    const root = await board();
    findBtn(root, 'Бронь').click();
    await until(() => findBtns(root, 'Изменить').length === 2, 'две строки списка броней');
    const t = textOf(root);
    assert.ok(t.indexOf('Каримова') < t.indexOf('Алиева'), 'ближайшая первой');
    assert.ok(t.includes('роды'));
    assert.ok(t.includes('201 / 1') && t.includes('202 / 1'));
    assert.ok(t.includes('10 ноч'));
    // Правка: выезд позже.
    findBtns(root, 'Изменить')[1].click();
    const win = await until(() => topModal(), 'окно правки');
    assert.ok(textOf(win).includes('Изменить бронь'));
    assert.equal(field(win, 'check_in').value, D(3));
    assert.ok(textOf(win).includes('Алиева Мадина'), 'пациент показан, поиска нет');
    assert.ok(!field(win, 'patient_q'));
    field(win, 'check_out').type(D(15));
    findBtn(win, 'Сохранить').click();
    await until(() => rows().find((r) => r.patient_id === 1).check_out === D(15), 'новая дата выезда');
    await until(() => !topModal(), 'окно закрылось');
    // Отмена — с подтверждением.
    confirmAnswer = false;
    (await until(() => findBtns(root, 'Отменить')[0], 'кнопку «Отменить»')).click();
    // confirm вызывается синхронно в обработчике: отказ сразу виден, ждать нечего.
    assert.equal(confirmCalls, 1, 'подтверждение запрошено');
    assert.ok(rows().every((r) => r.status === 'booked'));
    confirmAnswer = true;
    findBtns(root, 'Отменить')[0].click();
    await until(() => rows().find((r) => r.patient_id === 2).status === 'cancelled', 'отмена');
    await waitToast(/Бронь отменена/, 'бронь отменена');
    // После отмены табло перерисовывается целиком (пустой root — тоже «без
    // Каримовой»): ждём именно новый список, с переключателем и второй бронью.
    await until(() => findBtn(root, 'Показать прошлые') && textOf(root).includes('Алиева') && !textOf(root).includes('Каримова'), 'отменённая ушла из списка');
    // Прошлые и отменённые — по переключателю.
    findBtn(root, 'Показать прошлые').click();
    await until(() => textOf(root).includes('Каримова'), 'история');
    await until(() => textOf(root).includes('Отменена'), 'пометка «Отменена»');
    assert.equal(rows().find((r) => r.patient_id === 1).status, 'booked', 'отказ в подтверждении ничего не отменил');
});

test('вкладка «Бронь»: «Заселить» открывает госпитализацию; пациент уже в стационаре — отметить заселённым', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, 10, 1, ?, ?), (2, 10, 2, ?, ?)").run(TODAY, D(5), TODAY, D(5));
    // Каримову уже положили мимо брони.
    const { supabase } = await import('../../supabase.js');
    const admitted = await supabase.rpc('admit_patient', { patient_id: 2, bed_id: 3 });
    assert.equal(admitted.error, null);
    const root = await board();
    findBtn(root, 'Бронь').click();
    await until(() => textOf(root).includes('Алиева'), 'список');
    assert.ok(textOf(root).includes('Уже в стационаре'), textOf(root));
    findBtn(root, 'Отметить заселённой').click();
    await until(() => rows().find((r) => r.patient_id === 2).status === 'arrived', 'бронь Каримовой закрыта');
    assert.equal(rows().find((r) => r.patient_id === 2).admission_id, admitted.data.admission.id);
    (await until(() => findBtn(root, 'Заселить'), 'кнопку «Заселить»')).click();
    const win = await until(() => topModal(), 'окно госпитализации');
    assert.ok(textOf(win).includes('Выбран: Алиева Мадина Рустамовна'));
    assert.ok(textOf(win).includes('Койка 1'));
});

test('на вкладке есть счётчик броней на сегодня', async () => {
    reset();
    db.prepare("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out) VALUES (1, 10, 1, ?, ?), (2, 10, 2, ?, ?)").run(TODAY, D(5), D(4), D(9));
    const root = await board();
    // Счётчик считается по броням, которые приходят после плиток.
    await until(() => { const tab = findBtn(root, 'Бронь'); return tab && textOf(tab).includes('2'); }, 'счётчик действующих броней: ' + textOf(findBtn(root, 'Бронь') || {}));
});

// ---- строки ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
test('каждая русская строка окна и вкладки броней есть в словаре на трёх языках', async () => {
    const { STRINGS } = await import('../i18n-strings.js');
    const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'bed-bookings.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 20, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
    assert.doesNotMatch(src, /from '(\.\.\/)+server\//, 'экран импортирует серверный модуль');
});
