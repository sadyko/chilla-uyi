// Server-side inpatient RPCs (ward & bed admission / discharge). Accommodation
// charges are computed here from DB rows (ward/bed rates, elapsed stay) —
// client-supplied amounts are never trusted. Every handler that touches
// money or bed/admission state runs inside db.transaction(...)() for atomicity.

import { nextInvoiceNumber } from './billing.js';
import { assertTransition } from '../domain/lifecycle.js';
import { hasAnyRole } from '../roles.js';
import { wardRate, wardHasWholePrice } from '../../../public/js/shared/ward-rate.js';   // WARD_DECIDES_V1 / WHOLE_WARD_V1
import { unusedPrepaidRefund, surgicalTariff } from './accommodation.js';   // ACCOMMODATION_PREPAID_V1 / SURGICAL_RATE_V1
import { fundCasesOnAdmit, fundCasesOnDischarge } from './fund-cases.js';   // FUND_INPATIENT_V1

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

const ADMIT_ROLES = ['admin', 'registrar', 'nurse', 'doctor'];
const DISCHARGE_ROLES = ['admin', 'registrar', 'nurse', 'cashier'];
// Applying a money discount is a stricter privilege than discharging: a nurse
// or registrar can discharge (at full accommodation price) but may NOT waive or
// reduce the bill — only an admin or cashier can (adversarial-review finding #1).
const DISCOUNT_ROLES = ['admin', 'cashier'];
const BED_STATUS_ROLES = ['admin', 'registrar', 'nurse'];
const BED_STATUS_VALUES = ['free', 'cleaning', 'maintenance'];
const PATHWAYS = ['therapy', 'surgical'];
// Upper bound on the computed accommodation charge. Guards round2() from
// overflowing a huge-but-finite rate*units to Infinity, which would poison
// the stored charge_amount, the created invoice, and any report that SUMs
// across invoices.
const MAX_MONEY = 1e12;

function requireRole(user, allowed) {
  // MULTI_ROLE_SERVER_V1 — extras count too, not the primary role alone.
  if (!hasAnyRole(user, allowed)) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

function nowIso(db) {
  return db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;
}

// REQUEST_ADMISSION_V1 — easymed's request_admission RPC: the doctor files an
// inpatient request from the service workspace. No bed is taken and no money
// moves — the row is a status='requested' admission (bed_id NULL) that the
// ward/registrar desk later fulfils via admit_patient. One open request or
// active stay per patient at a time.
export function requestAdmission(db, args, user) {
  requireRole(user, ADMIT_ROLES);

  const patientId = args && args.patient_id;
  if (!isPositiveInt(patientId)) {
    throw new RpcError('patient_id must be a positive integer.', 400);
  }
  const rawDoctorId = args && args.doctor_id;
  const doctorId = rawDoctorId === undefined || rawDoctorId === null ? null : rawDoctorId;
  if (doctorId !== null && !isPositiveInt(doctorId)) {
    throw new RpcError('doctor_id must be a positive integer.', 400);
  }
  const pathway = args && args.pathway !== undefined && args.pathway !== null ? args.pathway : 'therapy';
  if (!PATHWAYS.includes(pathway)) {
    throw new RpcError(`pathway must be one of: ${PATHWAYS.join(', ')}`, 400);
  }
  const chiefComplaint = (args && typeof args.chief_complaint === 'string' ? args.chief_complaint : '').slice(0, 500);
  const admissionDiagnosis = (args && typeof args.diagnosis === 'string' ? args.diagnosis : '').slice(0, 500);

  const run = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId)) {
      throw new RpcError('patient not found.', 400);
    }
    if (doctorId !== null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) {
      throw new RpcError('doctor not found.', 400);
    }
    const open = db.prepare("SELECT status FROM admissions WHERE patient_id=? AND status IN ('requested','active')").get(patientId);
    if (open) {
      throw new RpcError(open.status === 'active'
        ? 'patient already has an active admission.'
        : 'patient already has a pending admission request.', 400);
    }

    const info = db.prepare(`
      INSERT INTO admissions (patient_id, doctor_id, pathway, chief_complaint, admission_diagnosis, status, created_by)
      VALUES (?, ?, ?, ?, ?, 'requested', ?)
    `).run(patientId, doctorId, pathway, chiefComplaint, admissionDiagnosis, user.id);
    const admissionId = info.lastInsertRowid;
    db.prepare("UPDATE admissions SET admission_no = 'ADM-' || substr('00000'||id,-5,5) WHERE id=?").run(admissionId);

    return { admission: db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId) };
  });

  return run();
}

