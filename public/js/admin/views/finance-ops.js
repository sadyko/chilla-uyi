// FIN_LEDGER_V1 — «Финансы»: вкладки «Операции», «Остатки денег» и «Статьи».
//
//   Операции — список операций мест (Касса сум и $, Карта, Банк), «+ Приход»,
//              «+ Расход», «⇄ Перевод» (и обмен валют в Кассе), «Отменить».
//   Остатки  — дата начала учёта, остатки на начало, остатки сейчас и смены,
//              которые ещё не сверены (их деньги в остатки ещё не вошли).
//   Статьи   — список статей: название, строка отчёта, отметки кассы, активна.
//
// Сервер проверяет всё сам (server/services/rpc/finance.js); экран только
// собирает поля и показывает ответ. Тот же порядок, что у fx-window.js:
//   seq  — номер последней загрузки: опоздавший ответ не рисуется;
//   busy — действие идёт: его кнопки заперты, второй запрос не уйдёт.
//
// Ключи «Касса», «Остатки», «Перевод» в словаре уже заняты другим смыслом
// («Cashier / Cash Desk», «Stock levels», «Bank Transfer»), поэтому здесь свои:
// «Касса, сум», «Остатки денег», «⇄ Перевод». «Приход», «Расход» и
// «Себестоимость» — общие со складом: их перевод («In», «Out», «Cost») подходит
// обоим экранам.
//
// Отказ сервера показывается через tr(): постоянный текст переведён, текст с
// подставленным именем или датой остаётся русским.
import { supabase } from '../../supabase.js';
import { h, clear, toast, field } from '../ui.js';
import { tr, serverText } from '../i18n.js';
import { formatRate, formatUsd, RATE_MIN, RATE_MAX } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы

const round2 = (n) => Math.round(n * 100) / 100;
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');
const RED = 'var(--crit-700, #b91c1c)';
const GREEN = 'var(--ok-700, #15803d)';
const GREY = 'var(--ink-400, #9aa3ab)';
const cell = { padding: '6px', borderBottom: '1px solid var(--ink-100)' };
const head = { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' };

// Место и валюта — одна строка: доллары бывают только в Кассе.
export const PLACES = [
    { key: 'cash:UZS', account: 'cash', currency: 'UZS', label: 'Касса, сум' },
    { key: 'cash:USD', account: 'cash', currency: 'USD', label: 'Касса, $' },
    { key: 'card:UZS', account: 'card', currency: 'UZS', label: 'Карта' },
    { key: 'bank:UZS', account: 'bank', currency: 'UZS', label: 'Банк' },
];
const placeOf = (key) => PLACES.find((p) => p.key === key) || PLACES[0];
const placeLabel = (account, currency) => (PLACES.find((p) => p.account === account && p.currency === currency) || { label: account }).label;

const KIND_LABEL = {
    opening: 'Остаток на начало', income: 'Приход', expense: 'Расход',
    transfer: '⇄ Перевод', payout: 'Выплата', shift: 'Сверка смены',
};
const VOIDABLE = ['income', 'expense', 'transfer', 'payout'];

export const LINE_LABEL = {
    other_income: 'Прочие операционные доходы', vat: 'НДС', cost: 'Себестоимость',
    admin: 'Административные расходы', finance: 'Финансовые расходы', profit_tax: 'Налог на прибыль',
    none: 'Только движение денег',
};
const LINES = Object.keys(LINE_LABEL);

/** 1 500 000 сум · $300 · −50 000 сум */
export function money(n, currency) {
    const v = Number(n) || 0;
    if (currency === 'USD') return formatUsd(v);
    return fmt('{n} сум', { n: (v < 0 ? '−' : '') + formatRate(Math.abs(v)) });
}

/** Сумма из поля: '1 500 000', '1500,5' → число; сумы — до 2 знаков, $ — целые; иначе null. */
export function parseAmount(v, currency, { zero = false } = {}) {
    const s = String(v == null ? '' : v).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
    if (s === '' && zero) return 0;
    const re = currency === 'USD' ? /^\d+$/ : /^\d+(\.\d{1,2})?$/;
    if (!re.test(s)) return null;
    const n = Number(s);
    return n > 0 || (zero && n === 0) ? n : null;
}

// EASYMED_REVIEW client-i18n-4 — serverText: и точный ключ, и отказ со значением внутри («Статья «…» уже есть.»).
const errText = (error, fallback) => serverText((error && error.message) || fallback);
const failBox = (error, fallback) => h('div', { class: 'muted', 'data-error': '1' }, errText(error, fallback));

function select(options, value, attrs = {}) {
    const el = h('select', attrs, ...options.map(([v, label]) => h('option', { value: v }, label)));
    el.value = value;
    return el;
}

function input(attrs) {
    const el = h('input', attrs);
    el.value = attrs.value != null ? String(attrs.value) : '';
    return el;
}

function checkbox(on, attrs = {}) {
    const el = h('input', { type: 'checkbox', ...attrs });
    el.checked = !!on;
    return el;
}

/** Окно поверх экрана: { overlay, body, foot, close }. */
function openModal(title) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body', style: { maxHeight: '70vh', overflowY: 'auto' } });
    const foot = h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }));
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '520px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'modal-close', onclick: close }, '×')),
        body, foot));
    document.body.appendChild(overlay);
    return { overlay, body, foot, close };
}

