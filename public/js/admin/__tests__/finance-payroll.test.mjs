// PAYROLL_V1 — вкладка «Финансы → Зарплата». Проверяется, ЧТО УХОДИТ НА СЕРВЕР
// и что видит финансист: месяц ‹ ›, «Заполнить», премия / удержание / примечание
// в черновике (одной очередью, перерисовка только строки), «нет курса»,
// «Подтвердить месяц» / «Открыть снова», «+ Выплата», «Отменить» у выплаты,
// «Условия» и «История». Заглушка DOM — как в fx-window.test.mjs; ответы
// сервера — в виде payroll.js (monthView, payrollLogList), проверенного в
// server/services/rpc/payroll.test.js и payroll-log.test.js.
import { test } from 'node:test';
import assert from 'node:assert';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) { this.children.splice(i, 1); c.parentNode = null; } return c; }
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

const calls = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null,
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Переключатели заглушки на один тест; open() возвращает их к обычным.
const opt = { noStart: false, card10: 'UZS', card15: 'UZS' };
const EMPS = () => [
    { id: 14, full_name: 'Долларов Тест', role: 'doctor', active: true, salary_type: 'fix_plus_kpi', salary_fixed: 500,
        salary_currency: 'USD', salary_percent: 0, kpi_links: ['consultations'] },
    { id: 10, full_name: 'Окладов Тест', role: 'nurse', active: true, salary_type: 'fixed', salary_fixed: 3000000,
        salary_currency: opt.card10, salary_percent: 0, kpi_links: [] },
    { id: 15, full_name: 'Ушедший Тест', role: 'doctor', active: false, salary_type: 'percentage', salary_fixed: 0,
        salary_currency: opt.card15, salary_percent: 0, kpi_links: [] },
];
const line = (o) => ({ active: true, filled: true, fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: 0, bonus: 0, deduction: 0,
    note: '', owed_no_rate: false, paid: 0, paid_no_rate: false, ...o });
// Итоги — как у сервера: «Осталось» — сумма положительных остатков, переплата
// отдельно, строки «нет курса» — счётом.
const totalsOf = (lines) => {
    const t = {};
    for (const c of ['UZS', 'USD']) t[c] = { owed: 0, paid: 0, left: 0, overpaid: 0, no_rate_lines: 0 };
    for (const l of lines) {
        const x = t[l.currency];
        if (l.owed != null) x.owed += l.owed;
        if (l.paid != null) x.paid += l.paid;
        if (l.left == null) x.no_rate_lines += 1;
        else if (l.left > 0) x.left += l.left;
        else if (l.left < 0) x.overpaid -= l.left;
    }
    return t;
};
const month = (o) => ({ ...o, totals: totalsOf(o.lines) });
// Декабрь — текущий месяц, черновик, курса нет: строка в $ с сумовыми частями без числа.
const DEC = () => month({
    month: '2026-12', current_month: '2026-12', today: '2026-12-23', prev_month: '2026-11', next_month: null,
    status: 'draft', filled_at: '2026-12-23T08:00:00Z', confirmed_at: null, confirmed_by_name: null,
    rate: null, rate_day: '2026-12-23', rate_from: null, rate_stored: false, no_rate: true,
    start_day: opt.noStart ? null : '2026-01-01',
    lines: [
        line({ employee_id: 14, full_name: 'Долларов Тест', salary_type: 'fix_plus_kpi', currency: 'USD', fixed_amount: 500,
            service_fees_uzs: 60000, owed: null, owed_no_rate: true, left: null }),
        line({ employee_id: 10, full_name: 'Окладов Тест', salary_type: 'fixed', currency: 'UZS', fixed_amount: 3000000,
            bonus: 200000, note: 'за ночные', owed: 3200000, paid: 1000000, left: 2200000 }),
        // Строки нет (только выплаты) — валюта карточки, как у сервера.
        line({ employee_id: 15, full_name: 'Ушедший Тест', active: false, filled: false, salary_type: 'percentage', currency: opt.card15,
            owed: 0, paid: 50000, left: -50000 }),
    ],
    payouts: [
        { id: 7, day: '2026-12-10', employee_id: 10, full_name: 'Окладов Тест', type: 'advance', account: 'cash', currency: 'UZS',
            amount: 1000000, rate: null, note: '' },
        { id: 8, day: '2026-12-05', employee_id: 15, full_name: 'Ушедший Тест', type: 'bonus', account: 'card', currency: 'UZS',
            amount: 50000, rate: 12000, note: 'расчёт' },
        // SALARY_DISPENSE_V1 — из Банка; PAYROLL_F5 — курс у выплат, где есть доллары:
        // сумы человеку с окладом в $ (9) и $ человеку с окладом в сумах (11).
        { id: 9, day: '2026-12-12', employee_id: 14, full_name: 'Долларов Тест', type: 'salary', account: 'bank', currency: 'UZS',
            amount: 600000, rate: 12050, note: '' },
        { id: 11, day: '2026-12-15', employee_id: 10, full_name: 'Окладов Тест', type: 'advance', account: 'cash', currency: 'USD',
            amount: 100, rate: 12050, note: '' },
        // Курс нужен (сумы окладу в $), а его нет — «—», не пусто.
        { id: 12, day: '2026-12-16', employee_id: 14, full_name: 'Долларов Тест', type: 'bonus', account: 'card', currency: 'UZS',
            amount: 30000, rate: null, note: '' },
    ],
    employees: EMPS(),
});
// Ноябрь — подтверждён: курс записан, правок нет.
const NOV = () => month({
    month: '2026-11', current_month: '2026-12', today: '2026-12-23', prev_month: '2026-10', next_month: '2026-12',
    status: 'confirmed', filled_at: '2026-12-01T08:00:00Z', confirmed_at: '2026-12-02T10:00:00Z', confirmed_by_name: 'Финансист Тестов',
    rate: 12000, rate_day: null, rate_from: null, rate_stored: true, no_rate: false, start_day: '2026-01-01',
    lines: [
        line({ employee_id: 14, full_name: 'Долларов Тест', salary_type: 'fix_plus_kpi', currency: 'USD', fixed_amount: 500,
            service_fees_uzs: 60000, owed: 505, paid: 300, left: 205 }),
    ],
    payouts: [],
    employees: EMPS(),
});
// Октябрь — не заполнен; курс на конец месяца взят с более раннего дня.
const OCT = () => month({ ...NOV(), month: '2026-10', prev_month: '2026-09', next_month: '2026-11', status: null, filled_at: null,
    lines: [], payouts: [], rate: 11800, rate_stored: false, rate_day: '2026-10-31', rate_from: '2026-10-28' });
