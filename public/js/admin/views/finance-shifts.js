// FIN_SHIFT_V1 — «Финансы → Сверка смен» (спека §5).
//
// Список смен рабочего дня от даты начала учёта: кассир, день, что ожидается
// (сумы, доллары, карта, эквайринг, перечисление), статус и кто сверил. Кнопка
// строки открывает окно сверки:
//   • открытая смена — «Закрыть и сверить»: закрыть и сверить одним шагом,
//     пересчёт идёт при кассире в конце его дня;
//   • ждущая сверки (закрыта в полночь или кнопкой) — «Сверить»; если кассир уже
//     принял наличные в новой смене, окно говорит это красным: деньги в том же
//     ящике, считать надо без них;
//   • сверенная — «Сверить заново»: вторая сверка исправляет первую.
// Старшая несверенная смена того же кассира сверяется первой (её деньги в том же
// ящике): кнопка новой смены заперта и говорит, какую сверить. Окно присылает
// ожидаемое, что показывало: пока оно было открыто, пришла оплата — сервер
// отвечает 409, и окно говорит открыть смену заново.
// В окне — ожидаемое, поля «посчитано» (сумы, доллары) и «подтверждено» (карта,
// эквайринг, перечисление — сразу с ожидаемым), «Оставить в кассе на размен» и
// примечание; разница видна сразу. Доллары сдаются все.
//
// Сервер проверяет всё сам (server/services/rpc/finance-shifts.js). Тот же
// порядок, что у fx-window.js: seq — опоздавший ответ не рисуется; busy —
// действие идёт, кнопка заперта.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { tr, serverText } from '../i18n.js';
import { formatRate, formatUsd } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы
import { NO_START } from './finance-shared.js?v=fin2';   // FIN_F3 — подсказка без даты начала, одна на «Финансы»

