// Cashier — CASHIER_DESIGN_V2. The Касса workspace rebuilt to match the
// production easymed cashier page: teal shift banner (X-отчёт / Внести /
// Изъять / Закрыть смену), 7 KPI tiles, and the «Приём оплат» invoice list
// with status chips, search, payment + cancel actions and Excel export.
// A Head-cashier overview lives below (unchanged from CASHIER_LOCAL_V1).
//
// All money math is server-side (server/services/rpc/cashier.js + billing.js):
//   open_cash_shift / close_cash_shift / cash_shift_summary
//   cash_move        — «Внести» / «Изъять» drawer movements
//   shift_report     — X-отчёт / внутренний отчёт / история смены
//   cashier_invoices — the invoice list + chip aggregates, joined server-side
//   record_payment   — stamps payments.shift_id from the cashier's open shift
//   void_invoice     — отмена счёта (только без принятых денег; возвраты — follow-up)
// DEPOSIT_V1 — депозиты ПОРТИРОВАНЫ: чип «ДЕПОЗИТЫ» показывает предоплаты,
// заведённые регистратурой и ждущие приёма. Приём пишет строку в ящик смены
// (rpc/deposits.js), выручкой депозит не становится.

import { supabase } from '../../supabase.js';
import { tr, serverText } from '../i18n.js';
// USD_PAY_V1_I18N — строки с числами: ключ с {n}, как у bed-bookings.js и license-guard.js.
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
// EASYMED_REVIEW client-i18n-2 — то же, но {слот} — элемент (жирное имя, сумма): фраза
// переводится целиком, а не кусками вокруг <strong>. Порядок слов — из перевода.
const fmtEls = (key, vars) => tr(key).split(/(\{\w+\})/).filter(Boolean)
    .map((p) => { const m = /^\{(\w+)\}$/.exec(p); return m ? vars[m[1]] : document.createTextNode(p); });
// Отказ сервера после «Не удалось …: » — переведённый (serverText), а не как пришёл.
const errOf = (e) => serverText((e && e.message) || String(e));
import { h, Icon, clear, toast, Tag, StatusTag, Avatar, field, fmtDateTime, initials, avColor } from '../ui.js';
import { printableSheet } from './doc-settings.js?v=fin2';
import { moneyField as moneyfy, moneyFieldValue as moneyVal } from '../../shared/money-field.js?v=mf1';   // MONEY_INPUT_V2
import { moneyReceived } from '../../shared/cashier-print.js?v=cp1';   // CASHIER_NO_UNPAID_PRINT_V1
import { depositChipAgg, CHIP_NOTE } from './deposit-chip.js?v=dc1';               // DEPOSIT_VISIBLE_V1
import { performersByItem, ticketByItemFrom, groupItemsByTicket, groupTotal, ticketsFor, applyPaidByTicket } from './receipt-print.js?v=fin2';   // INVOICE_QUEUE_V1 — тот же сбор талонов, что у чека   // CASH_CHECK_PRINT_V1 — бланк «Кассовый чек» из Настройки → Документы

// WALLET_CAP_V1 — потолок списания с депозита; правило общее с тестами и с
// сервером, который тот же предел проверяет ещё раз (billing.js).
import { clampWalletAmount, walletCap, METHOD_RU } from '../../shared/payment-methods.js?v=wc1';
import { parseRate, parseUsd, usdValue, payPlan, formatUsd, formatRate, usdPaymentsNote } from '../../shared/fx.js?v=fx1';   // USD_PAY_V1
import { openFxWindow } from './fx-window.js?v=fin2';   // FX_DESK_V1 — тот же адрес, что у «Финансы»: один модуль, не два
import { searchTokens, searchOrTerms } from '../patient-search.js?v=ps3';   // CASH_DEPOSIT_V1 — тот же поиск пациента, что у списка пациентов

// METHOD_RU_WALLET_V1 — подписи способов оплаты — общие (shared/payment-methods.js, импорт
// выше): своя копия здесь не знала 'wallet', и оплата с депозита шла на чек, в историю
// и в колонку «Оплата» словом «wallet». Общий словарь — тот же, плюс «Кошелёк».
// DEPOSIT_METHOD_BY_CASHIER_V1 — у ДЕПОЗИТА три способа, а не четыре: их берут
// у окошка. METHOD_RU шире, потому что описывает ещё и старые платежи, где
// «Перевод» встречается. Живёт на уровне модуля — окно приёма (ниже) вне
// paintDeposits, и держать словарь внутри значило бы прятать его от окна.
const DEP_METHODS = [['cash', 'Наличные'], ['card', 'Карта'], ['acquiring', 'Эквайринг']];

// CASH_CHECK_PRINT_V1 — после приёма оплаты сразу печатаем кассовый чек
// (вариант «Кассовый чек» из Настройки → Документы) и дублируем на нём БЛОК
// НОМЕРОВ ОЧЕРЕДИ пациента: чек выдают то на регистратуре, то в кассе — с
// номерами на чеке пациенту удобно в любом случае. issue_queue_numbers
// идемпотентен, так что повторная печать не выдаёт новых номеров.
// Best-effort: сбой печати никогда не блокирует принятую оплату.
// RECEIPT_PATIENT_ID_V1 — «14.03.1984 · 42 г.» одной строкой. Возраст берём на
// момент печати; пустая/битая дата не должна печатать «NaN г.».
const GENDER_RU = { male: 'Мужской', female: 'Женский', other: '—' };
function fmtDobAge(iso) {
    if (!iso) return '';
    const d = new Date(String(iso).slice(0, 10));
    if (Number.isNaN(d.getTime())) return '';
    const t = new Date();
    let age = t.getFullYear() - d.getFullYear();
    const m = t.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && t.getDate() < d.getDate())) age--;
    const date = d.toLocaleDateString('ru-RU');
    return (age >= 0 && age < 130) ? `${date} · ${age} г.` : date;
}

// USD_PAY_V1 — payNote: строка про доллары («Получено $100 по курсу …») вместо названия способа.
// RECEIPT_PAID_DEBT_V1 — paidAmt — сколько по счёту принято ВСЕГО (с этой оплатой): меньше
// суммы счёта — на чеках принятое и «Остаток долга» (applyPaidByTicket), иначе как раньше.
async function printFiscalCheck(inv, paidAmt, method, payNote = '') {
    try {
        const { data: items } = await supabase.from('invoice_items')
            .select('id, description, quantity, unit_price, total').eq('invoice_id', inv.id);
        const itemIds = (items || []).map(i => i.id);
        let queue = [];
        let perfByItem = {};   // RECEIPT_DOB_PERFORMER_V1
        let ticketByItem = new Map();   // RECEIPT_PER_TICKET_V1
        if (itemIds.length) {
            const { data: vsRows } = await supabase.from('visit_services')
                // DOCTOR_ROOM_ON_TICKET_V1 — кабинет врача для талона на чеке.
                .select('id, invoice_item_id, queue_key, queue_no, services(name), doctor_id(full_name, specialty, role, rooms(name))')
                .in('invoice_item_id', itemIds);
            // RECEIPT_DOB_PERFORMER_V1 — тот же запрос отдаёт и исполнителя.
            perfByItem = performersByItem(vsRows);
            const ids = (vsRows || []).map(r => r.id);
            if (ids.length) {
                const { data: tickets, error: qErr } = await supabase.rpc('issue_queue_numbers', { p_ids: ids });
                if (!qErr) {
                    // DOCTOR_ROOM_ON_TICKET_V1 — здесь лежала СВОЯ копия сборки
                    // талонов, совпадавшая с ticketsFor() до запятой. Кабинет
                    // пришлось бы добавлять в оба места, и одно из них однажды
                    // отстало бы — молча, потому что талон и так печатается.
                    queue = ticketsFor(vsRows, tickets);
                    ticketByItem = ticketByItemFrom(vsRows, tickets);
                }
            }
        }
        const u = (window.easymed && window.easymed.state && window.easymed.state.user) || {};
        // RECEIPT_PER_SERVICE_V1 — отдельный чек на КАЖДУЮ услугу, каждый на
        // своей странице: на 58-мм ленте термопринтер режет по границе
        // страницы, поэтому получается по чеку на услугу с отрезом между ними.
        // Деньги делятся по услуге (см. splitDiscount): сумма чеков сходится с
        // итогом счёта. Общий блок пациента/кассира/даты одинаков на всех.
        const head = {
            date: new Date().toLocaleString('ru-RU').slice(0, 17),
            patientName: inv.patient_name || '—',
            mrn: inv.mrn || '',
            // RECEIPT_PATIENT_ID_V1 — по чеку сверяют пациента в лаборатории.
            // Возраст СЧИТАЕТСЯ при печати, а не хранится: иначе чек, выданный
            // год назад, называл бы неверный возраст.
            dob: fmtDobAge(inv.date_of_birth),
            sex: GENDER_RU[String(inv.gender || '').toLowerCase()] || '',
            cashier: u.full_name || u.username || '',
            method: METHOD_RU[method] || method, payMethod: METHOD_RU[method] || method,
        };
        const list = items || [];
        // RECEIPT_PER_TICKET_V1 — чеков столько, сколько ТАЛОНОВ. Восемнадцать
        // анализов имеют один талон (одно окно забора) и печатаются одним чеком;
        // приём у врача и УЗИ у другого — своими.
        const groups = groupItemsByTicket(list, ticketByItem);
        // Скидка счёта раскидывается по ЧЕКАМ пропорционально их сумме, с
        // корректировкой остатка на последнем — чтобы сумма скидок по чекам в
        // точности равнялась скидке счёта (без потерянной копейки).
        const discShares = splitDiscount(groups.map(g => ({ unit_price: groupTotal(g), quantity: 1 })),
                                         Number(inv.discount_amount) || 0);
        const perTicket = groups.map((g, i) => {
            const sub = groupTotal(g);
            const disc = discShares[i];
            return {
                ...head,
                // USD_PAY_V1 — строка про доллары печатается ОДИН раз, на первом чеке:
                // на каждом талоне она повторяла бы одну и ту же выдачу денег.
                ...(i === 0 && payNote ? { payMethod: payNote } : {}),
                // Номер чека = номер счёта · порядковый, чтобы каждый чек был
                // различим, но прослеживался к своему счёту.
                docNo: (inv.invoice_number || String(inv.id)) + '-' + (i + 1),
                items: g.items.map(it => ({ name: it.description || 'Услуга', qty: it.quantity,
                                            price: it.unit_price, ...(perfByItem[it.id] || {}) })),
                subtotal: sub,
                discount: disc,
                total: sub - disc,
                paid: sub - disc,   // оплачено = к оплате по этому талону (долг — ниже)
                // Талон у чека ровно один — он и есть причина, по которой чек отдельный.
                queue: g.ticket ? [{ service: '', label: g.ticket.label, number: g.ticket.number, key: g.ticket.key, room: g.ticket.room || '' }] : [],
            };
        });
        // RECEIPT_PAID_DEBT_V1 — частичная оплата или долг: на чеке принятое, а не сумма чека.
        applyPaidByTicket(perTicket, paidAmt, inv);
        printableSheet({ type: 'fiscal', idLine: inv.invoice_number || String(inv.id),
            dataList: perTicket.length ? perTicket : [{ ...head, ...(payNote ? { payMethod: payNote } : {}), docNo: inv.invoice_number || String(inv.id),
                items: [], subtotal: inv.subtotal, discount: inv.discount_amount, total: inv.total_amount, paid: paidAmt, queue }] });
    } catch (e) { console.warn('[cashier] check print:', e && e.message); }
}

// FIN_SHIFT_V1 — «Статья» движения кассы — статья «Финансов» (till_categories:
// активные, отмеченные для «Внести» / «Изъять»). Список грузится, когда кассир
// открывает кассу; окно берёт то, что уже пришло. Пока не пришло — прежние
// тексты: сервер сам найдёт статью по тексту (till-map). «Зарплата / аванс»
// убрана: зарплату и аванс выдают в «Финансах», не из кассы.
const CASH_IN_ARTICLES = [
    'Возврат подотчётных средств', 'Спонсорская помощь', 'Продажа ТМЦ / имущества',
    'Аренда помещений', 'Поступление от партнёра', 'Прочее',
];
const CASH_OUT_ARTICLES = [
    'Хозяйственные расходы', 'Закуп медикаментов', 'Коммунальные платежи',
    'Аренда', 'Транспорт', 'Канцелярия', 'Инкассация', 'Трансфер в казначейство', 'Прочее',
];
let tillCats = null;   // { in: [{id, name, internal}], out: [...] } | null
function loadTillCategories() {
    return Promise.resolve(supabase.rpc('till_categories', {})).then(({ data, error } = {}) => {
        if (!error && data && Array.isArray(data.in) && Array.isArray(data.out)) tillCats = data;
        return tillCats;
    }).catch(() => tillCats);
}
export const __test_tillCategories = { load: loadTillCategories, set: (v) => { tillCats = v; } };


// MONEY_INPUT_V2 — moneyfy/moneyVal переехали в shared/money-field.js: та же
// обёртка понадобилась карточке пациента, а копия разошлась бы с оригиналом.

const RU_M_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const RU_M_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// RECEIPT_PER_SERVICE_V1 — раскидать скидку счёта по услугам пропорционально
// их сумме. Остаток от округления добавляется к последней ненулевой доле, так
// что сумма долей ТОЧНО равна скидке счёта — иначе чеки не сошлись бы со счётом
// на копейку.
function splitDiscount(items, discount) {
    const shares = items.map(() => 0);
    const d = Math.round(Number(discount) || 0);
    if (d <= 0 || !items.length) return shares;
    const totals = items.map(it => (Number(it.unit_price) || 0) * (Number(it.quantity) || 1));
    const sum = totals.reduce((a, b) => a + b, 0);
    if (sum <= 0) return shares;
    let acc = 0, lastNonZero = -1;
    for (let i = 0; i < items.length; i++) {
        shares[i] = Math.round(d * totals[i] / sum);
        acc += shares[i];
        if (totals[i] > 0) lastNonZero = i;
    }
    if (lastNonZero >= 0) shares[lastNonZero] += d - acc;   // остаток на последнюю оплачиваемую строку
    return shares;
}

// USD_PAY_V1 — «Печать чека» по уже оплаченному счёту. Ответа сервера об оплате у
// перепечатки нет, поэтому строка про доллары собирается из записанных платежей.
async function reprintCheck(inv) {
    let note = '';
    try {
        const { data } = await supabase.from('payments')
            .select('method, amount, usd_amount, fx_rate, change_uzs').eq('invoice_id', inv.id);
        note = usdPaymentsNote(data, METHOD_RU);
    } catch (e) { /* без строки про доллары чек остаётся прежним */ }
    return printFiscalCheck(inv, inv.paid_amount, (inv.methods || '').split(',')[0] || 'cash', note);
}

function fmtPrice(n) {
    const v = Math.round(Number(n) || 0);
    const sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}
