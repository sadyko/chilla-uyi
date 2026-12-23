// MOTHER_LINK_V1 — блок «Мать» в карточке койки младенца.
//
// Младенец госпитализирован как отдельный пациент; из его карточки должно быть
// можно привязать мать и перейти в её профиль. Связь лежит в общей таблице
// родственников, и пишет её браузер через общий слой /api/db, без своего RPC.
//
// Поэтому тест гоняет настоящий сервер на базе в памяти, а не пересказ его
// ответов: вся возможность держится на том, что реестр разрешает медсестре эти
// запросы (.or по паре, upsert по паре, удаление по id), и подделанный fetch
// этого не проверил бы.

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
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.value = '';
        this.parentNode = null;
    }
    // Как в браузере: узел живёт в одном месте, вставка в новое вынимает из старого.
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
const USER = { role: 'nurse' };
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: USER } },
    dispatchEvent() {},   // setLang сообщает о смене языка событием окна
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = () => true;

// ---- настоящий сервер ----
const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const monthAgo = new Date(); monthAgo.setDate(monthAgo.getDate() - 30);

const db = openDb(':memory:');
migrate(db);
const addUser = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
addUser.run('nurse', hashPassword('password1'), 'Медсестра', 'nurse');
addUser.run('admin', hashPassword('password1'), 'Администратор', 'admin');
addUser.run('cashier', hashPassword('password1'), 'Кассир', 'cashier');
const ins = db.prepare('INSERT INTO patients (id, mrn, full_name, gender, phone, date_of_birth) VALUES (?,?,?,?,?,?)');
// id подобраны так, чтобы порядок «как текст» расходился с порядком «как число»:
// мать 9, ребёнок 10. Сравнение строк ставит '10' раньше '9'.
const MOM = 9, BABY = 10, DAD = 11, ADULT = 12, BABY2 = 13, BABY3 = 14, DUP = 15;
ins.run(MOM, 'P-MOM', 'Алиева Нигора Рустамовна', 'female', '+998900000021', '1996-04-02');
ins.run(BABY, 'P-BABY', 'Алиев Малыш', 'male', '', iso(monthAgo));
ins.run(DAD, 'P-DAD', 'Алиев Рустам Каримович', 'male', '+998904445566', '1994-01-20');
ins.run(ADULT, 'P-ADULT', 'Каримов Взрослый', 'male', '', '1990-03-14');
ins.run(BABY2, 'P-BABY2', 'Алиева Малышка', 'female', '', iso(monthAgo));
ins.run(BABY3, 'P-BABY3', 'Юсупов Младенец', 'male', '', iso(monthAgo));
ins.run(DUP, 'P-DUP', 'Алиев Малыш', 'male', '', iso(monthAgo));   // вторая карточка того же ребёнка
// Десять однофамилиц — больше, чем помещается в список кандидатов.
for (let i = 0; i < 10; i++) ins.run(20 + i, 'P-T' + i, 'Тестова Женщина ' + i, 'female', '', '1995-01-01');
// И ровно девять — на одну больше, чем показывается.
for (let i = 0; i < 9; i++) ins.run(40 + i, 'P-D' + i, 'Девятова Анна ' + i, 'female', '', '1995-01-01');

const server = await new Promise((resolve) => {
    const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let cookie = '';
async function loginAs(username) {
    const res = await realFetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'password1' }),
    });
    assert.equal(res.status, 200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
await loginAs('nurse');
// Браузер ходит по относительным адресам и сам несёт куку сессии.
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const data = await import('../data.js');

const links = () => db.prepare('SELECT patient_id_a a, patient_id_b b, relation_type t FROM patient_relationships ORDER BY id').all();
const unlinkAll = () => db.prepare('DELETE FROM patient_relationships').run();

// ---------------------------------------------------------------------------
// Слой данных
// ---------------------------------------------------------------------------
test('связь мать—ребёнок ложится в таблицу меньшим id вперёд', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: BABY, otherId: MOM, relation: 'parent' });
    assert.deepEqual(links(), [{ a: MOM, b: BABY, t: 'parent' }]);
});

test('повторная привязка той же пары не плодит вторую строку', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: BABY, otherId: MOM, relation: 'parent' });
    await data.addPatientRelationship({ currentId: MOM, otherId: BABY, relation: 'child' });
    assert.deepEqual(links(), [{ a: MOM, b: BABY, t: 'parent' }]);
});

