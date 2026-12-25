// SALES_KPI_V1 — «Отчёты → KPI менеджеров по продажам».
//
// Единственная страница поверх RPC sales_kpi_report({from,to})
// (server/services/rpc/sales-kpi.js — читайте заголовок того файла для
// точного правила «чьи это деньги»). Страница только читает: доступ решает
// тот же ключ, что у «Отчётов» ('reports-hub' в permissions.js), поэтому
// у неё нет своего пункта в грантуемом списке — так же, как у
// website-report.js (тот делит ключ 'website' с соседними экранами).
//
// Внешний вид — по образцу views/website-report.js (period-card/kpi-tile/
// презентация), но САМОДОСТАТОЧНО: тот файл держит другую задачу и его
// нельзя импортировать (комментарий в его же шапке это явно запрещает).
// website-report.js не экспортирует ни одного помощника, так что делиться
// здесь нечему — kpiTile ниже это небольшая локальная копия того же приёма
// (рамка-карточка + крупная цифра tabular-nums), не более того.
//
// Таблица рендерится ПОЛНОСТЬЮ ОБЩО: заголовки — это data.columns как есть,
// ячейки — data.rows[i][j] как есть (число → toLocaleString('ru-RU', даёт
// разделитель разрядов пробелом), иначе строка). Если сервер завтра добавит
///переставит колонку, экран не потребует правки — ровно то же решение, что
// уже принято в reports-hub.js для отчёта-конструктора.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, field, toast } from '../ui.js';
import { tr } from '../i18n.js';

const PRESETS = [
    ['today', 'Сегодня'],
    ['7', '7 дней'],
    ['month', 'Этот месяц'],
    ['prev-month', 'Прошлый месяц'],
];

// sales_kpi_report читает диапазон МЕСТНЫМ временем (date(...,'localtime') —
// см. заголовок server/services/rpc/sales-kpi.js), в отличие от
// website_report, который читает UTC как есть. Пресеты периода здесь поэтому
// считают локальной датой браузера, а не UTC-сдвигом, который использует
// website-report.js — копировать его presetRange() сюда было бы неверно.
function pad2(n) { return String(n).padStart(2, '0'); }
function toYmd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function localToday() { return toYmd(new Date()); }
function addLocalDays(ymd, delta) {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return toYmd(dt);
}
function monthRange(ymd, monthsAgo) {
    const [y, m] = ymd.split('-').map(Number);
    const first = new Date(y, m - 1 - monthsAgo, 1);
    const last = new Date(y, m - monthsAgo, 0);   // day 0 of next month = last day of this one
    return { from: toYmd(first), to: toYmd(last) };
}
function presetRange(preset) {
    const today = localToday();
    if (preset === 'today') return { from: today, to: today };
    if (preset === '7') return { from: addLocalDays(today, -6), to: today };
    if (preset === 'prev-month') return monthRange(today, 1);
    // 'month' и значение по умолчанию — с 1 числа текущего месяца по сегодня,
    // как на сервере (rangeOf в sales-kpi.js).
    return { from: today.slice(0, 8) + '01', to: today };
}

// Строка «(без автора)» — деньги/заявки без указанного менеджера (см.
// заголовок sales-kpi.js). Сервер всегда кладёт её ПОСЛЕДНЕЙ и с этим именем
// ровно — сверка по тексту, а не по индексу строки.
const NO_AUTHOR_NAME = '(без автора)';

// Подписи трёх колонок итогов (totals: {money, money_new, kpi_amount}) — те же
// строки, что сервер использует в columns[], так что totals-строка выгрузки
// встаёт под ПРАВИЛЬНОЙ колонкой, даже если сервер когда-нибудь переставит их
// местами (индекс не хардкодится).
const TOTALS_BY_LABEL = {
    'Получено денег (их пациенты)': 'money',
    'в т.ч. новые пациенты периода': 'money_new',
    'KPI к выплате': 'kpi_amount',
};

