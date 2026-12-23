// public/js/admin/__tests__/baby-vitals-chart.test.mjs
// BABY_CHART_V1 — жёлтая кнопка «Записать показатели» и кнопка «График» в
// карточке «Витальные показатели ребёнка».
// BABY_CHART_POPUP_V1 — «График» открывает ОКНО с крупными графиками: у каждой
// точки подписано значение, в заголовке — последнее значение крупно и на сколько
// оно изменилось к прошлой записи. Таблица в карточке остаётся как была.
//
// Карточка рисуется по-настоящему в минимальном DOM (как в соседнем
// baby-vitals-live.test.mjs), но без сервера: данные листа подаются готовыми —
// график ничего не загружает и не пишет, он показывает то же, что таблица.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';
import { ymdLocal, addDays } from '../../shared/baby-sheet.js';

// ---- минимальный DOM ----
class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {}; this.value = '';
        this.parentNode = null;
    }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    fire(type, extra = {}) {
        for (const fn of this._l[type] || []) {
            fn({ type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...extra });
        }
    }
    click() { if (!this.hasAttribute('disabled') && !this.disabled) this.fire('click'); }
    focus() {} blur() {}
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    querySelector() { return null; }
    // График рисуется в координатах 640×300; «экран» теста — один к одному.
    getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 300 }; }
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
// Слушатели документа запоминаем: окно графика ловит на нём Escape.
const docListeners = [];
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener(type, fn, capture) { docListeners.push({ type, fn, capture: capture === true }); },
    removeEventListener(type, fn) { const i = docListeners.findIndex((l) => l.type === type && l.fn === fn); if (i > -1) docListeners.splice(i, 1); },
    getElementById() { return null; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    easymed: { state: { user: { role: 'nurse' } } },
    dispatchEvent() {},
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const { setLang } = await import('../i18n.js');
setLang('ru');
const { babyVitalsCard } = await import('../views/baby-vitals.js');

// ---- помощники ----
const walk = (e, out = []) => { if (!e || typeof e !== 'object') return out; out.push(e); for (const c of e.children || []) walk(c, out); return out; };
const textOf = (e) => walk(e).map((x) => x._text || '').join(' ').replace(/\s+/g, ' ').trim();
// Класс HTML-узла лежит в className, SVG-узла — в атрибуте class.
const classesOf = (e) => (String(e.className || '') + ' ' + String((e.attrs && e.attrs.class) || '')).split(/\s+/).filter(Boolean);
const hasClass = (e, c) => classesOf(e).includes(c);
const byClass = (root, c) => walk(root).filter((e) => hasClass(e, c));
const findBtn = (root, label) => walk(root).find((e) => e.tagName === 'BUTTON' && textOf(e).includes(label));
const numberInputs = (root) => walk(root).filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'number');
const shortDate = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7);

// ADULT_VITALS_V1 — лист теперь ведут взрослым.
// Взрослая поступила три дня назад в полдень: сегодня — четвёртый день листа.
const admitted = new Date(); admitted.setDate(admitted.getDate() - 3); admitted.setHours(12, 0, 0, 0);
const DAY1 = ymdLocal(admitted);
const DAY2 = addDays(DAY1, 1);
const SHEET = [
    { obs_date: DAY1, shift: 'day',   temp_c: 36.8, pulse_bpm: 75, weight_kg: 72.5, recorded_by_name: 'Каримова Нигора' },
    { obs_date: DAY1, shift: 'night', temp_c: 37.9, spo2: 97 },
    { obs_date: DAY2, shift: 'day',   temp_c: 37.0, bp_sys: 120, bp_dia: 80, pain_score: 2 },
];

// ---- окно графика ----
const chartWindow = () => document.body.children.filter((c) => c.className === 'modal').pop() || null;
// Клавиша «на документе»: сначала перехватывающие слушатели, как в браузере.
// Возвращает true, если кто-то остановил событие (дальше оно бы не пошло).
function pressKey(key) {
    let stopped = false;
    const ev = { key, preventDefault() {}, stopPropagation() { stopped = true; } };
    for (const l of docListeners.filter((x) => x.type === 'keydown' && x.capture)) l.fn(ev);
    return stopped;
}

