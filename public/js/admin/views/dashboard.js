// Dashboard — DASHBOARD_HOME_V1 — read-only landing page.
// Every number comes straight from the dashboard_summary RPC
// (server/services/rpc/dashboard.js); no client-side aggregation of raw rows.
//
// DASHBOARD_V2 — аналитическая сводка положения клиники за период
// (Сегодня / 7 / 30 дней / месяц / 90 дней) против предыдущего периода той же
// длины. Сверху — ключевые показатели с динамикой, ниже — выручка по дням,
// структура (направления, оплата, пациенты), врачи и услуги, дебиторка по
// возрасту и текущая загрузка. Оформление сдержанное, «отчётное»: белые
// карточки, табличные цифры, единственный акцент — фирменный синий.

import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, Spark } from '../ui.js';
import { isRouteAllowed } from '../permissions.js';   // REPORT_ACCESS_V1

const PERIODS = [
    ['today', 'Сегодня'], ['7d', '7 дней'], ['30d', '30 дней'], ['month', 'Этот месяц'], ['90d', '90 дней'],
];
const state = { period: '30d' };
const refs = { container: null, onNavigate: null, body: null, tabs: null, sub: null };

export async function renderDashboard(container, { onNavigate } = {}) {
    refs.container  = container;
    refs.onNavigate = onNavigate;
    mount();
    await fetchAndPaint();
}

// REPORT_ACCESS_V1 — плитка ведёт в раздел, только если роль может его открыть.
// Без права ссылки нет вовсе: kpi()/card() тогда не рисуют «Открыть →», а пункт
// «Операционного состояния» становится просто надписью. Раньше клик вёл в отказ.
const go = (route) => (isRouteAllowed(route) ? () => refs.onNavigate && refs.onNavigate(route) : null);

// -----------------------------------------------------------------------------
// MOUNT
// -----------------------------------------------------------------------------
function mount() {
    clear(refs.container);
    refs.body = h('div', { class: 'dsh' });
    refs.tabs = h('div', { class: 'dsh-seg' });
    refs.sub = h('p', { class: 'page-subtitle' }, todaySubtitle());
    paintTabs();
    refs.container.appendChild(h('div', { class: 'fade-in' },
        h('div', { class: 'page-head dsh-head' },
            h('div', null, h('h1', { class: 'page-title' }, 'Dashboard'), refs.sub),
            h('div', { class: 'dsh-head__right' },
                refs.tabs,
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Обновить', onclick: () => fetchAndPaint() },
                    Icon('Refresh', { size: 14 })))),
        refs.body));
}

function paintTabs() {
    clear(refs.tabs);
    for (const [k, label] of PERIODS) {
        refs.tabs.appendChild(h('button', { type: 'button', class: state.period === k ? 'on' : '',
            onclick: () => { if (state.period !== k) { state.period = k; paintTabs(); fetchAndPaint(); } } }, label));
    }
}

function todaySubtitle() {
    try {
        return new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
    } catch (_) { return new Date().toDateString(); }
}

// -----------------------------------------------------------------------------
// FETCH
// -----------------------------------------------------------------------------
let lastFetchToken = 0;

async function fetchAndPaint() {
    const token = ++lastFetchToken;
    refs.body.classList.add('is-loading');
    if (!refs.body.childNodes.length) {
        refs.body.appendChild(h('div', { class: 'dsh-card', style: { textAlign: 'center', color: 'var(--ink-500)', fontSize: '12.5px' } }, 'Loading…'));
    }
    try {
        const { data, error } = await supabase.rpc('dashboard_summary', { period: state.period });
        if (token !== lastFetchToken) return;
        if (error) { toast('Failed to load dashboard: ' + (error.message || error), 'fail'); paintError(); return; }
        paint(data || {});
    } catch (e) {
        if (token !== lastFetchToken) return;
        toast('Failed to load dashboard: ' + (e && e.message || e), 'fail');
        paintError();
    } finally {
        if (token === lastFetchToken) refs.body.classList.remove('is-loading');
    }
}

function paintError() {
    clear(refs.body);
    refs.body.appendChild(h('div', { class: 'empty' }, 'Could not load dashboard data.'));
}