// Сентябрь — только сумы, курса нет: «нет курса» нигде не к чему.
const SEP = () => month({ ...NOV(), month: '2026-09', prev_month: '2026-08', next_month: '2026-10', status: 'draft', filled_at: null,
    confirmed_at: null, confirmed_by_name: null, rate: null, rate_stored: false, rate_day: '2026-09-30', rate_from: null, no_rate: false,
    payouts: [],
    lines: [line({ employee_id: 10, full_name: 'Окладов Тест', salary_type: 'fixed', currency: 'UZS', fixed_amount: 3000000,
        owed: 3000000, left: 3000000 })] });
// Записанные правки строк (как в базе): 'месяц:сотрудник' → поля; open() их стирает.
const edits = {};
const withEdits = (d) => {
    for (const l of d.lines) {
        const e = edits[d.month + ':' + l.employee_id];
        if (!e) continue;
        Object.assign(l, e);
        if (l.owed != null) {
            l.owed = l.fixed_amount + l.service_fees_uzs + l.sales_kpi_uzs + l.bonus - l.deduction;
            l.left = l.owed - l.paid;
        }
    }
    return month(d);
};
const byMonth = (m) => withEdits(m === '2026-11' ? NOV() : m === '2026-10' ? OCT() : m === '2026-09' ? SEP() : DEC());
// Ответ payroll_line_save: месяц с новым значением поля и пересчитанной строкой.
const lineReply = (b) => {
    const e = edits[b.month + ':' + b.employee_id] || (edits[b.month + ':' + b.employee_id] = {});
    for (const k of ['bonus', 'deduction']) if (k in b) e[k] = Number(String(b[k]).replace(/\s/g, '')) || 0;
    if ('note' in b) e.note = b.note;
    return byMonth(b.month);
};

// «История»: журнал как у payrollLogList, страница по 5 (у сервера — 200).
const T = (o) => ({ salary_type: 'fixed', salary_fixed: 3000000, salary_currency: 'UZS', salary_percent: 0, kpi_links: [], ...o });
const FIN = { user_id: 2, user_name: 'Финансист Тестов' };
const ADM = { user_id: 1, user_name: 'Админ Тестов' };
const LOG = () => [
    { id: 10, at: '2026-12-23T09:05:00Z', ...FIN, employee_id: 2, employee_name: 'Финансист Тестов', month: null, action: 'terms',
        before: T(), after: T({ salary_fixed: 3500000 }), self: true },
    { id: 9, at: '2026-12-23T08:30:00Z', ...FIN, employee_id: 10, employee_name: 'Окладов Тест', month: '2026-12', action: 'line',
        before: { bonus: 0, deduction: 0, note: '' }, after: { bonus: 200000, deduction: 0, note: 'за ночные' }, self: false,
        line_currency: 'UZS' },
    { id: 8, at: '2026-12-02T10:00:00Z', ...FIN, employee_id: null, employee_name: null, month: '2026-11', action: 'confirm',
        before: null, after: { rate: 12000, owed: { UZS: 0, USD: 505 } }, self: false },
    { id: 7, at: '2026-12-10T06:00:00Z', ...FIN, employee_id: 10, employee_name: 'Окладов Тест', month: '2026-12', action: 'payout',
        before: null, after: { id: 7, type: 'advance', amount: 1000000, currency: 'UZS', account: 'cash' }, self: false },
    { id: 6, at: '2026-12-01T12:00:00Z', ...ADM, employee_id: 14, employee_name: 'Долларов Тест', month: '2026-11', action: 'void',
        before: { id: 6, type: 'bonus', amount: 50, currency: 'USD', account: 'cash' }, after: { reason: 'ошибка' }, self: false },
    { id: 5, at: '2026-12-01T08:00:00Z', ...FIN, employee_id: null, employee_name: null, month: '2026-12', action: 'fill',
        before: null, after: { lines: 3 }, self: false },
    { id: 4, at: '2026-11-20T08:00:00Z', ...ADM, employee_id: 14, employee_name: 'Долларов Тест', month: null, action: 'card',
        before: T({ salary_currency: 'UZS' }), after: T({ salary_currency: 'USD', salary_fixed: 500 }), self: false },
    // PAYROLL_F5 — правки строки. Новые записи несут валюту каждой стороны (currency):
    // премию в $ обнулили, оклад перевели на сумы и заполнили снова — строка теперь в
    // сумах (line_currency), а запись — в $. В старых записях валюты нет — валюта строки
    // того месяца (line_currency): ноябрьская строка Окладова — в $, хотя карточка в
    // сумах и ноября на экране нет; у октябрьской записи Долларова строки нет — null.
    { id: 3, at: '2026-11-18T08:00:00Z', ...FIN, employee_id: 10, employee_name: 'Окладов Тест', month: '2026-12', action: 'line',
        before: { bonus: 100, deduction: 50, note: '', currency: 'USD' }, after: { bonus: 0, deduction: 0, note: '', currency: 'USD' },
        self: false, line_currency: 'UZS' },
    { id: 2, at: '2026-11-17T08:00:00Z', ...FIN, employee_id: 10, employee_name: 'Окладов Тест', month: '2026-11', action: 'line',
        before: { bonus: 0, deduction: 50, note: '' }, after: { bonus: 0, deduction: 0, note: '' }, self: false, line_currency: 'USD' },
    { id: 1, at: '2026-10-17T08:00:00Z', ...FIN, employee_id: 14, employee_name: 'Долларов Тест', month: '2026-10', action: 'line',
        before: { bonus: 0, deduction: 0, note: '' }, after: { bonus: 7000, deduction: 0, note: '' }, self: false, line_currency: null },
];
const logReply = (b) => {
    const rest = LOG().filter((r) => (!b.employee_id || r.employee_id === b.employee_id) && (!b.before_id || r.id < b.before_id));
    const rows = rest.slice(0, 5);
    return { rows, next_before_id: rest.length > 5 ? rows[4].id : null,
        employees: [{ id: 14, full_name: 'Долларов Тест' }, { id: 10, full_name: 'Окладов Тест' }, { id: 2, full_name: 'Финансист Тестов' }] };
};