test('мать находится по ребёнку', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: BABY, otherId: MOM, relation: 'parent' });
    const mother = await data.loadMotherForPatient(BABY);
    assert.equal(mother.id, MOM);
    assert.equal(mother.name, 'Алиева Нигора Рустамовна');
    assert.equal(mother.mrn, 'P-MOM');
    assert.equal(mother.phone, '+998900000021');
    assert.ok(mother.relId, 'id связи нужен, чтобы её можно было снять');
});

test('если привязаны и отец, и мать — матерью показывается мать', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: BABY2, otherId: DAD, relation: 'parent' });   // отец привязан первым
    await data.addPatientRelationship({ currentId: BABY2, otherId: MOM, relation: 'parent' });
    const mother = await data.loadMotherForPatient(BABY2);
    assert.equal(mother.id, MOM);
});

test('ребёнок матери не считается её матерью', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: BABY, otherId: MOM, relation: 'parent' });
    assert.equal(await data.loadMotherForPatient(MOM), null);
});

test('без связей матери нет; снятая связь перестаёт находиться', async () => {
    unlinkAll();
    assert.equal(await data.loadMotherForPatient(BABY3), null);
    await data.addPatientRelationship({ currentId: BABY3, otherId: MOM, relation: 'parent' });
    const mother = await data.loadMotherForPatient(BABY3);
    await data.removePatientRelationship(mother.relId);
    assert.equal(await data.loadMotherForPatient(BABY3), null);
    assert.deepEqual(links(), []);
});

// Слияние дублей пересобирает связи заново — по тому же правилу порядка пары.
test('слияние дублей переносит связь с матерью, не переворачивая пару', async () => {
    unlinkAll();
    await data.addPatientRelationship({ currentId: DUP, otherId: MOM, relation: 'parent' });
    await loginAs('admin');   // сливать карточки может только администратор
    // Слияние по дороге пробует перенести визиты, счета и прочее и пишет в
    // консоль про каждую таблицу, которую сервер переносить не дал. К порядку
    // пары это отношения не имеет, поэтому здесь эти строки приглушены.
    const warn = console.warn;
    console.warn = () => {};
    try {
        await data.mergePatients({ primaryId: BABY, duplicateIds: [DUP] });
    } finally {
        console.warn = warn;
        await loginAs('nurse');
    }
    assert.deepEqual(links(), [{ a: MOM, b: BABY, t: 'parent' }]);
});

// ---------------------------------------------------------------------------
// Блок в карточке койки
// ---------------------------------------------------------------------------
const wb = await import('../views/ward-beds.js');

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
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ');
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const findInput = (root) => walk(root).find((e) => e.tagName === 'INPUT');
const lastToast = () => { const c = document.body.children; return c.length ? c[c.length - 1]._text : ''; };
const linkMom = (babyId) => data.addPatientRelationship({ currentId: babyId, otherId: MOM, relation: 'parent' });

// Открыть поиск и набрать запрос; вернуть блок, когда пришли результаты.
async function searchIn(el, query, expectLabel) {
    (await until(() => findBtn(el, 'Привязать мать'), 'кнопку «Привязать мать»')).click();
    findInput(el).type(query);
    return until(() => findBtn(el, expectLabel), 'результат поиска «' + expectLabel + '»');
}

test('у взрослого пациента блока «Мать» нет', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(ADULT);
    await wait(250);
    assert.equal(textOf(el).trim(), '');
});

test('у младенца без матери — «Не привязана» и кнопка привязки', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    await until(() => textOf(el).includes('Не привязана'), '«Не привязана»');
    assert.ok(textOf(el).includes('Мать'));
    assert.ok(findBtn(el, 'Привязать мать'));
});

test('мать находится поиском, привязывается и показывается в блоке', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    (await searchIn(el, 'Нигора', 'Алиева Нигора Рустамовна')).click();
    await until(() => findBtn(el, 'Отвязать'), 'привязанную мать');
    assert.deepEqual(links(), [{ a: MOM, b: BABY, t: 'parent' }]);
    assert.ok(textOf(el).includes('Алиева Нигора Рустамовна'));
    assert.ok(textOf(el).includes('P-MOM'));
    assert.ok(textOf(el).includes('+998900000021'));
    assert.ok(!findBtn(el, 'Привязать мать'), 'у привязанной матери кнопки привязки уже нет');
});

