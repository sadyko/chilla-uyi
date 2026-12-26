// SALARY_DISPENSE_V1 — окно «Выдать зарплату» во вкладке «Финансы → Операции». Проверяется,
// ЧТО УХОДИТ НА СЕРВЕР и что видит финансист: кнопка рядом с «⇄ Перевод», список
// сотрудников месяца (payroll_month_get), «Выбрать всех», подстановка «Осталось» в валюте
// выплаты (вниз до целого), вписанное рукой не стирается, «Аванс» и «Всем одинаково»,
// итог, запертая «Выплатить», поле «Курс» только при долларах, проверка без записи
// (dry_run) и «Выплатить всё равно», смена валюты выплаты стирает вписанное, поля заперты,
// пока идёт запрос, опоздавший ответ другого месяца. В конце окно
// нарисовано по-английски и по-узбекски. Заглушка DOM — как в fin-ops.test.mjs; ответы
// сервера — в виде payroll.js (monthView, payrollPayoutsCreate).
import { test } from 'node:test';
import assert from 'node:assert/strict';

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
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() {
        const s = this;
        return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
    }
    // В документе ли узел: окно закрыли — его кнопка уже не в документе.
    get isConnected() { let n = this; while (n) { if (n === document.body) return true; n = n.parentNode; } return false; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {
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
    open: () => null, dispatchEvent() {},   // setLang() сообщает окну о смене языка
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// ---- ответы сервера ------------------------------------------------------------------
// Имена — латиницей (приходят с сервера, это не надписи): русская буква на экране en/uz —
// непереведённая надпись.
const EMP = (o) => ({ role: 'nurse', active: true, salary_type: 'fixed', salary_fixed: 0, salary_currency: 'UZS',
    salary_percent: 0, kpi_links: [], ...o });
// Как у сервера: работающие и отключённые, у кого есть записи месяца; по имени.
const EMPS = () => [
    EMP({ id: 14, full_name: 'Dollarov Test', role: 'doctor', salary_type: 'fix_plus_kpi', salary_fixed: 500, salary_currency: 'USD' }),
    EMP({ id: 17, full_name: 'Nolev Test', salary_fixed: 1000000 }),
    EMP({ id: 16, full_name: 'Novy Test', salary_fixed: 2000000 }),
    EMP({ id: 10, full_name: 'Okladov Test', salary_fixed: 3000000 }),
    EMP({ id: 15, full_name: 'Ushedshiy Test', role: 'doctor', active: false, salary_type: 'percentage' }),
];
const line = (o) => ({ active: true, filled: true, fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: 0, bonus: 0, deduction: 0,
    note: '', owed_no_rate: false, paid: 0, paid_no_rate: false, ...o });
const MONTH = (month, lines) => ({ month, current_month: '2026-12', today: '2026-12-24', status: lines.length ? 'draft' : null,
    rate: 12345, start_day: '2026-12-01', lines, payouts: [], employees: EMPS(), totals: {} });
// Декабрь: строка в $ (205.37), «Осталось» ноль, только выплаты (строки нет), сумы, отключённый.
const DEC = () => MONTH('2026-12', [
    line({ employee_id: 14, full_name: 'Dollarov Test', currency: 'USD', fixed_amount: 500, owed: 505.37, paid: 300, left: 205.37 }),
    line({ employee_id: 17, full_name: 'Nolev Test', currency: 'UZS', fixed_amount: 1000000, owed: 1000000, paid: 1000000, left: 0 }),
    line({ employee_id: 16, full_name: 'Novy Test', filled: false, currency: 'UZS', owed: 0, paid: 50000, left: -50000 }),
    line({ employee_id: 10, full_name: 'Okladov Test', currency: 'UZS', fixed_amount: 3000000, owed: 3200000, paid: 1000000, left: 2200000 }),
    line({ employee_id: 15, full_name: 'Ushedshiy Test', active: false, currency: 'UZS', owed: 400000, left: 400000 }),
]);
// Ноябрь: у Okladov строка месяца в $ (карточка — в сумах); Dollarov — «нет курса».
const NOV = () => MONTH('2026-11', [
    line({ employee_id: 14, full_name: 'Dollarov Test', currency: 'USD', fixed_amount: 500, owed: null, owed_no_rate: true, left: null }),
    line({ employee_id: 10, full_name: 'Okladov Test', currency: 'USD', fixed_amount: 300, owed: 300, paid: 180, left: 120 }),
]);
// Октябрь: не заполнен.
const OCT = () => MONTH('2026-10', []);
const byMonth = (m) => (m === '2026-11' ? NOV() : m === '2026-10' ? OCT() : DEC());

const calls = [];
const replies = {};
const holds = [];
const gates = [];
const hold = (name, month) => holds.push({ name, month });
const release = () => { const g = gates.shift(); if (g) g(); };
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const hi = holds.findIndex((x) => x.name === name && (x.month === undefined || x.month === body.month));
    if (hi > -1) { holds.splice(hi, 1); await new Promise((r) => gates.push(r)); }
    const r = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
    if (r && r.lost) throw new TypeError('Failed to fetch');   // ответа нет: связь оборвалась
    if (r && 'refuse' in r) {
        return { ok: false, status: r.status || 400, json: async () => ({ error: { code: r.code || 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
    }
    return { ok: true, json: async () => ({ data: r ?? {} }), headers: { getSetCookie: () => [] } };
};

const payReply = (neg = []) => (b) => (b.dry_run
    ? { dry_run: true, negative: neg, implied_rate: null, rate_warning: null }
    : { ids: b.rows.map((_, i) => 100 + i), month: b.month, count: b.rows.length,
        total: b.rows.reduce((s, r) => s + r.amount, 0), currency: b.currency, negative: [] });
function reset() {
    calls.length = 0;
    holds.length = 0;
    while (gates.length) release();
    for (const k of Object.keys(replies)) delete replies[k];
    // FIN_F3 — «Операции» сначала спрашивают дату начала учёта.
    replies.fin_settings_get = { start_day: '2026-12-01', today: '2026-12-24', openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 },
        opening_rate: null, start_locked: null };
    replies.fin_entries_list = { start_day: '2026-12-01', today: '2026-12-24', truncated: false, entries: [] };
    replies.fin_categories_list = { categories: [], report_lines: [] };
    replies.fx_rate_for = (b) => ({ day: b.day, rate: { day: b.day, buy: b.day === '2026-12-20' ? 12500 : 12345 }, stale: false });
    replies.payroll_month_get = (b) => byMonth(b.month);
    replies.payroll_payouts_create = payReply();
    closeModals();
}

const { setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { renderFinOps } = await import('../views/finance-ops.js?v=fin2');
const { rateMatters, salaryCurOf } = await import('../views/payroll-shared.js?v=fin2');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);
const allByAttr = (root, k) => all(root).filter((n) => n.attrs && n.attrs[k] !== undefined);
const modal = () => document.body.children.filter((n) => n.className === 'modal').at(-1);
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const named = (n) => calls.filter(([c]) => c === n);
const closeModals = () => { for (const m of document.body.children.filter((n) => n.className === 'modal')) m.remove(); };
// Видно ли поле: ни один его предок не спрятан.
const shown = (el) => { let n = el; while (n) { if (n.style && n.style.display === 'none') return false; n = n.parentNode; } return true; };

async function opsTab() {
    reset();
    const root = mkEl('div');
    await renderFinOps(root);
    return root;
}
// Открыть окно и дождаться месяца и курса дня.
async function openWin() {
    const root = await opsTab();
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'dispense'), 'click');
    await tick(); await tick();
    return { root, m: modal() };
}
const amount = (m, id) => byAttr(m, 'data-amount', String(id));
const amounts = (m) => Object.fromEntries(allByAttr(m, 'data-amount').map((n) => [n.attrs['data-amount'], flat(n.value)]));
const pick = (m, id, on = true) => { const b = byAttr(m, 'data-pick', String(id)); b.checked = on; fire(b, 'change'); };
const typeIn = (el, v) => { el.value = v; fire(el, 'input'); };
const choose = (m, attr, v) => fire(byAttr(m, attr, v), 'click');
const saveBtn = (m) => byAttr(m, 'data-act', 'save');
const reason = (m) => flat(textOf(byAttr(m, 'data-block', '1')));
const rate = (m) => byAttr(m, 'data-field', 'rate');
const rateHint = (m) => byAttr(m, 'data-rate-hint', '1');
const toasts = () => document.body.children.filter((n) => n.attrs.id === 'toast').length;
const closeBtn = (m) => all(m).find((n) => n.className === 'modal-close');
const heads = (m) => all(m).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n)));
const realCalls = () => named('payroll_payouts_create').filter(([, b]) => !b.dry_run).map(([, b]) => b);
// Запись несёт номер запроса (request_id); остальные поля сверяются точно.
const REQ_ID = /^[A-Za-z0-9_-]{8,100}$/;
const noId = ([name, b]) => { const { request_id: id, ...rest } = b; assert.match(id, REQ_ID); return [name, rest]; };
// Окно со своим месяцем (fn — ответ payroll_month_get).
async function openWith(fn) {
    const root = await opsTab();
    replies.payroll_month_get = fn;
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'dispense'), 'click');
    await tick(); await tick();
    return { root, m: modal() };
}
const summary = (m) => flat(textOf(byAttr(m, 'data-count', '1'))) + ' | ' + flat(textOf(byAttr(m, 'data-sum', '1')));
const leftOf = (m, id) => flat(textOf(byAttr(m, 'data-left', String(id))));

