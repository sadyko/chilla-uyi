// public/js/admin/__tests__/baby-vitals-live.test.mjs
// BABY_VITALS_V1 — карточка «Витальные показатели» вживую.
// ADULT_VITALS_V1 (2026-11-18) — лист теперь ведут взрослым, у младенца его нет.
//
// Статические проверки (baby-vitals-view.test.mjs) не исполняют ни строчки
// карточки. Здесь она работает по-настоящему: блок «Здоровье пациента» рисуется
// в минимальном DOM и ходит в настоящий сервер на базе в памяти — у кого лист
// есть и у кого нет, запись клетки, исправление, удаление, листание недель.
// Так же устроен соседний mother-link.test.mjs.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { defaultCell, ymdLocal } from '../../shared/baby-sheet.js';

// ---- минимальный DOM, как в соседних тестах видов ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.value = '';
    }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type) { for (const fn of this._l[type] || []) fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {} remove() {}
    querySelector() { return null; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() { const s = this; return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} }; }
    get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', { set(v) { void v; el.content.firstChild = new FakeNode('svg'); }, get() { return ''; } });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'nurse' } } },
    dispatchEvent() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// ---- настоящий сервер на базе в памяти ----
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(12, 0, 0, 0); return d; };
const isoZ = (d) => d.toISOString().slice(0, 19) + 'Z';
const ADULT = 9, BABY = 10, TODDLER = 12;
const ADM_BABY = 1, ADM_ADULT = 2, ADM_TODDLER = 3;

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('nurse', hashPassword('password1'), 'Каримова Нигора', 'nurse');
const ins = db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth) VALUES (?,?,?,?,?)');
ins.run(ADULT, 'P-ADULT', 'Алиева Мадина Рустамовна', 'female', '1996-04-02');
ins.run(BABY, 'P-BABY', 'Алиев Малыш', 'male', ymdLocal(daysAgo(3)));
ins.run(TODDLER, 'P-TODDLER', 'Юсупов Старший', 'male', ymdLocal(daysAgo(400)));   // старше года
const admit = db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES (?,?,'therapy',?,'active')");
// Взрослая поступила три дня назад в полдень: сегодня — четвёртый день листа.
admit.run(ADM_BABY, BABY, isoZ(daysAgo(3)));
admit.run(ADM_ADULT, ADULT, isoZ(daysAgo(3)));
admit.run(ADM_TODDLER, TODDLER, isoZ(daysAgo(2)));
// У ребёнка старше года лист есть (граница — «младше года»).
db.prepare('INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (?, 118, ?, ?)')
    .run(TODDLER, ymdLocal(daysAgo(1)), 'day');

const server = await new Promise((resolve) => {
    const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = await realFetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'nurse', password: 'password1' }),
});
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
// Браузер ходит по относительным адресам и сам несёт куку сессии.
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const { setLang } = await import('../i18n.js');
setLang('ru');
const { renderAdmissionHealth } = await import('../views/admission-health.js');

// ---- помощники ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) assert.fail('не дождались: ' + what);
        await wait(10);
    }
}
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ');
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const byTitle = (root, title) => walk(root).find((e) => e.attrs && e.attrs.title === title);
const hasClass = (e, c) => String(e.className).split(/\s+/).includes(c);
const tdWith = (root, text) => walk(root).find((e) => e.tagName === 'TD' && textOf(e).trim() === text);
const numberInputs = (root) => walk(root).filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'number');
const lastToast = () => { const c = document.body.children; return c.length ? c[c.length - 1]._text : ''; };
const sheetRows = (patientId = ADULT) => db.prepare('SELECT * FROM patient_vitals WHERE patient_id = ? AND obs_date IS NOT NULL ORDER BY id').all(patientId);
// Поля формы идут в порядке: температура, АД сист., АД диаст., пульс, ЧДД, SpO₂, вес, боль.
const F = { temp: 0, sys: 1, dia: 2, pulse: 3, resp: 4, spo2: 5, weight: 6, pain: 7 };
const TITLE = 'Витальные показатели';

async function openBed(admissionId) {
    const box = mkEl('div');
    renderAdmissionHealth(box, admissionId);
    await until(() => textOf(box).includes('Анализы и исследования'), 'блок «Здоровье пациента»');
    return box;
}

// ADULT_VITALS_V1 — у младенца листа нет.
test('у младенца листа нет', async () => {
    const box = await openBed(ADM_BABY);
    const text = textOf(box);
    assert.ok(!text.includes(TITLE), 'лист не должен показываться младенцу');
    assert.ok(!text.includes('Что измеряем'));
    assert.ok(!findBtn(box, 'Записать показатели'));
});

// Койка открывается ВНУТРИ теста, а не между тестами. Ожидание на
// верхнем уровне файла между регистрациями тестов давало раннеру окно решить,
// что тесты кончились, и выполнить after(): сервер закрывался посреди файла, и
// всё, что шло дальше, падало — через раз, смотря кто успевал первым.
let box;

