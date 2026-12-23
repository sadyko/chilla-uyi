// REPORT_COVERAGE_FILTER_V1 — фильтр «Тип покрытия» в конструкторе отчётов.
//
// Ключи совпадают с coverageFilter() в server/services/rpc/reports.js. Как и у
// филиалов, на сервер уходит только НАСТОЯЩЕЕ подмножество: выбраны все —
// пустой список, то есть без фильтра.

export const COVERAGE_OPTIONS = [
    { id: 'self',       label: 'Сам пациент' },
    { id: 'government', label: 'Государство' },
    { id: 'insurance',  label: 'Страховая' },
    { id: 'corporate',  label: 'Корпоративный' },
];

// Ничего не выбрано — ошибка ввода, а не «всё»: молча показать полный отчёт
// человеку, снявшему все галочки, значило бы отдать ему не то, что он просил.
export function coverageArg(selected) {
    const picked = COVERAGE_OPTIONS.map((o) => o.id).filter((id) => selected.has(id));
    if (picked.length === 0) return { ok: false, error: 'Выберите хотя бы один тип покрытия.' };
    return { ok: true, payer_kinds: picked.length === COVERAGE_OPTIONS.length ? [] : picked };
}
