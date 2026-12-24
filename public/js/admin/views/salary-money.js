// PAYROLL_V1 — оклад в кабинете врача в своей валюте (users.salary_currency).
//
// Оклад бывает в сумах или в долларах; гонорар за услуги — всегда в сумах.
// Сложить их нельзя без курса, а курс у кабинета свой не появляется: при окладе
// в $ итог периода показывается двумя частями — «оклад $ + гонорар сум».
// Сумовой оклад показывается как и раньше, одним числом.

export const salaryCurrency = (doc) => (doc && doc.salary_currency === 'USD' ? 'USD' : 'UZS');

const num = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU');

/**
 * Итог периода по правилу кабинета (DOCTOR_PAY_KPI_WIRE_V1): «Оклад» — оклад;
 * «Оклад + KPI» — оклад + гонорар (variable: уже ноль, если KPI «за услуги» не
 * отмечен); «Процент» и не задан — гонорар (variableAll). При окладе в $ total —
 * только сумовая часть, оклад остаётся отдельно (fixed_in_total).
 */
export function periodTotal({ type, fixed, variable, variableAll, currency }) {
    const fixedIn = type === 'fixed' || type === 'fix_plus_kpi';
    const uzs = type === 'fixed' ? 0 : type === 'fix_plus_kpi' ? variable : variableAll;
    return { total: (fixedIn && currency !== 'USD' ? fixed : 0) + uzs, fixed_in_total: fixedIn };
}

/** «600 USD / month» или «3 000 000 UZS / month». */
export const fixedMonthText = (doc) => num(doc && doc.salary_fixed) + ' ' + salaryCurrency(doc) + ' / month';

/** Сумма в валюте: «600 USD», «150 000 UZS». */
export const moneyText = (n, cur) => num(n) + ' ' + cur;

/**
 * Итог периода при окладе в $ (computeSalary: currency 'USD'): оклад отдельно в $,
 * сумовая часть (total) — в сумах; нулевая часть не печатается.
 */
export function usdSalaryTotalText(s) {
    const parts = [];
    if (s.fixed_in_total && s.fixed) parts.push(moneyText(s.fixed, 'USD'));
    if (s.total || !parts.length) parts.push(moneyText(s.total, 'UZS'));
    return parts.join(' + ');
}