// -----------------------------------------------------------------------------
// FORMAT
// -----------------------------------------------------------------------------
function fmtNum(n) {
    const v = Math.round(Number(n) || 0);
    return (v < 0 ? '-' : '') + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
function fmtShort(n) {
    const v = Number(n) || 0;
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2).replace('.', ',') + ' млрд';
    if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e8 ? 0 : 1).replace('.', ',') + ' млн';
    if (a >= 1e3) return Math.round(v / 1e3) + ' тыс';
    return String(Math.round(v));
}
const pct1 = (v) => (Math.round(v * 10) / 10).toString().replace('.', ',') + '%';
const ddmm = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}.${m}` : ''; };
const ddmmyy = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}.${m}.${y}` : ''; };
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const wd = (iso) => WD[new Date(iso + 'T12:00:00').getDay()];

// Изменение к прошлому периоду. `inverse` — для показателей, где рост плох.
function delta(cur, prev, { inverse = false, pp = false } = {}) {
    if (pp) {   // разница в процентных пунктах (для долей и конверсии)
        const d = Math.round((cur - prev) * 10) / 10;
        const cls = d === 0 ? 'flat' : ((d > 0) !== inverse ? 'up' : 'down');
        return h('span', { class: 'dsh-delta ' + cls }, `${d > 0 ? '▲' : d < 0 ? '▼' : '•'} ${Math.abs(d).toString().replace('.', ',')} п.п.`);
    }
    if (!prev) return h('span', { class: 'dsh-delta flat' }, cur ? 'нет базы' : '—');
    const p = Math.round(((cur - prev) / prev) * 1000) / 10;
    const cls = p === 0 ? 'flat' : ((p > 0) !== inverse ? 'up' : 'down');
    return h('span', { class: 'dsh-delta ' + cls }, `${p > 0 ? '▲' : p < 0 ? '▼' : '•'} ${pct1(Math.abs(p))}`);
}

// -----------------------------------------------------------------------------
// PAINT
// -----------------------------------------------------------------------------
function paint(d) {
    clear(refs.body);
    const c = d.current || {};
    const p = d.previous || {};
    const r = d.range || {};
    refs.sub.textContent = `${todaySubtitle()} · период ${ddmmyy(r.from)} – ${ddmmyy(r.to)} · сравнение с ${ddmmyy(r.prev_from)} – ${ddmmyy(r.prev_to)}`;
    // REPORT_ACCESS_V1 — роль без «Отчётов»: сервер прислал сводку без денег.
    if (d.finance === false) return paintWithoutMoney(d);

    const spark = (key) => (d.series || []).map((x) => x[key]);
    const returningShare = c.patients ? (c.returning_patients / c.patients) * 100 : 0;
    const returningPrev = p.patients ? (p.returning_patients / p.patients) * 100 : 0;
    const debt = Number(d.outstanding_amount) || 0;

    // 1 — ключевые показатели
    refs.body.appendChild(h('div', { class: 'dsh-kpis' },
        kpi('Выручка (поступления)', fmtShort(c.revenue), 'сум', delta(c.revenue, p.revenue),
            `пред.: ${fmtShort(p.revenue)}`, spark('revenue'), go('reports-hub')),
        kpi('Средний чек', fmtNum(c.avg_check), 'сум', delta(c.avg_check, p.avg_check),
            `${fmtNum(c.paid_invoices)} оплаченных счетов`),
        kpi('Пациентов обслужено', fmtNum(c.patients), '', delta(c.patients, p.patients),
            `визитов: ${fmtNum(c.visits)}`, spark('visits'), go('patients')),
        kpi('Новые пациенты', fmtNum(c.new_patients), '', delta(c.new_patients, p.new_patients),
            `повторные: ${pct1(returningShare)} (${delta(returningShare, returningPrev, { pp: true }).textContent})`),
        kpi('Конверсия CRM', pct1(c.crm_conversion || 0), '', delta(c.crm_conversion || 0, p.crm_conversion || 0, { pp: true }),
            `пришли ${fmtNum(c.crm_came)} из ${fmtNum(c.crm_total)} заявок`, null, go('crm')),
        kpi('Дебиторская задолженность', fmtShort(debt), 'сум', null,
            `${fmtNum(d.outstanding_count)} неоплаченных счетов`, null, go('cashier-head'), 'warn')));

    // 2 — динамика
    refs.body.appendChild(h('div', { class: 'dsh-row dsh-row--wide' },
        card('Выручка и визиты по дням', trendChart(d.series || []),
            h('div', { class: 'dsh-legend-inline' },
                h('span', null, h('i', { class: 'sq' }), 'выручка'),
                h('span', null, h('i', { class: 'ln' }), 'визиты'))),
        card('Структура оказанных услуг', groupBlock(d.by_group || [], c.produced),
            h('span', { class: 'dsh-muted' }, fmtShort(c.produced) + ' сум'))));

    // 3 — структура
    refs.body.appendChild(h('div', { class: 'dsh-row dsh-row--3' },
        card('Способы оплаты', methodsBlock(d.methods || [])),
        card('Пациенты', patientsBlock(c, p, d)),
        card('Дебиторка по возрасту', agingBlock(d.aging || {}, debt), null, go('cashier-head'))));

    // 4 — врачи и услуги
    refs.body.appendChild(h('div', { class: 'dsh-row dsh-row--wide' },
        card('Врачи: вклад за период', doctorsTable(d.doctors || [])),
        card('Топ услуг', servicesTable(d.top_services || []))));

    // 5 — операционное состояние сейчас
    refs.body.appendChild(card('Операционное состояние — сейчас', opsBlock(d.operations || {})));
}

