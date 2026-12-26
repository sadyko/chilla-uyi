// PAYROLL_V1 — «Финансы → Зарплата»: ведомость месяца, «Условия» и «История».
//
// Месяц за месяцем (‹ ›): «Заполнить» собирает строки (оклад, гонорар за услуги,
// KPI продаж — сервер считает сам, payroll.js), финансист вписывает премию,
// удержание и примечание, «Подтвердить месяц» записывает суммы и курс, «Открыть
// снова» возвращает черновик. «+ Выплата» — аванс, зарплата или поощрение из
// Кассы, с Карты или из Банка: операция в «Финансах»; «Отменить» у выплаты —
// отмена этой операции с причиной (fin_entry_void). «Условия» — пять полей оплаты сотрудника
// (тип, оклад, валюта оклада, процент, KPI), остальное карточки правит
// администратор в «Сотрудниках». «История» — журнал зарплаты (PAYROLL_LOG_V1):
// кто, когда и что поменял; правка своей зарплаты помечена «свою».
//
// Как в fx-window.js: seq — опоздавший ответ не рисуется; busy — пока идёт
// действие, кнопки действий заперты; ошибки сервера показываются его текстом.
// Все записи идут одной очередью: правка премии, сделанная, пока идёт
// «Заполнить», не теряется — она уходит следом. Ответ правки строки перерисовывает
// только суммы этой строки и итоги: поле, в котором человек пишет, не трогается.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { tr, serverText } from '../i18n.js';
import { formatRate, formatUsd } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы
// SALARY_DISPENSE_V1 — правило курса и валюта оклада — общие с окном «Выдать зарплату».
import { SALARY_TYPES, salaryCurOf, rateMatters } from './payroll-shared.js?v=fin2';

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const STATUS = { draft: 'Черновик', confirmed: 'Подтверждён' };
const PAYOUT_TYPES = [['advance', 'Аванс'], ['salary', 'Заработная плата'], ['bonus', 'Поощрение']];
// SALARY_DISPENSE_V1 — и из Банка (решение владельца 2026-12-24). Доллары — только в Кассе.
const ACCOUNTS = [['cash', 'Касса'], ['card', 'Карта'], ['bank', 'Банк']];
const CURRENCIES = [['UZS', 'сум'], ['USD', '$']];
// Тот же набор и порядок, что у сервера (server/services/finance/salary-terms.js KPI_LINKS).
const KPIS = [['consultations', 'Консультации'], ['services', 'Оказанные услуги'], ['revenue', 'Выручка'],
    ['referrals', 'Направления пациентов'], ['lab_tests', 'Лабораторные анализы'], ['surgeries', 'Хирургические операции']];
const VIEWS = [['lines', 'Ведомость'], ['terms', 'Условия'], ['history', 'История']];
const WARN = 'var(--warn-700, #b45309)';
const CELL = { padding: '6px', borderBottom: '1px solid var(--ink-50, #f1f3f4)' };
const NUM = { ...CELL, textAlign: 'right', whiteSpace: 'nowrap' };

