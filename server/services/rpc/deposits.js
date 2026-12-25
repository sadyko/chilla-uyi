// DEPOSIT_V1 — предоплата пациента: регистратура заводит, касса принимает.
//
// Депозит НЕ выручка. Пациент вносит деньги вперёд, услуга ещё не оказана и
// счёт не выставлен — до момента, когда баланс уйдёт в оплату счёта, это чужие
// деньги на хранении. Поэтому здесь не создаётся ни invoices, ни payments:
// иначе дневная выручка выросла бы дважды — сначала при взносе, потом при
// списании баланса в счёт.
//
// Но в ящике деньги ЛЕЖАТ, и на закрытии смены их надо объяснить. Поэтому приём
// наличного депозита пишет строку cash_movements (kind='in'): формула ящика
// (opening_float + наличные оплаты + in − out) сходится, и X-отчёт показывает
// ровно то, что кассир пересчитает руками. Карта и перевод в ящик не попадают —
// наличных по ним не прибавилось.
//
// Статусы (колонки уже были в миграции 024):
//   pending  — регистратура завела, кассир денег ещё не взял
//   received — деньги приняты; с этого момента баланс можно тратить
//   spent / refunded — списание в счёт и возврат (существующие потоки)

import { hasAnyRole } from '../roles.js';
import { ensureOpenShift, drawerFor } from './cashier.js';
import { categoryIdByCode } from '../finance/ledger.js';   // FIN_SHIFT_V1 — статья строки ящика
import { today } from '../domain/day.js';                   // CASH_DEPOSIT_V1 — курс дня
import { rateFor } from './fx-rates.js';
import { USD_MAX, usdValue } from '../../../public/js/shared/fx.js';

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const CREATE_ROLES = ['admin', 'registrar'];
const ACCEPT_ROLES = ['admin', 'cashier'];
// Тот же словарь, что у оплат (billing.js) — способ на депозите читается теми
// же экранами, что и способ на платеже.
// DEPOSIT_METHOD_BY_CASHIER_V1 — ровно три способа, те, что берёт касса у
// окошка. «Перевод» убран: депозит вносят на месте, а лишняя строка в списке
// кассира — это выбор, который потом придётся объяснять в сверке смены.
const METHODS = ['cash', 'card', 'acquiring'];
const MAX_MONEY = 1e12;

function requireRole(user, allowed) {
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}
const round2 = (n) => Math.round(n * 100) / 100;
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

// DEP-<ГГ>-<00001>. Зеркалит nextInvoiceNumber (billing.js) — см. миграцию 069.
// DOC_NUMBER_LOCAL_YEAR_V1 — год клиники ('localtime'), как у счёта.
export function nextDepositNumber(db) {
  const year4 = db.prepare("SELECT strftime('%Y','now','localtime') AS y").get().y;
  const yy = year4.slice(-2);
  db.prepare('INSERT INTO deposit_counters (year, next_seq) VALUES (?, 1) ON CONFLICT(year) DO NOTHING').run(year4);
  const seq = db.prepare('SELECT next_seq FROM deposit_counters WHERE year = ?').get(year4).next_seq;
  db.prepare('UPDATE deposit_counters SET next_seq = next_seq + 1 WHERE year = ?').run(year4);
  return `DEP-${yy}-${String(seq).padStart(5, '0')}`;
}