// Карточка, которая перерисовывает сама себя — как это делает блок здоровья.
function mount(sheet = SHEET, admittedAt = admitted) {
    for (const c of [...document.body.children]) document.body.removeChild(c);
    docListeners.length = 0;
    const d = { patient: { date_of_birth: '1996-04-02', full_name: 'Алиева Мадина' }, admission: { admitted_at: admittedAt.toISOString() }, baby_sheet: sheet };
    const view = { card: null, state: { page: null, form: null } };
    const ctx = { admissionId: 1, state: view.state, repaint: () => { view.card = babyVitalsCard(d, ctx); }, reload: async () => ctx.repaint() };
    ctx.repaint();
    return view;
}
// Нажать «График» и вернуть открывшееся окно.
function openChart(view) {
    findBtn(view.card, 'График').click();
    const win = chartWindow();
    assert.ok(win, 'окно графика не открылось');
    return win;
}
const panelOf = (root, title) => byClass(root, 'ahx__chart').find((p) => textOf(p).startsWith(title));
const readout = (panel) => textOf(byClass(panel, 'ahx__chart-read')[0]);
const delta = (panel) => byClass(panel, 'ahx__chart-delta')[0];
const svgOf = (panel) => walk(panel).find((e) => e.tagName === 'SVG' && hasClass(e, 'ahx__chart-svg'));

// ---------------------------------------------------------------------------
// Кнопки и окно
// ---------------------------------------------------------------------------
test('«Записать показатели» — жёлтая, рядом с ней «График»', () => {
    const { card } = mount();
    const add = findBtn(card, 'Записать показатели');
    assert.ok(hasClass(add, 'btn-yellow'), 'кнопка записи должна быть жёлтой: ' + add.className);
    assert.ok(!hasClass(add, 'btn-outline'));
    const tools = byClass(card, 'ahx__sheet-tools')[0];
    const buttons = tools.children.filter((e) => e.tagName === 'BUTTON');
    assert.deepEqual(buttons.map((b) => textOf(b)), ['Записать показатели', 'График'], '«График» стоит сразу за записью');
    assert.ok(!hasClass(buttons[1], 'btn-yellow'), 'жёлтая — только запись');
    // Пока «График» не нажат, окна нет; в карточке — таблица и листание недель.
    assert.ok(walk(card).find((e) => e.tagName === 'TABLE'));
    assert.ok(textOf(card).includes('дни 1–7'));
    assert.equal(byClass(card, 'ahx__chart').length, 0);
    assert.equal(chartWindow(), null);
});

test('«График» открывает окно с графиками; карточка под ним остаётся с таблицей', () => {
    const view = mount();
    const win = openChart(view);
    assert.equal(byClass(win, 'ahx__chart').length, 7);
    assert.ok(byClass(win, 'ahx__chartwin').length === 1, 'окно — широкое, со своим классом');
    const head = textOf(walk(win).find((e) => e.tagName === 'HEADER'));
    assert.ok(head.includes('График изменений'), head);
    assert.ok(head.includes('Алиева Мадина'), 'в шапке — чей это график: ' + head);
    assert.ok(!head.includes('дн.') && !head.includes('мес.'), 'возраст младенца в шапке больше не пишется: ' + head);
    // Карточка не превращается в график: таблица, листание и обе кнопки на месте.
    assert.ok(walk(view.card).find((e) => e.tagName === 'TABLE'));
    assert.ok(textOf(view.card).includes('дни 1–7'));
    assert.equal(byClass(view.card, 'ahx__chart').length, 0);
    assert.ok(findBtn(view.card, 'График') && findBtn(view.card, 'Записать показатели'));
    assert.ok(!findBtn(view.card, 'Таблица'), 'переключателя «Таблица» больше нет: таблица никуда не уходит');
});

