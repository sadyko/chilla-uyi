// FIN_LEDGER_V1 — вкладки «Операции», «Остатки денег», «Статьи». Проверяется, ЧТО
// УХОДИТ НА СЕРВЕР и что видит финансист. Заглушка DOM — как в fx-window.test.mjs.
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
    // SALARY_DISPENSE_V1 — в документе ли узел: окно закрыли — его кнопка уже не в документе.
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
globalThis.window = { location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} }, open: () => null };
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

// Ответы по имени RPC: данные, функция от тела или { refuse: 'текст' } (400, как routes/rpc.js).
const calls = [];
const replies = {};
const holds = [];
const gates = [];
const hold = (name) => holds.push(name);
const release = () => { const g = gates.shift(); if (g) g(); };
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    const hi = holds.indexOf(name);
    if (hi > -1) { holds.splice(hi, 1); await new Promise((r) => gates.push(r)); }
    const r = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
    if (r && r.lost) throw new TypeError('Failed to fetch');   // ответа нет: связь оборвалась
    if (r && 'refuse' in r) {
        return { ok: false, status: r.status || 400, json: async () => ({ error: { code: r.code || 'bad_request', message: r.refuse } }), headers: { getSetCookie: () => [] } };
    }
    return { ok: true, json: async () => ({ data: r ?? {} }), headers: { getSetCookie: () => [] } };
};

const { renderFinOps, renderFinBalances, renderFinCategories } = await import('../views/finance-ops.js?v=fin2');
// SALARY_DISPENSE_V1 — суммы и деньги — общие у окон «Операций» (finance-shared.js).
const { parseAmount, money, NO_START: CLIENT_NO_START } = await import('../views/finance-shared.js?v=fin2');
const { requireStart } = await import('../../../../server/services/finance/ledger.js');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const byAttr = (root, k, v) => all(root).find((n) => n.attrs && n.attrs[k] === v);
const allByAttr = (root, k, v) => all(root).filter((n) => n.attrs && n.attrs[k] === v);
const modal = () => document.body.children.filter((n) => n.className === 'modal').at(-1);
const lastToast = () => document.body.children.filter((n) => n.attrs.id === 'toast').at(-1);
const named = (n) => calls.filter(([c]) => c === n);
const closeModals = () => { for (const m of document.body.children.filter((n) => n.className === 'modal')) m.remove(); };

const CATS = [
    { id: 21, name: 'Хозяйственные товары', report_line: 'admin', active: 1, till_in: 0, till_out: 1, system_code: null, internal: 0, note: '' },
    { id: 8, name: 'Прочие поступления', report_line: 'other_income', active: 1, till_in: 1, till_out: 0, system_code: null, internal: 0, note: '' },
    { id: 9, name: 'Торговая выручка', report_line: 'other_income', active: 0, till_in: 0, till_out: 0, system_code: null, internal: 0, note: 'Оплаты пациентов EasyMed записывает сам — не вводите их здесь' },
    { id: 41, name: 'Заработная плата', report_line: 'admin', active: 1, till_in: 0, till_out: 0, system_code: 'payout_salary', internal: 0, note: '' },
    { id: 43, name: 'Инкассация', report_line: 'none', active: 1, till_in: 0, till_out: 1, system_code: 'till_collection', internal: 1, note: '' },
];
const ENTRIES = [
    { id: 5, day: '2026-12-10', account: 'cash', currency: 'UZS', direction: 'out', amount: 150000, kind: 'expense', category_id: 21,
      category_name: 'Хозяйственные товары', counterparty: 'ООО Пример', note: 'мыло', created_by_name: 'Финансист Тестов', voided_at: null, rate: 12000 },
    { id: 4, day: '2026-12-09', account: 'cash', currency: 'USD', direction: 'in', amount: 100, kind: 'transfer', transfer_id: 3, category_name: null,
      created_by_name: 'Финансист Тестов', voided_at: null, rate: 12000 },
    { id: 3, day: '2026-12-09', account: 'cash', currency: 'UZS', direction: 'out', amount: 1210000, kind: 'transfer', transfer_id: 3, category_name: null,
      created_by_name: 'Финансист Тестов', voided_at: null, rate: 12000 },
    { id: 2, day: '2026-12-08', account: 'cash', currency: 'UZS', direction: 'in', amount: 500, kind: 'shift', shift_id: 7, category_name: 'Оплаты пациентов',
      created_by_name: 'Финансист Тестов', voided_at: null },
    { id: 1, day: '2026-12-01', account: 'bank', currency: 'UZS', direction: 'in', amount: 7000000, kind: 'opening', category_name: null,
      created_by_name: 'Финансист Тестов', voided_at: null },
];
const LIST = (b) => ({ start_day: '2026-12-01', today: '2026-12-24', truncated: false,
    entries: b.include_voided ? [{ ...ENTRIES[0], id: 6, voided_at: '2026-12-11T10:00:00Z', void_reason: 'ошибка' }, ...ENTRIES] : ENTRIES });
// FIN_F3 — дата начала учёта: «Операции» спрашивают её раньше списка.
const NO_START = 'Сначала задайте дату начала на вкладке «Остатки денег».';
const OPS_SETTINGS = (o = {}) => ({ start_day: '2026-12-01', today: '2026-12-24', openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 },
    opening_rate: null, start_locked: null, ...o });