// ADM_REQUEST_LIFECYCLE_V1 — decline a hospitalisation request that will not be
// fulfilled (patient improved, referred elsewhere, filed in error). Without this
// the only exits from 'requested' were "never", which is what made the state a
// dead end. No bed and no money are involved, so the admit roles own it.
export function cancelAdmissionRequest(db, args, user) {
  requireRole(user, ADMIT_ROLES);

  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) {
    throw new RpcError('admission_id must be a positive integer.', 400);
  }
  const reason = (args && typeof args.reason === 'string' ? args.reason : '').slice(0, 300);

  const run = db.transaction(() => {
    const adm = db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId);
    if (!adm) throw new RpcError('admission not found.', 400);
    // An active stay is ended by discharge, never by cancelling — the table
    // says so, and this is the error the ward sees if they try.
    assertTransition('admission', adm.status, 'cancelled');

    db.prepare("UPDATE admissions SET status = 'cancelled', discharged_at = ? WHERE id = ? AND status = 'requested'")
      .run(nowIso(db), admissionId);
    db.prepare(`
      INSERT INTO admission_transfers (admission_id, kind, reason, transferred_at, transferred_by)
      VALUES (?, 'cancel', ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)
    `).run(admissionId, reason || null, user.id);

    return { admission: db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId) };
  });

  return run();
}

