// server/services/rpc/medreps.js
// MEDREPS_V1 — «Медпредставители»: кто из представителей каких врачей ведёт и
// что эти врачи дали клинике за период.
//
// Врач закреплён за представителем колонкой referral_sources.medrep_user_id
// (миграция 105). Пациент засчитывается врачу так же, как в отчёте «Рефералы»:
// источник ВИЗИТА, а если его нет — источник из карты пациента. Иначе две
// цифры по одному врачу на соседних экранах расходились бы.
//
// Визиты — только пришедшие (status = 'arrived'): запись на завтра ещё не
// пациент, которого привели. Деньги — как в KPI менеджеров (sales-kpi.js):
// реально полученные кассой, без отменённых счетов и без списаний с кошелька,
// возвраты вычитаются.
import { hasAnyRole, canViewSection, canEditSection } from '../roles.js';
import { today, inLocalRange, localDate, localMonth } from '../domain/day.js';
import { commissionFor, rateFor } from '../../../public/js/shared/referral-reward.js';   // INTERNAL_REFERRALS_V1
import { referralDetailReport, PAY_BASIS_SQL, LINE_REVENUE_SQL, ITEM_AFTER_DISCOUNT_SQL } from './reports.js';   // INTERNAL_REFERRALS_PRINT_V1

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const SECTION = 'medreps';
const isAdmin = (user) => hasAnyRole(user, ['admin']);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const posInt = (v) => Number.isInteger(v) && v > 0;

function requireView(db, user) {
  if (!isAdmin(user) && !canViewSection(db, user, SECTION)) {
    throw new RpcError('Раздел «Реферирование» вам не выдан.', 403);
  }
}
function requireEdit(db, user) {
  if (!isAdmin(user) && !canEditSection(db, user, SECTION)) {
    throw new RpcError('Закреплять врачей может только тот, кому раздел выдан на редактирование.', 403);
  }
}

// Период по умолчанию — с первого числа текущего месяца по сегодня.
function rangeOf(db, a = {}) {
  const t = today(db);
  const from = a.from ? String(a.from) : t.slice(0, 7) + '-01';
  const to = a.to ? String(a.to) : t;
  if (!isYmd(from)) throw new RpcError('from must be a YYYY-MM-DD date.', 400);
  if (!isYmd(to)) throw new RpcError('to must be a YYYY-MM-DD date.', 400);
  if (from > to) throw new RpcError('from must not be after to.', 400);
  return { from, to };
}

// Представитель — основная роль или дополнительная (users.extra_roles, JSON).
function repRows(db) {
  return db.prepare(`
    SELECT id, full_name, phone, is_active FROM users
     WHERE role = 'medrep' OR extra_roles LIKE '%"medrep"%'
     ORDER BY is_active DESC, full_name COLLATE NOCASE`).all();
}

const SRC = 'COALESCE(v.referral_source_id, pt.referral_source_id)';

