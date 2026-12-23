// CUSTDEV_V1 — «Cust Dev · Обзвон пациентов».
//
// Кого обзванивать, не хранится нигде: это выводится из платежей. Оплатил вчера
// или раньше — попал в список; вернули деньги, отменили счёт, удалили платёж —
// вышел из него сам. Хранится только результат разговора (custdev_calls,
// миграция 074), и строка там появляется, лишь когда оператор что-то отметил.
//
// «На следующий день» — не украшение, а суть раздела: сегодняшнего пациента
// звонить бессмысленно, он ещё в клинике. Поэтому граница жёсткая и считается
// в МЕСТНОМ времени (domain/day.js): день оплаты строго меньше сегодняшнего.

import { canViewSection, canEditSection, hasAnyRole } from '../roles.js';
import { localDate, today } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Раздел живёт внутри CRM и правами пользуется её же: отдельное право пришлось
// бы раздавать заново всем, кто уже ведёт заявки, а это те же люди.
const SECTION = 'crm';

export const STATUSES = ['pending', 'unreachable', 'happy', 'partial', 'unhappy'];

// Администратор проходит всегда, минуя role_permissions. Это не поблажка, а
// совпадение с тем, как раздел уже виден в интерфейсе: permissions.js снимает
// ограничения для is_admin, а в посеянных правах ключа 'crm' у роли admin нет
// вовсе. Без этой ветки администратор видел бы кнопку и получал 403.
const isAdmin = (user) => hasAnyRole(user, ['admin']);
const canSee  = (db, user) => isAdmin(user) || canViewSection(db, user, SECTION);
const canWrite = (db, user) => isAdmin(user) || canEditSection(db, user, SECTION);

function requireView(db, user) {
  if (!canSee(db, user)) throw new RpcError('Раздел «CRM» вам не выдан.', 403);
}
function requireEdit(db, user) {
  requireView(db, user);
  if (!canWrite(db, user)) {
    throw new RpcError('У вас доступ «только чтение»: отмечать результат обзвона нельзя.', 403);
  }
}

const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// Период считается по ДНЮ ОПЛАТЫ. Верхняя граница всегда «вчера»: даже если
// оператор выбрал «Сегодня», сегодняшних оплат в обзвоне быть не должно —
// человек ещё в клинике, звонить ему не о чем.
function rangeOf(db, args) {
  const a = args || {};
  const yesterday = db.prepare("SELECT date('now','localtime','-1 day') d").get().d;
  const cap = (d) => (d && d < yesterday ? d : yesterday);

  if (isYmd(a.from) || isYmd(a.to)) {
    return { from: isYmd(a.from) ? a.from : null, to: cap(isYmd(a.to) ? a.to : null) };
  }
  const day = (mod) => db.prepare('SELECT date(?,?,?) d').get('now', 'localtime', mod).d;
  const period = String(a.period || '30');
  if (period === 'all')   return { from: null, to: yesterday };
  // «Вчера», а не «сегодня»: все периоды считаются по дню ОПЛАТЫ, и чип
  // «Сегодня» означал бы сегодняшние оплаты — то есть всегда пустой список.
  // Вчерашние оплаты — это ровно сегодняшний список звонков.
  if (period === 'yesterday') return { from: yesterday, to: yesterday };
  if (period === 'week')  return { from: db.prepare("SELECT date('now','localtime','weekday 0','-6 day') d").get().d, to: yesterday };
  return { from: day('-29 day'), to: yesterday };
}

