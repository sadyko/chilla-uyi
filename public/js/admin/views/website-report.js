// WEBSITE_ADMIN_V1 (W3 Task 4) — «Отчёт по сайту»: единая страница-отчёт для
// экрана «Веб-сайт» (посещаемость, воронка заявок и их судьба в CRM), поверх
// RPC website_report({from,to}) (задача W3-3, server/services/rpc/website-report.js).
//
// У страницы НЕТ своего пункта в боковом меню — единственный вход: кнопка
// «Отчёт сайта» на website-settings.js и website-requests.js (обе зовут
// ctx.onNavigate('website-report')). permissions.js гейтит маршрут тем же
// ключом 'website', что и оба соседних экрана; доступ уровня viewer уже
// достаточен — страница только читает.
//
// Графики — САМОДОСТАТОЧНЫЕ помощники в этом файле, НЕ импорт из
// views/reports-hub.js (тот файл держит другая задача, трогать нельзя).
// Внешний вид намеренно списан с «Отчёта владельца» в reports-hub.js —
// тот же бордер-карточка/tabular-nums для KPI-плиток, тот же 3-колоночный
// grid для баров, тот же inline-SVG для линии (viewBox 0 0 1600 220,
// preserveAspectRatio none, 2px путь + заливка opacity .08, 3 гридлайна) —
// чтобы страница выглядела частью того же продукта, а не поделкой рядом.
//
// Время. website_report читает диапазон КАК ЕСТЬ в UTC (см. заголовок самого
// RPC-модуля: сайт пишет свой "день"/"час" литеральной UTC-датой, в отличие
// от ЕРП-отчётов, которые переводят всё через local time). Пресеты периода
// здесь поэтому считают тоже в UTC, а не местным временем браузера — иначе
// «Сегодня» на этой странице показывало бы не тот же день, что RPC реально
// вернул. Метка «(время в UTC)» рядом с пикером — явное предупреждение,
// чтобы «сегодня 23:50» не выглядело багом.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, field } from '../ui.js';
import { tr } from '../i18n.js';   // текстовые узлы внутри h() и так переводятся; здесь — для строк, склеенных до h()
import { TYPE_RU as TYPE_RU_SHARED, STATUS_RU, CRM_STATUS_RU } from '../website-labels.js';
// REPORT_REQUESTS_TABLE_V1 — выгрузка «Все заявки» в Excel тем же помощником,
// что и у списочных разделов: свой формат файла здесь означал бы второй
// экспорт с другим видом ячеек в том же продукте.
import { exportRowsToExcel } from './section-import-export.js?v=fin2';

const PRESETS = [
    ['today', 'Сегодня'],
    ['7', '7 дней'],
    ['30', '30 дней'],
    ['month', 'Этот месяц'],
];

// Ярлыки статусов заявок и исходов CRM — те же словари, что и в
// website-requests.js (W4: вынесены в общий website-labels.js). Тип заявки —
// ЕДИНСТВЕННОЕ намеренное расхождение: бриф задачи просит здесь именно
// «Запись на приём» (не короткое «Запись» из инбокса) — переопределяем
// appointment локально поверх общего словаря, остальные два типа берём как
// есть, чтобы они не могли разойтись молча при будущей правке одного файла.
const TYPE_RU = { ...TYPE_RU_SHARED, appointment: 'Запись на приём' };
const DEVICE_RU = { mobile: 'Телефон', desktop: 'Компьютер' };

const state = {
    preset: '30',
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

// «День» сайта — литеральная UTC-дата, взятая ровно тем же способом, что и на
// сервере (website-report.js::utcToday/addUtcDays): new Date().toISOString(),
// а не local time браузера сотрудника.
function utcToday() { return new Date().toISOString().slice(0, 10); }
function addUtcDays(day, delta) {
    return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function presetRange(preset) {
    const to = utcToday();
    if (preset === 'today') return { from: to, to };
    if (preset === '7') return { from: addUtcDays(to, -6), to };
    if (preset === 'month') return { from: to.slice(0, 8) + '01', to };
    return { from: addUtcDays(to, -29), to };   // '30' — тоже значение по умолчанию, как и на сервере (resolveRange)
}
// 'YYYY-MM-DD' -> 'ДД.ММ' для подписей по оси X линейного графика.
function shortDay(day) { return day.slice(8, 10) + '.' + day.slice(5, 7); }

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------
export async function renderWebsiteReport(container, ctx = {}) {
    clear(container);
    const range = presetRange('30');
    state.preset = '30';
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
        title: 'Отчёт по сайту',
        subtitle: 'Посещаемость, заявки на сайте и их судьба в CRM — по публичному сайту клиники за выбранный период.',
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
            h('span', { class: 'muted', style: { fontSize: '11px' } }, '(время в UTC)'),
        ));
}

