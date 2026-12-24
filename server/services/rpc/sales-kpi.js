// SALES_KPI_V1 — «Отчёты → KPI менеджеров продаж».
//
// База KPI менеджера — деньги, которые касса РЕАЛЬНО получила за период,
// приписанные тому, кто ЗАВЁЛ ПАЦИЕНТА (patients.created_by). Не тому, кто
// выставил счёт, не тому, кто принял оплату: привели человека в клинику —
// его и премируем за то, что он в итоге заплатил.
//
// «Реально получила» — это date(p.paid_at,'localtime') в диапазоне, счёт не
// отменён (i.status <> 'void': отменённый счёт денег не подтверждает, даже
// если по нему успели провести платёж до отмены) и способ оплаты не 'wallet'.
// Депозит («кошелёк») учитывается один раз — в момент, когда его ПРИНЯЛИ
// (accept_deposit пишет обычный платёж с другим методом в момент приёма).
// Списание с кошелька на оплату услуги — это трата уже посчитанных денег, а
// не новые деньги; посчитать их снова здесь значило бы задвоить сумму.
//
// Возвраты НЕ отфильтрованы по amount > 0 нарочно: возврат — это отрицательный
// платёж (CASHIER_REFUND_V1), и его нужно ВЫЧЕСТЬ, а не спрятать. Менеджер,
// которому вернули часть суммы в периоде, должен увидеть чистую цифру, а не
// исходную оплату без учёта возврата.
//
// «money_new» — та же сумма, но только по пациентам, заведённым В ЭТОМ ЖЕ
// периоде: отдельная колонка нужна, чтобы отличить новых клиентов от старых,
// которые просто доплатили в этом месяце.
//
// Строка «(без автора)» — деньги/заявки/пациенты/услуги без указанного автора
// (patients.created_by / crm_requests.created_by / visit_services.created_by
// = NULL). Такие данные — обычно наследие до внедрения атрибуции — считаются
// в итоге клиники, но KPI по ним не платится (у NULL нет ставки), поэтому
// kpi_pct/kpi_amount у этой строки всегда 0/0.

import { canViewSection, hasAnyRole } from '../roles.js';
import { today, localDate, inLocalRange } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const SECTION = 'reports-hub';

const isAdmin = (user) => hasAnyRole(user, ['admin']);
const canSee = (db, user) => isAdmin(user) || canViewSection(db, user, SECTION);

function requireView(db, user) {
  if (!canSee(db, user)) throw new RpcError('Раздел «Отчёты» вам не выдан.', 403);
}

const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// from/to по умолчанию — с первого числа ТЕКУЩЕГО МЕСТНОГО месяца по сегодня.
// «Сегодня» берётся из domain/day.js::today() (единственное место, которому
// разрешено спрашивать date('now','localtime') — guard-тест domain/no-drift
// запрещает голый date('now') в самих rpc/-модулях), первое число месяца —
// обычная нарезка строки в JS, без обращения к БД второй раз.
function rangeOf(db, args) {
  const a = args || {};
  const hasFrom = a.from !== undefined && a.from !== null && a.from !== '';
  const hasTo = a.to !== undefined && a.to !== null && a.to !== '';

  const t = today(db);
  const from = hasFrom ? String(a.from) : t.slice(0, 7) + '-01';
  const to = hasTo ? String(a.to) : t;

  if (!isYmd(from)) throw new RpcError('from must be a YYYY-MM-DD date.', 400);
  if (!isYmd(to)) throw new RpcError('to must be a YYYY-MM-DD date.', 400);
  if (from > to) throw new RpcError('from must not be after to.', 400);
  return { from, to };
}

const NO_AUTHOR_KEY = '__none__';
const NO_AUTHOR_NAME = '(без автора)';

function blankRow() {
  return {
    crm: 0, patients_added: 0, paying_patients: 0,
    money: 0, money_new: 0,
    svc_lines: 0, svc_listed: 0, svc_paid: 0,
  };
}

function keyOf(uid) { return uid === null || uid === undefined ? NO_AUTHOR_KEY : uid; }