export function medrepBoard(db, args, user) {
  requireView(db, user);
  const { from, to } = rangeOf(db, args || {});

  const reps = repRows(db);
  const repIds = new Set(reps.map((r) => r.id));

  const links = new Map(db.prepare(`
    SELECT user_id, MAX(last_seen_at) AS last_seen, COUNT(*) AS n
      FROM telegram_partner_links
     WHERE kind = 'medrep' AND revoked_at IS NULL
     GROUP BY user_id`).all().map((r) => [r.user_id, r]));

  // --- по врачу ------------------------------------------------------------
  const visitsBySrc = new Map(db.prepare(`
    SELECT ${SRC} AS sid, COUNT(*) AS visits, COUNT(DISTINCT v.patient_id) AS patients
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE v.status = 'arrived' AND ${inLocalRange('v.visit_date')} AND ${SRC} IS NOT NULL
     GROUP BY sid`).all(from, to).map((r) => [r.sid, r]));

  const moneyBySrc = new Map(db.prepare(`
    SELECT ${SRC} AS sid, SUM(p.amount) AS money
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id AND i.status <> 'void'
      JOIN patients pt ON pt.id = i.patient_id
      LEFT JOIN visits v ON v.id = i.visit_id
     WHERE ${inLocalRange('p.paid_at')} AND p.method NOT IN ('wallet') AND ${SRC} IS NOT NULL
     GROUP BY sid`).all(from, to).map((r) => [r.sid, r.money || 0]));

  const doctors = db.prepare(`
    SELECT id, code, name, specialty, workplace, district, phone, active, medrep_user_id
      FROM referral_sources ORDER BY name COLLATE NOCASE`).all().map((d) => {
    const v = visitsBySrc.get(d.id);
    // Закрепление за уволенным/сменившим роль сотрудником показываем как
    // «без представителя»: иначе врач пропал бы с экрана целиком.
    const rep = repIds.has(d.medrep_user_id) ? d.medrep_user_id : null;
    return { ...d, medrep_user_id: rep, visits: v ? v.visits : 0, patients: v ? v.patients : 0, money: moneyBySrc.get(d.id) || 0 };
  });

  // --- по представителю ----------------------------------------------------
  // Пациентов считаем отдельным запросом, а не суммой по врачам: человек,
  // пришедший от двух врачей одного представителя, — один пациент.
  const patientsByRep = new Map(db.prepare(`
    SELECT rs.medrep_user_id AS rid, COUNT(DISTINCT v.patient_id) AS patients
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
      JOIN referral_sources rs ON rs.id = ${SRC}
     WHERE v.status = 'arrived' AND ${inLocalRange('v.visit_date')}
     GROUP BY rs.medrep_user_id`).all(from, to).map((r) => [r.rid, r.patients]));

  const blank = () => ({ doctors: 0, active_doctors: 0, working_doctors: 0, visits: 0, patients: 0, money: 0 });
  const acc = new Map(reps.map((r) => [r.id, blank()]));
  const none = blank();
  for (const d of doctors) {
    const a = d.medrep_user_id ? acc.get(d.medrep_user_id) : none;
    a.doctors += 1;
    if (d.active) a.active_doctors += 1;
    if (d.visits) a.working_doctors += 1;
    a.visits += d.visits;
    a.money += d.money;
  }
  for (const r of reps) acc.get(r.id).patients = patientsByRep.get(r.id) || 0;
  // «Без представителя» — это и NULL, и закрепление за тем, кто больше не
  // представитель (см. выше), поэтому не берём ключ NULL из patientsByRep.
  const ids = [...repIds];
  none.patients = db.prepare(`
    SELECT COUNT(DISTINCT v.patient_id) AS n
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
      JOIN referral_sources rs ON rs.id = ${SRC}
     WHERE v.status = 'arrived' AND ${inLocalRange('v.visit_date')}
       AND (rs.medrep_user_id IS NULL OR rs.medrep_user_id NOT IN (${ids.map(() => '?').join(',') || 'NULL'}))`)
    .get(from, to, ...ids).n;

  const repOut = reps.map((r) => {
    const l = links.get(r.id);
    return {
      id: r.id, full_name: r.full_name, phone: r.phone || '', is_active: !!r.is_active,
      tg_linked: !!l, tg_last_seen: l ? l.last_seen : null,
      ...acc.get(r.id),
    };
  });
  repOut.sort((a, b) => (b.is_active - a.is_active) || (b.money - a.money) || a.full_name.localeCompare(b.full_name, 'ru'));

  return { from, to, reps: repOut, unassigned: none, doctors };
}

// Закрепить врача за представителем (user_id) или снять закрепление (null).
export function medrepAssignDoctor(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  if (!posInt(a.referral_source_id)) throw new RpcError('referral_source_id must be a positive integer.', 400);
  const src = db.prepare('SELECT id FROM referral_sources WHERE id = ?').get(a.referral_source_id);
  if (!src) throw new RpcError('Врач не найден.', 404);

  let rid = null;
  if (a.user_id !== null && a.user_id !== undefined) {
    if (!posInt(a.user_id)) throw new RpcError('user_id must be a positive integer or null.', 400);
    const rep = repRows(db).find((r) => r.id === a.user_id);
    if (!rep) throw new RpcError('Этот сотрудник не медпредставитель.', 400);
    if (!rep.is_active) throw new RpcError('Сотрудник деактивирован — закрепить за ним врача нельзя.', 400);
    rid = rep.id;
  }
  db.prepare('UPDATE referral_sources SET medrep_user_id = ? WHERE id = ?').run(rid, src.id);
  return { referral_source_id: src.id, medrep_user_id: rid };
}