test('у взрослой лист виден сразу: строки бумажной формы, семь дней по две смены', async () => {
    box = await openBed(ADM_ADULT);
    const text = textOf(box);
    assert.ok(!text.includes('ребёнка'), 'в заголовке нет «ребёнка»');
    for (const s of [TITLE, 'дни 1–7', '1-й день', '7-й день', 'Днём', 'Ночью', 'Записать показатели']) {
        assert.ok(text.includes(s), 'нет в карточке: ' + s);
    }
    const table = walk(box).find((e) => e.tagName === 'TABLE' && hasClass(e, 'ahx__sheet'));
    const tbody = table.children.find((e) => e.tagName === 'TBODY');
    const labels = tbody.children.map((tr) => textOf(tr.children[0]).trim());
    assert.deepEqual(labels, ['Температура тела, °C', 'АД, мм рт.ст.', 'Пульс, уд/мин', 'ЧДД, /мин', 'SpO₂, %', 'Вес, кг', 'Боль 0–10', 'Медсестра']);
    for (const tr of tbody.children) assert.equal(tr.children.filter((c) => c.tagName === 'TD').length, 14);
    // Сегодня — четвёртый день: его столбец подсвечен.
    const today = walk(table).filter((e) => e.tagName === 'TH' && hasClass(e, 'is-today'));
    assert.equal(today.length, 1);
    assert.ok(textOf(today[0]).includes('4-й день'));
});

test('запись: форма открывается на текущую клетку и пишет в карту этого пациента', async () => {
    const cell = defaultCell(new Date());
    findBtn(box, 'Записать показатели').click();
    const inputs = numberInputs(box);
    assert.equal(inputs.length, 8);
    inputs[F.temp].value = '37.9';
    inputs[F.pulse].value = '75';
    inputs[F.resp].value = '44';
    inputs[F.weight].value = '72.5';
    inputs[F.pain].value = '0';
    findBtn(box, 'Сохранить').click();
    await until(() => sheetRows().length === 1, 'запись в базе');
    const row = sheetRows()[0];
    assert.equal(row.obs_date, cell.obs_date);
    assert.equal(row.shift, cell.shift);
    assert.equal(row.temp_c, 37.9);
    assert.equal(row.pulse_bpm, 75);
    assert.equal(row.weight_kg, 72.5, 'вес вводят в кг, на сервер уходит в граммах');
    assert.equal(row.pain_score, 0);
    assert.equal(row.bp_sys, null);
    // Лист перерисован; подсветка — по нормам взрослого: 37.9 и ЧДД 44 вне нормы, пульс 75 — норма.
    const tempCell = await until(() => tdWith(box, '37.9'), 'клетку 37.9');
    assert.ok(hasClass(tempCell, 'is-bad'));
    assert.ok(hasClass(tdWith(box, '44'), 'is-bad'), 'ЧДД 44 для взрослого — вне нормы');
    const pulseCell = tdWith(box, '75');
    assert.ok(pulseCell && !hasClass(pulseCell, 'is-bad'), 'пульс 75 для взрослого — норма');
    assert.ok(tdWith(box, '72.5'), 'вес показан в килограммах');
    assert.ok(walk(box).find((e) => e.tagName === 'TD' && hasClass(e, 'ahx__sheet-n') && textOf(e).trim() === 'К.Н.'), 'инициалы медсестры');
    assert.equal(lastToast(), 'Показатели записаны.');
});

test('клик по клетке открывает форму с записанным; правка заменяет клетку', async () => {
    tdWith(box, '37.9').click();
    const inputs = numberInputs(box);
    assert.equal(inputs[F.temp].value, '37.9');
    assert.equal(inputs[F.pulse].value, '75');
    assert.equal(inputs[F.weight].value, '72.5');
    inputs[F.temp].value = '36.6';
    inputs[F.pulse].value = '';
    findBtn(box, 'Сохранить').click();
    await until(() => sheetRows().length === 1 && sheetRows()[0].temp_c === 36.6, 'замену клетки');
    assert.equal(sheetRows()[0].pulse_bpm, null);
    const cell = await until(() => tdWith(box, '36.6'), 'клетку 36.6');
    assert.ok(!hasClass(cell, 'is-bad'));
});

test('опечатка не уходит на сервер', async () => {
    tdWith(box, '36.6').click();
    numberInputs(box)[F.temp].value = '366';
    findBtn(box, 'Сохранить').click();
    await wait(150);
    assert.ok(lastToast().startsWith('Проверьте значение: Температура тела, °C (30–43).'), lastToast());
    assert.equal(sheetRows()[0].temp_c, 36.6);
    findBtn(box, 'Отмена').click();
    assert.equal(numberInputs(box).length, 0, 'форма закрыта');
});