function reset() {
    calls.length = 0;
    for (const k of Object.keys(replies)) delete replies[k];
    replies.fin_settings_get = OPS_SETTINGS();
    replies.fin_entries_list = LIST;
    replies.fin_categories_list = { categories: CATS, report_lines: [] };
    replies.fx_rate_for = (b) => ({ day: b.day, rate: { day: b.day, buy: 12000 }, stale: false });
    replies.fin_entry_create = (b) => (b.dry_run ? { dry_run: true, negative: [] } : { entries: [], negative: [] });
    replies.fin_counterparties = { employees: [{ id: 1, full_name: 'Админ Тестов', active: 1 }, { id: 3, full_name: 'Кассир Тестов', active: 0 },
        { id: 2, full_name: 'Финансист Тестов', active: 1 }], suppliers: [{ id: 7, name: 'ООО Тест-Поставка' }] };
    closeModals();
}
// Открыть окно операции и дождаться курса дня и списков контрагентов.
async function openForm(root, act) {
    fire(byAttr(root, 'data-act', act), 'click');
    await tick();
    return modal();
}
const shown = (m, f) => { let n = byAttr(m, 'data-field', f); while (n) { if (n.style && n.style.display === 'none') return false; n = n.parentNode; } return true; };
async function opsTab() {
    reset();
    const root = mkEl('div');
    await renderFinOps(root);
    return root;
}

// ---- чистые помощники ----------------------------------------------------------------------

test('parseAmount: сумы — до двух знаков, доллары — целые; money — с пробелами', () => {
    assert.equal(parseAmount('1 500 000', 'UZS'), 1500000);
    assert.equal(parseAmount('1500,5', 'UZS'), 1500.5);
    assert.equal(parseAmount('10.123', 'UZS'), null);
    assert.equal(parseAmount('0', 'UZS'), null);
    assert.equal(parseAmount('', 'UZS', { zero: true }), 0);
    assert.equal(parseAmount('0', 'USD', { zero: true }), 0);
    assert.equal(parseAmount('10.5', 'USD'), null);
    assert.equal(parseAmount('abc', 'UZS'), null);
    assert.equal(flat(money(1500000, 'UZS')), '1 500 000 сум');
    assert.equal(flat(money(-50000.5, 'UZS')), '−50 000,50 сум');
    assert.equal(money(300, 'USD'), '$300');
});

// ---- «Операции» --------------------------------------------------------------------------

test('операции: список и статьи загружены; свои кнопки; «Отменить» нет у смены и остатка на начало', async () => {
    const root = await opsTab();
    assert.deepEqual(calls.map(([n, b]) => [n, b]), [['fin_settings_get', {}], ['fin_entries_list', {}], ['fin_categories_list', {}]]);
    for (const act of ['income', 'expense', 'transfer']) assert.ok(byAttr(root, 'data-act', act), act);
    const ids = all(root).filter((n) => n.tagName === 'TR' && n.attrs['data-row']).map((n) => n.attrs['data-row']);
    assert.deepEqual(ids, ['5', '4', '3', '2', '1']);
    const voidIn = (id) => !!all(byAttr(root, 'data-row', id)).find((n) => n.attrs['data-act'] === 'void');
    assert.deepEqual(['5', '4', '3', '2', '1'].map(voidIn), [true, true, true, false, false]);
    const t = flat(textOf(byAttr(root, 'data-row', '5')));
    assert.match(t, /10\.12\.2026 Касса, сум Расход Хозяйственные товары −150 000 сум ООО Пример · мыло Финансист Тестов/);
    assert.match(flat(textOf(byAttr(root, 'data-row', '4'))), /\+\$100 по курсу 12 000/);
});

