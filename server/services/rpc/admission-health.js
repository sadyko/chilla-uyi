// server/services/rpc/admission-health.js
// ADMISSION_HEALTH_V1 — «Здоровье пациента» в карточке койки стационара.
//
// Карточка койки показывала только деньги: услуги, товары, проживание. Врачу и
// сестре у постели нужно другое — кто пациент, на что у него аллергия, с чем
// он поступил, какие показатели и анализы, где он лечился раньше. Всё это
// собирается здесь одним запросом: шесть отдельных выборок из браузера на
// каждое открытие койки — шесть шансов показать полкарточки.
//
// Правка — только клинических полей, и только тех, что здесь показаны:
// жалобы и диагноз поступления (в реестре admissions запись закрыта целиком —
// деньги считает сервер), аллергии / хронические болезни / группа крови
// (в реестре patients их правит лишь регистратура, а аллергию первым узнаёт
// врач). Показатели (patient_vitals) пишутся обычной вставкой через реестр.

import { loadBabySheet } from './admission-baby.js';   // BABY_VITALS_V1

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Медицинские данные — тем, кто работает с пациентом у койки.
const VIEW_ROLES = ['admin', 'registrar', 'doctor', 'nurse'];
const EDIT_ROLES = ['admin', 'registrar', 'doctor', 'nurse'];
const BLOOD_TYPES = ['unknown', 'O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const MAX_TEXT = 2000;

function requireRole(user, allowed) {
  const roles = [user && user.role, ...((user && user.extra_roles) || [])].filter(Boolean);
  if (!roles.some((r) => allowed.includes(r))) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

const posInt = (v) => Number.isInteger(v) && v > 0;

function loadAdmission(db, id) {
  if (!posInt(id)) throw new RpcError('admission_id must be a positive integer.', 400);
  const a = db.prepare(`
    SELECT a.id, a.admission_no, a.patient_id, a.pathway, a.chief_complaint, a.admission_diagnosis,
           a.admitted_at, a.discharged_at, a.status, u.full_name AS doctor_name, u.specialty AS doctor_specialty
      FROM admissions a LEFT JOIN users u ON u.id = a.doctor_id
     WHERE a.id = ?`).get(id);
  if (!a) throw new RpcError('Госпитализация не найдена.', 404);
  return a;
}

export function admissionHealth(db, args, user) {
  requireRole(user, VIEW_ROLES);
  const adm = loadAdmission(db, args && args.admission_id);
  const pid = adm.patient_id;

  const patient = db.prepare(`
    SELECT id, mrn, full_name, date_of_birth, gender, blood_type, phone, address, occupation, nationality,
           marital_status, emergency_contact_name, emergency_contact_phone, emergency_contact_relation,
           allergies, chronic_conditions, notes, insurance_policy_number, insurance_expiry_date
      FROM patients WHERE id = ?`).get(pid) || { id: pid };

  const conditions = db.prepare(`
    SELECT id, code, label, since_date, severity, note FROM patient_conditions
     WHERE patient_id = ? AND status = 'active' AND resolved_date IS NULL
     ORDER BY COALESCE(since_date, created_at) DESC LIMIT 30`).all(pid);

  // BABY_VITALS_V1 — клетки листа наблюдения ребёнка (obs_date задан) сюда не
  // попадают: у них своя карточка (baby_sheet ниже), а эта подсвечивает значения
  // по взрослым нормам и на пульсе новорождённого 140 горела бы всегда.
  const vitals = db.prepare(`
    SELECT pv.id, pv.bp_sys, pv.bp_dia, pv.pulse_bpm, pv.temp_c, pv.spo2, pv.resp_rate, pv.height_cm, pv.weight_kg,
           pv.notes, pv.recorded_at, u.full_name AS recorded_by_name
      FROM patient_vitals pv LEFT JOIN users u ON u.id = pv.recorded_by
     WHERE pv.patient_id = ? AND pv.obs_date IS NULL
     ORDER BY pv.recorded_at DESC, pv.id DESC LIMIT 10`).all(pid);

  const prescriptions = db.prepare(`
    SELECT id, name, dose, freq, dur, nurse_notes, prescribed_by_name, active, created_at
      FROM admission_prescriptions WHERE admission_id = ?
     ORDER BY active DESC, id DESC LIMIT 50`).all(adm.id);

  const administrations = db.prepare(`
    SELECT id, med_name, dose, instructions, administered_by_name, administered_at
      FROM med_administrations WHERE admission_id = ?
     ORDER BY administered_at DESC LIMIT 15`).all(adm.id);

  // Анализы — по исследованию (строка визита), последние 8, внутри — все
  // показатели. Отклонения считаем на сервере: «2 из 14 вне нормы» видно сразу.
  const tests = db.prepare(`
    SELECT vs.id, COALESCE(s.name, 'Исследование') AS name, v.visit_date AS date,
           COUNT(lr.id) AS n, SUM(CASE WHEN lr.flag <> 'normal' THEN 1 ELSE 0 END) AS abnormal
      FROM lab_results lr
      JOIN visit_services vs ON vs.id = lr.visit_service_id
      JOIN visits v ON v.id = vs.visit_id
      LEFT JOIN services s ON s.id = vs.service_id
     WHERE v.patient_id = ?
     GROUP BY vs.id ORDER BY v.visit_date DESC, vs.id DESC LIMIT 8`).all(pid);
  const resStmt = db.prepare(`
    SELECT parameter, value, unit, reference_range, ref_low, ref_high, flag
      FROM lab_results WHERE visit_service_id = ? ORDER BY id`);
  const labs = tests.map((t) => ({ ...t, results: resStmt.all(t.id) }));

  // История обращений: пришедшие визиты с услугами и заключением.
  const visits = db.prepare(`
    SELECT v.id, v.visit_date, v.visit_type, v.conclusion, v.notes, u.full_name AS doctor_name, u.specialty
      FROM visits v LEFT JOIN users u ON u.id = v.doctor_id
     WHERE v.patient_id = ? AND v.status = 'arrived'
     ORDER BY v.visit_date DESC LIMIT 15`).all(pid);
  const visitsTotal = db.prepare(`SELECT COUNT(*) AS n FROM visits WHERE patient_id = ? AND status = 'arrived'`).get(pid).n;
  const svcStmt = db.prepare(`
    SELECT COALESCE(s.name, ct.name, 'Услуга') AS name
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE vs.visit_id = ? ORDER BY vs.id`);

  const admissions = db.prepare(`
    SELECT a.id, a.admission_no, a.pathway, a.admission_diagnosis, a.admitted_at, a.discharged_at, a.status,
           w.name AS ward_name, u.full_name AS doctor_name
      FROM admissions a LEFT JOIN wards w ON w.id = a.ward_id LEFT JOIN users u ON u.id = a.doctor_id
     WHERE a.patient_id = ? AND a.id <> ? AND a.status IN ('active', 'discharged')
     ORDER BY a.admitted_at DESC LIMIT 10`).all(pid, adm.id);

  return {
    admission: adm,
    patient,
    conditions,
    vitals,
    prescriptions,
    administrations,
    labs,
    visits: visits.map((v) => ({ ...v, services: svcStmt.all(v.id).map((s) => s.name) })),
    visits_total: visitsTotal,
    admissions,
    // BABY_VITALS_V1 — клетки листа наблюдения за эту госпитализацию. Показывать
    // ли лист, решает карточка: он ведётся для младенцев (baby-vitals.js).
    baby_sheet: loadBabySheet(db, adm),
  };
}

function cleanText(v, field) {
  if (v === undefined) return undefined;
  if (v === null) return '';
  if (typeof v !== 'string') throw new RpcError(field + ' must be a string.', 400);
  const s = v.trim();
  if (s.length > MAX_TEXT) throw new RpcError(field + ' is too long.', 400);
  return s;
}

// Жалобы / диагноз поступления, аллергии / хронические болезни / группа крови.
// Передаются только меняемые поля; остальное не трогаем.
export function updateAdmissionHealth(db, args, user) {
  requireRole(user, EDIT_ROLES);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);

  const admSet = {};
  for (const f of ['chief_complaint', 'admission_diagnosis']) {
    const v = cleanText(a[f], f);
    if (v !== undefined) admSet[f] = v;
  }
  const ptSet = {};
  for (const f of ['allergies', 'chronic_conditions']) {
    const v = cleanText(a[f], f);
    if (v !== undefined) ptSet[f] = v;
  }
  if (a.blood_type !== undefined) {
    if (!BLOOD_TYPES.includes(a.blood_type)) throw new RpcError('Неизвестная группа крови.', 400);
    ptSet.blood_type = a.blood_type;
  }
  if (!Object.keys(admSet).length && !Object.keys(ptSet).length) throw new RpcError('Нечего сохранять.', 400);

  db.transaction(() => {
    if (Object.keys(admSet).length) {
      const cols = Object.keys(admSet);
      db.prepare(`UPDATE admissions SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = ?`)
        .run(...cols.map((c) => admSet[c]), adm.id);
    }
    if (Object.keys(ptSet).length) {
      const cols = Object.keys(ptSet);
      db.prepare(`UPDATE patients SET ${cols.map((c) => c + ' = ?').join(', ')},
                         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
        .run(...cols.map((c) => ptSet[c]), adm.patient_id);
    }
  })();
  return { admission_id: adm.id, ...admSet, ...ptSet };
}
