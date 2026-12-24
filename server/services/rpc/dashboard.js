// Dashboard summary RPC — read-only, today's-activity numbers for the admin
// landing page. No SELECT SUM/aggregate exists over /api/db, so this handler
// computes everything server-side from raw rows. Access is decided at the RPC
// entry (REPORT_ACCESS_V1, report-access.js dashboardForUser): admin or finance
// only (FIN_ROLE_V1), and without «Отчёты» the money fields are left out.
//
// DASHBOARD_V2 — аналитика положения клиники за выбранный период
// (args.period: today | 7d | 30d | month | 90d) против ПРЕДЫДУЩЕГО периода той же
// длины: выручка, средний чек, поток пациентов (новые/повторные), конверсия
// CRM, разрезы по направлениям, врачам, способам оплаты и источникам,
// дебиторка по возрасту, текущая загрузка. Прежние поля ответа (*_today,
// outstanding_*, low_stock_count, lab_pending_count) не менялись.
//
// Правила подсчёта те же, что везде: день — местный (domain/day.js), приход
// денег — без «кошелька» (INFLOW_SQL), визит — пришедший (status = 'arrived'),
// «оказано услуг» — сумма строк визитов пришедших пациентов.

import { isLocalToday, localDate, today } from '../domain/day.js';
import { outstandingWhere } from '../domain/money.js';
import { INFLOW_SQL, inflowSql, METHOD_RU } from '../../../public/js/shared/payment-methods.js';   // DEPOSIT_REVENUE_V1

const PERIODS = { today: 1, '7d': 7, '30d': 30, '90d': 90 };
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// Границы периода и предыдущего периода той же длины (включительно, местные даты).
export function periodRange(db, period, t) {
  const d = (base, mod) => db.prepare('SELECT date(?, ?) AS d').get(base, mod).d;
  let from;
  if (period === 'month') from = db.prepare("SELECT date(?, 'start of month') AS d").get(t).d;
  else from = d(t, `-${(PERIODS[period] || 30) - 1} days`);
  const days = db.prepare('SELECT CAST(julianday(?) - julianday(?) AS INTEGER) + 1 AS n').get(t, from).n;
  const prevTo = d(from, '-1 days');
  const prevFrom = d(prevTo, `-${days - 1} days`);
  return { from, to: t, days, prev_from: prevFrom, prev_to: prevTo };
}