test('окно закрывается кнопкой и щелчком мимо него', () => {
    const view = mount();
    let win = openChart(view);
    walk(win).find((e) => hasClass(e, 'modal-close')).click();
    assert.equal(chartWindow(), null);
    win = openChart(view);
    walk(win).find((e) => hasClass(e, 'modal-backdrop')).click();
    assert.equal(chartWindow(), null);
    // Открыли дважды — окно одно.
    openChart(view);
    assert.equal(document.body.children.filter((c) => c.className === 'modal').length, 1);
});

// У окна койки свой Escape. Окно графика ловит клавишу первым и дальше её не
// пускает — иначе Escape закрыл бы карточку койки ПОД графиком.
test('Escape закрывает только окно графика', () => {
    const view = mount();
    openChart(view);
    assert.equal(pressKey('ArrowLeft'), false, 'остальные клавиши окно не трогает');
    assert.ok(chartWindow());
    assert.equal(pressKey('Escape'), true, 'Escape дальше окна графика не идёт');
    assert.equal(chartWindow(), null);
    // Окна нет — и перехватывать клавишу больше некому: Escape достанется карточке койки.
    assert.equal(pressKey('Escape'), false);
});

// ---------------------------------------------------------------------------
// Графики
// ---------------------------------------------------------------------------
test('по графику на показатель, в порядке бумажной формы', () => {
    const win = openChart(mount());
    const titles = byClass(win, 'ahx__chart-t').map((e) => textOf(e));
    assert.deepEqual(titles, ['Температура тела, °C', 'АД, мм рт.ст.', 'Пульс, уд/мин', 'ЧДД, /мин', 'SpO₂, %', 'Вес, кг', 'Боль 0–10']);
    // Пояснение к графикам: что значит полоса и что значит рыжая точка.
    const legend = textOf(byClass(win, 'ahx__chart-legend')[0]);
    assert.ok(legend.includes('норма взрослого') && legend.includes('вне нормы'), legend);
    assert.ok(byClass(win, 'ahx__charts--big').length === 1, 'графики крупные');
});

test('температура: точка на запись, линия через них, значение вне нормы помечено', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'Температура тела');
    const dots = byClass(p, 'ahx__chart-dot');
    assert.equal(dots.length, 3);
    assert.deepEqual(dots.map((d) => hasClass(d, 'is-bad')), [false, true, false], '37.9 выше нормы');
    const line = byClass(p, 'ahx__chart-line');
    assert.equal(line.length, 1);
    assert.equal(line[0].attrs.points.trim().split(/\s+/).length, 3);
    assert.equal(byClass(p, 'ahx__chart-band').length, 1, 'полоса нормы');
    assert.equal(textOf(byClass(p, 'ahx__chart-bandlbl')[0]), 'норма', 'полоса подписана');
    // Точки идут слева направо, более высокая температура — выше (меньше y).
    const xs = dots.map((d) => Number(d.attrs.cx)), ys = dots.map((d) => Number(d.attrs.cy));
    assert.ok(xs[0] < xs[1] && xs[1] < xs[2], xs.join(','));
    assert.ok(ys[1] < ys[2] && ys[2] < ys[0], ys.join(','));
    // В заголовке — последнее записанное значение и когда оно записано.
    assert.equal(readout(p), '37.0 2-й день · Днём');
});

test('у каждой точки подписано её значение — читать график можно без наведения', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'Температура тела');
    const labels = byClass(p, 'ahx__chart-lbl');
    assert.deepEqual(labels.map(textOf), ['36.8', '37.9', '37.0']);
    assert.deepEqual(labels.map((l) => hasClass(l, 'is-bad')), [false, true, false], 'подпись значения вне нормы — рыжая, как точка');
    // Подпись стоит над своей точкой.
    const dots = byClass(p, 'ahx__chart-dot');
    labels.forEach((l, i) => {
        assert.equal(l.attrs.x, dots[i].attrs.cx);
        assert.ok(Number(l.attrs.y) < Number(dots[i].attrs.cy), 'подпись выше точки');
    });
    // Вне нормы точка обведена ореолом: её видно издалека.
    assert.equal(byClass(p, 'ahx__chart-halo').length, 1);
    // Под линией — заливка: изменение видно как форма, а не как тонкая черта.
    assert.equal(byClass(p, 'ahx__chart-area').length, 1);
    assert.deepEqual(byClass(panelOf(win, 'Вес, кг'), 'ahx__chart-lbl').map(textOf), ['72.5']);
});