// MEDREPS_ACTIVITY_V1 — «Активность врачей»: кто направляет, кто затих.
//
// Окно — последние N дней (по умолчанию 30) против N дней перед ними.
// Статус:
//   active  — в окне были пациенты, и не меньше половины прошлого окна;
//   falling — пациенты есть, но вдвое и более меньше, чем в прошлом окне;
//   passive — раньше направлял, а в окне ни одного;
//   never   — от врача не пришёл ещё ни один пациент.
// Пациенты считаются так же, как на доске представителей: пришедшие визиты,
// источник визита или карты пациента.
const WINDOWS = [7, 14, 30, 60, 90];

export function doctorActivityStatus(cur, prev, total) {
  if (!total) return 'never';
  if (!cur) return 'passive';
  if (prev > 0 && cur * 2 <= prev) return 'falling';
  return 'active';
}

export function medrepDoctorActivity(db, args, user) {
  requireView(db, user);
  const a = args || {};
  const win = WINDOWS.includes(Number(a.window)) ? Number(a.window) : 30;
  const t = today(db);
  const cur0 = db.prepare('SELECT date(?, ?) AS d').get(t, `-${win - 1} days`).d;
  const prev0 = db.prepare('SELECT date(?, ?) AS d').get(t, `-${2 * win - 1} days`).d;
  const day = localDate('v.visit_date');

  const stats = new Map(db.prepare(`
    SELECT ${SRC} AS sid,
           COUNT(DISTINCT v.patient_id) AS total,
           COUNT(DISTINCT CASE WHEN ${day} >= ? THEN v.patient_id END) AS cur,
           COUNT(DISTINCT CASE WHEN ${day} >= ? AND ${day} < ? THEN v.patient_id END) AS prev,
           MIN(v.visit_date) AS first_at, MAX(v.visit_date) AS last_at
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE v.status = 'arrived' AND ${SRC} IS NOT NULL AND ${day} <= ?
     GROUP BY sid`).all(cur0, prev0, cur0, t).map((r) => [r.sid, r]));

  const linked = new Set(db.prepare(`SELECT referral_source_id AS id FROM telegram_partner_links
    WHERE kind = 'doctor' AND revoked_at IS NULL AND blocked_at IS NULL`).all().map((r) => r.id));
  const reps = repRows(db);
  const repName = new Map(reps.map((r) => [r.id, r.full_name]));

  const todayMs = Date.parse(t + 'T00:00:00Z');
  const rows = db.prepare(`SELECT id, code, name, specialty, workplace, phone, medrep_user_id
                             FROM referral_sources WHERE active = 1`).all().map((d) => {
    const s = stats.get(d.id) || { total: 0, cur: 0, prev: 0, first_at: null, last_at: null };
    const lastDay = s.last_at ? String(s.last_at).slice(0, 10) : null;
    return {
      id: d.id, code: d.code, name: d.name, specialty: d.specialty, workplace: d.workplace, phone: d.phone,
      medrep_user_id: repName.has(d.medrep_user_id) ? d.medrep_user_id : null,
      medrep_name: repName.get(d.medrep_user_id) || '',
      tg_linked: linked.has(d.id),
      total: s.total, cur: s.cur, prev: s.prev, first_at: s.first_at, last_at: s.last_at,
      days_since: lastDay ? Math.max(0, Math.round((todayMs - Date.parse(lastDay + 'T00:00:00Z')) / 86400000)) : null,
      status: doctorActivityStatus(s.cur, s.prev, s.total),
    };
  });

  const summary = { active: 0, falling: 0, passive: 0, never: 0 };
  for (const r of rows) summary[r.status] += 1;
  return { window: win, from: cur0, to: t, prev_from: prev0, summary, rows };
}

