// FIN_REPORTS_V1 — «Финансы → Отчёты»: вид отчёта, период (у «Зарплаты» — месяц),
// сум | $, таблица, заметки и Excel. Проверяется, ЧТО УХОДИТ НА СЕРВЕР, что видит
// финансист и что попадает в Excel — те же колонки, что на экране. Заглушка DOM —
// как в fx-window.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIEWS = path.join(HERE, '..', 'views');

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
    replaceChild(n, o) { const i = this.children.indexOf(o); if (i > -1) { this.children[i] = n; n.parentNode = this; o.parentNode = null; } return o; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    remove() {}
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() {
        const s = this;
        return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
    }
    get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', {
            set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
            get() { return ''; },
        });
    }
    return el;
}
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null, dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Ответ сервера: функция от тела запроса (может вернуть промис) или { refuse: 'текст' }.
const calls = [];
let reply = () => ({});
globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}');
    const name = String(url).split('/api/rpc/')[1];
    calls.push([name, body]);
    const r = await reply(body);
    if (r && 'refuse' in r) {
        return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
    }
    return { ok: true, json: async () => ({ data: r }), headers: { getSetCookie: () => [] } };
};

const { renderFinanceReports, sheetRows, KINDS } = await import('../views/finance-reports.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const find = (root, attr, val) => all(root).find((n) => n.attrs && n.attrs[attr] === val);
const findAll = (root, tag) => all(root).filter((n) => n.tagName === tag);
const cells = (tr) => tr.children.filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((c) => flat(textOf(c)));

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const MONTH = TODAY.slice(0, 7);
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };

const PNL = () => ({
    kind: 'pnl', unit: 'UZS', from: MONTH + '-01', to: TODAY,
    columns: ['Строка отчёта', 'Сумма, сум'],
    rows: [['Поступления от пациентов', 2175000], ['Прочие операционные доходы', 200000], ['Аренда помещения (фотограф)', 200000],
        ['Чистая выручка', 2375000.5]],
    row_kinds: ['group', 'group', 'item', 'result'],
    total: ['Чистая прибыль', 1257000],
    notes: [{ key: 'Без курса: {n} ({days}) — эти доллары не вошли в суммы в сумах', vars: { n: '$15', days: '03.12.2026' },
        text: 'Без курса: $15 (03.12.2026) — эти доллары не вошли в суммы в сумах' }],
});
const EMPTY = () => ({ kind: 'cashflow', unit: 'UZS', columns: ['Статья'], rows: [], row_kinds: [], total: ['Итого'], notes: [] });

async function mount(r = PNL, deps) {
    calls.length = 0;
    reply = r;
    const root = mkEl('div');
    await renderFinanceReports(root, deps);
    await tick();
    return root;
}

test('шесть видов отчёта в порядке спеки', () => {
    assert.deepEqual(KINDS.map((k) => k.id), ['cashflow', 'balances', 'expenses', 'pnl', 'payroll', 'shifts']);
    assert.deepEqual(KINDS.map((k) => k.label), ['Движение денег', 'Остатки денег', 'Затраты', 'Финансовый результат', 'Зарплата', 'Сверка смен']);
});

test('открытие: «Движение денег» в сумах за текущий месяц по сегодня', async () => {
    await mount();
    assert.deepEqual(calls, [['fin_report', { kind: 'cashflow', unit: 'UZS', from: MONTH + '-01', to: TODAY }]]);
});

test('вид, валюта и период уходят на сервер', async () => {
    const root = await mount();
    fire(find(root, 'data-kind', 'pnl'), 'click'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'pnl', unit: 'UZS', from: MONTH + '-01', to: TODAY }]);
    fire(find(root, 'data-unit', 'USD'), 'click'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'pnl', unit: 'USD', from: MONTH + '-01', to: TODAY }]);
    const from = find(root, 'data-period', 'from');
    from.value = '2026-11-01'; fire(from, 'change'); await tick();
    const to = find(root, 'data-period', 'to');
    to.value = '2026-11-30'; fire(to, 'change'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'pnl', unit: 'USD', from: '2026-11-01', to: '2026-11-30' }]);
    assert.equal(find(root, 'data-unit', 'USD').attrs['aria-pressed'], 'true');
    assert.equal(find(root, 'data-kind', 'pnl').attrs['aria-pressed'], 'true');
});

