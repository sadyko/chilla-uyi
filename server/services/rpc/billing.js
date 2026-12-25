// Server-side billing RPCs. All money math (subtotals, balances, statuses)
// is computed here from DB rows — client-supplied amounts are never trusted.
// Both handlers run their DB work inside db.transaction(...)() for atomicity.

import { ensureOpenShift } from './cashier.js';   // SHIFT_AUTO_V2
import { invoiceStatusFor } from '../domain/money.js';
import { unitPriceFor } from '../domain/pricing.js';
import { hasAnyRole } from '../roles.js';
import { markCrmCame } from '../domain/crm-arrival.js';   // CRM_ARRIVAL_V1
import { today } from '../domain/day.js';
import { markVisitArrived } from '../domain/visit-arrival.js';   // VISIT_ARRIVED_V1
import { releaseReservationsOnPayment } from '../domain/reservation-release.js';   // RESERVED_PAID_IS_ARRIVAL_V1
import { issueQueueNumbers } from './queue.js';
import { parseRate, parseUsd, usdValue, splitDollarTender, leftoverForced } from '../../../public/js/shared/fx.js';   // USD_PAY_V1
import { isAccommodationLine, ACCOMMODATION_LABEL } from '../../../public/js/shared/accommodation-line.js';   // EASYMED_REVIEW clinical-inpatient-1
import { receiveDollarDeposit, depositBalance } from './deposits.js';   // USD_PAY_V1

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const CREATE_INVOICE_ROLES = ['admin', 'registrar', 'cashier'];
const PAYMENT_ROLES = ['admin', 'cashier'];
// DEPOSIT_REVENUE_V1 — 'wallet' — оплата с депозитного баланса пациента. Это
// НЕ приход денег: они пришли раньше, когда касса приняла депозит. Способ
// исключён из выручки и из итога смены (см. shared/payment-methods.js).
const PAYMENT_METHODS = ['cash', 'card', 'transfer', 'acquiring', 'wallet', 'usd'];   // CASHIER_DESIGN_V2 — эквайринг (Payme/Click terminal); USD_PAY_V1 — доллары