async function load() {
    state.loading = true;
    state.error = null;
    paint();   // отрисовать активный пресет/даты и «Загрузка…» сразу, не дожидаясь ответа

    let out;
    try {
        out = await rpc('website_report', { from: state.from || undefined, to: state.to || undefined });
    } catch (e) {
        state.loading = false;
        state.data = null;
        state.error = e.message || String(e);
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
        bodyEl.appendChild(h('div', { class: 'empty', style: { padding: '30px' } },
            'Не удалось загрузить данные.', ' ' + state.error));
        return;
    }
    if (!state.data) return;
    renderReport(bodyEl, state.data);
}

// ---------------------------------------------------------------------------
// Секции отчёта
// ---------------------------------------------------------------------------
function renderReport(el, d) {
    // «Везде пусто» — единое сообщение вместо шести нулевых плиток и пустых
    // карточек. top_pages/sources/devices — самые надёжные индикаторы того,
    // что на сайт вообще кто-то заходил (kpis.sessions мог бы быть 0, даже
    // если счётчики почему-то не сошлись, но пустые разбивки — надёжнее).
    const totalZero = d.kpis.sessions === 0 && d.kpis.pageviews === 0 && d.kpis.requests === 0
        && d.top_pages.length === 0 && d.sources.length === 0 && d.devices.length === 0;
    if (totalZero) {
        el.appendChild(h('div', { class: 'empty', style: { padding: '56px 24px', textAlign: 'center' } },
            h('div', { style: { fontWeight: '600', color: 'var(--ink-900)', marginBottom: '4px' } }, 'Пока нет данных'),
            h('div', { class: 'muted' }, 'Пока нет данных — статистика появится после первых посещений сайта.')));
        return;
    }

    const num = (n) => Number(n || 0).toLocaleString('ru-RU');
    el.appendChild(h('div', {
        style: { display: 'grid', gap: '14px', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', marginBottom: '16px' },
    },
        kpiTile('Посетители', num(d.kpis.visitors)),
        kpiTile('Сессии', num(d.kpis.sessions)),
        kpiTile('Просмотры', num(d.kpis.pageviews)),
        kpiTile('Заявки', num(d.kpis.requests)),
        kpiTile('Заявки на приём', num(d.kpis.appointment_requests)),
        kpiTile('Конверсия', d.kpis.conversion_pct + '%'),
    ));

    el.appendChild(sectionCard('Посещения по дням', 'Chart',
        lineChart(d.by_day.map((r) => ({ label: shortDay(r.day), value: r.sessions })))));
    el.appendChild(sectionCard('Заявки по дням', 'Mail',
        lineChart(d.by_day.map((r) => ({ label: shortDay(r.day), value: r.requests })))));

    const grid = h('div', { style: { display: 'grid', gap: '14px', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' } });
    el.appendChild(grid);

    if (d.top_pages.length) grid.appendChild(sectionCard('Популярные страницы', 'Doc',
        barsRows(d.top_pages.map((r) => ({ label: r.path, value: r.views })))));
    // DOCTOR_VIEWS_V1 — чьи карточки открывают чаще. Стоит сразу за
    // «Популярными страницами»: это тот же трафик, только свёрнутый с путей
    // (/uz/doctors/<слаг>) на людей — по путям такое читать нельзя, один врач
    // разложен по трём языкам, а слаг — не имя.
    if ((d.top_doctors || []).length) grid.appendChild(sectionCard('Популярные врачи', 'Stethoscope',
        barsRows(d.top_doctors.map((r) => ({ label: r.name, value: r.views })))));
    if (d.sources.length) grid.appendChild(sectionCard('Источники', 'Globe',
        barsRows(d.sources.map((r) => ({ label: r.source === 'direct' ? tr('Прямые заходы') : (r.source || '—'), value: r.sessions })))));
    if (d.devices.length) grid.appendChild(sectionCard('Устройства', 'Phone',
        barsRows(d.devices.map((r) => ({ label: DEVICE_RU[r.device] ? tr(DEVICE_RU[r.device]) : (r.device || '—'), value: r.sessions })))));
    if (d.request_types.length) grid.appendChild(sectionCard('Типы заявок', 'Msg',
        barsRows(d.request_types.map((r) => ({ label: TYPE_RU[r.type] ? tr(TYPE_RU[r.type]) : r.type, value: r.count })))));
    if (d.request_statuses.length) grid.appendChild(sectionCard('Статусы заявок', 'Check',
        barsRows(d.request_statuses.map((r) => ({ label: STATUS_RU[r.status] ? tr(STATUS_RU[r.status]) : r.status, value: r.count })))));
    if (d.crm_outcomes.length) grid.appendChild(sectionCard('Судьба заявок в CRM', 'Headset',
        barsRows(d.crm_outcomes.map((r) => ({ label: CRM_STATUS_RU[r.status] ? tr(CRM_STATUS_RU[r.status]) : r.status, value: r.count })))));

    // «Пиковые часы» и «Дни недели» убраны по просьбе владельца (2026-09-19):
    // на местных объёмах обе гистограммы почти всегда пусты и только занимают
    // экран. Сервер по-прежнему отдаёт peak_hours/peak_weekdays — вернуть
    // любую карточку можно одним appendChild, данные под ними живы.

    el.appendChild(requestsCard());
}

// ---------------------------------------------------------------------------
// REPORT_REQUESTS_TABLE_V1 — «Все заявки» под разбивками.
//
// Та же выборка, что и в инбоксе заявок (website_requests_list), но здесь —
// срез за период отчёта: первые 10 строк, «Показать ещё» догружает дальше,
// «Excel» выгружает ВЕСЬ период (не только показанное). Отдельного RPC не
// заводим: у списка уже есть from/to/limit/offset, а второй источник правды
// о заявках разошёлся бы с инбоксом при первой же правке.
// utc_days: инбокс считает дни по часам клиники, а этот отчёт — в UTC (см.
// шапку файла): без флага ночная заявка попала бы в «Все заявки» не того дня,
// что в KPI «Заявки» и «Заявки по дням» (EASYMED_REVIEW website-admin-4).
// ---------------------------------------------------------------------------
const REQ_PAGE = 10;
const REQ_EXPORT_CHUNK = 200;    // потолок limit на сервере (websiteRequestsList)
const REQ_EXPORT_MAX = 5000;     // страховка от бесконечного цикла на кривом total
const reqState = { rows: [], total: 0, offset: 0 };

const fmtDt = (iso) => String(iso || '').replace('T', ' ').slice(0, 16);

function requestsCard() {
    reqState.rows = [];
    reqState.total = 0;
    reqState.offset = 0;

    const countEl = h('span', { class: 'muted', style: { fontWeight: '400', marginLeft: '6px' } });
    const bodyEl = h('div');
    const exportBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' },
        Icon('Download', { size: 14 }), ' Excel');
    exportBtn.addEventListener('click', () => exportRequests(exportBtn));

    const card = h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' },
            h('h3', null, Icon('Mail', { size: 16 }), ' ', 'Все заявки', countEl),
            h('span', { class: 'grow' }),
            exportBtn),
        h('div', { style: { padding: '4px 16px 16px' } }, bodyEl));

    loadRequestsPage(bodyEl, countEl);
    return card;
}

async function loadRequestsPage(bodyEl, countEl) {
    if (reqState.offset === 0) {
        clear(bodyEl);
        bodyEl.appendChild(h('div', { class: 'muted', style: { padding: '12px 0' } }, 'Загрузка…'));
    }
    let out;
    try {
        out = await rpc('website_requests_list', {
            from: state.from || undefined, to: state.to || undefined, utc_days: true,
            limit: REQ_PAGE, offset: reqState.offset,
        });
    } catch (e) {
        clear(bodyEl);
        bodyEl.appendChild(h('div', { class: 'empty' }, 'Не удалось загрузить заявки.', ' ' + (e.message || e)));
        return;
    }
    reqState.rows = reqState.rows.concat((out && out.rows) || []);
    reqState.total = (out && out.total) || 0;
    countEl.textContent = reqState.total ? `(${reqState.total})` : '';
    paintRequests(bodyEl, countEl);
}

function paintRequests(bodyEl, countEl) {
    clear(bodyEl);
    if (!reqState.rows.length) {
        bodyEl.appendChild(h('div', { class: 'muted', style: { padding: '12px 0' } },
            'Заявок за выбранный период нет.'));
        return;
    }

    const tbody = h('tbody', null, ...reqState.rows.map((r) => h('tr', null,
        h('td', { class: 'num' }, fmtDt(r.created_at)),
        h('td', null, TYPE_RU[r.type] ? tr(TYPE_RU[r.type]) : (r.type || '—')),
        h('td', { class: 'cell-strong' }, r.full_name || '—'),
        h('td', { class: 'num' }, r.phone || '—'),
        h('td', null, r.service_name || h('span', { class: 'muted' }, '—')),
        h('td', null, r.doctor_name || h('span', { class: 'muted' }, '—')),
        h('td', null, STATUS_RU[r.status] ? tr(STATUS_RU[r.status]) : (r.status || '—')))));

    bodyEl.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Дата'), h('th', null, 'Тип'), h('th', null, 'Имя'),
                h('th', null, 'Телефон'), h('th', null, 'Услуга'), h('th', null, 'Врач'),
                h('th', null, 'Статус'))),
            tbody)));

    if (reqState.rows.length < reqState.total) {
        const moreBtn = h('button', { class: 'btn btn-outline btn-sm', style: { marginTop: '10px' }, type: 'button' },
            'Показать ещё');
        moreBtn.addEventListener('click', () => {
            reqState.offset += REQ_PAGE;
            moreBtn.disabled = true;
            moreBtn.textContent = tr('Загрузка…');
            loadRequestsPage(bodyEl, countEl);
        });
        bodyEl.appendChild(moreBtn);
    }
}

