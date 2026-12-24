// FIN_REPORTS_V1 — «Финансы → Отчёты» (spec §8): вид отчёта, период (у «Зарплаты» —
// месяц), сум | $, таблица, заметки и выгрузка в Excel. Считает всё сервер:
// fin_report({kind, from, to, unit} | {kind, month, unit}) → {columns, rows, total,
// notes, row_kinds}; подписи приходят по-русски, h() переводит их tr().
//
// Excel — тот же путь, что у «Отчётов» (reports-hub.js): SheetJS из vendor/ по
// требованию, aoa_to_sheet. В файл идут ровно колонки и строки таблицы на экране,
// строка итога, затем пустая строка и заметки (sheetRows).
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { tr } from '../i18n.js';

// строки с числами — ключ с {n}, как у fx-window.js
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars && vars[k] != null ? vars[k] : ''));

export const KINDS = [
    { id: 'cashflow', label: 'Движение денег' },
    { id: 'balances', label: 'Остатки денег' },
    { id: 'expenses', label: 'Затраты' },
    { id: 'pnl', label: 'Финансовый результат' },
    { id: 'payroll', label: 'Зарплата', month: true },
    { id: 'shifts', label: 'Сверка смен' },
];
const UNITS = [{ id: 'UZS', label: 'сум' }, { id: 'USD', label: '$' }];
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const monthLabel = (ym) => tr(MONTHS[Number(ym.slice(5, 7)) - 1]) + ' ' + ym.slice(0, 4);
function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const i = y * 12 + (m - 1) + delta;
    return Math.floor(i / 12) + '-' + pad2((i % 12) + 1);
}

/**
 * Строки листа Excel: заголовки, строки и итог — как в таблице на экране (подписи
 * переведены); есть заметки — пустая строка и по строке на заметку, тем же
 * текстом, что над таблицей: без них цифры файла читаются не так.
 */
export function sheetRows(res) {
    const cell = (v) => (typeof v === 'string' ? tr(v) : v);
    const notes = res.notes || [];
    return [
        (res.columns || []).map((c) => tr(c)),
        ...(res.rows || []).map((r) => r.map(cell)),
        ...(res.total ? [res.total.map(cell)] : []),
        ...(notes.length ? [[], ...notes.map((n) => [fmt(n.key, n.vars)])] : []),
    ];
}

const loadXlsx = () => import('../../vendor/xlsx-0.20.3.mjs');

const ROW_STYLE = {
    group: { fontWeight: '700', background: 'var(--ink-25, #f6f8f9)' },
    result: { fontWeight: '700', borderTop: '2px solid var(--ink-200, #d5dbe0)' },
    transfer: { color: 'var(--ink-600, #56636d)' },
    item: {},
    shift: {},   // смена: её ноль — «0» (сверено, расхождения нет), «—» — только пустая ячейка
};

/**
 * Вкладка «Отчёты» в контейнере. Промис — когда первый отчёт нарисован.
 * deps.loadXlsx — загрузчик SheetJS (для тестов); по умолчанию vendor/.
 */