// MEDREPS_DOCTOR_DETAIL_V1 — «Подробнее» по одному врачу-источнику.
//
// Те же правила подсчёта, что у доски и активности: пришедшие визиты,
// источник визита или карты пациента; деньги — полученные кассой по счетам
// этих визитов (без отменённых счетов и списаний с кошелька, возвраты
// вычитаются).
export function medrepDoctorDetail(db, args, user) {
  requireView(db, user);
  const id = args && args.id;
  if (!posInt(id)) throw new RpcError('id must be a positive integer.', 400);
  const doc = db.prepare(`SELECT id, code, name, specialty, workplace, district, phone, category, active, medrep_user_id
                            FROM referral_sources WHERE id = ?`).get(id);
  if (!doc) throw new RpcError('Врач не найден.', 404);

  const rep = doc.medrep_user_id ? repRows(db).find((r) => r.id === doc.medrep_user_id) : null;
  const tg = db.prepare(`SELECT linked_at, last_seen_at, blocked_at FROM telegram_partner_links
                          WHERE kind = 'doctor' AND referral_source_id = ? AND revoked_at IS NULL
                          ORDER BY id DESC LIMIT 1`).get(id) || null;

  // Визиты врача с суммой полученного по каждому.
  const visits = db.prepare(`
    SELECT v.id, v.visit_date, v.patient_id, pt.full_name, pt.mrn,
           (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
              JOIN invoices i ON i.id = p.invoice_id AND i.status <> 'void'
             WHERE i.visit_id = v.id AND p.method NOT IN ('wallet')) AS paid
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE v.status = 'arrived' AND ${SRC} = ?
     ORDER BY v.visit_date DESC`).all(id);

  const svcStmt = db.prepare(`
    SELECT COALESCE(s.name, ct.name, 'Услуга') AS name, SUM(COALESCE(vs.quantity, 1)) AS qty
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE vs.visit_id = ? GROUP BY 1 ORDER BY MIN(vs.id)`);

  // Помесячно — последние 12 месяцев, пустые месяцы тоже (иначе провал не виден).
  const t = today(db);
  const months = [];
  for (let i = 11; i >= 0; i--) {
    months.push(db.prepare("SELECT strftime('%Y-%m', date(?, 'start of month', ?)) AS m").get(t, `-${i} months`).m);
  }
  const byMonth = new Map(db.prepare(`
    SELECT ${localMonth('v.visit_date')} AS m, COUNT(*) AS visits, COUNT(DISTINCT v.patient_id) AS patients,
           SUM((SELECT COALESCE(SUM(p.amount), 0) FROM payments p
                  JOIN invoices i ON i.id = p.invoice_id AND i.status <> 'void'
                 WHERE i.visit_id = v.id AND p.method NOT IN ('wallet'))) AS paid
      FROM visits v JOIN patients pt ON pt.id = v.patient_id
     WHERE v.status = 'arrived' AND ${SRC} = ? AND ${localMonth('v.visit_date')} >= ?
     GROUP BY m`).all(id, months[0]).map((r) => [r.m, r]));

  const topServices = db.prepare(`
    SELECT COALESCE(s.name, ct.name, 'Услуга') AS name, SUM(COALESCE(vs.quantity, 1)) AS qty, COUNT(DISTINCT v.patient_id) AS patients
      FROM visit_services vs
      JOIN visits v ON v.id = vs.visit_id
      JOIN patients pt ON pt.id = v.patient_id
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE v.status = 'arrived' AND ${SRC} = ?
     GROUP BY 1 ORDER BY qty DESC, name LIMIT 10`).all(id);

  const patients = new Set(visits.map((v) => v.patient_id));
  const perPatient = new Map();
  for (const v of visits) perPatient.set(v.patient_id, (perPatient.get(v.patient_id) || 0) + 1);

  return {
    doctor: { ...doc, medrep_name: rep ? rep.full_name : '' },
    telegram: tg,
    totals: {
      visits: visits.length,
      patients: patients.size,
      returning: [...perPatient.values()].filter((n) => n > 1).length,
      paid: visits.reduce((s, v) => s + (v.paid || 0), 0),
      first_at: visits.length ? visits[visits.length - 1].visit_date : null,
      last_at: visits.length ? visits[0].visit_date : null,
    },
    months: months.map((m) => {
      const r = byMonth.get(m);
      return { month: m, visits: r ? r.visits : 0, patients: r ? r.patients : 0, paid: r ? (r.paid || 0) : 0 };
    }),
    top_services: topServices,
    visits: visits.slice(0, 200).map((v) => ({ ...v, services: svcStmt.all(v.id) })),
    visits_total: visits.length,
  };
}

