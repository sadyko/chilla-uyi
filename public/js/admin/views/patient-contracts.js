// public/js/admin/views/patient-contracts.js
// PATIENT_CONTRACTS_V1 — вкладка «Договоры» карты пациента.
//
// Регистратор оформляет договор на оказание платных услуг: дата договора — день
// подписания (по умолчанию сегодня), срок оказания услуг, стоимость; ФИО,
// паспорт, ПИНФЛ, адрес и телефон подставляются из карты. Чего в карте нет
// (чаще всего — паспорта), вписывают прямо здесь, и оно уходит в карту.
// Договор сохраняется (server/services/rpc/patient-contracts.js) и печатается
// с той датой и теми данными, с которыми подписан, — сколько бы раз его потом
// ни печатали. Текст договора — shared/contract-print.js.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { tr } from '../i18n.js';
import { buildContractHtml } from '../../shared/contract-print.js?v=fin2';
import { formatSum } from '../../shared/sum-words.js';
import { todayYmd } from '../../shared/admission-forms.js';
import { loadPrintBranding } from '../print-branding.js?v=fin2';   // PRINT_BRANDING_V1
import { loadContractCompany } from '../contract-company.js?v=fin2';   // COMPANY_REQUISITES_V1

const EDIT_ROLES = ['admin', 'registrar', 'cashier'];
const dmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : '');
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const errText = (e) => (e && e.message) || String(e);
const INPUT = { width: '100%', boxSizing: 'border-box', padding: '8px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', font: 'inherit', fontSize: '13px', background: '#fff' };

// Та же проверка, что делает сервер (services/roles.js — hasAnyRole): основная
// роль плюс дополнительные. Серверный модуль в браузер не импортируем — статика
// отдаёт только public/, и такой импорт сломал бы загрузку всей вкладки.
const canEdit = () => {
    const u = window.easymed && window.easymed.state && window.easymed.state.user;
    if (!u) return false;
    if (u.is_super_admin) return true;
    const roles = [u.role, ...(Array.isArray(u.extra_roles) ? u.extra_roles : [])];
    return roles.some((r) => EDIT_ROLES.includes(r));
};

// Что подписали — то и печатаем: снимок из договора, не текущая карта.
function snapshot(c) {
    return { full_name: c.full_name, passport_number: c.passport_number, passport_issued_by: c.passport_issued_by,
             national_id: c.national_id, address: c.address, phone: c.phone };
}

// Окно открываем СРАЗУ, в обработчике щелчка: открытое после ожидания сервера
// браузер считает непрошеным и блокирует. Вернёт null, если окно заблокировано.
function openPrintWindow() {
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) toast(tr('Браузер заблокировал окно печати — разрешите всплывающие окна.'), 'fail');
    return w;
}
async function printInto(w, c) {
    let brand = {};
    try { brand = await loadPrintBranding(); }
    catch (e) { console.warn('[contract] branding:', errText(e)); }   // без логотипа договор всё равно печатается
    // COMPANY_REQUISITES_V1 — реквизиты Исполнителя из «Настройки → Компания»;
    // не прочитались — {}: договор печатается, реквизиты линиями.
    const company = await loadContractCompany();
    const html = buildContractHtml({ patient: snapshot(c), date: c.signed_at, period: { from: c.period_from, to: c.period_to }, amount: c.amount, logoUrl: brand.logoUrl || null, company });
    w.document.open(); w.document.write(html); w.document.close();
}
export function printContract(c) {
    const w = openPrintWindow();
    if (w) printInto(w, c);
}

/**
 * Вкладка «Договоры». Возвращает карточку, которая сама загружает список.
 * @param patient           строка patients (select('*'))
 * @param onPatientChanged  карта пациента изменилась (паспорт и т.п. ушли в карту) — перечитать её
 */
