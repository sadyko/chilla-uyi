// WEBSITE_ADMIN_V1 (W2 Task 7) — «Заявки с сайта»: входящие обращения с
// публичного сайта (website_requests) — инбокс с фильтрами, карточкой заявки,
// заметками сотрудников и конверсией в CRM-лид.
//
// Данные — ТОЛЬКО через supabase.rpc(): website_requests не зарегистрирована
// в schema-registry, как и остальные website_* таблицы (см. website-settings.js)
// — RLS-обход через supabase.from() закрыт нарочно, а не забыт.
//
// W2-R2 — «Ответственный» выбирается из `assignable` ([{id, full_name}]),
// который websiteRequestsList теперь отдаёт вместе со строками: список
// сотрудников тоже не в schema-registry, поэтому supabase.from('users') здесь
// недоступен, а /api/users — админский маршрут, не для этой роли.

import { supabase } from '../../supabase.js';
import { h, Icon, PageHead, clear, toast, field, Tag } from '../ui.js';
import { canEdit } from '../permissions.js';
import { tr } from '../i18n.js';   // toast()/textContent минуют tr() внутри h() — переводим сами
import { TYPE_RU, STATUS_RU, CRM_STATUS_RU } from '../website-labels.js';

const PERM = 'website';

// Порядок ровно как в CHECK(type IN (...)) миграции 083 и в брифе задачи;
// сами ярлыки — из общего словаря website-labels.js (W4), чтобы фильтр и
// теги в строке/карточке заявки не могли разойтись между собой.
const TYPES = [['', 'Все'], ...Object.entries(TYPE_RU)];
const STATUSES = [['', 'Все'], ...Object.entries(STATUS_RU)];
const STATUS_KIND = { new: 'info', in_progress: 'warn', done: 'ok', spam: 'off' };

// Кнопки в карточке заявки — куда можно перевести заявку руками. «Новая» не
// входит: заявка не возвращается в очередь кнопкой, только создаётся такой.
const STATUS_ACTIONS = [
    ['in_progress', 'В работу'],
    ['done', 'Обработана'],
    ['spam', 'Спам'],
];

const PREF_TIME_RU = { morning: 'Утро', afternoon: 'День', evening: 'Вечер' };

const PERIODS = [
    ['today', 'Сегодня'],
    ['7', '7 дней'],
    ['30', '30 дней'],
    ['all', 'Все'],
];

const state = {
    period: 'all',
    type: '',
    status: '',
    q: '',
    limit: 50,
    offset: 0,
    rows: [],
    total: 0,
    assignable: [],
};

const refs = { root: null, body: null };

async function rpc(name, args = {}) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message || tr('Не удалось выполнить запрос.'));
    return data;
}

const readOnly = () => !canEdit(PERM);