const holds = [];
const gates = [];
const hold = (name, month) => holds.push({ name, month });
const release = () => { const g = gates.shift(); if (g) g(); };
const unhold = () => { holds.length = 0; while (gates.length) release(); };
const errors = {};
const setError = (name, message, status = 400) => { if (message) errors[name] = { message, status }; else delete errors[name]; };
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const held = holds.findIndex((x) => x.name === name && (x.month === undefined || x.month === body.month));
    if (held > -1) { holds.splice(held, 1); await new Promise((r) => gates.push(r)); }
    if (errors[name]) {
        const e = errors[name];
        return { ok: false, status: e.status, json: async () => ({ error: { code: 'bad_request', message: e.message } }), headers: { getSetCookie: () => [] } };
    }
    let data = {};
    if (name === 'payroll_month_get') data = byMonth(body.month);
    if (name === 'payroll_fill') data = byMonth(body.month);
    if (name === 'payroll_line_save') data = lineReply(body);
    if (name === 'payroll_confirm') data = { ...DEC(), status: 'confirmed', rate: 12000, rate_stored: true };
    if (name === 'payroll_reopen') data = { ...NOV(), status: 'draft', rate_stored: false, rate_day: '2026-11-30' };
    if (name === 'payroll_payout_create') data = { id: 99, month: body.month };
    if (name === 'payroll_terms_set') data = { employee: { id: body.employee_id } };
    if (name === 'payroll_log_list') data = logReply(body);
    if (name === 'fin_entry_void') data = { voided: 1 };
    if (name === 'fx_rate_for') data = { day: body.day, rate: { day: body.day, buy: 12000, sell: 12110, source: 'ofb' }, stale: false };
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { renderPayroll, serverText } = await import('../views/finance-payroll.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const btn = (root, re) => all(root).find((n) => n.tagName === 'BUTTON' && re.test(flat(textOf(n))));
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);
const allBy = (root, k) => all(root).filter((n) => n.attrs && n.attrs[k] !== undefined);
const rowOf = (root, id) => all(root).find((n) => n.tagName === 'TR' && n.attrs['data-emp'] === String(id));
const inRow = (tr, f) => all(tr).find((n) => n.tagName === 'INPUT' && n.attrs['data-field'] === f);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const click = (el) => fire(el, 'click');
const lastToast = () => [...document.body.children].reverse().find((n) => n.attrs.id === 'toast');
const modal = (kind) => [...document.body.children].reverse().find((n) => n.attrs['data-modal'] === kind);
// Поле формы по подписи: div.field > label + контрол.
const ctl = (root, label) => {
    const f = all(root).find((n) => n.className === 'field' && flat(textOf(n.children[0])) === label);
    return f && f.children[1];
};
const fieldOf = (root, label) => all(root).find((n) => n.className === 'field' && flat(textOf(n.children[0])) === label);
// Момент из базы — местным временем, как на экране.
const two = (n) => String(n).padStart(2, '0');
const local = (iso) => {
    const d = new Date(iso);
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
window.easymed = { state: { user: { id: 2, role: 'finance', extra_roles: [] } } };

async function open(o = {}) {
    Object.assign(opt, { noStart: false, card10: 'UZS', card15: 'UZS' }, o);
    for (const k of Object.keys(edits)) delete edits[k];
    calls.length = 0;
    document.body.children.length = 0;
    const root = mkEl('div');
    await renderPayroll(root);
    return root;
}

test('текущий месяц: заголовок ‹ ›, статус, курс, «Заполнено»; строки с «нет курса»; итоги по валютам; выплаты', async () => {
    const root = await open();
    assert.deepEqual(calls[0], ['payroll_month_get', {}], 'без месяца — текущий');
    assert.equal(flat(textOf(byAttr(root, 'data-month', '2026-12'))), 'Декабрь 2026');
    assert.equal(flat(textOf(byAttr(root, 'data-status', 'draft'))), 'Черновик');
    assert.equal(flat(textOf(byAttr(root, 'data-rate', 'none'))),
        'Курс месяца: нет курса · Заполнено: ' + local('2026-12-23T08:00:00Z'));
    assert.ok(byAttr(root, 'data-filled', '2026-12-23T08:00:00Z'));
    assert.ok(byAttr(root, 'data-nav', 'next').hasAttribute('disabled'), 'дальше текущего не листает');
    assert.ok(!byAttr(root, 'data-nav', 'prev').hasAttribute('disabled'));

    const heads = all(root).filter((n) => n.tagName === 'TH').slice(0, 11).map((n) => flat(textOf(n)));
    assert.deepEqual(heads, ['Сотрудник', 'Валюта', 'Оклад', 'Услуги', 'KPI продаж', 'Премия', 'Удержание', 'Примечание',
        'Начислено', 'Выплачено', 'Осталось']);
    const usd = rowOf(root, 14);
    assert.match(flat(textOf(usd)), /^Долларов Тест \$ \$500 60 000 0 /);
    assert.equal(all(usd).filter((n) => n.attrs['data-no-rate']).length, 2, '«нет курса» в Начислено и Осталось');
    assert.match(flat(textOf(usd)), /нет курса \$0 нет курса$/);
    assert.equal(inRow(rowOf(root, 10), 'bonus').value, '200000');
    assert.equal(inRow(rowOf(root, 10), 'note').value, 'за ночные');
    assert.match(flat(textOf(rowOf(root, 10))), /3 200 000 1 000 000 2 200 000$/);
    assert.equal(byAttr(rowOf(root, 10), 'data-inactive', '1'), undefined);
    const gone = rowOf(root, 15);
    assert.match(flat(textOf(gone)), /^Ушедший Тест · не активен · только выплаты/);
    assert.ok(byAttr(gone, 'data-inactive', '1'), 'не активный — помечен');
    assert.equal(inRow(gone, 'bonus'), undefined, 'строки без «Заполнить» не правятся');
    assert.match(flat(textOf(gone)), /−50 000$/, 'переплата — с минусом');

    // Итого «Осталось» — только положительные остатки; переплата — своей строкой.
    assert.equal(flat(textOf(byAttr(root, 'data-total', 'UZS'))), 'Итого сум 3 200 000 1 050 000 2 200 000');
    assert.equal(flat(textOf(byAttr(root, 'data-overpaid', 'UZS'))), 'Переплачено сум 50 000');
    // Строка «нет курса» в итог не вошла — так и сказано.
    assert.equal(flat(textOf(byAttr(root, 'data-total', 'USD'))), 'Итого $ Итого без строк «нет курса»: 1 $0 $0 $0');
    assert.equal(byAttr(root, 'data-total-note', 'UZS'), undefined);
    assert.equal(byAttr(root, 'data-overpaid', 'USD'), undefined);
    assert.match(flat(textOf(root)), /Нет курса доллара за месяц: впишите курс на вкладке «Курс доллара»\./);

    // PAYROLL_F5 — курс только там, где есть доллары: сумы сумовому окладу — пустая
    // ячейка, даже если сервер записал курс дня (8).
    assert.match(flat(textOf(byAttr(root, 'data-payout', '7'))), /^10\.12\.2026 Окладов Тест Аванс Касса 1 000 000 сум Отменить$/);
    assert.match(flat(textOf(byAttr(root, 'data-payout', '8'))), /^05\.12\.2026 Ушедший Тест Поощрение Карта 50 000 сум расчёт Отменить$/);
    assert.match(flat(textOf(byAttr(root, 'data-payout', '9'))), /^12\.12\.2026 Долларов Тест Заработная плата Банк 600 000 сум 12 050 Отменить$/,
        'из Банка — «Банк»; сумы окладу в $ — с курсом');
    assert.match(flat(textOf(byAttr(root, 'data-payout', '11'))), /^15\.12\.2026 Окладов Тест Аванс Касса \$100 12 050 Отменить$/,
        'выплата в $ — с курсом');
    assert.match(flat(textOf(byAttr(root, 'data-payout', '12'))), /^16\.12\.2026 Долларов Тест Поощрение Карта 30 000 сум — Отменить$/,
        'курс нужен, а его нет — «—»');
    assert.ok(btn(root, /^Заполнить$/));
    assert.ok(btn(root, /^Подтвердить месяц$/));
    assert.equal(btn(root, /^Открыть снова$/), undefined);
    assert.ok(!btn(root, /^\+ Выплата$/).hasAttribute('disabled'));
    assert.equal(byAttr(root, 'data-hint', 'start'), undefined);
});

test('‹ › листают месяцы; подтверждённый: курс записан, кто подтвердил, правок нет, «Открыть снова»; «курс от»', async () => {
    const root = await open();
    calls.length = 0;
    click(byAttr(root, 'data-nav', 'prev')); await tick();
    assert.deepEqual(calls, [['payroll_month_get', { month: '2026-11' }]]);
    assert.equal(flat(textOf(byAttr(root, 'data-month', '2026-11'))), 'Ноябрь 2026');
    assert.equal(flat(textOf(byAttr(root, 'data-status', 'confirmed'))), 'Подтверждён');
    assert.equal(flat(textOf(byAttr(root, 'data-rate', '12000'))),
        'Курс месяца: 12 000 сум за $1 — записан при подтверждении · Подтвердил: Финансист Тестов, 02.12.2026 · Заполнено: '
        + local('2026-12-01T08:00:00Z'));
    assert.equal(all(root).filter((n) => n.tagName === 'INPUT').length, 0, 'в подтверждённом месяце править нечего');
    assert.match(flat(textOf(rowOf(root, 14))), /\$505 \$300 \$205$/);
    assert.equal(btn(root, /^Заполнить$/), undefined);
    assert.equal(btn(root, /^Подтвердить месяц$/), undefined);
    assert.ok(btn(root, /^\+ Выплата$/), 'выплата — в любом месяце');

    calls.length = 0;
    click(btn(root, /^Открыть снова$/)); await tick();
    assert.deepEqual(calls, [['payroll_reopen', { month: '2026-11' }]]);
    assert.equal(flat(textOf(byAttr(root, 'data-status', 'draft'))), 'Черновик');
    assert.equal(lastToast()._text, 'Месяц снова открыт');

    click(byAttr(root, 'data-nav', 'prev')); await tick();
    assert.equal(flat(textOf(byAttr(root, 'data-status', 'none'))), 'Не заполнен');
    // Курс на 31.10 взят с 28.10 — сказано, откуда он.
    assert.equal(flat(textOf(byAttr(root, 'data-rate', '11800'))), 'Курс месяца: 11 800 сум за $1 (на 31.10.2026) · курс от 28.10.2026');
    assert.ok(byAttr(root, 'data-rate-from', '2026-10-28'));
    assert.match(flat(textOf(root)), /Строк нет — нажмите «Заполнить»\./);
    assert.equal(btn(root, /^Подтвердить месяц$/), undefined, 'незаполненный не подтвердить');
});

test('месяц только в сумах без курса: ни «нет курса», ни строки курса', async () => {
    const root = await open();
    for (let i = 0; i < 3; i++) { click(byAttr(root, 'data-nav', 'prev')); await tick(); }
    assert.equal(flat(textOf(byAttr(root, 'data-month', '2026-09'))), 'Сентябрь 2026');
    assert.equal(allBy(root, 'data-rate').length, 0, 'строки курса нет');
    assert.doesNotMatch(flat(textOf(root)), /нет курса/i);
    assert.equal(flat(textOf(byAttr(root, 'data-total', 'UZS'))), 'Итого сум 3 000 000 0 3 000 000');
    assert.equal(byAttr(root, 'data-total', 'USD'), undefined, 'итога в $ нет — строк в $ нет');
});

test('«Заполнить» и «Подтвердить месяц»', async () => {
    const root = await open();
    calls.length = 0;
    click(btn(root, /^Заполнить$/)); await tick();
    assert.deepEqual(calls, [['payroll_fill', { month: '2026-12' }]]);
    assert.equal(lastToast()._text, 'Месяц заполнен');
    assert.equal(lastToast().dataset.kind, 'ok');

    calls.length = 0;
    click(btn(root, /^Подтвердить месяц$/)); await tick();
    assert.deepEqual(calls, [['payroll_confirm', { month: '2026-12' }]]);
    assert.equal(lastToast()._text, 'Месяц подтверждён');
    assert.ok(btn(root, /^Открыть снова$/));
});

test('отказ сервера — его текстом, экран тот же; пока идёт действие, кнопки заперты', async () => {
    const root = await open();
    setError('payroll_confirm', 'Нет курса доллара за месяц.');
    try {
        click(btn(root, /^Подтвердить месяц$/)); await tick();
        assert.equal(lastToast()._text, 'Нет курса доллара за месяц.');
        assert.equal(lastToast().dataset.kind, 'fail');
        assert.equal(flat(textOf(byAttr(root, 'data-status', 'draft'))), 'Черновик');
    } finally { setError('payroll_confirm'); }

    // Начисления поменялись после «Заполнить» — подтверждение отказано (409).
    setError('payroll_confirm', 'Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.', 409);
    try {
        click(btn(root, /^Подтвердить месяц$/)); await tick();
        assert.equal(lastToast()._text, 'Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.');
        assert.equal(flat(textOf(byAttr(root, 'data-status', 'draft'))), 'Черновик');
    } finally { setError('payroll_confirm'); }

    // Валюта оклада сменилась, а премия введена — «Заполнить» отказан, имена в тексте.
    const switched = 'Валюта оклада изменилась у: Долларов Тест, Окладов Тест — Премия и Удержание введены в старой валюте. '
        + 'Обнулите их и нажмите «Заполнить» снова.';
    setError('payroll_fill', switched);
    try {
        click(btn(root, /^Заполнить$/)); await tick();
        assert.equal(lastToast()._text, switched);
        assert.equal(serverText(switched), switched, 'по-русски шаблон даёт тот же текст');
        assert.equal(inRow(rowOf(root, 10), 'bonus').value, '200000', 'экран тот же');
    } finally { setError('payroll_fill'); }

    hold('payroll_fill');
    try {
        click(btn(root, /^Заполнить$/)); await tick();
        assert.equal(btn(root, /^Подтвердить месяц$/).disabled, true);
        calls.length = 0;
        click(btn(root, /^Подтвердить месяц$/)); await tick();
        assert.deepEqual(calls, [], 'второе действие, пока первое не ответило, не уходит');
        release(); await tick();
        assert.equal(btn(root, /^Подтвердить месяц$/).disabled, false);
    } finally { unhold(); }
});

test('опоздавший ответ листания не перерисует месяц, на котором сделано действие', async () => {
    const root = await open();
    hold('payroll_month_get', '2026-11');
    try {
        click(byAttr(root, 'data-nav', 'prev')); await tick();
        click(btn(root, /^Заполнить$/)); await tick();
        release(); await tick();
        assert.equal(flat(textOf(byAttr(root, 'data-month', '2026-12'))), 'Декабрь 2026');
    } finally { unhold(); }
});

test('премия, удержание, примечание: payroll_line_save по одному полю; перерисована только эта строка', async () => {
    const root = await open();
    const row10 = rowOf(root, 10);
    const ded14 = inRow(rowOf(root, 14), 'deduction');
    ded14.value = '5';   // человек пишет в другой строке и ещё не ушёл из поля
    calls.length = 0;
    const bonus = inRow(row10, 'bonus');
    bonus.value = '250 000';
    fire(bonus, 'change'); await tick();
    assert.deepEqual(calls, [['payroll_line_save', { month: '2026-12', employee_id: 10, bonus: '250 000' }]], 'месяц не перечитан');
    assert.equal(rowOf(root, 10), row10, 'строка та же');
    assert.equal(bonus.value, '250000', 'в поле — записанное');
    assert.match(flat(textOf(row10)), /3 250 000 1 000 000 2 250 000$/, 'суммы строки — из ответа');
    assert.equal(flat(textOf(byAttr(root, 'data-total', 'UZS'))), 'Итого сум 3 250 000 1 050 000 2 250 000');
    assert.equal(inRow(rowOf(root, 14), 'deduction'), ded14, 'чужое поле не пересоздано');
    assert.equal(ded14.value, '5', 'и не тронуто');

    calls.length = 0;
    ded14.value = '  ';
    fire(ded14, 'change'); await tick();
    assert.deepEqual(calls[0], ['payroll_line_save', { month: '2026-12', employee_id: 14, deduction: 0 }], 'пусто — ноль');

    calls.length = 0;
    const note = inRow(row10, 'note');
    note.value = ' аванс удержан ';
    fire(note, 'change'); await tick();
    assert.deepEqual(calls[0], ['payroll_line_save', { month: '2026-12', employee_id: 10, note: 'аванс удержан' }]);
    assert.equal(note.value, 'аванс удержан');

    setError('payroll_line_save', 'Премия и удержание — число от 0, не больше двух знаков после запятой.');
    try {
        calls.length = 0;
        bonus.value = '-5';
        fire(bonus, 'change'); await tick();
        assert.equal(lastToast()._text, 'Премия и удержание — число от 0, не больше двух знаков после запятой.');
        assert.deepEqual(calls.map((c) => c[0]), ['payroll_line_save'], 'отказ месяц не перечитывает');
        assert.equal(bonus.value, '250000', 'в поле снова записанное');
        assert.equal(rowOf(root, 10), row10);
    } finally { setError('payroll_line_save'); }
});

test('правки строк идут очередью: ни одна не теряется, и за «Заполнить» тоже', async () => {
    const root = await open();
    hold('payroll_line_save');
    try {
        calls.length = 0;
        const bonus = inRow(rowOf(root, 10), 'bonus');
        bonus.value = '1000';
        fire(bonus, 'change'); await tick();
        const note = inRow(rowOf(root, 10), 'note');
        note.value = 'вторая';
        fire(note, 'change'); await tick();
        assert.deepEqual(calls.map((c) => c[1]), [{ month: '2026-12', employee_id: 10, bonus: '1000' }], 'вторая ждёт первую');
        release(); await tick(); await tick();
        assert.deepEqual(calls.map((c) => c[1]), [{ month: '2026-12', employee_id: 10, bonus: '1000' },
            { month: '2026-12', employee_id: 10, note: 'вторая' }]);
    } finally { unhold(); }

    hold('payroll_fill');
    try {
        calls.length = 0;
        click(btn(root, /^Заполнить$/)); await tick();
        const bonus = inRow(rowOf(root, 10), 'bonus');
        bonus.value = '300000';
        fire(bonus, 'change'); await tick();
        assert.deepEqual(calls.map((c) => c[0]), ['payroll_fill'], 'правка ждёт «Заполнить»');
        release(); await tick(); await tick();
        assert.deepEqual(calls, [['payroll_fill', { month: '2026-12' }],
            ['payroll_line_save', { month: '2026-12', employee_id: 10, bonus: '300000' }]]);
        assert.equal(inRow(rowOf(root, 10), 'bonus').value, '300000', 'после «Заполнить» правка на экране');
    } finally { unhold(); }
});

test('«+ Выплата»: сотрудник, месяц, тип, Касса/Карта/Банк, валюта, сумма, дата; курс — только когда нужен', async () => {
    const root = await open();
    calls.length = 0;
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m = modal('payout');
    assert.ok(m, 'форма открыта');
    assert.deepEqual(calls, [['fx_rate_for', { day: '2026-12-23' }]], 'курс дня — подсказкой');
    const emp = ctl(m, 'Сотрудник');
    const opts = emp.children.map((o) => [o.attrs.value, flat(textOf(o))]);
    assert.deepEqual(opts, [['', '—'], ['14', 'Долларов Тест'], ['10', 'Окладов Тест'], ['15', 'Ушедший Тест — не активен']]);
    assert.equal(ctl(m, 'Месяц').value, '2026-12');
    assert.equal(ctl(m, 'Месяц').attrs.max, '2026-12');
    assert.equal(ctl(m, 'Дата').value, '2026-12-23');
    assert.deepEqual(ctl(m, 'Тип выплаты').children.map((o) => flat(textOf(o))), ['Аванс', 'Заработная плата', 'Поощрение']);
    assert.deepEqual(ctl(m, 'Откуда').children.map((o) => [o.attrs.value, flat(textOf(o))]),
        [['cash', 'Касса'], ['card', 'Карта'], ['bank', 'Банк']]);

    // Без сотрудника — не уходит.
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls, []);
    assert.equal(lastToast()._text, 'Выберите сотрудника.');

    // Оклад в сумах, выплата в сумах — курса нет в форме и в запросе.
    emp.value = '10'; fire(emp, 'change');
    assert.equal(fieldOf(m, 'Курс').style.display, 'none');
    // PAYROLL_F5 — доллары сумовому окладу: курс нужен; снова сумы — поле прячется.
    ctl(m, 'Валюта').value = 'USD'; fire(ctl(m, 'Валюта'), 'change');
    assert.equal(fieldOf(m, 'Курс').style.display, '', 'выплата в $ — нужен курс');
    ctl(m, 'Валюта').value = 'UZS'; fire(ctl(m, 'Валюта'), 'change');
    assert.equal(fieldOf(m, 'Курс').style.display, 'none');
    ctl(m, 'Тип выплаты').value = 'salary';
    ctl(m, 'Сумма').value = ' 1 500 000 ';
    ctl(m, 'Примечание').value = 'за декабрь';
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls, [
        ['payroll_payout_create', { employee_id: 10, month: '2026-12', type: 'salary', account: 'cash', currency: 'UZS',
            amount: '1 500 000', day: '2026-12-23', note: 'за декабрь' }],
        ['payroll_month_get', { month: '2026-12' }],
    ]);
    assert.equal(lastToast()._text, 'Выплата записана');
    assert.equal(modal('payout'), undefined, 'форма закрыта');
});

