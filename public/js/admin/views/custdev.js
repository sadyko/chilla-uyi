// CUSTDEV_V1 — «Cust Dev · Обзвон пациентов».
//
// Отдельный экран поверх CRM, а не ещё один вид внутри неё: заявка и обзвон —
// это разные списки с разными колонками и разной единицей строки (лид против
// оплаченного визита). Пытаться уместить их в один канбан значило бы завести
// доску, где половина колонок всегда пустая.
//
// Раздел ТОЛЬКО ЧИТАЕТ данные клиники: суммы, врача, кассу и регистратуру он
// показывает как есть и менять не может. Записывается ровно одно — результат
// разговора, и только через custdev_save.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { tr } from '../i18n.js';   // EASYMED_REVIEW crm-marketing-medreps-8 — тосты и надписи на языке экрана

// EASYMED_REVIEW crm-marketing-medreps-8 — надпись с подстановкой: ключ словаря один
// («Визит {day} · …»), значения ставятся после tr().
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

const COLUMNS = [
    ['pending',     'Не обзвонён',      '#eef2f5', '#4a5b66'],
    ['unreachable', 'Не дозвонились',   '#fff7e6', '#b45309'],
    ['happy',       'Доволен',          '#e9f7ef', '#15803d'],
    ['partial',     'Частично доволен', '#f4eefb', '#7e22ce'],
    ['unhappy',     'Недоволен',        '#fdeeee', '#dc2626'],
];

// «Вчера» — это и есть сегодняшняя работа обзвонщика: вчерашние оплаты.
const PERIODS = [['yesterday', 'Вчера'], ['week', 'Эта неделя'], ['30', '30 дней'], ['custom', 'Свой период']];

const RATES = [
    ['rate_registry', 'Реги', 'Регистратура'],
    ['rate_cashier',  'Касс', 'Касса'],
    ['rate_doctor',   'Врач', 'Врач'],
];

// За 30 дней клиника набирает больше тысячи оплат. Рисовать их все — это
// секунды на отрисовку и доска, по которой невозможно прокручиваться, поэтому
// колонка показывает первые CARD_PAGE, а остальные добавляет по кнопке. Счётчик
// в шапке колонки при этом ПОЛНЫЙ: это цифра работы, и от того, сколько раз
// нажали «показать ещё», она зависеть не должна.
const CARD_PAGE = 20;

const VERDICT_RU = { yes: 'Доволен', no: 'Не доволен', na: 'Не применимо' };

const state = { period: '30', from: '', to: '', search: '', rows: [], counts: null, canEdit: false };

const fmtDay = (ymd) => String(ymd || '').split('-').reverse().join('.');
const fmtSum = (n) => Number(n || 0).toLocaleString('ru-RU');

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || 'Не удалось выполнить запрос.');
    return data;
}

