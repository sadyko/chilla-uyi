// Reporting RPCs — read-only. /api/db can't do SUM/GROUP BY/date-range
// filters on most tables, so both the period-overview KPIs and the tabular
// date-range reports are computed here from raw rows. Who may call them is
// decided at the RPC entry (REPORT_ACCESS_V1, report-access.js reportGuard):
// the «Отчёты» section or admin. These functions do not check it themselves,
// so the daily Telegram summary and the tests can call them directly.

import { today, localDate, localMonth, inLocalRange } from '../domain/day.js';
import { outstandingWhere, isOutstanding, isVoided } from '../domain/money.js';
// INVOICE_METHOD_COLUMN_V1 — словарь способов оплаты общий с браузером. Тот же
// приём, что в services/telegram/render.js, который берёт оттуда doc-render.js:
// модуль чистый (без DOM и без node-встроенных), поэтому грузится в обоих.
import { formatMethods } from '../../../public/js/shared/payment-methods.js';
import { INFLOW_SQL } from '../../../public/js/shared/payment-methods.js';   // DEPOSIT_REVENUE_V1
import { canRead } from '../../db/schema-registry.js';   // FIN_ROLE_V1 — старые выборки только тем, кто читает их таблицы
import { effectiveRoles } from '../roles.js';

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// Accepts a 'YYYY-MM-DD'-ish string (also tolerates a full timestamp, since
// only the date portion is ever used in a date(col) BETWEEN comparison).
// Anything else is rejected so a bad range never silently matches nothing
// (or everything).
function isDateish(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
}

function resolveRange(db, args) {
  const t = today(db);
  const from = args && args.from !== undefined && args.from !== null && args.from !== '' ? args.from : t;
  const to = args && args.to !== undefined && args.to !== null && args.to !== '' ? args.to : t;
  if (!isDateish(from)) {
    throw new RpcError('from must be a YYYY-MM-DD date.', 400);
  }
  if (!isDateish(to)) {
    throw new RpcError('to must be a YYYY-MM-DD date.', 400);
  }
  return { from, to };
}

export function reportsOverview(db, args, _user) {
  const { from, to } = resolveRange(db, args);
  const one = (sql, ...p) => db.prepare(sql).get(...p);

  const cash_collected = one(
    // DEPOSIT_REVENUE_V1 — платежи «кошельком» уже посчитаны выручкой в день
    // приёма депозита; второй раз их считать нельзя.
    `SELECT COALESCE(SUM(amount),0) s FROM payments WHERE ${INFLOW_SQL} AND ${inLocalRange('paid_at')}`,
    from, to
  ).s;
  const invoices_created = one(
    `SELECT COUNT(*) n FROM invoices WHERE ${inLocalRange('created_at')}`,
    from, to
  ).n;
  const patients_new = one(
    `SELECT COUNT(*) n FROM patients WHERE ${inLocalRange('created_at')}`,
    from, to
  ).n;
  const visits_count = one(
    `SELECT COUNT(*) n FROM visits WHERE ${inLocalRange('visit_date')}`,
    from, to
  ).n;
  // All-time (not range-limited): what's currently owed across all open invoices.
  const outstanding_total = one(
    `SELECT COALESCE(SUM(total_amount - paid_amount),0) s FROM invoices WHERE ${outstandingWhere()}`
  ).s;

  return {
    cash_collected: round2(cash_collected),
    invoices_created,
    patients_new,
    visits_count,
    outstanding_total: round2(outstanding_total),
    from,
    to,
  };
}

// REVENUE_DATE_V1 — НА КАКУЮ ДАТУ встаёт выручка.
//
// Было `i.created_at` — день, когда ВЫПИСАЛИ счёт. Колл-центр и регистратура
// заводят счёт на завтрашний приём, пациент приходит и платит назавтра, и
// выручка оседала на дне звонка. При этом «собрано за день» на дашборде и
// ежедневный отчёт в Telegram всегда считали по payments.paid_at — то есть два
// набора отчётов про один день называли разные числа, и сойтись не могли.
//
// На боевых данных с 1 сентября так разъехались 249 счетов на 111 455 000 сум.
// Обычно расхождение в пределах миллиона и за неделю взаимно гасится, но
// 17 октября день был показан как 37,3 млн вместо 48,4 млн.
//
// Владелец выбрал ДЕНЬ ОПЛАТЫ: выручка встаёт туда же, куда деньги в кассе,
// и все отчёты наконец называют одно число.
//
// COALESCE, а не голый paid_at: у неоплаченного счёта paid_at пуст, и без
// запасного значения такие счета выпали бы из отчётов ВОВСЕ — вместе с долгом
// и со всей работой по корпоративным договорам, где оплаты может не быть
// месяцами. Они остаются на дне выставления, то есть ровно там, где и были.
const REVENUE_DATE = `COALESCE(i.paid_at, i.created_at)`;

// FIN_ROLE_V1 — старые виды run_report — голые выборки из таблиц: список визитов
// (дата, пациент, врач, тип, статус), список карт пациентов, платежи, счета…
// «Отчёты» сами по себе их не открывают: runReport отдаёт вид только тому, кто
// прочёл бы каждую его таблицу (tables — все таблицы его SQL) сам через /api/db —
// та же проверка canRead по основной и доп. ролям, что в query-compiler.js.
// Роли ALL_STAFF читают их все и ничего не теряют. Финансист «Отчёты» имеет, а
// таблиц пациентов не читает: ФИО, МРН и телефон он видит только в денежных
// отчётах REPORTS_RU (решение владельца, 2026-12-24). Вид без tables закрыт всем.
const REPORTS = {
  payments: {
    tables: ['payments', 'invoices', 'patients', 'users'],
    columns: ['Date', 'Patient', 'Invoice', 'Amount', 'Method', 'Cashier'],
    sql: `
      SELECT ${localDate('p.paid_at')} AS date,
             pt.full_name           AS patient,
             i.invoice_number       AS invoice,
             p.amount                AS amount,
             p.method                AS method,
             u.full_name             AS cashier
        FROM payments p
        JOIN invoices i ON i.id = p.invoice_id
        JOIN patients pt ON pt.id = i.patient_id
        LEFT JOIN users u ON u.id = p.cashier_id
       WHERE ${inLocalRange('p.paid_at')}
       ORDER BY p.paid_at
    `,
    row: (r) => [r.date, r.patient, r.invoice, round2(r.amount), r.method, r.cashier || ''],
  },
  invoices: {
    tables: ['invoices', 'patients'],
    columns: ['Invoice #', 'Date', 'Patient', 'Total', 'Paid', 'Balance', 'Status'],
    sql: `
      SELECT i.invoice_number AS invoice_number,
             ${localDate(REVENUE_DATE)} AS date,
             pt.full_name AS patient,
             i.total_amount AS total,
             i.paid_amount AS paid,
             (i.total_amount - i.paid_amount) AS balance,
             i.status AS status
        FROM invoices i
        JOIN patients pt ON pt.id = i.patient_id
       WHERE ${inLocalRange(REVENUE_DATE)}
       ORDER BY i.created_at
    `,
    row: (r) => [r.invoice_number, r.date, r.patient, round2(r.total), round2(r.paid), round2(r.balance), r.status],
  },
  services: {
    tables: ['invoice_items', 'invoices', 'services'],
    columns: ['Service', 'Qty', 'Revenue'],
    sql: `
      SELECT s.name AS service,
             SUM(ii.quantity) AS qty,
             SUM(ii.total) AS revenue
        FROM invoice_items ii
        JOIN invoices i ON i.id = ii.invoice_id
        JOIN services s ON s.id = ii.service_id
       WHERE ${inLocalRange(REVENUE_DATE)}
       GROUP BY s.id, s.name
       ORDER BY revenue DESC
    `,
    row: (r) => [r.service, r.qty, round2(r.revenue)],
  },
  visits: {
    tables: ['visits', 'patients', 'users'],
    columns: ['Date', 'Patient', 'Doctor', 'Type', 'Status'],
    sql: `
      SELECT ${localDate('v.visit_date')} AS date,
             pt.full_name AS patient,
             u.full_name AS doctor,
             v.visit_type AS type,
             v.status AS status
        FROM visits v
        JOIN patients pt ON pt.id = v.patient_id
        LEFT JOIN users u ON u.id = v.doctor_id
       WHERE ${inLocalRange('v.visit_date')}
       ORDER BY v.visit_date
    `,
    row: (r) => [r.date, r.patient, r.doctor || '', r.type, r.status],
  },
  patients: {
    tables: ['patients'],
    columns: ['MRN', 'Name', 'Gender', 'Registered'],
    sql: `
      SELECT mrn, full_name, gender, ${localDate('created_at')} AS registered
        FROM patients
       WHERE ${inLocalRange('created_at')}
       ORDER BY created_at
    `,
    row: (r) => [r.mrn, r.full_name, r.gender, r.registered],
  },
  stock_movements: {
    tables: ['stock_movements', 'products'],
    columns: ['Date', 'Product', 'Type', 'Qty', 'Unit cost'],
    sql: `
      SELECT ${localDate('sm.created_at')} AS date,
             pr.name AS product,
             sm.kind AS kind,
             sm.qty AS qty,
             sm.unit_cost AS unit_cost,
             sm.id AS id
        FROM stock_movements sm
        JOIN products pr ON pr.id = sm.product_id
       WHERE ${inLocalRange('sm.created_at')}
       ORDER BY sm.id DESC
    `,
    row: (r) => [r.date, r.product, r.kind, r.qty, r.unit_cost == null ? null : round2(r.unit_cost)],
  },
};

