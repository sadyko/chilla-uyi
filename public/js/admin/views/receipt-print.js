// REPRINT_SERVICE_CHECK_V1 — повторная печать кассового чека по счёту.
//
// Чек нужен не только кассе. Пациент теряет талон, приходит с ним в кабинет,
// просит копию — а перепечатать его можно было ТОЛЬКО из кассы, найдя там счёт.
// Отсюда чек печатается по одной строке услуги в карте пациента.
//
// Здесь же общий сбор талонов очереди: та же логика раньше жила внутри
// cashier-desk.js, поэтому «Печать счёта» кассы очередь вообще не запрашивала —
// номер печатался на чеке и пропадал на счёте.
//
// Модуль НЕ импортирует ui.js: печатью занимается printableSheet, данными —
// supabase, и обе зависимости передаются вызывающим. Так ticketsFor() можно
// проверить тестом без DOM.

// Ответ issue_queue_numbers -> строки талонов для шаблона.
//
// Не схлопываем услуги с одинаковым номером: все анализы одного чека делят одно
// место в лабораторной очереди, но на бумаге у каждой строки своё название, а
// группировкой по `key` занимается сам бланк (queueBlockHtml / queueBlockA4).
export function ticketsFor(vsRows, tickets) {
    if (!Array.isArray(tickets)) return [];
    const rows = Array.isArray(vsRows) ? vsRows : [];
    const nameByVs = new Map(rows.map((r) => [r.id, (r.services && r.services.name) || '']));
    const roomByVs = new Map(rows.map((r) => [r.id, roomNameOf(r)]));
    return tickets.map((t) => ({
        service: nameByVs.get(t.visit_service_id) || 'Услуга',
        label: t.label || '',
        number: t.number,
        key: t.queue_key || '',
        // DOCTOR_ROOM_ON_TICKET_V1 — кабинет врача на талоне.
        room: roomByVs.get(t.visit_service_id) || '',
    }));
}

// Кабинет врача из строки услуги: visit_services.doctor_id -> users.room_id ->
// rooms.name (вложенный embed, как в consultation.js).
//
// Пустая строка, а не '—' и не «Кабинет не назначен»: у врача кабинета может не
// быть вовсе, а у лаборанта и медсестры его не бывает по смыслу. Пустое место
// на талоне хуже отсутствия строки — пациент решит, что номер не пропечатался,
// и пойдёт выяснять в регистратуру.
export function roomNameOf(vsRow) {
    const doc = vsRow && vsRow.doctor_id;
    const room = doc && doc.rooms;
    if (!room) return '';
    // Вложенный embed приходит объектом, но на путях «один-ко-многим»
    // компилятор отдаёт массив — берём первый, иначе на талон уедет
    // '[object Object]'.
    const r = Array.isArray(room) ? room[0] : room;
    return (r && r.name) ? String(r.name).trim() : '';
}

// Талоны очереди для счёта. Best-effort: печать чека не должна падать из-за
// очереди, поэтому любая ошибка здесь — это пустой список, а не исключение.
export async function loadInvoiceQueue(supabase, invoiceId, itemIds = null) {
    try {
        let ids = itemIds;
        if (!Array.isArray(ids)) {
            const { data: items } = await supabase.from('invoice_items').select('id').eq('invoice_id', invoiceId);
            ids = (items || []).map((i) => i.id);
        }
        if (!ids.length) return [];
        const { data: vsRows } = await supabase.from('visit_services')
            // DOCTOR_ROOM_ON_TICKET_V1 — rooms(name) вложенным embed'ом, как в consultation.js.
            .select('id, invoice_item_id, queue_key, queue_no, services(name), doctor_id(full_name, specialty, role, rooms(name))')
            .in('invoice_item_id', ids);
        const vsIds = (vsRows || []).map((r) => r.id);
        if (!vsIds.length) return [];
        const { data: tickets, error } = await supabase.rpc('issue_queue_numbers', { p_ids: vsIds });
        if (error) { console.warn('[receipt] queue:', error.message || error); return []; }
        return ticketsFor(vsRows, tickets);
    } catch (e) {
        console.warn('[receipt] queue:', e && e.message);
        return [];
    }
}