test('в заголовке — на сколько значение изменилось к прошлой записи', () => {
    const win = openChart(mount());
    const temp = panelOf(win, 'Температура тела');
    assert.equal(textOf(delta(temp)), '▼ −0.9', '37.9 → 37.0');
    assert.ok(hasClass(delta(temp), 'is-down'));
    assert.ok(textOf(temp).includes('к прошлой записи'));
    // Одна запись — сравнивать не с чем: ни числа, ни подписи к нему.
    const weight = panelOf(win, 'Вес, кг');
    assert.equal(textOf(delta(weight)), '');
    assert.ok(!textOf(weight).includes('к прошлой записи'));
    // Навели на вторую запись — изменение считается к первой.
    const second = byClass(temp, 'ahx__chart-dot')[1];
    svgOf(temp).fire('pointermove', { clientX: Number(second.attrs.cx) });
    assert.equal(textOf(delta(temp)), '▲ +1.1', '36.8 → 37.9');
    assert.ok(hasClass(delta(temp), 'is-up'));
    // На первой записи прошлой нет.
    const first = byClass(temp, 'ahx__chart-dot')[0];
    svgOf(temp).fire('pointermove', { clientX: Number(first.attrs.cx) });
    assert.equal(textOf(delta(temp)), '');
});

test('изменение: «без изменений», целые без дробей, у давления — оба числа', () => {
    const sheet = [
        { obs_date: DAY1, shift: 'day',   spo2: 97, pulse_bpm: 75, bp_sys: 120, bp_dia: 80, weight_kg: 72.5 },
        { obs_date: DAY1, shift: 'night', spo2: 97, pulse_bpm: 87, bp_sys: 125, bp_dia: 77, weight_kg: 71.9 },
    ];
    const win = openChart(mount(sheet));
    const d = (title) => delta(panelOf(win, title));
    assert.equal(textOf(d('SpO₂, %')), 'без изменений');
    assert.ok(hasClass(d('SpO₂, %'), 'is-same'));
    assert.equal(textOf(d('Пульс, уд/мин')), '▲ +12');
    assert.equal(textOf(d('Вес, кг')), '▼ −0.6', 'вес — в килограммах');
    assert.equal(textOf(d('АД, мм рт.ст.')), '▲ +5 / ▼ −3', 'систолическое и диастолическое');
});

test('давление: две линии с подписями, значение — дробью', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'АД, мм рт.ст.');
    assert.equal(byClass(p, 'ahx__chart-dot').length, 2);
    assert.equal(byClass(p, 'ahx__chart-dot').filter((d) => hasClass(d, 'is-second')).length, 1);
    assert.ok(textOf(p).includes('сист.') && textOf(p).includes('диаст.'), 'две линии различаются не только цветом');
    assert.equal(readout(p), '120/80 2-й день · Днём');
    assert.equal(byClass(p, 'ahx__chart-band').length, 0, 'нормы давления в листе нет');
    // Подписи двух линий не наезжают друг на друга: верхняя — над точкой, нижняя — под.
    const [sys, dia] = byClass(p, 'ahx__chart-lbl');
    const [sysDot, diaDot] = byClass(p, 'ahx__chart-dot');
    assert.deepEqual([textOf(sys), textOf(dia)], ['120', '80']);
    assert.ok(Number(sys.attrs.y) < Number(sysDot.attrs.cy) && Number(dia.attrs.y) > Number(diaDot.attrs.cy));
});

test('рядом с названием графика — норма числами; у веса и давления нормы нет', () => {
    const win = openChart(mount());
    const sub = (title) => textOf(byClass(panelOf(win, title), 'ahx__chart-sub')[0]);
    // ADULT_VITALS_V1 — нормы взрослого.
    assert.equal(sub('Температура тела'), 'норма 36.0–37.0');
    assert.equal(sub('Пульс, уд/мин'), 'норма 60–100');
    assert.equal(sub('ЧДД, /мин'), 'норма 12–20');
    assert.equal(sub('SpO₂, %'), 'норма от 95');
    assert.equal(sub('Боль 0–10'), 'норма до 3');
    assert.equal(sub('Вес, кг'), '');
    assert.equal(sub('АД, мм рт.ст.'), 'сист. диаст.');
});

