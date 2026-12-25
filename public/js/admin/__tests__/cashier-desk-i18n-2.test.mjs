// EASYMED_REVIEW client-i18n-2 — касса на en и uz, и без английского в русском экране.
//
// Общее окно modal() писало на кнопке «Working…» и тостом «Failed.» на любом языке, а
// русский экран видел это английским. Окна смены, «Другой день», «История операций»,
// вкладка «Депозиты», окно приёма депозита, отмена/удаление/возврат счёта не имели en/uz;
// их toast(), confirm() и prompt() шли мимо tr(), а отказы сервера (deposits.js)
// клеились после «Не удалось принять: » как есть.
//
// EASYMED_REVIEW client-i18n-7 — кнопка «Изъять» по-узбекски: «Chiqarish», не «Xarajat».
//
// Заглушка DOM — как в cashier-desk-i18n.test.mjs. Даты (месяц по-русски) этот шаг
// не трогает: тексты проверяются без них.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..', '..');
const DESK_SRC = fs.readFileSync(path.join(ROOT, 'public/js/admin/views/cashier-desk.js'), 'utf8');
const DICT_SRC = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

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
    focus() {}
    setSelectionRange() {}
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

const asked = [];
const answers = { confirm: true, prompt: null };
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null, dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.confirm = window.confirm = (m) => { asked.push(['confirm', m]); return answers.confirm; };
globalThis.prompt = window.prompt = (m) => { asked.push(['prompt', m]); return answers.prompt; };

// Ответы по имени RPC: данные, функция от тела или { refuse: 'текст' } (400, как routes/rpc.js).
const calls = [];
const replies = {};
const dbRows = {};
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
    const v = typeof replies[name] === 'function' ? replies[name](body) : replies[name];
    if (v && 'refuse' in v) {
        return { ok: false, status: 400, json: async () => ({ error: { code: 'bad_request', message: v.refuse } }), headers: { getSetCookie: () => [] } };
    }
    let data = v ?? { rows: [] };
    if (name === '/api/db') data = dbRows[body.table] || [];
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { setLang } = await import('../i18n.js');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const desk = await import('../views/cashier-desk.js?v=fin2');

const CYR = /[А-Яа-яЁё]/;
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const btn = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && flat(textOf(n)) === t);
const byTitle = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && n.attrs.title === t);
const lastToast = () => document.body.children.filter((n) => n.attrs && n.attrs.id === 'toast').at(-1);
const toastText = () => (lastToast() ? lastToast()._text : '');
const lastModal = () => document.body.children.filter((n) => n.className === 'modal' && !n.removed).at(-1);
const closeModals = () => { for (const m of document.body.children) if (m.className === 'modal') m.removed = true; };
// Даты кассы пишутся по-русски («24 декабря 2026 г.», «24 дек. 10:00»): этот шаг их не меняет.
const RU_MONTH = '(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|янв|фев|мар|апр|июн|июл|авг|сен|окт|ноя|дек)';
const noDates = (s) => s.replace(new RegExp(`\\d{1,2} ${RU_MONTH}\\.?( \\d{4} г\\.)?( в)?( \\d\\d:\\d\\d)?`, 'g'), '#date');
const cyrIn = (node) => (noDates(flat(textOf(node))).match(/[А-Яа-яЁё][А-Яа-яЁё\s«».,:;—-]*/g) || []);
async function inLang(code, fn) {
    setLang(code);
    try { return await fn(); } finally { setLang('ru'); closeModals(); }
}