// Курс дня для формы: fx_rate_for открыт любому вошедшему. Пусто — курса нет.
async function dayRate(day) {
    const { data } = await supabase.rpc('fx_rate_for', { day });
    return data && data.rate && data.rate.buy != null ? data.rate.buy : null;
}

const negativeText = (neg) => neg.map((n) => tr(placeLabel(n.account, n.currency)) + ': ' + money(n.balance, n.currency)).join(', ');

/** Предупреждения проверки (dry_run): минус в месте, далёкий курс обмена. */
function warningsOf(d) {
    const out = [];
    if (d.negative && d.negative.length) out.push(fmt('Остаток станет отрицательным: {list}', { list: negativeText(d.negative) }));
    if (d.rate_warning) {
        out.push(fmt('Курс обмена {x} отличается от курса {r} больше чем на 5%.',
            { x: formatRate(d.rate_warning.implied_rate), r: formatRate(d.rate_warning.rate) }));
    }
    return out;
}

/**
 * Кнопка сохранения операции: сначала проверка без записи (dry_run). Остаток
 * уйдёт в минус или курс обмена далёк от курса — сказать об этом и сохранить
 * только по второму нажатию. Сервер не отказывает: операции вводят не по
 * порядку. Правка формы (reset) снимает предупреждение: оно было о других цифрах.
 */