const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
// CASH_DEPOSIT_V1 — {n, uzs, usd} депозитов без пациента из ответа сервера; сервер
// предыдущей версии их не присылает — тогда нули, и экран считает как раньше.
const depositsOf = (x) => ({ n: Number(x && x.n) || 0, uzs: Number(x && x.uzs) || 0, usd: Number(x && x.usd) || 0 });
// «16 июл. 18:45» — the shift banner
function fmtRuShort(iso) {
    const d = new Date(iso);
    return `${d.getDate()} ${RU_M_SHORT[d.getMonth()]}. ${hhmm(d)}`;
}
// «30 июля 2026 г. в 11:31» — the СОЗДАН column
function fmtRuLong(iso) {
    const d = new Date(iso);
    return `${d.getDate()} ${RU_M_GEN[d.getMonth()]} ${d.getFullYear()} г. в ${hhmm(d)}`;
}
// CASHIER_ROW_FIT_V1 — «16.08.2026 21:25» for the СОЗДАН column. Distinct from
// fmtRuShort above, which drops the year and is what the shift banner, the
// printed receipts and the payment log already use — this needs the year and a
// constant width, they need brevity.
function fmtRuNumeric(iso) {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${hhmm(d)}`;
}
const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shiftNo = (shift) => 'CASHIER/' + String(shift.id).padStart(5, '0');

// =============================================================================
// CASHIER WORKSPACE (Касса) — nav id 'cashier-shifts'
// =============================================================================
const state = {
    filter: 'unpaid',       // 'unpaid' | 'debt' | 'partial' | 'paid' | 'cancelled' | 'all'
    search: '',
    rows:   [],
    counts: null,
    deposits: [],   // DEPOSIT_V1 — ждущие приёма предоплаты
    unassigned: [],   // CASH_DEPOSIT_V1 — депозиты без пациента, ещё не прикреплённые (все смены)
    // CASHIER_DAY_VIEW_V1 — какой день показан. null = сегодня, обычная касса.
    day: null,
    historical: false,
    drawerUzs: null,   // USD_PAY_V1 — сумов в кассе по учёту (окно оплаты предупреждает о нехватке на сдачу)
};

// Локальная дата 'YYYY-MM-DD' — не toISOString(), тот вернул бы UTC и вечером
// подсунул бы завтрашнее число.
function todayYmd() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const dayRu = (ymd) => ymd.split('-').reverse().join('.');

export async function renderCashier(container) {
    clear(container);
    state.filter = 'unpaid';
    state.search = '';
    state.day = null;              // CASHIER_DAY_VIEW_V1 — раздел всегда открывается на сегодня
    state.historical = false;
    const root = h('div', { class: 'fade-in' });
    container.appendChild(root);
    await paint(root);
}

async function paint(root) {
    clear(root);
    loadTillCategories();   // FIN_SHIFT_V1 — статьи для «Внести / Изъять», не ждём

    let summary;
    try {
        const { data, error } = await supabase.rpc('cash_shift_summary', {});
        if (error) throw error;
        summary = data;
    } catch (e) {
        root.appendChild(h('div', { class: 'card', style: { padding: '18px' } },
            h('div', { class: 'empty' }, fmt('Не удалось загрузить кассу: {e}', { e: errOf(e) }))));
        return;
    }

    if (!summary || !summary.shift) { state.drawerUzs = null; root.appendChild(openShiftCard(root)); return; }
    // USD_PAY_V1 — обновляется после каждой оплаты: paint() идёт следом за ней.
    state.drawerUzs = Number.isFinite(Number(summary.expected_drawer)) ? Number(summary.expected_drawer) : null;

    root.appendChild(shiftBanner(root, summary));
    root.appendChild(kpiTiles(summary));
    root.appendChild(await paymentsCard(root, summary));
}

// ---- No open shift ----------------------------------------------------------
function openShiftCard(root) {
    const card = h('div', { class: 'card', style: { padding: '26px', textAlign: 'center' } },
        h('div', { style: { color: 'var(--ink-400)', marginBottom: '8px' } }, Icon('Wallet', { size: 32 })),
        h('h3', { style: { margin: '0 0 4px' } }, 'Смена не открыта'),
        h('p', { class: 'muted', style: { fontSize: '13px', margin: '0 0 16px' } },
            'Откройте смену, чтобы принимать оплаты. Укажите наличные, которые уже лежат в кассе, как начальный остаток.'),
    );
    card.appendChild(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openShiftModal(root) },
        Icon('Plus', { size: 14 }), ' Открыть смену'));
    return card;
}

function openShiftModal(root) {
    const floatInp = moneyfy(h('input', { type: 'number', min: '0', step: '1', value: '0' }));
    modal('Открыть смену', 'Wallet',
        [field('Начальный остаток (наличные в кассе)', floatInp, { required: true })],
        'Открыть смену',
        async () => {
            const v = moneyVal(floatInp);
            if (!Number.isFinite(v) || v < 0) { toast(tr('Укажите корректный начальный остаток.'), 'fail'); return false; }
            const { error } = await supabase.rpc('open_cash_shift', { opening_float: v });
            if (error) { toast(serverText(error.message || 'Не удалось открыть смену.'), 'fail'); return false; }
            toast(tr('Смена открыта'), 'ok');
            await paint(root);
            return true;
        });
}

// ---- Teal shift banner -------------------------------------------------------
function shiftBanner(root, summary) {
    const { shift, totals } = summary;
    const stale = ymdLocal(new Date(shift.opened_at)) !== ymdLocal(new Date());

    const bannerBtn = (label, icon, onclick, opts = {}) => h('button', {
        type: 'button', onclick,
        style: {
            display: 'inline-flex', alignItems: 'center', gap: '7px',
            padding: '9px 14px', borderRadius: '10px', cursor: 'pointer',
            fontFamily: 'inherit', fontSize: '12.5px', fontWeight: 600,
            border: '1px solid ' + (opts.danger ? '#dc2626' : 'rgba(255,255,255,0.28)'),
            background: opts.danger ? '#dc2626' : 'rgba(255,255,255,0.12)',
            color: '#fff', whiteSpace: 'nowrap',
            transition: 'background .1s',
        },
        onmouseenter: (e) => { e.currentTarget.style.background = opts.danger ? '#b91c1c' : 'rgba(255,255,255,0.22)'; },
        onmouseleave: (e) => { e.currentTarget.style.background = opts.danger ? '#dc2626' : 'rgba(255,255,255,0.12)'; },
    }, Icon(icon, { size: 14 }), label);

    return h('div', {
        style: {
            background: 'linear-gradient(120deg, var(--primary-800, #0b5d52), var(--primary-600, #128577))',
            borderRadius: '16px', padding: '16px 20px', marginBottom: '16px',
            display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap',
            boxShadow: '0 4px 14px rgba(11,93,82,0.25)',
        },
    },
        h('div', {
            style: {
                width: '44px', height: '44px', borderRadius: '12px', flex: '0 0 auto',
                background: 'rgba(255,255,255,0.14)', color: '#fff',
                display: 'grid', placeItems: 'center',
            },
        }, Icon('Wallet', { size: 20 })),
        h('div', { style: { minWidth: 0 } },
            h('div', { style: { color: '#fff', fontWeight: 700, fontSize: '15px' } },
                (summary.cashier_name || 'Кассир') + (summary.branch_name ? ' · ' + summary.branch_name : '')),
            h('div', { style: { color: 'rgba(255,255,255,0.75)', fontSize: '12px', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                // CASHIER_I18N_V1 — строка с числами — ключ с {полями}; было английское «transactions».
                fmt('Смена {no} · открыта {at} · {n} платеж.', { no: shiftNo(shift), at: fmtRuShort(shift.opened_at), n: totals.count }),
                stale ? h('span', {
                    style: {
                        background: '#fbe8b5', color: '#7a5b00', borderRadius: '999px',
                        padding: '2px 10px', fontSize: '11.5px', fontWeight: 600,
                    },
                }, 'смена не сегодняшняя — закройте и откройте новую') : null,
            ),
        ),
        h('span', { style: { flex: '1 1 auto' } }),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            // CASHIER_DAY_VIEW_V1 — рядом с отчётами: это тоже «посмотреть», а не
            // «взять деньги». В истории кнопка называет выбранный день, иначе с
            // экрана было бы не понять, почему список не сегодняшний.
            bannerBtn(state.day ? dayRu(state.day) : 'Другой день', 'Calendar', () => dayPickerModal(root)),
            bannerBtn('Внутренний отчёт', 'Print', () => printShiftReport(true)),
            bannerBtn('X-отчёт', 'Doc', () => xReportModal()),
            // FX_DESK_V1 — курс доллара на сегодня и за месяц; кассир только смотрит.
            bannerBtn('Курс доллара', 'Coins', () => openFxWindow()),
            bannerBtn('Внести', 'Plus', () => moveModal(root, 'in')),
            bannerBtn('Изъять', 'ArrowUp', () => moveModal(root, 'out')),
            // SHIFT_AUTO_V2 — смена закрывается сама в полночь; ручной кнопки нет
        ),
    );
}

// CASHIER_DAY_VIEW_V1 — выбор дня для «Приёма оплат».
//
// Окно, а не поле с датой прямо в баннере: касса — экран, где нажимают
// «Оплатить», и постоянно висящий переключатель дня рядом с деньгами
// приглашает случайно уехать во вчера и не заметить этого.
function dayPickerModal(root) {
    const max = todayYmd();
    const inp = h('input', {
        type: 'date', max, value: state.day || max,
        style: { width: '100%' },
    });

    const backToToday = state.day
        ? h('button', {
            class: 'btn', type: 'button',
            onclick: async (ev) => {
                const overlay = ev.currentTarget.closest('.modal');
                if (overlay) overlay.remove();
                await showDay(root, null);
            },
        }, Icon('Refresh', { size: 13 }), ' ', 'Вернуться к сегодня')
        : null;

    modal('Счета за другой день', 'Calendar',
        [
            // EASYMED_REVIEW client-i18n-2 — «Дата», не «День»: в словаре «День» — время суток («Afternoon»).
            field('Дата', inp, { required: true }),
            h('p', { class: 'muted', style: { fontSize: '12px', margin: '2px 0 0' } },
                'Покажем счета, которые в этот день выставили или оплатили. Статусы — текущие: счёт, выставленный тогда и оплаченный позже, будет отмечен оплаченным.'),
            h('p', { class: 'muted', style: { fontSize: '12px', margin: '2px 0 0' } },
                'Смена, плитки и отчёты наверху остаются сегодняшними — они про открытую кассу, а не про дату.'),
        ],
        'Показать',
        async () => {
            const v = inp.value;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { toast(tr('Выберите день.'), 'fail'); return false; }
            if (v > max) { toast(tr('Будущий день показать нечем.'), 'fail'); return false; }
            await showDay(root, v === max ? null : v);
            return true;
        }, 420, backToToday);
}

// Переключение дня перерисовывает экран целиком: сменились и строки, и чипы, и
// подпись карточки, и надпись на кнопке в баннере.
async function showDay(root, day) {
    state.day = day;
    // За прошедший день фильтр «Не оплачен» почти всегда пуст — открывать
    // историю пустым экраном значит заставлять сотрудника гадать, что не так.
    state.filter = day ? 'all' : 'unpaid';
    state.search = '';
    await paint(root);
}

// ---- KPI tiles ----------------------------------------------------------------
function kpiTiles(summary) {
    const { shift, totals } = summary;
    // CASH_DEPOSIT_V1 — прикрепление депозита без пациента: оплата счёта DEP-… в
    // «наличных» и изъятие той же суммы. Новых денег нет — ни в приходе, ни в расходе
    // его не показываем (остаток считает сервер, он от этого не меняется).
    const du = depositsOf(summary.deposits_unassigned);
    const da = depositsOf(summary.deposits_attached);
    const cashIn = (totals.cash || 0) + (summary.cash_in || 0) - da.uzs;

    const tile = (icon, iconColor, tint, label, value, sub, unit = 'UZS') => h('div', {
        style: {
            background: tint || 'var(--white, #fff)', border: '1px solid var(--ink-100)',
            borderRadius: '14px', padding: '14px 16px', minWidth: 0,
        },
    },
        h('div', {
            style: {
                width: '30px', height: '30px', borderRadius: '9px', marginBottom: '10px',
                background: 'var(--white, #fff)', color: iconColor,
                display: 'grid', placeItems: 'center', border: '1px solid var(--ink-100)',
            },
        }, Icon(icon, { size: 15 })),
        h('div', { class: 'muted', style: { fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' } }, label),
        h('div', { style: { marginTop: '4px', display: 'flex', alignItems: 'baseline', gap: '5px' } },
            h('span', { class: 'num', style: { fontSize: '19px', fontWeight: 800, color: 'var(--ink-900)', fontVariantNumeric: 'tabular-nums' } }, value),
            unit ? h('span', { class: 'muted', style: { fontSize: '10.5px', fontWeight: 700 } }, unit) : null,   // USD_PAY_V1 — у плитки долларов единицы нет: «$» уже в числе
        ),
        sub ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '2px' } }, sub) : null,
    );

    return h('div', {
        style: {
            display: 'grid', gap: '12px', marginBottom: '16px',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        },
    },
        tile('Doc',      'var(--ink-600)',  '',        'Старт смены',      fmtPrice(shift.opening_float)),
        tile('Check',    'var(--ok-600, #16a34a)',  'var(--ok-50, #ecfdf5)',  'Оплачено счетов',  fmtPrice(totals.total), fmt('{n} платеж.', { n: totals.count })),
        tile('Plus',     'var(--ok-600, #16a34a)',  'var(--ok-50, #ecfdf5)',  'Приход наличных',  fmtPrice(cashIn),
            du.uzs > 0 ? fmt('в т. ч. депозиты без пациента {n}', { n: fmtPrice(du.uzs) }) : null),
        tile('ID',       '#4f46e5',         '#eef2ff', 'Оплата картой',    fmtPrice(totals.card)),
        tile('Activity', '#2563eb',         '#eff6ff', 'Эквайринг',        fmtPrice(totals.acquiring || 0)),
        // USD_PAY_V1 — сдача сумами с долларов уходит из ящика, но не «расход»: строкой, чтобы плитки сходились
        tile('ArrowUp',  '#dc2626',         '#fef2f2', 'Расход наличных',  fmtPrice((summary.cash_out || 0) - da.uzs), summary.change_uzs > 0 ? fmt('+ сдача с долларов {n}', { n: fmtPrice(summary.change_uzs) }) : null),
        tile('Wallet',   '#2563eb',         '#eff6ff', 'Остаток наличных', fmtPrice(summary.expected_drawer)),
        tile('Coins',    '#047857',         'var(--ok-50, #ecfdf5)', 'Доллары в кассе', formatUsd(summary.expected_usd || 0), null, ''),   // USD_PAY_V1
    );
}

// ---- Внести / Изъять ----------------------------------------------------------
function moveModal(root, kind) {
    const isIn = kind === 'in';
    const rawInp = h('input', { type: 'number', min: '0', step: '1', value: '' });
    // USD_PAY_V1 — валюта движения: сум | $ (доллары — купюры, целым числом)
    let currency = 'UZS';
    // Денежное поле молча выбрасывает «.» и «,»: «10,5» стало бы $105 — в десять раз
    // больше. Поэтому в долларах разделитель очищает поле СРАЗУ и говорит почему.
    // Слушатель стоит до moneyfy: он видит сырой текст до того, как поле его сотрёт.
    // Никакого скрытого состояния: что на экране, то и уйдёт.
    rawInp.addEventListener('input', () => {
        if (currency === 'USD' && /[.,]/.test(rawInp.value)) {
            rawInp.value = '';
            toast(tr('Доллары — целым числом.'), 'fail');
        }
    });
    const amtInp = moneyfy(rawInp);
    // FIN_SHIFT_V1 — статьи «Финансов» (category_id) или, пока их нет, прежние тексты.
    // TILL_NO_DEFAULT_CATEGORY_V1 — статья не выбирается сама: первая по id статья
    // «Внести» в базе клиники — «Аренда помещения (фотограф)» (прочий доход), у «Изъять» —
    // расход, и кассир, вписавший только сумму, проводил то, о чём не думал. Первой стоит
    // «— выберите статью —» (value ''), и отправка без выбора отказывает ниже (byId.has).
    const artSel = h('select');
    let byId = null;   // Map id → имя, когда в списке статьи
    const fillArticles = (list) => {
        clear(artSel);
        if (list) {
            byId = new Map(list.map((c) => [String(c.id), c.name]));
            artSel.appendChild(h('option', { value: '' }, list.length ? '— выберите статью —' : 'Нет статей — их включают в «Финансы → Статьи»'));
            for (const c of list) artSel.appendChild(h('option', { value: String(c.id) }, c.name));
            artSel.value = '';
        } else {
            byId = null;
            const texts = isIn ? CASH_IN_ARTICLES : CASH_OUT_ARTICLES;
            for (const a of texts) artSel.appendChild(h('option', { value: a }, a));
            artSel.value = texts[0];
        }
    };
    let touched = false;
    artSel.addEventListener('change', () => { touched = true; });
    fillArticles(tillCats ? tillCats[kind] : null);
    if (!tillCats) loadTillCategories().then((c) => { if (c && !touched) fillArticles(c[kind]); });
    const noteInp = h('input', { type: 'text', placeholder: 'Комментарий (необязательно)' });
    // Подпись — в своём <span>: label.children[0] в браузере — уже звёздочка «*»
    // (текстовые узлы в children не входят), и «$» переписывал бы её.
    const amtLabelText = h('span', null, 'Сумма');   // подпись меняется вместе с валютой
    const amtField = field(amtLabelText, amtInp, { required: true });
    const paintCur = (b, on) => { b.style.border = on ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)'; b.style.background = on ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)'; };
    const curBtns = [['UZS', 'сум'], ['USD', '$']].map(([v, l]) => [v, h('button', {
        type: 'button',
        style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '8px 4px', borderRadius: '9px' },
        onclick: () => {
            if (currency !== v) { amtInp.value = ''; }   // сумма в другой валюте — другая сумма: не переезжает («1.000» сум не станет $1000)
            currency = v;
            amtLabelText.textContent = tr(currency === 'USD' ? 'Сумма, $' : 'Сумма');
            curBtns.forEach(([vv, bb]) => paintCur(bb, vv === currency));
        },
    }, l)]);
    curBtns.forEach(([v, b]) => paintCur(b, v === currency));

    // CASH_DEPOSIT_V1 — «Внести» сначала спрашивает, что это за деньги:
    //   «Прочий приход» — как было: статья и cash_move;
    //   «Депозит пациента» — без статьи; пациент необязателен (cash_deposit). Выбран —
    //   депозит ложится на его баланс счётом DEP-… и оплатой в этой смене; не выбран —
    //   внесение «Депозит без пациента», его прикрепляют к пациенту потом.
    // Вид по умолчанию — «Прочий приход»: окно открывается тем же, что знает кассир.
    // Поле поиска пациента стоит ПОСЛЕ суммы: первое поле окна — по-прежнему сумма.
    let mode = 'other';
    const artField = field('Статья', artSel);
    let picker = null, patientField = null, depHint = null, modeRow = null;
    if (isIn) {
        depHint = h('div', { class: 'muted', style: { fontSize: '12px', margin: '-4px 0 10px', display: 'none' } });
        const paintHint = () => {
            depHint.textContent = tr(picker.get()
                ? 'Деньги лягут на депозит пациента: счёт и оплата появятся в «Приёме оплат».'
                : 'Без пациента деньги лягут в кассу как «Депозит без пациента» — прикрепить к пациенту можно позже.');
        };
        picker = patientPicker(paintHint);
        patientField = field('Пациент (необязательно)', picker.el);
        patientField.style.display = 'none';
        paintHint();
        const modeBtns = [['other', 'Прочий приход'], ['deposit', 'Депозит пациента']].map(([v, l]) => [v, h('button', {
            type: 'button',
            style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
            onclick: () => {
                mode = v;
                modeBtns.forEach(([vv, bb]) => paintCur(bb, vv === mode));
                const dep = mode === 'deposit';
                artField.style.display = dep ? 'none' : '';
                patientField.style.display = dep ? '' : 'none';
                depHint.style.display = dep ? '' : 'none';
            },
        }, l)]);
        modeBtns.forEach(([v, b]) => paintCur(b, v === mode));
        modeRow = h('div', { style: { display: 'flex', gap: '6px', marginBottom: '12px' } }, ...modeBtns.map(([, b]) => b));
    }

    modal(isIn ? 'Внести наличные' : 'Изъять наличные', isIn ? 'Plus' : 'ArrowUp',
        [
            modeRow,
            field('Валюта', h('div', { style: { display: 'flex', gap: '6px' } }, ...curBtns.map(([, b]) => b))),
            amtField,
            artField,
            patientField,
            depHint,
            field('Примечание', noteInp),
        ],
        isIn ? 'Внести' : 'Изъять',
        async () => {
            const v = moneyVal(amtInp);
            if (!Number.isFinite(v) || v <= 0) { toast(tr('Укажите сумму больше нуля.'), 'fail'); return false; }
            if (currency === 'USD' && !Number.isInteger(v)) { toast(tr('Доллары — целым числом.'), 'fail'); return false; }
            if (mode === 'deposit') {
                const patient = picker.get();
                const dargs = { amount: v, currency, note: noteInp.value || '' };
                if (patient) dargs.patient_id = patient.id;
                const { data, error } = await supabase.rpc('cash_deposit', dargs);
                if (error) { toast(tr(error.message || 'Не удалось выполнить операцию.'), 'fail'); return false; }
                toast(patient
                    ? fmt('Депозит {no} — на балансе пациента', { no: (data && data.deposit && data.deposit.deposit_number) || '' })
                    : tr('Депозит без пациента внесён в кассу'), 'ok');
                await paint(root);
                return true;
            }
            const args = { kind, amount: v, currency, note: noteInp.value || '' };
            if (byId) {
                if (!byId.has(String(artSel.value))) { toast(tr('Выберите статью из списка.'), 'fail'); return false; }
                args.category_id = Number(artSel.value);
                args.article = byId.get(String(artSel.value));
            } else {
                args.article = artSel.value;
            }
            const { error } = await supabase.rpc('cash_move', args);
            if (error) { toast(tr(error.message || 'Не удалось выполнить операцию.'), 'fail'); return false; }   // FIN_SHIFT_V1 — отказы статьи переведены
            toast(tr(currency === 'USD' ? (isIn ? 'Доллары внесены' : 'Доллары изъяты') : (isIn ? 'Наличные внесены' : 'Наличные изъяты')), 'ok');
            await paint(root);
            return true;
        });
}

// ---- CASH_DEPOSIT_V1 — пациент для депозита, депозиты без пациента ---------------
// Поиск — то же правило слов, что у списка пациентов и окна госпитализации
// (patient-search.js): «Тес Дем» находит «Тестов Демобек», по MRN и по телефону.
function findPatients(q) {
    let sel = supabase.from('patients').select('id, mrn, full_name, phone');
    for (const token of searchTokens(q)) sel = sel.or(searchOrTerms(token).join(','));
    return sel.order('id', { ascending: false }).limit(8);
}

// Поле «Пациент»: поиск → список найденных → выбранный с «Убрать». onChange(p | null).
function patientPicker(onChange) {
    let chosen = null;
    let seq = 0;   // ответ поиска, пришедший после выбора или нового набора, не рисуется
    // Поле поиска: ui.js сам ждёт паузу в наборе (SEARCH_DEBOUNCE_V1).
    const inp = h('input', { type: 'text', placeholder: 'Поиск пациента по имени, MRN, телефону…', style: { width: '100%' } });
    const found = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' } });
    const chosenEl = h('div', { style: {
        display: 'none', alignItems: 'center', gap: '8px', padding: '8px 10px', borderRadius: '9px',
        border: '1px solid var(--primary-200, #b9dcd5)', background: 'var(--primary-50, #f2faf8)',
    } });
    const set = (p) => {
        chosen = p || null;
        seq += 1;
        clear(found);
        clear(chosenEl);
        inp.style.display = chosen ? 'none' : '';
        chosenEl.style.display = chosen ? 'flex' : 'none';
        if (chosen) {
            chosenEl.appendChild(h('span', { style: { flex: '1', minWidth: 0, fontWeight: 700 } }, chosen.full_name || '—'));
            if (chosen.mrn) chosenEl.appendChild(h('span', { class: 'muted' }, chosen.mrn));
            chosenEl.appendChild(h('button', { class: 'btn btn-sm', type: 'button', onclick: () => set(null) }, 'Убрать'));
        } else {
            inp.value = '';
        }
        if (onChange) onChange(chosen);
    };
    inp.addEventListener('input', async () => {
        const q = String(inp.value || '').trim();
        const my = ++seq;
        if (q.length < 2) { clear(found); return; }
        const { data, error } = await findPatients(q);
        if (my !== seq) return;
        clear(found);
        const rows = (!error && data) || [];
        if (!rows.length) {
            found.appendChild(h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Ничего не найдено.'));
            return;
        }
        for (const p of rows) {
            found.appendChild(h('button', {
                type: 'button', class: 'btn btn-sm',
                style: { justifyContent: 'flex-start', textAlign: 'left', gap: '8px' },
                onclick: () => set(p),
            }, h('strong', null, p.full_name || '—'), h('span', { class: 'muted' }, [p.mrn, p.phone].filter(Boolean).join(' · '))));
        }
    });
    return { el: h('div', null, inp, chosenEl, found), get: () => chosen, set };
}

const moneyOf = (m) => (m.currency === 'USD' ? formatUsd(m.amount) : fmtPrice(m.amount) + ' сум');

// «Депозиты без пациента»: не прикреплённые внесения всех смен, свежие сверху.
// Прикрепить — деньги ложатся на баланс пациента оплатой в смене того, кто
// прикрепил, а ящик этой смены не меняется: их внесли раньше.
function paintUnassigned(el, root) {
    const rows = state.unassigned || [];
    el.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', margin: '0 0 10px' } },
        'Деньги без пациента лежат в кассе. Прикрепите их к пациенту — они лягут на его депозит.'));
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, 'Депозитов без пациента нет.'));
        return;
    }
    const tbody = h('tbody');
    for (const m of rows) {
        tbody.appendChild(h('tr', null,
            h('td', { class: 'muted' }, fmtRuNumeric(m.created_at)),
            h('td', { class: 'num', style: { fontWeight: 700, textAlign: 'right' } }, moneyOf(m)),
            h('td', null, m.currency === 'USD' ? '$' : 'сум'),
            h('td', { class: 'muted' }, m.author || '—'),
            h('td', null, m.note || '—'),
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => attachDepositModal(m, root) }, 'Прикрепить к пациенту')),
            // EASYMED_REVIEW final-fix F1 — ошиблись в сумме или деньги отдали назад.
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => cancelDepositModal(m, root) }, 'Отменить')),
        ));
    }
    el.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, 'Дата'), h('th', { style: { textAlign: 'right' } }, 'Сумма'), h('th', null, 'Валюта'),
                h('th', null, 'Принял'), h('th', null, 'Примечание'), h('th', null, ''), h('th', null, ''),
            )),
            tbody)));
}

// Что за деньги: дата, сумма, кто принял, примечание — шапка окон «Прикрепить» и «Отменить».
function unassignedHead(m) {
    return h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '11px 13px', marginBottom: '12px' } },
        h('div', { style: { fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ink-500)', textTransform: 'uppercase', marginBottom: '6px' } },
            'Депозит без пациента'),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', fontWeight: 800, fontSize: '15px' } },
            h('span', { style: { flex: 1 } }, fmtRuNumeric(m.created_at)), h('span', { class: 'num' }, moneyOf(m))),
        [m.author, m.note].filter(Boolean).length
            ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, [m.author, m.note].filter(Boolean).join(' · '))
            : null);
}

// EASYMED_REVIEW final-fix F1 — «Отменить» депозит без пациента (cash_deposit_cancel):
// изъятие той же суммы под той же статьёй — не расход; внесение уходит из списка, и
// прикрепить его уже нельзя. «Изъять» под статьёй расхода записало бы расход, которого
// не было, а само внесение осталось бы в списке на всю сумму.
function cancelDepositModal(m, root) {
    const reasonInp = h('input', { type: 'text', value: '' });
    modal('Отменить депозит без пациента', 'Wallet',
        [unassignedHead(m), field('Причина (необязательно)', reasonInp),
            h('div', { class: 'muted', style: { fontSize: '12px' } },
                'Деньги выйдут из кассы изъятием под статьёй «Депозит без пациента» — это не расход. Ошиблись в сумме — отмените и внесите заново.')],
        'Отменить депозит',
        async () => {
            const { error } = await supabase.rpc('cash_deposit_cancel', { movement_id: m.id, note: String(reasonInp.value || '').trim() });
            if (error) { toast(tr(error.message || 'Не удалось выполнить операцию.'), 'fail'); return false; }
            toast(tr('Депозит без пациента отменён'), 'ok');
            await paint(root);
            return true;
        }, 460);
}

function attachDepositModal(m, root) {
    const picker = patientPicker();
    const head = unassignedHead(m);
    modal('Прикрепить депозит к пациенту', 'Wallet',
        [head, field('Пациент', picker.el, { required: true }),
            h('div', { class: 'muted', style: { fontSize: '12px' } },
                'Деньги уже в кассе: на депозит пациента они лягут оплатой в вашей смене, а остаток кассы не изменится.')],
        'Прикрепить',
        async () => {
            const patient = picker.get();
            if (!patient) { toast(tr('Выберите пациента.'), 'fail'); return false; }
            const { data, error } = await supabase.rpc('cash_deposit_attach', { movement_id: m.id, patient_id: patient.id });
            if (error) { toast(tr(error.message || 'Не удалось выполнить операцию.'), 'fail'); return false; }
            toast(fmt('Депозит {no} прикреплён к пациенту', { no: (data && data.deposit && data.deposit.deposit_number) || '' }), 'ok');
            await paint(root);
            return true;
        }, 460);
}

// ---- X-отчёт / История / печать ------------------------------------------------
async function loadShiftReport() {
    const { data, error } = await supabase.rpc('shift_report', {});
    if (error) { toast(tr(error.message || 'Не удалось получить отчёт.'), 'fail'); return null; }   // CASHIER_I18N_V1
    return data;
}

// CASH_DEPOSIT_V1 — строки X-отчёта про внесения и изъятия. Депозит без пациента —
// своей строкой (сколько и на какую сумму, сумы и $), прикрепление к пациенту — тоже:
// его оплата уже в «Наличных», и в «Изъятиях» оно читалось бы расходом. Тождество
// остаётся: старт + наличные − сдача + внесения + депозиты без пациента − изъятия −
// прикреплённые = остаток наличных.
function depositLines(r) {
    const du = depositsOf(r.deposits_unassigned);
    const da = depositsOf(r.deposits_attached);
    const both = (g) => fmtPrice(g.uzs) + (g.usd ? ' · ' + formatUsd(g.usd) : '');
    return [
        ['Внесения', fmtPrice((r.cash_in || 0) - du.uzs)],
        [fmt('Депозиты без пациента ({n})', { n: du.n }), both(du)],
        ['Изъятия', fmtPrice((r.cash_out || 0) - da.uzs)],
        ...(da.n ? [[fmt('Депозиты прикреплены к пациентам ({n})', { n: da.n }), both(da)]] : []),
    ];
}
const usdMoves = (r) => formatUsd((r.usd_out || 0) - depositsOf(r.deposits_attached).usd)
    + ' / ' + formatUsd((r.usd_in || 0) - depositsOf(r.deposits_unassigned).usd);

function xReportModal() {
    loadShiftReport().then((r) => {
        if (!r) return;
        const line = (label, value, strong) => h('div', { class: 'row', style: { padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13px' } },
            h('span', { style: { color: 'var(--ink-600)' } }, label),
            h('span', { class: 'grow' }),
            h('span', { class: 'num', style: { fontWeight: strong ? 800 : 600, color: strong ? 'var(--primary-700)' : 'var(--ink-900)' } }, value));
        modal('X-отчёт · ' + shiftNo(r.shift), 'Doc',
            [
                h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '10px' } },
                    `Открыта ${fmtRuShort(r.shift.opened_at)} · касса остаётся открытой`),
                line('Старт смены', fmtPrice(r.shift.opening_float)),
                line('Наличные', fmtPrice(r.totals.cash)),
                line('Карта', fmtPrice(r.totals.card)),
                line('Перевод', fmtPrice(r.totals.transfer)),
                line('Эквайринг', fmtPrice(r.totals.acquiring)),
                line('Доллары (в сумах)', fmtPrice(r.totals.usd || 0)),   // USD_PAY_V1
                line(fmt('Всего оплат ({n} платеж.)', { n: r.totals.count }), fmtPrice(r.totals.total)),   // CASHIER_I18N_V1
                // CASH_DEPOSIT_V1 — депозиты без пациента и их прикрепление — своими строками
                ...depositLines(r).map(([l, v]) => line(l, v)),
                line('Остаток наличных', fmtPrice(r.expected_drawer), true),
                // USD_PAY_V1 — доллары в ящике считаются отдельно от сумов
                line('Долларов получено', formatUsd(r.usd_received || 0)),
                line('Сдача сумами с долларов', fmtPrice(r.change_uzs || 0)),
                line('Долларов изъято / внесено', usdMoves(r)),
                line('Долларов в кассе', formatUsd(r.expected_usd || 0), true),
            ],
            'Печать',
            async () => { printReportDoc(r, false); return false; });
    });
}

// CASHIER_HISTORY_ALL_V2 — «История операций»: the FULL feed, not just the
// current shift. Every invoice event and every payment/возврат (direct read of
// the registered payments table; invoices missing from the loaded «Приём
// оплат» rows are resolved with one extra invoices read), plus drawer
// movements — full cash_movements history when that table is readable via
// /api/db, else the current shift's from shift_report. Grouped by day, newest
// first; each positive payment carries a «Возврат» action (refund_payment RPC).
async function historyModal(root) {
    const invById = new Map(state.rows.map(r => [r.id, r]));

    let payRows = [];
    try {
        const { data } = await supabase.from('payments')
            .select('id, invoice_id, amount, method, paid_at, notes')
            .order('paid_at', { ascending: false }).limit(500);
        payRows = data || [];
    } catch (e) { /* the feed still shows invoices */ }

    // Resolve invoice labels the loaded list doesn't hold (older than its cap).
    const extraInv = new Map();
    const missing = [...new Set(payRows.map(p => p.invoice_id))].filter(id => id != null && !invById.has(id));
    if (missing.length) {
        try {
            const { data } = await supabase.from('invoices')
                .select('id, invoice_number, patients(full_name)').in('id', missing).limit(500);
            for (const r of (data || [])) {
                extraInv.set(r.id, { id: r.id, invoice_number: r.invoice_number, patient_name: (r.patients && r.patients.full_name) || '' });
            }
        } catch (e) { /* leave unresolved */ }
    }
    const invInfo = (id) => invById.get(id) || extraInv.get(id) || null;

    let moveRows = [];
    try {
        const { data, error } = await supabase.from('cash_movements')
            .select('id, kind, amount, currency, article, note, created_at')
            .order('id', { ascending: false }).limit(300);
        if (error || !data) throw new Error('cash_movements not readable');
        moveRows = data;
    } catch (e) {
        try {
            const { data } = await supabase.rpc('shift_report', {});
            moveRows = (data && data.movements) || [];
        } catch (e2) { moveRows = []; }
    }

    const events = [];
    for (const inv of state.rows) events.push({ t: inv.created_at, kind: 'invoice', inv });
    for (const p of payRows)      events.push({ t: p.paid_at, kind: p.amount < 0 ? 'refund' : 'payment', p });
    for (const m of moveRows)     events.push({ t: m.created_at, kind: 'move', m });
    events.sort((a, b) => new Date(b.t || 0) - new Date(a.t || 0));

    // Two-line rows: bold title + amount on top, full details below (no truncation).
    const line = (time, title, titleColor, sub, right, action) => h('div', { style: { padding: '9px 0', borderBottom: '1px solid var(--ink-50)' } },
        h('div', { class: 'row', style: { gap: '10px', fontSize: '12.5px', alignItems: 'center' } },
            h('span', { class: 'muted num', style: { flex: '0 0 44px' } }, time),
            h('span', { style: { flex: 1, minWidth: 0, fontWeight: 700, color: titleColor || 'var(--ink-900)' } }, title),
            action || null,
            right),
        sub ? h('div', { class: 'muted', style: { fontSize: '11.5px', margin: '3px 0 0 54px', lineHeight: 1.5, wordBreak: 'break-word' } }, sub) : null,
    );

    const refundBtnSmall = (p) => h('button', {
        class: 'btn btn-outline btn-sm', type: 'button',
        style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-200, #fecaca)' },
        onclick: () => openRefundConfirm(p, invInfo(p.invoice_id), root),
    }, 'Возврат');

    const rows = [];
    let lastDay = null;
    for (const ev of events.slice(0, 600)) {
        const d = new Date(ev.t || 0);
        const day = ymdLocal(d);
        if (day !== lastDay) {
            lastDay = day;
            rows.push(h('div', { style: { padding: '12px 0 4px', fontSize: '11px', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ink-500)' } },
                `${d.getDate()} ${RU_M_GEN[d.getMonth()]} ${d.getFullYear()} г.`));
        }
        if (ev.kind === 'payment' || ev.kind === 'refund') {
            const p = ev.p;
            const isRefund = ev.kind === 'refund';
            const inv = invInfo(p.invoice_id);
            const reason = isRefund && p.notes && p.notes.includes(' — ') ? p.notes.slice(p.notes.indexOf(' — ') + 3) : '';
            // EASYMED_REVIEW client-i18n-2 — подпись склеена из кусков: h() не находит её
            // целиком в словаре, поэтому каждый кусок переводится сам.
            const sub = [
                tr(METHOD_RU[p.method] || p.method),
                inv ? fmt('счёт {no}', { no: inv.invoice_number || '#' + inv.id }) : tr('счёт удалён из списка'),
                inv && inv.patient_name ? inv.patient_name : null,
                reason ? fmt('причина: {r}', { r: reason }) : null,
            ].filter(Boolean).join(' · ');
            rows.push(line(hhmm(d),
                isRefund ? 'Возврат оплаты' : 'Оплата',
                isRefund ? 'var(--crit-600, #dc2626)' : 'var(--ink-900)',
                sub,
                h('span', { class: 'num', style: { fontWeight: 700, color: isRefund ? 'var(--crit-600)' : 'var(--ok-700)' } },
                    (isRefund ? '−' : '+') + fmtPrice(Math.abs(p.amount))),
                isRefund ? null : refundBtnSmall(p)));
        } else if (ev.kind === 'invoice') {
            const inv = ev.inv;
            const cancelled = inv.status === 'void' || inv.status === 'refunded';
            const svc = inv.first_item
                ? inv.first_item + (inv.items_count > 1 ? ' ' + fmt('+{n} ещё', { n: inv.items_count - 1 }) : '')
                : null;
            const debt = Math.max(Number(inv.total_amount || 0) - Number(inv.paid_amount || 0), 0);
            const sub = [
                inv.patient_name || '—',
                svc,
                inv.doctor_name ? fmt('врач: {name}', { name: inv.doctor_name }) : null,
                cancelled ? tr('отменён') : (debt > 0 ? fmt('долг {n}', { n: fmtPrice(debt) }) : tr('оплачен полностью')),
            ].filter(Boolean).join(' · ');
            rows.push(line(hhmm(d),
                fmt('Счёт {no} выставлен', { no: inv.invoice_number || '#' + inv.id }),
                cancelled ? 'var(--ink-400)' : 'var(--ink-900)',
                sub,
                h('span', { class: 'num', style: { fontWeight: 600, color: cancelled ? 'var(--ink-400)' : 'var(--ink-900)', textDecoration: cancelled ? 'line-through' : 'none' } },
                    fmtPrice(inv.total_amount))));
        } else {
            const m = ev.m;
            rows.push(line(hhmm(d),
                m.kind === 'in' ? 'Внесение наличных' : 'Изъятие наличных',
                'var(--ink-900)',
                [m.article, m.note].filter(Boolean).join(' · ') || null,
                h('span', { class: 'num', style: { fontWeight: 700, color: m.kind === 'in' ? 'var(--ok-700)' : 'var(--crit-600)' } },
                    (m.kind === 'in' ? '+' : '−') + (m.currency === 'USD' ? formatUsd(m.amount) : fmtPrice(m.amount)))));
        }
    }

    modal('История операций', 'Clock',
        [rows.length
            ? h('div', { style: { maxHeight: '62vh', overflow: 'auto' } }, ...rows)
            : h('div', { class: 'empty' }, 'Операций пока нет.')],
        'Закрыть',
        async () => true, 760);
}

async function printShiftReport(withPayments) {
    const r = await loadShiftReport();
    if (r) printReportDoc(r, withPayments);
}

function printReportDoc(r, withPayments) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const row = (l, v, strong) => `<tr><td style="padding:4px 0;color:#555">${esc(l)}</td><td style="padding:4px 0;text-align:right;font-weight:${strong ? 800 : 600}">${esc(v)}</td></tr>`;
    let body = `
      <h2 style="margin:0 0 2px">${withPayments ? 'Внутренний отчёт' : 'X-отчёт'} · ${esc(shiftNo(r.shift))}</h2>
      <div style="color:#777;font-size:12px;margin-bottom:14px">${esc(r.cashier_name || '')} · открыта ${esc(fmtRuShort(r.shift.opened_at))} · сформирован ${esc(fmtRuShort(new Date().toISOString()))}</div>
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;max-width:420px">
        ${row('Старт смены', fmtPrice(r.shift.opening_float))}
        ${row('Наличные', fmtPrice(r.totals.cash))}
        ${row('Карта', fmtPrice(r.totals.card))}
        ${row('Перевод', fmtPrice(r.totals.transfer))}
        ${row('Эквайринг', fmtPrice(r.totals.acquiring))}
        ${row('Доллары (в сумах)', fmtPrice(r.totals.usd || 0))}
        ${row(`Всего оплат (${r.totals.count} платеж.)`, fmtPrice(r.totals.total))}
        ${depositLines(r).map(([l, v]) => row(l, v)).join('')}
        ${row('Сдача сумами с долларов', fmtPrice(r.change_uzs || 0))}
        ${row('Остаток наличных', fmtPrice(r.expected_drawer), true)}
        ${row('Долларов получено', formatUsd(r.usd_received || 0))}
        ${row('Долларов изъято / внесено', usdMoves(r))}
        ${row('Долларов в кассе', formatUsd(r.expected_usd || 0), true)}
      </table>`;
    if (withPayments) {
        const pRows = r.payments.map((p) =>
            `<tr><td style="padding:3px 6px 3px 0;color:#555">${esc(fmtRuShort(p.paid_at))}</td><td style="padding:3px 6px">${esc(p.patient || '')}</td><td style="padding:3px 6px;color:#777">${esc(p.invoice || '')}</td><td style="padding:3px 6px">${esc(METHOD_RU[p.method] || p.method)}</td><td style="padding:3px 0;text-align:right;font-weight:600">${fmtPrice(p.amount)}</td></tr>`).join('');
        const mRows = r.movements.map((m) =>
            `<tr><td style="padding:3px 6px 3px 0;color:#555">${esc(fmtRuShort(m.created_at))}</td><td style="padding:3px 6px" colspan="2">${m.kind === 'in' ? 'Внесение' : 'Изъятие'}${m.article ? ' · ' + esc(m.article) : ''}</td><td></td><td style="padding:3px 0;text-align:right;font-weight:600">${m.kind === 'in' ? '+' : '−'}${m.currency === 'USD' ? esc(formatUsd(m.amount)) : fmtPrice(m.amount)}</td></tr>`).join('');
        body += `
          <h3 style="margin:18px 0 6px;font-size:14px">Платежи</h3>
          <table style="width:100%;border-collapse:collapse;font-size:12.5px">${pRows || '<tr><td style="color:#999">Нет платежей.</td></tr>'}</table>
          ${mRows ? `<h3 style="margin:18px 0 6px;font-size:14px">Движения наличных</h3><table style="width:100%;border-collapse:collapse;font-size:12.5px">${mRows}</table>` : ''}`;
    }
    const w = window.open('', '_blank');
    if (!w) { toast(tr('Разрешите всплывающие окна для печати.'), 'fail'); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(shiftNo(r.shift))}</title></head>
      <body style="font-family:-apple-system,'Segoe UI',Roboto,sans-serif;padding:28px">${body}
      <script>window.onload = () => window.print();</script></body></html>`);
    w.document.close();
}