export function renderFinanceReports(container, deps = {}) {
    const now = new Date();
    const curMonth = ymd(now).slice(0, 7);
    const st = { kind: 'cashflow', unit: 'UZS', from: curMonth + '-01', to: ymd(now), month: curMonth, result: null };
    // Ответы приходят не по порядку: человек переключает вид быстрее, чем сервер
    // считает. seq — номер последней загрузки; опоздавший ответ не рисуется.
    // busy — идёт выгрузка в Excel: кнопка заперта, второе нажатие ничего не начинает.
    let seq = 0;
    let busy = false;

    const root = h('div', { class: 'fin-reports' });
    const controls = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px 16px', alignItems: 'center', marginBottom: '12px' } });
    const notesEl = h('div', { 'data-notes': '1' });
    const tableEl = h('div');
    root.appendChild(controls);
    root.appendChild(notesEl);
    root.appendChild(tableEl);
    container.appendChild(root);

    const excelBtn = h('button', { class: 'btn btn-sm', type: 'button', 'data-excel': '1', disabled: true, onclick: () => download() },
        Icon('Download', { size: 14 }), ' Скачать Excel');
    const setDisabled = (el, v) => { if (v) el.setAttribute('disabled', ''); else el.removeAttribute('disabled'); };
    const syncExcel = () => {
        const r = st.result;
        setDisabled(excelBtn, busy || !r || !Array.isArray(r.rows) || r.rows.length === 0);
    };

    const chip = (attr, id, label, active, onclick) => h('button', {
        type: 'button', [attr]: id, 'aria-pressed': active ? 'true' : 'false', onclick,
        style: {
            height: '30px', padding: '0 12px', borderRadius: '999px', cursor: 'pointer', fontFamily: 'inherit',
            fontSize: '12.5px', fontWeight: 600,
            border: '1px solid ' + (active ? 'var(--primary-600)' : 'var(--ink-200)'),
            background: active ? 'var(--primary-600)' : 'var(--white, #fff)',
            color: active ? '#fff' : 'var(--ink-700)',
        },
    }, label);

    const paintControls = () => {
        clear(controls);
        controls.appendChild(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
            ...KINDS.map((k) => chip('data-kind', k.id, k.label, k.id === st.kind, () => {
                if (st.kind === k.id) return;
                st.kind = k.id; paintControls(); load();
            }))));
        const kind = KINDS.find((k) => k.id === st.kind);
        if (kind.month) {
            const nav = (dir, target, label, title) => h('button', {
                class: 'btn btn-ghost btn-sm', type: 'button', 'data-nav': dir, title, disabled: !target,
                onclick: () => { if (!target) return; st.month = target; paintControls(); load(); },
            }, label);
            controls.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                nav('prev', shiftMonth(st.month, -1), '‹', 'Предыдущий месяц'),
                h('strong', { 'data-month': st.month }, monthLabel(st.month)),
                nav('next', st.month < curMonth ? shiftMonth(st.month, 1) : null, '›', 'Следующий месяц')));
        } else {
            const date = (which) => {
                const inp = h('input', { type: 'date', value: st[which], max: ymd(now), 'data-period': which,
                    style: { height: '30px', padding: '0 8px', border: '1px solid var(--ink-200)', borderRadius: '8px', fontFamily: 'inherit' } });
                inp.addEventListener('change', () => { if (!inp.value) return; st[which] = inp.value; load(); });
                return inp;
            };
            controls.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px' } },
                h('span', { class: 'muted' }, 'С'), date('from'), h('span', { class: 'muted' }, 'По'), date('to')));
        }
        controls.appendChild(h('div', { style: { display: 'flex', gap: '4px' } },
            ...UNITS.map((u) => chip('data-unit', u.id, u.label, u.id === st.unit, () => {
                if (st.unit === u.id) return;
                st.unit = u.id; paintControls(); load();
            }))));
        controls.appendChild(h('span', { style: { flex: '1 1 auto' } }));
        controls.appendChild(excelBtn);
        syncExcel();
    };

    const load = async () => {
        const my = ++seq;
        const args = st.kind === 'payroll'
            ? { kind: st.kind, unit: st.unit, month: st.month }
            : { kind: st.kind, unit: st.unit, from: st.from, to: st.to };
        st.result = null;
        syncExcel();
        clear(notesEl);
        clear(tableEl);
        tableEl.appendChild(h('div', { class: 'muted', style: { padding: '20px 0' } }, 'Загрузка…'));
        const { data, error } = await supabase.rpc('fin_report', args);
        if (my !== seq) return;   // пока шёл ответ, попросили другой отчёт — рисует та загрузка
        clear(tableEl);
        if (error || !data) {
            tableEl.appendChild(h('div', { class: 'muted', 'data-error': '1', style: { padding: '20px 0', color: 'var(--crit-700, #b91c1c)' } },
                (error && error.message) || tr('Не удалось загрузить отчёт.')));
            return;
        }
        st.result = data;
        syncExcel();
        paintNotes(data.notes || []);
        paintTable(data);
    };

    const paintNotes = (notes) => {
        for (const n of notes) {
            notesEl.appendChild(h('div', { style: { margin: '0 0 8px', padding: '8px 12px', borderRadius: '10px',
                background: 'var(--warn-50, #fffbeb)', border: '1px solid var(--warn-200, #f2d9a6)',
                color: 'var(--warn-800, #8a6116)', fontSize: '12.5px', fontWeight: 600 } }, fmt(n.key, n.vars)));
        }
    };

    const show = (v, kind) => {
        if (typeof v === 'number') return v === 0 && (kind === 'item' || kind === 'transfer') ? '—' : v.toLocaleString('ru-RU');
        return v == null || v === '' ? '—' : String(v);
    };
    const cellStyle = (v, i, kind) => ({
        padding: '6px 10px', whiteSpace: 'nowrap', borderBottom: '1px solid var(--ink-50, #eef1f3)',
        textAlign: typeof v === 'number' ? 'right' : 'left',
        fontVariantNumeric: typeof v === 'number' ? 'tabular-nums' : 'normal',
        paddingLeft: i === 0 && kind === 'item' ? '26px' : '10px',
    });

    const paintTable = (res) => {
        const columns = res.columns || [];
        const rows = res.rows || [];
        const kinds = res.row_kinds || [];
        if (!rows.length) {
            tableEl.appendChild(h('div', { class: 'muted', style: { padding: '20px 0' } }, 'Нет данных за выбранный период.'));
            return;
        }
        const numCol = columns.map((_, ci) => {
            const probe = [...rows, res.total || []].find((r) => typeof r[ci] === 'number');
            return !!probe;
        });
        const th = (c, ci) => h('th', { style: {
            position: 'sticky', top: 0, background: 'var(--ink-50, #f1f4f5)', padding: '8px 10px', fontSize: '11px',
            fontWeight: 700, color: 'var(--ink-600)', whiteSpace: 'nowrap', textAlign: numCol[ci] ? 'right' : 'left',
            borderBottom: '1px solid var(--ink-200)',
        } }, c);
        const tfoot = res.total ? h('tfoot', null, h('tr', null, ...res.total.map((v, ci) => h('td', { style: {
            ...cellStyle(v, ci, 'total'), fontWeight: 800, background: 'var(--ink-50, #f1f4f5)', borderTop: '2px solid var(--ink-200)',
        } }, show(v, 'total'))))) : null;
        tableEl.appendChild(h('div', { style: { overflow: 'auto', maxHeight: 'calc(100vh - 300px)', background: 'var(--white, #fff)',
            border: '1px solid var(--ink-100)', borderRadius: '12px' } },
            h('table', { style: { borderCollapse: 'collapse', fontSize: '12.5px', minWidth: '100%' } },
                h('thead', null, h('tr', null, ...columns.map(th))),
                h('tbody', null, ...rows.map((r, i) => {
                    const kind = kinds[i] || 'item';
                    return h('tr', { 'data-row-kind': kind, style: ROW_STYLE[kind] || {} },
                        ...columns.map((_, ci) => h('td', { style: cellStyle(r[ci], ci, kind) }, show(r[ci], kind))));
                })),
                tfoot)));
    };

    const download = async () => {
        const r = st.result;
        if (busy || !r || !Array.isArray(r.rows) || !r.rows.length) return;
        busy = true;
        syncExcel();
        try {
            const XLSX = await (deps.loadXlsx || loadXlsx)();
            const aoa = sheetRows(r);
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws['!cols'] = aoa[0].map((_, i) => ({ wch: i === 0 ? 34 : 16 }));
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Report');
            XLSX.writeFile(wb, `fin_${r.kind}_${r.kind === 'payroll' ? r.month : r.from + '_' + r.to}.xlsx`);
            toast(tr('Файл скачан'), 'ok');
        } catch (e) {
            console.error('[finance-reports] excel:', e);
            toast(fmt('Не удалось скачать: {e}', { e: (e && e.message) || e }), 'fail');
        } finally {
            busy = false;
            syncExcel();
        }
    };

    paintControls();
    return load();
}