function requireRole(user, allowed) {
  // MULTI_ROLE_SERVER_V1 — extras count too, not the primary role alone.
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// USD_PAY_V1 — деньги, пришедшие долларами, возвращаются СУМАМИ из кассы:
// центов купюрами не отдать, а после сдачи сумами «вернуть доллары» неоднозначно.
// Строка возврата — наличные: она уменьшает сумовый ящик, доллары остаются.
function refundMethodFor(method) {
  return method === 'usd' ? 'cash' : method;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

// DEP_REFUND_STATUS_V1 — счёт депозита (DEP-…) — документ денег, которые касса уже
// взяла (accept_deposit, cash_deposit, остаток долларов). Оплачивать его второй раз
// нечего: деньги, принятые по нему кассой, считались бы выручкой, а баланс депозита
// не вырос бы. Старые версии после возврата оставляли такой счёт 'unpaid'/'partial',
// и он висел в «Приёме оплат» как долг — поэтому отказ по самой связи с депозитом,
// а не по статусу.
const DEPOSIT_INVOICE_NOT_PAYABLE =
  'Это счёт депозита — оплату по нему не принимают. Депозит вносят через «Внести» → «Депозит пациента».';
function refuseDepositInvoice(db, invoiceId) {
  if (db.prepare('SELECT 1 FROM patient_deposits WHERE invoice_id = ? LIMIT 1').get(invoiceId)) {
    throw new RpcError(DEPOSIT_INVOICE_NOT_PAYABLE, 400);
  }
}

// INV-<2-digit year>-<5-digit seq>, seq scoped to the current year via a
// dedicated per-year counter table (invoice_counters). This is monotonic
// even if invoices are later deleted or a number is otherwise skipped —
// unlike COUNT(*)+1, which would reuse a number after a deletion.
//
// DOC_NUMBER_LOCAL_YEAR_V1 — год КЛИНИКИ ('localtime', как в domain/day.js), а не
// UTC: иначе с 00:00 до 05:00 1 января (UTC+5) счёт получал прошлогодний INV-ГГ.
export function nextInvoiceNumber(db) {
  const year4 = db.prepare("SELECT strftime('%Y','now','localtime') AS y").get().y; // e.g. '2026'
  const yy = year4.slice(-2);
  db.prepare('INSERT INTO invoice_counters (year, next_seq) VALUES (?, 1) ON CONFLICT(year) DO NOTHING').run(year4);
  const seq = db.prepare('SELECT next_seq FROM invoice_counters WHERE year = ?').get(year4).next_seq;
  db.prepare('UPDATE invoice_counters SET next_seq = next_seq + 1 WHERE year = ?').run(year4);
  return `INV-${yy}-${String(seq).padStart(5, '0')}`;
}

export function createInvoiceForVisit(db, args, user) {
  requireRole(user, CREATE_INVOICE_ROLES);

  const visitId = args && args.visit_id;
  if (!isPositiveInt(visitId)) {
    throw new RpcError('visit_id must be a positive integer.', 400);
  }
  const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId);
  if (!visit) {
    throw new RpcError('visit not found.', 400);
  }

  const ids = args && args.visit_service_ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isPositiveInt)) {
    throw new RpcError('No services selected: visit_service_ids must be a non-empty array of integers.', 400);
  }
  if (new Set(ids).size !== ids.length) {
    throw new RpcError('visit_service_ids contains duplicates.', 400);
  }

  const run = db.transaction(() => {
    const rows = [];
    for (const id of ids) {
      const row = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(id);
      if (!row) {
        throw new RpcError(`visit_service ${id} not found.`, 400);
      }
      if (row.visit_id !== visitId) {
        throw new RpcError(`visit_service ${id} belongs to another visit (visit mismatch).`, 400);
      }
      if (row.invoice_item_id !== null) {
        throw new RpcError(`visit_service ${id} is already invoiced.`, 400);
      }
      rows.push(row);
    }

    // The CATALOG is authoritative for a real service or a dispensed product —
    // never the client-supplied unit_price — except that a performing doctor
    // with their own price for that service overrides the catalog
    // (DOCTOR_OWN_PRICE_V1, see domain/pricing.js). A line with neither a
    // service nor a product (ad-hoc) keeps its stored price.
    const getService = db.prepare('SELECT price, name FROM services WHERE id = ?');
    const getProduct = db.prepare('SELECT sale_price, name FROM products WHERE id = ?');
    const priced = rows.map((row) => {
      let unit = row.unit_price;
      let svcName = null;
      if (row.service_id != null) {
        const svc = getService.get(row.service_id);
        if (!svc) {
          throw new RpcError(`service ${row.service_id} not found`, 400);
        }
        unit = unitPriceFor(db, {
          doctorId: row.doctor_id,
          serviceId: row.service_id,
          catalogPrice: svc.price,
        });
        svcName = svc.name;
      } else if (row.clinic_item_id != null) {
        const prod = getProduct.get(row.clinic_item_id);
        if (!prod) {
          throw new RpcError(`product ${row.clinic_item_id} not found`, 400);
        }
        unit = prod.sale_price;
        svcName = prod.name;
      }
      const qty = row.quantity;
      if (!(Number.isFinite(qty) && qty > 0)) {
        throw new RpcError(`invalid quantity on visit_service ${row.id}`, 400);
      }
      const line = round2(unit * qty);
      return { row, unit, qty, line, svcName };
    });

    const subtotal = round2(priced.reduce((sum, p) => sum + p.line, 0));
    // WIZARD_DISCOUNT_V1 — optional booking-time discount (loyalty % / promo
    // code, computed by the visit wizard). Clamped to [0, subtotal] so a
    // client can never produce a negative invoice.
    const discountRaw = (args && args.discount_amount !== undefined) ? args.discount_amount : 0;
    if (!(typeof discountRaw === 'number' && Number.isFinite(discountRaw) && discountRaw >= 0)) {
      throw new RpcError('discount_amount must be a non-negative number.', 400);
    }
    const discount = round2(Math.min(discountRaw, subtotal));
    const total = round2(subtotal - discount);
    const invoiceNumber = nextInvoiceNumber(db);
    // A zero-balance invoice (all-free services or 100% discount) has nothing
    // to collect: mark it paid at creation so it doesn't get stuck 'unpaid'
    // forever (record_payment refuses payments against a balance <= 0).
    // Nothing paid yet, so this is the same ladder as everywhere else.
    const status = invoiceStatusFor(total, 0);

    // COVERAGE_SPLIT_V1 — кому выставлен счёт. null / отсутствует — пациенту
    // (обычный случай, касса принимает деньги). Иначе — id организации или
    // страховой из payers: визит делится на два счёта, и по этому полю касса
    // отличает «взять с пациента» от «выставлено контрагенту».
    const payerRaw = (args && args.payer_id !== undefined && args.payer_id !== null) ? args.payer_id : null;
    if (payerRaw !== null) {
      if (!isPositiveInt(payerRaw)) {
        throw new RpcError('payer_id must be a positive integer.', 400);
      }
      const payer = db.prepare('SELECT id, active FROM payers WHERE id = ?').get(payerRaw);
      if (!payer) {
        throw new RpcError(`payer ${payerRaw} not found.`, 400);
      }
      if (!payer.active) {
        throw new RpcError(`payer ${payerRaw} is inactive.`, 400);
      }
    }

    const insertInvoice = db.prepare(`
      INSERT INTO invoices
        (invoice_number, visit_id, patient_id, branch_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, paid_at, payer_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `);
    const info = insertInvoice.run(
      invoiceNumber,
      visitId,
      visit.patient_id,
      visit.branch_id,
      subtotal,
      discount,
      total,
      status,
      user.id,
      status === 'paid' ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n : null,
      payerRaw
    );
    const invoiceId = info.lastInsertRowid;

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const linkVisitService = db.prepare('UPDATE visit_services SET invoice_item_id = ? WHERE id = ?');
    const syncVisitService = db.prepare('UPDATE visit_services SET unit_price = ?, total = ? WHERE id = ?');

    for (const { row, unit, qty, line, svcName } of priced) {
      const description = svcName || '';
      const itemInfo = insertItem.run(invoiceId, row.service_id, description, qty, unit, line);
      linkVisitService.run(itemInfo.lastInsertRowid, row.id);
      // Keep the visit line consistent with what was actually billed.
      syncVisitService.run(unit, line, row.id);
    }

    // FREE_SERVICE_V1 — счёт на ноль (бесплатная услуга или скидка 100%) выше
    // уже помечен 'paid': платить нечего. Но строки визита оставались в 'added'
    // — «номер выдан, счёт не оплачен», — потому что в 'queued' их переводит
    // ТОЛЬКО оплата (record_payment / split / debt), а оплаты здесь никогда не
    // будет: record_payment отказывает при остатке <= 0. В итоге бесплатная
    // консультация висела в очереди как «ожидает оплату» вечно, и снять её
    // оттуда было нечем. Ноль в счёте = расчёт закрыт, значит и очередь обычная.
    //
    // COVERAGE_QUEUED_V1 — счёт ПЛАТЕЛЬЩИКА закрывается тем же правилом, и по
    // той же причине: оплаты в кассе по нему не будет никогда.
    //
    // Счета с payer_id намеренно исключены из «Приёма оплат» (cashierInvoices,
    // `payer_id IS NULL`): наличных по ним не берут, расчёт идёт по акту и
    // договору. Но перевод строки в 'queued' висел на оплате — и услуга по
    // страховке или корпоративу оставалась в 'added' навсегда. Для лаборатории
    // это значит «ожидает оплату»: в «Забор» такая строка не попадает
    // (laboratory.js фильтрует по status === 'queued'), и пациент, который
    // пришёл сдавать кровь, для лаборанта просто не существует. Ровно это и
    // видели сегодня с корпоративным пациентом.
    //
    // Для клиники счёт контрагенту — это разрешение оказать услугу, а не
    // ожидание денег у окошка. Значит очередь у неё обычная, как у оплаченной.
    if (total === 0 || payerRaw != null) {
      db.prepare(`
        UPDATE visit_services
        SET status = 'queued'
        WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
          AND status NOT IN ('in_progress', 'completed', 'reserved')
      `).run(invoiceId);
    }

    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);

    // CRM_ARRIVAL_PATHS_V1 — счёт, который НЕ ждёт денег у окошка (бесплатная
    // услуга или счёт плательщику), это сразу и признак прихода: услуги уже
    // освободили в очередь, пациента уже принимают. Платежей по такому счёту не
    // будет никогда, значит record_payment не позовут, и раньше карточку
    // оператора не двигало ничто — 36 застрявших лидов из 88.
    //
    // Но ТОЛЬКО если день визита уже наступил. Счёт выписывается и при брони, за
    // сутки-двое вперёд: закрыть лид тогда значило бы показать оператору
    // «Пришёл» у человека, которого ещё два дня не будет.
    if (total === 0 || payerRaw != null) {
      const vday = db.prepare('SELECT substr(visit_date,1,10) d FROM visits WHERE id = ?').get(invoice.visit_id || 0);
      if (vday && vday.d && vday.d <= today(db)) crmArrived(db, invoice);
    }

    const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(invoiceId);
    return { invoice, items };
  });

  return run();
}

// CRM_ARRIVAL_PATHS_V1 — одно правило «клиника узнала, что пациент на месте».
//
// Было написано ровно в одном месте — в record_payment, — и три других способа
// рассчитаться его не звали. На боевой базе так застряло 88 лидов в живых
// статусах при оплаченном счёте; разбор дал три дыры:
//
//   36 — БЕСПЛАТНАЯ услуга: счёт на ноль платежей не порождает вовсе, значит
//        record_payment не зовётся никогда и карточку не двигало ничто;
//    1 — оплата несколькими способами (record_payment_split);
//    0 — «оставить как долг» (дыра та же, просто пока не выстрелила).
//
// Остальные 44 — лиды на БУДУЩИЙ день, и они стоят правильно: оплата сегодняшнего
// анализа не отменяет консультацию, записанную на месяц вперёд.
//
// День берём у ВИЗИТА счёта, а не «сегодня»: доплата за вчерашний визит
// закрывает вчерашний лид и не трогает запись на будущее. Счёт стационара
// визита не имеет — там прихода в этом смысле нет, и правило молчит.
function crmArrived(db, invoice) {
  if (!invoice || !invoice.visit_id) return 0;
  const row = db.prepare('SELECT substr(visit_date,1,10) d FROM visits WHERE id = ?').get(invoice.visit_id);
  if (!row || !row.d) return 0;
  // VISIT_ARRIVED_V1 — тот же приход, но со стороны визита. Раньше статус визита
  // не ставил никто, кроме человека руками, и вся база стояла в 'scheduled'.
  markVisitArrived(db, invoice.visit_id);
  return markCrmCame(db, invoice.patient_id, row.d);
}