const pad = (n) => String(n).padStart(2, '0');
function ymdLocal(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
// Период считается по created_at, календарными сутками по местному времени —
// тот же приём, что и period-фильтр в CRM (public/js/admin/views/crm.js).
function periodRange(key) {
    if (key === 'all') return { from: null, to: null };
    const to = ymdLocal(new Date());
    const from = new Date();
    from.setDate(from.getDate() - (key === 'today' ? 0 : Number(key) - 1));
    return { from: ymdLocal(from), to };
}
function fmtShort(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '—';
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtFull(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '—';
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------
export async function renderWebsiteRequests(container, ctx = {}) {
    clear(container);
    state.rows = [];
    state.total = 0;
    state.assignable = [];
    state.offset = 0;

    refs.root = h('div', { class: 'fade-in' });
    container.appendChild(refs.root);

    refs.root.appendChild(PageHead({
        title: 'Заявки с сайта',
        subtitle: 'Обращения с публичного сайта клиники: записи, вопросы и запросы на звонок. Возьмите заявку в работу, оставьте заметку и переведите в CRM при необходимости.',
        // WEBSITE_ADMIN_V1 (W3 Task 4) — та же кнопка, что и в website-settings.js:
        // «Отчёт по сайту» не получил своего пункта меню, вход только отсюда и оттуда.
        right: h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => ctx.onNavigate && ctx.onNavigate('website-report') },
            Icon('Chart', { size: 14 }), ' ', 'Отчёт сайта'),
    }));

    refs.root.appendChild(filterBar());

    refs.body = h('div');
    refs.root.appendChild(refs.body);

    await load(true);
}

function filterBar() {
    const periodSel = h('select', {
        onchange: (e) => { state.period = e.target.value; reload(); },
    }, ...PERIODS.map(([k, l]) => h('option', { value: k, selected: state.period === k }, l)));

    const typeSel = h('select', {
        onchange: (e) => { state.type = e.target.value; reload(); },
    }, ...TYPES.map(([k, l]) => h('option', { value: k, selected: state.type === k }, l)));

    const statusSel = h('select', {
        onchange: (e) => { state.status = e.target.value; reload(); },
    }, ...STATUSES.map(([k, l]) => h('option', { value: k, selected: state.status === k }, l)));

    // Свой дебаунс в 300 мс — плейсхолдер намеренно без слов «поиск»/«search»,
    // чтобы не попасть под центральный 500-мсекундный дебаунс всех «поисковых»
    // input'ов из ui.js (SEARCH_DEBOUNCE_V1): список заявок короткий, и 300 мс
    // здесь отзывчивее, как и просит бриф задачи.
    let searchTimer = null;
    const searchInp = h('input', {
        type: 'text', placeholder: 'Имя или телефон…', value: state.q,
        style: { minWidth: '220px' },
        oninput: (e) => {
            const val = e.target.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => { state.q = val; reload(); }, 300);
        },
    });

    return h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'row', style: { gap: '12px', flexWrap: 'wrap', padding: '14px 16px' } },
            field('Период', periodSel),
            field('Тип', typeSel),
            field('Статус', statusSel),
            field('Поиск', searchInp),
        ));
}

function reload() { state.offset = 0; load(true); }

async function load(reset) {
    clear(refs.body);
    refs.body.appendChild(h('div', { class: 'muted', style: { padding: '24px' } }, 'Загрузка…'));

    const { from, to } = periodRange(state.period);
    const args = {
        from: from || undefined, to: to || undefined,
        type: state.type || undefined,
        status: state.status || undefined,
        q: state.q || undefined,
        limit: state.limit, offset: state.offset,
    };

    let out;
    try {
        out = await rpc('website_requests_list', args);
    } catch (e) {
        clear(refs.body);
        refs.body.appendChild(h('div', { class: 'empty' }, 'Не удалось загрузить заявки.', ' ' + (e.message || e)));
        return;
    }

    const fresh = (out && out.rows) || [];
    state.rows = reset ? fresh : state.rows.concat(fresh);
    state.total = (out && out.total) || 0;
    state.assignable = (out && out.assignable) || [];

    paintList();
}

function paintList() {
    clear(refs.body);
    if (!state.rows.length) {
        refs.body.appendChild(h('div', { class: 'empty', style: { padding: '48px 24px', textAlign: 'center' } },
            h('div', { style: { fontWeight: '600', color: 'var(--ink-900)', marginBottom: '4px' } }, 'Заявок нет'),
            h('div', { class: 'muted' }, 'Обращений с сайта по этим фильтрам не найдено.')));
        return;
    }

    const tbody = h('tbody');
    for (const r of state.rows) tbody.appendChild(row(r));

    refs.body.appendChild(h('div', { class: 'card' }, h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Дата'), h('th', null, 'Тип'), h('th', null, 'Имя'),
                h('th', null, 'Телефон'), h('th', null, 'Услуга'), h('th', null, 'Врач'),
                h('th', null, 'Статус'), h('th', null, 'Ответственный'))),
            tbody))));

    if (state.rows.length < state.total) {
        const moreBtn = h('button', { class: 'btn btn-outline', style: { marginTop: '12px' }, type: 'button' }, 'Показать ещё');
        moreBtn.addEventListener('click', async () => {
            state.offset += state.limit;
            moreBtn.disabled = true;
            moreBtn.textContent = tr('Загрузка…');
            await load(false);
        });
        refs.body.appendChild(moreBtn);
    }
}