// ---- Close shift ---------------------------------------------------------------
function closeShiftModal(root, shift, expectedDrawer) {
    const countedInp = moneyfy(h('input', { type: 'number', min: '0', step: '1', value: '' }));
    const notesInp = h('input', { type: 'text', placeholder: 'Комментарий (необязательно)' });
    const diffEl = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } });
    const renderDiff = () => {
        clear(diffEl);
        const c = moneyVal(countedInp);
        if (!Number.isFinite(c) || countedInp.value === '') {
            diffEl.appendChild(h('span', null, fmtEls('Ожидается в кассе: {n} сум', { n: h('strong', null, fmtPrice(expectedDrawer)) })));
            return;
        }
        const os = Math.round((c - expectedDrawer) * 100) / 100;
        diffEl.appendChild(h('span', null, fmtEls('Ожидается {n}', { n: h('strong', null, fmtPrice(expectedDrawer)) }), ' · ',
            os === 0 ? h('span', { style: { color: 'var(--ok-700)', fontWeight: 600 } }, 'сходится')
                     : h('span', { style: { color: os > 0 ? 'var(--primary-700)' : 'var(--crit-600)', fontWeight: 600 } },
                         os > 0 ? fmt('излишек +{n}', { n: fmtPrice(os) }) : fmt('недостача {n}', { n: fmtPrice(os) }))));
    };
    countedInp.addEventListener('input', renderDiff);
    renderDiff();

    // EASYMED_REVIEW client-i18n-2 — окно сейчас никто не открывает (смену закрывает сервер,
    // SHIFT_AUTO_V2), но надписи переведены, как во всей кассе.
    modal(fmt('Закрыть смену · {no}', { no: shiftNo(shift) }), 'Wallet',
        [field('Пересчитанные наличные в кассе', countedInp, { required: true }), diffEl, field('Примечание', notesInp)],
        'Закрыть смену',
        async () => {
            const c = moneyVal(countedInp);
            if (!Number.isFinite(c) || c < 0) { toast(tr('Укажите пересчитанную сумму.'), 'fail'); return false; }
            const { data, error } = await supabase.rpc('close_cash_shift', { shift_id: shift.id, counted_amount: c, notes: notesInp.value || '' });
            if (error) { toast(serverText(error.message || 'Не удалось закрыть смену.'), 'fail'); return false; }
            const os = data && data.shift ? data.shift.over_short : 0;
            toast(os === 0 ? tr('Смена закрыта — касса сходится')
                : fmt(os > 0 ? 'Смена закрыта — излишек +{n}' : 'Смена закрыта — недостача {n}', { n: fmtPrice(os) }), os === 0 ? 'ok' : 'info');
            await paint(root);
            return true;
        });
}