test('«+ Выплата» в $ сотруднику с окладом в $: курс дня подставлен, уходит с выплатой; Карта — только сумы', async () => {
    const root = await open();
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m = modal('payout');
    const rateField = fieldOf(m, 'Курс');
    ctl(m, 'Сотрудник').value = '14'; fire(ctl(m, 'Сотрудник'), 'change');
    assert.equal(rateField.style.display, '', 'сумы человеку с окладом в $ — нужен курс');
    assert.equal(flat(ctl(m, 'Курс').value), '12 000');

    ctl(m, 'Валюта').value = 'USD'; fire(ctl(m, 'Валюта'), 'change');
    ctl(m, 'Откуда').value = 'card'; fire(ctl(m, 'Откуда'), 'change');
    assert.equal(ctl(m, 'Валюта').value, 'UZS', 'доллары — только в Кассе');
    assert.equal(ctl(m, 'Валюта').disabled, true);
    ctl(m, 'Откуда').value = 'cash'; fire(ctl(m, 'Откуда'), 'change');
    assert.equal(ctl(m, 'Валюта').disabled, false);
    // SALARY_DISPENSE_V1 — Банк, как Карта: только сумы; курс остаётся — оклад в $.
    ctl(m, 'Валюта').value = 'USD'; fire(ctl(m, 'Валюта'), 'change');
    ctl(m, 'Откуда').value = 'bank'; fire(ctl(m, 'Откуда'), 'change');
    assert.equal(ctl(m, 'Валюта').value, 'UZS', 'из Банка — только сумы');
    assert.equal(ctl(m, 'Валюта').disabled, true);
    assert.equal(rateField.style.display, '', 'сумы окладу в $ — курс нужен и из Банка');
    ctl(m, 'Откуда').value = 'cash'; fire(ctl(m, 'Откуда'), 'change');
    assert.equal(ctl(m, 'Валюта').disabled, false);
    ctl(m, 'Валюта').value = 'USD'; fire(ctl(m, 'Валюта'), 'change');
    ctl(m, 'Месяц').value = '2026-11'; fire(ctl(m, 'Месяц'), 'change');
    ctl(m, 'Сумма').value = '200';
    ctl(m, 'Курс').value = '12 050'; fire(ctl(m, 'Курс'), 'input');
    ctl(m, 'Дата').value = '2026-12-20'; fire(ctl(m, 'Дата'), 'change'); await tick();
    assert.equal(ctl(m, 'Курс').value, '12 050', 'вписанный рукой курс подсказка не трогает');

    setError('payroll_payout_create', 'Нужен курс доллара: укажите его.');
    try {
        calls.length = 0;
        click(byAttr(m, 'data-save', '1')); await tick();
        assert.deepEqual(calls, [['payroll_payout_create', { employee_id: 14, month: '2026-11', type: 'advance', account: 'cash',
            currency: 'USD', amount: '200', day: '2026-12-20', note: '', rate: '12 050' }]]);
        assert.equal(lastToast()._text, 'Нужен курс доллара: укажите его.');
        assert.ok(modal('payout'), 'при отказе форма остаётся');
    } finally { setError('payroll_payout_create'); }
});