function entrySaver({ build, warnEl, onSaved }) {
    let busy = false;
    let confirmed = null;   // тело запроса, которое человек уже подтвердил
    const btn = h('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'save' }, 'Сохранить');
    const setLabel = (t) => { clear(btn); btn.appendChild(document.createTextNode(tr(t))); };
    const reset = () => {
        if (confirmed === null) return;
        confirmed = null;
        clear(warnEl);
        setLabel('Сохранить');
    };
    btn.addEventListener('click', async () => {
        if (busy) return;
        const args = build();
        if (!args) return;
        const key = JSON.stringify(args);
        busy = true; btn.disabled = true;
        try {
            if (confirmed !== key) {
                const dry = await supabase.rpc('fin_entry_create', { ...args, dry_run: true });
                if (dry.error) { toast(errText(dry.error, 'Не сохранилось.'), 'fail'); return; }
                const warns = warningsOf(dry.data || {});
                if (warns.length) {
                    confirmed = key;
                    clear(warnEl);
                    warnEl.appendChild(h('div', { style: { color: RED, fontSize: '12.5px' }, 'data-warn': '1' },
                        ...warns.map((w) => h('div', null, w))));
                    setLabel('Сохранить всё равно');
                    return;
                }
            }
            const { error } = await supabase.rpc('fin_entry_create', args);
            if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
            toast(tr('Операция сохранена'), 'ok');
            onSaved();
        } finally {
            busy = false; btn.disabled = false;
        }
    });
    return { btn, reset };
}

/** Любая правка полей — fn (снять устаревшее предупреждение). */
function onEdit(els, fn) {
    for (const el of els) { el.addEventListener('input', fn); el.addEventListener('change', fn); }
}

/**
 * Поле курса (§4: курс видно и можно поправить): курс выбранного дня, пока
 * человек поле не трогал. Вписанный руками курс смена даты не стирает.
 */
function rateField(dayEl) {
    const el = input({ type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-field': 'rate' });
    let touched = false;
    el.addEventListener('input', () => { touched = true; });
    const refill = async () => {
        if (touched || !dayEl.value) return;
        const asked = dayEl.value;
        const r = await dayRate(asked);
        if (!touched && dayEl.value === asked) el.value = r != null ? formatRate(r) : '';
    };
    dayEl.addEventListener('change', refill);
    refill();
    return el;
}

/**
 * «Контрагент» (§4): сотрудник, поставщик или свободный текст — что-то одно.
 * people — обещание списков fin_counterparties; уволенных сотрудников не
 * предлагаем. value(): поля запроса; null — выбран вид, но не человек.
 */
function counterpartyPicker(people) {
    const kind = select([['text', 'Текст'], ['employee', 'Сотрудник'], ['supplier', 'Поставщик']], 'text', { 'data-field': 'cp_kind' });
    const text = input({ type: 'text', maxlength: '200', 'data-field': 'counterparty' });
    const emp = select([['', '— выберите сотрудника —']], '', { 'data-field': 'employee' });
    const sup = select([['', '— выберите поставщика —']], '', { 'data-field': 'supplier' });
    const boxes = { text: h('div', null, text), employee: h('div', null, emp), supplier: h('div', null, sup) };
    const sync = () => { for (const [k, b] of Object.entries(boxes)) b.style.display = kind.value === k ? '' : 'none'; };
    kind.addEventListener('change', sync);
    sync();
    people.then((p) => {
        for (const e of p.employees.filter((x) => x.active)) emp.appendChild(h('option', { value: String(e.id) }, e.full_name));
        for (const x of p.suppliers) sup.appendChild(h('option', { value: String(x.id) }, x.name));
    });
    const value = () => {
        if (kind.value === 'employee') {
            if (!emp.value) { toast(tr('Выберите сотрудника.'), 'fail'); return null; }
            return { employee_id: Number(emp.value) };
        }
        if (kind.value === 'supplier') {
            if (!sup.value) { toast(tr('Выберите поставщика.'), 'fail'); return null; }
            return { supplier_id: Number(sup.value) };
        }
        const t = text.value.trim();
        return t ? { counterparty: t } : {};
    };
    const el = field('Контрагент', h('div', { style: { display: 'grid', gap: '6px' } }, kind, boxes.text, boxes.employee, boxes.supplier));
    return { el, value, fields: [kind, text, emp, sup] };
}

// ---- «Операции» -------------------------------------------------------------------------

export function renderFinOps(container) {
    const root = h('div', { class: 'fin-ops' });
    container.appendChild(root);
    const filt = { place: '', kind: '', from: '', to: '', include_voided: false };
    let seq = 0;
    let cats = [];
    let people = null;   // обещание списков контрагентов: один запрос на вкладку
    const loadPeople = () => {
        if (!people) {
            people = supabase.rpc('fin_counterparties', {}).then(({ data, error }) => {
                if (error || !data) { people = null; return { employees: [], suppliers: [] }; }
                return { employees: Array.isArray(data.employees) ? data.employees : [], suppliers: Array.isArray(data.suppliers) ? data.suppliers : [] };
            });
        }
        return people;
    };

    const load = async () => {
        const my = ++seq;
        const p = filt.place ? placeOf(filt.place) : null;
        const args = {};
        if (p) { args.account = p.account; args.currency = p.currency; }
        if (filt.kind) args.kind = filt.kind;
        if (filt.from) args.from = filt.from;
        if (filt.to) args.to = filt.to;
        if (filt.include_voided) args.include_voided = true;
        const [list, cl] = await Promise.all([
            supabase.rpc('fin_entries_list', args),
            cats.length ? Promise.resolve({ data: { categories: cats } }) : supabase.rpc('fin_categories_list', {}),
        ]);
        if (my !== seq) return;   // пока шёл ответ, фильтр сменили — рисует та загрузка
        clear(root);
        if (list.error || !list.data || !Array.isArray(list.data.entries)) { root.appendChild(failBox(list.error, 'Не удалось загрузить операции.')); return; }
        if (cl.data && cl.data.categories) cats = cl.data.categories;
        paint(list.data);
    };

    const ctx = () => ({ cats, reload: load, people: loadPeople });

    const paint = (data) => {
        const ctxNow = { ...ctx(), start: data.start_day, today: data.today };
        root.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' } },
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-act': 'income', onclick: () => openEntryForm('income', ctxNow) }, '+ Приход'),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-act': 'expense', onclick: () => openEntryForm('expense', ctxNow) }, '+ Расход'),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-act': 'transfer', onclick: () => openTransferForm(ctxNow) }, '⇄ Перевод')));

        const place = select([['', 'Все места'], ...PLACES.map((x) => [x.key, x.label])], filt.place, { 'data-filter': 'place' });
        const kind = select([['', 'Все виды'], ...Object.entries(KIND_LABEL)], filt.kind, { 'data-filter': 'kind' });
        const from = input({ type: 'date', value: filt.from, 'data-filter': 'from', min: data.start_day, max: data.today });
        const to = input({ type: 'date', value: filt.to, 'data-filter': 'to', min: data.start_day, max: data.today });
        const voided = checkbox(filt.include_voided, { 'data-filter': 'voided' });
        const onFilter = () => {
            Object.assign(filt, { place: place.value, kind: kind.value, from: from.value, to: to.value, include_voided: !!voided.checked });
            load();
        };
        for (const el of [place, kind, from, to, voided]) el.addEventListener('change', onFilter);
        root.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: '10px' } },
            field('Место', place), field('Вид', kind), field('С', from), field('По', to),
            h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '13px' } }, voided, 'Показывать отменённые')));

        if (!data.entries.length) {
            root.appendChild(h('div', { class: 'muted', 'data-empty': '1' }, 'Операций нет.'));
            return;
        }
        root.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Место', 'Вид', 'Статья', 'Сумма', 'Контрагент, примечание', 'Кто ввёл', ''].map((c) =>
                h('th', { style: head }, c)))),
            h('tbody', null, ...data.entries.map((e) => entryRow(e, ctxNow)))));
        if (data.truncated) root.appendChild(h('div', { class: 'muted', style: { marginTop: '6px' } }, 'Показаны последние операции — сузьте фильтр.'));
    };

    const entryRow = (e, c) => {
        const out = e.direction === 'out';
        const voided = !!e.voided_at;
        const who = [e.employee_name, e.supplier_name, e.counterparty, e.note].filter(Boolean).join(' · ');
        // Отменённая: строка серая, зачёркнуты сумма и статья — причина читается.
        const strike = voided ? { textDecoration: 'line-through' } : null;
        return h('tr', { 'data-row': e.id, 'data-voided': voided ? '1' : null, style: voided ? { color: GREY } : null },
            h('td', { style: cell }, ru(e.day)),
            h('td', { style: cell }, placeLabel(e.account, e.currency)),
            h('td', { style: cell }, KIND_LABEL[e.kind] || e.kind),
            h('td', { style: { ...cell, ...strike } }, e.category_name || '—'),
            h('td', { class: 'num', style: { ...cell, ...strike, color: voided ? GREY : out ? RED : GREEN, whiteSpace: 'nowrap' } },
                (out ? '−' : '+') + money(e.amount, e.currency),
                e.currency === 'USD' && e.rate ? h('div', { style: { color: GREY, fontSize: '11px' } }, fmt('по курсу {r}', { r: formatRate(e.rate) })) : null),
            h('td', { style: cell }, who || '—',
                voided ? h('div', { style: { fontSize: '11px' } }, fmt('Отменено: {r}', { r: e.void_reason || '' })) : null),
            h('td', { style: cell }, e.created_by_name || '—'),
            h('td', { style: cell }, !voided && VOIDABLE.includes(e.kind)
                ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'void', onclick: () => openVoidForm(e, c) }, 'Отменить')
                : null));
    };

    return load();
}

