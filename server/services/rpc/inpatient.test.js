import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { billAccommodation } from './accommodation.js';
import { admitPatient, dischargePatient, setBedStatus, requestAdmission, cancelAdmissionRequest } from './inpatient.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  // users referenced by created_by/doctor_id FKs.
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'admin1','x','admin')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (7,'registrar1','x','registrar')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (6,'nurse1','x','nurse')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (9,'cashier1','x','cashier')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (5,'lab1','x','lab')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (3,'doctor1','x','doctor')").run();

  const patientId = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Patient One',1)").run().lastInsertRowid;
  const patientId2 = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Patient Two',1)").run().lastInsertRowid;
  const patientId3 = db.prepare("INSERT INTO patients (full_name, branch_id) VALUES ('Patient Three',1)").run().lastInsertRowid;

  const wardId = db.prepare("INSERT INTO wards (name) VALUES ('General Ward')").run().lastInsertRowid;

  const bed1 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-101', ?, 'free')").run(wardId).lastInsertRowid;
  const bed2 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-102', ?, 'free')").run(wardId).lastInsertRowid;
  const bed3 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-103', ?, 'occupied')").run(wardId).lastInsertRowid;
  const bed4 = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('B-104', ?, 'free')").run(wardId).lastInsertRowid;

  return { db, patientId, patientId2, patientId3, wardId, bed1, bed2, bed3, bed4 };
}

const admin     = { id: 1, role: 'admin' };
const registrar = { id: 7, role: 'registrar' };
const nurse     = { id: 6, role: 'nurse' };
const cashier   = { id: 9, role: 'cashier' };
const lab       = { id: 5, role: 'lab' };

// Deterministic stay duration: write admitted_at explicitly rather than
// relying on wall-clock timing during the test.
function isoHoursAgo(hours) {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString().slice(0, 19) + 'Z';
}

// 1. admit occupies the bed, creates an active admission with admission_no, copies ward_id.
test('admit_patient occupies the bed, creates an active admission with admission_no, copies ward_id', () => {
  const { db, patientId, wardId, bed1 } = seed();
  const res = admitPatient(db, { patient_id: patientId, bed_id: bed1, pathway: 'therapy' }, nurse);

  assert.equal(res.admission.status, 'active');
  assert.equal(res.admission.patient_id, patientId);
  assert.equal(res.admission.bed_id, bed1);
  assert.equal(res.admission.ward_id, wardId);
  assert.ok(res.admission.admission_no);
  assert.match(res.admission.admission_no, /^ADM-\d{5}$/);

  const bed = db.prepare('SELECT status FROM beds WHERE id=?').get(bed1);
  assert.equal(bed.status, 'occupied');
});

// 2. admit rejects a non-free bed, a patient who already has an active admission, and a disallowed role.
test('admit_patient rejects a non-free bed (400), a patient already admitted (400), and a disallowed role (403)', () => {
  const { db, patientId, patientId3, bed1, bed2, bed3 } = seed();

  // bed3 seeded as 'occupied' -> not free.
  assert.throws(() => admitPatient(db, { patient_id: patientId, bed_id: bed3 }, nurse), /400|free|occupied/i);

  // Admit patient to bed1; patient now has an active admission.
  admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  assert.throws(() => admitPatient(db, { patient_id: patientId, bed_id: bed2 }, nurse), /400|already|active/i);

  // Disallowed role (lab) rejected regardless of otherwise-valid args.
  assert.throws(() => admitPatient(db, { patient_id: patientId3, bed_id: bed2 }, lab), /403|allow|forbid|role/i);
});

// 3. discharge (daily): units/charge computed from elapsed time, invoice + item created, bed -> cleaning.
test('discharge_patient computes a daily accommodation charge, creates an unpaid invoice, and frees the bed to cleaning', () => {
  const { db, patientId, wardId, bed1 } = seed();
  db.prepare("UPDATE wards SET billing_mode='daily', price_per_day=100000 WHERE id=?").run(wardId);

  const { admission } = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  db.prepare('UPDATE admissions SET admitted_at=? WHERE id=?').run(isoHoursAgo(50), admission.id);

  // ACCOMMODATION_AS_SERVICE_V1 — арифметика та же, но живёт она теперь во
  // внесении проживания, а не в выписке: считаем строку, потом выписываем.
  const { line } = billAccommodation(db, { admission_id: admission.id }, cashier);
  assert.equal(line.quantity, 2);        // ~50h -> 2 daily units per the spec formula
  assert.equal(line.unit_price, 100000);
  assert.equal(line.total, 200000);
  assert.match(line.notes, /General Ward/);
  assert.match(line.notes, /B-101/);

  const res = dischargePatient(db, { admission_id: admission.id }, cashier);

  assert.equal(res.mode, 'daily');
  assert.equal(res.units, 2);
  assert.equal(res.rate, 100000);
  assert.equal(res.gross, 200000);

  // Счёт за койку выписка больше НЕ создаёт — его соберёт касса вместе с
  // остальной госпитализацией. charge_amount отражает внесённое.
  assert.equal(res.admission.invoice_id, null);
  assert.equal(res.admission.charge_amount, 200000);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM invoices').get().c, 0);

  assert.equal(res.admission.status, 'discharged');
  assert.ok(res.admission.discharged_at);
  const bed = db.prepare('SELECT status FROM beds WHERE id=?').get(bed1);
  assert.equal(bed.status, 'cleaning');
});