const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');
const RED = 'var(--crit-700, #b91c1c)';
const GREEN = 'var(--ok-700, #15803d)';
const GREY = 'var(--ink-400, #9aa3ab)';
const cell = { padding: '6px', borderBottom: '1px solid var(--ink-100)' };
const numCell = { ...cell, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
const head = { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' };

export const STATUS = { open: 'Открыта', pending: 'Ожидает сверки', confirmed: 'Сверена', empty: 'Пустая' };
const STATUS_COLOR = { open: 'var(--primary-700, #0f766e)', pending: 'var(--warn-700, #b45309)', confirmed: GREEN, empty: GREY };
const ACTION = { open: 'Закрыть и сверить', pending: 'Сверить', confirmed: 'Сверить заново' };

const uzs = (n) => { const v = Number(n) || 0; return (v < 0 ? '−' : '') + formatRate(Math.abs(v)); };
// EASYMED_REVIEW client-i18n-4 — serverText: отказ с номером смены или днём внутри тоже переводится.
const errText = (error, fallback) => (error && error.message ? serverText(error.message) : tr(fallback));
const failBox = (error, fallback) => h('div', { class: 'muted', 'data-error': '1' }, errText(error, fallback));
const blockedText = (n) => fmt('Сначала сверьте смену №{n} — её деньги в том же ящике.', { n });

/** Число из поля: '1 500 000', '1500,5', '-20 000' → число; пусто или не число → null. */
export function parseMoney(v, { usd = false, signed = false } = {}) {
    const s = String(v == null ? '' : v).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.').replace('−', '-');
    const re = usd ? /^\d+$/ : signed ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/;
    return re.test(s) ? Number(s) : null;
}

/** Список «Сверка смен» в контейнере. Промис — когда список нарисован. */
export function renderFinShifts(container) {
    const root = h('div', { class: 'fin-shifts' });
    container.appendChild(root);
    let seq = 0;
    const fromInp = h('input', { type: 'date' });
    const toInp = h('input', { type: 'date' });
    const listEl = h('div');
    root.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: '12px' } },
        field('С', fromInp), field('По', toInp),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => load() }, 'Показать')));
    root.appendChild(listEl);

    // FIN_F3 — до даты начала учёта fin_shifts_list отказывает (requireStart, 400 в консоли
    // браузера): сначала спросить дату (fin_settings_get) и без неё списка не звать, а написать
    // то, что написал бы сервер. «Показать» спрашивает снова — дату могли задать в другом окне.
    // Дата есть — больше не спрашивать: убрать её нельзя.
    let started = false;
    const load = async () => {
        const my = ++seq;
        if (!started) {
            const s = await supabase.rpc('fin_settings_get', {});
            if (my !== seq) return;
            if (s.error || !s.data) { clear(listEl); listEl.appendChild(failBox(s.error, 'Не удалось загрузить смены.')); return; }
            if (!s.data.start_day) { clear(listEl); listEl.appendChild(h('div', { class: 'muted', 'data-nostart': '1' }, NO_START)); return; }
            started = true;
        }
        const args = {};
        if (fromInp.value) args.from = fromInp.value;
        if (toInp.value) args.to = toInp.value;
        const { data, error } = await supabase.rpc('fin_shifts_list', args);
        if (my !== seq) return;   // пока шёл ответ, начали другую загрузку — рисует она
        clear(listEl);
        if (error || !data) { listEl.appendChild(failBox(error, 'Не удалось загрузить смены.')); return; }
        fromInp.min = data.start_day;
        toInp.min = data.start_day;
        if (!fromInp.value && data.from) fromInp.value = data.from;   // период по умолчанию — от сервера
        paintList(data);
    };

    const paintList = (data) => {
        const s = data.summary || {};
        listEl.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } },
            fmt('Смены с даты начала учёта ({d}).', { d: ru(data.start_day) }) + ' ' +
            fmt('Открыто: {open} · ждут сверки: {pending} · сверено: {confirmed} · пустых: {empty}', {
                open: s.open || 0, pending: s.pending || 0, confirmed: s.confirmed || 0, empty: s.empty || 0 })));
        if (!data.shifts.length) {
            listEl.appendChild(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center' } }, 'Смен за период нет.'));
            return;
        }
        const cols = ['Дата', 'Кассир', 'Ожидается, сум', 'Ожидается, $', 'Карта', 'Эквайринг', 'Перечисление', 'Разница', 'Статус', 'Сверил', ''];
        listEl.appendChild(h('div', { style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...cols.map((c) => h('th', { style: head }, c)))),
            h('tbody', null, ...data.shifts.map((r) => {
                const done = r.status === 'confirmed' || r.status === 'empty';
                const diff = done ? [r.over_short ? uzs(r.over_short) : '0', r.over_short_usd ? formatUsd(r.over_short_usd) : null]
                    .filter(Boolean).join(' · ') : '';
                const act = ACTION[r.status];
                return h('tr', { 'data-shift': String(r.id), 'data-status': r.status },
                    h('td', { style: cell }, ru(r.day)),
                    h('td', { style: cell }, r.cashier_name || '—'),
                    h('td', { style: numCell }, uzs(r.expected.uzs)),
                    h('td', { style: numCell }, formatUsd(r.expected.usd)),
                    h('td', { style: numCell }, uzs(r.expected.card)),
                    h('td', { style: numCell }, uzs(r.expected.acquiring)),
                    h('td', { style: numCell }, uzs(r.expected.transfer)),
                    h('td', { style: { ...numCell, color: done && (r.over_short || r.over_short_usd) ? RED : GREY } }, diff),
                    h('td', { style: { ...cell, color: STATUS_COLOR[r.status], fontWeight: '700' } }, STATUS[r.status] || r.status),
                    h('td', { style: cell }, r.reconciled_by_name || ''),
                    h('td', { style: { ...cell, textAlign: 'right' } }, !act ? null
                        : r.blocked_by
                            ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: true, 'data-act': 'blocked',
                                title: blockedText(r.blocked_by) }, fmt('Сначала смена №{n}', { n: r.blocked_by }))
                            : h('button', { class: r.status === 'confirmed' ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm', type: 'button',
                                'data-act': r.status, onclick: () => openShiftReconcile(r.id, load) }, act)));
            })))));
    };

    return load();
}