function openEntryForm(kind, c) {
    const m = openModal(kind === 'income' ? '+ Приход' : '+ Расход');
    const day = input({ type: 'date', value: c.today, min: c.start, max: c.today, 'data-field': 'day' });
    const place = select(PLACES.map((p) => [p.key, p.label]), 'cash:UZS', { 'data-field': 'place' });
    const amount = input({ type: 'text', inputmode: 'decimal', placeholder: '0', 'data-field': 'amount' });
    // Своя статья, активная; для прихода — сначала доходные, для расхода — остальные.
    const mine = c.cats.filter((x) => !x.system_code && x.active);
    const first = (x) => (kind === 'income') === (x.report_line === 'other_income') ? 0 : 1;
    mine.sort((a, b) => first(a) - first(b) || String(a.name).localeCompare(String(b.name), 'ru'));
    const category = select([['', '— выберите статью —'], ...mine.map((x) => [String(x.id), x.name])], '', { 'data-field': 'category' });
    // Курс виден у любой операции; обязателен он только у долларов — это решает сервер.
    const rate = rateField(day);
    const cp = counterpartyPicker(c.people());
    const note = input({ type: 'text', maxlength: '500', 'data-field': 'note' });
    const warn = h('div');

    m.body.appendChild(h('div', { style: { display: 'grid', gap: '10px' } },
        field('Дата', day), field('Место', place), field('Сумма', amount), field('Курс', rate), field('Статья', category),
        cp.el, field('Примечание', note), warn));

    const save = entrySaver({
        warnEl: warn,
        build: () => {
            const p = placeOf(place.value);
            const n = parseAmount(amount.value, p.currency);
            if (n === null) { toast(tr(p.currency === 'USD' ? 'Доллары — целое число больше нуля.' : 'Сумма — число больше нуля, до двух знаков после запятой.'), 'fail'); return null; }
            if (!category.value) { toast(tr('Выберите статью.'), 'fail'); return null; }
            const who = cp.value();
            if (who === null) return null;
            const args = { kind, day: day.value, account: p.account, currency: p.currency, amount: n, category_id: Number(category.value), ...who };
            if (rate.value.trim()) args.rate = rate.value.trim();
            if (note.value.trim()) args.note = note.value.trim();
            return args;
        },
        onSaved: () => { m.close(); c.reload(); },
    });
    onEdit([day, place, amount, rate, category, note, ...cp.fields], save.reset);
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
    m.foot.appendChild(save.btn);
    return m;
}

