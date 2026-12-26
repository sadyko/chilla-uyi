// FIN_LEDGER_V1, SALARY_DISPENSE_V1 — общее у окон вкладки «Операции» (finance-ops.js) и окна
// «Выдать зарплату» (finance-dispense.js): места денег, деньги и суммы, окно поверх экрана,
// курс дня и кнопка записи с проверкой без записи (dry_run) и предупреждением «Остаток
// станет отрицательным». Вынесено из finance-ops.js, чтобы окно выдачи брало те же правила,
// а не их копию, и чтобы два модуля не подключали друг друга по кругу.
//
// Отказ сервера показывается через serverText(): постоянный текст переведён, текст со
// значением внутри — по шаблону (SERVER_TEMPLATES в i18n.js).
import { supabase } from '../../supabase.js';
import { h, clear, toast } from '../ui.js';
import { tr, serverText } from '../i18n.js';
import { formatRate, formatUsd } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы

export const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
export const RED = 'var(--crit-700, #b91c1c)';

// Место и валюта — одна строка: доллары бывают только в Кассе.
export const PLACES = [
    { key: 'cash:UZS', account: 'cash', currency: 'UZS', label: 'Касса, сум' },
    { key: 'cash:USD', account: 'cash', currency: 'USD', label: 'Касса, $' },
    { key: 'card:UZS', account: 'card', currency: 'UZS', label: 'Карта' },
    { key: 'bank:UZS', account: 'bank', currency: 'UZS', label: 'Банк' },
];
export const placeLabel = (account, currency) => (PLACES.find((p) => p.account === account && p.currency === currency) || { label: account }).label;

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

// FIN_F3 — до даты начала учёта «Операции» и «Сверка смен» списка не просят и пишут это —
// слово в слово отказ сервера (requireStart, server/services/finance/ledger.js; тест сверяет).
export const NO_START = 'Сначала задайте дату начала на вкладке «Остатки денег».';

// EASYMED_REVIEW client-i18n-4 — serverText: и точный ключ, и отказ со значением внутри («Статья «…» уже есть.»).
export const errText = (error, fallback) => serverText((error && error.message) || fallback);

export function input(attrs) {
    const el = h('input', attrs);
    el.value = attrs.value != null ? String(attrs.value) : '';
    return el;
}

export function checkbox(on, attrs = {}) {
    const el = h('input', { type: 'checkbox', ...attrs });
    el.checked = !!on;
    return el;
}

/**
 * Окно поверх экрана: { overlay, body, foot, left, close }. left — место в подвале
 * слева от кнопок. width — ширина окна (SALARY_DISPENSE_V1: окну со списком нужно шире).
 */
export function openModal(title, { width = '520px' } = {}) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body', style: { maxHeight: '70vh', overflowY: 'auto' } });
    const left = h('span', { class: 'grow' });
    const foot = h('footer', { class: 'modal-foot' }, left);
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width, maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'modal-close', onclick: close }, '×')),
        body, foot));
    document.body.appendChild(overlay);
    return { overlay, body, foot, left, close };
}

// Курс дня для формы: fx_rate_for открыт любому вошедшему. Пусто — курса нет.
export async function dayRate(day) {
    const { data } = await supabase.rpc('fx_rate_for', { day });
    return data && data.rate && data.rate.buy != null ? data.rate.buy : null;
}

// SALARY_DISPENSE_V1 — коды отказа, после которых ничего не записано и ничего не прочитано из
// прежних записей: 'unauthorized' — нет входа (requireAuth, server/middleware/auth.js);
// 'forbidden' — любой 403 обработчика (server/routes/rpc.js), у выплат это requireFin до
// поиска номера; 'license_expired' — заслон лицензии (requireLicense, server/license/license.js).
const BEFORE_WRITE = ['unauthorized', 'forbidden', 'license_expired'];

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
 *
 * SALARY_DISPENSE_V1 — тем же путём идёт «Выдать зарплату»: rpc — что звать
 * (payroll_payouts_create отвечает на dry_run так же, как fin_entry_create), label и
 * again — надпись кнопки до и после предупреждения, done(ответ) — текст сообщения об
 * успехе, blocked() — форма не готова: кнопка заперта и запроса нет. busy() — идёт
 * запрос (кнопку отпирает только он сам). onBusy(true/false) — запрос начался и
 * кончился: окно запирает свои поля, чтобы ушло ровно то, что на экране.
 *
 * Окно закрыли, пока шла проверка, — человек передумал: записи нет, сообщения нет.
 * Сама запись уже ушла — её сообщение и onSaved показываются и после закрытия.
 *
 * Ошибка записи без ответа сервера (нет error.code: связь оборвалась, ответ не
 * прочитан) — записалось ли, не известно: сообщение lostText (не «TypeError: Failed
 * to fetch») и onLost() — окно перечитывает то, что записано. Ответ сервера с кодом
 * (отказ, 500, «войдите») — его текст, как всегда.
 *
 * idempotent — с записью уходит номер запроса (request_id). Ответа не было — номер
 * держится за этими аргументами: повтор тех же — сразу запись с тем же номером, без
 * проверки (запись могла пройти, и проверка показала бы «минус» от неё же), и сервер
 * второй раз не запишет. Удача или ответ сервера — номер отпускается; другие
 * аргументы — новый номер. Кроме отказа до записи (BEFORE_WRITE: не вошёл, нет прав,
 * программа не активирована) на таком повторе: обработчик выплаты не работал, и
 * записалась ли та, без ответа, по-прежнему не известно — номер держится, следующий
 * повтор идёт с ним же.
 */