// =============================================================================
// «Приём оплат» — invoice list with chips, search, pay / cancel, Excel.
// =============================================================================
async function paymentsCard(root, summary) {
    const chipsEl = h('div');
    const searchEl = h('div');
    const tableEl = h('div');

    const headBtn = (label, icon, onclick, primary) => h('button', {
        class: primary ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm',
        type: 'button', onclick,
    }, Icon(icon, { size: 13 }), ' ' + label);

    const card = h('div', { class: 'card' },
        h('div', { class: 'card-header' },
            h('h3', null, state.day
                ? (summary.branch_name ? fmt('Счета за {d} — филиал {b}', { d: dayRu(state.day), b: summary.branch_name }) : fmt('Счета за {d}', { d: dayRu(state.day) }))
                : (summary.branch_name ? fmt('Приём оплат — счета филиала {b}', { b: summary.branch_name }) : tr('Приём оплат — счета клиники'))),
            h('div', { class: 'row', style: { gap: '8px' } },
                // CASHIER_DAY_VIEW_V1 — из истории видно, что это история, и есть
                // чем вернуться: без этого сотрудник рискует принять оплату,
                // думая, что смотрит сегодняшний список.
                state.day ? h('span', {
                    style: {
                        background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                        border: '1px solid var(--warn-200, #fde68a)', borderRadius: '999px',
                        padding: '3px 10px', fontSize: '11.5px', fontWeight: 700, whiteSpace: 'nowrap',
                    },
                    title: 'Прошедший день: только просмотр и печать',
                }, 'архив — только просмотр') : null,
                state.day ? headBtn('Сегодня', 'Refresh', () => showDay(root, null)) : null,
                headBtn('Обновить', 'Refresh', () => paint(root)),
                headBtn('История', 'Clock', () => historyModal(root)),
                headBtn('Excel', 'Download', () => exportInvoicesXlsx()),
            ),
        ),
        h('div', { style: { padding: '14px 16px' } }, chipsEl, searchEl, tableEl),
    );

    await loadInvoices();
    function repaintTable() {
        paintChips(chipsEl, repaintTable);
        paintSearch(searchEl, repaintTable);
        paintTable(tableEl, root);
    }
    repaintTable();
    return card;
}

async function loadInvoices() {
    state.rows = [];
    state.counts = null;
    const { data, error } = await supabase.rpc('cashier_invoices', state.day ? { day: state.day } : {});
    if (error) { toast(fmt('Не удалось загрузить счета: {e}', { e: errOf(error) }), 'fail'); return; }
    state.rows = (data && data.rows) || [];
    state.counts = (data && data.counts) || null;
    // Признак истории приходит с СЕРВЕРА, а не выводится в браузере: день там
    // проверяется и «сегодня» отбрасывается, и решать, историю мы смотрим или
    // нет, должна одна сторона.
    state.historical = !!(data && data.historical);
    // DEPOSIT_V1 — отдельный запрос: депозиты не счета, в cashier_invoices их
    // нет. Сбой списка депозитов не должен прятать счета — чип просто покажет 0.
    try {
        // DEPOSIT_REVENUE_V1 — тянем все: принятые тоже должны быть видны, иначе
        // деньги, которые кассир только что взял, исчезают с экрана.
        const dep = await supabase.rpc('list_deposits', { status: 'all' });
        state.deposits = (dep && dep.data && dep.data.rows) || [];
    } catch (e) { state.deposits = []; }
    // CASH_DEPOSIT_V1 — депозиты без пациента: тоже отдельно, сбой не прячет счета.
    try {
        const un = await supabase.rpc('cash_deposits_unassigned', {});
        state.unassigned = (un && un.data && un.data.rows) || [];
    } catch (e) { state.unassigned = []; }
}

// CASHIER_ROW_FIT_V1 — invoice statuses in this screen's own language.
//
// The row tag used ui.js's shared StatusTag, whose STATUS_MAP is an English
// table shared with the clinical screens ('Unpaid', 'Cancelled'). So the filter
// tile said «НЕ ОПЛАЧЕН» while the row beside it said «Unpaid» — the same fact
// in two languages, a metre apart. Mapping locally keeps the fix off every
// other screen that leans on the shared map.
const INV_STATUS_RU = {
    unpaid:   { text: 'Не оплачен', kind: 'warn' },
    debt:     { text: 'Долг',       kind: 'warn' },
    partial:  { text: 'Частично',   kind: 'info' },
    paid:     { text: 'Оплачен',    kind: 'ok'   },
    void:     { text: 'Отменён',    kind: 'crit' },
    refunded: { text: 'Возврат',    kind: 'crit' },
};
function invStatusTag(status) {
    const m = INV_STATUS_RU[status];
    return m ? Tag(m.text, { kind: m.kind, dot: true }) : StatusTag(status);
}

const CHIPS = [
    { key: 'unpaid',    label: 'НЕ ОПЛАЧЕН', icon: 'Warning',  color: 'var(--crit-600, #dc2626)' },
    { key: 'debt',      label: 'ДОЛГ',       icon: 'Receipt',  color: '#b45309' },
    { key: 'partial',   label: 'ЧАСТИЧНО',   icon: 'Activity', color: '#b45309' },
    { key: 'paid',      label: 'ОПЛАЧЕН',    icon: 'Check',    color: 'var(--ok-600, #16a34a)' },
    { key: 'cancelled', label: 'ОТМЕНЁН',    icon: 'X',        color: 'var(--crit-600, #dc2626)' },
    { key: 'all',       label: 'ВСЕ СЧЕТА',  icon: 'Doc',      color: 'var(--ink-700)' },
    // DEPOSIT_V1 — предоплаты стоят рядом со счетами: касса принимает и то и
    // другое, и разводить их по разным экранам значит прятать половину работы.
    { key: 'deposits',  label: 'ДЕПОЗИТЫ',   icon: 'Wallet',   color: 'var(--primary-700, #355c7d)' },
    // CASH_DEPOSIT_V1 — деньги, внесённые без пациента: ждут, к кому их прикрепят.
    { key: 'unassigned', label: 'БЕЗ ПАЦИЕНТА', icon: 'User',   color: '#b45309' },
];

// CASH_DEPOSIT_V1 — чип «Без пациента»: сколько и на какую сумму, сумы и доллары.
function unassignedAgg(rows) {
    let uzs = 0, usd = 0;
    for (const m of rows || []) {
        if (m.currency === 'USD') usd += Number(m.amount) || 0;
        else uzs += Number(m.amount) || 0;
    }
    return { n: (rows || []).length, sum: uzs, note: fmtPrice(uzs) + ' UZS' + (usd ? ' · ' + formatUsd(usd) : '') };
}

function paintChips(el, onChange) {
    clear(el);
    const c = state.counts || {};
    el.appendChild(h('div', {
        style: {
            display: 'grid', gap: '10px', marginBottom: '12px',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
        },
    },
        // CASHIER_DAY_VIEW_V1 — «Депозиты» показывают ждущие приёма предоплаты
        // на СЕЙЧАС, а не за выбранный день. В архиве такой чип соврал бы.
        // CASH_DEPOSIT_V1 — «Без пациента» тоже про сейчас, а не про выбранный день.
        ...CHIPS.filter((chip) => !(state.day && (chip.key === 'deposits' || chip.key === 'unassigned'))).map((chip) => {
            // DEPOSIT_VISIBLE_V1 — правило чипа и его обоснование: deposit-chip.js.
            const dep = chip.key === 'deposits' ? depositChipAgg(state.deposits) : null;
            const un = chip.key === 'unassigned' ? unassignedAgg(state.unassigned) : null;
            const agg = dep
                // DEPOSIT_STRINGS_V1 — подпись переводится до склейки с суммой.
                ? { n: dep.n, sum: dep.sum, note: tr(CHIP_NOTE[dep.kind]) + ' · ' + fmtPrice(dep.sum) + ' UZS' }
                : un || (c[chip.key] || { n: 0, sum: 0 });
            const active = state.filter === chip.key;
            return h('button', {
                type: 'button',
                onclick: () => { state.filter = chip.key; onChange(); },
                style: {
                    textAlign: 'left', padding: '12px 14px', borderRadius: '12px', cursor: 'pointer',
                    fontFamily: 'inherit', background: 'var(--white, #fff)',
                    border: active ? '2px solid var(--primary-500)' : '1px solid var(--ink-100)',
                    boxShadow: active ? '0 0 0 3px var(--primary-50)' : 'none',
                },
            },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', color: chip.color, fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.05em' } },
                    Icon(chip.icon, { size: 13 }), chip.label),
                h('div', { class: 'num', style: { fontSize: '20px', fontWeight: 800, color: 'var(--ink-900)', marginTop: '4px' } }, String(agg.n)),
                h('div', { class: 'muted num', style: { fontSize: '11px', marginTop: '1px' } },
                    agg.note || (fmtPrice(agg.sum) + ' UZS')),
            );
        }),
    ));
}

// DEPOSIT_V1 — список предоплат, ждущих приёма, и кнопка «Принять».
//
// Принимает ТОЛЬКО касса и только через accept_deposit: там же, в одной
// транзакции, наличные попадают в ящик смены. Прямая правка строки из браузера
// оставила бы ящик несведённым на закрытии.
function paintDeposits(el, root) {
    const all = state.deposits || [];
    if (!all.length) {
        el.appendChild(h('div', { class: 'empty' }, 'Депозитов пока нет.'));
        return;
    }
    // DEPOSIT_REVENUE_V1 — сначала те, кто ждёт денег (это работа кассира),
    // следом принятые и возвращённые: касса должна видеть, что она сегодня взяла,
    // и уметь вернуть. Раньше список показывал только pending, и принятый депозит
    // пропадал с экрана в тот момент, когда за него взяли деньги.
    const order = { pending: 0, received: 1, refunded: 2, cancelled: 3 };
    const rows = all.slice().sort((a, b) =>
        (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.id - a.id);
    const tbody = h('tbody');
    for (const d of rows) {
        // DEPOSIT_METHOD_BY_CASHIER_V1 — способ выбирает ТОТ, КТО БЕРЁТ ДЕНЬГИ.
        // Раньше здесь стоял confirm(), и «Принять» молча записывало наличные:
        // при оплате картой ящик расходился с тем, что кассир действительно взял,
        // а разница всплывала только на закрытии смены.
        //
        // DEPOSIT_ACCEPT_MODAL_V1 — выбор переехал из строки таблицы в ОКНО, как
        // у оплаты счёта. Это то же самое действие: видно, от кого и сколько,
        // отмечаешь способ, подтверждаешь. Список прямо в строке этого не
        // показывал и менялся молча — щелчок мимо, и депозит принят не тем
        // способом, без единого подтверждения.
        const acceptBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Принять');
        acceptBtn.addEventListener('click', () => openAcceptDepositModal(d, root));

        const cancelBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { color: 'var(--crit-600)' } }, 'Отменить');
        cancelBtn.addEventListener('click', async () => {
            if (!confirm(fmt('Отменить депозит {no}? Деньги по нему не приняты.', { no: d.deposit_number || '' }))) return;
            cancelBtn.disabled = true;
            const { error } = await supabase.rpc('cancel_deposit', { deposit_id: d.id });
            if (error) { toast(fmt('Не удалось отменить: {e}', { e: errOf(error) }), 'fail'); cancelBtn.disabled = false; return; }
            toast(tr('Депозит отменён.'), 'info');
            paint(root);
        });
        // DEPOSIT_REFUND_V1 — принятый депозит возвращается тем же способом,
        // каким его взяли: отрицательный платёж по счёту депозита (сервер), а на
        // экране — одна кнопка рядом со статусом «Оплачен».
        const refundBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { color: 'var(--crit-600)' } }, 'Возврат');
        refundBtn.addEventListener('click', async () => {
            const max = Number(d.amount || 0);
            const raw = prompt(fmt('Вернуть по депозиту {no}\nПринято: {n} сум. Сколько вернуть?', { no: d.deposit_number || '', n: fmtPrice(max) }), String(max));
            if (raw === null) return;
            const amount = Math.round(Number(String(raw).replace(/\D+/g, '')) || 0);
            if (!(amount > 0)) { toast(tr('Введите сумму возврата.'), 'fail'); return; }
            refundBtn.disabled = true;
            const { error } = await supabase.rpc('refund_deposit', { deposit_id: d.id, amount });
            if (error) { toast(serverText(error.message || 'Не удалось вернуть.'), 'fail'); refundBtn.disabled = false; return; }
            toast(fmt('Возврат оформлен: {n} сум', { n: fmtPrice(amount) }), 'ok');
            paint(root);
        });

        const statusTag = d.status === 'received' ? Tag('Оплачен', { kind: 'ok', dot: true })
            : d.status === 'refunded' ? Tag('Возвращён', { kind: 'crit', dot: true })
            : d.status === 'cancelled' ? Tag('Отменён', { kind: '', dot: true })
            : Tag('Ждёт оплаты', { kind: 'warn', dot: true });

        const actions = d.status === 'pending' ? [cancelBtn, acceptBtn]
            : d.status === 'received' ? [refundBtn]
            : [];

        tbody.appendChild(h('tr', null,
            h('td', { class: 'cell-strong' }, d.deposit_number || ('#' + d.id)),
            h('td', null, d.patient_name || '—'),
            h('td', { class: 'muted' }, d.patient_mrn || '—'),
            h('td', { class: 'num', style: { fontWeight: 700 } }, fmt('{n} сум', { n: fmtPrice(d.amount) })),
            // Колонка «Способ» у ждущего депозита теперь не мёртвое «—», а сам
            // выбор: кассир отмечает, чем заплатили, в той же строке.
            // У ждущего депозита способа ещё НЕТ — его называет кассир в окне
            // приёма. Пишем это словами, а не «—»: прочерк читается как «данных
            // нет», а их и не должно быть, пока деньги не взяли.
            h('td', { class: 'muted' }, METHOD_RU[d.method] || (d.status === 'pending' ? 'выберет касса' : '—')),
            h('td', { class: 'muted' }, d.created_by_name || '—'),
            h('td', { class: 'muted' }, fmtDateTime(d.created_at)),
            h('td', null, statusTag),
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
                h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, ...actions)),
        ));
    }
    el.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                h('th', null, '№ депозита'), h('th', null, 'Пациент'), h('th', null, 'MRN'),
                h('th', { style: { textAlign: 'right' } }, 'Сумма'), h('th', null, 'Способ'),
                h('th', null, 'Кто завёл'), h('th', null, 'Создан'), h('th', null, 'Статус'), h('th', null, ''),
            )),
            tbody)));
}