export function renderPatientContracts({ patient, onPatientChanged } = {}) {
    const p = patient || {};
    const st = { list: null, error: '', form: null, busy: false };
    const wrap = h('div', { class: 'card' });

    async function load() {
        const { data, error } = await supabase.rpc('patient_contracts', { patient_id: p.id });
        if (error) { st.error = errText(error); st.list = null; }
        else { st.error = ''; st.list = (data && data.contracts) || []; }
        paint();
    }

    function openForm() {
        st.form = {
            signed_at: todayYmd(), period_from: '', period_to: '', amount: '',
            passport_number: p.passport_number || '', passport_issued_by: p.passport_issued_by || '',
            national_id: p.national_id || '', address: p.address || '', phone: p.phone || '',
            update_patient: true,
        };
        paint();
    }

    // Сохранить; вернёт договор или null (отказ показан).
    async function save() {
        const f = st.form;
        const args = { patient_id: p.id, signed_at: f.signed_at, period_from: f.period_from || null, period_to: f.period_to || null,
            amount: f.amount === '' ? null : f.amount, passport_number: f.passport_number, passport_issued_by: f.passport_issued_by,
            national_id: f.national_id, address: f.address, phone: f.phone, update_patient: !!f.update_patient };
        st.busy = true;
        const { data, error } = await supabase.rpc('save_patient_contract', args);
        st.busy = false;
        if (error) { toast(tr('Не удалось сохранить') + ': ' + errText(error), 'fail'); return null; }
        toast(fmt('Договор № {n} оформлен.', { n: data.contract_no }), 'ok');
        const touchedCard = !!f.update_patient;
        st.form = null;
        await load();
        if (touchedCard && onPatientChanged) onPatientChanged();
        return data;
    }

    async function remove(c) {
        if (!confirm(fmt('Удалить договор № {n}?', { n: c.contract_no }))) return;
        const { error } = await supabase.rpc('delete_patient_contract', { id: c.id });
        if (error) { toast(errText(error), 'fail'); return; }
        toast(tr('Договор удалён.'), 'ok');
        await load();
    }

    // ---- форма ----
    function input(key, { type = 'text', placeholder = null, inputmode = null } = {}) {
        const f = st.form;
        const inp = h('input', { type, placeholder, inputmode, autocomplete: 'off', dataset: { field: key }, style: INPUT });
        inp.value = f[key] == null ? '' : String(f[key]);
        const sync = () => { f[key] = inp.value; };
        inp.addEventListener('input', sync);
        inp.addEventListener('change', sync);
        return inp;
    }
    const labelled = (label, control, extra = {}) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: 'var(--ink-500)', minWidth: 0, ...extra } }, h('span', null, label), control);

    function formEl() {
        const f = st.form;
        const noPassport = !String(p.passport_number || '').trim();
        const box = h('input', { type: 'checkbox', dataset: { field: 'update_patient' } });
        box.checked = !!f.update_patient;
        box.addEventListener('change', () => { f.update_patient = !!box.checked; });

        const saveBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Check', { size: 13 }), ' ', 'Сохранить');
        saveBtn.addEventListener('click', async () => { saveBtn.disabled = true; const c = await save(); if (!c) saveBtn.disabled = false; });
        const savePrintBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Print', { size: 13 }), ' ', 'Сохранить и печатать');
        savePrintBtn.addEventListener('click', async () => {
            const w = openPrintWindow();
            if (!w) return;
            savePrintBtn.disabled = true;
            const c = await save();
            if (!c) { savePrintBtn.disabled = false; w.close(); return; }
            printInto(w, c);
        });

        return h('div', { style: { padding: '14px 20px 18px', borderBottom: '1px solid var(--ink-100)', background: 'var(--ink-25, #f8fafa)' } },
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '10px' } },
                labelled('Дата договора', input('signed_at', { type: 'date' })),
                labelled('Срок с', input('period_from', { type: 'date' })),
                labelled('по', input('period_to', { type: 'date' })),
                labelled('Стоимость, сум', input('amount', { inputmode: 'numeric', placeholder: '1 500 000' }))),
            h('div', { style: { fontSize: '11.5px', fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--ink-600)', margin: '16px 0 6px' } }, 'Данные заказчика'),
            h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '8px', color: noPassport ? 'var(--warn-700, #b45309)' : null } },
                noPassport ? 'В карте нет паспорта — впишите серию и номер, они сохранятся в карту.' : 'Подставлены из карты пациента; изменённое здесь попадёт и в карту.'),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px' } },
                labelled('ФИО', h('div', { style: { ...INPUT, background: 'var(--ink-50)', color: 'var(--ink-700)', fontWeight: 600 } }, h('span', null, p.full_name || '—'))),
                labelled('Серия и номер паспорта', input('passport_number', { placeholder: 'AA 1234567' })),
                labelled('Кем выдан', input('passport_issued_by')),
                labelled('ПИНФЛ', input('national_id', { inputmode: 'numeric' })),
                labelled('Адрес', input('address'), { gridColumn: 'span 2' }),
                labelled('Телефон', input('phone', { inputmode: 'tel' }))),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } },
                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px' } }, box, h('span', null, 'Обновить карту пациента этими данными')),
                h('span', { style: { flex: 1 } }),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.form = null; paint(); } }, 'Отмена'),
                saveBtn, savePrintBtn));
    }

    // ---- список ----
    const th = (t, extra = {}) => h('th', { style: { textAlign: 'left', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--ink-500)', padding: '8px 10px', borderBottom: '1px solid var(--ink-100)', ...extra } }, t);
    const td = (t, extra = {}) => h('td', { style: { padding: '9px 10px', borderBottom: '1px solid var(--ink-50)', fontSize: '12.5px', verticalAlign: 'middle', ...extra } }, t);
    function listEl() {
        if (st.error) {
            return h('div', { class: 'row', style: { gap: '10px', padding: '14px 20px', alignItems: 'center' } },
                h('span', { class: 'muted' }, tr('Не удалось загрузить договоры') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить'));
        }
        if (!st.list) return h('div', { class: 'muted', style: { padding: '14px 20px' } }, 'Загрузка…');
        if (!st.list.length) return h('div', { class: 'empty', style: { padding: '22px 20px' } }, 'Договоров ещё нет — оформите первый.');
        return h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, th('№'), th('Дата'), th('Срок'), th('Стоимость'), th('Оформил'), th(''))),
            h('tbody', null, ...st.list.map((c) => h('tr', null,
                td(h('b', null, '№ ' + c.contract_no)),
                td(dmy(c.signed_at)),
                td(c.period_from || c.period_to ? (dmy(c.period_from) || '…') + ' — ' + (dmy(c.period_to) || '…') : '—'),
                td(c.amount == null ? '—' : formatSum(c.amount) + ' ' + tr('сум'), { fontWeight: 600, whiteSpace: 'nowrap' }),
                td(c.created_by_name || '—', { color: 'var(--ink-500)' }),
                td(h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } },
                    h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => printContract(c) }, Icon('Print', { size: 13 }), ' ', 'Печать'),
                    canEdit() ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Удалить', onclick: () => remove(c) }, Icon('Trash', { size: 13 }), ' ', 'Удалить') : null),
                    { textAlign: 'right' })))));
    }

    function paint() {
        clear(wrap);
        const count = st.list && st.list.length ? h('span', { class: 'muted', style: { fontSize: '12px', fontWeight: 500, marginLeft: '6px' } }, String(st.list.length)) : null;
        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Doc', { size: 15 }), ' Договоры', count),
            canEdit() && !st.form
                ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: openForm }, Icon('Plus', { size: 14 }), ' ', 'Новый договор')
                : null));
        if (st.form) wrap.appendChild(formEl());
        wrap.appendChild(listEl());
    }

    paint();
    load();
    return wrap;
}