const SUMMARY = () => ({
    shift: { id: 12, opened_at: new Date().toISOString(), opening_float: 50000 },
    totals: { cash: 400000, card: 30000, acquiring: 0, total: 430000, count: 5 },
    cash_in: 10000, cash_out: 20000, change_uzs: 0, expected_drawer: 440000, expected_usd: 0,
    cashier_name: 'Kassir Test',
});
const DEPS = () => [
    { id: 1, deposit_number: 'DEP-26-00001', patient_name: 'Testova Anna', patient_mrn: 'MRN-1', amount: 100000, method: null, status: 'pending', created_by_name: 'Registrar Test', created_at: '2026-12-24T05:00:00Z', notes: '' },
    { id: 2, deposit_number: 'DEP-26-00002', patient_name: 'Testov Bek', patient_mrn: 'MRN-2', amount: 100000, method: 'cash', status: 'received', created_by_name: 'Registrar Test', created_at: '2026-12-24T05:10:00Z', notes: '' },
    { id: 3, deposit_number: 'DEP-26-00003', patient_name: 'Testova Dina', patient_mrn: 'MRN-3', amount: 40000, method: 'card', status: 'refunded', created_by_name: 'Registrar Test', created_at: '2026-12-24T05:20:00Z', notes: '' },
];
const INV = (x = {}) => ({
    id: 7, invoice_number: 'INV-26-00007', patient_name: 'Testov Test', mrn: 'MRN-7', phone: '', first_item: 'Consultation', items_count: 2,
    doctor_name: 'Doctor Test', subtotal: 120000, discount_amount: 0, total_amount: 120000, paid_amount: 50000, status: 'partial',
    created_at: '2026-12-24T06:00:00Z', methods: 'cash', ...x,
});
function reset({ shift = true } = {}) {
    calls.length = 0; asked.length = 0;
    for (const k of Object.keys(replies)) delete replies[k];
    for (const k of Object.keys(dbRows)) delete dbRows[k];
    replies.cash_shift_summary = shift ? SUMMARY() : { shift: null };
    replies.till_categories = { in: [], out: [] };
    replies.cashier_invoices = { rows: [INV()], counts: null };
    replies.list_deposits = { rows: DEPS() };
    replies.cash_deposits_unassigned = { rows: [] };
    answers.confirm = true; answers.prompt = null;
    window.easymed = { state: { user: { id: 1, role: 'cashier', extra_roles: [] } } };
    closeModals();
}
async function desktop(opts) {
    reset(opts);
    const c = mkEl('div');
    await desk.renderCashier(c);
    await tick();
    return c;
}
const chip = (root, label) => all(root).find((n) => n.tagName === 'BUTTON' && n.children[0] && flat(textOf(n.children[0])) === label);
const table = (root) => all(root).find((n) => n.tagName === 'TABLE');

// ---- modal(): «Выполняется…» и «Не удалось.» ---------------------------------------------

test('пока окно ждёт ответа, на кнопке «Выполняется…» на языке экрана — не «Working…» по-русски', async () => {
    const WANT = { ru: ['Принять оплату', 'Выполняется…'], en: ['Accept payment', 'Working…'], uz: ['Toʻlovni qabul qilish', 'Bajarilmoqda…'] };
    for (const [lang, [label, busy]] of Object.entries(WANT)) {
        await inLang(lang, async () => {
            reset();
            desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
            const ov = lastModal();
            const submit = btn(ov, label);
            assert.ok(submit, lang + ': кнопка «' + label + '»');
            replies.accept_deposit = { refuse: 'deposit is already received.' };
            hold('accept_deposit');
            fire(submit, 'click'); await tick();
            assert.equal(submit.textContent, busy, lang);
            release(); await tick();
            assert.equal(submit.textContent, label, lang + ': надпись вернулась');
        });
    }
});

// ---- окно приёма депозита ---------------------------------------------------------------