// ---- общее правило курса -------------------------------------------------------------

test('правило курса — одно: payroll-shared.js; валюта оклада — строка месяца, иначе карточка', () => {
    assert.equal(rateMatters('UZS', 'UZS'), false);
    assert.equal(rateMatters('USD', 'UZS'), true);
    assert.equal(rateMatters('UZS', 'USD'), true);
    assert.equal(rateMatters('USD', null), true);
    const nov = NOV();
    assert.equal(salaryCurOf(nov, 10, '2026-11'), 'USD', 'строка месяца в $ — сильнее карточки в сумах');
    assert.equal(salaryCurOf(nov, 16, '2026-11'), 'UZS', 'строки нет — карточка');
    const dec = DEC();
    assert.equal(salaryCurOf(dec, 16, '2026-12'), 'UZS', 'строка без «Заполнить» (только выплаты) — карточка');
    assert.equal(salaryCurOf(dec, 10, '2026-11'), null, 'другой месяц — не известна');
    assert.equal(salaryCurOf(dec, 99, '2026-12'), null, 'сотрудника нет');
});

// ---- кнопка и окно --------------------------------------------------------------------

test('«Операции»: «Выдать зарплату» — сразу после «⇄ Перевод», того же вида', async () => {
    const root = await opsTab();
    const acts = all(root).filter((n) => n.tagName === 'BUTTON' && n.attrs['data-act']).map((n) => n.attrs['data-act']);
    assert.deepEqual(acts, ['income', 'expense', 'transfer', 'dispense']);
    const btn = byAttr(root, 'data-act', 'dispense');
    assert.equal(btn.className, byAttr(root, 'data-act', 'transfer').className);
    assert.equal(flat(textOf(btn)), 'Выдать зарплату');
});

test('окно: месяц и курс дня загружены; сотрудники месяца, отключённый помечен; никто не выбран — «Выплатить» заперта', async () => {
    const { m } = await openWin();
    assert.equal(m.attrs['data-modal'], 'dispense');
    assert.match(flat(textOf(m)), /^Выдать зарплату/);
    assert.deepEqual(named('payroll_month_get'), [['payroll_month_get', { month: '2026-12' }]]);
    assert.deepEqual(named('fx_rate_for'), [['fx_rate_for', { day: '2026-12-24' }]]);
    const ids = allByAttr(m, 'data-emp').map((n) => n.attrs['data-emp']);
    assert.deepEqual(ids, ['14', '17', '16', '10', '15']);
    assert.ok(byAttr(byAttr(m, 'data-emp', '15'), 'data-inactive', '1'), 'отключённый — «не активен»');
    assert.equal(byAttr(byAttr(m, 'data-emp', '10'), 'data-inactive', '1'), undefined);
    assert.match(flat(textOf(byAttr(m, 'data-emp', '10'))), /^Okladov Test Оклад 3 000 000 сум 2 200 000 сум/);
    assert.match(flat(textOf(byAttr(m, 'data-emp', '14'))), /^Dollarov Test Оклад \+ KPI \$500 \$205\.37/);
    assert.equal(leftOf(m, '16'), '—', 'только выплаты, строки месяца нет — «—»');
    // По умолчанию: «Заработная плата», «Касса, сум», текущий месяц, сегодня.
    assert.equal(byAttr(m, 'data-type', 'salary').attrs['aria-pressed'], 'true');
    assert.equal(byAttr(m, 'data-type', 'advance').attrs['aria-pressed'], 'false');
    assert.deepEqual(allByAttr(m, 'data-method').map((n) => [n.attrs['data-method'], flat(textOf(n)), n.attrs['aria-pressed']]), [
        ['cash:UZS', 'Касса, сум', 'true'], ['cash:USD', 'Касса, $', 'false'], ['card:UZS', 'Карта', 'false'], ['bank:UZS', 'Банк', 'false']]);
    assert.equal(byAttr(m, 'data-field', 'month').value, '2026-12');
    const day = byAttr(m, 'data-field', 'day');
    assert.deepEqual([day.value, day.attrs.min, day.attrs.max], ['2026-12-24', '2026-12-01', '2026-12-24']);
    assert.deepEqual(allByAttr(m, 'data-pick').filter((n) => n.checked).length, 0, 'никто не выбран');
    assert.equal(summary(m), 'Сотрудников: 0 | Итого: 0 сум');
    assert.equal(saveBtn(m).disabled, true);
    assert.equal(reason(m), 'Выберите хотя бы одного сотрудника.');
    assert.equal(shown(rate(m)), false, 'выплата в сумах, никто не выбран — курс не нужен');
    assert.equal(shown(byAttr(m, 'data-field', 'same')), false, '«Всем одинаково» — только у аванса');
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick();
    assert.equal(calls.length, 0, 'запертая кнопка ничего не шлёт');
});