test('операции: фильтры уходят на сервер; отменённые — по галочке, серые с причиной', async () => {
    const root = await opsTab();
    calls.length = 0;
    const place = byAttr(root, 'data-filter', 'place');
    place.value = 'cash:USD'; fire(place, 'change'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_entries_list', { account: 'cash', currency: 'USD' }]);
    assert.equal(named('fin_categories_list').length, 0, 'статьи второй раз не грузятся');
    assert.equal(named('fin_settings_get').length, 0, 'FIN_F3 — дата начала уже есть: второй раз её не спрашиваем');
    const voided = byAttr(root, 'data-filter', 'voided');
    voided.checked = true; fire(voided, 'change'); await tick();
    assert.deepEqual(calls.at(-1), ['fin_entries_list', { account: 'cash', currency: 'USD', include_voided: true }]);
    const row = byAttr(root, 'data-row', '6');
    assert.equal(row.attrs['data-voided'], '1');
    assert.match(flat(textOf(row)), /Отменено: ошибка/);
    // Зачёркнуты сумма и статья; причина отмены читается.
    assert.equal(row.style.textDecoration, undefined);
    const struck = all(row).filter((n) => n.tagName === 'TD' && n.style.textDecoration === 'line-through').map((n) => flat(textOf(n)));
    assert.deepEqual(struck, ['Хозяйственные товары', '−150 000 сум']);
    const reason = all(row).find((n) => n.tagName === 'TD' && /Отменено/.test(textOf(n)));
    assert.notEqual(reason.style.textDecoration, 'line-through');
    assert.ok(!all(row).find((n) => n.attrs['data-act'] === 'void'));
    const kind = byAttr(root, 'data-filter', 'kind');
    const from = byAttr(root, 'data-filter', 'from');
    kind.value = 'expense'; from.value = '2026-12-05'; fire(from, 'change'); await tick();
    assert.deepEqual(calls.at(-1)[1], { account: 'cash', currency: 'USD', kind: 'expense', from: '2026-12-05', include_voided: true });
});

test('«+ Расход»: проверка, потом запись; статьи — только свои активные; курс дня виден и уходит', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'expense');
    assert.ok(shown(m, 'rate'), 'курс виден и у сумов');
    assert.equal(byAttr(m, 'data-field', 'rate').value, '12 000');
    const opts = all(byAttr(m, 'data-field', 'category')).filter((n) => n.tagName === 'OPTION').map((n) => n.attrs.value);
    assert.deepEqual(opts, ['', '21', '8'], 'без системных и отключённых, расходные первыми');
    byAttr(m, 'data-field', 'amount').value = '150 000';
    byAttr(m, 'data-field', 'category').value = '21';
    byAttr(m, 'data-field', 'counterparty').value = 'ООО Пример';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    const want = { kind: 'expense', day: '2026-12-24', account: 'cash', currency: 'UZS', amount: 150000, category_id: 21, rate: '12 000', counterparty: 'ООО Пример' };
    assert.deepEqual(calls.slice(0, 2), [['fin_entry_create', { ...want, dry_run: true }], ['fin_entry_create', want]]);
    assert.equal(lastToast()._text, 'Операция сохранена');
    assert.equal(modal(), undefined, 'окно закрыто');
    assert.deepEqual(calls[2], ['fin_entries_list', {}], 'список перечитан');
});

test('«+ Приход» в долларах: курс дня подставлен, уходит вписанный', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'income');
    assert.deepEqual(all(byAttr(m, 'data-field', 'category')).filter((n) => n.tagName === 'OPTION').map((n) => n.attrs.value), ['', '8', '21'], 'доходные первыми');
    const place = byAttr(m, 'data-field', 'place');
    place.value = 'cash:USD'; fire(place, 'change'); await tick();
    const rate = byAttr(m, 'data-field', 'rate');
    assert.equal(rate.value, '12 000');
    rate.value = '12 150';
    byAttr(m, 'data-field', 'amount').value = '40';
    byAttr(m, 'data-field', 'category').value = '8';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[1], ['fin_entry_create', { kind: 'income', day: '2026-12-24', account: 'cash', currency: 'USD', amount: 40, category_id: 8, rate: '12 150' }]);
});

test('остаток уйдёт в минус: предупреждение, запись — только по второму нажатию', async () => {
    const root = await opsTab();
    replies.fin_entry_create = (b) => (b.dry_run ? { dry_run: true, negative: [{ account: 'cash', currency: 'UZS', balance: -50000 }] } : { entries: [], negative: [] });
    const m = await openForm(root, 'expense');
    byAttr(m, 'data-field', 'amount').value = '150000';
    byAttr(m, 'data-field', 'category').value = '21';
    calls.length = 0;
    const save = byAttr(m, 'data-act', 'save');
    fire(save, 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]), [['fin_entry_create', true]]);
    assert.match(flat(textOf(m)), /Остаток станет отрицательным: Касса, сум: −50 000 сум/);
    assert.equal(flat(textOf(save)), 'Сохранить всё равно');
    fire(save, 'click'); await tick(); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]).slice(1, 2), [['fin_entry_create', false]], 'второе нажатие — запись');
});

test('отказ сервера: окно остаётся, ошибка видна, кнопка снова доступна; двойное нажатие — один запрос', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'expense');
    byAttr(m, 'data-field', 'amount').value = '1000';
    byAttr(m, 'data-field', 'category').value = '21';
    replies.fin_entry_create = { refuse: 'Статья «Хозяйственные товары» отключена.' };
    hold('fin_entry_create');
    calls.length = 0;
    const save = byAttr(m, 'data-act', 'save');
    fire(save, 'click'); await tick();
    assert.equal(save.disabled, true);
    fire(save, 'click'); await tick();
    assert.equal(named('fin_entry_create').length, 1, 'второй запрос не ушёл');
    release(); await tick(); await tick();
    assert.equal(lastToast()._text, 'Статья «Хозяйственные товары» отключена.');
    assert.equal(lastToast().dataset.kind, 'fail');
    assert.equal(save.disabled, false);
    assert.equal(modal(), m, 'окно не закрыто');
    assert.equal(byAttr(m, 'data-field', 'amount').value, '1000', 'введённое не стёрто');
    // пустая сумма — до сервера не доходит
    byAttr(m, 'data-field', 'amount').value = '';
    calls.length = 0;
    fire(save, 'click'); await tick();
    assert.equal(calls.length, 0);
    closeModals();
});