// 4. discharge (hourly): ~90 min -> 2 hourly units.
test('discharge_patient computes an hourly accommodation charge', () => {
  const { db, patientId, wardId, bed1 } = seed();
  db.prepare("UPDATE wards SET billing_mode='hourly', price_per_hour=5000 WHERE id=?").run(wardId);

  const { admission } = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  db.prepare('UPDATE admissions SET admitted_at=? WHERE id=?').run(isoHoursAgo(1.5), admission.id);

  const res = dischargePatient(db, { admission_id: admission.id }, cashier);
  assert.equal(res.mode, 'hourly');
  assert.equal(res.units, 2);
  assert.equal(res.rate, 5000);
  assert.equal(res.gross, 10000);
  assert.equal(res.charge, 10000);
  // ACCOMMODATION_AS_SERVICE_V1 — счёта выписка не создаёт; сумма к оплате
  // появляется только после внесения проживания.
  assert.equal(res.invoice_id, null);
});

// 5. bed rate overrides ward rate; discount_percent reduces net.
// WARD_DECIDES_V1 — правило перевёрнуто НАМЕРЕННО.
//
// Раньше собственная цена койки перебивала палату, и этот тест закреплял такое
// поведение. На боевой базе оно дало ровно то, чего никто не выбирал: палата
// 304 по 400 000 в сутки, а две её койки — по 360 000, потому что в форме
// добавления койки стояло пустое поле цены и его заполнили. Теперь цену задаёт
// палата, а оставшиеся у коек значения игнорируются (см.
// accommodation.ward-price.test.js). Скидка при этом работает как работала —
// ради неё половина этого теста и написана.
test('discharge_patient: цену берём у палаты, а не у койки; discount_percent уменьшает итог', () => {
  const { db, patientId, wardId, bed1 } = seed();
  db.prepare("UPDATE wards SET billing_mode='daily', price_per_day=150000 WHERE id=?").run(wardId);
  // Осталось от старых настроек — и не должно ни на что влиять.
  db.prepare('UPDATE beds SET price_per_day=100000 WHERE id=?').run(bed1);

  const { admission } = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  db.prepare('UPDATE admissions SET admitted_at=? WHERE id=?').run(isoHoursAgo(50), admission.id);

  // Скидка живёт на госпитализации; внесение проживания её применяет.
  setAdmissionDiscount(db, { admission_id: admission.id, percent: 10 }, admin);
  const { line } = billAccommodation(db, { admission_id: admission.id }, cashier);
  assert.equal(line.unit_price, 150000, 'палата сказала 150 000 — значит 150 000');
  assert.equal(line.quantity, 2);
  assert.equal(line.total, 270000);        // 300 000 * 0.9

  const res = dischargePatient(db, { admission_id: admission.id, discount_percent: 10 }, cashier);
  assert.equal(res.rate, 150000);
  assert.equal(res.gross, 300000);
  assert.equal(res.admission.accommodation_discount_percent, 10);
  assert.equal(res.admission.charge_amount, 270000, 'в карточке — то, что реально внесено');
  assert.equal(res.admission.invoice_id, null);
});

// 6. no rate configured (ward + bed both 0) -> charge 0, no invoice, still discharges cleanly.
test('discharge_patient with no rate configured: charge is 0 and no invoice is created', () => {
  const { db, patientId, bed1 } = seed(); // ward defaults: price_per_day=0, price_per_hour=0

  const { admission } = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  const res = dischargePatient(db, { admission_id: admission.id }, cashier);

  assert.equal(res.charge, 0);
  assert.equal(res.gross, 0);
  assert.equal(res.invoice_id, null);
  assert.equal(res.admission.status, 'discharged');
  assert.equal(res.admission.invoice_id, null);
  assert.equal(res.admission.charge_amount, 0);

  const bed = db.prepare('SELECT status FROM beds WHERE id=?').get(bed1);
  assert.equal(bed.status, 'cleaning');
});

