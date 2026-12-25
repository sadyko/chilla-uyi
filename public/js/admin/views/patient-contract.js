// public/js/admin/views/patient-contract.js
// PATIENT_CONTRACT_V1 — договор на оказание платных услуг во вкладке
// «Документы» карты пациента.
//
// Регистратор печатает договор отсюда: ФИО, паспорт (серия и номер, кем
// выдан), адрес, ПИНФЛ и телефон подставляются из карты, дата — день печати,
// логотип и реквизиты Исполнителя — из «Настройки → Компания»
// (COMPANY_REQUISITES_V1). Что в карте не заполнено, в договоре
// остаётся линией для руки; про паспорт блок говорит заранее — его чаще всего
// и не хватает (PATIENT_PASSPORT_V1).
//
// Сам текст договора — shared/contract-print.js.
import { h, Icon, toast } from '../ui.js';
import { tr } from '../i18n.js';
import { buildContractHtml, CONTRACT_TITLE } from '../../shared/contract-print.js?v=fin2';
import { todayYmd } from '../../shared/admission-forms.js';
import { loadPrintBranding } from '../print-branding.js?v=fin2';   // PRINT_BRANDING_V1
import { loadContractCompany } from '../contract-company.js?v=fin2';   // COMPANY_REQUISITES_V1

export function printPatientContract(patient) {
    // Окно открываем СРАЗУ, в обработчике щелчка: открытое после ожидания
    // сервера браузер считает непрошеным и блокирует.
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) { toast(tr('Браузер заблокировал окно печати — разрешите всплывающие окна.'), 'fail'); return; }
    (async () => {
        let brand = {};
        try { brand = await loadPrintBranding(); }
        catch (e) { console.warn('[contract] branding:', (e && e.message) || e); }   // без логотипа договор всё равно печатается
        const company = await loadContractCompany();   // не прочиталось — {}: реквизиты линиями
        const html = buildContractHtml({ patient, date: todayYmd(), logoUrl: brand.logoUrl || null, company });
        w.document.open(); w.document.write(html); w.document.close();
    })();
}

// Строка во вкладке «Документы»: название договора, что подставится, кнопка «Печать».
export function patientContractRow(patient) {
    const p = patient || {};
    const hasPassport = !!String(p.passport_number || '').trim();
    return h('div', { class: 'row', style: { gap: '12px', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--ink-100)' } },
        h('span', { style: { width: '34px', height: '34px', borderRadius: '9px', flex: 'none', display: 'grid', placeItems: 'center',
            background: 'var(--primary-25, #f2faf8)', color: 'var(--primary-700)', border: '1px solid var(--primary-100, #d7efe9)' } },
            Icon('Doc', { size: 16 })),
        h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600 } }, CONTRACT_TITLE),
            h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '2px', color: hasPassport ? null : 'var(--warn-700, #b45309)' } },
                hasPassport ? 'Заполняется данными из карты: ФИО, паспорт, ПИНФЛ, адрес, телефон'
                    : 'В карте нет паспорта — впишите его в карту или заполните в договоре от руки')),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Печать', onclick: () => printPatientContract(p) },
            Icon('Print', { size: 13 }), ' ', 'Печать'));
}