// ---------------------------------------------------------------------------
// REPORTS_HUB_RU_V1 — the seven report kinds behind the card-grid Reports page
// (mirrors production easymed's Reports hub). Each takes {from, to, branch_ids}
// where branch_ids is a PROPER-subset filter: empty/absent = all branches,
// including rows whose branch_id is NULL (same semantics as production).
// ---------------------------------------------------------------------------

// Validated branch filter → { clause: ' AND col IN (?,?)', params: [...] }.
function branchFilter(args, col) {
  const ids = args && args.branch_ids;
  if (!Array.isArray(ids) || ids.length === 0) return { clause: '', params: [] };
  const clean = ids.map(Number).filter(Number.isInteger);
  if (clean.length === 0) return { clause: '', params: [] };
  // CASH_RECONCILE_V1 — строка с НЕИЗВЕСТНЫМ филиалом остаётся видна при любом
  // выборе. Филиал проставлен не везде (счёт стационара пишет NULL всегда, счёт
  // визита наследует его от визита — на боевой базе 849 счетов без филиала), и
  // строгий IN(...) прятал эти деньги из отчёта целиком, вместо того чтобы
  // показать их не в той колонке. В отчёте о деньгах пропажа суммы хуже, чем
  // неточная разбивка: пропажу никто не заметит, а искать её будут в кассе.
  return { clause: ` AND (${col} IN (${clean.map(() => '?').join(',')}) OR ${col} IS NULL)`, params: clean };
}

// REPORT_COVERAGE_FILTER_V1 — «Тип покрытия»: кто платит по СЧЁТУ. Покрытие у
// счёта ровно одно (invoices.payer_id → payers.kind; без плательщика — сам
// пациент), поэтому фильтр режет счётные отчёты без двусмысленности — в отличие
// от способа оплаты, которым один счёт бывает закрыт сразу несколькими.
//
// Виды сворачиваются РОВНО как в диаграмме ownerReport.byPayer: corporate|b2b —
// корпоратив, state|government — госпрограмма, любой другой вид — страховая.
// Разойдись правила — один экран показывал бы по фильтру одно, по диаграмме
// другое, а счёт с непривычным написанием вида выпадал бы из выборки молча.
// Экспорт — для «Итога дня» в Telegram (DAILY_REPORT_COVERAGE_V1): сообщение
// обязано делить виды так же, как экран, иначе однажды разойдётся с ним.
export const CORPORATE_KINDS = ['corporate', 'b2b'];
export const GOVERNMENT_KINDS = ['state', 'government'];
const COVERAGE_KEYS = ['self', 'government', 'insurance', 'corporate'];

function coverageClause(key, invAlias) {
  const inKinds = (kinds) => ({
    sql: `${invAlias}.payer_id IN (SELECT id FROM payers WHERE kind IN (${kinds.map(() => '?').join(',')}))`,
    params: kinds,
  });
  if (key === 'self') return { sql: `${invAlias}.payer_id IS NULL`, params: [] };
  if (key === 'corporate') return inKinds(CORPORATE_KINDS);
  if (key === 'government') return inKinds(GOVERNMENT_KINDS);
  const known = [...CORPORATE_KINDS, ...GOVERNMENT_KINDS];   // 'insurance' — всё остальное
  return {
    sql: `${invAlias}.payer_id IN (SELECT id FROM payers WHERE kind IS NULL OR kind NOT IN (${known.map(() => '?').join(',')}))`,
    params: known,
  };
}

// Как и у филиалов, фильтрует только НАСТОЯЩЕЕ подмножество: все виды сразу
// или ни одного известного — это «без фильтра», а не пустой отчёт.
function coverageFilter(args, invAlias) {
  const raw = args && args.payer_kinds;
  if (!Array.isArray(raw)) return { clause: '', params: [] };
  const picked = COVERAGE_KEYS.filter((k) => raw.includes(k));
  if (picked.length === 0 || picked.length === COVERAGE_KEYS.length) return { clause: '', params: [] };
  const parts = picked.map((k) => coverageClause(k, invAlias));
  return {
    clause: ` AND (${parts.map((p) => p.sql).join(' OR ')})`,
    params: parts.flatMap((p) => p.params),
  };
}

// Фильтры счётных отчётов: филиал + покрытие одной парой { clause, params } —
// запросы подставляют её туда же, куда раньше подставляли только филиал.
function invoiceFilters(args, invAlias = 'i') {
  const b = branchFilter(args, `${invAlias}.branch_id`);
  const c = coverageFilter(args, invAlias);
  return { clause: b.clause + c.clause, params: [...b.params, ...c.params] };
}

// OWNER_BY_DEPARTMENT_V1 — подпись для услуг, которым отделение не проставлено.
// Тире по краям, чтобы строка не читалась как название настоящего отделения.
const NO_DEPARTMENT_RU = '— без отделения —';

const INV_STATUS_RU = {
  unpaid: 'Не оплачен', partial: 'Частично', paid: 'Оплачен',
  refunded: 'Возврат', void: 'Отменён', debt: 'Долг',
};

// REVENUE_COLUMNS_V2 — как называется группа услуги, если она осталась на старом
// перечислении services.type: у 15 из 553 услуг нет type_id, и без запасного
// словаря строка отчёта осталась бы с пустой группой.
const SERVICE_TYPE_RU = {
  consultation: 'Консультации', lab: 'Лаборатория', procedure: 'Процедуры',
  imaging: 'Диагностика', radiology: 'Лучевая диагностика', other: 'Прочее',
};

// REVENUE_COLUMNS_V2 — тип покрытия. 'state' и 'government' — одно и то же в
// разных местах базы (см. visit-wizard.js), поэтому оба ведут в одну строку.
const PAYER_KIND_RU = {
  insurance: 'Страховая', corporate: 'Корпоративный',
  government: 'Государственный', state: 'Государственный',
};
// Счёт без плательщика оплачивает сам пациент — это тоже тип покрытия, а не
// пустая клетка: иначе «нет данных» и «платит сам» в отчёте неразличимы.
const SELF_PAY_RU = 'Сам пациент';

// REFERRAL_REWARDS_V1 — ставка вознаграждения по источнику направления.
// Живёт здесь, а не внутри отчёта «Рефералы», потому что «Общая выручка» теперь
// печатает выплату построчно: разойдись эти два расчёта — сумма выплат по
// строкам перестала бы сходиться с итогом по источнику, и понять, какой из
// отчётов врёт, было бы нельзя.
// REFERRAL_SOURCE_OWN_REWARD_V1 / REFERRAL_FIXED_RATE_V1 — разбор карты ставок
// по группам услуг. Одинаковый для категории и для источника: редактор ставок
// у них общий, значит и формат обязан быть один.
//
//   число            -> процент (старый формат редактора);
//   { k:'fix', v }    -> фиксированная сумма за единицу услуги;
//   { k:'pct', v }    -> процент;
//   массив [{type_id, pct|k+v}] -> прежняя альтернативная форма.
function parseGroupRates(raw0) {
  const groups = new Map();
  try {
    const raw = typeof raw0 === 'string' ? JSON.parse(raw0 || 'null') : raw0;
    const norm = (val) => {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const v = Number(val.v);
        if (!Number.isFinite(v)) return null;
        return val.k === 'fix' ? { pct: null, fix: v } : { pct: v, fix: null };
      }
      const n = Number(val);
      return Number.isFinite(n) ? { pct: n, fix: null } : null;
    };
    const put = (t, entry) => { if (Number.isInteger(t) && t > 0 && entry) groups.set(t, entry); };
    if (Array.isArray(raw)) {
      for (const g of raw) put(Number(g && g.type_id), norm(g && (g.k != null ? g : g.pct)));
    } else if (raw && typeof raw === 'object') {
      for (const [k, pv] of Object.entries(raw)) put(Number(k), norm(pv));
    }
  } catch (e) { /* битый JSON — ставок по группам нет */ }
  return groups;
}
const numOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