// Подписи способов — из общего модуля (там и «Доллары», и «Кошелёк»): своя копия
// без 'usd' печатала на перепечатанном чеке «usd». Те же URL, что у касссы — один экземпляр.
import { METHOD_RU } from '../../shared/payment-methods.js?v=wc1';
import { usdPaymentsNote } from '../../shared/fx.js?v=fx1';   // USD_PAY_V1
const GENDER_RU = { male: 'Мужской', female: 'Женский', other: '—' };

function dobAge(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    // Возраст СЧИТАЕТСЯ при печати, а не хранится: иначе перепечатанный через
    // год чек называл бы неверный возраст.
    const age = Math.floor((Date.now() - d.getTime()) / 31557600000);
    const date = d.toLocaleDateString('ru-RU');
    return (age >= 0 && age < 130) ? `${date} · ${age} г.` : date;
}

// ---------------------------------------------------------------------------
// RECEIPT_PER_TICKET_V1 — чеков столько, сколько ТАЛОНОВ, а не услуг.
// ---------------------------------------------------------------------------
// Раньше чек резался по позициям счёта (RECEIPT_PER_SERVICE_V1), и счёт из
// восемнадцати анализов давал восемнадцать чеков. Между тем у всей лаборатории
// пациента ОДИН талон — одно окно забора, один номер, — и восемнадцать бумажек
// с одним и тем же номером не документ, а мусор.
//
// Единица чека — талон: пара «очередь + номер». У врача талон один на весь его
// день, значит приём и перевязка у него же лягут в один чек; у лаборатории один
// на все анализы; аппарат без врача — свой.
//
// Обе печати (касса при оплате и перепечатка) зовут эти две функции, поэтому
// разойтись в том, сколько чеков выходит, они не могут.

// Позиция счёта -> её талон. Связь идёт через visit_services: талон выдаётся
// строке услуги, а к позиции счёта её привязывает invoice_item_id.
export function ticketByItemFrom(vsRows, tickets) {
    const byVs = new Map((tickets || []).map((t) => [t.visit_service_id, t]));
    const out = new Map();
    for (const r of (vsRows || [])) {
        if (r.invoice_item_id == null) continue;
        const t = byVs.get(r.id);
        if (t) out.set(r.invoice_item_id, { key: t.queue_key || '', number: t.number, label: t.label || '', room: roomNameOf(r) });
    }
    return out;
}

// Позиции -> группы по талону, в порядке первой встреченной позиции.
//
// Услуги БЕЗ талона собираются в одну общую группу: талона не получают операции
// (QUEUE_SURGERY_NO_TICKET_V1), записи на будущую дату (QUEUE_ON_ARRIVAL_V1) и
// строки без услуги визита — например проживание. Деньги за них взяты, значит
// документ обязан быть; отдельного чека на каждую такую услугу не печатаем по
// той же причине, что и на каждый анализ.
export function groupItemsByTicket(items, ticketByItem) {
    const groups = [];
    const byKey = new Map();
    for (const it of (items || [])) {
        const t = ticketByItem instanceof Map ? ticketByItem.get(it.id) : (ticketByItem || {})[it.id];
        const key = t ? (t.key + '#' + t.number) : '\u0000none';
        let g = byKey.get(key);
        if (!g) { g = { ticket: t || null, items: [] }; byKey.set(key, g); groups.push(g); }
        g.items.push(it);
    }
    return groups;
}

// Сумма группы — та же арифметика, что у splitDiscount: цена x количество.
export function groupTotal(g) {
    return (g.items || []).reduce((sum, it) =>
        sum + (Number(it.unit_price) || 0) * (Number(it.quantity) || 1), 0);
}