test('вес — в килограммах; одна запись — точка без линии', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'Вес, кг');
    assert.equal(byClass(p, 'ahx__chart-dot').length, 1);
    assert.equal(byClass(p, 'ahx__chart-line').length, 0);
    assert.equal(byClass(p, 'ahx__chart-area').length, 0, 'под одной точкой заливать нечего');
    assert.equal(readout(p), '72.5 1-й день · Днём');
});

test('показатель без записей так и подписан', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'ЧДД, /мин');
    assert.equal(byClass(p, 'ahx__chart-dot').length, 0);
    assert.ok(textOf(p).includes('нет записей'));
    assert.equal(readout(p), '');
    assert.equal(textOf(delta(p)), '');
});

test('ось времени — первая неделя целиком, с числами календаря; сегодняшний день выделен', () => {
    const win = openChart(mount());
    const p = panelOf(win, 'Температура тела');
    const days = byClass(p, 'ahx__chart-day');
    assert.deepEqual(days.map((t) => textOf(t)), ['1-й день', '2-й день', '3-й день', '4-й день', '5-й день', '6-й день', '7-й день']);
    assert.deepEqual(days.filter((t) => hasClass(t, 'is-today')).map((t) => textOf(t)), ['4-й день']);
    assert.deepEqual(byClass(p, 'ahx__chart-date').map(textOf), [0, 1, 2, 3, 4, 5, 6].map((i) => shortDate(addDays(DAY1, i))));
    assert.equal(byClass(p, 'ahx__chart-today').length, 1, 'столбец сегодняшнего дня подсвечен');
});

test('долгое пребывание: ось не слипается — дни числами, значения подписаны выборочно', () => {
    // Двадцать дней, по записи в каждую смену: сорок точек температуры.
    const longAgo = new Date(); longAgo.setDate(longAgo.getDate() - 19); longAgo.setHours(12, 0, 0, 0);
    const first = ymdLocal(longAgo);
    const sheet = [];
    for (let i = 0; i < 20; i++) {
        sheet.push({ obs_date: addDays(first, i), shift: 'day', temp_c: 36.6 + (i === 7 ? 1.4 : 0) - (i === 12 ? 0.5 : 0) });
        sheet.push({ obs_date: addDays(first, i), shift: 'night', temp_c: 36.7 });
    }
    sheet[sheet.length - 1].temp_c = 36.9;
    const win = openChart(mount(sheet, longAgo));
    const p = panelOf(win, 'Температура тела');
    assert.equal(byClass(p, 'ahx__chart-dot').length, 40);
    const labels = byClass(p, 'ahx__chart-lbl').map(textOf);
    assert.ok(labels.length <= 4, 'подписей немного: ' + labels.join(' '));
    for (const v of ['36.6', '38.0', '36.1', '36.9']) assert.ok(labels.includes(v), 'нет подписи ' + v + ': ' + labels.join(' '));
    const days = byClass(p, 'ahx__chart-day').map(textOf);
    assert.ok(days.every((t) => /^\d+$/.test(t)), 'на длинной оси дни — числами: ' + days.join(' '));
    assert.equal(byClass(p, 'ahx__chart-date').length, 0);
    // Сорок точек в ряд: крупные слились бы в сплошную полосу.
    assert.ok(Number(byClass(p, 'ahx__chart-dot')[0].attrs.r) < 5, 'на тесной оси точки мельче');
    assert.equal(byClass(panelOf(openChart(mount()), 'Температура тела'), 'ahx__chart-dot')[0].attrs.r, '6', 'на просторной — крупные');
});