// INTERNAL_REFERRALS_V1 — «Реферирование → Внутренние врачи».
//
// Внутреннее направление — это рекомендация услуги, которую врач клиники
// оставил пациенту (recommended_services.recommended_by). Регистратура,
// добавив услугу в визит, ставит ей status = 'done', отмена — 'cancelled';
// всё остальное ещё ждёт пациента.
//
// Вознаграждение — по тем же правилам, что в кабинете врача (commissionFor):
// ставка из карточки сотрудника, иначе правило-стандарт. Начисляется только
// за выполненные направления: за невыполненное клиника ничего не получила.
//
// EASYMED_REVIEW crm-marketing-medreps-4 — «выполнено» — это ОПЛАТА, а не статус.
// Раньше база была «цена услуги в каталоге сейчас» для любой строки со статусом
// 'done': ни визита, ни счёта за ней могло не быть (статус пишется через /api/db),
// отменённый счёт и скидка не уменьшали выплату, а новая цена в каталоге меняла
// уже выплаченный период. Теперь направление выполнено, когда эта услуга этого
// пациента заведена в визит ПОСЛЕ рекомендации и её строка счёта — на основании
// выплаты (PAY_BASIS_SQL: оплачена, либо счёт плательщику по договору; не
// отменена, не возвращена). База — сумма этой строки после скидки, какой её
// выставили. Одна строка счёта оплачивает одно направление. Статус 'done' без такой
// строки — «ожидает» (оплаты), вознаграждения по нему нет.
const DONE = ['done', 'completed', 'fulfilled', 'closed', 'выполнено'];

// Какая оплаченная строка счёта закрывает каждое «выполненное» направление.
// Разбор идёт по ВСЕМ направлениям этих пациентов, а не только за период: иначе
// одну и ту же строку могли бы засчитать направлению прошлого месяца и этого.
// Направления разбирают строки визитов по старшинству: самому раннему достаётся
// первая строка той же услуги, заведённая в визит не раньше рекомендации, —
// оплаченная или нет. Так направление, чья услуга не оплачена, не забирает
// оплаченную строку следующего направления. Платится только строка на основании
// выплаты, и каждая строка счёта — один раз.
function paidLinesForReferrals(db, from, to) {
  const inPeriod = `SELECT patient_id FROM recommended_services
                     WHERE recommended_by IS NOT NULL AND ${inLocalRange('created_at')}`;
  const lines = db.prepare(`
    SELECT v.patient_id, vs.service_id, vs.id AS vs_id, julianday(vs.created_at) AS jd,
           ii.id AS item_id,
           CASE WHEN ii.id IS NOT NULL AND ${PAY_BASIS_SQL} AND ${LINE_REVENUE_SQL} THEN 1 ELSE 0 END AS on_basis,
           CASE WHEN ii.id IS NOT NULL THEN ${ITEM_AFTER_DISCOUNT_SQL} END AS amount
      FROM visit_services vs
      JOIN visits v              ON v.id = vs.visit_id
      LEFT JOIN invoice_items ii ON ii.id = vs.invoice_item_id
      LEFT JOIN invoices i       ON i.id = ii.invoice_id
     WHERE v.patient_id IN (${inPeriod})
       AND vs.service_id IS NOT NULL
     ORDER BY jd, vs.id`).all(from, to);
  const byKey = new Map();
  for (const l of lines) {
    const k = l.patient_id + '|' + l.service_id;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(l);
  }
  const recs = db.prepare(`
    SELECT id, patient_id, service_id, status, julianday(created_at) AS jd
      FROM recommended_services
     WHERE recommended_by IS NOT NULL AND service_id IS NOT NULL AND patient_id IN (${inPeriod})
     ORDER BY jd, id`).all(from, to);
  const usedLines = new Set();   // visit_services.id
  const paidItems = new Set();   // invoice_items.id — уже оплатившие направление
  const out = new Map();
  for (const r of recs) {
    if (referralStateOf(r.status) !== 'done') continue;
    const pool = byKey.get(r.patient_id + '|' + r.service_id) || [];
    const line = pool.find((l) => !usedLines.has(l.vs_id) && r.jd != null && l.jd != null && l.jd >= r.jd);
    if (!line) continue;
    usedLines.add(line.vs_id);
    if (!line.on_basis || paidItems.has(line.item_id)) continue;
    paidItems.add(line.item_id);
    out.set(r.id, line);
  }
  return out;
}