export function referralRewards(db) {
  const rows = db.prepare('SELECT name, percent FROM referral_rewards WHERE active = 1').all();
  const byName = new Map(rows.map((r) => [r.name.trim().toLowerCase(), r.percent]));

  // REFERRAL_SOURCE_OWN_REWARD_V1 — договор с КОНКРЕТНЫМ источником.
  //
  // EASYMED_REVIEW crm-marketing-medreps-6 — ключ договора — id источника
  // (bySourceId): имя уникальным не бывает (уникален только код, миграция 085), и
  // договор одного «Тестов А.» по имени доставался бы его тёзке. bySource (по имени)
  // остаётся для вызова без id.
  const bySource = new Map();
  const bySourceId = new Map();
  try {
    for (const s of db.prepare('SELECT id, name, default_pct, group_rates FROM referral_sources WHERE custom_reward = 1').all()) {
      const entry = { defaultPct: numOrNull(s.default_pct), groups: parseGroupRates(s.group_rates) };
      bySource.set(String(s.name || '').trim().toLowerCase(), entry);
      bySourceId.set(s.id, entry);
    }
  } catch (e) { /* до миграции 084 колонок нет — работаем по категориям */ }

  // REFERRAL_CATEGORY_RATES_V1 — стандарты, заданные прямо на категории:
  // общий default_pct и ставки по группам услуг (JSON [{type_id, pct}]).
  const byCategory = new Map();
  try {
    for (const c of db.prepare('SELECT name, default_pct, group_rates FROM referral_source_categories WHERE active = 1').all()) {
      byCategory.set(String(c.name || '').trim().toLowerCase(), {
        defaultPct: numOrNull(c.default_pct),
        groups: parseGroupRates(c.group_rates),
      });
    }
  } catch (e) { /* до миграции 072 колонок нет — работаем по-старому */ }
  return { byName, byCategory, bySource, bySourceId };
}

// Порядок ставок, от точного к общему:
//   1. «Вручную»   — строка referral_rewards, названная как ИСТОЧНИК;
//   2. «По группам» — ставка категории для группы (типа) услуги этой строки;
//   3. «Стандарт»  — общий default_pct категории (задан при создании типа);
//   4. «Общий»     — строка referral_rewards, названная как категория (наследие);
//   5. ноль.
// Экспортируется ради тестов: это денежный расчёт, глазами его не проверить.
// `sourceId` (EASYMED_REVIEW crm-marketing-medreps-6) — id источника строки: свой
// договор ищется по нему, а не по имени, которое бывает у двух врачей сразу.
export function referralRewardPct(rewards, source, category, serviceTypeId, sourceId) {
  const key = String(source || '').trim().toLowerCase();
  const sid = Number(sourceId);

  // REFERRAL_SOURCE_OWN_REWARD_V1 — свой договор с этим врачом перекрывает
  // категорию ТАМ, ГДЕ ОН ЗАПОЛНЕН, и только там.
  //
  // Договор почти всегда частичный: «как обычно, но за хирургию 15%». Поэтому
  // незаполненная ставка означает «здесь по стандарту», и расчёт продолжается
  // по категории, а не обрывается нулём.
  //
  // Ноль, введённый ЯВНО, — это ставка, а не пустота: «за лабораторию не
  // платим» остаётся выразимым, для этого в поле ставится 0. Пустое поле и 0
  // здесь означают разное, и различает их loader (numOrNull).
  const mine = (Number.isInteger(sid) && sid > 0 && rewards.bySourceId)
    ? rewards.bySourceId.get(sid)
    : (rewards.bySource && rewards.bySource.get(key));
  if (mine) {
    const t = Number(serviceTypeId);
    if (Number.isInteger(t) && mine.groups.has(t)) {
      const g = mine.groups.get(t);
      return { pct: g.pct, fix: g.fix, mode: 'Свой договор · группа' };
    }
    if (mine.defaultPct != null) return { pct: mine.defaultPct, fix: null, mode: 'Свой договор' };
    // Ничего своего на эту услугу нет — падаем в категорию ниже.
  }

  const own = rewards.byName.get(key);
  if (own != null) return { pct: own, fix: null, mode: 'Вручную' };
  const cat = rewards.byCategory.get(String(category || '').trim().toLowerCase());
  if (cat) {
    const t = Number(serviceTypeId);
    if (Number.isInteger(t) && cat.groups.has(t)) {
      // REFERRAL_FIXED_RATE_V1 — групповая ставка может быть процентом ИЛИ
      // фиксированной суммой за единицу. Loader нормализует в { pct, fix };
      // на всякий случай принимаем и голое число (процент) из ручных карт/тестов.
      const g = cat.groups.get(t);
      const norm = (g && typeof g === 'object') ? g : { pct: Number(g), fix: null };
      return { pct: norm.pct, fix: norm.fix, mode: 'По группам' };
    }
    if (cat.defaultPct != null) return { pct: cat.defaultPct, fix: null, mode: 'Стандарт' };
  }
  const legacy = rewards.byName.get(String(category || '').trim().toLowerCase());
  return { pct: legacy != null ? legacy : 0, fix: null, mode: 'Общий' };
}

// REFERRAL_FIXED_RATE_V1 — вознаграждение за одну строку услуги: фиксированная
// сумма за единицу (fix != null, умножается на количество, скидку игнорирует —
// как фикс-ставка врача) ИЛИ процент от суммы строки после скидки. Один вход для
// всех отчётов, чтобы % и фикс считались одинаково везде.
export function referralRewardForLine(ref, lineAfterDiscount, qty) {
  if (ref && ref.fix != null) {
    const n = Number(qty); return ref.fix * (Number.isFinite(n) && n > 0 ? n : 1);
  }
  return lineAfterDiscount * ((ref && ref.pct) || 0) / 100;
}

// One de-duplicated doctor/rate per invoice item: a single visit_service per
// item, and the best active rate per (doctor, service) — plain LEFT JOINs on
// doctor_rates could multiply rows when duplicates exist.
const ITEM_DOCTOR_JOIN = `
  LEFT JOIN (SELECT invoice_item_id, MIN(doctor_id) AS doctor_id
               FROM visit_services
              WHERE invoice_item_id IS NOT NULL AND doctor_id IS NOT NULL
              GROUP BY invoice_item_id) vs ON vs.invoice_item_id = ii.id
  LEFT JOIN users doc ON doc.id = vs.doctor_id
  LEFT JOIN (SELECT doctor_id, service_id, MAX(percent) AS percent, MAX(fix) AS fix FROM (
               SELECT doctor_id, service_id, percent, NULL AS fix
                 FROM doctor_rates WHERE active = 1
               UNION ALL
               -- DOC_RATE_JSON_V1 — ставки из карточки сотрудника («Услуги и
               -- ставки», users.service_rates: service_id, pct, fix?, branches).
               -- Ветка branches пока не сужает выборку (одна клиника).
               -- DOCTOR_FIX_RATE_V1 — fix: фиксированная сумма за единицу
               -- услуги; когда она задана, процент к строке не применяется.
               SELECT u.id AS doctor_id,
                      CAST(json_extract(j.value, '$.service_id') AS INTEGER) AS service_id,
                      CAST(json_extract(j.value, '$.pct') AS REAL) AS percent,
                      CAST(json_extract(j.value, '$.fix') AS REAL) AS fix
                 FROM users u, json_each(u.service_rates) j
                WHERE u.service_rates IS NOT NULL AND u.service_rates != ''
                  AND json_valid(u.service_rates)
             ) GROUP BY doctor_id, service_id) dr
         ON dr.doctor_id = vs.doctor_id AND dr.service_id = ii.service_id
`;

// DOC_RATE_JSON_V1 — процент строки: персональная ставка за услугу (таблица или
// JSON карточки), иначе ставка по умолчанию из карточки (service_rate_default).
const ITEM_PCT_SQL = `COALESCE(dr.percent, doc.service_rate_default, 0)`;

// DOCTOR_FIX_RATE_V1 — фиксированная ставка врача за единицу услуги (NULL, если
// врач получает процент). Только из карточки: в таблице doctor_rates фикса нет.
const ITEM_FIX_SQL = `dr.fix`;

// Invoice-level discount prorated onto this item (items carry no own discount).
const ITEM_DISCOUNT_SQL = `CASE WHEN i.subtotal > 0
  THEN i.discount_amount * ii.total / i.subtotal ELSE 0 END`;

// DOCTOR_SHARE_AFTER_TAX_V1 — ЕДИНЫЙ порядок расчёта доли врача:
//
//     база   = сумма строки − скидка (доля скидки счёта на эту строку)
//     налог  = база × ставка налога услуги (у клиники это 6%)
//     доля   = (база − налог) × процент врача
//
// Врач получает процент от того, что осталось у клиники ПОСЛЕ налога, а не от
// оборота: раньше процент брался с базы ДО налога, и на 6% налога врачу
// переплачивалось 6% его доли с каждой строки. Отчёт «Общая выручка» при этом
// печатал колонку «Налог» рядом — то есть сам показывал базу, из которой доля
// НЕ вычиталась.
//
// Ставку налога берём подзапросом, а не через алиас s: services джойнится не во
// всех отчётах (в doctor_salaries его нет), и ссылка на s.tax_rate там уронила
// бы запрос.
const ITEM_TAX_RATE_SQL = `COALESCE((SELECT sx.tax_rate FROM services sx WHERE sx.id = ii.service_id), 0)`;
// EASYMED_REVIEW crm-marketing-medreps-4 — экспорт: тем же правилом medreps.js считает
// базу вознаграждения за внутреннее направление (строка счёта после скидки).
export const ITEM_AFTER_DISCOUNT_SQL = `(ii.total - (${ITEM_DISCOUNT_SQL}))`;
const ITEM_TAX_SQL = `(${ITEM_AFTER_DISCOUNT_SQL} * ${ITEM_TAX_RATE_SQL} / 100.0)`;
const ITEM_NET_SQL = `(${ITEM_AFTER_DISCOUNT_SQL} - ${ITEM_TAX_SQL})`;