export function recordPayment(db, args, user) {
  requireRole(user, PAYMENT_ROLES);

  // USD_PAY_V1 — у долларов своя арифметика (курс, сдача, депозит), и живёт она
  // в ОДНОМ месте — record_payment_split. Одиночная оплата долларами — та же
  // раздельная оплата из одной строки.
  if (args && args.method === 'usd') {
    return recordPaymentSplit(db, { invoice_id: args.invoice_id, tenders: [{
      method: 'usd', usd: args.usd, rate: args.rate, leftover: args.leftover, notes: args.notes }],
      expected_balance: args.expected_balance }, user);
  }

  const amount = args && args.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new RpcError('amount must be a positive number.', 400);
  }
  // Round exactly once and use this single value everywhere (the balance
  // check, the credited paid_amount, and the stored payments row) so the
  // ledger invariant sum(payments) === invoices.paid_amount always holds,
  // even for sub-cent input amounts.
  const amt = round2(amount);
  if (!(Number.isFinite(amt) && amt > 0)) {
    throw new RpcError('amount must be a positive number.', 400);
  }
  const method = args && args.method !== undefined ? args.method : 'cash';
  if (!PAYMENT_METHODS.includes(method)) {
    throw new RpcError(`unknown method: ${method}`, 400);
  }

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('invoice_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) {
      throw new RpcError('invoice not found.', 400);
    }
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw new RpcError(`invoice is ${invoice.status}.`, 400);
    }
    refuseDepositInvoice(db, invoiceId);   // DEP_REFUND_STATUS_V1

    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) {
      throw new RpcError('invoice already paid (balance due is 0).', 400);
    }
    if (amt > balance) {
      throw new RpcError(`amount exceeds balance due (${balance})`, 400);
    }

    // WALLET_PAY_V1 — «Кошелёк»: платим депозитом, который пациент внёс раньше.
    //
    // У этого способа две обязанности, которых нет у наличных: списать сумму с
    // баланса и не дать списать больше, чем на балансе есть. Всё в ЭТОЙ же
    // транзакции — иначе можно получить платёж без списания (кошелёк стал бы
    // бездонным) или списание без платежа (деньги пациента исчезли бы).
    //
    // Баланс считается так же, как в rpc/deposits.js: принято − потрачено −
    // возвращённое. Одна формула на всю систему, иначе касса и карточка
    // пациента показывали бы разные суммы.
    if (method === 'wallet') {
      const rows = db.prepare('SELECT amount, refund_amount, status FROM patient_deposits WHERE patient_id = ?')
        .all(invoice.patient_id);
      let wallet = 0;
      for (const d of rows) {
        if (d.status === 'received') wallet += Number(d.amount || 0);
        else if (d.status === 'refunded') wallet += Number(d.amount || 0) - Number(d.refund_amount || 0);
        else if (d.status === 'spent') wallet -= Number(d.amount || 0);
      }
      wallet = round2(Math.max(0, wallet));
      if (wallet <= 0) {
        throw new RpcError('На кошельке пациента нет средств.', 400);
      }
      if (amt > wallet) {
        throw new RpcError('На кошельке только ' + wallet + ' — списать больше нельзя.', 400);
      }
      db.prepare(`
        INSERT INTO patient_deposits (patient_id, branch_id, amount, method, status, notes, created_by, created_by_name)
        VALUES (?, ?, ?, 'wallet', 'spent', ?, ?, ?)`)
        .run(invoice.patient_id, invoice.branch_id || null, amt, 'spend:' + invoiceId,
             user.id, String(user.full_name || user.username || ''));
    }

    const newPaid = round2(invoice.paid_amount + amt);
    const status = invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);

    // Stamp shift_id from the paying cashier's own OPEN shift only — never
    // from any client-supplied field (args.shift_id is ignored entirely).
    // SHIFT_AUTO_V2 — первый платёж дня сам открывает смену (нулевой остаток).
    const shiftId = ensureOpenShift(db, user).id;

    // ACQ_PROVIDER_V1 — необязательная пометка (провайдер эквайринга и т.п.);
    // произвольная строка, обрезается до 200 символов, деньги не трогает.
    const payNotes = typeof (args && args.notes) === 'string' ? args.notes.slice(0, 200) : '';
    db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(invoiceId, amt, method, user.id, shiftId, payNotes);

    if (status === 'paid') {
      db.prepare(`
        UPDATE invoices
        SET paid_amount = ?, status = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
        WHERE id = ?
      `).run(newPaid, status, invoiceId);
    } else {
      db.prepare(`
        UPDATE invoices
        SET paid_amount = ?, status = ?
        WHERE id = ?
      `).run(newPaid, status, invoiceId);
    }

    // RESERVED_PAID_IS_ARRIVAL_V1 — деньги у окошка означают, что пациент
    // здесь. Бронь на сегодня (или на уже прошедший день) снимается ДО
    // перевода в очередь: строка становится 'added', и UPDATE ниже поднимает
    // её до 'queued' вместе с остальными строками оплаченного счёта.
    // Бронь на будущий день это не трогает — предоплатить можно, а стоять в
    // сегодняшней очереди за три дня вперёд нельзя.
    releaseReservationsOnPayment(db, invoiceId, user, issueQueueNumbers);

    db.prepare(`
      UPDATE visit_services
      SET status = 'queued'
      WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
        AND status NOT IN ('in_progress', 'completed', 'reserved')
    `).run(invoiceId);

    crmArrived(db, invoice);

    return { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) };
  });

  return run();
}