test('«Выбрать всех»: все отмечены, снова — никто', async () => {
    const { m } = await openWin();
    const allBox = byAttr(m, 'data-pick', 'all');
    allBox.checked = true; fire(allBox, 'change');
    assert.deepEqual(allByAttr(m, 'data-pick').filter((n) => n.attrs['data-pick'] !== 'all' && n.checked).map((n) => n.attrs['data-pick']),
        ['14', '17', '16', '10', '15']);
    assert.match(summary(m), /^Сотрудников: 5 \|/);
    allBox.checked = false; fire(allBox, 'change');
    assert.equal(allByAttr(m, 'data-pick').filter((n) => n.checked).length, 0);
    pick(m, 10); pick(m, 14); pick(m, 17); pick(m, 16);
    assert.equal(allBox.checked, false, 'выбраны не все — галочка снята');
    pick(m, 15);
    assert.equal(allBox.checked, true, 'выбраны все по одному — галочка стоит');
});

test('«Заработная плата»: «Осталось» в валюте выплаты — та же как есть, сумы→$ и $→сумы вниз до целого', async () => {
    const { m } = await openWin();
    // Касса, сум; курс дня 12 345: $205.37 × 12 345 = 2 535 292,65 → 2 535 292.
    assert.deepEqual(amounts(m), { 14: '2 535 292', 17: '', 16: '', 10: '2 200 000', 15: '400 000' });
    choose(m, 'data-method', 'cash:USD');
    // 2 200 000 ÷ 12 345 = 178,2… → 178; 400 000 ÷ 12 345 = 32,4… → 32; $205.37 → $205.
    assert.deepEqual(amounts(m), { 14: '205', 17: '', 16: '', 10: '178', 15: '32' });
    choose(m, 'data-method', 'bank:UZS');
    assert.deepEqual(amounts(m), { 14: '2 535 292', 17: '', 16: '', 10: '2 200 000', 15: '400 000' });
    // Курс вписан рукой — пересчёт по нему.
    typeIn(rate(m), '12 000');
    assert.equal(flat(amount(m, 14).value), '2 464 440');
    typeIn(rate(m), 'abc');
    assert.equal(amount(m, 14).value, '', 'курса нет — пересчитать нечем');
    assert.equal(flat(amount(m, 10).value), '2 200 000', 'та же валюта — курс не нужен');
});

test('вписанное рукой подстановка не стирает: ни Вид, ни Способ той же валюты, ни Курс, ни Месяц', async () => {
    const { m } = await openWin();
    pick(m, 14);   // оклад в $ — курс виден
    typeIn(amount(m, 10), '1 000 000');
    typeIn(amount(m, 14), '2 000 000');
    choose(m, 'data-method', 'card:UZS');
    choose(m, 'data-method', 'bank:UZS');
    assert.equal(amount(m, 10).value, '1 000 000', 'Касса, сум → Карта → Банк: валюта та же — вписанное на месте');
    assert.equal(amount(m, 14).value, '2 000 000');
    assert.equal(flat(amount(m, 15).value), '400 000', 'не тронутая строка — подстановка');
    typeIn(rate(m), '12 000');
    assert.equal(amount(m, 14).value, '2 000 000', 'курс вписанное не пересчитывает');
    choose(m, 'data-type', 'advance');
    assert.deepEqual(amounts(m), { 14: '2 000 000', 17: '', 16: '', 10: '1 000 000', 15: '' }, 'аванс — пусто, кроме вписанного');
    choose(m, 'data-type', 'salary');
    const month = byAttr(m, 'data-field', 'month');
    month.value = '2026-11'; fire(month, 'change'); await tick();
    assert.equal(amount(m, 10).value, '1 000 000', 'другой месяц — вписанное на месте');
    assert.equal(amount(m, 14).value, '2 000 000');
    // Стёр своё — строка снова под подстановкой.
    typeIn(amount(m, 10), '');
    choose(m, 'data-method', 'cash:UZS');
    assert.equal(flat(amount(m, 10).value), '1 440 000', 'ноябрь: $120 × 12 000');
});

// Число, вписанное для сумов, долларами не становится (и наоборот): «1 500 000» сумов
// при переходе на «Касса, $» было бы $1 500 000.
test('смена валюты выплаты (сумы ↔ $) стирает вписанное рукой и «Всем одинаково»', async () => {
    const { m } = await openWin();
    typeIn(amount(m, 10), '1 500 000');
    typeIn(amount(m, 16), '700 000');
    choose(m, 'data-method', 'cash:USD');
    assert.deepEqual(amounts(m), { 14: '205', 17: '', 16: '', 10: '178', 15: '32' }, 'снова подстановка — в долларах');
    typeIn(amount(m, 10), '150');
    choose(m, 'data-method', 'card:UZS');
    assert.deepEqual(amounts(m), { 14: '2 535 292', 17: '', 16: '', 10: '2 200 000', 15: '400 000' }, '$ → сумы — тоже');
    // Аванс: «Всем одинаково» стирается вместе со строками.
    choose(m, 'data-type', 'advance');
    pick(m, 10); pick(m, 16);
    const same = byAttr(m, 'data-field', 'same');
    typeIn(same, '500 000');
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: 1 000 000 сум');
    choose(m, 'data-method', 'cash:USD');
    assert.equal(same.value, '');
    assert.deepEqual(amounts(m), { 14: '', 17: '', 16: '', 10: '', 15: '' });
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: $0');
    assert.equal(saveBtn(m).disabled, true, 'суммы нет — выплачивать нечего');
    // Обратно в сумы: вписанное в долларах тоже не переходит.
    typeIn(amount(m, 10), '100');
    choose(m, 'data-method', 'bank:UZS');
    assert.equal(amount(m, 10).value, '');
});

test('«Аванс»: пусто; «Всем одинаково» вписывает всем отмеченным, правка строки после — её; итог и число', async () => {
    const { m } = await openWin();
    choose(m, 'data-type', 'advance');
    assert.deepEqual(amounts(m), { 14: '', 17: '', 16: '', 10: '', 15: '' });
    const same = byAttr(m, 'data-field', 'same');
    assert.ok(shown(same), '«Всем одинаково» видно у аванса');
    pick(m, 10); pick(m, 16);
    typeIn(same, '500 000');
    assert.deepEqual(amounts(m), { 14: '', 17: '', 16: '500 000', 10: '500 000', 15: '' }, 'только отмеченным');
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: 1 000 000 сум');
    typeIn(amount(m, 16), '300 000');
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: 800 000 сум');
    choose(m, 'data-type', 'salary');
    assert.equal(amount(m, 10).value, '500 000', 'сумма «Всем одинаково» — вписана человеком: подстановка её не трогает');
    assert.equal(shown(same), false);
    assert.equal(saveBtn(m).disabled, false);
    assert.equal(reason(m), '');
});

test('«Выплатить» заперта с причиной: пустая, нулевая, не число; доллары — только целые', async () => {
    const { m } = await openWin();
    pick(m, 10); pick(m, 16);
    assert.equal(saveBtn(m).disabled, true);
    assert.equal(reason(m), '«Novy Test»: Сумма — число больше нуля, до двух знаков после запятой.');
    for (const v of ['0', 'abc', '10.123']) {
        typeIn(amount(m, 16), v);
        assert.equal(saveBtn(m).disabled, true, v);
    }
    typeIn(amount(m, 16), '150 000,5');
    assert.equal(saveBtn(m).disabled, false);
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: 2 350 000,50 сум');
    choose(m, 'data-method', 'cash:USD');
    typeIn(amount(m, 16), '10.5');
    assert.equal(saveBtn(m).disabled, true);
    assert.equal(reason(m), '«Novy Test»: Доллары — целое число больше нуля.');
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick();
    assert.equal(calls.length, 0);
    typeIn(amount(m, 16), '10');
    assert.equal(saveBtn(m).disabled, false);
    assert.equal(summary(m), 'Сотрудников: 2 | Итого: $188');
    pick(m, 16, false);
    assert.equal(summary(m), 'Сотрудников: 1 | Итого: $178', 'снятая галочка — не в итоге');
});