function filteredRows() {
    let rows = state.rows;
    if (state.filter === 'cancelled') rows = rows.filter(r => r.status === 'void' || r.status === 'refunded');
    else if (state.filter !== 'all') rows = rows.filter(r => r.status === state.filter);
    const q = state.search.trim().toLowerCase();
    if (q) {
        rows = rows.filter(r =>
            (r.patient_name || '').toLowerCase().includes(q) ||
            (r.invoice_number || '').toLowerCase().includes(q) ||
            (r.mrn || '').toLowerCase().includes(q) ||
            (r.phone || '').toLowerCase().includes(q));
    }
    return rows;
}

function paintSearch(el, onChange) {
    clear(el);
    const inp = h('input', {
        type: 'text', value: state.search,
        placeholder: 'Поиск: счёт, пациент, MRN, телефон…',
        style: {
            height: '36px', padding: '0 12px', width: '340px', maxWidth: '100%',
            border: '1px solid var(--ink-200)', borderRadius: '9px',
            fontSize: '12.5px', fontFamily: 'inherit',
        },
    });
    let tmr = null;
    inp.addEventListener('input', () => {
        clearTimeout(tmr);
        tmr = setTimeout(() => { state.search = inp.value; onChange(); }, 200);
    });
    const shown = filteredRows().length;
    const total = state.counts ? state.counts.all.n : state.rows.length;
    el.appendChild(h('div', { class: 'row', style: { alignItems: 'center', gap: '10px', margin: '2px 0 12px' } },
        inp,
        h('span', { class: 'grow' }),
        h('span', { class: 'muted', style: { fontSize: '12px' } }, 'Показано ', h('strong', null, String(shown)), ' из ' + total),
    ));
    // keep focus while typing (repaint replaces the node)
    if (state.search) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
}

function paintTable(el, root) {
    clear(el);
    if (state.filter === 'deposits') { paintDeposits(el, root); return; }
    if (state.filter === 'unassigned') { paintUnassigned(el, root); return; }   // CASH_DEPOSIT_V1
    const rows = filteredRows();
    if (!rows.length) {
        el.appendChild(h('div', { class: 'empty' }, state.day
            ? fmt('За {d} счетов нет.', { d: dayRu(state.day) })
            : 'Нет счетов по выбранному фильтру.'));
        return;
    }
    const th = (t, right) => h('th', { style: right ? { textAlign: 'right' } : null }, t);
    const tbody = h('tbody');
    for (const inv of rows) tbody.appendChild(invoiceRow(inv, root));
    el.appendChild(h('div', { style: { overflowX: 'auto' } },
        h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
                th('Пациент'), th('Услуга'), th('Врач'), th('Создан'),
                th('Сумма', true), th('Оплачено', true), th('Долг', true),
                th('Оплата'), th('Статус'), th('Действие'),
            )),
            tbody,
        ),
    ));
}

// INVOICE_DELETE_V1 — удаление отменённого счёта видит только главный админ.
//
// Проверка здесь — вежливость, а не защита: она прячет кнопку, которая всё
// равно ответила бы отказом. Право решает СЕРВЕР (rpc/cashier.js:
// deleteInvoice, роли ['admin']), и обойти его, дёрнув RPC напрямую, нельзя.
function isGeneralAdmin() {
    const u = (typeof window !== 'undefined' && window.easymed && window.easymed.state && window.easymed.state.user) || null;
    if (!u) return false;
    if (u.is_super_admin === true || u.is_admin === true) return true;
    const extra = Array.isArray(u.extra_roles) ? u.extra_roles : [];
    return [u.role, ...extra].includes('admin');
}

function invoiceRow(inv, root) {
    const balance = Math.max(Math.round((inv.total_amount - inv.paid_amount) * 100) / 100, 0);
    const cancelled = inv.status === 'void' || inv.status === 'refunded';
    const discountPct = (inv.subtotal > 0 && inv.discount_amount > 0)
        ? Math.round(inv.discount_amount / inv.subtotal * 10000) / 100 : 0;

    const svcText = (inv.first_item || '—')
        + (inv.items_count > 1 ? ' ' + fmt('+{n} ещё', { n: inv.items_count - 1 }) : '')   // CASHIER_I18N_V1 — было английское «more»
        + (discountPct > 0 ? ` (скидка ${discountPct}%)` : '');
    const methods = inv.methods ? inv.methods.split(',').map(m => METHOD_RU[m] || m).join(', ') : '—';

    // CASHIER_DAY_VIEW_V1 — архив только читают. Кнопки, двигающие деньги,
    // убраны не из недоверия к серверу (он всё равно проведёт платёж в ТЕКУЩУЮ
    // смену), а потому что нажать «Оплатить» в списке за 18-е и получить платёж
    // от 20-го — это ровно та путаница, ради которой раздел и открывали.
    // Печать чека и счёта остаётся: за старым документом сюда и приходят.
    const readOnly = state.historical;

    const payBtn = (!readOnly && !cancelled && balance > 0)
        ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => payModal(root, inv, balance) },
            Icon('Wallet', { size: 13 }), ' Оплатить')
        : null;
    // CASHIER_REFUND_V1 — money was taken → offer the refund flow.
    const refundBtn = (!readOnly && !cancelled && inv.paid_amount > 0)
        ? h('button', {
            type: 'button', title: 'Возврат оплаты',
            onclick: () => openInvoiceRefund(inv, root),
            style: {
                width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer',
                border: '1px solid var(--warn-200, #fde68a)', background: 'var(--white, #fff)',
                color: 'var(--warn-700, #b45309)', display: 'inline-grid', placeItems: 'center',
            },
        }, Icon('Repeat', { size: 13 }))
        : null;
    const voidBtn = (!readOnly && !cancelled && inv.paid_amount <= 0)
        ? h('button', {
            type: 'button', title: 'Отменить счёт',
            onclick: () => voidModal(root, inv),
            style: {
                width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer',
                border: '1px solid var(--crit-200, #fecaca)', background: 'var(--white, #fff)',
                color: 'var(--crit-600, #dc2626)', display: 'inline-grid', placeItems: 'center',
            },
        }, Icon('X', { size: 13 }))
        : null;

    // REPRINT_DOCS_V1 — перепечатка чека и счёта ПО ЛЮБОЙ строке, включая уже
    // оплаченные. Раньше чек печатался ровно один раз — в момент приёма оплаты
    // (printFiscalCheck внутри payModal), и больше взять его было негде: у
    // оплаченного счёта в столбце «Действие» оставалась только кнопка возврата.
    // Пациент, потерявший чек, или лаборатория, которой он нужен как талон,
    // оставались ни с чем.
    const iconBtn = (title, icon, onclick, color, border) => h('button', {
        type: 'button', title, onclick,
        style: {
            width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer',
            border: '1px solid ' + border, background: 'var(--white, #fff)',
            color, display: 'inline-grid', placeItems: 'center',
        },
    }, Icon(icon, { size: 13 }));

    // Чек — только когда деньги действительно приняты: чек на неоплаченный
    // счёт был бы документом о несуществующем платеже.
    const checkBtn = moneyReceived(inv)
        ? iconBtn('Печать чека', 'Wallet',
            () => reprintCheck(inv),
            'var(--primary-700)', 'var(--primary-200, #b6e2d6)')
        : null;
    // CASHIER_NO_INVOICE_PRINT_V1 — счёт из кассы не печатается вовсе.
    //
    // Раньше кнопка была, потом её ограничили оплаченными строками
    // (CASHIER_NO_UNPAID_PRINT_V1): на бланке счёта стоят НОМЕРА ОЧЕРЕДИ, и с
    // ним пациента принимают — кассир мог взять наличные, напечатать счёт
    // вместо чека, и платежа в базе не осталось бы. Теперь кнопки нет совсем:
    // касса выдаёт ЧЕК, документ о принятых деньгах, и другого печатать ей
    // незачем.
    //
    // Регистратуры это НЕ касается: там бланк счёта и нужен — с ним пациента
    // отправляют в кассу (visit-wizard.js, visit-modal.js).

    // INVOICE_DELETE_V1 — уборка списка: отменённые счета копятся десятками и
    // мешают искать рабочие. Только отменённые, только без платежей, только
    // главный админ — на 'refunded' кнопки нет, за возвратом стоят деньги.
    const deletable = !readOnly && inv.status === 'void' && !(inv.paid_amount > 0) && isGeneralAdmin();
    const deleteBtn = deletable
        ? iconBtn('Удалить отменённый счёт', 'Trash', async () => {
            const label = (inv.invoice_number || ('#' + inv.id)) + ' · ' + (inv.patient_name || '');
            if (!confirm(fmt('Удалить отменённый счёт {label} безвозвратно?\n\nУслуги пациента останутся, удаляется только сам документ.', { label }))) return;
            const { error } = await supabase.rpc('delete_invoice', { invoice_id: inv.id });
            if (error) { toast(serverText(error.message || 'Не удалось удалить счёт.'), 'fail'); return; }
            toast(tr('Счёт удалён.'), 'ok');
            await paint(root);
        }, 'var(--crit-600, #dc2626)', 'var(--crit-200, #fecaca)')
        : null;

    return h('tr', null,
        // CASHIER_ROW_FIT_V1 — the patient cell needs a width floor and its own
        // no-wrap, exactly like the service cell below.
        //
        // Every other column in this 10-column table either states a width or
        // holds short text, so the browser took all of its slack out of this
        // one — collapsing «Test Test · P-26-69912 · +998 95 000 00 20» into a
        // six-line stack one word wide. Truncating with an ellipsis (and the
        // full value in the tooltip) keeps the row one line tall no matter how
        // long the name or how narrow the window.
        h('td', { style: { minWidth: '210px' } }, h('div', { class: 'row', style: { gap: '10px', flexWrap: 'nowrap' } },
            Avatar({ initials: initials(inv.patient_name || '?'), color: avColor(inv.id) }),
            h('div', { style: { minWidth: 0 } },
                h('div', { class: 'cell-strong', style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, title: inv.patient_name || '' }, inv.patient_name || '—'),
                h('div', { class: 'muted', style: { fontSize: '11px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                    [inv.mrn, inv.phone].filter(Boolean).join(' · ')),
                // COVERAGE_SPLIT_V1 — платит не пациент: видно ещё в списке, до
                // открытия окна оплаты, иначе кассир потянется взять эти деньги.
                inv.payer_id ? h('span', {
                    style: {
                        display: 'inline-block', marginTop: '3px', padding: '1px 8px', borderRadius: '999px',
                        fontSize: '10.5px', fontWeight: 700, whiteSpace: 'nowrap',
                        background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                    },
                    title: 'Счёт выставлен плательщику — не долг пациента',
                }, 'платит ' + (inv.payer_name || 'плательщик')) : null,
            ),
        )),
        h('td', { style: { maxWidth: '260px' } }, h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, svcText)),
        h('td', null, inv.doctor_name || '—'),
        // CASHIER_ROW_FIT_V1 — «16 августа 2026 г. в 21:25» in the tabular font
        // demanded more width than any other column and is what starved the
        // patient cell. In a list the cashier scans by row, the day and time are
        // what matter; the full form stays in the tooltip.
        h('td', { class: 'num', style: { fontSize: '12px', whiteSpace: 'nowrap' }, title: fmtRuLong(inv.created_at) },
            fmtRuNumeric(inv.created_at)),
        h('td', { class: 'num', style: { textAlign: 'right', fontWeight: 600 } }, fmtPrice(inv.total_amount)),
        h('td', { class: 'num', style: { textAlign: 'right', color: 'var(--ok-700)', fontWeight: 600 } }, fmtPrice(inv.paid_amount)),
        h('td', { class: 'num', style: { textAlign: 'right', color: balance > 0 && !cancelled ? 'var(--crit-600)' : 'var(--ink-500)', fontWeight: 700 } },
            cancelled ? '—' : fmtPrice(balance)),
        h('td', null, methods),
        h('td', null, invStatusTag(inv.status)),
        h('td', null, h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } },
            payBtn, checkBtn, refundBtn, voidBtn, deleteBtn)),   // REPRINT_DOCS_V1 — чек доступен и после оплаты
    );
}