test('«+ Выплата» из Банка: account bank, сумы; сумовому окладу курса нет ни в форме, ни в запросе', async () => {
    const root = await open();
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m = modal('payout');
    ctl(m, 'Сотрудник').value = '10'; fire(ctl(m, 'Сотрудник'), 'change');
    ctl(m, 'Откуда').value = 'bank'; fire(ctl(m, 'Откуда'), 'change');
    assert.equal(ctl(m, 'Валюта').disabled, true);
    assert.equal(fieldOf(m, 'Курс').style.display, 'none');
    ctl(m, 'Тип выплаты').value = 'salary';
    ctl(m, 'Сумма').value = '2 000 000';
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls[0], ['payroll_payout_create', { employee_id: 10, month: '2026-12', type: 'salary', account: 'bank',
        currency: 'UZS', amount: '2 000 000', day: '2026-12-23', note: '' }]);
    assert.equal(lastToast()._text, 'Выплата записана');
});

test('«+ Выплата»: валюта оклада — из строки месяца, как у сервера; месяц — тот, что на экране', async () => {
    // Карточку перевели на $ после «Заполнить»: декабрьская строка — в сумах.
    const root = await open({ card10: 'USD', card15: 'USD' });
    // PAYROLL_F5 — и в таблице выплат: валюта оклада — строки месяца (сумы), курса нет;
    // у кого строки нет (только выплаты) — валюта карточки ($): курс есть.
    assert.match(flat(textOf(byAttr(root, 'data-payout', '7'))), /^10\.12\.2026 Окладов Тест Аванс Касса 1 000 000 сум Отменить$/);
    assert.match(flat(textOf(byAttr(root, 'data-payout', '8'))), /^05\.12\.2026 Ушедший Тест Поощрение Карта 50 000 сум 12 000 расчёт Отменить$/);
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m = modal('payout');
    const rateField = fieldOf(m, 'Курс');
    ctl(m, 'Сотрудник').value = '10'; fire(ctl(m, 'Сотрудник'), 'change');
    assert.equal(rateField.style.display, 'none', 'декабрь заполнен в сумах — сумам курс не нужен');
    ctl(m, 'Месяц').value = '2026-11'; fire(ctl(m, 'Месяц'), 'change');
    assert.equal(rateField.style.display, '', 'ноября на экране нет — валюта оклада экрану неизвестна: курс показан');
    ctl(m, 'Сумма').value = '100000';
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.equal(calls[0][1].rate, '12 000', 'курс уходит с выплатой');

    // На подтверждённом ноябре форма открывается на ноябре.
    click(byAttr(root, 'data-nav', 'prev')); await tick();
    click(btn(root, /^\+ Выплата$/)); await tick();
    assert.equal(ctl(modal('payout'), 'Месяц').value, '2026-11');
    assert.equal(ctl(modal('payout'), 'Месяц').attrs.max, '2026-12');
});