// 6b. only admin/cashier may apply a discount; a nurse/registrar cannot (review #1).
//     A negative ward rate is clamped to 0 (no negative charge); a bad doctor_id is a clean 400.
test('discharge_patient: discount is admin/cashier-only; negative rate clamps to 0; admit validates doctor', () => {
  const { db, patientId, patientId2, patientId3, wardId, bed1, bed2, bed4 } = seed();
  db.prepare("UPDATE wards SET billing_mode='daily', price_per_day=100000 WHERE id=?").run(wardId);

  // nurse discharging WITH a discount -> 403; WITHOUT one -> allowed.
  const a1 = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;
  assert.throws(() => dischargePatient(db, { admission_id: a1.id, discount_percent: 25 }, nurse), /403|admin|cashier|discount/i);
  const ok = dischargePatient(db, { admission_id: a1.id }, nurse);
  assert.equal(ok.admission.status, 'discharged');

  // negative ward rate -> clamped to 0 -> no charge, no invoice, still discharged.
  db.prepare("UPDATE wards SET price_per_day=-500 WHERE id=?").run(wardId);
  const a2 = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, nurse).admission;
  const neg = dischargePatient(db, { admission_id: a2.id }, cashier);
  assert.equal(neg.gross, 0);
  assert.equal(neg.charge, 0);
  assert.equal(neg.invoice_id, null);

  // admit with a non-existent doctor_id -> clean 400 (not an FK 500).
  assert.throws(() => admitPatient(db, { patient_id: patientId3, bed_id: bed4, doctor_id: 999999 }, nurse), /400|doctor/i);
});

// 7. discharge rejects a non-active (already-discharged) admission, and an out-of-range discount_percent.
test('discharge_patient rejects an already-discharged admission (400) and discount_percent outside [0,100] (400)', () => {
  const { db, patientId, patientId2, bed1, bed2 } = seed();

  const { admission } = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  dischargePatient(db, { admission_id: admission.id }, cashier);
  assert.throws(() => dischargePatient(db, { admission_id: admission.id }, cashier), /400|active|not found|discharged/i);

  const { admission: admission2 } = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, nurse);
  assert.throws(() => dischargePatient(db, { admission_id: admission2.id, discount_percent: 150 }, cashier), /400|discount/i);
  assert.throws(() => dischargePatient(db, { admission_id: admission2.id, discount_percent: -5 }, cashier), /400|discount/i);

  // admission2 is still active after the rejected discharge attempts
  const stillActive = db.prepare('SELECT status FROM admissions WHERE id=?').get(admission2.id);
  assert.equal(stillActive.status, 'active');
});

// 8. set_bed_status: free->cleaning ok; 'occupied' rejected; bed with active admission rejected; role-gated.
test('set_bed_status: free->cleaning ok; rejects occupied, a bed with an active admission, and a disallowed role', () => {
  const { db, patientId, bed1, bed2 } = seed();

  const res = setBedStatus(db, { bed_id: bed2, status: 'cleaning' }, nurse);
  assert.equal(res.bed.status, 'cleaning');

  assert.throws(() => setBedStatus(db, { bed_id: bed2, status: 'occupied' }, nurse), /400|occupied|one of/i);

  admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse);
  assert.throws(() => setBedStatus(db, { bed_id: bed1, status: 'free' }, nurse), /400|active|admission/i);

  assert.throws(() => setBedStatus(db, { bed_id: bed2, status: 'free' }, lab), /403|allow|forbid|role/i);
});

// ---- BED_CONSOLE_V1 ---------------------------------------------------------
import { transferAdmission, setAdmissionDiscount } from './inpatient.js';
import { dispenseAdmissionItem, voidDispensedAdmissionItem } from './inventory.js';
import { createInvoiceForAdmission } from './billing.js';

function consoleSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(2,'n','x','nurse'),(3,'a','x','admin')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  db.prepare("INSERT INTO wards (id, name, active) VALUES (1,'201',1),(2,'202',1)").run();
  db.prepare("INSERT INTO beds (id, ward_id, code, status, active) VALUES (1,1,'K1','free',1),(2,2,'K2','free',1)").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (1,'Перевязка',30000)").run();
  db.prepare("INSERT INTO products (id, name, unit, sale_price, on_hand, active) VALUES (1,'Trimol','мл',5000,50,1)").run();
  const { admission } = admitPatient(db, { patient_id: 1, bed_id: 1 }, { id: 1, role: 'registrar' });
  return { db, adm: admission };
}