// SPLIT_PAY_V1 — оплата одного счёта несколькими способами за один приём
// (например: часть наличными, часть картой/эквайрингом). Все части проводятся
// в ОДНОЙ транзакции по тем же правилам, что record_payment: сумма частей не
// может превысить остаток счёта, каждая часть становится отдельной строкой
// payments (итоги смены по способам считаются как обычно).
export function recordPaymentSplit(db, args, user) {
  requireRole(user, PAYMENT_ROLES);

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('invoice_id must be a positive integer.', 400);
  }
  const raw = args && args.tenders;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 5) {
    throw new RpcError('tenders must be a non-empty array (max 5).', 400);
  }
  const tenders = raw.map((t, i) => {
    const method = t && t.method !== undefined ? t.method : 'cash';
    if (!PAYMENT_METHODS.includes(method)) {
      throw new RpcError(`tender ${i + 1}: unknown method: ${method}`, 400);
    }
    const notes = typeof (t && t.notes) === 'string' ? t.notes.slice(0, 200) : '';
    // USD_PAY_V1 — у долларов сумма в сумах НЕ принимается от клиента: её
    // считает сервер из долларов и курса.
    if (method === 'usd') {
      const usd = parseUsd(t.usd);
      if (usd === null) throw new RpcError(`tender ${i + 1}: сумма в долларах — целое число от 1 до 100 000.`, 400);
      const rate = parseRate(t.rate);
      if (rate === null) throw new RpcError(`tender ${i + 1}: курс — число от 1 000 до 100 000.`, 400);
      const leftover = t.leftover === 'change' || t.leftover === 'deposit' ? t.leftover : null;
      return { method, usd, rate, leftover, amt: usdValue(usd, rate), notes };
    }
    const amount = t && t.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new RpcError(`tender ${i + 1}: amount must be a positive number.`, 400);
    }
    return { amt: round2(amount), method, notes };
  });
  if (tenders.filter((t) => t.method === 'usd').length > 1) {
    throw new RpcError('Доллары — не больше одной строки в оплате.', 400);
  }
  // USD_PAY_V1 — остаток, который видело окно оплаты. Присылается с долларами:
  // сдачу кассир отдаёт по ЕГО расчёту, и если счёт за это время изменился
  // (услугу заменили, добавили строку), расчёт уже не тот. Не прислали — как раньше.
  const expectedRaw = args && args.expected_balance;
  const hasExpected = expectedRaw !== undefined && expectedRaw !== null;
  const expectedBalance = hasExpected ? Number(expectedRaw) : null;
  if (hasExpected && (typeof expectedRaw === 'boolean' || !Number.isFinite(expectedBalance))) {
    throw new RpcError('expected_balance must be a number.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) throw new RpcError('invoice not found.', 400);
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw new RpcError(`invoice is ${invoice.status}.`, 400);
    }
    refuseDepositInvoice(db, invoiceId);   // DEP_REFUND_STATUS_V1
    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) throw new RpcError('invoice already paid (balance due is 0).', 400);
    if (hasExpected && Math.abs(balance - expectedBalance) >= 0.01) {
      throw new RpcError('Счёт изменился — откройте окно оплаты заново.', 409);
    }
    // USD_PAY_V1 — переплатить можно только долларами: лишнее уходит сдачей
    // сумами или на депозит. Остальные способы, как и раньше, — не больше остатка.
    const usdT = tenders.find((t) => t.method === 'usd') || null;
    const otherSum = round2(tenders.filter((t) => t !== usdT).reduce((s2, t) => s2 + t.amt, 0));
    if (otherSum > balance) {
      throw new RpcError(`amount exceeds balance due (${balance})`, 400);
    }
    let usdSplit = null;
    if (usdT) {
      usdSplit = splitDollarTender({ usd: usdT.usd, rate: usdT.rate, due: round2(balance - otherSum) });
      if (usdSplit.credited <= 0) {
        throw new RpcError('Счёт уже закрыт другими способами — доллары здесь не нужны.', 400);
      }
      // Остаток меньше 1 сума (счёт с дробной суммой) — это сдача, выбор не нужен и
      // депозит на копейки не заводится, что бы ни прислал клиент.
      // То же, если доллары депозита округляются до $0.00 (остаток в считанные сумы):
      // счёт DEP с платежом $0 не нужен.
      if (leftoverForced(usdSplit)) usdT.leftover = 'change';   // то же правило читает окно оплаты (fx.js payPlan)
      if (usdSplit.excess > 0 && !usdT.leftover) {
        throw new RpcError('Доллары дают больше остатка: выберите «Сдача сумами» или «На депозит пациента».', 400);
      }
      if (usdSplit.excess > 0 && usdT.leftover === 'deposit' && !invoice.patient_id) {
        throw new RpcError('У счёта нет пациента — положить остаток на депозит нельзя.', 400);
      }
      usdT.amt = usdSplit.credited;
    }
    const credited = round2(otherSum + (usdT ? usdT.amt : 0));

    // WALLET_PAY_V1 — кошелёк в раздельной оплате списывается так же, как в
    // обычной. Без этого «часть кошельком, часть наличными» — а это и есть его
    // главный случай — записывало бы платёж, не трогая баланс: кошелёк стал бы
    // бездонным. Проверяем СУММУ всех кошельковых частей разом: два тендера по
    // половине баланса каждый порознь прошли бы, а вместе превысили бы его.
    const walletPart = round2(tenders.filter((t) => t.method === 'wallet').reduce((s2, t) => s2 + t.amt, 0));
    if (walletPart > 0) {
      const rows = db.prepare('SELECT amount, refund_amount, status FROM patient_deposits WHERE patient_id = ?')
        .all(invoice.patient_id);
      let wallet = 0;
      for (const d of rows) {
        if (d.status === 'received') wallet += Number(d.amount || 0);
        else if (d.status === 'refunded') wallet += Number(d.amount || 0) - Number(d.refund_amount || 0);
        else if (d.status === 'spent') wallet -= Number(d.amount || 0);
      }
      wallet = round2(Math.max(0, wallet));
      if (wallet <= 0) throw new RpcError('На кошельке пациента нет средств.', 400);
      if (walletPart > wallet) {
        throw new RpcError('На кошельке только ' + wallet + ' — списать больше нельзя.', 400);
      }
      db.prepare(`
        INSERT INTO patient_deposits (patient_id, branch_id, amount, method, status, notes, created_by, created_by_name)
        VALUES (?, ?, ?, 'wallet', 'spent', ?, ?, ?)`)
        .run(invoice.patient_id, invoice.branch_id || null, walletPart, 'spend:' + invoiceId,
             user.id, String(user.full_name || user.username || ''));
    }

    const shiftId = ensureOpenShift(db, user).id;
    const insertPay = db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, usd_amount, fx_rate, change_uzs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const t of tenders) {
      if (t !== usdT) { insertPay.run(invoiceId, t.amt, t.method, user.id, shiftId, t.notes, null, null, 0); continue; }
      const toDeposit = usdSplit.excess > 0 && usdT.leftover === 'deposit';
      const change = usdSplit.excess > 0 && usdT.leftover === 'change' ? usdSplit.excess : 0;
      insertPay.run(invoiceId, t.amt, 'usd', user.id, shiftId, t.notes,
        toDeposit ? usdSplit.usdToBill : usdT.usd, usdT.rate, change);
    }
    if (usdT && usdSplit.excess > 0 && usdT.leftover === 'deposit') {
      receiveDollarDeposit(db, {
        patientId: invoice.patient_id, branchId: invoice.branch_id || null,
        amount: usdSplit.excess, usd: usdSplit.usdToDeposit, rate: usdT.rate,
        note: 'Остаток оплаты в $ по счёту ' + (invoice.invoice_number || ('#' + invoice.id)),
      }, user, shiftId);
    }

    const newPaid = round2(invoice.paid_amount + credited);
    const status = invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);
    if (status === 'paid') {
      db.prepare(`UPDATE invoices SET paid_amount = ?, status = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
        .run(newPaid, status, invoiceId);
    } else {
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?').run(newPaid, status, invoiceId);
    }

    // RESERVED_PAID_IS_ARRIVAL_V1 — деньги у окошка означают, что пациент
    // здесь. Бронь на сегодня (или на уже прошедший день) снимается ДО
    // перевода в очередь: строка становится 'added', и UPDATE ниже поднимает
    // её до 'queued' вместе с остальными строками оплаченного счёта.
    // Бронь на будущий день это не трогает — предоплатить можно, а стоять в
    // сегодняшней очереди за три дня вперёд нельзя.
    releaseReservationsOnPayment(db, invoiceId, user, issueQueueNumbers);

    db.prepare(`
      UPDATE visit_services
      SET status = 'queued'
      WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
        AND status NOT IN ('in_progress', 'completed', 'reserved')
    `).run(invoiceId);

    // CRM_ARRIVAL_PATHS_V1 — часть наличными, часть картой: человек всё равно
    // стоит у окошка.
    crmArrived(db, invoice);

    return {
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
      // Доллары делятся между счётом и депозитом только при депозите; при сдаче
      // все доллары — в счёте (так же записаны строки платежей).
      usd: usdT ? {
        ...usdSplit,
        usdToBill: usdSplit.excess > 0 && usdT.leftover === 'deposit' ? usdSplit.usdToBill : usdT.usd,
        usdToDeposit: usdSplit.excess > 0 && usdT.leftover === 'deposit' ? usdSplit.usdToDeposit : 0,
        leftover: usdSplit.excess > 0 ? usdT.leftover : null,
      } : null,
    };
  });

  return run();
}

// DEBT_BTN_V1 — «Оставить как долг»: кассир фиксирует, что пациент заплатит
// позже. Счёт переводится в статус debt (частичная оплата, если была, уже
// записана обычными платежами), а услуги счёта освобождаются в очередь —
// врач/лаборатория/процедуры видят их и работают, не дожидаясь полной оплаты.
export function markInvoiceDebt(db, args, user) {
  requireRole(user, PAYMENT_ROLES);

  const invoiceId = args && args.invoice_id;
  if (!isPositiveInt(invoiceId)) {
    throw new RpcError('invoice_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    if (!invoice) throw new RpcError('invoice not found.', 400);
    if (invoice.status === 'void' || invoice.status === 'refunded') {
      throw new RpcError(`invoice is ${invoice.status}.`, 400);
    }
    const balance = round2(invoice.total_amount - invoice.paid_amount);
    if (balance <= 0) throw new RpcError('invoice already paid (balance due is 0).', 400);

    db.prepare("UPDATE invoices SET status = 'debt' WHERE id = ?").run(invoiceId);
    // RESERVED_PAID_IS_ARRIVAL_V1 — долг освобождает бронь так же, как деньги.
    // «В долг» значит «пропустите, заплатит позже»: пациент стоит у окошка,
    // и единственное отличие от оплаты — что денег в кассе ещё нет. Без этого
    // забронированный пациент, которого пустили в долг, оставался бронью
    // навсегда: оплаты по этому счёту сегодня уже не будет, а значит и
    // оживить её было бы нечему. Порядок как в оплате: сперва оживляем бронь
    // (строка становится 'added'), следом общий UPDATE поднимает её в очередь.
    releaseReservationsOnPayment(db, invoiceId, user, issueQueueNumbers);
    db.prepare(`
      UPDATE visit_services
      SET status = 'queued'
      WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
        AND status NOT IN ('in_progress', 'completed', 'reserved')
    `).run(invoiceId);

    // CRM_ARRIVAL_PATHS_V1 — услуги освободили в очередь, значит пациент у
    // окошка и его уже принимают; деньги он донесёт позже.
    crmArrived(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId));

    return { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) };
  });

  return run();
}

// SVC_UNPAID_REMOVE_V1 — remove a service line AND repair its invoice in one
// atomic action (patient card «Услуги» trash button). Allowed only while no
// money has moved: an unpaid invoice shrinks by the line (discount re-clamped),
// an emptied invoice is deleted outright; paid/partial/debt bills refuse.
// An un-invoiced line simply deletes.
// SVC_UNPAID_REMOVE_AT_DESK_V1 — кассир тоже убирает строку.
//
// Список услуг часто правят у окошка: пациент отказывается от одной-двух
// позиций уже перед оплатой. Без этого права у кассира оставался худший
// обходной путь — ОТМЕНИТЬ ВЕСЬ СЧЁТ и просить регистратуру собрать его
// заново, с новым номером и потерей талонов очереди.
//
// Расширение прав здесь меньше, чем кажется: отмена всего счёта (voidInvoice)
// кассиру УЖЕ разрешена, и она строго мощнее удаления одной строки. Запрещать
// меньшее, разрешая большее, — не осторожность, а неудобство без выигрыша.
//
// Все защиты ниже остаются: оплаченный хоть на сум счёт и уже оказанная услуга
// не трогаются никем, независимо от роли.
const REMOVE_SERVICE_ROLES = ['admin', 'registrar', 'cashier'];

// UNPAID_RECOMPUTE_V1 — «Убрать» / «Заменить» пересчитали неоплаченный счёт.
// Итог упал до нуля (скидка покрыла оставшееся) — платить нечего, и это тот же
// случай, что новый счёт на ноль в create_invoice_for_visit (FREE_SERVICE_V1):
// счёт закрыт, строки в очереди, пациент пришёл. Иначе счёт оставался 'unpaid'
// на ноль: record_payment и mark_invoice_debt отказывают («balance due is 0»),
// «Приём оплат» его не показывает (total_amount > 0), а оставшиеся услуги вечно
// «ожидают оплату». Вызывается внутри транзакции вызывающего.
function settleIfNothingDue(db, invoiceId) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  const status = invoiceStatusFor(inv.total_amount, inv.paid_amount, inv.status);
  if (status !== 'paid') return inv;
  db.prepare(`UPDATE invoices SET status = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
    .run(status, invoiceId);
  db.prepare(`
    UPDATE visit_services
    SET status = 'queued'
    WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)
      AND status NOT IN ('in_progress', 'completed', 'reserved')
  `).run(invoiceId);
  // Приход — только если день визита наступил (как в create_invoice_for_visit).
  const vday = db.prepare('SELECT substr(visit_date,1,10) d FROM visits WHERE id = ?').get(inv.visit_id || 0);
  if (vday && vday.d && vday.d <= today(db)) crmArrived(db, inv);
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
}

export function removeUnpaidService(db, args, user) {
  requireRole(user, REMOVE_SERVICE_ROLES);

  const vsId = args && args.visit_service_id;
  if (!isPositiveInt(vsId)) {
    throw new RpcError('visit_service_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('service line not found.', 400);
    if (vs.status === 'in_progress' || vs.status === 'completed') {
      throw new RpcError('услуга уже оказывается/оказана — удалить нельзя.', 400);
    }

    // FK order: visit_services.invoice_item_id references invoice_items, so
    // the service LINE is deleted first, then its invoice item, then (if
    // emptied) the invoice itself. Guards run before anything is touched.
    const item = vs.invoice_item_id != null
      ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id)
      : null;
    const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
    if (item && !inv) throw new RpcError('invoice not found.', 500);
    if (inv && (inv.paid_amount > 0 || inv.status !== 'unpaid')) {
      throw new RpcError('счёт уже ' + (inv.paid_amount > 0 ? 'оплачен (частично)' : inv.status) + ' — сначала отмените его в кассе.', 400);
    }

    // UNPAID_PRODUCT_LINE_V1 — выданный товар списан со склада ещё при выдаче
    // (dispense_item). Убирая строку, возвращаем его зеркально void_dispense
    // (inventory.js) и void_invoice: plus on_hand и след 'void' в stock_movements —
    // иначе товар пропадал бы бесследно: не в счёте, не на полке.
    if (vs.clinic_item_id != null) {
      db.prepare(`UPDATE products
                     SET on_hand = on_hand + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                   WHERE id = ?`).run(vs.quantity, vs.clinic_item_id);
      db.prepare(`INSERT INTO stock_movements (product_id, kind, qty, reference_type, reference_id, created_by)
                  VALUES (?, 'void', ?, 'visit', ?, ?)`)
        .run(vs.clinic_item_id, vs.quantity, vs.id, user.id);
    }

    db.prepare('DELETE FROM visit_services WHERE id = ?').run(vsId);

    let invoiceDeleted = false;
    let invoice = null;
    if (item) {
      db.prepare('DELETE FROM invoice_items WHERE id = ?').run(item.id);
      const left = db.prepare('SELECT COALESCE(SUM(total), 0) s, COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id);
      if (left.n === 0) {
        db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
        invoiceDeleted = true;
      } else {
        const subtotal = round2(left.s);
        const discount = Math.min(round2(inv.discount_amount), subtotal);
        db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE id = ?')
          .run(subtotal, discount, round2(subtotal - discount), inv.id);
        invoice = settleIfNothingDue(db, inv.id);   // UNPAID_RECOMPUTE_V1
      }
    }
    return { removed: true, invoice_deleted: invoiceDeleted, invoice };
  });

  return run();
}

// SVC_CHANGE_V1 — замена услуги в строке визита, пока по счёту не было денег.
// Строка получает новую услугу и её цену (своя цена врача строки или каталог —
// unitPriceFor, как при выставлении); если строка уже в
// НЕОПЛАЧЕННОМ счёте — позиция счёта и итоги (subtotal/discount/total)
// пересчитываются в той же транзакции. Оплаченный/частично оплаченный счёт
// не трогаем — сначала возврат/отмена в кассе.
export function changeUnpaidService(db, args, user) {
  requireRole(user, REMOVE_SERVICE_ROLES);

  const vsId = args && args.visit_service_id;
  const newServiceId = args && args.new_service_id;
  if (!isPositiveInt(vsId)) throw new RpcError('visit_service_id must be a positive integer.', 400);
  if (!isPositiveInt(newServiceId)) throw new RpcError('new_service_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const vs = db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId);
    if (!vs) throw new RpcError('service line not found.', 400);
    if (vs.status === 'in_progress' || vs.status === 'completed') {
      throw new RpcError('услуга уже оказывается/оказана — заменить нельзя.', 400);
    }
    // UNPAID_PRODUCT_LINE_V1 — строка с выданным товаром: товар уже снят со склада.
    // «Заменить» сделало бы из неё услугу с тем же clinic_item_id, а товар остался бы
    // списанным. Путь здесь — «Убрать» (товар вернётся) и добавить услугу.
    if (vs.clinic_item_id != null) {
      throw new RpcError('Это товар со склада — его не заменяют услугой. Уберите строку (товар вернётся на склад) и добавьте услугу.', 400);
    }
    const svc = db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').get(newServiceId);
    if (!svc) throw new RpcError('новая услуга не найдена или неактивна.', 400);

    const item = vs.invoice_item_id != null
      ? db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(vs.invoice_item_id)
      : null;
    const inv = item ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id) : null;
    if (item && !inv) throw new RpcError('invoice not found.', 500);
    if (inv && (inv.paid_amount > 0 || inv.status !== 'unpaid')) {
      throw new RpcError('счёт уже ' + (inv.paid_amount > 0 ? 'оплачен (частично)' : inv.status) + ' — сначала отмените его в кассе.', 400);
    }

    // UNPAID_RECOMPUTE_V1 — цена та же, что дал бы create_invoice_for_visit: своя
    // цена врача строки, если она есть, иначе каталог (DOCTOR_OWN_PRICE_V1).
    const unit = unitPriceFor(db, { doctorId: vs.doctor_id, serviceId: newServiceId, catalogPrice: svc.price });
    const qty = vs.quantity || 1;
    const lineTotal = round2(unit * qty);
    db.prepare('UPDATE visit_services SET service_id = ?, unit_price = ?, total = ? WHERE id = ?')
      .run(newServiceId, unit, lineTotal, vsId);

    let invoice = null;
    if (item) {
      db.prepare('UPDATE invoice_items SET service_id = ?, description = ?, unit_price = ?, total = ? WHERE id = ?')
        .run(newServiceId, svc.name || '', unit, lineTotal, item.id);
      const sub = db.prepare('SELECT COALESCE(SUM(total), 0) s FROM invoice_items WHERE invoice_id = ?').get(inv.id).s;
      const subtotal = round2(sub);
      const discount = Math.min(round2(inv.discount_amount), subtotal);
      db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE id = ?')
        .run(subtotal, discount, round2(subtotal - discount), inv.id);
      invoice = settleIfNothingDue(db, inv.id);   // UNPAID_RECOMPUTE_V1
    }

    return { changed: true, line: db.prepare('SELECT * FROM visit_services WHERE id = ?').get(vsId), invoice };
  });

  return run();
}