// DOCTOR_FIX_RATE_V1 — фиксированная ставка идёт ЗА ЕДИНИЦУ и налогом не режется:
// это оговорённая сумма за услугу, а не доля от выручки. Процент и фикс
// взаимоисключающи: услуга с фиксом процент не платит.
const ITEM_FEE_SQL = `CASE
  WHEN ${ITEM_FIX_SQL} IS NOT NULL THEN ${ITEM_FIX_SQL} * COALESCE(ii.quantity, 1)
  ELSE ${ITEM_NET_SQL} * ${ITEM_PCT_SQL} / 100.0
END`;

// DOCTOR_PAY_BASIS_V1 — за какие счета врачу вообще начисляется гонорар.
//
// Было `i.status = 'paid'`, и на корпоративных и госзаказных услугах зарплата
// не начислялась НИКОГДА. Не из-за ошибки в формуле: счёт плательщика по
// замыслу не доходит до статуса 'paid'. billing.js исключает такие счета из
// «Приёма оплат» («наличных по ним не берут, расчёт идёт по акту и договору»),
// значит оплатить их в кассе нельзя и статус остаётся 'unpaid' навсегда.
// В живой базе из 57 корпоративных счетов 'paid' всего 5, из 60 госзаказных —
// 26; врачи не получили за 58 позиций.
//
// Это тот же просчёт, что уже случился с очередью лаборатории: переход состояния
// висел на оплате, а оплаты по таким счетам не бывает. Там его исправили
// правилом «счёт контрагенту — это разрешение оказать услугу». Здесь — тем же.
//
// Отменённые и возвращённые счета исключены явно: по ним услуга не оказана
// либо деньги вернули, и платить врачу не за что. Без этой оговорки в базу
// попали бы 13 отменённых корпоративных счетов на 28,3 млн.
//
// EASYMED_REVIEW crm-marketing-medreps-4/-5 — то же правило и для вознаграждения
// рефералу (внешнему и внутреннему врачу): клиника платит за деньги, которые
// получила, а не за выставленный и не оплаченный счёт.
export const PAY_BASIS_SQL = `(i.status = 'paid'
  OR (i.payer_id IS NOT NULL AND i.status NOT IN ('void', 'refunded')))`;

// Та часть начисленного, за которую клиника денег ЕЩЁ НЕ ПОЛУЧИЛА: счёт
// выставлен контрагенту и им не закрыт. Владелец просил, чтобы эти деньги были
// видны отдельно, а не растворялись в общем гонораре, — иначе спор «клинике не
// заплатили, а врачу уже начислили» не разрешить, не поднимая счета вручную.
const UNSETTLED_SQL = `(i.payer_id IS NOT NULL AND i.status <> 'paid')`;

// REPORT_DEPOSIT_LINES_V1 — какие строки счетов — выручка построчных отчётов
// («Общая выручка», «Рефералы», «Рентабельность операций», «Отчёт владельца»).
//
// Не отменённые и не возвращённые (VOID_STATUSES): 'refunded' — деньги отданы назад.
//
// И не счёт депозита (DEP-…). Депозит — выручка в день приёма денег
// (DEPOSIT_REVENUE_V1): так его считают дашборд, «Отчёт кассира» и отчёты по
// платежам, а оплату «Кошельком» потом не считают. Построчные отчёты считают услуги,
// и строка «Депозит (предоплата)» там удваивала деньги, потраченные с кошелька
// (строка DEP + строка услуги), платила рефералу за предоплату и оставалась
// выручкой после полного возврата. Счёт депозита узнаём так же, как сверка смен
// (finance-shifts.js DEPOSIT_INVOICE): на него ссылается депозит, или его номер —
// номер депозита. Оба поиска по индексу (миграции 071 и 117).
export const LINE_REVENUE_SQL = `i.status NOT IN ('void', 'refunded')
       AND NOT EXISTS (SELECT 1 FROM patient_deposits d WHERE d.invoice_id = i.id)
       AND NOT EXISTS (SELECT 1 FROM patient_deposits d2 WHERE d2.deposit_number = i.invoice_number)`;

function itemRowsQuery(db, args) {
  const { from, to } = resolveRange(db, args);
  const bf = invoiceFilters(args);   // REPORT_COVERAGE_FILTER_V1 — филиал + покрытие
  // REFERRAL_DETAIL_FAST_V1 — расшифровке по одному источнику не нужны строки
  // всей клиники. Без этого фильтра запрос собирал КАЖДУЮ строку счёта за
  // период (с подзапросами на строку) и отбрасывал почти все в JS: ведомость
  // одному врачу считалась 20+ секунд, и весь сервер (better-sqlite3
  // синхронен) стоял всё это время.
  const srcIds = Array.isArray(args && args.source_ids) ? args.source_ids.filter((x) => Number.isInteger(x)) : null;
  const srcClause = srcIds ? ` AND rs.id IN (${srcIds.map(() => '?').join(',') || 'NULL'})` : '';
  const rows = db.prepare(`
    SELECT ${localDate(REVENUE_DATE)}         AS date,   -- REVENUE_DATE_V1 — та же дата, по которой отобрали строку
           i.invoice_number                   AS invoice,
           i.status                           AS status,
           pt.full_name                       AS patient,
           pt.phone                           AS phone,          -- REVENUE_PATIENT_CONTACT_V1
           pt.mrn                             AS mrn,
           -- REVENUE_PATIENT_CONTACT_V1 — начал ли пациент бота.
           --
           -- Сравнивать telegram_links.phone с patients.phone_local В ЛОБ нельзя:
           -- в таблице связок лежат ДВА формата — 329 записей из 343 с кодом
           -- страны (998XXXXXXXXX) и 11 без него. Равенство находило 11 из 343,
           -- то есть теряло 96% и писало «нет» почти всем, у кого бот есть.
           --
           -- Узбекский код отбрасываем, иностранные номера сравниваем как есть:
           -- последние девять цифр немецкого номера случайно совпадут с чужим
           -- узбекским ключом, и строка получила бы чужого бота.
           --
           -- Отозванные связки (revoked_at) не считаются: человек отвязал номер
           -- или его заблокировали, доставки не будет.
           EXISTS (SELECT 1 FROM telegram_links tl
                    WHERE tl.revoked_at IS NULL
                      AND pt.phone_local IS NOT NULL
                      AND (CASE WHEN length(tl.phone) = 12 AND substr(tl.phone, 1, 3) = '998'
                                THEN substr(tl.phone, 4) ELSE tl.phone END) = pt.phone_local
                  )                           AS has_bot,
           COALESCE(s.name, ii.description)   AS service,
           st.name                            AS service_group,
           s.type                             AS service_type_code,
           -- REVENUE_COLUMNS_V2 — стационарной строку делает СВЯЗЬ с госпитализацией
           -- (её ставит касса при выставлении счёта), а не visit_type: визиты в этой
           -- базе поголовно 'outpatient', даже когда пациент лежит в палате.
           -- EXISTS, а не JOIN: джойн размножил бы строку счёта, если на неё когда-то
           -- сошлись две записи стационара, и выручка удвоилась бы молча.
           EXISTS (SELECT 1 FROM admission_services asv
                    WHERE asv.invoice_item_id = ii.id) AS inpatient,
           py.kind                            AS payer_kind,
           py.name                            AS payer_name,
           ${ITEM_NET_SQL}                    AS after_tax,
           ii.quantity                        AS qty,
           ii.unit_price                      AS price,
           ii.total                           AS amount,
           ${ITEM_DISCOUNT_SQL}               AS discount,
           COALESCE(s.tax_rate, 0)            AS tax_rate,
           doc.full_name                      AS doctor,
           -- REFERRAL_DETAIL_V1 — врач ВИЗИТА: к кому пациента направили.
           -- Отличается от doctor выше: тот — исполнитель конкретной строки, и у
           -- анализов его нет вовсе (в живой базе у всех трёх строк реферала он
           -- пуст, а визит при этом ведёт Гаппоров). На вопрос «кому направили»
           -- отвечает именно визит.
           vdoc.full_name                     AS visit_doctor,
           ${ITEM_PCT_SQL}                    AS doctor_pct,
           ${ITEM_FIX_SQL}                    AS doctor_fix,
           ${ITEM_FEE_SQL}                    AS doctor_fee,
           b.name                             AS branch,
           reg.full_name                      AS registrar,
           -- REVENUE_ADDED_BY_V1 — кто ЗАВЁЛ услугу в визит. Это не тот же
           -- человек, что создал счёт (reg выше): услуги набирает регистратура
           -- или врач в приёме, а счёт печатает касса.
           --
           -- Скалярный подзапрос, а не LEFT JOIN visit_services: связь обратная
           -- (много строк визита -> одна строка счёта), и джойн размножил бы
           -- строку счёта вместе с её суммой. Сегодня дублей нет ни одного, но
           -- ITEM_DOCTOR_JOIN ниже заведён ровно из-за того, что они случаются.
           (SELECT u2.full_name FROM visit_services vs2
              LEFT JOIN users u2 ON u2.id = vs2.created_by
             WHERE vs2.invoice_item_id = ii.id
             ORDER BY vs2.id LIMIT 1)         AS added_service_by,
           pcre.full_name                     AS added_patient_by,
           rs.name                            AS referral,
           -- EASYMED_REVIEW crm-marketing-medreps-6 — ключ источника: тёзки — разные врачи.
           rs.id                              AS referral_id,
           rs.category                        AS referral_category,
           s.type_id                          AS service_type_id,
           -- EASYMED_REVIEW crm-marketing-medreps-5 — строка на основании выплаты
           -- (DOCTOR_PAY_BASIS_V1): только с неё платится вознаграждение рефералу.
           CASE WHEN ${PAY_BASIS_SQL} THEN 1 ELSE 0 END AS pay_basis,
           i.visit_id                         AS visit_id,
           ii.id                              AS item_id      -- SURGERY_CONSUMABLES_SPLIT_V1
      FROM invoice_items ii
      JOIN invoices i  ON i.id = ii.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
      LEFT JOIN services s  ON s.id = ii.service_id
      LEFT JOIN service_types st ON st.id = s.type_id
      LEFT JOIN payers py   ON py.id = i.payer_id
      LEFT JOIN branches b  ON b.id = i.branch_id
      LEFT JOIN users reg   ON reg.id = i.created_by
      -- REVENUE_ADDED_BY_V1 — кто завёл КАРТОЧКУ пациента. Связь 1:1, размножить
      -- строку не может.
      LEFT JOIN users pcre  ON pcre.id = pt.created_by
      LEFT JOIN visits v    ON v.id = i.visit_id
      LEFT JOIN users vdoc  ON vdoc.id = v.doctor_id
      LEFT JOIN referral_sources rs ON rs.id = COALESCE(v.referral_source_id, pt.referral_source_id)
      ${ITEM_DOCTOR_JOIN}
     WHERE ${inLocalRange(REVENUE_DATE)}
       AND ${LINE_REVENUE_SQL}${bf.clause}${srcClause}
     ORDER BY i.created_at, ii.id
  `).all(from, to, ...bf.params, ...(srcIds || []));
  return rows;
}