test('«Зарплата»: вместо периода — месяц, ‹ листает назад, › стоит на текущем', async () => {
    const root = await mount();
    fire(find(root, 'data-kind', 'payroll'), 'click'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'payroll', unit: 'UZS', month: MONTH }]);
    assert.equal(find(root, 'data-period', 'from'), undefined, 'дат периода нет');
    assert.ok(find(root, 'data-nav', 'next').hasAttribute('disabled'), 'вперёд текущего месяца нельзя');
    fire(find(root, 'data-nav', 'prev'), 'click'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'payroll', unit: 'UZS', month: prevMonth(MONTH) }]);
    assert.ok(!find(root, 'data-nav', 'next').hasAttribute('disabled'));
    fire(find(root, 'data-nav', 'next'), 'click'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_report', { kind: 'payroll', unit: 'UZS', month: MONTH }]);
});

test('таблица: колонки, строки по видам, итог внизу, заметка над таблицей', async () => {
    const root = await mount(PNL);
    const table = findAll(root, 'TABLE')[0];
    const head = findAll(table, 'THEAD')[0];
    assert.deepEqual(cells(findAll(head, 'TR')[0]), ['Строка отчёта', 'Сумма, сум']);
    const body = findAll(findAll(table, 'TBODY')[0], 'TR');
    assert.deepEqual(body.map((r) => r.attrs['data-row-kind']), ['group', 'group', 'item', 'result']);
    assert.deepEqual(cells(body[3]), ['Чистая выручка', '2 375 000,5']);
    assert.equal(body[0].style.fontWeight, '700', 'строка отчёта — жирная');
    assert.ok(parseInt(body[2].children[0].style.paddingLeft, 10) > parseInt(body[1].children[0].style.paddingLeft, 10), 'статья — с отступом');
    assert.deepEqual(cells(findAll(findAll(table, 'TFOOT')[0], 'TR')[0]), ['Чистая прибыль', '1 257 000']);
    const notes = find(root, 'data-notes', '1');
    assert.equal(flat(textOf(notes)), 'Без курса: $15 (03.12.2026) — эти доллары не вошли в суммы в сумах');
});

test('«Сверка смен»: ноль сверенной смены — «0»; «—» — только у ещё не сверенной; «нет курса» — как есть', async () => {
    const SHIFTS = () => ({
        kind: 'shifts', unit: 'USD', from: MONTH + '-01', to: TODAY,
        columns: ['Смена №', 'Посчитано, сум', 'Разница, $', 'Безнал, $', 'Статус'],
        rows: [['№ 1', 499000, 0, 'нет курса', 'Сверена'], ['№ 2', '', '', 0, 'Ожидает сверки']],
        row_kinds: ['shift', 'shift'],
        total: ['Итого', 499000, 0, 0, ''],
        notes: [],
    });
    const root = await mount(SHIFTS);
    const body = findAll(findAll(findAll(root, 'TABLE')[0], 'TBODY')[0], 'TR');
    assert.deepEqual(cells(body[0]), ['№ 1', '499 000', '0', 'нет курса', 'Сверена']);
    assert.deepEqual(cells(body[1]), ['№ 2', '—', '—', '0', 'Ожидает сверки']);
    assert.equal(body[0].children[0].style.paddingLeft, '10px', 'смена — не статья: без отступа');
});

test('пустой отчёт: «Нет данных», Excel заперт; ошибка сервера — текстом', async () => {
    const empty = await mount(EMPTY);
    assert.ok(flat(textOf(empty)).includes('Нет данных за выбранный период.'));
    assert.ok(find(empty, 'data-excel', '1').hasAttribute('disabled'));
    const bad = await mount(() => ({ refuse: 'Начало периода позже конца.' }));
    assert.ok(flat(textOf(find(bad, 'data-error', '1'))).includes('Начало периода позже конца.'));
    assert.ok(find(bad, 'data-excel', '1').hasAttribute('disabled'));
    const silent = await mount(() => ({ refuse: '' }));
    assert.equal(flat(textOf(find(silent, 'data-error', '1'))), 'Не удалось загрузить отчёт.');
});