function payModal(root, inv, balance) {
    // SPLIT_PAY_V1 — счёт можно оплатить одним или НЕСКОЛЬКИМИ способами сразу
    // (например: часть наличными, часть картой или эквайрингом). Каждая строка —
    // способ + сумма; все строки проводятся одной транзакцией (record_payment_split),
    // каждая часть попадает в смену отдельной строкой по своему способу.
    let providers = [];
    const tenders = [{ method: 'cash', amount: balance, providerId: '' }];

    // WALLET_PAY_V1 — «Кошелёк»: депозит, который пациент внёс раньше.
    //
    // Баланс спрашиваем у сервера (deposit_balance) — той же формулой, что
    // считает карточка пациента: две копии арифметики разошлись бы, и касса
    // обещала бы деньги, которых нет. Пока ответ не пришёл — способа нет:
    // кнопка, которая может ответить отказом, хуже её отсутствия.
    //
    // Отказ сервера — это НЕ «денег нет». Раньше здесь оба случая молча
    // сходились в ноль, и когда список счетов перестал отдавать patient_id,
    // кнопка «Кошелёк» пропала у всех пациентов сразу — без единой записи хоть
    // где-нибудь. Кнопку по-прежнему не показываем (остаток неизвестен — значит
    // обещать нечего), но теперь об этом хотя бы видно в консоли.
    let walletBal = 0;
    const walletFailed = (why) => {
        walletBal = 0;
        console.warn('[wallet] остаток депозита не получен:', why,
            '| patient_id =', inv.patient_id);
    };
    const walletReady = supabase.rpc('deposit_balance', { patient_id: inv.patient_id })
        .then(({ data, error }) => {
            if (error) return walletFailed(error.message || error);
            walletBal = (data && Number(data.balance)) || 0;
        })
        .catch((e) => walletFailed((e && e.message) || e));

    // USD_PAY_V1 — курс OFB на сегодня подставляется в строку «Доллары». Не пришёл
    // (нет курса, сервер не ответил) — кассир впишет курс сам: оплата долларами
    // от этого не зависит.
    let fx = null;
    const fxReady = supabase.rpc('fx_rate_for', {})
        .then(({ data }) => { fx = data && data.rate ? data : null; })
        .catch(() => { fx = null; });

    // PAY_DETAILS_V1 — кассир (и пациент у окна) должны видеть, ЗА ЧТО платят:
    // в списке счетов есть только первая позиция и «+N ещё». Тянем строки счёта
    // и показываем их прямо в окне оплаты — состав, скидка и итог.
    const linesEl = h('div');   // .modal-body — это grid с gap, свой отступ не нужен
    const money = (n) => h('span', { class: 'num', style: { whiteSpace: 'nowrap' } }, fmtPrice(n) + ' сум');
    const totalRow = (label, value, opts = {}) => h('div', {
        style: {
            display: 'flex', gap: '10px', alignItems: 'baseline',
            padding: '4px 0', fontSize: opts.strong ? '13.5px' : '12.5px',
            fontWeight: opts.strong ? 800 : 500,
            color: opts.color || (opts.strong ? 'var(--ink-900)' : 'var(--ink-600)'),
        },
    }, h('span', { style: { flex: 1 } }, label), value);

    // SVC_UNPAID_REMOVE_AT_DESK_V1 — убрать услугу из счёта у окошка.
    //
    // После удаления окно ЗАКРЫВАЕТСЯ, а список перезагружается. Это не лень:
    // «Вносит пациент», остаток и разбивка по способам посчитаны от СТАРОГО
    // итога, и оставить окно открытым значит дать кассиру принять сумму за
    // услугу, которой в счёте больше нет. Пересчитать их на месте можно, но
    // любая забытая величина здесь стоит чужих денег — дешевле заставить
    // открыть счёт заново и увидеть настоящую сумму.
    //
    // Пустой счёт сервер удаляет целиком (remove_unpaid_service), поэтому
    // открывать заново будет нечего — список это покажет сам.
    const removeLine = async (item, vs, lineCount) => {
        const name = item.description || (item.services && item.services.name) || tr('услугу');
        const last = lineCount <= 1;
        const msg = last
            ? fmt('Убрать «{name}»?\n\nЭто последняя услуга в счёте — счёт будет удалён целиком.', { name })
            : fmt('Убрать «{name}» из счёта?\n\nУслуга вернётся к пациенту неоплаченной, сумма счёта уменьшится.', { name });
        if (!window.confirm(msg)) return;
        try {
            const { error } = await supabase.rpc('remove_unpaid_service', { visit_service_id: vs.id });
            if (error) throw new Error(error.message || 'Не удалось убрать услугу.');
            toast(last ? tr('Счёт удалён — услуг в нём не осталось.') : fmt('«{name}» убрана из счёта.', { name }), 'ok');
            document.querySelectorAll('.modal').forEach((m) => m.remove());
            await paint(root);
        } catch (e) {
            toast(serverText((e && e.message) || 'Не удалось убрать услугу.'), 'fail');
        }
    };

    const renderLines = (items, vsByItem = new Map()) => {
        clear(linesEl);
        if (!items) {   // ещё грузятся
            linesEl.appendChild(h('div', { class: 'muted', style: { fontSize: '12px', padding: '10px 12px' } }, 'Загрузка состава счёта…'));
            return;
        }
        const box = h('div', {
            style: {
                border: '1px solid var(--ink-100)', borderRadius: '12px',
                padding: '10px 12px', background: 'var(--white, #fff)',
            },
        });
        box.appendChild(h('div', {
            style: { fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ink-500)', marginBottom: '6px' },
        }, 'За что платим'));

        // COVERAGE_SPLIT_V1 — счёт может быть выставлен НЕ пациенту: эти деньги
        // с него брать нельзя, они придут от организации по договору.
        if (inv.payer_id) {
            box.appendChild(h('div', {
                style: {
                    display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px',
                    padding: '9px 12px', borderRadius: '10px',
                    background: 'var(--warn-50, #fffbeb)', color: 'var(--warn-700, #b45309)',
                    fontSize: '12.5px', fontWeight: 700, lineHeight: '1.35',
                },
            }, Icon('Warning', { size: 15 }),
                h('span', null, 'Счёт выставлен на ', inv.payer_name || 'плательщика',
                    h('span', { style: { display: 'block', fontWeight: 500 } }, 'Это не долг пациента — оплата приходит от плательщика.'))));
        }

        if (!items.length) {
            box.appendChild(h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Состав счёта недоступен.'));
        } else {
            // Длинный счёт не должен выдавливать кнопки за край экрана.
            const list = h('div', { style: { maxHeight: '190px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } });
            // SVC_UNPAID_REMOVE_AT_DESK_V1 — убрать строку можно, только пока
            // по счёту НЕ БЫЛО ДЕНЕГ. Проверку повторяет и сервер; здесь она
            // для того, чтобы кнопки просто не было там, где она откажет.
            const editable = (Number(inv.paid_amount) || 0) === 0 && inv.status === 'unpaid';
            for (const it of items) {
                const qty = Number(it.quantity) || 1;
                const vs = vsByItem.get(it.id);
                const done = vs && (vs.status === 'completed' || vs.status === 'in_progress');
                const canRemove = editable && vs && !done && items.length > 0;

                // Уже оказанную услугу не убираем — её сделали, и счёт за неё
                // выставлен по факту. Говорим это словом вместо кнопки: иначе
                // кассир ищет пропавший крестик.
                // Крестик РИСОВАННЫЙ (Icon('X')), а не текстовый символ «✕»:
                // глиф берётся из системного шрифта, у каждого он своей
                // толщины и своей высоты, и на ленте счёта это выглядело
                // кривой наклейкой. Иконка — те же линии, что у всех кнопок.
                //
                // Красный и БЕЗ рамки: рамка делала из него кнопку размером с
                // соседнюю сумму и спорила с ней за внимание. Действие
                // разрушающее, поэтому цвет красный сразу, а не по наведению —
                // кассир должен видеть, что это не «свернуть» и не «подробнее».
                const tail = canRemove
                    ? h('button', {
                        type: 'button', title: 'Убрать услугу из счёта',
                        'aria-label': 'Убрать услугу из счёта',
                        style: {
                            flex: '0 0 auto', width: '20px', height: '20px', padding: 0,
                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                            border: 'none', borderRadius: '50%', background: 'transparent',
                            color: 'var(--crit-600, #dc2626)', cursor: 'pointer',
                            opacity: '0.75', transition: 'opacity .12s, background .12s',
                        },
                        onmouseenter: (e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.background = 'var(--crit-50, #fef2f2)'; },
                        onmouseleave: (e) => { e.currentTarget.style.opacity = '0.75'; e.currentTarget.style.background = 'transparent'; },
                        onclick: () => removeLine(it, vs, items.length),
                    }, Icon('X', { size: 14 }))
                    : (done ? h('span', { class: 'muted', style: { flex: '0 0 auto', fontSize: '11px' } }, 'оказана') : null);

                list.appendChild(h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', padding: '3px 0', fontSize: '12.5px' } },
                    h('span', { style: { flex: 1, minWidth: 0, color: 'var(--ink-800)' } },
                        it.description || (it.services && it.services.name) || 'Услуга',
                        qty > 1 ? h('span', { class: 'muted', style: { marginLeft: '6px' } }, '×' + qty) : null),
                    money(it.total),
                    tail));
            }
            box.appendChild(list);
        }

        const sub = Number(inv.subtotal) || 0;
        const disc = Number(inv.discount_amount) || 0;
        const paid = Number(inv.paid_amount) || 0;
        box.appendChild(h('div', { style: { borderTop: '1px solid var(--ink-100)', marginTop: '8px', paddingTop: '6px' } },
            disc > 0 ? totalRow('Подытог', money(sub)) : null,
            disc > 0 ? totalRow('Скидка', h('span', { class: 'num', style: { color: 'var(--crit-600, #dc2626)', whiteSpace: 'nowrap' } }, '−' + fmtPrice(disc) + ' сум')) : null,
            totalRow('Итого по счёту', money(inv.total_amount), { strong: true }),
            // Частично оплаченный счёт: видно, что уже внесено и сколько осталось.
            paid > 0 ? totalRow('Уже оплачено', h('span', { class: 'num', style: { color: 'var(--ok-700, #047857)', whiteSpace: 'nowrap' } }, fmtPrice(paid) + ' сум')) : null,
            paid > 0 ? totalRow('К оплате', money(balance), { strong: true }) : null,
        ));
        linesEl.appendChild(box);
    };
    renderLines(null);
    // SVC_UNPAID_REMOVE_AT_DESK_V1 — вместе с позициями тянем строки визита:
    // убирать умеет remove_unpaid_service, а он работает по visit_service_id.
    // Статус строки нужен здесь же: уже оказанную услугу сервер убрать не даст,
    // и кнопку на ней показывать нечестно — обещание, которое не исполнится.
    (async () => {
        const itemsRes = await supabase.from('invoice_items')
            .select('id, description, quantity, unit_price, total, services(id, name)')
            .eq('invoice_id', inv.id);
        if (itemsRes.error) console.warn('[cashier] invoice_items:', itemsRes.error.message);
        const items = itemsRes.data || [];
        let vsByItem = new Map();
        if (items.length) {
            const { data: vs, error: vsErr } = await supabase.from('visit_services')
                .select('id, invoice_item_id, status')
                .in('invoice_item_id', items.map((i) => i.id));
            if (vsErr) console.warn('[cashier] visit_services:', vsErr.message);
            vsByItem = new Map((vs || []).map((r) => [r.invoice_item_id, r]));
        }
        renderLines(items, vsByItem);
    })();

    const bodyEl = h('div');
    // DEBT_BTN_V1 / PAY_SUMMARY_V2 — итог оплаты. Раньше это были две строки
    // моноширинным шрифтом на сером фоне: подпись и сумма сливались, а «Счёт
    // закрывается полностью» читалось как ещё одна цифра. Теперь — сумма
    // крупно справа, а под ней ЦВЕТНАЯ плашка с исходом: закрыт / долг / перебор.
    const payAmountEl = h('span', { class: 'num', style: { fontSize: '22px', fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-0.02em', whiteSpace: 'nowrap' } });
    const statusIcoEl = h('span', { style: { display: 'inline-flex', flexShrink: '0' } });
    const statusTxtEl = h('span', { style: { flex: '1', minWidth: '0' } });
    const statusAmtEl = h('span', { class: 'num', style: { fontWeight: 800, whiteSpace: 'nowrap' } });
    const statusEl = h('div', {
        style: {
            display: 'flex', alignItems: 'center', gap: '8px',
            padding: '9px 12px', borderRadius: '10px',
            fontSize: '13px', fontWeight: 700, lineHeight: '1.3',
        },
    }, statusIcoEl, statusTxtEl, statusAmtEl);
    // USD_PAY_V1 — лишнее от долларов: сдачей сумами или на депозит (выбирает кассир).
    const leftoverEl = h('div', { style: { display: 'none', flexWrap: 'wrap', gap: '6px' } });
    // USD_PAY_V1 — мягкое предупреждение: сдачи больше, чем сумов в кассе по учёту.
    const tillEl = h('div', { style: { display: 'none', fontSize: '11.5px', color: 'var(--warn-700, #b45309)' } });
    let busy = false;      // «Принять оплату» или «Оставить как долг» уже в пути
    let debtBtnEl = null;

    const hintEl = h('div', {
        style: {
            marginTop: '2px', padding: '12px 14px',
            background: 'var(--white, #fff)', border: '1px solid var(--ink-100)',
            borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '10px',
        },
    },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px' } },
            h('span', { style: { flex: '1', fontSize: '12.5px', fontWeight: 600, color: 'var(--ink-600)' } }, 'Вносит пациент'),
            payAmountEl,
            h('span', { style: { fontSize: '12.5px', color: 'var(--ink-500)' } }, 'сум')),
        statusEl, leftoverEl, tillEl);

    const styleBtn = (el, active) => {
        el.style.border = active ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)';
        el.style.background = active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)';
        el.style.color = active ? 'var(--primary-700)' : 'var(--ink-700)';
    };
    const tendered = () => tenders.reduce((s2, t) => s2 + (Number(t.amount) || 0), 0);
    // Сколько можно списать с депозита в ЭТУ строку: остаток кошелька и остаток
    // по счёту за вычетом того, что уже вносится другими способами.
    const capWallet = (t, want) => {
        const others = tenders.reduce((s2, x) => s2 + (x === t ? 0 : (Number(x.amount) || 0)), 0);
        return clampWalletAmount(want, walletBal, Math.round((balance - others) * 100) / 100);
    };
    const refreshHint = () => {
        const sum = tendered();
        const left = Math.round((balance - sum) * 100) / 100;
        payAmountEl.textContent = fmtPrice(sum);
        // USD_PAY_V1 — то же, что насчитает сервер (fx.js payPlan).
        const usdT = tenders.find((x) => x.method === 'usd');
        let plan = payPlan({ balance, tenders });
        // Выбор «сдача / депозит» сделан для ТОГО лишнего. Лишнее изменилось
        // (доллары, курс, другие части) — выбор не действует: спросим заново.
        if (usdT && usdT.leftover && usdT.leftoverFor !== plan.excess) {
            usdT.leftover = null; usdT.leftoverFor = null;
            plan = payPlan({ balance, tenders });
        }

        // PAY_SUMMARY_V2 — исход одной фразой, без арифметики в уме у кассира.
        let ico, text, amount, fg, bg;
        const WARN = ['Warning', 'var(--warn-700, #b45309)', 'var(--warn-50, #fffbeb)'];
        const CRIT = ['Warning', 'var(--crit-700, #b91c1c)', 'var(--crit-50, #fef2f2)'];
        const OK = ['Check', 'var(--ok-700, #047857)', 'var(--ok-50, #ecfdf5)'];
        if (usdT && plan.usd && plan.overpaidOther) {
            [ico, fg, bg] = CRIT;
            text = 'Сумма других способов больше остатка'; amount = fmtPrice(-left) + ' сум';
        } else if (usdT && plan.usdUseless) {
            [ico, fg, bg] = CRIT;
            text = 'Другие способы уже закрыли счёт — уберите доллары'; amount = '';
        } else if (left > 0) {
            [ico, fg, bg] = WARN;
            text = 'Останется долг';        amount = fmtPrice(left) + ' сум';
        } else if (left < 0 && usdT && plan.needLeftover && !plan.leftover) {
            [ico, fg, bg] = WARN;
            text = 'Лишние — выберите ниже'; amount = fmtPrice(plan.excess) + ' сум';
        } else if (left < 0 && usdT && plan.needLeftover && plan.leftover === 'deposit') {
            [ico, fg, bg] = WARN;
            text = 'Лишние уйдут на депозит пациента'; amount = fmtPrice(plan.excess) + ' сум';
        } else if (left < 0 && usdT && plan.usd && Math.round(-left) === 0) {
            // копеечное лишнее («сдача 0 сум») — для кассира счёт просто закрыт
            [ico, fg, bg] = OK;
            text = 'Счёт закрывается полностью'; amount = '';
        } else if (left < 0) {
            [ico, fg, bg] = CRIT;
            text = 'Сдача пациенту';        amount = fmtPrice(-left) + ' сум';
        } else {
            [ico, fg, bg] = OK;
            text = 'Счёт закрывается полностью'; amount = '';
        }
        statusEl.style.background = bg;
        statusEl.style.color = fg;
        clear(statusIcoEl);
        statusIcoEl.appendChild(Icon(ico, { size: 15 }));
        statusTxtEl.textContent = tr(text);
        statusAmtEl.textContent = amount;

        // USD_PAY_V1 — выбор для лишнего. Только когда он нужен: копеечное лишнее
        // (меньше 1 сума или депозит на $0.00) — всегда сдача, сервер решает так же.
        clear(leftoverEl);
        if (usdT && plan.needLeftover && !plan.overpaidOther) {
            leftoverEl.style.display = 'flex';
            leftoverEl.appendChild(h('span', { style: { flex: '1 1 100%', fontSize: '12px', fontWeight: 600 } },
                fmt('Лишние {n} сум:', { n: fmtPrice(plan.excess) })));
            // Счёт без пациента: депозиту не на чей счёт лечь.
            const opts = [['change', 'Сдача сумами']];
            if (inv.patient_id) opts.push(['deposit', 'На депозит пациента']);
            else if (usdT.leftover === 'deposit') usdT.leftover = null;
            const excessNow = plan.excess;
            for (const [v, l] of opts) {
                const b = h('button', {
                    type: 'button',
                    style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
                    onclick: () => { usdT.leftover = v; usdT.leftoverFor = excessNow; refreshHint(); },
                }, l);
                styleBtn(b, usdT.leftover === v);
                leftoverEl.appendChild(b);
            }
        } else {
            leftoverEl.style.display = 'none';
            if (usdT) { usdT.leftover = null; usdT.leftoverFor = null; }
        }

        // Сдача больше, чем сумов в кассе по учёту: мягкое предупреждение, оплату
        // не блокирует (касса уходить в минус по замыслу может).
        if (usdT && plan.leftover === 'change' && plan.excess >= 1
            && Number.isFinite(state.drawerUzs) && plan.excess > state.drawerUzs) {
            tillEl.style.display = 'block';
            tillEl.textContent = fmt('В кассе по учёту {n} сум — сдачи может не хватить', { n: fmtPrice(state.drawerUzs) });
        } else {
            tillEl.style.display = 'none';
            tillEl.textContent = '';
        }
    };

    // USD_PAY_V1 — подпись под курсом и мягкое предупреждение о расхождении.
    // Живёт отдельно от render(): курс приходит позже, а перерисовка строки сбила
    // бы кассиру курсор посреди набора.
    let rateNoteEl = null, rateWarnEl = null;
    const paintRateNote = () => {
        if (!rateNoteEl) return;
        const usdT = tenders.find((x) => x.method === 'usd');
        const r = fx && fx.rate;
        const d = r && r.day ? String(r.day).split('-').reverse().join('.') : '';
        rateNoteEl.style.color = r && !fx.stale ? 'var(--ink-500)' : 'var(--warn-700, #b45309)';
        rateNoteEl.textContent = !r ? tr('Курс неизвестен — впишите курс')
            : fx.stale ? (d ? fmt('Курс от {d} — сегодняшнего ещё нет', { d }) : tr('Курс не сегодняшний'))
            : (r.source === 'manual' ? (d ? fmt('Курс на {d} (вручную)', { d }) : tr('Курс (вручную)')) : (d ? fmt('OFB на {d}', { d }) : 'OFB'));
        const far = r && usdT && usdT.rate && Math.abs(usdT.rate - r.buy) / r.buy > 0.1;
        rateWarnEl.style.display = far ? 'block' : 'none';
        rateWarnEl.textContent = far ? fmt('Курс сильно отличается от OFB ({rate})', { rate: formatRate(r.buy) }) : '';
    };

    // Баланс приходит асинхронно — как только он известен, ряд способов
    // перерисовывается вместе с кнопкой «Кошелёк».
    walletReady.then(() => { try { render(); } catch (e) {} });
    // USD_PAY_V1 — курс пришёл позже, чем кассир нажал «Доллары»: подставляем его
    // в строку, где курса ещё нет.
    fxReady.then(() => {
        let filled = false;
        for (const t of tenders) {
            // только в строку, где курс никто не вписывал: набранное кассиром не трогаем
            if (t.method === 'usd' && !t.rate && !t.rateTouched && fx && fx.rate) {
                t.rate = fx.rate.buy; t.amount = t.usd ? usdValue(t.usd, t.rate) : 0; filled = true;
            }
        }
        if (filled) { try { render(); } catch (e) {} }   // иначе перерисовка отняла бы фокус
        else paintRateNote();
    });

    const render = () => {
        clear(bodyEl);
        rateNoteEl = null; rateWarnEl = null;
        tenders.forEach((t, i) => {
            const row = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '10px', marginBottom: '8px' } });
            // WALLET_PAY_V1 — кошелёк появляется в ряду способов, только когда на
            // нём есть деньги: пустая кнопка «Кошелёк» у пациента без депозита —
            // это выбор, который всегда заканчивается отказом.
            const methods = [['cash', 'Наличные'], ['card', 'Карта'], ['acquiring', 'Эквайринг']];
            if (walletBal > 0) methods.push(['wallet', 'Кошелёк']);
            // USD_PAY_V1 — доллары: одна строка на оплату (так считает и сервер).
            if (t.method === 'usd' || !tenders.some((x) => x.method === 'usd')) methods.push(['usd', 'Доллары']);
            const btnRow = h('div', { style: { display: 'flex', gap: '6px' } },
                ...methods.map(([v, l]) => {
                    const b = h('button', {
                        type: 'button',
                        style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
                        onclick: () => {
                            const was = t.method;
                            t.method = v;
                            // USD_PAY_V1 — доллары и сумы не смешиваются в одной строке:
                            // при смене способа строка начинается заново.
                            if (v === 'usd' && was !== 'usd') {
                                t.usd = null; t.usdRaw = null; t.usdBad = ''; t.leftover = null; t.leftoverFor = null; t.rateTouched = false;
                                t.rate = fx && fx.rate ? fx.rate.buy : null;
                                t.amount = 0;
                            } else if (was === 'usd' && v !== 'usd') {
                                const others = tenders.reduce((s2, x) => s2 + (x === t ? 0 : (Number(x.amount) || 0)), 0);
                                t.usd = null; t.usdRaw = null; t.usdBad = ''; t.rate = null; t.leftover = null; t.leftoverFor = null;
                                t.amount = Math.max(0, Math.round((balance - others) * 100) / 100);
                            }
                            if (v === 'acquiring' && !t.providerId && providers.length === 1) t.providerId = String(providers[0].id);
                            // С кошелька нельзя взять больше, чем на нём лежит:
                            // подрезаем сумму сразу, а не отказом после нажатия
                            // «Принять оплату».
                            if (v === 'wallet') t.amount = capWallet(t, t.amount);
                            render();
                        },
                    }, l);
                    styleBtn(b, t.method === v);
                    return b;
                }));
            row.appendChild(btnRow);

            // Остаток кошелька — прямо под кнопками, чтобы кассир видел цифру, а
            // не выяснял её отказом.
            if (walletBal > 0) {
                row.appendChild(h('div', {
                    style: {
                        display: 'flex', gap: '8px', alignItems: 'baseline', marginTop: '6px',
                        fontSize: '11.5px',
                        color: t.method === 'wallet' ? 'var(--primary-700)' : 'var(--ink-500)',
                    },
                },
                    h('span', { style: { flex: 1 } }, 'На кошельке пациента'),
                    h('span', { class: 'num', style: { fontWeight: 700 } }, fmtPrice(walletBal) + ' сум')));
                // Кошелька не хватает на весь счёт — говорим об этом СРАЗУ и
                // называем недостающую сумму, чтобы кассир добавил второй способ,
                // а не выяснял предел, упираясь в него полем ввода.
                if (t.method === 'wallet' && walletBal < balance) {
                    row.appendChild(h('div', {
                        style: { marginTop: '4px', fontSize: '11.5px', color: 'var(--warn-700, #b45309)' },
                    }, 'Не хватает ' + fmtPrice(Math.round((balance - walletBal) * 100) / 100)
                       + ' сум — добавьте второй способ оплаты.'));
                }
            }

            if (t.method !== 'usd') {
                // MONEY_INPUT_V1 — текстовое поле с живым разделением тысяч
                // («40 000»); в t.amount хранится чистое число.
                const amtInp = h('input', {
                    type: 'text', inputmode: 'numeric', autocomplete: 'off',
                    value: t.amount ? fmtPrice(t.amount) : '',
                    placeholder: 'Сумма',
                    style: { flex: '1', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '14px', textAlign: 'right' },
                });
                amtInp.addEventListener('input', () => {
                    const digits = amtInp.value.replace(/\D+/g, '');
                    const num = digits ? Number(digits) : 0;
                    const caretFromEnd = amtInp.value.length - (amtInp.selectionStart ?? amtInp.value.length);
                    amtInp.value = digits ? fmtPrice(num) : '';
                    const pos = Math.max(0, amtInp.value.length - caretFromEnd);
                    try { amtInp.setSelectionRange(pos, pos); } catch (e) {}
                    // WALLET_CAP_V1 — раньше подрезка стояла только на переключении
                    // способа, и набрать с депозита можно было любую сумму: окно
                    // показывало «Сдача пациенту» по счёту, который кошелёк и так
                    // закрывал. Поле просто перестаёт расти на потолке — это
                    // объясняет предел лучше, чем отказ после «Принять оплату».
                    t.amount = t.method === 'wallet' ? capWallet(t, num) : num;
                    if (t.amount !== num) {
                        amtInp.value = t.amount ? fmtPrice(t.amount) : '';
                        try { amtInp.setSelectionRange(amtInp.value.length, amtInp.value.length); } catch (e) {}
                    }
                    refreshHint();
                });
                const rmBtn = tenders.length > 1
                    ? h('button', { type: 'button', title: 'Убрать', style: { flex: '0 0 34px', cursor: 'pointer', border: '1px solid var(--ink-200)', borderRadius: '9px', background: 'var(--white, #fff)', color: 'var(--crit-600, #dc2626)', fontWeight: 700 },
                        onclick: () => { tenders.splice(i, 1); render(); } }, '×')
                    : null;
                row.appendChild(h('div', { style: { display: 'flex', gap: '6px', marginTop: '7px' } }, amtInp, rmBtn));

            } else {
                // USD_PAY_V1 — доллары (целые) × курс (до 2 знаков) = сумы; сумы
                // считает и сервер, окно лишь показывает то же до нажатия.
                const valueEl = h('div', { class: 'num', style: { marginTop: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--ink-800)' } });
                const recalc = () => {
                    t.amount = t.usd && t.rate ? usdValue(t.usd, t.rate) : 0;
                    if (t.usdBad) {
                        valueEl.style.color = 'var(--crit-700, #b91c1c)';
                        valueEl.textContent = t.usdBad;
                    } else {
                        valueEl.style.color = 'var(--ink-800)';
                        // сгруппировано рядом с полем: $1 000 и $10 000 не спутать
                        valueEl.textContent = t.usd ? formatUsd(t.usd) + (t.amount ? ' = ' + fmtPrice(t.amount) + ' сум' : '') : '';
                    }
                    paintRateNote();
                    refreshHint();
                };
                const usdInp = h('input', {
                    type: 'text', inputmode: 'numeric', autocomplete: 'off', 'data-usd': '1',
                    value: t.usdRaw != null ? t.usdRaw : (t.usd ? String(t.usd) : ''), placeholder: 'Сумма, $',
                    style: { flex: '1', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '14px', textAlign: 'right' },
                });
                // Поле не режет ввод: «100.5» раньше молча становилось $1005. Теперь
                // точка и запятая — ошибка, и оплата заблокирована, пока её не уберут.
                usdInp.addEventListener('input', () => {
                    const raw = String(usdInp.value).replace(/[\s\u00a0]/g, '');
                    t.usdRaw = raw; t.usdBad = '';
                    if (raw === '') t.usd = null;
                    else if (!/^\d+$/.test(raw)) { t.usd = null; t.usdBad = tr('Только целые доллары'); }
                    else { t.usd = parseUsd(raw); if (t.usd === null) t.usdBad = tr('Доллары: от 1 до 100 000'); }
                    recalc();
                });
                const rateInp = h('input', {
                    type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-rate': '1',
                    value: t.rate ? formatRate(t.rate) : '', placeholder: 'Курс',
                    style: { flex: '0 0 110px', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '14px', textAlign: 'right' },
                });
                rateInp.addEventListener('input', () => { t.rateTouched = true; t.rate = parseRate(rateInp.value); recalc(); });
                const rmBtnUsd = tenders.length > 1
                    ? h('button', { type: 'button', title: 'Убрать', style: { flex: '0 0 34px', cursor: 'pointer', border: '1px solid var(--ink-200)', borderRadius: '9px', background: 'var(--white, #fff)', color: 'var(--crit-600, #dc2626)', fontWeight: 700 },
                        onclick: () => { tenders.splice(i, 1); render(); } }, '×')
                    : null;
                row.appendChild(h('div', { style: { display: 'flex', gap: '6px', marginTop: '7px', alignItems: 'center' } },
                    h('span', { style: { fontWeight: 700, color: 'var(--ink-600)' } }, '$'), usdInp,
                    h('span', { style: { fontSize: '12px', color: 'var(--ink-500)' } }, '×'), rateInp, rmBtnUsd));
                // Откуда курс — кассир видит дату ДО оплаты.
                rateNoteEl = h('div', { style: { marginTop: '4px', fontSize: '11.5px' } });
                rateWarnEl = h('div', { style: { display: 'none', marginTop: '2px', fontSize: '11.5px', fontWeight: 600, color: 'var(--warn-700, #b45309)' } });
                row.appendChild(rateNoteEl);
                row.appendChild(rateWarnEl);
                row.appendChild(valueEl);
                recalc();
            }

            if (t.method === 'acquiring') {
                const provSel = h('select', { style: { width: '100%', marginTop: '7px', padding: '8px 10px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '12.5px' },
                    onchange: (e) => { t.providerId = e.target.value; } },
                    ...(providers.length
                        ? [h('option', { value: '' }, 'Выберите провайдера…')].concat(
                           providers.map(pr => h('option', { value: String(pr.id), selected: String(t.providerId) === String(pr.id) }, pr.name + ' · ' + Number(pr.fee_percent || 0).toFixed(2) + '%')))
                        : [h('option', { value: '' }, 'Нет провайдеров — Настройки → Провайдеры онлайн-платежей')]));
                row.appendChild(provSel);
            }
            bodyEl.appendChild(row);
        });
        if (tenders.length < 3) {
            bodyEl.appendChild(h('button', {
                type: 'button', class: 'btn btn-outline btn-sm', style: { width: '100%', justifyContent: 'center' },
                onclick: () => {
                    const left = Math.max(0, Math.round((balance - tendered()) * 100) / 100);
                    tenders.push({ method: 'card', amount: left, providerId: providers.length === 1 ? String(providers[0].id) : '' });
                    render();
                },
            }, '+ Разделить оплату (второй способ)'));
        }
        bodyEl.appendChild(hintEl);
        refreshHint();
    };

    supabase.from('payment_providers').select('id, name, fee_percent').eq('active', 1).order('name').then(({ data }) => {
        providers = data || [];
        render();
    });
    render();

    // USD_PAY_V1 — строки оплаты → части для сервера. Доллары идут долларами и
    // курсом: сумы за них сервер считает сам, окно их не присылает.
    const collectParts = () => {
        const parts = [];
        for (const t of tenders) {
            if (t.method === 'usd') {
                if (t.usdBad) return { error: t.usdBad + '.' };
                if (!t.usd && !t.rate) continue;
                if (!t.usd) return { error: tr('Укажите сумму в долларах.') };
                if (!t.rate) return { error: tr('Укажите курс доллара.') };
                parts.push({ method: 'usd', usd: t.usd, rate: t.rate, leftover: t.leftover || undefined, amount: t.amount, notes: '' });
                continue;
            }
            const a = Number(t.amount) || 0;
            if (a <= 0) continue;
            let notes = '';
            if (t.method === 'acquiring') {
                const pr = providers.find(x => String(x.id) === String(t.providerId));
                if (!pr) return { error: tr('Выберите провайдера эквайринга для строки «Эквайринг».') };
                notes = 'Эквайринг: ' + pr.name;
            }
            parts.push({ method: t.method, amount: a, notes });
        }
        return { parts };
    };
    const wire = (parts) => parts.map((x) => x.method === 'usd'
        ? { method: 'usd', usd: x.usd, rate: x.rate, leftover: x.leftover, notes: '' }
        : { method: x.method, amount: x.amount, notes: x.notes });
    // Доллары с лишним: окно (payPlan) уже знает итоговый выбор, в т.ч. «всегда сдача».
    const finalizeUsd = (parts) => {
        const plan = payPlan({ balance, tenders: parts });
        const u = parts.find((x) => x.method === 'usd');
        if (u && plan.excess > 0) u.leftover = plan.leftover || undefined;
        return plan;
    };

    // USD_PAY_V1 — ответ сервера важнее расчёта окна: сдачу кассир отдаёт по тому,
    // что сервер ЗАПИСАЛ. Нет usd в ответе (старый сервер) — берём расчёт окна.
    const usdOutcome = (res, plan, usdPart) => {
        if (!usdPart) return null;
        const srv = res && res.usd;
        if (srv) return { value: srv.value, excess: srv.excess, leftover: srv.leftover, credited: srv.credited };
        return { value: plan.usd.value, excess: plan.excess, leftover: plan.leftover, credited: plan.credited };
    };
    const otherParts = (parts) => parts.filter((x) => x.method !== 'usd').map((x) => ({ method: x.method, amount: x.amount }));
    // Сервер мог записать не то, что обещало окно — тогда сумму сдачи показываем крупно.
    const outcomeToast = (plan, out) => {
        const ex = Math.round(Number(out.excess) || 0);
        const n = fmtPrice(ex);
        if (Math.abs((Number(out.excess) || 0) - plan.excess) >= 0.5 || (out.leftover || null) !== (plan.leftover || null)) {
            const was = fmtPrice(plan.excess);
            toast(ex >= 1
                ? (out.leftover === 'deposit' ? fmt('ВНИМАНИЕ: по данным сервера на депозит {n} сум (окно ожидало {was} сум)', { n, was })
                    : fmt('ВНИМАНИЕ: по данным сервера сдача {n} сум (окно ожидало {was} сум)', { n, was }))
                : fmt('ВНИМАНИЕ: по данным сервера сдачи нет (окно ожидало {was} сум)', { was }), 'fail');
        } else {
            toast(ex < 1 ? tr('Оплата принята')
                : out.leftover === 'deposit' ? fmt('Оплата принята · на депозит {n} сум', { n }) : fmt('Оплата принята · сдача {n} сум', { n }), 'ok');
        }
    };
    const payErrText = (error, usdPart, plan, fallback) => {
        const m = (error && error.message) || '';
        // Сервер просит выбор, а окно лишнего не показывало: счёт изменился под ним.
        if (usdPart && /Доллары дают больше остатка/.test(m) && !plan.needLeftover) return tr('Счёт изменился — откройте окно оплаты заново.');
        return m ? serverText(m) : fallback;   // EASYMED_REVIEW client-i18n-2 — отказ сервера на языке экрана
    };

    const submitPay = async () => {
        const got = collectParts();
        if (got.error) { toast(got.error, 'fail'); return false; }
        const parts = got.parts;
        if (!parts.length) { toast(tr('Укажите сумму.'), 'fail'); return false; }
        // WALLET_CAP_V1 — последняя проверка перед отправкой. Поле ввода уже
        // подрезано, но строк оплаты может быть несколько, и вместе они не
        // должны превышать остаток депозита. Сервер проверит это ещё раз
        // (billing.js) — здесь мы лишь не даём кассиру нажать заведомо
        // отказную кнопку.
        const walletSum = parts.filter((x) => x.method === 'wallet').reduce((s2, x) => s2 + x.amount, 0);
        if (walletSum > walletBal + 0.001) {
            toast(fmt('На кошельке только {n} сум — списать больше нельзя.', { n: fmtPrice(walletBal) }), 'fail');
            return false;
        }

        // USD_PAY_V1 — переплатить можно только долларами; остальное — как раньше.
        const plan = finalizeUsd(parts);
        const usdPart = parts.find((x) => x.method === 'usd');
        if (usdPart && plan.overpaidOther) { toast(fmt('Сумма частей больше остатка ({n} сум).', { n: fmtPrice(balance) }), 'fail'); return false; }
        if (plan.usdUseless) { toast(tr('Счёт уже закрыт другими способами — уберите доллары.'), 'fail'); return false; }
        if (usdPart && plan.needLeftover && !usdPart.leftover) { toast(tr('Выберите: сдача сумами или на депозит пациента.'), 'fail'); return false; }
        if (!usdPart) {
            const raw = parts.reduce((s2, x) => s2 + x.amount, 0);
            if (raw > balance + 0.001) { toast(fmt('Сумма частей больше остатка ({n} сум).', { n: fmtPrice(balance) }), 'fail'); return false; }
        }
        const others = otherParts(parts);
        const sum = usdPart ? plan.credited : parts.reduce((s2, x) => s2 + x.amount, 0);
        if (usdPart) usdPart.amount = plan.usd.credited;   // чек: «главный» способ — по зачтённому

        // expected_balance — остаток, по которому окно считало сдачу; только с долларами
        // (сумовая оплата уходит ровно как раньше).
        const { data: res, error } = parts.length === 1 && !usdPart
            ? await supabase.rpc('record_payment', { invoice_id: inv.id, amount: parts[0].amount, method: parts[0].method, notes: parts[0].notes })
            : await supabase.rpc('record_payment_split', { invoice_id: inv.id, tenders: wire(parts), ...(usdPart ? { expected_balance: balance } : {}) });
        if (error) { toast(payErrText(error, usdPart, plan, tr('Не удалось принять оплату.')), 'fail'); return false; }
        const out = usdOutcome(res, plan, usdPart);
        if (out) outcomeToast(plan, out); else toast(tr('Оплата принята'), 'ok');
        const main = parts.slice().sort((a, b) => b.amount - a.amount)[0];
        // RECEIPT_PAID_DEBT_V1 — на чек уходит принятое по счёту всего: прежние оплаты + эта.
        printFiscalCheck(inv, (Number(inv.paid_amount) || 0) + sum, main.method, out ? usdPayNote(out, usdPart, others) : '');   // CASH_CHECK_PRINT_V1 — чек + номера очереди (не блокирует)
        await paint(root);
        return true;
    };

    const submitDebt = async (btn, close) => {
        const got = collectParts();
        if (got.error) { toast(got.error, 'fail'); return; }
        const parts = got.parts;
        const wSum = parts.filter((x) => x.method === 'wallet').reduce((s2, x) => s2 + x.amount, 0);
        if (wSum > walletBal + 0.001) {
            toast(fmt('На кошельке только {n} сум — списать больше нельзя.', { n: fmtPrice(walletBal) }), 'fail');
            return;
        }
        // USD_PAY_V1 — «долг» — это частичная оплата. Доллары, которые покрывают
        // счёт (или больше), долгом не оставишь: там лишнее надо куда-то деть.
        const plan = finalizeUsd(parts);
        const usdPart = parts.find((x) => x.method === 'usd');
        if (usdPart && (plan.overpaidOther || plan.usdUseless)) { toast(fmt('Сумма частей больше остатка ({n} сум).', { n: fmtPrice(balance) }), 'fail'); return; }
        if (usdPart && plan.excess > 0) { toast(tr('Доллары покрывают счёт — нажмите «Принять оплату».'), 'info'); return; }
        const sum = usdPart ? plan.credited : parts.reduce((s2, x) => s2 + x.amount, 0);
        if (sum >= balance - 0.001) { toast(tr('Введённая сумма покрывает счёт — нажмите «Принять оплату».'), 'info'); return; }
        busy = true;
        btn.disabled = true;
        try {
            let res = null;
            if (parts.length) {
                const r = parts.length === 1 && !usdPart
                    ? await supabase.rpc('record_payment', { invoice_id: inv.id, amount: parts[0].amount, method: parts[0].method, notes: parts[0].notes })
                    : await supabase.rpc('record_payment_split', { invoice_id: inv.id, tenders: wire(parts), ...(usdPart ? { expected_balance: balance } : {}) });
                if (r.error) throw new Error(payErrText(r.error, usdPart, plan, tr('Оплата не записана')));
                res = r.data;
            }
            const { error: dErr } = await supabase.rpc('mark_invoice_debt', { invoice_id: inv.id });
            if (dErr) throw new Error(dErr.message || 'Не удалось оформить долг.');
            toast(tr(parts.length ? 'Счёт оставлен как долг (частичная оплата записана) — услуги переданы в работу.' : 'Счёт оставлен как долг — услуги переданы в работу.'), 'ok');
            const out = usdOutcome(res, plan, usdPart);
            if (sum > 0) printFiscalCheck(inv, (Number(inv.paid_amount) || 0) + sum, parts[0].method, out ? usdPayNote(out, usdPart, otherParts(parts)) : '');   // RECEIPT_PAID_DEBT_V1
            close();
            await paint(root);
        } catch (err) {
            toast(serverText((err && err.message) || 'Не удалось оформить долг.'), 'fail');
            btn.disabled = false;
        } finally { busy = false; }
    };

    modal('Оплата · ' + (inv.invoice_number || ('#' + inv.id)), 'Receipt',
        [
            h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '8px' } },
                inv.patient_name + ' — к оплате ', h('strong', null, fmtPrice(balance)), ' сум'),
            linesEl,   // PAY_DETAILS_V1 — состав счёта перед выбором способа оплаты
            bodyEl,
        ],
        'Принять оплату',
        async () => {
            // USD_PAY_V1 — две кнопки не должны сработать вместе: оплата ушла бы дважды.
            if (busy) return false;
            busy = true;
            if (debtBtnEl) debtBtnEl.disabled = true;
            try { return await submitPay(); }
            finally { busy = false; if (debtBtnEl) debtBtnEl.disabled = false; }
        },
        460,
        // DEBT_BTN_V1 — «Оставить как долг» рядом с «Отмена»: записать введённую
        // часть (если есть), перевести счёт в долг, услуги отдать в работу —
        // врач/лаборатория/процедуры видят их, не дожидаясь полной оплаты.
        (close) => (debtBtnEl = h('button', {
            class: 'btn', type: 'button',
            style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-300, #fca5a5)', fontWeight: 700 },
            onclick: async (e) => {
                if (busy) return;
                await submitDebt(e.currentTarget, close);
            },
        }, 'Оставить как долг')));
}