test('bed console: dispense/void admission item moves stock + admission_services', () => {
  const { db, adm } = consoleSeed();
  const nurse = { id: 2, role: 'nurse' };
  const r = dispenseAdmissionItem(db, { admission_id: adm.id, product_id: 1, quantity: 2 }, nurse);
  assert.equal(r.item_name, 'Trimol');
  assert.equal(r.on_hand, 48);
  const line = db.prepare('SELECT * FROM admission_services WHERE id = ?').get(r.line_id);
  assert.equal(line.total, 10000);
  assert.equal(line.clinic_item_id, 1);
  // void restores stock and deletes the line (admin)
  const v = voidDispensedAdmissionItem(db, { line_id: r.line_id }, { id: 3, role: 'admin' });
  assert.equal(v.on_hand, 50);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_services').get().n, 0);
});

test('bed console: invoice for admission links lines, catalog prices win', () => {
  const { db, adm } = consoleSeed();
  const reg = { id: 1, role: 'registrar' };
  const svcLine = db.prepare("INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status) VALUES (?,1,1,999,999,'added')").run(adm.id).lastInsertRowid;
  const itemLine = dispenseAdmissionItem(db, { admission_id: adm.id, product_id: 1, quantity: 2 }, { id: 2, role: 'nurse' }).line_id;
  const { invoice } = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [svcLine, itemLine] }, reg);
  assert.equal(invoice.subtotal, 40000);                 // 30000 (каталог, не 999) + 2×5000
  assert.equal(invoice.admission_id, adm.id);
  assert.equal(invoice.status, 'unpaid');
  const l1 = db.prepare('SELECT invoice_item_id, status FROM admission_services WHERE id = ?').get(svcLine);
  assert.ok(l1.invoice_item_id); assert.equal(l1.status, 'completed');
  // повторная попытка на те же строки — отказ
  assert.throws(() => createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [svcLine] }, reg), /already invoiced/);
});

test('bed console: transfer moves the patient, beds flip, журнал written', () => {
  const { db, adm } = consoleSeed();
  const r = transferAdmission(db, { admission_id: adm.id, to_bed_id: 2, reason: 'ближе к посту' }, { id: 2, role: 'nurse' });
  assert.equal(r.admission.bed_id, 2);
  assert.equal(r.admission.ward_id, 2);
  assert.equal(db.prepare('SELECT status FROM beds WHERE id=1').get().status, 'cleaning');
  assert.equal(db.prepare('SELECT status FROM beds WHERE id=2').get().status, 'occupied');
  const j = db.prepare("SELECT kind FROM admission_transfers WHERE admission_id=? ORDER BY id").all(adm.id).map(x => x.kind);
  assert.deepEqual(j, ['admit', 'transfer']);
  // занятая койка — отказ
  assert.throws(() => transferAdmission(db, { admission_id: adm.id, to_bed_id: 2 }, { id: 2, role: 'nurse' }), /уже на этой койке/);
});

test('bed console: discount is admin/cashier-only and clamped', () => {
  const { db, adm } = consoleSeed();
  setAdmissionDiscount(db, { admission_id: adm.id, percent: 15 }, { id: 3, role: 'admin' });
  assert.equal(db.prepare('SELECT accommodation_discount_percent p FROM admissions WHERE id=?').get(adm.id).p, 15);
  assert.throws(() => setAdmissionDiscount(db, { admission_id: adm.id, percent: 15 }, { id: 2, role: 'nurse' }), /not allowed/);
  assert.throws(() => setAdmissionDiscount(db, { admission_id: adm.id, percent: 150 }, { id: 3, role: 'admin' }), /0\.\.100/);
});

// ADM_REQUEST_LIFECYCLE_V1 — REGRESSION: a 'requested' admission could never be
// left. admit_patient opened a SECOND row and nothing could ever move the first
// one, so — because request_admission refuses a second open request — the very
// first referral blocked that patient from inpatient care permanently.
test('admit fulfils an open request in place instead of orphaning it', () => {
  const { db, patientId, wardId, bed1 } = seed();
  const req = requestAdmission(db, { patient_id: patientId, doctor_id: 3, pathway: 'surgical', chief_complaint: 'боль в животе' }, { id: 3, role: 'doctor' }).admission;
  assert.equal(req.status, 'requested');
  assert.equal(req.bed_id, null);

  const adm = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;

  // Same row, now active on a bed — not a second admission.
  assert.equal(adm.id, req.id, 'the request must BECOME the stay');
  assert.equal(adm.status, 'active');
  assert.equal(adm.bed_id, bed1);
  assert.equal(adm.ward_id, wardId);
  assert.ok(adm.admitted_at);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admissions WHERE patient_id=?').get(patientId).n, 1);

  // What the referring doctor filed survives when the desk doesn't override it.
  assert.equal(adm.chief_complaint, 'боль в животе');
  assert.equal(adm.doctor_id, 3);
  // ADMIT_DIALOG_TRIM_V1 — the admit dialog no longer asks for the treatment
  // profile, so "not supplied" must keep the doctor's, not reset it to therapy:
  // the profile picks the ward rate, and a silent reset would change the bill.
  assert.equal(adm.pathway, 'surgical');

  // And the patient can be referred again after the stay ends.
  dischargePatient(db, { admission_id: adm.id }, cashier);
  const again = requestAdmission(db, { patient_id: patientId, pathway: 'therapy' }, { id: 3, role: 'doctor' }).admission;
  assert.equal(again.status, 'requested');

  // A profile that IS supplied at the desk still wins over the doctor's.
  const { db: db2, patientId: p2, bed1: b2 } = seed();
  requestAdmission(db2, { patient_id: p2, doctor_id: 3, pathway: 'surgical' }, { id: 3, role: 'doctor' });
  assert.equal(admitPatient(db2, { patient_id: p2, bed_id: b2, pathway: 'therapy' }, nurse).admission.pathway, 'therapy');
});

