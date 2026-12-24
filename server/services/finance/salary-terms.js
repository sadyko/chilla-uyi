// PAYROLL_V1 — условия оплаты сотрудника: одни списки и один разбор для карточки
// сотрудника (/api/users, server/routes/users.js) и для «Финансы → Зарплата →
// Условия» (payroll_terms_set, server/services/rpc/payroll.js). Два места правки —
// одно правило, иначе одно из них однажды примет то, что другое отвергает.

export const SALARY_TYPES = ['', 'fixed', 'percentage', 'fix_plus_kpi'];
export const SALARY_CURRENCIES = ['UZS', 'USD'];

// KPI, к которым привязана премия (users.kpi_links, JSON-массив). Тот же набор,
// что у редактора сотрудника (employee-editor.js KPI_OPTS, sections.js).
export const KPI_LINKS = ['consultations', 'services', 'revenue', 'referrals', 'lab_tests', 'surgeries'];

// DOCTOR_PAY_KPI_WIRE_V1 — KPI «за услуги»: при «Оклад + KPI» гонорар за услуги
// начисляется, только если отмечен один из них. «Направления» сюда не входят —
// вознаграждение за направления считается отдельно. Тот же список, что в кабинете
// врача (consultation.js computeSalary, _svcKpi).
export const SERVICE_KPIS = ['consultations', 'services', 'revenue', 'lab_tests', 'surgeries'];

/** Входящий kpi_links → массив без повторов, или null, если это не список известных KPI. */
export function parseKpiLinks(v) {
  if (v === null || v === '') return [];
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const k of v) {
    if (typeof k !== 'string' || !KPI_LINKS.includes(k)) return null;
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

/** Хранимый kpi_links (JSON-текст или пусто) → массив; испорченное — пустой массив. */
export function readKpiLinks(raw) {
  if (Array.isArray(raw)) return raw.filter((k) => typeof k === 'string');
  if (!raw) return [];
  try {
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Отмечен ли KPI «за услуги». */
export function hasServiceKpi(links) {
  const set = new Set(readKpiLinks(links));
  return SERVICE_KPIS.some((k) => set.has(k));
}
