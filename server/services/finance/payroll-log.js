// PAYROLL_LOG_V1 — запись в журнал зарплаты (payroll_log, миграция 118).
//
// Владелец решил: финансист ведёт и свою зарплату, как любую другую, но каждое
// изменение записано с тем, кто его сделал. Пишет тот, кто меняет, — в той же
// транзакции, что и само изменение: отказ откатывает и строку журнала.
// Отмену выплаты пишет триггер миграции 118 (её делает общий fin_entry_void).
import { readKpiLinks } from './salary-terms.js';

/** Пять полей условий оплаты в том виде, в каком их пишет журнал. */
export function salaryTerms(u) {
  return {
    salary_type: (u && u.salary_type) || '',
    salary_fixed: Number(u && u.salary_fixed) || 0,
    salary_currency: (u && u.salary_currency) || 'UZS',
    salary_percent: Number(u && u.salary_percent) || 0,
    kpi_links: readKpiLinks(u && u.kpi_links),
  };
}

export const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Одна строка журнала: кто (user), о ком, за какой месяц, что и как было → стало. */
export function writePayrollLog(db, user, { employee_id = null, month = null, action, before = null, after = null }) {
  // База старше миграции 118 (так её собирают тесты прежних миграций) — писать некуда.
  // Рабочая база получает 118 при запуске сервера, до первого запроса.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_log'").get()) return;
  db.prepare(`INSERT INTO payroll_log (user_id, employee_id, month, action, before_json, after_json)
              VALUES (?, ?, ?, ?, ?, ?)`).run(
    user && user.id ? user.id : null, employee_id, month, action,
    before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after));
}
