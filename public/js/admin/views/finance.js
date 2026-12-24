// FIN_ROLE_V1 — раздел «Финансы» (меню «Аналитика»): экраны администратора и
// финансиста. Открывает его hasFinRole (permissions.js), а не строка роли. На
// шаге 1 одна вкладка — «Курс доллара», то же окно, что кнопка в шапке кассы.
import { h, Icon, clear, PageHead } from '../ui.js';
import { renderFxPanel } from './fx-window.js?v=fxw1';   // тот же адрес, что у кассы: один модуль, не два

const TABS = [
    { id: 'fx', label: 'Курс доллара', icon: 'Coins', render: (el) => renderFxPanel(el) },
];
let _tab = 'fx';

export async function renderFinance(container) {
    clear(container);
    const bar = h('div', { class: 'proc-tabs' });
    const body = h('div', { class: 'card', style: { padding: '16px' } });
    const paint = async () => {
        clear(bar);
        for (const t of TABS) {
            bar.appendChild(h('button', {
                class: 'proc-tab' + (t.id === _tab ? ' active' : ''), type: 'button', 'data-tab': t.id,
                onclick: () => { _tab = t.id; paint(); },
            }, Icon(t.icon, { size: 14 }), t.label));
        }
        clear(body);
        await (TABS.find((t) => t.id === _tab) || TABS[0]).render(body);
    };
    container.appendChild(h('div', { class: 'fade-in' }, PageHead({ title: 'Финансы' }), bar, body));
    await paint();
}
