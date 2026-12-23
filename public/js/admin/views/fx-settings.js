// FX_RATE_V1 — «Настройки → Курс доллара»: курс OFB на сегодня, последние 31 день,
// ручной курс и выключатель автоматического чтения сайта банка. Только админ
// (сервер проверяет сам: fx_rates_list / fx_rate_set / fx_fetch_now / fx_settings_save).
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { tr } from '../i18n.js';
import { formatRate } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы: один модуль, не два

const SOURCE = { ofb: 'OFB', manual: 'вручную' };
// строки с числами — ключ с {n}, как у bed-bookings.js
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');

export async function openFxSettings() {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body' });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '520px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Coins', { size: 16 }), ' ', 'Курс доллара'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        body,
        h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'))));
    document.body.appendChild(overlay);

    const paint = async () => {
        const { data, error } = await supabase.rpc('fx_rates_list', {});
        clear(body);
        if (error || !data) { body.appendChild(h('div', { class: 'muted' }, (error && error.message) || tr('Не удалось загрузить курс.'))); return; }
        const cur = data.current;
        body.appendChild(h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
            cur ? h('span', null, 'Сегодня: ', h('strong', { class: 'num' }, fmt('{n} сум за $1', { n: formatRate(cur.buy) })),
                ' · ' + tr(SOURCE[cur.source] || cur.source) + (cur.day !== data.today ? ' · ' + fmt('курс от {d}', { d: ru(cur.day) }) : ''))
                : h('span', { style: { color: 'var(--warn-700, #b45309)' } }, 'Курса ещё нет — впишите вручную или обновите.')));
        if (data.settings && data.settings.last_error) {
            body.appendChild(h('div', { style: { fontSize: '12px', color: 'var(--crit-700, #b91c1c)', marginBottom: '10px' } },
                fmt('Последняя попытка: {e}', { e: data.settings.last_error })));
        }
        const auto = h('input', { type: 'checkbox' });
        auto.checked = !!(data.settings && data.settings.auto_fetch);
        auto.addEventListener('change', async () => {
            const want = auto.checked;
            const { error: e } = await supabase.rpc('fx_settings_save', { auto_fetch: want });
            if (e) { auto.checked = !want; toast(e.message || tr('Не сохранилось.'), 'fail'); } else toast(tr('Сохранено'), 'ok');
        });
        body.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', marginBottom: '10px' } },
            auto, 'Получать курс с ofb.uz автоматически'));
        body.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            const { data: r, error: e } = await supabase.rpc('fx_fetch_now', {});
            if (e) toast(e.message || tr('Не получилось.'), 'fail');
            else if (r && r.ok && r.saved === false) toast(fmt('На {d} уже стоит ручной курс — он остался.', { d: ru(r.day) }), 'info');
            else if (r && r.ok) toast(fmt('Курс OFB: {rate} на {d}', { rate: formatRate(r.buy), d: ru(r.day) }), 'ok');
            else toast(fmt('Курс не получен: {e}', { e: (r && r.error) || '' }), 'fail');
            await paint();
        } }, Icon('Refresh', { size: 14 }), ' Обновить сейчас'));

        const dayInp = h('input', { type: 'date', value: data.today, max: data.today });
        const buyInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-buy': '1' });
        body.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', marginTop: '14px' } },
            field('Дата', dayInp), field('Курс покупки', buyInp),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: async (ev) => {
                const me = ev.currentTarget;
                me.disabled = true;
                const { error: e } = await supabase.rpc('fx_rate_set', { day: dayInp.value, buy: buyInp.value });
                if (e) { me.disabled = false; toast(e.message || tr('Не сохранилось.'), 'fail'); return; }
                toast(tr('Курс сохранён'), 'ok');
                await paint();
            } }, 'Сохранить курс')));

        body.appendChild(h('table', { style: { width: '100%', marginTop: '14px', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Покупка', 'Продажа', 'Источник'].map((c) => h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...(data.rows || []).map((r) => h('tr', null,
                h('td', { style: { padding: '6px' } }, ru(r.day)),
                h('td', { class: 'num', style: { padding: '6px' } }, formatRate(r.buy)),
                h('td', { class: 'num', style: { padding: '6px' } }, r.sell ? formatRate(r.sell) : '—'),
                h('td', { style: { padding: '6px' } }, tr(SOURCE[r.source] || r.source) + (r.saved_by_name ? ' · ' + r.saved_by_name : '')))))));
    };
    await paint();
}