// REFERRAL_DETAIL_V1 — расшифровка одной строки отчёта «Рефералы».
//
// Сводка отвечает «сколько заплатить», но не отвечает «за что»: источник
// направил трёх пациентов на 150 000 — к кому именно и на какие услуги, из неё
// не видно, а именно это спрашивают, когда сверяют вознаграждение с врачом.
//
// Считается ТЕМ ЖЕ itemRowsQuery и той же referralRewardForLine, что и сводка:
// сумма расшифровки обязана сходиться с суммой строки, из которой её открыли.
// Разойдись они — доверять нельзя ни одной.
export function referralDetailReport(db, args) {
  const a = args || {};
  // EASYMED_REVIEW crm-marketing-medreps-6 — источник задаётся id (source_id): так
  // его открывают «Детали» сводки (row_ids — id) и ведомость врачу. Тёзки — разные
  // врачи, и по имени лист одного собирал бы пациентов и выплату другого. `source`
  // (имя) остаётся для старых вызовов: по нему — все источники с этим именем.
  const sid = Number(a.source_id);
  const byId = Number.isInteger(sid) && sid > 0 ? sid : null;
  const want = byId ? '' : String(a.source || '').trim().toLowerCase();
  const rewardByName = referralRewards(db);
  const rows = [];
  // REFERRAL_DETAIL_FAST_V1 — те же источники, что пройдут сравнение ниже, но
  // отобранные в SQL. toLowerCase — в JS: LOWER() в SQLite не знает кириллицы.
  const q = byId
    ? { ...a, source_ids: [byId] }
    : want
      ? { ...a, source_ids: db.prepare('SELECT id, name FROM referral_sources').all()
          .filter((s) => String(s.name || '').trim().toLowerCase() === want).map((s) => s.id) }
      : args;
  for (const r of itemRowsQuery(db, q)) {
    if (!r.referral) continue;
    // EASYMED_REVIEW crm-marketing-medreps-5 — неоплаченный счёт рефералу не платится
    // (то же правило в сводке ниже): ведомость печатает «сумма оплаченных услуг».
    if (!r.pay_basis) continue;
    if (byId && r.referral_id !== byId) continue;
    if (want && String(r.referral).trim().toLowerCase() !== want) continue;
    const line = r.amount - r.discount;
    const ref = referralRewardPct(rewardByName, r.referral, r.referral_category, r.service_type_id, r.referral_id);
    // Та же подпись ставки, что и в «Общей выручке»: фикс печатаем словом,
    // иначе «0» рядом с ненулевой выплатой читается как «ставки нет».
    const rate = ref && ref.fix != null ? ('фикс ' + round2(ref.fix)) : (ref ? ref.pct : 0);
    rows.push([
      r.date, r.patient, r.mrn || '',
      // Главная колонка расшифровки: К КОМУ направили. Берём врача визита —
      // исполнитель строки у анализов пуст, и колонка была бы из прочерков.
      r.visit_doctor || r.doctor || '—',
      r.service || '',
      r.service_group || SERVICE_TYPE_RU[r.service_type_code] || '',
      // Кто выполнил саму услугу: у приёма это тот же врач, у анализа — никто.
      r.doctor || '—',
      r.qty, round2(line), rate, round2(referralRewardForLine(ref, line, r.qty)),
      r.invoice || '', INV_STATUS_RU[r.status] || r.status,
    ]);
  }
  const columns = ['Дата', 'Пациент', 'МРН', 'Направлен к врачу', 'Услуга', 'Группа услуг', 'Исполнитель',
                   'Кол-во', 'Сумма после скидки', 'Ставка', 'Вознаграждение', '№ счёта', 'Статус'];
  const totalCol = columns.indexOf('Вознаграждение');
  return {
    columns,
    rows,
    services_count: rows.length,
    total: round2(rows.reduce((acc, x) => acc + Number(x[totalCol] || 0), 0)),
    // Итог печатается ПОД своей колонкой, а не в последней: последняя здесь —
    // «Статус», и сумма под ней читалась бы как что угодно.
    total_col: totalCol,
  };
}

function totalRevenueReport(db, args) {
  const rewardByName = referralRewards(db);
  return {
    // REVENUE_COLUMNS_V2 — группа услуги и тип приёма стоят рядом с услугой,
    // «После налога» — сразу за налогом, покрытие — за деньгами, выплата
    // реферала — сразу за самим рефералом: колонку читают вместе с той, из
    // которой она посчитана, иначе среди 26 колонок её не найти.
    // REVENUE_PATIENT_CONTACT_V1 — телефон сразу за именем (по строке выручки
    // перезванивают), следом признак бота: кому результат уйдёт сам, а кого
    // придётся набирать руками.
    columns: ['Дата', '№ счёта', 'Пациент', 'Телефон', 'МРН', 'Telegram-бот',
              'Услуга', 'Группа услуг', 'Тип приёма',
              'Кол-во', 'Цена', 'Сумма',
              'Скидка', 'После скидки', 'Налог %', 'Налог', 'После налога',
              'Тип покрытия', 'Плательщик',
              'Врач', 'Ставка врача', 'Доля врача',
              'Филиал', 'Регистратор', 'Добавил услугу', 'Добавил пациента',
              'Реферал', '% реферала', 'Выплата реферала', 'Статус'],
    rows: itemRowsQuery(db, args).map((r) => {
      const after = r.amount - r.discount;
      // DOCTOR_FIX_RATE_V1 — the rate column states WHICH rate applied. Printing
      // a percentage for a fixed-rate line would read as "this doctor gets 0%"
      // next to a non-zero fee.
      const rate = r.doctor_fix != null ? ('фикс ' + round2(r.doctor_fix)) : r.doctor_pct;
      // База выплаты реферала — сумма ПОСЛЕ СКИДКИ, ровно как в отчёте
      // «Рефералы»: процент с суммы до скидки платил бы за деньги, которых
      // клиника не получала.
      const ref = referralRewardPct(rewardByName, r.referral, r.referral_category, r.service_type_id, r.referral_id);
      return [r.date, r.invoice || '', r.patient, r.phone || '', r.mrn || '',
              r.has_bot ? 'да' : 'нет',
              r.service || '',
              r.service_group || SERVICE_TYPE_RU[r.service_type_code] || '',
              r.inpatient ? 'Стационар' : 'Амбулаторно',
              r.qty,
              round2(r.price), round2(r.amount), round2(r.discount), round2(after),
              r.tax_rate, round2(after * r.tax_rate / 100), round2(r.after_tax),
              PAYER_KIND_RU[r.payer_kind] || r.payer_kind || SELF_PAY_RU,
              r.payer_name || '',
              r.doctor || '', rate,
              round2(r.doctor_fee), r.branch || '', r.registrar || '',
              // REVENUE_ADDED_BY_V1
              r.added_service_by || '', r.added_patient_by || '',
              r.referral || '',
              // REFERRAL_FIXED_RATE_V1 — колонка «% реферала» показывает, КАКАЯ
              // ставка применилась: «фикс N» для суммы за единицу, иначе процент.
              r.referral ? (ref.fix != null ? ('фикс ' + round2(ref.fix)) : ref.pct) : '',
              // EASYMED_REVIEW crm-marketing-medreps-5 — выручка показывает и
              // неоплаченный счёт, но выплаты по нему нет, как в «Рефералах».
              r.referral ? (r.pay_basis ? round2(referralRewardForLine(ref, after, r.qty)) : 0) : '',
              INV_STATUS_RU[r.status] || r.status];
    }),
  };
}