test('окно приёма депозита по-английски и по-узбекски: ни слова по-русски, тост — на языке экрана', async () => {
    await inLang('en', async () => {
        reset();
        desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
        const ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        const t = flat(textOf(ov));
        for (const p of ['Deposit acceptance · DEP-26-00001', 'To accept', 'How the patient pays', 'Cash goes into the shift till; card and acquiring do not.', 'Accept payment']) {
            assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        }
        replies.accept_deposit = { deposit: { id: 1 }, invoice: { id: 9 } };
        fire(btn(ov, 'Accept payment'), 'click'); await tick();
        assert.equal(toastText(), 'Deposit accepted · Cash');
        assert.deepEqual(calls.find(([n]) => n === 'accept_deposit')[1], { deposit_id: 1, method: 'cash' });
    });
    await inLang('uz', async () => {
        reset();
        desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
        const ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        fire(btn(ov, 'Karta'), 'click');
        replies.accept_deposit = { deposit: { id: 1 }, invoice: { id: 9 } };
        fire(btn(ov, 'Toʻlovni qabul qilish'), 'click'); await tick();
        assert.equal(toastText(), 'Depozit qabul qilindi · Karta');
    });
    reset();
    desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
    replies.accept_deposit = { deposit: { id: 1 }, invoice: { id: 9 } };
    fire(btn(lastModal(), 'Принять оплату'), 'click'); await tick();
    assert.equal(toastText(), 'Депозит принят · Наличные', 'по-русски — как было');
    closeModals();
});

test('отказ сервера при приёме депозита переведён, а не приклеен к «Не удалось принять: »', async () => {
    await inLang('en', async () => {
        reset();
        desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
        replies.accept_deposit = { refuse: 'deposit is already received.' };
        fire(btn(lastModal(), 'Accept payment'), 'click'); await tick();
        assert.equal(toastText(), 'Could not accept: This deposit has already been accepted.');
        assert.ok(lastModal(), 'окно осталось открытым');
    });
    reset();
    desk.__test_openAcceptDepositModal(DEPS()[0], mkEl('div'));
    replies.accept_deposit = { refuse: 'deposit is already received.' };
    fire(btn(lastModal(), 'Принять оплату'), 'click'); await tick();
    assert.equal(toastText(), 'Не удалось принять: Депозит уже принят.', 'по-русски — по-русски, без английского');
    closeModals();
});

// ---- вкладка «Депозиты» -----------------------------------------------------------------

test('вкладка «Депозиты» по-английски: чипы, колонки, статусы, «выберет касса», суммы', async () => {
    await inLang('en', async () => {
        const c = await desktop();
        const dep = chip(c, 'DEPOSITS');
        assert.ok(dep, 'чип «DEPOSITS»');
        for (const l of ['UNPAID', 'DEBT', 'PARTIAL', 'PAID', 'CANCELLED', 'ALL INVOICES', STRINGS['БЕЗ ПАЦИЕНТА'].en]) {
            assert.ok(chip(c, l), 'чип «' + l + '»');
        }
        fire(dep, 'click'); await tick();
        const tbl = table(c);
        assert.ok(tbl, 'таблица депозитов');
        assert.deepEqual(cyrIn(tbl), []);
        const t = flat(textOf(tbl));
        for (const p of ['Deposit No.', 'Created by', 'Created', 'Awaiting payment', 'Paid', 'Refunded', 'chosen at the till', '100 000 UZS', 'Cancel', 'Accept', 'Refund']) {
            assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        }
    });
});