export function createDeposit(db, args, user) {
  requireRole(user, CREATE_ROLES);
  const a = args || {};

  if (!isPositiveInt(a.patient_id)) throw new RpcError('patient_id must be a positive integer.', 400);
  const amount = a.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > MAX_MONEY) {
    throw new RpcError('amount must be a positive number.', 400);
  }
  // DEPOSIT_METHOD_BY_CASHIER_V1 — способ здесь НЕ выбирается и НЕ принимается,
  // даже если его прислали: регистратура денег не берёт, а чем пациент заплатит,
  // выяснится только у окошка — он передумывает по дороге. До приёма способа
  // нет (NULL), иначе список кассы обещал бы наличные, которых никто не обещал.
  const method = null;

  const run = db.transaction(() => {
    const patient = db.prepare('SELECT id, branch_id FROM patients WHERE id = ?').get(a.patient_id);
    if (!patient) throw new RpcError('patient not found.', 400);

    const number = nextDepositNumber(db);
    const info = db.prepare(`
      INSERT INTO patient_deposits
        (deposit_number, patient_id, branch_id, amount, method, status, notes, created_by, created_by_name)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(number, patient.id, patient.branch_id || null, round2(amount), method,
           String(a.notes || '').slice(0, 500), user.id, String(user.full_name || user.username || ''));

    return { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(info.lastInsertRowid) };
  });

  return run();
}

// DEPOSIT_REVENUE_V1 / USD_PAY_V1 — принятый депозит — это выручка с документом:
// счёт DEP-…, позиция и платёж. Один помощник на оба пути (окно депозита и
// остаток долларовой оплаты), чтобы второй путь не завёл свою копию правил.
function bookDepositInvoice(db, dep, user, shiftId, { method, usd = null, rate = null }) {
  const amount = round2(dep.amount);
  const now = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;
  const invoiceId = db.prepare(`
    INSERT INTO invoices
      (invoice_number, visit_id, patient_id, branch_id, subtotal, discount_amount,
       total_amount, paid_amount, status, created_by, paid_at)
    VALUES (?, NULL, ?, ?, ?, 0, ?, ?, 'paid', ?, ?)`)
    .run(dep.deposit_number, dep.patient_id, dep.branch_id || null, amount, amount, amount, user.id, now)
    .lastInsertRowid;
  db.prepare(`
    INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
    VALUES (?, NULL, ?, 1, ?, ?)`)
    .run(invoiceId, 'Депозит (предоплата) ' + (dep.deposit_number || ''), amount, amount);
  db.prepare(`
    INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, usd_amount, fx_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(invoiceId, amount, method, user.id, shiftId, 'Депозит ' + (dep.deposit_number || ''), usd, rate);
  db.prepare('UPDATE patient_deposits SET invoice_id = ? WHERE id = ?').run(invoiceId, dep.id);
  return invoiceId;
}

// USD_PAY_V1 — остаток долларовой оплаты сразу ложится на депозит пациента:
// принятый (received) депозит со своим номером и счётом, способ 'usd'.
// Вызывается ВНУТРИ транзакции оплаты (billing.js), поэтому своей не открывает.
export function receiveDollarDeposit(db, { patientId, branchId, amount, usd, rate, note }, user, shiftId) {
  return receiveDeposit(db, { patientId, branchId, amount, method: 'usd', usd, rate, note }, user, shiftId);
}

// CASH_DEPOSIT_V1 — принятый (received) депозит, сразу со счётом DEP-… и оплатой
// в смене shiftId: деньги уже в руках того, кто его записывает. Одна запись на
// долларовый остаток оплаты (receiveDollarDeposit) и на депозит из окна кассы.
// Своей транзакции не открывает.
function receiveDeposit(db, { patientId, branchId, amount, method, usd = null, rate = null, note }, user, shiftId) {
  const who = String(user.full_name || user.username || '');
  const depId = db.prepare(`
    INSERT INTO patient_deposits
      (deposit_number, patient_id, branch_id, amount, method, status, notes,
       created_by, created_by_name, received_by, received_by_name, received_at)
    VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
    .run(nextDepositNumber(db), patientId, branchId || null, round2(amount), method, String(note || '').slice(0, 500),
         user.id, who, user.id, who).lastInsertRowid;
  const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(depId);
  bookDepositInvoice(db, dep, user, shiftId, { method, usd, rate });
  return db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(depId);
}

export function acceptDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('deposit_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('deposit not found.', 400);
    if (dep.status !== 'pending') {
      throw new RpcError(`deposit is already ${dep.status}.`, 400);
    }
    // DEPOSIT_METHOD_BY_CASHIER_V1 — способ называет ТОТ, КТО ВЗЯЛ ДЕНЬГИ.
    // Молчаливой подстановки 'cash' здесь больше нет: она означала, что «Принять»
    // одним щелчком записывало наличные, и ящик расходился с тем, что кассир
    // действительно взял. Ошибиться дороже, чем спросить.
    const method = a.method;
    if (method === undefined || method === null || method === '') {
      throw new RpcError('Укажите способ оплаты: наличные, карта или эквайринг.', 400);
    }
    if (!METHODS.includes(method)) throw new RpcError(`unknown method: ${method}`, 400);

    db.prepare(`
      UPDATE patient_deposits
      SET status = 'received', method = ?, received_by = ?, received_by_name = ?,
          received_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
      WHERE id = ?
    `).run(method, user.id, String(user.full_name || user.username || ''), dep.id);

    // DEPOSIT_REVENUE_V1 — деньги взяли, значит это ВЫРУЧКА, и у неё должен быть
    // документ. Приём создаёт настоящий счёт и настоящий платёж — те же таблицы,
    // что у оплаты услуг. Поэтому депозит виден в «Приёме оплат», попадает в
    // смену, в X-отчёт и в выручку без единой особой ветки в отчётах.
    //
    // Строку в cash_movements здесь больше НЕ пишем: ящик считается как
    // opening_float + наличные ПЛАТЕЖИ + внесения − изъятия, и платёж уже учтён.
    // Оставь мы обе записи — одни и те же деньги легли бы в ящик дважды.
    //
    // Номер счёта — номер депозита (DEP-…): один документ, один номер, и в
    // списке счетов сразу видно, что это предоплата, а не оплата услуг.
    ensureOpenShift(db, user);
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
    if (!shift) throw new RpcError('Нет открытой смены — откройте смену, чтобы принять депозит.', 400);

    const invoiceId = bookDepositInvoice(db, dep, user, shift.id, { method });

    return {
      deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id),
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
    };
  });

  return run();
}

// Ошибка регистратуры не должна оставаться в списке кассы навсегда. Отменить
// можно только НЕ принятый депозит: за принятым уже стоят деньги в ящике, и его
// путь назад — возврат (refund), а не отмена.
export function cancelDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES.concat(CREATE_ROLES));
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('deposit_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('deposit not found.', 400);
    if (dep.status !== 'pending') throw new RpcError(`deposit is ${dep.status} — cancel is only for pending.`, 400);
    db.prepare("UPDATE patient_deposits SET status = 'cancelled', closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(dep.id);
    return { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id) };
  });

  return run();
}

// DEPOSIT_REFUND_V1 — вернуть депозит пациенту.
//
// Депозит — чужие деньги на хранении, и забрать их пациент вправе в любой
// момент. Возврат зеркалит приём:
//   • только КАССА и только принятый (received) депозит;
//   • наличный возврат ВЫХОДИТ из ящика строкой cash_movements (kind='out') —
//     без неё смена не сойдётся при пересчёте, а деньги из ящика уже ушли;
//   • безналичный ящик не трогает: наличных в нём не убавилось.
//
// Главная защита — потолок по БАЛАНСУ, а не по сумме депозита. Часть предоплаты
// могла уже уйти в оплату услуг (строки 'spent'), и эти деньги клиника пациенту
// не должна: вернуть их значило бы отдать выручку за оказанную помощь.
export function refundDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};
  if (!isPositiveInt(a.deposit_id)) throw new RpcError('deposit_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(a.deposit_id);
    if (!dep) throw new RpcError('deposit not found.', 400);
    if (dep.status === 'refunded') throw new RpcError('Депозит уже возвращён.', 400);
    if (dep.status !== 'received') {
      throw new RpcError('Вернуть можно только принятый депозит — этот в статусе «' + dep.status + '».', 400);
    }

    // Сумма: по умолчанию весь депозит. Явную сумму проверяем как деньги.
    const raw = (a.amount === undefined || a.amount === null) ? Number(dep.amount) : a.amount;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      throw new RpcError('amount must be a positive number.', 400);
    }
    const amount = round2(raw);
    if (amount > round2(dep.amount)) {
      throw new RpcError('Возврат больше самого депозита.', 400);
    }

    // Остаток по пациенту: принято − потрачено − уже возвращённое.
    const rows = db.prepare('SELECT amount, refund_amount, status FROM patient_deposits WHERE patient_id = ?').all(dep.patient_id);
    let balance = 0;
    for (const d of rows) {
      if (d.status === 'received') balance += Number(d.amount || 0);
      else if (d.status === 'refunded') balance += Number(d.amount || 0) - Number(d.refund_amount || 0);
      else if (d.status === 'spent') balance -= Number(d.amount || 0);
    }
    balance = round2(Math.max(0, balance));
    if (amount > balance) {
      throw new RpcError('На балансе пациента только ' + balance
        + ' — остальное уже ушло в оплату услуг. Вернуть больше остатка нельзя.', 400);
    }

    db.prepare(`
      UPDATE patient_deposits
         SET status = 'refunded', refund_amount = ?,
             closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
       WHERE id = ?`).run(amount, dep.id);

    // DEPOSIT_REVENUE_V1 — возврат зеркалит приём: раз приём был платежом, то и
    // возврат — платёж, только отрицательный. Так он сам вычитается из выручки,
    // из итога смены и из ящика (для наличных), без отдельной строки «изъято».
    // Отдают тем же способом, каким принимали.
    ensureOpenShift(db, user);
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(user.id);
    if (!shift) throw new RpcError('Нет открытой смены — откройте смену, чтобы оформить возврат.', 400);

    if (dep.invoice_id) {
      db.prepare(`
        INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
        VALUES (?, ?, ?, ?, ?, ?)`)
        // USD_PAY_V1 — депозит, принятый долларами, возвращается сумами (как и платёж).
        .run(dep.invoice_id, -amount, (dep.method === 'usd' ? 'cash' : (dep.method || 'cash')), user.id, shift.id,
             'Возврат депозита ' + (dep.deposit_number || ''));

      // Счёт депозита закрыт возвратом — полным или частичным.
      // DEP_REFUND_STATUS_V1 — и при частичном статус 'refunded', как у строки депозита:
      // 'partial' означал бы долг (остаток total − paid), а остаток лежит на кошельке.
      const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(dep.invoice_id);
      if (inv) {
        const paid = round2(Number(inv.paid_amount || 0) - amount);
        db.prepare("UPDATE invoices SET paid_amount = ?, status = 'refunded' WHERE id = ?").run(paid, inv.id);
      }
    } else if ((dep.method || 'cash') === 'cash') {
      // DEPOSIT_REVENUE_V1 — депозит, принятый ДО перехода на счета: у него нет
      // invoice_id, а деньги вошли в ящик строкой cash_movements. Возвращаем
      // тем же способом, каким принимали, иначе деньги ушли бы из кассы, а
      // остаток ящика остался бы прежним — и смена не сошлась бы на пересчёте.
      // FIN_SHIFT_V1 — статья «Депозиты пациентов»: сверка смены проводит строку
      // под ней; текст article остаётся — его читает предыдущая версия.
      db.prepare(`
        INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, category_id)
        VALUES (?, 'out', ?, ?, ?, ?, ?)`)
        .run(shift.id, amount, 'Возврат депозита ' + (dep.deposit_number || ('#' + dep.id)),
             'Возврат предоплаты (депозит принят до перехода на счета)', user.id,
             categoryIdByCode(db, 'patient_deposits'));
    }

    return { deposit: db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(dep.id) };
  });

  return run();
}

// Список для кассы: кто ждёт приёма. По умолчанию — только pending.
export function listDeposits(db, args, user) {
  requireRole(user, ACCEPT_ROLES.concat(CREATE_ROLES));
  const a = args || {};
  const status = a.status === undefined || a.status === null ? 'pending' : String(a.status);
  const rows = status === 'all'
    ? db.prepare(`SELECT d.*, p.full_name AS patient_name, p.mrn AS patient_mrn
                    FROM patient_deposits d LEFT JOIN patients p ON p.id = d.patient_id
                   ORDER BY d.id DESC LIMIT 300`).all()
    : db.prepare(`SELECT d.*, p.full_name AS patient_name, p.mrn AS patient_mrn
                    FROM patient_deposits d LEFT JOIN patients p ON p.id = d.patient_id
                   WHERE d.status = ? ORDER BY d.id DESC LIMIT 300`).all(status);
  return { rows };
}

// Баланс пациента: принято − потрачено − возвращено. Ровно та же арифметика,
// что читает мастер визита, но посчитанная на сервере — карточка пациента и
// смета не должны расходиться в цифре.
export function depositBalance(db, args, user) {
  requireRole(user, ACCEPT_ROLES.concat(CREATE_ROLES));
  const a = args || {};
  if (!isPositiveInt(a.patient_id)) throw new RpcError('patient_id must be a positive integer.', 400);
  const rows = db.prepare('SELECT amount, refund_amount, status FROM patient_deposits WHERE patient_id = ?').all(a.patient_id);
  let balance = 0;
  for (const d of rows) {
    if (d.status === 'received') balance += Number(d.amount || 0);
    else if (d.status === 'refunded') balance += Number(d.amount || 0) - Number(d.refund_amount || 0);
    else if (d.status === 'spent') balance -= Number(d.amount || 0);
  }
  return { balance: round2(Math.max(0, balance)), rows };
}

// ---- CASH_DEPOSIT_V1 — депозит из окна кассы ------------------------------------------
//
// «Внести» → «Депозит пациента». Пациент необязателен:
//   • выбран — принятый депозит со счётом DEP-… и оплатой в открытой смене кассира:
//     те же записи, что create_deposit + accept_deposit, одним шагом. Доллары — тем
//     же путём, что остаток долларовой оплаты (способ 'usd'), по курсу дня. Строки
//     ящика нет: деньги в ящике уже считает платёж (DEPOSIT_REVENUE_V1);
//   • не выбран — внесение в ящик под системной статьёй «Депозит без пациента»
//     (миграция 119): ящик его считает, выручкой оно не становится;
//   • потом «Прикрепить к пациенту» — депозит, счёт и оплата в смене того, кто
//     прикрепил, и изъятие той же суммы под «Депозит прикреплён к пациенту»: ящик
//     этой смены не меняется, а деньги становятся выручкой один раз — в день
//     прикрепления. Само внесение помечается (attached_deposit_id).
//   • или «Отменить» (EASYMED_REVIEW final-fix F1: ошиблись в сумме, деньги отдали
//     назад) — изъятие той же суммы и валюты под той же статьёй «Депозит без пациента»
//     в смене того, кто отменил: не расход и не выручка, Касса не меняется. Внесение
//     помечается (cancelled_by_movement_id, миграция 122): из списка оно уходит, и
//     прикрепить его нельзя. Исправить сумму = отменить и внести заново.
// Роли — те же, что у «Внести» (SHIFT_ROLES в cashier.js: admin, cashier).

const NO_RATE = 'Нет курса доллара — депозит в долларах не принять. Курс вписывают в «Финансы → Курс доллара».';
const NOT_UNASSIGNED = 'Депозит без пациента не найден — обновите список.';
const ALREADY_ATTACHED = 'Депозит уже прикреплён к пациенту.';
const ALREADY_CANCELLED = 'Депозит без пациента уже отменён.';
const NO_CASH = 'В кассе нет такой суммы — отменить этот депозит нельзя.';

// Внесение «Депозит без пациента» по id. Не оно — 400; уже прикреплено или отменено — 409.
function unassignedIntake(db, movementId) {
  const m = isPositiveInt(movementId) ? db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(movementId) : null;
  if (!m || m.kind !== 'in' || m.category_id !== categoryIdByCode(db, 'deposit_unassigned')) {
    throw new RpcError(NOT_UNASSIGNED, 400);
  }
  if (m.attached_deposit_id != null) throw new RpcError(ALREADY_ATTACHED, 409);
  if (m.cancelled_by_movement_id != null) throw new RpcError(ALREADY_CANCELLED, 409);
  return m;
}

// Сумма и валюта — по правилам «Внести»: сумы до двух знаков, доллары — целые купюры.
function cashDepositAmount(a) {
  const currency = a.currency === undefined || a.currency === null ? 'UZS' : a.currency;
  if (currency !== 'UZS' && currency !== 'USD') throw new RpcError('Неизвестная валюта: ' + currency, 400);
  const raw = a.amount;
  if (currency === 'USD') {
    // Как прислали, до округления: 10.004 не должно стать $10.
    if (!Number.isInteger(raw) || raw < 1 || raw > USD_MAX) throw new RpcError('Доллары — целое число от 1 до 100 000.', 400);
    return { currency, amount: raw };
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw > MAX_MONEY || !(round2(raw) > 0)) {
    throw new RpcError('Укажите сумму больше нуля.', 400);
  }
  return { currency, amount: round2(raw) };
}

function patientOf(db, id) {
  const p = isPositiveInt(id) ? db.prepare('SELECT id, branch_id FROM patients WHERE id = ?').get(id) : null;
  if (!p) throw new RpcError('Пациент не найден.', 400);
  return p;
}

// Курс доллара на день (последний не позже, как у оплаты); нет — отказ.
function dollarRate(db, ...days) {
  for (const day of days) {
    const r = rateFor(db, day);
    if (r) return r.buy;
  }
  throw new RpcError(NO_RATE, 400);
}

function bookCashDeposit(db, { patient, currency, amount, rate, note }, user, shiftId) {
  const base = { patientId: patient.id, branchId: patient.branch_id, note };
  return currency === 'USD'
    ? receiveDeposit(db, { ...base, amount: usdValue(amount, rate), method: 'usd', usd: amount, rate }, user, shiftId)
    : receiveDeposit(db, { ...base, amount, method: 'cash' }, user, shiftId);
}

// Строка ящика под системной статьёй. В article — её имя сейчас: его читает 1.2.0.
function systemMovement(db, { shiftId, kind, amount, currency, code, note, depositId = null }, user) {
  const categoryId = categoryIdByCode(db, code);
  const name = db.prepare('SELECT name FROM fin_categories WHERE id = ?').get(categoryId).name;
  const id = db.prepare(`
    INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency, category_id, attached_deposit_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(shiftId, kind, amount, name, note, user.id, currency, categoryId, depositId).lastInsertRowid;
  return db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(id);
}

/** cash_deposit {amount, currency?, note?, patient_id?} — «Внести» → «Депозит пациента». */
export function cashDeposit(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};
  const { currency, amount } = cashDepositAmount(a);
  const note = typeof a.note === 'string' ? a.note.slice(0, 500) : '';
  const noPatient = a.patient_id === undefined || a.patient_id === null || a.patient_id === '';

  return db.transaction(() => {
    const patient = noPatient ? null : patientOf(db, a.patient_id);
    // Без пациента доллары лежат в ящике долларами: курс понадобится при прикреплении.
    const rate = patient && currency === 'USD' ? dollarRate(db, today(db)) : null;
    const shift = ensureOpenShift(db, user);
    if (!patient) {
      return { movement: systemMovement(db, { shiftId: shift.id, kind: 'in', amount, currency, code: 'deposit_unassigned', note }, user) };
    }
    const deposit = bookCashDeposit(db, { patient, currency, amount, rate, note }, user, shift.id);
    return { deposit, invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(deposit.invoice_id) };
  })();
}

/** cash_deposit_attach {movement_id, patient_id} — прикрепить депозит без пациента. */
export function cashDepositAttach(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};

  return db.transaction(() => {
    const m = unassignedIntake(db, a.movement_id);
    const patient = patientOf(db, a.patient_id);
    const currency = m.currency === 'USD' ? 'USD' : 'UZS';
    const amount = round2(Number(m.amount) || 0);
    // Курс у внесения не хранится: берём курс дня, когда деньги приняли (тот, что
    // записала бы оплата в тот день), а нет его — сегодняшний.
    const rate = currency === 'USD'
      ? dollarRate(db, db.prepare("SELECT date(?, 'localtime') d").get(m.created_at).d, today(db))
      : null;
    const shift = ensureOpenShift(db, user);
    const deposit = bookCashDeposit(db, { patient, currency, amount, rate, note: m.note || '' }, user, shift.id);
    // Пометка — с условием «ещё не прикреплено и не отменено»: второе окно или двойной
    // щелчок получат 409, и транзакция откатит их депозит, а не запишет второй.
    const mark = db.prepare(`UPDATE cash_movements SET attached_deposit_id = ?
                              WHERE id = ? AND attached_deposit_id IS NULL AND cancelled_by_movement_id IS NULL`)
      .run(deposit.id, m.id);
    if (mark.changes !== 1) throw new RpcError(ALREADY_ATTACHED, 409);
    // Оплата депозита уже легла в ящик этой смены — изъятие той же суммы и валюты
    // возвращает ящик к прежнему: эти деньги внесены раньше, внесением без пациента.
    const movement = systemMovement(db, {
      shiftId: shift.id, kind: 'out', amount, currency, code: 'deposit_attached',
      note: deposit.deposit_number + (m.note ? ' — ' + m.note : ''), depositId: deposit.id,
    }, user);
    return { deposit, invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(deposit.invoice_id), movement };
  })();
}