test('a hospitalisation request can be declined, freeing the patient to be referred again', () => {
  const { db, patientId } = seed();
  const req = requestAdmission(db, { patient_id: patientId, pathway: 'therapy' }, { id: 3, role: 'doctor' }).admission;

  // Before: nothing could move it. A second request was refused outright.
  assert.throws(() => requestAdmission(db, { patient_id: patientId, pathway: 'therapy' }, { id: 3, role: 'doctor' }), /pending|already/i);

  const res = cancelAdmissionRequest(db, { admission_id: req.id, reason: 'состояние улучшилось' }, nurse);
  assert.equal(res.admission.status, 'cancelled');
  assert.ok(res.admission.discharged_at);
  const log = db.prepare("SELECT kind, reason FROM admission_transfers WHERE admission_id=?").get(req.id);
  assert.equal(log.kind, 'cancel');
  assert.equal(log.reason, 'состояние улучшилось');

  // The patient is free again.
  assert.equal(requestAdmission(db, { patient_id: patientId, pathway: 'therapy' }, { id: 3, role: 'doctor' }).admission.status, 'requested');
});

test('cancel refuses an ACTIVE stay (that is what discharge is for) and a bad role', () => {
  const { db, patientId, bed1 } = seed();
  const adm = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;
  assert.throws(() => cancelAdmissionRequest(db, { admission_id: adm.id }, nurse), /cannot go from 'active'/);
  assert.throws(() => cancelAdmissionRequest(db, { admission_id: adm.id }, lab), /not allowed/);
  // the stay is untouched
  assert.equal(db.prepare('SELECT status FROM admissions WHERE id=?').get(adm.id).status, 'active');
});

// ADM_DISCOUNT_HONOURED_V1 — REGRESSION: discharge read only args.discount_percent
// (default 0) and then wrote that 0 back over the stored percent, so a discount
// agreed during the stay was both ignored on the bill and erased from the record.
test('discharge honours a discount stored during the stay, and an explicit argument overrides it', () => {
  const { db, patientId, patientId2, wardId, bed1, bed2 } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000, billing_mode = ?  WHERE id = ?').run('daily', wardId);

  // Stay A: 20% agreed mid-stay by an admin, discharged by a NURSE with no argument.
  const a = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;
  db.prepare("UPDATE admissions SET admitted_at=? WHERE id=?").run(isoHoursAgo(2), a.id);
  setAdmissionDiscount(db, { admission_id: a.id, percent: 20 }, admin);

  const rA = dischargePatient(db, { admission_id: a.id }, nurse);
  assert.equal(rA.gross, 100000);
  assert.equal(rA.charge, 80000, 'the stored 20% must be applied to the bill');
  assert.equal(rA.discount_amount, 20000);
  assert.equal(rA.admission.accommodation_discount_percent, 20, 'the stored percent must survive discharge');
  // Счёт больше не рождается на выписке — проверяем ту же сумму на внесённой
  // строке проживания.
  assert.equal(rA.admission.invoice_id, null);

  // Stay B: 50% stored, but the desk overrides with an explicit 0 at discharge.
  const b = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, nurse).admission;
  db.prepare("UPDATE admissions SET admitted_at=? WHERE id=?").run(isoHoursAgo(2), b.id);
  setAdmissionDiscount(db, { admission_id: b.id, percent: 50 }, admin);

  const rB = dischargePatient(db, { admission_id: b.id, discount_percent: 0 }, cashier);
  assert.equal(rB.charge, 100000, 'an explicit argument wins over the stored percent');
  assert.equal(rB.admission.accommodation_discount_percent, 0);
});