// SALARY_DISPENSE_V1 — окно закрыли, пока шла проверка (dry_run): человек передумал —
// записи нет и сообщения нет (то же правило, что у «Выдать зарплату», entrySaver).
test('окно закрыли во время проверки — записи нет, сообщения нет', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'expense');
    byAttr(m, 'data-field', 'amount').value = '1000';
    byAttr(m, 'data-field', 'category').value = '21';
    hold('fin_entry_create');
    const toasts = () => document.body.children.filter((n) => n.attrs.id === 'toast').length;
    const before = toasts();
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick();
    fire(all(m).find((n) => n.className === 'modal-close'), 'click');
    assert.equal(modal(), undefined);
    release(); await tick(); await tick();
    assert.deepEqual(named('fin_entry_create').map(([, b]) => !!b.dry_run), [true], 'только проверка');
    assert.equal(toasts(), before);
});

// SALARY_DISPENSE_V1 — ответ на запись потерялся: не «TypeError: Failed to fetch», а что
// делать; окно на месте. Ответ сервера с кодом — его текст, как раньше.
test('связь прервалась при записи — «Проверьте «Операции»», окно на месте; ответ с кодом — его текст', async () => {
    const { STRINGS } = await import('../i18n-strings.js?v=fin2');
    const { setLang } = await import('../i18n.js');
    const LOST = 'Связь прервалась. Проверьте «Операции»: операция могла записаться.';
    window.dispatchEvent ??= () => {};   // setLang() сообщает окну о смене языка
    for (const lang of ['ru', 'en', 'uz']) {
        setLang(lang);
        try {
            const root = await opsTab();
            const m = await openForm(root, 'expense');
            byAttr(m, 'data-field', 'amount').value = '1000';
            byAttr(m, 'data-field', 'category').value = '21';
            replies.fin_entry_create = (b) => (b.dry_run ? { dry_run: true, negative: [], implied_rate: null, rate_warning: null } : { lost: true });
            fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
            assert.equal(lastToast()._text, lang === 'ru' ? LOST : STRINGS[LOST][lang], lang);
            assert.equal(lastToast().dataset.kind, 'fail');
            assert.equal(modal(), m, 'окно на месте');
            closeModals();
        } finally { setLang('ru'); }
    }
    for (const reply of [{ refuse: 'RPC failed.', code: 'internal', status: 500 }, { refuse: 'Login required.', code: 'unauthorized', status: 401 }]) {
        const root = await opsTab();
        const m = await openForm(root, 'expense');
        byAttr(m, 'data-field', 'amount').value = '1000';
        byAttr(m, 'data-field', 'category').value = '21';
        replies.fin_entry_create = (b) => (b.dry_run ? { dry_run: true, negative: [], implied_rate: null, rate_warning: null } : reply);
        fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
        assert.equal(lastToast()._text, reply.refuse, reply.code);
        closeModals();
    }
});

test('«⇄ Перевод»: в сумах — одна сумма, курс виден; обмен в Кассе — обе суммы и курс', async () => {
    const root = await opsTab();
    let m = await openForm(root, 'transfer');
    assert.ok(shown(m, 'rate'), 'курс виден и у перевода в сумах');
    assert.ok(!shown(m, 'to_amount'));
    byAttr(m, 'data-field', 'amount').value = '3 000 000';
    byAttr(m, 'data-field', 'note').value = 'инкассация';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[1], ['fin_entry_create', { kind: 'transfer', day: '2026-12-24',
        from: { account: 'cash', currency: 'UZS', amount: 3000000 }, to: { account: 'bank', currency: 'UZS' }, rate: '12 000', note: 'инкассация' }]);

    m = await openForm(root, 'transfer');
    const to = byAttr(m, 'data-field', 'to');
    to.value = 'cash:USD'; fire(to, 'change'); await tick();
    assert.equal(byAttr(m, 'data-field', 'rate').value, '12 000');
    byAttr(m, 'data-field', 'amount').value = '1 210 000';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick();
    assert.equal(calls.length, 0, 'без полученной суммы — не уходит');
    byAttr(m, 'data-field', 'to_amount').value = '100';
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[1], ['fin_entry_create', { kind: 'transfer', day: '2026-12-24',
        from: { account: 'cash', currency: 'UZS', amount: 1210000 }, to: { account: 'cash', currency: 'USD', amount: 100 }, rate: '12 000' }]);
});

test('курс: вписанный руками не стирается при смене даты; не тронутый — берётся с нового дня', async () => {
    const root = await opsTab();
    replies.fx_rate_for = (b) => ({ day: b.day, rate: { day: b.day, buy: b.day === '2026-12-20' ? 12500 : 12000 } });
    for (const act of ['expense', 'transfer']) {
        const m = await openForm(root, act);
        const day = byAttr(m, 'data-field', 'day');
        const rate = byAttr(m, 'data-field', 'rate');
        assert.equal(rate.value, '12 000', act);
        day.value = '2026-12-20'; fire(day, 'change'); await tick();
        assert.equal(rate.value, '12 500', act + ': не тронутый — курс нового дня');
        rate.value = '12 300'; fire(rate, 'input');
        day.value = '2026-12-24'; fire(day, 'change'); await tick();
        assert.equal(rate.value, '12 300', act + ': вписанный остаётся');
        closeModals();
    }
});