export function custdevBoard(db, args, user) {
  requireView(db, user);
  const { from, to } = rangeOf(db, args);

  const where = [`${localDate('pay.paid_at')} <= date(?)`];
  const params = [to];
  if (from) { where.push(`${localDate('pay.paid_at')} >= date(?)`); params.push(from); }

  // Одна карточка = ПАЦИЕНТ + ДЕНЬ ОПЛАТЫ, а не счёт: за визит человек может
  // оплатить три счёта, и звонить ему трижды незачем.
  //
  // Врач, касса и регистратура берутся как «кто был на этой оплате». Если за
  // день их оказалось несколько, показываем последнего и отдаём признак
  // *_more — иначе оператор считал бы, что список полон.
  const rows = db.prepare(`
    SELECT p.id                        AS patient_id,
           p.full_name                 AS patient_name,
           p.phone                     AS phone,
           p.mrn                       AS mrn,
           ${localDate('pay.paid_at')} AS paid_day,
           SUM(pay.amount)             AS paid_amount,
           COUNT(DISTINCT i.id)        AS invoices_n,
           MAX(pay.paid_at)            AS last_paid_at,
           cu.full_name                AS cashier_name,
           ru.full_name                AS registrar_name,
           du.full_name                AS doctor_name,
           COUNT(DISTINCT pay.cashier_id) AS cashiers_n,
           COUNT(DISTINCT i.created_by)   AS registrars_n,
           COUNT(DISTINCT v.doctor_id)    AS doctors_n,
           c.status, c.rate_registry, c.rate_cashier, c.rate_doctor, c.comment,
           c.called_at, bu.full_name    AS called_by_name
      FROM payments  pay
      JOIN invoices  i ON i.id = pay.invoice_id
      JOIN patients  p ON p.id = i.patient_id
      LEFT JOIN visits v ON v.id = i.visit_id
      LEFT JOIN users  cu ON cu.id = pay.cashier_id
      LEFT JOIN users  ru ON ru.id = i.created_by
      LEFT JOIN users  du ON du.id = v.doctor_id
      LEFT JOIN custdev_calls c
             ON c.patient_id = p.id AND c.paid_day = ${localDate('pay.paid_at')}
      LEFT JOIN users  bu ON bu.id = c.called_by
     WHERE ${where.join(' AND ')}
     -- Группируем по ВЫРАЖЕНИЮ, а не по алиасу paid_day. Столбец с таким именем
     -- есть и в custdev_calls, и SQLite предпочитает настоящий столбец алиасу
     -- из SELECT: с «GROUP BY paid_day» все дни одного пациента схлопывались в
     -- одну карточку, потому что там лежал NULL у неотмеченных звонков.
     GROUP BY p.id, ${localDate('pay.paid_at')}
     -- Возврат оплаты — это отрицательный платёж (CASHIER_REFUND_V1). Если за
     -- день человеку вернули всё, звонить не о чем: услуги не было.
    HAVING SUM(pay.amount) > 0
     ORDER BY ${localDate('pay.paid_at')} DESC, p.full_name
     LIMIT 1000
  `).all(...params);

  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of rows) {
    r.status = r.status || 'pending';
    r.paid_amount = Math.round(Number(r.paid_amount) * 100) / 100;
    r.cashier_more = r.cashiers_n > 1;
    r.registrar_more = r.registrars_n > 1;
    r.doctor_more = r.doctors_n > 1;
    counts[r.status] += 1;
  }
  return { from, to, rows, counts, can_edit: canWrite(db, user) };
}

const RATE_FIELDS = ['rate_registry', 'rate_cashier', 'rate_doctor'];
export const VERDICTS = ['yes', 'no', 'na'];

function verdictOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  if (!VERDICTS.includes(s)) throw new RpcError('Оценка — «доволен», «не доволен» или «не применимо».', 400);
  return s;
}

// CUSTDEV_VERDICT_V1 — колонка доски ВЫВОДИТСЯ из ответов, а не выбирается.
//
// Раньше оператор ставил оценки и отдельно выбирал колонку — один и тот же
// вывод делался дважды и мог разойтись: карточка с тремя «не доволен» могла
// лежать в «Доволен», потому что колонку забыли переключить.
//
// «Не применимо» в счёте не участвует: лаборатория без врача — это не
// недовольство врачом, это отсутствие врача.
export function deriveStatus({ rate_registry, rate_cashier, rate_doctor }) {
  const given = [rate_registry, rate_cashier, rate_doctor].filter((v) => v === 'yes' || v === 'no');
  if (!given.length) return null;                       // сказать нечего — статуса нет
  if (given.every((v) => v === 'yes')) return 'happy';
  if (given.every((v) => v === 'no')) return 'unhappy';
  return 'partial';
}