test('сам ребёнок в матери себе не предлагается', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    await searchIn(el, 'Алиев', 'P-MOM');
    const offered = walk(el).filter((e) => e.tagName === 'BUTTON').map((b) => textOf(b).replace(/\s+/g, ' ').trim());
    assert.ok(offered.some((t) => t.endsWith('P-DAD')), 'однофамильцы в списке есть');
    assert.ok(offered.some((t) => t.endsWith('P-BABY2')), 'другой младенец — тоже');
    assert.ok(!offered.some((t) => t.endsWith('P-BABY')), 'а самого ребёнка нет');
});

test('поиск без совпадений говорит об этом, а не молчит', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    (await until(() => findBtn(el, 'Привязать мать'), 'кнопку «Привязать мать»')).click();
    findInput(el).type('Ъъъъъ');
    await until(() => textOf(el).includes('Не найдено'), '«Не найдено»');
});

test('«Профиль матери» закрывает карточку койки и открывает карту матери', async () => {
    unlinkAll();
    await linkMom(BABY);
    const opened = []; let left = 0;
    const el = wb.__test_motherBlock(BABY, { onNavigate: (view, payload) => opened.push({ view, payload }), onLeave: () => { left++; } });
    (await until(() => findBtn(el, 'Профиль матери'), 'кнопку «Профиль матери»')).click();
    assert.equal(left, 1, 'карточка койки закрыта');
    assert.equal(opened.length, 1);
    assert.equal(opened[0].view, 'patient-card');
    assert.equal(opened[0].payload.id, MOM);
    assert.equal(opened[0].payload.full_name, 'Алиева Нигора Рустамовна');
});

test('«Отвязать» снимает связь и возвращает блок к «Не привязана»', async () => {
    unlinkAll();
    await linkMom(BABY);
    const el = wb.__test_motherBlock(BABY);
    (await until(() => findBtn(el, 'Отвязать'), 'кнопку «Отвязать»')).click();
    await until(() => textOf(el).includes('Не привязана'), '«Не привязана»');
    assert.deepEqual(links(), []);
});

test('отказ в подтверждении оставляет мать привязанной', async () => {
    unlinkAll();
    await linkMom(BABY);
    const el = wb.__test_motherBlock(BABY);
    const btn = await until(() => findBtn(el, 'Отвязать'), 'кнопку «Отвязать»');
    globalThis.confirm = () => false;
    try { btn.click(); await wait(200); } finally { globalThis.confirm = () => true; }
    assert.deepEqual(links(), [{ a: MOM, b: BABY, t: 'parent' }]);
    assert.ok(textOf(el).includes('Алиева Нигора Рустамовна'));
});

// Права проверяет сервер (у сотрудника бывают дополнительные роли, и браузер
// их не знает), поэтому кнопка есть у всех, а отказ обязан быть виден.
test('кому сервер привязку не разрешает, тот видит отказ, а связь не создаётся', async () => {
    unlinkAll();
    await loginAs('cashier');
    const warn = console.warn; console.warn = () => {};   // слой данных пишет отказ сервера в консоль — здесь он ожидаем
    try {
        const el = wb.__test_motherBlock(BABY);
        const before = document.body.children.length;
        (await searchIn(el, 'Нигора', 'Алиева Нигора Рустамовна')).click();
        await until(() => document.body.children.length > before, 'сообщение об отказе');
        assert.match(lastToast(), /Не удалось привязать/);
        assert.deepEqual(links(), []);
        assert.ok(!findBtn(el, 'Отвязать'));
    } finally {
        console.warn = warn;
        await loginAs('nurse');
    }
});

test('длинный список кандидатов говорит, что показаны не все', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    await searchIn(el, 'Тестова', 'Тестова Женщина');
    const shown = walk(el).filter((e) => e.tagName === 'BUTTON' && textOf(e).includes('Тестова Женщина')).length;
    assert.equal(shown, 8);
    assert.ok(textOf(el).includes('Показаны не все'));
});

