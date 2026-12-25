// CASH_DEPOSIT_V1 — окно «Внести» кассира в двух видах: «Прочий приход» (как
// раньше: статья, cash_move) и «Депозит пациента» (пациент необязателен,
// cash_deposit). Список «Депозиты без пациента» с «Прикрепить к пациенту»
// (cash_deposit_attach), строки X-отчёта и плитки, «Отчёт кассира». Заглушка DOM —
// как в till-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    querySelector() { return null; }
    remove() { this.removed = true; }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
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
const printed = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => ({ document: { open() {}, write(h) { printed.push(h); }, close() {} } }),
    dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const PATIENTS = [{ id: 10, mrn: 'MRN-10', full_name: 'Testov Test', phone: '+998900000001' }];
const replies = {};
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const v = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
    if (v && 'refuse' in v) {
        return { ok: false, status: v.status || 400, json: async () => ({ error: { code: 'bad_request', message: v.refuse } }), headers: { getSetCookie: () => [] } };
    }
    let data = v ?? { rows: [] };
    if (name === '/api/db') data = body.table === 'patients' ? PATIENTS : [];
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const desk = await import('../views/cashier-desk.js');
const hub = await import('../views/reports-hub.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && flat(textOf(n)) === t);
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
const shown = (el) => { for (let n = el; n; n = n.parent) if (n.style && n.style.display === 'none') return false; return true; };
// FakeNode без parentNode: видимость поля — по самому полю (.field), его прячут целиком.
const fieldOf = (root, label) => all(root).find((n) => n.className === 'field' && flat(textOf(n.children[0] || {})).replace(/\s*\*$/, '') === label);

const CATS = { in: [{ id: 5, name: 'Спонсорская помощь', internal: false }], out: [{ id: 20, name: 'Хозяйственные товары', internal: false }] };
function openIn() {
    desk.__test_moveModal(mkEl('div'), 'in');
    const root = document.body.children.at(-1);
    return { root, amt: all(root).find((n) => n.tagName === 'INPUT') };
}
async function submit(root, label = 'Внести') {
    calls.length = 0;
    fire(btn(root, label), 'click'); await tick(10);
    return calls;
}
const sent = (list, name) => (list.find(([n]) => n === name) || [])[1];
async function pickPatient(root) {
    const search = all(root).find((n) => n.tagName === 'INPUT' && /Поиск пациента|Search a patient/.test(n.attrs.placeholder || ''));
    assert.ok(search, 'поле поиска пациента');
    search.value = 'Tes';
    fire(search, 'input');
    await tick(650);   // поле поиска ждёт паузу в наборе (ui.js SEARCH_DEBOUNCE_MS)
    const hit = all(root).find((n) => n.tagName === 'BUTTON' && flat(textOf(n)).startsWith('Testov Test'));
    assert.ok(hit, 'пациент найден: ' + flat(textOf(root)));
    fire(hit, 'click');
    return search;
}

test('«Внести»: две кнопки наверху, по умолчанию «Прочий приход» — статья и cash_move, как раньше', async () => {
    desk.__test_tillCategories.set(CATS);
    const { root, amt } = openIn();
    const modes = ['Прочий приход', 'Депозит пациента'].map((t) => btn(root, t));
    assert.ok(modes.every(Boolean), 'кнопки вида');
    const body = all(root).find((n) => n.className === 'modal-body');
    const first = all(body).find((n) => n.tagName === 'BUTTON');
    assert.equal(flat(textOf(first)), 'Прочий приход', 'вид выбирают первым');
    const amtAt = all(body).findIndex((n) => n.tagName === 'INPUT');
    assert.equal(all(body)[amtAt], amt, 'первое поле ввода — сумма');
    assert.ok(all(body).findIndex((n) => n.tagName === 'INPUT' && /Поиск пациента/.test(n.attrs.placeholder || '')) > amtAt, 'поиск пациента — после суммы');
    assert.ok(shown(fieldOf(root, 'Статья')), 'статья видна');
    assert.equal(fieldOf(root, 'Пациент (необязательно)').style.display, 'none', 'пациента в «Прочем приходе» нет');
    // cashier-3 — статья не выбирается сама: кассир выбирает её в списке.
    all(root).find((n) => n.tagName === 'SELECT').value = '5';
    amt.value = '50000';
    const c = await submit(root);
    assert.deepEqual(sent(c, 'cash_move'), { kind: 'in', amount: 50000, currency: 'UZS', note: '', category_id: 5, article: 'Спонсорская помощь' });
    assert.equal(sent(c, 'cash_deposit'), undefined);
});

test('«Изъять» — без выбора вида', () => {
    desk.__test_moveModal(mkEl('div'), 'out');
    const root = document.body.children.at(-1);
    assert.equal(btn(root, 'Прочий приход'), undefined);
    assert.equal(btn(root, 'Депозит пациента'), undefined);
});

test('«Депозит пациента» без пациента: статьи нет, уходит cash_deposit без patient_id', async () => {
    const { root, amt } = openIn();
    fire(btn(root, 'Депозит пациента'), 'click');
    assert.equal(fieldOf(root, 'Статья').style.display, 'none', 'статьи в депозите нет');
    assert.notEqual(fieldOf(root, 'Пациент (необязательно)').style.display, 'none');
    assert.match(flat(textOf(root)), /Без пациента деньги лягут в кассу/);
    amt.value = '300000';
    all(root).filter((n) => n.tagName === 'INPUT').at(-1).value = 'за анализы';   // «Примечание» — последнее поле
    replies.cash_deposit = { movement: { id: 7 } };
    const c = await submit(root);
    assert.deepEqual(sent(c, 'cash_deposit'), { amount: 300000, currency: 'UZS', note: 'за анализы' });
    assert.equal(sent(c, 'cash_move'), undefined);
    assert.equal(lastToast().textContent, 'Депозит без пациента внесён в кассу');
});

test('«Депозит пациента» с пациентом: поиск, выбор, $ целыми — уходит patient_id', async () => {
    const { root, amt } = openIn();
    fire(btn(root, 'Депозит пациента'), 'click');
    const search = await pickPatient(root);
    assert.equal(search.style.display, 'none', 'выбран — поле поиска убрано');
    assert.match(flat(textOf(root)), /Testov Test MRN-10 Убрать/);
    assert.match(flat(textOf(root)), /на депозит пациента/);
    fire(btn(root, '$'), 'click');
    amt.value = '50';
    replies.cash_deposit = { deposit: { id: 3, deposit_number: 'DEP-26-00003' }, invoice: { id: 9 } };
    const c = await submit(root);
    assert.deepEqual(sent(c, 'cash_deposit'), { amount: 50, currency: 'USD', note: '', patient_id: 10 });
    assert.equal(lastToast().textContent, 'Депозит DEP-26-00003 — на балансе пациента');
});

test('«Убрать» пациента — снова без пациента; отказ сервера переведён', async () => {
    const { root, amt } = openIn();
    fire(btn(root, 'Депозит пациента'), 'click');
    await pickPatient(root);
    fire(btn(root, 'Убрать'), 'click');
    assert.ok(!/Testov Test/.test(flat(textOf(root))));
    amt.value = '1000';
    replies.cash_deposit = { refuse: 'Нет курса доллара — депозит в долларах не принять. Курс вписывают в «Финансы → Курс доллара».' };
    const c = await submit(root);
    assert.equal(sent(c, 'cash_deposit').patient_id, undefined);
    await setLang('en');
    try {
        const again = openIn();
        fire(btn(again.root, 'Patient deposit'), 'click');
        again.amt.value = '1000';
        await submit(again.root, 'Add');
        assert.equal(lastToast().textContent, 'No dollar rate — a dollar deposit cannot be taken. The rate is entered in «Finance → Dollar rate».');
    } finally { setLang('ru'); }
});

test('en: оба вида окна «Внести» по-английски', async () => {
    setLang('en');
    try {
        desk.__test_tillCategories.set(CATS);
        const { root } = openIn();
        assert.ok(btn(root, 'Other income') && btn(root, 'Patient deposit') && btn(root, 'Add'));
        fire(btn(root, 'Patient deposit'), 'click');
        const t = flat(textOf(root));
        for (const p of ['Patient (optional)', 'Without a patient the money goes into the till as «Deposit without a patient» — you can attach it to a patient later.']) {
            assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        }
        await pickPatient(root);
        assert.ok(flat(textOf(root)).includes('The money goes to the patient\'s deposit: the invoice and the payment appear in «Payments».'), flat(textOf(root)));
        assert.ok(btn(root, 'Remove'));
    } finally { setLang('ru'); }
});

// ---- «Депозиты без пациента» ------------------------------------------------------------

const UNASSIGNED = [
    { id: 41, shift_id: 2, amount: 20, currency: 'USD', note: '', created_at: '2026-12-24T07:00:00Z', author: 'Kassir Test' },
    { id: 40, shift_id: 2, amount: 300000, currency: 'UZS', note: 'за анализы', created_at: '2026-12-24T06:00:00Z', author: 'Kassir Test' },
];

test('список «Депозиты без пациента»: дата, сумма, валюта, кто принял, примечание; «Прикрепить к пациенту»', async () => {
    desk.__test_state.unassigned = UNASSIGNED;
    const el = mkEl('div');
    desk.__test_paintUnassigned(el, mkEl('div'));
    const rows = all(el).filter((n) => n.tagName === 'TR' && n.children[0].tagName === 'TD');
    assert.equal(rows.length, 2);
    const cells = (r) => r.children.map((c) => flat(textOf(c)));
    assert.deepEqual(cells(rows[0]).slice(1, 5), ['$20', '$', 'Kassir Test', '—']);
    assert.deepEqual(cells(rows[1]).slice(1, 5), ['300 000 сум', 'сум', 'Kassir Test', 'за анализы']);
    assert.equal(cells(rows[1])[5], 'Прикрепить к пациенту');

    // Прикрепить: без пациента — подсказка, ничего не уходит; с пациентом — cash_deposit_attach.
    fire(btn(rows[1], 'Прикрепить к пациенту'), 'click');
    const ov = document.body.children.at(-1);
    assert.match(flat(textOf(ov)), /Прикрепить депозит к пациенту/);
    assert.match(flat(textOf(ov)), /300 000 сум/);
    calls.length = 0;
    fire(btn(ov, 'Прикрепить'), 'click'); await tick(10);
    assert.equal(sent(calls, 'cash_deposit_attach'), undefined);
    assert.equal(lastToast().textContent, 'Выберите пациента.');
    await pickPatient(ov);
    replies.cash_deposit_attach = { refuse: 'Депозит уже прикреплён к пациенту.', status: 409 };
    calls.length = 0;
    fire(btn(ov, 'Прикрепить'), 'click'); await tick(10);
    assert.deepEqual(sent(calls, 'cash_deposit_attach'), { movement_id: 40, patient_id: 10 });
    assert.equal(lastToast().textContent, 'Депозит уже прикреплён к пациенту.');
    replies.cash_deposit_attach = { deposit: { id: 5, deposit_number: 'DEP-26-00005' } };
    fire(btn(ov, 'Прикрепить'), 'click'); await tick(10);
    assert.equal(lastToast().textContent, 'Депозит DEP-26-00005 прикреплён к пациенту');
    assert.ok(ov.removed, 'окно закрыто');

    desk.__test_state.unassigned = [];
    const empty = mkEl('div');
    desk.__test_paintUnassigned(empty, mkEl('div'));
    assert.match(flat(textOf(empty)), /Депозитов без пациента нет\./);
});

// EASYMED_REVIEW final-fix F1 — ошиблись в сумме или деньги отдали назад: «Отменить».
const unassignedRows = () => {
    desk.__test_state.unassigned = UNASSIGNED;
    const el = mkEl('div');
    desk.__test_paintUnassigned(el, mkEl('div'));
    return all(el).filter((n) => n.tagName === 'TR' && n.children[0].tagName === 'TD');
};
const CANCEL_HINT = 'Деньги выйдут из кассы изъятием под статьёй «Депозит без пациента» — это не расход. Ошиблись в сумме — отмените и внесите заново.';

test('«Отменить» депозит без пациента: окно с суммой, причина необязательна; cash_deposit_cancel; отказ — окно открыто', async () => {
    const rows = unassignedRows();
    assert.ok(rows.every((r) => btn(r, 'Отменить') && btn(r, 'Прикрепить к пациенту')), 'в каждой строке обе кнопки');
    fire(btn(rows[1], 'Отменить'), 'click');
    const ov = document.body.children.at(-1);
    const t = flat(textOf(ov));
    for (const p of ['Отменить депозит без пациента', '300 000 сум', 'за анализы', 'Причина (необязательно)', CANCEL_HINT]) {
        assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
    }
    replies.cash_deposit_cancel = { refuse: 'В кассе нет такой суммы — отменить этот депозит нельзя.' };
    calls.length = 0;
    fire(btn(ov, 'Отменить депозит'), 'click'); await tick(10);
    assert.deepEqual(sent(calls, 'cash_deposit_cancel'), { movement_id: 40, note: '' });
    assert.equal(lastToast().textContent, 'В кассе нет такой суммы — отменить этот депозит нельзя.');
    assert.ok(!ov.removed, 'отказ — окно открыто');

    all(ov).find((n) => n.tagName === 'INPUT').value = 'лишний ноль';
    replies.cash_deposit_cancel = { movement: { id: 50 } };
    calls.length = 0;
    fire(btn(ov, 'Отменить депозит'), 'click'); await tick(10);
    assert.deepEqual(sent(calls, 'cash_deposit_cancel'), { movement_id: 40, note: 'лишний ноль' });
    assert.equal(lastToast().textContent, 'Депозит без пациента отменён');
    assert.ok(ov.removed, 'окно закрыто');
});

test('en: «Отменить» депозит без пациента по-английски; отказ сервера переведён', async () => {
    setLang('en');
    try {
        const rows = unassignedRows();
        fire(btn(rows[0], 'Cancel'), 'click');
        const ov = document.body.children.at(-1);
        const t = flat(textOf(ov));
        for (const p of ['Cancel the deposit without a patient', '$20', 'Reason (optional)',
            'The money leaves the till as a withdrawal under the category «Deposit without a patient» — it is not an expense. Wrong amount — cancel it and add it again.']) {
            assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        }
        replies.cash_deposit_cancel = { refuse: 'Депозит без пациента уже отменён.', status: 409 };
        calls.length = 0;
        fire(btn(ov, 'Cancel the deposit'), 'click'); await tick(10);
        assert.deepEqual(sent(calls, 'cash_deposit_cancel'), { movement_id: 41, note: '' });
        assert.equal(lastToast().textContent, 'The deposit without a patient is already cancelled.');
        replies.cash_deposit_cancel = { movement: { id: 51 } };
        fire(btn(ov, 'Cancel the deposit'), 'click'); await tick(10);
        assert.equal(lastToast().textContent, 'Deposit without a patient cancelled');
    } finally { setLang('ru'); }
});

// ---- X-отчёт, плитки ----------------------------------------------------------------------

const REPORT = () => ({
    shift: { id: 3, opened_at: '2026-12-24T08:00:00', opening_float: 50000 },
    totals: { cash: 400000, card: 0, transfer: 0, acquiring: 0, usd: 0, total: 400000, count: 2 },
    // ящик: 50 000 + 400 000 (в т. ч. оплата прикреплённого депозита 100 000)
    //       + внесения 330 000 (300 000 — депозит без пациента) − изъятия 110 000 (100 000 — прикрепление)
    cash_in: 330000, cash_out: 110000, expected_drawer: 670000,
    usd_received: 0, change_uzs: 0, usd_in: 25, usd_out: 0, expected_usd: 25,
    deposits_unassigned: { n: 2, uzs: 300000, usd: 20 }, deposits_attached: { n: 1, uzs: 100000, usd: 0 },
    cashier_name: 'Kassir', payments: [], movements: [],
});
const printRows = (html) => {
    const out = {};
    for (const m of html.matchAll(/<tr><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><\/tr>/g)) out[m[1].replace(/&amp;/g, '&')] = m[2];
    return out;
};
const num = (v) => Number(String(v).split('·')[0].replace(/[^\d-]/g, ''));

test('X-отчёт: «Депозиты без пациента» и «Депозиты прикреплены к пациентам» своими строками; внесения и изъятия без них', async () => {
    replies.shift_report = REPORT();
    desk.__test_xReportModal();
    await tick(); await tick();
    const t = flat(textOf(document.body.children.at(-1)));
    assert.match(t, /Внесения 30 000/);
    assert.match(t, /Депозиты без пациента \(2\) 300 000 · \$20/);
    assert.match(t, /Изъятия 10 000/);
    assert.match(t, /Депозиты прикреплены к пациентам \(1\) 100 000/);
    assert.match(t, /Долларов изъято \/ внесено \$0 \/ \$5/);

    printed.length = 0;
    desk.__test_printReportDoc(REPORT(), false);
    const rows = printRows(printed.join('\n'));
    assert.equal(rows['Депозиты без пациента (2)'].replace(/[\s\u00a0\u202f]+/g, ' '), '300 000 · $20');
    const drawer = num(rows['Старт смены']) + num(rows['Наличные']) - num(rows['Сдача сумами с долларов'])
        + num(rows['Внесения']) + num(rows['Депозиты без пациента (2)'])
        - num(rows['Изъятия']) - num(rows['Депозиты прикреплены к пациентам (1)']);
    assert.equal(drawer, num(rows['Остаток наличных']), 'остаток сходится со строками');
    assert.equal(rows['Долларов изъято / внесено'], '$0 / $5');
});

test('X-отчёт без депозитов: строка «Депозиты без пациента (0)» есть, прикреплённых — нет', async () => {
    replies.shift_report = { ...REPORT(), deposits_unassigned: { n: 0, uzs: 0, usd: 0 }, deposits_attached: { n: 0, uzs: 0, usd: 0 } };
    desk.__test_xReportModal();
    await tick(); await tick();
    const t = flat(textOf(document.body.children.at(-1)));
    assert.match(t, /Депозиты без пациента \(0\) 0/);
    assert.ok(!/прикреплены/.test(t));
});

test('плитки: прикрепление не приход и не расход; депозиты без пациента — строкой под приходом', () => {
    const base = { shift: { opening_float: 0 }, totals: { cash: 400000, card: 0, acquiring: 0, total: 400000, count: 2 },
        cash_in: 330000, cash_out: 110000, change_uzs: 0, expected_drawer: 620000, expected_usd: 0 };
    const el = desk.__test_kpiTiles({ ...base, deposits_unassigned: { n: 2, uzs: 300000, usd: 0 }, deposits_attached: { n: 1, uzs: 100000, usd: 0 } });
    const tile = (label) => flat(textOf(el.children.find((x) => textOf(x).includes(label))));
    assert.match(tile('Приход наличных'), /Приход наличных 630 000 UZS в т\. ч\. депозиты без пациента 300 000/);
    assert.match(tile('Расход наличных'), /Расход наличных 10 000 UZS/);
    const old = desk.__test_kpiTiles(base);   // сервер без новых полей — как раньше
    assert.match(flat(textOf(old.children.find((x) => textOf(x).includes('Приход наличных')))), /730 000/);
    assert.ok(!textOf(old).includes('депозиты без пациента'));
});

// ---- «Отчёт кассира» -------------------------------------------------------------------------

test('«Отчёт кассира»: плитка и таблица «Депозиты без пациента»; ответ без них — как раньше', () => {
    const DATA = (extra = {}) => ({
        kpi: { income: 0, expense: 0, net: 0, income_usd: 0, expense_usd: 0, expense_usd_unrated: 0, ...extra.kpi },
        income: { columns: ['Дата', 'Сумма'], rows: [], total: 0 },
        expense: { columns: ['Дата', 'Сумма'], rows: [], total: 0 },
        ...extra.more,
    });
    const old = mkEl('div');
    hub.__test_renderCashierReport(old, DATA(), '');
    assert.ok(!/Депозиты без пациента/.test(textOf(old)), 'старый сервер — плитки нет');

    const el = mkEl('div');
    hub.__test_renderCashierReport(el, DATA({
        kpi: { unassigned_deposits: { n: 2, uzs: 300000, usd: 20 } },
        more: { unassigned: { columns: ['Дата', 'Сумма', '$', 'Принял', 'Примечание', 'Прикреплён'],
            rows: [['24.12.2026 11:00', '', 20, 'Kassir', '', '—'], ['24.12.2026 10:00', 300000, '', 'Kassir', 'за анализы', 'DEP-26-00005 · Testov Test']],
            total: 300000, usd: 20 } },
    }), '');
    const t = flat(textOf(el));
    assert.match(t, /Депозиты без пациента 300 000 UZS 2 шт\. · \$20/);
    const rows = all(el).filter((n) => n.tagName === 'TR' && n.children.length === 6 && n.children[1].tagName === 'TD');
    assert.equal(rows.length, 2);
    assert.equal(flat(textOf(rows[1].children[5])), 'DEP-26-00005 · Testov Test');

    setLang('en');
    try {
        const en = mkEl('div');
        hub.__test_renderCashierReport(en, DATA({ kpi: { unassigned_deposits: { n: 1, uzs: 5000, usd: 0 } },
            more: { unassigned: { columns: ['Дата', 'Сумма', '$', 'Принял', 'Примечание', 'Прикреплён'], rows: [['24.12.2026', 5000, '', 'Kassir', '', '—']], total: 5000 } } }), '');
        const te = flat(textOf(en));
        for (const p of ['Deposits without a patient', '1 pcs.', 'Received by', 'Attached to']) assert.ok(te.includes(p), 'нет «' + p + '» в: ' + te);
    } finally { setLang('ru'); }
});
