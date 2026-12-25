// public/js/admin/contract-company.js
// COMPANY_REQUISITES_V1 — реквизиты Исполнителя для договора с пациентом:
// юридическое название, адрес, телефон, ИНН, р/с, банк, код банка, директор.
// Их вводят в «Настройки → Компания» (doc_settings, id = 1, миграция 113).
//
// Читаем через /api/db — только после входа, как и сам экран «Компания».
// get_clinic_by_slug (window.CLINIC) отвечает и до входа, поэтому банковских и
// налоговых реквизитов в нём нет и не должно быть.
//
// Не удалось прочитать — договор всё равно печатается: реквизиты остаются
// линиями для руки (shared/contract-print.js).
import { supabase } from '../supabase.js';
import { COMPANY_COLUMNS } from '../shared/contract-print.js?v=fin2';

/** @returns {Promise<object>} строка doc_settings с колонками COMPANY_COLUMNS или {} */
export async function loadContractCompany() {
    try {
        const { data, error } = await supabase.from('doc_settings').select(COMPANY_COLUMNS.join(',')).eq('id', 1).single();
        if (error) throw error;
        return data || {};
    } catch (e) {
        console.warn('[contract] company:', (e && e.message) || e);
        return {};
    }
}