function row(r) {
    const statusTags = [Tag(STATUS_RU[r.status] || r.status, { kind: STATUS_KIND[r.status] || '' })];
    if (r.crm_status) statusTags.push(Tag('CRM: ' + tr(CRM_STATUS_RU[r.crm_status] || r.crm_status), { kind: 'teal' }));

    const phoneCell = h('td', { class: 'num' }, r.phone
        ? h('span', {
            style: { cursor: 'pointer' }, title: tr('Копировать'),
            onclick: (ev) => {
                ev.stopPropagation();
                navigator.clipboard.writeText(r.phone).then(() => toast(tr('Скопировано')));
            },
        }, r.phone)
        : '—');

    return h('tr', { style: { cursor: 'pointer' }, onclick: () => openModal(r) },
        h('td', null, fmtShort(r.created_at)),
        h('td', null, Tag(TYPE_RU[r.type] || r.type, {})),
        h('td', { class: 'cell-strong' }, r.full_name || '—'),
        phoneCell,
        h('td', null, r.service_name || h('span', { class: 'muted' }, '—')),
        h('td', null, r.doctor_name || h('span', { class: 'muted' }, '—')),
        h('td', null, h('span', { class: 'row', style: { gap: '4px' } }, ...statusTags)),
        h('td', null, r.assigned_name || '—'));
}

function infoRow(label, value) {
    return h('div', { class: 'row', style: { gap: '8px', fontSize: '13px', padding: '3px 0', alignItems: 'baseline' } },
        h('span', { class: 'muted', style: { minWidth: '150px', flex: 'none' } }, label, ':'),
        h('span', null, value));
}
function infoBlock(label, value) {
    return h('div', { style: { margin: '8px 0' } },
        h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '2px' } }, label, ':'),
        h('div', { style: { whiteSpace: 'pre-wrap', fontSize: '13px' } }, value));
}

