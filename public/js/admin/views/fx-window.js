// FX_DESK_V1 — окно «Курс доллара»: курс на сегодня и месяц курса по дням, свежие
// дни сверху. Открывается кнопкой в шапке кассы (openFxWindow) и вкладкой
// «Финансы → Курс доллара» (renderFxPanel). Смотрят администратор, финансист и
// кассир; править (ручной курс, «Обновить сейчас», автообновление) могут только
// администратор и финансист. Сервер проверяет сам: fx_rates_month — смотреть,
// fx_rate_set / fx_fetch_now / fx_settings_save — править.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { tr, serverText } from '../i18n.js';
import { formatRate } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы: один модуль, не два
import { finAllowed } from '../permissions.js';

const SOURCE = { ofb: 'OFB', manual: 'вручную' };
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const GREY = 'var(--ink-400, #9aa3ab)';
// строки с числами — ключ с {n}, как у bed-bookings.js
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');
const ddmm = (ymd) => String(ymd || '').slice(8, 10) + '.' + String(ymd || '').slice(5, 7);
const monthLabel = (ym) => tr(MONTHS[Number(ym.slice(5, 7)) - 1]) + ' ' + ym.slice(0, 4);

/** Панель курса в контейнере. Промис — когда первый месяц нарисован. */
export function renderFxPanel(container) {
    // FIN_ROLE_V1 — то же правило, что открывает «Финансы» (с учётом «Смотреть как
    // роль»): администратор, глядящий «как кассир», видит окно кассира. Это только
    // показ — править сервер даёт по самому вошедшему.
    const canEdit = finAllowed();
    const root = h('div', { class: 'fx-panel' });
    container.appendChild(root);
    let todayRow = null;   // курс на сегодня: в ответе за текущий месяц days[0] — сегодня
    // FX_DESK_V1 — ответы приходят не по порядку: банк думает, а человек листает.
    //   seq  — номер последней загрузки: опоздавший ответ (после него начали другую)
    //          не рисуется. Так же dashboard.js держит lastFetchToken.
    //   want — месяц, который человек открыл последним (null — текущий). После
    //          действия панель возвращается туда, а не в месяц, запомненный при
    //          нажатии.
    //   busy — идёт «Обновить сейчас» или «Сохранить курс»: обе кнопки заперты, и
    //          после перерисовки тоже, второе действие не начать.
    let seq = 0;
    let want = null;
    let curMonth = null;   // 'YYYY-MM' сегодняшнего дня — из ответа сервера
    let busy = false;
    let actionBtns = [];   // кнопки действий, что сейчас на экране
    const setBusy = (v) => { busy = v; for (const b of actionBtns) b.disabled = v; };

    const load = async (month) => {
        const m = month && month !== curMonth ? month : null;
        want = m;
        const my = ++seq;
        const { data, error } = await supabase.rpc('fx_rates_month', m ? { month: m } : {});
        if (my !== seq) return;   // пока шёл ответ, открыли другой месяц — рисует та загрузка
        clear(root);
        actionBtns = [];
        if (error || !data) {
            root.appendChild(h('div', { class: 'muted' }, serverText((error && error.message) || 'Не удалось загрузить курс.')));
            return;
        }
        curMonth = String(data.today || '').slice(0, 7);
        if (!data.next_month) todayRow = data.days[0] || null;
        paintToday();
        if (canEdit) paintEditor(data);
        paintMonth(data);
    };

    // После действия: строка «Сегодня» — из текущего месяца, на экране — month
    // (null — текущий). Перелистнул человек, пока читался текущий месяц, — рисует
    // его загрузка.
    const reload = async (month) => {
        if (month) {
            const asked = want;
            const { data } = await supabase.rpc('fx_rates_month', {});
            if (data && !data.next_month) todayRow = data.days[0] || null;
            // Перелистнутый месяц мог уже нарисоваться со старым «Сегодня» — обновить
            // строку на месте (идущая загрузка и так нарисует новый курс).
            refreshToday();
            if (want !== asked) return;
        }
        await load(month);
    };

    let todayEl = null;   // строка «Сегодня» на экране — её можно заменить на месте
    const buildToday = () => {
        const t = todayRow && todayRow.buy != null ? todayRow : null;
        return h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
            t ? h('span', null, 'Сегодня: ', h('strong', { class: 'num' }, fmt('{n} сум за $1', { n: formatRate(t.buy) })),
                ' · ' + tr(SOURCE[t.source] || t.source) + (t.carried_from ? ' · ' + fmt('курс от {d}', { d: ru(t.carried_from) }) : ''))
              : h('span', { style: { color: 'var(--warn-700, #b45309)' } },
                canEdit ? 'Курса ещё нет — впишите вручную или обновите.' : 'Курса ещё нет.'));
    };
    const paintToday = () => { todayEl = buildToday(); root.appendChild(todayEl); };
    // Свежий «Сегодня» вместо прежнего — если строка ещё на экране.
    const refreshToday = () => {
        if (!todayEl || todayEl.parentNode !== root) return;
        const fresh = buildToday();
        root.replaceChild(fresh, todayEl);
        todayEl = fresh;
    };

    const paintEditor = (data) => {
        if (data.settings && data.settings.last_error) {
            root.appendChild(h('div', { style: { fontSize: '12px', color: 'var(--crit-700, #b91c1c)', marginBottom: '10px' } },
                fmt('Последняя попытка: {e}', { e: data.settings.last_error })));
        }
        const auto = h('input', { type: 'checkbox' });
        auto.checked = !!(data.settings && data.settings.auto_fetch);
        auto.addEventListener('change', async () => {
            const on = auto.checked;
            const { error: e } = await supabase.rpc('fx_settings_save', { auto_fetch: on });
            // EASYMED_REVIEW client-i18n-4 — отказ сервера на языке экрана (раньше — как есть, по-русски).
            if (e) { auto.checked = !on; toast(serverText(e.message || 'Не сохранилось.'), 'fail'); } else toast(tr('Сохранено'), 'ok');
        });
        root.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', marginBottom: '10px' } },
            auto, 'Получать курс с ofb.uz автоматически'));
        const refresh = h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => {
            if (busy) return;
            setBusy(true);
            const { data: r, error: e } = await supabase.rpc('fx_fetch_now', {});
            setBusy(false);
            if (e) toast(serverText(e.message || 'Не получилось.'), 'fail');
            else if (r && r.ok && r.saved === false) toast(fmt('На {d} уже стоит ручной курс — он остался.', { d: ru(r.day) }), 'info');
            else if (r && r.ok) toast(fmt('Курс OFB: {rate} на {d}', { rate: formatRate(r.buy), d: ru(r.day) }), 'ok');
            else toast(fmt('Курс не получен: {e}', { e: (r && r.error) || '' }), 'fail');
            await reload(want);   // месяц, на котором человек сейчас
        } }, Icon('Refresh', { size: 14 }), ' Обновить сейчас');
        root.appendChild(refresh);

        const dayInp = h('input', { type: 'date', value: data.today, max: data.today });
        const buyInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-buy': '1' });
        const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: async () => {
            if (busy) return;
            setBusy(true);
            const from = want;
            const day = dayInp.value;
            const { error: e } = await supabase.rpc('fx_rate_set', { day, buy: buyInp.value });
            setBusy(false);
            if (e) { toast(serverText(e.message || 'Не сохранилось.'), 'fail'); return; }
            toast(tr('Курс сохранён'), 'ok');
            // Курс в прошлый месяц — открыть тот месяц. Перелистнул человек за время
            // сохранения — остаться там, где он сейчас.
            const into = day.slice(0, 7) !== curMonth ? day.slice(0, 7) : null;
            await reload(want !== from ? want : into);
        } }, 'Сохранить курс');
        root.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', marginTop: '14px' } },
            field('Дата', dayInp), field('Курс покупки', buyInp), save));
        actionBtns = [refresh, save];
        for (const b of actionBtns) b.disabled = busy;   // действие ещё идёт — и на новом экране кнопки заперты
    };

    const paintMonth = (data) => {
        const nav = (dir, target, label, title) => h('button', {
            class: 'btn btn-ghost btn-sm', type: 'button', 'data-nav': dir, title, disabled: !target,
            onclick: () => { if (target) load(target); },
        }, label);
        root.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px' } },
            nav('prev', data.prev_month, '‹', 'Предыдущий месяц'),
            h('strong', { 'data-month': data.month }, monthLabel(data.month)),
            nav('next', data.next_month, '›', 'Следующий месяц')));
        const cell = { padding: '6px' };
        root.appendChild(h('table', { style: { width: '100%', marginTop: '8px', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Покупка', 'Продажа', 'Источник'].map((c) =>
                h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...data.days.map((r) => {
                const none = r.buy == null;
                return h('tr', { 'data-day': r.day, 'data-carried': r.carried_from ? '1' : null,
                                 style: none || r.carried_from ? { color: GREY } : null },
                    h('td', { style: cell }, ru(r.day)),
                    h('td', { class: 'num', style: cell }, none ? '—' : formatRate(r.buy)),
                    h('td', { class: 'num', style: cell }, r.sell ? formatRate(r.sell) : '—'),
                    // свой день: источник, а у ручного — кто вписал («вручную · <имя>», как
                    // в старом окне); у OFB имени нет (saved_by пуст).
                    h('td', { style: cell }, none ? tr('нет курса')
                        : r.carried_from ? fmt('перенесён с {d}', { d: ddmm(r.carried_from) })
                        : tr(SOURCE[r.source] || r.source) + (r.saved_by_name ? ' · ' + r.saved_by_name : '')));
            }))));
    };

    return load(null);
}

/** То же окно поверх экрана — кнопка «Курс доллара» в шапке кассы. */
export async function openFxWindow() {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body', style: { maxHeight: '70vh', overflowY: 'auto' } });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Coins', { size: 16 }), ' ', 'Курс доллара'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        body,
        h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'))));
    document.body.appendChild(overlay);
    await renderFxPanel(body);
}