function referralsReport(db, args) {
  const rewardByName = referralRewards(db);
  const buckets = new Map();
  for (const r of itemRowsQuery(db, args)) {
    if (!r.referral) continue;
    if (!r.pay_basis) continue;   // EASYMED_REVIEW crm-marketing-medreps-5 — только полученные деньги
    // EASYMED_REVIEW crm-marketing-medreps-6 — строка сводки — ИСТОЧНИК (id), а не
    // имя: два «Тестов А.» — два врача, две выплаты.
    const b = buckets.get(r.referral_id) || {
      id: r.referral_id, source: r.referral, category: r.referral_category || '', count: 0, amount: 0,
      reward: 0, modes: new Set(),
    };
    b.count += 1;
    const line = r.amount - r.discount;
    b.amount += line;
    // REFERRAL_CATEGORY_RATES_V1 — ставка может зависеть от группы услуги,
    // поэтому вознаграждение складывается по строкам, а не считается одним
    // процентом от итога источника.
    const ref = referralRewardPct(rewardByName, r.referral, r.referral_category, r.service_type_id, r.referral_id);
    b.reward += referralRewardForLine(ref, line, r.qty);
    b.modes.add(ref.mode);
    buckets.set(r.referral_id, b);
  }
  const sorted = [...buckets.values()].sort((a, b) => b.amount - a.amount);
  const rows = sorted
    .map((b) => {
      const mode = b.modes.size === 1 ? [...b.modes][0] : 'Смешанный';
      // Эффективный процент: что реально вышло по строкам. При смешанных
      // ставках одного «истинного» процента не существует.
      const effPct = b.amount > 0 ? round2(b.reward * 100 / b.amount) : 0;
      return [b.source, b.category, mode, b.count, round2(b.amount), effPct, round2(b.reward)];
    });
  return {
    columns: ['Источник', 'Категория', 'Режим ставок', 'Услуг', 'Сумма услуг', '% вознаграждения', 'Вознаграждение'],
    rows,
    // REFERRAL_DETAIL_V1 — ключ строки для кнопки «Детали»: id источника
    // (EASYMED_REVIEW crm-marketing-medreps-6). «Детали» передают его как source_id.
    row_ids: sorted.map((b) => b.id),
  };
}

function invoicesFullReport(db, args) {
  const { from, to } = resolveRange(db, args);
  const bf = invoiceFilters(args);   // REPORT_COVERAGE_FILTER_V1 — филиал + покрытие
  const rows = db.prepare(`
    SELECT i.invoice_number AS number, ${localDate('i.created_at')} AS created,
           pt.full_name AS patient, pt.mrn AS mrn, pt.phone AS phone,
           b.name AS branch, py.name AS payer,
           i.subtotal AS subtotal, i.discount_amount AS discount,
           i.total_amount AS total, i.paid_amount AS paid, i.status AS status,
           COALESCE(${localDate('i.paid_at')}, '') AS paid_at, reg.full_name AS registrar,
           -- INVOICE_METHOD_COLUMN_V1 — чем платили. Подзапросом, а не JOIN'ом:
           -- у счёта может быть НЕСКОЛЬКО платежей (record_payment_split —
           -- часть наличными, часть картой), и join размножил бы строку счёта
           -- по числу оплат, испортив все суммы правее. Тот же приём, что в
           -- rpc/cashier.js для списка счетов кассы.
           (SELECT GROUP_CONCAT(DISTINCT p.method) FROM payments p WHERE p.invoice_id = i.id) AS methods
      FROM invoices i
      JOIN patients pt ON pt.id = i.patient_id
      LEFT JOIN branches b ON b.id = i.branch_id
      -- INVOICES_FULL_PAYER_V1 — плательщик СЧЁТА, а не карточки пациента: по счёту
      -- режет фильтр покрытия этого же отчёта (coverageClause), по нему считают
      -- «Отчёт владельца» и «Тип покрытия» / «Плательщик» в «Общей выручке».
      -- Приписанный к заводу пациент, оплативший услугу сам, — это «Пациент».
      LEFT JOIN payers py  ON py.id = i.payer_id
      LEFT JOIN users reg  ON reg.id = i.created_by
     WHERE ${inLocalRange(REVENUE_DATE)}${bf.clause}
     ORDER BY i.created_at DESC
  `).all(from, to, ...bf.params);
  // INVOICES_FULL_VOID_V1 — отменённый и возвращённый счёт (VOID_STATUSES) остаётся
  // строкой со своим статусом, но в суммы не входит: денежные клетки пустые (null —
  // на экране «—», в Excel пустая клетка), и «Итого» под таблицей (reportTotals
  // складывает только числа) их не считает. Долг — только у счёта, который ещё
  // должны (OUTSTANDING_STATUSES), как на дашборде.
  const money = (r, v) => (isVoided(r.status) ? null : round2(v));
  return {
    columns: ['№ счёта', 'Дата', 'Пациент', 'МРН', 'Телефон', 'Филиал', 'Кто платит',
              'Сумма без скидки', 'Скидка', 'Итого', 'Оплачено', 'Остаток / долг',
              'Статус', 'Способ оплаты', 'Дата оплаты', 'Регистратор'],
    rows: rows.map((r) => [r.number || '', r.created, r.patient, r.mrn || '', r.phone || '',
      r.branch || '', r.payer || 'Пациент', money(r, r.subtotal), money(r, r.discount),
      money(r, r.total), money(r, r.paid),
      money(r, isOutstanding(r.status) ? Math.max(r.total - r.paid, 0) : 0),
      INV_STATUS_RU[r.status] || r.status,
      // GROUP_CONCAT возвращает "cash,card" одной строкой — режем и отдаём в
      // общий с браузером словарь, чтобы оба отчёта «Счета» называли один и тот
      // же платёж одинаково.
      formatMethods(String(r.methods || '').split(',')),
      r.paid_at || '', r.registrar || '']),
  };
}

// EASYMED_REVIEW inventory-procurement-6 — «Поставщик / примечание»: «Принять»
// (receive_stock_lines) хранит поставщика в sm.supplier_id и пишет пустое примечание,
// приход по заказу — примечание «PO …» и поставщика в самом заказе. Колонка — имя
// поставщика (своё у движения, иначе поставщик заказа) и примечание через « · ».
function procurementSupplierCell(supplier, note) {
  const s = String(supplier || '').trim();
  const n = String(note || '').trim();
  return s && n ? `${s} · ${n}` : (s || n);
}

function procurementReport(db, args) {
  const { from, to } = resolveRange(db, args);
  const bf = branchFilter(args, 'sm.branch_id');
  const rows = db.prepare(`
    SELECT ${localDate('sm.created_at')} AS date, pr.name AS product, sm.note AS note,
           COALESCE(su.name, posu.name) AS supplier,
           sm.qty AS qty, sm.unit_cost AS unit_cost
      FROM stock_movements sm
      JOIN products pr ON pr.id = sm.product_id
      LEFT JOIN suppliers su ON su.id = sm.supplier_id
      LEFT JOIN purchase_orders po ON sm.reference_type = 'purchase_order' AND po.id = sm.reference_id
      LEFT JOIN suppliers posu ON posu.id = po.supplier_id
     WHERE sm.kind = 'receive'
       AND ${inLocalRange('sm.created_at')}${bf.clause}
     ORDER BY sm.created_at DESC
  `).all(from, to, ...bf.params);
  return {
    columns: ['Дата', 'Товар', 'Поставщик / примечание', 'Количество', 'Цена за ед.', 'Сумма'],
    rows: rows.map((r) => [r.date, r.product, procurementSupplierCell(r.supplier, r.note), r.qty,
      r.unit_cost == null ? null : round2(r.unit_cost),
      round2(r.qty * (r.unit_cost || 0))]),
  };
}

const SURGERY_RE = /хирург|операц|surg|operat/i;