// Перепечатать кассовый чек по ИДЕНТИФИКАТОРУ счёта: всё нужное подгружается
// само, вызывающему достаточно знать счёт. Возвращает false, если печатать
// нечего (счёт не найден или в нём нет позиций) — тогда бланк подменился бы
// образцом из doc-variants, и пациент унёс бы чужой чек.
// RECEIPT_PER_SERVICE_V1 — скидка счёта по услугам пропорционально сумме,
// остаток на последнюю строку: суммы чеков ТОЧНО сходятся со счётом.
export function splitDiscount(items, discount) {
    const shares = (items || []).map(() => 0);
    const d = Math.round(Number(discount) || 0);
    if (d <= 0 || !items || !items.length) return shares;
    const totals = items.map(it => (Number(it.unit_price) || 0) * (Number(it.quantity) || 1));
    const sum = totals.reduce((a, b) => a + b, 0);
    if (sum <= 0) return shares;
    let acc = 0, lastNonZero = -1;
    for (let i = 0; i < items.length; i++) {
        shares[i] = Math.round(d * totals[i] / sum);
        acc += shares[i];
        if (totals[i] > 0) lastNonZero = i;
    }
    if (lastNonZero >= 0) shares[lastNonZero] += d - acc;
    return shares;
}

// RECEIPT_PAID_DEBT_V1 — сколько из принятых по счёту денег приходится на каждый чек.
//
// totals — суммы чеков (талонов) после скидки, paid — сколько по счёту принято всего.
// Счёт закрыт (принято не меньше суммы чеков) — null: каждый чек печатается как раньше,
// «оплачено = к оплате». Иначе принятое делится между чеками пропорционально их сумме —
// как скидка (splitDiscount), — целыми сумами по наибольшему остатку: доля никогда не
// больше своего чека, а сумма долей ровно равна принятому, так что «Остаток долга» на
// чеках в сумме — ровно долг по счёту. Которая часть денег за какую услугу, в данных нет;
// пропорция — то же правило, по которому чеки уже делят скидку.
export function paidByTicket(totals, paid) {
    const T = (Array.isArray(totals) ? totals : []).map((t) => Math.max(0, Math.round(Number(t) || 0)));
    const sum = T.reduce((a, b) => a + b, 0);
    const p = Math.max(0, Math.round(Number(paid) || 0));
    if (!T.length || p >= sum) return null;
    const exact = T.map((t) => p * t / sum);
    const share = exact.map((x) => Math.floor(x));
    let rest = p - share.reduce((a, b) => a + b, 0);
    const order = exact.map((x, i) => [x - share[i], i]).sort((a, b) => (b[0] - a[0]) || (a[1] - b[1]));
    for (const [, i] of order) {
        if (rest <= 0) break;
        if (share[i] < T[i]) { share[i] += 1; rest -= 1; }
    }
    return share;
}

// RECEIPT_PAID_DEBT_V1 — разложить принятое по готовым чекам (у каждого total). Долг ли
// это, решает СЧЁТ (inv.total_amount − принятое), а не сумма чеков: закрыт счёт — чеки
// прежние. Возврат депозита (счёт 'refunded') долгом не бывает: такие чеки тоже прежние.
export function applyPaidByTicket(perTicket, paid, inv) {
    const i = inv || {};
    if (String(i.status || '') === 'refunded') return perTicket;
    const total = Number(i.total_amount);
    if (Number.isFinite(total) && Math.round(Number(paid) || 0) >= Math.round(total)) return perTicket;
    const shares = paidByTicket(perTicket.map((t) => t.total), paid);
    if (shares) perTicket.forEach((t, k) => { t.paid = shares[k]; });
    return perTicket;
}