// Excel уносит ВЕСЬ период постранично (limit на сервере зажат в 200), а не
// только догруженное на экран: «выгрузи заявки за месяц» не должно требовать
// пятидесяти нажатий «Показать ещё» перед экспортом.
async function exportRequests(btn) {
    btn.disabled = true;
    btn.textContent = tr('Выгрузка…');
    try {
        const all = [];
        let total = Infinity;
        while (all.length < total && all.length < REQ_EXPORT_MAX) {
            const out = await rpc('website_requests_list', {
                from: state.from || undefined, to: state.to || undefined, utc_days: true,
                limit: REQ_EXPORT_CHUNK, offset: all.length,
            });
            const got = (out && out.rows) || [];
            total = (out && out.total) || 0;
            if (!got.length) break;
            all.push(...got);
        }
        const label = (dict, v) => (dict[v] ? tr(dict[v]) : (v || ''));
        await exportRowsToExcel({
            filenameStem: 'website_requests',
            sheetName: 'Заявки',
            rows: all.map((r) => ({
                created_at: fmtDt(r.created_at),
                type: label(TYPE_RU, r.type),
                full_name: r.full_name || '',
                phone: r.phone || '',
                service_name: r.service_name || '',
                doctor_name: r.doctor_name || '',
                status: label(STATUS_RU, r.status),
                crm_status: label(CRM_STATUS_RU, r.crm_status),
                assigned_name: r.assigned_name || '',
                message: r.message || '',
            })),
            columns: [
                { key: 'created_at', label: 'Дата' },
                { key: 'type', label: 'Тип' },
                { key: 'full_name', label: 'Имя' },
                { key: 'phone', label: 'Телефон' },
                { key: 'service_name', label: 'Услуга' },
                { key: 'doctor_name', label: 'Врач' },
                { key: 'status', label: 'Статус' },
                { key: 'crm_status', label: 'CRM' },
                { key: 'assigned_name', label: 'Ответственный' },
                { key: 'message', label: 'Сообщение' },
            ],
        });
    } catch (e) {
        console.error('[website-report] export failed:', e);
    } finally {
        btn.disabled = false;
        btn.textContent = '';
        btn.appendChild(Icon('Download', { size: 14 }));
        btn.appendChild(document.createTextNode(' Excel'));
    }
}