test('контрагент: сотрудник (только работающие), поставщик или текст — уходит одно', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'expense');
    assert.equal(named('fin_counterparties').length, 1);
    const kind = byAttr(m, 'data-field', 'cp_kind');
    assert.deepEqual(all(kind).filter((n) => n.tagName === 'OPTION').map((n) => n.attrs.value), ['text', 'employee', 'supplier']);
    assert.deepEqual(['counterparty', 'employee', 'supplier'].map((f) => shown(m, f)), [true, false, false]);
    byAttr(m, 'data-field', 'amount').value = '1000';
    byAttr(m, 'data-field', 'category').value = '21';
    byAttr(m, 'data-field', 'counterparty').value = 'ИП Тестов';
    kind.value = 'employee'; fire(kind, 'change');
    assert.deepEqual(['counterparty', 'employee', 'supplier'].map((f) => shown(m, f)), [false, true, false]);
    const emp = byAttr(m, 'data-field', 'employee');
    assert.deepEqual(all(emp).filter((n) => n.tagName === 'OPTION').map((n) => n.attrs.value), ['', '1', '2'], 'уволенного нет');
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick();
    assert.equal(calls.length, 0, 'сотрудник не выбран — не уходит');
    assert.equal(lastToast()._text, 'Выберите сотрудника.');
    emp.value = '2';
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0][1], { kind: 'expense', day: '2026-12-24', account: 'cash', currency: 'UZS', amount: 1000, category_id: 21, rate: '12 000', employee_id: 2, dry_run: true });

    const m2 = await openForm(root, 'income');
    assert.equal(named('fin_counterparties').length, 0, 'списки — один раз: второе окно их не спрашивает');
    const k2 = byAttr(m2, 'data-field', 'cp_kind');
    k2.value = 'supplier'; fire(k2, 'change');
    byAttr(m2, 'data-field', 'supplier').value = '7';
    byAttr(m2, 'data-field', 'amount').value = '500';
    byAttr(m2, 'data-field', 'category').value = '8';
    calls.length = 0;
    fire(byAttr(m2, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.equal(calls[0][1].supplier_id, 7);
    assert.ok(!('employee_id' in calls[0][1]) && !('counterparty' in calls[0][1]));
});

test('предупреждение устаревает: правка формы снимает его и возвращает «Сохранить»', async () => {
    const root = await opsTab();
    replies.fin_entry_create = (b) => (b.dry_run ? { dry_run: true, negative: [{ account: 'cash', currency: 'UZS', balance: -50000 }] } : { entries: [], negative: [] });
    const m = await openForm(root, 'expense');
    const amount = byAttr(m, 'data-field', 'amount');
    amount.value = '150000';
    byAttr(m, 'data-field', 'category').value = '21';
    const save = byAttr(m, 'data-act', 'save');
    fire(save, 'click'); await tick();
    assert.ok(byAttr(m, 'data-warn', '1'));
    amount.value = '160000'; fire(amount, 'input');
    assert.equal(byAttr(m, 'data-warn', '1'), undefined, 'предупреждение снято');
    assert.equal(flat(textOf(save)), 'Сохранить');
    calls.length = 0;
    fire(save, 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]), [['fin_entry_create', true]], 'снова проверка, не запись');
});

test('обмен: курс обмена виден сразу; вне пределов — не уходит; дальше курса больше 5% — второе нажатие', async () => {
    const root = await opsTab();
    replies.fin_entry_create = (b) => (b.dry_run
        ? { dry_run: true, negative: [], implied_rate: 15000, rate_warning: { implied_rate: 15000, rate: 12000 } }
        : { entries: [], negative: [] });
    const m = await openForm(root, 'transfer');
    const to = byAttr(m, 'data-field', 'to');
    to.value = 'cash:USD'; fire(to, 'change'); await tick();
    const amount = byAttr(m, 'data-field', 'amount');
    const got = byAttr(m, 'data-field', 'to_amount');
    amount.value = '1 500 000'; fire(amount, 'input');
    got.value = '100'; fire(got, 'input');
    assert.equal(flat(textOf(byAttr(m, 'data-implied', '1'))), 'Курс обмена: 15 000');
    const save = byAttr(m, 'data-act', 'save');
    calls.length = 0;
    fire(save, 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]), [['fin_entry_create', true]]);
    assert.match(flat(textOf(byAttr(m, 'data-warn', '1'))), /^Курс обмена 15 000 отличается от курса 12 000 больше чем на 5%\.$/);
    assert.equal(flat(textOf(save)), 'Сохранить всё равно');
    fire(save, 'click'); await tick(); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, !!b.dry_run]).slice(1, 2), [['fin_entry_create', false]]);

    const m2 = await openForm(root, 'transfer');
    const to2 = byAttr(m2, 'data-field', 'to');
    to2.value = 'cash:USD'; fire(to2, 'change'); await tick();
    byAttr(m2, 'data-field', 'amount').value = '50 000';
    byAttr(m2, 'data-field', 'to_amount').value = '100';
    calls.length = 0;
    fire(byAttr(m2, 'data-act', 'save'), 'click'); await tick();
    assert.equal(calls.length, 0);
    assert.equal(lastToast()._text, 'Курс обмена 500 — вне пределов: проверьте обе суммы.');
    closeModals();
});