test('вес за пределами 0.3–300 кг не уходит на сервер', async () => {
    tdWith(box, '36.6').click();
    numberInputs(box)[F.weight].value = '350';
    findBtn(box, 'Сохранить').click();
    await wait(150);
    assert.ok(lastToast().startsWith('Проверьте значение: Вес, кг (0.3–300).'), lastToast());
    assert.equal(sheetRows()[0].weight_kg, 72.5);
    findBtn(box, 'Отмена').click();
});

test('отказ сервера виден человеку, форма остаётся открытой', async () => {
    // Дату поступления сдвинули вперёд уже после того, как карточку открыли:
    // браузер считает день допустимым, сервер — нет.
    const real = db.prepare('SELECT admitted_at a FROM admissions WHERE id = ?').get(ADM_ADULT).a;
    const future = new Date(); future.setDate(future.getDate() + 5);
    db.prepare('UPDATE admissions SET admitted_at = ? WHERE id = ?').run(isoZ(future), ADM_ADULT);
    try {
        tdWith(box, '36.6').click();
        numberInputs(box)[F.temp].value = '36.8';
        findBtn(box, 'Сохранить').click();
        await until(() => lastToast() === 'День наблюдения раньше поступления.', 'сообщение об отказе');
        assert.equal(sheetRows()[0].temp_c, 36.6);
        assert.equal(numberInputs(box).length, 8, 'форма не закрылась');
    } finally {
        db.prepare('UPDATE admissions SET admitted_at = ? WHERE id = ?').run(real, ADM_ADULT);
    }
    findBtn(box, 'Отмена').click();
});

test('пустая форма поверх клетки удаляет запись', async () => {
    tdWith(box, '36.6').click();
    for (const inp of numberInputs(box)) inp.value = '';
    findBtn(box, 'Сохранить').click();
    await until(() => sheetRows().length === 0, 'удаление клетки');
    await until(() => lastToast() === 'Запись удалена.', 'сообщение об удалении');
});

test('листание недель; будущие дни не открываются', async () => {
    assert.ok(byTitle(box, 'Предыдущая неделя').hasAttribute('disabled'), 'на первой неделе назад листать некуда');
    byTitle(box, 'Следующая неделя').click();
    assert.ok(textOf(box).includes('дни 8–14'));
    assert.ok(textOf(box).includes('8-й день'));
    walk(box).find((e) => e.tagName === 'TD' && hasClass(e, 'is-future')).click();
    assert.equal(numberInputs(box).length, 0);
    byTitle(box, 'Предыдущая неделя').click();
    assert.ok(textOf(box).includes('дни 1–7'));
});

test('у пациента старше года лист есть', async () => {
    const toddler = await openBed(ADM_TODDLER);
    const text = textOf(toddler);
    assert.ok(text.includes(TITLE));
    assert.ok(tdWith(toddler, '118'), 'ранее записанная клетка на месте');
    assert.ok(!text.includes('мес.'), 'возраст в месяцах больше не показывается');
});

// ---------------------------------------------------------------------------
// Место листа: наверху
// ---------------------------------------------------------------------------
const TOP_ORDER = ['Здоровье пациента', TITLE, 'Аллергии'];

test('без отведённого места лист — первая карточка блока, выше предупреждений', () => {
    const text = textOf(box);
    const at = TOP_ORDER.map((s) => text.indexOf(s));
    assert.ok(at.every((i) => i >= 0) && at[0] < at[1] && at[1] < at[2], 'порядок: ' + at.join(', '));
});

test('экран койки даёт листу место наверху: лист рисуется там, а не в блоке здоровья', async () => {
    const slot = mkEl('div');
    const health = mkEl('div');
    renderAdmissionHealth(health, ADM_ADULT, { babySheetEl: slot });
    assert.equal(slot.style.display, 'none', 'пока данные не пришли, место скрыто');
    await until(() => textOf(health).includes('Анализы и исследования'), 'блок «Здоровье пациента»');
    assert.ok(textOf(slot).includes(TITLE) && textOf(slot).includes('Что измеряем'), 'лист стоит в отведённом месте');
    assert.equal(slot.style.display, '');
    assert.ok(!textOf(health).includes(TITLE), 'в самом блоке здоровья листа нет — он не должен задвоиться');
    // Запись из листа наверху перерисовывает его там же.
    findBtn(slot, 'Записать показатели').click();
    numberInputs(slot)[F.spo2].value = '97';
    findBtn(slot, 'Сохранить').click();
    await until(() => tdWith(slot, '97'), 'клетку 97 в листе наверху');
    assert.ok(!textOf(health).includes(TITLE));
    db.prepare('DELETE FROM patient_vitals WHERE patient_id = ?').run(ADULT);
});

test('у младенца место наверху пустое и скрыто', async () => {
    const slot = mkEl('div');
    const health = mkEl('div');
    renderAdmissionHealth(health, ADM_BABY, { babySheetEl: slot });
    await until(() => textOf(health).includes('Анализы и исследования'), 'блок «Здоровье пациента»');
    assert.equal(slot.children.length, 0);
    assert.equal(slot.style.display, 'none');
});