// PAYROLL_F5 — месяц окна не тот, что на экране: строк того месяца экран не знает, и
// валюта оклада неизвестна (у сервера — строка того месяца или карточка). Поле курса
// показано с курсом дня, и курс уходит: сервер решит, нужен ли он. Подсказка «Курс
// нужен» — только когда он нужен наверняка.
test('«+ Выплата» за месяц не на экране: валюта оклада неизвестна — курс показан и уходит, подсказки «нужен» нет', async () => {
    const root = await open();   // карточка Окладова — в сумах
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m = modal('payout');
    const rateField = fieldOf(m, 'Курс');
    const hint = all(m).find((n) => n.className === 'muted' && /^Курс нужен/.test(flat(textOf(n))));
    assert.equal(rateField.style.display, 'none', 'сотрудник не выбран — решать нечего');
    ctl(m, 'Сотрудник').value = '10'; fire(ctl(m, 'Сотрудник'), 'change');
    assert.equal(rateField.style.display, 'none', 'декабрь на экране, сумы сумовому окладу — курса нет');
    assert.equal(hint.style.display, 'none');
    ctl(m, 'Месяц').value = '2026-11'; fire(ctl(m, 'Месяц'), 'change');
    assert.equal(rateField.style.display, '', 'ноябрь — валюта оклада неизвестна');
    assert.equal(hint.style.display, 'none', 'нужен ли курс — не известно, «Курс нужен» не говорим');
    ctl(m, 'Сумма').value = '100000';
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls[0], ['payroll_payout_create', { employee_id: 10, month: '2026-11', type: 'advance', account: 'cash',
        currency: 'UZS', amount: '100000', day: '2026-12-23', note: '', rate: '12 000' }]);
    // Выплата в $ — курс нужен наверняка: и поле, и подсказка.
    click(btn(root, /^\+ Выплата$/)); await tick();
    const m2 = modal('payout');
    ctl(m2, 'Сотрудник').value = '10'; fire(ctl(m2, 'Сотрудник'), 'change');
    ctl(m2, 'Валюта').value = 'USD'; fire(ctl(m2, 'Валюта'), 'change');
    assert.equal(fieldOf(m2, 'Курс').style.display, '');
    assert.equal(all(m2).find((n) => n.className === 'muted' && /^Курс нужен/.test(flat(textOf(n)))).style.display, '');
});