// USD_PAY_V1 — строка на чеке про доллары (спека): сколько получено, курс, сумы
// и куда ушло лишнее. Нет долларов — пусто, и чек остаётся прежним.
// usd — то, что записал сервер ({value, excess, leftover}); others — остальные части
// оплаты, они идут первыми, чтобы чек не терял карту.
function usdPayNote(usd, part, others = []) {
    if (!part || !usd) return '';
    const ex = Math.round(Number(usd.excess) || 0);   // сдача, округлённая до нуля, не печатается
    const line = 'Получено ' + formatUsd(part.usd) + ' по курсу ' + formatRate(part.rate) + ' = ' + fmtPrice(usd.value) + ' сум'
        + (ex >= 1 ? (usd.leftover === 'deposit' ? ', на депозит ' : ', сдача ') + fmtPrice(ex) + ' сум' : '');
    return [...others.map((o) => (METHOD_RU[o.method] || o.method) + ' ' + fmtPrice(o.amount) + ' сум'), line].join(' + ');
}

function voidModal(root, inv) {
    modal(fmt('Отменить счёт · {no}', { no: inv.invoice_number || ('#' + inv.id) }), 'X',
        [h('div', { style: { fontSize: '13px', lineHeight: 1.55 } },
            fmtEls('Счёт пациента {name} на {n} сум будет отменён.', {
                name: h('strong', null, inv.patient_name || '—'), n: h('strong', null, fmtPrice(inv.total_amount)),
            }), ' ',
            h('span', { class: 'muted' }, 'Неначатые услуги счёта снова станут доступны для выставления.'))],
        'Отменить счёт',
        async () => {
            const { error } = await supabase.rpc('void_invoice', { invoice_id: inv.id });
            if (error) { toast(serverText(error.message || 'Не удалось отменить счёт.'), 'fail'); return false; }
            toast(tr('Счёт отменён.'), 'ok');
            await paint(root);
            return true;
        });
}