function referralStateOf(status) {
  const s = String(status || '').toLowerCase();
  if (DONE.includes(s)) return 'done';
  if (s === 'cancelled') return 'cancelled';
  return 'pending';
}

function jsonArr(raw) {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}

export function medrepInternalReferrals(db, args, user) {
  requireView(db, user);
  const { from, to } = rangeOf(db, args || {});

  const standard = db.prepare(`SELECT percent, group_rates FROM referral_rewards
                                WHERE is_default = 1 AND active = 1 LIMIT 1`).get() || null;

  const recs = db.prepare(`
    SELECT r.id, r.recommended_by AS doctor_id, r.recommended_by_name, r.patient_id, r.status,
           r.created_at, r.service_id, COALESCE(s.name, r.service_name, 'Услуга') AS service,
           s.price, s.type_id
      FROM recommended_services r
      LEFT JOIN services s ON s.id = r.service_id
     WHERE r.recommended_by IS NOT NULL AND ${inLocalRange('r.created_at')}
     ORDER BY r.created_at DESC`).all(from, to);

  // Все действующие врачи — чтобы было видно и тех, кто не направил никого,
  // плюс те, кто направлял, но уже уволен или сменил роль.
  const docIds = new Set(recs.map((r) => r.doctor_id));
  const docs = db.prepare(`SELECT id, full_name, specialty, is_active, referral_rates FROM users`).all()
    .filter((u) => docIds.has(u.id));
  const active = db.prepare(`SELECT id, full_name, specialty, is_active, referral_rates FROM users
                              WHERE is_active = 1 AND (is_doctor = 1 OR role = 'doctor')`).all();
  const byId = new Map([...active, ...docs].map((u) => [u.id, u]));

  const blank = (u) => ({
    id: u.id, full_name: u.full_name, specialty: u.specialty || '', is_active: !!u.is_active,
    total: 0, done: 0, pending: 0, cancelled: 0, patients: new Set(), done_sum: 0, reward: 0, items: [],
  });
  const acc = new Map([...byId.values()].map((u) => [u.id, blank(u)]));
  const rules = new Map([...byId.values()].map((u) => [u.id, jsonArr(u.referral_rates)]));
  const paid = paidLinesForReferrals(db, from, to);   // EASYMED_REVIEW crm-marketing-medreps-4

  for (const r of recs) {
    let a = acc.get(r.doctor_id);
    if (!a) {   // направивший удалён из пользователей — имя осталось в строке
      a = blank({ id: r.doctor_id, full_name: r.recommended_by_name || '—', is_active: 0 });
      acc.set(r.doctor_id, a);
    }
    let st = referralStateOf(r.status);
    const line = st === 'done' ? paid.get(r.id) : null;
    if (st === 'done' && !line) st = 'pending';   // услуга не оплачена — направление ещё ждёт
    // Выполненное — сумма из счёта; ожидающее и отменённое — цена каталога для справки.
    const price = line ? Math.round(Number(line.amount) * 100) / 100 : (Number(r.price) || 0);
    const ref = { serviceId: r.service_id, servicePrice: price, serviceTypeId: r.type_id };
    const docRules = rules.get(r.doctor_id) || [];
    // INTERNAL_REFERRALS_PRINT_V1 — ставка печатается в ведомости рядом с суммой.
    const rate = rateFor(ref, docRules, standard);
    const reward = st === 'done' ? commissionFor(ref, docRules, standard) : 0;
    a.total += 1;
    a[st] += 1;
    if (r.patient_id) a.patients.add(r.patient_id);
    if (st === 'done') { a.done_sum += price; a.reward += reward; }
    a.items.push({ id: r.id, created_at: r.created_at, patient_id: r.patient_id, service: r.service,
      price, state: st, reward, rate_pct: rate ? rate.pct : 0, rate_fixed: rate ? rate.fixed : 0 });
  }

  const pnames = db.prepare('SELECT full_name, mrn FROM patients WHERE id = ?');
  const rows = [...acc.values()].map((a) => ({
    ...a,
    patients: a.patients.size,
    items: a.items.slice(0, 200).map((it) => {
      const p = it.patient_id ? pnames.get(it.patient_id) : null;
      return { ...it, patient: p ? p.full_name : '', mrn: p ? p.mrn || '' : '' };
    }),
  }));
  rows.sort((x, y) => (y.done - x.done) || (y.total - x.total) || String(x.full_name).localeCompare(String(y.full_name), 'ru'));

  const summary = rows.reduce((s, r) => {
    s.total += r.total; s.done += r.done; s.pending += r.pending; s.cancelled += r.cancelled;
    s.done_sum += r.done_sum; s.reward += r.reward; if (r.total) s.doctors += 1;
    return s;
  }, { doctors: 0, total: 0, done: 0, pending: 0, cancelled: 0, done_sum: 0, reward: 0 });

  return { from, to, summary, rows };
}

