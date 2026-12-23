// public/js/admin/__tests__/admission-health-trim.test.mjs
// HEALTH_TRIM_V1 — из блока «Здоровье пациента» в карточке койки убран ряд из
// четырёх карточек: «Пациент», «Госпитализация», «Витальные показатели» и
// «Назначения и препараты».
//
// Решение клиники (2026-11-06): на карточке койки они не нужны. Тест держит
// именно это — карточки не должны вернуться незаметно, причём проверяется на
// пациентке, у которой ВСЁ для них есть (телефон, жалоба, диагноз, показатели,
// назначение): на пустых данных карточка и так почти ничего не показывала.
//
// Остаются: предупреждения (аллергии, хронические болезни, группа крови),
// анализы, история обращений и лист наблюдения ребёнка.
//
// Блок рисуется в минимальном DOM и ходит в настоящий сервер на базе в памяти —
// так же, как соседний baby-vitals-live.test.mjs.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';
import { ymdLocal } from '../../shared/baby-sheet.js';

// ---- минимальный DOM ----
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
const ADULT = 9, BABY = 10;
const ADM_ADULT = 1, ADM_BABY = 2;
// Всё, что показывали убранные карточки, — приметными значениями, чтобы
// появление любого из них в блоке было видно.
const PHONE = '+998 90 000 00 21';
const ADDRESS = 'ул. Навои, 5';
const COMPLAINT = 'Головная боль третий день';
const DIAGNOSIS = 'Гипертонический криз';
const DRUG = 'Парацетамол';
const GIVEN = 'Но-шпа';

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('nurse', hashPassword('password1'), 'Каримова Нигора', 'nurse');
db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth, phone, address, allergies) VALUES (?,?,?,?,?,?,?,?)')
    .run(ADULT, 'P-ADULT', 'Алиева Мадина Рустамовна', 'female', '1996-04-02', PHONE, ADDRESS, 'пенициллин');
db.prepare('INSERT INTO patients (id, mrn, full_name, gender, date_of_birth, phone) VALUES (?,?,?,?,?,?)')
    .run(BABY, 'P-BABY', 'Алиев Малыш', 'male', ymdLocal(daysAgo(3)), PHONE);
db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status, chief_complaint, admission_diagnosis) VALUES (?,?,'therapy',?,'active',?,?)")
    .run(ADM_ADULT, ADULT, isoZ(daysAgo(3)), COMPLAINT, DIAGNOSIS);
db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES (?,?,'therapy',?,'active')")
    .run(ADM_BABY, BABY, isoZ(daysAgo(3)));
db.prepare('INSERT INTO patient_vitals (patient_id, bp_sys, bp_dia, pulse_bpm, temp_c) VALUES (?, 187, 113, 131, 38.4)').run(ADULT);
db.prepare('INSERT INTO admission_prescriptions (admission_id, patient_id, name, dose, active) VALUES (?,?,?,?,1)')
    .run(ADM_ADULT, ADULT, DRUG, '500 мг');
db.prepare('INSERT INTO med_administrations (admission_id, patient_id, med_name, dose) VALUES (?,?,?,?)')
    .run(ADM_ADULT, ADULT, GIVEN, '2 мл');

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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
const hasClass = (e, c) => String(e.className).split(/\s+/).includes(c);
const buttons = (root, label) => walk(root).filter((e) => e.tagName === 'BUTTON' && textOf(e) === label);
// Заголовки карточек блока — по порядку, как они стоят на экране.
const headings = (root) => walk(root).filter((e) => hasClass(e, 'ahx__h')).map(textOf);

async function openBed(admissionId, opts) {
    const box = mkEl('div');
    renderAdmissionHealth(box, admissionId, opts);
    await until(() => textOf(box).includes('Анализы и исследования'), 'блок «Здоровье пациента»');
    return box;
}

// ADULT_VITALS_V1 — у взрослого сверху лист «Витальные показатели».
test('в блоке остались лист показателей, анализы и история обращений', async () => {
    const box = await openBed(ADM_ADULT);
    assert.deepEqual(headings(box), ['Витальные показатели', 'Анализы и исследования', 'История обращений']);
});

