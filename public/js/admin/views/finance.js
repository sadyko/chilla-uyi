// FIN_ROLE_V1 — раздел «Финансы» (меню «Аналитика»): экраны администратора и
// финансиста. Открывает его hasFinRole (permissions.js), а не строка роли. На
// шаге 1 одна вкладка — «Курс доллара», то же окно, что кнопка в шапке кассы.
import { h, Icon, clear, PageHead } from '../ui.js';
import { renderFxPanel } from './fx-window.js?v=fxw1';   // тот же адрес, что у кассы: один модуль, не два
import { renderFinOps, renderFinBalances, renderFinCategories } from './finance-ops.js?v=fin2';   // FIN_LEDGER_V1
import { renderFinShifts } from './finance-shifts.js?v=fin2';   // FIN_SHIFT_V1 — «Сверка смен»
import { renderPayroll } from './finance-payroll.js?v=fin2';   // PAYROLL_V1 — вкладка «Зарплата»
import { renderFinanceReports } from './finance-reports.js?v=fin2';   // FIN_REPORTS_V1

const TABS = [
    // FIN_LEDGER_V1 — операции, остатки денег, статьи
    { id: 'ops', label: 'Операции', icon: 'Wallet', render: (el) => renderFinOps(el) },
    { id: 'balances', label: 'Остатки денег', icon: 'Coins', render: (el) => renderFinBalances(el) },
    { id: 'categories', label: 'Статьи', icon: 'Layers', render: (el) => renderFinCategories(el) },
    { id: 'shifts', label: 'Сверка смен', icon: 'Check', render: (el) => renderFinShifts(el) },   // FIN_SHIFT_V1
    { id: 'payroll', label: 'Зарплата', icon: 'User', render: (el) => renderPayroll(el) },   // PAYROLL_V1 — свой значок, не «Операций»
    { id: 'reports', label: 'Отчёты', icon: 'Chart', render: (el) => renderFinanceReports(el) },   // FIN_REPORTS_V1
    { id: 'fx', label: 'Курс доллара', icon: 'Coins', render: (el) => renderFxPanel(el) },
];
let _tab = 'ops';   // FIN_LEDGER_V1 — раздел открывается на «Операциях»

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