// REPORT_ACCESS_V1 — дашборд роли без раздела «Отчёты». Сервер не прислал ни
// выручки, ни долгов, ни вклада врачей (report-access.js): здесь только то, что
// пришло, — пациенты, визиты, заявки и «Операционное состояние — сейчас».
function paintWithoutMoney(d) {
    const c = d.current || {};
    const p = d.previous || {};
    const spark = (key) => (d.series || []).map((x) => x[key]);
    const returningShare = c.patients ? (c.returning_patients / c.patients) * 100 : 0;
    const returningPrev = p.patients ? (p.returning_patients / p.patients) * 100 : 0;

    refs.body.appendChild(h('div', { class: 'dsh-kpis' },
        kpi('Пациентов обслужено', fmtNum(c.patients), '', delta(c.patients, p.patients),
            `визитов: ${fmtNum(c.visits)}`, spark('visits'), go('patients')),
        kpi('Новые пациенты', fmtNum(c.new_patients), '', delta(c.new_patients, p.new_patients),
            `повторные: ${pct1(returningShare)} (${delta(returningShare, returningPrev, { pp: true }).textContent})`),
        kpi('Конверсия CRM', pct1(c.crm_conversion || 0), '', delta(c.crm_conversion || 0, p.crm_conversion || 0, { pp: true }),
            `пришли ${fmtNum(c.crm_came)} из ${fmtNum(c.crm_total)} заявок`, null, go('crm'))));

    refs.body.appendChild(h('div', { class: 'dsh-row dsh-row--wide' },
        card('Операционное состояние — сейчас', opsBlock(d.operations || {})),
        card('Пациенты', patientsBlock(c, p, d))));

    refs.body.appendChild(h('p', { class: 'dsh-muted', style: { fontSize: '12.5px', margin: '4px 2px' } },
        'Денежные показатели — поступления, долги, вклад врачей — видны тем, кому выдан раздел «Отчёты».'));
}

function card(title, body, aside, onClick) {
    return h('section', { class: 'dsh-card' },
        h('header', { class: 'dsh-card__head' },
            h('h3', null, title),
            h('span', { class: 'grow' }),
            aside || null,
            onClick ? h('button', { type: 'button', class: 'dsh-more', onclick: onClick }, 'Открыть →') : null),
        body);
}

function kpi(label, value, unit, deltaEl, meta, spark, onClick, tone) {
    return h('div', { class: 'dsh-kpi' + (onClick ? ' is-link' : '') + (tone ? ' is-' + tone : ''), onclick: onClick || undefined },
        h('div', { class: 'dsh-kpi__label' }, label),
        h('div', { class: 'dsh-kpi__row' },
            h('div', { class: 'dsh-kpi__value num' }, value, unit ? h('small', null, ' ' + unit) : null),
            deltaEl || null),
        h('div', { class: 'dsh-kpi__foot' },
            h('span', { class: 'dsh-kpi__meta' }, meta || ''),
            spark && spark.length > 1 ? h('span', { class: 'dsh-kpi__spark' }, Spark(spark, { w: 84, h: 26 })) : null));
}