// CASHIER_REFUND_V1 — an invoice's payment list, each with a «Возврат» action.
async function openInvoiceRefund(inv, root) {
    let pays = [];
    try {
        const { data } = await supabase.from('payments')
            .select('id, invoice_id, amount, method, paid_at, notes')
            .eq('invoice_id', inv.id).order('id', { ascending: false }).limit(100);
        pays = data || [];
    } catch (e) { /* empty list explains below */ }
    const info = { id: inv.id, invoice_number: inv.invoice_number || ('#' + inv.id), patient_name: inv.patient_name || '' };

    const rows = pays.map(p => h('div', { class: 'row', style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)', gap: '10px', fontSize: '12.5px', alignItems: 'center' } },
        h('span', { class: 'muted num', style: { flex: '0 0 110px' } }, fmtRuShort(p.paid_at)),
        h('span', { style: { flex: 1 } },
            h('strong', null, p.amount < 0 ? 'Возврат' : 'Оплата'),
            h('span', { class: 'muted' }, ' · ' + tr(METHOD_RU[p.method] || p.method))),
        h('span', { class: 'num', style: { fontWeight: 700, color: p.amount < 0 ? 'var(--crit-600)' : 'var(--ok-700)' } },
            (p.amount < 0 ? '−' : '+') + fmtPrice(Math.abs(p.amount))),
        p.amount > 0 ? h('button', {
            class: 'btn btn-outline btn-sm', type: 'button',
            style: { color: 'var(--crit-600, #dc2626)', borderColor: 'var(--crit-200, #fecaca)' },
            onclick: () => openRefundConfirm(p, info, root),
        }, 'Возврат') : h('span', { style: { width: '72px' } }),
    ));

    modal(fmt('Платежи · {no}', { no: info.invoice_number }) + (info.patient_name ? ' · ' + info.patient_name : ''), 'Receipt',
        [rows.length
            ? h('div', { style: { maxHeight: '50vh', overflow: 'auto' } }, ...rows)
            : h('div', { class: 'empty' }, 'По счёту нет платежей.')],
        'Закрыть', async () => true, 560);
}

// CASHIER_REFUND_V1 — confirm dialog; the server caps the amount by what is
// actually still refundable on this payment and rolls the invoice back.
function openRefundConfirm(p, info, root) {
    const amtInp = moneyfy(h('input', { type: 'number', min: '1', max: String(p.amount), step: '1', value: String(p.amount) }));
    const reasonInp = h('input', { type: 'text', placeholder: 'Причина (необязательно)' });
    modal(tr('Возврат оплаты') + (info && info.invoice_number ? ' · ' + info.invoice_number : ''), 'Repeat',
        [
            h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px', lineHeight: 1.5 } },
                fmt('Платёж от {d} · {m}', { d: fmtRuLong(p.paid_at), m: tr(METHOD_RU[p.method] || p.method) })
                + (info && info.patient_name ? ' · ' + info.patient_name : '')
                + ' — ' + fmt('{n} сум', { n: fmtPrice(p.amount) })),
            field('Сумма возврата', amtInp, { required: true }),
            field('Причина', reasonInp),
            h('div', { class: 'muted', style: { fontSize: '11.5px' } },
                'Возврат уменьшит «Оплачено» по счёту; наличный возврат выдаётся из кассы текущей смены.'),
        ],
        'Оформить возврат',
        async () => {
            const v = moneyVal(amtInp);
            if (!Number.isFinite(v) || v <= 0) { toast(tr('Укажите сумму возврата.'), 'fail'); return false; }
            const { error } = await supabase.rpc('refund_payment', { payment_id: p.id, amount: v, reason: reasonInp.value || '' });
            if (error) { toast(serverText(error.message || 'Не удалось оформить возврат.'), 'fail'); return false; }
            toast(tr('Возврат оформлен'), 'ok');
            document.querySelectorAll('.modal').forEach(m => m.remove());   // close the stacked dialogs
            await paint(root);
            return true;
        });
}

async function exportInvoicesXlsx() {
    const rows = filteredRows();
    if (!rows.length) { toast(tr('Нет счетов для выгрузки.'), 'fail'); return; }
    try {
        const XLSX = await import('../../vendor/xlsx-0.20.3.mjs');
        const columns = ['№ счёта', 'Пациент', 'МРН', 'Телефон', 'Услуга', 'Врач', 'Создан', 'Сумма', 'Оплачено', 'Долг', 'Оплата', 'Статус'];
        const aoa = [columns, ...rows.map(r => [
            r.invoice_number || '', r.patient_name || '', r.mrn || '', r.phone || '',
            (r.first_item || '') + (r.items_count > 1 ? ` +${r.items_count - 1}` : ''),
            r.doctor_name || '', (r.created_at || '').replace('T', ' ').slice(0, 16),
            r.total_amount, r.paid_amount, Math.max(r.total_amount - r.paid_amount, 0),
            r.methods ? r.methods.split(',').map(m => METHOD_RU[m] || m).join(', ') : '',
            r.status,
        ])];
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = columns.map(c => ({ wch: c.length > 8 ? 20 : 13 }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Invoices');
        XLSX.writeFile(wb, `cashier_${state.day || ymdLocal(new Date())}.xlsx`);
        toast(tr('Файл скачан'), 'ok');
    } catch (e) {
        console.error('[cashier] xlsx:', e);
        toast(tr('Не удалось сформировать файл.'), 'fail');
    }
}

// =============================================================================
// HEAD CASHIER — nav id 'cashier-head'. Read-only overview of all shifts.
// =============================================================================
export async function renderCashierHead(container) {
    clear(container);
    const tbody = h('tbody');
    const unassignedWrap = h('div');   // off-drawer cash banner (populated async)
    const root = h('div', { class: 'fade-in' },
        h('div', { class: 'page-head' },
            h('div', null,
                h('h1', { class: 'page-title' }, 'Head cashier'),
                h('p', { class: 'page-subtitle' }, 'All cash shifts across cashiers — floats, collections and reconciliation.'),
            ),
        ),
        unassignedWrap,
        h('div', { class: 'card' },
            h('div', { class: 'card-header' }, h('h3', null, Icon('Coins', { size: 16 }), ' Cash shifts')),
            h('table', { class: 'tbl' },
                h('thead', null, h('tr', null,
                    h('th', null, 'Cashier'), h('th', null, 'Opened'), h('th', null, 'Closed'),
                    h('th', { style: { textAlign: 'right' } }, 'Float'),
                    h('th', { style: { textAlign: 'right' } }, 'Expected'),
                    h('th', { style: { textAlign: 'right' } }, '$'),   // USD_PAY_V1
                    h('th', { style: { textAlign: 'right' } }, 'Counted'),
                    h('th', { style: { textAlign: 'right' } }, 'Over/Short'),
                    h('th', null, 'Status'),
                )),
                tbody,
            ),
        ),
    );
    container.appendChild(root);

    loadUnassignedCash(unassignedWrap);

    tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'Loading…')));
    let rows = [];
    try {
        const { data, error } = await supabase.from('cash_shifts')
            .select('*, users(full_name)').order('id', { ascending: false }).limit(300);
        if (error) throw error;
        rows = data || [];
    } catch (e) {
        clear(tbody);
        tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '18px', color: 'var(--crit-600)' } }, 'Failed to load: ' + ((e && e.message) || e))));
        return;
    }
    clear(tbody);
    if (!rows.length) { tbody.appendChild(h('tr', null, h('td', { colspan: '9', style: { textAlign: 'center', padding: '20px', color: 'var(--ink-500)' } }, 'No shifts yet.'))); return; }
    for (const s of rows) {
        const os = s.over_short;
        const osCell = s.status === 'closed'
            ? (os === 0 ? h('span', { class: 'muted' }, '0') : h('span', { style: { color: os > 0 ? 'var(--primary-700)' : 'var(--crit-600)', fontWeight: 600 } }, (os > 0 ? '+' : '') + fmtPrice(os)))
            : h('span', { class: 'muted' }, '—');
        tbody.appendChild(h('tr', null,
            h('td', null, (s.users && s.users.full_name) || ('#' + s.cashier_id)),
            h('td', null, fmtDateTime(s.opened_at)),
            h('td', null, s.closed_at ? fmtDateTime(s.closed_at) : '—'),
            h('td', { style: { textAlign: 'right' } }, fmtPrice(s.opening_float)),
            h('td', { style: { textAlign: 'right' } }, s.expected_amount != null ? fmtPrice(s.expected_amount) : '—'),
            h('td', { style: { textAlign: 'right' } }, s.expected_usd == null ? '—' : formatUsd(s.expected_usd)),   // USD_PAY_V1
            h('td', { style: { textAlign: 'right' } }, s.counted_amount != null ? fmtPrice(s.counted_amount) : '—'),
            h('td', { style: { textAlign: 'right' } }, osCell),
            h('td', null, Tag(s.status === 'open' ? 'Open' : 'Closed', { kind: s.status === 'open' ? 'ok' : '', dot: true })),
        ));
    }
}

// Off-drawer cash — cash payments taken with NO open shift (shift_id NULL) don't
// belong to any drawer, so they escape a shift's over/short reconciliation. This
// surfaces them so a head cashier can chase them down (see the adversarial review
// note in server/services/rpc/cashier.js). Bounded read — enough for a local clinic.
async function loadUnassignedCash(wrap) {
    clear(wrap);
    try {
        const { data, error } = await supabase.from('payments')
            .select('amount').is('shift_id', null).eq('method', 'cash').limit(2000);
        if (error || !data || !data.length) return;
        const total = data.reduce((s, p) => s + (Number(p.amount) || 0), 0);
        if (total <= 0) return;
        const more = data.length >= 2000 ? '+' : '';
        wrap.appendChild(h('div', { class: 'card', style: { marginBottom: '14px', padding: '11px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start', borderLeft: '3px solid var(--warn-500, #d99a00)' } },
            h('span', { style: { color: 'var(--warn-600, #b98200)', flex: '0 0 16px', marginTop: '1px' } }, Icon('Warning', { size: 15 })),
            h('div', { style: { fontSize: '12.5px', lineHeight: '1.5' } },
                h('strong', null, 'Off-drawer cash: ', fmtPrice(total), more, ' сум'),
                h('div', { class: 'muted', style: { fontSize: '11.5px' } },
                    data.length + more + ' cash payment(s) were taken without an open shift, so they are not tied to any drawer. Ask cashiers to open a shift before taking cash.'),
            ),
        ));
    } catch (_) { /* non-critical surface — ignore */ }
}

// =============================================================================
// Shared minimal modal (mirrors settings-hub.js chrome).
// onSubmit returns true to close, false to keep open.
// =============================================================================
function modal(title, icon, bodyEls, submitLabel, onSubmit, width = 460, extraFooter = null) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, submitLabel);
    submitBtn.addEventListener('click', async () => {
        submitBtn.disabled = true;
        const prev = submitBtn.textContent;
        // EASYMED_REVIEW client-i18n-2 — было «Working…» / «Failed.» на любом языке, и в русском экране тоже.
        submitBtn.textContent = tr('Выполняется…');
        let ok = false;
        try { ok = await onSubmit(); } catch (e) { toast(serverText((e && e.message) || 'Не удалось.'), 'fail'); }
        if (ok) { close(); return; }
        submitBtn.disabled = false;
        submitBtn.textContent = prev;
    });

    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: width + 'px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon(icon, { size: 16 }), ' ', title),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        h('div', { class: 'modal-body' }, ...bodyEls),
        h('footer', { class: 'modal-foot' },
            h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
            typeof extraFooter === 'function' ? extraFooter(close) : extraFooter,   // DEBT_BTN_V1 — доп. кнопка рядом с «Отмена»
            h('span', { class: 'grow' }),
            submitBtn),
    ));
    document.body.appendChild(overlay);
}

// DEPOSIT_ACCEPT_MODAL_V1 — окно приёма депозита.
//
// Повторяет окно оплаты счёта намеренно: для кассира это одно и то же действие —
// взять деньги и отметить, чем заплатили. Те же сегментные кнопки способа, тот
// же порядок «что → сколько → способ → подтвердить», тот же modal().
//
// Способ обязателен и НЕ имеет значения по умолчанию на сервере: «Принять»
// одним щелчком раньше записывало наличные, и депозит, внесённый картой,
// завышал ожидаемый остаток в ящике до самого закрытия смены.
function openAcceptDepositModal(d, root) {
    let method = 'cash';   // предвыбор, но отправляется только явно нажатое
    const money = (n) => h('span', { class: 'num', style: { whiteSpace: 'nowrap' } }, fmt('{n} сум', { n: fmtPrice(n) }));

    const styleBtn = (el, active) => {
        el.style.border = active ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)';
        el.style.background = active ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)';
        el.style.color = active ? 'var(--primary-700)' : 'var(--ink-700)';
    };

    const btnRow = h('div', { style: { display: 'flex', gap: '6px' } });
    const buttons = DEP_METHODS.map(([v, l]) => {
        const b = h('button', {
            type: 'button',
            style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
            onclick: () => { method = v; buttons.forEach(([bb, vv]) => styleBtn(bb, vv === method)); },
        }, l);
        btnRow.appendChild(b);
        return [b, v];
    });
    buttons.forEach(([b, v]) => styleBtn(b, v === method));

    const head = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '11px 13px' } },
        h('div', { style: { fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ink-500)', textTransform: 'uppercase', marginBottom: '6px' } },
            'Депозит'),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', fontSize: '13px' } },
            h('span', { style: { flex: 1 } }, d.patient_name || '—'),
            h('span', { class: 'muted' }, d.patient_mrn || '')),
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', marginTop: '6px', fontWeight: 800, fontSize: '15px' } },
            h('span', { style: { flex: 1 } }, 'К приёму'), money(d.amount)),
        d.notes ? h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, d.notes) : null);

    // Наличные меняют ящик смены, безнал — нет. Кассир должен знать это ДО
    // подтверждения: именно из-за молчаливой записи наличных ящик и расходился.
    const hint = h('div', { class: 'muted', style: { fontSize: '12px' } },
        'Наличные попадут в ящик смены, карта и эквайринг — нет.');

    modal(fmt('Приём депозита · {no}', { no: d.deposit_number || ('#' + d.id) }), 'Wallet',
        [head, h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--ink-700)' } }, 'Чем платит пациент'), btnRow, hint],
        'Принять оплату',
        async () => {
            const { error } = await supabase.rpc('accept_deposit', { deposit_id: d.id, method });
            if (error) { toast(fmt('Не удалось принять: {e}', { e: errOf(error) }), 'fail'); return false; }
            toast(fmt('Депозит принят · {m}', { m: tr(METHOD_RU[method] || method) }), 'ok');
            paint(root);   // ящик и итоги смены изменились — перерисовываем экран целиком
            return true;
        }, 430);
}

// Тестовые точки входа: экран целиком без DOM не поднимается, а окно приёма
// депозита проверить надо — способ, который оно отправляет, определяет, попадут
// деньги в ящик смены или нет.
export const __test_openAcceptDepositModal = openAcceptDepositModal;
export const __test_DEP_METHODS = DEP_METHODS;
export const __test_payModal = payModal;   // USD_PAY_V1
export const __test_usdNote = usdPayNote;
export const __test_state = state;
export const __test_kpiTiles = kpiTiles;   // USD_PAY_V1
export const __test_shiftBanner = shiftBanner;   // FX_DESK_V1
export const __test_moveModal = moveModal;
export const __test_xReportModal = xReportModal;
export const __test_printReportDoc = printReportDoc;
export const __test_reprintCheck = (inv) => reprintCheck(inv);
export const __test_paintUnassigned = paintUnassigned;   // CASH_DEPOSIT_V1
export const __test_invoiceRow = invoiceRow;   // CASHIER_I18N_V1