// CASHIER_REFUND_V1 — возврат оплаты. Inserts a NEGATIVE payments row (so the
// sum(payments) === invoices.paid_amount invariant — and every shift-drawer and
// report SUM built on payments — stays honest automatically) and rolls the
// invoice's paid_amount/status back. Partial refunds allowed; the refundable
// amount is capped by BOTH the original payment (minus refunds already made
// against it, tagged REFUND#<id> in notes) and the invoice's current
// paid_amount, so repeated refunds can never drive anything below zero.
export function refundPayment(db, args, user) {
  requireRole(user, PAYMENT_ROLES);

  const paymentId = args && args.payment_id;
  if (!isPositiveInt(paymentId)) {
    throw new RpcError('payment_id must be a positive integer.', 400);
  }
  const reason = String((args && args.reason) || '').slice(0, 300);

  const run = db.transaction(() => {
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!p) {
      throw new RpcError('payment not found.', 400);
    }
    if (p.amount <= 0) {
      throw new RpcError('Это возврат — вернуть возврат нельзя.', 400);
    }
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(p.invoice_id);
    if (!invoice) {
      throw new RpcError('invoice not found.', 400);
    }

    // The tag must match on a BOUNDARY, not a bare prefix: `LIKE 'REFUND#1%'`
    // also matches REFUND#10 / REFUND#123, so refunds of other payments were
    // counted against this one and legitimate refunds got refused. A refund
    // note is either exactly the tag or the tag followed by ' — <reason>', so
    // those are the only two shapes to match.
    const tag = 'REFUND#' + p.id;
    const refunded = db.prepare(
      "SELECT COALESCE(SUM(-amount),0) s FROM payments WHERE amount < 0 AND (notes = ? OR notes LIKE ?)"
    ).get(tag, tag + ' %').s;
    const refundable = round2(Math.min(p.amount - refunded, invoice.paid_amount));
    if (refundable <= 0) {
      throw new RpcError('По этому платежу уже всё возвращено.', 400);
    }

    const rawAmt = args && args.amount !== undefined && args.amount !== null ? args.amount : refundable;
    if (typeof rawAmt !== 'number' || !Number.isFinite(rawAmt) || rawAmt <= 0) {
      throw new RpcError('amount must be a positive number.', 400);
    }
    const amt = round2(rawAmt);
    if (amt > refundable) {
      throw new RpcError(`Максимум к возврату по этому платежу: ${refundable}.`, 400);
    }

    // DEPOSIT_REFUND_CAP_V1 — счёт самого депозита: вернуть можно не больше, чем
    // ещё лежит на балансе пациента (как в refundDeposit). Деньги, уже
    // потраченные «Кошельком» на услуги, наличными второй раз не отдают.
    const depOfInvoice = db.prepare(
      "SELECT id FROM patient_deposits WHERE invoice_id = ? AND status IN ('received','refunded')").get(invoice.id);
    if (depOfInvoice) {
      const left = depositBalance(db, { patient_id: invoice.patient_id }, user).balance;
      if (amt > left) {
        throw new RpcError('Депозит уже потрачен: можно вернуть не больше ' + left + ' сум.', 400);
      }
    }

    // The refund lands in the REFUNDER's own open shift (a cash refund must
    // come out of the drawer that is open now, not the historical one).
    // SHIFT_AUTO_V2, same rule as record_payment: a refund as the first action
    // of the day OPENS the day's shift rather than falling back to shift_id
    // NULL — a NULL-shift refund is invisible to the X-report and to the
    // expected-drawer maths, so the till reconciles short with no explanation.
    const shiftId = ensureOpenShift(db, user).id;

    db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(invoice.id, -amt, refundMethodFor(p.method), user.id, shiftId,
      tag + (reason ? ' — ' + reason : ''));

    // WALLET_REFUND_V1 — возврат платежа «кошелёк» возвращает деньги НА КОШЕЛЁК.
    //
    // Наличные пациент получает из ящика, а кошельковый платёж наличных в кассу
    // не приносил: счёт был закрыт его собственным балансом. Отмена такого
    // платежа обязана отменить и списание — иначе деньги исчезают бесследно: со
    // счёта сняты, на баланс не вернулись, из ящика не выданы. Недостача при
    // этом не видна НИГДЕ, потому что кошелёк в ящик и не попадает (см.
    // NON_CASH_INFLOW), — узнать об этом можно было бы только от пациента.
    //
    // Пишем компенсирующую строку списания с ОТРИЦАТЕЛЬНОЙ суммой, а не строку
    // «принято»: balance считает spent со знаком минус (deposits.js
    // depositBalance), поэтому минус на минус даёт возврат к прежнему балансу.
    // Статус 'received' здесь был бы неправдой — кассир денег не принимал, и в
    // списке депозитов появилась бы несуществующая предоплата.
    //
    // Частичный возврат возвращает ровно свою часть: amt, а не всю оплату.
    if (p.method === 'wallet') {
      db.prepare(`INSERT INTO patient_deposits
                    (patient_id, branch_id, amount, method, status, notes, created_by, created_by_name)
                  VALUES (?, ?, ?, 'wallet', 'spent', ?, ?, ?)`)
        .run(invoice.patient_id, invoice.branch_id || null, -amt,
             'unspend:' + invoice.id + ' ' + tag,
             user.id, String(user.full_name || user.username || ''));
    }

    // WALLET_REFUND_V1 — возврат по счёту САМОГО ДЕПОЗИТА обычной кнопкой кассы.
    //
    // У депозита есть своя кнопка «Возврат» (refundDeposit), и она закрывает обе
    // стороны: пишет отрицательный платёж И гасит строку депозита. Но счёт
    // депозита виден и в «Приём оплат» как обычный счёт, а тамошний возврат знал
    // только про платежи — строка депозита оставалась 'received'. Баланс
    // пациента продолжал показывать деньги, которые ему уже отдали наличными.
    //
    // В живой базе так и вышло: DEP-26-00007 и DEP-26-00008 возвращены наличными
    // через этот путь и по сей день числятся принятыми.
    //
    // Зеркалим refundDeposit: статус 'refunded' и накопленная refund_amount.
    // Частичный возврат тоже даёт 'refunded' — баланс считается как
    // amount − refund_amount, и при статусе 'received' частичный возврат не
    // вычитался бы вовсе.
    const dep = db.prepare(
      "SELECT * FROM patient_deposits WHERE invoice_id = ? AND status IN ('received','refunded')").get(invoice.id);
    if (dep) {
      const already = Number(dep.refund_amount || 0);
      db.prepare(`UPDATE patient_deposits
                     SET status = 'refunded', refund_amount = ?,
                         closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                   WHERE id = ?`).run(round2(already + amt), dep.id);
    }

    const newPaid = round2(invoice.paid_amount - amt);
    // DEP_REFUND_STATUS_V1 — счёт депозита после возврата (полного или частичного) —
    // 'refunded', как и строка депозита выше и как refundDeposit. Общая лестница дала
    // бы 'unpaid'/'partial', то есть долг на деньгах, которые пациенту уже отдали.
    const status = dep ? 'refunded' : invoiceStatusFor(invoice.total_amount, newPaid, invoice.status);
    if (status === 'paid') {
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?').run(newPaid, status, invoice.id);
    } else {
      // No longer fully paid — clear paid_at so reports don't count it as settled.
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ?, paid_at = NULL WHERE id = ?').run(newPaid, status, invoice.id);
    }

    return { invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id) };
  });

  return run();
}