test('отмена и возврат депозита: confirm, prompt и тосты — на языке экрана', async () => {
    await inLang('en', async () => {
        const c = await desktop();
        fire(chip(c, 'DEPOSITS'), 'click'); await tick();
        // отмена ждущего депозита
        replies.cancel_deposit = { refuse: 'deposit is received — cancel is only for pending.' };
        fire(btn(table(c), 'Cancel'), 'click'); await tick();
        assert.deepEqual(asked.at(-1), ['confirm', 'Cancel deposit DEP-26-00001? No money has been taken for it.']);
        assert.equal(toastText(), 'Could not cancel: The deposit has already been accepted — only a deposit awaiting payment can be cancelled.');
        replies.cancel_deposit = { deposit: { id: 1, status: 'cancelled' } };
        fire(btn(table(c), 'Cancel'), 'click'); await tick(20);
        assert.equal(toastText(), 'Deposit cancelled.');
        // возврат принятого
        answers.prompt = '';
        fire(btn(table(c), 'Refund'), 'click'); await tick();
        assert.deepEqual(asked.at(-1), ['prompt', 'Refund on deposit DEP-26-00002\nAccepted: 100 000 UZS. How much to refund?']);
        assert.equal(toastText(), 'Enter the refund amount.');
        answers.prompt = '90000';
        replies.refund_deposit = { refuse: 'На балансе пациента только 40000 — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.' };
        fire(btn(table(c), 'Refund'), 'click'); await tick();
        assert.equal(toastText(), 'The patient’s balance is only 40000 — the rest has already gone to pay for services. You cannot refund more than the balance.');
        answers.prompt = '40 000';
        replies.refund_deposit = { deposit: { id: 2, status: 'refunded' } };
        fire(btn(table(c), 'Refund'), 'click'); await tick(20);
        assert.equal(toastText(), 'Refund made: 40 000 UZS');
    });
    await inLang('uz', async () => {
        const c = await desktop();
        fire(chip(c, 'DEPOZITLAR'), 'click'); await tick();
        answers.confirm = false;
        fire(btn(table(c), 'Bekor qilish'), 'click'); await tick();
        assert.deepEqual(asked.at(-1), ['confirm', 'DEP-26-00001 depozitini bekor qilasizmi? U boʻyicha pul qabul qilinmagan.']);
        assert.equal(calls.filter(([n]) => n === 'cancel_deposit').length, 0, '«Нет» — ничего не ушло');
    });
});

// ---- смена не открыта -------------------------------------------------------------------

test('смена не открыта: карточка и окно «Открыть смену» по-английски, тосты — тоже', async () => {
    await inLang('en', async () => {
        const c = await desktop({ shift: false });
        assert.deepEqual(cyrIn(c), []);
        assert.ok(flat(textOf(c)).includes('The shift is not open'));
        fire(btn(c, 'Open Shift'), 'click'); await tick();
        const ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        assert.ok(flat(textOf(ov)).includes('Opening balance (cash in the till)'));
        replies.open_cash_shift = { refuse: 'Раздел «Финансы» вам не выдан.' };
        fire(btn(ov, 'Open Shift'), 'click'); await tick();
        assert.equal(toastText(), 'The Finance section is not granted to you.');
        replies.open_cash_shift = { shift: { id: 13 } };
        fire(btn(ov, 'Open Shift'), 'click'); await tick(20);
        assert.equal(toastText(), 'Shift opened');
    });
});

// ---- «Другой день» ----------------------------------------------------------------------

test('окно «Другой день» по-английски: поле «Date» (не «Afternoon»), подсказки и тосты', async () => {
    await inLang('en', async () => {
        const c = await desktop();
        fire(btn(c, 'Another day'), 'click'); await tick();
        const ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        const t = flat(textOf(ov));
        assert.ok(t.includes('Invoices for another day'), t);
        assert.ok(t.includes('Date'), t);
        assert.ok(!t.includes('Afternoon'), '«День» здесь — дата, а не время суток: ' + t);
        assert.ok(t.includes('Statuses are current'), t);
        const inp = all(ov).find((n) => n.tagName === 'INPUT');
        inp.value = '';
        fire(btn(ov, 'Show'), 'click'); await tick();
        assert.equal(toastText(), 'Choose a day.');
        inp.value = '2999-01-01';
        fire(btn(ov, 'Show'), 'click'); await tick();
        assert.equal(toastText(), 'There is nothing to show for a future day.');
        // прошедший день: заголовок, пометка архива, пустой список — по-английски
        replies.cashier_invoices = { rows: [], counts: null, historical: true };
        inp.value = '2026-12-01';
        fire(btn(ov, 'Show'), 'click'); await tick(20);
        const head = flat(textOf(all(c).find((n) => n.tagName === 'H3')));
        assert.equal(head, 'Invoices for 01.12.2026');
        const body = flat(textOf(c));
        assert.ok(body.includes('archive — view only'), body);
        assert.ok(body.includes('No invoices for 01.12.2026.'), body);
    });
    // сегодня, без филиала — «Приём оплат — счета клиники» на языке экрана
    await inLang('uz', async () => {
        const c = await desktop();
        assert.equal(flat(textOf(all(c).find((n) => n.tagName === 'H3' && /hisob-fakturalari/.test(textOf(n))))), 'Toʻlovlarni qabul qilish — klinika hisob-fakturalari');
    });
});