test('перевод долларов: неверная сумма — «Доллары — целое число больше нуля.»', async () => {
    const root = await opsTab();
    const m = await openForm(root, 'transfer');
    const from = byAttr(m, 'data-field', 'from');
    from.value = 'cash:USD'; fire(from, 'change');
    const to = byAttr(m, 'data-field', 'to');
    to.value = 'cash:UZS'; fire(to, 'change'); await tick();
    byAttr(m, 'data-field', 'amount').value = '10.5';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick();
    assert.equal(calls.length, 0);
    assert.equal(lastToast()._text, 'Доллары — целое число больше нуля.');
    closeModals();
});

test('«Отменить»: причина обязательна; перевод — с пометкой «обе строки»', async () => {
    const root = await opsTab();
    replies.fin_entry_void = { voided: 2 };
    fire(all(byAttr(root, 'data-row', '4')).find((n) => n.attrs['data-act'] === 'void'), 'click');
    const m = modal();
    assert.match(flat(textOf(m)), /Перевод отменяется целиком — обе строки\./);
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'void-confirm'), 'click'); await tick();
    assert.equal(calls.length, 0, 'без причины не уходит');
    byAttr(m, 'data-field', 'reason').value = 'введён дважды';
    fire(byAttr(m, 'data-act', 'void-confirm'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0], ['fin_entry_void', { id: 4, reason: 'введён дважды' }]);
    assert.deepEqual(calls[1], ['fin_entries_list', {}]);
    assert.equal(modal(), undefined);
});

// FIN_F3 — подсказка без даты начала — одна на «Операции» и «Сверку смен» (finance-shared.js)
// и слово в слово та, что сервер шлёт отказом (requireStart): экран без запроса и экран с
// отказом читаются одинаково.
test('NO_START экрана — тот же текст, что у отказа requireStart на сервере', () => {
    const noStartDb = { prepare: () => ({ get: () => ({ start_day: null }) }) };
    let message = null;
    try { requireStart(noStartDb); } catch (e) { message = e.message; }
    assert.equal(CLIENT_NO_START, message);
    assert.equal(CLIENT_NO_START, NO_START);
});

// FIN_F3 — до даты начала fin_entries_list отказал бы (400 в консоли браузера): его не зовём,
// на экране — тот же текст, что прислал бы сервер.
test('операции до даты начала: списка не просим — та же подсказка, отказа в консоли нет', async () => {
    reset();
    replies.fin_settings_get = OPS_SETTINGS({ start_day: null });
    replies.fin_entries_list = { refuse: NO_START };   // так ответил бы сервер
    const root = mkEl('div');
    await renderFinOps(root);
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get'], 'ни fin_entries_list, ни статей');
    assert.equal(flat(textOf(root)), NO_START);
    assert.ok(byAttr(root, 'data-nostart', '1'));
});

test('операции: дату начала не узнали — текст сервера; списка не просим', async () => {
    reset();
    replies.fin_settings_get = { refuse: 'Раздел «Финансы» вам не выдан.', status: 403, code: 'forbidden' };
    const root = mkEl('div');
    await renderFinOps(root);
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get']);
    assert.equal(flat(textOf(root)), 'Раздел «Финансы» вам не выдан.');
});

test('операции: дата есть, а список всё же отказал — текст сервера, как раньше', async () => {
    reset();
    replies.fin_entries_list = { refuse: NO_START };
    const root = mkEl('div');
    await renderFinOps(root);
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get', 'fin_entries_list', 'fin_categories_list']);
    assert.equal(flat(textOf(root)), NO_START);
});

test('операции: опоздавший ответ не затирает новый фильтр', async () => {
    const root = await opsTab();
    replies.fin_entries_list = (b) => ({ ...LIST(b), entries: b.account === 'bank' ? [ENTRIES[4]] : b.account === 'card' ? [] : ENTRIES });
    hold('fin_entries_list');
    const place = byAttr(root, 'data-filter', 'place');
    place.value = 'bank:UZS'; fire(place, 'change'); await tick();
    const place2 = byAttr(root, 'data-filter', 'place');
    place2.value = 'card:UZS'; fire(place2, 'change'); await tick();
    assert.ok(byAttr(root, 'data-empty', '1'), 'карта пришла сразу: операций нет');
    release(); await tick();
    assert.ok(byAttr(root, 'data-empty', '1'), 'опоздавший банк экран не перерисовал');
});

// ---- «Остатки денег» -------------------------------------------------------------------

const SETTINGS = (o = {}) => ({ start_day: '2026-12-01', today: '2026-12-24', openings: { cash_uzs: 1500000, cash_usd: 300, card: 0, bank: 7000000 }, start_locked: null, ...o });
const BALANCES = (u = null) => ({ start_day: '2026-12-01', today: '2026-12-24', unreconciled: u, balances: [
    { account: 'cash', currency: 'UZS', balance: -50000 }, { account: 'cash', currency: 'USD', balance: 280 },
    { account: 'card', currency: 'UZS', balance: 0 }, { account: 'bank', currency: 'UZS', balance: 7000000 }] });
async function balancesTab(settings, balances) {
    reset();
    replies.fin_settings_get = settings;
    replies.fin_balances = balances;
    const root = mkEl('div');
    await renderFinBalances(root);
    return root;
}