test('опоздавший ответ не рисуется: на экране — последний запрошенный отчёт', async () => {
    let release;
    const slow = new Promise((r) => { release = r; });
    const root = await mount((body) => (body.kind === 'balances' ? slow.then(() => ({ ...PNL(), columns: ['СТАРЫЙ', 'X'] })) : PNL()));
    fire(find(root, 'data-kind', 'balances'), 'click');
    fire(find(root, 'data-kind', 'pnl'), 'click');
    await tick();
    release(); await tick(); await tick();
    const head = findAll(findAll(root, 'THEAD')[0], 'TR')[0];
    assert.deepEqual(cells(head), ['Строка отчёта', 'Сумма, сум']);
    assert.equal(find(root, 'data-kind', 'pnl').attrs['aria-pressed'], 'true');
});

test('Excel: тот же путь, что у «Отчётов» (SheetJS по требованию), колонки как на экране, итог, пустая строка и заметки', async () => {
    const got = {};
    const fake = {
        utils: {
            aoa_to_sheet: (aoa) => { got.aoa = aoa; return {}; },
            book_new: () => ({}),
            book_append_sheet: (_wb, _ws, name) => { got.sheet = name; },
        },
        writeFile: (_wb, name) => { got.file = name; },
    };
    let loads = 0;
    let open;
    const gate = new Promise((r) => { open = r; });
    const root = await mount(PNL, { loadXlsx: async () => { loads++; await gate; return fake; } });
    fire(find(root, 'data-kind', 'pnl'), 'click'); await tick();
    const btn = find(root, 'data-excel', '1');
    assert.ok(!btn.hasAttribute('disabled'));
    fire(btn, 'click'); fire(btn, 'click');
    await tick();
    assert.ok(find(root, 'data-excel', '1').hasAttribute('disabled'), 'пока файл собирается, кнопка заперта');
    open(); await tick(); await tick();
    assert.equal(loads, 1, 'второе нажатие во время выгрузки ничего не начинает');
    const head = cells(findAll(findAll(root, 'THEAD')[0], 'TR')[0]);
    assert.deepEqual(got.aoa[0], head, 'заголовки Excel = заголовки таблицы');
    assert.deepEqual(got.aoa, sheetRows(PNL()));
    assert.deepEqual(got.aoa.slice(-3), [['Чистая прибыль', 1257000], [], ['Без курса: $15 (03.12.2026) — эти доллары не вошли в суммы в сумах']],
        'после итога — пустая строка, затем по строке на заметку, текстом как на экране');
    assert.equal(got.aoa.length, 1 + 4 + 1 + 1 + 1);
    assert.deepEqual(sheetRows({ ...PNL(), notes: [] }).at(-1), ['Чистая прибыль', 1257000], 'без заметок — итог последней строкой');
    assert.equal(got.file, `fin_pnl_${MONTH}-01_${TODAY}.xlsx`);
    assert.ok(!find(root, 'data-excel', '1').hasAttribute('disabled'));
});

test('Excel по умолчанию грузит тот же vendor SheetJS, что reports-hub.js', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'finance-reports.js'), 'utf8');
    const hub = fs.readFileSync(path.join(VIEWS, 'reports-hub.js'), 'utf8');
    const lib = "import('../../vendor/xlsx-0.20.3.mjs')";
    assert.ok(hub.includes(lib) && src.includes(lib));
    assert.match(src, /XLSX\.utils\.aoa_to_sheet\(/);
    assert.match(src, /XLSX\.writeFile\(/);
});

test('«Финансы»: вкладка «Отчёты» перед «Курсом доллара», модуль с меткой ?v=fin2', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'finance.js'), 'utf8');
    assert.match(src, /import \{ renderFinanceReports \} from '\.\/finance-reports\.js\?v=fin2';/);
    const reports = src.indexOf("id: 'reports'");
    const fx = src.indexOf("id: 'fx'");
    assert.ok(reports > 0 && reports < fx, 'отчёты — перед курсом доллара');
    assert.match(src, /\{ id: 'reports', label: 'Отчёты', icon: '\w+', render: \(el\) => renderFinanceReports\(el\) \}/);
});