test('без даты начала учёта «+ Выплата» заперта, рядом — где её задать', async () => {
    const root = await open({ noStart: true });
    const b = btn(root, /^\+ Выплата$/);
    assert.ok(b.hasAttribute('disabled'));
    assert.equal(flat(textOf(byAttr(root, 'data-hint', 'start'))), 'Сначала задайте дату начала на вкладке «Остатки денег».');
    click(b); await tick();
    assert.equal(modal('payout'), undefined);
    // Действия месяца не отпирают её.
    click(btn(root, /^Заполнить$/)); await tick();
    assert.ok(btn(root, /^\+ Выплата$/).hasAttribute('disabled'));
});

test('«Отменить» у выплаты: причина обязательна, fin_entry_void, месяц перечитан', async () => {
    const root = await open();
    click(byAttr(root, 'data-void', '7'));
    const m = modal('void');
    assert.ok(m, 'форма отмены открыта');
    assert.match(flat(textOf(m)), /Окладов Тест · Аванс · 1 000 000 сум · 10\.12\.2026/);

    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls, [], 'без причины не уходит');
    assert.equal(lastToast()._text, 'Укажите причину отмены.');

    setError('fin_entry_void', 'Операция уже отменена.');
    try {
        byAttr(m, 'data-reason', '1').value = ' ошибка в сумме ';
        click(byAttr(m, 'data-save', '1')); await tick();
        assert.equal(lastToast()._text, 'Операция уже отменена.');
        assert.ok(modal('void'), 'при отказе форма остаётся');
    } finally { setError('fin_entry_void'); }

    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls, [['fin_entry_void', { id: 7, reason: 'ошибка в сумме' }], ['payroll_month_get', { month: '2026-12' }]]);
    assert.equal(lastToast()._text, 'Выплата отменена');
    assert.equal(modal('void'), undefined, 'форма закрыта');
});