const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').slice(0, 10).split('-').reverse().join('.');
const two = (n) => String(n).padStart(2, '0');
// Момент из базы (UTC, «…Z») — местным временем: 23.12.2026 14:05.
const when = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso || '');
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const monthLabel = (ym) => tr(MONTHS[Number(ym.slice(5, 7)) - 1]) + ' ' + ym.slice(0, 4);
const label = (list, v) => (list.find((x) => x[0] === v) || [v, v || '—'])[1];
// Деньги: сумы — «3 000 000», «12 065,50»; доллары — «$500», «$91.67».
const money = (n, cur) => {
    if (n == null) return '—';
    if (cur === 'USD') return formatUsd(n);
    return (Number(n) < 0 ? '−' : '') + formatRate(Math.abs(Number(n) || 0));
};
const moneyCur = (n, cur) => money(n, cur) + (cur === 'USD' ? '' : ' ' + tr('сум'));
// PAYROLL_F5 — сумма «Истории» с валютой: «$50», «50 000 сум»; ноль — просто «0».
// Валюта не известна (null) — число как есть, без догадки.
const logMoney = (n, cur) => (!Number(n) ? '0' : cur ? moneyCur(n, cur) : money(n));
// <select> с выбранным значением; .value — сразу, не дожидаясь браузера.
const selectOf = (opts, value) => {
    const s = h('select', null, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    s.value = value;
    return s;
};

// Отказы сервера с подставленными именами: ключ словаря — шаблон, а не готовый текст.
// EASYMED_REVIEW client-i18n-4 — список шаблонов теперь один на всё приложение
// (SERVER_TEMPLATES в i18n.js): «Финансы», «Курс доллара» и касса берут тот же serverText.
export { serverText };
const errText = (e, fallback) => serverText((e && e.message) || fallback);

/** Вкладка «Зарплата» в контейнере. Промис — когда первый месяц нарисован. */
export function renderPayroll(container) {
    const root = h('div', { class: 'payroll-panel' });
    container.appendChild(root);
    let seq = 0;
    let view = 'lines';     // 'lines' — ведомость, 'terms' — «Условия», 'history' — «История»
    let data = null;        // последний нарисованный месяц
    let busy = false;
    let actionBtns = [];
    let rows = new Map();   // employee_id → { cells, inputs } строки ведомости на экране
    let tfoot = null;
    const setBusy = (v) => { busy = v; for (const b of actionBtns) b.disabled = v; };
    // Одна очередь на все записи: следующая уходит, когда ответила предыдущая.
    let queue = Promise.resolve();
    const enqueue = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

    const load = async (month) => {
        const my = ++seq;
        const { data: d, error } = await supabase.rpc('payroll_month_get', month ? { month } : {});
        if (my !== seq) return;   // пока шёл ответ, открыли другой месяц
        if (error || !d) {
            clear(root);
            actionBtns = [];
            root.appendChild(h('div', { class: 'muted' }, errText(error, 'Не удалось загрузить зарплату.')));
            return;
        }
        paint(d);
    };

    // Ответ действия — свежий месяц: рисуем его, а начатую до этого загрузку
    // (человек листал) отменяем — экран остаётся на месяце действия.
    const act = async (name, args, okMsg) => {
        if (busy) return null;
        setBusy(true);
        const { data: d, error } = await enqueue(() => supabase.rpc(name, args));
        setBusy(false);
        if (error || !d) { toast(errText(error, 'Не получилось.'), 'fail'); return null; }
        ++seq;
        paint(d);
        if (okMsg) toast(tr(okMsg), 'ok');
        return d;
    };

    function paint(d) {
        data = d;
        clear(root);
        actionBtns = [];
        rows = new Map();
        tfoot = null;
        paintHead(d);
        if (view === 'terms') paintTerms(d);
        else if (view === 'history') paintHistory();
        else { paintLines(d); paintPayouts(d); }
        for (const b of actionBtns) b.disabled = busy;
    }

    function paintHead(d) {
        const nav = (dir, target, text, title) => h('button', {
            class: 'btn btn-ghost btn-sm', type: 'button', 'data-nav': dir, title, disabled: !target,
            onclick: () => { if (target) load(target); },
        }, text);
        const statusText = d.status ? STATUS[d.status] : 'Не заполнен';
        root.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            nav('prev', d.prev_month, '‹', 'Предыдущий месяц'),
            h('strong', { 'data-month': d.month }, monthLabel(d.month)),
            nav('next', d.next_month, '›', 'Следующий месяц'),
            h('span', { 'data-status': d.status || 'none', class: 'muted', style: { fontSize: '12px', marginLeft: '6px' } }, statusText),
            h('span', { class: 'grow', style: { flex: 1 } }),
            ...VIEWS.map(([v, text]) => h('button', {
                class: 'btn btn-sm ' + (view === v ? 'btn-primary' : 'btn-outline'), type: 'button', 'data-view': v,
                onclick: () => { view = v; paint(data); },
            }, text))));

        // Курс — когда он есть или когда без него не считается строка. Месяц только в
        // сумах курса не требует: «нет курса» там не к чему.
        const needsRate = d.lines.some((l) => l.owed_no_rate || l.paid_no_rate);
        const info = [];
        if (d.rate != null) {
            if (d.rate_stored) info.push(fmt('Курс месяца: {rate} сум за $1 — записан при подтверждении', { rate: formatRate(d.rate) }));
            else {
                info.push(fmt('Курс месяца: {rate} сум за $1 (на {d})', { rate: formatRate(d.rate), d: ru(d.rate_day) }));
                if (d.rate_from && d.rate_from < d.rate_day) info.push(h('span', { style: { color: WARN }, 'data-rate-from': d.rate_from }, ' · ' + fmt('курс от {d}', { d: ru(d.rate_from) })));
            }
        } else if (needsRate) {
            info.push(h('span', { style: { color: WARN } }, 'Курс месяца: нет курса'));
        }
        if (d.status === 'confirmed' && d.confirmed_by_name) {
            info.push(h('span', { class: 'muted' }, (info.length ? ' · ' : '') + fmt('Подтвердил: {name}, {d}', { name: d.confirmed_by_name, d: ru(d.confirmed_at) })));
        }
        if (d.filled_at) {
            info.push(h('span', { class: 'muted', 'data-filled': d.filled_at }, (info.length ? ' · ' : '') + fmt('Заполнено: {d}', { d: when(d.filled_at) })));
        }
        if (info.length) {
            root.appendChild(h('div', { 'data-rate': d.rate == null ? 'none' : String(d.rate), style: { fontSize: '12.5px', margin: '8px 0' } }, ...info));
        }

        if (view !== 'lines') return;
        const btn = (key, text, cls, onclick) => {
            const b = h('button', { class: 'btn btn-sm ' + cls, type: 'button', 'data-act': key, onclick }, text);
            actionBtns.push(b);
            return b;
        };
        const bar = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' } });
        if (d.status !== 'confirmed') {
            bar.appendChild(btn('fill', 'Заполнить', 'btn-outline', () => act('payroll_fill', { month: d.month }, 'Месяц заполнен')));
            if (d.status === 'draft') {
                bar.appendChild(btn('confirm', 'Подтвердить месяц', 'btn-primary',
                    () => act('payroll_confirm', { month: d.month }, 'Месяц подтверждён')));
            }
        } else {
            bar.appendChild(btn('reopen', 'Открыть снова', 'btn-outline',
                () => act('payroll_reopen', { month: d.month }, 'Месяц снова открыт')));
        }
        if (d.start_day) bar.appendChild(btn('payout', '+ Выплата', 'btn-outline', () => openPayout(d)));
        else {
            // Без даты начала учёта выплату записать нельзя (requireStart) — сказать заранее.
            bar.appendChild(h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-act': 'payout', disabled: true }, '+ Выплата'));
            bar.appendChild(h('span', { class: 'muted', 'data-hint': 'start', style: { fontSize: '12px' } },
                'Сначала задайте дату начала на вкладке «Остатки денег».'));
        }
        root.appendChild(bar);
    }

    // ---- ведомость --------------------------------------------------------------------
    const noRate = () => h('span', { style: { color: WARN }, 'data-no-rate': '1' }, tr('нет курса'));
    const fieldText = (l, key) => (key === 'note' ? (l.note || '') : String(l[key] || 0));
    const sumCell = (td, l, key) => {
        clear(td);
        const none = key === 'owed' ? l.owed_no_rate : key === 'paid' ? l.paid_no_rate : l.left == null;
        td.appendChild(none ? noRate() : document.createTextNode(money(l[key], l.currency)));
    };

    function paintLines(d) {
        const editable = d.status === 'draft';
        const head = ['Сотрудник', 'Валюта', 'Оклад', 'Услуги', 'KPI продаж', 'Премия', 'Удержание', 'Примечание',
            'Начислено', 'Выплачено', 'Осталось'];

        const edit = (l, key) => {
            const isNote = key === 'note';
            const inp = h('input', {
                type: 'text', 'data-field': key, value: fieldText(l, key),
                inputmode: isNote ? null : 'decimal',
                style: { width: isNote ? '140px' : '90px', textAlign: isNote ? 'left' : 'right' },
            });
            inp.addEventListener('change', () => saveLine(d.month, l.employee_id, key, inp));
            return inp;
        };

        const trs = d.lines.map((l) => {
            const cells = { owed: h('td', { style: { ...NUM, fontWeight: 600 } }), paid: h('td', { style: NUM }), left: h('td', { style: NUM }) };
            for (const k of Object.keys(cells)) sumCell(cells[k], l, k);
            const inputs = {};
            const editCell = (key) => {
                if (!editable || !l.filled) return key === 'note' ? (l.note || '') : money(l[key], l.currency);
                inputs[key] = edit(l, key);
                return inputs[key];
            };
            const tr_ = h('tr', { 'data-emp': String(l.employee_id) },
                h('td', { style: CELL }, l.full_name,
                    !l.active ? h('span', { 'data-inactive': '1', style: { color: WARN, fontSize: '11px', fontWeight: 600 } }, ' · ' + tr('не активен')) : null,
                    !l.filled ? h('span', { class: 'muted', style: { fontSize: '11px' } }, ' · ' + tr('только выплаты')) : null),
                h('td', { style: CELL }, label(CURRENCIES, l.currency)),
                h('td', { style: NUM }, money(l.fixed_amount, l.currency)),
                h('td', { style: NUM }, money(l.service_fees_uzs, 'UZS')),
                h('td', { style: NUM }, money(l.sales_kpi_uzs, 'UZS')),
                h('td', { style: NUM }, editCell('bonus')),
                h('td', { style: NUM }, editCell('deduction')),
                h('td', { style: CELL }, editCell('note')),
                cells.owed, cells.paid, cells.left);
            rows.set(l.employee_id, { cells, inputs });
            return tr_;
        });

        tfoot = h('tfoot');
        paintTotals(d);
        root.appendChild(h('div', { style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...head.map((c, i) => h('th', {
                style: { textAlign: i >= 2 && i !== 7 ? 'right' : 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' },
            }, c)))),
            h('tbody', null, ...(trs.length ? trs : [h('tr', null, h('td', { colspan: String(head.length), class: 'muted', style: { padding: '14px' } },
                'Строк нет — нажмите «Заполнить».'))])),
            tfoot)));
        if (d.no_rate) {
            root.appendChild(h('div', { style: { color: WARN, fontSize: '12px', marginTop: '6px' } },
                'Нет курса доллара за месяц: впишите курс на вкладке «Курс доллара».'));
        }
    }

    // Итого по валюте: «Осталось» — сумма положительных остатков; переплата —
    // своей строкой; строки «нет курса» в итог не входят — так и сказано.
    function paintTotals(d) {
        clear(tfoot);
        for (const c of ['UZS', 'USD']) {
            if (!d.lines.some((l) => l.currency === c)) continue;
            const t = d.totals[c];
            tfoot.appendChild(h('tr', { 'data-total': c, style: { fontWeight: 700 } },
                h('td', { style: CELL }, 'Итого'), h('td', { style: CELL }, label(CURRENCIES, c)),
                h('td', { colspan: '6', style: CELL },
                    t.no_rate_lines ? h('span', { style: { color: WARN, fontWeight: 400, fontSize: '11.5px' }, 'data-total-note': c },
                        fmt('Итого без строк «нет курса»: {n}', { n: t.no_rate_lines })) : null),
                h('td', { style: NUM }, money(t.owed, c)), h('td', { style: NUM }, money(t.paid, c)), h('td', { style: NUM }, money(t.left, c))));
            if (t.overpaid) {
                tfoot.appendChild(h('tr', { 'data-overpaid': c, style: { fontWeight: 600, color: WARN } },
                    h('td', { style: CELL }, 'Переплачено'), h('td', { style: CELL }, label(CURRENCIES, c)),
                    h('td', { colspan: '8', style: CELL }), h('td', { style: NUM }, money(t.overpaid, c))));
            }
        }
    }

    // Правка строки — в очередь; ответ обновляет суммы этой строки и итоги, а не
    // весь экран. Отказ возвращает в поле то, что записано.
    function saveLine(month, empId, key, inp) {
        const raw = String(inp.value == null ? '' : inp.value).trim();
        const value = key === 'note' ? raw : (raw === '' ? 0 : raw);
        enqueue(async () => {
            const { data: r, error } = await supabase.rpc('payroll_line_save', { month, employee_id: empId, [key]: value });
            if (error || !r) toast(errText(error, 'Не сохранилось.'), 'fail');
            if (!data || data.month !== month || view !== 'lines') return;   // экран уже другой
            const row = rows.get(empId);
            if (error || !r) {
                const was = data.lines.find((l) => l.employee_id === empId);
                if (row && row.inputs[key] && was) row.inputs[key].value = fieldText(was, key);
                return;
            }
            data = r;
            const l = r.lines.find((x) => x.employee_id === empId);
            if (row && l) {
                for (const k of Object.keys(row.cells)) sumCell(row.cells[k], l, k);
                if (row.inputs[key]) row.inputs[key].value = fieldText(l, key);
            }
            if (tfoot) paintTotals(r);
        });
    }

    function paintPayouts(d) {
        if (!d.payouts.length) return;
        root.appendChild(h('h3', { style: { fontSize: '14px', margin: '18px 0 6px' } }, 'Выплаты за месяц'));
        root.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Сотрудник', 'Тип', 'Откуда', 'Сумма', 'Курс', 'Примечание', ''].map((c) =>
                h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...d.payouts.map((p) => h('tr', { 'data-payout': String(p.id) },
                h('td', { style: CELL }, ru(p.day)),
                h('td', { style: CELL }, p.full_name),
                h('td', { style: CELL }, label(PAYOUT_TYPES, p.type)),
                h('td', { style: CELL }, label(ACCOUNTS, p.account)),
                h('td', { style: { ...CELL, whiteSpace: 'nowrap' } }, moneyCur(p.amount, p.currency)),
                h('td', { style: CELL }, rateMatters(p.currency, salaryCurOf(d, p.employee_id, d.month))
                    ? (p.rate ? formatRate(p.rate) : '—') : ''),
                h('td', { style: CELL }, p.note || ''),
                h('td', { style: { ...CELL, textAlign: 'right' } }, h('button', {
                    class: 'btn btn-ghost btn-sm', type: 'button', 'data-void': String(p.id), onclick: () => openVoid(p),
                }, 'Отменить')))))));
    }

    // ---- «Отменить» выплату ------------------------------------------------------------
    function openVoid(p) {
        const overlay = h('div', { class: 'modal', 'data-modal': 'void' });
        const close = () => overlay.remove();
        const reason = h('input', { type: 'text', 'data-reason': '1' });
        const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-save': '1' }, 'Отменить выплату');
        save.addEventListener('click', async () => {
            if (save.disabled) return;
            const why = String(reason.value || '').trim();
            if (!why) { toast(tr('Укажите причину отмены.'), 'warn'); return; }
            save.disabled = true;
            const { error } = await enqueue(() => supabase.rpc('fin_entry_void', { id: p.id, reason: why }));
            save.disabled = false;
            if (error) { toast(errText(error, 'Не получилось.'), 'fail'); return; }
            toast(tr('Выплата отменена'), 'ok');
            close();
            await load(data ? data.month : null);
        });
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '460px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, 'Отменить выплату'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
                    `${p.full_name} · ${tr(label(PAYOUT_TYPES, p.type))} · ${moneyCur(p.amount, p.currency)} · ${ru(p.day)}`),
                field('Причина', reason)),
            h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }),
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'), save)));
        document.body.appendChild(overlay);
        return overlay;
    }

    // ---- «+ Выплата» ------------------------------------------------------------------
    function openPayout(d) {
        const overlay = h('div', { class: 'modal', 'data-modal': 'payout' });
        const close = () => overlay.remove();
        const emps = d.employees.map((e) => [String(e.id), e.full_name + (e.active ? '' : ' — ' + tr('не активен'))]);
        const empSel = selectOf([['', '—']].concat(emps), '');
        const monthInp = h('input', { type: 'month', value: d.month, max: d.current_month });   // месяц на экране
        const typeSel = selectOf(PAYOUT_TYPES, 'advance');
        const accSel = selectOf(ACCOUNTS, 'cash');
        const curSel = selectOf(CURRENCIES, 'UZS');
        const amountInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0', 'data-amount': '1' });
        const rateInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-rate-input': '1' });
        const dayInp = h('input', { type: 'date', value: d.today, max: d.today });
        const noteInp = h('input', { type: 'text', 'data-note': '1' });
        const rateField = field('Курс', rateInp);
        const rateHint = h('div', { class: 'muted', style: { fontSize: '11.5px' } }, 'Курс нужен: выплата в долларах или не в валюте оклада.');
        let rateTouched = false;
        rateInp.addEventListener('input', () => { rateTouched = true; });

        // PAYROLL_F5 — валюта оклада (salaryCurOf): за месяц на экране — известна, за
        // другой — null. needRate — курс нужен наверняка (доллары в выплате или в
        // окладе): тогда и подсказка «Курс нужен». showRate — поле курса: и когда валюта
        // неизвестна — курс дня уже вписан и уходит, нужен ли он, решит сервер.
        // Сотрудник не выбран — решать нечего, поле только для выплаты в $.
        const salaryCur = () => salaryCurOf(d, Number(empSel.value), monthInp.value);
        const needRate = () => rateMatters(curSel.value, salaryCur());
        const showRate = () => needRate() || (!!empSel.value && salaryCur() === null);
        const sync = () => {
            // Доллары — только в Кассе: Карта и Банк — только сумы (SALARY_DISPENSE_V1).
            const sumOnly = accSel.value !== 'cash';
            if (sumOnly && curSel.value === 'USD') curSel.value = 'UZS';
            curSel.disabled = sumOnly;
            rateField.style.display = showRate() ? '' : 'none';
            rateHint.style.display = needRate() ? '' : 'none';
        };
        // Курс дня — подсказкой: OFB на дату выплаты; вписанный рукой не трогаем.
        const prefill = async () => {
            const day = dayInp.value;
            const { data: r } = await supabase.rpc('fx_rate_for', { day });
            if (!rateTouched && dayInp.value === day && r && r.rate && r.rate.buy) rateInp.value = formatRate(r.rate.buy);
        };
        for (const el of [empSel, accSel, curSel, monthInp]) el.addEventListener('change', sync);
        dayInp.addEventListener('change', prefill);

        const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-save': '1' }, 'Сохранить');
        save.addEventListener('click', async () => {
            if (save.disabled) return;
            if (!empSel.value) { toast(tr('Выберите сотрудника.'), 'warn'); return; }
            const args = {
                employee_id: Number(empSel.value), month: monthInp.value, type: typeSel.value, account: accSel.value,
                currency: curSel.value, amount: String(amountInp.value || '').trim(), day: dayInp.value,
                note: String(noteInp.value || '').trim(),
            };
            if (showRate()) args.rate = String(rateInp.value || '').trim();
            save.disabled = true;
            const { error } = await enqueue(() => supabase.rpc('payroll_payout_create', args));
            save.disabled = false;
            if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
            toast(tr('Выплата записана'), 'ok');
            close();
            await load(data ? data.month : d.month);
        });

        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '520px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, Icon('Wallet', { size: 16 }), ' ', 'Выплата'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 14px' } },
                field('Сотрудник', empSel), field('Месяц', monthInp),
                field('Тип выплаты', typeSel), field('Откуда', accSel),
                field('Валюта', curSel), field('Сумма', amountInp),
                rateField, field('Дата', dayInp),
                h('div', { style: { gridColumn: '1 / -1' } }, rateHint),
                h('div', { style: { gridColumn: '1 / -1' } }, field('Примечание', noteInp))),
            h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }),
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'), save)));
        document.body.appendChild(overlay);
        sync();
        prefill();
        return overlay;
    }

    // ---- «Условия» ---------------------------------------------------------------------
    const inactiveMark = (e) => (!e.active ? h('span', { 'data-inactive': '1', style: { color: WARN, fontSize: '11px' } }, ' · ' + tr('не активен')) : null);
    const kpiText = (links) => (links && links.length ? links.map((k) => tr(label(KPIS, k))).join(', ') : '—');

    function paintTerms(d) {
        root.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', margin: '4px 0 10px' } },
            'Условия меняют начисление после «Заполнить». Остальное карточки сотрудника — в «Сотрудниках».'));
        root.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Сотрудник', 'Тип зарплаты', 'Оклад', 'Валюта оклада', 'Процент (%)', 'KPI', ''].map((c) =>
                h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...d.employees.map((e) => h('tr', { 'data-emp': String(e.id) },
                h('td', { style: CELL }, e.full_name, inactiveMark(e)),
                h('td', { style: CELL }, label(SALARY_TYPES, e.salary_type)),
                h('td', { style: { ...CELL, textAlign: 'right' } }, e.salary_fixed ? money(e.salary_fixed, e.salary_currency) : '—'),
                h('td', { style: CELL }, label(CURRENCIES, e.salary_currency)),
                h('td', { style: CELL }, e.salary_percent ? String(e.salary_percent) : '—'),
                h('td', { style: { ...CELL, fontSize: '11.5px' } }, kpiText(e.kpi_links)),
                h('td', { style: { ...CELL, textAlign: 'right' } }, h('button', {
                    class: 'btn btn-outline btn-sm', type: 'button', 'data-edit': String(e.id), onclick: () => openTerms(e),
                }, Icon('Edit', { size: 12 }), ' Изменить')))))));
    }

    function openTerms(e) {
        const overlay = h('div', { class: 'modal', 'data-modal': 'terms' });
        const close = () => overlay.remove();
        const typeSel = selectOf(SALARY_TYPES, e.salary_type || '');
        const fixedInp = h('input', { type: 'text', inputmode: 'decimal', value: String(e.salary_fixed || 0), 'data-term': 'salary_fixed' });
        const curSel = selectOf(CURRENCIES, e.salary_currency || 'UZS');
        const pctInp = h('input', { type: 'text', inputmode: 'decimal', value: String(e.salary_percent || 0), 'data-term': 'salary_percent' });
        const ticks = KPIS.map(([k, l]) => {
            const c = h('input', { type: 'checkbox', 'data-kpi': k, checked: e.kpi_links.includes(k) });
            c.checked = e.kpi_links.includes(k);
            return [k, c, h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', marginRight: '12px' } }, c, l)];
        });
        const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-save': '1' }, 'Сохранить');
        save.addEventListener('click', async () => {
            if (save.disabled) return;
            save.disabled = true;
            const { error } = await enqueue(() => supabase.rpc('payroll_terms_set', {
                employee_id: e.id, salary_type: typeSel.value, salary_fixed: String(fixedInp.value || '').trim(),
                salary_currency: curSel.value, salary_percent: String(pctInp.value || '').trim(),
                kpi_links: ticks.filter(([, c]) => c.checked).map(([k]) => k),
            }));
            save.disabled = false;
            if (error) { toast(errText(error, 'Не сохранилось.'), 'fail'); return; }
            toast(tr('Условия сохранены'), 'ok');
            close();
            await load(data ? data.month : null);
        });
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' }, h('h2', null, fmt('Условия оплаты: {name}', { name: e.full_name })),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 14px' } },
                    field('Тип зарплаты', typeSel), field('Процент (%)', pctInp),
                    field('Оклад', fixedInp), field('Валюта оклада', curSel)),
                h('div', { style: { marginTop: '12px', fontSize: '13px', fontWeight: 600 } }, 'KPI'),
                h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' } }, ...ticks.map((t) => t[2])),
                h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '8px' } },
                    'При «Оклад + KPI» гонорар за услуги идёт, только если отмечен KPI, кроме «Направления пациентов».')),
            h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }),
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'), save)));
        document.body.appendChild(overlay);
        return overlay;
    }

    // ---- «История» -----------------------------------------------------------------------
    let histSeq = 0;
    let histEmp = '';

    // Что изменилось — коротко, «было → стало». show(значение, валюта) — PAYROLL_F5:
    // деньги — с валютой своей стороны («Оклад: 3 000 000 сум → $500»).
    const TERM_FIELDS = [
        ['salary_type', 'Тип зарплаты', (v) => tr(label(SALARY_TYPES, v))],
        ['salary_fixed', 'Оклад', logMoney],
        ['salary_currency', 'Валюта оклада', (v) => tr(label(CURRENCIES, v))],
        ['salary_percent', 'Процент (%)', (v) => String(v)],
        ['kpi_links', 'KPI', (v) => kpiText(v)],
    ];
    const LINE_FIELDS = [
        ['bonus', 'Премия', logMoney],
        ['deduction', 'Удержание', logMoney],
        ['note', 'Примечание', (v) => (v ? '«' + v + '»' : '—')],
    ];
    // curOf(сторона) — валюта денег этой стороны (до или после).
    const changes = (fields, b, a, curOf) => fields
        .filter(([k]) => JSON.stringify(b && b[k]) !== JSON.stringify(a && a[k]))
        .map(([k, name, show]) => tr(name) + ': ' + show(b ? b[k] : null, curOf(b)) + ' → ' + show(a ? a[k] : null, curOf(a)))
        .join('; ');
    // Условия и карточка пишут валюту оклада в обе стороны. Правка строки (PAYROLL_F5)
    // пишет currency с 1.3.2; в старых записях её нет — валюта строки того месяца
    // (line_currency от сервера), нынешняя: сменили потом валюту строки — старая
    // запись покажет новую. Строки нет — null, число без валюты: карточка сейчас могла
    // быть в другой валюте.
    const termsCur = (x) => (x && x.salary_currency) || null;
    const lineCur = (r) => (x) => (x && x.currency) || r.line_currency || null;
    const owedText = (o) => {
        const parts = [];
        if (o && o.UZS) parts.push(moneyCur(o.UZS, 'UZS'));
        if (o && o.USD) parts.push(money(o.USD, 'USD'));
        return parts.length ? parts.join(' + ') : moneyCur(0, 'UZS');
    };
    const payoutText = (p) => `${tr(label(PAYOUT_TYPES, p.type))} ${moneyCur(p.amount, p.currency)} · ${tr(label(ACCOUNTS, p.account))}`;
    function describe(r) {
        const b = r.before || {};
        const a = r.after || {};
        switch (r.action) {
            case 'terms': return tr('Условия') + ': ' + changes(TERM_FIELDS, b, a, termsCur);
            case 'card': return tr('Карточка сотрудника') + ': ' + changes(TERM_FIELDS, b, a, termsCur);
            case 'line': return changes(LINE_FIELDS, b, a, lineCur(r));
            case 'fill': return fmt('«Заполнить»: строк — {n}', { n: a.lines });
            case 'confirm': return tr('Месяц подтверждён') + ': ' + tr('Начислено') + ' ' + owedText(a.owed);
            case 'reopen': return tr('Месяц снова открыт');
            case 'payout': return tr('Выплата') + ': ' + payoutText(a);
            case 'void': return tr('Выплата отменена') + ': ' + payoutText(b) + (a.reason ? ' · ' + fmt('причина: {r}', { r: a.reason }) : '');
            default: return r.action;
        }
    }

    function paintHistory() {
        const box = h('div', { 'data-history': '1' });
        root.appendChild(box);
        loadHistory(box, null);
    }

    async function loadHistory(box, before) {
        const my = ++histSeq;
        const args = {};
        if (histEmp) args.employee_id = Number(histEmp);
        if (before) args.before_id = before;
        const { data: r, error } = await supabase.rpc('payroll_log_list', args);
        if (my !== histSeq || view !== 'history') return;
        if (error || !r) {
            if (!before) clear(box);
            box.appendChild(h('div', { class: 'muted' }, errText(error, 'Не удалось загрузить историю.')));
            return;
        }
        let tbody = before ? box._tbody : null;
        if (!tbody) {
            clear(box);
            const filter = selectOf([['', 'Все сотрудники']].concat(r.employees.map((e) => [String(e.id), e.full_name])), histEmp);
            filter.setAttribute('data-filter', 'employee');
            filter.addEventListener('change', () => { histEmp = filter.value || ''; loadHistory(box, null); });
            box.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', margin: '4px 0 10px' } },
                h('span', { class: 'muted', style: { fontSize: '12px' } }, 'Сотрудник'), filter));
            tbody = h('tbody');
            box._tbody = tbody;
            box.appendChild(h('table', { style: { width: '100%', fontSize: '12.5px', borderCollapse: 'collapse' } },
                h('thead', null, h('tr', null, ...['Когда', 'Кто', 'Сотрудник', 'Месяц', 'Что изменилось'].map((c) =>
                    h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
                tbody));
            if (!r.rows.length) tbody.appendChild(h('tr', null, h('td', { colspan: '5', class: 'muted', style: { padding: '14px' } }, 'Записей пока нет.')));
        }
        for (const x of r.rows) {
            tbody.appendChild(h('tr', { 'data-log': String(x.id) },
                h('td', { style: { ...CELL, whiteSpace: 'nowrap' } }, when(x.at)),
                h('td', { style: CELL }, x.user_name || '—',
                    x.self ? h('span', { 'data-self': '1', style: { color: WARN, fontSize: '11px', fontWeight: 700 } }, ' · ' + tr('свою')) : null),
                h('td', { style: CELL }, x.employee_name || '—'),
                h('td', { style: CELL }, x.month ? monthLabel(x.month) : '—'),
                h('td', { style: CELL }, describe(x))));
        }
        if (box._more) { box._more.remove(); box._more = null; }
        if (r.next_before_id) {
            box._more = h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-more': '1', style: { marginTop: '10px' },
                onclick: () => loadHistory(box, r.next_before_id) }, 'Ещё');
            box.appendChild(box._more);
        }
    }

    return load(null);
}