// «Не удалось прочитать» и «не привязана» обязаны выглядеть по-разному: иначе
// при сбое к ребёнку привяжут вторую мать поверх той, что уже есть.
test('сбой чтения связи не выдаётся за «Не привязана»', async () => {
    unlinkAll();
    await linkMom(BABY);
    const working = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
        if (String(opts.body || '').includes('patient_relationships')) {
            return { ok: false, status: 500, json: async () => ({ error: { message: 'сервер недоступен' } }) };
        }
        return working(url, opts);
    };
    const warn = console.warn; console.warn = () => {};
    let el;
    try {
        el = wb.__test_motherBlock(BABY);
        await until(() => textOf(el).includes('Не удалось загрузить'), '«Не удалось загрузить»');
    } finally {
        globalThis.fetch = working; console.warn = warn;
    }
    assert.ok(!textOf(el).includes('Не привязана'));
    assert.ok(!findBtn(el, 'Привязать мать'));
    // Связь восстановилась — «Повторить» показывает мать.
    findBtn(el, 'Повторить').click();
    await until(() => textOf(el).includes('Алиева Нигора Рустамовна'), 'мать после повтора');
});

// ---------------------------------------------------------------------------
// MOTHER_TONE_V1 — цвет плашки: привязана мать или нет, видно с одного взгляда
// ---------------------------------------------------------------------------
// Плашка была зелёной всегда, и «Не привязана» на зелёном читалось как «всё в
// порядке». Теперь зелёная — только когда мать привязана; пока нет — красная.
//
// Цвет собирается из трёх мест (фон, рамка, заголовок), и все три обязаны
// говорить одно: красный фон под зелёным заголовком — хуже, чем любой один цвет.
function toneOf(el) {
    const box = el.children[0];
    const title = box.children[0];
    const name = (v) => { const s = String(v || ''); return s.includes('--ok-') ? 'green' : s.includes('--crit-') ? 'red' : s.includes('--warn-') ? 'amber' : 'other'; };
    const tones = [name(box.style.background), name(box.style.border), name(title.style.color)];
    assert.equal(new Set(tones).size, 1, 'фон, рамка и заголовок должны быть одного цвета: ' + tones.join(' / '));
    return tones[0];
}

test('без матери плашка красная, с привязанной — зелёная, после отвязки — снова красная', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    await until(() => textOf(el).includes('Не привязана'), '«Не привязана»');
    assert.equal(toneOf(el), 'red', 'мать не привязана — плашка красная');

    (await searchIn(el, 'Нигора', 'Алиева Нигора Рустамовна')).click();
    await until(() => findBtn(el, 'Отвязать'), 'привязанную мать');
    assert.equal(toneOf(el), 'green', 'мать привязана — плашка зелёная');

    findBtn(el, 'Отвязать').click();
    await until(() => textOf(el).includes('Не привязана'), '«Не привязана»');
    assert.equal(toneOf(el), 'red', 'отвязали — плашка снова красная');
});

test('пока мать только ищут, плашка остаётся красной', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    (await until(() => findBtn(el, 'Привязать мать'), 'кнопку «Привязать мать»')).click();
    await until(() => findInput(el), 'поле поиска');
    assert.equal(toneOf(el), 'red', 'поиск открыт, но мать ещё не привязана');
});

// Не прочитали связь — не знаем, привязана ли мать. Ни зелёный («привязана»),
// ни красный («не привязана») здесь не правда.
test('при сбое чтения плашка не зелёная и не красная', async () => {
    unlinkAll();
    await linkMom(BABY);
    const working = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
        if (String(opts.body || '').includes('patient_relationships')) {
            return { ok: false, status: 500, json: async () => ({ error: { message: 'сервер недоступен' } }) };
        }
        return working(url, opts);
    };
    const warn = console.warn; console.warn = () => {};
    try {
        const el = wb.__test_motherBlock(BABY);
        await until(() => textOf(el).includes('Не удалось загрузить'), '«Не удалось загрузить»');
        assert.equal(toneOf(el), 'amber');
    } finally {
        globalThis.fetch = working; console.warn = warn;
    }
});

test('даже одна непоказанная кандидатка не прячется молча', async () => {
    unlinkAll();
    const el = wb.__test_motherBlock(BABY);
    await searchIn(el, 'Девятова', 'Девятова Анна');
    const shown = walk(el).filter((e) => e.tagName === 'BUTTON' && textOf(e).includes('Девятова Анна')).length;
    assert.equal(shown, 8);
    assert.ok(textOf(el).includes('Показаны не все'), 'девятая не показана — об этом должно быть сказано');
});