// ---------------------------------------------------------------------------
// Самодостаточные графические примитивы (НЕ импорт из reports-hub.js)
// ---------------------------------------------------------------------------
function sectionCard(title, iconName, bodyEl) {
    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-header' }, h('h3', null, Icon(iconName, { size: 16 }), ' ', title)),
        h('div', { style: { padding: '4px 16px 16px' } }, bodyEl));
}

// KPI-плитка: карточка с рамкой, крупная цифра 24px/800 tabular-nums, приглушённый ярлык.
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

// Горизонтальные бары: 3-колоночный grid — ярлык (minmax(110px,1fr)) / трек
// (2fr, закрашенная часть — цветной span) / значение с долей от суммы.
function barsRows(items) {
    if (!items.length) return h('div', { class: 'muted', style: { padding: '10px 4px' } }, 'Нет данных.');
    const max = Math.max(...items.map((i) => i.value), 1);
    const sum = items.reduce((s, i) => s + i.value, 0);
    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
        ...items.map((it) => {
            const pctW = Math.max(1, Math.round(it.value / max * 100));
            const share = sum > 0 ? Math.round(it.value / sum * 100) : 0;
            return h('div', {
                style: { display: 'grid', gridTemplateColumns: 'minmax(110px, 1fr) 2fr auto', alignItems: 'center', gap: '10px', padding: '4px 4px' },
                title: it.label + ': ' + it.value.toLocaleString('ru-RU') + (sum > 0 ? ' · ' + share + '%' : ''),
            },
                h('span', { style: { fontSize: '12.5px', color: 'var(--ink-800)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, it.label),
                h('span', { style: { display: 'block', height: '14px', background: 'var(--ink-50, #f3f5f7)', borderRadius: '4px', overflow: 'hidden' } },
                    h('span', { style: { display: 'block', height: '100%', width: pctW + '%', background: 'var(--primary-600, #355c7d)', borderRadius: '0 4px 4px 0' } })),
                h('span', { class: 'num', style: { fontSize: '12px', color: 'var(--ink-800)', fontVariantNumeric: 'tabular-nums' } },
                    it.value.toLocaleString('ru-RU') + (sum > 0 ? '  · ' + share + '%' : '')));
        }));
}

// Однострочный линейный график: SVG viewBox 0 0 1600 220, preserveAspectRatio
// none (растягивается на всю ширину карточки без искажения по высоте — CSS
// height задан отдельно), 2px путь + заливка под ним opacity .08, 3 гридлайна
// (0/50/100%). Подписи по X — только первая/средняя/последняя точка, иначе
// 30+ дней подряд налезли бы друг на друга.
function lineChart(points) {
    const W = 1600, H = 220, padL = 10, padR = 50, padT = 18, padB = 26;
    const max = Math.max(...points.map((p) => p.value), 1);
    const iw = W - padL - padR, ih = H - padT - padB;
    const x = (i) => padL + (points.length > 1 ? i / (points.length - 1) : 0.5) * iw;
    const y = (v) => padT + ih - (v / max) * ih;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.width = '100%';
    svg.style.display = 'block';
    svg.style.height = 'clamp(160px, 20vh, 220px)';
    const add = (tag, attrs, text) => {
        const node = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        if (text != null) node.textContent = text;
        svg.appendChild(node);
        return node;
    };
    for (const fr of [0, 0.5, 1]) {
        const gy = padT + ih - fr * ih;
        add('line', { x1: padL, y1: gy, x2: padL + iw, y2: gy, stroke: 'var(--ink-100, #e8ecef)', 'stroke-width': '1' });
        add('text', { x: padL + iw + 4, y: gy + 3, 'font-size': '9', fill: 'var(--ink-400, #8a97a0)' },
            fr === 0 ? '0' : Math.round(max * fr).toLocaleString('ru-RU'));
    }
    const coords = points.map((p, i) => [x(i), y(p.value)]);
    if (coords.length) {
        add('path', {
            d: 'M' + coords.map((c) => c[0] + ',' + c[1]).join(' L') + ` L${padL + iw},${padT + ih} L${padL},${padT + ih} Z`,
            fill: 'var(--primary-600, #355c7d)', opacity: '0.08',
        });
        add('path', {
            d: 'M' + coords.map((c) => c[0] + ',' + c[1]).join(' L'),
            fill: 'none', stroke: 'var(--primary-600, #355c7d)', 'stroke-width': '2',
            'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        });
        const labelIdx = new Set(points.length <= 1 ? [0] : [0, Math.floor((points.length - 1) / 2), points.length - 1]);
        for (const i of labelIdx) {
            add('text', {
                x: coords[i][0], y: H - 6, 'font-size': '9.5',
                'text-anchor': i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle',
                fill: 'var(--ink-500, #55636d)',
            }, points[i].label);
        }
        const last = points[points.length - 1];
        if (last && last.value > 0) {
            add('text', {
                x: coords[coords.length - 1][0], y: coords[coords.length - 1][1] - 8,
                'font-size': '10', 'font-weight': '700', 'text-anchor': 'end', fill: 'var(--ink-800, #1f2d34)',
            }, last.value.toLocaleString('ru-RU'));
        }
    }
    return svg;
}