// Экран открывается ПОВЕРХ CRM и закрывается кнопкой «Закрыть», возвращая
// пользователя ровно туда, откуда он пришёл: обзвон — занятие на десять минут,
// и уводить ради него из раздела было бы неудобно.
export async function openCustDev(host, onClose) {
    const root = h('div', { class: 'fade-in' });
    clear(host);
    host.appendChild(root);

    const bodyEl = h('div');
    const filtersEl = h('div');

    root.appendChild(h('div', { class: 'page-head' },
        h('div', { class: 'row', style: { gap: '12px' } },
            h('div', {
                style: {
                    width: '38px', height: '38px', borderRadius: '11px', flex: '0 0 auto',
                    background: 'var(--primary-50, #e9f5f3)', color: 'var(--primary-700, #355c7d)',
                    display: 'grid', placeItems: 'center',
                },
            }, Icon('Phone', { size: 18 })),
            h('div', null,
                h('h1', { class: 'page-title' }, 'Cust Dev · Обзвон пациентов'),
                h('p', { class: 'page-subtitle' },
                    'Пришли и оплатили: спросите про регистратуру, кассу и врача. Карточка появляется на следующий день после оплаты.'))),
        h('div', { class: 'page-head-actions' },
            h('button', {
                class: 'btn btn-sm', type: 'button',
                style: { background: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-600, #dc2626)', color: '#fff' },
                onclick: () => onClose(),
            }, '× Закрыть')),
    ));
    root.appendChild(filtersEl);
    root.appendChild(bodyEl);

    paintFilters();
    await load();

    function paintFilters() {
        clear(filtersEl);
        const search = h('input', {
            value: state.search, placeholder: 'Поиск по имени или телефону…',
            style: { flex: '0 0 280px', minWidth: '180px' },
            oninput: (ev) => { state.search = ev.target.value; paintBody(); },
        });
        const chip = (key, label) => h('button', {
            class: 'btn btn-sm ' + (state.period === key ? 'btn-primary' : 'btn-outline'),
            type: 'button',
            onclick: async () => {
                state.period = key;
                if (key !== 'custom') { state.from = ''; state.to = ''; }
                paintFilters();
                if (key !== 'custom') await load();
            },
        }, label);

        const dates = state.period === 'custom' ? [
            h('input', { type: 'date', value: state.from, style: { width: '150px' },
                onchange: async (ev) => { state.from = ev.target.value; await load(); } }),
            h('span', { class: 'muted' }, '—'),
            h('input', { type: 'date', value: state.to, style: { width: '150px' },
                onchange: async (ev) => { state.to = ev.target.value; await load(); } }),
        ] : [];

        filtersEl.appendChild(h('div', {
            style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '12px' },
        },
            search,
            ...PERIODS.map(([k, l]) => chip(k, l)),
            ...dates,
            h('span', { class: 'grow' }),
            h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => reportModal() },
                Icon('Chart', { size: 13 }), ' Отчёт'),
            h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => exportExcel() },
                Icon('Download', { size: 13 }), ' Excel'),
        ));
    }

    async function load() {
        clear(bodyEl);
        bodyEl.appendChild(h('div', { class: 'muted', style: { padding: '18px' } }, 'Загрузка…'));
        try {
            const args = state.period === 'custom'
                ? { from: state.from || undefined, to: state.to || undefined }
                : { period: state.period };
            const data = await rpc('custdev_board', args);
            state.rows = (data && data.rows) || [];
            state.counts = (data && data.counts) || null;
            state.canEdit = !!(data && data.can_edit);
        } catch (e) {
            clear(bodyEl);
            bodyEl.appendChild(h('div', { class: 'empty' }, e.message));
            return;
        }
        paintBody();
    }

    function visible() {
        const q = state.search.trim().toLowerCase();
        if (!q) return state.rows;
        const digits = q.replace(/\D/g, '');
        return state.rows.filter((r) =>
            String(r.patient_name || '').toLowerCase().includes(q) ||
            String(r.mrn || '').toLowerCase().includes(q) ||
            (digits && String(r.phone || '').replace(/\D/g, '').includes(digits)));
    }

    function paintBody() {
        clear(bodyEl);
        const rows = visible();
        const board = h('div', {
            style: {
                display: 'grid', gap: '12px', overflowX: 'auto', paddingBottom: '6px',
                gridTemplateColumns: 'repeat(' + COLUMNS.length + ', minmax(230px, 1fr))',
            },
        });
        for (const [key, label, bg, fg] of COLUMNS) {
            const mine = rows.filter((r) => r.status === key);
            const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minHeight: '60px', padding: '4px' } });
            let shown = 0;
            const more = h('button', {
                class: 'btn btn-ghost btn-sm', type: 'button',
                style: { width: '100%', marginTop: '8px' },
                onclick: () => showMore(),
            });
            function showMore() {
                for (const r of mine.slice(shown, shown + CARD_PAGE)) list.appendChild(card(r));
                shown = Math.min(shown + CARD_PAGE, mine.length);
                const left = mine.length - shown;
                if (left <= 0) more.remove();
                else more.textContent = fmt('Показать ещё {n}', { n: Math.min(CARD_PAGE, left) });
            }
            showMore();
            board.appendChild(h('div', {
                class: 'card', style: { padding: '10px 12px', background: 'var(--ink-25, #f8fafa)' },
            },
                h('div', { class: 'row', style: { gap: '8px', marginBottom: '8px' } },
                    h('span', {
                        style: {
                            background: bg, color: fg, borderRadius: '999px', padding: '3px 11px',
                            fontSize: '11.5px', fontWeight: 700, whiteSpace: 'nowrap',
                        },
                    }, label),
                    h('span', { class: 'muted', style: { fontSize: '12px', fontWeight: 700 } }, String(mine.length))),
                list,
                shown < mine.length ? more : null));
        }
        bodyEl.appendChild(board);
        if (!rows.length) {
            bodyEl.appendChild(h('div', { class: 'empty', style: { marginTop: '12px' } },
                'За выбранный период обзванивать некого. Карточка появляется на следующий день после оплаты.'));
        }
    }

    function card(r) {
        const line = (label, value, dim) => h('div', {
            style: { fontSize: '12px', marginTop: '3px', overflowWrap: 'anywhere', color: dim ? 'var(--ink-500)' : 'inherit' },
        }, label ? h('span', { class: 'muted' }, tr(label) + ': ') : null, value);

        const CHIP = {
            yes: ['Доволен',      'var(--ok-700, #15803d)',   'var(--ok-50, #e9f7ef)'],
            no:  ['Не доволен',   'var(--crit-600, #dc2626)', 'var(--crit-50, #fdeeee)'],
            na:  ['Не применимо', 'var(--ink-500)',           'var(--ink-50, #f1f4f5)'],
        };
        const rateChip = (field, short) => {
            const [text, fg, bg] = CHIP[r[field]] || ['Не оценено', 'var(--ink-500)', 'var(--ink-50, #f1f4f5)'];
            return h('span', {
                title: tr(RATES.find((x) => x[0] === field)[2]) + ': ' + tr(text).toLowerCase(),
                style: {
                    display: 'inline-block', padding: '2px 8px', borderRadius: '999px', fontSize: '11px',
                    background: bg, color: fg, fontWeight: r[field] ? 700 : 500,
                },
            }, tr(short) + ': ' + tr(text));
        };

        return h('div', {
            style: {
                background: 'var(--white, #fff)', border: '1px solid var(--ink-100)', borderRadius: '10px',
                padding: '10px 12px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                cursor: state.canEdit ? 'pointer' : 'default',
            },
            onclick: () => { if (state.canEdit) callModal(r); },
        },
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'baseline' } },
                h('strong', { style: { fontSize: '13px' } }, r.patient_name || '—'),
                h('span', { class: 'grow' }),
                h('span', { class: 'muted', style: { fontSize: '11.5px', whiteSpace: 'nowrap' } }, fmtDay(r.paid_day))),
            h('div', { class: 'num', style: { fontSize: '12px', marginTop: '2px' } }, r.phone || '—'),
            r.mrn ? h('span', {
                style: {
                    display: 'inline-block', marginTop: '5px', padding: '1px 8px', borderRadius: '6px',
                    background: 'var(--ok-50, #e9f7ef)', color: 'var(--ok-700, #15803d)',
                    fontSize: '11px', fontWeight: 700,
                },
            }, r.mrn) : null,
            line('Оплачено', fmt('{n} сум', { n: fmtSum(r.paid_amount) })),
            line('Врач', (r.doctor_name || '—') + (r.doctor_more ? ' ' + tr('и др.') : '')),
            line('Касса', (r.cashier_name || '—') + (r.cashier_more ? ' ' + tr('и др.') : '')),
            line('Регистратура', (r.registrar_name || '—') + (r.registrar_more ? ' ' + tr('и др.') : '')),
            h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '7px' } },
                ...RATES.map(([f, short]) => rateChip(f, short))),
            r.comment ? line('', h('em', null, r.comment), true) : null,
            r.called_by_name ? line('', fmt('звонил: {name}', { name: r.called_by_name }), true) : null,
        );
    }

    // CUSTDEV_VERDICT_V1 — окно разговора.
    //
    // Три службы, по каждой три ответа: доволен / не доволен / не применимо.
    // Колонки доски здесь НЕТ — она считается из ответов на сервере. Раньше
    // оператор ставил оценки и отдельно выбирал колонку, то есть делал один и
    // тот же вывод дважды; расходились они молча.
    //
    // «Не применимо» — не поблажка, а частый случай: пациент сдал анализы и
    // врача не видел, оценивать врача ему нечем.
    function callModal(r) {
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const answers = {
            rate_registry: r.rate_registry || null,
            rate_cashier: r.rate_cashier || null,
            rate_doctor: r.rate_doctor || null,
        };

        const save = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 13 }), ' Сохранить');
        const hint = h('div', { class: 'muted', style: { fontSize: '12px' } });

        // Кнопка «Сохранить» открыта, только когда отвечено по всем трём службам
        // и хотя бы одна — настоящий ответ: три «не применимо» не говорят ни о
        // чём, и колонку из них не вывести. Тот же запрет стоит на сервере.
        function syncSave() {
            const vals = RATES.map(([f]) => answers[f]);
            const answered = vals.every(Boolean);
            const meaningful = vals.some((v) => v === 'yes' || v === 'no');
            save.disabled = !(answered && meaningful);
            save.style.opacity = save.disabled ? '0.55' : '1';
            save.style.cursor = save.disabled ? 'default' : 'pointer';
            hint.textContent = tr(!answered
                ? 'Оцените все три пункта — или отметьте «Не применимо».'
                : (meaningful ? 'Колонка выберется сама по ответам.'
                              : 'Хотя бы одну службу нужно оценить по существу.'));
        }

        const VERDICT_BTNS = [
            ['yes', 'Доволен',      'var(--ok-600, #16a34a)',   'var(--ok-50, #e9f7ef)'],
            ['no',  'Не доволен',   'var(--crit-600, #dc2626)', 'var(--crit-50, #fdeeee)'],
            ['na',  'Не применимо', 'var(--ink-500)',           'var(--ink-50, #f1f4f5)'],
        ];

        // Подпись службы несёт ИМЯ сотрудника: оператор называет его вслух, и
        // «как вам Одина на кассе» работает лучше, чем «как вам касса».
        const group = (field, label, who) => {
            const row = h('div', { style: { display: 'flex', gap: '7px', flexWrap: 'wrap' } });
            const paint = () => {
                clear(row);
                for (const [val, text, fg, bg] of VERDICT_BTNS) {
                    const on = answers[field] === val;
                    row.appendChild(h('button', {
                        type: 'button',
                        style: {
                            padding: '7px 14px', borderRadius: '999px', cursor: 'pointer', fontFamily: 'inherit',
                            fontSize: '12.5px', fontWeight: 600, whiteSpace: 'nowrap',
                            border: '1.5px solid ' + (on ? fg : 'var(--ink-200)'),
                            background: on ? bg : 'var(--white,#fff)',
                            color: on ? fg : 'var(--ink-700)',
                        },
                        onclick: () => { answers[field] = (answers[field] === val ? null : val); paint(); syncSave(); },
                    }, text));
                }
            };
            paint();
            return h('div', { class: 'field' },
                h('label', null, label, who ? h('span', { class: 'muted', style: { fontWeight: 400 } }, ' · ' + who) : null),
                row);
        };

        // CUSTDEV_SERVICES_V1 — что оплачено. Оператор спрашивает «как вам врач»,
        // а у пациента за день могло быть три услуги у двух врачей: без состава
        // чека оценка ставится наугад. Грузится при открытии окна, потому что
        // на доске эти данные не нужны и утяжеляли бы её на тысяче карточек.
        const servicesEl = h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Загрузка услуг…');
        (async () => {
            let list;
            try { list = await rpc('custdev_services', { patient_id: r.patient_id, paid_day: r.paid_day }); }
            catch (e) { clear(servicesEl); servicesEl.appendChild(h('span', null, fmt('Не удалось загрузить услуги: {e}', { e: e.message }))); return; }
            clear(servicesEl);
            if (!list.length) { servicesEl.appendChild(h('span', null, 'Позиции чека не найдены.')); return; }
            servicesEl.className = '';
            for (const it of list) {
                servicesEl.appendChild(h('div', {
                    style: {
                        display: 'flex', gap: '10px', alignItems: 'baseline',
                        padding: '5px 0', borderTop: '1px solid var(--ink-100)',
                    },
                },
                    h('div', { style: { minWidth: 0, flex: '1 1 auto' } },
                        h('div', { style: { fontSize: '12.5px', overflowWrap: 'anywhere' } },
                            (it.name || tr('Услуга')) + (Number(it.qty) > 1 ? ' × ' + it.qty : '')),
                        // Исполнитель у КАЖДОЙ строки: именно его оценку и
                        // спрашивают, а на карточке врач показан один.
                        h('div', { class: 'muted', style: { fontSize: '11.5px' } }, it.doctor_name || 'без врача')),
                    h('div', { class: 'num', style: { whiteSpace: 'nowrap', fontWeight: 600, fontSize: '12.5px' } },
                        fmt('{n} сум', { n: fmtSum(it.total) }))));
            }
        })();

        const comment = h('textarea', { rows: 3, placeholder: 'Что сказал пациент', style: { width: '100%' } });
        comment.value = r.comment || '';

        async function send(args, okText) {
            save.disabled = true;
            try {
                const saved = await rpc('custdev_save', { patient_id: r.patient_id, paid_day: r.paid_day, ...args });
                Object.assign(r, {
                    status: saved.status, rate_registry: saved.rate_registry,
                    rate_cashier: saved.rate_cashier, rate_doctor: saved.rate_doctor,
                    comment: saved.comment, called_at: saved.called_at,
                });
                // Счётчики колонок считаются из строк, поэтому достаточно
                // перерисовать доску — ходить на сервер заново незачем.
                paintBody();
                toast(tr(okText), 'ok');
                close();
            } catch (e) {
                toast(tr(e.message), 'fail');
                syncSave();
            }
        }

        save.addEventListener('click', () => send({ ...answers, comment: comment.value.trim() }, 'Сохранено'));

        // «Не дозвонились» — это не оценка, а отсутствие разговора, поэтому
        // отдельная кнопка слева, а не четвёртый вариант в ряду ответов.
        const noAnswer = h('button', {
            class: 'btn', type: 'button',
            onclick: () => send({ status: 'unreachable' }, 'Отмечено: не дозвонились'),
        }, Icon('Phone', { size: 13 }), ' Не дозвонились');

        // Уже обзвонённую карточку надо чем-то возвращать обратно — например,
        // если отметили не того человека.
        const reset = r.status === 'pending' ? null : h('button', {
            class: 'btn btn-ghost btn-sm', type: 'button',
            title: 'Вернуть карточку в «Не обзвонён»',
            onclick: () => send({ status: 'pending' }, 'Возвращено в «Не обзвонён»'),
        }, 'Сбросить');

        syncSave();

        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('div', { style: { minWidth: 0 } },
                    h('h2', { style: { margin: 0 } }, Icon('Phone', { size: 15 }), ' ', r.patient_name || 'Пациент'),
                    h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '2px' } },
                        fmt('Визит {day} · {phone} · {sum} сум', {
                            day: fmtDay(r.paid_day), phone: r.phone || tr('телефон не указан'), sum: fmtSum(r.paid_amount),
                        }))),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                h('div', { class: 'field' }, h('label', null, 'Что оплачено'), servicesEl),
                group('rate_registry', 'Регистратура', r.registrar_name),
                group('rate_cashier', 'Касса', r.cashier_name),
                group('rate_doctor', 'Врач', r.doctor_name),
                h('div', { class: 'field' }, h('label', null, 'Комментарий'), comment),
                hint),
            h('footer', { class: 'modal-foot' },
                noAnswer, reset,
                h('span', { class: 'grow' }),
                h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
                save)));
        document.body.appendChild(overlay);
    }

    // Отчёт считается по ПОКАЗАННЫМ строкам: оператор смотрит на ту же доску,
    // что и в отчёте, и расхождение между ними объяснить было бы нечем.
    function reportModal() {
        const rows = visible();
        const overlay = h('div', { class: 'modal' });
        const close = () => overlay.remove();
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const called = rows.filter((r) => r.status !== 'pending');
        // Доля довольных считается от тех, кого СПРОСИЛИ по существу: «не
        // применимо» и «не оценено» в знаменатель не идут, иначе лаборатория без
        // врача занижала бы оценку врача.
        const share = (field) => {
            const vals = rows.map((r) => r[field]).filter((v) => v === 'yes' || v === 'no');
            if (!vals.length) return '—';
            const yes = vals.filter((v) => v === 'yes').length;
            return fmt('{pct}% ({yes} из {n})', { pct: Math.round(yes / vals.length * 100), yes, n: vals.length });
        };
        const row = (label, value) => h('div', {
            style: { display: 'flex', gap: '10px', padding: '6px 0', borderBottom: '1px solid var(--ink-100)' },
        }, h('span', { class: 'muted', style: { fontSize: '13px' } }, label),
           h('span', { class: 'grow' }),
           h('strong', { style: { fontSize: '13px' } }, String(value)));

        overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '440px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Chart', { size: 16 }), ' Отчёт по обзвону'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                row('Всего к обзвону', rows.length),
                row('Обзвонено', called.length + (rows.length ? ' · ' + Math.round(called.length / rows.length * 100) + '%' : '')),
                ...COLUMNS.map(([k, l]) => row(l, rows.filter((r) => r.status === k).length)),
                h('div', { style: { height: '10px' } }),
                row('Довольны регистратурой', share('rate_registry')),
                row('Довольны кассой', share('rate_cashier')),
                row('Довольны врачом', share('rate_doctor'))),
            h('footer', { class: 'modal-foot' },
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Закрыть'))));
        document.body.appendChild(overlay);
    }

    async function exportExcel() {
        const rows = visible();
        if (!rows.length) { toast(tr('Нечего выгружать.'), 'fail'); return; }
        try {
            const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
            const label = Object.fromEntries(COLUMNS.map(([k, l]) => [k, l]));
            const columns = ['Дата оплаты', 'Пациент', 'МРН', 'Телефон', 'Оплачено', 'Врач', 'Касса',
                             'Регистратура', 'Результат', 'Регистратура (оценка)', 'Касса (оценка)',
                             'Врач (оценка)', 'Комментарий', 'Кто звонил'];
            // EASYMED_REVIEW crm-marketing-medreps-8 — шапка, колонка и оценки — на языке экрана.
            const aoa = [columns.map((c) => tr(c)), ...rows.map((r) => [
                fmtDay(r.paid_day), r.patient_name || '', r.mrn || '', r.phone || '',
                Number(r.paid_amount) || 0, r.doctor_name || '', r.cashier_name || '', r.registrar_name || '',
                tr(label[r.status] || r.status),
                tr(VERDICT_RU[r.rate_registry] || ''), tr(VERDICT_RU[r.rate_cashier] || ''), tr(VERDICT_RU[r.rate_doctor] || ''),
                r.comment || '', r.called_by_name || '',
            ])];
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws['!cols'] = columns.map((c) => ({ wch: c.length > 10 ? 20 : 13 }));
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'CustDev');
            XLSX.writeFile(wb, 'custdev.xlsx');
            toast(tr('Файл скачан'), 'ok');
        } catch (e) {
            toast(fmt('Не удалось сформировать файл: {e}', { e: (e && e.message) || e }), 'fail');
        }
    }
}