test('discharge: a nurse may discharge at a pre-approved discount but still cannot introduce one', () => {
  const { db, patientId, patientId2, wardId, bed1, bed2 } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000 WHERE id = ?').run(wardId);

  // Pre-approved by an admin -> the nurse's discharge is allowed and discounted.
  const a = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;
  setAdmissionDiscount(db, { admission_id: a.id, percent: 30 }, admin);
  assert.equal(dischargePatient(db, { admission_id: a.id }, nurse).charge, 70000);

  // Introducing one at the door is still 403 for a nurse.
  const b = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, nurse).admission;
  assert.throws(() => dischargePatient(db, { admission_id: b.id, discount_percent: 30 }, nurse),
    /403|admin|cashier|discount/i);
});

// ADMISSION_PAYER_COVER_V1 — стационар с коверером: услуги списываются на
// счёт плательщика поступления АВТОМАТИЧЕСКИ, дописываясь в один счёт, а не
// плодя по счёту на строку. Пациентские счета так не склеиваются.
function coverSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(2,'n','x','nurse')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  db.prepare("INSERT INTO wards (id, name, active) VALUES (1,'201',1)").run();
  db.prepare("INSERT INTO beds (id, ward_id, code, status, active) VALUES (1,1,'K1','free',1)").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (1,'Перевязка',30000),(2,'Капельница',20000)").run();
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (7,'Esado','insurance',1)").run();
  // Поступление сразу с плательщиком — как выбирают при госпитализации.
  const { admission } = admitPatient(db, { patient_id: 1, bed_id: 1, payer_id: 7 }, { id: 1, role: 'registrar' });
  return { db, adm: admission };
}

function addSvc(db, admId, serviceId, price) {
  return db.prepare("INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status, billable) VALUES (?,?,1,?,?,'added',1)")
    .run(admId, serviceId, price, price).lastInsertRowid;
}

test('coverer: услуги дописываются в ОДИН счёт плательщика, а не плодятся', () => {
  const { db, adm } = coverSeed();
  const reg = { id: 1, role: 'registrar' };
  const a = addSvc(db, adm.id, 1, 30000);
  const first = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [a], payer_id: 7 }, reg).invoice;
  assert.equal(first.payer_id, 7, 'счёт выставлен плательщику');
  assert.equal(first.total_amount, 30000);

  // вторая услуга оказана позже — тот же плательщик, тот же (открытый) счёт
  const b = addSvc(db, adm.id, 2, 20000);
  const second = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [b], payer_id: 7 }, reg).invoice;
  assert.equal(second.id, first.id, 'дописали в существующий счёт, а не создали новый');
  assert.equal(second.total_amount, 50000, 'итог пересчитан по всем позициям');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE admission_id=?').get(adm.id).n, 1, 'ровно один счёт на поступление');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=?').get(first.id).n, 2);
});

test('coverer: оплаченный счёт НЕ дописывается — открывается новый', () => {
  const { db, adm } = coverSeed();
  const reg = { id: 1, role: 'registrar' };
  const a = addSvc(db, adm.id, 1, 30000);
  const first = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [a], payer_id: 7 }, reg).invoice;
  db.prepare("UPDATE invoices SET paid_amount=30000, status='paid' WHERE id=?").run(first.id);

  const b = addSvc(db, adm.id, 2, 20000);
  const second = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [b], payer_id: 7 }, reg).invoice;
  assert.notEqual(second.id, first.id, 'закрытый счёт не трогаем');
  assert.equal(second.total_amount, 20000);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE admission_id=?').get(adm.id).n, 2);
});

test('пациент: раздельно сформированные счета НЕ склеиваются', () => {
  const { db, adm } = coverSeed();
  const reg = { id: 1, role: 'registrar' };
  const a = addSvc(db, adm.id, 1, 30000);
  const b = addSvc(db, adm.id, 2, 20000);
  // payer_id: null — платит пациент, каждый вызов = свой счёт в кассу
  const i1 = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [a], payer_id: null }, reg).invoice;
  const i2 = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [b], payer_id: null }, reg).invoice;
  assert.notEqual(i1.id, i2.id, 'пациентские счета остаются раздельными');
  assert.equal(i1.payer_id, null); assert.equal(i2.payer_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE admission_id=? AND payer_id IS NULL').get(adm.id).n, 2);
});

test('coverer: плательщик наследуется от поступления, если payer_id не передан', () => {
  const { db, adm } = coverSeed();
  const reg = { id: 1, role: 'registrar' };
  const a = addSvc(db, adm.id, 1, 30000);
  // payer_id вообще не передаём — берётся adm.payer_id (=7)
  const inv = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [a] }, reg).invoice;
  assert.equal(inv.payer_id, 7, 'счёт унаследовал плательщика поступления');
});