test('«Курс»: сумы сумовым окладам — нет; оклад в $ среди отмеченных или выплата в $ — есть, с подсказкой', async () => {
    const { m } = await openWin();
    pick(m, 10); pick(m, 16);
    assert.equal(shown(rate(m)), false, 'сумы сумовым окладам — курс не нужен');
    assert.equal(shown(rateHint(m)), false);
    pick(m, 14);
    assert.ok(shown(rate(m)), 'у отмеченного оклад в $');
    assert.equal(flat(textOf(rateHint(m))), 'Курс нужен: у кого-то из выбранных оклад в долларах.');
    assert.equal(flat(rate(m).value), '12 345', 'курс дня');
    pick(m, 14, false);
    assert.equal(shown(rate(m)), false);
    choose(m, 'data-method', 'cash:USD');
    assert.ok(shown(rate(m)));
    assert.equal(flat(textOf(rateHint(m))), 'Курс нужен: выплата в долларах.');
    choose(m, 'data-method', 'card:UZS');
    assert.equal(shown(rate(m)), false);
    // Ноябрь: у Okladov строка месяца в $ — курс нужен, хотя карточка в сумах.
    const month = byAttr(m, 'data-field', 'month');
    month.value = '2026-11'; fire(month, 'change'); await tick();
    assert.ok(shown(rate(m)), 'валюта оклада — строки того месяца');
    assert.equal(flat(leftOf(m, '10')), '$120');
    assert.equal(leftOf(m, '14'), 'нет курса');
});

test('курс: смена даты — курс нового дня; вписанный рукой остаётся', async () => {
    const { m } = await openWin();
    choose(m, 'data-method', 'cash:USD');
    const day = byAttr(m, 'data-field', 'day');
    day.value = '2026-12-20'; fire(day, 'change'); await tick();
    assert.deepEqual(named('fx_rate_for').at(-1), ['fx_rate_for', { day: '2026-12-20' }]);
    assert.equal(flat(rate(m).value), '12 500');
    assert.equal(amount(m, 10).value, '176', 'подстановка — по курсу нового дня: 2 200 000 ÷ 12 500');
    typeIn(rate(m), '12 300');
    day.value = '2026-12-24'; fire(day, 'change'); await tick();
    assert.equal(rate(m).value, '12 300');
});

test('Карта и Банк — сумы; проверка, потом запись с точными полями; успех — сообщение, окно закрыто, «Операции» перечитаны', async () => {
    for (const [method, account] of [['card:UZS', 'card'], ['bank:UZS', 'bank']]) {
        const { m } = await openWin();
        choose(m, 'data-method', method);
        pick(m, 10); pick(m, 15);
        calls.length = 0;
        fire(saveBtn(m), 'click'); await tick(); await tick();
        const want = { type: 'salary', account, currency: 'UZS', month: '2026-12', day: '2026-12-24',
            rows: [{ employee_id: 10, amount: 2200000 }, { employee_id: 15, amount: 400000 }] };
        assert.deepEqual([calls[0], noId(calls[1])], [['payroll_payouts_create', { ...want, dry_run: true }], ['payroll_payouts_create', want]], method);
        assert.equal(flat(lastToast()._text), 'Выдано сотрудникам: 2, всего 2 600 000 сум');
        assert.equal(lastToast().dataset.kind, 'ok');
        assert.equal(modal(), undefined, 'окно закрыто');
        assert.deepEqual(calls[2], ['fin_entries_list', {}], '«Операции» перечитаны');
    }
});

test('доллары: курс уходит, когда он виден; аванс в $ — целые', async () => {
    const { m } = await openWin();
    choose(m, 'data-type', 'advance');
    choose(m, 'data-method', 'cash:USD');
    pick(m, 14);
    typeIn(amount(m, 14), '100');
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.deepEqual(noId(calls[1]), ['payroll_payouts_create', { type: 'advance', account: 'cash', currency: 'USD', month: '2026-12',
        day: '2026-12-24', rate: '12 345', rows: [{ employee_id: 14, amount: 100 }] }]);
    assert.equal(lastToast()._text, 'Выдано сотрудникам: 1, всего $100');
});

test('минус в месте: предупреждение и «Выплатить всё равно»; второе нажатие — запись; правка снимает предупреждение', async () => {
    const { m } = await openWin();
    replies.payroll_payouts_create = payReply([{ account: 'cash', currency: 'UZS', balance: -600000 }]);
    pick(m, 10); pick(m, 15);
    const save = saveBtn(m);
    assert.equal(flat(textOf(save)), 'Выплатить');
    calls.length = 0;
    fire(save, 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]), [['payroll_payouts_create', true]]);
    assert.match(flat(textOf(byAttr(m, 'data-warn', '1'))), /^Остаток станет отрицательным: Касса, сум: −600 000 сум$/);
    assert.equal(flat(textOf(save)), 'Выплатить всё равно');
    assert.ok(modal(), 'окно открыто');
    // Правка снимает предупреждение: оно было о других цифрах.
    typeIn(amount(m, 15), '300 000');
    assert.equal(byAttr(m, 'data-warn', '1'), undefined);
    assert.equal(flat(textOf(save)), 'Выплатить');
    calls.length = 0;
    fire(save, 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]), [['payroll_payouts_create', true]], 'снова проверка, не запись');
    fire(save, 'click'); await tick(); await tick();
    assert.deepEqual(noId(calls[1]), ['payroll_payouts_create', { type: 'salary', account: 'cash', currency: 'UZS', month: '2026-12',
        day: '2026-12-24', rows: [{ employee_id: 10, amount: 2200000 }, { employee_id: 15, amount: 300000 }] }]);
    assert.equal(modal(), undefined);
    // И смена способа — тоже правка.
    const w = await openWin();
    replies.payroll_payouts_create = payReply([{ account: 'cash', currency: 'UZS', balance: -600000 }]);
    pick(w.m, 10);
    fire(saveBtn(w.m), 'click'); await tick();
    assert.ok(byAttr(w.m, 'data-warn', '1'));
    choose(w.m, 'data-method', 'card:UZS');
    assert.equal(byAttr(w.m, 'data-warn', '1'), undefined);
    closeModals();
});

test('отказ сервера: переведённый текст, окно и введённое на месте; двойное нажатие — один запрос', async () => {
    const { m } = await openWin();
    pick(m, 10);
    typeIn(amount(m, 10), '1 000');
    replies.payroll_payouts_create = { refuse: '«Okladov Test»: Сумма слишком большая.' };
    hold('payroll_payouts_create');
    calls.length = 0;
    const save = saveBtn(m);
    fire(save, 'click'); await tick();
    assert.equal(save.disabled, true, 'заперта, пока идёт запрос');
    fire(save, 'click'); await tick();
    assert.equal(named('payroll_payouts_create').length, 1, 'второй запрос не ушёл');
    release(); await tick(); await tick();
    assert.equal(lastToast()._text, '«Okladov Test»: Сумма слишком большая.');
    assert.equal(lastToast().dataset.kind, 'fail');
    assert.equal(named('fin_entries_list').length, 0, 'сервер ответил отказом — записи нет, перечитывать нечего');
    assert.equal(save.disabled, false);
    assert.equal(modal(), m, 'окно не закрыто');
    assert.equal(amount(m, 10).value, '1 000');
    assert.equal(byAttr(m, 'data-pick', '10').checked, true);
    closeModals();
});