function openTransferForm(c) {
    const m = openModal('⇄ Перевод');
    const day = input({ type: 'date', value: c.today, min: c.start, max: c.today, 'data-field': 'day' });
    const from = select(PLACES.map((p) => [p.key, p.label]), 'cash:UZS', { 'data-field': 'from' });
    const to = select(PLACES.map((p) => [p.key, p.label]), 'bank:UZS', { 'data-field': 'to' });
    const amount = input({ type: 'text', inputmode: 'decimal', placeholder: '0', 'data-field': 'amount' });
    const toAmount = input({ type: 'text', inputmode: 'decimal', placeholder: '0', 'data-field': 'to_amount' });
    const rate = rateField(day);
    const implied = h('div', { class: 'muted', style: { fontSize: '12px' }, 'data-implied': '1' });
    const exchangeBox = h('div', { style: { display: 'none', gap: '10px' } },
        h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Обмен валют в Кассе: впишите, сколько отдали и сколько получили.'),
        field('Получили', toAmount), implied);
    const note = input({ type: 'text', maxlength: '500', 'data-field': 'note' });
    const warn = h('div');
    const isExchange = () => placeOf(from.value).currency !== placeOf(to.value).currency;

    // Курс обмена — сумы ÷ доллары из самих сумм; null — не обмен или суммы не дописаны.
    const impliedRate = () => {
        if (!isExchange()) return null;
        const f = placeOf(from.value);
        const t = placeOf(to.value);
        const a = parseAmount(amount.value, f.currency);
        const b = parseAmount(toAmount.value, t.currency);
        if (a === null || b === null) return null;
        return round2(f.currency === 'UZS' ? a / b : b / a);
    };
    const showImplied = () => {
        clear(implied);
        const x = impliedRate();
        if (x !== null) implied.appendChild(document.createTextNode(fmt('Курс обмена: {r}', { r: formatRate(x) })));
    };
    const sync = () => {
        exchangeBox.style.display = isExchange() ? 'grid' : 'none';
        showImplied();
    };
    from.addEventListener('change', sync);
    to.addEventListener('change', sync);
    onEdit([amount, toAmount], showImplied);

    m.body.appendChild(h('div', { style: { display: 'grid', gap: '10px' } },
        field('Дата', day), field('Откуда', from), field('Куда', to), field('Сумма', amount), field('Курс', rate), exchangeBox,
        field('Примечание', note), warn));

    const save = entrySaver({
        warnEl: warn,
        build: () => {
            const f = placeOf(from.value);
            const t = placeOf(to.value);
            if (f.key === t.key) { toast(tr('Перевод — между разными местами.'), 'fail'); return null; }
            const n = parseAmount(amount.value, f.currency);
            if (n === null) { toast(tr(f.currency === 'USD' ? 'Доллары — целое число больше нуля.' : 'Сумма — число больше нуля, до двух знаков после запятой.'), 'fail'); return null; }
            const args = { kind: 'transfer', day: day.value, from: { account: f.account, currency: f.currency, amount: n },
                to: { account: t.account, currency: t.currency } };
            if (isExchange()) {
                const got = parseAmount(toAmount.value, t.currency);
                if (got === null) { toast(tr('Обмен валют: впишите обе суммы — сколько отдали и сколько получили.'), 'fail'); return null; }
                const x = impliedRate();
                if (x < RATE_MIN || x > RATE_MAX) { toast(fmt('Курс обмена {x} — вне пределов: проверьте обе суммы.', { x: formatRate(x) }), 'fail'); return null; }
                args.to.amount = got;
            }
            if (rate.value.trim()) args.rate = rate.value.trim();
            if (note.value.trim()) args.note = note.value.trim();
            return args;
        },
        onSaved: () => { m.close(); c.reload(); },
    });
    onEdit([day, from, to, amount, toAmount, rate, note], save.reset);
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
    m.foot.appendChild(save.btn);
    return m;
}