// data.columns + data.rows + data.totals -> aoa-строка итогов для выгрузки
// (первая ячейка — «Итого», остальные — по TOTALS_BY_LABEL, иначе пусто).
// Чистая функция — не трогает DOM, поэтому её удобно закрепить тестом.
export function buildTotalsAoaRow(data) {
    const cols = (data && data.columns) || [];
    const totals = (data && data.totals) || {};
    return cols.map((label, i) => {
        if (i === 0) return 'Итого';
        const key = TOTALS_BY_LABEL[label];
        return key ? (totals[key] || 0) : '';
    });
}

// SALES_KPI_I18N_V1 — таблица для Excel на языке экрана: подписи колонок, «(без автора)» и
// «Итого» идут через tr(). Итоги встают под колонку по РУССКОЙ подписи (TOTALS_BY_LABEL),
// поэтому сначала buildTotalsAoaRow, потом перевод. ФИО менеджеров и цифры — как есть.
function exportAoa(d) {
    const totals = buildTotalsAoaRow(d);
    return [
        d.columns.map((c) => tr(c)),
        ...d.rows.map((r) => (r[0] === NO_AUTHOR_NAME ? [tr(NO_AUTHOR_NAME), ...r.slice(1)] : r)),
        totals.map((v, i) => (i === 0 ? tr(v) : v)),
    ];
}

const state = {
    preset: 'month',
    from: '',
    to: '',
    loading: false,
    error: null,
    data: null,
};

const refs = { root: null };

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || tr('Не удалось выполнить запрос.'));
    return data;
}

export async function renderSalesKpiReport(container, ctx = {}) {
    clear(container);
    const range = presetRange('month');
    state.preset = 'month';
    state.from = range.from;
    state.to = range.to;
    state.loading = false;
    state.error = null;
    state.data = null;

    refs.root = h('div', { class: 'fade-in' });
    container.appendChild(refs.root);

    await load();
}

function paint() {
    clear(refs.root);
    refs.root.appendChild(PageHead({
        title: 'KPI менеджеров по продажам',
        subtitle: 'Деньги, полученные кассой за период, по пациентам, которых добавил менеджер; депозиты не задваиваются, возвраты минусуются.',
    }));
    refs.root.appendChild(periodCard());
    const body = h('div');
    refs.root.appendChild(body);
    paintBody(body);
}

function applyPreset(key) {
    state.preset = key;
    const r = presetRange(key);
    state.from = r.from;
    state.to = r.to;
    load();
}

function periodCard() {
    const pills = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
        ...PRESETS.map(([key, label]) => h('button', {
            class: 'btn btn-sm ' + (state.preset === key ? 'btn-primary' : 'btn-outline'),
            type: 'button',
            onclick: () => applyPreset(key),
        }, label)));

    const fromInp = h('input', {
        type: 'date', value: state.from,
        onchange: (e) => { state.from = e.target.value; state.preset = ''; },
    });
    const toInp = h('input', {
        type: 'date', value: state.to,
        onchange: (e) => { state.to = e.target.value; state.preset = ''; },
    });
    const goBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => load() },
        Icon('Chart', { size: 14 }), ' ', 'Сформировать');

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'row', style: { gap: '14px', flexWrap: 'wrap', alignItems: 'flex-end', padding: '14px 16px' } },
            pills,
            field('С', fromInp),
            field('По', toInp),
            goBtn,
            downloadBtn(),
        ));
}

function downloadBtn() {
    return h('button', {
        class: 'btn', disabled: !state.data || !state.data.rows.length,
        type: 'button',
        onclick: async (ev) => {
            const d = state.data;
            if (!d || !d.rows.length) return;
            ev.currentTarget.disabled = true;
            try {
                const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
                const aoa = exportAoa(d);
                const ws = XLSX.utils.aoa_to_sheet(aoa);
                ws['!cols'] = d.columns.map((c) => ({ wch: c.length > 10 ? 22 : 13 }));
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'KPI');
                XLSX.writeFile(wb, `KPI менеджеров ${d.from}—${d.to}.xlsx`);
                toast(tr('Файл скачан'), 'ok');
            } catch (e) {
                console.error('[sales-kpi-report] download:', e);
                toast(tr('Не удалось скачать: {e}').replace('{e}', () => String(e.message || e)), 'fail');
            } finally { ev.currentTarget.disabled = false; }
        },
    }, Icon('Download', { size: 14 }), ' Скачать Excel');
}