// Пока идёт проверка или запись, поля окна заперты: на экране — ровно то, что ушло.
test('пока идёт запрос, поля заперты: галочку не поставить, ушло то, что было видно; после ответа — открыты', async () => {
    const { m } = await openWin();
    pick(m, 10);
    hold('payroll_payouts_create');
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick();
    const fields = () => [...allByAttr(m, 'data-pick'), ...allByAttr(m, 'data-amount'), ...allByAttr(m, 'data-type'),
        ...allByAttr(m, 'data-method'), byAttr(m, 'data-field', 'month'), byAttr(m, 'data-field', 'day'), rate(m),
        byAttr(m, 'data-field', 'same')];
    assert.equal(fields().length, 6 + 5 + 2 + 4 + 4);
    for (const f of fields()) assert.equal(f.disabled, true, 'не заперто: ' + JSON.stringify(f.attrs));
    // Даже если «нажать» запертую галочку — выбор не меняется.
    pick(m, 16);
    pick(m, 'all');
    assert.equal(byAttr(m, 'data-pick', '16').checked, false);
    assert.equal(byAttr(m, 'data-pick', 'all').checked, false);
    assert.equal(summary(m), 'Сотрудников: 1 | Итого: 2 200 000 сум');
    release(); await tick(); await tick();
    const sent = named('payroll_payouts_create').map(([, b]) => b.rows);
    assert.deepEqual(sent, [[{ employee_id: 10, amount: 2200000 }], [{ employee_id: 10, amount: 2200000 }]]);
    assert.equal(modal(), undefined);
    // Отказ и предупреждение — поля снова открыты.
    for (const reply of [{ refuse: 'Не сохранилось.' }, payReply([{ account: 'cash', currency: 'UZS', balance: -5 }])]) {
        const w = await openWin();
        pick(w.m, 10);
        replies.payroll_payouts_create = reply;
        fire(saveBtn(w.m), 'click'); await tick(); await tick();
        assert.ok(modal(), 'окно открыто');
        for (const f of [...allByAttr(w.m, 'data-pick'), ...allByAttr(w.m, 'data-amount'), ...allByAttr(w.m, 'data-type'),
            ...allByAttr(w.m, 'data-method'), byAttr(w.m, 'data-field', 'month'), byAttr(w.m, 'data-field', 'day'), rate(w.m),
            byAttr(w.m, 'data-field', 'same')]) {
            assert.equal(f.disabled, false, 'заперто после ответа: ' + JSON.stringify(f.attrs));
        }
        pick(w.m, 16);
        assert.equal(summary(w.m).split(' | ')[0], 'Сотрудников: 2');
        closeModals();
    }
});

test('месяц: опоздавший ответ прежнего месяца не рисуется; пока грузится — «Выплатить» заперта', async () => {
    const { m } = await openWin();
    pick(m, 10);
    assert.equal(saveBtn(m).disabled, false);
    const month = byAttr(m, 'data-field', 'month');
    hold('payroll_month_get', '2026-11');
    month.value = '2026-11'; fire(month, 'change'); await tick();
    assert.equal(saveBtn(m).disabled, true);
    assert.equal(reason(m), 'Загрузка…');
    month.value = '2026-10'; fire(month, 'change'); await tick();
    assert.equal(leftOf(m, '10'), '—', 'октябрь не заполнен');
    release(); await tick(); await tick();
    assert.equal(leftOf(m, '10'), '—', 'ноябрьский ответ опоздал — экран на октябре');
    assert.equal(byAttr(m, 'data-pick', '10').checked, true, 'выбор сохранился');
    assert.equal(amount(m, 10).value, '', 'октябрь не заполнен — подставить нечего');
    calls.length = 0;
    month.value = ''; fire(month, 'change'); await tick();
    assert.equal(calls.length, 0, 'пустой месяц не спрашиваем');
    assert.equal(reason(m), 'Выберите месяц.');
    assert.equal(flat(textOf(byAttr(m, 'data-list', '1'))), 'Выберите месяц.');
    month.value = '2026-10'; fire(month, 'change'); await tick();
    typeIn(amount(m, 10), '700 000');
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.equal(calls[0][1].month, '2026-10');
});

test('месяц не загрузился: текст сервера, «Выплатить» заперта', async () => {
    const { m } = await openWin();
    replies.payroll_month_get = { refuse: 'Этот месяц ещё не наступил.' };
    const month = byAttr(m, 'data-field', 'month');
    month.value = '2027-01'; fire(month, 'change'); await tick();
    assert.equal(flat(textOf(byAttr(m, 'data-list', '1'))), 'Этот месяц ещё не наступил.');
    assert.equal(saveBtn(m).disabled, true);
    assert.equal(reason(m), 'Этот месяц ещё не наступил.');
    closeModals();
});

// ---- по-английски и по-узбекски -------------------------------------------------------

// Окно закрыли, пока шла проверка: человек передумал — выплата не уходит. Закрыли, пока шла
// сама запись: она уже ушла — сообщение и перечитанные «Операции» говорят, что записано.
test('окно закрыли во время проверки — выплаты нет, сообщения нет; во время записи — сообщение и «Операции» перечитаны', async () => {
    const { m } = await openWin();
    pick(m, 10);
    hold('payroll_payouts_create');
    const before = toasts();
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick();
    fire(closeBtn(m), 'click');
    assert.equal(modal(), undefined, 'окно закрыто');
    release(); await tick(); await tick();
    assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [true], 'только проверка, записи нет');
    assert.equal(toasts(), before, 'сообщения нет');
    assert.equal(named('fin_entries_list').length, 0);

    const w = await openWin();
    pick(w.m, 10);
    const pay = payReply();
    replies.payroll_payouts_create = (b) => { if (b.dry_run) hold('payroll_payouts_create'); return pay(b); };
    calls.length = 0;
    fire(saveBtn(w.m), 'click'); await tick();
    assert.equal(realCalls().length, 1, 'запись ушла');
    fire(closeBtn(w.m), 'click');
    release(); await tick(); await tick();
    assert.equal(flat(lastToast()._text), 'Выдано сотрудникам: 1, всего 2 200 000 сум');
    assert.equal(named('fin_entries_list').length, 1, '«Операции» перечитаны');
});