function surgeryProfitReport(db, args) {
  // Consumables per visit: dispense movements reference visit_services
  // (reference_type 'visit', reference_id = visit_service id). qty is negative
  // on dispense; cost falls back to the product's rolling average.
  const consumablesByVisit = new Map();
  for (const c of db.prepare(`
    SELECT vs2.visit_id AS visit_id,
           SUM(-sm.qty * COALESCE(sm.unit_cost, pr.avg_cost, 0)) AS cost
      FROM stock_movements sm
      JOIN visit_services vs2 ON vs2.id = sm.reference_id
      JOIN products pr ON pr.id = sm.product_id
     WHERE sm.kind = 'dispense' AND sm.reference_type = 'visit'
     GROUP BY vs2.visit_id
  `).all()) consumablesByVisit.set(c.visit_id, Math.max(c.cost, 0));

  // SURGERY_CONSUMABLES_SPLIT_V1 — расходники визита ложатся на его операции ОДИН раз.
  //
  // «Списание» на визит (inventory.js dispenseItem) заводит свою строку визита — товар —
  // и движение склада на неё, а не на строку операции. Поэтому расходники и считаются
  // по визиту. Раньше вся сумма визита ложилась на КАЖДУЮ операцию визита: две операции
  // и 200 000 шовного материала давали 200 000 у обеих — 400 000 в «Итого».
  //
  // Теперь сумма визита делится поровну между его операциями — всеми живыми строками
  // операций визита (те же правила строки, что в itemRowsQuery), а не только попавшими
  // в период и фильтры отчёта: доля строки от выбора не зависит, и визит за всё время
  // отдаёт свои расходники ровно один раз. Остаток от деления до тийина — последней
  // строке, чтобы доли сходились с суммой визита.
  const surgeryItemsByVisit = new Map();
  for (const l of db.prepare(`
    SELECT i.visit_id AS visit_id, ii.id AS item_id, COALESCE(s.name, ii.description) AS service
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      LEFT JOIN services s ON s.id = ii.service_id
     WHERE i.visit_id IN (SELECT vs3.visit_id
                            FROM stock_movements sm
                            JOIN visit_services vs3 ON vs3.id = sm.reference_id
                           WHERE sm.kind = 'dispense' AND sm.reference_type = 'visit')
       AND ${LINE_REVENUE_SQL}
     ORDER BY ii.id
  `).all()) {
    if (!SURGERY_RE.test(l.service || '')) continue;
    if (!surgeryItemsByVisit.has(l.visit_id)) surgeryItemsByVisit.set(l.visit_id, []);
    surgeryItemsByVisit.get(l.visit_id).push(l.item_id);
  }
  const consumablesShare = (r) => {
    const total = r.visit_id != null ? (consumablesByVisit.get(r.visit_id) || 0) : 0;
    if (!total) return 0;
    const items = surgeryItemsByVisit.get(r.visit_id) || [];
    const at = items.indexOf(r.item_id);
    if (items.length <= 1 || at < 0) return total;
    const each = round2(total / items.length);
    return at === items.length - 1 ? round2(total - each * (items.length - 1)) : each;
  };

  // SQLite lower() doesn't fold Cyrillic, so the «хирургия» match runs in JS.
  const rows = itemRowsQuery(db, args)
    .filter((r) => SURGERY_RE.test(r.service || ''))
    .map((r) => {
      const invoiced = r.amount - r.discount;
      const tax = invoiced * r.tax_rate / 100;
      // DOCTOR_SHARE_AFTER_TAX_V1 — гонорар хирурга считается от суммы ПОСЛЕ
      // налога, как и доля врача везде. Здесь это было особенно заметно: строкой
      // ниже налог вычитается из прибыли клиники, то есть один и тот же налог
      // клиника «отдавала» дважды — государству и в базу гонорара.
      // Фиксированную ставку (если она задана на услугу) берём из общего
      // расчёта: она за единицу и налогом не режется.
      const surgeonFee = r.doctor_fix != null ? r.doctor_fee : (invoiced - tax) * r.doctor_pct / 100;
      const products = consumablesShare(r);   // SURGERY_CONSUMABLES_SPLIT_V1
      const profit = invoiced - tax - surgeonFee - products;
      return [r.patient, r.service, round2(invoiced), r.tax_rate, round2(tax),
              round2(surgeonFee), round2(products), round2(profit),
              invoiced > 0 ? round2(profit / invoiced * 100) : 0];
    });
  return {
    columns: ['Пациент', 'Операция', 'Сумма по счёту', 'Ставка налога (%)', 'Налог',
              'Гонорар хирурга', 'Расходники (товары)', 'Прибыль клиники', 'Маржа (%)'],
    rows,
  };
}

function doctorSalariesReport(db, args) {
  const { from, to } = resolveRange(db, args);
  const bf = invoiceFilters(args);   // REPORT_COVERAGE_FILTER_V1 — филиал + покрытие
  const rows = db.prepare(`
    SELECT doc.full_name AS doctor,
           vs.doctor_id  AS doctor_id,     -- DOCTOR_SALARY_DETAIL_V1: за что цепляется «Детали»
           COUNT(ii.id)  AS services_count,
           SUM(ii.total - ${ITEM_DISCOUNT_SQL}) AS after_discount,
           -- DOCTOR_FIX_RATE_V1 — averaged over the PERCENTAGE lines only; a
           -- fixed-rate line has no percentage, and folding it in as 0 would
           -- drag the average down and misreport the doctor's terms.
           AVG(CASE WHEN ${ITEM_FIX_SQL} IS NULL THEN ${ITEM_PCT_SQL} END) AS avg_pct,
           SUM(CASE WHEN ${ITEM_FIX_SQL} IS NOT NULL THEN 1 ELSE 0 END)    AS fixed_lines,
           SUM(${ITEM_FEE_SQL})                 AS fee,
           -- DOCTOR_PAY_BASIS_V1 — сколько из гонорара пришло со счетов, по
           -- которым контрагент ещё не рассчитался.
           SUM(CASE WHEN ${UNSETTLED_SQL} THEN ${ITEM_FEE_SQL} ELSE 0 END) AS unsettled_fee
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      ${ITEM_DOCTOR_JOIN}
     WHERE ${PAY_BASIS_SQL}
       AND vs.doctor_id IS NOT NULL
       AND ${inLocalRange(REVENUE_DATE)}${bf.clause}
     GROUP BY vs.doctor_id
     ORDER BY after_discount DESC
  `).all(from, to, ...bf.params);
  return {
    columns: ['Врач', 'Услуг к начислению', 'Сумма после скидки', 'Средний % врача',
              'Услуг по фикс. ставке', 'Доля врача (гонорар)', 'в т.ч. клинике не оплачено'],
    // avg_pct is NULL when every line was fixed-rate — print '—' rather than 0,
    // which would claim the doctor works for nothing.
    rows: rows.map((r) => [r.doctor, r.services_count, round2(r.after_discount),
      r.avg_pct == null ? '—' : round2(r.avg_pct), r.fixed_lines || 0, round2(r.fee),
      // Ноль печатаем как «—»: у большинства врачей корпоратива нет вовсе, и
      // колонка нулей отвлекала бы от тех, у кого он есть.
      round2(r.unsettled_fee) || '—']),
    // DOCTOR_SALARY_DETAIL_V1 — id той же строки, по порядку. Отдаём отдельным
    // массивом, а не колонкой: колонка попала бы в Excel и на экран, а нужна она
    // только кнопке «Детали».
    row_ids: rows.map((r) => r.doctor_id),
  };
}

// DOCTOR_SALARY_DETAIL_V1 — из чего сложился гонорар врача.
//
// В отчёте у врача стоит одна сумма, и на вопрос «за что именно?» ответить было
// нечем: врач видит итог, но не видит ни одной услуги за ним. Спор о зарплате
// без построчной расшифровки не разрешается вообще никак.
//
// Считается ТЕМИ ЖЕ выражениями, что и итог в отчёте (ITEM_FEE_SQL и соседние),
// поэтому сумма строк обязана совпасть с суммой в таблице. Отдельная формула
// здесь означала бы, что расшифровка однажды перестанет сходиться с итогом —
// и доверия к ней будет меньше, чем к его отсутствию.
export function doctorSalaryDetail(db, args, _user) {
  const { from, to } = resolveRange(db, args);
  const bf = invoiceFilters(args);   // REPORT_COVERAGE_FILTER_V1 — филиал + покрытие
  const doctorId = Number(args && args.doctor_id);
  if (!Number.isInteger(doctorId) || doctorId <= 0) {
    throw new RpcError('doctor_id must be a positive integer.', 400);
  }

  const rows = db.prepare(`
    SELECT ${localDate(REVENUE_DATE)}       AS date,   -- REVENUE_DATE_V1
           i.invoice_number                 AS invoice,
           pt.full_name                     AS patient,
           COALESCE(s.name, ii.description) AS service,
           COALESCE(ii.quantity, 1)         AS qty,
           (ii.total - ${ITEM_DISCOUNT_SQL}) AS after_discount,
           ${ITEM_FIX_SQL}                  AS fix_rate,
           ${ITEM_PCT_SQL}                  AS pct,
           ${ITEM_FEE_SQL}                  AS fee,
           i.status                         AS inv_status,
           i.payer_id                       AS payer_id,
           py.name                          AS payer_name
      FROM invoice_items ii
      JOIN invoices i  ON i.id = ii.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
      LEFT JOIN services s ON s.id = ii.service_id
      LEFT JOIN payers py ON py.id = i.payer_id
      ${ITEM_DOCTOR_JOIN}
     WHERE ${PAY_BASIS_SQL}
       AND vs.doctor_id = ?
       AND ${inLocalRange(REVENUE_DATE)}${bf.clause}
     ORDER BY i.created_at DESC, ii.id
  `).all(doctorId, from, to, ...bf.params);

  const doctor = db.prepare('SELECT full_name FROM users WHERE id = ?').get(doctorId);
  return {
    doctor: (doctor && doctor.full_name) || '—',
    from, to,
    // DOCTOR_PAY_BASIS_V1 — «Оплата клинике» отвечает на вопрос, который
    // возникает сразу, как только в расшифровке появились корпоративные услуги:
    // почему эта строка здесь, если денег за неё не поступало.
    columns: ['Дата', 'Счёт', 'Пациент', 'Услуга', 'Кол-во', 'Сумма после скидки',
              'Условие', 'Гонорар', 'Оплата клинике'],
    rows: rows.map((r) => [
      r.date, r.invoice, r.patient, r.service, r.qty, round2(r.after_discount),
      // «Условие» — за что именно начислено: процент или фиксированная ставка.
      // Без этого две строки с разными суммами выглядят необъяснимо разными.
      r.fix_rate != null ? ('фикс. ' + round2(r.fix_rate)) : ((round2(r.pct) || 0) + '%'),
      round2(r.fee),
      r.inv_status === 'paid' ? 'оплачен'
        : ((r.payer_name || 'контрагент') + ' — не оплачен'),
    ]),
    total: round2(rows.reduce((n, r) => n + (Number(r.fee) || 0), 0)),
    // Та же величина, что колонка «в т.ч. клинике не оплачено» в сводном
    // отчёте: расшифровка обязана сходиться со строкой, из которой открыта.
    unsettled: round2(rows.reduce((n, r) =>
      n + (r.payer_id != null && r.inv_status !== 'paid' ? (Number(r.fee) || 0) : 0), 0)),
    services_count: rows.length,
  };
}