// Столбики — выручка, линия — визиты (своя шкала справа). Подсказка по дню — title.
function trendChart(series) {
    if (!series.length) return h('div', { class: 'dsh-empty' }, 'Нет данных за период');
    const W = 760, H = 230, L = 52, Rr = 40, T = 14, B = 30;
    const iw = W - L - Rr, ih = H - T - B;
    const maxR = niceMax(Math.max(...series.map((x) => x.revenue), 1));
    const maxV = niceMax(Math.max(...series.map((x) => x.visits), 1));
    const bw = iw / series.length;
    const yR = (v) => T + ih - (v / maxR) * ih;
    const yV = (v) => T + ih - (v / maxV) * ih;
    let grid = '';
    for (let i = 0; i <= 4; i++) {
        const y = T + (ih / 4) * i;
        grid += `<line x1="${L}" x2="${W - Rr}" y1="${y}" y2="${y}" class="dsh-grid"/>` +
            `<text x="${L - 8}" y="${y + 3.5}" class="dsh-ax dsh-ax--l">${fmtShort(maxR * (1 - i / 4))}</text>` +
            `<text x="${W - Rr + 8}" y="${y + 3.5}" class="dsh-ax dsh-ax--r">${Math.round(maxV * (1 - i / 4))}</text>`;
    }
    const every = Math.ceil(series.length / 15);
    let bars = '', labels = '';
    series.forEach((x, i) => {
        const x0 = L + i * bw;
        const bh = T + ih - yR(x.revenue);
        bars += `<g><title>${wd(x.date)}, ${ddmm(x.date)}: выручка ${fmtNum(x.revenue)} сум · визитов ${x.visits}</title>` +
            `<rect x="${x0 + bw * 0.2}" y="${yR(x.revenue)}" width="${Math.max(bw * 0.6, 1)}" height="${bh}" rx="2" class="dsh-bar"/>` +
            `<rect x="${x0}" y="${T}" width="${bw}" height="${ih}" fill="transparent"/></g>`;
        if (i % every === 0 || i === series.length - 1) labels += `<text x="${x0 + bw / 2}" y="${H - 10}" class="dsh-ax">${ddmm(x.date)}</text>`;
    });
    const line = series.map((x, i) => `${i ? 'L' : 'M'} ${L + i * bw + bw / 2} ${yV(x.visits)}`).join(' ');
    const dots = series.length <= 31 ? series.map((x, i) => `<circle cx="${L + i * bw + bw / 2}" cy="${yV(x.visits)}" r="2.5" class="dsh-dot"/>`).join('') : '';
    const wrap = h('div', { class: 'dsh-chart' });
    wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMid meet">${grid}${bars}<path d="${line}" class="dsh-line"/>${dots}${labels}</svg>`;
    const sum = series.reduce((a, x) => a + x.revenue, 0);
    const worked = series.filter((x) => x.revenue > 0);
    const best = series.reduce((a, x) => (x.revenue > a.revenue ? x : a), series[0]);
    return h('div', null, wrap,
        h('div', { class: 'dsh-facts' },
            fact('Итого', fmtShort(sum) + ' сум'),
            fact('В среднем за рабочий день', fmtShort(worked.length ? sum / worked.length : 0) + ' сум'),
            fact('Лучший день', best.revenue ? `${ddmm(best.date)} · ${fmtShort(best.revenue)}` : '—'),
            fact('Рабочих дней', String(worked.length))));
}
function niceMax(v) {
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
}
const fact = (l, v) => h('div', null, h('span', null, l), h('b', null, v));

function groupBlock(groups, total) {
    if (!groups.length || !total) return h('div', { class: 'dsh-empty' }, 'За период услуг нет');
    return h('div', { class: 'dsh-bars' }, ...groups.map((g) => h('div', { class: 'dsh-hbar' },
        h('div', { class: 'dsh-hbar__top' },
            h('span', null, g.name),
            h('span', { class: 'num' }, h('b', null, fmtShort(g.amount)), ' · ', pct1(g.amount / total * 100), ' ', delta(g.amount, g.prev_amount))),
        h('div', { class: 'dsh-hbar__track' }, h('span', { style: { width: (g.amount / groups[0].amount * 100) + '%' } })))));
}

