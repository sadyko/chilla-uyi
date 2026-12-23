// public/js/admin/print-branding.js
// PRINT_BRANDING_V1 — шапка печатного бланка: логотип, название, фирменный цвет
// и контакты клиники из «Настройки → Компания».
//
// Перед печатью клиника перечитывается заново (CLINIC_REFRESH_V1): логотип,
// загруженный минуту назад — здесь или на другом компьютере, — попадает в бланк
// без перезагрузки страницы. Не удалось перечитать — печатаем с тем, что было
// известно при загрузке: бланк важнее свежей шапки.
import { supabase } from '../supabase.js';
import { refreshClinicContext } from './clinic-context.js?v=localclinic2';   // тот же адрес модуля, что у admin.js

const text = (v) => String(v || '').trim();

/** @returns {{ logoUrl: string|null, clinicName: string, address: string, phone: string, accent: string|null }} */
export async function loadPrintBranding() {
    let clinic = null;
    try { clinic = await refreshClinicContext(supabase); }
    catch (e) { console.warn('[print] clinic:', (e && e.message) || e); }
    if (!clinic) clinic = (typeof window !== 'undefined' && window.CLINIC) || null;

    // Настройки печати знают, чья шапка главнее: «Компания» или своя, заданная в
    // конструкторе документов (useCompanyIdentity).
    let s = {};
    try { s = (await import('./views/doc-settings.js?v=sep04cut')).loadDocSettings() || {}; }
    catch (e) { console.warn('[print] doc settings:', (e && e.message) || e); }   // без шапки бланк всё равно печатается

    return {
        logoUrl: s.logoUrl || s.logoDataUrl || null,
        clinicName: text(s.clinicName),
        // Контакты — только те, что клиника ввела сама. В запасных настройках
        // печати лежит ОБРАЗЕЦ (адрес, телефон, почта): чужой адрес на бланке хуже
        // пустого места, поэтому s.address / s.phone сюда не идут.
        address: text(clinic && clinic.address),
        phone: text(clinic && clinic.phone),
        accent: text(s.accent) || null,
    };
}