// BED_CONSOLE_V1 — счёт по госпитализации: выбранные небиллованные строки
// admission_services (услуги и товары) собираются в один invoice
// (admission_id, mig 040); строки получают invoice_item_id + status
// 'completed'. Цены авторитетны из каталога (services.price /
// products.sale_price), как в визитном биллинге.
export function createInvoiceForAdmission(db, args, user) {
  requireRole(user, CREATE_INVOICE_ROLES);

  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) throw new RpcError('admission_id must be a positive integer.', 400);
  const ids = args && args.admission_service_ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isPositiveInt)) {
    throw new RpcError('admission_service_ids must be a non-empty array of integers.', 400);
  }
  if (new Set(ids).size !== ids.length) throw new RpcError('admission_service_ids contains duplicates.', 400);
  // ADMISSION_PAYER_V1 — плательщик выбирается в момент «Сформировать счёт».
  // Передан явно — используем его; поле пропущено (undefined) — берём
  // плательщика поступления; передан null/'' — пациент (счёт уходит в кассу).
  const payerArgGiven = args && Object.prototype.hasOwnProperty.call(args, 'payer_id');
  let payerOverride = null;
  if (payerArgGiven && args.payer_id !== null && args.payer_id !== '') {
    payerOverride = args.payer_id;
    if (!isPositiveInt(payerOverride)) throw new RpcError('payer_id must be a positive integer.', 400);
  }

  const run = db.transaction(() => {
    const adm = db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId);
    if (!adm) throw new RpcError('admission not found.', 400);
    // Явно переданный плательщик (в т.ч. явный «пациент» = null) важнее
    // плательщика поступления; поле не передавали — наследуем поступление.
    const invoicePayerId = payerArgGiven ? payerOverride : (adm.payer_id || null);
    if (invoicePayerId !== null && !db.prepare('SELECT 1 FROM payers WHERE id = ? AND active = 1').get(invoicePayerId)) {
      throw new RpcError('payer not found.', 400);
    }

    const getService = db.prepare('SELECT price, name FROM services WHERE id = ?');
    const getProduct = db.prepare('SELECT sale_price, name FROM products WHERE id = ?');
    const priced = ids.map((id) => {
      const row = db.prepare('SELECT * FROM admission_services WHERE id = ?').get(id);
      if (!row) throw new RpcError(`admission_service ${id} not found.`, 400);
      if (row.admission_id !== admissionId) throw new RpcError(`admission_service ${id} belongs to another admission.`, 400);
      if (row.invoice_item_id !== null) throw new RpcError(`admission_service ${id} is already invoiced.`, 400);
      if (!row.billable) throw new RpcError('строка в учёте расходов — отметьте «В счёт», чтобы включить её в счёт пациента.', 400);
      let unit = row.unit_price, name = '';
      if (row.service_id != null) {
        const svc = getService.get(row.service_id);
        if (!svc) throw new RpcError(`service ${row.service_id} not found`, 400);
        // Same precedence as visit billing: the performing doctor's own price wins.
        unit = unitPriceFor(db, {
          doctorId: row.doctor_id,
          serviceId: row.service_id,
          catalogPrice: svc.price,
        });
        name = svc.name;
      } else if (row.clinic_item_id != null) {
        const prod = getProduct.get(row.clinic_item_id);
        if (!prod) throw new RpcError(`product ${row.clinic_item_id} not found`, 400);
        unit = prod.sale_price; name = prod.name;
      }
      const qty = row.quantity;
      if (!(Number.isFinite(qty) && qty > 0)) throw new RpcError(`invalid quantity on admission_service ${row.id}`, 400);
      // EASYMED_REVIEW clinical-inpatient-1 — строка проживания несёт итог СО
      // СКИДКОЙ в total, а в unit_price — ставку палаты до скидки
      // (bill_accommodation). Счёт считал её как unit_price × quantity, и
      // скидка, о которой договорились на карточке, пропадала: «К оплате
      // 600 000» превращалось в счёт на 1 200 000. Итог строки и есть цена.
      if (isAccommodationLine(row)) {
        const total = Number(row.total);
        if (!(Number.isFinite(total) && total >= 0)) throw new RpcError(`invalid total on admission_service ${row.id}`, 400);
        return { row, unit: round2(total / qty), qty, line: round2(total), name: ACCOMMODATION_LABEL };
      }
      return { row, unit, qty, line: round2(unit * qty), name };
    });

    const addSubtotal = round2(priced.reduce((s, p) => s + p.line, 0));

    // ADMISSION_PAYER_COVER_V1 — счёт плательщика ДОПИСЫВАЕТСЯ, а не плодится.
    //
    // Для стационара с коверером (страховая/госпрограмма/контрагент) услуги
    // добавляются автоматически по мере оказания. Если каждую списывать новым
    // счётом, у одной госпитализации их накопились бы десятки. Поэтому: есть
    // открытый (неоплаченный) счёт этого поступления на ЭТОГО плательщика —
    // дописываем позиции в него и пересчитываем итог; нет — создаём один.
    //
    // Пациентские счета (invoicePayerId = null) НЕ склеиваем: касса принимает
    // их по одному, и объединять раздельно сформированные счета нельзя.
    let invoiceId;
    const existing = invoicePayerId !== null
      ? db.prepare(`SELECT id, subtotal FROM invoices
                     WHERE admission_id = ? AND payer_id = ? AND paid_amount = 0
                       AND status <> 'void' ORDER BY id LIMIT 1`).get(admissionId, invoicePayerId)
      : null;
    if (existing) {
      invoiceId = existing.id;
    } else {
      const subtotal = addSubtotal;
      const invoiceNumber = nextInvoiceNumber(db);
      const status = invoiceStatusFor(subtotal, 0);
      // ADMISSION_PAYER_V1 — счёт стационара выставляется тому же плательщику,
      // что и поступление: коверер, выбранный при госпитализации, переносится
      // на счёт, а не теряется (как payer_id визита у амбулаторных счетов).
      const info = db.prepare(`
        INSERT INTO invoices (invoice_number, admission_id, patient_id, branch_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, paid_at, payer_id)
        VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?)
      `).run(invoiceNumber, admissionId, adm.patient_id, null, subtotal, subtotal, status, user.id,
        status === 'paid' ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n : null,
        invoicePayerId);
      invoiceId = info.lastInsertRowid;
    }

    const insertItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const { row, unit, qty, line, name } of priced) {
      const it = insertItem.run(invoiceId, row.service_id, name || '', qty, unit, line);
      db.prepare("UPDATE admission_services SET invoice_item_id = ?, status = 'completed' WHERE id = ?")
        .run(it.lastInsertRowid, row.id);
    }

    // Пересчитываем итог по фактическим позициям — верно и при дописывании, и
    // при создании (скидка стационарного счёта = 0).
    const total = round2(db.prepare('SELECT COALESCE(SUM(total),0) t FROM invoice_items WHERE invoice_id = ?').get(invoiceId).t);
    db.prepare('UPDATE invoices SET subtotal = ?, total_amount = ?, status = ? WHERE id = ?')
      .run(total, total, invoiceStatusFor(total, 0), invoiceId);

    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
    return { invoice, items: db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(invoiceId) };
  });
  return run();
}