export function admitPatient(db, args, user) {
  requireRole(user, ADMIT_ROLES);

  const patientId = args && args.patient_id;
  if (!isPositiveInt(patientId)) {
    throw new RpcError('patient_id must be a positive integer.', 400);
  }
  const bedId = args && args.bed_id;
  if (!isPositiveInt(bedId)) {
    throw new RpcError('bed_id must be a positive integer.', 400);
  }
  const rawDoctorId = args && args.doctor_id;
  const doctorId = rawDoctorId === undefined || rawDoctorId === null ? null : rawDoctorId;
  if (doctorId !== null && !isPositiveInt(doctorId)) {
    throw new RpcError('doctor_id must be a positive integer.', 400);
  }
  // ADMIT_DIALOG_TRIM_V1 — the admit dialog no longer asks for the treatment
  // profile. "Not supplied" means therapy for a new admission, and "keep what
  // the referring doctor filed" when an open request is being fulfilled (see
  // the UPDATE below) — the same rule complaint and diagnosis already follow.
  const pathwayGiven = !!(args && args.pathway !== undefined);
  const pathway = pathwayGiven ? args.pathway : 'therapy';
  if (!PATHWAYS.includes(pathway)) {
    throw new RpcError(`pathway must be one of: ${PATHWAYS.join(', ')}`, 400);
  }
  // WHOLE_WARD_V1 — пациент забирает палату себе одному: другой тариф и никого
  // больше в палату. Решается при поступлении и на время пребывания не меняется.
  const wholeWard = !!(args && args.whole_ward);
  // ADMISSION_PAYER_V1 — коверер поступления. NULL = платит пациент.
  const rawPayerId = args && args.payer_id;
  const payerId = rawPayerId === undefined || rawPayerId === null || rawPayerId === '' ? null : rawPayerId;
  if (payerId !== null && !isPositiveInt(payerId)) {
    throw new RpcError('payer_id must be a positive integer.', 400);
  }
  const chiefComplaint = (args && typeof args.chief_complaint === 'string' ? args.chief_complaint : '').slice(0, 500);
  const admissionDiagnosis = (args && typeof args.admission_diagnosis === 'string' ? args.admission_diagnosis : '').slice(0, 500);

  const run = db.transaction(() => {
    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId);
    if (!patient) {
      throw new RpcError('patient not found.', 400);
    }
    const bed = db.prepare('SELECT * FROM beds WHERE id = ?').get(bedId);
    if (!bed) {
      throw new RpcError('bed not found.', 400);
    }
    if (bed.active !== 1) {
      throw new RpcError('bed is not active.', 400);
    }
    if (bed.status !== 'free') {
      throw new RpcError(`bed is not free (status: ${bed.status}).`, 400);
    }
    if (doctorId !== null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(doctorId)) {
      throw new RpcError('doctor not found.', 400);   // clean 400 instead of an FK 500 (review finding #4)
    }
    if (payerId !== null && !db.prepare('SELECT 1 FROM payers WHERE id = ? AND active = 1').get(payerId)) {
      throw new RpcError('payer not found.', 400);
    }

    const patientActive = db.prepare("SELECT 1 FROM admissions WHERE patient_id=? AND status='active'").get(patientId);
    if (patientActive) {
      throw new RpcError('patient already has an active admission.', 400);
    }
    const bedActive = db.prepare("SELECT 1 FROM admissions WHERE bed_id=? AND status='active'").get(bedId);
    if (bedActive) {
      throw new RpcError('bed already has an active admission.', 400);
    }

    // WHOLE_WARD_V1 — занятость палаты ВЫВОДИТСЯ из активных госпитализаций, а
    // не хранится отдельным признаком у коек. Признак пришлось бы снимать при
    // выписке, переводе и отмене, и однажды он остался бы висеть, заперев
    // палату навсегда; выведенное состояние не может рассинхронизироваться.
    const wardMates = db.prepare(
      "SELECT * FROM admissions WHERE ward_id = ? AND status = 'active'").all(bed.ward_id);

    // В палату, занятую целиком, не кладут никого — за это и заплачено.
    if (wardMates.some((a) => a.whole_ward === 1)) {
      throw new RpcError('Палата занята целиком — положить сюда второго нельзя.', 400);
    }
    if (wholeWard) {
      if (wardMates.length) {
        throw new RpcError('Палата не свободна: в ней уже лежат. Занять её целиком нельзя.', 400);
      }
      // Положить на всю палату, не зная её цены, — значит выставить счёт
      // наугад: тариф «целиком» отдельный и цену койки не подменяет.
      const ward = db.prepare('SELECT * FROM wards WHERE id = ?').get(bed.ward_id);
      if (!wardHasWholePrice(ward)) {
        throw new RpcError(
          'У палаты не задана цена «за всю палату» — укажите её в настройках палаты.', 400);
      }
    }

    // ADM_REQUEST_LIFECYCLE_V1 — giving a bed to a patient who already has an
    // open request FULFILS that request (requested -> active) instead of opening
    // a second, unrelated admission. Previously the request row was left behind
    // forever: no handler could ever move it out of 'requested', and because
    // request_admission refuses a second open request, that patient could never
    // be referred for inpatient care again. Fulfilling in place also keeps the
    // doctor's referral joined to the stay it produced.
    const pending = db.prepare("SELECT * FROM admissions WHERE patient_id=? AND status='requested' ORDER BY id LIMIT 1").get(patientId);

    let admissionId;
    if (pending) {
      assertTransition('admission', pending.status, 'active');
      // Details supplied at the desk win; anything omitted keeps what the
      // referring doctor filed.
      // EASYMED_REVIEW clinical-inpatient-7 — who pays is decided at the desk
      // (the doctor's request carries no payer). Only the INSERT below stored
      // it, so a covered stay that began as a request was billed to the patient.
      db.prepare(`
        UPDATE admissions
           SET bed_id = ?, ward_id = ?, status = 'active',
               admitted_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
               doctor_id = COALESCE(?, doctor_id),
               pathway = CASE WHEN ? = 1 THEN ? ELSE pathway END,
               chief_complaint = CASE WHEN ? <> '' THEN ? ELSE chief_complaint END,
               admission_diagnosis = CASE WHEN ? <> '' THEN ? ELSE admission_diagnosis END,
               whole_ward = ?,
               payer_id = ?
         WHERE id = ? AND status = 'requested'
      `).run(bedId, bed.ward_id, doctorId, pathwayGiven ? 1 : 0, pathway,
             chiefComplaint, chiefComplaint, admissionDiagnosis, admissionDiagnosis,
             wholeWard ? 1 : 0, payerId, pending.id);
      admissionId = pending.id;
    } else {
      const info = db.prepare(`
        INSERT INTO admissions
          (patient_id, bed_id, ward_id, doctor_id, pathway, chief_complaint, admission_diagnosis, status, created_by, whole_ward, payer_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
      `).run(patientId, bedId, bed.ward_id, doctorId, pathway, chiefComplaint, admissionDiagnosis, user.id,
             wholeWard ? 1 : 0, payerId);
      admissionId = info.lastInsertRowid;
    }

    db.prepare("UPDATE admissions SET admission_no = 'ADM-' || substr('00000'||id,-5,5) WHERE id=?").run(admissionId);
    db.prepare("UPDATE beds SET status='occupied' WHERE id=?").run(bedId);
    // BED_CONSOLE_V1 — «Поступил» в журнале движений пациента.
    db.prepare(`
      INSERT INTO admission_transfers (admission_id, to_bed_id, to_ward_id, kind, transferred_at, transferred_by)
      VALUES (?, ?, ?, 'admit', strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)
    `).run(admissionId, bedId, bed.ward_id, user.id);

    // FUND_INPATIENT_V1 — готовые случаи фонда этого пациента переходят в
    // «Госпитализация» в той же транзакции, что и само поступление.
    fundCasesOnAdmit(db, patientId, admissionId, user);

    return { admission: db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId) };
  });

  return run();
}