test('долгое пребывание: выбранные подписи не садятся друг на друга', () => {
    // Наибольшее значение — первая запись, наименьшее — сразу за ней: без проверки
    // расстояния их подписи легли бы одна на другую.
    const longAgo = new Date(); longAgo.setDate(longAgo.getDate() - 19); longAgo.setHours(12, 0, 0, 0);
    const first = ymdLocal(longAgo);
    const sheet = [];
    for (let i = 0; i < 20; i++) {
        sheet.push({ obs_date: addDays(first, i), shift: 'day', temp_c: i === 0 ? 37.4 : 36.8 });
        sheet.push({ obs_date: addDays(first, i), shift: 'night', temp_c: i === 0 ? 36.5 : 36.8 });
    }
    sheet[sheet.length - 1].temp_c = 37.0;
    const p = panelOf(openChart(mount(sheet, longAgo)), 'Температура тела');
    const labels = byClass(p, 'ahx__chart-lbl');
    const xs = labels.map((l) => Number(l.attrs.x)).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= 34, 'подписи слишком близко: ' + xs.join(', '));
    // Крайняя подпись не заезжает на числа шкалы слева и не выходит за правый край.
    assert.ok(xs[0] >= 66 && xs[xs.length - 1] <= 624, 'подписи у краёв: ' + xs.join(', '));
    // Подпись полосы нормы стоит на поле справа от графика, а не под значениями.
    const band = byClass(p, 'ahx__chart-bandlbl')[0];
    assert.ok(Number(band.attrs.x) > 614, 'подпись «норма» — за правым краем сетки: ' + band.attrs.x);
    // Последняя и первая запись важнее крайних значений — их подписи остаются.
    assert.ok(labels.map(textOf).includes('37.0') && labels.map(textOf).includes('37.4'), labels.map(textOf).join(' '));
    assert.ok(!labels.map(textOf).includes('36.5'), 'соседняя с первой подпись уступает место');
});

test('лист без единой записи: вместо пустых графиков — одна строка', () => {
    const win = openChart(mount([]));
    assert.equal(byClass(win, 'ahx__chart').length, 0);
    assert.ok(textOf(win).includes('Записей пока нет. График появится после первой записи.'));
    walk(win).find((e) => hasClass(e, 'modal-close')).click();
    assert.equal(chartWindow(), null, 'окно закрывается как обычно');
});

// ---------------------------------------------------------------------------
// Наведение и клавиатура
// ---------------------------------------------------------------------------
test('наведение: перекрестие встаёт на ближайшую запись во всех графиках сразу', () => {
    const win = openChart(mount());
    const temp = panelOf(win, 'Температура тела');
    const weight = panelOf(win, 'Вес, кг');
    const spo2 = panelOf(win, 'SpO₂, %');
    const cross = byClass(temp, 'ahx__chart-cross')[0];
    assert.equal(cross.attrs.visibility, 'hidden', 'пока мышь не над графиком, перекрестия нет');
    // Вторая запись (1-й день, ночью) — её точка на графике температуры.
    const second = byClass(temp, 'ahx__chart-dot')[1];
    const svg = svgOf(temp);
    svg.fire('pointermove', { clientX: Number(second.attrs.cx) + 3 });
    assert.equal(cross.attrs.visibility, 'visible');
    assert.equal(cross.attrs.x1, second.attrs.cx);
    assert.ok(hasClass(second, 'is-active'));
    assert.equal(readout(temp), '37.9 ↑ 1-й день · Ночью', 'выход за норму виден не только цветом');
    // Тот же момент в соседних графиках: где запись есть — значение, где нет — прочерк.
    assert.equal(readout(spo2), '97 1-й день · Ночью');
    assert.equal(readout(weight), '— 1-й день · Ночью');
    assert.equal(byClass(weight, 'ahx__chart-cross')[0].attrs.visibility, 'visible');
    // Мышь ушла — снова последнее значение.
    svg.fire('pointerleave');
    assert.equal(cross.attrs.visibility, 'hidden');
    assert.ok(!hasClass(second, 'is-active'));
    assert.equal(readout(temp), '37.0 2-й день · Днём');
    assert.equal(readout(weight), '72.5 1-й день · Днём');
});