// Номер запроса: ответ потерялся — «Операции» перечитаны (видно, записалось ли), повтор тех
// же выплат — с тем же номером (сервер не заплатит второй раз), правка — новый номер.
test('ответ на запись потерялся: «Операции» перечитаны; повтор — тот же request_id; правка суммы — новый', async () => {
    const { m } = await openWin();
    pick(m, 10);
    const pay = payReply();
    replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : { lost: true });
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.equal(realCalls().length, 1);
    const id1 = realCalls()[0].request_id;
    assert.match(id1, REQ_ID);
    assert.ok(named('payroll_payouts_create').filter(([, b]) => b.dry_run).every(([, b]) => !('request_id' in b)), 'проверке номер не нужен');
    assert.equal(lastToast()._text, LOST, 'не «TypeError: Failed to fetch», а что делать');
    assert.equal(lastToast().dataset.kind, 'fail');
    assert.equal(modal(), m, 'окно на месте');
    assert.equal(named('fin_entries_list').length, 1, '«Операции» перечитаны');
    assert.equal(saveBtn(m).disabled, false);
    // Повтор — тот же номер.
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.equal(realCalls().length, 2);
    assert.equal(realCalls()[1].request_id, id1);
    // Правка суммы — другие выплаты, новый номер.
    typeIn(amount(m, 10), '1 000 000');
    fire(saveBtn(m), 'click'); await tick(); await tick();
    const id2 = realCalls()[2].request_id;
    assert.match(id2, REQ_ID);
    assert.notEqual(id2, id1);
    // Удача — с тем же номером, окно закрыто.
    replies.payroll_payouts_create = pay;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.equal(realCalls()[3].request_id, id2);
    assert.deepEqual({ ...realCalls()[3], request_id: 'x' }, { type: 'salary', account: 'cash', currency: 'UZS', month: '2026-12',
        day: '2026-12-24', rows: [{ employee_id: 10, amount: 1000000 }], request_id: 'x' });
    assert.equal(modal(), undefined);
    // Новое окно — новый номер.
    const w = await openWin();
    pick(w.m, 10);
    fire(saveBtn(w.m), 'click'); await tick(); await tick();
    assert.ok(![id1, id2].includes(realCalls()[0].request_id));
});

const LOST = 'Связь прервалась. Проверьте «Операции»: выплата могла записаться.';

// Ответ сервера с кодом — отказ, 500 или «войдите» — показывается как есть: записи нет,
// номер запроса не держится (следующая попытка — с проверкой и новым номером).
test('ошибка с ответом сервера (400, 500, 401) — его текст; «Операции» не перечитаны; повтор — с проверкой и новым номером', async () => {
    for (const reply of [{ refuse: 'Сумма слишком большая.' }, { refuse: 'RPC failed.', code: 'internal', status: 500 },
        { refuse: 'Login required.', code: 'unauthorized', status: 401 }]) {
        const { m } = await openWin();
        pick(m, 10);
        const pay = payReply();
        replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : reply);
        calls.length = 0;
        fire(saveBtn(m), 'click'); await tick(); await tick();
        assert.equal(lastToast()._text, STRINGS[reply.refuse] ? STRINGS[reply.refuse].ru : reply.refuse, reply.code);
        assert.equal(named('fin_entries_list').length, 0, reply.code);
        assert.equal(named('payroll_month_get').length, 0, reply.code);
        const id1 = realCalls()[0].request_id;
        fire(saveBtn(m), 'click'); await tick(); await tick();
        assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [true, false, true, false], reply.code);
        assert.notEqual(realCalls()[1].request_id, id1, reply.code);
        closeModals();
    }
});

// Ответ потерялся, а повтор получил отказ ДО обработчика выплаты — «войдите» (requireAuth),
// «нет прав» (403 → forbidden), «программа не активирована» (заслон лицензии): этот отказ не
// говорит, записалась ли потерянная выплата. Номер держится — следующий повтор с ним же (и
// без проверки, как всякий повтор потерянной). Отказ самой выплаты (400) — номер отпущен.
test('ответ потерялся, повтор — «войдите» / нет прав / не активирована: номер держится; отказ 400 — новый номер', async () => {
    for (const reply of [{ refuse: 'Login required.', code: 'unauthorized', status: 401 },
        { refuse: 'Раздел «Финансы» вам не выдан.', code: 'forbidden', status: 403 },
        { refuse: 'Срок действия программы истёк. Введите новый код активации.', code: 'license_expired', status: 403 }]) {
        const { m } = await openWin();
        pick(m, 10);
        const pay = payReply();
        replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : { lost: true });
        calls.length = 0;
        fire(saveBtn(m), 'click'); await tick(); await tick();
        const id1 = realCalls()[0].request_id;
        assert.equal(lastToast()._text, LOST, reply.code);
        // Повтор — отказ до обработчика.
        replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : reply);
        fire(saveBtn(m), 'click'); await tick(); await tick();
        assert.equal(realCalls()[1].request_id, id1, reply.code);
        assert.equal(lastToast()._text, STRINGS[reply.refuse] ? STRINGS[reply.refuse].ru : reply.refuse, reply.code);
        assert.equal(modal(), m, 'окно на месте: ' + reply.code);
        // Ещё повтор — тот же номер, без проверки.
        replies.payroll_payouts_create = pay;
        fire(saveBtn(m), 'click'); await tick(); await tick();
        assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [true, false, false, false], reply.code);
        assert.equal(realCalls()[2].request_id, id1, reply.code);
        assert.equal(modal(), undefined, 'удача — окно закрыто: ' + reply.code);
    }
    // Для сравнения: ответ потерялся, повтор — отказ самой выплаты (400): номер отпущен,
    // следующая попытка — с проверкой и новым номером.
    const { m } = await openWin();
    pick(m, 10);
    const pay = payReply();
    replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : { lost: true });
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    const id1 = realCalls()[0].request_id;
    replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : { refuse: 'Сумма слишком большая.' });
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.equal(realCalls()[1].request_id, id1);
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [true, false, false, true, false]);
    assert.notEqual(realCalls()[2].request_id, id1);
    closeModals();
});

// Ответ потерялся: месяц перечитан тоже — прошедшая выплата видна меньшим «Осталось», и
// подставленная сумма это показывает (вписанная рукой — на месте).
test('ответ потерялся — месяц перечитан: выплата, что прошла, видна меньшим «Осталось»', async () => {
    const { m } = await openWin();
    pick(m, 10); pick(m, 16);
    typeIn(amount(m, 16), '100 000');
    const pay = payReply();
    replies.payroll_payouts_create = (b) => (b.dry_run ? pay(b) : { lost: true });
    calls.length = 0;
    // Запись на самом деле прошла: у Okladov «Осталось» стало 0.
    replies.payroll_month_get = (b) => {
        const d = byMonth(b.month);
        Object.assign(d.lines.find((l) => l.employee_id === 10), { paid: 3200000, left: 0 });
        return d;
    };
    fire(saveBtn(m), 'click'); await tick(); await tick(); await tick();
    assert.deepEqual(named('payroll_month_get').map(([, b]) => b.month), ['2026-12'], 'месяц перечитан');
    assert.equal(named('fin_entries_list').length, 1);
    assert.equal(leftOf(m, '10'), '0 сум');
    assert.equal(amount(m, 10).value, '', 'подстановка — по новому «Осталось»');
    assert.equal(amount(m, 16).value, '100 000', 'вписанное рукой — на месте');
    assert.deepEqual([...allByAttr(m, 'data-pick')].filter((n) => n.checked).map((n) => n.attrs['data-pick']), ['16', '10'], 'отмеченные — те же (порядок списка)');
    assert.match(reason(m), /^«Okladov Test»: /);
});