test('карточки «Пациент» нет: ни телефона, ни адреса, ни возраста', async () => {
    const text = textOf(await openBed(ADM_ADULT));
    for (const gone of [PHONE, ADDRESS, 'Возраст', 'Телефон', '02.04.1996']) {
        assert.ok(!text.includes(gone), 'осталось от карточки «Пациент»: ' + gone);
    }
});

test('карточки «Госпитализация» нет: ни жалобы, ни диагноза, ни профиля', async () => {
    const text = textOf(await openBed(ADM_ADULT));
    for (const gone of [COMPLAINT, DIAGNOSIS, 'Жалобы при поступлении', 'Диагноз при поступлении', 'Терапевтическое', 'Поступил']) {
        assert.ok(!text.includes(gone), 'осталось от карточки «Госпитализация»: ' + gone);
    }
});

// ADULT_VITALS_V1 — заголовок «Витальные показатели» теперь у листа; старой
// карточки (её значения без дня/смены и кнопка «Записать») по-прежнему нет.
test('старой карточки показателей нет: ни её значений, ни кнопки «Записать»', async () => {
    const box = await openBed(ADM_ADULT);
    const text = textOf(box);
    for (const gone of ['187/113', '131', '38.4', 'Показатели ещё не записывали']) {
        assert.ok(!text.includes(gone), 'осталось от карточки показателей: ' + gone);
    }
    assert.equal(buttons(box, 'Записать').length, 0);
});

test('карточки «Назначения и препараты» нет: ни назначений, ни выполненного', async () => {
    const text = textOf(await openBed(ADM_ADULT));
    for (const gone of ['Назначения и препараты', DRUG, GIVEN, 'Назначений нет', 'Выполнено']) {
        assert.ok(!text.includes(gone), 'осталось от карточки назначений: ' + gone);
    }
});

// Убирали карточки — не предупреждения. Аллергия должна остаться на виду, и её
// по-прежнему можно поправить прямо здесь: это единственная кнопка «Изменить».
test('предупреждения на месте и по-прежнему правятся', async () => {
    const box = await openBed(ADM_ADULT);
    const text = textOf(box);
    for (const s of ['Здоровье пациента', 'Аллергии', 'пенициллин', 'Хронические заболевания', 'Группа крови']) {
        assert.ok(text.includes(s), 'нет в блоке: ' + s);
    }
    const edit = buttons(box, 'Изменить');
    assert.equal(edit.length, 1, 'кнопка «Изменить» одна — у предупреждений');

    edit[0].click();
    const areas = walk(box).filter((e) => e.tagName === 'TEXTAREA');
    assert.equal(areas.length, 2, 'аллергии и хронические заболевания');
    assert.equal(areas[0].value, 'пенициллин');
    areas[0].value = 'пенициллин, йод';
    // У настоящего <select> значение — выбранный пункт; здесь его «выбирают» явно.
    walk(box).find((e) => e.tagName === 'SELECT').value = 'A+';
    buttons(box, 'Сохранить')[0].click();
    const saved = () => db.prepare('SELECT allergies, blood_type FROM patients WHERE id = ?').get(ADULT);
    await until(() => saved().allergies === 'пенициллин, йод', 'аллергии в базе');
    assert.equal(saved().blood_type, 'A+');
    await until(() => textOf(box).includes('пенициллин, йод') && !walk(box).some((e) => e.tagName === 'TEXTAREA'), 'перерисовку');
    assert.ok(textOf(box).includes('A+'), 'группа крови показана');
});

test('у младенца нет ни листа показателей (ADULT_VITALS_V1), ни четырёх карточек', async () => {
    const box = await openBed(ADM_BABY);
    assert.deepEqual(headings(box), ['Анализы и исследования', 'История обращений']);
    const text = textOf(box);
    assert.ok(!text.includes('Записать показатели'), 'листа показателей у младенца нет');
    assert.ok(!text.includes(PHONE));
    assert.ok(!text.includes('Назначений нет'));
    assert.ok(!text.includes('Показатели ещё не записывали'));
    assert.equal(buttons(box, 'Записать').length, 0);
});