// Сохранение результата разговора. Идемпотентно по (пациент, день оплаты):
// повторный вызов правит ту же строку, а не заводит вторую.
export function custdevSave(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const patientId = Number(a.patient_id);
  const day = String(a.paid_day || '');
  if (!Number.isInteger(patientId) || patientId <= 0) throw new RpcError('Не указан пациент.', 400);
  if (!isYmd(day)) throw new RpcError('Не указан день оплаты.', 400);
  // Та же граница, что и в выборке. Проверяем и здесь: правило раздела не должно
  // держаться на том, что интерфейс не покажет лишнюю карточку.
  if (day >= today(db)) throw new RpcError('Обзвон начинается на следующий день после оплаты.', 400);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId)) {
    throw new RpcError('Пациент не найден.', 400);
  }

  const patch = {};
  // Статус приходит извне ТОЛЬКО в двух случаях, и оба — не про удовлетворённость:
  // «не дозвонились» (разговора не было) и «вернуть в не обзвонён» (отмена).
  // Всё остальное считает deriveStatus по ответам, иначе колонка и ответы снова
  // начнут расходиться.
  if (a.status !== undefined) {
    const status = String(a.status);
    if (status !== 'unreachable' && status !== 'pending') {
      throw new RpcError('Колонка «доволен / частично / недоволен» считается по ответам, вручную не ставится.', 400);
    }
    patch.status = status;
    // Обе эти отметки стирают ответы: разговора либо не было, либо его отменяют.
    for (const f of RATE_FIELDS) patch[f] = null;
    if (status === 'pending') patch.comment = null;
  } else {
    for (const f of RATE_FIELDS) if (a[f] !== undefined) patch[f] = verdictOrNull(a[f]);
    if (Object.keys(patch).length) {
      const derived = deriveStatus({
        rate_registry: patch.rate_registry, rate_cashier: patch.rate_cashier, rate_doctor: patch.rate_doctor,
      });
      if (!derived) {
        throw new RpcError('Отметьте хотя бы одну службу: три «не применимо» не говорят ни о чём.', 400);
      }
      patch.status = derived;
    }
  }
  if (a.comment !== undefined && patch.comment === undefined) {
    patch.comment = String(a.comment).slice(0, 2000) || null;
  }
  if (!Object.keys(patch).length) throw new RpcError('Нечего сохранять.', 400);

  const uid = user && user.id ? user.id : null;
  return db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO custdev_calls (patient_id, paid_day) VALUES (?,?)').run(patientId, day);
    const sets = Object.keys(patch).map((k) => k + ' = @' + k);
    // «Когда и кто звонил» ставится при любом исходе, кроме «не обзвонён»:
    // «не дозвонились» — это тоже состоявшаяся попытка, и она должна быть видна.
    if (patch.status !== undefined) {
      if (patch.status === 'pending') sets.push('called_at = NULL', 'called_by = NULL');
      else sets.push("called_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')", 'called_by = @uid');
    }
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')");
    db.prepare('UPDATE custdev_calls SET ' + sets.join(', ') + ' WHERE patient_id = @pid AND paid_day = @day')
      .run({ ...patch, uid, pid: patientId, day });
    return db.prepare('SELECT * FROM custdev_calls WHERE patient_id = ? AND paid_day = ?').get(patientId, day);
  })();
}

// CUSTDEV_SERVICES_V1 — что человек оплатил в этот день.
//
// Оператор звонит и спрашивает про врача — но у пациента за день могло быть три
// услуги у двух разных врачей, и «оцените врача» без уточнения, какого именно,
// оценивает воздух. Поэтому в окне разговора перечисляем позиции: что именно
// оплачено, на какую сумму и кто исполнитель.
//
// Отдельный запрос, а не поле в доске: доска отдаёт до тысячи карточек, и
// таскать в ней состав каждого чека значило бы утяжелить экран ради данных,
// которые нужны в момент открытия одной карточки.
export function custdevServices(db, args, user) {
  requireView(db, user);
  const a = args || {};
  const patientId = Number(a.patient_id);
  const day = String(a.paid_day || '');
  if (!Number.isInteger(patientId) || patientId <= 0) throw new RpcError('Не указан пациент.', 400);
  if (!isYmd(day)) throw new RpcError('Не указан день оплаты.', 400);

  // Берём позиции ТЕХ счетов, по которым в этот день прошла оплата. Не «счета,
  // созданные в этот день»: счёт могли выставить вчера, а оплатить сегодня —
  // и обзванивают человека именно по дню оплаты.
  return db.prepare(`
    SELECT ii.id,
           ii.description   AS name,
           ii.quantity      AS qty,
           ii.total         AS total,
           i.invoice_number AS invoice_number,
           du.full_name     AS doctor_name
      FROM invoices i
      JOIN invoice_items ii ON ii.invoice_id = i.id
      LEFT JOIN visit_services vs ON vs.invoice_item_id = ii.id
      LEFT JOIN users du ON du.id = COALESCE(vs.doctor_id, (SELECT v.doctor_id FROM visits v WHERE v.id = i.visit_id))
     WHERE i.patient_id = ?
       AND EXISTS (SELECT 1 FROM payments pp
                    WHERE pp.invoice_id = i.id
                      AND ${localDate('pp.paid_at')} = date(?))
     ORDER BY ii.id
     LIMIT 100
  `).all(patientId, day);
}