export function dischargePatient(db, args, user) {
  requireRole(user, DISCHARGE_ROLES);

  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) {
    throw new RpcError('admission_id must be a positive integer.', 400);
  }
  // ADM_DISCOUNT_HONOURED_V1 — a discount agreed DURING the stay is stored on
  // the admission by set_admission_discount; discharge used to ignore it and
  // then overwrite it with 0, so the patient was billed full price and the
  // agreed discount vanished. The stored percent is now the default, and an
  // explicit discount_percent argument overrides it at the desk.
  const overridden = args && args.discount_percent !== undefined && args.discount_percent !== null;
  const rawDiscount = overridden ? args.discount_percent : 0;
  if (typeof rawDiscount !== 'number' || !Number.isFinite(rawDiscount) || rawDiscount < 0 || rawDiscount > 100) {
    throw new RpcError('discount_percent must be a finite number between 0 and 100.', 400);
  }

  const run = db.transaction(() => {
    const admission = db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId);
    if (!admission) throw new RpcError('admission not found or not active.', 400);
    // Only an active stay can be discharged — a 'requested' one has no bed and
    // no elapsed time to bill, and a discharged one is terminal.
    if (admission.status !== 'active') {
      assertTransition('admission', admission.status, 'discharged');
      throw new RpcError('admission not found or not active.', 400);
    }

    // Effective discount: the explicit argument when one was given, otherwise
    // whatever set_admission_discount stored on the stay. The stored value is
    // re-clamped to [0,100] so a hand-edited row can never produce a negative
    // net or a charge above gross.
    const storedPct = Number(admission.accommodation_discount_percent);
    const storedClamped = Number.isFinite(storedPct) ? Math.min(100, Math.max(0, storedPct)) : 0;
    // The role gate bites only when APPLYING a new discount here. A percent
    // already stored on the admission was authorised by an admin/cashier when it
    // was saved, so a nurse or registrar may still discharge the patient at it —
    // they just cannot introduce one at the door.
    // EASYMED_REVIEW clinical-inpatient-9 — "the stored percent sent back" is not
    // a new discount (the bed card used to send it on every discharge, and every
    // nurse got 403 once a discount was saved), and extra roles count.
    if (overridden && rawDiscount > 0 && rawDiscount !== storedClamped && !hasAnyRole(user, DISCOUNT_ROLES)) {
      throw new RpcError('Only an admin or cashier may apply an accommodation discount.', 403);
    }
    const discountPct = overridden ? rawDiscount : storedClamped;

    const ward = admission.ward_id ? db.prepare('SELECT * FROM wards WHERE id = ?').get(admission.ward_id) : null;
    const bed = admission.bed_id ? db.prepare('SELECT * FROM beds WHERE id = ?').get(admission.bed_id) : null;

    // WARD_DECIDES_V1 — ставку задаёт ПАЛАТА, и правило это ровно одно на весь
    // проект (shared/ward-rate.js). Здесь лежала вторая его копия, и она уже
    // начала расходиться с первой: пока в accommodation.js правило меняли, тут
    // выписка продолжала считать по-старому — то есть один и тот же пациент
    // получал разную цену в смете и при выписке. Отрицательная ставка из кривой
    // настройки там же приводится к нулю, чтобы счёт не ушёл в минус.
    const { mode, rate } = wardRate(ward, {
      wholeWard: admission.whole_ward === 1,
      surgical: surgicalTariff(db, admission),   // SURGICAL_RATE_V1
    });

    const nowStr = nowIso(db);
    let ms = Date.parse(nowStr) - Date.parse(admission.admitted_at);
    if (!(ms >= 0)) ms = 0;

    let units;
    if (mode === 'daily') {
      let days = Math.floor(ms / 86400000) + 1;
      if (days > 1) days -= 1;
      days = Math.max(1, days);
      units = days;
    } else {
      units = Math.max(1, Math.ceil(ms / 3600000));
    }

    const gross = round2(units * rate);
    if (!Number.isFinite(gross) || gross > MAX_MONEY) {
      throw new RpcError('computed accommodation charge is too large.', 400);
    }

    const net = round2(gross * (1 - discountPct / 100));
    const discountAmt = round2(gross - net);

    // ACCOMMODATION_AS_SERVICE_V1 — выписка БОЛЬШЕ НЕ выставляет счёт за койку.
    //
    // Раньше здесь молча создавался отдельный счёт на проживание, и не брать за
    // койку денег было нельзя: оставалось ставить скидку 100% или править счёт
    // после выписки. Теперь проживание вносят кнопкой на карточке — оно
    // становится строкой admission_services и уходит в ОДИН счёт госпитализации
    // вместе с процедурами (create_invoice_for_admission). Не внесли — не
    // выставили, и это осознанный выбор клиники, а не забытая настройка.
    //
    // invoice_id остаётся пустым: счёт по стационару собирает касса. В
    // charge_amount пишем то, что ДЕЙСТВИТЕЛЬНО внесено к оплате, а не то, что
    // могло бы набежать, — иначе карточка утверждала бы «начислено», когда не
    // начислено ничего.
    //
    // EASYMED_REVIEW clinical-inpatient-2 — внесённое это ВСЕ строки проживания.
    // Здесь брали одну, первую попавшуюся (LIMIT 1 без порядка), и при посуточных
    // счетах (три дня по 100 000) в карточке оставалось 100 000 вместо 300 000.
    const invoiceId = null;
    const billedRow = db.prepare(
      "SELECT COALESCE(SUM(total), 0) total FROM admission_services WHERE admission_id = ? AND notes LIKE 'ACCOMMODATION%'"
    ).get(admissionId);
    const billedNet = round2(billedRow.total);

    db.prepare(`
      UPDATE admissions
      SET status='discharged', discharged_at=?, charge_amount=?, invoice_id=?, accommodation_discount_percent=?
      WHERE id=?
    `).run(nowStr, billedNet, invoiceId, discountPct, admissionId);

    // FUND_INPATIENT_V1 — случаи фонда этого поступления переходят в «Выписан».
    fundCasesOnDischarge(db, admissionId, user);

    if (admission.bed_id) {
      db.prepare("UPDATE beds SET status='cleaning' WHERE id=?").run(admission.bed_id);
    }

    // ACCOMMODATION_PREPAID_V1 — оплатили вперёд, выписались раньше: разницу
    // возвращаем пациенту НА КОШЕЛЁК. Не наличными — выписка происходит у
    // постели, а не у окошка, и касса не должна отдавать деньги по событию,
    // которого не видела. С кошелька пациент оплатит следующий приём или
    // заберёт остаток отдельным возвратом депозита, где кассир его увидит.
    //
    // Строка депозита без счёта и без платежа: деньги пришли в клинику раньше,
    // когда платили за проживание, и второй раз выручкой не считаются
    // (см. DEPOSIT_REVENUE_V1).
    const refund = unusedPrepaidRefund(db, admissionId, units);
    if (refund > 0) {
      db.prepare(`
        INSERT INTO patient_deposits
          (patient_id, branch_id, amount, status, notes, created_by, created_by_name, received_at)
        VALUES (?, ?, ?, 'received', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
      `).run(admission.patient_id, admission.branch_id || null, refund,
             'Возврат за неиспользованные сутки проживания (выписка ' + (admission.admission_no || '') + ')',
             user.id, String(user.full_name || user.username || ''));
    }

    return {
      admission: db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId),
      invoice_id: invoiceId,
      units,
      rate,
      gross,
      discount_amount: discountAmt,
      charge: net,
      mode,
      refunded_to_wallet: refund,
    };
  });

  return run();
}