function openVoidForm(e, c) {
    const m = openModal('Отменить операцию');
    const reason = input({ type: 'text', maxlength: '500', 'data-field': 'reason' });
    m.body.appendChild(h('div', { style: { display: 'grid', gap: '10px' } },
        h('div', null, ru(e.day) + ' · ' + tr(placeLabel(e.account, e.currency)) + ' · ' + (e.direction === 'out' ? '−' : '+') + money(e.amount, e.currency)),
        e.kind === 'transfer' ? h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Перевод отменяется целиком — обе строки.') : null,
        field('Причина', reason)));
    let busy = false;
    const go = h('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'void-confirm', onclick: async () => {
        if (busy) return;
        if (!reason.value.trim()) { toast(tr('Укажите причину отмены.'), 'fail'); return; }
        busy = true; go.disabled = true;
        const { error } = await supabase.rpc('fin_entry_void', { id: e.id, reason: reason.value.trim() });
        busy = false; go.disabled = false;
        if (error) { toast(errText(error, 'Не получилось.'), 'fail'); return; }
        toast(tr('Операция отменена'), 'ok');
        m.close();
        c.reload();
    } }, 'Отменить операцию');
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
    m.foot.appendChild(go);
    return m;
}

// ---- «Остатки денег» ----------------------------------------------------------------