export async function printInvoiceCheck({ supabase, printableSheet, invoiceId, cashierName = '' }) {
    const { data: inv, error } = await supabase.from('invoices')
        .select('id, invoice_number, subtotal, discount_amount, total_amount, paid_amount, status, patient_id, created_at')
        .eq('id', invoiceId).single();
    if (error || !inv) return { ok: false, reason: 'Счёт не найден.' };

    const { data: items } = await supabase.from('invoice_items')
        .select('id, description, quantity, unit_price, total').eq('invoice_id', inv.id);
    if (!items || !items.length) return { ok: false, reason: 'В счёте нет позиций.' };

    const { data: pat } = await supabase.from('patients')
        .select('full_name, mrn, date_of_birth, gender').eq('id', inv.patient_id).single();
    const { data: pays } = await supabase.from('payments')
        .select('method, amount, usd_amount, fx_rate, change_uzs').eq('invoice_id', inv.id);   // USD_PAY_V1
    const method = (pays && pays.length) ? pays[0].method : 'cash';

    // RECEIPT_DOB_PERFORMER_V1 — кто оказал услугу. Тем же запросом, что и
    // очередь: обе подписи живут на visit_services, и второй поход в базу за
    // тем же набором строк был бы лишним.
    const { data: vsRows } = await supabase.from('visit_services')
        .select('id, invoice_item_id, doctor_id(full_name, specialty, role)')
        .in('invoice_item_id', items.map((i) => i.id));
    const byItem = performersByItem(vsRows);

    // RECEIPT_PER_TICKET_V1 — талоны нужны не для украшения, а как единица
    // чека, поэтому берём их до раскладки денег.
    const vsIds = (vsRows || []).map((r) => r.id);
    let tickets = [];
    if (vsIds.length) {
        const { data: tk, error: tkErr } = await supabase.rpc('issue_queue_numbers', { p_ids: vsIds });
        if (!tkErr) tickets = tk || [];
    }
    const ticketByItem = ticketByItemFrom(vsRows, tickets);

    // RECEIPT_PER_SERVICE_V1 — по чеку на КАЖДУЮ услугу, каждый своей
    // страницей: термопринтер 58мм режет по границам страниц. Тот же расчёт,
    // что в кассе (cashier-desk.js): скидка счёта делится по услугам, суммы
    // чеков сходятся с итогом счёта.
    const head = {
        date: new Date().toLocaleString('ru-RU').slice(0, 17),
        patientName: (pat && pat.full_name) || '—',
        mrn: (pat && pat.mrn) || '',
        dob: dobAge(pat && pat.date_of_birth),
        sex: GENDER_RU[String((pat && pat.gender) || '').toLowerCase()] || '',
        cashier: cashierName,
        method: METHOD_RU[method] || method, payMethod: METHOD_RU[method] || method,
    };
    const groups = groupItemsByTicket(items, ticketByItem);
    // Скидка делится между ЧЕКАМИ (то есть талонами), а не позициями: остаток
    // ложится на последний, и сумма чеков в точности равна счёту.
    const discShares = splitDiscount(groups.map((g) => ({ unit_price: groupTotal(g), quantity: 1 })),
                                     Number(inv.discount_amount) || 0);
    const perTicket = groups.map((g, i) => {
        const sub = groupTotal(g);
        const disc = discShares[i];
        return {
            ...head,
            docNo: (inv.invoice_number || String(inv.id)) + '-' + (i + 1),
            items: g.items.map((it) => ({ name: it.description || 'Услуга', qty: it.quantity,
                                          price: it.unit_price, ...(byItem[it.id] || {}) })),
            subtotal: sub,
            discount: disc,
            total: sub - disc,
            paid: sub - disc,
            // Талон у чека ровно один — он и есть причина, по которой чек отдельный.
            queue: g.ticket ? [{ service: '', label: g.ticket.label, number: g.ticket.number, key: g.ticket.key }] : [],
        };
    });
    // RECEIPT_PAID_DEBT_V1 — счёт в долг или оплачен частично: на чеках принятое, не сумма.
    applyPaidByTicket(perTicket, inv.paid_amount, inv);
    // USD_PAY_V1 — как при первой печати: строка про доллары — на первом чеке, один раз.
    const usdNote = usdPaymentsNote(pays, METHOD_RU);
    if (usdNote && perTicket.length) perTicket[0].payMethod = usdNote;
    printableSheet({ type: 'fiscal', idLine: inv.invoice_number || String(inv.id), dataList: perTicket });
    return { ok: true };
}