import { removeAdmissionLineFromInvoice } from './billing.js';

test('bed console: line can be pulled back out of an UNPAID invoice', () => {
  const { db, adm } = consoleSeed();
  const reg = { id: 1, role: 'registrar' };
  const l1 = db.prepare("INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status) VALUES (?,1,1,30000,30000,'added')").run(adm.id).lastInsertRowid;
  const l2 = dispenseAdmissionItem(db, { admission_id: adm.id, product_id: 1, quantity: 1 }, { id: 2, role: 'nurse' }).line_id;
  const { invoice } = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [l1, l2] }, reg);

  // одну строку вынули — счёт пересчитан, строка снова Unbilled
  const r1 = removeAdmissionLineFromInvoice(db, { line_id: l1 }, reg);
  assert.equal(r1.invoice_deleted, false);
  assert.equal(db.prepare('SELECT total_amount FROM invoices WHERE id=?').get(invoice.id).total_amount, 5000);
  const back = db.prepare('SELECT invoice_item_id, status FROM admission_services WHERE id=?').get(l1);
  assert.equal(back.invoice_item_id, null); assert.equal(back.status, 'added');

  // последнюю строку вынули — пустой счёт удалён
  const r2 = removeAdmissionLineFromInvoice(db, { line_id: l2 }, reg);
  assert.equal(r2.invoice_deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE id=?').get(invoice.id).n, 0);

  // по оплаченному счёту — отказ
  const l3 = db.prepare("INSERT INTO admission_services (admission_id, service_id, quantity, unit_price, total, status) VALUES (?,1,1,30000,30000,'added')").run(adm.id).lastInsertRowid;
  const inv2 = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [l3] }, reg).invoice;
  db.prepare("UPDATE invoices SET paid_amount=30000, status='paid' WHERE id=?").run(inv2.id);
  assert.throws(() => removeAdmissionLineFromInvoice(db, { line_id: l3 }, reg), /оплачен/);
});

// ---- EASYMED_REVIEW clinical-inpatient-7 / -9 / -10 --------------------------

// clinical-inpatient-7 — REGRESSION: fulfilling an open doctor's request updated
// the row but never stored the payer chosen in the admit dialog, so a covered
// stay was billed to the patient. Only the no-request INSERT path stored it.
test('admit that fulfils an open request keeps the payer chosen at the desk', () => {
  const { db, patientId, patientId2, bed1, bed2 } = seed();
  db.prepare("INSERT INTO payers (id, name, kind, active) VALUES (1,'Страховая А','insurance',1)").run();

  requestAdmission(db, { patient_id: patientId, doctor_id: 3 }, { id: 3, role: 'doctor' });
  const adm = admitPatient(db, { patient_id: patientId, bed_id: bed1, payer_id: 1 }, registrar).admission;
  assert.equal(adm.payer_id, 1, 'the payer from the admit dialog must reach the stay');

  // No payer at the desk -> the patient pays (null), as on the INSERT path.
  requestAdmission(db, { patient_id: patientId2, doctor_id: 3 }, { id: 3, role: 'doctor' });
  const adm2 = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, registrar).admission;
  assert.equal(adm2.payer_id, null);
});

// clinical-inpatient-9 — REGRESSION: the bed card sends the stored percent at
// discharge, and the server treated any percent > 0 as a NEW discount, so a
// nurse or registrar got 403 whenever a discount had been saved. The check also
// looked at the primary role only, so an extra cashier role did not count.
test('discharge: sending the stored percent back is not a new discount; extra roles count', () => {
  const { db, patientId, patientId2, patientId3, wardId, bed1, bed2, bed4 } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000 WHERE id = ?').run(wardId);
  const regCashier = { id: 7, role: 'registrar', extra_roles: ['cashier'] };

  const stays = [
    [patientId, bed1, nurse],
    [patientId2, bed2, registrar],
    [patientId3, bed4, regCashier],
  ];
  for (const [pid, bed, who] of stays) {
    const a = admitPatient(db, { patient_id: pid, bed_id: bed }, nurse).admission;
    setAdmissionDiscount(db, { admission_id: a.id, percent: 10 }, admin);
    const r = dischargePatient(db, { admission_id: a.id, discount_percent: 10 }, who);
    assert.equal(r.admission.status, 'discharged', `${who.role}${who.extra_roles ? '+' + who.extra_roles : ''} discharges at the stored 10%`);
    assert.equal(r.admission.accommodation_discount_percent, 10);
  }
});