export function entrySaver({ build, warnEl, onSaved, rpc = 'fin_entry_create', label = 'Сохранить', again = 'Сохранить всё равно',
    done = () => tr('Операция сохранена'), blocked = () => false, onBusy = () => {}, idempotent = false, onLost = () => {},
    lostText = 'Связь прервалась. Проверьте «Операции»: операция могла записаться.' }) {
    let busy = false;
    let confirmed = null;   // тело запроса, которое человек уже подтвердил
    let sent = null;        // { key, id } — номер последней записи, на которую ответа не было
    const requestIdFor = (key) => {
        if (!sent || sent.key !== key) sent = { key, id: requestId() };
        return sent.id;
    };
    const btn = h('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'save' }, label);
    const setLabel = (t) => { clear(btn); btn.appendChild(document.createTextNode(tr(t))); };
    const reset = () => {
        if (confirmed === null) return;
        confirmed = null;
        clear(warnEl);
        setLabel(label);
    };
    btn.addEventListener('click', async () => {
        if (busy || blocked()) return;
        const args = build();
        if (!args) return;
        const key = JSON.stringify(args);
        busy = true; btn.disabled = true;
        try {
            onBusy(true);   // SALARY_DISPENSE_V1 — окно может запереть поля, пока идёт запрос
            const retry = idempotent && sent !== null && sent.key === key;   // те же, что ушли без ответа
            if (confirmed !== key && !retry) {
                const dry = await supabase.rpc(rpc, { ...args, dry_run: true });
                if (!btn.isConnected) return;   // окно закрыли, пока шла проверка: записи нет
                if (dry.error) { toast(errText(dry.error, 'Не сохранилось.'), 'fail'); return; }
                const warns = warningsOf(dry.data || {});
                if (warns.length) {
                    confirmed = key;
                    clear(warnEl);
                    warnEl.appendChild(h('div', { style: { color: RED, fontSize: '12.5px' }, 'data-warn': '1' },
                        ...warns.map((w) => h('div', null, w))));
                    setLabel(again);
                    return;
                }
            }
            const { data, error } = await supabase.rpc(rpc, idempotent ? { ...args, request_id: requestIdFor(key) } : args);
            if (error && !error.code) { toast(tr(lostText), 'fail'); onLost(); return; }
            // Сервер ответил: удача или отказ — номер своё отслужил. Кроме отказа до записи
            // (BEFORE_WRITE) на повторе той, что ушла без ответа: он не говорит, записалась ли та.
            if (!(retry && error && BEFORE_WRITE.includes(error.code))) sent = null;
            if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
            toast(done(data || {}), 'ok');
            onSaved(data || {});
        } finally {
            busy = false;
            onBusy(false);
            btn.disabled = blocked();
        }
    });
    return { btn, reset, busy: () => busy };
}

// SALARY_DISPENSE_V1 — номер запроса: [A-Za-z0-9_-], 8–100 знаков (payroll.js requestIdArg).
// randomUUID есть только в защищённом окне (https, localhost) — по адресу клиники в сети
// его может не быть; getRandomValues есть везде.
export function requestId() {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    if (c && typeof c.getRandomValues === 'function') {
        return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

/** Любая правка полей — fn (снять устаревшее предупреждение). */
export function onEdit(els, fn) {
    for (const el of els) { el.addEventListener('input', fn); el.addEventListener('change', fn); }
}

/**
 * Поле курса (§4: курс видно и можно поправить): курс выбранного дня, пока
 * человек поле не трогал. Вписанный руками курс смена даты не стирает.
 * onFill — курс дня вписан в поле (SALARY_DISPENSE_V1: окно выдачи пересчитывает суммы).
 * el.pending() — курс выбранного дня ещё не пришёл (и поле не вписано рукой): в поле —
 * курс прежнего дня, выдавать по нему рано.
 */
export function rateField(dayEl, onFill = () => {}) {
    const el = input({ type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-field': 'rate' });
    let touched = false;
    let waiting = null;   // день, чей курс спросили и ответа ещё нет
    el.addEventListener('input', () => { touched = true; });
    const refill = async () => {
        if (touched || !dayEl.value) return;
        const asked = dayEl.value;
        waiting = asked;
        const r = await dayRate(asked);
        if (waiting === asked) waiting = null;
        if (!touched && dayEl.value === asked) {
            el.value = r != null ? formatRate(r) : '';
            onFill();
        }
    };
    el.pending = () => !touched && waiting !== null;
    dayEl.addEventListener('change', refill);
    refill();
    return el;
}