const METHOD_COLORS = ['var(--primary-700)', 'var(--primary-500)', 'var(--primary-300)', 'var(--primary-200)', 'var(--ink-300)'];
function methodsBlock(methods) {
    const total = methods.reduce((a, x) => a + x.amount, 0);
    if (!total) return h('div', { class: 'dsh-empty' }, 'Оплат за период нет');
    return h('div', null,
        h('div', { class: 'dsh-stack' }, ...methods.map((x, i) => h('span', {
            style: { width: (x.amount / total * 100) + '%', background: METHOD_COLORS[i % METHOD_COLORS.length] }, title: x.label }))),
        h('table', { class: 'dsh-tbl' }, h('tbody', null, ...methods.map((x, i) => h('tr', null,
            h('td', null, h('i', { class: 'dsh-sw', style: { background: METHOD_COLORS[i % METHOD_COLORS.length] } }), x.label),
            h('td', { class: 'r num' }, fmtShort(x.amount)),
            h('td', { class: 'r num dsh-muted' }, pct1(x.amount / total * 100)),
            h('td', { class: 'r num dsh-muted' }, fmtNum(x.count) + ' опл.'))))));
}

function patientsBlock(c, p, d) {
    const total = c.patients || 0;
    const nw = c.new_patients || 0;
    const ret = c.returning_patients || 0;
    const refShare = total ? (d.referred_patients || 0) / total * 100 : 0;
    return h('div', null,
        h('div', { class: 'dsh-stack' },
            h('span', { style: { width: (total ? nw / total * 100 : 0) + '%', background: 'var(--primary-600)' }, title: 'новые' }),
            h('span', { style: { width: (total ? ret / total * 100 : 0) + '%', background: 'var(--primary-200)' }, title: 'повторные' })),
        h('table', { class: 'dsh-tbl' }, h('tbody', null,
            h('tr', null, h('td', null, h('i', { class: 'dsh-sw', style: { background: 'var(--primary-600)' } }), 'Новые'),
                h('td', { class: 'r num' }, fmtNum(nw)), h('td', { class: 'r' }, delta(nw, p.new_patients))),
            h('tr', null, h('td', null, h('i', { class: 'dsh-sw', style: { background: 'var(--primary-200)' } }), 'Повторные'),
                h('td', { class: 'r num' }, fmtNum(ret)), h('td', { class: 'r' }, delta(ret, p.returning_patients))),
            h('tr', null, h('td', null, 'По направлению врачей'),
                h('td', { class: 'r num' }, fmtNum(d.referred_patients || 0)), h('td', { class: 'r dsh-muted num' }, pct1(refShare))),
            h('tr', null, h('td', null, 'Заведено новых карт'),
                h('td', { class: 'r num' }, fmtNum(c.registered)), h('td', { class: 'r' }, delta(c.registered, p.registered))))),
        (d.referral_sources || []).length ? h('div', { class: 'dsh-sub' },
            h('div', { class: 'dsh-sub__t' }, 'Чаще всего направляют'),
            ...(d.referral_sources || []).slice(0, 3).map((x) => h('div', { class: 'dsh-sub__r' }, h('span', null, x.name), h('b', { class: 'num' }, fmtNum(x.patients))))) : null);
}

function agingBlock(a, total) {
    const rows = [['до 7 дней', a.d7, 'var(--primary-300)'], ['8–30 дней', a.d30, 'var(--primary-500)'],
        ['31–90 дней', a.d90, 'var(--warn-500, #f59e0b)'], ['старше 90 дней', a.older, 'var(--crit-700, #b42318)']];
    const sum = rows.reduce((s, x) => s + (x[1] || 0), 0) || total;
    if (!sum) return h('div', { class: 'dsh-empty' }, 'Долгов нет');
    return h('div', null,
        h('div', { class: 'dsh-stack' }, ...rows.map(([l, v, col]) => h('span', { style: { width: ((v || 0) / sum * 100) + '%', background: col }, title: l }))),
        h('table', { class: 'dsh-tbl' }, h('tbody', null, ...rows.map(([l, v, col]) => h('tr', null,
            h('td', null, h('i', { class: 'dsh-sw', style: { background: col } }), l),
            h('td', { class: 'r num' }, fmtShort(v || 0)),
            h('td', { class: 'r num dsh-muted' }, pct1((v || 0) / sum * 100)))))),
        h('div', { class: 'dsh-total' }, h('span', null, 'Всего к получению'), h('b', { class: 'num' }, fmtNum(total) + ' сум')));
}