// INTERNAL_REFERRALS_PRINT_V1 — ведомость внешнему врачу-источнику за период:
// пациенты, выручка, ставка и вознаграждение по каждой строке. Считается тем же
// referralDetailReport, что и расшифровка отчёта «Рефералы», — сумма к выплате
// на бумаге обязана совпасть с отчётом, по которому клиника платит. Поэтому и
// дата — дата счёта (как в отчёте), а не дата визита.
export function medrepDoctorStatement(db, args, user) {
  requireView(db, user);
  const a = args || {};
  if (!posInt(a.id)) throw new RpcError('id must be a positive integer.', 400);
  const { from, to } = rangeOf(db, a);
  const doc = db.prepare(`SELECT id, code, name, specialty, workplace, district, phone, category
                            FROM referral_sources WHERE id = ?`).get(a.id);
  if (!doc) throw new RpcError('Врач не найден.', 404);

  // EASYMED_REVIEW crm-marketing-medreps-6 — по id, а не по имени: лист тёзки
  // собирал бы чужих пациентов и платил за них по ставке этого врача.
  const rep = referralDetailReport(db, { from, to, source_id: doc.id });
  const col = (name) => rep.columns.indexOf(name);
  const C = {
    date: col('Дата'), patient: col('Пациент'), mrn: col('МРН'), service: col('Услуга'), qty: col('Кол-во'),
    amount: col('Сумма после скидки'), rate: col('Ставка'), reward: col('Вознаграждение'), status: col('Статус'),
  };
  const lines = rep.rows.map((r) => ({
    date: r[C.date], patient: r[C.patient], mrn: r[C.mrn], service: r[C.service], qty: r[C.qty],
    amount: Number(r[C.amount]) || 0, rate: r[C.rate], reward: Number(r[C.reward]) || 0, status: r[C.status],
  }));
  return {
    from, to, doctor: doc, lines,
    patients: new Set(lines.map((l) => `${l.patient}|${l.mrn}`)).size,
    revenue: lines.reduce((s, l) => s + l.amount, 0),
    reward: rep.total,
  };
}