test('клавиатура: стрелки ходят по записям, уход фокуса возвращает последнее значение', () => {
    const win = openChart(mount());
    const grid = byClass(win, 'ahx__charts')[0];
    assert.equal(grid.attrs.tabindex, '0');
    const temp = panelOf(win, 'Температура тела');
    grid.fire('keydown', { key: 'ArrowLeft' });
    assert.equal(readout(temp), '37.0 2-й день · Днём', 'первая стрелка встаёт на последнюю запись');
    grid.fire('keydown', { key: 'ArrowLeft' });
    assert.equal(readout(temp), '37.9 ↑ 1-й день · Ночью');
    grid.fire('keydown', { key: 'ArrowLeft' });
    grid.fire('keydown', { key: 'ArrowLeft' });
    assert.equal(readout(temp), '36.8 1-й день · Днём', 'дальше первой записи идти некуда');
    grid.fire('keydown', { key: 'ArrowRight' });
    assert.equal(readout(temp), '37.9 ↑ 1-й день · Ночью');
    grid.fire('blur');
    assert.equal(readout(temp), '37.0 2-й день · Днём');
    assert.equal(byClass(temp, 'ahx__chart-cross')[0].attrs.visibility, 'hidden');
});

test('форма записи по-прежнему открывается в карточке, рядом с таблицей', () => {
    const view = mount();
    findBtn(view.card, 'Записать показатели').click();
    assert.equal(numberInputs(view.card).length, 8);
    assert.ok(walk(view.card).find((e) => e.tagName === 'TABLE'));
    assert.equal(chartWindow(), null, 'запись окна графика не открывает');
});

// ---------------------------------------------------------------------------
// Статические проверки
// ---------------------------------------------------------------------------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const chartSrc = read('public', 'js', 'admin', 'views', 'baby-vitals-chart.js');
const css = read('public', 'css', 'admin-views.css');

test('каждая русская строка графика есть в словаре на трёх языках', () => {
    const code = chartSrc
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
    const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)]
        .map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
    assert.ok(literals.length >= 15, 'строки не извлеклись: ' + literals.length);
    for (const s of new Set(literals)) {
        const e = STRINGS[s];
        assert.ok(e && e.ru === s && e.en && e.uz, 'нет перевода: ' + s);
    }
});

test('кнопка и окно переведены', () => {
    for (const k of ['График', 'Показать график изменений', 'График изменений', 'к прошлой записи', 'без изменений', 'норма']) {
        const e = STRINGS[k];
        assert.ok(e && e.ru === k && e.en && e.uz, 'нет перевода: ' + k);
    }
});

test('стили жёлтой кнопки, окна и графика есть в CSS', () => {
    for (const cls of ['btn-yellow', 'ahx__charts', 'ahx__chart', 'ahx__chart-head', 'ahx__chart-sub', 'ahx__chart-t', 'ahx__chart-read',
        'ahx__chart-val', 'ahx__chart-when', 'ahx__chart-legend', 'ahx__chart-key', 'ahx__chart-sw', 'ahx__chart-svg',
        'ahx__chart-band', 'ahx__chart-grid', 'ahx__chart-axis', 'ahx__chart-tick', 'ahx__chart-day', 'ahx__chart-line',
        'ahx__chart-dot', 'ahx__chart-cross', 'ahx__chart-empty',
        // BABY_CHART_POPUP_V1
        'ahx__chartwin', 'ahx__chartwin-who', 'ahx__charts--big', 'ahx__chart--big', 'ahx__chart-now', 'ahx__chart-change',
        'ahx__chart-delta', 'ahx__chart-delta-cap', 'ahx__chart-lbl', 'ahx__chart-halo', 'ahx__chart-area', 'ahx__chart-g0',
        'ahx__chart-g1', 'ahx__chart-today', 'ahx__chart-bandlbl', 'ahx__chart-date']) {
        assert.ok(new RegExp('\\.' + cls + '[\\s.:,{]').test(css), 'нет стиля .' + cls);
    }
});

test('график не трогает сервер и не вставляет разметку строкой', () => {
    assert.doesNotMatch(chartSrc, /supabase|fetch\(/);
    assert.doesNotMatch(chartSrc, /innerHTML|html:/);
});