export function salesKpiReport(db, args, user) {
  requireView(db, user);
  const { from, to } = rangeOf(db, args);

  const byUser = new Map(); // key -> row accumulator

  function rowFor(uid) {
    const k = keyOf(uid);
    let r = byUser.get(k);
    if (!r) { r = blankRow(); byUser.set(k, r); }
    return r;
  }

  // --- заявки CRM, заведённые в периоде -------------------------------------
  const crmRows = db.prepare(`
    SELECT created_by AS uid, COUNT(*) AS c
      FROM crm_requests
     WHERE ${inLocalRange('created_at')}
     GROUP BY created_by
  `).all(from, to);
  for (const r of crmRows) rowFor(r.uid).crm = r.c;

  // --- пациенты, заведённые в периоде ---------------------------------------
  const patRows = db.prepare(`
    SELECT created_by AS uid, COUNT(*) AS c
      FROM patients
     WHERE ${inLocalRange('created_at')}
     GROUP BY created_by
  `).all(from, to);
  for (const r of patRows) rowFor(r.uid).patients_added = r.c;

  // --- деньги, реально полученные кассой, по автору ПАЦИЕНТА ----------------
  // money_new считается тем же проходом: CASE отдельно суммирует платежи по
  // пациентам, заведённым не раньше `from` — второй запрос дал бы тот же
  // результат ценой второго прохода по payments/invoices/patients.
  const moneyRows = db.prepare(`
    SELECT pt.created_by AS uid,
           SUM(p.amount) AS money,
           SUM(CASE WHEN ${localDate('pt.created_at')} >= date(?) THEN p.amount ELSE 0 END) AS money_new,
           COUNT(DISTINCT i.patient_id) AS paying_patients
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id AND i.status <> 'void'
      JOIN patients pt ON pt.id = i.patient_id
     WHERE ${inLocalRange('p.paid_at')}
       AND p.method NOT IN ('wallet')
     GROUP BY pt.created_by
  `).all(from, from, to);
  for (const r of moneyRows) {
    const row = rowFor(r.uid);
    row.money = r.money || 0;
    row.money_new = r.money_new || 0;
    row.paying_patients = r.paying_patients || 0;
  }

  // --- услуги, добавленные в периоде, и их «оплаченная» часть ---------------
  // Оплаченность строки смотрит на счёт ЧЕРЕЗ invoice_item_id, а не на сам
  // визит: у визита может быть несколько счетов, и «оплачен» — статус именно
  // ТОГО счёта, в который попала эта строка.
  const svcRows = db.prepare(`
    SELECT vs.created_by AS uid,
           COUNT(*) AS lines,
           SUM(vs.total) AS listed,
           SUM(CASE WHEN inv.status = 'paid' THEN vs.total ELSE 0 END) AS paid
      FROM visit_services vs
      LEFT JOIN invoice_items ii ON ii.id = vs.invoice_item_id
      LEFT JOIN invoices inv ON inv.id = ii.invoice_id
     WHERE ${inLocalRange('vs.created_at')}
     GROUP BY vs.created_by
  `).all(from, to);
  for (const r of svcRows) {
    const row = rowFor(r.uid);
    row.svc_lines = r.lines || 0;
    row.svc_listed = r.listed || 0;
    row.svc_paid = r.paid || 0;
  }

  // --- имена и ставки ---------------------------------------------------------
  const users = db.prepare('SELECT id, full_name, salary_percent, salary_type FROM users').all();
  const userById = new Map(users.map((u) => [u.id, u]));

  const columns = [
    'Менеджер', 'Заявок CRM', 'Пациентов добавлено', 'Платящих пациентов',
    'Получено денег (их пациенты)', 'в т.ч. новые пациенты периода',
    'Услуг добавлено (строк)', 'Услуг добавлено на сумму', 'из них на оплаченных счетах',
    'KPI, %', 'KPI к выплате',
  ];

  const built = [];
  let noAuthor = null;
  for (const [key, acc] of byUser.entries()) {
    const isNoAuthor = key === NO_AUTHOR_KEY;
    const u = isNoAuthor ? null : userById.get(key);
    const name = isNoAuthor ? NO_AUTHOR_NAME : (u ? u.full_name : String(key));

    let kpi_pct = 0;
    if (!isNoAuthor && u && Number(u.salary_percent) > 0
        && (u.salary_type === 'percentage' || u.salary_type === 'fix_plus_kpi')) {
      kpi_pct = Number(u.salary_percent);
    }
    const kpi_amount = isNoAuthor ? 0 : Math.round(acc.money * kpi_pct / 100);

    const entry = {
      user_id: isNoAuthor ? null : key, name, kpi_pct, kpi_amount,
      row: [
        name, acc.crm, acc.patients_added, acc.paying_patients,
        acc.money, acc.money_new,
        acc.svc_lines, acc.svc_listed, acc.svc_paid,
        kpi_pct, kpi_amount,
      ],
      money: acc.money, money_new: acc.money_new,
    };
    if (isNoAuthor) noAuthor = entry;
    else built.push(entry);
  }

  // Деньги по убыванию; «(без автора)» — последней всегда, вне зависимости
  // от суммы: это не менеджер, и в турнирной таблице ему не место наверху.
  built.sort((a, b) => b.money - a.money);
  if (noAuthor) built.push(noAuthor);

  const totals = built.reduce((acc, e) => {
    acc.money += e.money;
    acc.money_new += e.money_new;
    acc.kpi_amount += e.kpi_amount;
    return acc;
  }, { money: 0, money_new: 0, kpi_amount: 0 });

  // PAYROLL_V1 — id сотрудника и KPI к выплате на каждую строку, в том же порядке
  // (у «(без автора)» id — null): «Финансы → Зарплата» берёт KPI по id, а не по
  // ФИО и не по подписи колонки. Отдельными массивами, а не колонкой — колонка
  // попала бы и на экран, и в Excel. Не row_ids: по row_ids «Отчёты» рисуют кнопку
  // «Детали» (reports-hub.js), а расшифровки KPI нет.
  return {
    from, to, columns, rows: built.map((e) => e.row), totals,
    user_ids: built.map((e) => e.user_id), kpi_amounts: built.map((e) => e.kpi_amount),
  };
}