// ---- «История операций» -----------------------------------------------------------------

test('«История операций» по-английски: заголовок, строки, подписи под ними', async () => {
    await inLang('en', async () => {
        const c = await desktop();
        dbRows.payments = [
            { id: 11, invoice_id: 7, amount: 50000, method: 'cash', paid_at: '2026-12-24T06:10:00Z', notes: '' },
            { id: 12, invoice_id: 7, amount: -10000, method: 'card', paid_at: '2026-12-24T06:20:00Z', notes: 'Refund — wrong item' },
            { id: 13, invoice_id: 999, amount: 5000, method: 'acquiring', paid_at: '2026-12-24T06:30:00Z', notes: '' },
        ];
        dbRows.cash_movements = [
            { id: 1, kind: 'in', amount: 20000, currency: 'UZS', article: 'Sponsorship', note: '', created_at: '2026-12-24T07:00:00Z' },
            { id: 2, kind: 'out', amount: 10, currency: 'USD', article: 'Collection', note: 'bank', created_at: '2026-12-24T07:10:00Z' },
        ];
        fire(btn(c, 'History'), 'click'); await tick(20);
        const ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        const t = flat(textOf(ov));
        for (const p of ['Operation history', 'Payment', 'Payment refund', 'Cash added', 'Cash withdrawn', 'Invoice INV-26-00007 issued',
            'Cash · invoice INV-26-00007 · Testov Test', 'reason: wrong item', 'Acquiring · invoice removed from the list',
            'doctor: Doctor Test', 'debt 70 000', 'Close']) {
            assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        }
        reset();   // сбрасывает и ответы, поэтому пустой список — после него
        replies.cashier_invoices = { rows: [], counts: null };
        const empty = mkEl('div');
        await desk.renderCashier(empty); await tick();
        fire(btn(empty, 'History'), 'click'); await tick(20);
        assert.ok(flat(textOf(lastModal())).includes('No operations yet.'));
    });
});

// ---- счёт: отмена, удаление, возврат ----------------------------------------------------

test('счёт: окна отмены и возврата, confirm удаления и тосты — на языке экрана', async () => {
    await inLang('en', async () => {
        reset();
        const root = mkEl('div');
        // отмена счёта без оплат
        const unpaid = desk.__test_invoiceRow(INV({ paid_amount: 0, status: 'unpaid' }), root);
        fire(byTitle(unpaid, 'Cancel Invoice'), 'click'); await tick();
        let ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        assert.ok(flat(textOf(ov)).includes('The invoice of patient Testov Test for 120 000 UZS will be cancelled.'), flat(textOf(ov)));
        replies.void_invoice = { refuse: 'Раздел «Финансы» вам не выдан.' };
        fire(btn(ov, 'Cancel Invoice'), 'click'); await tick();
        assert.equal(toastText(), 'The Finance section is not granted to you.');
        replies.void_invoice = { invoice: { id: 7 } };
        fire(btn(ov, 'Cancel Invoice'), 'click'); await tick(20);
        assert.equal(toastText(), 'Invoice cancelled.');
        closeModals();
        // удаление отменённого — только главный админ
        window.easymed = { state: { user: { id: 1, role: 'admin', extra_roles: [] } } };
        const voided = desk.__test_invoiceRow(INV({ paid_amount: 0, status: 'void' }), root);
        const del = byTitle(voided, 'Delete the cancelled invoice');
        assert.ok(del, 'кнопка удаления с подсказкой по-английски');
        replies.delete_invoice = { ok: true };
        fire(del, 'click'); await tick(20);
        assert.deepEqual(asked.at(-1), ['confirm', 'Delete the cancelled invoice INV-26-00007 · Testov Test for good?\n\nThe patient’s services stay; only the document itself is deleted.']);
        assert.equal(toastText(), 'Invoice deleted.');
        // возврат оплаты
        dbRows.payments = [{ id: 5, invoice_id: 7, amount: 50000, method: 'cash', paid_at: '2026-12-24T06:10:00Z', notes: '' }];
        const paid = desk.__test_invoiceRow(INV(), root);
        fire(byTitle(paid, 'Payment refund'), 'click'); await tick(20);
        ov = lastModal();
        assert.deepEqual(cyrIn(ov), []);
        assert.ok(flat(textOf(ov)).includes('Payments · INV-26-00007 · Testov Test'), flat(textOf(ov)));
        fire(btn(ov, 'Refund'), 'click'); await tick();
        const rf = lastModal();
        assert.notEqual(rf, ov);
        assert.deepEqual(cyrIn(rf), []);
        const t = flat(textOf(rf));
        for (const p of ['Payment refund · INV-26-00007', 'Refund amount', 'Reason', 'Make the refund', '50 000 UZS']) assert.ok(t.includes(p), 'нет «' + p + '» в: ' + t);
        all(rf).find((n) => n.tagName === 'INPUT').value = '0';
        fire(btn(rf, 'Make the refund'), 'click'); await tick();
        assert.equal(toastText(), 'Enter the refund amount.');
        all(rf).find((n) => n.tagName === 'INPUT').value = '1000';
        replies.refund_payment = { ok: true };
        fire(btn(rf, 'Make the refund'), 'click'); await tick(20);
        assert.equal(toastText(), 'Refund made');
    });
    // пустой список платежей
    await inLang('uz', async () => {
        reset();
        dbRows.payments = [];
        const row = desk.__test_invoiceRow(INV(), mkEl('div'));
        fire(byTitle(row, 'Toʻlovni qaytarish'), 'click'); await tick(20);
        assert.ok(flat(textOf(lastModal())).includes('Hisob-faktura boʻyicha toʻlovlar yoʻq.'));
    });
});

