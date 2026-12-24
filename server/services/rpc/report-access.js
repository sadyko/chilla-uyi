// REPORT_ACCESS_V1 — кто видит отчёты и деньги клиники.
//
// Меню прятало «Отчёты» от ролей без этого раздела, но сервер отдавал отчёты
// любому вошедшему: каждый RPC отчётов принимал пользователя и не смотрел на него.
// Медсестра или оператор колл-центра одним запросом получали выручку, отчёт
// владельца и зарплату врача. Дашборд показывал те же деньги всем, у кого есть
// «Дашборд», и вёл плитками в разделы, которых у роли нет.
//
// Правило одно, то же, что в браузере (permissions.js): админ видит всё; остальным
// отчёты открывает раздел «Отчёты» (reports-hub) из «Настройки → Роли», любой
// уровень, с учётом дополнительных ролей.
//
// FIN_ROLE_V1 — дашборд видят только администратор и финансист (FIN_ROLES, с учётом
// дополнительных ролей). Это постоянное правило, а не раздел из «Настройки → Роли»:
// старый ключ 'dashboard' в строке роли ничего не открывает. Деньги на дашборде
// по-прежнему привязаны к «Отчётам»: финансист, у которого их забрали, видит сводку
// без денег.
//
// Замок стоит на входе RPC (index.js), а не внутри расчётов: ежедневная сводка в
// Telegram и тесты зовут расчёты напрямую и не должны о нём знать.
import { canViewSection, hasAnyRole, FIN_ROLES } from '../roles.js';
import { dashboardSummary } from './dashboard.js';

export const REPORTS_SECTION = 'reports-hub';

class AccessError extends Error {
  constructor(msg) { super(msg); this.status = 403; }
}

const isAdmin = (user) => hasAnyRole(user, ['admin']);

export function canSeeReports(db, user) {
  return isAdmin(user) || canViewSection(db, user, REPORTS_SECTION);
}

export function requireReports(db, user) {
  if (!canSeeReports(db, user)) throw new AccessError('Раздел «Отчёты» вам не выдан.');
}

/** Обернуть RPC отчёта: сначала право на «Отчёты», потом сам расчёт. */
export function reportGuard(fn) {
  return (db, args, user) => {
    requireReports(db, user);
    return fn(db, args, user);
  };
}

// «Аналитика сайта» открывается в браузере по разделу «Веб-сайт» (isRouteAllowed
// для website-report); сервер отдавал её любому вошедшему.
export const WEBSITE_SECTION = 'website';

export function websiteGuard(fn) {
  return (db, args, user) => {
    if (!isAdmin(user) && !canViewSection(db, user, WEBSITE_SECTION)) {
      throw new AccessError('Раздел «Веб-сайт» вам не выдан.');
    }
    return fn(db, args, user);
  };
}

// Денежные поля сводки. Остальное — счётчики пациентов и визитов, источники
// пациентов и «Операционное состояние — сейчас» — роль с дашбордом видит.
const MONEY_TOP = ['collected_today', 'outstanding_amount', 'outstanding_count', 'by_group', 'doctors', 'top_services', 'methods', 'aging'];
const MONEY_PERIOD = ['revenue', 'paid_invoices', 'avg_check', 'produced'];

function omit(obj, keys) {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

export function withoutMoney(d) {
  return {
    ...omit(d, MONEY_TOP),
    finance: false,
    current: omit(d.current || {}, MONEY_PERIOD),
    previous: omit(d.previous || {}, MONEY_PERIOD),
    series: (d.series || []).map((day) => omit(day, ['revenue'])),
  };
}

export function dashboardForUser(db, args, user) {
  if (!hasAnyRole(user, FIN_ROLES)) {   // FIN_ROLE_V1
    throw new AccessError('Раздел «Дашборд» вам не выдан.');
  }
  const d = dashboardSummary(db, args, user);
  return canSeeReports(db, user) ? { ...d, finance: true } : withoutMoney(d);
}