test('остатки: без даты начала — только дата; сохранение уходит на сервер', async () => {
    const root = await balancesTab(SETTINGS({ start_day: null, openings: { cash_uzs: 0, cash_usd: 0, card: 0, bank: 0 } }), BALANCES());
    assert.deepEqual(calls.map(([n]) => n), ['fin_settings_get'], 'остатков без даты не спрашиваем');
    assert.ok(byAttr(root, 'data-nostart', '1'));
    // FIN_SHIFT_V1 — под датой: деньги в ящиках придут сверкой смен, не остатками на начало
    assert.equal(flat(textOf(byAttr(root, 'data-start-hint', '1'))),
        'Выберите дату начала после дня, когда кассы сданы: в ящиках кассиров не должно оставаться денег — они войдут при сверке смен.');
    assert.equal(byAttr(root, 'data-field', 'cash_uzs'), undefined);
    replies.fin_start_set = { start_day: '2026-12-01' };
    byAttr(root, 'data-field', 'start').value = '2026-12-01';
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'start-save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0], ['fin_start_set', { day: '2026-12-01' }]);
    assert.equal(calls[1][0], 'fin_settings_get', 'вкладка перечитана');
});

test('остатки: остатки на начало, остатки сейчас (минус красным), несверенные смены', async () => {
    const root = await balancesTab(SETTINGS(), BALANCES({ count: 2, open: 1, cash_uzs: 185000, cash_usd: 150, card: 80000, bank: 65000 }));
    assert.deepEqual(calls.map(([n, b]) => [n, b]), [['fin_settings_get', {}], ['fin_balances', {}], ['fx_rate_for', { day: '2026-12-01' }]]);
    assert.equal(byAttr(root, 'data-field', 'rate').value, '12 000', 'курс дня начала');
    assert.equal(byAttr(root, 'data-field', 'cash_uzs').value, '1 500 000');
    assert.equal(byAttr(root, 'data-field', 'cash_usd').value, '300');
    assert.equal(byAttr(root, 'data-field', 'card').value, '');
    const neg = byAttr(root, 'data-place', 'cash:UZS');
    assert.match(flat(textOf(neg)), /Касса, сум −50 000 сум/);
    assert.equal(all(neg).find((n) => n.tagName === 'TD' && n.style.color).style.color, 'var(--crit-700, #b91c1c)');
    const u = byAttr(root, 'data-unreconciled', '2');
    assert.match(flat(textOf(u)), /Не сверено смен: 2 \(открыто: 1\)\. Их деньги в остатки ещё не вошли: Касса, сум 185 000 сум · Касса, \$ \$150 · Карта 80 000 сум · Банк 65 000 сум/);

    replies.fin_openings_save = { start_day: '2026-12-01', openings: {} };
    byAttr(root, 'data-field', 'card').value = '200 000,5';
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'openings-save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0], ['fin_openings_save', { cash_uzs: 1500000, cash_usd: 300, card: 200000.5, bank: 7000000, rate: '12 000' }]);
    assert.equal(lastToast()._text, 'Остатки на начало сохранены');
});

test('остатки: курс на остатках — тот, что записан; правится и уходит', async () => {
    const root = await balancesTab(SETTINGS({ opening_rate: 12150.5 }), BALANCES());
    assert.equal(named('fx_rate_for').length, 0, 'записанный курс — без запроса курса дня');
    const rate = byAttr(root, 'data-field', 'rate');
    assert.equal(rate.value, '12 150,50');
    rate.value = '12 200';
    replies.fin_openings_save = { start_day: '2026-12-01', openings: {} };
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'openings-save'), 'click'); await tick(); await tick();
    assert.equal(calls[0][1].rate, '12 200');
});

test('остатки: неверная сумма — до сервера не доходит; дата заперта, если уже есть операции', async () => {
    const root = await balancesTab(SETTINGS({ start_locked: 'Дату начала менять нельзя: уже введены операции.' }), BALANCES());
    assert.equal(byAttr(root, 'data-act', 'start-save'), undefined);
    assert.equal(byAttr(root, 'data-field', 'start').disabled, true);
    assert.match(flat(textOf(byAttr(root, 'data-locked', '1'))), /уже введены операции/);
    assert.equal(byAttr(root, 'data-unreconciled', '0'), undefined, 'без сверки смен (null) — строки нет');
    byAttr(root, 'data-field', 'cash_usd').value = '10.5';
    calls.length = 0;
    fire(byAttr(root, 'data-act', 'openings-save'), 'click'); await tick();
    assert.equal(calls.length, 0);
    assert.equal(lastToast().dataset.kind, 'fail');
});

// ---- «Статьи» ---------------------------------------------------------------------------

test('статьи: по строкам отчёта, системная помечена, отключённая с пометкой', async () => {
    reset();
    const root = mkEl('div');
    await renderFinCategories(root);
    const lines = all(root).filter((n) => n.attrs && n.attrs['data-line']).map((n) => n.attrs['data-line']);
    assert.deepEqual(lines, ['other_income', 'admin', 'none']);
    assert.match(flat(textOf(byAttr(root, 'data-cat', '41'))), /Заработная плата системная/);
    assert.match(flat(textOf(byAttr(root, 'data-cat', '9'))), /Торговая выручка Оплаты пациентов EasyMed записывает сам — не вводите их здесь — — отключена/);
    assert.match(flat(textOf(byAttr(root, 'data-cat', '21'))), /Хозяйственные товары — ✓ ✓/);
});