// ---------------------------------------------------------------------------
// Карточка заявки
// ---------------------------------------------------------------------------
function openModal(row0) {
    const r = { ...row0 };   // локальная копия — правится по мере действий, без перезапроса всего списка
    const overlay = h('div', { class: 'modal' });
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const bodyEl = h('div', { class: 'modal-body' });
    overlay.appendChild(h('div', { class: 'modal-card', style: { width: '560px', maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 60px)', display: 'flex', flexDirection: 'column' } },
        h('header', { class: 'modal-head' },
            h('h2', null, 'Заявка', ' #' + r.id),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        bodyEl,
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn btn-outline', type: 'button', onclick: close }, 'Закрыть')),
    ));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);

    // Действие прошло на сервере → правим и локальную копию, и строку в уже
    // отрисованном списке, потом перерисовываем и список, и карточку разом:
    // список не перезагружается заново (нет лишнего запроса), а модалка не
    // закрывается — сотрудник продолжает работать с той же заявкой.
    function applyLocally(patch) {
        Object.assign(r, patch);
        const idx = state.rows.findIndex((x) => x.id === r.id);
        if (idx >= 0) state.rows[idx] = { ...state.rows[idx], ...patch };
        paintList();
        paintModal();
    }

    // localPatch — что применить к r/state.rows/перерисовке; по умолчанию то
    // же, что ушло на сервер (patch). Разделены, потому что не всякое поле,
    // которое видно локально (имя ответственного, отформатированная строка
    // заметки), совпадает с тем, что реально шлётся в RPC (id/note как есть).
    async function doUpdate(patch, successMsg, busyEl, localPatch) {
        if (busyEl) busyEl.disabled = true;
        try {
            await rpc('website_request_update', { id: r.id, ...patch });
            applyLocally(localPatch || patch);
            if (successMsg) toast(tr(successMsg));
        } catch (e) {
            toast(tr('Не удалось сохранить.') + ' ' + (e.message || e), 'fail');
            if (busyEl) busyEl.disabled = false;
        }
    }

    function paintModal() {
        clear(bodyEl);
        const editable = !readOnly();

        bodyEl.appendChild(h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', marginBottom: '12px' } },
            Tag(TYPE_RU[r.type] || r.type, {}),
            Tag(STATUS_RU[r.status] || r.status, { kind: STATUS_KIND[r.status] || '' }),
            r.crm_status ? Tag('CRM: ' + tr(CRM_STATUS_RU[r.crm_status] || r.crm_status), { kind: 'teal' }) : null,
        ));

        bodyEl.appendChild(infoRow('Имя', r.full_name || '—'));
        bodyEl.appendChild(infoRow('Телефон', r.phone || '—'));
        if (r.email) bodyEl.appendChild(infoRow('Email', r.email));
        if (r.message) bodyEl.appendChild(infoBlock('Сообщение', r.message));
        if (r.service_name) bodyEl.appendChild(infoRow('Услуга', r.service_name));
        if (r.doctor_name) bodyEl.appendChild(infoRow('Врач', r.doctor_name));
        if (r.preferred_date || r.preferred_time) {
            const parts = [];
            if (r.preferred_date) parts.push(String(r.preferred_date).slice(0, 10).split('-').reverse().join('.'));
            if (r.preferred_time) parts.push(tr(PREF_TIME_RU[r.preferred_time] || r.preferred_time));
            bodyEl.appendChild(infoRow('Желаемое время', parts.join(', ')));
        }
        if (r.locale) bodyEl.appendChild(infoRow('Язык', String(r.locale).toUpperCase()));
        if (r.page) bodyEl.appendChild(infoRow('Страница', r.page));
        bodyEl.appendChild(infoRow('Создана', fmtFull(r.created_at)));
        bodyEl.appendChild(infoRow('Обновлена', fmtFull(r.updated_at)));

        // Ответственный — сохраняется отдельной кнопкой, а не сразу по onchange:
        // так же нарочно, как заметка ниже, — сотрудник может передумать, не
        // отправив запрос заявки не глядя.
        if (editable) {
            const assignSel = h('select', null,
                h('option', { value: '', selected: !r.assigned_to }, '— не назначен —'),
                ...state.assignable.map((u) => h('option', { value: String(u.id), selected: String(r.assigned_to) === String(u.id) }, u.full_name)));
            const saveAssignBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, 'Сохранить');
            saveAssignBtn.addEventListener('click', async () => {
                const val = assignSel.value ? Number(assignSel.value) : null;
                const assignedUser = state.assignable.find((u) => String(u.id) === assignSel.value);
                // Имя берём из уже загрученного assignable — сервер отдаёт только id,
                // а строка списка (paintList) показывает assigned_name; без него
                // «Ответственный» в таблице оставался бы старым до перезагрузки.
                await doUpdate({ assigned_to: val }, 'Сохранено', saveAssignBtn,
                    { assigned_to: val, assigned_name: assignedUser ? assignedUser.full_name : null });
            });
            bodyEl.appendChild(field('Ответственный', h('div', { class: 'row', style: { gap: '8px' } }, assignSel, saveAssignBtn)));
        } else {
            bodyEl.appendChild(infoRow('Ответственный', r.assigned_name || '—'));
        }

        // История заметок — только растёт (staff_notes конкатенируется на
        // сервере), поэтому здесь просто показываем текущий текст как есть.
        bodyEl.appendChild(h('div', { style: { fontWeight: '700', fontSize: '13px', margin: '14px 0 4px' } }, 'Заметки сотрудников'));
        bodyEl.appendChild(h('div', {
            class: 'muted', style: {
                whiteSpace: 'pre-wrap', fontSize: '12.5px', padding: '10px 12px',
                background: 'var(--ink-25, #f8fafa)', borderRadius: '8px', minHeight: '20px',
            },
        }, r.staff_notes ? r.staff_notes.trim() : tr('Заметок пока нет.')));

        if (!editable) return;   // ниже — только действия редактора (viewer их не видит вовсе)

        const noteTa = h('textarea', { rows: '3', placeholder: 'Новая заметка…', style: { width: '100%', boxSizing: 'border-box', marginTop: '8px' } });
        const addNoteBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button', style: { marginTop: '6px' } }, 'Добавить заметку');
        addNoteBtn.addEventListener('click', async () => {
            const note = noteTa.value.trim();
            if (!note) return;
            // Сервер (websiteRequestUpdate) конкатенирует staff_notes сам и
            // возвращает только { ok: true } — RPC не отдаёт обновлённый текст.
            // Раньше applyLocally({ note }) клал бесполезный ключ `note` на r и
            // не трогал r.staff_notes, поэтому новая заметка появлялась только
            // после перезагрузки. Формируем строку ТЕМ ЖЕ форматом, что и
            // сервер (см. websiteRequestUpdate: 'YYYY-MM-DD HH:MM' по часам
            // клиники), и дописываем её локально сразу. EASYMED_REVIEW
            // website-admin-5 — местное время, не toISOString() (тот давал UTC).
            const now = new Date();
            const stamp = `${ymdLocal(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
            const me = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
            const actor = me.full_name || me.username || 'system';
            const line = `[${stamp} ${actor}] ${note}\n`;
            await doUpdate({ note }, 'Заметка добавлена', addNoteBtn, { staff_notes: (r.staff_notes || '') + line });
        });
        bodyEl.appendChild(noteTa);
        bodyEl.appendChild(addNoteBtn);

        bodyEl.appendChild(h('div', { style: { fontWeight: '700', fontSize: '13px', margin: '16px 0 6px' } }, 'Статус'));
        const statusRow = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } });
        for (const [key, label] of STATUS_ACTIONS) {
            const isCurrent = r.status === key;
            const btn = h('button', {
                class: 'btn btn-sm ' + (isCurrent ? 'btn-primary' : 'btn-outline'), type: 'button',
                disabled: isCurrent ? true : null,
            }, label);
            if (!isCurrent) btn.addEventListener('click', () => doUpdate({ status: key }, 'Статус обновлён', btn));
            statusRow.appendChild(btn);
        }
        bodyEl.appendChild(statusRow);

        // «Создать лид в CRM» — у любой заявки, у которой ещё нет своего лида. Обычная
        // запись на приём получает лид сама при приёме; contact/callback ведут в воронку
        // CRM только когда оператор так решит. EASYMED_REVIEW website-admin-6 — запись на
        // приём, которую приём заявки счёл спамом, лежит без лида, и перевести её в CRM
        // можно только отсюда.
        if (r.crm_request_id == null) {
            const convertBtn = h('button', { class: 'btn btn-primary', type: 'button', style: { marginTop: '16px' } },
                Icon('ArrowRight', { size: 14 }), ' ', 'Создать лид в CRM');
            convertBtn.addEventListener('click', async () => {
                convertBtn.disabled = true;
                try {
                    const out = await rpc('website_request_to_crm', { id: r.id });
                    toast(tr('Лид создан в CRM') + ' #' + out.crm_request_id);
                    applyLocally({ crm_request_id: out.crm_request_id, crm_status: 'in_process' });
                } catch (e) {
                    toast(tr('Не удалось создать лид.') + ' ' + (e.message || e), 'fail');
                    convertBtn.disabled = false;
                }
            });
            bodyEl.appendChild(convertBtn);
        } else if (r.crm_request_id != null) {
            bodyEl.appendChild(h('div', { class: 'muted', style: { marginTop: '12px', fontSize: '12px' } },
                'Уже переведена в CRM-лид', ' #' + r.crm_request_id));
        }
    }

    paintModal();
}