test('«Условия»: пять полей сотрудника, не активный помечен, сохранение — payroll_terms_set', async () => {
    const root = await open();
    click(byAttr(root, 'data-view', 'terms'));
    assert.equal(rowOf(root, 10).tagName, 'TR');
    assert.equal(btn(root, /^Заполнить$/), undefined, 'кнопок ведомости в «Условиях» нет');
    assert.match(flat(textOf(rowOf(root, 14))), /^Долларов Тест Оклад \+ KPI \$500 \$ — Консультации/);
    assert.match(flat(textOf(rowOf(root, 10))), /^Окладов Тест Оклад 3 000 000 сум — —/);
    assert.match(flat(textOf(rowOf(root, 15))), /^Ушедший Тест · не активен Процент от выручки/);

    click(byAttr(root, 'data-edit', '14'));
    const m = modal('terms');
    assert.equal(ctl(m, 'Тип зарплаты').value, 'fix_plus_kpi');
    assert.equal(ctl(m, 'Валюта оклада').value, 'USD');
    assert.equal(ctl(m, 'Оклад').value, '500');
    const ticks = all(m).filter((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox');
    assert.deepEqual(ticks.map((c) => [c.attrs['data-kpi'], !!c.checked]), [['consultations', true], ['services', false],
        ['revenue', false], ['referrals', false], ['lab_tests', false], ['surgeries', false]]);
    ticks[1].checked = true;
    ticks[0].checked = false;
    ctl(m, 'Оклад').value = '600';
    ctl(m, 'Процент (%)').value = '10';
    calls.length = 0;
    click(byAttr(m, 'data-save', '1')); await tick();
    assert.deepEqual(calls, [
        ['payroll_terms_set', { employee_id: 14, salary_type: 'fix_plus_kpi', salary_fixed: '600', salary_currency: 'USD',
            salary_percent: '10', kpi_links: ['services'] }],
        ['payroll_month_get', { month: '2026-12' }],
    ]);
    assert.equal(lastToast()._text, 'Условия сохранены');
    assert.ok(rowOf(root, 14), '«Условия» остаются открытыми после сохранения');
    click(byAttr(root, 'data-view', 'lines'));
    assert.ok(btn(root, /^Заполнить$/));
});

test('«История»: кто, когда, что изменилось; «свою»; новые сверху, «Ещё», фильтр по сотруднику', async () => {
    const root = await open();
    calls.length = 0;
    click(byAttr(root, 'data-view', 'history')); await tick();
    assert.deepEqual(calls, [['payroll_log_list', {}]]);
    assert.equal(btn(root, /^Заполнить$/), undefined, 'кнопок ведомости в «Истории» нет');
    const box = byAttr(root, 'data-history', '1');
    assert.deepEqual(all(box).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n))),
        ['Когда', 'Кто', 'Сотрудник', 'Месяц', 'Что изменилось']);
    const rowText = (id) => flat(textOf(byAttr(box, 'data-log', String(id))));
    assert.deepEqual(allBy(box, 'data-log').map((n) => n.attrs['data-log']), ['10', '9', '8', '7', '6'], 'новые сверху');
    assert.equal(rowText(10), local('2026-12-23T09:05:00Z')
        + ' Финансист Тестов · свою Финансист Тестов — Условия: Оклад: 3 000 000 сум → 3 500 000 сум');
    assert.ok(byAttr(byAttr(box, 'data-log', '10'), 'data-self', '1'), 'правка своей зарплаты помечена');
    assert.equal(byAttr(byAttr(box, 'data-log', '9'), 'data-self', '1'), undefined);
    assert.equal(rowText(9), local('2026-12-23T08:30:00Z')
        + ' Финансист Тестов Окладов Тест Декабрь 2026 Премия: 0 → 200 000 сум; Примечание: — → «за ночные»');
    assert.match(rowText(8), new RegExp(esc(' Финансист Тестов — Ноябрь 2026 Месяц подтверждён: Начислено $505') + '$'));
    assert.match(rowText(7), /Окладов Тест Декабрь 2026 Выплата: Аванс 1 000 000 сум · Касса$/);
    assert.match(rowText(6), /^\S+ \S+ Админ Тестов Долларов Тест Ноябрь 2026 Выплата отменена: Поощрение \$50 · Касса · причина: ошибка$/);

    calls.length = 0;
    click(byAttr(box, 'data-more', '1')); await tick();
    assert.deepEqual(calls, [['payroll_log_list', { before_id: 6 }]]);
    assert.deepEqual(allBy(box, 'data-log').map((n) => n.attrs['data-log']), ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1'], 'дописаны снизу');
    assert.match(rowText(5), /— Декабрь 2026 «Заполнить»: строк — 3$/);
    // Оклад — каждый в своей валюте: до — в сумах, после — в $.
    assert.match(rowText(4), /Админ Тестов Долларов Тест — Карточка сотрудника: Оклад: 3 000 000 сум → \$500; Валюта оклада: сум → \$$/);
    // PAYROLL_F5 — премия и удержание в валюте строки того месяца; ноль — просто «0».
    assert.match(rowText(3), /Окладов Тест Декабрь 2026 Премия: \$100 → 0; Удержание: \$50 → 0$/,
        'записанная валюта правки, а не нынешняя строки (сумы)');
    assert.match(rowText(2), /Окладов Тест Ноябрь 2026 Удержание: \$50 → 0$/, 'старая запись: строка ноября в $, карточка в сумах — $');
    assert.match(rowText(1), /Долларов Тест Октябрь 2026 Премия: 0 → 7 000$/, 'строки нет — без валюты, не по карточке');
    assert.equal(byAttr(box, 'data-more', '1'), undefined, 'больше нет — «Ещё» убрана');

    const filter = byAttr(box, 'data-filter', 'employee');
    assert.deepEqual(filter.children.map((o) => [o.attrs.value, flat(textOf(o))]),
        [['', 'Все сотрудники'], ['14', 'Долларов Тест'], ['10', 'Окладов Тест'], ['2', 'Финансист Тестов']]);
    calls.length = 0;
    filter.value = '10'; fire(filter, 'change'); await tick();
    assert.deepEqual(calls, [['payroll_log_list', { employee_id: 10 }]]);
    assert.deepEqual(allBy(byAttr(root, 'data-history', '1'), 'data-log').map((n) => n.attrs['data-log']), ['9', '7', '3', '2']);

    // Листание месяца «Историю» не закрывает и фильтр не сбрасывает.
    calls.length = 0;
    click(byAttr(root, 'data-nav', 'prev')); await tick();
    assert.deepEqual(calls, [['payroll_month_get', { month: '2026-11' }], ['payroll_log_list', { employee_id: 10 }]]);

    setError('payroll_log_list', 'Раздел «Финансы» вам не выдан.', 403);
    try {
        click(byAttr(root, 'data-view', 'history')); await tick();
        assert.match(flat(textOf(byAttr(root, 'data-history', '1'))), /^Раздел «Финансы» вам не выдан\.$/);
    } finally { setError('payroll_log_list'); }
});

// PAYROLL_F5 — валюта правки строки — только line_currency (строка того месяца), не
// карточка и не месяц на экране: карточку перевели на $ — декабрьская строка всё равно
// в сумах; на ноябрьском экране — те же валюты; строки нет — без валюты.
test('«История»: валюта премии и удержания — строки месяца записи (line_currency), не карточки; строки нет — без валюты', async () => {
    const root = await open({ card10: 'USD' });
    click(byAttr(root, 'data-nav', 'prev')); await tick();
    assert.equal(flat(textOf(byAttr(root, 'data-month', '2026-11'))), 'Ноябрь 2026');
    click(byAttr(root, 'data-view', 'history')); await tick();
    const box = byAttr(root, 'data-history', '1');
    click(byAttr(box, 'data-more', '1')); await tick();
    const rowText = (id) => flat(textOf(byAttr(box, 'data-log', String(id))));
    assert.match(rowText(9), /Декабрь 2026 Премия: 0 → 200 000 сум; Примечание: — → «за ночные»$/, 'декабрьская строка — в сумах');
    assert.match(rowText(3), /Декабрь 2026 Премия: \$100 → 0; Удержание: \$50 → 0$/);
    assert.match(rowText(2), /Ноябрь 2026 Удержание: \$50 → 0$/);
    assert.match(rowText(1), /Октябрь 2026 Премия: 0 → 7 000$/, 'карточка в $, но строки нет — без валюты');
});

test('«История» пуста — так и сказано', async () => {
    const root = await open();
    click(byAttr(root, 'data-view', 'history')); await tick();
    const filter = byAttr(root, 'data-filter', 'employee');
    filter.value = '15'; fire(filter, 'change'); await tick();
    assert.match(flat(textOf(byAttr(root, 'data-history', '1'))), /Записей пока нет\./);
    assert.equal(byAttr(root, 'data-more', '1'), undefined);
});