export function renderFinBalances(container) {
    const root = h('div', { class: 'fin-balances' });
    container.appendChild(root);
    let seq = 0;
    let busy = false;
    let actionBtns = [];
    const setBusy = (v) => { busy = v; for (const b of actionBtns) b.disabled = v; };

    const load = async () => {
        const my = ++seq;
        const s = await supabase.rpc('fin_settings_get', {});
        let b = null;
        let rate = null;   // курс на остатках: записанный, иначе курс дня начала
        if (s.data && s.data.start_day) {
            [b, rate] = await Promise.all([
                supabase.rpc('fin_balances', {}),
                s.data.opening_rate != null ? Promise.resolve(s.data.opening_rate) : dayRate(s.data.start_day),
            ]);
        }
        if (my !== seq) return;
        clear(root);
        actionBtns = [];
        if (s.error || !s.data) { root.appendChild(failBox(s.error, 'Не удалось загрузить остатки.')); return; }
        paintStart(s.data);
        if (s.data.start_day) {
            paintOpenings(s.data, rate);
            if (b && b.data) paintBalances(b.data);
            else root.appendChild(failBox(b && b.error, 'Не удалось загрузить остатки.'));
        }
        for (const x of actionBtns) x.disabled = busy;
    };

    // Действие с запертыми кнопками; после ответа — перечитать вкладку.
    const act = async (rpc, args, okText) => {
        if (busy) return;
        setBusy(true);
        const { error } = await supabase.rpc(rpc, args);
        setBusy(false);
        if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
        toast(tr(okText), 'ok');
        await load();
    };

    const section = (title, ...kids) => h('div', { style: { marginBottom: '18px' } },
        h('h3', { style: { fontSize: '14px', margin: '0 0 8px' } }, title), ...kids);

    const paintStart = (s) => {
        const day = input({ type: 'date', value: s.start_day || '', max: s.today, 'data-field': 'start' });
        const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-act': 'start-save', onclick: () => {
            if (!day.value) { toast(tr('Выберите дату.'), 'fail'); return; }
            act('fin_start_set', { day: day.value }, 'Дата начала сохранена');
        } }, 'Сохранить дату');
        if (s.start_locked) { day.setAttribute('disabled', ''); day.disabled = true; }
        else actionBtns.push(save);
        root.appendChild(section('Дата начала учёта',
            !s.start_day ? h('div', { style: { color: 'var(--warn-700, #b45309)', fontSize: '13px', marginBottom: '8px' }, 'data-nostart': '1' },
                'Задайте дату начала: с неё «Финансы» ведут деньги клиники.') : null,
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end' } }, field('Дата', day), s.start_locked ? null : save),
            // FIN_SHIFT_V1 — деньги, оставшиеся в ящике, придут сверкой первой смены
            // (излишком): в остатки на начало их не вписывают.
            h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' }, 'data-start-hint': '1' },
                'Выберите дату начала после дня, когда кассы сданы: в ящиках кассиров не должно оставаться денег — они войдут при сверке смен.'),
            s.start_locked ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' }, 'data-locked': '1' }, s.start_locked) : null));
    };

    const paintOpenings = (s, r) => {
        // §4: курс видно и можно поправить — он ложится на все остатки на начало.
        const rateEl = input({ type: 'text', inputmode: 'decimal', placeholder: '12 000', value: r != null ? formatRate(r) : '', 'data-field': 'rate' });
        const inputs = PLACES.map((p) => {
            const key = p.account === 'cash' ? (p.currency === 'USD' ? 'cash_usd' : 'cash_uzs') : p.account;
            const v = s.openings[key] || 0;
            return { p, key, el: input({ type: 'text', inputmode: 'decimal', value: v ? (p.currency === 'USD' ? String(v) : formatRate(v)) : '', placeholder: '0', 'data-field': key }) };
        });
        const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-act': 'openings-save', onclick: () => {
            const args = {};
            for (const x of inputs) {
                const n = parseAmount(x.el.value, x.p.currency, { zero: true });
                if (n === null) { toast(tr('Проверьте суммы: сумы — до двух знаков после запятой, доллары — целые.'), 'fail'); return; }
                args[x.key] = n;
            }
            if (rateEl.value.trim()) args.rate = rateEl.value.trim();
            act('fin_openings_save', args, 'Остатки на начало сохранены');
        } }, 'Сохранить остатки');
        actionBtns.push(save);
        root.appendChild(section(fmt('Остатки на начало {d}', { d: ru(s.start_day) }),
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' } },
                ...inputs.flatMap((x) => (x.key === 'cash_usd' ? [field(x.p.label, x.el), field('Курс', rateEl)] : [field(x.p.label, x.el)])), save)));
    };

    const paintBalances = (b) => {
        root.appendChild(section('Остатки сейчас',
            h('table', { style: { fontSize: '13px', borderCollapse: 'collapse', minWidth: '320px' } },
                h('tbody', null, ...b.balances.map((x) => h('tr', { 'data-place': x.account + ':' + x.currency },
                    h('td', { style: cell }, placeLabel(x.account, x.currency)),
                    h('td', { class: 'num', style: { ...cell, textAlign: 'right', color: x.balance < 0 ? RED : null } }, money(x.balance, x.currency)))))),
            unreconciledNote(b.unreconciled)));
    };

    return load();
}

// FIN_SHIFT_V1 — несверенные смены (fin_balances.unreconciled, правило сверки смен); нет ответа — строки нет.
function unreconciledNote(u) {
    if (!u) return null;
    if (!u.count) return h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' }, 'data-unreconciled': '0' }, 'Все смены с даты начала сверены.');
    return h('div', { style: { fontSize: '12.5px', marginTop: '8px', color: 'var(--warn-700, #b45309)' }, 'data-unreconciled': String(u.count) },
        fmt('Не сверено смен: {n} (открыто: {o}). Их деньги в остатки ещё не вошли:', { n: u.count, o: u.open }),
        h('div', null, [
            tr('Касса, сум') + ' ' + money(u.cash_uzs, 'UZS'),
            tr('Касса, $') + ' ' + money(u.cash_usd, 'USD'),
            tr('Карта') + ' ' + money(u.card, 'UZS'),
            tr('Банк') + ' ' + money(u.bank, 'UZS'),
        ].join(' · ')));
}