// Интерфейс бывает на английском и узбекском; блок не должен оставаться русским
// островом. Отдельно важна подсказка поля поиска: по слову «search» в ней h()
// решает придержать поиск до паузы в наборе.
test('на английском блок переведён целиком, включая сообщения', async () => {
    unlinkAll();
    const { setLang } = await import('../i18n.js');
    setLang('en');
    try {
        const el = wb.__test_motherBlock(BABY, { onNavigate() {} });
        await until(() => findBtn(el, 'Link mother'), 'кнопку «Link mother»');
        assert.ok(textOf(el).includes('Mother'));
        assert.ok(textOf(el).includes('Not linked'));
        findBtn(el, 'Link mother').click();
        const inp = findInput(el);
        assert.match(inp.getAttribute('placeholder'), /search/i);
        assert.ok(findBtn(el, 'Cancel'));
        inp.type('Нигора');
        (await until(() => findBtn(el, 'Алиева Нигора Рустамовна'), 'результат поиска')).click();
        await until(() => findBtn(el, 'Unlink'), 'привязанную мать');
        assert.equal(lastToast(), 'Mother linked.');
        assert.ok(findBtn(el, "Mother's profile"));
        assert.doesNotMatch(textOf(el).replace('Алиева Нигора Рустамовна', ''), /[А-Яа-яЁё]/);
    } finally {
        setLang('ru');
    }
});

// ---------------------------------------------------------------------------
// Блок на своём месте — в настоящей карточке койки
// ---------------------------------------------------------------------------
test('в карточке койки младенца блок «Мать» стоит под «Койкой», и из него открывается профиль матери', async () => {
    unlinkAll();
    await linkMom(BABY);
    // Настоящая госпитализация: палата, койка, поступление через тот же RPC, что и экран.
    const wardId = db.prepare("INSERT INTO wards (name, billing_mode, price_per_day) VALUES ('203', 'daily', 360000)").run().lastInsertRowid;
    const bedId = db.prepare("INSERT INTO beds (code, ward_id) VALUES ('2', ?)").run(wardId).lastInsertRowid;
    const { supabase } = await import('../../supabase.js');
    await loginAs('admin');
    try {
        const admitted = await supabase.rpc('admit_patient', { patient_id: BABY, bed_id: bedId, pathway: 'therapy' });
        assert.equal(admitted.error, null);
    } finally {
        await loginAs('nurse');
    }
    // Ровно то, что читает табло (ward-beds.js, loadData).
    const { data: adms } = await supabase.from('admissions').select('*, patients(mrn, full_name), users(full_name)').eq('status', 'active');
    const adm = adms.find((a) => a.patient_id === BABY);
    const { data: wards } = await supabase.from('wards').select('*').eq('id', wardId);
    const { data: beds } = await supabase.from('beds').select('*, wards(name)').eq('id', bedId);

    const opened = [];
    const root = mkEl('div');
    await wb.renderWardBeds(root, { onNavigate: (view, payload) => opened.push({ view, payload }) });
    for (const c of [...document.body.children]) document.body.removeChild(c);
    wb.__test_bedDetailModal(beds[0], wards[0], adm, root);
    const overlay = document.body.children.find((c) => c.className === 'modal');
    assert.ok(overlay, 'карточка койки должна открыться');

    await until(() => findBtn(overlay, 'Профиль матери'), 'блок «Мать» в карточке койки');
    // Карточка пациента — та, где его номер карты и строка «Койка» (самая внутренняя
    // из таких: окно целиком тоже «card»). Блок матери должен быть в ней же.
    const isCard = (e) => String(e.className).split(/\s+/).includes('card');
    const patientCard = walk(overlay).filter((e) => isCard(e) && textOf(e).includes('P-BABY') && textOf(e).includes('Койка')).pop();
    assert.ok(patientCard, 'карточка пациента найдена');
    const text = textOf(patientCard);
    assert.ok(text.includes('Алиев Малыш'));
    assert.ok(text.includes('Алиева Нигора Рустамовна'), 'мать — в карточке пациента');
    assert.ok(text.indexOf('Койка') < text.indexOf('Алиева Нигора Рустамовна'), 'и стоит под строкой «Койка»');
    assert.ok(!text.includes('ACCOMMODATION'), 'это карточка пациента, а не весь левый столбец');

    findBtn(overlay, 'Профиль матери').click();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].view, 'patient-card');
    assert.equal(opened[0].payload.id, MOM);
    assert.ok(!document.body.children.includes(overlay), 'карточка койки закрыта — иначе она осталась бы поверх профиля');
});