const REPORTS_RU = {
  total_revenue:    totalRevenueReport,
  referrals:        referralsReport,
  referral_detail:  referralDetailReport,   // REFERRAL_DETAIL_V1
  invoices_full:    invoicesFullReport,
  procurement:      procurementReport,
  surgery_profit:   surgeryProfitReport,
  doctor_salaries:  doctorSalariesReport,
};

// OWNER_REPORT_V1 — chart data for «Отчёт владельца»: period KPIs, last-12-months
// revenue (independent of the selected period, like production), revenue by
// service (local schema has no service groups), receipts by payer kind.
const OWNER_M_RU = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

export function ownerReport(db, args, _user) {
  const { from, to } = resolveRange(db, args);
  const bf = invoiceFilters(args);   // REPORT_COVERAGE_FILTER_V1 — филиал + покрытие

  const base = `
    FROM invoice_items ii
    JOIN invoices i  ON i.id = ii.invoice_id
    JOIN patients pt ON pt.id = i.patient_id
    -- REPORT_COVERAGE_FILTER_V1 — плательщик СЧЁТА, а не карточки пациента:
    -- приписанный к заводу пациент, оплативший услугу сам, — это самооплата.
    -- По карточке диаграмма записывала такие деньги в B2B/госпрограмму (на
    -- живой базе 60 счетов, ~20 млн) и спорила бы с фильтром покрытия, который
    -- смотрит на счёт, как и колонка «Тип покрытия» в «Общей выручке».
    LEFT JOIN payers py ON py.id = i.payer_id
    LEFT JOIN services s ON s.id = ii.service_id
    LEFT JOIN departments dep ON dep.id = s.department_id
   WHERE ${LINE_REVENUE_SQL}${bf.clause}`;   // REPORT_DEPOSIT_LINES_V1

  const k = db.prepare(`
    SELECT COALESCE(SUM(ii.total - ${ITEM_DISCOUNT_SQL}), 0) AS revenue, COUNT(ii.id) AS count
    ${base} AND ${inLocalRange(REVENUE_DATE)}
  `).get(...bf.params, from, to);

  const byGroupRaw = db.prepare(`
    SELECT COALESCE(s.name, ii.description) AS name,
           SUM(ii.total - ${ITEM_DISCOUNT_SQL}) AS value
    ${base} AND ${inLocalRange(REVENUE_DATE)}
     GROUP BY COALESCE(s.name, ii.description)
     ORDER BY value DESC
  `).all(...bf.params, from, to);
  const byGroup = byGroupRaw.slice(0, 8).map((g) => ({ name: g.name || '—', value: Math.round(g.value) }));
  const rest = byGroupRaw.slice(8).reduce((s, g) => s + g.value, 0);
  if (rest > 0) byGroup.push({ name: 'Прочее', value: Math.round(rest) });

  // OWNER_BY_DEPARTMENT_V1 — выручка по отделениям.
  //
  // «Без отделения» НЕ прячем и не сваливаем в «Прочее». Услуг без отделения в
  // каталоге 294 из 774, и на них приходится больше ПОЛОВИНЫ выручки — если
  // такую строку убрать, владелец увидит график, где половины денег просто нет,
  // и примет по нему решение. Пустая категория здесь не шум, а самый честный
  // результат измерения: она показывает, сколько каталога не разложено.
  //
  // Сортировка по убыванию, без среза топ-8 (как у byGroup): отделений всего
  // около десятка, обрезать нечего.
  const byDepartment = db.prepare(`
    SELECT COALESCE(dep.name, ?) AS name,
           SUM(ii.total - ${ITEM_DISCOUNT_SQL}) AS value
    ${base} AND ${inLocalRange(REVENUE_DATE)}
     GROUP BY dep.id
     ORDER BY value DESC
  `).all(NO_DEPARTMENT_RU, ...bf.params, from, to)
    .map((r) => ({ name: r.name, value: Math.round(r.value) }))
    .filter((r) => r.value > 0);

  // Last 12 calendar months, oldest first.
  const monthly = [];
  const now = new Date(today(db) + 'T00:00:00Z');
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
    monthly.push({ key, label: OWNER_M_RU[d.getUTCMonth()], value: 0 });
  }
  const mIdx = new Map(monthly.map((m, i) => [m.key, i]));
  // REVENUE_DATE_V1 — месяц ОПЛАТЫ, как у KPI и разбивок выше: по дню выписки
  // счёт от 30-го, оплаченный 1-го, стоял на графике в одном месяце, а в
  // «Общей выручке» того же экрана — в другом.
  for (const r of db.prepare(`
    SELECT ${localMonth(REVENUE_DATE)} AS ym,
           SUM(ii.total - ${ITEM_DISCOUNT_SQL}) AS value
    ${base} AND ${localMonth(REVENUE_DATE)} >= ?
     GROUP BY ym
  `).all(...bf.params, monthly[0].key)) {
    const i = mIdx.get(r.ym);
    if (i != null) monthly[i].value = Math.round(r.value);
  }
  for (const m of monthly) delete m.key;

  const P = { patient: 0, insurance: 0, corporate: 0, state: 0 };
  for (const r of db.prepare(`
    SELECT py.kind AS kind, py.id AS payer_id,
           SUM(ii.total - ${ITEM_DISCOUNT_SQL}) AS value
    ${base} AND ${inLocalRange(REVENUE_DATE)}
     GROUP BY py.id
  `).all(...bf.params, from, to)) {
    if (r.payer_id == null) P.patient += r.value;
    else if (r.kind === 'corporate' || r.kind === 'b2b') P.corporate += r.value;
    else if (r.kind === 'state' || r.kind === 'government') P.state += r.value;
    else P.insurance += r.value;
  }
  const byPayer = [
    { label: 'Пациент (самооплата)', color: '#0d8a72', value: Math.round(P.patient) },
    { label: 'ДМС / Страховка',      color: '#2563eb', value: Math.round(P.insurance) },
    { label: 'B2B (корпоратив)',     color: '#b45309', value: Math.round(P.corporate) },
    { label: 'Госпрограмма',         color: '#7c3aed', value: Math.round(P.state) },
  ].filter((x) => x.value > 0);

  return {
    kpis: {
      revenue: Math.round(k.revenue),
      count: k.count,
      avg: k.count ? Math.round(k.revenue / k.count) : 0,
    },
    monthly, byGroup, byDepartment, byPayer, from, to,
  };
}

export function runReport(db, args, user) {
  const kind = args && args.kind;
  // Вид — строка, и ищется только среди своих ключей (как getRpc): obj[kind]
  // находил имена из Object.prototype — 'constructor' вызывал Object(db) и отдавал
  // описание подключения к базе, а массив ['constructor'] приводился к той же строке.
  if (typeof kind !== 'string') throw new RpcError('Неизвестный вид отчёта.', 400);
  const ru = Object.hasOwn(REPORTS_RU, kind) ? REPORTS_RU[kind] : undefined;
  if (ru) {
    // DOCTOR_SALARY_DETAIL_V1 — отдаём отчёт как есть, а не пересобираем из
    // columns/rows. Раньше здесь оставались только эти два поля, и всё
    // остальное, что отчёт посчитал (например row_ids для кнопки «Детали»),
    // молча терялось по дороге к браузеру.
    return { kind, ...ru(db, args) };
  }
  const report = Object.hasOwn(REPORTS, kind) ? REPORTS[kind] : undefined;
  if (!report) {
    throw new RpcError('unknown report kind: ' + kind, 400);
  }
  // FIN_ROLE_V1 — выборку из таблиц получает только тот, кто читает их сам (см. REPORTS).
  const roles = effectiveRoles(user);
  if (!Array.isArray(report.tables) || report.tables.some((t) => !canRead(t, roles))) {
    throw new RpcError('Раздел «Отчёты» вам не выдан.', 403);
  }
  const { from, to } = resolveRange(db, args);

  const rows = db.prepare(report.sql).all(from, to).map(report.row);
  return { kind, columns: report.columns, rows };
}