// RECEIPT_DOB_PERFORMER_V1 — кто оказал услугу.
//
// На чеке печатается роль, а не специальность: специальность заполнена только у
// врачей, а ответить надо и за лабораторию, и за процедурный кабинет. Пациент
// с несколькими строками по этой подписи понимает, куда идти с какой.
export const ROLE_RU = {
    doctor: 'Врач', nurse: 'Медсестра', lab: 'Лаборант',
    registrar: 'Регистратура', admin: 'Администратор',
};

// visit_services -> { [invoice_item_id]: { performer, performerRole } }.
//
// Строка без назначенного исполнителя в карту НЕ попадает: процедуру берёт тот,
// кто свободен, и выдумывать имя на чеке нельзя. Неизвестная роль печатает
// только имя — это лучше, чем спрятать реального исполнителя.
export function performersByItem(vsRows) {
    const out = {};
    if (!Array.isArray(vsRows)) return out;
    for (const r of vsRows) {
        const u = r && r.doctor_id;
        const name = u && u.full_name ? String(u.full_name).trim() : '';
        if (!name || r.invoice_item_id == null) continue;
        out[r.invoice_item_id] = { performer: name, performerRole: ROLE_RU[u.role] || '' };
    }
    return out;
}

// RECEIPT_DOB_PERFORMER_V1 — очередь И исполнители одним запросом.
//
// Обе подписи живут на одних и тех же visit_services, и раньше каждый экран
// ходил за ними отдельно — а кто-то не ходил вовсе, из-за чего исполнитель
// появился на чеке и не появился на счёте. Один вызов на оба ответа: забыть
// половину теперь нельзя.
export async function loadInvoiceLines(supabase, invoiceId, itemIds = null) {
    try {
        let ids = itemIds;
        if (!Array.isArray(ids)) {
            const { data: items } = await supabase.from('invoice_items').select('id').eq('invoice_id', invoiceId);
            ids = (items || []).map((i) => i.id);
        }
        if (!ids.length) return { queue: [], byItem: {}, ticketByItem: new Map() };
        const { data: vsRows } = await supabase.from('visit_services')
            // DOCTOR_ROOM_ON_TICKET_V1 — rooms(name) вложенным embed'ом, как в consultation.js.
            .select('id, invoice_item_id, queue_key, queue_no, services(name), doctor_id(full_name, specialty, role, rooms(name))')
            .in('invoice_item_id', ids);
        const byItem = performersByItem(vsRows);
        const vsIds = (vsRows || []).map((r) => r.id);
        if (!vsIds.length) return { queue: [], byItem, ticketByItem: new Map() };
        const { data: tickets, error } = await supabase.rpc('issue_queue_numbers', { p_ids: vsIds });
        if (error) { console.warn('[receipt] queue:', error.message || error); return { queue: [], byItem, ticketByItem: new Map() }; }
        // RECEIPT_PER_TICKET_V1 — отдаём и разбор по талонам: по нему и чек, и
        // счёт решают, сколько бланков печатать.
        return { queue: ticketsFor(vsRows, tickets), byItem, ticketByItem: ticketByItemFrom(vsRows, tickets) };
    } catch (e) {
        console.warn('[receipt] lines:', e && e.message);
        return { queue: [], byItem: {}, ticketByItem: new Map() };
    }
}
