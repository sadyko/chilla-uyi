// EASYMED_REVIEW clinical-visits-queue-3 — итоги строки «Базы пациентов».
//
// loadPatientsPaged() (public/js/admin/data.js) после страницы пациентов
// дозапрашивает итоги ОДНИМ вызовом на всю страницу, а не запросом на строку:
// «Визитов», «Последний визит», «Регистратор», плательщик и «Баланс». RPC
// не существовал (501), и у каждого пациента в списке стояли нули.
//
// Правила:
//   • визит считается, если он не отменён/не неявка и его МЕСТНЫЙ день уже
//     наступил (CLINIC_DAY_V1): запись вперёд — ещё не визит;
//   • «Последний визит» — местный день последнего такого визита; визитов не
//     было — null (data.js тогда оставляет день регистрации, как и раньше);
//   • «Баланс» = депозит по правилу deposit_balance (принято − потрачено −
//     возвращено, не ниже нуля) минус то, что пациент ещё должен по СВОИМ
//     открытым счетам (outstandingWhere, payer_id IS NULL). Счёт плательщика —
//     долг страховой или организации, не пациента. Плюс — деньги на депозите,
//     минус — долг.
// Роли — те, кто читает пациентов (реестр /api/db): итоги собраны из таблиц,
// которые эти роли и так читают (visits, invoices, patient_deposits).
import { effectiveRoles } from '../roles.js';
import { canRead } from '../../db/schema-registry.js';
import { today, localDate } from '../domain/day.js';
import { outstandingWhere } from '../domain/money.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const MAX_IDS = 500;   // страница списка — 30 строк; запас для дублей и поиска
const round2 = (n) => Math.round(n * 100) / 100;
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

export function patientBaseAggregates(db, args, user) {
  if (!canRead('patients', effectiveRoles(user))) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
  const ids = args && args.p_ids;
  if (!Array.isArray(ids) || !ids.every(isPositiveInt)) {
    throw new RpcError('p_ids must be an array of positive integers.', 400);
  }
  const uniq = [...new Set(ids)];
  if (uniq.length > MAX_IDS) throw new RpcError(`p_ids: at most ${MAX_IDS} ids.`, 400);
  if (!uniq.length) return [];

  const t = today(db);
  const marks = uniq.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT p.id AS patient_id,
           (SELECT COUNT(*) FROM visits v
             WHERE v.patient_id = p.id AND v.status NOT IN ('cancelled', 'no_show')
               AND ${localDate('v.visit_date')} <= ?) AS visit_count,
           (SELECT MAX(${localDate('v.visit_date')}) FROM visits v
             WHERE v.patient_id = p.id AND v.status NOT IN ('cancelled', 'no_show')
               AND ${localDate('v.visit_date')} <= ?) AS last_visit,
           COALESCE(u.full_name, '') AS registrar,
           COALESCE(py.name, '') AS insurer,
           COALESCE(py.kind, '') AS payer_type,
           (SELECT COALESCE(SUM(CASE d.status
                                  WHEN 'received' THEN d.amount
                                  WHEN 'refunded' THEN d.amount - COALESCE(d.refund_amount, 0)
                                  WHEN 'spent'    THEN -d.amount
                                  ELSE 0 END), 0)
              FROM patient_deposits d WHERE d.patient_id = p.id) AS deposit,
           (SELECT COALESCE(SUM(i.total_amount - i.paid_amount), 0)
              FROM invoices i
             WHERE i.patient_id = p.id AND i.payer_id IS NULL AND ${outstandingWhere('i.status')}) AS owed
      FROM patients p
      LEFT JOIN users u ON u.id = p.created_by
      LEFT JOIN payers py ON py.id = p.payer_id
     WHERE p.id IN (${marks})
     ORDER BY p.id
  `).all(t, t, ...uniq);

  return rows.map((r) => ({
    patient_id: r.patient_id,
    visit_count: Number(r.visit_count) || 0,
    last_visit: r.last_visit || null,
    registrar: r.registrar,
    insurer: r.insurer,
    payer_type: r.payer_type,
    balance: round2(Math.max(0, Number(r.deposit) || 0) - Math.max(0, Number(r.owed) || 0)),
  }));
}