async function load() {
    state.loading = true;
    state.error = null;
    paint();   // отрисовать активный пресет/даты и «Загрузка…» сразу

    let out;
    try {
        out = await rpc('sales_kpi_report', { from: state.from || undefined, to: state.to || undefined });
    } catch (e) {
        state.loading = false;
        state.data = null;
        state.error = e.message || String(e);
        toast(tr(state.error), 'fail');
        paint();
        return;
    }
    state.loading = false;
    state.data = out;
    paint();
}

function paintBody(bodyEl) {
    clear(bodyEl);
    if (state.loading) {
        bodyEl.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));
        return;
    }
    if (state.error) {
        bodyEl.appendChild(h('div', { class: 'error-state', style: { padding: '30px' } },
            h('div', null, 'Не удалось загрузить данные.'),
            h('div', { class: 'muted' }, state.error)));
        return;
    }
    if (!state.data) return;
    renderReport(bodyEl, state.data);
}

function renderReport(el, d) {
    const allZero = !d.rows.length || (d.totals.money === 0 && d.totals.money_new === 0 && d.totals.kpi_amount === 0
        && d.rows.every((r) => r.slice(1).every((v) => !v)));
    if (allZero) {
        el.appendChild(h('div', { class: 'empty', style: { padding: '56px 24px', textAlign: 'center' } },
            h('div', { style: { fontWeight: '600', color: 'var(--ink-900)', marginBottom: '4px' } }, 'Пока нет данных'),
            h('div', { class: 'muted' }, 'За выбранный период нет ни заявок, ни оплат, приписанных менеджерам.')));
        return;
    }

    const num = (n) => Number(n || 0).toLocaleString('ru-RU');
    el.appendChild(h('div', {
        style: { display: 'grid', gap: '14px', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', marginBottom: '16px' },
    },
        kpiTile('Получено денег', num(d.totals.money)),
        kpiTile('в т.ч. новые пациенты', num(d.totals.money_new)),
        kpiTile('KPI к выплате', num(d.totals.kpi_amount))));

    el.appendChild(h('div', { class: 'card' },
        h('div', { style: { overflowX: 'auto' } },
            h('table', { class: 'tbl' },
                h('thead', null, h('tr', null,
                    ...d.columns.map((c, i) => h('th', { class: i === 0 ? '' : 'num' }, c)))),
                h('tbody', null,
                    ...d.rows.map((r) => {
                        const muted = r[0] === NO_AUTHOR_NAME;
                        const cells = r.map((v, i) => {
                            const isNum = typeof v === 'number';
                            const text = (v == null || v === '') ? '—' : (isNum ? v.toLocaleString('ru-RU') : String(v));
                            return h('td', {
                                style: {
                                    textAlign: i === 0 ? 'left' : 'right',
                                    fontVariantNumeric: isNum ? 'tabular-nums' : 'normal',
                                },
                            }, text);
                        });
                        return h('tr', { style: muted ? { opacity: '0.6', fontStyle: 'italic' } : null }, ...cells);
                    })),
                h('tfoot', null, h('tr', null,
                    h('td', { colSpan: String(d.columns.length), class: 'muted', style: { padding: '10px', fontSize: '11.5px' } },
                        'Процент KPI задаётся в карточке сотрудника (Настройки → Сотрудники): тип зарплаты «Процент от выручки» или «Оклад + KPI» + поле «Процент».'))))),
    ));
}

// Однострочная KPI-плитка — рамка-карточка + крупная цифра, приём взят у
// website-report.js::kpiTile (тот файл не экспортирует её, поэтому копия).
function kpiTile(label, value) {
    return h('div', {
        style: {
            border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '14px 18px',
            background: 'var(--white, #fff)', minWidth: 0,
        },
    },
        h('div', { class: 'muted', style: { fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.04em' } }, label),
        h('div', {
            class: 'num',
            style: { fontSize: '24px', fontWeight: '800', color: 'var(--ink-900)', marginTop: '4px', fontVariantNumeric: 'tabular-nums' },
        }, value));
}