// ---- «Статьи» ----------------------------------------------------------------------------

export function renderFinCategories(container) {
    const root = h('div', { class: 'fin-categories' });
    container.appendChild(root);
    let seq = 0;

    const load = async () => {
        const my = ++seq;
        const { data, error } = await supabase.rpc('fin_categories_list', {});
        if (my !== seq) return;
        clear(root);
        if (error || !data) { root.appendChild(failBox(error, 'Не удалось загрузить статьи.')); return; }
        root.appendChild(h('div', { style: { marginBottom: '10px' } },
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', 'data-act': 'cat-new', onclick: () => openCategoryForm(null, load) }, '+ Статья')));
        const tick = (v) => (v ? '✓' : '—');
        const rows = [];
        for (const line of LINES) {
            const group = data.categories.filter((x) => x.report_line === line);
            if (!group.length) continue;
            rows.push(h('tr', { 'data-line': line }, h('td', { colspan: '5', style: { ...cell, fontWeight: 600, paddingTop: '12px' } }, LINE_LABEL[line])));
            for (const x of group) {
                rows.push(h('tr', { 'data-cat': x.id, style: x.active ? null : { color: GREY } },
                    h('td', { style: cell }, x.name,
                        x.system_code ? h('span', { class: 'tag', style: { marginLeft: '6px', fontSize: '11px' } }, 'системная') : null,
                        x.note ? h('div', { style: { fontSize: '11px', color: GREY } }, x.note) : null),
                    h('td', { style: { ...cell, textAlign: 'center' } }, tick(x.till_in)),
                    h('td', { style: { ...cell, textAlign: 'center' } }, tick(x.till_out)),
                    h('td', { style: { ...cell, textAlign: 'center' } }, x.active ? '✓' : tr('отключена')),
                    h('td', { style: cell }, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'cat-edit', onclick: () => openCategoryForm(x, load) }, 'Изменить'))));
            }
        }
        root.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Статья', 'В кассе: внести', 'В кассе: изъять', 'Активна', ''].map((c) => h('th', { style: head }, c)))),
            h('tbody', null, ...rows)));
    };

    return load();
}

function openCategoryForm(cat, reload) {
    const sys = !!(cat && cat.system_code);
    const m = openModal(cat ? 'Статья' : '+ Статья');
    const name = input({ type: 'text', maxlength: '100', value: cat ? cat.name : '', 'data-field': 'name' });
    const line = select(LINES.map((l) => [l, LINE_LABEL[l]]), cat ? cat.report_line : 'admin', { 'data-field': 'line' });
    const active = checkbox(cat ? cat.active : true, { 'data-field': 'active' });
    const tillIn = checkbox(cat ? cat.till_in : false, { 'data-field': 'till_in' });
    const tillOut = checkbox(cat ? cat.till_out : false, { 'data-field': 'till_out' });
    if (sys) for (const el of [line, active, tillIn, tillOut]) { el.setAttribute('disabled', ''); el.disabled = true; }
    const row = (box, label) => h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '13px' } }, box, label);
    m.body.appendChild(h('div', { style: { display: 'grid', gap: '10px' } },
        sys ? h('div', { class: 'muted', style: { fontSize: '12px' }, 'data-system': '1' }, 'Системная статья: программа ставит её сама, менять можно только название.') : null,
        field('Название', name), field('Строка отчёта', line),
        row(active, 'Активна'), row(tillIn, 'В кассе: внести'), row(tillOut, 'В кассе: изъять')));
    let busy = false;
    const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'save', onclick: async () => {
        if (busy) return;
        if (!name.value.trim()) { toast(tr('Впишите название статьи.'), 'fail'); return; }
        const args = sys ? { id: cat.id, name: name.value.trim() }
            : { name: name.value.trim(), report_line: line.value, active: !!active.checked, till_in: !!tillIn.checked, till_out: !!tillOut.checked };
        if (cat) args.id = cat.id;
        busy = true; save.disabled = true;
        const { error } = await supabase.rpc('fin_category_save', args);
        busy = false; save.disabled = false;
        if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
        toast(tr('Статья сохранена'), 'ok');
        m.close();
        reload();
    } }, 'Сохранить');
    m.foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: m.close }, 'Закрыть'));
    m.foot.appendChild(save);
    return m;
}