/** Окно сверки одной смены. onDone — после удачной сверки (перерисовать список). */
export async function openShiftReconcile(shiftId, onDone) {
    const overlay = h('div', { class: 'modal', 'data-recon': String(shiftId) });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body', style: { maxHeight: '75vh', overflowY: 'auto' } });
    const foot = h('footer', { class: 'modal-foot' });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '640px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Check', { size: 16 }), ' ', fmt('Сверка смены №{n}', { n: shiftId })),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        body, foot));
    document.body.appendChild(overlay);

    const { data, error } = await supabase.rpc('fin_shift_get', { shift_id: shiftId });
    if (error || !data) {
        body.appendChild(failBox(error, 'Не удалось загрузить смену.'));
        foot.appendChild(h('span', { class: 'grow' }));
        foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'));
        return overlay;
    }
    paintReconcile(body, foot, data, { close, onDone });
    return overlay;
}

function paintReconcile(body, foot, data, { close, onDone }) {
    const s = data.shift;
    const e = data.expected;
    const done = s.status === 'confirmed';
    body.appendChild(h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
        h('strong', null, s.cashier_name || '—'), ' · ' + ru(s.day) + ' · ',
        h('span', { style: { color: STATUS_COLOR[s.status], fontWeight: '700' } }, STATUS[s.status] || s.status),
        done && s.reconciled_by_name ? ' · ' + fmt('сверил {name}', { name: s.reconciled_by_name }) : null));

    // Наличные новой смены лежат в том же ящике: считать надо без них.
    if (data.newer_cash) {
        const parts = [];
        if (data.newer_cash.uzs) parts.push(fmt('{n} сум наличными', { n: uzs(data.newer_cash.uzs) }));
        if (data.newer_cash.usd) parts.push(formatUsd(data.newer_cash.usd));
        body.appendChild(h('div', { 'data-newer': '1', style: { color: RED, fontWeight: '700', fontSize: '13px', padding: '8px 10px',
            border: '1px solid #f3cfcf', background: '#fdeeee', borderRadius: '8px', marginBottom: '10px' } },
            fmt('В новой смене уже принято наличными: {n} — посчитайте кассу без этих денег', { n: parts.join(' + ') })));
    }

    const inp = (value, attrs = {}) => h('input', { type: 'text', inputmode: 'decimal', value: value == null ? '' : String(value),
        style: { width: '140px', textAlign: 'right' }, ...attrs });
    const keep = (v, fallback) => (done && v != null ? v : fallback);
    const lines = [
        { key: 'counted_uzs', label: 'Наличные, сум', exp: e.uzs, usd: false, signed: false, el: inp(keep(s.counted_uzs, '')) },
        { key: 'counted_usd', label: 'Доллары, $', exp: e.usd, usd: true, signed: false, el: inp(keep(s.counted_usd, e.usd ? '' : '0'), { inputmode: 'numeric' }) },
        { key: 'card', label: 'Карта', exp: e.card, usd: false, signed: true, el: inp(keep(s.card, e.card)) },
        { key: 'acquiring', label: 'Эквайринг', exp: e.acquiring, usd: false, signed: true, el: inp(keep(s.acquiring, e.acquiring)) },
        { key: 'transfer', label: 'Перечисление', exp: e.transfer, usd: false, signed: true, el: inp(keep(s.transfer, e.transfer)) },
    ];
    const show = (l, v) => (l.usd ? formatUsd(v) : uzs(v));
    for (const l of lines) {
        l.diffEl = h('td', { style: numCell, 'data-diff': l.key });
        l.paint = () => {
            const v = parseMoney(l.el.value, l);
            clear(l.diffEl);
            if (v == null) { l.diffEl.appendChild(document.createTextNode('—')); l.diffEl.style.color = GREY; return; }
            const d = Math.round((v - l.exp) * 100) / 100;
            l.diffEl.appendChild(document.createTextNode(d > 0 ? '+' + show(l, d) : show(l, d)));
            l.diffEl.style.color = d > 0 ? GREEN : d < 0 ? RED : GREY;
        };
        l.el.addEventListener('input', l.paint);
        l.paint();
    }
    body.appendChild(h('table', { style: { width: '100%', fontSize: '13px', borderCollapse: 'collapse' } },
        h('thead', null, h('tr', null, ...['', 'Ожидается', 'Посчитано / подтверждено', 'Разница'].map((c, i) =>
            h('th', { style: i ? { ...head, textAlign: 'right' } : head }, c)))),
        h('tbody', null, ...lines.map((l) => h('tr', { 'data-line': l.key },
            h('td', { style: cell }, l.label),
            h('td', { style: numCell }, show(l, l.exp)),
            h('td', { style: { ...cell, textAlign: 'right' } }, l.el),
            l.diffEl)))));
    body.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', margin: '6px 0 12px' } },
        fmt('Старт смены: {n} сум', { n: uzs(e.opening_float) }) + ' · ' + tr('Доллары сдаются все — в кассе их не оставляют.')));

    if (data.movements && data.movements.length) {
        body.appendChild(h('div', { style: { fontWeight: '700', fontSize: '12.5px', margin: '4px 0' } }, 'Движения кассы'));
        body.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse', marginBottom: '12px' } },
            h('tbody', null, ...data.movements.map((m) => h('tr', { 'data-move': String(m.id) },
                h('td', { style: cell }, m.kind === 'in' ? 'Внесено' : 'Изъято'),
                h('td', { style: cell }, m.category_name || m.article || '—'),
                h('td', { style: { ...cell, color: GREY } }, m.note || ''),
                h('td', { style: numCell }, (m.kind === 'in' ? '+' : '−') + (m.currency === 'USD' ? formatUsd(m.amount) : uzs(m.amount))))))));
    }

    const carryEl = inp(keep(s.carry_uzs, '0'));
    if (data.carry_locked) carryEl.setAttribute('disabled', '');
    body.appendChild(field('Оставить в кассе на размен, сум', carryEl));
    if (data.carry_locked) {
        body.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '-4px', marginBottom: '8px' } },
            'Следующая смена уже сверена: остаток менять нельзя.'));
    }
    const noteEl = h('input', { type: 'text', maxlength: '500', value: done ? s.recon_note || '' : '' });
    body.appendChild(field('Примечание', noteEl));
    const errEl = h('div', { 'data-error': '1', style: { color: RED, fontSize: '13px', fontWeight: '700', minHeight: '18px', marginTop: '6px' } });
    body.appendChild(errEl);
    const fail = (msg) => { errEl.textContent = msg; };

    let busy = false;
    const action = ACTION[s.status] || 'Сверить';
    const go = h('button', { class: 'btn btn-primary', type: 'button', 'data-go': '1', onclick: async () => {
        if (busy || s.blocked_by) return;
        const v = Object.fromEntries(lines.map((l) => [l.key, parseMoney(l.el.value, l)]));
        if (v.counted_uzs == null || v.counted_usd == null) { fail(tr('Впишите, сколько посчитано: сумы и доллары (0, если нет).')); return; }
        if (v.card == null || v.acquiring == null || v.transfer == null) { fail(tr('Проверьте суммы: только цифры.')); return; }
        const carry = parseMoney(carryEl.value || '0');
        if (carry == null) { fail(tr('Проверьте суммы: только цифры.')); return; }
        fail('');
        busy = true;
        go.disabled = true;
        const { error } = await supabase.rpc('fin_shift_reconcile', {
            shift_id: s.id, ...v, carry_uzs: carry, note: noteEl.value || '', close: s.status === 'open',
            expected: { uzs: e.uzs, usd: e.usd, card: e.card, acquiring: e.acquiring, transfer: e.transfer },
        });
        busy = false;
        go.disabled = false;
        if (error) { fail(errText(error, 'Не получилось.')); return; }
        toast(tr('Смена сверена'), 'ok');
        close();
        if (onDone) await onDone();
    } }, action);
    // Старшая смена кассира ещё не сверена: сказать сразу, а не после пересчёта.
    if (s.blocked_by) {
        fail(blockedText(s.blocked_by));
        go.disabled = true;
        go.setAttribute('disabled', '');
    }
    foot.appendChild(h('span', { class: 'grow' }));
    foot.appendChild(h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'));
    foot.appendChild(go);
}