test('статьи: новая и правка; у системной — только название', async () => {
    reset();
    replies.fin_category_save = { category: {} };
    const root = mkEl('div');
    await renderFinCategories(root);
    fire(byAttr(root, 'data-act', 'cat-new'), 'click');
    let m = modal();
    byAttr(m, 'data-field', 'name').value = 'Охрана';
    byAttr(m, 'data-field', 'line').value = 'admin';
    byAttr(m, 'data-field', 'till_out').checked = true;
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0], ['fin_category_save', { name: 'Охрана', report_line: 'admin', active: true, till_in: false, till_out: true }]);
    assert.equal(calls[1][0], 'fin_categories_list');

    fire(all(byAttr(root, 'data-cat', '43')).find((n) => n.attrs['data-act'] === 'cat-edit'), 'click');
    m = modal();
    assert.ok(byAttr(m, 'data-system', '1'));
    for (const f of ['line', 'active', 'till_in', 'till_out']) assert.equal(byAttr(m, 'data-field', f).disabled, true, f);
    byAttr(m, 'data-field', 'name').value = 'Инкассация в банк';
    calls.length = 0;
    fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
    assert.deepEqual(calls[0], ['fin_category_save', { id: 43, name: 'Инкассация в банк' }]);
});

// ---- раздел «Финансы» ---------------------------------------------------------------------

test('«Финансы»: вкладки «Операции», «Остатки денег», «Статьи» — первыми, «Курс доллара» — на месте; открывается на «Операциях»', async () => {
    reset();
    replies.fx_rates_month = { month: '2026-12', today: '2026-12-24', prev_month: null, next_month: null, settings: {}, days: [] };
    window.easymed = { state: { user: { id: 1, role: 'finance', extra_roles: [] } } };
    const { renderFinance } = await import('../views/finance.js?v=fin2');
    const root = mkEl('div');
    await renderFinance(root);
    const tabs = all(root).filter((n) => n.tagName === 'BUTTON' && n.attrs['data-tab']).map((n) => [n.attrs['data-tab'], flat(textOf(n))]);
    assert.deepEqual(tabs.slice(0, 3), [['ops', 'Операции'], ['balances', 'Остатки денег'], ['categories', 'Статьи']]);
    assert.deepEqual(tabs.at(-1), ['fx', 'Курс доллара']);
    const active = all(root).filter((n) => n.tagName === 'BUTTON' && n.attrs['data-tab'] && String(n.className).includes('active'));
    assert.deepEqual(active.map((n) => n.attrs['data-tab']), ['ops'], 'открыт на «Операциях»');
    assert.deepEqual(calls.slice(0, 2).map(([n]) => n), ['fin_settings_get', 'fin_entries_list']);
    calls.length = 0;
    fire(all(root).find((n) => n.attrs && n.attrs['data-tab'] === 'fx'), 'click'); await tick();
    assert.equal(calls[0][0], 'fx_rates_month');
});

test('«Операции»: ответ без списка — сообщение, не падение', async () => {
    reset();
    replies.fin_entries_list = {};
    const root = mkEl('div');
    await renderFinOps(root);
    assert.equal(flat(textOf(root)), 'Не удалось загрузить операции.');
});

// EASYMED_REVIEW client-i18n-4 — отказ со значением внутри («Нет курса доллара на ДД.ММ.ГГГГ»,
// «Статья «…» уже есть.») показывается на языке экрана: точного ключа у него нет, есть шаблон.
test('отказ сервера со значением внутри — на языке экрана (en, uz)', async () => {
    window.dispatchEvent ??= () => {};
    const { setLang } = await import('../i18n.js');
    try {
        setLang('en');
        const root = await opsTab();
        const m = await openForm(root, 'expense');
        byAttr(m, 'data-field', 'amount').value = '1000';
        byAttr(m, 'data-field', 'category').value = '21';
        replies.fin_entry_create = { refuse: 'Нет курса доллара на 24.12.2026 — впишите его на вкладке «Курс доллара».' };
        fire(byAttr(m, 'data-act', 'save'), 'click'); await tick(); await tick();
        assert.equal(lastToast()._text, 'There is no dollar rate for 24.12.2026 — enter it on the «Dollar rate» tab.');
        closeModals();
        setLang('uz');
        reset();
        const cats = mkEl('div');
        await renderFinCategories(cats);
        fire(byAttr(cats, 'data-act', 'cat-new'), 'click');
        const w = modal();
        byAttr(w, 'data-field', 'name').value = 'Инкассация';
        byAttr(w, 'data-field', 'line').value = 'admin';
        replies.fin_category_save = { refuse: 'Статья «Инкассация» уже есть.' };
        fire(byAttr(w, 'data-act', 'save'), 'click'); await tick(); await tick();
        assert.equal(lastToast()._text, '«Inkassatsiya» moddasi allaqachon bor.');
    } finally { setLang('ru'); closeModals(); }
});