test('discharge: a nurse still cannot change the discount; an extra cashier role can apply one', () => {
  const { db, patientId, patientId2, wardId, bed1, bed2 } = seed();
  db.prepare('UPDATE wards SET price_per_day = 100000 WHERE id = ?').run(wardId);

  const a = admitPatient(db, { patient_id: patientId, bed_id: bed1 }, nurse).admission;
  setAdmissionDiscount(db, { admission_id: a.id, percent: 10 }, admin);
  assert.throws(() => dischargePatient(db, { admission_id: a.id, discount_percent: 25 }, nurse),
    /admin|cashier|discount/i, 'a different percent is a new discount');
  assert.equal(db.prepare('SELECT status FROM admissions WHERE id=?').get(a.id).status, 'active');

  const b = admitPatient(db, { patient_id: patientId2, bed_id: bed2 }, nurse).admission;
  const r = dischargePatient(db, { admission_id: b.id, discount_percent: 25 }, { id: 7, role: 'registrar', extra_roles: ['cashier'] });
  assert.equal(r.admission.accommodation_discount_percent, 25, 'the extra cashier role may apply a discount');
});

// clinical-inpatient-10 — REGRESSION: transfer_admission checked only that the
// target bed was free. Unlike admit it ignored WHOLE_WARD_V1 both ways: a second
// patient could be moved into a ward sold whole, and a whole-ward patient could be
// moved into a shared ward (rate 0, and the ward then locked for everyone).
function wholeWardSeed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'r','x','registrar'),(2,'n','x','nurse')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Пациент А'),(2,'Пациент Б'),(3,'Пациент В')").run();
  db.prepare(`INSERT INTO wards (id, name, active, billing_mode, price_per_day, price_whole_day) VALUES
    (1,'VIP',1,'daily',300000,800000),
    (2,'Общая',1,'daily',100000,0),
    (3,'Люкс',1,'daily',400000,900000)`).run();
  db.prepare(`INSERT INTO beds (id, ward_id, code, status, active) VALUES
    (1,1,'V1','free',1),(2,1,'V2','free',1),
    (3,2,'O1','free',1),(4,2,'O2','free',1),
    (5,3,'L1','free',1),(6,3,'L2','free',1)`).run();
  return db;
}
const nurse2 = { id: 2, role: 'nurse' };

test('transfer: nobody is moved into a ward taken whole by another patient', () => {
  const db = wholeWardSeed();
  admitPatient(db, { patient_id: 1, bed_id: 1, whole_ward: true }, nurse2);
  const b = admitPatient(db, { patient_id: 2, bed_id: 3 }, nurse2).admission;
  assert.throws(() => transferAdmission(db, { admission_id: b.id, to_bed_id: 2 }, nurse2), /целиком/);
  assert.equal(db.prepare('SELECT bed_id FROM admissions WHERE id=?').get(b.id).bed_id, 3, 'patient B stays put');
  assert.equal(db.prepare('SELECT status FROM beds WHERE id=2').get().status, 'free');
});

test('transfer: a whole-ward patient goes only to an empty ward that has a whole-ward price', () => {
  const db = wholeWardSeed();
  const a = admitPatient(db, { patient_id: 1, bed_id: 1, whole_ward: true }, nurse2).admission;

  // Shared ward with no whole-ward price: the rate there would be 0.
  assert.throws(() => transferAdmission(db, { admission_id: a.id, to_bed_id: 3 }, nurse2), /цена «за всю палату»/);
  // A ward someone is already in cannot be taken whole.
  admitPatient(db, { patient_id: 3, bed_id: 6 }, nurse2);
  assert.throws(() => transferAdmission(db, { admission_id: a.id, to_bed_id: 5 }, nurse2), /не свободна/);
  assert.equal(db.prepare('SELECT bed_id FROM admissions WHERE id=?').get(a.id).bed_id, 1);

  // Within its own ward the move is fine (the patient is not its own ward-mate).
  assert.equal(transferAdmission(db, { admission_id: a.id, to_bed_id: 2 }, nurse2).admission.bed_id, 2);
});

test('transfer: a whole-ward patient may move to an empty ward with a whole-ward price', () => {
  const db = wholeWardSeed();
  const a = admitPatient(db, { patient_id: 1, bed_id: 1, whole_ward: true }, nurse2).admission;
  const r = transferAdmission(db, { admission_id: a.id, to_bed_id: 5 }, nurse2).admission;
  assert.equal(r.ward_id, 3);
  assert.equal(r.whole_ward, 1);
  // The old ward is no longer taken whole: another patient can be admitted there.
  assert.equal(admitPatient(db, { patient_id: 2, bed_id: 2 }, nurse2).admission.ward_id, 1);
});