/** cash_deposit_cancel {movement_id, note?} — отменить депозит без пациента (EASYMED_REVIEW final-fix F1). */
export function cashDepositCancel(db, args, user) {
  requireRole(user, ACCEPT_ROLES);
  const a = args || {};
  const reason = typeof a.note === 'string' ? a.note.trim().slice(0, 500) : '';

  return db.transaction(() => {
    const m = unassignedIntake(db, a.movement_id);
    const currency = m.currency === 'USD' ? 'USD' : 'UZS';
    const amount = round2(Number(m.amount) || 0);
    const shift = ensureOpenShift(db, user);
    // Деньги уходят из ящика ЭТОЙ смены — как у «Изъять», больше, чем в нём есть, нельзя.
    const d = drawerFor(db, shift);
    if (amount > (currency === 'USD' ? d.usd : d.uzs)) throw new RpcError(NO_CASH, 400);
    // Та же статья, что у внесения: report_line 'none' — в финансовом результате ни
    // расхода, ни дохода; в Кассе +X при приёме и −X при отмене.
    const movement = systemMovement(db, {
      shiftId: shift.id, kind: 'out', amount, currency, code: 'deposit_unassigned', note: reason || m.note || '',
    }, user);
    // Пометка — с условием «не прикреплено и не отменено»: иначе 409, и транзакция
    // откатит изъятие.
    const mark = db.prepare(`UPDATE cash_movements SET cancelled_by_movement_id = ?
                              WHERE id = ? AND attached_deposit_id IS NULL AND cancelled_by_movement_id IS NULL`)
      .run(movement.id, m.id);
    if (mark.changes !== 1) throw new RpcError(ALREADY_CANCELLED, 409);
    return { movement, cancelled: db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(m.id) };
  })();
}

/** cash_deposits_unassigned {} — не прикреплённые и не отменённые депозиты без пациента, все смены, свежие сверху. */
export function cashDepositsUnassigned(db, _args, user) {
  requireRole(user, ACCEPT_ROLES);
  const rows = db.prepare(`
    SELECT m.id, m.shift_id, m.amount, m.currency, m.note, m.created_at, m.created_by,
           COALESCE(u.full_name, u.username, '') AS author
      FROM cash_movements m LEFT JOIN users u ON u.id = m.created_by
     WHERE m.category_id = ? AND m.kind = 'in' AND m.attached_deposit_id IS NULL AND m.cancelled_by_movement_id IS NULL
     ORDER BY m.created_at DESC, m.id DESC LIMIT 300`).all(categoryIdByCode(db, 'deposit_unassigned'));
  return { rows };
}