export function setBedStatus(db, args, user) {
  requireRole(user, BED_STATUS_ROLES);

  const bedId = args && args.bed_id;
  if (!isPositiveInt(bedId)) {
    throw new RpcError('bed_id must be a positive integer.', 400);
  }
  const status = args && args.status;
  if (!BED_STATUS_VALUES.includes(status)) {
    throw new RpcError(`status must be one of: ${BED_STATUS_VALUES.join(', ')}`, 400);
  }

  const run = db.transaction(() => {
    const bed = db.prepare('SELECT * FROM beds WHERE id = ?').get(bedId);
    if (!bed) {
      throw new RpcError('bed not found.', 400);
    }
    const activeAdmission = db.prepare("SELECT 1 FROM admissions WHERE bed_id=? AND status='active'").get(bedId);
    if (activeAdmission) {
      throw new RpcError('bed has an active admission; discharge the patient instead of changing bed status.', 400);
    }

    db.prepare('UPDATE beds SET status=? WHERE id=?').run(status, bedId);
    return { bed: db.prepare('SELECT * FROM beds WHERE id = ?').get(bedId) };
  });

  return run();
}

// BED_CONSOLE_V1 — перевод пациента на другую свободную койку: атомарно
// обновляет госпитализацию, статусы обеих коек и пишет строку в журнал
// движений (admission_transfers, kind 'transfer').
export function transferAdmission(db, args, user) {
  requireRole(user, ADMIT_ROLES);
  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) throw new RpcError('admission_id must be a positive integer.', 400);
  const toBedId = args && args.to_bed_id;
  if (!isPositiveInt(toBedId)) throw new RpcError('to_bed_id must be a positive integer.', 400);
  const reason = (args && typeof args.reason === 'string' ? args.reason : '').slice(0, 300);

  const run = db.transaction(() => {
    const adm = db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId);
    if (!adm) throw new RpcError('admission not found.', 400);
    if (adm.status !== 'active') throw new RpcError('admission is not active.', 400);
    const toBed = db.prepare('SELECT * FROM beds WHERE id = ?').get(toBedId);
    if (!toBed || !toBed.active) throw new RpcError('bed not found.', 400);
    if (toBed.id === adm.bed_id) throw new RpcError('пациент уже на этой койке.', 400);
    if (toBed.status !== 'free' || db.prepare("SELECT 1 FROM admissions WHERE bed_id=? AND status='active'").get(toBedId)) {
      throw new RpcError('койка занята или недоступна.', 400);
    }
    // EASYMED_REVIEW clinical-inpatient-10 — WHOLE_WARD_V1 holds for a transfer
    // exactly as for admit, leaving out the stay that is moving. Without it a
    // second patient was moved into a ward sold whole, and a whole-ward patient
    // moved into a shared ward got rate 0 there and locked it for everyone.
    const wardMates = db.prepare(
      "SELECT whole_ward FROM admissions WHERE ward_id = ? AND status = 'active' AND id <> ?").all(toBed.ward_id, admissionId);
    if (wardMates.some((a) => a.whole_ward === 1)) {
      throw new RpcError('Палата занята целиком — положить сюда второго нельзя.', 400);
    }
    if (adm.whole_ward === 1 && toBed.ward_id !== adm.ward_id) {
      if (wardMates.length) {
        throw new RpcError('Палата не свободна: в ней уже лежат. Занять её целиком нельзя.', 400);
      }
      const toWard = db.prepare('SELECT * FROM wards WHERE id = ?').get(toBed.ward_id);
      if (!wardHasWholePrice(toWard)) {
        throw new RpcError(
          'У палаты не задана цена «за всю палату» — укажите её в настройках палаты.', 400);
      }
    }

    const fromBedId = adm.bed_id, fromWardId = adm.ward_id;
    db.prepare('UPDATE admissions SET bed_id = ?, ward_id = ? WHERE id = ?').run(toBedId, toBed.ward_id, admissionId);
    if (fromBedId) db.prepare("UPDATE beds SET status='cleaning' WHERE id = ?").run(fromBedId);
    db.prepare("UPDATE beds SET status='occupied' WHERE id = ?").run(toBedId);
    db.prepare(`
      INSERT INTO admission_transfers (admission_id, from_bed_id, to_bed_id, from_ward_id, to_ward_id, kind, reason, transferred_at, transferred_by)
      VALUES (?, ?, ?, ?, ?, 'transfer', ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)
    `).run(admissionId, fromBedId, toBedId, fromWardId, toBed.ward_id, reason || null, user.id);

    return { admission: db.prepare('SELECT * FROM admissions WHERE id = ?').get(admissionId) };
  });
  return run();
}

// BED_CONSOLE_V1 — сохранить скидку на проживание (учитывается сервером при
// выписке). Скидка — денежная привилегия: только admin/cashier (см. DISCOUNT_ROLES).
export function setAdmissionDiscount(db, args, user) {
  requireRole(user, DISCOUNT_ROLES);
  const admissionId = args && args.admission_id;
  if (!isPositiveInt(admissionId)) throw new RpcError('admission_id must be a positive integer.', 400);
  const pct = args && args.percent;
  if (!(typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100)) {
    throw new RpcError('percent must be 0..100.', 400);
  }
  const adm = db.prepare('SELECT id FROM admissions WHERE id = ?').get(admissionId);
  if (!adm) throw new RpcError('admission not found.', 400);
  db.prepare('UPDATE admissions SET accommodation_discount_percent = ? WHERE id = ?').run(pct, admissionId);
  return { admission_id: admissionId, percent: pct };
}