export function dashboardSummary(db, args, _user) {
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);

  // "Today" is the LOCAL clinic day, matching the till — see domain/day.js.
  const patients_today = one(`SELECT COUNT(*) n FROM patients WHERE ${isLocalToday('created_at')}`).n;
  const visits_today   = one(`SELECT COUNT(*) n FROM visits WHERE ${isLocalToday('visit_date')}`).n;
  // DEPOSIT_REVENUE_V1 — без «кошелька»: это трата уже принятого депозита, а не
  // новые деньги в кассе.
  const collected_today = one(`SELECT COALESCE(SUM(amount),0) s FROM payments WHERE ${INFLOW_SQL} AND ${isLocalToday('paid_at')}`).s;
  const out = one(`SELECT COUNT(*) n, COALESCE(SUM(total_amount - paid_amount),0) s FROM invoices WHERE ${outstandingWhere()}`);
  const low_stock_count = one("SELECT COUNT(*) n FROM products WHERE active=1 AND reorder_level>0 AND on_hand<=reorder_level").n;
  const lab_pending_count = one(`SELECT COUNT(*) n FROM visit_services vs
      JOIN services s ON s.id = vs.service_id
      WHERE s.is_lab=1 AND vs.status IN ('queued','in_progress')
        AND NOT EXISTS (SELECT 1 FROM lab_results lr WHERE lr.visit_service_id=vs.id AND lr.verified_at IS NOT NULL)`).n;

  // --- DASHBOARD_V2 -----------------------------------------------------------
  const period = (args && Object.prototype.hasOwnProperty.call({ ...PERIODS, month: 1 }, args.period)) ? args.period : '30d';
  const t = today(db);
  const R = periodRange(db, period, t);

  const vDay = localDate('v.visit_date');
  const pDay = localDate('p.paid_at');

  // Итоги одного отрезка — считаются одинаково для текущего и прошлого периода.
  const totals = (a, b) => {
    const money = one(`SELECT COALESCE(SUM(p.amount),0) AS s, COUNT(DISTINCT p.invoice_id) AS inv
                         FROM payments p WHERE ${inflowSql('p')} AND ${pDay} BETWEEN ? AND ?`, a, b);
    const flow = one(`SELECT COUNT(*) AS visits, COUNT(DISTINCT v.patient_id) AS patients,
                             COUNT(DISTINCT CASE WHEN ${localDate('pt.created_at')} >= ? THEN v.patient_id END) AS new_pat
                        FROM visits v JOIN patients pt ON pt.id = v.patient_id
                       WHERE v.status = 'arrived' AND ${vDay} BETWEEN ? AND ?`, a, a, b);
    const produced = one(`SELECT COALESCE(SUM(vs.total),0) AS s, COUNT(*) AS n
                            FROM visit_services vs JOIN visits v ON v.id = vs.visit_id AND v.status = 'arrived'
                           WHERE ${vDay} BETWEEN ? AND ?`, a, b);
    const crm = one(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'came' THEN 1 ELSE 0 END) AS came
                       FROM crm_requests WHERE ${localDate('created_at')} BETWEEN ? AND ?`, a, b);
    const registered = one(`SELECT COUNT(*) n FROM patients WHERE ${localDate('created_at')} BETWEEN ? AND ?`, a, b).n;
    return {
      revenue: round2(money.s), paid_invoices: money.inv,
      avg_check: money.inv ? round2(money.s / money.inv) : 0,
      visits: flow.visits, patients: flow.patients,
      new_patients: flow.new_pat, returning_patients: flow.patients - flow.new_pat,
      registered,
      produced: round2(produced.s), services: produced.n,
      crm_total: crm.total || 0, crm_came: crm.came || 0,
      crm_conversion: crm.total ? Math.round((crm.came / crm.total) * 1000) / 10 : 0,
    };
  };
  const cur = totals(R.from, R.to);
  const prev = totals(R.prev_from, R.prev_to);

  // Ряд по дням. Для «Сегодня» один день ничего не показывает — даём 14.
  const seriesFrom = period === 'today' ? one("SELECT date(?, '-13 days') AS d", t).d : R.from;
  const revByDay = new Map(all(`SELECT ${pDay} AS d, SUM(p.amount) AS s FROM payments p
                                 WHERE ${inflowSql('p')} AND ${pDay} BETWEEN ? AND ? GROUP BY d`, seriesFrom, t).map((r) => [r.d, r.s]));
  const visByDay = new Map(all(`SELECT ${vDay} AS d, COUNT(*) AS n FROM visits v
                                 WHERE v.status = 'arrived' AND ${vDay} BETWEEN ? AND ? GROUP BY d`, seriesFrom, t).map((r) => [r.d, r.n]));
  const series = [];
  for (let d = seriesFrom; d <= t; d = one("SELECT date(?, '+1 day') AS d", d).d) {
    series.push({ date: d, revenue: round2(revByDay.get(d) || 0), visits: visByDay.get(d) || 0 });
  }

  // Оказано услуг по направлениям (группам услуг) — с долей и сравнением.
  const groupSql = `
    SELECT COALESCE(st.name, 'Без группы') AS name, SUM(COALESCE(vs.total,0)) AS amount, COUNT(*) AS n
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id AND v.status = 'arrived'
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN service_types st ON st.id = s.type_id
     WHERE ${vDay} BETWEEN ? AND ? GROUP BY 1`;
  const prevGroups = new Map(all(groupSql, R.prev_from, R.prev_to).map((r) => [r.name, r.amount]));
  const by_group = all(groupSql, R.from, R.to)
    .map((r) => ({ name: r.name, amount: round2(r.amount), count: r.n, prev_amount: round2(prevGroups.get(r.name) || 0) }))
    .sort((a, b) => b.amount - a.amount);

  // Врачи: пациенты, услуги, оказано на сумму, доля в общем.
  const doctors = all(`
    SELECT u.id, u.full_name AS name, COALESCE(u.specialty,'') AS specialty,
           COUNT(DISTINCT v.patient_id) AS patients, COUNT(*) AS services, SUM(COALESCE(vs.total,0)) AS amount
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id AND v.status = 'arrived'
      JOIN users u ON u.id = vs.doctor_id
     WHERE ${vDay} BETWEEN ? AND ?
     GROUP BY u.id ORDER BY amount DESC LIMIT 8`, R.from, R.to)
    .map((r) => ({ name: r.name, specialty: r.specialty, patients: r.patients, services: r.services, amount: round2(r.amount),
      share: cur.produced ? Math.round((r.amount / cur.produced) * 1000) / 10 : 0 }));

  const top_services = all(`
    SELECT COALESCE(s.name, ct.name, 'Услуга') AS name, COUNT(*) AS n, SUM(COALESCE(vs.total,0)) AS amount
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id AND v.status = 'arrived'
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE ${vDay} BETWEEN ? AND ? GROUP BY 1 ORDER BY amount DESC LIMIT 8`, R.from, R.to)
    .map((r) => ({ name: r.name, count: r.n, amount: round2(r.amount) }));

  const methods = all(`SELECT p.method, SUM(p.amount) AS s, COUNT(*) AS n FROM payments p
                        WHERE ${inflowSql('p')} AND ${pDay} BETWEEN ? AND ? GROUP BY p.method ORDER BY s DESC`, R.from, R.to)
    .map((r) => ({ method: r.method, label: METHOD_RU[r.method] || r.method, amount: round2(r.s), count: r.n }));

  // Источники пациентов: врачи-источники (визит или карта) за период.
  const referral_sources = all(`
    SELECT rs.name, COUNT(DISTINCT v.patient_id) AS patients
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
      JOIN referral_sources rs ON rs.id = COALESCE(v.referral_source_id, pt.referral_source_id)
     WHERE v.status = 'arrived' AND ${vDay} BETWEEN ? AND ?
     GROUP BY rs.id ORDER BY patients DESC LIMIT 5`, R.from, R.to);
  const referred_patients = one(`
    SELECT COUNT(DISTINCT v.patient_id) AS n FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE v.status = 'arrived' AND ${vDay} BETWEEN ? AND ? AND COALESCE(v.referral_source_id, pt.referral_source_id) IS NOT NULL`, R.from, R.to).n;

  // Дебиторка по возрасту счёта.
  const aging = one(`
    SELECT
      SUM(CASE WHEN age <= 7 THEN due ELSE 0 END)               AS d7,
      SUM(CASE WHEN age > 7 AND age <= 30 THEN due ELSE 0 END)  AS d30,
      SUM(CASE WHEN age > 30 AND age <= 90 THEN due ELSE 0 END) AS d90,
      SUM(CASE WHEN age > 90 THEN due ELSE 0 END)               AS older
      FROM (SELECT total_amount - paid_amount AS due,
                   julianday(?) - julianday(${localDate('created_at')}) AS age
              FROM invoices WHERE ${outstandingWhere()})`, t);

  const beds = one(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied FROM beds WHERE active = 1`);
  const admissions_active = one("SELECT COUNT(*) n FROM admissions WHERE status = 'active'").n;
  const crm_open = one("SELECT COUNT(*) n FROM crm_requests WHERE status IN ('scheduled','approved','in_process','recall')").n;
  let chat_unread = 0;
  try { chat_unread = one("SELECT COUNT(*) n FROM telegram_messages WHERE direction = 'in' AND read_at IS NULL").n; }
  catch { chat_unread = 0; }   // таблица бота может отсутствовать в старой базе

  return {
    patients_today, visits_today,
    collected_today: Math.round(collected_today * 100) / 100,
    outstanding_count: out.n,
    outstanding_amount: Math.round(out.s * 100) / 100,
    low_stock_count, lab_pending_count,

    period, range: R, today: t,
    current: cur, previous: prev,
    series, by_group, doctors, top_services, methods,
    referral_sources, referred_patients,
    aging: { d7: round2(aging.d7), d30: round2(aging.d30), d90: round2(aging.d90), older: round2(aging.older) },
    operations: {
      beds_total: beds.total || 0, beds_occupied: beds.occupied || 0, admissions_active,
      lab_pending: lab_pending_count, chat_unread, crm_open, low_stock: low_stock_count,
    },
  };
}