function doctorsTable(rows) {
    if (!rows.length) return h('div', { class: 'dsh-empty' }, 'За период нет приёмов');
    const max = Math.max(...rows.map((x) => x.amount), 1);
    return h('table', { class: 'dsh-tbl dsh-tbl--full' },
        h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Врач'), h('th', { class: 'r' }, 'Пациенты'),
            h('th', { class: 'r' }, 'Услуги'), h('th', { class: 'r' }, 'Оказано, сум'), h('th', { class: 'r' }, 'Доля'))),
        h('tbody', null, ...rows.map((x, i) => h('tr', null,
            h('td', { class: 'dsh-muted num' }, String(i + 1)),
            h('td', null, h('div', { class: 'dsh-strong' }, x.name), x.specialty ? h('div', { class: 'dsh-muted' }, x.specialty) : null),
            h('td', { class: 'r num' }, fmtNum(x.patients)),
            h('td', { class: 'r num' }, fmtNum(x.services)),
            h('td', { class: 'r num' }, h('div', null, fmtNum(x.amount)),
                h('div', { class: 'dsh-minibar' }, h('span', { style: { width: (x.amount / max * 100) + '%' } }))),
            h('td', { class: 'r num' }, pct1(x.share))))));
}

function servicesTable(rows) {
    if (!rows.length) return h('div', { class: 'dsh-empty' }, 'За период услуг нет');
    return h('table', { class: 'dsh-tbl dsh-tbl--full' },
        h('thead', null, h('tr', null, h('th', null, 'Услуга'), h('th', { class: 'r' }, 'Кол-во'), h('th', { class: 'r' }, 'Сумма'))),
        h('tbody', null, ...rows.map((x) => h('tr', null,
            h('td', null, h('div', { class: 'dsh-strong dsh-ellipsis', title: x.name }, x.name)),
            h('td', { class: 'r num' }, fmtNum(x.count)),
            h('td', { class: 'r num' }, fmtShort(x.amount))))));
}

function opsBlock(o) {
    const occ = o.beds_total ? Math.round(o.beds_occupied / o.beds_total * 100) : 0;
    // REPORT_ACCESS_V1 — раздел роли не выдан: пункт остаётся надписью, не кнопкой.
    const item = (icon, label, value, sub, route, tone) => {
        const open = go(route);
        return h(open ? 'button' : 'div', {
        ...(open ? { type: 'button', onclick: open } : {}),
        class: 'dsh-op' + (tone ? ' is-' + tone : '') },
        h('span', { class: 'dsh-op__ico' }, Icon(icon, { size: 16 })),
        h('span', { class: 'dsh-op__txt' }, h('span', null, label), h('b', { class: 'num' }, value), sub ? h('small', null, sub) : null));
    };
    return h('div', { class: 'dsh-ops' },
        item('Bed', 'Загрузка стационара', occ + '%', `${o.beds_occupied} из ${o.beds_total} коек · на лечении ${o.admissions_active}`, 'beds'),
        item('Flask', 'Анализы в работе', fmtNum(o.lab_pending), 'ждут результата', 'labs', o.lab_pending ? 'info' : null),
        item('Msg', 'Непрочитанные сообщения', fmtNum(o.chat_unread), 'чат с пациентами', 'telegram-chat', o.chat_unread ? 'warn' : null),
        item('Headset', 'Заявки CRM в работе', fmtNum(o.crm_open), 'ждут звонка / записи', 'crm', o.crm_open ? 'info' : null),
        item('Pill', 'Мало на складе', fmtNum(o.low_stock), 'позиций ниже минимума', 'inventory', o.low_stock ? 'warn' : null));
}