// Повтор после потерянного ответа — те же выплаты с тем же номером сразу, без проверки: если
// запись прошла, проверка увидела бы «минус» от неё же и напугала бы ложным предупреждением.
test('повтор после потерянного ответа — сразу запись с тем же номером, без проверки; другие суммы — снова проверка', async () => {
    const { m } = await openWin();
    pick(m, 10);
    typeIn(amount(m, 10), '1 000 000');
    replies.payroll_payouts_create = (b) => (b.dry_run ? payReply()(b) : { lost: true });
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick(); await tick();
    const id1 = realCalls()[0].request_id;
    // Запись прошла: теперь проверка сказала бы «минус».
    replies.payroll_payouts_create = payReply([{ account: 'cash', currency: 'UZS', balance: -1000000 }]);
    calls.length = 0;
    // Другие суммы — другие выплаты: снова проверка, предупреждение.
    typeIn(amount(m, 10), '900 000');
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [true]);
    assert.ok(byAttr(m, 'data-warn', '1'), 'проверка — с предупреждением');
    // Вернули ту сумму — те же выплаты, что ушли без ответа: сразу запись с тем же номером.
    typeIn(amount(m, 10), '1 000 000');
    assert.equal(byAttr(m, 'data-warn', '1'), undefined);
    calls.length = 0;
    fire(saveBtn(m), 'click'); await tick(); await tick();
    assert.deepEqual(named('payroll_payouts_create').map(([, b]) => !!b.dry_run), [false], 'без проверки');
    assert.equal(realCalls()[0].request_id, id1);
    assert.equal(byAttr(m, 'data-warn', '1'), undefined, 'ложного предупреждения нет');
    assert.equal(modal(), undefined, 'удача — окно закрыто');
});

test('курс нового дня ещё грузится — «Выплатить» заперта: «Загрузка…»; курс не нужен или вписан рукой — не мешает', async () => {
    const { m } = await openWin();
    pick(m, 14);   // оклад в $ — курс нужен
    assert.equal(reason(m), '');
    hold('fx_rate_for');
    const day = byAttr(m, 'data-field', 'day');
    day.value = '2026-12-20'; fire(day, 'change'); await tick();
    assert.equal(reason(m), 'Загрузка…');
    assert.equal(saveBtn(m).disabled, true);
    release(); await tick(); await tick();
    assert.equal(flat(rate(m).value), '12 500');
    assert.equal(reason(m), '');
    assert.equal(saveBtn(m).disabled, false);
    // Сумы сумовому окладу курс не нужен — его загрузка не запирает.
    pick(m, 14, false); pick(m, 10);
    hold('fx_rate_for');
    day.value = '2026-12-21'; fire(day, 'change'); await tick();
    assert.equal(reason(m), '');
    release(); await tick();
    // Вписанный рукой курс — не ждёт курса дня.
    pick(m, 14);
    typeIn(rate(m), '12 000');
    hold('fx_rate_for');
    day.value = '2026-12-22'; fire(day, 'change'); await tick();
    assert.equal(reason(m), '');
    release(); await tick();
});

test('«Аванс»: «Всем одинаково» вписали до галочек — отмеченные потом получают ту же сумму, вписанное своё — нет', async () => {
    const { m } = await openWin();
    choose(m, 'data-type', 'advance');
    const same = byAttr(m, 'data-field', 'same');
    typeIn(same, '300 000');
    assert.deepEqual(amounts(m), { 14: '', 17: '', 16: '', 10: '', 15: '' }, 'никто не отмечен — никому');
    typeIn(amount(m, 17), '50 000');
    pick(m, 'all');
    assert.deepEqual(amounts(m), { 14: '300 000', 17: '50 000', 16: '300 000', 10: '300 000', 15: '300 000' });
    assert.equal(summary(m), 'Сотрудников: 5 | Итого: 1 250 000 сум');
    // По одной галочке — так же.
    const w = await openWin();
    choose(w.m, 'data-type', 'advance');
    typeIn(byAttr(w.m, 'data-field', 'same'), '200 000');
    pick(w.m, 16);
    assert.equal(amount(w.m, 16).value, '200 000');
    // «Всем одинаково» осталось от аванса, а вид — зарплата: подстановка «Осталось», не оно.
    choose(w.m, 'data-type', 'salary');
    pick(w.m, 10);
    assert.equal(flat(amount(w.m, 10).value), '2 200 000');
    closeModals();
});

// Сотрудники месяца и отключённые: Ushedshiy (15) — ещё должны 400 000; 18 — без строки;
// 19 — «Осталось» 0; 20 — «нет курса».
const DEC_GONE = () => {
    const d = DEC();
    d.employees.push(EMP({ id: 18, full_name: 'Zbyvshiy Test', active: false }), EMP({ id: 19, full_name: 'Zproshly Test', active: false }),
        EMP({ id: 20, full_name: 'Znekursov Test', active: false, salary_currency: 'USD' }));
    d.lines.push(line({ employee_id: 19, full_name: 'Zproshly Test', active: false, currency: 'UZS', owed: 100000, paid: 100000, left: 0 }),
        line({ employee_id: 20, full_name: 'Znekursov Test', active: false, currency: 'USD', owed: null, owed_no_rate: true, left: null }));
    return d;
};
test('«Выбрать всех» — работающие и отключённые, кому ещё должны; остальных отключённых — по одному', async () => {
    const { m } = await openWith(DEC_GONE);
    const ticked = () => allByAttr(m, 'data-pick').filter((n) => n.checked).map((n) => n.attrs['data-pick']);
    pick(m, 'all');
    assert.deepEqual(ticked(), ['all', '14', '17', '16', '10', '15']);
    assert.equal(summary(m).split(' | ')[0], 'Сотрудников: 5');
    pick(m, 18);
    assert.deepEqual(ticked(), ['all', '14', '17', '16', '10', '15', '18'], 'отключённого можно отметить самому');
    pick(m, 'all', false);
    assert.deepEqual(ticked(), [], 'снять — снять всех');
    // Отметили всех нужных по одному — «Выбрать всех» отмечено.
    for (const id of [14, 17, 16, 10, 15]) pick(m, id);
    assert.equal(byAttr(m, 'data-pick', 'all').checked, true);
});

test('столбец суммы — с валютой выплаты: «Сумма, сум» / «Сумма, $»', async () => {
    const { m } = await openWin();
    assert.deepEqual(heads(m), ['', 'Сотрудник', 'Оклад', 'Осталось', 'Сумма, сум']);
    choose(m, 'data-method', 'cash:USD');
    assert.equal(heads(m).at(-1), 'Сумма, $');
    choose(m, 'data-method', 'bank:UZS');
    assert.equal(heads(m).at(-1), 'Сумма, сум');
});

test('больше 200 отмеченных — «Выплатить» заперта с причиной', async () => {
    const { m } = await openWith(() => ({ ...OCT(), employees: Array.from({ length: 201 },
        (_, i) => EMP({ id: 1000 + i, full_name: 'Test ' + String(i).padStart(3, '0') })) }));
    choose(m, 'data-type', 'advance');
    typeIn(byAttr(m, 'data-field', 'same'), '1 000');
    pick(m, 'all');
    assert.equal(summary(m), 'Сотрудников: 201 | Итого: 201 000 сум');
    assert.equal(reason(m), 'За один раз — не больше 200 сотрудников.');
    assert.equal(saveBtn(m).disabled, true);
    pick(m, 1200, false);
    assert.equal(reason(m), '');
    assert.equal(saveBtn(m).disabled, false);
});