// BED_CONSOLE_V3 — убрать строку госпитализации ИЗ СЧЁТА (обратное действие
// «Сформировать счёт»): позиция счёта удаляется, счёт пересчитывается (пустой
// счёт удаляется целиком), строка возвращается в Unbilled. Только пока по
// счёту не приняты деньги.
export function removeAdmissionLineFromInvoice(db, args, user) {
  requireRole(user, CREATE_INVOICE_ROLES);
  const lineId = args && args.line_id;
  if (!isPositiveInt(lineId)) throw new RpcError('line_id must be a positive integer.', 400);

  const run = db.transaction(() => {
    const line = db.prepare('SELECT * FROM admission_services WHERE id = ?').get(lineId);
    if (!line) throw new RpcError('line not found.', 400);
    if (line.invoice_item_id == null) throw new RpcError('строка и так не в счёте.', 400);
    const item = db.prepare('SELECT * FROM invoice_items WHERE id = ?').get(line.invoice_item_id);
    if (!item) throw new RpcError('invoice item not found.', 500);
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.invoice_id);
    if (!inv) throw new RpcError('invoice not found.', 500);
    if (inv.paid_amount > 0 || inv.status !== 'unpaid') {
      throw new RpcError('счёт уже ' + (inv.paid_amount > 0 ? 'оплачен (частично)' : inv.status) + ' — сначала отмените его в кассе.', 400);
    }

    db.prepare("UPDATE admission_services SET invoice_item_id = NULL, status = 'added' WHERE id = ?").run(lineId);
    db.prepare('DELETE FROM invoice_items WHERE id = ?').run(item.id);
    const left = db.prepare('SELECT COALESCE(SUM(total), 0) s, COUNT(*) n FROM invoice_items WHERE invoice_id = ?').get(inv.id);
    let invoiceDeleted = false;
    if (left.n === 0) {
      db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
      invoiceDeleted = true;
    } else {
      const subtotal = round2(left.s);
      const discount = Math.min(round2(inv.discount_amount), subtotal);
      db.prepare('UPDATE invoices SET subtotal = ?, discount_amount = ?, total_amount = ? WHERE id = ?')
        .run(subtotal, discount, round2(subtotal - discount), inv.id);
    }
    return { removed: true, invoice_deleted: invoiceDeleted };
  });
  return run();
}