// ---- client-i18n-7 -----------------------------------------------------------------------

test('шапка смены по-узбекски: «Kiritish» и «Chiqarish», не «Xarajat»', () => inLang('uz', () => {
    const banner = desk.__test_shiftBanner(mkEl('div'), SUMMARY());
    assert.ok(btn(banner, 'Kiritish'), '«Внести»');
    assert.ok(btn(banner, 'Chiqarish'), '«Изъять»');
    assert.ok(!btn(banner, 'Xarajat'));
}));

// ---- в коде: каждый toast(), confirm() и prompt() кассы переводит текст ----------------

function skipStr(s, i, q) { i++; while (s[i] !== q) { if (s[i] === '\\') i++; i++; } return i + 1; }
function skipTpl(s, i) {
    i++;
    while (s[i] !== '`') {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === '$' && s[i + 1] === '{') { i = skipBraces(s, i + 2); continue; }
        i++;
    }
    return i + 1;
}
function skipBraces(s, i) {
    let d = 1;
    while (d) {
        const c = s[i];
        if (c === "'" || c === '"') { i = skipStr(s, i, c); continue; }
        if (c === '`') { i = skipTpl(s, i); continue; }
        if (c === '{') d++; else if (c === '}') d--;
        i++;
    }
    return i;
}
// Индекс закрывающей скобки для открывающей перед i.
function closeParen(s, i) {
    let d = 1;
    while (i < s.length) {
        const c = s[i];
        if (c === "'" || c === '"') { i = skipStr(s, i, c); continue; }
        if (c === '`') { i = skipTpl(s, i); continue; }
        if (c === '(') d++;
        else if (c === ')') { d--; if (!d) return i; }
        i++;
    }
    throw new Error('скобка не закрыта');
}
// Аргументы без переведённых частей: tr(…), fmt(…), serverText(…) вырезаются целиком.
function untranslated(args) {
    let s = args;
    for (let m; (m = /\b(?:tr|fmt|serverText)\(/.exec(s));) {
        const end = closeParen(s, m.index + m[0].length);
        s = s.slice(0, m.index) + '«T»' + s.slice(end + 1);
    }
    return s;
}

test('в cashier-desk.js каждый toast(), confirm() и prompt() показывает переведённый текст', () => {
    const code = DESK_SRC.replace(/(^|\s)\/\/.*$/gm, '$1');
    const bad = [];
    let n = 0;
    for (const m of code.matchAll(/\b(toast|confirm|prompt)\(/g)) {
        const start = m.index + m[0].length;
        const args = code.slice(start, closeParen(code, start));
        if (!args.trim()) continue;   // упоминание в тексте, не вызов
        n++;
        const rest = untranslated(args);
        if (CYR.test(rest) || /\.message\b/.test(rest) || /METHOD_RU\[/.test(rest) || /'Working…'|'Failed\.'/.test(rest)) {
            bad.push(code.slice(0, m.index).split('\n').length + ': ' + m[1] + '(' + args.replace(/\s+/g, ' ').slice(0, 160) + ')');
        }
    }
    assert.ok(n > 60, 'найдено вызовов: ' + n);
    assert.deepEqual(bad, []);
});

test('кнопка окна ждёт словами из словаря, а не «Working…»', () => {
    assert.ok(!DESK_SRC.includes("'Working…'"), 'нет «Working…» в коде');
    assert.ok(!DESK_SRC.includes("'Failed.'"), 'нет «Failed.» в коде');
    assert.equal(STRINGS['Выполняется…'].en, 'Working…');
    assert.equal(STRINGS['Не удалось.'].en, 'Failed.');
});

// ---- словарь: новые надписи кассы ---------------------------------------------------------

const NEW_DESK = [
    'Выполняется…', 'Не удалось.', 'Не удалось загрузить кассу: {e}',
    'Смена не открыта', 'Откройте смену, чтобы принимать оплаты. Укажите наличные, которые уже лежат в кассе, как начальный остаток.',
    'Начальный остаток (наличные в кассе)', 'Укажите корректный начальный остаток.', 'Не удалось открыть смену.', 'Смена открыта',
    'смена не сегодняшняя — закройте и откройте новую',
    'Вернуться к сегодня', 'Счета за другой день',
    'Покажем счета, которые в этот день выставили или оплатили. Статусы — текущие: счёт, выставленный тогда и оплаченный позже, будет отмечен оплаченным.',
    'Смена, плитки и отчёты наверху остаются сегодняшними — они про открытую кассу, а не про дату.', 'Будущий день показать нечем.',
    'Счета за {d}', 'Счета за {d} — филиал {b}', 'Приём оплат — счета клиники', 'Приём оплат — счета филиала {b}',
    'Прошедший день: только просмотр и печать', 'архив — только просмотр', 'За {d} счетов нет.', 'Нет счетов по выбранному фильтру.',
    'Не удалось загрузить счета: {e}', 'Действие',
    'История операций', 'Операций пока нет.', 'Возврат оплаты', 'Оплата', 'Внесение наличных', 'Изъятие наличных', 'Счёт {no} выставлен',
    'счёт {no}', 'счёт удалён из списка', 'врач: {name}', 'отменён', 'долг {n}', 'оплачен полностью',
    'НЕ ОПЛАЧЕН', 'ДОЛГ', 'ЧАСТИЧНО', 'ОПЛАЧЕН', 'ОТМЕНЁН', 'ВСЕ СЧЕТА', 'ДЕПОЗИТЫ',
    'Отменить депозит {no}? Деньги по нему не приняты.', 'Не удалось отменить: {e}', 'Депозит отменён.',
    'Вернуть по депозиту {no}\nПринято: {n} сум. Сколько вернуть?', 'Введите сумму возврата.', 'Не удалось вернуть.', 'Возврат оформлен: {n} сум',
    'Возвращён', 'Ждёт оплаты', 'выберет касса', '№ депозита', 'Кто завёл', 'Создан',
    'К приёму', 'Наличные попадут в ящик смены, карта и эквайринг — нет.', 'Приём депозита · {no}', 'Чем платит пациент', 'Принять оплату',
    'Не удалось принять: {e}', 'Депозит принят · {m}',
    'Удалить отменённый счёт', 'Удалить отменённый счёт {label} безвозвратно?\n\nУслуги пациента останутся, удаляется только сам документ.',
    'Не удалось удалить счёт.', 'Счёт удалён.', 'услугу',
    'Убрать «{name}»?\n\nЭто последняя услуга в счёте — счёт будет удалён целиком.',
    'Убрать «{name}» из счёта?\n\nУслуга вернётся к пациенту неоплаченной, сумма счёта уменьшится.',
    'Счёт удалён — услуг в нём не осталось.', '«{name}» убрана из счёта.', 'Не удалось убрать услугу.', 'Не удалось оформить долг.',
    'Отменить счёт · {no}', 'Счёт пациента {name} на {n} сум будет отменён.', 'Неначатые услуги счёта снова станут доступны для выставления.',
    'Не удалось отменить счёт.', 'Платежи · {no}', 'По счёту нет платежей.', 'Причина (необязательно)', 'Платёж от {d} · {m}', 'Сумма возврата',
    'Возврат уменьшит «Оплачено» по счёту; наличный возврат выдаётся из кассы текущей смены.', 'Оформить возврат', 'Укажите сумму возврата.',
    'Не удалось оформить возврат.', 'Возврат оформлен', 'Разрешите всплывающие окна для печати.', 'Нет счетов для выгрузки.', 'Не удалось сформировать файл.',
    'Закрыть смену · {no}', 'Пересчитанные наличные в кассе', 'Ожидается в кассе: {n} сум', 'Ожидается {n}', 'сходится', 'излишек +{n}', 'недостача {n}',
    'Укажите пересчитанную сумму.', 'Не удалось закрыть смену.', 'Смена закрыта — касса сходится', 'Смена закрыта — излишек +{n}', 'Смена закрыта — недостача {n}',
];
// Отказы депозита — ключ, как его пишет сервер; по-русски экран говорит своим текстом.
const NEW_DEP = [
    'deposit is already received.', 'deposit is already cancelled.', 'deposit is already refunded.', 'deposit is already spent.',
    'deposit is received — cancel is only for pending.', 'deposit is cancelled — cancel is only for pending.',
    'deposit is refunded — cancel is only for pending.', 'deposit is spent — cancel is only for pending.',
    'deposit not found.', 'amount must be a positive number.',
    'Депозит уже возвращён.', 'Возврат больше самого депозита.',
    'Вернуть можно только принятый депозит — этот в статусе «{s}».',
    'На балансе пациента только {n} — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.',
    'Нет открытой смены — откройте смену, чтобы принять депозит.', 'Нет открытой смены — откройте смену, чтобы оформить возврат.',
    'Укажите способ оплаты: наличные, карта или эквайринг.',
];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи кассы и отказы депозита: en и uz, те же {слоты}, uz — ʻ и ʼ, ключ один раз', () => {
    for (const s of [...NEW_DESK, ...NEW_DEP]) {
        const e = STRINGS[s];
        assert.ok(e && e.en && e.uz && e.ru, 'нет строки: ' + s);
        if (CYR.test(s)) assert.equal(e.ru, s, 'ru — сам ключ: ' + s);
        else assert.ok(CYR.test(e.ru), 'ru по-русски: ' + s);
        assert.equal(slots(e.en), slots(s), 'en: ' + s);
        assert.equal(slots(e.uz), slots(s), 'uz: ' + s);
        assert.ok(!CYR.test(e.en) && !CYR.test(e.uz), 'кириллица в en/uz: ' + s);
        assert.ok(!/['`‘’]/.test(e.uz), 'апостроф в uz: ' + e.uz);
        const n = DICT_SRC.split(JSON.stringify(s) + ':').length - 1;
        assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
    }
});

test('надписи кассы стоят в cashier-desk.js буква в букву', () => {
    for (const s of NEW_DESK) {
        const lit = "'" + s.replace(/\n/g, '\\n') + "'";
        assert.ok(DESK_SRC.includes(lit), 'нет в коде: ' + lit);
    }
});