// Вниз до целого: шум дробей не отнимает целого (2048,2 × 12 345 во float — 25 285 028,999999996),
// а настоящая дробь не округляется вверх (185 185,04 ÷ 12 345,67 = 14,99999… → 14).
test('вниз до целого — шум дробей не отнимает целого, настоящая дробь вверх не идёт; большие суммы тоже', async () => {
    const { m } = await openWith(() => {
        const d = DEC();
        d.lines = [
            line({ employee_id: 14, full_name: 'Dollarov Test', currency: 'USD', fixed_amount: 500, owed: 3000, paid: 951.8, left: 2048.2 }),
            line({ employee_id: 10, full_name: 'Okladov Test', currency: 'UZS', fixed_amount: 3000000, owed: 123456789.99, left: 123456789.99 }),
            line({ employee_id: 16, full_name: 'Novy Test', currency: 'UZS', owed: 185185.05, left: 185185.05 }),
            line({ employee_id: 17, full_name: 'Nolev Test', currency: 'UZS', owed: 185185.04, left: 185185.04 }),
        ];
        return d;
    });
    assert.equal(2048.2 * 12345 < 25285029, true, 'пример взят нарочно: во float чуть меньше целого');
    assert.equal(flat(amount(m, 14).value), '25 285 029');
    assert.equal(flat(amount(m, 10).value), '123 456 789,99', 'та же валюта — как есть');
    choose(m, 'data-method', 'cash:USD');
    assert.equal(amount(m, 10).value, '10000', '123 456 789,99 ÷ 12 345 = 10 000,55 → 10 000');
    typeIn(rate(m), '12 345,67');
    assert.equal(185185.05 / 12345.67 < 15, true, 'пример взят нарочно');
    assert.equal(amount(m, 16).value, '15');
    assert.equal(amount(m, 17).value, '14');
});

test('в месяце нет сотрудников: «Сотрудников нет.», «Выбрать всех» нет, «Выплатить» заперта', async () => {
    const { m } = await openWith(() => ({ ...OCT(), employees: [] }));
    assert.equal(flat(textOf(byAttr(m, 'data-empty', '1'))), 'Сотрудников нет.');
    assert.equal(byAttr(m, 'data-pick', 'all'), undefined);
    assert.equal(reason(m), 'Выберите хотя бы одного сотрудника.');
    assert.equal(saveBtn(m).disabled, true);
});

const CYR = /[А-Яа-яЁё]/;
function russianLeft(root) {
    const out = [];
    for (const n of all(root)) {
        if (n.tagName === 'SVG') continue;
        if (n._text && CYR.test(n._text)) out.push(n._text);
        for (const k of ['title', 'placeholder', 'aria-label', 'alt']) {
            if (n.attrs && n.attrs[k] && CYR.test(n.attrs[k])) out.push(k + '=' + n.attrs[k]);
        }
    }
    return out;
}

for (const code of ['en', 'uz']) {
    test(code + ': окно «Выдать зарплату» — кнопка, поля, список, курс, причина, предупреждение, сообщения — без русских букв', async () => {
        setLang(code);
        try {
            const root = await opsTab();
            assert.equal(flat(textOf(byAttr(root, 'data-act', 'dispense'))), STRINGS['Выдать зарплату'][code]);
            fire(byAttr(root, 'data-act', 'dispense'), 'click'); await tick(); await tick();
            let m = modal();
            assert.deepEqual(russianLeft(m), []);
            assert.equal(reason(m), STRINGS['Выберите хотя бы одного сотрудника.'][code]);
            assert.equal(flat(textOf(saveBtn(m))), STRINGS['Выплатить'][code]);
            pick(m, 14); pick(m, 16);
            assert.ok(shown(rate(m)));
            assert.equal(reason(m), STRINGS['«{person}»: {r}'][code].replace('{person}', 'Novy Test')
                .replace('{r}', STRINGS['Сумма — число больше нуля, до двух знаков после запятой.'][code]));
            assert.deepEqual(russianLeft(m), []);
            assert.equal(heads(m).at(-1), STRINGS['Сумма, сум'][code]);
            choose(m, 'data-type', 'advance');
            choose(m, 'data-method', 'cash:USD');
            assert.equal(heads(m).at(-1), STRINGS['Сумма, $'][code]);
            typeIn(byAttr(m, 'data-field', 'same'), '10');
            assert.deepEqual(russianLeft(m), []);
            replies.payroll_payouts_create = payReply([{ account: 'cash', currency: 'USD', balance: -5 }]);
            fire(saveBtn(m), 'click'); await tick();
            assert.ok(byAttr(m, 'data-warn', '1'));
            assert.equal(flat(textOf(saveBtn(m))), STRINGS['Выплатить всё равно'][code]);
            assert.deepEqual(russianLeft(m), []);
            fire(saveBtn(m), 'click'); await tick(); await tick();
            assert.ok(!CYR.test(lastToast()._text), lastToast()._text);
            assert.equal(flat(lastToast()._text), STRINGS['Выдано сотрудникам: {n}, всего {total}'][code].replace('{n}', '2').replace('{total}', '$20'));
            // Связь прервалась — на языке экрана.
            fire(byAttr(root, 'data-act', 'dispense'), 'click'); await tick(); await tick();
            m = modal();
            pick(m, 10);
            const dryOk = payReply();
            replies.payroll_payouts_create = (b) => (b.dry_run ? dryOk(b) : { lost: true });
            fire(saveBtn(m), 'click'); await tick(); await tick(); await tick();
            assert.equal(lastToast()._text, STRINGS[LOST][code]);
            closeModals();
            // Отказ строки пакета: имя — как пришло, причина — на языке экрана.
            fire(byAttr(root, 'data-act', 'dispense'), 'click'); await tick(); await tick();
            m = modal();
            pick(m, 10);
            replies.payroll_payouts_create = { refuse: '«Okladov Test»: Сумма — число больше нуля.' };
            fire(saveBtn(m), 'click'); await tick();
            assert.equal(lastToast()._text, '«Okladov Test»: ' + STRINGS['Сумма — число больше нуля.'][code]);
            // Месяц не загрузился и грузится.
            replies.payroll_month_get = { refuse: 'Этот месяц ещё не наступил.' };
            const month = byAttr(m, 'data-field', 'month');
            month.value = '2027-01'; fire(month, 'change'); await tick();
            assert.deepEqual(russianLeft(m), []);
            hold('payroll_month_get');
            month.value = '2026-11'; fire(month, 'change'); await tick();
            assert.deepEqual(russianLeft(m), []);
            release(); await tick();
        } finally { setLang('ru'); closeModals(); }
    });
}

test('en: имя сотрудника — как пришло, даже если совпало с ключом словаря; в списке и в причине', async () => {
    assert.ok(STRINGS['Финансист'] && STRINGS['Финансист'].en !== 'Финансист', 'имя-ключ взят нарочно');
    setLang('en');
    try {
        const root = await opsTab();
        replies.payroll_month_get = (b) => {
            const d = byMonth(b.month);
            d.employees = d.employees.map((e) => (e.id === 16 ? { ...e, full_name: 'Финансист' } : e));
            return d;
        };
        fire(byAttr(root, 'data-act', 'dispense'), 'click'); await tick(); await tick();
        const m = modal();
        assert.match(flat(textOf(byAttr(m, 'data-emp', '16'))), /^Финансист /);
        pick(m, 16);
        assert.equal(reason(m), STRINGS['«{person}»: {r}'].en.replace('{person}', 'Финансист')
            .replace('{r}', STRINGS['Сумма — число больше нуля, до двух знаков после запятой.'].en));
    } finally { setLang('ru'); closeModals(); }
});
